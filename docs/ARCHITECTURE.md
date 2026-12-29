# Architecture

## Overview

Two independent signage applications in a single repository. There are no
shared packages, common build, or shared backend service: each app has its
own server, file-based JSON storage, and static frontend. The separation is
by folder (`apps/python`, `apps/node`) and by stack; the only link is
documentation.

## `apps/python` — Flask

- **Server**: `app.py` (Flask, ~670 lines) served by Waitress on port 8080
  (systemd, `deploy/signage.service`). `desktop_app.py` opens the dashboard
  in a native WebView via pywebview.
- **Authentication**: signed session, CSRF, hashed passwords, `admin` /
  `manager` roles, `must_change_password` on first login, and in-memory
  login throttling (5 failures in 5 minutes per address + username, with
  the check/verify/record sequence atomic under a lock).
  The initial admin is `admin`; its password comes from
  `SIGNAGE_ADMIN_PASSWORD` when set, otherwise a random password is
  generated and printed once to stderr on first use.
- **Model**: strict 1920×1080 upload (JPEG/PNG/WebP, validated with Pillow),
  non-overlapping local time slots stored as absolute timestamps.
- **Persistence**: `instance/state.json` and `instance/users.json`, written
  atomically (`.tmp` + `os.replace`) under a process-wide `RLock`
  (`_DATA_LOCK`), so read-modify-write handlers are serialized within the
  single Waitress process. In production the directory is
  `/opt/signage/instance/`.
- **Player**: the `/display` page polls `/api/now`; the "Start on display 2"
  button talks to a local controller (loopback) in `deploy/player_agent.py`
  (Ubuntu/X11/`xrandr`; the target output is configurable via
  `SIGNAGE_PLAYER_OUTPUT`, default `HDMI-2`/`HDMI-A-2`, so non-standard
  layouts such as a Raspberry Pi work) or `deploy/windows_player_agent.py`
  (Windows / `DISPLAY2`).
- **Deployment**: `deploy/install.sh` (Ubuntu Studio, systemd + autostart)
  and `deploy/install-windows.ps1` (Windows, `%LOCALAPPDATA%\Signage`).
  Both resolve the source folder from the script itself (`BASH_SOURCE` /
  `$PSScriptRoot`), so they work under `apps/python/`.
- **Tests**: 24 `unittest` tests in `apps/python/tests/`. Lint: `ruff`
  (`apps/python/ruff.toml`, target py39).

## `apps/node` — Express + WebSocket

- **Server**: `server.js` (Express 4, ~670 lines) + `dataStore.js`
  (JSON persistence, ~380 lines). Port 3000. `server.js` exports
  `startServer`/`stopServer` for tests and graceful shutdown.
- **Model**: displays, playlists, timelines and assets (local upload or URL).
  Clients connect over WebSocket (`ws`) and receive real-time updates when
  displays, assignments, or configuration change.
- **Persistence**: `db.json` and `uploads/` under `DATA_DIR`
  (`process.env.DATA_DIR || __dirname`). In Docker, `DATA_DIR=/app/data` with
  the volume `./data:/app/data`.
- **Authentication**: optional `SIGNAGE_API_TOKEN` gating mutating
  `/api/*` requests and `/ws/admin` when set; open when unset. See
  `docs/DECISIONS.md`.
- **Security posture**: optional-token auth, baseline security headers
  (nosniff, minimal CSP, no framing), 64 KiB WebSocket payload cap,
  `DISPLAY_ID_PATTERN` id validation, `statusInfo`/`name` length caps.
  See `docs/AUDIT.md` and `docs/DECISIONS.md`.
- **Deployment**: `Dockerfile` (`node:22-alpine`, `npm ci --omit=dev`,
  runs as `USER node` uid 1000) and `docker-compose.yml` (ports
  `80:3000` and `3000:3000`, healthcheck on `/api/system/status` via
  `node fetch`). Kiosk scripts live in `deploy/ubuntu/` and
  `deploy/windows/`.
- **Tests**: 16 `node --test` tests (6 dataStore, 10 server) in
  `apps/node/test/`; run with `npm test`.

## Differences that matter

| Aspect | Python | Node |
|---|---|---|
| Management access | Authenticated (session + CSRF) | Optional `SIGNAGE_API_TOKEN`; open when unset |
| Player updates | Polling | WebSocket |
| Content | Local 1920×1080 image only | Local image or URL, playlists/timelines |
| Multi-display | Simple (HDMI-2 / DISPLAY2) | Displays modelled in the API |
| Data | Two JSON files | One `db.json` + `uploads/` |

## What is not shared

Nothing at runtime: no common modules, no common database, no common API.
If both apps are used in production, each is operated and updated
independently.
