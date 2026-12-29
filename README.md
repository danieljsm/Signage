# Signage — Monorepo

Monorepo with two independent, self-hosted digital signage implementations.
The apps live in separate folders, share only documentation, and do not depend
on each other at runtime. Neither is a copy of the other: they have different
data models, authentication, and deployment modes.

## Structure

```text
.
├── apps/
│   ├── python/   # Flask + Waitress + pywebview (former main branch)
│   └── node/     # Express + WebSocket + Docker (former node-docker branch)
├── docs/
│   ├── ARCHITECTURE.md   # Overview, flows, and differences between the apps
│   ├── DECISIONS.md      # Reorganisation and audit-fix decisions
│   └── AUDIT.md          # Risk-ordered audit findings and fixes
├── .github/workflows/ci.yml
└── README.md
```

## Apps

| | `apps/python` | `apps/node` |
|---|---|---|
| Stack | Python 3.11+, Flask, Pillow, Waitress, pywebview | Node 22, Express 4, multer, ws |
| Authentication | Yes — signed session, CSRF, admin/manager roles, `must_change_password` | Optional — `SIGNAGE_API_TOKEN` gates mutating `/api/*` and `/ws/admin` when set; open when unset |
| Model | 1920×1080 images with non-overlapping time slots | Displays, playlists, timelines and assets (including URLs) |
| Real-time | Polling via `/api/now` | WebSocket (`ws`) |
| Persistence | `instance/state.json` + `instance/users.json` | `db.json` + `uploads/` under `DATA_DIR` |
| Deployment | Ubuntu Studio (systemd + kiosk) and Windows (PowerShell) | Docker / Docker Compose |
| Port | `8080` | `3000` (Compose also exposes `80`) |
| Tests | 24 `unittest` tests + `ruff` lint in `apps/python/tests/` | 16 `node --test` tests in `apps/node/test/` |

## Quick start

### Python

```bash
cd apps/python
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python -m unittest discover -s tests -v
```

Full deployment (Ubuntu / Windows): see [`apps/python/README.md`](apps/python/README.md).

### Node

```bash
cd apps/node
npm ci             # or: docker compose up --build
npm test             # test suite (node --test)
npm start            # http://localhost:3000
```

Details and known limitations: see [`apps/node/README.md`](apps/node/README.md).

## Raspberry Pi (arm64)

Both apps run as **servers** on a Raspberry Pi 4 or newer: the Node Docker
image (`node:22-alpine`) is multi-arch, and Flask/Waitress/Pillow all have
aarch64 wheels (skip the pywebview desktop wrapper on headless installs).
Caveats for display clients: the kiosk scripts assume Ubuntu (the Chromium
fallback works on Raspberry Pi OS), and the Python player agent needs
`SIGNAGE_PLAYER_OUTPUT` set to the Pi's xrandr output name (usually
`HDMI-A-1`) — see [`apps/python/README.md`](apps/python/README.md). Budget
2 GB+ of RAM when running a Chromium kiosk on the same board.

## Scope of this reorganisation

The apps were relocated from the `main` and `node-docker` branches with
structure-only changes first; afterwards both apps went through a security
and robustness audit (see [`docs/AUDIT.md`](docs/AUDIT.md)) and the
confirmed defects were fixed. See [`docs/DECISIONS.md`](docs/DECISIONS.md)
for the decision log.
