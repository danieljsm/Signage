const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const os = require('os');
const dataStore = require('./dataStore');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ noServer: true });

const PORT = process.env.PORT || 3000;

// Uploads directory is managed by dataStore (respects DATA_DIR)
const UPLOADS_DIR = dataStore.UPLOADS_DIR;

// Multer storage configuration
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const ext = path.extname(file.originalname);
    cb(null, 'signage-' + uniqueSuffix + ext);
  }
});

const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    const filetypes = /jpeg|jpg|png|gif|webp/;
    const mimetype = filetypes.test(file.mimetype);
    const extname = filetypes.test(path.extname(file.originalname).toLowerCase());
    if (mimetype && extname) {
      return cb(null, true);
    }
    cb(new Error('Only image files (jpg, jpeg, png, gif, webp) are allowed!'));
  },
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB limit
});

// Middlewares
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(UPLOADS_DIR));

// Active client sockets maps
const displayClients = new Map(); // displayId -> ws socket
const adminClients = new Set();    // ws sockets

// Broadcast message to all connected admin clients
function broadcastToAdmins(message) {
  const payload = JSON.stringify(message);
  adminClients.forEach(ws => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    }
  });
}

// Resolve a playlist for client WebSockets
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

// Resolve a timeline for client WebSockets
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

// Push content update command to specific display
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

// --- API Endpoints ---

// Get all displays
app.get('/api/displays', (req, res) => {
  res.json(dataStore.getDisplays());
});

// Update a display name
app.post('/api/displays/:id', (req, res) => {
  const { name } = req.body;
  const display = dataStore.upsertDisplay(req.params.id, { name });
  broadcastToAdmins({ event: 'display_updated', display });
  res.json(display);
});

// Remove an unused/offline display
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

// Assign content (asset, playlist, or timeline) to a display
app.post('/api/displays/:id/assign', (req, res) => {
  const { id } = req.params;
  const { type, value } = req.body; // type: 'image' | 'url' | 'playlist' | 'timeline' | 'none'

  if (!['image', 'url', 'playlist', 'timeline', 'none'].includes(type)) {
    return res.status(400).json({ error: 'Invalid type. Must be image, url, playlist, timeline, or none.' });
  }

  const display = dataStore.upsertDisplay(id, {
    currentContentType: type,
    currentContentValue: value
  });

  // Push updates over WebSocket
  pushContentToDisplay(id, type, value);

  broadcastToAdmins({ event: 'display_updated', display });
  res.json({ success: true, display });
});

// Update client configuration settings remotely
app.post('/api/displays/:id/config', (req, res) => {
  const { id } = req.params;
  const { config } = req.body; // config: { imageMode: 'contain'|'cover', showDebug: boolean }

  if (!config) {
    return res.status(400).json({ error: 'Configuration object is required.' });
  }

  const display = dataStore.upsertDisplay(id, { config });

  // Push configuration update to active display client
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

// Trigger remote client reload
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

// --- Asset Library ---
app.get('/api/assets', (req, res) => {
  res.json(dataStore.getAssets());
});

app.post('/api/assets/url', (req, res) => {
  const { name, value } = req.body;
  if (!name || !value) {
    return res.status(400).json({ error: 'Name and URL value are required.' });
  }

  try {
    new URL(value);
  } catch (e) {
    return res.status(400).json({ error: 'Invalid URL format.' });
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
}, (err, req, res, next) => {
  res.status(400).json({ error: err.message });
});

app.delete('/api/assets/:id', (req, res) => {
  const success = dataStore.removeAsset(req.params.id);
  if (success) {
    // Notify connected display clients that they might need to update if showing deleted asset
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

// --- Playlists API ---
app.get('/api/playlists', (req, res) => {
  res.json(dataStore.getPlaylists());
});

app.post('/api/playlists', (req, res) => {
  const { id, name, items } = req.body;
  if (!name || !items || !Array.isArray(items)) {
    return res.status(400).json({ error: 'Playlist name and items array are required.' });
  }

  const playlist = dataStore.savePlaylist({ id, name, items });

  // Update active displays that are currently showing this playlist
  dataStore.getDisplays().forEach(d => {
    if (d.currentContentType === 'playlist' && d.currentContentValue === playlist.id && d.status === 'online') {
      pushContentToDisplay(d.id, 'playlist', playlist.id);
    }
  });

  // Re-fetch all data to notify admins of state changes
  broadcastToAdmins({ event: 'display_updated' }); // Triggers list re-render
  res.json(playlist);
});

app.delete('/api/playlists/:id', (req, res) => {
  const id = req.params.id;
  const success = dataStore.removePlaylist(id);

  if (success) {
    // Update active displays that were showing deleted playlist
    dataStore.getDisplays().forEach(d => {
      if (d.currentContentType === 'none' && d.status === 'online') {
        pushContentToDisplay(d.id, 'none', '');
      }
    });

    res.json({ success: true });
  } else {
    res.status(404).json({ error: 'Playlist not found.' });
  }
});

// --- Timelines API ---
app.get('/api/timelines', (req, res) => {
  res.json(dataStore.getTimelines());
});

app.post('/api/timelines', (req, res) => {
  const { id, name, fallbackAssetId, slots } = req.body;
  if (!name || !slots || !Array.isArray(slots)) {
    return res.status(400).json({ error: 'Timeline name and slots array are required.' });
  }

  const timeline = dataStore.saveTimeline({ id, name, fallbackAssetId, slots });

  // Update active displays currently running this timeline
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
  const success = dataStore.removeTimeline(id);

  if (success) {
    dataStore.getDisplays().forEach(d => {
      if (d.currentContentType === 'none' && d.status === 'online') {
        pushContentToDisplay(d.id, 'none', '');
      }
    });

    broadcastToAdmins({ event: 'display_updated' });
    res.json({ success: true });
  } else {
    res.status(404).json({ error: 'Timeline not found.' });
  }
});

// --- System Telemetry ---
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

// --- WebSocket Connections Setup ---

server.on('upgrade', (request, socket, head) => {
  const pathname = new URL(request.url, `http://${request.headers.host}`).pathname;

  if (pathname === '/ws/display' || pathname === '/ws/admin') {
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

  if (pathname === '/ws/admin') {
    adminClients.add(ws);

    ws.on('close', () => {
      adminClients.delete(ws);
    });
  } 
  
  else if (pathname === '/ws/display') {
    const displayId = urlObj.searchParams.get('id');
    if (!displayId) {
      ws.close(4000, 'Display ID is required');
      return;
    }

    displayClients.set(displayId, ws);
    
    // Register or get display entry
    const display = dataStore.upsertDisplay(displayId, { 
      status: 'online',
      lastSeen: new Date().toISOString()
    });
    
    broadcastToAdmins({ event: 'display_updated', display });

    // 1. Push current config settings immediately
    ws.send(JSON.stringify({
      command: 'UPDATE_CONFIG',
      config: display.config
    }));

    // 2. Push current content (playlist, timeline, or single asset)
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

    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (message) => {
      try {
        const data = JSON.parse(message);
        if (data.event === 'status') {
          const display = dataStore.upsertDisplay(displayId, {
            lastSeen: new Date().toISOString(),
            statusInfo: data.statusInfo
          });
          broadcastToAdmins({ event: 'display_updated', display });
        }
      } catch (err) {
        console.error('Error parsing display WS message:', err);
      }
    });

    ws.on('close', () => {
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

// Periodic heartbeat
const interval = setInterval(() => {
  wss.clients.forEach(ws => {
    if (ws.isAlive === false) {
      return ws.terminate();
    }
    ws.isAlive = false;
    ws.ping();
  });
}, 15000);

wss.on('close', () => {
  clearInterval(interval);
});

// Start the server
server.listen(PORT, '0.0.0.0', () => {
  console.log(`===================================================`);
  console.log(`  Digital Signage Server running on port ${PORT}`);
  console.log(`  Admin Dashboard: http://localhost:${PORT}`);
  console.log(`  Display URL:     http://localhost:${PORT}/display.html?id=display-1`);
  console.log(`===================================================`);
});
