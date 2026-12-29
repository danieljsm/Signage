const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const os = require('os');
const crypto = require('crypto');
const dataStore = require('./dataStore');

const app = express();
const server = http.createServer(app);

// Cap inbound WebSocket frames. The ws default (100 MiB) lets a single
// client exhaust server memory; display status reports are tiny JSON.
const MAX_WS_MESSAGE_BYTES = 64 * 1024;
// Display ids reach the server from a URL query string and become map keys
// and database records, so restrict them to a safe, bounded charset.
const DISPLAY_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_STATUS_INFO_LENGTH = 2048;

const wss = new WebSocket.Server({ noServer: true, maxPayload: MAX_WS_MESSAGE_BYTES });

const PORT = process.env.PORT || 3000;

// Uploads directory is managed by dataStore (respects DATA_DIR)
const UPLOADS_DIR = dataStore.UPLOADS_DIR;

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (req, file, cb) => {
    // Unguessable random name; never use Date.now()/Math.random().
    const uniqueSuffix = crypto.randomBytes(16).toString('hex');
    // Only ever use a whitelisted extension, never the raw client-supplied one.
    const ext = { '.jpg': '.jpg', '.jpeg': '.jpg', '.png': '.png', '.gif': '.gif', '.webp': '.webp' }[path.extname(file.originalname).toLowerCase()] || '.png';
    cb(null, 'signage-' + uniqueSuffix + ext);
  }
});

const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    const mimetypeOk = /^image\/(jpeg|png|gif|webp)$/.test(file.mimetype);
    const extnameOk = /^\.(jpe?g|png|gif|webp)$/i.test(path.extname(file.originalname));
    if (mimetypeOk && extnameOk) {
      return cb(null, true);
    }
    cb(new Error('Only image files (jpg, jpeg, png, gif, webp) are allowed!'));
  },
  limits: { fileSize: 10 * 1024 * 1024 }
});

// Optional API token: when SIGNAGE_API_TOKEN is set, mutating API requests
// and the admin WebSocket require it (X-API-Token header or ?token= for WS).
// When unset the server stays open on a trusted network, with a warning.
const API_TOKEN = process.env.SIGNAGE_API_TOKEN || '';
function tokenMatches(supplied) {
  if (!API_TOKEN || !supplied || typeof supplied !== 'string') return false;
  const suppliedBuf = Buffer.from(supplied);
  const expectedBuf = Buffer.from(API_TOKEN);
  // Compare byte lengths, not JS string lengths: a same-character-count but
  // different-byte-count guess (e.g. non-ASCII) would make timingSafeEqual
  // throw, turning a bad guess into a 500 or a crash on the WS upgrade path.
  if (suppliedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(suppliedBuf, expectedBuf);
}
app.use((req, res, next) => {
  if (!API_TOKEN || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) || !req.path.startsWith('/api/')) {
    return next();
  }
  if (tokenMatches(req.get('X-API-Token'))) return next();
  return res.status(401).json({ error: 'API token required.' });
});

// Baseline security headers. The CSP is minimal on purpose: pages load only
// local scripts/styles, the display page iframes arbitrary http(s) content
// (hence the broad frame-src), and nothing may be embedded in a frame.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "connect-src 'self'",
      'frame-src http: https:',
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'"
    ].join('; ')
  );
  next();
});

// Only http(s) URLs may be rendered in an iframe or link. new URL() alone
// happily parses javascript: and data: URLs, which would execute script in
// the display/admin pages.
function isSafeHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch (e) {
    return false;
  }
}

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(UPLOADS_DIR));

const displayClients = new Map();
const adminClients = new Set();

function broadcastToAdmins(message) {
  const payload = JSON.stringify(message);
  adminClients.forEach(ws => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    }
  });
}

function getPlaylistPayload(playlistId) {
  const playlist = dataStore.getPlaylist(playlistId);
  if (!playlist) return { command: 'DISPLAY_CONTENT', type: 'none', value: '' };

  const resolvedItems = [];
  playlist.items.forEach(item => {
    const asset = dataStore.getAsset(item.assetId);
    if (asset) {
      resolvedItems.push({
        type: asset.type,
        value: asset.value,
        duration: item.duration
      });
    }
  });

  return {
    command: 'DISPLAY_PLAYLIST',
    playlistId: playlist.id,
    playlistName: playlist.name,
    items: resolvedItems
  };
}

function getTimelinePayload(timelineId) {
  const timeline = dataStore.getTimeline(timelineId);
  if (!timeline) return { command: 'DISPLAY_CONTENT', type: 'none', value: '' };

  const resolvedSlots = [];
  timeline.slots.forEach(slot => {
    const asset = dataStore.getAsset(slot.assetId);
    if (asset) {
      resolvedSlots.push({
        type: asset.type,
        value: asset.value,
        name: asset.name,
        start: slot.start,
        end: slot.end
      });
    }
  });

  let fallback = null;
  if (timeline.fallbackAssetId) {
    const fbAsset = dataStore.getAsset(timeline.fallbackAssetId);
    if (fbAsset) {
      fallback = {
        type: fbAsset.type,
        value: fbAsset.value,
        name: fbAsset.name
      };
    }
  }

  return {
    command: 'DISPLAY_TIMELINE',
    timelineId: timeline.id,
    timelineName: timeline.name,
    fallback,
    slots: resolvedSlots
  };
}

function pushContentToDisplay(id, type, value) {
  const ws = displayClients.get(id);
  if (ws && ws.readyState === WebSocket.OPEN) {
    if (type === 'playlist') {
      const payload = getPlaylistPayload(value);
      ws.send(JSON.stringify(payload));
    } else if (type === 'timeline') {
      const payload = getTimelinePayload(value);
      ws.send(JSON.stringify(payload));
    } else {
      ws.send(JSON.stringify({
        command: 'DISPLAY_CONTENT',
        type,
        value
      }));
    }
  }
}


app.get('/api/displays', (req, res) => {
  res.json(dataStore.getDisplays());
});

app.post('/api/displays/:id', (req, res) => {
  const { name } = req.body;
  if (name !== undefined && (typeof name !== 'string' || name.length > 120)) {
    return res.status(400).json({ error: 'Display name must be a string of at most 120 characters.' });
  }
  const display = dataStore.upsertDisplay(req.params.id, { name });
  broadcastToAdmins({ event: 'display_updated', display });
  res.json(display);
});

app.delete('/api/displays/:id', (req, res) => {
  const { id } = req.params;
  const ws = displayClients.get(id);
  if (ws) {
    displayClients.delete(id);
    try { ws.close(); } catch (e) {}
  }

  const success = dataStore.removeDisplay(id);
  if (success) {
    broadcastToAdmins({ event: 'display_deleted', id });
    res.json({ success: true });
  } else {
    res.status(404).json({ error: 'Display not found.' });
  }
});

app.post('/api/displays/:id/assign', (req, res) => {
  const { id } = req.params;
  const { type, value } = req.body; // type: 'image' | 'url' | 'playlist' | 'timeline' | 'none'

  if (!['image', 'url', 'playlist', 'timeline', 'none'].includes(type)) {
    return res.status(400).json({ error: 'Invalid type. Must be image, url, playlist, timeline, or none.' });
  }
  if (type === 'none' && value) {
    return res.status(400).json({ error: 'Value must be empty when type is none.' });
  }
  if (type !== 'none' && (typeof value !== 'string' || !value)) {
    return res.status(400).json({ error: 'A value is required for this type.' });
  }
  if (type === 'playlist' && !dataStore.getPlaylist(value)) {
    return res.status(400).json({ error: 'Playlist not found.' });
  }
  if (type === 'timeline' && !dataStore.getTimeline(value)) {
    return res.status(400).json({ error: 'Timeline not found.' });
  }
  if (type === 'url' && !isSafeHttpUrl(value)) {
    return res.status(400).json({ error: 'URL must be an http(s) address.' });
  }
  if (type === 'image' && /^[a-z][a-z0-9+.-]*:/i.test(value) && !isSafeHttpUrl(value)) {
    // Absolute URLs are allowed only over http(s); relative /uploads/ paths
    // have no scheme and pass through.
    return res.status(400).json({ error: 'Image URL must be an http(s) address.' });
  }

  const display = dataStore.upsertDisplay(id, {
    currentContentType: type,
    currentContentValue: value
  });

  pushContentToDisplay(id, type, value);

  broadcastToAdmins({ event: 'display_updated', display });
  res.json({ success: true, display });
});

app.post('/api/displays/:id/config', (req, res) => {
  const { id } = req.params;
  const { config } = req.body; // config: { imageMode: 'contain'|'cover', showDebug: boolean }

  if (!config || typeof config !== 'object') {
    return res.status(400).json({ error: 'Configuration object is required.' });
  }
  if (config.imageMode !== undefined && !['contain', 'cover'].includes(config.imageMode)) {
    return res.status(400).json({ error: 'imageMode must be contain or cover.' });
  }
  if (config.rotation !== undefined && ![0, 90, 180, 270].includes(config.rotation)) {
    return res.status(400).json({ error: 'rotation must be 0, 90, 180, or 270.' });
  }
  if (config.showDebug !== undefined && typeof config.showDebug !== 'boolean') {
    return res.status(400).json({ error: 'showDebug must be a boolean.' });
  }

  const display = dataStore.upsertDisplay(id, { config });

  const ws = displayClients.get(id);
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({
      command: 'UPDATE_CONFIG',
      config: display.config
    }));
  }

  broadcastToAdmins({ event: 'display_updated', display });
  res.json({ success: true, display });
});

app.post('/api/displays/:id/reload', (req, res) => {
  const { id } = req.params;
  const ws = displayClients.get(id);

  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ command: 'RELOAD' }));
    return res.json({ success: true, message: 'Reload command sent to client.' });
  } else {
    return res.status(404).json({ error: 'Display is offline or not connected.' });
  }
});

app.get('/api/assets', (req, res) => {
  res.json(dataStore.getAssets());
});

app.post('/api/assets/url', (req, res) => {
  const { name, value } = req.body;
  if (!name || !value) {
    return res.status(400).json({ error: 'Name and URL value are required.' });
  }

  if (!isSafeHttpUrl(value)) {
    return res.status(400).json({ error: 'URL must be an http(s) address.' });
  }

  const asset = dataStore.addAsset({ name, type: 'url', value });
  broadcastToAdmins({ event: 'asset_added', asset });
  res.json(asset);
});

app.post('/api/assets/upload', upload.single('image'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded or file format not supported.' });
  }

  const relativePath = `/uploads/${req.file.filename}`;
  const asset = dataStore.addAsset({
    name: req.body.name || req.file.originalname,
    type: 'image',
    value: relativePath
  });

  broadcastToAdmins({ event: 'asset_added', asset });
  res.json(asset);
});

// Multer errors (bad type, too large) surface here as error middleware.
app.use('/api/assets/upload', (err, req, res, next) => {
  if (err) return res.status(400).json({ error: err.message });
  next();
});

app.delete('/api/assets/:id', (req, res) => {
  const success = dataStore.removeAsset(req.params.id);
  if (success) {
    dataStore.getDisplays().forEach(d => {
      if (d.status === 'online') {
        pushContentToDisplay(d.id, d.currentContentType, d.currentContentValue);
      }
    });

    broadcastToAdmins({ event: 'asset_deleted', id: req.params.id });
    res.json({ success: true });
  } else {
    res.status(404).json({ error: 'Asset not found.' });
  }
});

app.get('/api/playlists', (req, res) => {
  res.json(dataStore.getPlaylists());
});

app.post('/api/playlists', (req, res) => {
  const { id, name, items } = req.body;
  if (!name || !items || !Array.isArray(items)) {
    return res.status(400).json({ error: 'Playlist name and items array are required.' });
  }

  const playlist = dataStore.savePlaylist({ id, name, items });

  dataStore.getDisplays().forEach(d => {
    if (d.currentContentType === 'playlist' && d.currentContentValue === playlist.id && d.status === 'online') {
      pushContentToDisplay(d.id, 'playlist', playlist.id);
    }
  });

  broadcastToAdmins({ event: 'display_updated' });
  res.json(playlist);
});

app.delete('/api/playlists/:id', (req, res) => {
  const id = req.params.id;
  // Capture affected displays before removal resets them in the store.
  const affected = dataStore.getDisplays()
    .filter(d => d.currentContentType === 'playlist' && d.currentContentValue === id && d.status === 'online')
    .map(d => d.id);
  const success = dataStore.removePlaylist(id);

  if (success) {
    affected.forEach(displayId => pushContentToDisplay(displayId, 'none', ''));
    broadcastToAdmins({ event: 'display_updated' });
    res.json({ success: true });
  } else {
    res.status(404).json({ error: 'Playlist not found.' });
  }
});

app.get('/api/timelines', (req, res) => {
  res.json(dataStore.getTimelines());
});

app.post('/api/timelines', (req, res) => {
  const { id, name, fallbackAssetId, slots } = req.body;
  if (!name || !slots || !Array.isArray(slots)) {
    return res.status(400).json({ error: 'Timeline name and slots array are required.' });
  }

  const timeline = dataStore.saveTimeline({ id, name, fallbackAssetId, slots });

  dataStore.getDisplays().forEach(d => {
    if (d.currentContentType === 'timeline' && d.currentContentValue === timeline.id && d.status === 'online') {
      pushContentToDisplay(d.id, 'timeline', timeline.id);
    }
  });

  broadcastToAdmins({ event: 'display_updated' });
  res.json(timeline);
});

app.delete('/api/timelines/:id', (req, res) => {
  const id = req.params.id;
  // Capture affected displays before removal resets them in the store.
  const affected = dataStore.getDisplays()
    .filter(d => d.currentContentType === 'timeline' && d.currentContentValue === id && d.status === 'online')
    .map(d => d.id);
  const success = dataStore.removeTimeline(id);

  if (success) {
    affected.forEach(displayId => pushContentToDisplay(displayId, 'none', ''));
    broadcastToAdmins({ event: 'display_updated' });
    res.json({ success: true });
  } else {
    res.status(404).json({ error: 'Timeline not found.' });
  }
});

app.get('/api/system/status', (req, res) => {
  let dbSize = 0;
  const dbPath = dataStore.DB_FILE;
  if (fs.existsSync(dbPath)) {
    dbSize = fs.statSync(dbPath).size;
  }

  res.json({
    uptime: Math.floor(process.uptime()),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    totalMemory: os.totalmem(),
    freeMemory: os.freemem(),
    cpuCount: os.cpus().length,
    loadAverage: os.loadavg(),
    dbSize,
    totalDisplays: dataStore.getDisplays().length,
    activeConnections: displayClients.size
  });
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});


server.on('upgrade', (request, socket, head) => {
  const urlObj = new URL(request.url, `http://${request.headers.host}`);
  const pathname = urlObj.pathname;

  if (pathname === '/ws/display' || pathname === '/ws/admin') {
    // The admin socket can mutate state via the API it refreshes, so it
    // requires the same token as mutating requests when one is configured.
    if (pathname === '/ws/admin' && API_TOKEN && !tokenMatches(urlObj.searchParams.get('token'))) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  } else {
    socket.destroy();
  }
});

wss.on('connection', (ws, request) => {
  const urlObj = new URL(request.url, `http://${request.headers.host}`);
  const pathname = urlObj.pathname;

  // Heartbeat state for every socket; the interval terminates sockets
  // that miss a pong instead of leaving dead clients registered.
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  if (pathname === '/ws/admin') {
    adminClients.add(ws);

    ws.on('close', () => {
      adminClients.delete(ws);
    });
  } 
  
  else if (pathname === '/ws/display') {
    const displayId = urlObj.searchParams.get('id');
    if (!displayId || !DISPLAY_ID_PATTERN.test(displayId)) {
      ws.close(4000, 'A valid display ID is required');
      return;
    }

    // A reconnect replaces the previous socket for this display; close it
    // so two live sockets are never registered for the same display.
    const previous = displayClients.get(displayId);
    if (previous && previous !== ws) {
      try { previous.close(); } catch (e) {}
    }
    displayClients.set(displayId, ws);
    
    const display = dataStore.upsertDisplay(displayId, { 
      status: 'online',
      lastSeen: new Date().toISOString()
    });
    
    broadcastToAdmins({ event: 'display_updated', display });

    ws.send(JSON.stringify({
      command: 'UPDATE_CONFIG',
      config: display.config
    }));

    if (display.currentContentType && display.currentContentType !== 'none') {
      if (display.currentContentType === 'playlist') {
        ws.send(JSON.stringify(getPlaylistPayload(display.currentContentValue)));
      } else if (display.currentContentType === 'timeline') {
        ws.send(JSON.stringify(getTimelinePayload(display.currentContentValue)));
      } else {
        ws.send(JSON.stringify({
          command: 'DISPLAY_CONTENT',
          type: display.currentContentType,
          value: display.currentContentValue
        }));
      }
    }

    ws.on('message', (message) => {
      try {
        const data = JSON.parse(message);
        if (data.event === 'status') {
          // statusInfo is rendered in the admin UI; cap its size and coerce
          // non-strings so a malformed client cannot bloat the database.
          let statusInfo = data.statusInfo;
          if (statusInfo !== undefined && statusInfo !== null) {
            if (typeof statusInfo !== 'string') {
              statusInfo = JSON.stringify(statusInfo);
            }
            if (statusInfo.length > MAX_STATUS_INFO_LENGTH) {
              statusInfo = statusInfo.slice(0, MAX_STATUS_INFO_LENGTH);
            }
          }
          const display = dataStore.upsertDisplay(displayId, {
            lastSeen: new Date().toISOString(),
            statusInfo
          });
          broadcastToAdmins({ event: 'display_updated', display });
        }
      } catch (err) {
        console.error('Error parsing display WS message:', err);
      }
    });

    ws.on('close', () => {
      // Ignore a stale socket closing after a replacement connected;
      // only the currently registered socket may mark the display offline.
      if (displayClients.get(displayId) !== ws) return;
      displayClients.delete(displayId);

      const display = dataStore.upsertDisplay(displayId, {
        status: 'offline',
        lastSeen: new Date().toISOString()
      });

      broadcastToAdmins({ event: 'display_updated', display });
    });

    ws.on('error', (err) => {
      console.error(`WebSocket error on display ${displayId}:`, err);
    });
  }
});

let heartbeatInterval = null;

function startHeartbeat() {
  heartbeatInterval = setInterval(() => {
    wss.clients.forEach(ws => {
      if (ws.isAlive === false) {
        return ws.terminate();
      }
      ws.isAlive = false;
      ws.ping();
    });
  }, 15000);
}

function startServer() {
  return new Promise((resolve) => {
    server.listen(PORT, '0.0.0.0', () => {
      const actualPort = server.address().port;
      if (!API_TOKEN) {
        console.warn('WARNING: SIGNAGE_API_TOKEN is not set; the API is open to anyone who can reach this server. Set SIGNAGE_API_TOKEN to require a token for mutating requests.');
      }
      console.log(`===================================================`);
      console.log(`  Digital Signage Server running on port ${actualPort}`);
      console.log(`  Admin Dashboard: http://localhost:${actualPort}`);
      console.log(`  Display URL:     http://localhost:${actualPort}/display.html?id=display-1`);
      console.log(`===================================================`);
      startHeartbeat();
      resolve(server);
    });
  });
}

// Close listeners and WebSocket clients so containers and process managers
// can stop the server without dropping half-written responses.
function stopServer() {
  return new Promise((resolve) => {
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }
    wss.clients.forEach(ws => {
      try { ws.close(1001, 'Server shutting down'); } catch (e) {}
    });
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
    server.close(() => resolve());
  });
}

if (require.main === module) {
  const onSignal = (signal) => {
    console.log(`\n${signal} received, shutting down gracefully...`);
    stopServer().finally(() => process.exit(0));
    // Do not hang forever on a connection that refuses to close.
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on('SIGTERM', () => onSignal('SIGTERM'));
  process.on('SIGINT', () => onSignal('SIGINT'));
  startServer();
}

module.exports = { app, server, wss, startServer, stopServer };
