const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// All persistent data (database + uploaded media) lives under DATA_DIR.
// In Docker this is set to /app/data and mounted as a volume.
const DATA_DIR = process.env.DATA_DIR || __dirname;
const DB_FILE = path.join(DATA_DIR, 'db.json');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const defaultState = {
  displays: [],
  assets: [],
  playlists: [],
  timelines: []
};

class DataStore {
  constructor() {
    this.data = this.load();
    this.ensureBackwardsCompatibility();
  }

  load() {
    if (!fs.existsSync(DB_FILE)) {
      this.saveState(defaultState);
      return JSON.parse(JSON.stringify(defaultState));
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Database file does not contain a JSON object');
      }
      return parsed;
    } catch (err) {
      // Preserve the corrupt file for manual recovery instead of overwriting
      // it with an empty database. The in-memory state falls back to the
      // default, but the file on disk is left untouched until a successful
      // save replaces it.
      const backupPath = `${DB_FILE}.corrupt-${Date.now()}`;
      try {
        fs.copyFileSync(DB_FILE, backupPath);
        console.error(`Database file is corrupt (${err.message}); backed up to ${backupPath}. Starting with an empty in-memory state.`);
      } catch (backupErr) {
        console.error(`Database file is corrupt (${err.message}) and the backup failed:`, backupErr);
      }
      this.pruneCorruptBackups();
      return JSON.parse(JSON.stringify(defaultState));
    }
  }

  // Corruption backups accumulate one file per bad start; keep only the
  // newest few so DATA_DIR cannot fill up over time.
  pruneCorruptBackups(keep = 5) {
    try {
      const prefix = `${path.basename(DB_FILE)}.corrupt-`;
      const backups = fs.readdirSync(DATA_DIR)
        .filter(name => name.startsWith(prefix))
        .map(name => ({ name, mtimeMs: fs.statSync(path.join(DATA_DIR, name)).mtimeMs }))
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      backups.slice(keep).forEach(({ name }) => {
        try { fs.unlinkSync(path.join(DATA_DIR, name)); } catch (e) {}
      });
    } catch (err) {
      console.error('Error pruning corrupt database backups:', err);
    }
  }

  ensureBackwardsCompatibility() {
    let modified = false;

    if (!this.data.playlists) {
      this.data.playlists = [];
      modified = true;
    }

    if (!this.data.timelines) {
      this.data.timelines = [];
      modified = true;
    }

    if (!this.data.assets) {
      this.data.assets = [];
      modified = true;
    }

    if (!this.data.displays) {
      this.data.displays = [];
      modified = true;
    }

    this.data.displays.forEach(d => {
      if (!d.config) {
        d.config = {
          imageMode: 'contain',
          showDebug: false,
          rotation: 0
        };
        modified = true;
      }
    });

    if (modified) {
      this.save();
    }
  }

  save() {
    this.saveState(this.data);
  }

  saveState(state) {
    // Write to a temporary file in the same directory, fsync it, then rename
    // over the database so a crash mid-write cannot leave a truncated db.json.
    const tmpFile = `${DB_FILE}.tmp-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
    let fd;
    try {
      fd = fs.openSync(tmpFile, 'w');
      fs.writeSync(fd, JSON.stringify(state, null, 2), 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      fs.renameSync(tmpFile, DB_FILE);
    } catch (err) {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch (e) {}
      }
      try { fs.unlinkSync(tmpFile); } catch (e) {}
      console.error('Error writing database file:', err);
    }
  }

  getDisplays() {
    return this.data.displays;
  }

  getDisplay(id) {
    return this.data.displays.find(d => d.id === id);
  }

  upsertDisplay(id, updateData) {
    let display = this.getDisplay(id);
    const now = new Date().toISOString();

    if (!display) {
      display = {
        id,
        name: updateData.name || id,
        status: 'offline',
        currentContentType: 'none',
        currentContentValue: '',
        lastSeen: now,
        config: {
          imageMode: 'contain',
          showDebug: false,
          rotation: 0
        }
      };
      this.data.displays.push(display);
    }

    if (updateData.name !== undefined) display.name = updateData.name;
    if (updateData.status !== undefined) display.status = updateData.status;
    if (updateData.currentContentType !== undefined) display.currentContentType = updateData.currentContentType;
    if (updateData.currentContentValue !== undefined) display.currentContentValue = updateData.currentContentValue;
    if (updateData.lastSeen !== undefined) display.lastSeen = updateData.lastSeen;
    if (updateData.statusInfo !== undefined) display.statusInfo = updateData.statusInfo;
    
    if (updateData.config !== undefined) {
      display.config = {
        ...display.config,
        ...updateData.config
      };
    }

    this.save();
    return display;
  }

  removeDisplay(id) {
    const initialLength = this.data.displays.length;
    this.data.displays = this.data.displays.filter(d => d.id !== id);
    if (this.data.displays.length !== initialLength) {
      this.save();
      return true;
    }
    return false;
  }

  getAssets() {
    return this.data.assets;
  }

  getAsset(id) {
    return this.data.assets.find(a => a.id === id);
  }

  addAsset(asset) {
    const newAsset = {
      id: asset.id || crypto.randomUUID(),
      name: asset.name,
      type: asset.type, // 'image' | 'url'
      value: asset.value,
      createdAt: new Date().toISOString()
    };
    this.data.assets.push(newAsset);
    this.save();
    return newAsset;
  }

  removeAsset(id) {
    const asset = this.getAsset(id);
    if (!asset) return false;

    // 1. If it's an uploaded image, delete the physical file
    if (asset.type === 'image' && asset.value.startsWith('/uploads/')) {
      const filePath = path.join(UPLOADS_DIR, path.basename(asset.value));
      try {
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      } catch (err) {
        console.error('Error deleting asset file:', filePath, err);
      }
    }

    // 2. Cascade cleanup: remove this asset from all playlists and timelines
    this.data.playlists.forEach(playlist => {
      playlist.items = playlist.items.filter(item => item.assetId !== id);
    });
    this.data.timelines.forEach(timeline => {
      timeline.slots = timeline.slots.filter(slot => slot.assetId !== id);
      if (timeline.fallbackAssetId === id) {
        timeline.fallbackAssetId = '';
      }
    });

    // 3. Reset any displays currently displaying this asset directly
    this.data.displays.forEach(display => {
      if (
        (display.currentContentType === 'image' || display.currentContentType === 'url') && 
        display.currentContentValue === asset.value
      ) {
        display.currentContentType = 'none';
        display.currentContentValue = '';
      }
    });

    this.data.assets = this.data.assets.filter(a => a.id !== id);
    this.save();
    return true;
  }

  getPlaylists() {
    return this.data.playlists;
  }

  getPlaylist(id) {
    return this.data.playlists.find(p => p.id === id);
  }

  savePlaylist(playlistData) {
    const id = playlistData.id;
    let playlist;

    if (id) {
      playlist = this.getPlaylist(id);
    }

    if (!playlist) {
      playlist = {
        id: id || crypto.randomUUID(),
        name: playlistData.name || 'Untitled Playlist',
        items: [],
        createdAt: new Date().toISOString()
      };
      this.data.playlists.push(playlist);
    }

    if (playlistData.name !== undefined) playlist.name = playlistData.name;
    if (playlistData.items !== undefined) {
      playlist.items = playlistData.items.map(item => ({
        assetId: item.assetId,
        duration: parseInt(item.duration) || 10
      }));
    }

    this.save();
    return playlist;
  }

  removePlaylist(id) {
    const initialLength = this.data.playlists.length;
    this.data.playlists = this.data.playlists.filter(p => p.id !== id);
    
    if (this.data.playlists.length !== initialLength) {
      // Cascade cleanup: Reset any displays currently displaying this playlist
      this.data.displays.forEach(display => {
        if (display.currentContentType === 'playlist' && display.currentContentValue === id) {
          display.currentContentType = 'none';
          display.currentContentValue = '';
        }
      });
      
      this.save();
      return true;
    }
    return false;
  }

  getTimelines() {
    return this.data.timelines;
  }

  getTimeline(id) {
    return this.data.timelines.find(t => t.id === id);
  }

  saveTimeline(timelineData) {
    const id = timelineData.id;
    let timeline = id ? this.getTimeline(id) : null;

    if (!timeline) {
      timeline = {
        id: id || crypto.randomUUID(),
        name: timelineData.name || 'Untitled Timeline',
        fallbackAssetId: '',
        slots: [],
        createdAt: new Date().toISOString()
      };
      this.data.timelines.push(timeline);
    }

    if (timelineData.name !== undefined) timeline.name = timelineData.name;
    if (timelineData.fallbackAssetId !== undefined) timeline.fallbackAssetId = timelineData.fallbackAssetId;
    if (timelineData.slots !== undefined) {
      timeline.slots = timelineData.slots
        .filter(s => s.assetId && s.start && s.end)
        .map(s => ({
          assetId: s.assetId,
          start: s.start,
          end: s.end
        }))
        .sort((a, b) => new Date(a.start) - new Date(b.start));
    }

    this.save();
    return timeline;
  }

  removeTimeline(id) {
    const initialLength = this.data.timelines.length;
    this.data.timelines = this.data.timelines.filter(t => t.id !== id);

    if (this.data.timelines.length !== initialLength) {
      this.data.displays.forEach(display => {
        if (display.currentContentType === 'timeline' && display.currentContentValue === id) {
          display.currentContentType = 'none';
          display.currentContentValue = '';
        }
      });

      this.save();
      return true;
    }
    return false;
  }
}

const store = new DataStore();
store.DATA_DIR = DATA_DIR;
store.DB_FILE = DB_FILE;
store.UPLOADS_DIR = UPLOADS_DIR;

module.exports = store;
