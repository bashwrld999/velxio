# Per-Person AI Panels for Shared Projects — Design

## Intent

Two people editing one Velxio project each get an AI assistant of their own.
Each person chooses the provider, model, and key they want ("bring your own
AI"); the conversation is private to that person, while every edit the
assistant makes lands in the shared project so the other person sees the code
and circuit change live.

This is for the self-hosted OSS build. There are no accounts beyond the Caddy
gate, no per-project permissions, and no server-side project database beyond
the collaboration catalog.

## Why per-person, and why not MCP

The first design used one shared conversation. That makes the host pay for
everyone and forces one model on both people. Per-person panels let each
person use their own subscription, key, or local model, which is what "I bring
my AI and my friend brings theirs" means.

MCP remains a good option for someone who wants to use Claude Desktop or
Cursor against the project, but it is not this feature: an MCP client is extra
setup, has no in-app panel, and is not the zero-install experience the site
needs. The existing stateless MCP server stays in the tree and can later be
extended to the shared catalog.

## Architecture

```
Browser A (Alice)                          Browser B (Bob)
┌─────────────────────────┐                ┌─────────────────────────┐
│ Alice's AI drawer       │                │ Bob's AI drawer         │
│ provider A + key A      │                │ provider B + key B      │
│ private chat (local)    │                │ private chat (local)    │
│ tool loop in this tab   │                │ tool loop in this tab   │
└───────────┬─────────────┘                └───────────┬─────────────┘
            │  POST /api/ai/chat (SSE)                 │
            ▼                                          ▼
     ┌──────────────────────────────────────────────────────┐
     │ FastAPI AI proxy                                     │
     │  - server default provider (optional env config)     │
     │  - or the caller's provider {base_url, model, key}   │
     │  - forces max tokens, rate/concurrency limits        │
     └──────────────────────┬───────────────────────────────┘
                            │ HTTPS
                            ▼
                    provider A / provider B

Alice's tools ─┐                      ┌─ Bob's tools
               ▼                      ▼
        ┌─────────────────────────────────────┐
        │ Shared Yjs document (project)       │
        │ files, circuit, presence            │
        └─────────────────────────────────────┘
```

### Decisions

1. **The conversation is private to the browser, not in the Yjs document.**
   It lives in `localStorage` under a per-project key
   (`velxio.ai.chat.<projectId>.v1`), capped at 100 messages. The other person
   never sees it, and project snapshots do not include it. A person who opens
   the project on another device starts a fresh conversation (the project is
   still shared).

2. **Provider configuration is per browser.** A settings panel stores
   `{mode: 'server' | 'custom', baseUrl, model, apiKey}` in `localStorage`.
   "Server" uses the host's configured provider (if any); "custom" sends the
   person's own values with each request. The panel has a "Forget key" action.
   The key never goes anywhere except the AI proxy over HTTPS.

3. **The tool loop runs in the tab that sent the prompt.** That tab has the
   editor stores, component registry, DOM (`pinInfo`, sizes), and the Yjs
   document, so tools reuse the same helpers as the canvas. If the tab closes,
   that person's turn stops; the other person's turn and the shared project are
   unaffected.

4. **The server proxies both modes.** Browsers cannot reliably call provider
   APIs directly (CORS, and a key in a page is no safer than one in
   `localStorage`), so the proxy is the single path. For a custom provider it
   forwards to the caller's `base_url` with the caller's key; it never stores
   or logs either.

5. **No shared busy marker.** Each panel tracks its own turn locally. Two
   people can run two assistants at once. If both write the same file, Yjs
   merges character edits; tools prefer exact-match `edit_file`, and a stale
   match fails cleanly so the model re-reads.

6. **Edits go through `Y.Text` (files) and the simulator store (circuit).**
   That is the same source of truth as the human collaborators, so the other
   person sees the assistant's changes without a reload.

## Goals

- Each person can configure a provider (base URL, model, key) or use the
  server default, and keep a private conversation per project.
- The assistant can read/list/search files, read/write/edit/delete project
  files, read the circuit, add/remove components, connect/remove wires, change
  component properties, and compile the active board.
- The assistant's edits appear in the other person's editor and canvas live.
- Without any provider configured (server or browser), the panel explains what
  to set; the rest of the app is unaffected.
- Two people can use two different providers/models simultaneously.

## Non-goals

- In-app accounts, per-project permissions, or an audit log.
- Syncing a person's private chat across their devices.
- Streaming chain-of-thought or provider-specific reasoning fields.
- Image/screenshot understanding.
- Running inference on the host (Ollama is supported through an
  OpenAI-compatible URL).
- Extending the MCP server in this change.

## Constraints

- OSS only; the panel renders only when a collaboration session exists.
- Single uvicorn worker; proxy rate-limit and concurrency state is in memory.
- No new Python dependencies (`httpx` is already present).
- No new frontend dependencies (plain React/CSS; no markdown renderer).
- Custom providers must be HTTPS by default; plain HTTP is allowed only when
  `VELXIO_AI_ALLOW_HTTP=1` (for a local Ollama) and only for loopback/local
  hostnames.
- Every new test must run with the repo's existing `npm test` and backend
  `pytest` setups.

## Provider configuration

Server default (optional; enables the "Use this server's AI" choice):

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `VELXIO_AI_BASE_URL` | yes | — | OpenAI-compatible base, e.g. `https://openrouter.ai/api/v1` |
| `VELXIO_AI_API_KEY` | no | empty | Bearer token; empty works for Ollama |
| `VELXIO_AI_MODEL` | yes | — | Model id |
| `VELXIO_AI_MAX_OUTPUT_TOKENS` | no | 2048 | Forced on every request (both modes) |
| `VELXIO_AI_REQUEST_TIMEOUT_SECONDS` | no | 300 | Upstream read timeout |
| `VELXIO_AI_MAX_CONCURRENT` | no | 3 | Global in-flight streams |
| `VELXIO_AI_REQUESTS_PER_MINUTE` | no | 20 | Per forwarded client |
| `VELXIO_AI_ALLOW_HTTP` | no | 0 | Allow `http://localhost`, `127.0.0.1`, `host.docker.internal` for Ollama |

Per-browser custom provider (no server env needed):

```json
{ "mode": "custom", "baseUrl": "https://openrouter.ai/api/v1",
  "model": "anthropic/claude-sonnet-4", "apiKey": "sk-or-..." }
```

`GET /api/ai/status` returns `{enabled, model, customAllowed}`; `enabled`
means a server default exists. It never returns the key or base URL.

## UX

- A floating **AI** button on the right edge of a collaborative project opens
  that person's drawer (380 px; full width on mobile).
- First open with no config: a short setup card with two choices — "Use this
  server's AI" (if `enabled`) or "Use my own AI" (base URL, model, key).
- Messages are labelled "You" / "Velxio AI" (the assistant name is fixed), with
  a colour dot. The composer sends on Enter, newline on Shift+Enter.
- While a turn runs: streaming text, tool chips ("read sketch.ino", "connected
  D13 → LED A", "compiled ✓"), and a Stop button. The button is local to that
  panel.
- Errors are shown in the assistant bubble with the provider's status and a
  hint; the provider settings remain editable.
- The other person sees the file/circuit edits but not the conversation.

## Failure modes and responses

| Failure | Response |
|---|---|
| No provider configured | Setup card; Send disabled until saved |
| Provider 401/429/500 | Error bubble with status; no busy state left behind |
| Stream drops mid-answer | Partial text kept, status `error` |
| Tab closes / reloads mid-turn | Turn aborts; on reload any `streaming` message is shown as `stopped` |
| Both assistants edit the same file | Character-level Yjs merge; exact-match edits fail cleanly |
| Two people send at once | Allowed — each panel has its own turn |
| Bad/blocked base URL | 422 from the proxy with a clear reason |
| localStorage quota | Chat continues; the newest message may not persist |
| Huge file / long output | Reads capped at 400 lines, writes at 128 KB, results at 16 KB |

## Security and cost

- With "custom" mode, each person pays their own provider; the host pays
  nothing. With "server" mode, anyone behind the Caddy gate can spend the
  host's budget. The proxy caps output tokens, concurrency, and request rate,
  but does not meter spend.
- Keys in `localStorage` are readable by any script on the origin. This app is
  a trusted, self-hosted SPA with no third-party scripts in the editor; still,
  document it and offer "Forget key."
- A custom `base_url` makes the server issue an outbound request. HTTPS is
  required by default; private/loopback hosts need `VELXIO_AI_ALLOW_HTTP=1`.
  The trust model is "two people you invited behind the auth gate."
- The AI can compile arbitrary code (already true for every user) in the
  existing temp-dir sandbox. Tools have no shell and touch only the project.
- Prompt injection is inherent: project content can instruct the model. The
  tool surface limits what that yields.

## Testing

- SSE parser + provider client (split chunks, tool-call accumulation).
- Local chat store (append, cap, persistence, stale streaming → stopped).
- File tools (list/read/edit ambiguity/create/delete/search).
- Circuit tools with mocked store/DOM (add, connect, compile).
- Agent loop with a fake stream (tool call, refusal on abort, error status).
- Backend proxy: status, server-default forcing, custom-provider forwarding,
  key forwarding, HTTP blocking, oversized input, upstream error passthrough,
  rate limit.
- Manual two-tab check with two different providers on the deployed LXC.

## Out of scope for v1

- Syncing private chats across devices.
- A shared conversation (removed deliberately).
- Editing the board type or creating boards.
- Ollama auto-discovery.
- MCP bridge.
