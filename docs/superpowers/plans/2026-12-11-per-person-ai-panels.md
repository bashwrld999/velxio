# Per-Person AI Panels Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give each collaborator their own AI drawer with their own provider/model/key and private conversation, while the assistant's edits land in the shared project for both to see.

**Architecture:** Each browser stores its provider config and chat locally. The tab that sends a prompt runs a browser-side tool loop against the shared Yjs document and the editor/simulator stores. A FastAPI endpoint proxies OpenAI-compatible streaming requests, using either the host's env provider or the caller's provider (never stored), with model/token/concurrency/rate limits.

**Tech Stack:** React 19, Zustand, Yjs, TypeScript, FastAPI, httpx, `pytest`/`pytest-asyncio`, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-11-shared-ai-collaborator-design.md`

## Global Constraints

- No new Python packages (use `httpx>=0.27.1`, already present).
- No new frontend packages (plain React/CSS; no markdown renderer).
- Server-provided keys, base URLs, and models are never returned by an endpoint.
- The server forces `max_tokens` for both modes; the client cannot raise it.
- Custom providers: HTTPS by default; plain HTTP allowed only with `VELXIO_AI_ALLOW_HTTP=1` and only for `localhost`, `127.0.0.1`, `host.docker.internal`.
- AI routes are mounted under `/api/ai`.
- The panel renders only when `useCollabStore.doc` is non-null.
- Chat is stored per browser under `velxio.ai.chat.<projectId>.v1`, capped at 100 messages; it is never written to the Yjs document.
- Tool result text is capped at 16 000 chars; file reads at 400 lines; writes at 128 KB.
- Tool writes go through `Y.Text` (files) or the simulator store (circuit), never a second source of truth.
- Every new test file must run with the repo's existing `npm test` and backend `pytest` setups.

## Review Focus

- Two people run assistants at once against the same file: the edit tools must fail cleanly on a stale exact match and the human's text must survive the Yjs merge (Task 4).
- `edit_file` receives an `old_text` that occurs twice: it must refuse unless `replace_all` is true (Task 4).
- A custom `base_url` is `http://169.254.169.254` or `http://localhost`: the proxy must refuse unless the HTTP opt-in and host allowlist both pass (Task 1).
- The browser reloads mid-turn: the persisted `streaming` message must load as `stopped`, not stay busy forever (Task 3/Task 6).
- A provider splits one `tool_calls` entry across many SSE chunks: accumulate by `index` (Task 2).
- nginx buffers the SSE response: tokens arrive in one burst unless `proxy_buffering off` and `X-Accel-Buffering: no` are set (Task 8).

---

### Task 1: Backend AI proxy (server default + custom provider)

**Files:**
- Create: `backend/app/ai/__init__.py`
- Create: `backend/app/ai/config.py`
- Create: `backend/app/ai/routes.py`
- Modify: `backend/app/main.py` (include the router after the collab router)
- Test: `backend/tests/test_ai_proxy.py`

**Interfaces:**
- Produces: `AIConfig` with `base_url: str`, `api_key: str`, `model: str`, `max_output_tokens: int`, `request_timeout_seconds: float`, `max_concurrent: int`, `requests_per_minute: int`, `allow_http: bool`; `load_ai_config() -> AIConfig | None`.
- Produces: `ProviderOverride` pydantic model `{base_url: str, model: str, api_key: str = ""}`.
- Produces: `router` with `GET /status` and `POST /chat`; module-level `_client_factory` for tests.
- `GET /status` → `{"enabled": bool, "model": str | null, "customAllowed": true}`.

- [ ] **Step 1: Write the failing tests**

```python
# backend/tests/test_ai_proxy.py
import json
import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.ai import routes as ai_routes


def make_app():
    app = FastAPI()
    app.include_router(ai_routes.router, prefix="/api/ai")
    return app


@pytest.fixture(autouse=True)
def clean_env(monkeypatch):
    for name in ("VELXIO_AI_BASE_URL", "VELXIO_AI_API_KEY", "VELXIO_AI_MODEL",
                 "VELXIO_AI_MAX_OUTPUT_TOKENS", "VELXIO_AI_MAX_CONCURRENT",
                 "VELXIO_AI_REQUESTS_PER_MINUTE", "VELXIO_AI_ALLOW_HTTP"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(ai_routes, "_rate_buckets", {})


def install_mock(monkeypatch, handler):
    real_factory = httpx.AsyncClient

    def factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_factory(*args, **kwargs)

    monkeypatch.setattr(ai_routes, "_client_factory", factory)


def test_status_disabled_without_config():
    client = TestClient(make_app())
    assert client.get("/api/ai/status").json() == {
        "enabled": False, "model": None, "customAllowed": True,
    }


def test_chat_requires_some_provider():
    client = TestClient(make_app())
    response = client.post("/api/ai/chat", json={"messages": [{"role": "user", "content": "hi"}]})
    assert response.status_code == 503


def test_server_default_forces_model_and_key(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_BASE_URL", "https://provider.test/v1")
    monkeypatch.setenv("VELXIO_AI_API_KEY", "secret-key")
    monkeypatch.setenv("VELXIO_AI_MODEL", "test/model")
    seen = {}

    def handler(request):
        seen["url"] = str(request.url)
        seen["auth"] = request.headers.get("authorization")
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, headers={"content-type": "text/event-stream"},
                              content=b'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n')

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    assert client.get("/api/ai/status").json() == {
        "enabled": True, "model": "test/model", "customAllowed": True,
    }
    response = client.post("/api/ai/chat", json={
        "messages": [{"role": "user", "content": "hi"}],
        "model": "client/expensive", "max_tokens": 999999,
    })
    assert response.status_code == 200
    assert seen["url"] == "https://provider.test/v1/chat/completions"
    assert seen["auth"] == "Bearer secret-key"
    assert seen["body"]["model"] == "test/model"
    assert seen["body"]["stream"] is True
    assert seen["body"]["max_tokens"] == 2048


def test_custom_provider_forwards_its_own_values(monkeypatch):
    seen = {}

    def handler(request):
        seen["url"] = str(request.url)
        seen["auth"] = request.headers.get("authorization")
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, content=b"data: [DONE]\n\n")

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    response = client.post("/api/ai/chat", json={
        "messages": [{"role": "user", "content": "hi"}],
        "provider": {"base_url": "https://mine.test/v1", "model": "my/model", "api_key": "my-key"},
    })
    assert response.status_code == 200
    assert seen["url"] == "https://mine.test/v1/chat/completions"
    assert seen["auth"] == "Bearer my-key"
    assert seen["body"]["model"] == "my/model"


def test_custom_http_provider_blocked_by_default(monkeypatch):
    client = TestClient(make_app())
    response = client.post("/api/ai/chat", json={
        "messages": [{"role": "user", "content": "hi"}],
        "provider": {"base_url": "http://localhost:11434/v1", "model": "qwen"},
    })
    assert response.status_code == 422


def test_custom_http_provider_allowed_for_local_hosts(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_ALLOW_HTTP", "1")
    seen = {}

    def handler(request):
        seen["url"] = str(request.url)
        return httpx.Response(200, content=b"data: [DONE]\n\n")

    install_mock(monkeypatch, handler)
    client = TestClient(make_app())
    response = client.post("/api/ai/chat", json={
        "messages": [{"role": "user", "content": "hi"}],
        "provider": {"base_url": "http://host.docker.internal:11434/v1", "model": "qwen"},
    })
    assert response.status_code == 200
    assert seen["url"] == "http://host.docker.internal:11434/v1/chat/completions"


def test_custom_http_provider_rejects_other_hosts(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_ALLOW_HTTP", "1")
    client = TestClient(make_app())
    response = client.post("/api/ai/chat", json={
        "messages": [{"role": "user", "content": "hi"}],
        "provider": {"base_url": "http://169.254.169.254/v1", "model": "x"},
    })
    assert response.status_code == 422


def test_chat_rejects_oversized_input(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_BASE_URL", "https://provider.test/v1")
    monkeypatch.setenv("VELXIO_AI_MODEL", "test/model")
    client = TestClient(make_app())
    response = client.post("/api/ai/chat",
                           json={"messages": [{"role": "user", "content": "x" * 250_000}]})
    assert response.status_code == 413


def test_chat_passes_through_upstream_error(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_BASE_URL", "https://provider.test/v1")
    monkeypatch.setenv("VELXIO_AI_MODEL", "test/model")
    install_mock(monkeypatch, lambda request: httpx.Response(429, json={"error": "slow down"}))
    client = TestClient(make_app())
    response = client.post("/api/ai/chat", json={"messages": [{"role": "user", "content": "hi"}]})
    assert response.status_code == 429
    assert response.json() == {"error": "slow down"}


def test_rate_limit(monkeypatch):
    monkeypatch.setenv("VELXIO_AI_BASE_URL", "https://provider.test/v1")
    monkeypatch.setenv("VELXIO_AI_MODEL", "test/model")
    monkeypatch.setenv("VELXIO_AI_REQUESTS_PER_MINUTE", "1")
    install_mock(monkeypatch, lambda request: httpx.Response(200, content=b"data: [DONE]\n\n"))
    client = TestClient(make_app())
    body = {"messages": [{"role": "user", "content": "hi"}]}
    assert client.post("/api/ai/chat", json=body).status_code == 200
    assert client.post("/api/ai/chat", json=body).status_code == 429
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && python -m pytest tests/test_ai_proxy.py -v`
Expected: collection error / `ModuleNotFoundError: app.ai`.

- [ ] **Step 3: Implement**

`config.py`: read env directly (the pro overlay replaces `app.core.config`). `load_ai_config()` returns `None` unless both `VELXIO_AI_BASE_URL` and `VELXIO_AI_MODEL` are set; `api_key` may be empty; `allow_http` from `VELXIO_AI_ALLOW_HTTP` in `{"1","true","yes"}`.

`routes.py`:
- `_client_factory = httpx.AsyncClient`, `_rate_buckets: dict[str, list[float]]`, `_in_flight = 0`.
- `CustomProvider(BaseModel)`: `base_url: str`, `model: str`, `api_key: str = ""`.
- `ChatRequest`: `messages: list[dict[str, Any]]`, `tools: list[dict[str, Any]] | None = None`, `temperature: float | None = None`, `provider: CustomProvider | None = None`; allow extra fields (client may send stale `model`).
- `_resolve(cfg, override) -> tuple[base_url, key, model]`: override wins.
- `_check_url(base_url, allow_http)`: `urlsplit`; scheme in `{https}` normally; `http` only when `allow_http` and hostname in `{"localhost","127.0.0.1","host.docker.internal"}`; empty/netloc → `HTTPException(422)`. Raise 422 with a readable message.
- `GET /status`.
- `POST /chat`: 503 when no server config and no `provider`; validate 1–100 messages, roles, JSON ≤ 200 000 chars, ≤ 32 tools (413/422); rate limit per `X-Forwarded-For` first value or client host (429); concurrency counter (429); build the upstream payload with the resolved model, forced `max_tokens`, `stream: True`, tools/temperature; `Authorization` only when the resolved key is non-empty; send with `_client_factory(timeout=...)`; non-2xx → read ≤64 KB and return a plain `Response`; else `StreamingResponse` over `aiter_raw()` with `Cache-Control: no-cache` and `X-Accel-Buffering: no`; decrement `_in_flight` in `finally`.
- Never log the key or provider URL.

- [ ] **Step 4: Run tests**

Run: `cd backend && python -m pytest tests/test_ai_proxy.py -v`
Expected: 10 passed.

- [ ] **Step 5: Mount the router**

In `backend/app/main.py`:

```python
from app.ai.routes import router as ai_router
app.include_router(ai_router, prefix="/api/ai", tags=["ai"])
```

Run: `cd backend && python -c "from app.main import app; print([r.path for r in app.routes if r.path.startswith('/api/ai')])"`
Expected: `['/api/ai/status', '/api/ai/chat']`.

- [ ] **Step 6: Commit**

```bash
git add backend/app/ai backend/app/main.py backend/tests/test_ai_proxy.py
git commit -m "feat(ai): proxy server-default and per-user providers"
```

---

### Task 2: SSE parser and provider client

**Files:**
- Create: `frontend/src/ai/types.ts`
- Create: `frontend/src/ai/sse.ts`
- Create: `frontend/src/ai/provider.ts`
- Test: `frontend/src/__tests__/ai-sse.test.ts`

**Interfaces:**
- `ProviderSettings = { mode: 'server' | 'custom'; baseUrl: string; model: string; apiKey: string }`.
- `ChatRequest = { messages: ProviderMessage[]; tools?: ToolSchema[]; provider?: { base_url: string; model: string; api_key: string } }`.
- Produces: `parseSse(body)`, `parseProviderStream(body)`, `streamCompletion(request, signal?)`, `getAiStatus(): Promise<{enabled: boolean; model: string | null; customAllowed: boolean}>`.
- `ProviderDelta = { content?: string; toolCalls?: ToolCallDelta[]; finishReason?: string | null; done?: boolean }`.

- [ ] **Step 1: Write the failing tests** (same parser tests as before)

```ts
// frontend/src/__tests__/ai-sse.test.ts
import { describe, expect, it } from 'vitest';
import { parseProviderStream, parseSse } from '../ai/sse';

function bodyFrom(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}
async function collect<T>(it: AsyncGenerator<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const value of it) out.push(value);
  return out;
}

describe('parseSse', () => {
  it('yields data payloads split across chunks', async () => {
    expect(await collect(parseSse(bodyFrom(['data: {"a"', ':1}\n\n', 'data: [DONE]\n\n']))))
      .toEqual(['{"a":1}', '[DONE]']);
  });
  it('ignores comments and handles CRLF', async () => {
    expect(await collect(parseSse(bodyFrom([': keep-alive\r\n\r\ndata: x\r\n\r\n'])))).toEqual(['x']);
  });
});

describe('parseProviderStream', () => {
  it('extracts content deltas', async () => {
    const deltas = await collect(parseProviderStream(bodyFrom([
      'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ])));
    expect(deltas.map((d) => d.content).filter(Boolean)).toEqual(['Hel', 'lo']);
    expect(deltas.at(-1)?.done).toBe(true);
  });
  it('accumulates tool calls split across chunks', async () => {
    const deltas = await collect(parseProviderStream(bodyFrom([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_file","arguments":"{\\"pa"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\\":\\"sketch.ino\\"}"}}]}}]}\n\n',
      'data: [DONE]\n\n',
    ])));
    const calls = deltas.flatMap((d) => d.toolCalls ?? []);
    expect(calls[0]).toMatchObject({ index: 0, id: 'call_1', name: 'read_file' });
    expect(calls[0].arguments + calls[1].arguments).toBe('{"path":"sketch.ino"}');
  });
});
```

- [ ] **Step 2: Run to fail**

Run: `cd frontend && npx vitest run src/__tests__/ai-sse.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement**

`parseSse`: `TextDecoder`, buffer, split on `/\r?\n\r?\n/`, yield `data:` payloads, flush the remainder.

`parseProviderStream`: `[DONE]` → `{done:true}` then return; each JSON `choices[0].delta.content` and `delta.tool_calls`; ignore malformed JSON.

`provider.ts`: `getAiStatus()` GETs `${getApiBase()}/ai/status`; `streamCompletion` POSTs `${getApiBase()}/ai/chat`, throws `AiRequestError(message, status)` on non-OK, and yields `parseProviderStream(response.body)`.

- [ ] **Step 4: Run to pass**

Run: `cd frontend && npx vitest run src/__tests__/ai-sse.test.ts`
Expected: 5 passed.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/types.ts frontend/src/ai/sse.ts frontend/src/ai/provider.ts frontend/src/__tests__/ai-sse.test.ts
git commit -m "feat(ai): parse OpenAI-compatible SSE streams"
```

---

### Task 3: Per-browser chat and provider storage

**Files:**
- Create: `frontend/src/ai/chatStore.ts`
- Test: `frontend/src/__tests__/ai-chat-store.test.ts`

**Interfaces:**
- `chatKey(projectId: string): string`, `loadChat(projectId): StoredChatMessage[]`, `saveChat(projectId, messages): void`, `clearChat(projectId): void`.
- `trimMessages(messages, keep = 100): StoredChatMessage[]`.
- `recoverStreaming(messages): StoredChatMessage[]` — any `status === 'streaming'` becomes `'stopped'`.
- `PROVIDER_KEY = 'velxio.ai.provider.v1'`, `loadProvider(): ProviderSettings`, `saveProvider(settings): void`, `clearProviderKey(): void`.
- Storage falls back to an in-memory `Map` when `window.localStorage` is absent (tests, SSR).

- [ ] **Step 1: Write the failing tests**

```ts
// frontend/src/__tests__/ai-chat-store.test.ts
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearChat, clearProviderKey, loadChat, loadProvider, recoverStreaming,
  saveChat, saveProvider, trimMessages,
} from '../ai/chatStore';

beforeEach(() => {
  // The module keeps an in-memory fallback in Node; clear known keys.
  for (const key of ['p1', 'p2']) clearChat(key);
});

describe('chat store', () => {
  it('round-trips messages per project', () => {
    saveChat('p1', [{ id: '1', role: 'user', author: 'A', text: 'hi', ts: 1, status: 'done', tools: [] }]);
    expect(loadChat('p1')[0].text).toBe('hi');
    expect(loadChat('p2')).toEqual([]);
  });

  it('caps history from the front', () => {
    const messages = Array.from({ length: 5 }, (_, i) => ({
      id: String(i), role: 'user' as const, author: 'A', text: String(i), ts: i, status: 'done' as const, tools: [],
    }));
    expect(trimMessages(messages, 2).map((m) => m.id)).toEqual(['3', '4']);
  });

  it('marks an interrupted stream as stopped on load', () => {
    const messages = [{ id: '1', role: 'assistant' as const, author: 'Velxio AI', text: 'partial', ts: 1, status: 'streaming' as const, tools: [] }];
    expect(recoverStreaming(messages)[0].status).toBe('stopped');
  });

  it('stores and clears the provider key', () => {
    saveProvider({ mode: 'custom', baseUrl: 'https://x/v1', model: 'm', apiKey: 'k' });
    expect(loadProvider().apiKey).toBe('k');
    clearProviderKey();
    expect(loadProvider().apiKey).toBe('');
    expect(loadProvider().mode).toBe('custom');
  });
});
```

- [ ] **Step 2: Run to fail**

Run: `cd frontend && npx vitest run src/__tests__/ai-chat-store.test.ts`

- [ ] **Step 3: Implement**

`chatStore.ts`: a `memory = new Map<string,string>()`; `read(key)`/`write(key, value)` use `window.localStorage` when available, else `memory`. `loadChat` parses and runs `recoverStreaming(trimMessages(...))`; `saveChat` writes JSON and swallows quota errors. `loadProvider` returns defaults `{mode:'server', baseUrl:'', model:'', apiKey:''}` merged with stored JSON; `clearProviderKey` keeps mode/base/model and blanks the key. Export `CHAT_KEEP = 100`.

- [ ] **Step 4: Run to pass**

Run: `cd frontend && npx vitest run src/__tests__/ai-chat-store.test.ts`

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/chatStore.ts frontend/src/__tests__/ai-chat-store.test.ts
git commit -m "feat(ai): persist per-browser chat and provider settings"
```

---

### Task 4: File tools

**Files:**
- Create: `frontend/src/ai/tools/types.ts`
- Create: `frontend/src/ai/tools/files.ts`
- Test: `frontend/src/__tests__/ai-file-tools.test.ts`

**Interfaces:**
- `ToolContext { doc: Y.Doc; groupId: string }`, `ToolResult`, `AgentTool`.
- `fileTools: AgentTool[]` with `list_files`, `read_file`, `write_file`, `edit_file`, `delete_file`, `search_files`.

- [ ] **Step 1: Write the failing tests**

Use the same tests as the previous plan (list/read, unique edit, ambiguous edit, create/delete, search). Append this case for the stale-path review item:

```ts
  it('reports the current files when a path is stale', async () => {
    const doc = docWith({ 'sketch.ino': '' });
    const result = await run('read_file', { path: 'old-name.ino' }, doc);
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toContain('sketch.ino');
  });
```

Full test file:

```ts
// frontend/src/__tests__/ai-file-tools.test.ts
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { fileTools } from '../ai/tools/files';

function docWith(files: Record<string, string>): Y.Doc {
  const doc = new Y.Doc();
  doc.transact(() => {
    const meta = doc.getMap<string>('fileMeta');
    const texts = doc.getMap<Y.Text>('fileTexts');
    let order = 0;
    for (const [name, content] of Object.entries(files)) {
      const id = `f_${name}`;
      meta.set(id, JSON.stringify({ name, groupId: 'g1', order: order++ }));
      const text = new Y.Text();
      text.insert(0, content);
      texts.set(id, text);
    }
  });
  return doc;
}
const run = (name: string, args: unknown, doc: Y.Doc) =>
  fileTools.find((t) => t.name === name)!.run(args, { doc, groupId: 'g1' });
const textOf = (doc: Y.Doc, name: string) => {
  const meta = doc.getMap<string>('fileMeta');
  const id = [...meta.entries()].find(([, raw]) => JSON.parse(raw).name === name)![0];
  return doc.getMap<Y.Text>('fileTexts').get(id)!.toString();
};

describe('file tools', () => {
  it('lists and reads files', async () => {
    const doc = docWith({ 'sketch.ino': 'void setup() {}\nvoid loop() {}\n' });
    const list = await run('list_files', {}, doc);
    expect(list.ok && list.content).toContain('sketch.ino');
    const read = await run('read_file', { path: 'sketch.ino', max_lines: 1 }, doc);
    expect(read.ok && read.content).toContain('void setup()');
    expect(read.ok && read.content).not.toContain('void loop()');
  });
  it('applies a unique edit', async () => {
    const doc = docWith({ 'sketch.ino': 'LED_BUILTIN\nint x = 1;\n' });
    const result = await run('edit_file', { path: 'sketch.ino', old_text: 'int x = 1;', new_text: 'int x = 2;' }, doc);
    expect(result.ok).toBe(true);
    expect(textOf(doc, 'sketch.ino')).toContain('int x = 2;');
  });
  it('refuses an ambiguous edit unless replace_all is set', async () => {
    const doc = docWith({ 'sketch.ino': 'x\nx\n' });
    const refused = await run('edit_file', { path: 'sketch.ino', old_text: 'x', new_text: 'y' }, doc);
    expect(refused.ok).toBe(false);
    expect(textOf(doc, 'sketch.ino')).toBe('x\nx\n');
    const replaced = await run('edit_file', { path: 'sketch.ino', old_text: 'x', new_text: 'y', replace_all: true }, doc);
    expect(replaced.ok).toBe(true);
    expect(textOf(doc, 'sketch.ino')).toBe('y\ny\n');
  });
  it('creates and deletes files in the active group', async () => {
    const doc = docWith({ 'sketch.ino': '' });
    const created = await run('write_file', { path: 'notes.md', content: 'hello' }, doc);
    expect(created.ok).toBe(true);
    expect(textOf(doc, 'notes.md')).toBe('hello');
    const deleted = await run('delete_file', { path: 'notes.md' }, doc);
    expect(deleted.ok).toBe(true);
    const missing = await run('read_file', { path: 'notes.md' }, doc);
    expect(missing.ok).toBe(false);
    expect((missing as { error: string }).error).toContain('sketch.ino');
  });
  it('reports the current files when a path is stale', async () => {
    const doc = docWith({ 'sketch.ino': '' });
    const result = await run('read_file', { path: 'old-name.ino' }, doc);
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toContain('sketch.ino');
  });
  it('searches across files', async () => {
    const doc = docWith({ 'a.ino': 'digitalWrite(13, HIGH)', 'b.ino': 'delay(500)' });
    const result = await run('search_files', { query: 'digitalWrite' }, doc);
    expect(result.ok && result.content).toContain('a.ino:1');
  });
});
```

- [ ] **Step 2: Run to fail**
- [ ] **Step 3: Implement** (same resolution, caps, and UTF-16 index logic as the previous plan; `notFound` lists current names).
- [ ] **Step 4: Run to pass** — 6 passed.
- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/tools/types.ts frontend/src/ai/tools/files.ts frontend/src/__tests__/ai-file-tools.test.ts
git commit -m "feat(ai): add shared file read/edit tools"
```

---

### Task 5: Circuit and compile tools

**Files:**
- Create: `frontend/src/ai/tools/circuit.ts`
- Test: `frontend/src/__tests__/ai-circuit-tools.test.ts`

**Interfaces:**
- `circuitTools: AgentTool[]` with `read_circuit`, `search_components`, `add_component`, `set_component_property`, `remove_component`, `connect_pins`, `remove_wire`, `compile`.

- [ ] **Step 1: Write the failing tests** — same mock setup and 5 assertions as the previous plan (read, add, unknown-id suggestions, routed connect, compile). Add:

```ts
  it('rejects an unknown pin without adding a wire', async () => {
    state.components = [{ id: 'led_1', metadataId: 'led', x: 30, y: 40, properties: {} }];
    vi.mocked(boardPinPosition).mockReturnValueOnce(null);
    const result = await run('connect_pins', {
      from_component: 'uno', from_pin: 'NOPE', to_component: 'led_1', to_pin: 'A',
    });
    expect(result.ok).toBe(false);
    expect(state.addWire).not.toHaveBeenCalled();
  });
```

- [ ] **Step 2: Run to fail**
- [ ] **Step 3: Implement** (same as previous plan: `read_circuit` with DOM pins, `search_components`, `add_component` + `nextFreeSpot`, property/remove, `connect_pins` using `boardPinPosition` / `calculatePinPosition` and the `finishWireCreation` routing helpers, `remove_wire`, `compile` via `fqbnForLanguage` + `collectSketchFilesForBoard` + `compileOptionsForBoard({initiatedBy:'agent'})`).
- [ ] **Step 4: Run to pass** — 6 passed.
- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/tools/circuit.ts frontend/src/__tests__/ai-circuit-tools.test.ts
git commit -m "feat(ai): add circuit and compile tools"
```

---

### Task 6: Tool registry and per-panel agent loop

**Files:**
- Create: `frontend/src/ai/tools/index.ts`
- Create: `frontend/src/ai/prompt.ts`
- Create: `frontend/src/ai/agent.ts`
- Test: `frontend/src/__tests__/ai-agent-loop.test.ts`

**Interfaces:**
- `allTools`, `toolDefinitions()`, `executeTool(name, rawArgs, ctx)`.
- `buildSystemPrompt()`, `buildProviderMessages(messages)`.
- `runAiTurn(options): Promise<StoredChatMessage[]>`:

```ts
export interface RunTurnOptions {
  doc: Y.Doc;
  projectId: string;
  groupId: string;
  author: string;
  prompt: string;
  messages: StoredChatMessage[];
  provider: ProviderSettings;
  signal: AbortSignal;
  onChange: (messages: StoredChatMessage[]) => void;
  stream?: typeof streamCompletion;
  execute?: typeof executeTool;
}
```

- [ ] **Step 1: Write the failing tests**

```ts
// frontend/src/__tests__/ai-agent-loop.test.ts
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { runAiTurn } from '../ai/agent';

const provider = { mode: 'server' as const, baseUrl: '', model: '', apiKey: '' };

describe('runAiTurn', () => {
  it('runs a tool and records the trace on the private message', async () => {
    const doc = new Y.Doc();
    const changes: any[] = [];
    const stream = async function* () {
      yield { content: 'Reading… ' };
      yield { toolCalls: [{ index: 0, id: 'c1', name: 'read_file', arguments: '{"path":"sketch.ino"}' }] };
      yield { content: 'Done.' };
      yield { done: true };
    };
    const execute = vi.fn(async () => ({ ok: true as const, content: 'void setup(){}', summary: 'read sketch.ino' }));
    const messages = await runAiTurn({
      doc, projectId: 'p1', groupId: 'g1', author: 'Alice', prompt: 'read it',
      messages: [], provider, signal: new AbortController().signal,
      onChange: (next) => changes.push(next), stream, execute,
    });
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(messages[1].text).toContain('Done.');
    expect(messages[1].tools).toEqual([{ name: 'read_file', summary: 'read sketch.ino', ok: true }]);
    expect(messages[1].status).toBe('done');
  });

  it('keeps partial text and marks the turn stopped on abort', async () => {
    const doc = new Y.Doc();
    const controller = new AbortController();
    const stream = async function* () {
      yield { content: 'partial' };
      controller.abort();
      yield { content: ' ignored' };
    };
    const messages = await runAiTurn({
      doc, projectId: 'p1', groupId: 'g1', author: 'A', prompt: 'go',
      messages: [], provider, signal: controller.signal,
      onChange: () => {}, stream,
    });
    expect(messages[1].status).toBe('stopped');
    expect(messages[1].text).toBe('partial');
  });

  it('turns a provider error into an error bubble', async () => {
    const doc = new Y.Doc();
    const stream = async function* () {
      throw new Error('401 bad key');
    };
    const messages = await runAiTurn({
      doc, projectId: 'p1', groupId: 'g1', author: 'A', prompt: 'go',
      messages: [], provider, signal: new AbortController().signal,
      onChange: () => {}, stream: stream as never,
    });
    expect(messages[1].status).toBe('error');
    expect(messages[1].text).toContain('401 bad key');
  });
});
```

- [ ] **Step 2: Run to fail**
- [ ] **Step 3: Implement**

`tools/index.ts`: combine the two lists; map to `{type:'function', function:{name, description, parameters}}`; `executeTool` parses args, catches errors, truncates content.

`prompt.ts`: system prompt with the shared-editing rule and current board/file context; `buildProviderMessages` takes the last 20 complete user/assistant messages.

`agent.ts`:
- Copy `options.messages`; append the user message and an assistant placeholder `{status:'streaming', text:'', tools:[]}`; call `onChange`.
- Build `providerMessages` from the copy before the placeholder + system prompt.
- Loop ≤ 8 steps. Collect `calls` by index. Append content; throttle `onChange` to 80 ms. If `signal.aborted` → `status:'stopped'`, break.
- No calls → break. Else run each tool sequentially with `{doc, groupId}`; add traces; append the assistant tool-call message and each `{role:'tool', tool_call_id, content}` to the in-memory provider messages.
- Success → `status:'done'`; exception → append `\n\n[AI error: …]`, `status:'error'`; abort → `'stopped'`.
- Always flush the final `onChange`, `trimMessages` to 100, and return the copy. The panel persists.
- The provider request includes `provider` only in custom mode.

- [ ] **Step 4: Run to pass** — 3 passed.
- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/tools/index.ts frontend/src/ai/prompt.ts frontend/src/ai/agent.ts frontend/src/__tests__/ai-agent-loop.test.ts
git commit -m "feat(ai): run a per-panel tool loop against the shared project"
```

---

### Task 7: AI drawer with provider settings

**Files:**
- Create: `frontend/src/components/collab/CollabAiPanel.tsx`
- Create: `frontend/src/components/collab/CollabAiPanel.css`
- Modify: `frontend/src/pages/CollabProjectPage.tsx`
- Test: `frontend/src/__tests__/ai-panel-state.test.ts`

**Interfaces:**
- `CollabAiPanel({ doc, projectId }: { doc: Y.Doc; projectId: string })`.
- Exports `canSend(prompt: string, busy: boolean): boolean` and `needsSetup(status, provider): boolean` for tests.

- [ ] **Step 1: Write the failing tests**

```ts
// frontend/src/__tests__/ai-panel-state.test.ts
import { describe, expect, it } from 'vitest';
import { canSend, needsSetup } from '../components/collab/CollabAiPanel';

describe('AI panel state', () => {
  it('blocks empty sends and sends while busy', () => {
    expect(canSend('hello', false)).toBe(true);
    expect(canSend('   ', false)).toBe(false);
    expect(canSend('hello', true)).toBe(false);
  });

  it('needs setup when neither the server nor the browser has a provider', () => {
    const server = { enabled: true, model: 'm', customAllowed: true };
    const none = { enabled: false, model: null, customAllowed: true };
    expect(needsSetup(server, { mode: 'server', baseUrl: '', model: '', apiKey: '' })).toBe(false);
    expect(needsSetup(none, { mode: 'server', baseUrl: '', model: '', apiKey: '' })).toBe(true);
    expect(needsSetup(none, { mode: 'custom', baseUrl: 'https://x/v1', model: 'm', apiKey: '' })).toBe(false);
  });
});
```

- [ ] **Step 2: Run to fail**
- [ ] **Step 3: Implement the panel**

- Floating `AI` button and drawer; header "Your AI" with a settings gear, "New chat", and close.
- Setup card when `needsSetup`: radio `Server AI` (disabled unless `enabled`, shows the server model) / `My own AI`; fields base URL, model, API key (password with show/hide); Save. Persist with `saveProvider`.
- Messages from `loadChat(projectId)` on mount; `busy` local state; `abortRef`.
- Send: `canSend`; create `AbortController`; `runAiTurn({..., onChange: (next) => { setMessages(next); saveChat(projectId, next); }})`.
- Stop: `abort()`; the agent marks the message `stopped`.
- Provider payload: `mode === 'custom' ? {base_url, model, api_key} : undefined`.
- Setup hint when the status call fails or `customAllowed` is false.
- "New chat" clears the store and state.
- CSS: fixed right drawer, 380 px, full width under 720 px; app colours; z-index below modals; no layout shift.

- [ ] **Step 4: Integrate**

In `CollabProjectPage.tsx`:

```tsx
const doc = useCollabStore((s) => s.doc);
// ...
{doc && id && <CollabAiPanel doc={doc} projectId={id} />}
```

The `id` param already exists in the component.

- [ ] **Step 5: Test + lint**

Run: `cd frontend && npx vitest run src/__tests__/ai-panel-state.test.ts`
Expected: 2 passed.

Run: `cd frontend && npx eslint src/ai src/components/collab/CollabAiPanel.tsx src/pages/CollabProjectPage.tsx`
Expected: no new errors.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/components/collab/CollabAiPanel.tsx frontend/src/components/collab/CollabAiPanel.css frontend/src/pages/CollabProjectPage.tsx frontend/src/__tests__/ai-panel-state.test.ts
git commit -m "feat(ai): add per-person AI drawer with BYO provider"
```

---

### Task 8: Streaming proxy config, env, docs, verification

**Files:**
- Modify: `frontend/nginx.conf`
- Modify: `docker/nginx.conf`
- Modify: `.env.example`
- Modify: `docker-compose.yml` (`extra_hosts` for host Ollama)
- Modify: `docs/deployment/home-server.md`
- Modify: `README.md` (one line under self-hosting)

- [ ] **Step 1: Add the nginx streaming location** (same `/api/ai/` block as the previous plan; `proxy_buffering off; proxy_cache off; X-Accel-Buffering` comes from the app). Verify with `nginx -t` if available.

- [ ] **Step 2: Document env**

`.env.example`:

```dotenv
# Optional server-default AI provider. If unset, each person can still
# configure their own provider inside the AI panel.
# VELXIO_AI_BASE_URL=https://openrouter.ai/api/v1
# VELXIO_AI_API_KEY=sk-or-...
# VELXIO_AI_MODEL=anthropic/claude-sonnet-4
# VELXIO_AI_MAX_OUTPUT_TOKENS=2048
# VELXIO_AI_MAX_CONCURRENT=3
# VELXIO_AI_REQUESTS_PER_MINUTE=20
# Allow a local Ollama over plain HTTP (localhost / 127.0.0.1 / host.docker.internal only):
# VELXIO_AI_ALLOW_HTTP=1
```

`docker-compose.yml`: `extra_hosts: ["host.docker.internal:host-gateway"]`.

- [ ] **Step 3: Docs**

Add "Per-person AI panels" to `docs/deployment/home-server.md`: how each person configures their own provider, the server-default option, the cost/trust split, Ollama via `host.docker.internal`, the localStorage key warning + "Forget key", and that chats are private and not in snapshots.

- [ ] **Step 4: Run all new tests**

```bash
cd backend && python -m pytest tests/test_ai_proxy.py -v
cd ../frontend && npx vitest run src/__tests__/ai-sse.test.ts src/__tests__/ai-chat-store.test.ts src/__tests__/ai-file-tools.test.ts src/__tests__/ai-circuit-tools.test.ts src/__tests__/ai-agent-loop.test.ts src/__tests__/ai-panel-state.test.ts
```

Expected: all pass. Then the collab suites to catch regressions:

```bash
cd frontend && npx vitest run src/__tests__/collab-*.test.ts
cd ../backend && python -m pytest tests/ -q
```

- [ ] **Step 5: Commit**

```bash
git add frontend/nginx.conf docker/nginx.conf .env.example docker-compose.yml docs/deployment/home-server.md README.md
git commit -m "docs(ai): document per-person AI providers and disable SSE buffering"
```

---

## Manual acceptance

1. Deploy with no AI env variables. Open a project → the AI button appears; the setup card offers "My own AI" only.
2. On browser A, configure provider A (e.g. OpenRouter key, model X). Send "blink the built-in LED every 500 ms".
3. On browser B, configure provider B (e.g. a different provider/model). Send "what does the current sketch do?".
4. Confirm A and B each see only their own conversation, both see the file edits, and both streams run at the same time.
5. Stop A's turn from A; B's turn continues.
6. Reload A mid-turn: the partial message loads as stopped, not streaming.
7. Configure a bad key in B: the error names the provider status and the chat remains usable after fixing it.
8. On the server, set `VELXIO_AI_BASE_URL/KEY/MODEL`, recreate the container, and confirm "Use this server's AI" appears and works without a browser key.
