# Home-server deployment with HTTPS and per-person logins

This is the supported way to put Velxio on the public internet from a home
server with a dynamic-DNS hostname. It uses [Caddy](https://caddyserver.com/)
for automatic TLS and per-person HTTP Basic auth, and keeps the app itself
unreachable except through Caddy.

```
Internet :80/:443
        │
        ▼
   ┌─────────┐   Basic auth + TLS    ┌──────────┐
   │  Caddy  │ ────────────────────▶ │ Velxio   │
   └─────────┘                       └──────────┘
                                   app on an internal
                                   Docker network
```

What this gives you:

- Automatic Let's Encrypt certificates and HTTP→HTTPS redirects for a DDNS
  hostname (no custom domain required).
- One username/password per person; the browser asks once and can save it.
- Protection for the UI, the REST API **and** the collaboration WebSocket.
- The Velxio container is published only on `127.0.0.1:3080`, so it cannot be
  reached directly from the LAN or the internet.

What it does **not** give you: per-project permissions. Anyone who logs in can
view, edit, duplicate and delete every project. Keep that list small.

## Prerequisites

1. A dynamic-DNS hostname that resolves to your home's public IPv4 address
   (for example `yourname.ddns.net`). Update it from the router or a DDNS
   client so it follows your ISP address.
2. Inbound TCP ports **80** and **443** forwarded from the router to the
   machine running Docker. UDP **443** is optional (HTTP/3). Do **not** forward
   3080 or 8001.
3. Check you are not behind CGNAT: compare the address the router reports as
   its WAN IP with the address `curl -4 ifconfig.me` returns. If they differ,
   port forwarding cannot work; use Tailscale (needs a client per person) or a
   Cloudflare Tunnel (needs a domain on Cloudflare) instead.
4. Docker with the Compose plugin.

## 1. Configure credentials

Generate a bcrypt hash per person. Use a long, unique password (24+ random
characters from a password manager):

```bash
docker run --rm caddy:2 caddy hash-password --plaintext 'the-long-password'
```

Put the values in the repository's `.env` (gitignored), quoted so `$` is not
interpreted:

```dotenv
VELXIO_HOSTNAME=yourname.ddns.net
VELXIO_USER_1_NAME=alice
VELXIO_USER_1_HASH='$2a$14$...'
VELXIO_USER_2_NAME=bob
VELXIO_USER_2_HASH='$2a$14$...'
# Used by CORS/redirects; must match the public origin.
FRONTEND_URL=https://yourname.ddns.net
VELXIO_COLLAB=1
```

The Caddyfile is `deploy/Caddyfile`. Add more people by adding a third
`VELXIO_USER_3_*` pair and a fourth line to its `basic_auth` block.

## 2. Start it

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

Watch Caddy obtain the certificate:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs -f caddy
```

## 3. Verify

```bash
# Should be 401 Unauthorized (and redirect to HTTPS first).
curl -I http://yourname.ddns.net

# Should be 200 with correct credentials.
curl -I -u 'alice:the-long-password' https://yourname.ddns.net
```

Then open `https://yourname.ddns.net` in a browser. Each person enters their
username/password once; the browser offers to remember it. Velxio still uses
the display name chosen in the app for presence and cursors.

Basic auth has no in-app logout: to sign out, close the browser or clear the
saved credentials for the site. The proxy login is a gate, not an app account —
the display name inside Velxio is not verified against it.

## Hardening checklist

- **Only 80/443 are public.** The app's `3080` is bound to loopback by
  `docker-compose.yml`; never change it back to `3080:80`.
- **Strong, unique passwords** per person. Stock Caddy has no login rate
  limiter, so a strong password is the primary defense against scanning. If
  you want lockouts/2FA, put Authelia in front or switch to a Cloudflare
  Tunnel with Access.
- **Keep it patched:** `git pull`, then re-run the compose command with
  `--build`; `docker compose pull` for the Caddy image. Restart periodically.
- **Resource limits:** compilation is CPU-heavy and available to every
  logged-in user. Add `deploy.resources.limits` to the `velxio` service if the
  host is shared (for example 4 CPUs / 4 GB).
- **Disk:** the catalog keeps up to 20 snapshots per project with a 64 MB
  budget each. Many projects still add up; watch free space and prune old
  projects you no longer need.
- **Firewall:** expose only 80/443; keep SSH on the LAN or VPN.
- **Do not enable the pro overlay** or publish port 8001.

## Per-person AI panels

Each person can open an **AI** drawer inside a collaborative project and use
their own provider, model, and API key. The conversation is private to that
browser; the code and circuit edits are shared, so you both see the assistant's
changes live. Nothing is stored on the server except the forwarded request.

The entry point is the **✦ AI** pill at the bottom-right of a collaborative
project page (`/projects/<id>`); the drawer opens once by itself on first use so
the setup card is visible. It is not on the standalone editor (`/`), which has
no shared document for the assistant to edit.

Circuit edits are laid out as they are made: each new part lands beside the
board, and once it is wired the parts of that chain settle into a vertical
column (signal order top to bottom, ground at the bottom), with the columns
ordered by the board pin that feeds them. Wires are routed straight into the
aligned pins instead of looping around the part bodies. There is no automatic
tidy pass after a turn; the **Tidy** button in the drawer header re-packs
everything on demand and is a single undo step.

Before compiling, the assistant runs a wiring audit: every part needs its
required pins connected, every wire endpoint must resolve, and a board that
drives external parts needs a common ground. The compile tool is refused while
the audit reports blocking issues, so the model has to finish the circuit
instead of writing firmware around a half-wired canvas.

It can then run the same electrical pre-flight the Run button uses
(`verify_circuit`): an ngspice solve that flags LED overcurrent, short
circuits, source conflicts, resistor overpower and missing return paths. The
prompt asks it to clear those errors before reporting a circuit as finished.

The panel also gates the end of a turn: if the model changed the circuit and
tries to stop, it runs `check_wiring` itself and sends the model back with the
missing actions; after wiring passes it asks for a compile (or repeats the
compiler error), then for `verify_circuit`, then for `run_simulation` so the
serial output can be checked against the request. At most four nudges per turn
avoid loops, and three identical inspections without any circuit/code change
stop the turn.

There are two ways to configure it:

1. **Each person brings their own AI.** Open the drawer, choose "Use my own
   AI", and enter a base URL and key; the model picker then opens and lists
   what that endpoint serves. Any OpenAI-compatible endpoint works. The values live in that browser's `localStorage`; the key is sent
   only to this server over HTTPS and is forwarded once, not stored. "Forget
   key" clears it. The model field is a picker: it asks that provider's
   `/models` endpoint and lists what the key can actually use.
2. **The server offers a default.** Set these in `.env` and recreate the
   container, and anyone can choose "Use this server's AI" without entering a
   key:

   ```dotenv
   VELXIO_AI_BASE_URL=https://openrouter.ai/api/v1
   VELXIO_AI_API_KEY=sk-or-...
   VELXIO_AI_MODEL=anthropic/claude-sonnet-4
   # Optional: only offer these models in server mode.
   # VELXIO_AI_MODELS=anthropic/claude-sonnet-4,openai/gpt-4.1
   ```

   With this setting, every person who passes the Caddy gate spends the host's
   provider budget. The proxy caps output tokens, concurrent streams, and
   requests per minute, but it does not meter spend. `VELXIO_AI_MODEL` is the
   default; the picker lists every model the provider returns, and
   `VELXIO_AI_MODELS` (comma-separated) limits that list. The default is always
   allowed even when it is not listed.

The picker is the button under "Your AI" in the drawer header. It searches the
provider's live catalog and shows a model's context size, price, and whether it
supports tools. A model without tool support can chat about the project but
cannot edit the circuit or files; the drawer says so when one is selected.

Token counts come from the provider's own `usage` on the stream, summed per
turn, with input, output, and cached tokens in the counter's popover. Providers
that do not report usage get a character estimate marked `~`. When the last
request used 80% or more of the selected model's context window, the drawer
suggests starting a new chat instead of silently truncating.

After a turn that changed the project, the latest answer offers **Revert
turn**. It restores only what that turn changed. If you or the other person
edited an item since, that item is kept and the drawer reports it, so a revert
never overwrites a concurrent edit. Journals are local to the browser and
capped; a turn whose journal is too large simply does not offer Revert.

The agent can prove behaviour instead of eyeballing the log: `expect_serial`
waits for a piece of serial text (or a regex) and reports whether it appeared,
and `read_pins` samples digital pin levels during a run. The completion gate
asks for one of those after a run, so “it works” is backed by a measured result.

Only one AI turn runs per project. The active turn is claimed in Yjs awareness
and refreshed every 15 seconds; the other person sees “Alice's AI is working”
and Send waits. A tab that crashes releases the claim after 60 seconds.

**Saved providers:** ⚙ keeps a named profile per endpoint (OpenCode Go,
OpenRouter, Ollama, the server default). Switching profiles restores that
provider's model, and **Test connection** asks its `/models` endpoint before
you send a prompt.

**Chats:** the ☰ button lists archived conversations. **New** archives the
current chat instead of deleting it; opening an archived chat swaps it back
in. **Compact** asks the model to summarize the conversation, archives the old
one, and starts a new chat with the summary as context — use it instead of
losing a long build to the context limit.

Common base URLs:

| Provider | Base URL | Notes |
|---|---|---|
| OpenRouter | `https://openrouter.ai/api/v1` | Many models, one key |
| OpenAI | `https://api.openai.com/v1` | Needs an **API key** from `platform.openai.com`; a ChatGPT subscription is not one |
| OpenCode Go | `https://opencode.ai/inference/go/openai/v1` | Personal API key from the OpenCode Console; use a Chat Completions model such as `deepseek-v4.1-flash` or `kimi-k2.7-code` |
| Groq | `https://api.groq.com/openai/v1` | Fast tool-calling models |
| Ollama on the host | `http://host.docker.internal:11434/v1` | Set `VELXIO_AI_ALLOW_HTTP=1`; key can be empty |

A **ChatGPT Plus/Pro subscription does not include API access**. Plus has no
API key and no API credit; the OpenAI API is a separate product with its own
billing. To use OpenAI here, create a key at `platform.openai.com/api-keys` and
add API billing. (Eligible Pro/Business plans can link monthly API credits, but
you still create an API key.)

**OpenCode Go is different: its subscription does include API keys.** In the
OpenCode Console, open **Account → Personal API keys**, create a key, and paste
it into the panel with the base URL above. The `/connect` login in the OpenCode
app does not create that key by itself. Some Go models are served natively via
Responses or Anthropic Messages; the panel speaks Chat Completions, so pick a
Chat Completions model (`deepseek-*`, `glm-*`, `kimi-*`).

Go requires a stable `x-opencode-session` header and a non-generic user agent.
The proxy adds both automatically (the panel supplies a per-project session id),
so you do not need to configure anything extra for it.

For Ollama, `docker-compose.yml` already maps `host.docker.internal` to the
Docker host. Plain HTTP is refused unless `VELXIO_AI_ALLOW_HTTP=1`, and even
then only for `localhost`, `127.0.0.1`, and `host.docker.internal`. A local
model is free but CPU-bound; on a small LXC expect slow answers.

The chat transcript is **not** in project snapshots. Snapshot restore affects
the project, not a person's private conversation. The panel is hidden when
collaboration is disabled, so the pro overlay does not show it.

## Backups (stopped)

SQLite is only guaranteed consistent once writers stop, so back up while the
stack is down. The helper archives the whole `data/` directory and writes a
SHA-256 sidecar:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml down
./scripts/backup-collab.sh
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

The archive lands in `backups/velxio-data-<UTC timestamp>.tar.gz`. Copy it off
the machine (another disk, NAS, or encrypted cloud storage).

Nightly example (creates a short outage):

```cron
0 4 * * * cd /opt/velxio && docker compose -f docker-compose.yml -f docker-compose.prod.yml down && ./scripts/backup-collab.sh >> /var/log/velxio-backup.log 2>&1 && docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

Restore procedure is printed by the script; in short: stop the stack (with both `-f` flags), move the
current `data/` aside, extract the archive at the repository root, start the
stack, and open a project to confirm the files and circuit are intact. Test a
restore on a spare directory before you need it.

## Troubleshooting

- **Certificate fails:** confirm the DDNS name resolves to your WAN IP, ports
  80/443 reach the server, and no ISP/router firewall blocks them. Caddy logs
  the ACME error.
- **Login loops:** make sure `FRONTEND_URL` matches the public origin exactly
  (`https://…`, no trailing slash) and that you are not mixing `http://` and
  `https://` URLs.
- **People can see the app but realtime does nothing:** confirm only Caddy is
  exposed and that it proxies the whole site; Caddy handles WebSocket upgrades
  automatically.

## Acceptance run — traffic intersection

The AI's electronics work is accepted by building the course assignment
end to end with a real provider:

```bash
# Vite on 5173 in one terminal, backend on 8001 in another, and
# Chrome started with --remote-debugging-port=9222.
node scripts/intersection-acceptance.mjs

# Against the deployed instance (Caddy basic auth):
FRONTEND=https://ohara.tplinkdns.com BASIC_AUTH=user:pass \
  node scripts/intersection-acceptance.mjs
```

The script opens `/example/traffic-intersection-mega`, sends the assignment
prompt, and waits (up to 30 minutes) for the eight-stage plan to finish. It
prints a JSON report with the stage states, the LED count, the last answer
and the elapsed time, and exits non-zero if a stage failed. Configure a
provider in that browser first; the script uses the real one, not a mock.
