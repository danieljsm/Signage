(function() {
  let displays = [];
  let assets = [];
  let playlists = [];
  let timelines = [];
  let selectedDisplayId = null;
  let adminSocket = null;

  // Optional API token. Inert until the server answers 401 (i.e. until
  // SIGNAGE_API_TOKEN is configured server-side); the token is then asked
  // once and kept only for this tab session.
  let apiToken = '';
  try { apiToken = sessionStorage.getItem('signageApiToken') || ''; } catch (e) {}

  function promptForApiToken() {
    const entered = window.prompt('API token required. Enter the SIGNAGE_API_TOKEN:');
    if (entered) {
      apiToken = entered;
      try { sessionStorage.setItem('signageApiToken', entered); } catch (e) {}
      return true;
    }
    return false;
  }

  async function apiFetch(url, options = {}) {
    if (apiToken) {
      options.headers = Object.assign({}, options.headers, { 'X-API-Token': apiToken });
    }
    const res = await fetch(url, options);
    if (res.status === 401 && promptForApiToken()) {
      options.headers = Object.assign({}, options.headers, { 'X-API-Token': apiToken });
      return fetch(url, options);
    }
    return res;
  }

  const displaysContainer = document.getElementById('displays-container');
  const imagesGrid = document.getElementById('images-grid');
  const urlsContainer = document.getElementById('urls-container');
  const playlistsListContainer = document.getElementById('playlists-list-container');
  const timelinesListContainer = document.getElementById('timelines-list-container');
  
  const uploadForm = document.getElementById('upload-image-form');
  const fileInput = document.getElementById('image-file-input');
  const addUrlForm = document.getElementById('add-url-form');
  const urlNameInput = document.getElementById('url-name');
  const urlValueInput = document.getElementById('url-value');
  
  const playlistForm = document.getElementById('playlist-form');
  const playlistEditId = document.getElementById('playlist-edit-id');
  const playlistNameInput = document.getElementById('playlist-name');
  const playlistBuilderItems = document.getElementById('playlist-builder-items');
  const btnPlaylistAddItem = document.getElementById('btn-playlist-add-item');
  const btnPlaylistCancelEdit = document.getElementById('btn-playlist-cancel-edit');
  const playlistCreatorHeading = document.getElementById('playlist-creator-heading');

  const timelineForm = document.getElementById('timeline-form');
  const timelineEditId = document.getElementById('timeline-edit-id');
  const timelineNameInput = document.getElementById('timeline-name');
  const timelineFallbackSelect = document.getElementById('timeline-fallback');
  const timelineBuilderSlots = document.getElementById('timeline-builder-slots');
  const timelineBuilderVisual = document.getElementById('timeline-builder-visual');
  const btnTimelineAddSlot = document.getElementById('btn-timeline-add-slot');
  const btnTimelineCancelEdit = document.getElementById('btn-timeline-cancel-edit');
  const timelineCreatorHeading = document.getElementById('timeline-creator-heading');
  
  const progressContainer = document.getElementById('upload-progress-container');
  const progressFileName = document.getElementById('upload-file-name');
  const progressPercent = document.getElementById('upload-percent');
  const progressBar = document.getElementById('upload-progress-bar');
  
  const statActiveDisplays = document.getElementById('stat-active-displays');
  const statUptime = document.getElementById('stat-uptime');
  const statPlatform = document.getElementById('stat-platform');
  const statMemory = document.getElementById('stat-memory');
  const statMemoryBar = document.getElementById('stat-memory-bar');
  const statDbAssets = document.getElementById('stat-db-assets');
  const statDbSize = document.getElementById('stat-db-size');
  
  const assignModal = document.getElementById('assign-modal');
  const modalDisplayName = document.getElementById('modal-display-name');
  const modalImagesGrid = document.getElementById('modal-images-grid');
  const modalUrlsGrid = document.getElementById('modal-urls-grid');
  const modalPlaylistsGrid = document.getElementById('modal-playlists-grid');
  const modalTimelinesGrid = document.getElementById('modal-timelines-grid');
  const btnModalAssignNone = document.getElementById('btn-modal-assign-none');
  const modalCloseBtn = document.getElementById('modal-close-btn');

  const btnAddSimulatedDisplay = document.getElementById('btn-add-simulated-display');

  function init() {
    setupWebSocket();
    fetchData();
    pollSystemStatus();
    setInterval(pollSystemStatus, 2000);

    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
        
        btn.classList.add('active');
        document.getElementById(btn.dataset.tab).classList.add('active');
      });
    });

    document.querySelectorAll('.modal-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.modal-tab-btn').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.modal-pane').forEach(p => p.classList.remove('active'));
        
        btn.classList.add('active');
        document.getElementById(btn.dataset.modalTab).classList.add('active');
      });
    });

    fileInput.addEventListener('change', handleImageUpload);
    
    const uploadArea = document.querySelector('.upload-area');
    ['dragenter', 'dragover'].forEach(eventName => {
      uploadArea.addEventListener(eventName, (e) => {
        e.preventDefault();
        uploadArea.style.borderColor = 'var(--accent-purple)';
        uploadArea.style.background = 'rgba(99, 102, 241, 0.05)';
      }, false);
    });
    ['dragleave', 'drop'].forEach(eventName => {
      uploadArea.addEventListener(eventName, (e) => {
        e.preventDefault();
        uploadArea.style.borderColor = 'var(--border-color)';
        uploadArea.style.background = 'rgba(255, 255, 255, 0.01)';
      }, false);
    });
    uploadArea.addEventListener('drop', (e) => {
      const dt = e.dataTransfer;
      const files = dt.files;
      if (files.length > 0) {
        fileInput.files = files;
        handleImageUpload();
      }
    });

    addUrlForm.addEventListener('submit', handleAddUrl);

    btnPlaylistAddItem.addEventListener('click', () => addPlaylistBuilderRow());
    playlistForm.addEventListener('submit', handleSavePlaylist);
    btnPlaylistCancelEdit.addEventListener('click', cancelPlaylistEdit);

    btnTimelineAddSlot.addEventListener('click', () => addTimelineBuilderRow());
    timelineForm.addEventListener('submit', handleSaveTimeline);
    btnTimelineCancelEdit.addEventListener('click', cancelTimelineEdit);

    modalCloseBtn.addEventListener('click', closeAssignModal);
    assignModal.addEventListener('click', (e) => {
      if (e.target === assignModal) closeAssignModal();
    });
    
    btnModalAssignNone.addEventListener('click', () => {
      if (selectedDisplayId) {
        assignContentToDisplay(selectedDisplayId, 'none', '');
      }
    });

    btnAddSimulatedDisplay.addEventListener('click', () => {
      const uniqueId = 'disp-' + Math.floor(Math.random() * 10000);
      window.open(`/display.html?id=${uniqueId}`, '_blank');
    });
  }

  async function fetchData() {
    try {
      const [displaysRes, assetsRes, playlistsRes, timelinesRes] = await Promise.all([
        apiFetch('/api/displays'),
        apiFetch('/api/assets'),
        apiFetch('/api/playlists'),
        apiFetch('/api/timelines')
      ]);
      
      displays = await displaysRes.json();
      assets = await assetsRes.json();
      playlists = await playlistsRes.json();
      timelines = await timelinesRes.json();

      renderDisplays();
      renderAssets();
      renderPlaylists();
      renderTimelineFallbackOptions();
      renderTimelines();
      renderTimelineBuilderVisual();
    } catch (err) {
      console.error('Error fetching dashboard data:', err);
    }
  }

  function setupWebSocket() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws/admin${apiToken ? `?token=${encodeURIComponent(apiToken)}` : ''}`;
    const statusPill = document.getElementById('dashboard-ws-status');

    adminSocket = new WebSocket(wsUrl);

    adminSocket.onopen = () => {
      statusPill.innerHTML = '<span class="status-dot green"></span> Connected';
      statusPill.classList.remove('disconnected');
    };

    adminSocket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        console.log('WS Dashboard Update:', data);

        // For simplicity and robust sync, we refresh data when database changes occur
        fetchData();
      } catch (err) {
        console.error('Error parsing admin WS update:', err);
      }
    };

    adminSocket.onclose = () => {
      statusPill.innerHTML = '<span class="status-dot red"></span> Disconnected';
      statusPill.classList.add('disconnected');
      setTimeout(setupWebSocket, 3000);
    };
  }

  async function pollSystemStatus() {
    try {
      const res = await apiFetch('/api/system/status');
      const stats = await res.json();

      const days = Math.floor(stats.uptime / (3600 * 24));
      const hours = Math.floor((stats.uptime % (3600 * 24)) / 3600);
      const minutes = Math.floor((stats.uptime % 3600) / 60);
      const seconds = stats.uptime % 60;
      
      const pad = (num) => String(num).padStart(2, '0');
      const uptimeStr = `${days > 0 ? days + 'd ' : ''}${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;

      statUptime.textContent = uptimeStr;
      statPlatform.textContent = `${stats.platform} (${stats.arch}) | Node ${stats.nodeVersion}`;
      
      statActiveDisplays.textContent = `${stats.activeConnections} / ${stats.totalDisplays}`;
      
      const usedMem = stats.totalMemory - stats.freeMemory;
      const totalGB = (stats.totalMemory / (1024 * 1024 * 1024)).toFixed(1);
      const usedGB = (usedMem / (1024 * 1024 * 1024)).toFixed(1);
      const memPercent = Math.round((usedMem / stats.totalMemory) * 100);
      
      statMemory.textContent = `${usedGB} GB / ${totalGB} GB (${memPercent}%)`;
      statMemoryBar.style.width = `${memPercent}%`;
      
      statDbAssets.textContent = `${assets.length} assets`;
      statDbSize.textContent = `${(stats.dbSize / 1024).toFixed(2)} KB storage`;
    } catch (err) {
      console.error('Error polling system status:', err);
    }
  }

  function renderDisplays() {
    if (displays.length === 0) {
      displaysContainer.innerHTML = `
        <div class="loading-placeholder">
          No displays registered yet. Click "+ Add Display" to launch a display client!
        </div>
      `;
      return;
    }

    displaysContainer.innerHTML = '';
    
    const sortedDisplays = [...displays].sort((a, b) => {
      if (a.status === 'online' && b.status !== 'online') return -1;
      if (a.status !== 'online' && b.status === 'online') return 1;
      return a.name.localeCompare(b.name);
    });

    sortedDisplays.forEach(d => {
      const card = document.createElement('div');
      card.className = `display-card ${d.status === 'online' ? 'online' : 'offline'}`;
      
      const isOnline = d.status === 'online';
      const statusDotClass = isOnline ? 'green' : 'grey';
      
      let previewHtml = '📭';
      let contentLabel = 'Content: None (Black Screen)';
      let contentValue = 'Idle';
      
      if (d.currentContentType === 'image') {
        previewHtml = `<img src="${escapeHtml(d.currentContentValue)}" class="content-preview-thumbnail" alt="thumbnail">`;
        contentLabel = 'Image File';
        contentValue = d.currentContentValue.split('/').pop();
      } else if (d.currentContentType === 'url') {
        previewHtml = '<span class="content-preview-thumbnail">🌐</span>';
        contentLabel = 'External Web URL';
        contentValue = d.currentContentValue;
      } else if (d.currentContentType === 'playlist') {
        previewHtml = '<span class="content-preview-thumbnail">📂</span>';
        const pl = playlists.find(p => p.id === d.currentContentValue);
        contentLabel = 'Active Playlist';
        contentValue = pl ? pl.name : 'Unknown Playlist';
      } else if (d.currentContentType === 'timeline') {
        previewHtml = '<span class="content-preview-thumbnail">🗓️</span>';
        const tl = timelines.find(t => t.id === d.currentContentValue);
        contentLabel = 'Active Timeline';
        contentValue = tl ? tl.name : 'Unknown Timeline';
      }

      const statusDetail = d.statusInfo ? `<div class="display-status-section">💬 ${escapeHtml(d.statusInfo)}</div>` : '';

      const imageMode = d.config ? d.config.imageMode : 'contain';
      const showDebug = d.config ? d.config.showDebug : false;
      const rotation = d.config && d.config.rotation ? parseInt(d.config.rotation, 10) : 0;

      card.innerHTML = `
        <div class="display-card-header">
          <div class="display-title-group">
            <input type="text" class="name-input" value="${escapeHtml(d.name)}" title="Click to rename display" data-id="${escapeHtml(d.id)}">
            <span class="display-id-badge">${escapeHtml(d.id)}</span>
          </div>
          <div class="display-status-section">
            <span class="status-dot ${statusDotClass}"></span>
            <span>${isOnline ? 'Online' : 'Offline'}</span>
          </div>
        </div>
        
        <div class="display-current-content">
          ${previewHtml}
          <div class="content-info">
            <span class="content-info-label">${contentLabel}</span>
            <span class="content-info-value" title="${escapeHtml(contentValue)}">${escapeHtml(contentValue)}</span>
          </div>
        </div>

        ${statusDetail}

        <div class="display-config-row">
          <div class="config-item">
            <label>Scale:</label>
            <select class="config-image-mode" data-id="${escapeHtml(d.id)}">
              <option value="contain" ${imageMode === 'contain' ? 'selected' : ''}>Contain</option>
              <option value="cover" ${imageMode === 'cover' ? 'selected' : ''}>Cover</option>
            </select>
          </div>

          <div class="config-item">
            <label>Rotate:</label>
            <select class="config-rotation" data-id="${escapeHtml(d.id)}">
              <option value="0" ${rotation === 0 ? 'selected' : ''}>0°</option>
              <option value="90" ${rotation === 90 ? 'selected' : ''}>90°</option>
              <option value="180" ${rotation === 180 ? 'selected' : ''}>180°</option>
              <option value="270" ${rotation === 270 ? 'selected' : ''}>270°</option>
            </select>
          </div>
          
          <div class="config-item">
            <label>
              <input type="checkbox" class="config-show-debug" data-id="${escapeHtml(d.id)}" ${showDebug ? 'checked' : ''}>
              Debug
            </label>
          </div>

          <button class="btn btn-secondary btn-sm btn-reload" data-id="${escapeHtml(d.id)}" ${!isOnline ? 'disabled' : ''} title="Force reload page">
            🔄 Reload
          </button>
        </div>

        <div class="display-card-actions">
          <button class="btn btn-primary btn-sm btn-assign" data-id="${escapeHtml(d.id)}" data-name="${escapeHtml(d.name)}">Assign Content</button>
          <button class="btn btn-secondary btn-sm btn-clear" data-id="${escapeHtml(d.id)}" ${d.currentContentType === 'none' ? 'disabled' : ''}>Clear</button>
          <button class="btn btn-secondary btn-sm btn-delete-icon btn-delete-display" data-id="${escapeHtml(d.id)}" title="Remove display">🗑️</button>
        </div>
      `;

      const input = card.querySelector('.name-input');
      input.addEventListener('change', async (e) => {
        const newName = e.target.value.trim();
        if (newName) {
          try {
            await apiFetch(`/api/displays/${d.id}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: newName })
            });
          } catch (err) {
            console.error(err);
          }
        }
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') input.blur();
      });

      card.querySelector('.config-image-mode').addEventListener('change', (e) => {
        saveDisplayRemoteConfig(d.id, { imageMode: e.target.value });
      });

      card.querySelector('.config-rotation').addEventListener('change', (e) => {
        saveDisplayRemoteConfig(d.id, { rotation: parseInt(e.target.value, 10) });
      });

      card.querySelector('.config-show-debug').addEventListener('change', (e) => {
        saveDisplayRemoteConfig(d.id, { showDebug: e.target.checked });
      });

      card.querySelector('.btn-reload').addEventListener('click', async () => {
        try {
          const res = await apiFetch(`/api/displays/${d.id}/reload`, { method: 'POST' });
          if (!res.ok) alert('Failed to reload client.');
        } catch (err) {
          console.error(err);
        }
      });

      card.querySelector('.btn-assign').addEventListener('click', () => {
        openAssignModal(d.id, d.name);
      });

      card.querySelector('.btn-clear').addEventListener('click', () => {
        assignContentToDisplay(d.id, 'none', '');
      });

      card.querySelector('.btn-delete-display').addEventListener('click', () => {
        deleteDisplay(d.id, d.name);
      });

      displaysContainer.appendChild(card);
    });
  }

  async function deleteDisplay(id, name) {
    if (!confirm(`Remove display "${name}" from the dashboard?`)) {
      return;
    }

    try {
      const res = await apiFetch(`/api/displays/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.ok) {
        fetchData();
      } else {
        alert('Failed to remove display.');
      }
    } catch (err) {
      console.error(err);
    }
  }

  async function saveDisplayRemoteConfig(id, configUpdate) {
    try {
      await apiFetch(`/api/displays/${id}/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: configUpdate })
      });
    } catch (err) {
      console.error('Failed to update remote config:', err);
    }
  }

  function renderAssets() {
    const images = assets.filter(a => a.type === 'image');
    const urls = assets.filter(a => a.type === 'url');

    if (images.length === 0) {
      imagesGrid.innerHTML = '<div class="loading-placeholder full-width">No images in library. Upload one above!</div>';
    } else {
      imagesGrid.innerHTML = '';
      images.forEach(img => {
        const card = document.createElement('div');
        card.className = 'asset-card';
        card.innerHTML = `
          <div class="asset-thumbnail-container">
            <img src="${escapeHtml(img.value)}" class="asset-thumbnail" alt="${escapeHtml(img.name)}">
          </div>
          <div class="asset-card-details">
            <span class="asset-card-name" title="${escapeHtml(img.name)}">${escapeHtml(img.name)}</span>
            <div class="asset-card-actions">
              <button class="btn btn-primary btn-sm btn-asset-push" data-value="${escapeHtml(img.value)}" data-type="image">Push</button>
              <button class="btn btn-secondary btn-sm btn-delete-icon btn-asset-delete" data-id="${escapeHtml(img.id)}">🗑️</button>
            </div>
          </div>
        `;
        
        card.querySelector('.btn-asset-push').addEventListener('click', () => {
          openAssignModalForAsset('image', img.value);
        });

        card.querySelector('.btn-asset-delete').addEventListener('click', () => {
          deleteAsset(img.id);
        });

        imagesGrid.appendChild(card);
      });
    }

    if (urls.length === 0) {
      urlsContainer.innerHTML = '<div class="loading-placeholder">No links configured. Add one above!</div>';
    } else {
      urlsContainer.innerHTML = '';
      urls.forEach(url => {
        const div = document.createElement('div');
        div.className = 'url-item';
        div.innerHTML = `
          <div class="url-item-info">
            <span class="url-item-name" title="${escapeHtml(url.name)}">${escapeHtml(url.name)}</span>
            <a href="${escapeHtml(url.value)}" target="_blank" class="url-item-link" title="${escapeHtml(url.value)}">${escapeHtml(url.value)}</a>
          </div>
          <div class="url-item-actions">
            <button class="btn btn-primary btn-sm btn-asset-push" data-value="${escapeHtml(url.value)}" data-type="url">Push</button>
            <button class="btn btn-secondary btn-sm btn-delete-icon btn-asset-delete" data-id="${escapeHtml(url.id)}">🗑️</button>
          </div>
        `;

        div.querySelector('.btn-asset-push').addEventListener('click', () => {
          openAssignModalForAsset('url', url.value);
        });

        div.querySelector('.btn-asset-delete').addEventListener('click', () => {
          deleteAsset(url.id);
        });

        urlsContainer.appendChild(div);
      });
    }
  }

  function renderPlaylists() {
    if (playlists.length === 0) {
      playlistsListContainer.innerHTML = '<div class="loading-placeholder">No playlists configured. Create one above!</div>';
      return;
    }

    playlistsListContainer.innerHTML = '';
    playlists.forEach(pl => {
      const card = document.createElement('div');
      card.className = 'playlist-item-card';

      let previewHtml = '';
      pl.items.forEach(item => {
        const asset = assets.find(a => a.id === item.assetId);
        const name = asset ? asset.name : 'Deleted Asset';
        previewHtml += `<span class="playlist-preview-pill">${escapeHtml(name)} (${escapeHtml(String(item.duration))}s)</span> `;
      });

      if (pl.items.length === 0) {
        previewHtml = '<span class="playlist-preview-pill" style="color: var(--accent-red)">Empty Playlist</span>';
      }

      card.innerHTML = `
        <div class="playlist-item-header">
          <div>
            <span class="playlist-item-name">${escapeHtml(pl.name)}</span>
            <div class="playlist-item-meta">${pl.items.length} items</div>
          </div>
        </div>
        <div class="playlist-items-preview">
          ${previewHtml}
        </div>
        <div class="playlist-item-actions">
          <button class="btn btn-primary btn-sm btn-playlist-push">Push</button>
          <button class="btn btn-secondary btn-sm btn-playlist-edit">Edit</button>
          <button class="btn btn-secondary btn-sm btn-delete-icon btn-playlist-delete">🗑️</button>
        </div>
      `;

      card.querySelector('.btn-playlist-push').addEventListener('click', () => {
        openAssignModalForAsset('playlist', pl.id);
      });

      card.querySelector('.btn-playlist-edit').addEventListener('click', () => {
        editPlaylist(pl);
      });

      card.querySelector('.btn-playlist-delete').addEventListener('click', () => {
        deletePlaylist(pl.id);
      });

      playlistsListContainer.appendChild(card);
    });
  }

  function addPlaylistBuilderRow(selectedAssetId = '', duration = 10) {
    const row = document.createElement('div');
    row.className = 'playlist-builder-row';

    let optionsHtml = '<option value="" disabled selected>Select Asset</option>';
    assets.forEach(a => {
      const typeLabel = a.type === 'image' ? 'Image' : 'URL';
      optionsHtml += `<option value="${escapeHtml(a.id)}" ${a.id === selectedAssetId ? 'selected' : ''}>[${typeLabel}] ${escapeHtml(a.name)}</option>`;
    });

    row.innerHTML = `
      <select class="builder-asset-select" required>
        ${optionsHtml}
      </select>
      <input type="number" class="builder-asset-duration" placeholder="Secs" min="2" max="3600" value="${escapeHtml(String(duration))}" required title="Display duration in seconds">
      <button type="button" class="btn-remove-row" title="Remove row">&times;</button>
    `;

    row.querySelector('.btn-remove-row').addEventListener('click', () => {
      row.remove();
    });

    playlistBuilderItems.appendChild(row);
  }

  async function handleSavePlaylist(e) {
    e.preventDefault();
    const name = playlistNameInput.value.trim();
    const editId = playlistEditId.value;

    if (!name) return;

    const rows = playlistBuilderItems.querySelectorAll('.playlist-builder-row');
    const items = [];
    rows.forEach(row => {
      const assetId = row.querySelector('.builder-asset-select').value;
      const duration = parseInt(row.querySelector('.builder-asset-duration').value) || 10;
      if (assetId) {
        items.push({ assetId, duration });
      }
    });

    if (items.length === 0) {
      alert('A playlist must have at least one asset.');
      return;
    }

    const payload = { name, items };
    if (editId) payload.id = editId;

    try {
      const res = await apiFetch('/api/playlists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        cancelPlaylistEdit();
        fetchData();
      } else {
        alert('Failed to save playlist.');
      }
    } catch (err) {
      console.error(err);
    }
  }

  function editPlaylist(playlist) {
    playlistCreatorHeading.textContent = `Editing: ${playlist.name}`;
    playlistEditId.value = playlist.id;
    playlistNameInput.value = playlist.name;
    btnPlaylistCancelEdit.classList.remove('hidden');
    
    playlistBuilderItems.innerHTML = '';
    
    playlist.items.forEach(item => {
      addPlaylistBuilderRow(item.assetId, item.duration);
    });
  }

  function cancelPlaylistEdit() {
    playlistCreatorHeading.textContent = 'Create New Playlist';
    playlistEditId.value = '';
    playlistNameInput.value = '';
    btnPlaylistCancelEdit.classList.add('hidden');
    playlistBuilderItems.innerHTML = '';
  }

  async function deletePlaylist(id) {
    if (!confirm('Are you sure you want to delete this playlist? Displays currently showing it will go blank.')) {
      return;
    }

    try {
      const res = await apiFetch(`/api/playlists/${id}`, { method: 'DELETE' });
      if (res.ok) {
        fetchData();
      } else {
        alert('Failed to delete playlist.');
      }
    } catch (err) {
      console.error(err);
    }
  }

  function toLocalDateTimeInput(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function formatShortDateTime(str) {
    const d = new Date(str);
    if (isNaN(d.getTime())) return str;
    return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function renderTimelineFallbackOptions() {
    const prev = timelineFallbackSelect.value;
    let html = '<option value="">None (Black / Idle screen)</option>';
    assets.forEach(a => {
      const typeLabel = a.type === 'image' ? 'Image' : 'URL';
      html += `<option value="${escapeHtml(a.id)}">[${typeLabel}] ${escapeHtml(a.name)}</option>`;
    });
    timelineFallbackSelect.innerHTML = html;
    if (prev && assets.some(a => a.id === prev)) {
      timelineFallbackSelect.value = prev;
    }
  }

  function buildTimelineVisualHtml(slots) {
    if (!slots || slots.length === 0) {
      return '<span class="timeline-visual-empty">No time slots added yet.</span>';
    }
    const now = Date.now();
    const sorted = [...slots].sort((a, b) => new Date(a.start) - new Date(b.start));
    return sorted.map(slot => {
      const asset = assets.find(a => a.id === slot.assetId);
      const assetName = asset ? asset.name : 'Deleted Asset';
      const startMs = new Date(slot.start).getTime();
      const endMs = new Date(slot.end).getTime();
      let cls = '';
      if (!isNaN(startMs) && !isNaN(endMs)) {
        if (now >= startMs && now < endMs) cls = 'active';
        else if (now >= endMs) cls = 'past';
      }
      return `
        <div class="timeline-block ${cls}" title="${escapeHtml(assetName)}">
          <span class="timeline-block-title">${escapeHtml(assetName)}</span>
          <span class="timeline-block-time">${escapeHtml(formatShortDateTime(slot.start))} → ${escapeHtml(formatShortDateTime(slot.end))}</span>
        </div>
      `;
    }).join('');
  }

  function renderTimelineBuilderVisual() {
    if (!timelineBuilderVisual) return;
    const rows = timelineBuilderSlots.querySelectorAll('.timeline-slot-row');
    const slots = [];
    rows.forEach(row => {
      const assetId = row.querySelector('.timeline-slot-asset').value;
      const start = row.querySelector('.timeline-slot-start').value;
      const end = row.querySelector('.timeline-slot-end').value;
      if (assetId && start && end) slots.push({ assetId, start, end });
    });
    timelineBuilderVisual.innerHTML = buildTimelineVisualHtml(slots);
  }

  function addTimelineBuilderRow(selectedAssetId = '', startVal = '', endVal = '') {
    const row = document.createElement('div');
    row.className = 'playlist-builder-row timeline-slot-row';

    if (!startVal || !endVal) {
      const start = new Date();
      start.setMinutes(0, 0, 0);
      const end = new Date(start.getTime() + 60 * 60 * 1000);
      startVal = startVal || toLocalDateTimeInput(start);
      endVal = endVal || toLocalDateTimeInput(end);
    }

    let optionsHtml = '<option value="" disabled selected>Select Asset</option>';
    assets.forEach(a => {
      const typeLabel = a.type === 'image' ? 'Image' : 'URL';
      optionsHtml += `<option value="${escapeHtml(a.id)}" ${a.id === selectedAssetId ? 'selected' : ''}>[${typeLabel}] ${escapeHtml(a.name)}</option>`;
    });

    row.innerHTML = `
      <select class="timeline-slot-asset" required>${optionsHtml}</select>
      <input type="datetime-local" class="timeline-slot-start" value="${escapeHtml(startVal)}" required title="Start date & time">
      <input type="datetime-local" class="timeline-slot-end" value="${escapeHtml(endVal)}" required title="End date & time">
      <button type="button" class="btn-remove-row" title="Remove slot">&times;</button>
    `;

    row.querySelector('.timeline-slot-asset').addEventListener('change', renderTimelineBuilderVisual);
    row.querySelector('.timeline-slot-start').addEventListener('change', renderTimelineBuilderVisual);
    row.querySelector('.timeline-slot-end').addEventListener('change', renderTimelineBuilderVisual);
    row.querySelector('.btn-remove-row').addEventListener('click', () => {
      row.remove();
      renderTimelineBuilderVisual();
    });

    timelineBuilderSlots.appendChild(row);
    renderTimelineBuilderVisual();
  }

  async function handleSaveTimeline(e) {
    e.preventDefault();
    const name = timelineNameInput.value.trim();
    const editId = timelineEditId.value;
    const fallbackAssetId = timelineFallbackSelect.value;

    if (!name) return;

    const rows = timelineBuilderSlots.querySelectorAll('.timeline-slot-row');
    const slots = [];
    for (const row of rows) {
      const assetId = row.querySelector('.timeline-slot-asset').value;
      const start = row.querySelector('.timeline-slot-start').value;
      const end = row.querySelector('.timeline-slot-end').value;
      if (assetId && start && end) {
        if (new Date(end) <= new Date(start)) {
          alert('Each slot end time must be after its start time.');
          return;
        }
        slots.push({ assetId, start, end });
      }
    }

    if (slots.length === 0) {
      alert('A timeline must have at least one valid time slot.');
      return;
    }

    const payload = { name, fallbackAssetId, slots };
    if (editId) payload.id = editId;

    try {
      const res = await apiFetch('/api/timelines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        cancelTimelineEdit();
        fetchData();
      } else {
        alert('Failed to save timeline.');
      }
    } catch (err) {
      console.error(err);
    }
  }

  function editTimeline(tl) {
    timelineCreatorHeading.textContent = `Editing: ${tl.name}`;
    timelineEditId.value = tl.id;
    timelineNameInput.value = tl.name;
    timelineFallbackSelect.value = tl.fallbackAssetId || '';
    btnTimelineCancelEdit.classList.remove('hidden');

    timelineBuilderSlots.innerHTML = '';
    (tl.slots || []).forEach(slot => {
      addTimelineBuilderRow(slot.assetId, slot.start, slot.end);
    });
    renderTimelineBuilderVisual();
  }

  function cancelTimelineEdit() {
    timelineCreatorHeading.textContent = 'Create New Timeline';
    timelineEditId.value = '';
    timelineNameInput.value = '';
    timelineFallbackSelect.value = '';
    btnTimelineCancelEdit.classList.add('hidden');
    timelineBuilderSlots.innerHTML = '';
    renderTimelineBuilderVisual();
  }

  async function deleteTimeline(id) {
    if (!confirm('Are you sure you want to delete this timeline? Displays currently using it will go blank.')) {
      return;
    }

    try {
      const res = await apiFetch(`/api/timelines/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.ok) {
        fetchData();
      } else {
        alert('Failed to delete timeline.');
      }
    } catch (err) {
      console.error(err);
    }
  }

  function renderTimelines() {
    if (timelines.length === 0) {
      timelinesListContainer.innerHTML = '<div class="loading-placeholder">No timelines configured. Create one above!</div>';
      return;
    }

    timelinesListContainer.innerHTML = '';
    timelines.forEach(tl => {
      const card = document.createElement('div');
      card.className = 'playlist-item-card';

      const fbAsset = tl.fallbackAssetId ? assets.find(a => a.id === tl.fallbackAssetId) : null;
      const fbLabel = fbAsset ? `Fallback: ${escapeHtml(fbAsset.name)}` : 'Fallback: Idle';

      card.innerHTML = `
        <div class="playlist-item-header">
          <div>
            <span class="playlist-item-name">${escapeHtml(tl.name)}</span>
            <div class="playlist-item-meta">${(tl.slots || []).length} scheduled slots · ${fbLabel}</div>
          </div>
        </div>
        <div class="timeline-visual-bar">
          ${buildTimelineVisualHtml(tl.slots)}
        </div>
        <div class="playlist-item-actions">
          <button class="btn btn-primary btn-sm btn-timeline-push">Push</button>
          <button class="btn btn-secondary btn-sm btn-timeline-edit">Edit</button>
          <button class="btn btn-secondary btn-sm btn-delete-icon btn-timeline-delete">🗑️</button>
        </div>
      `;

      card.querySelector('.btn-timeline-push').addEventListener('click', () => {
        openAssignModalForAsset('timeline', tl.id);
      });
      card.querySelector('.btn-timeline-edit').addEventListener('click', () => {
        editTimeline(tl);
      });
      card.querySelector('.btn-timeline-delete').addEventListener('click', () => {
        deleteTimeline(tl.id);
      });

      timelinesListContainer.appendChild(card);
    });
  }

  function handleImageUpload() {
    const file = fileInput.files[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('image', file);
    formData.append('name', file.name);

    progressContainer.classList.remove('hidden');
    progressFileName.textContent = `Uploading: ${file.name}`;
    progressBar.style.width = '0%';
    progressPercent.textContent = '0%';

    let retriedWithToken = false;
    const doUpload = () => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/assets/upload', true);
      if (apiToken) xhr.setRequestHeader('X-API-Token', apiToken);

      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          const percent = Math.round((e.loaded / e.total) * 100);
          progressBar.style.width = `${percent}%`;
          progressPercent.textContent = `${percent}%`;
        }
      };

      xhr.onload = () => {
        if (xhr.status === 401 && !retriedWithToken && promptForApiToken()) {
          retriedWithToken = true;
          doUpload();
          return;
        }
        progressContainer.classList.add('hidden');
        fileInput.value = '';
        if (xhr.status === 200) {
          fetchData();
        } else {
          const response = JSON.parse(xhr.responseText);
          alert(`Upload failed: ${response.error || 'Unknown error'}`);
        }
      };

      xhr.onerror = () => {
        progressContainer.classList.add('hidden');
        fileInput.value = '';
        alert('Upload failed due to connection error.');
      };

      xhr.send(formData);
    };
    doUpload();
  }

  async function handleAddUrl(e) {
    e.preventDefault();
    const name = urlNameInput.value.trim();
    const value = urlValueInput.value.trim();

    if (!name || !value) return;

    try {
      const res = await apiFetch('/api/assets/url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, value })
      });

      if (res.ok) {
        urlNameInput.value = '';
        urlValueInput.value = '';
        fetchData();
      } else {
        const err = await res.json();
        alert(`Failed to add URL: ${err.error}`);
      }
    } catch (err) {
      console.error(err);
    }
  }

  async function deleteAsset(id) {
    if (!confirm('Are you sure you want to delete this asset? Displays currently showing it will go blank.')) {
      return;
    }

    try {
      const res = await apiFetch(`/api/assets/${id}`, { method: 'DELETE' });
      if (res.ok) {
        fetchData();
      } else {
        alert('Failed to delete asset.');
      }
    } catch (err) {
      console.error(err);
    }
  }

  async function assignContentToDisplay(displayId, type, value) {
    try {
      const res = await apiFetch(`/api/displays/${displayId}/assign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, value })
      });

      if (res.ok) {
        closeAssignModal();
        fetchData();
      } else {
        alert('Failed to assign content.');
      }
    } catch (err) {
      console.error(err);
    }
  }

  function openAssignModal(displayId, displayName) {
    selectedDisplayId = displayId;
    modalDisplayName.textContent = displayName;
    
    renderModalAssets();

    assignModal.classList.remove('hidden');
  }

  function closeAssignModal() {
    assignModal.classList.add('hidden');
    selectedDisplayId = null;
  }

  function openAssignModalForAsset(type, value) {
    if (displays.length === 0) {
      alert('Please add a display first before pushing content.');
      return;
    }

    let promptText = 'Select a display to push this content to:\n\n';
    displays.forEach((d, idx) => {
      promptText += `${idx + 1}. ${d.name} (${d.status})\n`;
    });
    
    const choice = prompt(promptText);
    if (choice === null) return;
    
    const choiceIdx = parseInt(choice) - 1;
    if (isNaN(choiceIdx) || choiceIdx < 0 || choiceIdx >= displays.length) {
      alert('Invalid choice.');
      return;
    }

    const selectedDisplay = displays[choiceIdx];
    assignContentToDisplay(selectedDisplay.id, type, value);
  }

  function renderModalAssets() {
    const images = assets.filter(a => a.type === 'image');
    const urls = assets.filter(a => a.type === 'url');

    if (images.length === 0) {
      modalImagesGrid.innerHTML = '<p class="modal-desc">No images available</p>';
    } else {
      modalImagesGrid.innerHTML = '';
      images.forEach(img => {
        const item = document.createElement('div');
        item.className = 'modal-asset-item';
        item.innerHTML = `
          <div class="modal-asset-thumb">
            <img src="${escapeHtml(img.value)}" alt="thumb">
          </div>
          <div class="modal-asset-name">${escapeHtml(img.name)}</div>
        `;
        item.addEventListener('click', () => {
          assignContentToDisplay(selectedDisplayId, 'image', img.value);
        });
        modalImagesGrid.appendChild(item);
      });
    }

    if (urls.length === 0) {
      modalUrlsGrid.innerHTML = '<p class="modal-desc">No external URLs available</p>';
    } else {
      modalUrlsGrid.innerHTML = '';
      urls.forEach(url => {
        const item = document.createElement('div');
        item.className = 'modal-url-item';
        item.innerHTML = `
          <div>
            <div class="modal-url-item-name">${escapeHtml(url.name)}</div>
            <div class="modal-url-item-val">${escapeHtml(url.value)}</div>
          </div>
          <button class="btn btn-primary btn-sm">Select</button>
        `;
        item.addEventListener('click', () => {
          assignContentToDisplay(selectedDisplayId, 'url', url.value);
        });
        modalUrlsGrid.appendChild(item);
      });
    }

    if (playlists.length === 0) {
      modalPlaylistsGrid.innerHTML = '<p class="modal-desc">No playlists available</p>';
    } else {
      modalPlaylistsGrid.innerHTML = '';
      playlists.forEach(pl => {
        const item = document.createElement('div');
        item.className = 'modal-url-item';
        item.innerHTML = `
          <div>
            <div class="modal-url-item-name">${escapeHtml(pl.name)}</div>
            <div class="modal-url-item-val">${pl.items.length} assets grouped</div>
          </div>
          <button class="btn btn-primary btn-sm">Select</button>
        `;
        item.addEventListener('click', () => {
          assignContentToDisplay(selectedDisplayId, 'playlist', pl.id);
        });
        modalPlaylistsGrid.appendChild(item);
      });
    }

    if (timelines.length === 0) {
      modalTimelinesGrid.innerHTML = '<p class="modal-desc">No timelines available</p>';
    } else {
      modalTimelinesGrid.innerHTML = '';
      timelines.forEach(tl => {
        const item = document.createElement('div');
        item.className = 'modal-url-item';
        item.innerHTML = `
          <div>
            <div class="modal-url-item-name">${escapeHtml(tl.name)}</div>
            <div class="modal-url-item-val">${(tl.slots || []).length} scheduled slots</div>
          </div>
          <button class="btn btn-primary btn-sm">Select</button>
        `;
        item.addEventListener('click', () => {
          assignContentToDisplay(selectedDisplayId, 'timeline', tl.id);
        });
        modalTimelinesGrid.appendChild(item);
      });
    }
  }

  function escapeHtml(str) {
    if (!str) return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  init();
})();
