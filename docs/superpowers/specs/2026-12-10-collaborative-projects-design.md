# Collaborative Projects — Design

- **Date:** 2026-12-10
- **Status:** Proposed
- **Scope:** OSS Velxio (this repository)

## Intent

Velxio currently behaves like a single-user desktop tool: the OSS image has no
accounts, no project database, and no server-side persistence. A user either
downloads a `.vlx` file or loses the workspace on refresh.

We want one shared Velxio server where:

- everyone who can open the server sees the same project list;
- anyone can create, open, rename and delete any project;
- projects are saved on the server automatically — there is no Save button to
  forget;
- several people can have the same project open at once;
- code and circuit edits appear live for everyone in that project;
- concurrent code editing is real: two people can type in the same file and
  both sets of keystrokes survive;
- a display name is the only identity. No accounts, no passwords, no
  per-project permissions.

This is the collaboration layer people expect from a Google-Docs-style editor,
applied to a Velxio workspace.

## Goals

1. **Server-owned project list.** `GET /api/collab/projects` returns every
   project on the server, for every user. No per-user filtering.
2. **Automatic persistence.** Every accepted edit is persisted; refreshing,
   closing the tab, or restarting the server loses nothing.
3. **Live code sync.** Character-level merging via a CRDT (`Yjs`), with remote
   cursors and selections in Monaco.
4. **Live circuit sync.** Boards, components, wires, positions, rotations,
   properties, file groups and folders update in every open client.
5. **Presence.** Everyone in a project sees the other participants' display
   names and connection state.
6. **No login.** A name prompt on first use, stored in `localStorage`.
7. **Safe defaults.** Import/export of `.vlx`, examples, compile/run, and all
   existing single-user workflows keep working.

## Non-goals

- Authentication, authorization, private projects, invites, roles, or per-user
  project lists.
- Chat, comments, voice, or video.
- Canvas pointer avatars (remote mouse cursors on the circuit). Code cursors
  are in scope; circuit pointer presence is not.
- Undo that spans users. Undo is local to the person who made the edit.
- Multi-server / horizontal scaling. The first version assumes one backend
  process.
- Offline editing as a first-class mode. Yjs keeps local changes and replays
  them on reconnect, but there is no service-worker/offline UI.
- A file-upload backend. Existing SD-card/SPIFFS payloads continue to travel
  inside the project document exactly as they do today.

## Anti-goals

- Silent loss of anyone's keystrokes or circuit edits.
- A save workflow that depends on the user remembering to press something.
- Letting one participant's undo erase another participant's work.
- Making the existing `.vlx` export/import or example flows unusable.

## Constraints

- The OSS backend is FastAPI + Python 3.12, deployed as a single `uvicorn`
  process behind nginx (`docker/entrypoint.sh`).
- nginx terminates the public HTTP port and proxies `/api/` to the backend; the
  new WebSocket endpoint needs its own upgrade-aware `location`.
- The Docker runtime image is `python:3.12-slim`; there is no Node.js runtime.
  Any server-side collaboration dependency must be installable with `pip`.
- The frontend is React 19 + Vite + Zustand. Monaco is already the code editor.
- Project state is split across `useEditorStore` (files/groups/folders) and
  `useSimulatorStore` (boards/components/wires).
- OSS has no `useAuthStore`, no `/api/projects` backend, and no SQLAlchemy. The
  private pro overlay owns those; this feature must not depend on them.
- The existing `useAutoSaveProject` hook is a skeleton whose implementation is
  installed by the pro overlay. It must remain idle in OSS.
- Routes registered by the pro overlay are merged at runtime. This design uses
  `/projects` and `/projects/:id`; the pro overlay uses `/project/:id` (singular),
  so the two do not collide.

## Approaches considered

### A. Yjs + a Python CRDT server (chosen)

Every project is a Yjs document. Monaco binds to a `Y.Text` per file. Circuit
entities live in Yjs maps. The FastAPI app hosts `pycrdt-websocket`, and
`pycrdt-store` writes every update to SQLite. A small REST layer owns the shared
project list.

**Why it wins:** it is the only approach that gives real concurrent text
editing, reconnect/replay, presence and remote cursors without writing a
conflict-resolution engine. The runtime stays Python-only (pycrdt is a wheel),
the current deployment is a single uvicorn worker, and nginx only needs one new
proxy block.

**Trade-off:** a state-diffing bridge is needed between Zustand and Yjs for the
circuit, and the server must understand the "load persisted doc before serving"
step of `pycrdt-websocket`.

### B. Yjs with a Node sidecar

Same browser-side model, but `y-websocket`/Hocuspocus runs as a separate Node
service with its own persistence. Mature, but adds a second runtime, service,
health check, backup target and deployment unit to an image that currently has
no Node. Rejected: more operational surface for the same result.

### C. Custom operation protocol without a CRDT

A hand-written WebSocket protocol with server-ordered patches and per-file
conflict handling. No new dependencies, but character-level merging, reconnect,
presence, cursors and undo are exactly the hard parts. High risk of subtle data
loss. Rejected.

## Architecture

```
Browser A ──┐
            ├── WebSocket /api/collab/ws/<projectId> ──> FastAPI (single worker)
Browser B ──┘                                            │
                                                         ├── pycrdt-websocket room per project
                                                         ├── pycrdt-store (SQLite yupdates)
                                                         └── REST /api/collab/projects
                                                                │
                                                                └── projects.db (names, initial state)

Browser: Y.Doc ── CollabTextBinding (Y.Text per file, in-repo)
              └─ CircuitBridge (Zustand ⇄ Y.Map collections)
              └─ Awareness (name, color, cursor)
```

### Project identity

- Project id: `uuid4().hex` (32 lowercase hex chars).
- URLs: `/projects` (shared list) and `/projects/:id` (open project).
- The WebSocket room name is the project id. y-websocket appends the room name
  to the configured URL.
- No slug, owner, or visibility fields.
- **Name authority:** `projects.db.name` is authoritative; `meta.name` in the
  Yjs document is its live projection. When a room is created (before serving
  clients), the server sets `meta.name` from the DB row if they differ, so a
  rename made while nobody was connected is not reverted by the document.
  `PATCH /projects/{id}` writes the DB first and, if the room is open, also
  writes `meta.name`, which updates every open client live. The editor trusts
  the DB name on first load and then follows `meta.name` for live renames.

### Yjs document schema

The server is deliberately schema-blind: it stores and relays the binary Yjs
document. The schema lives in the frontend.

| Root | Type | Contents |
| --- | --- | --- |
| `meta` | `Y.Map` | `name: string`, `schemaVersion: number` (currently `1`) |
| `fileMeta` | `Y.Map<fileId, string>` | JSON `{ name, groupId, order }` |
| `fileTexts` | `Y.Map<fileId, Y.Text>` | file content, one `Y.Text` per file |
| `folders` | `Y.Map<groupId, string>` | JSON array of empty folder paths |
| `boards` | `Y.Map<boardId, string>` | JSON layout/meta: `id`, `name`, `boardKind`, `x`, `y`, `rotation`, `scale`, `seatedOn`, `activeFileGroupId`, `languageMode`, `serialBaudRate`, `libraries` |
| `boardAssets` | `Y.Map<boardId, string>` | JSON `{ boardOptions, spiffsFiles, sdFiles }` |
| `components` | `Y.Map<componentId, string>` | JSON `{ id, metadataId, x, y }` |
| `componentProps` | `Y.Map<componentId, string>` | JSON sanitised `properties` |
| `wires` | `Y.Map<wireId, string>` | JSON serialised `Wire` |

`meta.schemaVersion` is written by `seedFromVlx` and checked on hydration. A
missing value means version 1. A value greater than the build supports renders
a "This project was created by a newer Velxio" error instead of silently
dropping unknown data; future schema changes add a migration step at the same
place.

Why JSON strings instead of nested `Y.Map`s:

- A single top-level `observe` per collection is enough; no `observeDeep`
  bookkeeping and no partially applied entity state.
- Hot fields are isolated: moving a board writes only `boards`, not the
  potentially multi-megabyte `boardAssets`; moving a component writes only
  `components`, not its SD-card payload in `componentProps`.
- Last-writer-wins per entity/field-group is the right semantic for dragging a
  thing. Two people moving the same component means one wins the position; two
  people changing different components both win. Text is the only place where
  character-level merging is required, and that is a real `Y.Text`.

Runtime-only state is **never** written to the document:

- `BoardInstance` fields such as `running`, `serialOutput`, `compiledProgram`,
  `piBooted`, `wifiStatus`, `bleStatus`, `serialLink`, `serialMonitorOpen`,
  `compiledSourceHash`, `flashRevision`, `wifiRewritten`, `busRelay` and
  `engineMode` are local. Boards are projected through the same serialisable
  shape already used by `utils/projectPayload.ts`.
- Component `properties.state` and boolean `properties.value` are simulation
  outputs and are stripped before comparison/writing. Numeric/string sensor
  properties may sync (they are user input) but only at the bridge's debounce
  rate.
- `activeBoardId`, file selection, open tabs, panel sizes, view mode and
  scroll positions are local to each participant.

### Server: REST API

All routes live under `/api/collab`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/status` | `{ enabled, max_initial_state_bytes }`; lets the SPA hide the feature when the backend flag is off |
| `GET` | `/projects` | All projects: `[{ id, name, created_at, last_activity, online }]`, newest activity first |
| `POST` | `/projects` | Create: `{ name, initial_state }` (base64 Yjs update); returns the project |
| `GET` | `/projects/{id}` | One project: `{ id, name, created_at, last_activity, online }` |
| `PATCH` | `/projects/{id}` | Rename: `{ name }`; updates the DB and, if the room is open, `meta.name` in the live doc |
| `DELETE` | `/projects/{id}` | Remove metadata and stored updates; closes the room if open |

Validation:

- `id`: `^[0-9a-f]{32}$`.
- `name`: trimmed, 1–80 characters. Empty becomes `Untitled project`.
- `initial_state`: required on create, base64, decoded size ≤ 32 MiB. Decode
  and apply it to a throwaway `pycrdt.Doc` inside `try/except`; a malformed
  update returns `400`. Store the decoded bytes as a BLOB. The limit is echoed
  by `GET /status` so the client can reject an oversized snapshot before
  uploading.
- All SQL uses bound parameters; the project id is the only path/DB key.
- Unknown project id returns `404` from both REST and the WebSocket handshake.

`last_activity` comes from the ystore database:
`SELECT MAX(timestamp) FROM yupdates WHERE path = :id`. If the project has never
been edited, it falls back to `created_at`. `online` is the number of connected
clients in the in-memory room, or `0`.

### Server: WebSocket rooms

- Mount (only when enabled):
  `app.mount("/api/collab/ws", ASGIServer(collab_server))`.
- Client URL: `<api-base>/collab/ws/<projectId>`, where `<api-base>` already
  includes `/api` (default `/api`, so the full path is
  `/api/collab/ws/<projectId>`). y-websocket appends the room name.
- Protocol: the standard y-websocket Yjs sync + awareness protocol, handled by
  `pycrdt.websocket`. Import it as `from pycrdt.websocket import ASGIServer,
  WebsocketServer, YRoom` — despite the distribution name `pycrdt-websocket`,
  the module path is `pycrdt.websocket` (verified against 0.16.x).
- Store: `pycrdt-store`'s `SQLiteYStore` takes `path`, not `db_path`, as a
  constructor argument; `db_path` is a class attribute. Use a subclass:
  ```python
  class CollabYStore(SQLiteYStore):
      db_path = str(COLLAB_DATA_DIR / "ystore.db")
      squash_after_inactivity_of = 30
      squash_no_more_often_than = 60
      checkpoint_interval = 100
  ```
  Instantiate with `CollabYStore(path=project_id)`.

Room lifecycle (`CollabWebsocketServer(WebsocketServer)`):

1. `ASGIServer(on_connect=...)` validates the last path segment against
   `^[0-9a-f]{32}$` and the metadata DB before accepting; unknown ids are
   rejected. It also checks the `Origin` header: allow it when it is in the same
   allowlist the CORS middleware uses (dev Vite ports, `FRONTEND_URL`, Tauri
   origins) **or** when its host equals the request's `Host` header (same-origin
   self-hosting by IP or arbitrary hostname). A browser origin that is neither
   is rejected, so a malicious website cannot open a WebSocket to a user's
   LAN/local Velxio server. Non-browser clients may omit `Origin` — there is no
   auth to protect anyway. `get_room()` normalises the same way.
2. Room creation is guarded by one `anyio.Lock` for the whole server (or a
   per-project lock map — small scale makes a single lock acceptable). In the
   lock, if the room is absent:
   - Create a `YRoom(ready=False, ystore=CollabYStore(path=project_id))`.
   - **Load before serve.** `YRoom` does *not* replay its ystore into the
     in-memory doc automatically. Use a short-lived reader:
     ```python
     async with CollabYStore(path=project_id) as reader:
         try:                       # INSIDE the async-with body
             await reader.apply_updates(room.ydoc)
         except YDocNotFound:
             if initial_state := metadata.initial_state(project_id):
                 room.ydoc.apply_update(initial_state)
     ```
     Catch `YDocNotFound` **inside** the `async with` body. `BaseYStore` runs
     its database task in an anyio task group; an exception that escapes the
     body is wrapped in an `ExceptionGroup` by `__aexit__`, so an `except
     YDocNotFound` around the whole `async with` does **not** match (verified
     against pycrdt-store 0.1.5). Catching inside the body lets the context exit
     normally.
     If a stored update is corrupt, log it and reject the room rather than
     silently starting from an empty document. A `doc_load_failed` flag makes
     `on_connect` reject with a clear client error and keeps the stored data for
     operator recovery.
   - If the DB name differs from `meta.name`, set it with
     `room.ydoc.get("meta", type=Map)["name"] = db_name`. pycrdt's API is
     `Doc.get(name, type=...)`; there is no `get_map`/`get_text` (verified
     against pycrdt 0.14.13). This happens before `ready`, so all clients see
     the authoritative name.
   - Set `room.ready = True`, then `await self.start_room(room)`.
3. **Do not use the base class's immediate auto-clean.** Set
   `auto_clean_rooms=False` and run a sweeper task (every 15 s) that deletes
   rooms with zero clients after a 60 s grace period. This lets pending SQLite
   writes finish and lets a refresh/reconnect reuse the room.
4. **Flush before eviction.** `YRoom.stop()` cancels pending tasks, including
   queued ystore writes. Before removing an idle room (or shutting down), stop
   the room and write the full current doc with a fresh store:
   ```python
   await room.stop()
   async with CollabYStore(path=project_id) as writer:
       await writer.encode_state_as_update(room.ydoc)
   ```
   Then remove it from `rooms`. Hold the same per-project room lock while
   flushing/removing so a reconnecting client cannot create a second room that
   reads the store before the flush lands. This guarantees the last keystroke
   survives even if the client disconnected during the debounce window.
5. On process shutdown (lifespan exit), flush every room the same way before
   stopping the server. On `DELETE /projects/{id}`, flush/stop the room first,
   then delete the ystore rows and the metadata row.
6. On room stop, ensure the room's ystore connection is closed. `YRoom.stop()`
   does not stop its ystore; a small `CollabRoom(YRoom)` subclass should call
   `await self.ystore.stop()` **before** `await super().stop()` (guarded by
   `started.is_set()`; `SQLiteYStore.stop()` raises if never started). Stopping
   the store first closes its SQLite connection cleanly; cancelling the room
   task group first can leave the connection open. The full-doc flush then
   opens a fresh writer.
7. FastAPI lifespan wiring: start the `WebsocketServer` before `yield`, and in
   `finally` call `await collab_server.shutdown()` (flush every room), then
   exit the server context. Do not rely on `WebsocketServer.__aexit__` alone;
   it cancels tasks without a final state flush.

`GET /projects` and room creation both read the same `projects.db`; the ystore
uses a separate `ystore.db` so the two schemas cannot collide.

**Operational constraints:** this design assumes a single uvicorn worker. With
multiple workers, each process has separate in-memory rooms, so clients on
different workers would not see each other live (and the last flush could
overwrite another worker's state). Keep the existing
`uvicorn app.main:app` invocation without `--workers`. If multi-worker is ever
needed, add a Redis-backed room/awareness layer or a single dedicated collab
process; that is a separate project.

### Server: persistence

- `<COLLAB_DATA_DIR>/projects.db` — metadata:
  `projects(id TEXT PRIMARY KEY, name TEXT, created_at REAL, initial_state BLOB)`.
- `<COLLAB_DATA_DIR>/ystore.db` — `pycrdt-store` tables (`yupdates`,
  `ycheckpoints`).
- `COLLAB_DATA_DIR` defaults to `$DATA_DIR/collab` if `DATA_DIR` is set,
  otherwise `backend/data/collab`. Create it at startup (`mkdir -p`).
- The Docker image already mounts `./data:/app/data`, so both files land in the
  existing persistent volume.
- Metadata schema creation is `CREATE TABLE IF NOT EXISTS` with
  `PRAGMA user_version = 1` for future migrations. Open a short-lived
  `sqlite3` connection per operation with `busy_timeout=5000`; wrap blocking
  calls in `anyio.to_thread.run_sync` (or `run_in_threadpool`) from async
  routes so the event loop is not blocked.
- `GET /projects` reads `MAX(timestamp) FROM yupdates` from the ystore DB. Open
  it read-only (`mode=ro` URI) and catch "no such table"/"unable to open" so a
  brand-new deployment lists projects with `last_activity = created_at` rather
  than returning 500.
- `DELETE` flushes/stops the room, then removes the metadata row and
  `DELETE FROM yupdates/ycheckpoints WHERE path = :id`. Backups are a copy of
  the two DB files while the server is stopped (or a SQLite `.backup`).

### Frontend: session lifecycle

`CollabProjectPage` is the route component for `/projects/:id`.

1. Resolve the display name (prompt if absent; trim, strip control characters,
   max 40 chars, default `Guest`).
2. `GET /api/collab/projects/:id`; on 404 show an error page. Also fetch
   `GET /api/collab/status` once and refuse to connect with a clear panel when
   the backend has collaboration disabled.
3. Create `Y.Doc`, `WebsocketProvider(<api-base-as-ws> + '/collab/ws',
   projectId, doc, { connect: true })`. `<api-base-as-ws>` is `getApiBase()`
   with `http(s)` swapped for `ws(s)`; it already ends in `/api`.
4. Wait for the provider's first `sync`, with a 10 s timeout. On timeout or a
   failed handshake, show a retryable error instead of a permanent "Joining…".
   y-websocket's `connection-close`/`status` events drive the reconnecting
   banner; after repeated failures (use `provider.wsUnsuccessfulReconnects` or a
   counter, then `provider.disconnect()`) re-check `GET /projects/:id` — 404
   means the project was deleted, otherwise show an offline/retry state with
   "Back to projects". The server rejects unknown projects at the handshake,
   which the browser surfaces as a generic close; the REST check is what tells
   the user why.
5. Read the doc into the existing stores:
   - `boards`, `components`, `wires` → a `RawProject`-shaped payload →
     `buildLoadPayload()` (move it from `ProjectByIdPage.tsx` to
     `utils/projectLoad.ts` so both callers share it) →
     `useSimulatorStore.loadProjectState(payload, { seedFileGroups: false,
     seedBoardProjects: false })`. The options make `loadProjectState` skip its
     `replaceFileGroups` call and stop `addBoard` from seeding family-default
     files *and* default libraries, so hydration cannot invent data that is not
     in the shared document.
   - files → a new `hydrateCollabFiles(fileGroups, folderGroups, activeGroupId)`
     action that preserves the Yjs file ids and selects the active board's
     group/file. It runs after `loadProjectState` and is the only source of file
     ids during a collab session.
   - `meta.name` → the collab store (after the room creation sync described
     above, so the DB name wins).
6. **Only then** start the bridges. Hydration must not be treated as local
   edits. Start the circuit bridge after the first animation frame (or seed its
   previous-state maps from the post-`requestAnimationFrame` wire
   recalculation) so `loadProjectState`'s deferred `recalculateAllWirePositions`
   is not mistaken for a user edit and echoed back.
7. Render `<EditorPage />`.
8. On unmount: stop bridges, `provider.destroy()`, `doc.destroy()`, clear the
   collab store. The cleanup must be idempotent because React StrictMode in dev
   runs effects twice.

While connecting, render a full-page "Joining project…" state. On a dropped
connection, keep the editor usable and show "Reconnecting — edits will sync
when the connection is back". y-websocket replays local updates on reconnect.
If the page is closed while the provider is disconnected, install a
`beforeunload` guard so closed-tab loss is never silent (v1 does not persist
offline edits across a tab close).

### Frontend: code sync

**Why not `y-monaco`:** this app loads Monaco through `@monaco-editor/react`'s
AMD loader from `public/monaco/vs` (`main.tsx` calls
`loader.config({ paths: { vs: ... } })`). `y-monaco` imports
`monaco-editor/esm/vs/editor/editor.api.js` directly, which creates a second
Monaco instance with its own `Range`/`Selection` classes. Passing an editor from
one instance to a binding from the other is at best fragile and at worst
duplicates ~3 MB of Monaco in the bundle. The design therefore uses an in-repo
binding.

`frontend/src/collab/collabTextBinding.ts` is a small adaptation of the MIT
`y-monaco` algorithm (keep the copyright notice), constructed with the
`Monaco` namespace that `@monaco-editor/react` hands to `onMount`:

```ts
new CollabTextBinding(ytext, model, new Set([editor]), provider.awareness, monaco)
```

It owns the same pieces: relative selections, a mutex around model/Y.Text
updates, remote-selection decorations using `monaco.Range`, and awareness
`selection` updates. No `y-monaco` dependency; add only `yjs`,
`y-websocket` and `y-protocols` (for the `Awareness` type).

Binding lifecycle in `CodeEditor.tsx`:

- `CodeEditor.tsx` reads the active collab session from `useCollabStore`.
- On Monaco `onMount`, if a session is active and the file is a normal editable
  file (not the read-only `libraries.json` view):
  1. `ensureCollabFile(doc, file)`:
     - If `fileTexts.has(fileId)`, use it **as-is**, even when it is empty. An
       empty `Y.Text` means the author deleted the content, not that it needs
       seeding.
     - Otherwise create `fileTexts/<id>` and `fileMeta/<id>` in one transaction,
       seeding the text from the store content (usually empty, or the board's
       default sketch for a newly created group).
  2. Create the binding. Its constructor aligns the model to the `Y.Text` if
     they differ (the known y-monaco behaviour; seeding above prevents the
     "fresh room erases starter code" race).
  3. Dispose the binding on unmount/model change.
- While a binding is active, the Monaco editor is uncontrolled (`defaultValue`),
  so React does not overwrite the CRDT-owned model on every store update. The
  editor is already keyed by file id, so switching files unmounts and rebuilds
  the binding.
- **Echo control.** The Y.Text observer applies remote deltas to the model
  inside the mutex and sets an `applyingRemote` flag. The model's change handler
  writes to Y.Text only when `!applyingRemote` **and** the model value differs
  from `ytext.toString()`; the equality check is a second line of defence if
  Monaco dispatches the change event after the flag is cleared. Without both,
  a remote edit can be applied twice (the classic CRDT/editor feedback bug).
- Local typing → model change → binding writes to `Y.Text` → provider sends.
  `onChange` continues to call `setFileContent`, keeping the compile path
  working. Binding transactions use the binding instance as origin; bridge
  writes use a separate `'velxio-store'` origin so `Y.UndoManager` (tracked
  origins = the binding only) does not treat programmatic/remote-mirrored
  content as the user's undo step.
- Remote typing → `Y.Text` observer → model edit → `onChange` → Zustand.
  Remote selections are rendered by the binding from awareness. On binding
  creation, publish the current selection; on destroy, clear the awareness
  `selection` field so a stale cursor does not linger when switching files.
- Remote cursor styling needs the `yRemoteSelection` / `yRemoteSelectionHead`
  classes and a per-client color variable; add a small CSS file and update the
  color from awareness `user.color`.
- A `fileContentMirror` observes every `fileTexts` entry. When the Zustand
  content differs (remote edit while the file is not open, or the editor is
  hidden in circuit-only view), it writes the text into the store through a new
  `applyRemoteFileContent(groupId, fileId, text)` action. Local Monaco-driven
  updates already match, so the mirror skips them.
- **Programmatic writes must not race the binding.** A debounced "if store
  differs from Y.Text, replace Y.Text" fallback is unsafe: during typing the
  store can lag Y.Text for a tick, and the fallback would overwrite fresh
  keystrokes with stale content. Instead, add a small writer registry
  (`lib/collabFileWriter.ts`, same pattern as `proSaveAction`):
  - The collab session installs `writeCollabFileContent(groupId, fileId,
    content)`.
  - `useEditorStore.setFileContent` / `updateGroupFile` /
    `setGroupFileContent` call it when installed. The writer compares the
    current `Y.Text`; if equal it does nothing (ordinary Monaco typing already
    wrote it), otherwise it replaces the text in a `'velxio-store'`
    transaction. The binding then applies the change to Monaco.
  - Remote application uses `applyRemoteFileContent`, which sets the store
    without calling the writer (a flag/`set` bypass) so it cannot echo.
  - The old debounced store→Y.Text fallback is removed entirely. The file
    bridge only diffs metadata; content flows through the binding (local
    typing) or the writer (programmatic writes) or the mirror (remote
    changes).
- **Undo:** each mounted binding owns a `Y.UndoManager(ytext, { trackedOrigins:
  new Set([binding]) })`. Keyboard Ctrl/Cmd+Z / Shift+Ctrl/Cmd+Z and the app's
  Edit-menu undo/redo commands route to it, so undo is local and never reverts
  another participant's edits. Undo history is per mounted editor (switching
  files starts a fresh local scope).
  - Monaco's native undo stack still receives remote edits. The primary paths
    are intercepted, and the right-click context-menu Undo/Redo path **must
    also be closed before shipping** (verify or replace those actions). If
    Monaco does not let us replace them, disable the editor context menu while
    a collab binding is active and provide a minimal collab context menu
    (copy/paste/format/Yjs undo/redo). Shipping with a native-undo path that
    can revert another participant's work violates the anti-goal; this is the
    one place where a test must prove the anti-goal, not just the happy path.

### Frontend: circuit sync

`CircuitBridge` keeps two views of the same state:

- `Y.Map` collections → the live project document.
- Zustand actions → the running editor/simulator.

**Local → Yjs.** Subscribe to `useSimulatorStore`; the callback first compares
the `boards`/`components`/`wires` array references and returns immediately when
none changed (the store fires on every simulation tick). Schedule one diff pass
every 120 ms while changes are arriving; flush synchronously on `pagehide`. Keep
the previous entity maps by id. Before writing an entity, compare it to the
current Yjs value and skip when equal — this makes echoes from remote-applied
actions harmless and prevents two clients from ping-ponging identical writes.

- `boards`: compare the serialisable projection of each board. Write
  `boards/<id>` when layout/meta changed; write `boardAssets/<id>` only when
  `boardOptions`, `spiffsFiles` or `sdFiles` changed.
- `components`: compare `{ metadataId, x, y }`; write `components/<id>`. Compare
  `sanitiseComponentProperties(id, properties)`; write `componentProps/<id>` only
  when it changed. The sanitiser drops:
  - `state` (GPIO-driven visual state);
  - a boolean `value` (LED/relay state written by `updateComponentState`);
  - every key currently reported by the store's live-sensor bookkeeping for
    that component (`liveSensorProperties`), because `applyLivePropertyChange`
    writes sensor readings into the same `properties` object as authored
    values.

  Everything else is authored and syncs: `rotation`, `color`, `value` when it
  is a string/number the user set, `protocol`, I2C addresses, `sdFiles`, and
  any component-specific setting. `updateComponent()` clears the live record for
  a key when the user changes that key through the property dialog, so a
  deliberate sensor-value edit becomes authored and syncs on the next diff.
  Export a small read-only helper from `useSimulatorStore`
  (`livePropertyKeys(componentId)`) rather than reaching into the module
  private.
- `wires`: compare the full wire JSON; write `wires/<id>`.
- Deletions delete the key from the corresponding map.

No-op guards are essential: simulation updates `properties.state` and board
`serialOutput` thousands of times per second. The projection must compare equal
and produce no Yjs write.

**Yjs → Zustand.** Observe each top-level collection and apply remote changes
immediately:

- `applyingRemote = true` around the whole batch so the local diff ignores
  echoes.
- Apply in dependency order: boards → components → wires. Components must exist
  before a wire that references them is added.
- Boards: `addBoard(kind, x, y, id, { seedProject: false })` for a new id. The
  option creates the runtime and an **empty** `group-<id>` when missing, but
  skips the family-default files *and* the pro `defaultLibraries` seeding;
  `updateBoard()` for existing ids. Strip runtime fields.
  Implementation note: `createFileGroup(groupId, [])` is **not** an empty-group
  call — it treats a zero-length array as "no initial files" and falls back to
  the family defaults. Add an explicit `createEmptyFileGroup(groupId)` (or a
  `{ seed: false }` option) and use it here. The document is
  authoritative for files and libraries: the remote board's real
  group/files/manifest arrive through the file bridge and `boards/<id>`, not
  through `addBoard`'s defaults. Without the option, a receiving client would
  create a phantom `sketch.ino` and a default library manifest, and the bridge
  would write them back, racing the adder's real project.
- Components: `addComponent(component)` (using the current
  `componentProps/<id>` if it already exists, otherwise `properties: {}`),
  `updateComponent(id, { x, y, metadataId })`, `removeComponent(id)`, and a
  dedicated `applyRemoteComponentProps(id, props)` for the authored property
  map. A props update that arrives before its component is ignored; the
  component add will read it.
  **Do not route remote props through `updateComponent` with only the remote
  object**: its live-sensor bookkeeping clears a live record for every key
  absent from the incoming object, and the sanitised remote payload
  deliberately omits live/state keys. That would turn a local sensor reading
  into an "authored" value and push it back into Yjs. `applyRemoteComponentProps`
  builds the next property object as: every key currently reported by
  `livePropertyKeys(id)` plus `state` plus a boolean `value`, all with their
  current local values, then the remote authored keys on top. Calling
  `updateComponent` with that merged object preserves live records and still
  removes authored keys that disappeared remotely.
- Wires: `addWire(wire)`, `updateWire(id, wire)`, `removeWire(id)`. Before
  adding a wire, verify both endpoint component/board ids exist in the current
  store; a wire whose part has not arrived yet is skipped and logged (the
  component update will trigger a recalculation when it lands). This is the
  only unavoidable ordering edge between two independent Yjs maps.
- These actions do **not** push undo commands (the undo-recording variants are
  separate `record*` actions), so remote edits never enter a local undo stack.
- When a component is removed, `removeComponent` already drops its wires; the
  explicit wire deletions that follow are harmless.
- **Circuit undo safety:** canvas undo commands restore absolute snapshots
  (`recordMove` keeps from/to coordinates; `recordRemoveComponent` keeps the
  removed part). After a remote edit, applying such a command could undo
  someone else's move or resurrect something they deleted. The bridge therefore
  calls `useSimulatorStore.clearHistory()` once per applied remote batch. Local
  undo/redo covers only actions taken since the last remote circuit change.
  This is intentionally conservative; entity-scoped undo (each command records
  the ids it touches, and remote changes invalidate only commands that touch
  those ids) is a later refinement, not part of v1.

Debounce values are implementation details (start at 120 ms); they must be
short enough to feel live and long enough that a drag writes a handful of
updates rather than one per animation frame.

### Frontend: file tree sync

- Diff `useEditorStore.fileGroups` and `folderGroups` on a 250 ms debounce.
- For a new file: create `fileMeta/<id>` = `{ name, groupId, order }` and
  `fileTexts/<id>` seeded with the current content **in one Yjs transaction**.
  `order` is a monotonically increasing number (or the previous max + 1); files
  are sorted by `order` then name.
- Rename/move: update `fileMeta`.
- Delete: delete `fileMeta` and `fileTexts` in one transaction.
- Folders: write `folders/<groupId>` = JSON array.
- Remote changes call new editor-store actions:
  - `ensureFileGroup(groupId)` — create an empty group if a file/board update
    arrives before its board (no default files). This makes file and circuit
    updates independent of arrival order.
  - `applyRemoteFileAdd(file)` — add with the exact id, do not auto-open; if the
    target group does not exist, `ensureFileGroup` first.
  - `applyRemoteFileUpdate(id, patch)` — rename/regroup, updating both
    `fileGroups` and the flat `files` when the file is in the active group.
  - `applyRemoteFileRemove(id)` — remove from its group, close the tab if open,
    and pick a replacement active file.
  - `applyRemoteFolders(groupId, folders)`.
  - `applyRemoteFileContent(groupId, fileId, text)` — update both `fileGroups`
    and the flat `files` list when the file belongs to the active group.
  - `hydrateCollabFiles(groups, folders, activeGroupId, activeFileId)` — full
    initial load with preserved ids and the active board's group/file selected
    (or the first group/file when the project has no boards, e.g. a SPICE-only
    circuit).
- Deleting a board triggers `deleteFileGroup`, which removes the group's files;
  the bridge then deletes the corresponding Yjs entries. No special case is
  needed.
- `hydrateCollabFiles` must also set `files`, `activeFileId`, `openFileIds`,
  `activeGroupId`, `activeGroupFileId` and `openGroupFileIds`; setting only
  `fileGroups` would leave the editor showing the previous workspace's group.

### Presence and identity

- `localStorage` key `velxio.collab.name`; prompt on first project open (a small
  modal with one text field). Max 40 characters, trimmed; default `Guest`.
- A deterministic color is derived from the name hash (HSL hue), used for the
  presence chip and Monaco remote-selection decorations.
- `provider.awareness.setLocalStateField('user', { name, color })`.
  `CollabTextBinding` adds `selection` to the same awareness state for remote
  cursors and clears it when the file binding is destroyed.
- The presence bar lists every awareness state except the local client, with a
  count. Names are rendered as text (never HTML), control characters stripped,
  and capped at 40 characters before display.
- A "Change name" item clears the key and re-opens the prompt.
- Names are labels, not authentication. Two people can choose the same name.

### Project list UI

`/projects`:

- Header: "Projects", a `New project` button, and an `Import .vlx` button.
- Every project on the server is listed: name, `N online` (when > 0),
  "last edited …", and actions Open / Rename / Delete.
- Rename is inline (or a small dialog) and calls `PATCH`.
- Delete asks for confirmation; any user may delete any project, by design.
- Refresh the list on mount, after create/rename/delete, on window focus, and
  every 10 s while the page is open. No pagination in v1.
- `New project` asks for a name and creates the project with a starter snapshot
  (one Arduino Uno + the default blink sketch). Then navigates to
  `/projects/:id`.
- `Import .vlx` uses the existing pure `parseVlxFile()` parser, converts the
  payload to a Yjs seed, creates a project, and navigates to it. It does not
  load into the current editor first. Pre-fill the name from the payload's
  `name` (or the filename) and let the user edit it before sending.
- A link to the scratch editor (`/editor`) remains for quick experiments.
- A short, visible note states the access model: "Anyone who can open this
  server can view, edit and delete these projects." Names are labels, not
  accounts. This is a product requirement, not fine print.
- `useSEO` marks the list and project pages `noindex`; they are dynamic and must
  not be added to `sitemap.xml` or the prerender route list.

### Creating, seeding, exporting

- `seedFromVlx(doc, payload)` maps a `.vlx` payload into the Yjs schema above:
  generated file ids, `fileMeta`/`fileTexts`, boards/assets, components/props,
  wires, folders, `meta.name`/`meta.schemaVersion`. It runs
  `sanitiseComponentProperties` on the incoming components so a live
  `state`/boolean `value` from the source workspace is not persisted as authored
  project state.
- **`.vlx` asset coverage:** `VlxPayload`/`buildVlxPayload` currently carry
  `sdFiles` and `libraries` but not ESP32 `boardOptions` or `spiffsFiles`
  (only `buildSavePayload` does). Extend the optional `.vlx` board fields with
  `boardOptions` and `spiffsFiles` and write them in `buildVlxPayload`, without
  bumping the version — they are optional additions that old readers ignore.
  `seedFromVlx` consumes them when present. This makes both "Create project
  from editor" (which uses `buildVlxPayload`) and "Import `.vlx`" preserve
  board options and SPIFFS uploads instead of silently dropping them.
- The create endpoint requires `initial_state` = base64 of
  `Y.encodeStateAsUpdate(seedDoc)`. The UI always supplies it:
  - New project from the list: starter snapshot.
  - New project from the editor (a small "Create project" action when no project
    is open): `buildVlxPayload()` of the current workspace.
  - Import: the parsed `.vlx` payload.
- The server applies `initial_state` only when the ystore has no updates for the
  project, before the first client is served.
- The existing Save button / Ctrl+S continues to export a `.vlx` download. When
  a collab project is open, the UI labels it "Export .vlx" and the status area
  says "Saved automatically". Project data itself lives on the server.

### Editor chrome in a collab project

- `EditorPage` passes a `collab` flag to `FileExplorer` and `EditorMenuBar`.
- `FileExplorer` suppresses the "unsaved changes" dots and the idle autosave
  status while collab is active — every accepted edit is already on the server.
  Show a neutral "Live" state instead. The Save button and Ctrl+S remain, but
  their action is the `.vlx` export; label it "Export .vlx" and title it
  accordingly. The default save action should use the collab project's name
  (falling back to the current `.vlx` naming) so the exported file is
  recognisable.
- `EditorMenuBar` shows the project name (click to rename), presence chips,
  connection state ("Live" / "Connecting…" / "Reconnecting…"), a "Copy link"
  action (for inviting someone) and a "Back to projects" action. On mobile, the
  compact name + presence count render in the mobile tab bar.
- `useAutoSaveProject` stays idle in OSS; do not install a pro-style autosave
  implementation for collab. The connection badge is the save status.

### Guardrails inside an open project

Several existing single-user actions replace the whole Zustand workspace. Inside
a collab project those changes would be broadcast to every participant, so they
must not keep their current behaviour:

- **New workspace** (`clearWorkspaceForStarter`): in a collab project, opens the
  `/projects` create flow (or shows "leave this project to start a new one")
  instead of clearing the shared canvas.
- **Open `.vlx` / import** (`importProjectFile` → `loadProjectState`): creates a
  new project from the file and navigates there. It never loads the file into
  the currently open shared project.
- **Examples and templates**: opening an example leaves the shared project
  (navigate to the example route) rather than loading it into the shared
  document.
- **Restored login draft** (`restoreStashedWorkspace`): a no-op while a collab
  session is active. The draft belongs to a scratch workspace, not to a shared
  project.
- Any remaining action that calls `loadProjectState` while a project is open
  goes through the same guard.

When a collab session ends (the user navigates back to the list, to `/editor`,
or to an example), the project page cleanup resets the global editor/simulator
stores to a fresh starter workspace. `/editor` therefore shows a clean local
scratch pad, not a silent copy of the shared project whose edits do not go
anywhere. Navigating to `/editor` from a non-collab page keeps the existing
behaviour; the reset is scoped to leaving a collab project.

### Routing and feature flags

- New routes in `App.tsx`:
  - `projects` → `ProjectsPage`
  - `projects/:id` → `CollabProjectPage`
- English is unprefixed; the existing locale-prefix loop automatically serves
  `/es/projects`, etc.
- Root `/` redirects to `/projects` when collaboration is enabled, otherwise to
  `/editor`.
- Frontend flags (one derivation, used everywhere):
  ```ts
  COLLAB_ROUTES_ENABLED = !import.meta.env.VITE_PRO_BUILD &&
    !import.meta.env.VITE_DESKTOP;
  COLLAB_UI_ENABLED = COLLAB_ROUTES_ENABLED &&
    import.meta.env.VITE_COLLAB !== 'false';
  ```
  `COLLAB_ROUTES_ENABLED` controls route registration (so the pro overlay and
  the desktop shell never see `/projects`). `COLLAB_UI_ENABLED` controls the nav
  link and the root redirect. When `VITE_COLLAB=false`, the routes still exist in
  an OSS web build but render a "Collaboration is disabled" panel instead of a
  blank/404 page. Desktop is out of scope: keeping its current entry/welcome
  flow avoids changing a shipping app as a side effect.
- Backend flag: `VELXIO_COLLAB` (default enabled). When off, the WebSocket
  server is not mounted and `/api/collab/*` returns `503`; the SPA shows the
  disabled panel. The project page also consults `GET /status` so a runtime
  backend switch needs no frontend rebuild.
- Add a "Projects" nav link to `AppHeader` when `COLLAB_UI_ENABLED`.
- **OSS-only, never in the pro overlay.** velxio.dev keeps its authenticated
  project system exactly as it is. The feature is hard-disabled whenever the
  private overlay is present, independently of the env vars:
  - Frontend: the `VITE_PRO_BUILD` check above means a pro build never
    registers the routes, never shows the nav link, and lets the overlay claim
    `/`.
  - Backend: detect the overlay before mounting. `main.py` computes
    `overlay_present = importlib.util.find_spec("app.pro") is not None` (or sets
    a flag in the existing `try: from app.pro import register_pro` block) and
    mounts/starts the collab server only when
    `not overlay_present and getattr(settings, "COLLAB_ENABLED", True)`. Use
    `getattr`, because the pro overlay replaces `core/config.py` with its own
    Settings class and may not define the collab fields; the short-circuit
    keeps the overlay build from touching them at all. The REST router is
    included either way but returns `503` when disabled.
  - Guard the `app.collab` import itself: if the new Python packages are missing
    (an old install upgraded without `pip install -r requirements.txt`), log a
    warning and disable collaboration rather than crashing the whole backend.
    In that fallback, register a minimal `/api/collab/status` (enabled: false)
    and a catch-all under `/api/collab/` returning 503, so the SPA gets the
    disabled panel instead of a 404.
  - This keeps the pro overlay's `useAutoSaveProject` implementation and
    `triggerSaveAction` override out of the collab page entirely: in a pro build
    the collab routes do not exist, so those hooks never meet a live session.
  - The desktop build (`VITE_DESKTOP`) is explicitly out of scope for this
    feature; the routes and root redirect are gated off so its welcome/entry
    flow is unchanged. The backend sidecar may still start the collab server
    harmlessly, but no desktop UI points at it.
- Project name, connection state and presence chips render at the end of
  `EditorMenuBar` (desktop). On mobile, a compact name + presence count renders
  in the mobile tab bar. The project page title is the project name.

### nginx / Vite / Docker

- nginx: add an upgrade-aware location before the generic `/api/` block:
  ```nginx
  location /api/collab/ws/ {
      proxy_pass http://127.0.0.1:8001/api/collab/ws/;
      proxy_http_version 1.1;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection "upgrade";
      proxy_set_header Host $host;
      proxy_read_timeout 86400s;
      proxy_send_timeout 86400s;
  }
  ```
- nginx upload size: the default `client_max_body_size` is 1 MB, which would
  413 a real project's initial Yjs snapshot long before the 32 MiB application
  cap. Add `client_max_body_size 64m;` in the server block (or scoped to
  `/api/collab/projects`).
- Vite dev server: add `ws: true` to the existing `/api` proxy so the WS
  handshake tunnels to port 8001.
- WebSocket base URL helper: derive from `getApiBase()` and swap `http(s)` for
  `ws(s)`. If the base is relative (`/api`), resolve it against
  `window.location`; if it is absolute (Tauri sidecar, e.g.
  `http://127.0.0.1:8001/api`), keep the host. Append `/collab/ws` (not
  `/api/collab/ws`, because the base already includes `/api`); y-websocket
  appends `/<projectId>`. Use `wss://` automatically on an HTTPS page.
- Uvicorn's default WebSocket message size is 16 MiB; keep it at least that
  large (set `--ws-max-size` explicitly in the deployment command if a
  future uvicorn default changes). A single huge paste becomes one Yjs update.
- Docker: add the Python packages to `backend/requirements.txt`:
  `pycrdt>=0.14,<0.15`, `pycrdt-websocket>=0.16,<0.17`,
  `pycrdt-store>=0.1.5,<0.2`. No Node runtime is added.
- `y-websocket` 3.x is browser-safe, but it optionally imports the Node `ws`
  package. If the Vite build tries to resolve it, alias `ws` to an empty module
  for the browser build. Verify with `npm run build:docker` before calling the
  milestone done.
- One uvicorn worker is required. If the process is ever run with multiple
  workers, each worker gets its own in-memory rooms and clients on different
  workers would not see each other live (and flushes can overwrite). Document
  this next to the deployment command; do not silently claim multi-worker
  support.

## Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Circuit bridge writes runtime noise (GPIO state, serial output) to Yjs | Projection strips runtime fields; no-op compare; debounce; unit test with a simulated `updateComponentState` burst |
| Remote edits pollute local undo | Remote application uses non-recording store actions; code undo is a per-file `Y.UndoManager` |
| Full-document rewrites break concurrent typing | Local typing goes through `CollabTextBinding`; programmatic writes go through the `collabFileWriter` registry and skip when content already matches. No debounced store→Y.Text fallback is used. |
| `y-monaco` duplicates Monaco / foreign `Range` objects | In-repo binding constructed with the app's AMD-loaded `Monaco` namespace; no `y-monaco` dependency |
| Remote-applied Y.Text edit echoes back and duplicates text | Mutex + `applyingRemote` flag + model-vs-Y.Text equality check; covered by a two-doc/one-model test where possible |
| `pycrdt-websocket` does not auto-load its ystore | Explicit reader-store preload before `room.ready = True`, covered by a persistence test |
| Last writes lost when the last client disconnects | 60 s room grace, full-doc flush before eviction/shutdown, persistence test across room deletion |
| Deleting a project while it is open | REST flushes/stops the room first; clients see a disconnect and a "project deleted" state on their next request |
| Large SD/SPIFFS payloads bloat every update | Assets live in a separate map written only when they change |
| Server restart | ystore replays on the next room creation; graceful shutdown flushes; y-websocket clients reconnect and resync |
| Initial snapshot rejected by nginx | `client_max_body_size 64m` plus a 32 MiB application cap and client-side pre-check |
| Multiple workers / replicas | Documented single-worker constraint; Redis would be the later extension |
| Anyone can delete anything | Explicit confirmation and a visible warning; no auth is the agreed model. For exposure beyond a trusted network, put the server behind a VPN/reverse-proxy auth. |
| A malicious website opens a WS to a user's local server | `on_connect` Origin allowlist (same as CORS) plus same-origin Host match; browsers cannot spoof it. Non-browser clients are still trusted, as there is no auth. |
| Monaco context-menu Undo bypasses Yjs undo | Verify or disable the native context-menu undo path while collab is active; see code-sync section |

## Known limitations / accepted trade-offs

- No authentication: anyone who can reach the server can read, edit and delete
  every project. Names are display labels only. The WebSocket checks the
  browser `Origin` (so a random website cannot drive a user's local server),
  but a direct client is trusted. Expose it on a trusted network or behind
  reverse-proxy auth.
- One backend process. Multiple workers are not supported (see above).
- No canvas pointer cursors; circuit changes are visible live, but you cannot
  see where another person's mouse is.
- Code undo is local. The Monaco right-click undo path is the one place that
  needs a spike; if it cannot be replaced, the context menu is disabled in
  collab mode (see code sync).
- Asset-heavy projects (large SD/SPIFFS images) sync as base64 inside Yjs; they
  sync correctly but are not the fastest case.
- If the tab is closed while offline, edits made after the disconnect are lost;
  there is no IndexedDB/local-first persistence in v1. A `beforeunload` guard
  warns while disconnected, and y-websocket replays in-memory updates after a
  reconnect, not after a tab close.
- The project list is unpaginated and server-wide. Fine for a team/classroom,
  not a multi-tenant service.
- Scratch work in `/editor` is not preserved when opening a project; that
  matches today's single-user behaviour, but the collab cleanup deliberately
  replaces it with a fresh starter instead of leaving a local-only copy of the
  shared project.

## Testing

### Backend (`pytest`)

- REST: create/list/get/rename/delete; name validation; unknown id 404; create
  without initial state 400; oversized initial state 400.
- Persistence: create a room, apply an update (simulating a client), evict the
  room via the sweeper path, create it again, assert the document content
  survived. Also assert the eviction flush captures a doc state that never went
  through a queued ystore write.
- Initial state: a project created with `initial_state` serves that state on
  first connection; after an edit, the initial state is not re-applied.
- Name authority: rename while the room is closed; open the room; assert
  `meta.name` was synced from the DB and a client sees it.
- Delete while open: room is flushed/closed and metadata/ystore rows are gone.
- Missing ystore table/file: list falls back to `created_at` without a 500.
- Disabled/absent overlay: REST returns 503; a missing pycrdt import disables
  collab instead of crashing the app.
- WebSocket handshake: unknown project is rejected. A full two-client sync test
  is optional if the test harness can speak the Yjs protocol; otherwise cover
  the room/store layer and rely on the standard protocol library.

### Frontend (`vitest`)

- `seedFromVlx` → `readDocToWorkspace` round-trip preserves boards, components,
  wires, groups, folders and names.
- Two `Y.Doc`s: concurrent inserts in the same `Y.Text` merge in both
  directions (the core "real concurrent editing" guarantee).
- Bridge diff: adding/moving/removing a component produces exactly the expected
  Yjs writes; runtime `properties.state` and board `serialOutput` updates
  produce none.
- Remote application: a Yjs change updates the Zustand store, does not push an
  undo entry, does not echo back into Yjs, and clears the canvas undo history.
- Component properties: authored keys (rotation, protocol, addresses, sdFiles)
  sync; `state`, boolean `value` and live sensor keys do not.
- File operations: add/rename/move/delete propagate both ways; hydration keeps
  the original file ids, selects the active board's group/file, and an
  intentionally empty `Y.Text` is not re-seeded.
- Remote board creation with `seedProject:false` produces no default sketch and
  no default library manifest.
- `.vlx`: `boardOptions` and `spiffsFiles` round-trip (seed → export).
- Identity: name trim/control-character stripping/default/persistence and color
  determinism.
- Status/flag helper: disabled backend or `VITE_PRO_BUILD` hides the UI and
  routes as specified.

### Manual acceptance

1. Two browser profiles (or two browsers — two tabs share `localStorage`, so
   they would share the display name) open `/projects`; both see the same
   list.
2. Create a project in one; it appears in the other after the 10 s refresh (or
   immediately after focus).
3. Open it in both. Type in the same file simultaneously; both texts survive,
   and each sees the other's cursor and name.
4. Drag two different components; both moves appear live. Move the same
   component; it settles on one position.
5. Add/rename/delete a file in one tab; the other tab updates.
6. Refresh both; everything is still there.
7. Restart the backend; clients reconnect (or refresh) and the project is
   intact.
8. Export `.vlx` and import it as a new project; the workspace matches,
   including ESP32 board options and SPIFFS files.
9. Compile/run still work for each participant independently.
10. Type and immediately close the tab; reopen the project and the last
    keystrokes are present (grace + flush).
11. Delete a project while another profile has it open; the other profile gets
    a clear disconnect and a "Back to projects" path.

## Implementation milestones

Build in this order; each milestone is independently verifiable:

1. **Protocol spike.** FastAPI mounts `pycrdt-websocket` with the SQLite store;
   two plain Yjs clients (no Velxio state) sync a `Y.Text` and survive a room
   eviction. This proves the Python server, the y-websocket protocol, the store
   preload and the flush path before any editor integration.
2. **Project list + create/import.** Metadata DB, REST API, `ProjectsPage`,
   `seedFromVlx`, starter snapshot, `.vlx` import. No live editor yet.
3. **Code sync.** `CollabProjectPage`, session hook, custom
   `CollabTextBinding`, `CodeEditor` integration, file-text mirror, Yjs undo.
   Acceptance: two profiles edit the same file concurrently.
4. **File tree bridge.** `fileMeta`/`fileTexts`/`folders`, remote add/rename/
   delete, hydration with stable ids and the active group.
5. **Circuit bridge.** Boards/components/wires diff and remote application,
   runtime-noise filtering, undo-history clearing, `seedProject:false`.
6. **Presence + chrome.** Name modal, awareness chips, connection badge,
   project name edit, mobile layout, guardrails for destructive actions.
7. **Hardening.** Eviction/shutdown flush, delete-while-open, disabled/pro
   gating, i18n, SEO, docs, full test pass.

## Implementation outline

### Backend

- `backend/requirements.txt` — add pycrdt packages.
- `backend/app/core/config.py` — `COLLAB_ENABLED`, `COLLAB_DATA_DIR`,
  `COLLAB_MAX_INITIAL_STATE_BYTES`.
- `backend/app/collab/__init__.py`
- `backend/app/collab/metadata.py` — SQLite metadata DB, connection helpers,
  name/id validation, `last_activity` lookup, delete.
- `backend/app/collab/server.py` — `CollabWebsocketServer`, room preload,
  ystore lifecycle, room deletion, online counts.
- `backend/app/collab/routes.py` — Pydantic models and the REST router.
- `backend/app/main.py` — a shared `ALLOWED_ORIGINS` constant used by both
  `CORSMiddleware` and the WebSocket `on_connect` check; mount the ASGI app,
  start/stop the server in the lifespan, include the REST router.
- `docker/nginx.conf` — WebSocket location.
- `test/backend/unit/test_collab_api.py`, `test_collab_persistence.py`,
  `test_collab_room_eviction.py` (pytest's `testpaths` is
  `test/backend/unit`, not `backend/tests`).

### Frontend

- `frontend/package.json` — `yjs@^13`, `y-websocket@^3`, `y-protocols@^1`
  (no `y-monaco`).
- `frontend/vite.config.ts` — `ws: true` on the `/api` proxy; alias `ws` to an
  empty module if the browser build pulls it in.
- `frontend/src/collab/docSchema.ts` — map names, entity serialisation,
  sanitisation, seed/hydrate helpers.
- `frontend/src/collab/seed.ts` — `seedFromVlx`, `readDocToWorkspace`, starter
  snapshot.
- `frontend/src/collab/session.ts` — `CollabSession` (doc, provider, awareness,
  status), connect/disconnect.
- `frontend/src/collab/circuitBridge.ts` — store diff and remote application.
- `frontend/src/collab/fileBridge.ts` — file/folder metadata diff, remote
  content mirror.
- `frontend/src/lib/collabFileWriter.ts` — registry used by the editor store
  for programmatic content writes.
- `frontend/src/collab/collabTextBinding.ts` — in-repo Monaco↔Y.Text binding,
  remote selections, mutex/echo guard, `Y.UndoManager` helper.
- `frontend/src/collab/collabCursors.css` — remote cursor/selection styles.
- `frontend/src/collab/identity.ts` — name (sanitised)/color persistence.
- `frontend/src/store/useCollabStore.ts` — session, project metadata, presence,
  connection status, current project id.
- `frontend/src/store/useEditorStore.ts` — remote file actions,
  `hydrateCollabFiles`, calls into `collabFileWriter` from the content setters,
  and `createEmptyFileGroup(groupId)` (because `createFileGroup(groupId, [])`
  seeds defaults).
- `frontend/src/store/useSimulatorStore.ts` — `addBoard(..., { seedProject })`,
  `loadProjectState(..., { seedFileGroups, seedBoardProjects })`, exported
  `livePropertyKeys(componentId)`, `applyRemoteComponentProps`, and
  `clearHistory()` on remote circuit application (the method already exists).
- `frontend/src/utils/vlxFile.ts` — optional `boardOptions`/`spiffsFiles` in
  `VlxPayload` and `buildVlxPayload`.
- `frontend/src/utils/projectPayload.ts` — export the serialisable-board
  projection so the collab bridge and the save payload stay identical.
- `frontend/src/utils/projectLoad.ts` — move `buildLoadPayload` out of
  `ProjectByIdPage.tsx`; both callers share it.
- `frontend/src/services/collabService.ts` — REST client.
- `frontend/src/pages/ProjectsPage.tsx`, `CollabProjectPage.tsx`.
- `frontend/src/components/collab/CollabNameModal.tsx`, `CollabPresence.tsx`,
  `CollabStatus.tsx`.
- `frontend/src/components/editor/CodeEditor.tsx` — binding integration.
- `frontend/src/components/editor/EditorMenuBar.tsx` — project name, presence,
  connection state; "Create project" action when no project is open.
- `frontend/src/components/layout/AppHeader.tsx` — "Projects" nav link.
- `frontend/src/App.tsx` — routes and the root redirect.
- `frontend/src/i18n/locales/*.json` — new UI strings (Projects, New project,
  Import .vlx, Joining project, Reconnecting, Display name, Export .vlx, the
  access warning). English is the source; the other locales use the existing
  fallback until translated.
- `frontend/src/utils/useSEO.ts` callers — `noindex` on the list/project pages;
  do not add them to `sitemap.xml` or `scripts/prerender-seo.mjs`.
- `.gitignore` — ignore `backend/data/` (local metadata/ystore default).
- `frontend/src/__tests__/collab-*.test.ts`.

### Documentation

- `README.md` — "Collaboration" section: no auth, single-worker constraint,
  data directory, backup, how to disable, trusted-network warning.
- Update the existing "OSS is stateless" claims in `README.md`,
  `docs/ARCHITECTURE.md` and `CLAUDE.md` to say: OSS is stateless **by
  default**, with optional collaboration persistence under `DATA_DIR/collab`
  (and `.vlx` export remains the zero-server path).
- `.env.example` — `VELXIO_COLLAB`, `VELXIO_COLLAB_DIR` (and note
  `VITE_COLLAB` is a build-time flag).
- Later, a `docs/wiki/collaboration.md` operator/user guide (not required for
  the implementation to be complete).

## What is deliberately left to the builder

- Visual design of the project cards, presence chips and name modal, using the
  existing design tokens.
- Exact debounce constants (the document gives starting values and the
  correctness rules).
- The precise Monaco undo command wiring (custom commands vs. overriding the
  built-in actions) and the context-menu fallback, as long as undo is local to
  the participant.
- Whether to show a list of online names on the projects page or only a count.
- Test harness details for a full two-client WebSocket integration test.
