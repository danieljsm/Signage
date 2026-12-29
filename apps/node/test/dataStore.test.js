const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function makeDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'signage-data-'));
}

// dataStore reads DATA_DIR at require time, so each scenario needs a fresh
// module instance in its own process (node --test runs files in isolation).
function loadDataStore(dataDir) {
  process.env.DATA_DIR = dataDir;
  delete require.cache[require.resolve('../dataStore.js')];
  return require('../dataStore.js');
}

test('generated ids are random UUIDs', () => {
  const store = loadDataStore(makeDataDir());

  const asset = store.addAsset({ name: 'a', type: 'url', value: 'http://example.com/a' });
  const playlist = store.savePlaylist({ name: 'p', items: [] });
  const timeline = store.saveTimeline({ name: 't', slots: [] });

  assert.match(asset.id, UUID_PATTERN);
  assert.match(playlist.id, UUID_PATTERN);
  assert.match(timeline.id, UUID_PATTERN);

  const ids = new Set([asset.id, playlist.id, timeline.id]);
  assert.equal(ids.size, 3, 'ids must be unique');
});

test('display upsert creates once and updates in place', () => {
  const store = loadDataStore(makeDataDir());

  const created = store.upsertDisplay('screen-1', { status: 'online' });
  assert.equal(created.name, 'screen-1');
  assert.equal(created.status, 'online');

  const renamed = store.upsertDisplay('screen-1', { name: 'Lobby' });
  assert.equal(store.getDisplays().length, 1);
  assert.equal(renamed.name, 'Lobby');
  assert.equal(renamed.status, 'online', 'unrelated fields must survive updates');
});

test('state persists across save and reload', () => {
  const dataDir = makeDataDir();
  const store = loadDataStore(dataDir);

  store.addAsset({ name: 'img', type: 'image', value: '/uploads/x.png' });
  store.upsertDisplay('screen-1', { status: 'online' });

  const dbFile = path.join(dataDir, 'db.json');
  assert.ok(fs.existsSync(dbFile), 'db.json must be written');

  const reloaded = loadDataStore(dataDir);
  assert.equal(reloaded.getAssets().length, 1);
  assert.equal(reloaded.getDisplays().length, 1);
  assert.equal(reloaded.getDisplays()[0].status, 'online');
});

test('removing an asset cascades into playlists and timelines', () => {
  const store = loadDataStore(makeDataDir());

  const asset = store.addAsset({ name: 'img', type: 'image', value: '/uploads/x.png' });
  const playlist = store.savePlaylist({ name: 'p', items: [{ assetId: asset.id, duration: 5 }] });
  const timeline = store.saveTimeline({ name: 't', slots: [{ assetId: asset.id, start: '2026-01-01T00:00:00Z', end: '2026-01-01T01:00:00Z' }] });

  assert.equal(store.removeAsset(asset.id), true);
  assert.equal(store.getAsset(asset.id), undefined);
  assert.equal(store.getPlaylist(playlist.id).items.length, 0);
  assert.equal(store.getTimeline(timeline.id).slots.length, 0);
});

test('corrupt database falls back to defaults and keeps a backup', () => {
  const dataDir = makeDataDir();
  const dbFile = path.join(dataDir, 'db.json');
  fs.writeFileSync(dbFile, '{ this is not json');

  const store = loadDataStore(dataDir);

  assert.deepEqual(store.getDisplays(), []);
  const backups = fs.readdirSync(dataDir).filter(name => name.startsWith('db.json.corrupt-'));
  assert.equal(backups.length, 1, 'corrupt file must be backed up');
  assert.equal(fs.readFileSync(dbFile, 'utf8'), '{ this is not json', 'corrupt original must be preserved');
});

test('corrupt backups are pruned to the newest five', () => {
  const dataDir = makeDataDir();
  const dbFile = path.join(dataDir, 'db.json');
  fs.writeFileSync(dbFile, 'not json');

  for (let i = 0; i < 8; i++) {
    const backup = path.join(dataDir, `db.json.corrupt-${1000 + i}`);
    fs.writeFileSync(backup, 'old');
    // Ensure deterministic mtimes so "newest five" is unambiguous.
    const t = 1_600_000_000_000 + i * 1000;
    fs.utimesSync(backup, t / 1000, t / 1000);
  }

  loadDataStore(dataDir);

  const backups = fs.readdirSync(dataDir)
    .filter(name => name.startsWith('db.json.corrupt-'))
    .sort();
  // 8 pre-existing + 1 created by this failed load = 9, pruned to 5.
  assert.equal(backups.length, 5);
  assert.ok(backups.includes('db.json.corrupt-1007'), 'newest backups must be kept');
  assert.ok(!backups.includes('db.json.corrupt-1000'), 'oldest backups must be removed');
});
