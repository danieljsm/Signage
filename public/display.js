(function() {
  const containerElement = document.querySelector('.container');
  const imgElement = document.getElementById('display-image');
  const iframeElement = document.getElementById('display-iframe');
  const overlay = document.getElementById('status-overlay');
  const statusText = document.getElementById('status-text');

  // Debug Overlay Elements
  const debugOverlay = document.getElementById('debug-overlay');
  const debugId = document.getElementById('debug-id');
  const debugConn = document.getElementById('debug-conn');
  const debugScaling = document.getElementById('debug-scaling');
  const debugContent = document.getElementById('debug-content');

  let socket = null;
  let reconnectTimeout = null;
  let reconnectDelay = 1000;
  const maxReconnectDelay = 30000;

  // Active Playback State
  let playlistItems = [];
  let playlistIndex = -1;
  let playlistTimeout = null;
  let currentPlaylistName = '';
  let timelineSlots = [];
  let timelineFallback = null;
  let timelineName = '';
  let timelineInterval = null;
  let activeTimelineKey = null;
  let activeContentInfo = 'None';

  // Configuration State
  let config = {
    imageMode: 'contain',
    showDebug: false,
    rotation: 0
  };

  // 1. Get Display ID from URL query param
  const urlParams = new URLSearchParams(window.location.search);
  let displayId = urlParams.get('id');

  if (!displayId) {
    displayId = localStorage.getItem('signage_display_id');
    if (!displayId) {
      displayId = 'display-' + Math.random().toString(36).substring(2, 9);
      localStorage.setItem('signage_display_id', displayId);
    }
    const newUrl = new URL(window.location.href);
    newUrl.searchParams.set('id', displayId);
    window.location.href = newUrl.href;
    return;
  }

  document.title = `Signage Display: ${displayId}`;
  debugId.textContent = displayId;

  // 2. WebSocket Connection Setup
  function connect() {
    if (socket) {
      socket.close();
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws/display?id=${encodeURIComponent(displayId)}`;

    showOverlay(`Connecting to server as "${displayId}"...`);
    updateDebugOverlayStatus('Connecting...');

    socket = new WebSocket(wsUrl);

    socket.onopen = () => {
      console.log('WebSocket connection established.');
      hideOverlay();
      reconnectDelay = 1000;
      updateDebugOverlayStatus('Connected');
      
      sendStatusReport('Connected - Sync active');
    };

    socket.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        console.log('Received WebSocket message:', message);

        if (message.command === 'DISPLAY_CONTENT') {
          stopPlaylist();
          stopTimeline();
          handleDisplayContent(message.type, message.value);
        } 
        
        else if (message.command === 'DISPLAY_PLAYLIST') {
          stopTimeline();
          handleDisplayPlaylist(message.playlistName, message.items);
        }

        else if (message.command === 'DISPLAY_TIMELINE') {
          stopPlaylist();
          handleDisplayTimeline(message.timelineName, message.fallback, message.slots);
        } 
        
        else if (message.command === 'UPDATE_CONFIG') {
          handleUpdateConfig(message.config);
        } 
        
        else if (message.command === 'RELOAD') {
          console.log('Remote reload command received. Reloading page...');
          window.location.reload();
        }
      } catch (err) {
        console.error('Error handling WebSocket message:', err);
      }
    };

    socket.onclose = (e) => {
      console.log(`WebSocket closed: Code ${e.code}, Reason: ${e.reason}`);
      updateDebugOverlayStatus('Disconnected');
      scheduleReconnect(`Connection lost. Reconnecting in ${Math.round(reconnectDelay / 1000)}s...`);
    };

    socket.onerror = (err) => {
      console.error('WebSocket error:', err);
    };
  }

  // 3. Reconnect loop
  function scheduleReconnect(message) {
    showOverlay(message);
    
    clearTimeout(reconnectTimeout);
    reconnectTimeout = setTimeout(() => {
      connect();
      reconnectDelay = Math.min(reconnectDelay * 1.5, maxReconnectDelay);
    }, reconnectDelay);
  }

  // 4. Send status updates to server
  function sendStatusReport(statusInfo) {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({
        event: 'status',
        statusInfo: statusInfo
      }));
    }
  }

  // 5. Handle Single Display Content
  function handleDisplayContent(type, value, isPlaylistStep = false) {
    console.log(`Transitioning display to ${type}: ${value}`);

    if (type === 'image') {
      const tempImg = new Image();
      tempImg.onload = () => {
        imgElement.src = value;
        
        imgElement.classList.add('visible');
        imgElement.classList.remove('hidden');
        
        iframeElement.classList.add('hidden');
        iframeElement.classList.remove('visible');
        iframeElement.src = 'about:blank';
        
        hideOverlay();
        
        const fileName = value.split('/').pop();
        activeContentInfo = isPlaylistStep 
          ? `Playlist "${currentPlaylistName}" [Item ${playlistIndex + 1}/${playlistItems.length}]: ${fileName}`
          : `Image: ${fileName}`;
          
        updateDebugOverlayContent();
        
        if (!isPlaylistStep) {
          sendStatusReport(`Displaying Image: ${fileName}`);
        }
      };
      
      tempImg.onerror = () => {
        console.error('Failed to load image:', value);
        showOverlay(`Failed to load image: ${value}`);
        activeContentInfo = `Error loading image: ${value}`;
        updateDebugOverlayContent();
        sendStatusReport(`Error: Failed to load image asset`);
      };

      tempImg.src = value;
    } 
    
    else if (type === 'url') {
      iframeElement.src = value;
      
      iframeElement.classList.add('visible');
      iframeElement.classList.remove('hidden');
      
      imgElement.classList.add('hidden');
      imgElement.classList.remove('visible');
      imgElement.removeAttribute('src');
      
      hideOverlay();
      
      activeContentInfo = isPlaylistStep 
        ? `Playlist "${currentPlaylistName}" [Item ${playlistIndex + 1}/${playlistItems.length}]: ${value}`
        : `URL: ${value}`;
        
      updateDebugOverlayContent();
      
      if (!isPlaylistStep) {
        sendStatusReport(`Displaying URL: ${value}`);
      }
    } 
    
    else {
      imgElement.classList.add('hidden');
      imgElement.classList.remove('visible');
      imgElement.removeAttribute('src');
      
      iframeElement.classList.add('hidden');
      iframeElement.classList.remove('visible');
      iframeElement.src = 'about:blank';
      
      showOverlay('No content assigned to this display.', true);
      
      activeContentInfo = 'None (Idle)';
      updateDebugOverlayContent();
      
      if (!isPlaylistStep) {
        sendStatusReport('Idle - No content assigned');
      }
    }
  }

  // 6. Handle Playlist playback
  function handleDisplayPlaylist(playlistName, items) {
    stopPlaylist();
    
    currentPlaylistName = playlistName;
    playlistItems = items || [];
    
    if (playlistItems.length === 0) {
      handleDisplayContent('none', '');
      return;
    }

    playlistIndex = 0;
    playPlaylistStep();
  }

  function playPlaylistStep() {
    if (playlistItems.length === 0) return;

    const currentItem = playlistItems[playlistIndex];
    console.log(`Playing playlist step ${playlistIndex + 1}/${playlistItems.length}:`, currentItem);

    // Render the item content
    handleDisplayContent(currentItem.type, currentItem.value, true);

    // Report playlist step status to admin
    const fileName = currentItem.type === 'image' ? currentItem.value.split('/').pop() : currentItem.value;
    sendStatusReport(`Playlist "${currentPlaylistName}" - Playing ${playlistIndex + 1}/${playlistItems.length} (${fileName})`);

    // Schedule next item
    const durationMs = (currentItem.duration || 10) * 1000;
    
    playlistTimeout = setTimeout(() => {
      playlistIndex = (playlistIndex + 1) % playlistItems.length;
      playPlaylistStep();
    }, durationMs);
  }

  function stopPlaylist() {
    clearTimeout(playlistTimeout);
    playlistTimeout = null;
    playlistItems = [];
    playlistIndex = -1;
    currentPlaylistName = '';
  }

  // 6b. Handle Timeline Scheduling (1 asset per date+time slot)
  function handleDisplayTimeline(name, fallback, slots) {
    stopTimeline();
    timelineName = name || 'Timeline';
    timelineFallback = fallback || null;
    timelineSlots = (slots || []).slice().sort((a, b) => new Date(a.start) - new Date(b.start));
    activeTimelineKey = null;

    evaluateTimeline();
    timelineInterval = setInterval(evaluateTimeline, 5000);
  }

  function evaluateTimeline() {
    const now = Date.now();
    // Pick the active slot (if overlapping, prefer the most recently started)
    let matchedSlot = null;
    for (const slot of timelineSlots) {
      const startMs = new Date(slot.start).getTime();
      const endMs = new Date(slot.end).getTime();
      if (!isNaN(startMs) && !isNaN(endMs) && now >= startMs && now < endMs) {
        matchedSlot = slot;
      }
    }

    let nextKey = 'none';
    let targetType = 'none';
    let targetValue = '';
    let statusMsg = `Timeline "${timelineName}" - Idle`;

    if (matchedSlot) {
      nextKey = `slot:${matchedSlot.start}:${matchedSlot.end}:${matchedSlot.value}`;
      targetType = matchedSlot.type;
      targetValue = matchedSlot.value;
      const endLabel = new Date(matchedSlot.end).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      statusMsg = `Timeline "${timelineName}" - ${matchedSlot.name || 'Slot'} (until ${endLabel})`;
    } else if (timelineFallback) {
      nextKey = `fallback:${timelineFallback.value}`;
      targetType = timelineFallback.type;
      targetValue = timelineFallback.value;
      statusMsg = `Timeline "${timelineName}" - Fallback (${timelineFallback.name})`;
    } else {
      const nextSlot = timelineSlots.find(s => new Date(s.start).getTime() > now);
      if (nextSlot) {
        const startLabel = new Date(nextSlot.start).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        statusMsg = `Timeline "${timelineName}" - Idle (next: ${startLabel})`;
      }
    }

    if (nextKey !== activeTimelineKey) {
      activeTimelineKey = nextKey;
      handleDisplayContent(targetType, targetValue, true);
      if (targetType === 'none') {
        activeContentInfo = statusMsg;
        updateDebugOverlayContent();
      } else {
        activeContentInfo = statusMsg;
        updateDebugOverlayContent();
      }
      sendStatusReport(statusMsg);
    }
  }

  function stopTimeline() {
    clearInterval(timelineInterval);
    timelineInterval = null;
    timelineSlots = [];
    timelineFallback = null;
    timelineName = '';
    activeTimelineKey = null;
  }

  // 7. Handle Remote Configuration
  function handleUpdateConfig(newConfig) {
    if (!newConfig) return;
    config = { ...config, ...newConfig };

    // Apply Image scaling setting
    imgElement.style.objectFit = config.imageMode;

    // Apply Screen rotation setting
    containerElement.classList.remove('rotate-90', 'rotate-180', 'rotate-270');
    const rot = parseInt(config.rotation, 10) || 0;
    if (rot === 90 || rot === 180 || rot === 270) {
      containerElement.classList.add(`rotate-${rot}`);
    }

    // Apply Debug overlay toggle setting
    if (config.showDebug) {
      debugOverlay.classList.remove('hidden');
    } else {
      debugOverlay.classList.add('hidden');
    }

    // Refresh debug overlay display
    updateDebugOverlayScaling();
  }

  // 8. Debug Overlay Helper Functions
  function updateDebugOverlayStatus(status) {
    debugConn.textContent = status;
    if (status === 'Connected') {
      debugConn.style.color = '#10b981'; // Green
    } else if (status === 'Connecting...') {
      debugConn.style.color = '#f59e0b'; // Amber
    } else {
      debugConn.style.color = '#ef4444'; // Red
    }
  }

  function updateDebugOverlayScaling() {
    debugScaling.textContent = config.imageMode.toUpperCase();
  }

  function updateDebugOverlayContent() {
    debugContent.textContent = activeContentInfo;
  }

  // 9. UI Helper Functions
  function showOverlay(message, hideSpinner = false) {
    overlay.classList.remove('hidden');
    statusText.textContent = message;
    
    const spinner = overlay.querySelector('.spinner');
    if (hideSpinner) {
      spinner.style.display = 'none';
    } else {
      spinner.style.display = 'block';
    }
  }

  function hideOverlay() {
    overlay.classList.add('hidden');
  }

  // Initial connection
  connect();
})();
