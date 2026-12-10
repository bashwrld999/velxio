"""Yjs rooms for the OSS collaboration feature.

One ``YRoom`` per project, persisted by ``pycrdt-store``'s SQLite store. The
module deliberately keeps the REST layer out of the room code: the catalog
decides names and existence, the room code only serves documents.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import anyio
from pycrdt import Map, create_awareness_message
from pycrdt.store import SQLiteYStore, YDocNotFound
from pycrdt.websocket import WebsocketServer, YRoom

from app.collab import metadata
from app.collab.origin import allowed_origins
from app.core.config import settings

logger = logging.getLogger(__name__)


class CollabLoadError(RuntimeError):
    """The project exists but its persisted document cannot be served."""


def normalise_room_id(path: str) -> str | None:
    """The room name is the last path segment; validate it as a project id."""
    candidate = (path or "").split("?", 1)[0].rstrip("/").rsplit("/", 1)[-1]
    if not metadata.validate_project_id(candidate):
        return None
    return candidate


def make_store_factory(data_dir: Path | str) -> Callable[[str], SQLiteYStore]:
    """A factory whose stores all share the feature's ``ystore.db``."""
    db_path = str(Path(data_dir) / "ystore.db")

    class CollabYStore(SQLiteYStore):
        pass

    CollabYStore.db_path = db_path
    CollabYStore.squash_after_inactivity_of = 30
    CollabYStore.squash_no_more_often_than = 60
    CollabYStore.checkpoint_interval = 100

    def factory(project_id: str) -> SQLiteYStore:
        return CollabYStore(path=project_id)

    return factory


class CollabRoom(YRoom):
    """A room that closes its ystore connection before shutting down."""

    def __init__(self, project_id: str, *, ystore: SQLiteYStore):
        super().__init__(ready=False, ystore=ystore)
        self.project_id = project_id
        self.empty_since: float | None = None
        self.awareness_task: asyncio.Task | None = None

    async def stop(self) -> None:
        if self.awareness_task is not None:
            self.awareness_task.cancel()
            try:
                await self.awareness_task
            except (asyncio.CancelledError, Exception):
                pass
            self.awareness_task = None
        store = self.ystore
        if store is not None and store.started.is_set():
            try:
                await store.stop()
            except Exception:  # pragma: no cover - already stopped/raced
                logger.debug("ystore stop failed for %s", self.project_id, exc_info=True)
        await super().stop()


class CollabServer(WebsocketServer):
    """The room server mounted at ``/api/collab/ws``."""

    enabled = True

    def __init__(
        self,
        store_factory: Callable[[str], SQLiteYStore],
        *,
        idle_grace_seconds: float = 60,
    ) -> None:
        super().__init__(rooms_ready=True, auto_clean_rooms=False)
        self.max_initial_state_bytes = settings.COLLAB_MAX_INITIAL_STATE_BYTES
        self._store_factory = store_factory
        self._idle_grace_seconds = idle_grace_seconds
        self._lock = anyio.Lock()
        self._sweeper: asyncio.Task | None = None
        self._shutdown = False

    async def __aenter__(self) -> "CollabServer":
        await super().__aenter__()
        self._sweeper = asyncio.create_task(self._sweep_loop())
        return self

    async def __aexit__(self, exc_type, exc, tb):
        await self.shutdown()
        return await super().__aexit__(exc_type, exc, tb)

    async def get_room(self, name: str) -> YRoom:
        project_id = normalise_room_id(name)
        if project_id is None:
            raise CollabLoadError("Unknown project.")
        async with self._lock:
            room = self.rooms.get(project_id)
            if room is None:
                meta = metadata.get_project_meta(project_id)
                if meta is None:
                    raise CollabLoadError("Unknown project.")
                room = CollabRoom(project_id, ystore=self._store_factory(project_id))
                self.rooms[project_id] = room
                try:
                    async with self._store_factory(project_id) as reader:
                        try:
                            await reader.apply_updates(room.ydoc)
                        except YDocNotFound:
                            if meta.initial_state:
                                room.ydoc.apply_update(meta.initial_state)
                except Exception as exc:
                    self.rooms.pop(project_id, None)
                    raise CollabLoadError("Could not load the project state.") from exc

                meta_map = room.ydoc.get("meta", type=Map)
                if meta_map.get("name") != meta.name:
                    meta_map["name"] = meta.name
                room.ready = True
                await self.start_room(room)
                room.awareness_task = asyncio.create_task(self._awareness_loop(room))
            return room

    async def evict_room(self, project_id: str) -> None:
        async with self._lock:
            room = self.rooms.pop(project_id, None)
            if room is None:
                return
            await self._flush_and_stop(room)

    async def close_room(self, project_id: str) -> None:
        await self.evict_room(project_id)

    async def rename_live(self, project_id: str, name: str) -> None:
        async with self._lock:
            room = self.rooms.get(project_id)
            if room is None:
                return
            room.ydoc.get("meta", type=Map)["name"] = name

    def online_count(self, project_id: str) -> int:
        room = self.rooms.get(project_id)
        return len(room.clients) if room is not None else 0

    async def shutdown(self) -> None:
        if self._shutdown:
            return
        self._shutdown = True
        if self._sweeper is not None:
            self._sweeper.cancel()
            try:
                await self._sweeper
            except (asyncio.CancelledError, Exception):
                pass
            self._sweeper = None
        for project_id in list(self.rooms.keys()):
            await self.evict_room(project_id)

    async def _flush_and_stop(self, room: CollabRoom) -> None:
        try:
            await room.stop()
        except Exception:  # pragma: no cover - already stopped
            logger.debug("room stop failed for %s", room.project_id, exc_info=True)
        try:
            async with self._store_factory(room.project_id) as writer:
                await writer.encode_state_as_update(room.ydoc)
        except Exception:
            logger.exception("could not flush collaboration project %s", room.project_id)

    async def _awareness_loop(self, room: CollabRoom) -> None:
        """Re-send the room's awareness snapshot about once a second.

        pycrdt-websocket relays awareness changes but does not send the
        existing states to a client that just joined. Without this, a newcomer
        waits for the other participants' ~15 s awareness refresh before their
        names appear.
        """
        while True:
            await asyncio.sleep(1)
            if not room.clients:
                continue
            ids = list(room.awareness.states.keys())
            if not ids:
                continue
            try:
                message = create_awareness_message(room.awareness.encode_awareness_update(ids))
            except Exception:
                logger.debug("awareness snapshot failed for %s", room.project_id, exc_info=True)
                continue
            for client in list(room.clients):
                try:
                    await client.send(message)
                except Exception:
                    # A client may disconnect between the snapshot and send.
                    pass

    async def _sweep_loop(self) -> None:
        while True:
            await asyncio.sleep(15)
            now = time.time()
            async with self._lock:
                for project_id, room in list(self.rooms.items()):
                    if room.clients:
                        room.empty_since = None
                        continue
                    if room.empty_since is None:
                        room.empty_since = now
                    elif now - room.empty_since >= self._idle_grace_seconds:
                        self.rooms.pop(project_id, None)
                        await self._flush_and_stop(room)


def _headers(scope: dict[str, Any]) -> dict[str, str]:
    return {
        key.decode("latin-1").lower(): value.decode("latin-1")
        for key, value in scope.get("headers", [])
    }


def make_on_connect(server: CollabServer):
    """Validate the project and browser origin before accepting a WebSocket."""

    def on_connect(message: dict[str, Any], scope: dict[str, Any]) -> bool:
        project_id = normalise_room_id(scope.get("path", ""))
        if project_id is None or metadata.get_project_meta(project_id) is None:
            return True
        headers = _headers(scope)
        origin = headers.get("origin")
        if not origin:
            return False  # non-browser client; there is no auth to protect
        if origin.rstrip("/") in allowed_origins():
            return False
        host = headers.get("host")
        if host:
            # Compare hostnames, not netloc: nginx's $host (and several
            # reverse proxies) strip the port, while Origin keeps it. Same
            # host on a different port is still the same self-hosted server.
            host_name = urlsplit(f"//{host}").hostname
            origin_name = urlsplit(origin).hostname
            if host_name and origin_name and host_name == origin_name:
                return False
        return True

    return on_connect
