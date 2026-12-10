"""Shared project catalog API.

Run from the repo root:
    python -m pytest test/backend/unit/test_collab_api.py -v
"""

import base64
import sys
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient
from pycrdt import Doc, Text

sys.path.insert(0, str(Path(__file__).parent.parent.parent.parent / "backend"))

from app.collab import metadata  # noqa: E402
from app.collab.routes import router  # noqa: E402
from app.collab.runtime import NullCollabRuntime, set_collab_runtime  # noqa: E402


class FakeRuntime(NullCollabRuntime):
    def __init__(self):
        super().__init__(enabled=True)
        self.closed: list[str] = []
        self.meta_still_there_when_closed: list[bool] = []
        self.renamed: list[tuple[str, str]] = []
        self.snapshot: bytes | None = None
        self.restored: tuple[str, bytes] | None = None

    def online_count(self, project_id):
        return 2

    async def close_room(self, project_id):
        self.closed.append(project_id)
        self.meta_still_there_when_closed.append(
            metadata.get_project_meta(project_id) is not None
        )

    async def rename_live(self, project_id, name):
        self.renamed.append((project_id, name))

    async def snapshot_state(self, project_id):
        return self.snapshot

    async def restore_snapshot(self, project_id, state):
        self.restored = (project_id, state)


def _state(text: str = "hello") -> str:
    doc = Doc()
    doc.get("t", type=Text).insert(0, text)
    return base64.b64encode(doc.get_update()).decode()


def _client(tmp_path, runtime=None) -> TestClient:
    metadata.configure_data_dir(tmp_path)
    metadata.init_db()
    set_collab_runtime(runtime or FakeRuntime())
    app = FastAPI()
    app.include_router(router, prefix="/api/collab")
    return TestClient(app)


def test_create_list_get_rename_delete(tmp_path):
    runtime = FakeRuntime()
    c = _client(tmp_path, runtime)
    r = c.post("/api/collab/projects", json={"name": "  Demo  ", "initial_state": _state()})
    assert r.status_code == 201
    p = r.json()
    assert p["name"] == "Demo"
    assert p["online"] == 2

    listed = c.get("/api/collab/projects").json()
    assert [x["id"] for x in listed] == [p["id"]]
    assert c.get(f"/api/collab/projects/{p['id']}").json()["name"] == "Demo"

    renamed = c.patch(f"/api/collab/projects/{p['id']}", json={"name": "Renamed"})
    assert renamed.json()["name"] == "Renamed"

    assert c.delete(f"/api/collab/projects/{p['id']}").status_code == 204
    assert c.get(f"/api/collab/projects/{p['id']}").status_code == 404
    # The catalog entry is gone before the live room is closed, so a client
    # reconnecting in that window is rejected instead of recreating the room.
    assert runtime.closed == [p["id"]]
    assert runtime.meta_still_there_when_closed == [False]


def test_duplicate_copies_the_current_state(tmp_path):
    runtime = FakeRuntime()
    runtime.snapshot = base64.b64decode(_state("live state"))
    c = _client(tmp_path, runtime)
    p = c.post("/api/collab/projects", json={"name": "Demo", "initial_state": _state()}).json()

    copy = c.post(f"/api/collab/projects/{p['id']}/duplicate")
    assert copy.status_code == 201
    body = copy.json()
    assert body["name"] == "Demo (copy)"
    assert body["id"] != p["id"]
    assert metadata.get_project_meta(body["id"]).initial_state == runtime.snapshot


def test_snapshots_list_create_and_restore(tmp_path):
    runtime = FakeRuntime()
    runtime.snapshot = base64.b64decode(_state("checkpoint"))
    c = _client(tmp_path, runtime)
    p = c.post("/api/collab/projects", json={"name": "Demo", "initial_state": _state()}).json()

    created = c.post(f"/api/collab/projects/{p['id']}/snapshots")
    assert created.status_code == 201
    snapshot = created.json()
    assert snapshot["size"] == len(runtime.snapshot)

    listed = c.get(f"/api/collab/projects/{p['id']}/snapshots").json()
    assert [item["id"] for item in listed] == [snapshot["id"]]

    restored = c.post(f"/api/collab/projects/{p['id']}/snapshots/{snapshot['id']}/restore")
    assert restored.status_code == 204
    assert runtime.restored == (p["id"], runtime.snapshot)


def test_snapshot_history_is_capped(tmp_path):
    _client(tmp_path)
    for _ in range(25):
        metadata.add_snapshot("a" * 32, b"state", limit=20)
    assert len(metadata.list_snapshots("a" * 32)) == 20


def test_snapshot_history_is_capped_by_total_bytes(tmp_path):
    _client(tmp_path)
    pid = "b" * 32
    for _ in range(10):
        metadata.add_snapshot(pid, b"x" * 100, max_bytes=250)
    snapshots = metadata.list_snapshots(pid)
    assert len(snapshots) == 2
    assert sum(snapshot.size for snapshot in snapshots) <= 250


def test_name_is_normalised_and_bad_state_is_rejected(tmp_path):
    c = _client(tmp_path)
    r = c.post("/api/collab/projects", json={"name": "\x00  ", "initial_state": _state()})
    assert r.json()["name"] == "Untitled project"
    assert (
        c.post("/api/collab/projects", json={"name": "x", "initial_state": "%%%"}).status_code
        == 400
    )
    assert c.post("/api/collab/projects", json={"name": "x"}).status_code == 422


def test_oversized_initial_state_is_rejected(tmp_path):
    runtime = FakeRuntime()
    runtime.max_initial_state_bytes = 4
    c = _client(tmp_path, runtime)
    assert (
        c.post("/api/collab/projects", json={"name": "x", "initial_state": _state()}).status_code
        == 400
    )


def test_disabled_runtime_returns_503_but_status_stays_200(tmp_path):
    c = _client(tmp_path, NullCollabRuntime(enabled=False))
    assert c.get("/api/collab/status").json()["enabled"] is False
    assert c.get("/api/collab/projects").status_code == 503
    assert (
        c.post("/api/collab/projects", json={"name": "x", "initial_state": _state()}).status_code
        == 503
    )


def test_last_activity_falls_back_to_created_at(tmp_path):
    c = _client(tmp_path)
    p = c.post("/api/collab/projects", json={"name": "x", "initial_state": _state()}).json()
    assert p["last_activity"] == p["created_at"]


def test_velxio_collab_env_alias(monkeypatch):
    from app.core.config import Settings

    monkeypatch.setenv("VELXIO_COLLAB", "0")
    assert Settings(_env_file=None).COLLAB_ENABLED is False


def test_null_runtime_tolerates_overlay_settings(monkeypatch):
    from app.collab import runtime

    class OverlaySettings:
        FRONTEND_URL = "https://velxio.example"

    monkeypatch.setattr(runtime, "settings", OverlaySettings())
    rt = runtime.NullCollabRuntime()
    assert rt.max_initial_state_bytes == 32 * 1024 * 1024
