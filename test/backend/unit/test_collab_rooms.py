"""CRDT room lifecycle and persistence.

Run from the repo root:
    python -m pytest test/backend/unit/test_collab_rooms.py -v
"""

import asyncio
import sys
from pathlib import Path

import pytest
from pycrdt import (
    Awareness,
    Decoder,
    Doc,
    Map,
    Text,
    YMessageType,
    create_awareness_message,
    read_message,
)

sys.path.insert(0, str(Path(__file__).parent.parent.parent.parent / "backend"))

from app.collab import metadata  # noqa: E402
from app.collab.server import (  # noqa: E402
    CollabASGIServer,
    CollabServer,
    _TrackedChannel,
    make_on_connect,
    make_store_factory,
)


class _FakeChannel:
    def __init__(self, messages: list[bytes]):
        self._messages = list(messages)
        self.sent: list[bytes] = []
        self.path = "/fake"

    async def send(self, message: bytes) -> None:
        self.sent.append(message)

    async def recv(self) -> bytes:
        if self._messages:
            return self._messages.pop(0)
        raise StopAsyncIteration

    def __aiter__(self):
        return self

    async def __anext__(self) -> bytes:
        return await self.recv()


class _HangingChannel(_FakeChannel):
    """A channel that stays connected until its task is cancelled."""

    async def recv(self) -> bytes:
        if self._messages:
            return self._messages.pop(0)
        await asyncio.Event().wait()
        raise AssertionError("unreachable")


class _ClosableChannel(_FakeChannel):
    """A connected channel that stops reading once ``close()`` is called."""

    def __init__(self):
        super().__init__([])
        self.closed = False
        self._closed = asyncio.Event()

    async def recv(self) -> bytes:
        if self._messages:
            return self._messages.pop(0)
        await self._closed.wait()
        raise StopAsyncIteration

    async def close(self) -> None:
        self.closed = True
        self._closed.set()


def _decoded_awareness(message: bytes) -> tuple[int, str | None]:
    decoder = Decoder(read_message(message[1:]))
    assert decoder.read_var_uint() == 1
    client_id = decoder.read_var_uint()
    decoder.read_var_uint()  # clock
    return client_id, decoder.read_var_string()


def _awareness_message(doc: Doc, state: dict) -> bytes:
    awareness = Awareness(doc)
    awareness.set_local_state(state)
    return create_awareness_message(
        awareness.encode_awareness_update(list(awareness.states))
    )


def _make_project(tmp_path, text: str = "hello") -> str:
    metadata.configure_data_dir(tmp_path)
    metadata.init_db()
    doc = Doc()
    doc.get("t", type=Text).insert(0, text)
    return metadata.create_project_meta("Demo", doc.get_update()).id


@pytest.mark.asyncio
async def test_initial_state_seeds_an_empty_store(tmp_path):
    pid = _make_project(tmp_path)
    async with CollabServer(make_store_factory(tmp_path)) as server:
        room = await server.get_room(f"/{pid}")
        assert str(room.ydoc.get("t", type=Text)) == "hello"


@pytest.mark.asyncio
async def test_eviction_flushes_the_last_update(tmp_path):
    pid = _make_project(tmp_path)
    async with CollabServer(make_store_factory(tmp_path)) as server:
        room = await server.get_room(f"/{pid}")
        room.ydoc.get("t", type=Text).insert(5, " world")
        await server.evict_room(pid)
        assert pid not in server.rooms
        room2 = await server.get_room(f"/{pid}")
        assert str(room2.ydoc.get("t", type=Text)) == "hello world"


@pytest.mark.asyncio
async def test_rename_live_updates_the_document(tmp_path):
    pid = _make_project(tmp_path)
    async with CollabServer(make_store_factory(tmp_path)) as server:
        await server.get_room(f"/{pid}")
        await server.rename_live(pid, "New name")
        room = await server.get_room(f"/{pid}")
        assert room.ydoc.get("meta", type=Map)["name"] == "New name"


def test_origin_gate_rejects_foreign_browsers(tmp_path):
    pid = _make_project(tmp_path)
    server = CollabServer(make_store_factory(tmp_path))
    gate = make_on_connect(server)
    assert (
        gate(
            {"type": "websocket.connect"},
            {"path": f"/{pid}", "headers": [(b"origin", b"https://evil.example")]},
        )
        is True
    )
    assert (
        gate(
            {"type": "websocket.connect"},
            {
                "path": f"/{pid}",
                "headers": [
                    (b"origin", b"http://localhost:5173"),
                    (b"host", b"localhost:5173"),
                ],
            },
        )
        is False
    )
    assert (
        gate(
            {"type": "websocket.connect"},
            {
                "path": f"/{pid}",
                "headers": [
                    (b"origin", b"http://192.168.1.5:8000"),
                    (b"host", b"192.168.1.5:8000"),
                ],
            },
        )
        is False
    )
    # nginx's $host strips the port; the browser Origin keeps it.
    assert (
        gate(
            {"type": "websocket.connect"},
            {
                "path": f"/{pid}",
                "headers": [
                    (b"origin", b"http://localhost:3080"),
                    (b"host", b"localhost"),
                ],
            },
        )
        is False
    )
    assert (
        gate({"type": "websocket.connect"}, {"path": "/not-a-project", "headers": []})
        is True
    )


@pytest.mark.asyncio
async def test_tracked_channel_records_awareness_client_ids():
    doc = Doc()
    message = _awareness_message(doc, {"user": {"name": "Dennis"}})
    tracked = _TrackedChannel(_FakeChannel([message]))
    assert await tracked.recv() == message
    assert tracked.client_ids == {doc.client_id}


@pytest.mark.asyncio
async def test_disconnect_drops_the_channel_awareness_state(tmp_path):
    pid = _make_project(tmp_path)
    async with CollabServer(make_store_factory(tmp_path)) as server:
        room = await server.get_room(f"/{pid}")
        doc = Doc()
        message = _awareness_message(doc, {"user": {"name": "Dennis"}})
        await room.serve(_FakeChannel([message]))
        assert doc.client_id not in room.awareness.states


@pytest.mark.asyncio
async def test_disconnect_retracts_the_state_for_other_clients(tmp_path):
    pid = _make_project(tmp_path)
    async with CollabServer(make_store_factory(tmp_path)) as server:
        room = await server.get_room(f"/{pid}")
        observer = _HangingChannel([])
        observer_task = asyncio.create_task(room.serve(observer))
        await asyncio.sleep(0.05)

        doc = Doc()
        await room.serve(
            _FakeChannel([_awareness_message(doc, {"user": {"name": "Dennis"}})])
        )

        retractions = [
            message
            for message in observer.sent
            if message and message[0] == YMessageType.AWARENESS
        ]
        assert retractions, "observer did not receive the awareness retraction"
        client_id, state = _decoded_awareness(retractions[-1])
        assert client_id == doc.client_id
        assert state == "null"

        observer_task.cancel()
        try:
            await observer_task
        except (asyncio.CancelledError, Exception):
            pass


@pytest.mark.asyncio
async def test_snapshot_state_returns_the_live_document(tmp_path):
    pid = _make_project(tmp_path, "hello")
    async with CollabServer(make_store_factory(tmp_path)) as server:
        state = await server.snapshot_state(pid)
        assert isinstance(state, bytes) and state


@pytest.mark.asyncio
async def test_restore_snapshot_drops_later_edits(tmp_path):
    pid = _make_project(tmp_path, "hello")
    async with CollabServer(make_store_factory(tmp_path)) as server:
        room = await server.get_room(f"/{pid}")
        snapshot = room.ydoc.get_update()
        room.ydoc.get("t", type=Text).insert(5, " world")
        assert str(room.ydoc.get("t", type=Text)) == "hello world"

        await server.restore_snapshot(pid, snapshot)
        restored = await server.get_room(f"/{pid}")
        assert str(restored.ydoc.get("t", type=Text)) == "hello"


@pytest.mark.asyncio
async def test_rejected_handshake_sends_a_close_frame():
    sent: list[dict] = []
    received = [{"type": "websocket.connect"}]

    async def receive() -> dict:
        return received.pop(0)

    async def send(message: dict) -> None:
        sent.append(message)

    server = CollabASGIServer(object(), on_connect=lambda message, scope: True)
    await server({"type": "websocket", "path": "/x"}, receive, send)
    assert sent == [{"type": "websocket.close", "code": 4004}]


@pytest.mark.asyncio
async def test_delete_closes_connected_channels(tmp_path):
    pid = _make_project(tmp_path)
    async with CollabServer(make_store_factory(tmp_path)) as server:
        room = await server.get_room(f"/{pid}")
        channel = _ClosableChannel()
        serve_task = asyncio.create_task(room.serve(channel))
        await asyncio.sleep(0.05)
        assert serve_task.done() is False

        await server.close_room(pid)
        await asyncio.wait_for(serve_task, timeout=2)

        assert channel.closed is True
        assert pid not in server.rooms
