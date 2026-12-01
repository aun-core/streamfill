// StreamFill video tools. Injected into every page by main.rs.
// Provides instant top bar buttons: Home, Full screen, Zoom to Fill, Elastic Stretch,
// Ambient Light, Crop aspect ratios, Reset, and Picture settings.
(() => {
  'use strict';
  if (window.top !== window) return;
  if (['tauri.localhost', '127.0.0.1', 'localhost'].includes(location.hostname) || window.__streamfill) return;
  window.__streamfill = true;

  // Shortcuts: hold Alt. F11 toggles full screen.
  const KEYS = {
    fill: 'KeyZ',        // Off <-> Fill
    elastic: 'KeyE',     // Off <-> Elastic Stretch
    crop: 'KeyX',        // cycle crop ratios
    ambience: 'KeyA',    // Off <-> Ambient Light
    reset: 'KeyR',       // reset all
    home: 'KeyH',        // back to home screen
    zoomIn: 'BracketRight',
    zoomOut: 'BracketLeft',
    left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown',
  };
  const CMD = 'https://streamfill.invalid/';
  const CROP_MODES = [
    { name: 'Crop: Off', r: 0 },
    { name: 'Crop: 16:9', r: 16 / 9 },
    { name: 'Crop: 18:9', r: 18 / 9 },
    { name: 'Crop: 21:9', r: 21 / 9 },
    { name: 'Crop: 32:9', r: 32 / 9 },
    { name: 'Crop: 4:3',  r: 4 / 3 },
  ];

  const STORE = '__streamfill_v2';
  const DEFAULTS = {
    zoomFill: false,
    elastic: false,
    edgeZone: 200,
    cropIdx: 0,
    fine: 1.0,
    panX: 0,
    panY: 0,
    bright: 1.0,
    contrast: 1.0,
    sat: 1.0,
    ambience: false,
    ambIntensity: 1.2,
    ambBlur: 0,
    ambEdge: 2,
    ambSpread: 17,
    ambFadeStart: 15,
    ambFadeCurve: 35,
    ambSat: 1.5,
    ambRes: 100,
    ambFps: 60,
    ambTop: true,
    ambRight: true,
    ambBottom: true,
    ambLeft: true,
    ambTextShadow: 30,
    speed: 1.0,
    volBoost: 1.0,
  };

  let st = { ...DEFAULTS };
  try {
    const saved = localStorage.getItem(STORE);
    if (saved) st = { ...DEFAULTS, ...JSON.parse(saved) };
  } catch (_) {}

  const save = () => {
    try { localStorage.setItem(STORE, JSON.stringify(st)); } catch (_) {}
  };
  const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

  // ---------------------------------------------------------------- Video target
  function findVideo() {
    let best = null, area = 0;
    for (const v of document.querySelectorAll('video')) {
      const a = v.offsetWidth * v.offsetHeight;
      if (v.videoWidth > 0 && a > area) { area = a; best = v; }
    }
    return best;
  }

  const filtersOn = () => st.bright !== 1 || st.contrast !== 1 || st.sat !== 1;
  const isTransformActive = () => st.zoomFill || st.elastic || st.cropIdx > 0 || st.fine !== 1 || st.panX !== 0 || st.panY !== 0;

  let touchedT = false, touchedF = false, touchedSvg = false, timer = 0;

  function visibleBox(v) {
    if (document.fullscreenElement) {
      return { w: window.innerWidth, h: window.innerHeight };
    }

    // Direct check for main streaming site player containers
    const player = document.getElementById('movie_player') ||
                   document.querySelector('.watch-video') ||
                   v.closest('#player, #player-container, .webPlayerContainer, .sizing-wrapper, [data-testid="player"]');
    if (player && player.clientWidth > 0 && player.clientHeight > 0) {
      return { w: player.clientWidth, h: player.clientHeight };
    }

    // Search up the DOM for the largest enclosing container
    let best = { w: v.offsetWidth, h: v.offsetHeight };
    let maxArea = best.w * best.h;
    for (let p = v.parentElement, i = 0; p && p !== document.body && p !== document.documentElement && i < 15; p = p.parentElement, i++) {
      const w = p.clientWidth, h = p.clientHeight;
      if (w > 0 && h > 0 && getComputedStyle(p).overflow !== 'visible') {
        if (w * h > maxArea) {
          maxArea = w * h;
          best = { w, h };
        }
      }
    }

    if (best.w > v.offsetWidth || best.h > v.offsetHeight) {
      return best;
    }

    if (v.offsetWidth >= window.innerWidth * 0.55) {
      return { w: window.innerWidth, h: Math.max(v.offsetHeight, window.innerHeight) };
    }

    return best;
  }

  // ---------------------------------------------------------------- High-Performance Elastic Stretch Engine
  // Eliminates black bars on ultrawide displays with ZERO lag on Intel UHD 620 graphics.
  // 1. Locks the hardware video texture ONCE per frame into an offscreen buffer (eliminates D3D pipeline stalls).
  // 2. Uses fast GPU 2D texture blits (14 slices) with bilinear hardware filtering.
  // 3. Synchronizes with the hardware video decoder using requestVideoFrameCallback (zero redundant frames).
  // 4. Center zone is 100% untouched 1:1 aspect ratio; edges stretch smoothly into ultrawide borders.
  let elastCanvas = null, elastCtx = null;
  let offCanvas = null, offCtx = null;
  let elastRvfcId = 0, elastRafId = 0, elastActive = false, elastKey = '';
  let cachedBox = { w: 0, h: 0 }, cachedPadX = 0, cachedDw = 0, cachedDh = 0, lastGeomCheck = 0;

  function ensureElasticDOM() {
    if (elastCanvas) return;
    elastCanvas = document.createElement('canvas');
    elastCanvas.id = '__sf_elastic_canvas';
    elastCanvas.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none !important;z-index:10;display:none;';
    elastCtx = elastCanvas.getContext('2d', { alpha: false, desynchronized: true });

    offCanvas = document.createElement('canvas');
    offCtx = offCanvas.getContext('2d', { alpha: false, willReadFrequently: false });
  }

  function mountElastic() {
    ensureElasticDOM();
    const v = findVideo();
    if (!v) return null;
    const fs = document.fullscreenElement;
    const targetParent = (fs && fs.tagName !== 'VIDEO' ? fs : null) ||
                         document.getElementById('movie_player') ||
                         v.closest('#player') ||
                         v.parentElement;
    if (targetParent) {
      if (getComputedStyle(targetParent).position === 'static') {
        targetParent.style.setProperty('position', 'relative', 'important');
      }
      if (elastCanvas.parentNode !== targetParent) {
        targetParent.appendChild(elastCanvas);
      }
    }
    updateElasticGeometry(v);
    return targetParent;
  }

  function updateElasticGeometry(v) {
    if (!v || !v.videoWidth || !v.videoHeight) return false;
    const box = visibleBox(v);
    const Wp = Math.round(box.w);
    const Hp = Math.round(box.h);
    if (!Wp || !Hp) return false;

    const Vw = v.videoWidth;
    const Vh = v.videoHeight;
    const videoAspect = Vw / Vh;
    const boxAspect = Wp / Hp;

    if (videoAspect >= boxAspect - 0.01) {
      cachedPadX = 0;
      return false;
    }

    cachedDh = Hp;
    cachedDw = Math.round(Hp * videoAspect);
    cachedPadX = Math.round((Wp - cachedDw) / 2);
    cachedBox = { w: Wp, h: Hp };

    if (cachedPadX < 4) return false;

    if (elastCanvas.width !== Wp || elastCanvas.height !== Hp) {
      elastCanvas.width = Wp;
      elastCanvas.height = Hp;
      elastCanvas.style.width = Wp + 'px';
      elastCanvas.style.height = Hp + 'px';
    }

    if (offCanvas.width !== Vw || offCanvas.height !== Vh) {
      offCanvas.width = Vw;
      offCanvas.height = Vh;
    }
    return true;
  }

  function renderElasticFrame() {
    if (!st.elastic) return;
    const v = findVideo();
    if (!v || v.readyState < 2 || !v.videoWidth || !v.videoHeight) return;
    if (v.mediaKeys) {
      if (elastCanvas) elastCanvas.style.display = 'none';
      return;
    }

    const now = performance.now();
    if (now - lastGeomCheck > 600 || !cachedBox.w) {
      lastGeomCheck = now;
      if (!updateElasticGeometry(v)) {
        if (elastCanvas) elastCanvas.style.display = 'none';
        return;
      }
    }

    if (cachedPadX < 4) {
      if (elastCanvas) elastCanvas.style.display = 'none';
      return;
    }

    const ekey = [v.currentTime, v.videoWidth, cachedBox.w, cachedBox.h, st.edgeZone, st.bright, st.contrast, st.sat].join('|');
    if (v.paused && ekey === elastKey && elastCanvas.style.display === 'block') return;
    elastKey = ekey;

    const Wp = cachedBox.w;
    const Hp = cachedBox.h;
    const Vw = v.videoWidth;
    const Vh = v.videoHeight;
    const Dw = cachedDw;
    const Dh = cachedDh;
    const padX = cachedPadX;

    try {
      // 1. Lock the video texture ONCE into offscreen canvas
      offCtx.drawImage(v, 0, 0, Vw, Vh);

      // 2. Setup destination canvas (fast bilinear interpolation)
      if (elastCanvas.style.display !== 'block') elastCanvas.style.display = 'block';

      // Picture filters if applied
      const filterStr = filtersOn() ? `brightness(${st.bright}) contrast(${st.contrast}) saturate(${st.sat})` : 'none';
      if (elastCtx.filter !== filterStr) elastCtx.filter = filterStr;

      // Calculate edge zone in video source pixels
      const scaleFactor = Vw / Dw;
      let Esrc = (st.edgeZone || 220) * scaleFactor;
      if (Esrc > Vw * 0.35) Esrc = Vw * 0.35;
      if (Esrc < 40) Esrc = 40;

      const sC0 = Esrc;
      const sC1 = Vw - Esrc;
      const sCenterWidth = sC1 - sC0;

      // Center region is rendered at EXACT 1:1 scale (zero widening/distortion)
      const centerScale = Dw / Vw;
      const centerDstWidth = Math.round(sCenterWidth * centerScale);
      const dC0 = padX + Math.round(sC0 * centerScale);
      const dC1 = dC0 + centerDstWidth;

      // 3. Draw Center Zone (1:1 untouched) from offCanvas
      elastCtx.drawImage(offCanvas, sC0, 0, sCenterWidth, Vh, dC0, 0, centerDstWidth, Dh);

      // Power curve exponent for C1 derivative continuity
      const pL = Esrc / dC0;
      const N = 14; // 14 strips = smooth curve + ultra-low GPU overhead

      // 4. Draw Left Edge from offCanvas
      for (let i = 0; i < N; i++) {
        const u0 = i / N;
        const u1 = (i + 1) / N;
        const sx0 = u0 * Esrc;
        const sx1 = u1 * Esrc;
        const sw = sx1 - sx0;

        const dx0 = Math.pow(u0, pL) * dC0;
        const dx1 = Math.pow(u1, pL) * dC0;
        const dw = dx1 - dx0;

        elastCtx.drawImage(offCanvas, sx0, 0, sw, Vh, dx0, 0, dw, Dh);
      }

      // 5. Draw Right Edge from offCanvas
      const dRightWidth = Wp - dC1;
      const pR = Esrc / dRightWidth;
      const sR0 = Vw - Esrc;

      for (let i = 0; i < N; i++) {
        const u0 = i / N;
        const u1 = (i + 1) / N;
        const sx0 = sR0 + (u0 * Esrc);
        const sx1 = sR0 + (u1 * Esrc);
        const sw = sx1 - sx0;

        const dx0 = dC1 + (1 - Math.pow(1 - u0, pR)) * dRightWidth;
        const dx1 = dC1 + (1 - Math.pow(1 - u1, pR)) * dRightWidth;
        const dw = dx1 - dx0;

        elastCtx.drawImage(offCanvas, sx0, 0, sw, Vh, dx0, 0, dw, Dh);
      }
    } catch (_) {}
  }

  function scheduleElasticLoop() {
    if (!st.elastic || !elastActive) return;
    const v = findVideo();
    if (!v) {
      elastRafId = requestAnimationFrame(scheduleElasticLoop);
      return;
    }

    if ('requestVideoFrameCallback' in v && !v.paused) {
      elastRvfcId = v.requestVideoFrameCallback(() => {
        renderElasticFrame();
        if (elastActive && st.elastic) scheduleElasticLoop();
      });
    } else {
      elastRafId = requestAnimationFrame((now) => {
        renderElasticFrame();
        if (elastActive && st.elastic) scheduleElasticLoop();
      });
    }
  }

  function startElasticEngine() {
    elastKey = '';
    elastActive = true;
    lastGeomCheck = 0;
    ensureElasticDOM();
    mountElastic();
    const v = findVideo();
    if (v) v.style.opacity = '1';
    renderElasticFrame();
    scheduleElasticLoop();
  }

  function stopElasticEngine() {
    elastActive = false;
    elastKey = '';
    if (elastRvfcId) {
      const v = findVideo();
      if (v && 'cancelVideoFrameCallback' in v) {
        try { v.cancelVideoFrameCallback(elastRvfcId); } catch (_) {}
      }
      elastRvfcId = 0;
    }
    if (elastRafId) { cancelAnimationFrame(elastRafId); elastRafId = 0; }
    if (elastCanvas) elastCanvas.style.display = 'none';
    const v = findVideo();
    if (v) v.style.opacity = '1';
  }

  // ---------------------------------------------------------------- Apply Video Transforms
  function apply() {
    keepAlive();
    syncUI();
    const v = findVideo();
    if (!v) return;

    if (st.elastic) {
      if (!elastActive) startElasticEngine();
      if (touchedT) {
        v.style.removeProperty('transform');
        v.style.removeProperty('transform-origin');
        touchedT = false;
      }
      return;
    } else if (elastActive) {
      stopElasticEngine();
    }

    if (st.ambience) {
      if (!ambLoopId) startAmbience();
    } else if (ambLoopId) {
      stopAmbience();
    }

    const W = v.offsetWidth, H = v.offsetHeight;
    let sX = 1, sY = 1, tx = 0, ty = 0;

    if (W && H) {
      const { w: BW, h: BH } = visibleBox(v);
      const a = (v.videoWidth && v.videoHeight) ? (v.videoWidth / v.videoHeight) : (W / H);
      let pw = W, ph = H;
      if (a > W / H) ph = W / a; else pw = H * a;

      if (st.zoomFill) {
        // Zoom to Fill: Uniform zoom to fill container (crops overflow)
        const base = Math.max(BW / pw, BH / ph) * st.fine;
        sX = base;
        sY = base;
        tx = -st.panX * Math.max(0, (pw * sX - BW) / 2);
        ty = -st.panY * Math.max(0, (ph * sY - BH) / 2);
      } else if (st.cropIdx > 0) {
        // Aspect Ratio Crop
        const R = CROP_MODES[st.cropIdx].r;
        let cw = pw, ch = ph;
        if (R > a) ch = pw / R; else cw = ph * R;
        const base = Math.max(BW / cw, BH / ch) * st.fine;
        sX = base;
        sY = base;
        tx = -st.panX * Math.max(0, (pw * sX - BW) / 2);
        ty = -st.panY * Math.max(0, (ph * sY - BH) / 2);
      } else if (st.fine !== 1 || st.panX || st.panY) {
        sX = st.fine;
        sY = st.fine;
        tx = -st.panX * Math.max(0, (pw * sX - BW) / 2);
        ty = -st.panY * Math.max(0, (ph * sY - BH) / 2);
      }
    }

    const style = v.style;
    if (sX !== 1 || sY !== 1 || tx || ty) {
      if (v.parentElement) {
        v.parentElement.style.setProperty('overflow', 'visible', 'important');
      }
      style.setProperty('transform-origin', '50% 50%', 'important');
      style.setProperty('transform', `translate(${tx}px, ${ty}px) scale(${sX}, ${sY})`, 'important');
      touchedT = true;
    } else if (touchedT) {
      style.removeProperty('transform');
      style.removeProperty('transform-origin');
      touchedT = false;
    }

    // Picture filters (brightness, contrast, saturation)
    if (filtersOn()) {
      style.setProperty('filter', `brightness(${st.bright}) contrast(${st.contrast}) saturate(${st.sat})`, 'important');
      touchedF = true;
    } else if (touchedF) {
      style.removeProperty('filter');
      touchedF = false;
    }

    // Playback Speed
    if (st.speed !== 1 && v.playbackRate !== st.speed) {
      try { v.playbackRate = st.speed; } catch (_) {}
    }
  }

  function keepAlive() {
    if ((isTransformActive() || filtersOn() || st.ambience) && !timer) {
      timer = setInterval(apply, 750);
    } else if (!isTransformActive() && !filtersOn() && !st.ambience && timer) {
      clearInterval(timer);
      timer = 0;
    }
  }

  const commit = () => { save(); apply(); };
  const zoomBy = (d) => {
    st.fine = clamp(Math.round((st.fine + d) * 100) / 100, 0.8, 3);
    commit();
    showToast(`Zoom: ${(st.fine * 100).toFixed(0)}%`);
  };
  const pan = (dx, dy) => { st.panX = clamp(st.panX + dx, -1, 1); st.panY = clamp(st.panY + dy, -1, 1); commit(); };
  const goCmd = (c) => { location.href = CMD + c; };

  // ---------------------------------------------------------------- Ambient Light Engine
  // Recreates youtube-ambilight's windowed + fullscreen glow:
  // - Windowed/Theater: mounts behind #movie_player inside #content.ytd-app with transparent YouTube
  //   page surfaces and text/button shadows so all 4 directions (Top/Right/Bottom/Left) glow smoothly.
  // - Fullscreen (21:9 black bars): illuminates left/right black bars cleanly at 60fps-capped sync.
  let ambHost = null, ambCanvas = null, ambCtx = null;
  let ambLeft = null, ambLeftCtx = null, ambRight = null, ambRightCtx = null;
  let ambStyleEl = null, ambLoopId = 0, lastAmbDraw = 0, ambKey = '';

  function ensureAmbienceStyle() {
    if (ambStyleEl) return;
    ambStyleEl = document.createElement('style');
    ambStyleEl.id = '__sf_ambience_style';
    ambStyleEl.textContent = `
      html[data-sf-ambience="1"] body,
      html[data-sf-ambience="1"] ytd-app,
      html[data-sf-ambience="1"] ytd-page-manager,
      html[data-sf-ambience="1"] ytd-watch-flexy,
      html[data-sf-ambience="1"] ytd-watch-grid,
      html[data-sf-ambience="1"] #page-manager.ytd-app,
      html[data-sf-ambience="1"] #columns.ytd-watch-flexy,
      html[data-sf-ambience="1"] #primary.ytd-watch-flexy,
      html[data-sf-ambience="1"] #secondary.ytd-watch-flexy,
      html[data-sf-ambience="1"] #player-container-outer,
      html[data-sf-ambience="1"] #player-container-inner,
      html[data-sf-ambience="1"] #full-bleed-container.ytd-watch-flexy {
        background: transparent !important;
        background-color: transparent !important;
      }
      html[data-sf-ambience="1"] #masthead-container.ytd-app,
      html[data-sf-ambience="1"] ytd-masthead {
        background: rgba(15, 15, 15, 0.35) !important;
        backdrop-filter: blur(8px);
      }
      html[data-sf-ambience="1"] #page-manager.ytd-app,
      html[data-sf-ambience="1"] ytd-watch-flexy,
      html[data-sf-ambience="1"] #masthead-container.ytd-app {
        position: relative;
        z-index: 1;
      }
      html[data-sf-ambience="1"] #below,
      html[data-sf-ambience="1"] #secondary,
      html[data-sf-ambience="1"] #masthead-container {
        text-shadow: 0 1px calc(var(--sf-amb-shadow, 0.3) * 10px) rgba(0, 0, 0, var(--sf-amb-shadow, 0.3));
      }
    `;
    (document.head || document.documentElement).appendChild(ambStyleEl);
  }

  function setAmbiencePageActive(on) {
    if (on) {
      ensureAmbienceStyle();
      document.documentElement.setAttribute('data-sf-ambience', '1');
      document.documentElement.style.setProperty('--sf-amb-shadow', String((st.ambTextShadow ?? 30) / 100));
    } else {
      document.documentElement.removeAttribute('data-sf-ambience');
    }
  }

  function ensureAmbienceDOM() {
    if (ambHost) return;
    ambHost = document.createElement('div');
    ambHost.id = '__sf_ambience_host';
    ambHost.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none !important;z-index:0;display:none;overflow:hidden;';

    // Full-frame projector canvas (for windowed 4-side glow)
    ambCanvas = document.createElement('canvas');
    ambCanvas.width = 160;
    ambCanvas.height = 90;
    ambCanvas.style.cssText = 'position:absolute;pointer-events:none;transform-origin:center center;will-change:filter,transform;';

    // Left & Right bar canvases (for fullscreen / theater black bars)
    ambLeft = document.createElement('canvas');
    ambLeft.width = 160;
    ambLeft.height = 90;
    ambLeft.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none;will-change:filter;';

    ambRight = document.createElement('canvas');
    ambRight.width = 160;
    ambRight.height = 90;
    ambRight.style.cssText = 'position:absolute;top:0;pointer-events:none;will-change:filter;';

    ambHost.appendChild(ambCanvas);
    ambHost.appendChild(ambLeft);
    ambHost.appendChild(ambRight);

    ambCtx = ambCanvas.getContext('2d', { alpha: false });
    ambLeftCtx = ambLeft.getContext('2d', { alpha: false });
    ambRightCtx = ambRight.getContext('2d', { alpha: false });
    syncAmbienceProps();
  }

  function mountAmbience() {
    ensureAmbienceDOM();
    const v = findVideo();
    if (!v) return null;
    const fs = document.fullscreenElement;
    if (fs && fs.tagName !== 'VIDEO') {
      const mp = document.getElementById('movie_player');
      const fsTarget = (mp && fs.contains(mp)) ? mp : fs;
      if (getComputedStyle(fsTarget).position === 'static') fsTarget.style.setProperty('position', 'relative', 'important');
      ambHost.style.zIndex = '10';
      if (ambHost.parentNode !== fsTarget) fsTarget.appendChild(ambHost);
      return fsTarget;
    }
    const contentApp = document.querySelector('#content.ytd-app');
    if (contentApp) {
      if (getComputedStyle(contentApp).position === 'static') contentApp.style.setProperty('position', 'relative', 'important');
      ambHost.style.zIndex = '0';
      if (ambHost.parentNode !== contentApp) contentApp.prepend(ambHost);
      return contentApp;
    }
    const fallback = document.getElementById('movie_player') || v.closest('#player') || v.parentElement;
    if (fallback) {
      if (getComputedStyle(fallback).position === 'static') fallback.style.setProperty('position', 'relative', 'important');
      ambHost.style.zIndex = '10';
      if (ambHost.parentNode !== fallback) fallback.appendChild(ambHost);
    }
    return fallback;
  }

  function renderAmbientFrame() {
    const v = findVideo();
    if (!v || v.readyState < 2 || !v.videoWidth || !v.videoHeight) return;
    if (v.mediaKeys || st.elastic || location.hostname.endsWith('hotstar.com')) {
      if (ambHost) ambHost.style.display = 'none';
      setAmbiencePageActive(false);
      return;
    }
    const parent = mountAmbience();
    if (!parent) return;

    const isFs = !!document.fullscreenElement;
    setAmbiencePageActive(!isFs);

    const resScale = clamp((st.ambRes ?? 100) / 100, 0.25, 1);
    const bufW = Math.max(16, Math.round(48 * resScale));
    const bufH = Math.max(9, Math.round(27 * resScale));
    if (ambCanvas.width !== bufW || ambCanvas.height !== bufH) {
      ambCanvas.width = bufW; ambCanvas.height = bufH;
      ambLeft.width = bufW; ambLeft.height = bufH;
      ambRight.width = bufW; ambRight.height = bufH;
    }

    const Vw = v.videoWidth;
    const Vh = v.videoHeight;
    const box = visibleBox(v);
    const Wp = Math.round(box.w);
    const Hp = Math.round(box.h);
    if (!Wp || !Hp) return;

    const videoAspect = Vw / Vh;
    const Dw = Math.min(Wp, Math.round(Hp * videoAspect));
    const padX = Math.round((Wp - Dw) / 2);

    const key = [
      Math.round(v.currentTime * 10) / 10, isFs ? 1 : 0, Wp, Hp, padX,
      st.ambBlur, st.ambSat, st.ambIntensity, st.ambSpread, st.ambFadeStart,
      st.ambFadeCurve, st.ambEdge, st.ambRes,
      st.ambTop, st.ambRight, st.ambBottom, st.ambLeft
    ].join('|');
    if (v.paused && key === ambKey && ambHost.style.display === 'block') return;
    ambKey = key;

    ambHost.style.display = 'block';

    const spreadPct = st.ambSpread ?? 17;
    const fadeStart = clamp(st.ambFadeStart ?? 15, 0, 95);
    const fadeCurve = clamp(st.ambFadeCurve ?? 35, 1, 100);
    const blurPx = Math.round(18 + ((st.ambBlur ?? 0) / 100) * 55);
    const filter = `blur(${blurPx}px) saturate(${st.ambSat ?? 1.5}) brightness(${st.ambIntensity ?? 1.2})`;

    if (isFs && padX >= 8) {
      // Fullscreen / Theater with black bars: illuminate left and right bar areas
      ambCanvas.style.display = 'none';
      ambLeft.style.display = st.ambLeft !== false ? 'block' : 'none';
      ambRight.style.display = st.ambRight !== false ? 'block' : 'none';

      ambLeft.style.filter = filter;
      ambRight.style.filter = filter;

      const overlap = 12;
      const maskL = `linear-gradient(to left, rgba(0,0,0,1) ${fadeStart}%, rgba(0,0,0,0) ${Math.min(100, fadeStart + fadeCurve + 50)}%)`;
      ambLeft.style.left = '0px';
      ambLeft.style.top = '0px';
      ambLeft.style.width = (padX + overlap) + 'px';
      ambLeft.style.height = Hp + 'px';
      ambLeft.style.maskImage = maskL;
      ambLeft.style.webkitMaskImage = maskL;

      const rightX = Math.max(0, padX + Dw - overlap);
      const maskR = `linear-gradient(to right, rgba(0,0,0,1) ${fadeStart}%, rgba(0,0,0,0) ${Math.min(100, fadeStart + fadeCurve + 50)}%)`;
      ambRight.style.left = rightX + 'px';
      ambRight.style.top = '0px';
      ambRight.style.width = Math.max(20, Wp - rightX) + 'px';
      ambRight.style.height = Hp + 'px';
      ambRight.style.maskImage = maskR;
      ambRight.style.webkitMaskImage = maskR;

      try {
        const edgeFrac = clamp((st.ambEdge ?? 2) / 100, 0.02, 0.35);
        const edgeW = Math.max(16, Math.round(Vw * Math.max(edgeFrac, 0.12)));
        ambLeftCtx.drawImage(v, 0, 0, edgeW, Vh, 0, 0, bufW, bufH);
        ambRightCtx.drawImage(v, Vw - edgeW, 0, edgeW, Vh, 0, 0, bufW, bufH);
      } catch (_) {}
    } else {
      // Windowed / Theater Mode: 4-side glow behind #movie_player
      ambLeft.style.display = 'none';
      ambRight.style.display = 'none';
      ambCanvas.style.display = 'block';
      ambCanvas.style.filter = filter;

      const vr = v.getBoundingClientRect();
      const hr = ambHost.getBoundingClientRect();
      const vx = vr.left - hr.left;
      const vy = vr.top - hr.top;
      const vw = vr.width;
      const vh = vr.height;

      const spreadX = Math.round(vw * (spreadPct / 100) * 1.25);
      const spreadY = Math.round(vh * (spreadPct / 100) * 1.25);
      const padL = st.ambLeft !== false ? spreadX : 0;
      const padR = st.ambRight !== false ? spreadX : 0;
      const padT = st.ambTop !== false ? spreadY : 0;
      const padB = st.ambBottom !== false ? spreadY : 0;

      const cw = vw + padL + padR;
      const ch = vh + padT + padB;
      ambCanvas.style.left = (vx - padL) + 'px';
      ambCanvas.style.top = (vy - padT) + 'px';
      ambCanvas.style.width = cw + 'px';
      ambCanvas.style.height = ch + 'px';
      // Cut out the exact <video> rectangle so ambient glow never covers the video even when mounted on top of opaque player backgrounds
      ambHost.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${vx}px ${vy}px, ${vx}px ${vy + vh}px, ${vx + vw}px ${vy + vh}px, ${vx + vw}px ${vy}px, ${vx}px ${vy}px)`;

      // Rectangular 4-edge crossed gradient fade so glow hugs all 4 sides & corners evenly
      const fL = padL > 0 ? clamp((padL / cw) * 100 * (1 - fadeStart / 200), 2, 45) : 0;
      const fR = padR > 0 ? clamp((padR / cw) * 100 * (1 - fadeStart / 200), 2, 45) : 0;
      const fT = padT > 0 ? clamp((padT / ch) * 100 * (1 - fadeStart / 200), 2, 45) : 0;
      const fB = padB > 0 ? clamp((padB / ch) * 100 * (1 - fadeStart / 200), 2, 45) : 0;
      const hMask = `linear-gradient(to right, rgba(0,0,0,0) 0%, rgba(0,0,0,1) ${fL.toFixed(1)}%, rgba(0,0,0,1) ${(100 - fR).toFixed(1)}%, rgba(0,0,0,0) 100%)`;
      const vMask = `linear-gradient(to bottom, rgba(0,0,0,0) 0%, rgba(0,0,0,1) ${fT.toFixed(1)}%, rgba(0,0,0,1) ${(100 - fB).toFixed(1)}%, rgba(0,0,0,0) 100%)`;
      ambCanvas.style.maskImage = `${hMask}, ${vMask}`;
      ambCanvas.style.maskComposite = 'intersect';
      ambCanvas.style.webkitMaskImage = `${hMask}, ${vMask}`;
      ambCanvas.style.webkitMaskComposite = 'source-in';

      try {
        ambCtx.drawImage(v, 0, 0, Vw, Vh, 0, 0, bufW, bufH);
      } catch (_) {}
    }
  }

  function ambientLoop(now) {
    if (!st.ambience) { stopAmbience(); return; }
    const fps = clamp(st.ambFps ?? 60, 10, 60);
    const minInterval = 1000 / fps;
    if (now - lastAmbDraw >= minInterval - 2) {
      lastAmbDraw = now;
      try { renderAmbientFrame(); } catch (_) {}
    }
    ambLoopId = requestAnimationFrame(ambientLoop);
  }

  function startAmbience() {
    ambKey = '';
    ensureAmbienceDOM();
    mountAmbience();
    syncAmbienceProps();
    renderAmbientFrame();
    if (!ambLoopId) ambLoopId = requestAnimationFrame(ambientLoop);
  }

  function stopAmbience() {
    ambKey = '';
    setAmbiencePageActive(false);
    if (ambHost) ambHost.style.display = 'none';
    if (ambLoopId) { cancelAnimationFrame(ambLoopId); ambLoopId = 0; }
  }

  function syncAmbienceProps() {
    if (st.ambience) {
      document.documentElement.style.setProperty('--sf-amb-shadow', String((st.ambTextShadow ?? 30) / 100));
    }
    ambKey = '';
    if (st.ambience) renderAmbientFrame();
  }

  // ---------------------------------------------------------------- Web Audio Volume Booster
  // Canvas and Web Audio cannot use DRM-protected video (frames come out black, audio goes silent).
  function drmBlock() {
    const dv = findVideo();
    if (dv && dv.mediaKeys) { showToast('Not available on protected (DRM) video'); return true; }
    return false;
  }

  let audioCtx = null, gainNode = null, hookedVideo = null;
  function setVolumeBoost(val) {
    if (drmBlock()) { syncUI(); return; }
    st.volBoost = val;
    commit();
    const v = findVideo();
    if (!v) return;
    try {
      if (!audioCtx) {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        audioCtx = new AudioContext();
      }
      if (audioCtx.state === 'suspended') audioCtx.resume();
      if (hookedVideo !== v) {
        const src = audioCtx.createMediaElementSource(v);
        gainNode = audioCtx.createGain();
        src.connect(gainNode);
        gainNode.connect(audioCtx.destination);
        hookedVideo = v;
      }
      if (gainNode) gainNode.gain.value = val;
    } catch (_) {}
  }

  // ---------------------------------------------------------------- On-Screen Display (Toast)
  let toastEl = null, toastTimer = 0;
  function showToast(msg) {
    if (!root) return;
    if (!toastEl) {
      toastEl = el('div', { className: 'toast' });
      root.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.classList.remove('on'); }, 1400);
  }

  // ---------------------------------------------------------------- UI Design
  const CSS = `
    * { box-sizing: border-box; }
    .wrap {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 13px;
      color: #fff;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.2s cubic-bezier(0.16, 1, 0.3, 1), transform 0.2s ease;
      transform: translateY(-4px);
    }
    .wrap.on {
      opacity: 1;
      pointer-events: auto;
      transform: translateY(0);
    }
    /* Main Top Bar */
    .bar {
      display: flex;
      align-items: center;
      gap: 3px;
      padding: 5px;
      background: rgba(18, 22, 32, 0.92);
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 9px;
      box-shadow: 0 8px 32px rgba(0, 0, 0, 0.55);
    }
    button {
      all: unset;
      cursor: pointer;
      padding: 7px 12px;
      border-radius: 6px;
      font-weight: 500;
      white-space: nowrap;
      user-select: none;
      transition: all 0.15s ease;
      color: #cbd5e1;
    }
    button:hover, button:focus-visible {
      background: rgba(255, 255, 255, 0.14);
      color: #fff;
    }
    button.active {
      background: rgba(33, 150, 243, 0.25);
      border: 1px solid rgba(33, 150, 243, 0.6);
      color: #fff;
      font-weight: 600;
    }
    button.active-elastic {
      background: rgba(168, 85, 247, 0.25);
      border: 1px solid rgba(168, 85, 247, 0.6);
      color: #fff;
      font-weight: 600;
    }
    button.active-ambience {
      background: rgba(245, 158, 11, 0.25);
      border: 1px solid rgba(245, 158, 11, 0.6);
      color: #fff;
      font-weight: 600;
      box-shadow: 0 0 12px rgba(245, 158, 11, 0.3);
    }
    .sep {
      width: 1px;
      height: 20px;
      background: rgba(255, 255, 255, 0.12);
      margin: 0 2px;
    }

    /* Dropdown Settings Panel */
    .panel {
      margin-top: 8px;
      padding: 14px 16px;
      background: rgba(18, 22, 32, 0.94);
      backdrop-filter: blur(24px);
      -webkit-backdrop-filter: blur(24px);
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 10px;
      box-shadow: 0 12px 36px rgba(0, 0, 0, 0.6);
      display: grid;
      gap: 10px;
      min-width: 440px;
      max-height: 75vh;
      overflow-y: auto;
    }
    .panel[hidden] { display: none; }
    .panel-section-title {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #94a3b8;
      margin-bottom: 2px;
    }
    .row {
      display: grid;
      grid-template-columns: 110px 1fr 45px;
      align-items: center;
      gap: 10px;
      font-size: 12.5px;
      color: #e2e8f0;
    }
    input[type=range] {
      -webkit-appearance: none;
      width: 100%;
      height: 5px;
      border-radius: 3px;
      background: rgba(255, 255, 255, 0.2);
      outline: none;
    }
    input[type=range]::-webkit-slider-thumb {
      -webkit-appearance: none;
      width: 14px;
      height: 14px;
      border-radius: 50%;
      background: #fff;
      cursor: pointer;
      box-shadow: 0 1px 4px rgba(0,0,0,0.4);
    }
    .val {
      font-size: 11.5px;
      color: #94a3b8;
      text-align: right;
    }
    .speed-row {
      display: flex;
      gap: 6px;
    }
    .speed-btn {
      flex: 1;
      padding: 5px;
      text-align: center;
      font-size: 12px;
      background: rgba(255, 255, 255, 0.06);
      border-radius: 5px;
    }
    .speed-btn:hover { background: rgba(255, 255, 255, 0.15); }
    .speed-btn.active { background: rgba(33, 150, 243, 0.3); border: 1px solid #2196f3; color: #fff; }

    /* Toast */
    .toast {
      position: fixed;
      bottom: 40px;
      left: 50%;
      transform: translateX(-50%) translateY(8px);
      background: rgba(15, 23, 42, 0.94);
      border: 1px solid rgba(255, 255, 255, 0.16);
      color: #fff;
      padding: 8px 18px;
      border-radius: 20px;
      font-size: 13px;
      font-weight: 600;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.2s, transform 0.2s;
      z-index: 2147483647;
    }
    .toast.on { opacity: 1; transform: translateX(-50%) translateY(0); }
  `;

  // ---------------------------------------------------------------- DOM Construction
  let host = null, root = null, wrap = null, panel = null, hideTimer = 0, lastMove = 0;
  const ui = {};

  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    Object.assign(n, props);
    for (const k of kids) {
      if (typeof k === 'string') n.appendChild(document.createTextNode(k));
      else if (k) n.appendChild(k);
    }
    return n;
  };

  function buildUI() {
    if (host || !document.documentElement) return;
    host = el('div');
    host.style.cssText = 'all:initial;position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;';
    root = host.attachShadow({ mode: 'closed' });

    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
    } catch (_) {
      root.appendChild(el('style', { textContent: CSS }));
    }

    const btn = (text, title, fn) => el('button', { type: 'button', textContent: text, title, onclick: fn });

    // 1. Home
    const homeBtn = btn('Home', 'Back to start screen (Alt+H)', () => goCmd('home'));

    // 2. Fullscreen
    const fsBtn = btn('Full screen', 'Toggle full screen (F11)', () => goCmd('fullscreen'));

    // 3. Zoom Mode (Off <-> Fill; wheel = fine zoom)
    ui.zoomBtn = btn('Zoom: Off', 'Click: toggle Zoom to Fill (Alt+Z). Scroll: fine zoom.', () => {
      st.zoomFill = !st.zoomFill;
      if (st.zoomFill) { st.elastic = false; st.cropIdx = 0; }
      commit();
      showToast(st.zoomFill ? 'Zoom to Fill ON' : 'Zoom: Off');
    });
    ui.zoomBtn.addEventListener('wheel', (e) => {
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 0.02 : -0.02);
    }, { passive: false });

    // 4. Elastic Stretch
    ui.elasticBtn = btn('Elastic: Off', 'Elastic Stretch: stretch only the outer edges while keeping center 1:1 untouched (Alt+E). Scroll: adjust edge width.', () => {
      if (!st.elastic && drmBlock()) return;
      st.elastic = !st.elastic;
      if (st.elastic) {
        st.zoomFill = false;
        st.cropIdx = 0;
        st.ambience = false;
        stopAmbience();
        startElasticEngine();
      } else {
        stopElasticEngine();
      }
      commit();
      showToast(st.elastic ? `Edge-Elastic ON (Center 1:1, Edges ${st.edgeZone || 220}px)` : 'Elastic Stretch OFF');
    });
    ui.elasticBtn.addEventListener('wheel', (e) => {
      e.preventDefault();
      st.edgeZone = clamp((st.edgeZone || 220) + (e.deltaY < 0 ? 25 : -25), 80, 500);
      commit();
      if (st.elastic) renderElasticFrame();
      showToast(`Edge Zone: ${st.edgeZone}px`);
    }, { passive: false });

    // 5. Ambient Light Toggle
    ui.ambBtn = btn('Ambience: Off', 'Toggle Full Screen Ambient Light (Alt+A)', () => {
      if (location.hostname.endsWith('hotstar.com')) {
        showToast('Ambient Light is not available on JioHotstar');
        return;
      }
      if (!st.ambience && drmBlock()) return;
      st.ambience = !st.ambience;
      if (st.ambience) {
        st.elastic = false;
        stopElasticEngine();
        startAmbience();
      } else {
        stopAmbience();
      }
      commit();
      showToast(st.ambience ? 'Ambient Light ON' : 'Ambient Light OFF');
    });

    // 6. Crop Aspect Ratios
    ui.cropBtn = btn('Crop: Off', 'Cycle Crop to Aspect Ratio: 16:9, 18:9, 21:9, 32:9, 4:3 (Alt+X)', () => {
      st.cropIdx = (st.cropIdx + 1) % CROP_MODES.length;
      if (st.cropIdx > 0) { st.zoomFill = false; st.elastic = false; }
      commit();
      showToast(CROP_MODES[st.cropIdx].name);
    });

    // 7. Reset
    const resetBtn = btn('Reset', 'Reset zoom, pan, and picture (Alt+R)', doReset);

    // 8. Picture & Settings Toggle
    const picBtn = btn('Picture ▾', 'Picture sliders, Ambient glow fine-tuning, and Speed', () => {
      panel.hidden = !panel.hidden;
    });

    const bar = el('div', { className: 'bar' },
      homeBtn,
      fsBtn,
      el('div', { className: 'sep' }),
      ui.zoomBtn,
      ui.elasticBtn,
      ui.ambBtn,
      ui.cropBtn,
      el('div', { className: 'sep' }),
      resetBtn,
      picBtn
    );

    // Settings Dropdown Panel
    const makeSlider = (label, key, min, max, step, formatFn) => {
      const valEl = el('span', { className: 'val', textContent: formatFn(st[key]) });
      const input = el('input', {
        type: 'range', min, max, step, value: st[key],
        oninput: () => {
          st[key] = +input.value;
          valEl.textContent = formatFn(st[key]);
          commit();
          syncAmbienceProps();
        }
      });
      return { row: el('div', { className: 'row' }, label, input, valEl), input, valEl, formatFn };
    };

    ui.sliders = {
      bright: makeSlider('Brightness', 'bright', 0.5, 1.5, 0.05, v => `${Math.round(v * 100)}%`),
      contrast: makeSlider('Contrast', 'contrast', 0.5, 1.5, 0.05, v => `${Math.round(v * 100)}%`),
      sat: makeSlider('Saturation', 'sat', 0, 2.5, 0.05, v => `${Math.round(v * 100)}%`),
      ambIntensity: makeSlider('Ambience Glow', 'ambIntensity', 0.2, 2.0, 0.05, v => `${Math.round(v * 100)}%`),
      ambBlur: makeSlider('Blur', 'ambBlur', 0, 100, 5, v => `${v}%`),
      ambEdge: makeSlider('Edge Size', 'ambEdge', 2, 30, 1, v => `${v}%`),
      ambSpread: makeSlider('Spread', 'ambSpread', 0, 100, 1, v => `${v}%`),
      ambFadeStart: makeSlider('Spread Fade Start', 'ambFadeStart', 0, 90, 5, v => `${v}%`),
      ambFadeCurve: makeSlider('Spread Fade Curve', 'ambFadeCurve', 5, 100, 5, v => `${v}%`),
      ambRes: makeSlider('Resolution', 'ambRes', 25, 100, 25, v => `${v}%`),
      ambFps: makeSlider('Framerate Limit', 'ambFps', 15, 60, 15, v => `${v} fps`),
      ambTextShadow: makeSlider('Text Shadow', 'ambTextShadow', 0, 100, 5, v => `${v}%`),
      edgeZone: makeSlider('Elastic Edge', 'edgeZone', 80, 500, 10, v => `${v}px`),
    };

    const dirDefs = [
      ['Top', 'ambTop'],
      ['Right', 'ambRight'],
      ['Bottom', 'ambBottom'],
      ['Left', 'ambLeft'],
    ];
    ui.ambDirBtns = dirDefs.map(([label, key]) => el('button', {
      className: 'speed-btn' + (st[key] !== false ? ' active' : ''),
      textContent: label,
      onclick: () => {
        st[key] = st[key] === false;
        commit();
        syncAmbienceProps();
        syncUI();
      }
    }));

    const speeds = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];
    ui.speedBtns = speeds.map(s => el('button', {
      className: 'speed-btn' + (st.speed === s ? ' active' : ''),
      textContent: `${s}x`,
      onclick: () => {
        st.speed = s;
        commit();
        const sv = findVideo();
        if (sv) { try { sv.playbackRate = s; } catch (_) {} }
        showToast(`Speed: ${s}x`);
      }
    }));

    ui.volSlider = makeSlider('Audio Boost', 'volBoost', 1.0, 3.0, 0.1, v => `${Math.round(v * 100)}%`);
    ui.volSlider.input.oninput = () => {
      setVolumeBoost(+ui.volSlider.input.value);
      ui.volSlider.valEl.textContent = `${Math.round(st.volBoost * 100)}%`;
    };

    panel = el('div', { className: 'panel', hidden: true },
      el('div', { className: 'panel-section-title', textContent: 'Elastic Stretch (Edge Zone)' }),
      ui.sliders.edgeZone.row,
      el('div', { className: 'panel-section-title', style: 'margin-top:4px;', textContent: 'Picture Filters' }),
      ui.sliders.bright.row,
      ui.sliders.contrast.row,
      ui.sliders.sat.row,
      el('div', { className: 'panel-section-title', style: 'margin-top:4px;', textContent: 'Ambient Light Directions' }),
      el('div', { className: 'speed-row' }, ...ui.ambDirBtns),
      el('div', { className: 'panel-section-title', style: 'margin-top:4px;', textContent: 'Ambient Light Controls' }),
      ui.sliders.ambIntensity.row,
      ui.sliders.ambBlur.row,
      ui.sliders.ambEdge.row,
      ui.sliders.ambSpread.row,
      ui.sliders.ambFadeStart.row,
      ui.sliders.ambFadeCurve.row,
      ui.sliders.ambRes.row,
      ui.sliders.ambFps.row,
      ui.sliders.ambTextShadow.row,
      el('div', { className: 'panel-section-title', style: 'margin-top:4px;', textContent: 'Playback Speed & Audio Boost' }),
      el('div', { className: 'speed-row' }, ...ui.speedBtns),
      ui.volSlider.row
    );

    wrap = el('div', { className: 'wrap' }, bar, panel);
    root.appendChild(wrap);
    syncUI();
  }

  function syncUI() {
    if (!root) return;

    // Zoom Button
    let zoomText = st.zoomFill ? 'Zoom: Fill' : 'Zoom: Off';
    if (st.fine !== 1) zoomText += ` x${st.fine.toFixed(2)}`;
    if (ui.zoomBtn) {
      ui.zoomBtn.textContent = zoomText;
      ui.zoomBtn.classList.toggle('active', st.zoomFill);
    }

    // Elastic Button
    if (ui.elasticBtn) {
      ui.elasticBtn.textContent = st.elastic ? 'Elastic: On' : 'Elastic: Off';
      ui.elasticBtn.classList.toggle('active-elastic', st.elastic);
    }

    // Ambience Button
    if (ui.ambBtn) {
      ui.ambBtn.textContent = st.ambience ? 'Ambience: On' : 'Ambience: Off';
      ui.ambBtn.classList.toggle('active-ambience', st.ambience);
    }

    // Crop Button
    if (ui.cropBtn) {
      ui.cropBtn.textContent = CROP_MODES[st.cropIdx].name;
      ui.cropBtn.classList.toggle('active', st.cropIdx > 0);
    }

    // Sliders
    for (const k in ui.sliders) {
      const s = ui.sliders[k];
      if (s) { s.input.value = st[k]; s.valEl.textContent = s.formatFn(st[k]); }
    }
    if (ui.volSlider) {
      ui.volSlider.input.value = st.volBoost;
      ui.volSlider.valEl.textContent = `${Math.round(st.volBoost * 100)}%`;
    }
    if (ui.speedBtns) {
      const speeds = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];
      ui.speedBtns.forEach((b, idx) => b.classList.toggle('active', st.speed === speeds[idx]));
    }
    if (ui.ambDirBtns) {
      const dirKeys = ['ambTop', 'ambRight', 'ambBottom', 'ambLeft'];
      ui.ambDirBtns.forEach((b, idx) => b.classList.toggle('active', st[dirKeys[idx]] !== false));
    }

    syncAmbienceProps();
  }

  function doReset() {
    const hadSpeed = st.speed !== 1;
    st = { ...DEFAULTS };
    if (hadSpeed) { const rv = findVideo(); if (rv) { try { rv.playbackRate = 1; } catch (_) {} } }
    stopAmbience();
    stopElasticEngine();
    commit();
    showToast('Reset All Settings');
  }

  function mount() {
    if (!host) return;
    const fs = document.fullscreenElement;
    const parent = fs && fs.tagName !== 'VIDEO' ? fs : document.documentElement;
    if (host.parentNode !== parent) parent.appendChild(host);
    if (st.ambience) mountAmbience();
    if (st.elastic) mountElastic();
  }

  function wakePlayerControls() {
    try {
      const mp = document.getElementById('movie_player');
      if (mp && typeof mp.wakeUpControls === 'function') {
        mp.wakeUpControls();
      }
    } catch (_) {}
  }

  function reveal() {
    const now = Date.now();
    if (now - lastMove < 120) return;
    lastMove = now;
    try {
      if (!findVideo()) return;
      buildUI();
      mount();
      wakePlayerControls();
      wrap.classList.add('on');
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        if (wrap.matches(':hover')) return reveal();
        wrap.classList.remove('on');
        panel.hidden = true;
      }, 2800);
    } catch (e) { console.error('StreamFill UI', e); }
  }

  // ---------------------------------------------------------------- Listeners
  document.addEventListener('mousemove', reveal, { passive: true, capture: true });
  window.addEventListener('resize', () => { mount(); apply(); });
  document.addEventListener('loadedmetadata', apply, true);
  document.addEventListener('resize', apply, true);
  document.addEventListener('fullscreenchange', () => { mount(); apply(); });
  document.addEventListener('play', apply, true);
  document.addEventListener('playing', apply, true);
  document.addEventListener('seeked', () => {
    if (st.elastic) renderElasticFrame();
    if (st.ambience) renderAmbientFrame();
  }, true);
  document.addEventListener('pause', () => {
    if (st.elastic) renderElasticFrame();
    if (st.ambience) renderAmbientFrame();
  }, true);

  // ---------------------------------------------------------------- Shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.code === 'F11') { e.preventDefault(); goCmd('fullscreen'); return; }
    if (!e.altKey || e.ctrlKey || e.metaKey) return;

    let handled = true;
    switch (e.code) {
      case KEYS.fill:
        st.zoomFill = !st.zoomFill;
        if (st.zoomFill) { st.elastic = false; st.cropIdx = 0; }
        commit();
        showToast(st.zoomFill ? 'Zoom to Fill ON' : 'Zoom: Off');
        break;
      case KEYS.elastic:
        if (!st.elastic && drmBlock()) break;
        st.elastic = !st.elastic;
        if (st.elastic) {
          st.zoomFill = false;
          st.cropIdx = 0;
          st.ambience = false;
          stopAmbience();
          startElasticEngine();
        } else {
          stopElasticEngine();
        }
        commit();
        showToast(st.elastic ? `Edge-Elastic ON (Center 1:1, Edges ${st.edgeZone || 220}px)` : 'Elastic Stretch OFF');
        break;
      case KEYS.ambience:
        if (location.hostname.endsWith('hotstar.com')) {
          showToast('Ambient Light is not available on JioHotstar');
          break;
        }
        if (!st.ambience && drmBlock()) break;
        st.ambience = !st.ambience;
        if (st.ambience) {
          st.elastic = false;
          stopElasticEngine();
          startAmbience();
        } else {
          stopAmbience();
        }
        commit();
        showToast(st.ambience ? 'Ambient Light ON' : 'Ambient Light OFF');
        break;
      case KEYS.crop:
        st.cropIdx = (st.cropIdx + 1) % CROP_MODES.length;
        if (st.cropIdx > 0) { st.zoomFill = false; st.elastic = false; }
        commit();
        showToast(CROP_MODES[st.cropIdx].name);
        break;
      case KEYS.zoomIn:  zoomBy(0.04); break;
      case KEYS.zoomOut: zoomBy(-0.04); break;
      case KEYS.left:    pan(-0.1, 0); break;
      case KEYS.right:   pan(0.1, 0); break;
      case KEYS.up:      pan(0, -0.1); break;
      case KEYS.down:    pan(0, 0.1); break;
      case KEYS.reset:   doReset(); break;
      case KEYS.home:    goCmd('home'); break;
      default:
        handled = false;
    }

    if (!handled) return;
    e.preventDefault();
    e.stopPropagation();
    reveal();
  }, true);

  if (st.ambience) {
    setTimeout(startAmbience, 700);
  }
})();