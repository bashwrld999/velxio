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
from inspect import isawaitable
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import anyio
from pycrdt import (
    Decoder,
    Doc,
    Map,
    YMessageType,
    create_awareness_message,
    read_message,
)
from pycrdt.store import SQLiteYStore, YDocNotFound
from pycrdt.websocket import ASGIServer, WebsocketServer, YRoom
from pycrdt.websocket.asgi_server import ASGIWebsocket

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


class _TrackedChannel:
    """A channel proxy that remembers the awareness client ids it sent.

    ``YRoom.serve`` removes a disconnected channel from ``clients`` but keeps
    its awareness state until the ~30 s outdated timeout. A refreshed tab
    therefore appears twice (old and new client ids) for everyone else. The
    proxy lets the room drop that state as soon as the socket closes.
    """

    def __init__(self, channel: Any) -> None:
        self._channel = channel
        self.client_ids: set[int] = set()

    @property
    def path(self) -> str:
        return self._channel.path

    async def send(self, message: bytes) -> None:
        await self._channel.send(message)

    async def recv(self) -> bytes:
        message = await self._channel.recv()
        self._track(message)
        return message

    async def close(self, code: int = 4004, reason: str = "Project deleted") -> None:
        close = getattr(self._channel, "close", None)
        if callable(close):
            result = close()
            if isawaitable(result):
                await result
            return
        # pycrdt's ASGI channel exposes the ASGI send callable; its Channel
        # protocol has no close(), so send the websocket close frame directly.
        asgi_send = getattr(self._channel, "_send", None)
        if asgi_send is not None:
            await asgi_send({"type": "websocket.close", "code": code, "reason": reason})

    def __aiter__(self) -> "_TrackedChannel":
        return self

    async def __anext__(self) -> bytes:
        return await self.recv()

    def _track(self, message: bytes) -> None:
        if not message or message[0] != YMessageType.AWARENESS:
            return
        try:
            decoder = Decoder(read_message(message[1:]))
            count = decoder.read_var_uint()
            for _ in range(count):
                self.client_ids.add(decoder.read_var_uint())
                decoder.read_var_uint()  # clock
                decoder.read_var_string()  # JSON state
        except Exception:
            logger.debug("could not parse awareness message", exc_info=True)


class CollabRoom(YRoom):
    """A room that closes its ystore connection before shutting down."""

    def __init__(self, project_id: str, *, ystore: SQLiteYStore):
        super().__init__(ready=False, ystore=ystore)
        self.project_id = project_id
        self.empty_since: float | None = None
        self.awareness_task: asyncio.Task | None = None
        self.snapshot_task: asyncio.Task | None = None

    async def serve(self, channel: Any) -> None:
        tracked = _TrackedChannel(channel)
        try:
            await super().serve(tracked)
        finally:
            await self._drop_awareness(tracked.client_ids)

    async def _drop_awareness(self, client_ids: Any) -> None:
        """Remove the awareness states owned by a closed channel.

        Clients learn about the removal from the explicit null-state update we
        broadcast here; the periodic snapshot alone cannot delete entries.
        """
        ids = [cid for cid in client_ids if cid in self.awareness.states]
        if not ids:
            return
        self.awareness.remove_awareness_states(ids, "disconnect")
        try:
            message = create_awareness_message(self.awareness.encode_awareness_update(ids))
            await self._send_server_awareness(message)
        except Exception:
            logger.debug(
                "awareness removal broadcast failed for %s", self.project_id, exc_info=True
            )

    async def stop(self) -> None:
        for task_name in ("awareness_task", "snapshot_task"):
            task = getattr(self, task_name)
            if task is not None:
                task.cancel()
                try:
                    await task
                except (asyncio.CancelledError, Exception):
                    pass
                setattr(self, task_name, None)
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
                room.snapshot_task = asyncio.create_task(self._snapshot_loop(room))
                # Give a fresh session a restore point immediately.
                try:
                    await asyncio.to_thread(
                        metadata.add_snapshot, project_id, room.ydoc.get_update()
                    )
                except Exception:  # pragma: no cover - disk failure
                    logger.debug("initial snapshot failed for %s", project_id, exc_info=True)
            return room

    async def evict_room(self, project_id: str) -> None:
        async with self._lock:
            room = self.rooms.pop(project_id, None)
            if room is None:
                return
            await self._flush_and_stop(room)

    async def close_room(self, project_id: str) -> None:
        """Close a deleted project for every connected client.

        Stopping a room does not touch its sockets, so without this the other
        tabs keep a live-looking session and never learn the project is gone.
        """
        async with self._lock:
            room = self.rooms.pop(project_id, None)
            if room is None:
                return
            for channel in list(room.clients):
                try:
                    await channel.close()
                except Exception:
                    logger.debug(
                        "could not close a channel of %s", project_id, exc_info=True
                    )
            await self._flush_and_stop(room)

    async def rename_live(self, project_id: str, name: str) -> None:
        async with self._lock:
            room = self.rooms.get(project_id)
            if room is None:
                return
            room.ydoc.get("meta", type=Map)["name"] = name

    async def snapshot_state(self, project_id: str) -> bytes | None:
        """Current full state of a project, loading its room if needed."""
        room = self.rooms.get(project_id)
        if room is None:
            try:
                room = await self.get_room(f"/{project_id}")
            except CollabLoadError:
                return None
        return room.ydoc.get_update()

    async def restore_snapshot(self, project_id: str, state: bytes) -> None:
        """Replace a project with a snapshot and make clients reload.

        Yjs updates merge, so the old state cannot be overwritten in place:
        the room is stopped, the stored updates are replaced with the
        snapshot, and every client is closed with code 4005 so the SPA
        reloads into the restored document.
        """
        async with self._lock:
            room = self.rooms.pop(project_id, None)
            if room is not None:
                for channel in list(room.clients):
                    try:
                        await channel.close(code=4005, reason="Project restored")
                    except Exception:
                        logger.debug(
                            "could not close a channel of %s", project_id, exc_info=True
                        )
                try:
                    await room.stop()
                except Exception:  # pragma: no cover - already stopped
                    logger.debug("room stop failed for %s", project_id, exc_info=True)
            await asyncio.to_thread(metadata.delete_project_state, project_id)
            doc = Doc()
            doc.apply_update(state)
            async with self._store_factory(project_id) as writer:
                await writer.encode_state_as_update(doc)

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
            # Safety net for a missed disconnect cleanup: any state that no
            # connected channel owns is stale and must be retracted.
            live: set[int] = set()
            for client in list(room.clients):
                live.update(getattr(client, "client_ids", ()))
            stale = [
                cid
                for cid in room.awareness.states
                if cid not in live and cid != room.awareness.client_id
            ]
            if stale:
                room.awareness.remove_awareness_states(stale, "disconnect")
                try:
                    removal = create_awareness_message(
                        room.awareness.encode_awareness_update(stale)
                    )
                    for client in list(room.clients):
                        try:
                            await client.send(removal)
                        except Exception:
                            pass
                except Exception:
                    logger.debug(
                        "awareness cleanup failed for %s", room.project_id, exc_info=True
                    )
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

    async def _snapshot_loop(self, room: CollabRoom) -> None:
        """Keep a rolling history while people are actually editing."""
        interval = int(getattr(settings, "COLLAB_SNAPSHOT_INTERVAL_SECONDS", 600))
        interval = max(30, interval)
        while True:
            await asyncio.sleep(interval)
            if not room.clients:
                continue
            try:
                state = room.ydoc.get_update()
                await asyncio.to_thread(metadata.add_snapshot, room.project_id, state)
            except Exception:
                logger.debug(
                    "periodic snapshot failed for %s", room.project_id, exc_info=True
                )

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


class CollabASGIServer(ASGIServer):
    """ASGI server that closes rejected handshakes with a real close frame.

    pycrdt's server returns without accepting or closing the socket, which
    uvicorn reports as "ASGI callable returned without completing handshake"
    (HTTP 500). Deleted projects and foreign origins hit that path.
    """

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "websocket":
            await super().__call__(scope, receive, send)
            return
        message = await receive()
        if message.get("type") != "websocket.connect":
            return
        if self._on_connect is not None:
            close = self._on_connect(message, scope)
            if isawaitable(close):
                close = await close
            if close:
                await send({"type": "websocket.close", "code": 4004})
                return
        await send({"type": "websocket.accept"})
        websocket = ASGIWebsocket(receive, send, scope["path"], self._on_disconnect)
        await self._websocket_server.serve(websocket)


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
