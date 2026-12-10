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
