# AI Chat: Model Picker, Token Counter, and Chat Comforts — Design

## Intent

The per-person AI drawer currently has one AI active at a time: either the
server's configured model or one "bring your own" entry (base URL, model, key)
hidden behind ⚙. The model is typed by hand and the server forces its own
default, so a person cannot use the models they actually have.

This change gives the drawer a **model picker that lists every model the active
provider will serve that person** — every OpenCode Go model their workspace has
enabled, every OpenAI model their key can call, and so on — plus a **token
counter** so they can see what a conversation costs.

It also closes the obvious chat gaps: assistant replies render as plain text,
there is no copy or retry, and the drawer does not say which model wrote an
answer.

## Goals

1. A button in the drawer header shows the current model; opening it lists the
   models the active provider/account exposes, with search and the model's
   context size, tool support, and price when the provider reports them.
2. Selecting a model uses it for the next turn and remembers it per browser.
3. The drawer shows tokens used by the conversation (input, output, cached)
   and, when the model's context size is known, how full the context is.
4. Assistant replies render Markdown, including code blocks with a copy
   button.
5. Each answer can be copied or retried, and the model that wrote it is shown.
6. An empty conversation offers starter prompts.
7. The chat behaves like the reference agents where that is cheap and useful:
   messages can be queued while the AI works, the working state shows elapsed
   time and can be stopped with Esc, tool cards expand to their result, past
   prompts are recallable with Up, long threads get a jump-to-latest button,
   and a context warning appears before the model runs out of room.

## Non-goals

- Multiple saved conversations/threads per project.
- Dollar budgets, spend caps, or billing dashboards.
- Non-Chat-Completions protocols (OpenAI Responses, Anthropic Messages). The
  panel stays OpenAI-compatible; the provider list simply tells the truth
  about what that endpoint serves.
- Image/file input to the chat.
- A central model catalog maintained in this repo. models.dev is OpenCode's
  job, not ours.

## Anti-goals

- **Never call the provider from the browser.** The key stays in
  `localStorage`, but every provider call (chat and model list) goes through
  the proxy over HTTPS, as it does today. Direct browser calls would leak the
  key to any XSS and fail CORS on most providers.
- **Never silently swap models.** If the remembered model disappears from the
  provider's list, show it as unavailable and ask; do not pick another one
  behind the person's back.
- **Never present an estimate as billed usage.** Real provider usage is shown
  plainly; character-based estimates are marked `~`.

## How other agents get their models and usage (research)

**OpenCode.** Models come from [models.dev](https://models.dev), an open model
database (name, context, output limit, price, capabilities), cached locally and
merged with provider integrations and the user's config. Newer versions also
discover models from an OpenAI-compatible provider's `GET /models`. For the
Console/Go catalog there is a model-list API: `GET
https://opencode.ai/console/api/v1/models` with the workspace key returns every
provider and model the caller can use, **with the workspace's edits applied —
disabled models are left out**. The inference lists
(`/inference/v1/models`, `/inference/go/v1/models`) return OpenAI's list shape;
with a key they return the models that workspace can use.

Verified against the live endpoint on 2026-12-11: both
`https://opencode.ai/inference/go/v1/models` and
`https://opencode.ai/inference/go/openai/v1/models` return 37 models, with
`limit.context`, `limit.output`, `cost.text.input/output.price`, and
`capabilities.tools.supported`. So `{base_url}/models` is the right call for a
base URL ending in `/v1`.

**Codex.** Ships a model catalog in the binary and refreshes it from a remote
catalog endpoint with an ETag and a 300 s TTL; each entry has a `visibility`
value (`List`/`Hide`/`None`) that decides whether the picker shows it.
`codex debug models` prints the catalog; API-key users get what their project
can call. Usage is reported by the API, not counted from text: `/status` shows
session token usage and context-window fill (hidden for ChatGPT sign-in), and
`codex exec --json` emits `turn.completed` with input, cached input, output, and
reasoning-output tokens.

**Claude Code.** No live model list; it uses aliases and config. Usage comes
from each API response (input, output, cache creation, cache read). `/usage`
shows session totals per model plus a locally computed list-price cost;
`/context` shows what fills the window; the spinner shows the current turn's
output tokens; the status line can show context percentage.

**Takeaway for Velxio.** Everyone derives tokens from provider-reported usage
and shows two different numbers: cumulative spend and current context fill. The
model list is either a catalog or the provider's own list; only the provider's
list knows which models an account has enabled, which is exactly what was
asked for. So: ask the provider, keep a fallback only for endpoints that cannot
answer.

## Approaches considered

1. **Built-in catalog.** Ship a JSON of known providers and models. Instant and
   offline, but stale by nature and blind to which OpenCode Go models a
   workspace has enabled. Rejected.
2. **Provider `/models` only.** Call the active provider's model endpoint.
   Matches the account exactly and is what OpenCode exposes. Brittle for
   endpoints that do not implement `/models` (older Ollama, some gateways) or
   briefly fail. Rejected alone.
3. **Provider list, with graceful fallbacks.** Ask the provider; if it cannot
   answer, show the error, allow a manual model id, and (for server mode) fall
   back to the configured default. The host can restrict server-mode choices
   with an allowlist. **Chosen.** It is the only option that satisfies "every
   model I have activated" without becoming a dead end.

## Decisions (from the conversation)

1. **The model list comes from the provider, per person.** Both people see the
   models their own configured provider exposes; server mode sees what the
   host's key exposes.
2. **Token counting uses provider-reported usage.** The proxy asks for usage on
   the stream; estimates are a marked fallback only.
3. **Chat comforts:** Markdown with code blocks, copy and retry, the model name
   on each answer, starter prompts, and the chosen model remembered per
   browser.
4. **The existing provider setup stays.** ⚙ still edits "server default" vs
   "my provider (base URL, key)". The model field moves into the picker.

## Calls made during review (check these while reading)

These were open in the first draft. They are settled here as the builder's
calls so the build can start; change any that read wrong.

1. **"Tokens used" is the billing total; "context" is a separate number.**
   Every request is counted, including each tool step, so the counter sums what
   the provider actually charged. Context fill is derived from the **last
   request's** `prompt + completion` against the model's context window and
   labelled as such; dividing the cumulative total by the window would be
   nonsense after a few tool steps. The usage record therefore also keeps
   `lastPrompt` and per-model totals (below).
2. **Retry is refused after a turn that changed the shared project.** Retrying
   "add an LED" would add a second LED for both collaborators. Turns that ran
   `build_circuit`, `add_component`, `set_component_property`,
   `remove_component`, `connect_pins`, `remove_wire`, `write_file`,
   `edit_file`, or `delete_file` show Copy but not Retry. A chat-only or
   failed-before-mutation turn can be retried. The retried turn adds its own
   usage; the dropped answer's tokens stay counted because they were really
   spent.
3. **A non-tool model is allowed but is explicitly chat-only.**
   `ProviderSettings.supportsTools?: boolean | null` is saved with the
   selection (null = unknown). When false, the agent sends no `tools` array and
   the drawer shows "This model can chat but cannot edit the project." When
   unknown, tools are sent as today. Providers that reject tools without
   advertising it surface their error with a hint to pick a tool-capable model.
4. **Chat never makes a second upstream call to validate a model.** Server mode
   checks the in-process list cache; on a miss it validates the id pattern and
   lets the provider answer. The allowlist is always enforced first, and a
   cached list that explicitly lacks the id returns 422
   "that model is not available for this provider".
5. **The model endpoint returns the allowlist intersection.** When
   `VELXIO_AI_MODELS` is set, `/api/ai/models` returns only those models and a
   `restricted: true` flag; if the upstream list cannot be fetched it returns
   the allowlist entries with unknown metadata. The configured
   `VELXIO_AI_MODEL` default is always allowed, even outside the allowlist,
   because the host chose it explicitly.
6. **Send is blocked only by a *loaded* list that no longer contains the
   remembered model** (and only when that model is not the server default): the
   drawer shows a banner and asks for a new choice. If the list fails to load,
   Send stays enabled with the remembered id and any provider rejection is
   shown as an error. There is no silent fallback to another model.
7. **Refresh bypasses the cache.** `/api/ai/models` accepts `refresh: true` and
   skips both the success and failure cache entries for that call.
8. **New UI strings are hardcoded English**, matching the rest of
   `CollabAiPanel.tsx`. Translating the whole panel is a separate change.

## How it works

### Proxy: model list

New route `POST /api/ai/models` in `backend/app/ai/routes.py` (POST because a
custom provider carries a key in the body):

```json
{ "provider": { "base_url": "https://…/v1", "api_key": "…" }, "refresh": false }
```

- Resolve exactly like `/chat`: a custom provider is URL-validated with the
  existing `_check_url`/SSRF rules; otherwise the server's `VELXIO_AI_*`
  config. No provider configured → 503, same message as chat.
- `GET {base_url}/models` with `Authorization: Bearer …` when a key exists, the
  `velxio-ai-panel/1.0` user agent, and `x-opencode-session` on OpenCode hosts.
- Normalize to the fields the UI uses:

  ```json
  { "source": "server", "base_url": "…", "fetched_at": 1797…,
    "models": [ { "id": "deepseek-v4.1-flash", "name": "DeepSeek V4.1 Flash",
                  "context": 1000000, "max_output": 384000,
                  "tools": true, "reasoning": true,
                  "input_price": 0.15, "output_price": 0.6 } ] }
  ```

  Accept OpenAI's plain list (ids only) and the richer OpenCode/OpenRouter
  shape. Drop entries whose `type` is present and not `chat`; cap at 500.
- When `VELXIO_AI_MODELS` is set, intersect with it and return
  `"restricted": true`; if the upstream list fails, return the allowlist
  entries with null metadata instead of an error.
- Cache in process for 300 s, keyed by `(base_url, sha256(key)[:16])`, max 32
  entries, and cache failures for 30 s so a broken provider is not hammered.
  The cache is shared by server and custom requests with the same pair.
- Upstream failure → 502 with the provider's status and a short message so the
  person sees "401 invalid key" instead of a blank list. Never echo the key.
- Rate-limit with the existing per-IP bucket.

Add `GET /api/ai/status` fields `defaultModel` (the configured one) so the
panel can show it without a list.

### Proxy: chat

- `ChatRequest` gains `model: str | null`. **Only server mode honors it.**
  - `VELXIO_AI_MODELS` (comma-separated) set on the host → that allowlist wins;
    anything else is 422 "model not allowed".
  - Otherwise accept a model that appears in the provider's cached list; if the
    list cannot be fetched, accept a conservative id pattern
    (`[A-Za-z0-9._:/-]{1,200}`) and let the provider reject it.
  - No `model` → the configured `VELXIO_AI_MODEL`, as today.
- Add `stream_options: { include_usage: true }` to the upstream payload. If the
  provider answers 400 and the body mentions `stream_options`/`include_usage`,
  retry once without it so older or stricter providers keep working.
- `/ai/chat`'s input-size and tool caps stay unchanged.

### Frontend types and storage

- `AiModel`, `Usage { prompt, completion, cached, total, estimated }`.
- `StoredChatMessage` gains `model?: string`, `usage?: Usage`, and
  `mutated?: boolean` (true when the turn ran any project-changing tool).
- `ProviderSettings` gains `supportsTools?: boolean | null`. `model` is reused
  for **both** modes: empty = server default; non-empty = the chosen server or
  custom model.
- New per-project usage record in `chatStore`:
  `velxio.ai.usage.<projectId>.v1` →
  `{ prompt, completion, cached, estimated, turns, lastPrompt, lastModel,
  byModel: { [modelId]: { prompt, completion, cached } } }`. It is updated in a
  `finally` after each turn (stopped and errored turns are counted too, since
  their tokens were spent), survives message trimming, and is cleared by
  "New". The drawer's counter reads this record. `lastPrompt` drives context
  fill; `byModel` lets the popover price a conversation that switched models.

### Streaming and the turn

- `parseProviderStream` reads a top-level `usage` even when `choices` is empty
  (OpenAI sends it in the final chunk), normalizes cached tokens from
  `prompt_tokens_details.cached_tokens`, and yields `{ usage }`. It also yields
  the first `model` seen so the panel can label what actually answered.
- `runAiTurn` sums usage across every request in the turn (each tool step is a
  separate request), attaches `usage` and `model` to the assistant message,
  marks `mutated` when any project-changing tool ran, and persists the turn's
  total to the usage record in a `finally` so stopped/errored turns count. If
  the provider sent no usage, it estimates from request/response character
  counts and sets `estimated: true`.
- `runAiTurn` gains `retry?: boolean`: when true it does not append a new user
  message and reuses the existing history (the panel drops the last assistant
  answer first). The panel only offers Retry for messages with
  `mutated !== true`.

### Chat behaviours borrowed from the reference agents

These are cheap in a web panel and fix real friction when a turn runs for a
minute or more.

- **Queue while busy** (Claude Code, Codex). The composer stays editable while
  the AI works. Enter queues the text; the queued prompt is shown above the
  composer with a cancel action and is sent automatically when the current turn
  ends. Today the composer rejects input, which encourages clicking Stop and
  retyping.
- **Live working state** (Claude Code's spinner and `esc to interrupt`).
  While a turn runs show `Working… 12s`, the current tool, and a Stop hint;
  Escape aborts. The elapsed time is derived from the turn start, not a timer
  stored per token.
- **Prompt history** (Codex shell-style recall). Up arrow in an empty composer
  recalls the previous prompt, then older ones; Down walks forward, and Escape
  leaves history mode. This is useful because the same "add another LED" style
  prompt is re-typed often.
- **Expandable tool cards** (Codex's "ctrl+o to expand", Claude's tool
  details). A card shows the tool name and one-line summary; clicking reveals
  the tool's returned text, scrollable and capped. Failed tools open by
  default so the error is visible without a click.
- **Context warning** (Claude Code's "Context left until auto-compact").
  When the last request used more than 80% of the model's window, show a
  yellow `80% of context used · start a new chat` hint. Velxio does not
  summarize or compact; New is the honest equivalent.
- **Jump to latest** (standard web chat). When the reader scrolls up, show a
  button that returns to the bottom and resumes auto-scroll. New messages must
  not yank the view while someone is reading history.
- **Streaming hold-back** (Codex). While an answer streams, do not render an
  unterminated fenced code block or a half-written table as final Markdown;
  keep the open fence as a code block until it closes, then re-render. This
  stops the layout from jumping on every token.

Deliberately not borrowed: terminal-only affordances (vim mode, `!` shell
mode, transcript overlay), backtracking/rewriting earlier turns, and
compaction. They either do not fit a two-panel web editor or would add hidden
model calls.

### Drawer UI

- **Header:** `[model name ▾]` button where the static label is today. ⚙ stays.
- **Picker** (overlay inside the drawer): search, scrollable list, rows with
  name and id, a context badge (`1M`, `200k`), a price badge when known, a
  "chat only" badge when `tools === false`, and the server's `restricted` note
  when an allowlist applies. Checkmark on the current model, Refresh action
  (sends `refresh: true`), and the provider source line. On failure: the
  error, Retry, and — custom mode only — a manual "model id" field. Selecting
  saves the provider (including `supportsTools`) and closes.
- **Unavailable model banner:** when a loaded list does not contain the
  remembered model (and it is not the server default), Send is disabled and a
  banner asks for a new choice. A failed list load never blocks Send.
- **Counter:** a small line near the composer, e.g. `12.3k tokens`; clicking
  opens a popover with input/output/cached, turns, context fill from the last
  request, estimated cost when prices are known, and a "Reset counter" action.
  `~` prefixes estimates.
- **Messages:** assistant text goes through a `ChatMarkdown` component
  (`react-markdown` + `remark-gfm`, already dependencies). Fenced code gets a
  Copy button. Raw HTML stays unrendered. Links open in a new tab.
- **Message actions:** Copy on every answer; Retry on the last answer (only when
  it did not change the project). The answer head shows the model name when
  known.
- **Composer:** stays editable while busy; Enter queues. A queued prompt is
  shown above the input with a cancel button. Up/Down recall past prompts from
  an empty composer. Escape stops a running turn (when the composer is empty
  and focus is not in a picker).
- **Scroll:** auto-scroll only while the reader is at the bottom; otherwise
  show a "Jump to latest" button.
- **Starter prompts:** four chips in an empty chat (blink an LED, read a
  button, build a traffic light, explain this circuit) that fill the composer
  without sending.

### Styling

Extend `CollabAiPanel.css` with the picker, badge, counter popover, message
action, and code-block styles. Reuse the existing CSS variables; no new theme
tokens.

## Constraints

- Everything must keep working in the self-hosted OSS build with no accounts
  and in the pro overlay (the panel is hidden when collaboration is disabled).
- No new npm dependencies; `react-markdown`, `remark-gfm`, and
  `react-syntax-highlighter` are already installed.
- Backwards compatible: an older panel that omits `model` still gets the
  server default; a provider that rejects `stream_options` still streams.
- The proxy stays stateless besides the short model-list cache; no key is
  written to disk or logs.

## What is left to the builder

- Exact popover markup and CSS class names.
- Whether to sort tool-capable models first (recommended) and how many to
  render before virtualizing (500 cap is small enough to render directly).
- Whether to show estimated cost at all when only one of the two prices is
  known (recommended: show per-million prices instead of a dollar total).
- The precise fallback list for manual entry (recommended: no built-in list,
  just the manual id field).
- Whether the usage record is also shown per assistant message (recommended:
  yes, on hover of the message's token label).

## Verification

- `pytest backend/tests/test_ai_proxy.py backend/tests/test_ai_models.py` —
  list normalization, caching, custom-provider URL rules, allowlist,
  `stream_options` retry, default model.
- `vitest` — SSE usage/model parsing, agent usage sum and retry, usage record
  persistence/reset, model normalization and `formatTokens`.
- Playwright on the dev stack: open a project, open the picker against the
  public OpenCode list (no key needed for the catalog), select a model,
  confirm the header updates and survives reload; mock the chat stream to
  confirm tokens and Markdown render.
- `npx tsc -p tsconfig.app.json --noEmit` (target files), `npx eslint src/ai`,
  `npx vite build`.
- Update `docs/deployment/home-server.md` (picker, `VELXIO_AI_MODELS`, token
  counter) and the existing per-person AI design doc's "open questions" if it
  has one.

## Rollout

No data migration. Existing chats keep working; the first model selection
writes to the existing provider storage. The only new host setting is the
optional `VELXIO_AI_MODELS` allowlist.
