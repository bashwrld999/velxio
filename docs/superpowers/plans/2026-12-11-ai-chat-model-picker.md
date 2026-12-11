# AI Chat Model Picker and Token Usage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the per-person AI drawer a provider-driven model picker, real token accounting, and the chat comforts of the reference agents.

**Architecture:** A new proxy endpoint asks the active OpenAI-compatible provider for its `/models`, normalizes the result, and caches it for 300 s. Chat requests may name a model; server mode honors it subject to an optional `VELXIO_AI_MODELS` allowlist and the cached list. The stream asks for `usage`, the agent sums it per turn and stores a per-project usage record, and the drawer renders a picker, a counter, Markdown, tool cards, queueing, and prompt history.

**Tech Stack:** FastAPI + httpx + pytest; React 19 + TypeScript + Vitest; `react-markdown` + `remark-gfm` (already installed).

**Spec:** `docs/superpowers/specs/2026-12-11-ai-chat-model-picker-and-token-usage-design.md`

## Global Constraints

- No new npm or Python dependencies.
- The provider key never leaves the browser except through the existing proxy over HTTPS; never log or persist it server-side.
- Keep `VELXIO_AI_MODEL` working as the default; an older client that omits `model` must still get it.
- `stream_options` must degrade gracefully: a provider that rejects it still streams.
- All new UI strings are hardcoded English, matching `CollabAiPanel.tsx`.
- The panel must keep working in the OSS build and the pro overlay (hidden when collaboration is off).
- Tests must pass with: `cd frontend && npx vitest run <files>` and `python -m pytest backend/tests/test_ai_proxy.py backend/tests/test_ai_models.py` using the interpreter that has FastAPI installed (`/tmp/opencode/pyenv/bin/python` locally).

## Review Focus

- A provider that reports `usage` only on the final chunk with an empty `choices` array: the parser must still surface it, or every token count reads zero.
- A provider that returns 400 for `stream_options`: the chat must retry once without it instead of failing the turn.
- A provider whose model list mixes non-chat entries (`type: "embedding"`) or uses OpenRouter's per-token `pricing` shape: the picker must show chat models with sane prices, not raw objects or zeros.
- A remembered model that disappears from a loaded list: Send is blocked with a banner; it never silently switches to another model.
- Retrying an answer whose turn already edited the shared project: Retry is not offered, so a second LED is never added for the other collaborator.

---

## File Structure

**Backend**
- `backend/app/ai/config.py` — add `model_allowlist()`.
- `backend/app/ai/routes.py` — add `POST /models`, model selection, `stream_options` retry, `defaultModel` in status.
- `backend/tests/test_ai_models.py` (new) — list normalization, caching, allowlist, model selection, stream retry.
- `backend/tests/test_ai_proxy.py` — update the status/forced-model expectations.

**Frontend data**
- `frontend/src/ai/types.ts` — `AiModel`, `ModelList`, `Usage`, `UsageRecord`, new message/provider fields.
- `frontend/src/ai/models.ts` (new) — normalize/list/search/label/availability helpers.
- `frontend/src/ai/provider.ts` — `fetchModels`.
- `frontend/src/ai/sse.ts` — parse `usage` and `model`.
- `frontend/src/ai/chatStore.ts` — usage record, `supportsTools` round-trip.
- `frontend/src/ai/agent.ts` — usage sum, retry mode, mutated flag, tool suppression.
- `frontend/src/ai/usageFormat.ts` (new) — token/cost/context formatting.
- `frontend/src/ai/promptHistory.ts` (new) — Up/Down recall.
- `frontend/src/ai/chatActions.ts` (new) — `canRetry`, `lastRetryableAssistant`.
- `frontend/src/ai/streamText.ts` (new) — close an unterminated fence while streaming.

**Frontend UI**
- `frontend/src/components/collab/ai/AiModelPicker.tsx` (new)
- `frontend/src/components/collab/ai/TokenCounter.tsx` (new)
- `frontend/src/components/collab/ai/ChatMarkdown.tsx` (new)
- `frontend/src/components/collab/ai/ToolTraceList.tsx` (new)
- `frontend/src/components/collab/CollabAiPanel.tsx` — wire it together.
- `frontend/src/components/collab/CollabAiPanel.css` — picker, counter, cards, queue, jump button.

**Tests**
- `frontend/src/__tests__/ai-models.test.ts`
- `frontend/src/__tests__/ai-usage-format.test.ts`
- `frontend/src/__tests__/ai-prompt-history.test.ts`
- `frontend/src/__tests__/ai-chat-actions.test.ts`
- `frontend/src/__tests__/ai-stream-text.test.ts`
- extend `ai-sse.test.ts`, `ai-chat-store.test.ts`, `ai-agent-loop.test.ts`, `ai-panel-state.test.ts`.

**Docs**
- `docs/deployment/home-server.md`

---

### Task 1: Proxy model list and allowlist

**Files:**
- Modify: `backend/app/ai/config.py`
- Modify: `backend/app/ai/routes.py`
- Test: `backend/tests/test_ai_models.py`

**Interfaces:**
- Consumes: existing `load_ai_config()`, `current_limits()`, `_check_url()`, `_client_factory`, `_rate_buckets`.
- Produces:
  - `model_allowlist() -> list[str]`
  - `normalize_models(payload: object) -> list[dict[str, object]]`
  - `async _fetch_models(base_url: str, api_key: str, refresh: bool) -> list[dict[str, object]]`
  - `POST /api/ai/models` accepting `{"provider": {...} | absent, "refresh": bool}` and returning
    `{"source": "server"|"custom", "base_url": str, "restricted": bool, "fetched_at": int, "models": [...]}`
  - Each model: `{"id", "name", "context", "max_output", "tools", "reasoning", "input_price", "output_price"}`, unknown values `null`, prices USD per 1M tokens.

- [ ] **Step 1: Write failing tests**

Add `backend/tests/test_ai_models.py` with the existing `make_app`, `clean_env` (also clears `VELXIO_AI_MODELS` and `ai_routes._models_cache`), `install_mock` helpers copied from `test_ai_proxy.py`. Tests:

```python
def test_models_normalizes_opencode_shape(monkeypatch):
    # handler returns {"object":"list","data":[{"id":"m1","name":"Model 1",
    #   "type":"chat","limit":{"context":1000000,"output":32000},
    #   "capabilities":{"tools":{"supported":True}},
    #   "cost":{"text":{"input":{"price":0.15},"output":{"price":0.6}}}}]}
    # assert one model with name/context/max_output/tools/input_price/output_price

def test_models_normalizes_openrouter_pricing_and_skips_non_chat(monkeypatch):
    # data: {"id":"a","pricing":{"prompt":"0.000001","completion":"0.000002"}},
    #       {"id":"e","type":"embedding"}
    # assert only "a", input_price == 1.0, output_price == 2.0, context is None

def test_models_uses_allowlist_and_caches(monkeypatch):
    # VELXIO_AI_MODELS="a"; upstream returns a,b; two calls -> handler called once;
    # response restricted True, ids ["a"]

def test_models_falls_back_to_allowlist_when_upstream_fails(monkeypatch):
    # VELXIO_AI_MODELS="a"; handler returns 500; status 200, ids ["a"], metadata null

def test_models_requires_a_provider():
    # no env, no body provider -> 503

def test_models_custom_provider_validates_url():
    # provider base_url http://localhost:11434/v1 without flag -> 422
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd /home/bashwrld/dev/velxio && /tmp/opencode/pyenv/bin/python -m pytest backend/tests/test_ai_models.py -v`
Expected: FAIL with 404 for `/api/ai/models` and `ImportError` for `normalize_models`.

- [ ] **Step 3: Implement config helper and route**

`config.py`:
```python
def model_allowlist() -> list[str]:
    raw = os.getenv("VELXIO_AI_MODELS", "")
    return [item.strip() for item in raw.split(",") if item.strip()]
```

`routes.py` additions:
- Imports: `hashlib`, `platform` if needed; reuse `Any`.
- `class ModelsRequest(BaseModel)` with `provider: CustomProvider | None = None` and `refresh: bool = False`.
- Cache: `_MODELS_TTL = 300.0`, `_MODELS_ERROR_TTL = 30.0`, `_models_cache: dict[tuple[str, str], tuple[float, list[dict[str, Any]] | None, str | None]] = {}`.
- `_cache_key(base_url, api_key)` = `(base_url, hashlib.sha256(api_key.encode()).hexdigest()[:16])`.
- `_target(provider)` returns `(base_url, api_key)`; refactor `_resolve` to use it and keep the existing error strings.
- `normalize_models` per the mapping: `payload["data"]` when present, else the list itself; skip empty/oversized ids; skip `type` that is not `"chat"`; context from `limit.context` / `context_length` / `context_window`; max output from `limit.output` / `max_output_tokens`; tools/reasoning from `capabilities.*.supported`; prices from `cost.text.input.price` / `cost.text.output.price` (per 1M) or `pricing.prompt` / `pricing.completion` × 1_000_000; dedupe by id; cap 500.
- `_fetch_models` uses `GET f"{base_url}/models"` with the same auth/user-agent/`x-opencode-session` headers as chat (generate a random session when absent), 15 s connect / 20 s read timeout, writes success for 300 s and failure for 30 s.
- Route: resolve target → rate-limit with the existing bucket → `_fetch_models` → intersect `model_allowlist()` and set `restricted` → return the shape above. On upstream failure with an allowlist, return the allowlist rows with null metadata; otherwise 502 with the upstream status and a 500-char message.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd /home/bashwrld/dev/velxio && /tmp/opencode/pyenv/bin/python -m pytest backend/tests/test_ai_models.py backend/tests/test_ai_proxy.py -q`
Expected: PASS (existing proxy tests still green).

- [ ] **Step 5: Commit**

```bash
git add backend/app/ai/config.py backend/app/ai/routes.py backend/tests/test_ai_models.py
git commit -m "feat(ai): expose the provider's model list with an optional allowlist"
```

---

### Task 2: Chat honors a chosen model and asks for usage

**Files:**
- Modify: `backend/app/ai/routes.py`
- Modify: `backend/tests/test_ai_proxy.py`
- Test: `backend/tests/test_ai_models.py`

**Interfaces:**
- Consumes: Task 1's `_target`, `_cache_key`, `model_allowlist`, `_models_cache`, `_MODEL_ID_RE`.
- Produces: `ChatRequest.model: str | None`; a private `_choose_model(requested, default, base_url, api_key) -> str`; `_send_streaming(...)` that retries without `stream_options`.

- [ ] **Step 1: Write failing tests**

In `test_ai_models.py`:

```python
def test_chat_honors_requested_model_when_cached(monkeypatch):
    # server env + upstream /models returns {"data":[{"id":"a"},{"id":"b"}]}
    # prime the list via POST /models, then POST /chat with model "b"
    # assert upstream chat body model == "b"

def test_chat_rejects_model_missing_from_cached_list(monkeypatch):
    # same prime, then /chat model "z" -> 422 "not available"

def test_chat_allowlist_rejects_other_models(monkeypatch):
    # VELXIO_AI_MODELS="a"; /chat model "b" -> 422; model "a" -> 200

def test_chat_adds_stream_options_and_retries_without_it(monkeypatch):
    # handler: first body has stream_options -> 400 with "stream_options is not supported";
    # second -> 200 SSE. Assert two calls, second body lacks stream_options, response 200.
```

In `test_ai_proxy.py`, update `test_server_default_forces_model_and_key` to send no `model` (it stays the default test), and add `"defaultModel": "test/model"` / `None` to the two `/status` assertions.

- [ ] **Step 2: Run to verify failure**

Run: `/tmp/opencode/pyenv/bin/python -m pytest backend/tests/test_ai_models.py -q`
Expected: FAIL because chat still forces the server model and never sends `stream_options`.

- [ ] **Step 3: Implement**

- Add `model: str | None = None` to `ChatRequest` (keep `extra="allow"`).
- `_MODEL_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$")`.
- `_choose_model`: allowlist wins (default always allowed, other requested ids must be listed); otherwise use the cached list for `(base_url, key)` when present and reject ids it does not contain; otherwise accept a pattern-valid id; no id → default.
- Call `_choose_model` after `_resolve`; set `payload["model"]` to the result.
- Add `payload["stream_options"] = {"include_usage": True}`.
- `_send_streaming(client, url, payload, headers)`: send; on 400 whose body contains `stream_options` or `include_usage`, close it, rebuild without `stream_options`, send again, and return `(response, preloaded_body | None)`.
- Use it in `ai_chat`; keep the existing error-body passthrough and `_in_flight` accounting.
- `/status` adds `"defaultModel": cfg.model if cfg is not None else None`.

- [ ] **Step 4: Run the tests**

Run: `/tmp/opencode/pyenv/bin/python -m pytest backend/tests/test_ai_proxy.py backend/tests/test_ai_models.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/ai/routes.py backend/tests/test_ai_proxy.py backend/tests/test_ai_models.py
git commit -m "feat(ai): honor the selected model and request stream usage"
```

---

### Task 3: Frontend types, model fetch, and catalog helpers

**Files:**
- Modify: `frontend/src/ai/types.ts`
- Modify: `frontend/src/ai/provider.ts`
- Create: `frontend/src/ai/models.ts`
- Test: `frontend/src/__tests__/ai-models.test.ts`

**Interfaces:**
- Produces:
  - `AiModel { id: string; name: string; context: number | null; maxOutput: number | null; tools: boolean | null; reasoning: boolean | null; inputPrice: number | null; outputPrice: number | null }`
  - `ModelList { source: 'server' | 'custom'; baseUrl: string; restricted: boolean; fetchedAt: number; models: AiModel[] }`
  - `Usage { prompt: number; completion: number; cached: number; total: number; estimated: boolean }`
  - `normalizeModels(raw: unknown): AiModel[]`
  - `findModel(models: AiModel[], id: string): AiModel | undefined`
  - `matchesModelQuery(model: AiModel, query: string): boolean`
  - `modelLabel(model: AiModel): string`
  - `modelAvailability(models: AiModel[] | null, selectedId: string, defaultId: string | null): 'ok' | 'missing' | 'unknown'`
  - `fetchModels(provider: ProviderSettings, options?: { refresh?: boolean; signal?: AbortSignal }): Promise<ModelList>`

- [ ] **Step 1: Write failing tests**

`ai-models.test.ts`: normalization of camel/snake fields, nulls for missing fields, non-chat filtering, dedupe, query matching by id/name, label fallback to id, `modelAvailability` returns `ok` for empty selection/default and `missing` only when a loaded list lacks it, `unknown` when `models === null`.

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/__tests__/ai-models.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement types, helpers, and fetch**

- Add the types above to `types.ts`; extend `ProviderSettings` with `supportsTools?: boolean | null`, `AiStatus` with `defaultModel?: string | null` (optional so older servers and existing mocks still typecheck), `ChatRequest` with `model?: string`, `ProviderDelta` with `usage?: Usage; model?: string`, `StoredChatMessage` with `model?: string; usage?: Usage; mutated?: boolean`, `ToolTrace` with `detail?: string`.
- `models.ts` implements the pure helpers; `normalizeModels` accepts an array or `{ models: [...] }` and coerces finite numbers only.
- `provider.ts` `fetchModels` POSTs to `${getApiBase()}/ai/models` with `{ refresh, provider? }`, where a custom provider sends `{ base_url, model, api_key }`; non-2xx throws `AiRequestError` using the same detail parsing as `streamCompletion` (extract that parsing into a local helper if needed).

- [ ] **Step 4: Run tests**

Run: `cd frontend && npx vitest run src/__tests__/ai-models.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/types.ts frontend/src/ai/provider.ts frontend/src/ai/models.ts frontend/src/__tests__/ai-models.test.ts
git commit -m "feat(ai): fetch and normalize the provider's model catalog"
```

---

### Task 4: Parse usage and the served model from the stream

**Files:**
- Modify: `frontend/src/ai/sse.ts`
- Test: `frontend/src/__tests__/ai-sse.test.ts`

**Interfaces:**
- Produces: `ProviderDelta.usage` normalized to `Usage`; `ProviderDelta.model` set from the first top-level `model` field.

- [ ] **Step 1: Write failing tests**

Add to `ai-sse.test.ts`:

```ts
it('yields usage from a final chunk with no choices', async () => {
  // data: {"model":"m1","choices":[{"delta":{"content":"hi"}}]}
  // data: {"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,
  //         "prompt_tokens_details":{"cached_tokens":2}}}
  // assert usage {prompt:10, completion:5, cached:2, total:15, estimated:false}
  // and model "m1"
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/__tests__/ai-sse.test.ts`
Expected: FAIL, `usage` is undefined.

- [ ] **Step 3: Implement**

Read `parsed.usage` before the `choices[0]` guard; normalize `prompt_tokens`, `completion_tokens`, `total_tokens` (fallback prompt+completion), and `prompt_tokens_details.cached_tokens`; yield it with `model` even when `choice` is absent. Keep `[DONE]` behavior.

- [ ] **Step 4: Run tests**

Run: `cd frontend && npx vitest run src/__tests__/ai-sse.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/sse.ts frontend/src/__tests__/ai-sse.test.ts
git commit -m "feat(ai): read token usage and the served model from the stream"
```

---

### Task 5: Per-project usage record and provider capability

**Files:**
- Modify: `frontend/src/ai/chatStore.ts`
- Test: `frontend/src/__tests__/ai-chat-store.test.ts`

**Interfaces:**
- Produces:
  - `UsageRecord extends Usage { turns: number; lastPrompt: number; lastModel: string | null; byModel: Record<string, { prompt: number; completion: number; cached: number }> }`
  - `loadUsage(projectId): UsageRecord`
  - `addTurnUsage(projectId, input: { model: string; usage: Usage; promptTokens: number }): UsageRecord`
  - `clearUsage(projectId): void`
  - `saveProvider`/`loadProvider` round-trip `supportsTools` (boolean or null).

- [ ] **Step 1: Write failing tests**

- `loadUsage` returns zeros for a new project.
- `addTurnUsage` adds prompt/completion/cached, increments `turns`, sets `lastPrompt` and `lastModel`, and accumulates `byModel[model]`.
- `clearUsage` resets it.
- `saveProvider({..., supportsTools:false})` then `loadProvider().supportsTools === false`; an old stored object without the field loads as `null`.
- Messages with `model`, `usage`, `mutated`, and `tools[].detail` survive `saveChat`/`loadChat`.

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/__tests__/ai-chat-store.test.ts`
Expected: FAIL, `loadUsage` is not exported.

- [ ] **Step 3: Implement**

Use the existing `read`/`write`/`remove` helpers with key `velxio.ai.usage.<projectId>.v1`. Validate every numeric field (`Number.isFinite`, non-negative) on load and default the record to `{prompt:0,completion:0,cached:0,total:0,estimated:false,turns:0,lastPrompt:0,lastModel:null,byModel:{}}`. Persist `supportsTools` only when it is a boolean; `loadProvider` maps anything else to `null`.

- [ ] **Step 4: Run tests**

Run: `cd frontend && npx vitest run src/__tests__/ai-chat-store.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/chatStore.ts frontend/src/__tests__/ai-chat-store.test.ts
git commit -m "feat(ai): persist per-project token usage and model capability"
```

---

### Task 6: Agent usage, retry mode, mutated flag, no-tools mode

**Files:**
- Modify: `frontend/src/ai/agent.ts`
- Test: `frontend/src/__tests__/ai-agent-loop.test.ts`

**Interfaces:**
- Consumes: `Usage` type, `addTurnUsage` from Task 5, `ProviderDelta.usage/model` from Task 4.
- Produces: `RunTurnOptions.retry?: boolean`; assistant messages carry `usage`, `model`, `mutated`; `provider.supportsTools === false` sends no tools.

- [ ] **Step 1: Write failing tests**

- The fake stream yields a content delta plus `{usage:{prompt:10,completion:5,cached:2,total:15,estimated:false}}`; after `runAiTurn`, the assistant message has that usage and `loadUsage(projectId)` has `turns: 1`.
- Usage across two stream calls (one tool step) sums to 30 prompt / 10 completion.
- With no usage at all, the assistant usage has `estimated: true` and a positive total.
- A tool call to `write_file` sets `mutated: true`; a text-only answer leaves it false/undefined.
- `retry: true` does not append a second user message: `messages` keeps the original count + 1 assistant.
- `provider.supportsTools === false`: the stream mock receives `tools === undefined`.

Call `clearUsage(projectId)` in the test `beforeEach` so totals do not leak between tests.

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/__tests__/ai-agent-loop.test.ts`
Expected: FAIL on the new assertions.

- [ ] **Step 3: Implement**

- Accumulate `turnUsage` from every delta's `usage`; track `lastRequestUsage`; set `assistant.model` from the first `delta.model` or `provider.model`.
- In `finally`, if `turnUsage.total === 0`, estimate `prompt = ceil(JSON.stringify(conversation).length / 4)` and `completion = ceil(assistant.text.length / 4)`, set `estimated = true`.
- If `turnUsage.total > 0`, call `addTurnUsage(projectId, { model: assistant.model || 'server-default', usage: turnUsage, promptTokens: lastRequestUsage.prompt + lastRequestUsage.completion })`.
- `retry` skips the new user message; otherwise unchanged.
- Set `mutated = true` when a successful tool is in `CIRCUIT_MUTATIONS` or `FILE_MUTATIONS`; assign before returning.
- Build `const tools = provider.supportsTools === false ? undefined : toolDefinitions()` and pass it; when tools are off, skip the completion gate.
- Add `detail: (result.ok ? result.content : result.error).slice(0, 800)` to each `ToolTrace`.
- Add `model: options.provider.model || undefined` to the `stream({...})` request so server mode names the chosen model.

- [ ] **Step 4: Run tests**

Run: `cd frontend && npx vitest run src/__tests__/ai-agent-loop.test.ts src/__tests__/ai-circuit-tools.test.ts`
Expected: PASS (existing tests stay green).

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/agent.ts frontend/src/__tests__/ai-agent-loop.test.ts
git commit -m "feat(ai): account tokens per turn and support retry and chat-only models"
```

---

### Task 7: Model picker and stale-model gate

**Files:**
- Create: `frontend/src/components/collab/ai/AiModelPicker.tsx`
- Modify: `frontend/src/components/collab/CollabAiPanel.tsx`
- Modify: `frontend/src/components/collab/CollabAiPanel.css`
- Test: `frontend/src/__tests__/ai-panel-state.test.ts`

**Interfaces:**
- Consumes: `fetchModels`, `ModelList`, `modelAvailability`, `matchesModelQuery`, `modelLabel`.
- Produces: `canSend(prompt: string, busy: boolean, modelResolved?: boolean): boolean` (default true); `AiModelPicker` props:
  `{ list: ModelList | null; loading: boolean; error: string | null; selectedId: string; defaultId: string | null; mode: 'server' | 'custom'; onSelect(model: AiModel): void; onSelectDefault(): void; onManualId(id: string): void; onRefresh(): void; onClose(): void }`

- [ ] **Step 1: Write failing test**

Extend `ai-panel-state.test.ts`: `canSend('hi', false, false)` is false, `canSend('hi', false, true)` true, and the two-argument call still works.

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/__tests__/ai-panel-state.test.ts`
Expected: FAIL (third argument ignored).

- [ ] **Step 3: Implement the picker and wire it**

- `AiModelPicker` renders a search input, a "Server default" row in server mode, model rows (name, id, `context` badge, price badge, "chat only" when `tools === false`), the `restricted` note, loading/error states, Retry, Refresh, and a manual id field in custom mode.
- Panel: load models when the drawer opens and when `mode`/`baseUrl`/`apiKey` change; keep `models`, `modelsLoading`, `modelsError`. Header shows a button labelled from the selected model (`findModel(...)?.name ?? provider.model ?? status.defaultModel ?? 'Server AI'`) that opens the picker; ⚙ keeps the provider setup. Refresh calls `fetchModels(provider, { refresh: true })`.
- Selecting saves `{...provider, model: id, supportsTools: model.tools}`; the default row saves `model: ''` and `supportsTools: null`.
- Compute `modelResolved` with `modelAvailability(models?.models ?? null, provider.model, status.defaultModel)` and pass it to `canSend`; when a loaded list lacks the remembered model, show a banner and keep Send disabled. A failed list load leaves Send enabled.
- If a turn error mentions tool support, render the hint "This model may not support tools; pick a tool-capable model."

- [ ] **Step 4: Run tests and typecheck**

Run: `cd frontend && npx vitest run src/__tests__/ai-panel-state.test.ts && npx tsc -p tsconfig.app.json --noEmit 2>&1 | grep -E "ai/|collab/ai" | head`
Expected: PASS; no new type errors in the touched files.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/collab/ai/AiModelPicker.tsx frontend/src/components/collab/CollabAiPanel.tsx frontend/src/components/collab/CollabAiPanel.css frontend/src/__tests__/ai-panel-state.test.ts
git commit -m "feat(ai): pick the model from the provider's live list"
```

---

### Task 8: Token counter, context fill, and cost

**Files:**
- Create: `frontend/src/ai/usageFormat.ts`
- Create: `frontend/src/components/collab/ai/TokenCounter.tsx`
- Modify: `frontend/src/components/collab/CollabAiPanel.tsx`
- Modify: `frontend/src/components/collab/CollabAiPanel.css`
- Test: `frontend/src/__tests__/ai-usage-format.test.ts`

**Interfaces:**
- Produces:
  - `formatTokens(n: number): string` (`999`, `1.2k`, `12.3k`, `1.2M`)
  - `formatUsd(value: number): string` (`<$0.01` below a cent)
  - `estimateCost(usage: {prompt:number; completion:number}, inputPrice: number|null, outputPrice: number|null): number | null`
  - `contextFill(lastPrompt: number, context: number|null): number | null`
  - `TokenCounter` props `{ record: UsageRecord; model: AiModel | null; onReset(): void }`

- [ ] **Step 1: Write failing tests**

`ai-usage-format.test.ts`: token thresholds; `<` formatting; cost returns null when either price is missing and computes `(prompt/1e6)*input + (completion/1e6)*output`; `contextFill(800_000, 1_000_000) === 0.8` and null without a context.

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/__tests__/ai-usage-format.test.ts`
Expected: FAIL, module missing.

- [ ] **Step 3: Implement**

`TokenCounter` shows `~` when `estimated`, a `12.3k tokens` button, and a popover with input/output/cached, turns, context fill from the last request, estimated cost for the current model when prices are known, and Reset. Panel loads the record per project (Task 5), refreshes it after every turn, clears it on New, and shows a yellow `80% of context used · start a new chat` hint at ≥80%.

- [ ] **Step 4: Run tests**

Run: `cd frontend && npx vitest run src/__tests__/ai-usage-format.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/usageFormat.ts frontend/src/components/collab/ai/TokenCounter.tsx frontend/src/components/collab/CollabAiPanel.tsx frontend/src/components/collab/CollabAiPanel.css frontend/src/__tests__/ai-usage-format.test.ts
git commit -m "feat(ai): show token usage, context fill, and estimated cost"
```

---

### Task 9: Markdown answers, copy/retry, and expandable tool cards

**Files:**
- Create: `frontend/src/ai/chatActions.ts`
- Create: `frontend/src/ai/streamText.ts`
- Create: `frontend/src/components/collab/ai/ChatMarkdown.tsx`
- Create: `frontend/src/components/collab/ai/ToolTraceList.tsx`
- Modify: `frontend/src/components/collab/CollabAiPanel.tsx`
- Modify: `frontend/src/components/collab/CollabAiPanel.css`
- Test: `frontend/src/__tests__/ai-chat-actions.test.ts`, `frontend/src/__tests__/ai-stream-text.test.ts`

**Interfaces:**
- Produces:
  - `canRetry(message: StoredChatMessage): boolean`
  - `lastRetryableAssistant(messages: StoredChatMessage[]): StoredChatMessage | null`
  - `closeOpenFence(text: string): string` — appends the matching fence marker when the text ends inside a fence
  - `ChatMarkdown({ text, streaming }: { text: string; streaming?: boolean })`
  - `ToolTraceList({ traces }: { traces: ToolTrace[] })`

- [ ] **Step 1: Write failing tests**

- `canRetry` false for user messages, streaming answers, and `mutated: true`; true for a plain assistant answer and an errored answer without mutation.
- `lastRetryableAssistant` returns the final answer only when it is retryable.
- `closeOpenFence` closes a text that ends inside a triple-backtick fence, leaves a balanced text unchanged, and respects tilde fences.
- A Markdown smoke test is optional; the renderer must not use `dangerouslySetInnerHTML`.

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/__tests__/ai-chat-actions.test.ts src/__tests__/ai-stream-text.test.ts`
Expected: FAIL, modules missing.

- [ ] **Step 3: Implement**

- `ChatMarkdown` wraps `ReactMarkdown` + `remarkGfm`; assistant text is passed through `closeOpenFence` while streaming; custom `pre`/`code` renderers add a language label and a Copy button; links get `target="_blank" rel="noreferrer"`.
- `ToolTraceList` renders each trace as `<details>` (open when `!ok`) with the one-line summary and `detail`; keep the chips for the collapsed state.
- Panel: assistant messages use `ChatMarkdown`; add Copy on every answer and Retry on `lastRetryableAssistant`, calling `runAiTurn({ retry: true, messages: messages.filter(m => m.id !== last.id), ... })`; a Retry is disabled while busy.
- The answer head appends `message.model` in a muted span when present, so a conversation that switched models says which one answered.
- Store `detail` from Task 6; CSS for `details`, pre/code, and action buttons.

- [ ] **Step 4: Run tests**

Run: `cd frontend && npx vitest run src/__tests__/ai-chat-actions.test.ts src/__tests__/ai-stream-text.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/chatActions.ts frontend/src/ai/streamText.ts frontend/src/components/collab/ai/ChatMarkdown.tsx frontend/src/components/collab/ai/ToolTraceList.tsx frontend/src/components/collab/CollabAiPanel.tsx frontend/src/components/collab/CollabAiPanel.css frontend/src/__tests__/ai-chat-actions.test.ts frontend/src/__tests__/ai-stream-text.test.ts
git commit -m "feat(ai): render markdown answers with copy, retry, and tool details"
```

---

### Task 10: Queueing, prompt history, Escape, and jump-to-latest

**Files:**
- Create: `frontend/src/ai/promptHistory.ts`
- Modify: `frontend/src/components/collab/CollabAiPanel.tsx`
- Modify: `frontend/src/components/collab/CollabAiPanel.css`
- Test: `frontend/src/__tests__/ai-prompt-history.test.ts`

**Interfaces:**
- Produces:
  - `userPrompts(messages: StoredChatMessage[]): string[]`
  - `recallPrompt(prompts: string[], index: number | null, direction: 'up' | 'down'): { index: number | null; text: string }`
- Panel behaviour: Enter while busy queues exactly one prompt; it is shown above the composer with a cancel action and sent after a normal completion, not after Stop; Up/Down in an empty composer recall history; Escape stops a running turn (picker first); jump-to-latest appears when scrolled away from the bottom.

- [ ] **Step 1: Write failing tests**

- `userPrompts` keeps only user messages in order.
- `recallPrompt(prompts, null, 'up')` returns the last prompt; another `'up'` moves older; `'down'` moves newer and returns `{index:null,text:''}` past the newest.
- Empty prompts array is safe.

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/__tests__/ai-prompt-history.test.ts`
Expected: FAIL, module missing.

- [ ] **Step 3: Implement**

- Refactor the panel's send into `sendPrompt(text: string)`; use `messagesRef` for the latest history and `queuedRef` for the pending text so the queued send sees the turn's results.
- On submit while busy: set the queued text and clear the composer; do not abort.
- In `finally`, after `setBusy(false)`, flush the queue only when the turn ended normally (the controller was not aborted and the turn did not catch an error), then clear the queue; otherwise leave the queued text for the person to send or cancel.
- `sendPrompt` runs an elapsed timer while busy: store `startedAt` and a 1 s interval state for `Working… Ns`, showing the last tool summary as the current step and `Esc to stop`.
- Starter prompts in an empty chat (Blink an LED, Read a button, Build a traffic light, Explain this circuit) fill the composer without sending.
- Arrow keys use `recallPrompt`; Escape handling order: close picker/settings → stop the turn.
- Scroll: track `atBottom` on scroll; auto-scroll only when at bottom; render a `Jump to latest` button otherwise.

- [ ] **Step 4: Run tests and lint**

Run: `cd frontend && npx vitest run src/__tests__/ai-prompt-history.test.ts && npx eslint src/ai src/components/collab 2>&1 | grep -E "error|✖" | head`
Expected: PASS, no errors.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/promptHistory.ts frontend/src/components/collab/CollabAiPanel.tsx frontend/src/components/collab/CollabAiPanel.css frontend/src/__tests__/ai-prompt-history.test.ts
git commit -m "feat(ai): queue messages and recall prompts while a turn runs"
```

---

### Task 11: Documentation and full verification

**Files:**
- Modify: `docs/deployment/home-server.md`
- Modify: `docs/superpowers/specs/2026-12-11-ai-chat-model-picker-and-token-usage-design.md` only if the implementation diverges from a decision.

**Interfaces:**
- Consumes everything above.

- [ ] **Step 1: Update the deployment doc**

In the AI section, replace the "one model" wording with: the picker lists every model the active provider's `/models` returns (OpenCode Go excludes disabled models), server mode can restrict with `VELXIO_AI_MODELS=model-a,model-b`, `VELXIO_AI_MODEL` remains the default, tokens come from provider-reported usage with `~` estimates, and an 80% context hint suggests a new chat. Add the optional env line to the example.

- [ ] **Step 2: Run the full frontend checks**

Run:
```bash
cd frontend
npx vitest run src/__tests__/ai-models.test.ts src/__tests__/ai-usage-format.test.ts src/__tests__/ai-prompt-history.test.ts src/__tests__/ai-chat-actions.test.ts src/__tests__/ai-stream-text.test.ts src/__tests__/ai-sse.test.ts src/__tests__/ai-chat-store.test.ts src/__tests__/ai-agent-loop.test.ts src/__tests__/ai-panel-state.test.ts src/__tests__/ai-circuit-tools.test.ts src/__tests__/ai-layout.test.ts src/__tests__/ai-file-tools.test.ts
npx tsc -p tsconfig.app.json --noEmit 2>&1 | grep -E "ai/|collab/ai|CollabAiPanel" | head
npx eslint src/ai src/components/collab
npx vite build
```
Expected: all Vitest files pass, no new TypeScript errors in touched files, ESLint has no errors, and the Vite build succeeds.

- [ ] **Step 3: Run the backend checks**

Run: `/tmp/opencode/pyenv/bin/python -m pytest backend/tests/test_ai_proxy.py backend/tests/test_ai_models.py -q`
Expected: all pass.

- [ ] **Step 4: Verify in the browser**

Start the dev stack (backend 8001, Vite 5173), open a project, open the drawer, open the picker against `https://opencode.ai/inference/go/openai/v1` without a key (the public Go catalog loads), search, select a model, reload and confirm it persisted, and check the header updates. Intercept `/api/ai/chat` in Playwright with a short SSE stream that includes usage to confirm the counter, Markdown code block, Copy, and queued-message behaviour.

- [ ] **Step 5: Commit**

```bash
git add docs/deployment/home-server.md
git commit -m "docs(ai): describe the model picker, allowlist, and token counter"
```
