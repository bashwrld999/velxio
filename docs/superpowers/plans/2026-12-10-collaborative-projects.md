# Collaborative Projects Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give self-hosted OSS Velxio a shared, server-persisted project list with real-time concurrent code and circuit editing, identified only by a display name.

**Architecture:** One Yjs document per project. Monaco binds to a `Y.Text` per file through an in-repo binding; boards/components/wires live in Yjs maps mirrored to the existing Zustand stores by a diff bridge. FastAPI hosts `pycrdt-websocket` rooms backed by `SQLiteYStore`, plus a small SQLite catalog and REST API for the shared list.

**Tech Stack:** FastAPI, `pycrdt` 0.14 / `pycrdt-websocket` 0.16 / `pycrdt-store` 0.1, SQLite, React 19, Zustand, Monaco, Yjs 13, `y-websocket` 3, `y-protocols` 1.

**Spec:** `docs/superpowers/specs/2026-12-10-collaborative-projects-design.md`

## Global Constraints

- OSS-only. Frontend routes/nav require `!VITE_PRO_BUILD && !VITE_DESKTOP`; backend disables itself when `app.pro` is importable. Desktop is out of scope.
- No authentication. Names are display labels. Every project is readable/writable/deletable by anyone who can reach the server; show that warning in the UI.
- One backend process. Keep `uvicorn app.main:app` without `--workers`; document the limitation.
- Backend packages: `pycrdt>=0.14,<0.15`, `pycrdt-websocket>=0.16,<0.17`, `pycrdt-store>=0.1.5,<0.2`.
- Frontend packages: `yjs@^13`, `y-websocket@^3`, `y-protocols@^1`. Do **not** add `y-monaco`; the app's Monaco comes from the AMD loader and a second ESM instance breaks `Range`/`Selection`.
- Data directory: `$DATA_DIR/collab` when `DATA_DIR` is set, otherwise `backend/data/collab`. Files: `projects.db`, `ystore.db`.
- Initial Yjs snapshot cap: 32 MiB decoded; nginx `client_max_body_size 64m`; uvicorn WebSocket messages at least 16 MiB.
- Yjs schema version: `1`.
- Runtime-only board/component state never enters Yjs (`running`, `serialOutput`, `compiledProgram`, `wifiStatus`, `piBooted`, `properties.state`, boolean `properties.value`, live sensor keys).
- Room lifecycle: 60-second idle grace, flush full doc before eviction/shutdown, single-worker assumption.
- Commit after every task. Run backend tests from the repo root (`pytest` reads `pytest.ini` → `test/backend/unit`), frontend tests from `frontend/` (`npm test`).

## Review Focus

The inputs/failure modes below are where the spec is most likely to be silently violated:

1. **Two people typing in the same file at the same time.** Both edits must survive, and remote application must not echo back into Y.Text (which would duplicate text). Pinned by the two-doc merge test in Task 3 and the echo predicate test in Task 5.
2. **The last keystrokes before a disconnect or room eviction.** `YRoom.stop()` cancels queued ystore writes. Pinned by the eviction/flush tests in Task 2.
3. **Simulation-driven noise.** GPIO state, serial output, compiled binaries and live sensor values must not create Yjs writes or ping-pong between clients. Pinned by the runtime-noise tests in Task 7.
4. **A destructive workspace action inside a shared project.** “New workspace”, importing a `.vlx`, loading an example, or restoring a login draft must not replace the shared canvas. Pinned by the guard tests in Task 8.
5. **A pro/desktop build or a missing Python package.** It must not expose `/projects` or crash the backend. Pinned by the gating/fallback tests in Tasks 1 and 4.

---

### Task 1: Backend project catalog and REST API

**Setup:** add `pycrdt>=0.14,<0.15`, `pycrdt-websocket>=0.16,<0.17` and `pycrdt-store>=0.1.5,<0.2` to `backend/requirements.txt`, then run `pip install -r backend/requirements.txt`. The tests below import `pycrdt`.

**Files:**
- Modify: `backend/app/core/config.py`
- Modify: `backend/requirements.txt`
- Create: `backend/app/collab/__init__.py`
- Create: `backend/app/collab/metadata.py`
- Create: `backend/app/collab/runtime.py`
- Create: `backend/app/collab/routes.py`
- Modify: `backend/app/main.py` (include router; install a null runtime at import)
- Test: `test/backend/unit/test_collab_api.py`

**Interfaces:**
- Consumes: existing FastAPI/Pydantic patterns.
- Produces:
  ```python
  @dataclass(frozen=True)
  class ProjectMeta:
      id: str
      name: str
      created_at: float
      initial_state: bytes | None

  def configure_data_dir(path: Path) -> None: ...
  def init_db() -> None: ...
  def list_project_meta() -> list[ProjectMeta]: ...
  def get_project_meta(project_id: str) -> ProjectMeta | None: ...
  def create_project_meta(name: str, initial_state: bytes) -> ProjectMeta: ...
  def rename_project_meta(project_id: str, name: str) -> ProjectMeta | None: ...
  def delete_project_meta(project_id: str) -> bool: ...
  def get_last_activity(project_id: str) -> float | None: ...
  def delete_project_state(project_id: str) -> None: ...
  def validate_project_id(project_id: str) -> bool: ...
  def normalize_project_name(name: str) -> str: ...

  class CollaborationRuntime(Protocol):
      enabled: bool
      max_initial_state_bytes: int
      def online_count(self, project_id: str) -> int: ...
      async def close_room(self, project_id: str) -> None: ...
      async def rename_live(self, project_id: str, name: str) -> None: ...

  def set_collab_runtime(runtime: CollaborationRuntime | None) -> None: ...
  def get_collab_runtime() -> CollaborationRuntime | None: ...
  class NullCollabRuntime:
      def __init__(self, enabled: bool = False, max_initial_state_bytes: int | None = None): ...
      # enabled defaults False; online_count=0; close_room/rename_live are no-ops
  ```

- [ ] **Step 1: Write the failing API tests**

Create `test/backend/unit/test_collab_api.py`:

```python
import base64

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pycrdt import Doc, Text

from app.collab import metadata
from app.collab.routes import router
from app.collab.runtime import NullCollabRuntime, set_collab_runtime


class FakeRuntime(NullCollabRuntime):
    def __init__(self):
        super().__init__(enabled=True)
        self.closed: list[str] = []
        self.renamed: list[tuple[str, str]] = []

    def online_count(self, project_id):
        return 2

    async def close_room(self, project_id):
        self.closed.append(project_id)

    async def rename_live(self, project_id, name):
        self.renamed.append((project_id, name))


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
    c = _client(tmp_path)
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


def test_name_is_normalised_and_bad_state_is_rejected(tmp_path):
    c = _client(tmp_path)
    r = c.post("/api/collab/projects", json={"name": "\x00  ", "initial_state": _state()})
    assert r.json()["name"] == "Untitled project"
    assert c.post("/api/collab/projects", json={"name": "x", "initial_state": "%%%"}).status_code == 400
    assert c.post("/api/collab/projects", json={"name": "x"}).status_code == 422


def test_oversized_initial_state_is_rejected(tmp_path):
    runtime = FakeRuntime()
    runtime.max_initial_state_bytes = 4
    c = _client(tmp_path, runtime)
    assert c.post("/api/collab/projects", json={"name": "x", "initial_state": _state()}).status_code == 400


def test_disabled_runtime_returns_503_but_status_stays_200(tmp_path):
    c = _client(tmp_path, NullCollabRuntime(enabled=False))
    assert c.get("/api/collab/status").json()["enabled"] is False
    assert c.get("/api/collab/projects").status_code == 503
    assert c.post("/api/collab/projects", json={"name": "x", "initial_state": _state()}).status_code == 503


def test_last_activity_falls_back_to_created_at(tmp_path):
    c = _client(tmp_path)
    p = c.post("/api/collab/projects", json={"name": "x", "initial_state": _state()}).json()
    assert p["last_activity"] == p["created_at"]
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `pytest test/backend/unit/test_collab_api.py -v`
Expected: collection/import failure (`app.collab` or `routes` missing).

- [ ] **Step 3: Add settings and the metadata module**

In `backend/app/core/config.py` add:

```python
COLLAB_ENABLED: bool = True
COLLAB_DATA_DIR: str | None = None
COLLAB_MAX_INITIAL_STATE_BYTES: int = 32 * 1024 * 1024
```

Implement `metadata.py` with stdlib `sqlite3`. Use `configure_data_dir()` (module-level `_DATA_DIR`, default `Path(os.getenv("DATA_DIR", "data")) / "collab"`), `CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at REAL NOT NULL, initial_state BLOB)` and `PRAGMA user_version=1`. Each operation opens a short-lived connection with `busy_timeout=5000`; wrap the blocking metadata calls used by async routes in `anyio.to_thread.run_sync` (or `fastapi.concurrency.run_in_threadpool`) so the event loop is not blocked. `get_last_activity` opens `ystore.db` read-only (`file:...?mode=ro`, `uri=True`) and returns `MAX(timestamp) FROM yupdates WHERE path = ?`, returning `None` for a missing file/table. `delete_project_state` deletes from `yupdates`/`ycheckpoints`, tolerating missing tables. Name normalization: strip control characters, collapse whitespace, trim, max 80, empty → `"Untitled project"`. Project ids are `uuid4().hex`; validation is `^[0-9a-f]{32}$`.

- [ ] **Step 4: Implement the runtime seam and routes**

`runtime.py` holds the protocol, `set_collab_runtime`, `get_collab_runtime`, and `NullCollabRuntime` (`enabled=False`, `max_initial_state_bytes` from settings, no-op async methods).

`routes.py`:

```python
class ProjectSummary(BaseModel):
    id: str
    name: str
    created_at: float
    last_activity: float
    online: int

class CreateProjectRequest(BaseModel):
    name: str
    initial_state: str  # base64

class RenameProjectRequest(BaseModel):
    name: str
```

- `GET /status` always returns `{enabled, max_initial_state_bytes}`.
- Every other route returns `503` when `get_collab_runtime()` is `None` or `enabled` is false.
- `POST /projects`: base64-decode, enforce the size cap, `Doc().apply_update(bytes)` in `try/except`, create metadata, return `201`.
- `GET /projects`: compute `last_activity` (`get_last_activity(id) or created_at`) and `online` (`runtime.online_count(id)`), sort by `last_activity` descending.
- `PATCH`: update metadata, then `await runtime.rename_live(id, name)`.
- `DELETE`: `await runtime.close_room(id)`, delete metadata and ystore rows, return `204`.

In `main.py`, guarded import the router and include it with prefix `/api/collab`. On import failure, register a minimal `/api/collab/status` returning `{"enabled": False}` and a catch-all under `/api/collab/` returning 503. When the import succeeds, call `metadata.configure_data_dir(Path(settings.COLLAB_DATA_DIR) if settings.COLLAB_DATA_DIR else Path(os.getenv("DATA_DIR", "data")) / "collab")` and `metadata.init_db()` during startup (idempotent). Install `set_collab_runtime(NullCollabRuntime())` at import so routes work before lifespan.

- [ ] **Step 5: Run the tests and make them pass**

Run: `pytest test/backend/unit/test_collab_api.py -v`
Expected: all tests pass.

- [ ] **Step 6: Commit**

```bash
git add backend/requirements.txt backend/app/core/config.py backend/app/collab backend/app/main.py test/backend/unit/test_collab_api.py
git commit -m "feat(collab): add shared project catalog API"
```

---

### Task 2: Backend CRDT rooms, persistence, and WebSocket gate

**Files:**
- Create: `backend/app/collab/server.py`
- Create: `backend/app/collab/origin.py`
- Modify: `backend/app/main.py` (mount + lifespan + runtime + shared CORS/WS origins)
- Test: `test/backend/unit/test_collab_rooms.py`

**Interfaces:**
- Consumes: `metadata`, `runtime`, settings.
- Produces:
  ```python
  def allowed_origins() -> list[str]: ...  # dev Vite ports + FRONTEND_URL + Tauri
  ```
  ```python
  class CollabLoadError(RuntimeError): ...

  def make_store_factory(data_dir: Path) -> Callable[[str], SQLiteYStore]: ...
  def normalise_room_id(path: str) -> str | None: ...
  def make_on_connect(server: "CollabServer") -> Callable[[dict, dict], bool | Awaitable[bool]]: ...

  class CollabRoom(YRoom):
      project_id: str
      def __init__(self, project_id: str, *, ystore: BaseYStore): ...
      async def stop(self) -> None: ...  # stop ystore first, then super().stop()

  class CollabServer(WebsocketServer):
      enabled: bool
      max_initial_state_bytes: int
      def __init__(self, store_factory: Callable[[str], SQLiteYStore], *, idle_grace_seconds: float = 60): ...
      async def get_room(self, name: str) -> YRoom: ...
      async def evict_room(self, project_id: str) -> None: ...
      async def close_room(self, project_id: str) -> None: ...
      async def rename_live(self, project_id: str, name: str) -> None: ...
      def online_count(self, project_id: str) -> int: ...
      async def shutdown(self) -> None: ...
  ```

- [ ] **Step 1: Write the failing room/persistence tests**

Create `test/backend/unit/test_collab_rooms.py`:

```python
import base64
import pytest
from pycrdt import Doc, Map, Text

from app.collab import metadata
from app.collab.server import CollabLoadError, CollabServer, make_on_connect, make_store_factory


def _make_project(tmp_path, text: str = "hello") -> str:
    metadata.configure_data_dir(tmp_path)
    metadata.init_db()
    d = Doc()
    d.get("t", type=Text).insert(0, text)
    return metadata.create_project_meta("Demo", d.get_update()).id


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
    assert gate({"type": "websocket.connect"}, {"path": f"/{pid}", "headers": [(b"origin", b"https://evil.example")]}) is True
    assert gate({"type": "websocket.connect"}, {"path": f"/{pid}", "headers": [(b"origin", b"http://localhost:5173"), (b"host", b"localhost:5173")]}) is False
    assert gate({"type": "websocket.connect"}, {"path": f"/{pid}", "headers": [(b"origin", b"http://192.168.1.5:8000"), (b"host", b"192.168.1.5:8000")]}) is False
    assert gate({"type": "websocket.connect"}, {"path": "/not-a-project", "headers": []}) is True
```

Note: pycrdt's API is `Doc.get(name, type=Map)`; there is no `get_map`/`get_text` helper. Use `from pycrdt import Map` in the test and implementation.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `pytest test/backend/unit/test_collab_rooms.py -v`
Expected: import failure for `app.collab.server`.

- [ ] **Step 3: Implement the store factory and room preload**

Import from `pycrdt.websocket` (`ASGIServer`, `WebsocketServer`, `YRoom`) and `pycrdt.store` (`SQLiteYStore`, `YDocNotFound`) — **not** `pycrdt_websocket`. `SQLiteYStore` takes `path` in the constructor; `db_path` is a class attribute.

`make_store_factory(data_dir)` returns a factory whose `SQLiteYStore` subclass has `db_path = str(data_dir / "ystore.db")`, `squash_after_inactivity_of = 30`, `squash_no_more_often_than = 60`, `checkpoint_interval = 100`.

In `CollabServer.get_room` (under one `anyio.Lock`):

1. `project_id = normalise_room_id(name)`; reject invalid/unknown with `CollabLoadError`.
2. If absent, create `YRoom(ready=False, ystore=self._store_factory(project_id))`.
3. Preload with a fresh `SQLiteYStore`:
   ```python
   async with self._store_factory(project_id) as reader:
       try:
           await reader.apply_updates(room.ydoc)
       except YDocNotFound:
           initial = metadata.get_project_meta(project_id).initial_state
           if initial:
               room.ydoc.apply_update(initial)
   ```
   Catch `YDocNotFound` **inside** the `async with` body. If any other exception occurs, raise `CollabLoadError`.
4. Sync the DB name:
   ```python
   meta_map = room.ydoc.get("meta", type=Map)
   if meta_map.get("name") != meta.name:
       meta_map["name"] = meta.name
   ```
5. `room.ready = True`; `await self.start_room(room)`; return.

- [ ] **Step 4: Implement eviction/flush, idle grace, origin gate, and lifespan wiring**

- `CollabServer` uses `super().__init__(rooms_ready=True, auto_clean_rooms=False)`.
- Override `__aexit__` to `await self.shutdown()` before `super().__aexit__`, so a test context or a crash path flushes rooms; `shutdown()` must be idempotent.
- `evict_room`: under the lock, pop the room, stop it, then write a full snapshot with a fresh store:
  ```python
  await room.stop()
  async with self._store_factory(project_id) as writer:
      await writer.encode_state_as_update(room.ydoc)
  ```
  `CollabRoom(YRoom)` stops its ystore before `super().stop()` so the SQLite connection closes.
- Start a sweeper task in `__aenter__` (or `start`) that every 15 s evicts rooms with no clients for longer than `idle_grace_seconds`; cancel it in `shutdown()`.
- `make_on_connect(server)`:
  - Extract the last path segment; reject if `normalise_room_id` is None or the metadata row is absent.
  - Parse `origin` and `host` headers. Allow if origin is in the shared origin allowlist, or origin's `urlsplit(origin).netloc == host`. Reject a present, disallowed origin. Allow a missing origin (non-browser client).
- `origin.py`: `allowed_origins()` returns the dev Vite ports, `settings.FRONTEND_URL`, and the Tauri origins. Use it in both `CORSMiddleware` and the WS gate.
- `main.py`:
  - Import `allowed_origins()` and use it for CORS; `make_on_connect` uses it too.
  - Determine `overlay_present = importlib.util.find_spec("app.pro") is not None`.
  - If `not overlay_present and getattr(settings, "COLLAB_ENABLED", True)` and the collab import succeeded: create `CollabServer(make_store_factory(data_dir))`, `app.mount("/api/collab/ws", ASGIServer(server, on_connect=make_on_connect(server)))`, set the runtime, and in lifespan `async with server:` start it; in `finally` call `await server.shutdown()` before the context exits.
  - Otherwise set `NullCollabRuntime()`.

- [ ] **Step 5: Run the tests and make them pass**

Run: `pytest test/backend/unit/test_collab_rooms.py test/backend/unit/test_collab_api.py -v`
Expected: all pass. If the ASGI mount needs an event loop at import, create the server object at import but start it only in lifespan.

- [ ] **Step 6: Commit**

```bash
git add backend/app/collab/server.py backend/app/collab/origin.py backend/app/main.py test/backend/unit/test_collab_rooms.py
git commit -m "feat(collab): add CRDT rooms with durable SQLite persistence"
```

---

### Task 3: Frontend document model, seed/hydrate, flags, and identity

**Setup:** from `frontend/`, run `npm install yjs@^13 y-websocket@^3 y-protocols@^1`. Do **not** add `y-monaco`. The repo deliberately ignores lockfiles, so commit only `package.json`.

**Files:**
- Modify: `frontend/package.json`
- Create: `frontend/src/collab/docSchema.ts`
- Create: `frontend/src/collab/seed.ts`
- Create: `frontend/src/collab/flags.ts`
- Create: `frontend/src/collab/identity.ts`
- Create: `frontend/src/utils/projectLoad.ts`
- Modify: `frontend/src/utils/vlxFile.ts` (optional `boardOptions`/`spiffsFiles`)
- Modify: `frontend/src/utils/projectPayload.ts` (export the serialisable board projection)
- Modify: `frontend/src/store/useEditorStore.ts` (export `DEFAULT_INO_CONTENT`; add `hydrateCollabFiles`, `createEmptyFileGroup`)
- Modify: `frontend/src/pages/ProjectByIdPage.tsx` (import `buildLoadPayload` from the util)
- Test: `frontend/src/__tests__/collab-doc.test.ts`
- Test: `frontend/src/__tests__/collab-flags.test.ts`
- Test: `frontend/src/__tests__/collab-identity.test.ts`

**Interfaces:**
- Consumes: `VlxPayload`, `BoardInstance`, `Wire`, `WorkspaceFile`, `useSimulatorStore` defaults.
- Produces:
  ```ts
  export const COLLAB_SCHEMA_VERSION = 1;

  export interface CollabComponent {
    id: string;
    metadataId: string;
    x: number;
    y: number;
    properties: Record<string, unknown>;
  }

  export interface CollabWorkspace {
    name: string;
    schemaVersion: number;
    boards: BoardInstance[];
    fileGroups: Record<string, WorkspaceFile[]>;
    folderGroups: Record<string, string[]>;
    components: CollabComponent[];
    wires: Wire[];
    activeBoardId: string | null;
  }

  export function sanitiseComponentProperties(
    props: Record<string, unknown>,
    liveKeys?: ReadonlySet<string>,
  ): Record<string, unknown>;

  export function mergeRemoteComponentProps(
    current: Record<string, unknown>,
    remote: Record<string, unknown>,
    liveKeys: ReadonlySet<string>,
  ): Record<string, unknown>;

  export function serialiseBoard(b: BoardInstance): Record<string, unknown>;
  export function serialiseBoardAssets(b: BoardInstance): Record<string, unknown>;

  export function seedFromVlx(doc: Y.Doc, payload: VlxPayload, name: string): void;
  export function ensureCollabFile(doc: Y.Doc, file: WorkspaceFile, groupId: string): Y.Text;
  export function readDocToWorkspace(doc: Y.Doc): CollabWorkspace;
  export function encodeCollaborationSeed(payload: VlxPayload, name: string): string;
  export function starterVlxPayload(): VlxPayload;

  export function collabRoutesEnabled(env: {
    VITE_PRO_BUILD?: string;
    VITE_DESKTOP?: string;
  }): boolean;
  export function collabUiEnabled(env: {
    VITE_PRO_BUILD?: string;
    VITE_DESKTOP?: string;
    VITE_COLLAB?: string;
  }): boolean;

  export function normaliseDisplayName(raw: string): string;
  export function getDisplayName(storage?: Storage): string | null;
  export function setDisplayName(name: string, storage?: Storage): string;
  export function clearDisplayName(storage?: Storage): void;
  export function colorForName(name: string): string;
  ```

- [ ] **Step 1: Write the failing document/flags/identity tests**

Create `frontend/src/__tests__/collab-doc.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { VlxPayload } from '../utils/vlxFile';
import {
  COLLAB_SCHEMA_VERSION,
  encodeCollaborationSeed,
  ensureCollabFile,
  mergeRemoteComponentProps,
  readDocToWorkspace,
  sanitiseComponentProperties,
  seedFromVlx,
  starterVlxPayload,
} from '../collab/seed';

const payload = (): VlxPayload => ({
  format: 'velxio-project', version: 1, exportedAt: '2026-12-10T00:00:00Z', name: 'Demo',
  boards: [{ id: 'arduino-uno', boardKind: 'arduino-uno', x: 50, y: 50,
    activeFileGroupId: 'group-arduino-uno', languageMode: 'arduino' }],
  fileGroups: { 'group-arduino-uno': [{ name: 'sketch.ino', content: 'void setup(){}' }] },
  folderGroups: { 'group-arduino-uno': ['lib'] },
  components: [{ id: 'led1', metadataId: 'led', x: 10, y: 20,
    properties: { state: true, color: 'red' } } as never],
  wires: [],
  activeBoardId: 'arduino-uno',
});

describe('collab document', () => {
  it('round-trips a .vlx payload with stable file ids and strips runtime state', () => {
    const doc = new Y.Doc();
    seedFromVlx(doc, payload(), 'Demo');
    const ws = readDocToWorkspace(doc);
    expect(ws.name).toBe('Demo');
    expect(ws.schemaVersion).toBe(COLLAB_SCHEMA_VERSION);
    expect(ws.fileGroups['group-arduino-uno'][0].id).toBe('group-arduino-uno-main');
    expect(ws.fileGroups['group-arduino-uno'][0].content).toBe('void setup(){}');
    expect(ws.components[0].properties).toEqual({ color: 'red' });
    expect(ws.boards[0].id).toBe('arduino-uno');
    expect(ws.folderGroups['group-arduino-uno']).toEqual(['lib']);
  });

  it('merges concurrent edits in the same Y.Text', () => {
    const d1 = new Y.Doc();
    seedFromVlx(d1, starterVlxPayload(), 'Demo');
    const d2 = new Y.Doc();
    Y.applyUpdate(d2, Y.encodeStateAsUpdate(d1));
    const id = 'group-arduino-uno-main';
    const t1 = d1.getMap<Y.Text>('fileTexts').get(id)!;
    const t2 = d2.getMap<Y.Text>('fileTexts').get(id)!;
    t1.insert(0, 'A');
    t2.insert(t2.length, 'B');
    Y.applyUpdate(d2, Y.encodeStateAsUpdate(d1, Y.encodeStateVector(d2)));
    Y.applyUpdate(d1, Y.encodeStateAsUpdate(d2, Y.encodeStateVector(d1)));
    expect(t1.toString()).toBe(t2.toString());
    expect(t1.toString()).toContain('A');
    expect(t1.toString()).toContain('B');
  });

  it('sanitises runtime properties and preserves authored ones', () => {
    expect(sanitiseComponentProperties({ state: true, value: true, color: 'red', rotation: 90 }))
      .toEqual({ color: 'red', rotation: 90 });
    expect(sanitiseComponentProperties({ value: '220' })).toEqual({ value: '220' });
    expect(sanitiseComponentProperties({ value: 0.5 }, new Set(['value']))).toEqual({});
  });

  it('merges remote props without dropping live/derived values', () => {
    expect(mergeRemoteComponentProps(
      { state: true, value: true, color: 'red' },
      { color: 'blue', protocol: 'i2c' },
      new Set(),
    )).toEqual({ state: true, value: true, color: 'blue', protocol: 'i2c' });
  });

  it('starter payload has one board, one group and one file', () => {
    const p = starterVlxPayload();
    expect(p.boards).toHaveLength(1);
    expect(p.fileGroups['group-arduino-uno']).toHaveLength(1);
    expect(atob(encodeCollaborationSeed(p, 'Demo')).length).toBeGreaterThan(0);
  });

  it('does not reseed an intentionally empty Y.Text', () => {
    const doc = new Y.Doc();
    const file = { id: 'f1', name: 'sketch.ino', content: 'hello', modified: false };
    const text = ensureCollabFile(doc, file, 'g');
    text.delete(0, text.length);
    expect(ensureCollabFile(doc, { ...file, content: 'stale' }, 'g').toString()).toBe('');
  });

  it('preserves board options and SPIFFS uploads in the seed', () => {
    const p = starterVlxPayload();
    p.boards[0].boardOptions = { psram: true } as never;
    p.boards[0].spiffsFiles = [{ name: 'a.txt', contentB64: 'YQ==' }];
    const doc = new Y.Doc();
    seedFromVlx(doc, p, 'Demo');
    const ws = readDocToWorkspace(doc);
    expect(ws.boards[0].boardOptions).toEqual({ psram: true });
    expect(ws.boards[0].spiffsFiles).toEqual([{ name: 'a.txt', contentB64: 'YQ==' }]);
  });
});
```

Create `frontend/src/__tests__/collab-flags.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { collabRoutesEnabled, collabUiEnabled } from '../collab/flags';

describe('collab flags', () => {
  it('is off in pro and desktop builds', () => {
    expect(collabRoutesEnabled({ VITE_PRO_BUILD: 'true' })).toBe(false);
    expect(collabRoutesEnabled({ VITE_DESKTOP: 'true' })).toBe(false);
    expect(collabRoutesEnabled({})).toBe(true);
  });
  it('respects VITE_COLLAB for the UI only', () => {
    expect(collabUiEnabled({ VITE_COLLAB: 'false' })).toBe(false);
    expect(collabRoutesEnabled({ VITE_COLLAB: 'false' })).toBe(true);
  });
});
```

Create `frontend/src/__tests__/collab-identity.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { colorForName, normaliseDisplayName, setDisplayName } from '../collab/identity';

describe('collab identity', () => {
  it('trims, strips control chars, caps length and defaults', () => {
    expect(normaliseDisplayName('  \x00Anna  ')).toBe('Anna');
    expect(normaliseDisplayName('')).toBe('Guest');
    expect(normaliseDisplayName('x'.repeat(80))).toHaveLength(40);
  });
  it('stores a name and derives a deterministic colour', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k) } as unknown as Storage;
    setDisplayName('  Anna ', storage);
    expect(store.get('velxio.collab.name')).toBe('Anna');
    expect(colorForName('Anna')).toBe(colorForName('Anna'));
  });
});
```

- [ ] **Step 2: Run the tests and verify they fail**

Run (from `frontend/`): `npx vitest run src/__tests__/collab-doc.test.ts src/__tests__/collab-flags.test.ts src/__tests__/collab-identity.test.ts`
Expected: module-not-found failures.

- [ ] **Step 3: Implement the pure document model**

- `docSchema.ts`: map-name constants (`meta`, `fileMeta`, `fileTexts`, `folders`, `boards`, `boardAssets`, `components`, `componentProps`, `wires`), types, `sanitiseComponentProperties`, `mergeRemoteComponentProps`, `serialiseBoard` (delegates to the exported `serialisableBoard` from `utils/projectPayload.ts`), `serialiseBoardAssets`.
- `seed.ts`: `seedFromVlx` writes all maps in one `doc.transact`; first file in a group gets `${groupId}-main`, the rest `crypto.randomUUID()`; `order` is the array index; `meta.name` and `meta.schemaVersion` are set. `ensureCollabFile(doc, file, groupId)` returns the existing `fileTexts` entry **as-is even if empty**, otherwise creates `fileMeta` + `fileTexts` in one transaction seeded from `file.content`. `readDocToWorkspace` reads the maps, builds a `RawProject` and uses `buildLoadPayload` for boards/components/wires, then attaches stable `WorkspaceFile` ids and folder arrays. `encodeCollaborationSeed` returns base64 of `Y.encodeStateAsUpdate(doc)` using a chunked `btoa`/`atob` helper (do not spread a 32 MiB `Uint8Array` into `String.fromCharCode`). `starterVlxPayload` uses the exported `DEFAULT_INO_CONTENT`.
- `flags.ts`, `identity.ts` as specified. `colorForName` returns a deterministic `hsl(...)` from a name hash.
- `projectLoad.ts`: move `RawProject` and `buildLoadPayload` out of `ProjectByIdPage.tsx`; update its import.
- `vlxFile.ts`: add optional `boardOptions` and `spiffsFiles` to the board type and `serialisableBoard`; `projectPayload.ts`: export its existing `serialisableBoard`.
- `useEditorStore.ts`: export `DEFAULT_INO_CONTENT`; add `createEmptyFileGroup(groupId)` (sets an empty array without seeding defaults) and `hydrateCollabFiles(groups, folders, activeGroupId, activeFileId)` (replaces `fileGroups`/`folderGroups` and sets `files`, `activeFileId`, `openFileIds`, `activeGroupId`, `activeGroupFileId`, `openGroupFileIds`).

- [ ] **Step 4: Run the tests and make them pass**

Run: `npx vitest run src/__tests__/collab-doc.test.ts src/__tests__/collab-flags.test.ts src/__tests__/collab-identity.test.ts`
Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add frontend/package.json frontend/src/collab frontend/src/utils/vlxFile.ts frontend/src/utils/projectPayload.ts frontend/src/utils/projectLoad.ts frontend/src/store/useEditorStore.ts frontend/src/pages/ProjectByIdPage.tsx frontend/src/__tests__/collab-doc.test.ts frontend/src/__tests__/collab-flags.test.ts frontend/src/__tests__/collab-identity.test.ts
git commit -m "feat(collab): add document schema, seed and identity primitives"
```

---

### Task 4: Frontend REST service and shared project list

**Files:**
- Create: `frontend/src/services/collabService.ts`
- Create: `frontend/src/pages/ProjectsPage.tsx`
- Create: `frontend/src/pages/ProjectsPage.css` (or use existing tokens in `App.css`)
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/components/layout/AppHeader.tsx`
- Test: `frontend/src/__tests__/collab-service.test.ts`

**Interfaces:**
- Consumes: `getApiBase`, `parseVlxFile`, `starterVlxPayload`, `encodeCollaborationSeed`, `collabUiEnabled`/`collabRoutesEnabled`.
- Produces:
  ```ts
  export interface CollabProjectSummary {
    id: string;
    name: string;
    created_at: number;
    last_activity: number;
    online: number;
  }
  export function collabWsBase(apiBase: string, pageUrl: string): string;
  export function collabWsUrl(apiBase: string, projectId: string, pageUrl: string): string;
  export function getCollabWebSocketUrl(projectId: string): string;
  export async function getCollabStatus(): Promise<{ enabled: boolean; max_initial_state_bytes: number }>;
  export async function getProjects(): Promise<CollabProjectSummary[]>;
  export async function getProject(id: string): Promise<CollabProjectSummary>;
  export async function createProject(name: string, initial_state: string): Promise<CollabProjectSummary>;
  export async function renameProject(id: string, name: string): Promise<CollabProjectSummary>;
  export async function deleteProject(id: string): Promise<void>;
  ```

- [ ] **Step 1: Write the failing URL test**

Create `frontend/src/__tests__/collab-service.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { collabWsBase, collabWsUrl } from '../services/collabService';

describe('collab WebSocket URLs', () => {
  it('resolves a relative API base against the page origin', () => {
    expect(collabWsBase('/api', 'http://localhost:5173/projects/abc'))
      .toBe('ws://localhost:5173/api/collab/ws');
    expect(collabWsUrl('/api', 'abc', 'http://localhost:5173/projects/abc'))
      .toBe('ws://localhost:5173/api/collab/ws/abc');
  });
  it('keeps an absolute backend host and switches to wss on https', () => {
    expect(collabWsUrl('http://127.0.0.1:8001/api', 'abc', 'http://localhost:5173/'))
      .toBe('ws://127.0.0.1:8001/api/collab/ws/abc');
    expect(collabWsUrl('/api/', 'abc', 'https://velxio.test/projects'))
      .toBe('wss://velxio.test/api/collab/ws/abc');
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npx vitest run src/__tests__/collab-service.test.ts`
Expected: module-not-found.

- [ ] **Step 3: Implement the service**

Use the existing axios pattern (`withCredentials: true`, request interceptor setting `getApiBase()`). The service functions call these paths relative to the `/api` base:

- `GET /collab/status`
- `GET /collab/projects`
- `POST /collab/projects`
- `GET /collab/projects/{id}`
- `PATCH /collab/projects/{id}`
- `DELETE /collab/projects/{id}`

`collabWsBase` builds a `URL` from `apiBase` (resolved against `pageUrl`), swaps `http`/`https` for `ws`/`wss`, strips trailing slashes, and appends `/collab/ws`. `collabWsUrl` appends `encodeURIComponent(projectId)` to the base. `getCollabWebSocketUrl` calls `collabWsBase` with `window.location.href`.

- [ ] **Step 4: Implement the list page and routes**

`ProjectsPage.tsx`:

- Fetch list on mount, on `focus`, and every 10 s; cancel the interval on unmount.
- Show name, `N online`, relative last-edited time, Open / Rename / Delete. Delete uses the existing message dialog or a local confirmation.
- `New project`: a small dialog with a name; `createProject(name, encodeCollaborationSeed(starterVlxPayload(), name))`; navigate to `/projects/${id}`.
- `Import .vlx`: file input → `parseVlxFile` → prefill the name from `payload.name` or the filename → `createProject` → navigate.
- Before create/import, fetch `getCollabStatus()` and show a clear message if `initial_state.length` (base64) exceeds `max_initial_state_bytes`; do not send an oversized body.
- Show the access warning: “Anyone who can open this server can view, edit and delete these projects.”
- `useSEO` with `noindex`.
- Handle loading, error, empty, and backend-disabled states.

`App.tsx`: register `projects` and `projects/:id` only when `collabRoutesEnabled(import.meta.env)`; `/` redirects to `/projects` when `collabUiEnabled`, else `/editor`. The project detail route can be a placeholder until Task 5; render a simple “Opening…” shell or the list with an error, but do not import a missing page.

`AppHeader.tsx`: add a “Projects” link when `collabUiEnabled`; keep the existing nav order and `localize`.

- [ ] **Step 5: Run tests, lint, and commit**

Run: `npx vitest run src/__tests__/collab-service.test.ts && npm run lint`
Expected: pass.

```bash
git add frontend/src/services/collabService.ts frontend/src/pages/ProjectsPage.tsx frontend/src/pages/ProjectsPage.css frontend/src/App.tsx frontend/src/components/layout/AppHeader.tsx frontend/src/__tests__/collab-service.test.ts
git commit -m "feat(collab): add shared project list and REST client"
```

---

### Task 5: Frontend live session and code sync

**Files:**
- Create: `frontend/src/store/useCollabStore.ts`
- Create: `frontend/src/collab/session.ts`
- Create: `frontend/src/collab/collabTextBinding.ts`
- Create: `frontend/src/lib/collabFileWriter.ts`
- Create: `frontend/src/collab/collabCursors.css`
- Create: `frontend/src/pages/CollabProjectPage.tsx`
- Modify: `frontend/src/components/editor/CodeEditor.tsx`
- Modify: `frontend/src/store/useEditorStore.ts` (content setters call `writeCollabFileContent`)
- Modify: `frontend/src/App.tsx` (render `CollabProjectPage`)
- Test: `frontend/src/__tests__/collab-binding.test.ts`

**Interfaces:**
- Consumes: Task 3 `readDocToWorkspace`, `hydrateCollabFiles`, `getDisplayName`; Task 4 `getProject`, `getCollabWebSocketUrl`.
- Produces:
  ```ts
  export interface CollabSession {
    projectId: string;
    doc: Y.Doc;
    provider: WebsocketProvider;
    awareness: Awareness;
  }
  export async function connectCollabSession(projectId: string, displayName: string, opts?: { timeoutMs?: number }): Promise<CollabSession>;
  export function destroyCollabSession(session: CollabSession): void;

  export interface CollabState {
    projectId: string | null;
    projectName: string;
    status: 'idle' | 'connecting' | 'live' | 'reconnecting' | 'error';
    error: string | null;
    schemaVersion: number;
    doc: Y.Doc | null;
    provider: WebsocketProvider | null;
    awareness: Awareness | null;
    setProject(projectId: string, name: string, doc: Y.Doc, provider: WebsocketProvider, awareness: Awareness): void;
    setStatus(status: CollabState['status']): void;
    setError(error: string | null): void;
    reset(): void;
  }
  export const useCollabStore = create<CollabState>(...);

  export interface CollabTextBindingOptions {
    ytext: Y.Text;
    model: editor.ITextModel;
    editor: editor.IStandaloneCodeEditor;
    awareness: Awareness;
    monaco: Monaco;
  }
  export class CollabTextBinding {
    constructor(options: CollabTextBindingOptions);
    destroy(): void;
    undo(): void;
    redo(): void;
    canUndo(): boolean;
    canRedo(): boolean;
  }
  export function shouldWriteModelChange(modelValue: string, ytextValue: string, applyingRemote: boolean): boolean;

  export type CollabFileWriter = (groupId: string, fileId: string, content: string) => void;
  export function installCollabFileWriter(writer: CollabFileWriter | null): void;
  export function writeCollabFileContent(groupId: string, fileId: string, content: string): void;
  ```

- [ ] **Step 1: Write the failing binding/writer tests**

Create `frontend/src/__tests__/collab-binding.test.ts`:

```ts
import { afterEach, describe, expect, it } from 'vitest';
import {
  installCollabFileWriter,
  writeCollabFileContent,
} from '../lib/collabFileWriter';
import { shouldWriteModelChange } from '../collab/collabTextBinding';

afterEach(() => installCollabFileWriter(null));

describe('code sync guards', () => {
  it('does not write a model change back while applying a remote edit', () => {
    expect(shouldWriteModelChange('same', 'same', false)).toBe(false);
    expect(shouldWriteModelChange('different', 'same', true)).toBe(false);
    expect(shouldWriteModelChange('different', 'same', false)).toBe(true);
  });

  it('forwards programmatic content through the installed writer', () => {
    const calls: Array<[string, string, string]> = [];
    installCollabFileWriter((g, f, c) => calls.push([g, f, c]));
    writeCollabFileContent('g', 'f', 'x');
    expect(calls).toEqual([['g', 'f', 'x']]);
    installCollabFileWriter(null);
    writeCollabFileContent('g', 'f', 'y');
    expect(calls).toHaveLength(1);
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npx vitest run src/__tests__/collab-binding.test.ts`
Expected: module-not-found.

- [ ] **Step 3: Implement the session, store, and writer**

- `session.ts`: `new Y.Doc()`; `new WebsocketProvider(collabWsBase(getApiBase(), window.location.href), projectId, doc)` (y-websocket appends `/<roomname>`). `collabWsUrl` remains the test-friendly full form.
- Set awareness: `provider.awareness.setLocalStateField('user', { name: displayName, color: colorForName(displayName) })`.
- Wait for sync with a 10 s timeout; reject on timeout. Return the session.
- `destroyCollabSession` calls `provider.destroy()` then `doc.destroy()`.
- `useCollabStore` holds the session pieces and status.
- `collabFileWriter` is the registry from the design.
- `collabTextBinding`: adapt the y-monaco algorithm using the `monaco` namespace from `onMount`. Implement a tiny mutex, relative selections, remote decorations, `applyingRemote` + `shouldWriteModelChange`, awareness selection set/clear, and a `Y.UndoManager` tracked on the binding origin. Keep the MIT attribution header.
- `collabCursors.css`: `.yRemoteSelection`, `.yRemoteSelectionHead` and a way to set per-client colors (the binding sets a CSS custom property or inline style).

- [ ] **Step 4: Implement `CollabProjectPage` and `CodeEditor` integration**

`CollabProjectPage`:

1. `getProject(id)`; 404 → error state; `getCollabStatus()` disabled → panel.
2. `getDisplayName() ?? 'Guest'` for now (Task 8 adds the modal).
3. `connectCollabSession`; set the collab store.
4. On sync: `readDocToWorkspace(doc)`; check schema version; `loadProjectState({boards, fileGroups: {}, folderGroups: {}, components, wires, activeBoardId})` (default options for now; Task 7 adds the no-seed options); then `hydrateCollabFiles(ws.fileGroups, ws.folderGroups, activeGroupId, activeFileId)`, where `activeGroupId = ws.boards.find(b => b.id === ws.activeBoardId)?.activeFileGroupId ?? Object.keys(ws.fileGroups)[0]` and `activeFileId = ws.fileGroups[activeGroupId]?.[0]?.id ?? null`. Start bridges in Tasks 6/7.
5. Install the programmatic content writer before rendering the editor:
   ```ts
   installCollabFileWriter((groupId, fileId, content) => {
     const file = useEditorStore.getState().fileGroups[groupId]?.find((f) => f.id === fileId);
     if (!file) return;
     const text = ensureCollabFile(doc, file, groupId);
     if (text.toString() !== content) {
       doc.transact(() => { text.delete(0, text.length); text.insert(0, content); }, 'velxio-store');
     }
   });
   ```
   Uninstall it on cleanup.
6. Render `<EditorPage />` after hydration; before that, “Joining project…”.
7. Cleanup: uninstall the writer, stop bridges, destroy session, reset store, reset the workspace to the starter via `loadProjectState`/`NewProjectDialog` helper.
8. `beforeunload` when the provider is disconnected.

`CodeEditor.tsx`:

- Read `useCollabStore`.
- In `onMount(ed, monaco)`, set the instance and store the monaco namespace.
- Add an effect keyed by `instance`, `activeFileId`, session: skip the read-only `libraries.json` view (`manifestViewBoardId`); otherwise ensure the file (use `ensureCollabFile` helper; if `fileTexts.has(id)` use as-is, else create meta+text seeded from the store), create the binding, install undo/redo commands that call the binding, dispose on cleanup.
- While collab, pass `defaultValue` instead of `value`; keep `key={activeFileId}`.
- On binding destroy, clear awareness `selection`.

- [ ] **Step 5: Run tests, lint, and commit**

Run: `npx vitest run src/__tests__/collab-binding.test.ts && npm run lint`
Expected: pass.

```bash
git add frontend/src/store/useCollabStore.ts frontend/src/collab/session.ts frontend/src/collab/collabTextBinding.ts frontend/src/lib/collabFileWriter.ts frontend/src/collab/collabCursors.css frontend/src/pages/CollabProjectPage.tsx frontend/src/components/editor/CodeEditor.tsx frontend/src/store/useEditorStore.ts frontend/src/App.tsx frontend/src/__tests__/collab-binding.test.ts
git commit -m "feat(collab): add live session and concurrent code editing"
```

---

### Task 6: Frontend file tree sync

**Files:**
- Create: `frontend/src/collab/fileBridge.ts`
- Modify: `frontend/src/store/useEditorStore.ts` (remote file actions)
- Modify: `frontend/src/pages/CollabProjectPage.tsx` (start/stop the bridge)
- Test: `frontend/src/__tests__/collab-file-bridge.test.ts`

**Interfaces:**
- Consumes: Task 3 map names/`WorkspaceFile`, Task 5 session.
- Produces:
  ```ts
  export interface EditorSnapshot {
    groups: Record<string, WorkspaceFile[]>;
    folders: Record<string, string[]>;
  }
  export function readEditorSnapshot(): EditorSnapshot;
  export function readDocEditorSnapshot(doc: Y.Doc): EditorSnapshot;
  export function syncEditorSnapshotToDoc(doc: Y.Doc, previous: EditorSnapshot, current: EditorSnapshot): void;
  export function applyDocEditorSnapshot(doc: Y.Doc, previous: EditorSnapshot): void;
  export function startFileBridge(doc: Y.Doc): () => void;
  ```
- Store actions:
  ```ts
  ensureFileGroup(groupId: string): void;
  applyRemoteFileAdd(file: WorkspaceFile, groupId: string, order: number): void;
  applyRemoteFileUpdate(fileId: string, patch: { name?: string; groupId?: string; order?: number }): void;
  applyRemoteFileRemove(fileId: string): void;
  applyRemoteFolders(groupId: string, folders: string[]): void;
  applyRemoteFileContent(groupId: string, fileId: string, content: string): void;
  ```

- [ ] **Step 1: Write the failing file-bridge tests**

Create `frontend/src/__tests__/collab-file-bridge.test.ts`:

```ts
import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { useEditorStore } from '../store/useEditorStore';
import {
  applyDocEditorSnapshot,
  readDocEditorSnapshot,
  readEditorSnapshot,
  syncEditorSnapshotToDoc,
} from '../collab/fileBridge';

const file = (id: string, name: string, content = '') => ({ id, name, content, modified: false });

beforeEach(() => {
  useEditorStore.setState({
    fileGroups: { g: [file('f1', 'sketch.ino', 'old')] },
    folderGroups: { g: [] },
    files: [file('f1', 'sketch.ino', 'old')],
    activeFileId: 'f1',
    openFileIds: ['f1'],
    activeGroupId: 'g',
    activeGroupFileId: { g: 'f1' },
    openGroupFileIds: { g: ['f1'] },
  });
});

describe('file bridge', () => {
  it('writes local add/rename/delete and folders to the doc', () => {
    const doc = new Y.Doc();
    const before = readEditorSnapshot();
    useEditorStore.setState({
      fileGroups: { g: [file('f1', 'renamed.ino', 'old'), file('f2', 'new.h', '// h')] },
      folderGroups: { g: ['lib'] },
    });
    syncEditorSnapshotToDoc(doc, before, readEditorSnapshot());
    expect(doc.getMap('fileMeta').has('f2')).toBe(true);
    expect(doc.getMap<Y.Text>('fileTexts').get('f2')!.toString()).toBe('// h');
    expect(JSON.parse(doc.getMap<string>('fileMeta').get('f1')!)).toMatchObject({ name: 'renamed.ino' });
    expect(JSON.parse(doc.getMap<string>('folders').get('g')!)).toEqual(['lib']);
  });

  it('applies remote add/rename/delete to the store', () => {
    const doc = new Y.Doc();
    doc.transact(() => {
      doc.getMap('fileMeta').set('f2', JSON.stringify({ name: 'new.h', groupId: 'g', order: 1 }));
      doc.getMap<Y.Text>('fileTexts').set('f2', new Y.Text('// h'));
    });
    applyDocEditorSnapshot(doc, readEditorSnapshot());
    expect(useEditorStore.getState().fileGroups.g.some((f) => f.id === 'f2')).toBe(true);
    expect(useEditorStore.getState().fileGroups.g.find((f) => f.id === 'f2')!.content).toBe('// h');
  });

  it('mirrors remote content for a non-open file', () => {
    const doc = new Y.Doc();
    doc.transact(() => {
      doc.getMap('fileMeta').set('f1', JSON.stringify({ name: 'sketch.ino', groupId: 'g', order: 0 }));
      doc.getMap<Y.Text>('fileTexts').set('f1', new Y.Text('remote'));
    });
    applyDocEditorSnapshot(doc, { groups: {}, folders: {} });
    expect(useEditorStore.getState().fileGroups.g[0].content).toBe('remote');
  });
});
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npx vitest run src/__tests__/collab-file-bridge.test.ts`
Expected: module-not-found.

- [ ] **Step 3: Implement the bridge and store actions**

- `readEditorSnapshot` reads `fileGroups`/`folderGroups`.
- `syncEditorSnapshotToDoc`: diff by group/file id; add `fileMeta` + `fileTexts` in one transaction; update name/groupId/order; delete removed entries; write folders JSON; skip content writes (the writer/binding owns content).
- `readDocEditorSnapshot`: parse `fileMeta` and read `fileTexts`; sort by `order` then name.
- `applyDocEditorSnapshot`: for each added/removed/changed file, call the new store actions; update content via `applyRemoteFileContent` without invoking the writer; folders.
- `startFileBridge`: subscribe to `useEditorStore`, debounce 250 ms, call `syncEditorSnapshotToDoc`; observe `fileMeta`/`fileTexts`/`folders` and call `applyDocEditorSnapshot` with `applyingRemote` handling; return cleanup.
- Store actions: ensure group exists; add with exact id; rename/regroup; remove and close tab; folders; content both flat and group.

- [ ] **Step 4: Run tests, lint, and commit**

Run: `npx vitest run src/__tests__/collab-file-bridge.test.ts && npm run lint`
Expected: pass.

```bash
git add frontend/src/collab/fileBridge.ts frontend/src/store/useEditorStore.ts frontend/src/pages/CollabProjectPage.tsx frontend/src/__tests__/collab-file-bridge.test.ts
git commit -m "feat(collab): sync the file tree in real time"
```

---

### Task 7: Frontend circuit sync

**Files:**
- Create: `frontend/src/collab/circuitBridge.ts`
- Modify: `frontend/src/store/useSimulatorStore.ts` (`addBoard`/`loadProjectState` options, `livePropertyKeys`, `applyRemoteComponentProps`)
- Modify: `frontend/src/pages/CollabProjectPage.tsx` (no-seed hydration; start bridge after first rAF)
- Test: `frontend/src/__tests__/collab-circuit-bridge.test.ts`

**Interfaces:**
- Consumes: `serialiseBoard`/`serialiseBoardAssets`, `sanitiseComponentProperties`/`mergeRemoteComponentProps`, session.
- Produces:
  ```ts
  export interface CircuitSnapshot {
    boards: BoardInstance[];
    components: CollabComponent[];
    wires: Wire[];
  }
  export function readCircuitSnapshot(): CircuitSnapshot;
  export function syncCircuitSnapshotToDoc(doc: Y.Doc, previous: CircuitSnapshot, current: CircuitSnapshot): void;
  export function applyCircuitSnapshot(doc: Y.Doc, previous: CircuitSnapshot): void;
  export function startCircuitBridge(doc: Y.Doc): () => void;
  ```
- Store changes:
  ```ts
  addBoard(boardKind: BoardKind, x: number, y: number, explicitId?: string, opts?: { seedProject?: boolean }): string;
  loadProjectState(payload: {...}, opts?: { seedFileGroups?: boolean; seedBoardProjects?: boolean }): void;
  export function livePropertyKeys(componentId: string): ReadonlySet<string>;
  applyRemoteComponentProps(id: string, props: Record<string, unknown>): void;
  ```

- [ ] **Step 1: Write the failing circuit-bridge tests**

Create `frontend/src/__tests__/collab-circuit-bridge.test.ts`:

```ts
import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { useEditorStore } from '../store/useEditorStore';
import { useSimulatorStore } from '../store/useSimulatorStore';
import {
  applyCircuitSnapshot,
  readCircuitSnapshot,
  syncCircuitSnapshotToDoc,
} from '../collab/circuitBridge';

beforeEach(() => {
  useSimulatorStore.setState({ boards: [], components: [], wires: [], history: [], historyIndex: -1 });
  useEditorStore.setState({ fileGroups: {}, folderGroups: {} });
});

const comp = (id: string, x: number, y: number) => ({ id, metadataId: 'led', x, y, properties: { color: 'red' } });

describe('circuit bridge', () => {
  it('writes a local component add/move and skips runtime state', () => {
    const doc = new Y.Doc();
    useSimulatorStore.setState({ components: [comp('c1', 10, 20)] });
    const before = readCircuitSnapshot();
    useSimulatorStore.setState({ components: [comp('c1', 30, 40)] });
    syncCircuitSnapshotToDoc(doc, before, readCircuitSnapshot());
    expect(JSON.parse(doc.getMap<string>('components').get('c1')!)).toMatchObject({ x: 30, y: 40 });

    const beforeState = readCircuitSnapshot();
    useSimulatorStore.getState().updateComponentState('c1', true);
    syncCircuitSnapshotToDoc(doc, beforeState, readCircuitSnapshot());
    expect(JSON.parse(doc.getMap<string>('componentProps').get('c1')!)).toEqual({ color: 'red' });
  });

  it('applies a remote component and clears local circuit undo history', () => {
    const doc = new Y.Doc();
    doc.transact(() => {
      doc.getMap('components').set('c1', JSON.stringify({ id: 'c1', metadataId: 'led', x: 1, y: 2 }));
      doc.getMap('componentProps').set('c1', JSON.stringify({ color: 'blue' }));
    });
    useSimulatorStore.getState().recordAddComponent(comp('c2', 0, 0));
    expect(useSimulatorStore.getState().history.length).toBe(1);
    applyCircuitSnapshot(doc, readCircuitSnapshot());
    expect(useSimulatorStore.getState().components.find((c) => c.id === 'c1')!.properties.color).toBe('blue');
    expect(useSimulatorStore.getState().history).toHaveLength(0);
  });

  it('does not add a wire whose component is missing', () => {
    const doc = new Y.Doc();
    doc.getMap('wires').set('w1', JSON.stringify({
      id: 'w1', start: { componentId: 'missing', pinName: 'A', x: 0, y: 0 },
      end: { componentId: 'missing2', pinName: 'B', x: 1, y: 1 }, waypoints: [], color: '#fff',
    }));
    applyCircuitSnapshot(doc, readCircuitSnapshot());
    expect(useSimulatorStore.getState().wires).toHaveLength(0);
  });

  it('adds a remote board without seeding default files', () => {
    const doc = new Y.Doc();
    doc.getMap('boards').set('b1', JSON.stringify({
      id: 'b1', boardKind: 'arduino-uno', x: 1, y: 2, activeFileGroupId: 'group-b1',
    }));
    applyCircuitSnapshot(doc, { boards: [], components: [], wires: [] });
    expect(useSimulatorStore.getState().boards.find((b) => b.id === 'b1')).toBeTruthy();
    expect(useEditorStore.getState().fileGroups['group-b1']).toEqual([]);
  });
});
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npx vitest run src/__tests__/collab-circuit-bridge.test.ts`
Expected: module-not-found.

- [ ] **Step 3: Implement store seams and the bridge**

- `addBoard(..., opts)`: default `seedProject=true`; when false, call `createEmptyFileGroup('group-'+id)` instead of `createFileGroup(..., seedMode)` and skip `defaultLibraries`.
- `loadProjectState(payload, opts)`: default both true; pass `seedProject: opts.seedBoardProjects` to `addBoard`; skip `replaceFileGroups` when `seedFileGroups` is false.
- Export `livePropertyKeys` (copy the internal live keys into a new `Set`).
- `applyRemoteComponentProps`: merge current live keys + `state` + boolean `value` + remote props; call `updateComponent`.
- `circuitBridge`:
  - `readCircuitSnapshot` maps boards through `serialiseBoard`, components through `{id, metadataId, x, y}`, wires as-is.
  - `syncCircuitSnapshotToDoc`: compare per entity; write `boards`/`boardAssets`/`components`/`componentProps`/`wires` JSON; compare to the current Yjs value and skip equal writes; delete removed keys.
  - `applyCircuitSnapshot`: set `applyingRemote`; apply boards → components → wires; `addBoard(..., { seedProject:false })`; `updateBoard`; `addComponent`; `applyRemoteComponentProps`; wires only if both endpoints exist; call `clearHistory()` once if anything changed; unset flag.
  - `startCircuitBridge`: subscribe to `useSimulatorStore`, early-return if `boards`/`components`/`wires` references are unchanged, debounce 120 ms, flush on `pagehide`; observe the three maps and apply remote changes immediately.

- [ ] **Step 4: Update `CollabProjectPage` hydration**

- Pass `{ seedFileGroups: false, seedBoardProjects: false }` to `loadProjectState`.
- Start the circuit bridge after the first `requestAnimationFrame` so the deferred wire recalculation is the baseline, not an edit.

- [ ] **Step 5: Run tests, lint, and commit**

Run: `npx vitest run src/__tests__/collab-circuit-bridge.test.ts && npm run lint`
Expected: pass.

```bash
git add frontend/src/collab/circuitBridge.ts frontend/src/store/useSimulatorStore.ts frontend/src/pages/CollabProjectPage.tsx frontend/src/__tests__/collab-circuit-bridge.test.ts
git commit -m "feat(collab): sync boards, components and wires"
```

---

### Task 8: Presence, editor chrome, and shared-project guardrails

**Files:**
- Create: `frontend/src/lib/collabGuard.ts`
- Create: `frontend/src/components/collab/CollabNameModal.tsx`
- Create: `frontend/src/components/collab/CollabPresence.tsx`
- Create: `frontend/src/components/collab/CollabStatus.tsx`
- Create: `frontend/src/components/collab/collab.css`
- Modify: `frontend/src/components/editor/EditorMenuBar.tsx`
- Modify: `frontend/src/components/editor/FileExplorer.tsx`
- Modify: `frontend/src/pages/EditorPage.tsx`
- Modify: `frontend/src/pages/CollabProjectPage.tsx` (name modal before connect)
- Modify: `frontend/src/lib/proSaveAction.ts` (export name uses the collab project name)
- Test: `frontend/src/__tests__/collab-guard.test.ts`

**Interfaces:**
- Consumes: `useCollabStore`, `getDisplayName`/`setDisplayName`, `normaliseDisplayName`.
- Produces:
  ```ts
  export type SharedWorkspaceAction = 'new' | 'import' | 'example' | 'restore';
  export function blocksSharedWorkspace(action: SharedWorkspaceAction, collabActive: boolean): boolean;
  ```
- UI components: `CollabNameModal({ onConfirm })`, `CollabPresence({ users })`, `CollabStatus({ status })`.

- [ ] **Step 1: Write the failing guard test**

Create `frontend/src/__tests__/collab-guard.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { blocksSharedWorkspace } from '../lib/collabGuard';

describe('shared project guard', () => {
  it('blocks destructive workspace replacement while collab is active', () => {
    for (const action of ['new', 'import', 'example', 'restore'] as const) {
      expect(blocksSharedWorkspace(action, true)).toBe(true);
      expect(blocksSharedWorkspace(action, false)).toBe(false);
    }
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npx vitest run src/__tests__/collab-guard.test.ts`
Expected: module-not-found.

- [ ] **Step 3: Implement the UI and guards**

- `collabGuard.ts`: one function, `collabActive && (action === 'new' || ...)`.
- `CollabNameModal`: a modal with a text input, validation via `normaliseDisplayName`, confirm/cancel (cancel disables the project page).
- `CollabPresence`/`CollabStatus`: awareness states excluding self, count, color chips, Live/Connecting/Reconnecting.
- `EditorMenuBar`: show project name (click to rename via `renameProject`), presence, status, Copy link, Back to projects. Use the existing menu bar styles. On mobile, `EditorPage` renders a compact name + presence count in the mobile tab bar.
- `FileExplorer`: add a `collab?: boolean` prop; suppress modified dots and show “Live”; Save label “Export .vlx”. `EditorPage` passes it.
- `proSaveAction.ts`: when a collab project is open, pass its name to `triggerDownloadVlx({ name })`; keep the `.vlx` download as the only Save action.
- `EditorMenuBar`: when collab is enabled and no project is open, add a “Create project” File-menu action that calls `createProject(name, encodeCollaborationSeed(buildVlxPayload({ name }), name))` and navigates to `/projects/:id`.
- `EditorPage`:
  - `handleNewClick`, `importProjectFile`, example loading and `restoreStashedWorkspace` call `blocksSharedWorkspace`; “New workspace” inside a project navigates to `/projects?new=1` (or shows a message) instead of clearing. Save remains the `.vlx` export and is never blocked.
  - Example links/import: leave the project or create a new project; never `loadProjectState` into the shared workspace.
- `CollabProjectPage`: require a display name before connecting; on confirm, `setDisplayName` and connect. On unmount, reset the workspace to the starter after destroying the session, so `/editor` is a clean scratch pad. Do **not** put this reset in `EditorPage` — it is also used by examples and scratch editing.

- [ ] **Step 4: Run tests, lint, and commit**

Run: `npx vitest run src/__tests__/collab-guard.test.ts && npm run lint`
Expected: pass.

```bash
git add frontend/src/lib/collabGuard.ts frontend/src/lib/proSaveAction.ts frontend/src/components/collab frontend/src/components/editor/EditorMenuBar.tsx frontend/src/components/editor/FileExplorer.tsx frontend/src/pages/EditorPage.tsx frontend/src/pages/CollabProjectPage.tsx frontend/src/__tests__/collab-guard.test.ts
git commit -m "feat(collab): add presence, project chrome and shared-workspace guards"
```

---

### Task 9: Deployment, documentation, and end-to-end verification

**Files:**
- Verify: `backend/requirements.txt` (Task 1 added the pycrdt packages)
- Modify: `docker/nginx.conf`
- Modify: `docker/entrypoint.sh`
- Modify: `frontend/vite.config.ts`
- Modify: `.gitignore`, `.env.example`
- Modify: `README.md`, `docs/ARCHITECTURE.md`, `CLAUDE.md`
- Modify: `frontend/src/i18n/locales/*.json` (English keys; other locales fall back)
- Modify: `frontend/public/sitemap.xml`? No — verify `/projects` is absent.
- Modify: `frontend/scripts/prerender-seo.mjs` only if its route list includes `/projects` (it should not).

- [ ] **Step 1: Add runtime/deployment configuration**

- `backend/requirements.txt`: confirm the three pycrdt packages added in Task 1 are present.
- `docker/nginx.conf`: add the upgrade-aware `/api/collab/ws/` location before `/api/`, and `client_max_body_size 64m;` in the server block.
- `frontend/vite.config.ts`: `ws: true` on the `/api` proxy. If the build pulls in the Node `ws` package, alias `ws` to an empty module.
- `docker/entrypoint.sh`: keep the single-worker `uvicorn` invocation and add an explicit `--ws-max-size 16777216` so large Yjs messages do not hit a future default; document why.
- `.gitignore`: add `backend/data/`.
- `.env.example`: document `VELXIO_COLLAB`, `COLLAB_DATA_DIR` (defaults to `$DATA_DIR/collab`), and note `VITE_COLLAB` is build-time.

- [ ] **Step 2: Update docs and UI strings**

- README: collaboration section (no auth, shared list, single-worker, data dir, backup, disable, trusted-network warning).
- Update the “OSS is stateless” claims in README/ARCHITECTURE/CLAUDE to “stateless by default, optional collab persistence”.
- i18n: add English keys for Projects, New project, Import .vlx, Joining project, Reconnecting, Display name, Export .vlx, and the access warning; other locales fall back.
- Confirm `/projects` is not in `sitemap.xml` or the prerender route list; both pages use `noindex`.

- [ ] **Step 3: Run the full automated verification**

Run from the repo root:

```bash
pytest test/backend/unit/test_collab_api.py test/backend/unit/test_collab_rooms.py -v
```

Run from `frontend/`:

```bash
npx vitest run src/__tests__/collab-doc.test.ts src/__tests__/collab-flags.test.ts src/__tests__/collab-identity.test.ts src/__tests__/collab-service.test.ts src/__tests__/collab-binding.test.ts src/__tests__/collab-file-bridge.test.ts src/__tests__/collab-circuit-bridge.test.ts src/__tests__/collab-guard.test.ts
npm run lint
npm run build:docker
```

Expected: all commands pass. `npm run build:docker` must not fail on `ws` resolution or Monaco. Before merging, also run the full suites (`pytest` from the repo root and `npm test` from `frontend/`); if the full frontend suite is too slow for the session, at minimum run the collab files plus `npm run lint` and note the skipped command in the PR.

- [ ] **Step 4: Manual two-profile acceptance**

Use two browser profiles (not two tabs; they share `localStorage`):

1. Both open `/projects`; both see the same list.
2. Create a project in profile A; profile B sees it within 10 s or on focus.
3. Open it in both. Type in the same file simultaneously; both texts survive and both cursors/names appear.
4. Drag two different components; both moves appear. Move the same component; it settles on one position.
5. Add/rename/delete a file in A; B updates.
6. Type and immediately close A's tab; reopen; the last keystrokes are present.
7. Refresh both; everything is still there. Restart the backend; refresh; still there.
8. Export `.vlx` and import it as a new project; board options/SPIFFS survive.
9. Compile/run independently in both profiles.
10. Delete the project while B has it open; B gets a clear disconnect/back-to-projects path.
11. In a pro build (`VITE_PRO_BUILD=true`) and a desktop build (`VITE_DESKTOP=true`), `/projects` is not registered and the root flow is unchanged.
12. In a collab project, have A type and B move a component; then in B right-click Undo/Redo (and the Edit menu, and Ctrl/Cmd+Z). B’s undo must never revert A’s code or circuit edits.

- [ ] **Step 5: Commit**

```bash
git add docker/nginx.conf docker/entrypoint.sh frontend/vite.config.ts .gitignore .env.example README.md docs/ARCHITECTURE.md CLAUDE.md frontend/src/i18n/locales
git commit -m "chore(collab): wire deployment, docs and verification"
```

---

## Plan self-check

- **Spec coverage:** catalog/REST (Task 1), rooms/persistence/flush/origin (Task 2), document model/seed/hydrate/identity (Task 3), list UI/routes/service (Task 4), session/code binding/undo/writer (Task 5), file tree (Task 6), circuit sync (Task 7), presence/chrome/guards (Task 8), deployment/docs/acceptance (Task 9).
- **Review Focus:** concurrent text (Task 3 + Task 5), disconnect/eviction (Task 2), runtime noise (Task 7), destructive actions (Task 8), pro/desktop/missing deps (Tasks 1, 2, 4).
- **Type consistency:** `CollabComponent`, `WorkspaceFile`, `EditorSnapshot`, `CircuitSnapshot`, `collabWsBase`/`collabWsUrl`, and the store action names are defined once and reused.
