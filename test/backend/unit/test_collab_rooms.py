"""CRDT room lifecycle and persistence.

Run from the repo root:
    python -m pytest test/backend/unit/test_collab_rooms.py -v
"""

import sys
from pathlib import Path

import pytest
from pycrdt import Doc, Map, Text

sys.path.insert(0, str(Path(__file__).parent.parent.parent.parent / "backend"))

from app.collab import metadata  # noqa: E402
from app.collab.server import (  # noqa: E402
    CollabServer,
    make_on_connect,
    make_store_factory,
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
