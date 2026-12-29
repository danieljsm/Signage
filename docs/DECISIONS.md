# Decisions

## 2026-12-21 — Monorepo with both stacks, structure only

### Context

The repository had two divergent branches with different implementations:

- `main` (`7ebd745c`, 2026-11-09): Flask/Python, with authentication, CSRF,
  roles, tests, and Ubuntu/Windows deployment.
- `node-docker` (`26a26658`, 2026-12-15): Express/Node, with WebSockets,
  playlists/timelines, and Docker, with no authentication.

### Decision

Keep both in a monorepo, relocated intact:

- `main` → `apps/python/`
- `node-docker` → `apps/node/`

Scope limited to structural reorganisation: **no** changes to behaviour,
APIs, security, CI, or Docker in this phase. The copy was verified with
`diff -r` against the branch ZIPs (identical) and the Python app with its
17 tests.

### Why relocating intact is safe

- The installers resolve the source from the script itself (`BASH_SOURCE`
  in `install.sh`, `$PSScriptRoot` in `install-windows.ps1`).
- Node resolves data with `DATA_DIR || __dirname`.
- No absolute path to the repository was found in the code.

### Deliberately out of scope

- **Security P0s**: auth/CSRF for Node, atomic writes and backup in
  `dataStore.load()`, secret/rate-limit/locks for Python.
- **Refactors**: splitting `app.py` / `server.js` into modules.
- **CI, lockfiles** (`requirements.lock`, `package-lock.json`), licence.
- **Docker for Python** and fixing the Node healthcheck (it uses `wget` on
  a `node:22-alpine` image, where the binary is not guaranteed).

These items are future upgrades, not part of the reorganisation. The Node
app still has no authentication — do not expose it outside a trusted network.

## 2026-12-21 — Audit fixes (supersedes the "out of scope" list above)

### Decision

Audit both apps in risk order and fix what was found, documenting the
result in `docs/AUDIT.md`. The fixes are limited to persistence safety,
the optional Node API token, upload/assign/config validation, playlist
and timeline delete notification, WebSocket heartbeat/reconnect handling,
and the Docker healthcheck/install flag. No API, protocol, or `db.json` /
`state.json` format changes.

### Why

- `dataStore.load()` overwrote a corrupt `db.json` with an empty
  database, and `saveState()` wrote non-atomically — both are silent data
  loss. Python regenerated its `SECRET_KEY` per process, invalidating
  every session on restart.
- The Node API was fully public. The token is therefore optional and
  backwards-compatible: `SIGNAGE_API_TOKEN` gates mutating `/api/*`
  requests and `/ws/admin` only when set; when unset the server stays
  open on a trusted network and warns at startup. The admin UI only
  prompts when the server answers 401.
- Playlist/timeline delete checked for affected displays *after* the
  store had reset them, so displays kept showing deleted content.

### Verification limits

Python: 19 tests pass in a fresh venv (17 pre-existing + 2 new). Node
changes were **not** runtime-verified — no Node runtime is available on
this machine; syntax and smoke tests remain outstanding. No commit was
made.

### Still open (at that point)

Python default admin password, no rate limiting or file locking in
Python, predictable Node upload filenames, no CI or lockfiles. See
`docs/AUDIT.md` for the full remaining list.

## 2026-12-21 — Second audit pass: remaining high-risk items

### Decision

Fix the remaining high-risk items that were safe to change without
behaviour/API changes beyond the audit scope: generated Python initial
admin password, login throttling, process-wide file locking, unguessable
Node upload filenames, and the PowerShell `DISPLAY_ID` escaping. Python
was re-verified with 21 tests; Node remains pending runtime verification
while `brew install node` completes.

### Why

- A shared `signage_admin` default is guessable by anyone who has read
  this public repository; generating and printing a random password once
  removes the shared secret while keeping `SIGNAGE_ADMIN_PASSWORD` as an
  explicit override.
- Throttling and the `RLock` address brute-force and concurrent
  read-modify-write races within the single-process Waitress deployment;
  no inter-process lock is needed for that deployment.
- `crypto.randomBytes` and the direct-line PowerShell rewrite are
  drop-in fixes with no protocol or format change.

### Still open

Node runtime verification (syntax/smoke test), Node lockfile/CI, and the
optional-by-design Node token. No commit was made.

## 2026-12-21 — Node runtime verification, lockfile, and CI

### Decision

Install Node from the official `darwin-x64` tarball (v26.15.1) instead
of waiting on the Homebrew source build, then runtime-verify the Node
changes, generate `apps/node/package-lock.json`, switch the Dockerfile
to `npm ci --omit=dev`, and add `.github/workflows/ci.yml` (Python
tests + Node `npm ci` and syntax checks).

### Verification

Syntax checks pass on all four Node JS files and `npm ci` succeeds from
the lockfile. Smoke tests against a temp `DATA_DIR` confirmed the token
middleware (401 without/wrong token, 200 with), assign/config
validation (400s), upload handling (401 without token, random hex
`.jpg` name for a `.JPEG` upload, 400 for a text file), `/ws/admin`
token gating, display WebSocket registration/`UPDATE_CONFIG`/offline
on close, and corrupt-`db.json` backup with the on-disk file left
untouched. Details are in `docs/AUDIT.md`.

### Still open

The optional-by-design Node token (open API when
`SIGNAGE_API_TOKEN` is unset), Python dependency ranges without a
lockfile, and the stale `pnpm-lock.yaml`. No commit was made.

### Local repository state

The system `git` was unavailable (incomplete Command Line Tools:
`xcrun: invalid active developer path`). Copies were made from the official
GitHub ZIPs (`curl -k`), because `git clone` failed. The remote repository
was not modified: no push, commit, or branch was created in this phase.

## 2026-12-22 — Third audit pass: independent re-review and fixes

### Context

Three independent reviewers re-audited the fixed code (Node app, Python
app, docs/CI). Their consolidated findings confirmed the earlier fixes
and surfaced new defects; line citations in `docs/AUDIT.md` from the
first two passes were systematically off and have been corrected against
the current files.

### Decision

Fix the confirmed defects in risk order:

- **Node `tokenMatches` byte-length crash** (`server.js`): compare byte
  lengths before `timingSafeEqual`; a same-character-count non-ASCII
  guess previously threw (500 on HTTP, possible crash on the WS upgrade).
- **Stored XSS in `admin.js`**: all display-controlled values
  interpolated into `innerHTML` (including attribute contexts and
  `statusInfo`) now pass through `escapeHtml()`.
- **URL scheme validation** (`server.js`): `isSafeHttpUrl()` restricts
  `assign` and `/api/assets/url` to `http:`/`https:`; `new URL()` alone
  accepted `javascript:`/`data:`.
- **Python `secret.key` robustness** (`app.py`): empty pre-created file
  no longer yields `SECRET_KEY == ''`, unreadable file no longer crashes
  startup, loose permissions are tightened to `0600`.
- **Python login-throttling race** (`app.py`): the check → verify →
  record sequence is atomic under one `RLock` (Waitress runs 8 threads);
  the failure dict is pruned globally past 1024 keys.

Docs: corrected stale claims in the root and Node READMEs and
`docs/ARCHITECTURE.md` (test counts, Node auth, Dockerfile install
command); removed the stale `apps/node/pnpm-lock.yaml` (`package-lock.json`
is the single lockfile); added `db.json.corrupt-*`/`db.json.tmp-*` to
`.gitignore`.

### Verification

Python: 21 tests OK in a fresh venv; the three `secret.key` failure
modes were verified directly. Node: `node --check` passes; live smoke
tests confirmed non-ASCII token guess → 401 (not 500), `javascript:`
and `data:` rejected (400), `https://` still accepted.

### Still open

By design or deferred: optional Node token, unauthenticated
`/ws/display` (impersonation; the XSS consequence is fixed),
predictable in-memory IDs, single-process assumptions in Python
(generated password, throttle state), `update_account_password` not
clearing `must_change_password` / bare `next(...)` calls, deprecated
multer, root user in Compose, unpinned Python ranges. Details in
`docs/AUDIT.md`. No commit was made.

## 2026-12-22 — Raspberry Pi / arm64 compatibility note

### Context

Asked whether the apps run on a Raspberry Pi 4. Both servers do
(multi-arch `node:22-alpine` image; aarch64 wheels for Flask/Waitress/
Pillow; pywebview is desktop-only and unused headless).

### Decision

- Made the Python player agent's xrandr target configurable:
  `SIGNAGE_PLAYER_OUTPUT` (default `HDMI-2`/`HDMI-A-2`) and
  `SIGNAGE_DISPLAY_URL` (default `http://127.0.0.1:8080/display`), since
  Pi output names differ. No behaviour change when unset.
- Documented Pi/arm64 support and caveats (kiosk scripts, Chromium RAM)
  in the root README and `docs/ARCHITECTURE.md`.

## 2026-12-24 — Fourth pass: implement all improvement proposals

### Decision

Implement the full set of proposals from the fourth analysis pass:

**Node hardening** (`server.js`, `dataStore.js`)

- Baseline security headers on every response: `X-Content-Type-Options:
  nosniff`, `Referrer-Policy`, and a minimal CSP (`script-src 'self'`,
  `style-src 'self' 'unsafe-inline'` because `admin.html` uses inline
  `style` attributes, `frame-src http: https:` because `display.html`
  embeds arbitrary iframe URLs, `frame-ancestors 'none'`).
- WebSocket `maxPayload` lowered to 64 KiB; oversized frames are
  rejected (close 1009) instead of buffering.
- `/ws/display?id=` now validates against `DISPLAY_ID_PATTERN`
  (`[A-Za-z0-9_-]{1,64}`) and closes invalid connections (4000).
- `statusInfo` is coerced to string and capped at 2048 chars before it
  reaches other displays or `db.json`; playlist/asset `name` fields are
  validated (string, 120 chars) in `POST /api/displays/:id` and the
  upload/playlist routes.
- `server.js` exports `{ app, server, wss, startServer, stopServer }`
  and only calls `listen` under `require.main === module`, which makes
  the server testable; `stopServer()` performs a graceful shutdown
  (heartbeat cleared, WS clients closed, idle connections closed,
  `server.close`) wired to SIGTERM/SIGINT with a 5s force-exit fallback.
- Identifiers now use `crypto.randomUUID()` instead of counters, and
  corrupt-`db.json` backups are pruned to the 5 most recent.

**Node test suite**: `node --test` (zero extra dependencies) with
`test/dataStore.test.js` (6 tests) and `test/server.test.js` (10
tests): token 401/200, name validation, `javascript:` rejection,
security headers, multipart PNG upload, WebSocket lifecycle (config
push, status relay, offline on close), `statusInfo` cap/coercion,
oversized-message rejection, invalid-id rejection, admin WS token.
`npm test` runs them; CI runs them too.

**Dependencies and containers**: multer upgraded to 2.x (2.5.0,
resolves the known advisories); `requirements.txt` direct dependencies
pinned to exact versions (Flask 3.1.3, Pillow 12.3.0, waitress 3.0.2,
pywebview 6.2.1) — transitive pins deliberately omitted so macOS-only
packages (pyobjc-*) never reach Pi/Docker installs; the Node Dockerfile
now runs as `USER node` (uid 1000) with the `chown` step documented.

**Python fixes**: `update_account_password` clears
`must_change_password` (defensive — the request guard already blocks
other endpoints), and both password routes use `next(..., None)` with a
409 when the account vanished mid-session.

**Tooling**: `apps/python/ruff.toml` (target py39 to match the Pi OS
floor; TRY004/BLE001 ignored with reasons), imports sorted, ruff clean;
CI gained a ruff lint step for Python and `npm test` for Node.

### Why

- The CSP/`maxPayload`/id-charset caps do not authenticate anything —
  they limit blast radius on the open-by-design `/ws/display` and the
  optional-token model, which stays unchanged.
- Exporting `startServer`/`stopServer` under a `require.main` guard was
  the smallest change that made the HTTP+WS surface testable without
  refactoring `server.js` into modules.
- Exact pins on direct dependencies give reproducible installs while
  keeping pip's resolver free for platform-specific transitives.
- ruff's default rules surfaced only import-order and style nits, so
  adopting it costs no behaviour change.

### Verification

- Node: `npm test` — 16/16 pass in ~3.5s (`node --test`, Node
  v26.15.1). The WS tests attach message listeners synchronously after
  `new WebSocket(...)` because the server's `UPDATE_CONFIG` frame can
  arrive in the same TCP segment as the handshake.
- Python: 24/24 tests OK in the venv after the `app.py` edits and ruff
  auto-fixes; `ruff check .` clean.

### Still open

By design or deferred: optional Node token and unauthenticated
`/ws/display` (hardened, not authenticated), single-process assumptions
in Python, and the deliberate absence of a full transitive lockfile.
No commit was made.
