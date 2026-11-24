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
    ambBlur: 55,
    ambSat: 1.7,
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

  // ---------------------------------------------------------------- Dual-Wing Edge-Elastic Engine
  // Keeps the native <video> 100% visible and untouched in the center (1:1), while two side-wing
  // canvases cover the left & right black bars with smoothly stretched outer 200px video edges.
  let leftWing = null, leftCtx = null, rightWing = null, rightCtx = null;
  let elastLoopId = 0, lastElastDraw = 0, elastKey = '';

  function ensureElasticDOM() {
    if (leftWing && leftWing.parentNode && rightWing && rightWing.parentNode) return;

    if (!leftWing) {
      leftWing = document.createElement('canvas');
      leftWing.id = '__sf_left_wing';
      leftWing.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none;z-index:2;display:none;';
      leftCtx = leftWing.getContext('2d', { alpha: false });
    }
    if (!rightWing) {
      rightWing = document.createElement('canvas');
      rightWing.id = '__sf_right_wing';
      rightWing.style.cssText = 'position:absolute;top:0;pointer-events:none;z-index:2;display:none;';
      rightCtx = rightWing.getContext('2d', { alpha: false });
    }
  }

  function mountElastic() {
    ensureElasticDOM();
    const v = findVideo();
    if (!v) return;
    const fs = document.fullscreenElement;
    const targetParent = fs || document.getElementById('movie_player') || v.closest('#player') || v.parentElement;
    if (targetParent) {
      const pos = getComputedStyle(targetParent).position;
      if (pos === 'static') targetParent.style.setProperty('position', 'relative', 'important');
      if (leftWing.parentNode !== targetParent) targetParent.appendChild(leftWing);
      if (rightWing.parentNode !== targetParent) targetParent.appendChild(rightWing);
    }
  }

  function renderElasticFrame() {
    const v = findVideo();
    if (!v || v.readyState < 2 || !v.videoWidth || !v.videoHeight) return;
    // A paused video only needs redrawing when something changed (time, size, edge width, picture).
    const ekey = [v.currentTime, v.videoWidth, window.innerWidth, window.innerHeight, st.edgeZone, st.bright, st.contrast, st.sat].join('|');
    if (v.paused && ekey === elastKey) return;
    elastKey = ekey;
    if (v.mediaKeys) {
      if (leftWing) leftWing.style.display = 'none';
      if (rightWing) rightWing.style.display = 'none';
      return;
    }

    mountElastic();
    const box = visibleBox(v);
    const Wp = box.w;
    const Hp = box.h;
    if (!Wp || !Hp) return;

    const Vw = v.videoWidth;
    const Vh = v.videoHeight;
    const videoAspect = Vw / Vh;
    const boxAspect = Wp / Hp;

    let Dw = Wp, Dh = Hp;
    let padX = 0, padY = 0;
    if (videoAspect <= boxAspect) {
      Dh = Hp;
      Dw = Hp * videoAspect;
      padX = Math.round((Wp - Dw) / 2);
    } else {
      Dw = Wp;
      Dh = Wp / videoAspect;
      padY = Math.round((Hp - Dh) / 2);
    }

    // If no side black bars, hide wings
    if (padX < 4) {
      leftWing.style.display = 'none';
      rightWing.style.display = 'none';
      return;
    }

    // Size & position the left and right wing canvases over the black bars
    if (leftWing.width !== padX || leftWing.height !== Hp) {
      leftWing.width = padX;
      leftWing.height = Hp;
      leftWing.style.width = padX + 'px';
      leftWing.style.height = Hp + 'px';
    }
    leftWing.style.left = '0px';
    leftWing.style.top = padY + 'px';
    leftWing.style.display = 'block';

    const rightStartX = padX + Math.round(Dw);
    const rightBarWidth = Math.max(0, Wp - rightStartX);
    if (rightWing.width !== rightBarWidth || rightWing.height !== Hp) {
      rightWing.width = rightBarWidth;
      rightWing.height = Hp;
      rightWing.style.width = rightBarWidth + 'px';
      rightWing.style.height = Hp + 'px';
    }
    rightWing.style.left = rightStartX + 'px';
    rightWing.style.top = padY + 'px';
    rightWing.style.display = 'block';

    try {
      const filterStr = filtersOn() ? `brightness(${st.bright}) contrast(${st.contrast}) saturate(${st.sat})` : 'none';
      leftCtx.filter = filterStr;
      rightCtx.filter = filterStr;

      // Outer edge zone in video source pixels (default 200px scaled)
      const scaleFactor = Vw / Dw;
      let E = (st.edgeZone || 200) * scaleFactor;
      if (E * 2 > Vw * 0.5) E = Vw * 0.25;

      const N = 12; // 12-strip smooth acceleration

      // 1. LEFT WING: stretches the first E pixels across the left black bar [0, padX]
      for (let i = 0; i < N; i++) {
        const u0 = i / N;
        const u1 = (i + 1) / N;
        const sx0 = u0 * E;
        const sx1 = u1 * E;
        const sw = sx1 - sx0;

        // Smooth curve: maximum stretch at outer edge, matches 1:1 where it meets the video
        const du0 = Math.pow(u0, 1.4);
        const du1 = Math.pow(u1, 1.4);
        const dx0 = du0 * padX;
        const dx1 = du1 * padX;
        const dw = dx1 - dx0;

        leftCtx.drawImage(v, sx0, 0, sw, Vh, dx0, 0, dw, Dh);
      }

      // 2. RIGHT WING: stretches the last E pixels across the right black bar [0, rightBarWidth]
      const rightSrcStartX = Vw - E;
      for (let i = 0; i < N; i++) {
        const u0 = i / N;
        const u1 = (i + 1) / N;
        const sx0 = rightSrcStartX + (u0 * E);
        const sx1 = rightSrcStartX + (u1 * E);
        const sw = sx1 - sx0;

        const du0 = 1 - Math.pow(1 - u0, 1.4);
        const du1 = 1 - Math.pow(1 - u1, 1.4);
        const dx0 = du0 * rightBarWidth;
        const dx1 = du1 * rightBarWidth;
        const dw = dx1 - dx0;

        rightCtx.drawImage(v, sx0, 0, sw, Vh, dx0, 0, dw, Dh);
      }
    } catch (_) {}
  }

  function elasticLoop(now) {
    if (!st.elastic) {
      stopElasticEngine();
      return;
    }
    if (now - lastElastDraw >= 15) { // 60 fps
      lastElastDraw = now;
      renderElasticFrame();
    }
    elastLoopId = requestAnimationFrame(elasticLoop);
  }

  function startElasticEngine() {
    elastKey = '';
    ensureElasticDOM();
    mountElastic();
    const v = findVideo();
    if (v) v.style.opacity = '1'; // ALWAYS keep the real video 100% visible
    if (!elastLoopId) elastLoopId = requestAnimationFrame(elasticLoop);
  }

  function stopElasticEngine() {
    elastKey = '';
    if (leftWing) leftWing.style.display = 'none';
    if (rightWing) rightWing.style.display = 'none';
    const v = findVideo();
    if (v) v.style.opacity = '1';
    if (elastLoopId) { cancelAnimationFrame(elastLoopId); elastLoopId = 0; }
  }

  // ---------------------------------------------------------------- Apply Video Transforms
  function apply() {
    keepAlive();
    syncUI();
    const v = findVideo();
    if (!v) return;

    if (st.elastic) {
      startElasticEngine();
      if (touchedT) {
        v.style.removeProperty('transform');
        v.style.removeProperty('transform-origin');
        touchedT = false;
      }
      return;
    } else {
      stopElasticEngine();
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
        const base = Math.max(1.3125, BW / pw, BH / ph) * st.fine;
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

  // ---------------------------------------------------------------- Ambient light
  // A blurred, stretched copy of the picture fills the black bars around the video.
  // It is placed ON TOP of the player's black background (the same way the Elastic wings are,
  // which is known to show up) with the picture area cut out, so it can never cover the video.
  // It does not change any of the site's own CSS.
  let ambHost = null, ambCanvas = null, ambCtx = null, ambLoopId = 0, lastAmbDraw = 0, ambKey = '';

  function ensureAmbienceDOM() {
    if (ambHost) return;
    ambHost = document.createElement('div');
    ambHost.id = '__sf_ambience_layer';
    ambHost.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:2;overflow:hidden;display:none;';
    ambCanvas = document.createElement('canvas');
    ambCanvas.width = 48;
    ambCanvas.height = 27;
    ambCanvas.style.cssText = 'position:absolute;left:-12%;top:-12%;width:124%;height:124%;';
    ambHost.appendChild(ambCanvas);
    ambCtx = ambCanvas.getContext('2d', { alpha: false });
    syncAmbienceProps();
  }

  function mountAmbience() {
    ensureAmbienceDOM();
    const v = findVideo();
    if (!v) return null;
    const fs = document.fullscreenElement;
    const parent = (fs && fs.tagName !== 'VIDEO' ? fs : null) ||
                   document.getElementById('movie_player') || v.closest('#player') || v.parentElement;
    if (!parent) return null;
    if (getComputedStyle(parent).position === 'static') parent.style.setProperty('position', 'relative', 'important');
    if (ambHost.parentNode !== parent) parent.appendChild(ambHost);
    return parent;
  }

  function renderAmbientFrame() {
    const v = findVideo();
    if (!v || v.readyState < 2 || !v.videoWidth || !v.videoHeight || !ambCtx) return;
    if (v.mediaKeys || st.elastic) { ambHost.style.display = 'none'; return; } // DRM, or Elastic already fills the bars
    const parent = mountAmbience();
    if (!parent) return;
    const pr = parent.getBoundingClientRect(), vr = v.getBoundingClientRect();
    const W = pr.width, H = pr.height;
    if (!W || !H || !vr.width || !vr.height) return;

    // The picture rectangle in the parent's coordinates (the <video> element may be letterboxed itself).
    const a = v.videoWidth / v.videoHeight;
    let pw = vr.width, ph = vr.height;
    if (a > vr.width / vr.height) ph = vr.width / a; else pw = vr.height * a;
    const x0 = vr.left - pr.left + (vr.width - pw) / 2;
    const y0 = vr.top - pr.top + (vr.height - ph) / 2;
    const x1 = x0 + pw, y1 = y0 + ph;

    // No black bars (for example a 16:9 video in a 16:9 player) means nothing to fill.
    if (!(x0 > 4 || y0 > 4 || W - x1 > 4 || H - y1 > 4)) { ambHost.style.display = 'none'; return; }

    const r = (n) => Math.round(n * 100) / 100;
    const key = [r(v.currentTime), r(W), r(H), r(x0), r(y0), r(x1), r(y1), st.ambBlur, st.ambSat, st.ambIntensity].join('|');
    if (v.paused && key === ambKey && ambHost.style.display === 'block') return; // paused: redraw only on change
    ambKey = key;

    // Cut the picture area out of the glow layer.
    ambHost.style.setProperty('clip-path',
      `polygon(evenodd, 0 0, ${W}px 0, ${W}px ${H}px, 0 ${H}px, 0 0, ${x0}px ${y0}px, ${x1}px ${y0}px, ${x1}px ${y1}px, ${x0}px ${y1}px, ${x0}px ${y0}px)`);
    ambHost.style.display = 'block';
    try { ambCtx.drawImage(v, 0, 0, ambCanvas.width, ambCanvas.height); }
    catch (_) { ambHost.style.display = 'none'; }
  }

  function ambientLoop(now) {
    if (!st.ambience) { stopAmbience(); return; }
    if (now - lastAmbDraw >= 50) { // about 20 fps: the glow changes slowly, and the blur is the costly part
      lastAmbDraw = now;
      try { renderAmbientFrame(); } catch (_) {}
    }
    ambLoopId = requestAnimationFrame(ambientLoop);
  }

  function startAmbience() {
    ambKey = '';
    ensureAmbienceDOM();
    if (!ambLoopId) ambLoopId = requestAnimationFrame(ambientLoop);
  }

  function stopAmbience() {
    if (ambHost) ambHost.style.display = 'none';
    if (ambLoopId) { cancelAnimationFrame(ambLoopId); ambLoopId = 0; }
  }

  function syncAmbienceProps() {
    if (!ambCanvas) return;
    ambCanvas.style.filter = `blur(${st.ambBlur}px) saturate(${st.ambSat}) brightness(${st.ambIntensity})`;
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
      gap: 12px;
      min-width: 440px;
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
    ui.elasticBtn = btn('Elastic: Off', 'Elastic Stretch: stretch only the outer 200px edges while keeping center 1:1 untouched (Alt+E). Scroll: adjust edge width.', () => {
      if (!st.elastic && drmBlock()) return;
      st.elastic = !st.elastic;
      if (st.elastic) {
        st.zoomFill = false;
        st.cropIdx = 0;
        startElasticEngine();
      } else {
        stopElasticEngine();
      }
      commit();
      showToast(st.elastic ? `Edge-Elastic ON (Center 1:1, Edges ${st.edgeZone || 200}px)` : 'Elastic Stretch OFF');
    });
    ui.elasticBtn.addEventListener('wheel', (e) => {
      e.preventDefault();
      st.edgeZone = clamp((st.edgeZone || 200) + (e.deltaY < 0 ? 25 : -25), 80, 500);
      commit();
      showToast(`Edge Zone: ${st.edgeZone}px`);
    }, { passive: false });

    // 5. Ambient Light Toggle
    ui.ambBtn = btn('Ambience: Off', 'Toggle Full Screen Ambient Light (Alt+A)', () => {
      if (!st.ambience && drmBlock()) return;
      st.ambience = !st.ambience;
      if (st.ambience) startAmbience(); else stopAmbience();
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
      ambBlur: makeSlider('Ambience Spread', 'ambBlur', 20, 100, 5, v => `${v}px`),
      edgeZone: makeSlider('Elastic Edge', 'edgeZone', 80, 500, 10, v => `${v}px`),
    };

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
      el('div', { className: 'panel-section-title', style: 'margin-top:4px;', textContent: 'Ambient Light Controls' }),
      ui.sliders.ambIntensity.row,
      ui.sliders.ambBlur.row,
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
  }

  function reveal() {
    const now = Date.now();
    if (now - lastMove < 120) return;
    lastMove = now;
    try {
      if (!findVideo()) return;
      buildUI();
      mount();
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
          startElasticEngine();
        } else {
          stopElasticEngine();
        }
        commit();
        showToast(st.elastic ? `Edge-Elastic ON (Center 1:1, Edges ${st.edgeZone || 200}px)` : 'Elastic Stretch OFF');
        break;
      case KEYS.ambience:
        if (!st.ambience && drmBlock()) break;
        st.ambience = !st.ambience;
        if (st.ambience) startAmbience(); else stopAmbience();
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