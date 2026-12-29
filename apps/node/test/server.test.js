const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

// Environment must be set before server.js (and dataStore.js) are required:
// both read env at load time. node --test runs this file in its own process.
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'signage-server-test-'));
const TOKEN = 'test-token-123';
process.env.DATA_DIR = DATA_DIR;
process.env.PORT = '0';
process.env.SIGNAGE_API_TOKEN = TOKEN;

const { startServer, stopServer } = require('../server.js');

const authHeaders = { 'X-API-Token': TOKEN, 'Content-Type': 'application/json' };

let server;
let baseUrl;

test.before(async () => {
  server = await startServer();
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await stopServer();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function wsUrl(pathname) {
  return `ws://127.0.0.1:${server.address().port}${pathname}`;
}

function waitForOpen(ws) {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.OPEN) return resolve();
    ws.once('open', resolve);
    ws.once('error', reject);
  });
}

async function fetchDisplay(id) {
  const res = await fetch(`${baseUrl}/api/displays`);
  const displays = await res.json();
  return displays.find(d => d.id === id);
}

async function waitForDisplay(id, predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const display = await fetchDisplay(id);
    if (display && predicate(display)) return display;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for display ${id}`);
}

test('GET endpoints are open, mutating endpoints require the token', async () => {
  const res = await fetch(`${baseUrl}/api/displays`);
  assert.equal(res.status, 200);

  const withoutToken = await fetch(`${baseUrl}/api/displays/http-test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'No token' })
  });
  assert.equal(withoutToken.status, 401);

  const withToken = await fetch(`${baseUrl}/api/displays/http-test`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ name: 'With token' })
  });
  assert.equal(withToken.status, 200);
  const display = await withToken.json();
  assert.equal(display.name, 'With token');
});

test('display name must be a bounded string', async () => {
  const nonString = await fetch(`${baseUrl}/api/displays/http-test`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ name: 42 })
  });
  assert.equal(nonString.status, 400);

  const tooLong = await fetch(`${baseUrl}/api/displays/http-test`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ name: 'x'.repeat(121) })
  });
  assert.equal(tooLong.status, 400);
});

test('assign rejects javascript: URLs', async () => {
  const res = await fetch(`${baseUrl}/api/displays/assign-test/assign`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ type: 'url', value: 'javascript:alert(1)' })
  });
  assert.equal(res.status, 400);
});

test('security headers are sent on every response', async () => {
  const res = await fetch(`${baseUrl}/`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /frame-src http: https:/);
});

test('image upload accepts multipart PNG and cleanup deletes it', async () => {
  // 1x1 transparent PNG; multer validates mimetype and extension only.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkAAIAAAoAAv/lxKUAAAAASUVORK5CYII=',
    'base64'
  );
  const form = new FormData();
  form.append('image', new Blob([png], { type: 'image/png' }), 'pixel.png');

  const res = await fetch(`${baseUrl}/api/assets/upload`, {
    method: 'POST',
    headers: { 'X-API-Token': TOKEN },
    body: form
  });
  assert.equal(res.status, 200);
  const asset = await res.json();
  assert.equal(asset.type, 'image');
  assert.match(asset.value, /^\/uploads\/signage-[0-9a-f]+\.png$/);

  const del = await fetch(`${baseUrl}/api/assets/${asset.id}`, {
    method: 'DELETE',
    headers: authHeaders
  });
  assert.equal(del.status, 200);
});

test('display websocket receives config and reports status', async () => {
  const ws = new WebSocket(wsUrl('/ws/display?id=ws-lifecycle'));

  // Listeners must be attached synchronously: the server sends the config
  // frame right after the handshake, often in the same TCP segment, so
  // 'message' can fire in the same tick as 'open'.
  const firstMessage = new Promise((resolve, reject) => {
    ws.once('message', data => resolve(JSON.parse(data.toString())));
    ws.once('error', reject);
    ws.once('close', code => reject(new Error(`closed before config: ${code}`)));
  });

  await waitForOpen(ws);
  const message = await firstMessage;
  assert.equal(message.command, 'UPDATE_CONFIG');

  ws.send(JSON.stringify({ event: 'status', statusInfo: 'hello from test' }));
  const online = await waitForDisplay('ws-lifecycle', d => d.statusInfo === 'hello from test');
  assert.equal(online.status, 'online');

  ws.close();
  await new Promise(resolve => ws.once('close', resolve));
  const offline = await waitForDisplay('ws-lifecycle', d => d.status === 'offline');
  assert.equal(offline.id, 'ws-lifecycle');
});

test('statusInfo is capped and coerced to a string', async () => {
  const ws = new WebSocket(wsUrl('/ws/display?id=ws-statusinfo'));
  await waitForOpen(ws);

  ws.send(JSON.stringify({ event: 'status', statusInfo: 'S'.repeat(5000) }));
  const capped = await waitForDisplay('ws-statusinfo', d => typeof d.statusInfo === 'string' && d.statusInfo.length === 2048);
  assert.equal(capped.statusInfo.length, 2048);

  ws.send(JSON.stringify({ event: 'status', statusInfo: { nested: true } }));
  const coerced = await waitForDisplay('ws-statusinfo', d => d.statusInfo === '{"nested":true}');
  assert.equal(coerced.statusInfo, '{"nested":true}');

  ws.close();
});

test('websocket messages over the size cap are rejected', async () => {
  const ws = new WebSocket(wsUrl('/ws/display?id=ws-oversize'));
  await waitForOpen(ws);

  const outcome = await new Promise(resolve => {
    ws.on('close', code => resolve(`close:${code}`));
    ws.on('error', () => resolve('error'));
    setTimeout(() => resolve('timeout'), 3000);
    ws.send('x'.repeat(70 * 1024));
  });

  assert.notEqual(outcome, 'timeout', 'server must close oversized connections');
  assert.match(outcome, /^(close:1009|error)/, `unexpected outcome: ${outcome}`);
});

test('invalid display ids are rejected', async () => {
  const ws = new WebSocket(wsUrl('/ws/display?id=' + encodeURIComponent('bad id!')));
  const outcome = await new Promise(resolve => {
    ws.on('open', () => {});
    ws.on('close', code => resolve(`close:${code}`));
    ws.on('error', () => resolve('error'));
    setTimeout(() => resolve('timeout'), 3000);
  });

  assert.notEqual(outcome, 'timeout');
  assert.match(outcome, /^close:4000/, `expected close 4000, got ${outcome}`);
});

test('admin websocket requires the token when configured', async () => {
  const ws = new WebSocket(wsUrl('/ws/admin'));
  const outcome = await new Promise(resolve => {
    ws.on('open', () => resolve('open'));
    ws.on('error', () => resolve('error'));
    ws.on('close', () => resolve('close'));
    setTimeout(() => resolve('timeout'), 2000);
  });
  assert.notEqual(outcome, 'open');
  assert.notEqual(outcome, 'timeout');

  const authorized = new WebSocket(wsUrl(`/ws/admin?token=${TOKEN}`));
  await waitForOpen(authorized);
  authorized.close();
});
