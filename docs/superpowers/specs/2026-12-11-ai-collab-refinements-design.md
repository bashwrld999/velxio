# Assertions, Turn Lock, Provider Profiles, and Chats — Design

## Intent

Four refinements after the model picker and turn revert: make the agent prove
behaviour, stop two people's AIs from editing at once, let one browser hold
several providers, and keep long conversations alive.

## Assertions

- `expect_serial(pattern, timeout_ms, regex?)` waits up to 8 s for the running
  board's serial output to contain the text (or match the regex) and returns
  `matched`, the waited time, and the tail. It refuses before a run.
- `read_pins(pins[])` resolves labels with `pinNameToArduinoPin` and reports
  each pin's level, whether anything has driven it, and the board's running
  state. Analog labels such as `A0` resolve to their Arduino number; the tool
  reports the digital level, not the ADC value.
- The completion gate asks for one of these after a run. A failed assertion is
  visible to the model, which is expected to fix and re-run; the gate does not
  enforce a pass, only that the check happened.

## Turn lock

The active AI turn is a Yjs awareness field `{token, name, startedAt}` on the
person's client. `claimAiTurn` refuses when another client's lease is younger
than 60 s; the owner heartbeats every 15 s and releases in `finally`. A crashed
tab goes stale. The drawer shows the other person's name and disables Send.
The lock is optimistic (two claims in the same instant can both win); the
heartbeat makes a stuck lease recoverable, which is enough for a two-person
server.

## Provider profiles

`velxio.ai.providers.v1` holds `{profiles, activeId}`; each profile is the old
provider settings plus `id` and `name`. The first load migrates the single
`velxio.ai.provider.v1` into a profile, named from its host or "Server
default". `loadProvider`/`saveProvider` keep working against the active
profile, so the picker and agent need no new plumbing. **Test connection**
calls the same `/api/ai/models` endpoint with `refresh`.

## Chats and compaction

The active conversation stays in the existing chat/usage keys. **New** copies
it into `velxio.ai.threads.<project>.v1` (id, title, messages, usage) before
clearing. **Open** archives the current chat, take-and-removes the selected
thread, and writes it back to the active keys. The archive keeps 20 threads and
2 MB, dropping the oldest.

**Compact** sends the last 20 messages to the current provider with a summary
prompt and no tools. On success it archives the old chat and starts a new
active conversation with one assistant message containing the summary. On
failure the conversation is untouched. The summary call's usage is counted.

## Limits

- Archived chats and journals live in the browser; another device starts a
  fresh archive.
- Compaction keeps only a summary; the old chat remains available by opening it
  from Chats.
- The turn lock is awareness-based, not a server lease; a partition can let
  both sides believe they hold it.
