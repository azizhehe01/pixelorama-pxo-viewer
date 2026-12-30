(() => {
  const vscode = acquireVsCodeApi();

  // DOM references
  const fileNameEl = document.getElementById('file-name');
  const versionBadgeEl = document.getElementById('version-badge');
  const zoomLabelEl = document.getElementById('zoom-label');
  const btnZoomOut = document.getElementById('btn-zoom-out');
  const btnZoomIn = document.getElementById('btn-zoom-in');
  const btnZoomFit = document.getElementById('btn-zoom-fit');
  const btnZoomReset = document.getElementById('btn-zoom-reset');
  const btnBgRunner = document.getElementById('btn-bg-runner');
  const bgRunnerLabel = document.getElementById('bg-runner-label');
  const btnGrid = document.getElementById('btn-grid');
  const btnChecker = document.getElementById('btn-checker');
  const btnReload = document.getElementById('btn-reload');
  const btnSidebar = document.getElementById('btn-sidebar');

  const viewportEl = document.getElementById('viewport');
  const canvas = document.getElementById('canvas');
  const ctx = canvas.getContext('2d');

  const stateLoading = document.getElementById('state-loading');
  const stateError = document.getElementById('state-error');
  const errorMessageEl = document.getElementById('error-message');
  const btnErrorRetry = document.getElementById('btn-error-retry');
  const stateEmpty = document.getElementById('state-empty');
  const warningBanner = document.getElementById('warning-banner');

  const sidebarEl = document.getElementById('sidebar');
  const layersListEl = document.getElementById('layers-list');
  const btnLayersAll = document.getElementById('btn-layers-all');
  const btnLayersNone = document.getElementById('btn-layers-none');
  const tagsListEl = document.getElementById('tags-list');
  const btnTagClear = document.getElementById('btn-tag-clear');
  const canvasInfoEl = document.getElementById('canvas-info');

  const btnPrev = document.getElementById('btn-prev');
  const btnPlay = document.getElementById('btn-play');
  const btnNext = document.getElementById('btn-next');
  const tagTrackEl = document.getElementById('tag-track');
  const frameScrubber = document.getElementById('frame-scrubber');
  const frameCounterEl = document.getElementById('frame-counter');
  const fpsInput = document.getElementById('fps-input');
  const cursorInfoEl = document.getElementById('cursor-info');

  // Offscreen compositing buffers
  const compositeCanvas = document.createElement('canvas');
  const compositeCtx = compositeCanvas.getContext('2d');

  // Viewer state
  let doc = null;
  let decodedFrames = []; // Array<Array<{ layerIndex, opacity, zIndex, canvas }>>
  let layerVisibility = []; // boolean[]
  let currentFrame = 0; // 0-indexed
  let activeTagIndex = -1; // -1 means play all frames
  let isPlaying = false;
  let playTimer = null;
  let fps = 6;

  let showGrid = true;
  let showChecker = true;
  let showSidebar = true;

  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let isPanning = false;
  let panStartX = 0;
  let panStartY = 0;
  let panOriginX = 0;
  let panOriginY = 0;
  let resizeObserver = null;

  let checkerPattern = null;

  const MIN_ZOOM = 0.125;
  const MAX_ZOOM = 64;

  function setViewState(mode) {
    stateLoading.hidden = mode !== 'loading';
    stateError.hidden = mode !== 'error';
    stateEmpty.hidden = mode !== 'empty';
  }

  function decodeBase64ToUint8Clamped(base64) {
    const binary = atob(base64);
    const len = binary.length;
    const bytes = new Uint8ClampedArray(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatZoom(z) {
    const pct = z * 100;
    return pct >= 100 ? `${Math.round(pct)}%` : `${pct.toFixed(1)}%`;
  }

  function isLightTheme() {
    return document.body.classList.contains('vscode-light') ||
      document.body.classList.contains('vscode-high-contrast-light');
  }

  function createCheckerPattern() {
    const tile = document.createElement('canvas');
    tile.width = 16;
    tile.height = 16;
    const tctx = tile.getContext('2d');
    const light = isLightTheme();
    const c1 = light ? '#f0f0f0' : '#2f3138';
    const c2 = light ? '#d6d6d6' : '#22242a';
    tctx.fillStyle = c1;
    tctx.fillRect(0, 0, 16, 16);
    tctx.fillStyle = c2;
    tctx.fillRect(0, 0, 8, 8);
    tctx.fillRect(8, 8, 8, 8);
    return ctx.createPattern(tile, 'repeat');
  }

  function isLayerEffectivelyVisible(layerIndex) {
    if (!doc || !doc.layers[layerIndex]) return false;
    let idx = layerIndex;
    const visited = new Set();
    while (idx >= 0 && idx < doc.layers.length && !visited.has(idx)) {
      visited.add(idx);
      if (!layerVisibility[idx]) return false;
      idx = doc.layers[idx].parent;
    }
    return true;
  }

  function getLayerDepth(layerIndex) {
    if (!doc) return 0;
    let depth = 0;
    let idx = doc.layers[layerIndex]?.parent ?? -1;
    const visited = new Set();
    while (idx >= 0 && idx < doc.layers.length && !visited.has(idx)) {
      visited.add(idx);
      depth++;
      idx = doc.layers[idx].parent;
    }
    return depth;
  }

  function getEffectiveLayerOpacity(layerIndex) {
    if (!doc) return 1;
    let opacity = 1;
    let idx = layerIndex;
    const visited = new Set();
    while (idx >= 0 && idx < doc.layers.length && !visited.has(idx)) {
      visited.add(idx);
      opacity *= doc.layers[idx].opacity;
      idx = doc.layers[idx].parent;
    }
    return opacity;
  }

  function buildDecodedFrames(parsedDoc) {
    const frames = [];
    for (const frame of parsedDoc.frames) {
      const cels = [];
      for (const cel of frame.cels) {
        const off = document.createElement('canvas');
        off.width = parsedDoc.width;
        off.height = parsedDoc.height;
        const octx = off.getContext('2d');
        const rgba = decodeBase64ToUint8Clamped(cel.rgbaBase64);
        const imageData = new ImageData(rgba, parsedDoc.width, parsedDoc.height);
        octx.putImageData(imageData, 0, 0);
        cels.push({
          layerIndex: cel.layerIndex,
          opacity: cel.opacity,
          zIndex: cel.zIndex,
          canvas: off,
        });
      }
      frames.push(cels);
    }
    return frames;
  }

  function compositeFrameTo(targetCtx, frameIndex) {
    if (!doc) return;
    targetCtx.clearRect(0, 0, doc.width, doc.height);
    const frameCels = decodedFrames[frameIndex] || [];
    for (const cel of frameCels) {
      if (!isLayerEffectivelyVisible(cel.layerIndex)) continue;
      const layer = doc.layers[cel.layerIndex];
      const alpha = cel.opacity * getEffectiveLayerOpacity(cel.layerIndex);
      if (alpha <= 0) continue;
      targetCtx.save();
      targetCtx.globalAlpha = alpha;
      targetCtx.globalCompositeOperation = layer.blendMode || 'source-over';
      targetCtx.drawImage(cel.canvas, 0, 0);
      targetCtx.restore();
    }
  }

  function compositeCurrentFrame() {
    compositeFrameTo(compositeCtx, currentFrame);
  }

  const thumbTempCanvas = document.createElement('canvas');
  const thumbTempCtx = thumbTempCanvas.getContext('2d');

  function drawFrameThumbnail(thumbCanvas, frameIndex) {
    if (!doc) return;
    const size = 36;
    if (thumbTempCanvas.width !== doc.width || thumbTempCanvas.height !== doc.height) {
      thumbTempCanvas.width = doc.width;
      thumbTempCanvas.height = doc.height;
    }
    compositeFrameTo(thumbTempCtx, frameIndex);

    const tctx = thumbCanvas.getContext('2d');
    tctx.clearRect(0, 0, size, size);
    tctx.imageSmoothingEnabled = false;

    const scale = Math.min(size / doc.width, size / doc.height);
    const drawW = Math.max(1, Math.round(doc.width * scale));
    const drawH = Math.max(1, Math.round(doc.height * scale));
    const dx = Math.floor((size - drawW) / 2);
    const dy = Math.floor((size - drawH) / 2);
    tctx.drawImage(thumbTempCanvas, 0, 0, doc.width, doc.height, dx, dy, drawW, drawH);
  }

  function updateTagFrameHighlight() {
    const boxes = tagsListEl.querySelectorAll('.tag-frame-box');
    boxes.forEach((box) => {
      const idx = parseInt(box.getAttribute('data-frame-index') || '-1', 10);
      const isCurrent = idx === currentFrame;
      box.classList.toggle('is-current', isCurrent);
      if (isCurrent) {
        box.setAttribute('aria-current', 'true');
      } else {
        box.removeAttribute('aria-current');
      }
    });
  }

  function syncCanvasSize() {
    const rect = viewportEl.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }
    return { width, height, dpr };
  }

  function render() {
    const { width, height, dpr } = syncCanvasSize();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (!doc) return;

    const drawW = doc.width * zoom;
    const drawH = doc.height * zoom;
    const originX = Math.round(panX);
    const originY = Math.round(panY);

    // Checkerboard behind the sprite canvas
    if (showChecker) {
      if (!checkerPattern) {
        checkerPattern = createCheckerPattern();
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(originX, originY, drawW, drawH);
      ctx.clip();
      ctx.fillStyle = checkerPattern;
      ctx.fillRect(originX, originY, drawW, drawH);
      ctx.restore();
    } else {
      ctx.fillStyle = isLightTheme() ? '#ffffff' : '#14151a';
      ctx.fillRect(originX, originY, drawW, drawH);
    }

    // Crisp nearest-neighbor draw
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(compositeCanvas, originX, originY, drawW, drawH);
    ctx.restore();

    // Pixel grid overlay when zoomed in enough
    if (showGrid && zoom >= 4) {
      ctx.save();
      ctx.strokeStyle = isLightTheme()
        ? 'rgba(0, 0, 0, 0.16)'
        : 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = 1;
      ctx.beginPath();

      for (let x = 1; x < doc.width; x++) {
        const px = Math.floor(originX + x * zoom) + 0.5;
        if (px < 0 || px > width) continue;
        ctx.moveTo(px, Math.max(0, originY));
        ctx.lineTo(px, Math.min(height, originY + drawH));
      }
      for (let y = 1; y < doc.height; y++) {
        const py = Math.floor(originY + y * zoom) + 0.5;
        if (py < 0 || py > height) continue;
        ctx.moveTo(Math.max(0, originX), py);
        ctx.lineTo(Math.min(width, originX + drawW), py);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Outer frame border
    ctx.save();
    ctx.strokeStyle = isLightTheme()
      ? 'rgba(0, 0, 0, 0.35)'
      : 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(originX - 0.5, originY - 0.5, Math.round(drawW) + 1, Math.round(drawH) + 1);
    ctx.restore();

    zoomLabelEl.textContent = formatZoom(zoom);
  }

  function fitToViewport() {
    if (!doc) return;
    const rect = viewportEl.getBoundingClientRect();
    const pad = 40;
    const availW = Math.max(32, rect.width - pad);
    const availH = Math.max(32, rect.height - pad);
    const rawZoom = Math.min(availW / doc.width, availH / doc.height);
    // Prefer crisp integer zoom when >= 1
    zoom = rawZoom >= 1 ? Math.min(MAX_ZOOM, Math.floor(rawZoom)) : Math.max(MIN_ZOOM, rawZoom);
    centerCanvas();
    render();
  }

  function resetZoom() {
    if (!doc) return;
    zoom = 1;
    centerCanvas();
    render();
  }

  function centerCanvas() {
    if (!doc) return;
    const rect = viewportEl.getBoundingClientRect();
    panX = (rect.width - doc.width * zoom) / 2;
    panY = (rect.height - doc.height * zoom) / 2;
  }

  function setZoomAt(newZoom, anchorX, anchorY) {
    if (!doc) return;
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, newZoom));
    const worldX = (anchorX - panX) / zoom;
    const worldY = (anchorY - panY) / zoom;
    zoom = clamped;
    panX = anchorX - worldX * zoom;
    panY = anchorY - worldY * zoom;
    render();
  }

  function stepZoom(direction) {
    const rect = viewportEl.getBoundingClientRect();
    const factor = direction > 0 ? 1.5 : 1 / 1.5;
    let next = zoom * factor;
    if (next >= 1 && next <= 16) {
      next = direction > 0 ? Math.max(Math.floor(zoom) + 1, Math.round(next)) : Math.max(1, Math.floor(next));
    }
    setZoomAt(next, rect.width / 2, rect.height / 2);
  }

  function getActiveRange() {
    if (!doc) return { start: 0, end: 0 };
    if (activeTagIndex >= 0 && doc.tags[activeTagIndex]) {
      const tag = doc.tags[activeTagIndex];
      return {
        start: Math.max(0, tag.from - 1),
        end: Math.min(doc.frames.length - 1, tag.to - 1),
      };
    }
    return { start: 0, end: Math.max(0, doc.frames.length - 1) };
  }

  function updateFrameUI() {
    if (!doc) return;
    frameScrubber.value = String(currentFrame + 1);
    frameCounterEl.textContent = `${currentFrame + 1} / ${doc.frames.length}`;
    updateTagFrameHighlight();
    renderCanvasInfo();
  }

  function goToFrame(frameIdx) {
    if (!doc || doc.frames.length === 0) return;
    currentFrame = ((frameIdx % doc.frames.length) + doc.frames.length) % doc.frames.length;
    compositeCurrentFrame();
    render();
    updateFrameUI();
  }

  function scheduleNextFrame() {
    if (!isPlaying || !doc || doc.frames.length <= 1) return;
    const durationMult = doc.frames[currentFrame]?.duration ?? 1;
    const delayMs = Math.max(16, Math.round((1000 / Math.max(0.5, fps)) * durationMult));
    playTimer = setTimeout(() => {
      if (!isPlaying || !doc) return;
      const { start, end } = getActiveRange();
      const next = currentFrame >= end || currentFrame < start ? start : currentFrame + 1;
      goToFrame(next);
      scheduleNextFrame();
    }, delayMs);
  }

  function stopPlayback() {
    isPlaying = false;
    if (playTimer !== null) {
      clearTimeout(playTimer);
      playTimer = null;
    }
    btnPlay.textContent = 'Play';
    btnPlay.setAttribute('aria-pressed', 'false');
    btnPlay.setAttribute('aria-label', 'Play animation');
  }

  function startPlayback() {
    if (!doc || doc.frames.length <= 1) return;
    const { start, end } = getActiveRange();
    if (currentFrame < start || currentFrame > end) {
      goToFrame(start);
    }
    isPlaying = true;
    btnPlay.textContent = 'Pause';
    btnPlay.setAttribute('aria-pressed', 'true');
    btnPlay.setAttribute('aria-label', 'Pause animation');
    scheduleNextFrame();
  }

  function togglePlayback() {
    if (isPlaying) {
      stopPlayback();
    } else {
      startPlayback();
    }
  }

  function renderLayers() {
    layersListEl.textContent = '';
    if (!doc || doc.layers.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty-hint';
      li.textContent = 'No layers found.';
      layersListEl.appendChild(li);
      return;
    }

    // Display top layer first (Pixelorama stack order)
    for (let i = doc.layers.length - 1; i >= 0; i--) {
      const layer = doc.layers[i];
      const depth = getLayerDepth(i);
      const effectiveVisible = isLayerEffectivelyVisible(i);

      const li = document.createElement('li');
      li.className = 'layer-item';
      if (!effectiveVisible) li.classList.add('is-hidden');
      if (layer.isGroup) li.classList.add('is-group');
      li.style.paddingLeft = `${6 + depth * 14}px`;

      const visBtn = document.createElement('button');
      visBtn.type = 'button';
      visBtn.className = 'layer-vis-btn';
      const selfVisible = layerVisibility[i];
      visBtn.setAttribute('aria-pressed', String(selfVisible));
      visBtn.setAttribute('aria-label', `${selfVisible ? 'Hide' : 'Show'} layer ${layer.name}`);
      visBtn.textContent = selfVisible ? '●' : '○';
      visBtn.addEventListener('click', () => {
        layerVisibility[i] = !layerVisibility[i];
        renderLayers();
        compositeCurrentFrame();
        render();
        if (activeTagIndex >= 0) {
          renderTags();
        }
      });

      const nameEl = document.createElement('span');
      nameEl.className = 'layer-name';
      nameEl.textContent = layer.isGroup ? `[Group] ${layer.name}` : layer.name;
      nameEl.title = layer.name;

      const metaEl = document.createElement('span');
      metaEl.className = 'layer-meta';
      metaEl.textContent = `${Math.round(layer.opacity * 100)}%`;

      li.appendChild(visBtn);
      li.appendChild(nameEl);
      li.appendChild(metaEl);
      layersListEl.appendChild(li);
    }
  }

  function renderTags() {
    tagsListEl.textContent = '';
    tagTrackEl.textContent = '';

    if (!doc || doc.tags.length === 0) {
      btnTagClear.hidden = true;
      const p = document.createElement('p');
      p.className = 'empty-hint';
      p.textContent = 'No animation tags.';
      tagsListEl.appendChild(p);
      return;
    }

    btnTagClear.hidden = activeTagIndex < 0;
    const total = doc.frames.length;

    doc.tags.forEach((tag, idx) => {
      const isActive = activeTagIndex === idx;

      // Tag container card
      const card = document.createElement('div');
      card.className = 'tag-card';
      if (isActive) card.classList.add('is-active');

      // Tag header button
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tag-btn';
      btn.style.borderTopColor = tag.color;
      btn.setAttribute('aria-pressed', String(isActive));
      btn.setAttribute('aria-expanded', String(isActive));
      btn.title = `${tag.name} (frames ${tag.from}–${tag.to}, #${tag.rawColor})`;

      const swatch = document.createElement('span');
      swatch.className = 'tag-swatch';
      swatch.style.backgroundColor = tag.color;

      const name = document.createElement('span');
      name.className = 'tag-name';
      name.textContent = tag.name;

      const range = document.createElement('span');
      range.className = 'tag-range';
      range.textContent = tag.from === tag.to ? `${tag.from}` : `${tag.from}–${tag.to}`;

      btn.appendChild(swatch);
      btn.appendChild(name);
      btn.appendChild(range);

      btn.addEventListener('click', () => {
        if (activeTagIndex === idx) {
          activeTagIndex = -1;
        } else {
          activeTagIndex = idx;
          goToFrame(tag.from - 1);
        }
        renderTags();
        renderCanvasInfo();
      });

      card.appendChild(btn);

      // Expandable per-frame thumbnail grid (Pixelorama-style) when tag is selected
      if (isActive) {
        const framesGrid = document.createElement('div');
        framesGrid.className = 'tag-frames';
        framesGrid.setAttribute('role', 'group');
        framesGrid.setAttribute('aria-label', `Frames for tag ${tag.name}`);

        for (let frameNum = tag.from; frameNum <= tag.to; frameNum++) {
          const frameIdx = frameNum - 1;
          const box = document.createElement('button');
          box.type = 'button';
          box.className = 'tag-frame-box';
          box.setAttribute('data-frame-index', String(frameIdx));
          box.setAttribute('aria-label', `Frame ${frameNum}`);
          if (frameIdx === currentFrame) {
            box.classList.add('is-current');
            box.setAttribute('aria-current', 'true');
          }

          const thumbWrap = document.createElement('div');
          thumbWrap.className = 'tag-frame-thumb-wrap';

          const thumbCanvas = document.createElement('canvas');
          thumbCanvas.className = 'tag-frame-canvas';
          thumbCanvas.width = 36;
          thumbCanvas.height = 36;
          drawFrameThumbnail(thumbCanvas, frameIdx);

          thumbWrap.appendChild(thumbCanvas);

          const numLabel = document.createElement('span');
          numLabel.className = 'tag-frame-num';
          numLabel.textContent = String(frameNum);

          box.appendChild(thumbWrap);
          box.appendChild(numLabel);

          box.addEventListener('click', () => {
            stopPlayback();
            goToFrame(frameIdx);
          });

          framesGrid.appendChild(box);
        }

        card.appendChild(framesGrid);
      }

      tagsListEl.appendChild(card);

      // Timeline track segment
      const seg = document.createElement('div');
      seg.className = 'tag-segment';
      const leftPct = ((tag.from - 1) / total) * 100;
      const widthPct = ((tag.to - tag.from + 1) / total) * 100;
      seg.style.left = `${leftPct}%`;
      seg.style.width = `${widthPct}%`;
      seg.style.backgroundColor = tag.color;
      tagTrackEl.appendChild(seg);
    });
  }

  function renderCanvasInfo() {
    canvasInfoEl.textContent = '';
    if (!doc) return;

    const frame = doc.frames[currentFrame];
    const frameMs = frame
      ? Math.round((1000 / Math.max(0.5, fps)) * frame.duration)
      : 0;
    const activeTag = activeTagIndex >= 0 ? doc.tags[activeTagIndex] : null;

    const rows = [
      ['Dimensions', `${doc.width} × ${doc.height} px`],
      ['Pixels', (doc.width * doc.height).toLocaleString()],
      ['Frames', String(doc.frames.length)],
      ['Layers', String(doc.layers.length)],
      ['Populated cels', String(doc.nonEmptyCelCount)],
      ['Base FPS', String(doc.fps)],
      ['Frame duration', `${frame?.duration ?? 1}× (${frameMs} ms)`],
      ['Format', doc.formatLabel || `PXO v${doc.pxoVersion || 'unknown'}`],
      ['File size', formatBytes(doc.fileSizeBytes)],
      ['Active tag', activeTag ? activeTag.name : 'All frames'],
    ];

    for (const [label, value] of rows) {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = value;
      dd.title = value;
      canvasInfoEl.appendChild(dt);
      canvasInfoEl.appendChild(dd);
    }
  }

  function loadDocument(fileName, parsedDoc) {
    stopPlayback();
    doc = parsedDoc;
    fileNameEl.textContent = fileName;
    fileNameEl.title = fileName;

    versionBadgeEl.hidden = false;
    versionBadgeEl.textContent = parsedDoc.formatLabel || `v${parsedDoc.pxoVersion || '?'}`;

    compositeCanvas.width = parsedDoc.width;
    compositeCanvas.height = parsedDoc.height;

    decodedFrames = buildDecodedFrames(parsedDoc);
    layerVisibility = parsedDoc.layers.map((l) => l.visible);
    fps = parsedDoc.fps || 6;
    fpsInput.value = String(fps);

    currentFrame = 0;
    activeTagIndex = -1;

    frameScrubber.min = '1';
    frameScrubber.max = String(Math.max(1, parsedDoc.frames.length));
    frameScrubber.disabled = parsedDoc.frames.length <= 1;
    btnPrev.disabled = parsedDoc.frames.length <= 1;
    btnNext.disabled = parsedDoc.frames.length <= 1;
    btnPlay.disabled = parsedDoc.frames.length <= 1;

    if (parsedDoc.warnings && parsedDoc.warnings.length > 0) {
      warningBanner.textContent = parsedDoc.warnings.join(' ');
      warningBanner.hidden = false;
    } else {
      warningBanner.hidden = true;
    }

    if (parsedDoc.nonEmptyCelCount === 0 && parsedDoc.layers.length === 0) {
      setViewState('empty');
    } else {
      setViewState('ready');
    }

    renderLayers();
    renderTags();
    compositeCurrentFrame();
    updateFrameUI();
    fitToViewport();
  }

  function updateCursorInfo(event) {
    if (!doc) {
      cursorInfoEl.textContent = '';
      return;
    }
    const rect = viewportEl.getBoundingClientRect();
    const x = Math.floor((event.clientX - rect.left - panX) / zoom);
    const y = Math.floor((event.clientY - rect.top - panY) / zoom);
    if (x < 0 || y < 0 || x >= doc.width || y >= doc.height) {
      cursorInfoEl.textContent = '';
      return;
    }
    const pixel = compositeCtx.getImageData(x, y, 1, 1).data;
    const toHex = (n) => n.toString(16).padStart(2, '0').toUpperCase();
    const hex = pixel[3] === 0
      ? 'transparent'
      : `#${toHex(pixel[0])}${toHex(pixel[1])}${toHex(pixel[2])}${pixel[3] < 255 ? toHex(pixel[3]) : ''}`;
    cursorInfoEl.textContent = `${x}, ${y}  ${hex}`;
  }

  // Event bindings
  btnZoomOut.addEventListener('click', () => stepZoom(-1));
  btnZoomIn.addEventListener('click', () => stepZoom(1));
  btnZoomFit.addEventListener('click', fitToViewport);
  btnZoomReset.addEventListener('click', resetZoom);

  if (btnBgRunner) {
    btnBgRunner.addEventListener('click', () => vscode.postMessage({ type: 'toggleBackground' }));
  }

  btnGrid.addEventListener('click', () => {
    showGrid = !showGrid;
    btnGrid.setAttribute('aria-pressed', String(showGrid));
    render();
  });

  btnChecker.addEventListener('click', () => {
    showChecker = !showChecker;
    btnChecker.setAttribute('aria-pressed', String(showChecker));
    render();
  });

  btnReload.addEventListener('click', () => vscode.postMessage({ type: 'reload' }));
  btnErrorRetry.addEventListener('click', () => vscode.postMessage({ type: 'reload' }));

  btnSidebar.addEventListener('click', () => {
    showSidebar = !showSidebar;
    sidebarEl.hidden = !showSidebar;
    btnSidebar.setAttribute('aria-pressed', String(showSidebar));
    render();
  });

  btnLayersAll.addEventListener('click', () => {
    if (!doc) return;
    layerVisibility = layerVisibility.map(() => true);
    renderLayers();
    compositeCurrentFrame();
    render();
    if (activeTagIndex >= 0) renderTags();
  });

  btnLayersNone.addEventListener('click', () => {
    if (!doc) return;
    layerVisibility = layerVisibility.map(() => false);
    renderLayers();
    compositeCurrentFrame();
    render();
    if (activeTagIndex >= 0) renderTags();
  });

  btnTagClear.addEventListener('click', () => {
    activeTagIndex = -1;
    renderTags();
    renderCanvasInfo();
  });

  btnPrev.addEventListener('click', () => {
    stopPlayback();
    goToFrame(currentFrame - 1);
  });

  btnNext.addEventListener('click', () => {
    stopPlayback();
    goToFrame(currentFrame + 1);
  });

  btnPlay.addEventListener('click', togglePlayback);

  frameScrubber.addEventListener('input', () => {
    stopPlayback();
    const target = Math.max(0, parseInt(frameScrubber.value, 10) - 1);
    goToFrame(target);
  });

  fpsInput.addEventListener('change', () => {
    const val = parseFloat(fpsInput.value);
    if (Number.isFinite(val) && val > 0) {
      fps = Math.max(0.5, Math.min(120, val));
      fpsInput.value = String(fps);
      renderCanvasInfo();
    } else if (doc) {
      fpsInput.value = String(fps);
    }
  });

  // Wheel zoom centered at pointer
  viewportEl.addEventListener(
    'wheel',
    (event) => {
      if (!doc) return;
      event.preventDefault();
      const rect = viewportEl.getBoundingClientRect();
      const anchorX = event.clientX - rect.left;
      const anchorY = event.clientY - rect.top;
      const factor = event.deltaY < 0 ? 1.2 : 1 / 1.2;
      setZoomAt(zoom * factor, anchorX, anchorY);
    },
    { passive: false }
  );

  // Panning
  viewportEl.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 && event.button !== 1) return;
    isPanning = true;
    panStartX = event.clientX;
    panStartY = event.clientY;
    panOriginX = panX;
    panOriginY = panY;
    viewportEl.classList.add('is-panning');
    viewportEl.setPointerCapture(event.pointerId);
  });

  viewportEl.addEventListener('pointermove', (event) => {
    if (isPanning) {
      panX = panOriginX + (event.clientX - panStartX);
      panY = panOriginY + (event.clientY - panStartY);
      render();
    }
    updateCursorInfo(event);
  });

  const endPan = () => {
    isPanning = false;
    viewportEl.classList.remove('is-panning');
  };
  viewportEl.addEventListener('pointerup', endPan);
  viewportEl.addEventListener('pointercancel', endPan);
  viewportEl.addEventListener('pointerleave', () => {
    cursorInfoEl.textContent = '';
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (event) => {
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    switch (event.key) {
      case ' ':
        event.preventDefault();
        togglePlayback();
        break;
      case 'ArrowLeft':
        event.preventDefault();
        stopPlayback();
        goToFrame(currentFrame - 1);
        break;
      case 'ArrowRight':
        event.preventDefault();
        stopPlayback();
        goToFrame(currentFrame + 1);
        break;
      case '+':
      case '=':
        stepZoom(1);
        break;
      case '-':
        stepZoom(-1);
        break;
      case '0':
        fitToViewport();
        break;
      case '1':
        resetZoom();
        break;
      case 'g':
      case 'G':
        btnGrid.click();
        break;
      case 'c':
      case 'C':
        btnChecker.click();
        break;
      case 'i':
      case 'I':
        btnSidebar.click();
        break;
      case 'r':
      case 'R':
        vscode.postMessage({ type: 'reload' });
        break;
    }
  });

  // Resize & theme observer
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => render());
    resizeObserver.observe(viewportEl);
  }
  window.addEventListener('resize', () => render());

  const themeObserver = new MutationObserver(() => {
    checkerPattern = null;
    render();
  });
  themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  // Extension host messages
  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'loading') {
      setViewState('loading');
      warningBanner.hidden = true;
    } else if (msg.type === 'documentLoaded') {
      loadDocument(msg.fileName, msg.document);
    } else if (msg.type === 'error') {
      stopPlayback();
      errorMessageEl.textContent = msg.message || 'Failed to read .pxo file.';
      setViewState('error');
    } else if (msg.type === 'bridgeStatus' && btnBgRunner && bgRunnerLabel) {
      btnBgRunner.setAttribute('data-status', msg.status || 'stopped');
      if (msg.status === 'running') {
        bgRunnerLabel.textContent = msg.managed ? 'BG On' : 'Bridge On';
        btnBgRunner.title = msg.managed
          ? 'Pixelorama headless is running (click to stop)'
          : 'Pixelorama MCP bridge is running externally (click for options)';
      } else if (msg.status === 'starting') {
        bgRunnerLabel.textContent = 'Starting...';
        btnBgRunner.title = 'Starting Pixelorama in background...';
      } else {
        bgRunnerLabel.textContent = 'Run BG';
        btnBgRunner.title = 'Start Pixelorama headless in background for MCP';
      }
    }
  });

  // Signal ready
  vscode.postMessage({ type: 'ready' });
})();
