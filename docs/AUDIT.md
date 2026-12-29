# Audit — risk-ordered findings and fixes

Date: 2026-12-24 (fourth pass). Scope: both apps in the monorepo,
`apps/python` (Flask) and `apps/node` (Express/WebSockets), including
frontends, Docker, CI, and deploy scripts. Findings are ordered by risk.
Line numbers refer to the current files after all fixes below.

## Verification

- Python: `.venv/bin/python -m unittest discover -s tests` from
  `apps/python` — **24 tests OK**. `ruff check .` is clean with
  `apps/python/ruff.toml` (target py39; TRY004/BLE001 ignored with
  reasons). The venv, `instance/`, and `__pycache__` are removed
  afterwards.
- Node: **runtime-verified** with Node v26.15.1 (official `darwin-x64`
  tarball). `node --check` passes on `server.js`, `dataStore.js`,
  `public/admin.js`, and `public/display.js`; `npm ci --omit=dev`
  succeeds from `package-lock.json`. Automated suite: **`npm test` —
  16/16 pass** (`node --test`, ~3.5s): 6 tests in
  `apps/node/test/dataStore.test.js`, 10 in
  `apps/node/test/server.test.js` (token 401/200, display `name`
  validation, `javascript:` rejection, security headers, multipart PNG
  upload, WebSocket lifecycle — config push, status relay, offline on
  close — `statusInfo` cap/coercion, oversized-frame rejection,
  invalid-id rejection, admin WS token). Earlier manual smoke tests
  (token gate, validation 400s, upload hardening, corrupt-`db.json`
  backup, non-ASCII token → 401, `javascript:`/`data:` rejected) are
  now covered or superseded by the suite.
- No commit or `git init` was made, per instruction.

## Fixed

### P0 — Data loss / persistence

1. **Node `db.json` destroyed on corrupt load.**
   `apps/node/dataStore.js:27-53` — `load()` validates the parsed value
   is a non-array object (`dataStore.js:34-36`), copies a corrupt file
   to `db.json.corrupt-<timestamp>` (`dataStore.js:43-49`), leaves the
   on-disk file untouched, and saves the default only when the file is
   missing (`dataStore.js:28-31`).
2. **Node non-atomic `db.json` writes.**
   `apps/node/dataStore.js:115-134` — `saveState()` writes a temp file
   in the same directory, `fsync`s it (`dataStore.js:123`), then
   `renameSync`s over `db.json` (`dataStore.js:126`), cleaning up the
   temp file on error.
3. **Python sessions invalidated on every restart.**
   `apps/python/app.py:42-87` — `_load_or_create_secret_key()` returns
   `SIGNAGE_SECRET_KEY` if set, otherwise persists a generated key once
   to `DATA_DIR/secret.key` with mode `0600` (`O_EXCL`). `DATA_DIR` and
   `MEDIA_DIR` are created before this runs (`app.py:38-39`).

### P0/P1 — Security

4. **Node API had no authentication.**
   `apps/node/server.js:55-75` — optional, backwards-compatible token:
   when `SIGNAGE_API_TOKEN` is set, mutating `POST`/`PUT`/`PATCH`/`DELETE`
   requests under `/api/*` require an `X-API-Token` header compared with
   `crypto.timingSafeEqual`; reads stay open. When unset the server stays
   open and logs a startup warning (`server.js:631`). The admin
   WebSocket requires `?token=` under the same condition
   (`server.js:494`). The admin UI is inert until a 401:
   `apps/node/public/admin.js` (`apiFetch` and the `signageApiToken`
   `sessionStorage` key), the `/ws/admin` URL appends `?token=`, and the
   upload `XMLHttpRequest` retries once after prompting. JSON body limit
   is `1mb` (`server.js:113`).
5. **Python upload left orphaned files on state failure.**
   `apps/python/app.py:553-588` — on `OSError`/`RuntimeError` from
   `load_state`/`save_state`, the already-written image is unlinked
   (`app.py:586`) and a 500 JSON error is returned. `delete_media()`
   (`app.py:645`) no longer turns a post-save unlink failure into a
   500.
6. **Node upload used the raw client-supplied extension.**
   `apps/node/server.js:29-53` — filename extension is now a whitelist
   (`.jpeg` → `.jpg`, unknown → `.png`, `server.js:37`); `fileFilter`
   matches image mimetypes and anchored extensions (`server.js:44-51`),
   and multer errors are handled by a separate 4-arity
   `app.use('/api/assets/upload', …)` handler (`server.js:361`).

### P1 — Correctness

7. **Playlist/timeline delete never notified affected displays.**
   `apps/node/server.js:407` and `446` — affected online displays are
   captured *before* `removePlaylist`/`removeTimeline` resets them in
   the store, then only those receive `pushContentToDisplay(id, 'none',
   '')` and admins are broadcast `display_updated`.
8. **Assign/config accepted invalid values.**
   `apps/node/server.js:243` — `assign` rejects empty/missing values,
   `none` with a value, and nonexistent playlist/timeline ids.
   `server.js:282` validates `imageMode`
   (`contain`/`cover`), `rotation` (0/90/180/270), and boolean
   `showDebug`.
9. **WebSocket dead clients and stale-socket races.**
   `apps/node/server.js:512-514` — `isAlive`/`pong` initialised for both
   `/ws/admin` and `/ws/display`; the 15s heartbeat interval terminates
   sockets that miss a pong (`server.js:612-624`). A reconnect closes
   the previous socket for the same display (`server.js:532-536`), and
   the `close` handler ignores stale sockets
   (`displayClients.get(displayId) !== ws`, `server.js:595`).

### P2 — Docker / CI

10. **Healthcheck used `wget` on `node:22-alpine`.**
      `apps/node/docker-compose.yml` — healthcheck runs
      `node -e` with `fetch('http://localhost:3000/api/system/status')`.
      `apps/node/Dockerfile` copies `package-lock.json` and uses
      `npm ci --omit=dev`. `.dockerignore` gained `**/.DS_Store`.
11. **CI.** `.github/workflows/ci.yml` runs the Python test suite plus
      `ruff check .`, and Node `npm ci`, `node --check` syntax checks,
      and `npm test` on push/PR. The stale `apps/node/pnpm-lock.yaml`
      was removed; `package-lock.json` is the single lockfile.

### P1 — Follow-up fixes (second pass)

12. **Python shared default admin password.**
      `apps/python/app.py:37,95-107` — `DEFAULT_ADMIN_PASSWORD` is `None`
      when `SIGNAGE_ADMIN_PASSWORD` is unset; `_initial_admin_password()`
      generates `secrets.token_urlsafe(24)` and prints it once to stderr
      on first use (`load_users`, `app.py:213`). The env value still
      wins, and `must_change_password` is still enforced. Installer
      messages in `deploy/install.sh` and
      `deploy/install-windows.ps1` were updated.
13. **Python login brute-force and concurrent-write safety.**
      `apps/python/app.py:110-172,336-351` — in-memory throttling keyed
      by remote address + username: 5 failures in 5 minutes returns
      `429`; success clears the counter. `app.py:110` adds a
      process-wide `threading.RLock` (`_DATA_LOCK`) around
      `load_state`/`save_state`/`load_users`/`save_users` and
      read-modify-write handlers via `_serialized`. Sufficient for the
      single-Waitress-process deployment; no inter-process lock is
      added.
14. **Node predictable upload filenames.**
      `apps/node/server.js:35` — upload names now use
      `crypto.randomBytes(16).toString('hex')`.
15. **PowerShell `DISPLAY_ID` rewrite escaping.**
      `apps/node/deploy/windows/setup-optiplex.ps1` — the replacement
      line is built directly instead of via `-replace` (whose
      replacement treats `$` as a group reference), and a `DisplayId`
      containing quotes or line breaks is rejected.

### P1 — Follow-up fixes (third pass)

16. **Node `tokenMatches` crashed on non-ASCII guesses.**
      `apps/node/server.js:59-68` — `timingSafeEqual` throws when the
      buffers differ in byte length even if their JS string lengths
      match, turning a bad guess into a 500 on HTTP and a possible
      process crash on the WS upgrade path. It now compares byte
      lengths first and rejects mismatches.
17. **Node stored XSS in the admin UI.**
      `apps/node/public/admin.js` — display-controlled values were
      interpolated raw into `innerHTML`, including attribute contexts.
      All such interpolations now pass through `escapeHtml()` (which
      escapes `& < > " '`), and `formatShortDateTime` output is escaped
      at the call site.
18. **Node accepted `javascript:`/`data:` URLs.**
      `apps/node/server.js:104-111` — new `isSafeHttpUrl()` accepts only
      `http:`/`https:`. Enforced in `assign` (`server.js:262,265`) and
      `/api/assets/url` (`server.js:335`).
19. **Python `secret.key` edge cases.**
      `apps/python/app.py:42-87` — a pre-created empty `secret.key` no
      longer yields `SECRET_KEY == ''`; an unreadable file no longer
      crashes startup; a pre-existing file with loose permissions is
      tightened to `0600`.
20. **Python login-throttling race.**
      `apps/python/app.py:114,146,167` — the check → verify → record
      sequence runs inside one `_LOGIN_FAILURES_LOCK` (an `RLock`, since
      the helpers re-acquire it), so parallel bursts from the same
      address+username (Waitress runs 8 threads) can no longer all pass
      the throttle check before any failure is recorded.
      `_record_login_failure` also prunes the dict past 1024 keys to
      bound growth (`app.py:150-164`).

### P1/P2 — Fourth pass (this round)

21. **Node had no security headers.**
      `apps/node/server.js:77-99` — every response now carries
      `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
      and a minimal CSP (`script-src 'self'`; `style-src 'self'
      'unsafe-inline'` because `admin.html` uses inline `style`
      attributes; `frame-src http: https:` because `display.html`
      iframes arbitrary URLs; `frame-ancestors 'none'`). Verified by
      test.
22. **Node WebSocket payload was unbounded-ish (ws default 100 MiB).**
      `apps/node/server.js:14-16,22` — `maxPayload` lowered to 64 KiB;
      oversized frames are rejected (close 1009) instead of buffered.
      Verified by test.
23. **Node `/ws/display?id=` accepted arbitrary ids.**
      `apps/node/server.js:17-19,527` — ids must match
      `DISPLAY_ID_PATTERN` (`[A-Za-z0-9_-]{1,64}`); invalid connections
      are closed with 4000. Verified by test.
24. **Node `statusInfo` and display `name` were unvalidated.**
      `server.js:570-583` — `statusInfo` is coerced to string and capped
      at 2048 chars before reaching other displays or `db.json`;
      `server.js:217-219` — `POST /api/displays/:id` rejects a
      non-string or >120-char `name` (400). Both verified by test.
25. **Node ids were sequential-ish `Date.now()` values.**
      `apps/node/dataStore.js:203,275,328` — asset/playlist/timeline ids
      now use `crypto.randomUUID()`, removing the guessable-id finding.
26. **Corrupt-`db.json` backups accumulated forever.**
      `apps/node/dataStore.js:55-70` — `pruneCorruptBackups(keep = 5)`
      keeps only the 5 newest `db.json.corrupt-*` files per corrupt
      start, so `DATA_DIR` cannot fill up over time.
27. **multer 1.4.5-lts.1 was deprecated** (maintenance advisories).
      `apps/node/package.json` — upgraded to `^2.0.0` (2.5.0
      installed, `npm audit` clean). The API surface used here
      (`diskStorage`, `single`, `fileFilter`, `limits`) is unchanged.
28. **Node container ran as root.**
      `apps/node/Dockerfile` — now `USER node` (uid 1000);
      `docker-compose.yml` and the Node README document the one-time
      `chown -R 1000:1000 ./data` for the host volume.
29. **Node had no automated tests.**
      `apps/node/test/dataStore.test.js` + `apps/node/test/server.test.js`
      (16 tests, `node --test`, zero extra dependencies) and an
      `npm test` script; CI runs them. `server.js` exports
      `{ app, server, wss, startServer, stopServer }` with `listen`
      guarded under `require.main === module`, and `stopServer()`
      performs a graceful shutdown (heartbeat cleared, WS clients
      closed, idle connections closed, `server.close`) wired to
      SIGTERM/SIGINT with a 5s force-exit fallback.
30. **Python `update_account_password` left `must_change_password` set**
      and both password routes could raise `StopIteration` if the
      account vanished under the lock.
      `apps/python/app.py:379-381,493-495` — both routes now use
      `next(..., None)` and return 409 when the account no longer
      exists; `app.py:499` clears `must_change_password` on a successful
      change (defensive: the request guard normally blocks other
      endpoints while the flag is set).
31. **Python dependencies were range-pinned.**
      `apps/python/requirements.txt` — direct dependencies pinned to
      exact versions (Flask 3.1.3, Pillow 12.3.0, waitress 3.0.2,
      pywebview 6.2.1, all verified against the test suite). Transitive
      pins are deliberately omitted: a full freeze would pull in
      macOS-only packages (`pyobjc-*`) that break Pi/Docker installs.
32. **No Python linter / lint not enforced.**
      `apps/python/ruff.toml` (target py39 to match the Pi OS floor;
      TRY004 and BLE001 ignored with reasons), imports sorted via
      `ruff check --fix`, `ruff check .` clean, and a CI lint step.

## Remaining (not fixed)

- **Node token is optional by design** — with `SIGNAGE_API_TOKEN` unset
  the API remains open. Do not expose the Node app outside a trusted
  network until the token is set.
- **`/ws/display` is unauthenticated** (display clients carry no token
  by design). Anyone able to reach the server can impersonate a display
  and push content to it. The XSS consequence is fixed (finding 17) and
  findings 21-24 cap the blast radius, but impersonation itself would
  need a display-side shared secret to close.
- **Python generated-password and throttle state are per-process** —
  running multiple app processes against one `DATA_DIR` would print the
  generated password more than once and not share throttle state. The
  supported deployment is a single Waitress process.
- **No full transitive lockfile** — Python pins cover direct
  dependencies only (see finding 31 for why).
- No critical security defect was found in the CSS files or the other
  deploy scripts.

## Not changed

Behaviour, APIs, and `db.json` / `state.json` formats are unchanged. In
particular, the Python app keeps its existing auth/CSRF, hashed
passwords, strict 1920×1080 upload check, and atomic `.tmp` +
`os.replace` writes (`app.py:193-204`); the Node app keeps its
WebSocket protocol and REST shapes. No remote repository state was
modified.