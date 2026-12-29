# Signage — Node (Express + WebSocket)

Second signage implementation, distinct from the Python app in
[`../python`](../python). Express 4 server with WebSockets, playlists,
timelines, and multiple displays. File-based JSON persistence.

> **Authentication is optional.** Set `SIGNAGE_API_TOKEN` in the environment
> and every mutating `/api/*` request plus the admin WebSocket must present it
> (header `X-API-Token`, or `?token=` for `/ws/admin`). When the variable is
> unset the server stays open for trusted networks. Display clients
> (`/ws/display`, `display.html`) never require a token. The admin UI asks
> for the token once per tab when the server answers 401.

## Getting started

### Docker (recommended)

```bash
cd apps/node
docker compose up --build
# http://localhost:3000  (Compose also maps 80:3000)
```

Data and uploads persist in the `./data:/app/data` volume
(`DATA_DIR=/app/data`). The container runs as the unprivileged `node` user
(uid 1000), so prepare the host directory once:

```bash
sudo chown -R 1000:1000 ./data
```

### Local

```bash
cd apps/node
npm ci
npm start            # port 3000
npm test             # test suite (node --test, no extra dependencies)
```

Without `DATA_DIR`, data lives next to the code (`db.json`, `uploads/`).

### Reverse proxy (Caddy)

The server speaks plain HTTP on a single port and WebSockets ride the same
connection, so a Caddy reverse proxy is enough for TLS:

```caddy
signage.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Caddy forwards `Upgrade`/`Connection` headers automatically, so
`/ws/display` and `/ws/admin` work through the proxy without extra
configuration. Point display clients at `https://<host>/display.html?id=...`
and set `SIGNAGE_API_TOKEN` so mutating requests stay authenticated once the
server is reachable beyond localhost.

## API (summary)

| Resource | Endpoints |
|---|---|
| Displays | `GET /api/displays`, `POST /api/displays/:id`, `DELETE /api/displays/:id`, `POST /api/displays/:id/assign`, `POST /api/displays/:id/config`, `POST /api/displays/:id/reload` |
| Assets | `GET /api/assets`, `POST /api/assets/url`, `POST /api/assets/upload`, `DELETE /api/assets/:id` |
| Playlists | `GET /api/playlists`, `POST /api/playlists`, `DELETE /api/playlists/:id` |
| Timelines | `GET /api/timelines`, `POST /api/timelines`, `DELETE /api/timelines/:id` |
| System | `GET /api/system/status` (Compose healthcheck) |

Frontend in `public/` (`admin.html` / `display.html`); displays connect over
WebSocket and receive real-time updates.

## Known limitations

- Token comparison and upload limits rely on a single optional shared
  secret; there are no per-user accounts or roles (unlike the Python app).
- The display WebSocket (`/ws/display`) is unauthenticated by design;
  message size, id charset, and `statusInfo` length are capped to limit
  abuse, but anyone who can reach the server can register as a display.
- Responses carry baseline security headers (nosniff, minimal CSP, no
  framing), but there is no per-route content-type hardening beyond the
  upload filters.

## Kiosk deployment

Scripts in `deploy/ubuntu/` (`setup-server.sh`, `setup-kiosk.sh`) and
`deploy/windows/` (`setup-optiplex.ps1`, `start-kiosk.bat`).

See also [`../../docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md) and
[`../../docs/DECISIONS.md`](../../docs/DECISIONS.md).
