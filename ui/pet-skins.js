(() => {
  'use strict';

  const activeCleanups = new WeakMap();

  const SWARM_STAR_COLORS = [
    '#38bdf8',
    '#818cf8',
    '#c084fc',
    '#f472b6',
    '#fbbf24',
    '#34d399',
  ];

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function escAttr(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function getPackRawMap(pack) {
    return pack?.poses || pack?.states || pack?.assets || {};
  }

  function resolveAssetUrl(pack, file, stateKey = 'idle') {
    if (!file && pack?.assetUrls) {
      const direct =
        pack.assetUrls[stateKey] ||
        (stateKey === 'tool' ? pack.assetUrls.working || pack.assetUrls.thinking : null) ||
        pack.assetUrls.idle ||
        Object.values(pack.assetUrls)[0];
      if (direct) return direct;
    }
    if (!file) return '';
    if (/^(https?:|data:|blob:|\/)/.test(file)) return file;
    const id = encodeURIComponent(pack?.id || 'gemini-neko-tan');
    const cleanFile = String(file).replace(/^\/+/, '');
    return `/api/pet-asset?id=${id}&file=${encodeURIComponent(cleanFile)}`;
  }

  function getGeminiStarFallbackSvg(accentColor = '#6366f1') {
    const color = escAttr(accentColor || '#6366f1');
    return `
<svg class="pet-svg skin-gemini-fallback" viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-label="GemiPulse Star">
  <defs>
    <linearGradient id="gpStarGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#38bdf8" />
      <stop offset="55%" stop-color="${color}" />
      <stop offset="100%" stop-color="#c084fc" />
    </linearGradient>
  </defs>
  <path class="pet-body-group" d="M32 6 C35 23 41 29 58 32 C41 35 35 41 32 58 C29 41 23 35 6 32 C23 29 29 23 32 6 Z" fill="url(#gpStarGrad)" />
</svg>`;
  }

  function sanitizeHexColor(color, fallback = '#38bdf8') {
    return typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color.trim()) ? color.trim() : fallback;
  }

  function createFourPointStarSvg(color) {
    const c = escAttr(sanitizeHexColor(color, '#38bdf8'));
    return `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M12 1.5 C13.4 8.6 15.4 10.6 22.5 12 C15.4 13.4 13.4 15.4 12 22.5 C10.6 15.4 8.6 13.4 1.5 12 C8.6 10.6 10.6 8.6 12 1.5 Z" fill="${c}"/></svg>`;
  }

  function createSweatDropSvg() {
    return `<svg viewBox="0 0 14 18" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M7 1 C7 1 12.5 8.2 12.5 11.8 C12.5 14.9 10 17 7 17 C4 17 1.5 14.9 1.5 11.8 C1.5 8.2 7 1 7 1 Z" fill="#38bdf8" stroke="#bae6fd" stroke-width="1"/></svg>`;
  }

  function destroy(container) {
    if (!container) return;
    const prev = activeCleanups.get(container);
    if (typeof prev === 'function') {
      try { prev(); } catch {}
    }
    activeCleanups.delete(container);
  }

  function getFallbackChain(state) {
    switch (state) {
      case 'tool':
        return ['tool', 'working', 'thinking', 'idle'];
      case 'working':
        return ['working', 'tool', 'thinking', 'idle'];
      case 'swarm':
        return ['swarm', 'cheer', 'thinking', 'happy', 'idle'];
      case 'high_burn':
        return ['high_burn', 'thinking', 'dizzy', 'idle'];
      case 'rest':
        return ['rest', 'stretch', 'sit', 'idle'];
      case 'done':
        return ['done', 'cheer', 'happy', 'idle'];
      case 'waiting_user':
        return ['waiting_user', 'wave', 'look', 'thinking', 'idle'];
      case 'error_halted':
        return ['error_halted', 'dizzy', 'thinking', 'idle'];
      case 'pat':
        return ['pat', 'happy', 'idle'];
      case 'dizzy':
        return ['dizzy', 'thinking', 'idle'];
      case 'drag':
        return ['drag', 'wave', 'cheer', 'happy', 'idle'];
      case 'walk':
        return ['walk1', 'walk', 'walk2', 'idle'];
      case 'peek':
        return ['peek', 'idle'];
      case 'peek_blink':
        return ['peek_blink', 'peek', 'idle2', 'idle'];
      case 'peek_bottom':
        return ['peek_bottom', 'peek', 'idle'];
      case 'peek_bottom_blink':
        return ['peek_bottom_blink', 'peek_bottom', 'peek_blink', 'idle2', 'idle'];
      case 'peek_top':
        return ['peek_top', 'peek', 'idle'];
      case 'peek_top_blink':
        return ['peek_top_blink', 'peek_top', 'peek_blink', 'idle2', 'idle'];
      case 'top_pull':
        return ['top_pull', 'drag', 'dizzy', 'idle'];
      case 'hop':
        return ['hop', 'cheer', 'happy', 'idle'];
      case 'yawn':
        return ['yawn', 'stretch', 'sleep', 'idle'];
      case 'look':
        return ['look', 'thinking', 'wave', 'idle'];
      case 'sleep':
        return ['sleep', 'sit', 'idle'];
      default:
        return [state || 'idle', 'idle'];
    }
  }

  const alphaBoundsCache = new Map();

  function computeImageAlphaBounds(url) {
    if (!url) return Promise.resolve(null);
    if (alphaBoundsCache.has(url)) return Promise.resolve(alphaBoundsCache.get(url));
    return new Promise((resolve) => {
      const probe = new Image();
      probe.crossOrigin = 'anonymous';
      probe.onload = () => {
        try {
          const w = Math.min(128, Math.max(16, probe.naturalWidth || 96));
          const h = Math.min(128, Math.max(16, probe.naturalHeight || 96));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(probe, 0, 0, w, h);
          const data = ctx.getImageData(0, 0, w, h).data;
          let minX = w, maxX = -1, minY = h, maxY = -1;
          for (let py = 0; py < h; py++) {
            for (let px = 0; px < w; px++) {
              if (data[(py * w + px) * 4 + 3] > 24) {
                if (px < minX) minX = px;
                if (px > maxX) maxX = px;
                if (py < minY) minY = py;
                if (py > maxY) maxY = py;
              }
            }
          }
          if (maxX >= minX && maxY >= minY) {
            const ratios = {
              left: minX / w,
              right: (maxX + 1) / w,
              top: minY / h,
              bottom: (maxY + 1) / h,
            };
            alphaBoundsCache.set(url, ratios);
            resolve(ratios);
            return;
          }
        } catch {}
        resolve(null);
      };
      probe.onerror = () => resolve(null);
      probe.src = url;
    });
  }

  function hasPose(pack, poseKey) {
    if (!pack || !poseKey) return false;
    if (pack.assetUrls && pack.assetUrls[poseKey]) return true;
    const raw = getPackRawMap(pack);
    return Boolean(raw && raw[poseKey]);
  }

  function pickImageSrc(pack, state) {
    const chain = getFallbackChain(state);
    const urlMap = pack?.assetUrls || {};
    if (Object.keys(urlMap).length > 0) {
      for (const candidate of chain) {
        if (urlMap[candidate]) return urlMap[candidate];
      }
      const firstUrl = Object.values(urlMap)[0];
      if (firstUrl) return firstUrl;
    }

    const rawMap = getPackRawMap(pack);
    if (rawMap && Object.keys(rawMap).length > 0) {
      for (const candidate of chain) {
        if (rawMap[candidate]) return resolveAssetUrl(pack, rawMap[candidate], candidate);
      }
      const firstFile = Object.values(rawMap)[0];
      if (firstFile) return resolveAssetUrl(pack, firstFile, state);
    }

    const singleFile =
      pack?.previewUrl ||
      pack?.image ||
      pack?.asset ||
      pack?.file;

    return singleFile
      ? resolveAssetUrl(pack, singleFile, 'idle')
      : `/api/pet-asset?id=${encodeURIComponent(pack?.id || 'gemini-neko-tan')}&file=idle.png`;
  }

  function preloadPackAssets(pack) {
    const urls = new Set();
    if (pack?.assetUrls && typeof pack.assetUrls === 'object') {
      for (const u of Object.values(pack.assetUrls)) {
        if (typeof u === 'string' && u) urls.add(u);
      }
    }
    const rawMap = getPackRawMap(pack);
    if (rawMap && typeof rawMap === 'object') {
      for (const [k, f] of Object.entries(rawMap)) {
        if (typeof f === 'string' && f) {
          urls.add(resolveAssetUrl(pack, f, k));
        }
      }
    }
    const cache = [];
    for (const url of urls) {
      const pre = new Image();
      pre.src = url;
      cache.push(pre);
    }
    return cache;
  }

  function createFxLayers(rigEl, propHostEl = rigEl) {
    const halo = document.createElement('span');
    halo.className = 'pet-hd-halo';
    halo.setAttribute('aria-hidden', 'true');

    const fx = document.createElement('div');
    fx.className = 'pet-hd-fx';
    fx.setAttribute('aria-hidden', 'true');

    const blush = document.createElement('div');
    blush.className = 'pet-hd-blush';

    const sweat = document.createElement('span');
    sweat.className = 'pet-hd-sweat';
    sweat.innerHTML = createSweatDropSvg();

    const dizzyCrown = document.createElement('div');
    dizzyCrown.className = 'pet-dizzy-crown';
    const dizzyRing = document.createElement('div');
    dizzyRing.className = 'pet-dizzy-ring';
    for (let i = 0; i < 3; i++) {
      const st = document.createElement('span');
      st.className = 'pet-dizzy-star';
      st.textContent = '✦';
      dizzyRing.appendChild(st);
    }
    dizzyCrown.appendChild(dizzyRing);

    const sparkA = document.createElement('span');
    sparkA.className = 'pet-hd-spark pet-hd-spark-a';
    sparkA.textContent = '✦';

    const sparkB = document.createElement('span');
    sparkB.className = 'pet-hd-spark pet-hd-spark-b';
    sparkB.textContent = '✦';

    const zzz = document.createElement('span');
    zzz.className = 'pet-hd-zzz';
    zzz.textContent = 'Zzz';

    const particleLayer = document.createElement('div');
    particleLayer.className = 'pet-particle-layer';
    particleLayer.setAttribute('aria-hidden', 'true');

    const propLayer = document.createElement('div');
    propLayer.className = 'pet-prop-layer';
    propLayer.setAttribute('aria-hidden', 'true');

    fx.append(blush, sweat, dizzyCrown, sparkA, sparkB, zzz);
    rigEl.append(halo, fx, particleLayer);
    (propHostEl || rigEl).appendChild(propLayer);

    return { halo, fx, propLayer, particleLayer };
  }

  function buildPropOverlayMarkup(propId) {
    switch (propId) {
      case 'cache_halo':
        return '<span class="pet-prop-item prop-cache-halo" aria-hidden="true"><svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="52" fill="none" stroke="rgba(56,189,248,0.68)" stroke-width="2.2" stroke-dasharray="10 7"/></svg></span>';
      case 'swarm_crown':
        return '<span class="pet-prop-item prop-swarm-crown" aria-hidden="true"><svg viewBox="0 0 32 22"><path d="M3 18 L6 6 L12 12 L16 3 L20 12 L26 6 L29 18 Z" fill="#fbbf24" stroke="#92400e" stroke-width="1.4" stroke-linejoin="round"/><circle cx="16" cy="13.5" r="2" fill="#38bdf8"/></svg></span>';
      case 'night_coffee':
        return '<span class="pet-prop-item prop-night-coffee" aria-hidden="true"><svg viewBox="0 0 28 28"><path d="M6 11 H20 V19 C20 22 17.5 24 13 24 C8.5 24 6 22 6 19 Z" fill="#fef3c7" stroke="#92400e" stroke-width="1.5"/><path d="M20 13 H22.5 C24 13 24.5 14 24.5 15.5 C24.5 17 24 18 22.5 18 H20" fill="none" stroke="#92400e" stroke-width="1.5"/><path d="M10 8 Q11 5.5 10 4 M15 8 Q16 5.5 15 4" fill="none" stroke="rgba(251,191,36,0.9)" stroke-width="1.4" stroke-linecap="round"/></svg></span>';
      case 'compact_star':
        return '<span class="pet-prop-item prop-compact-star" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 2 C13.5 8.5 15.5 10.5 22 12 C15.5 13.5 13.5 15.5 12 22 C10.5 15.5 8.5 13.5 2 12 C8.5 10.5 10.5 8.5 12 2 Z" fill="#c084fc" stroke="#ffffff" stroke-width="1.2"/></svg></span>';
      default:
        return '';
    }
  }

  function buildWeatherOverlayMarkup(condition) {
    if (condition === 'rain' || condition === 'storm') {
      return '<span class="pet-weather-umbrella" aria-hidden="true"><svg viewBox="0 0 56 36"><path d="M6 22 C8 8 18 3 28 3 C38 3 48 8 50 22 Q43 18 36 22 Q28 18 20 22 Q13 18 6 22 Z" fill="rgba(56,189,248,0.42)" stroke="rgba(186,230,253,0.92)" stroke-width="1.6"/><path d="M28 20 V31 C28 33.5 25 34.5 23.5 33" fill="none" stroke="#cbd5e1" stroke-width="1.8" stroke-linecap="round"/></svg></span>';
    }
    if (condition === 'snow') {
      return '<span class="pet-weather-snow" aria-hidden="true"><i>❄</i><i>✦</i><i>❄</i></span>';
    }
    return '';
  }

  function createOverlayController(rigEl, propLayer) {
    let lastSig = '';
    return function setVisualOverlays(opts = {}) {
      if (!rigEl || !propLayer) return;
      const props = Array.isArray(opts.equippedProps) ? opts.equippedProps.slice(0, 2) : [];
      const weather = typeof opts.weatherCondition === 'string' ? opts.weatherCondition : 'none';
      const circadian = typeof opts.circadianPhase === 'string' ? opts.circadianPhase : 'off';
      const sig = `${props.join(',')}|${weather}|${circadian}`;
      if (sig === lastSig) return;
      lastSig = sig;
      rigEl.dataset.circadian = circadian;
      const html = props.map(buildPropOverlayMarkup).join('') + buildWeatherOverlayMarkup(weather);
      propLayer.innerHTML = html;
    };
  }

  /**
   * Shared 60fps Hooke Spring-Damper Rig + 3D Orbiting Swarm Stars + Particle Emitter.
   * Volume-preserving Squash & Stretch anchored at feet (50% 93%):
   *   scaleY = 1 + sTotal
   *   scaleX = 1 / Math.max(0.74, Math.min(1.32, scaleY))
   */
  function createSpringMotionEngine({ container, rigEl, dangleEl, fxEl, particleLayer, onWalkStepIndex }) {
    const stageEl = container.closest('.pet-stage');

    // Spring channels: squash (s), vertical offset px (y), body tilt deg (rot), collar dangle deg (dangle)
    let s = 0;
    let sv = 0;
    let y = 0;
    let yv = 0;
    let rot = 0;
    let rotv = 0;
    let dangle = 0;
    let danglev = 0;

    // Smoothed gaze & external targets
    let gazeTargetX = 0;
    let gazeTargetY = 0;
    let gazeX = 0;
    let gazeY = 0;
    let idleTiltDeg = 0;
    let dragVelTilt = 0;

    // Gait & orientation state
    let currentMood = 'idle';
    let facingDir = stageEl && stageEl.classList.contains('is-flipped') ? -1 : 1;
    let walkDistPx = 0;
    let walkVx = 0;
    let lastNativeStepMs = 0;
    let isDizzy = false;
    let isToolBurst = false;
    let tokPerSec = 0;

    // 3D Orbiting swarm stars (F03: model-colored per subagent node)
    let targetSwarmCount = 0;
    let orbitStarColors = [];
    let orbitPhase = 0;
    const orbitStars = [];

    // Timing & suspension guardrails
    let breathPhase = Math.random() * Math.PI * 2;
    let danglePhase = 0;
    let rafId = 0;
    let lastFrameMs = 0;
    let destroyed = false;
    let hostSuspended = Boolean(window.__agyIsSuspended);

    function isPaused() {
      return destroyed || hostSuspended || document.hidden;
    }

    function syncOrbitStarPool() {
      while (orbitStars.length < targetSwarmCount) {
        const idx = orbitStars.length;
        const c = orbitStarColors[idx] || SWARM_STAR_COLORS[idx % SWARM_STAR_COLORS.length];
        const el = document.createElement('span');
        el.className = 'pet-orbit-star';
        el.dataset.starColor = c;
        el.style.color = c;
        el.innerHTML = createFourPointStarSvg(c);
        rigEl.insertBefore(el, fxEl);
        orbitStars.push(el);
      }
      while (orbitStars.length > targetSwarmCount) {
        const el = orbitStars.pop();
        if (el) el.remove();
      }
      for (let i = 0; i < orbitStars.length; i++) {
        const nextC = orbitStarColors[i] || SWARM_STAR_COLORS[i % SWARM_STAR_COLORS.length];
        if (orbitStars[i].dataset.starColor !== nextC) {
          orbitStars[i].dataset.starColor = nextC;
          orbitStars[i].style.color = nextC;
          orbitStars[i].innerHTML = createFourPointStarSvg(nextC);
        }
      }
    }

    function stepPhysics(nowMs) {
      rafId = 0;
      if (isPaused()) {
        lastFrameMs = 0;
        return;
      }

      const dt = lastFrameMs > 0 ? Math.min(0.034, Math.max(0.001, (nowMs - lastFrameMs) / 1000)) : (1 / 60);
      lastFrameMs = nowMs;

      // Fallback displacement walk in standalone preview ONLY (never inside macOS native app!)
      const isNativeHost = Boolean(window.webkit?.messageHandlers?.petBridge);
      if (!isNativeHost && currentMood === 'walk' && nowMs - lastNativeStepMs > 220) {
        const fallbackSpeed = 58;
        const dx = fallbackSpeed * dt;
        walkDistPx += dx;
        walkVx = facingDir * fallbackSpeed;
        if (onWalkStepIndex) {
          onWalkStepIndex(Math.floor(walkDistPx / 14) % 4);
        }
      } else if (isNativeHost && currentMood === 'walk' && nowMs - lastNativeStepMs > 120) {
        walkVx *= Math.pow(0.05, dt * 12);
        if (Math.abs(walkVx) < 0.4) walkVx = 0;
      } else if (currentMood !== 'walk') {
        walkVx *= Math.pow(0.08, dt * 10);
        if (Math.abs(walkVx) < 0.4) walkVx = 0;
      }

      // Organic breathing & mood cadence (thinking breath scales smoothly with tokPerSec!)
      const isDragging = currentMood === 'drag';
      const isPeeking =
        currentMood === 'peek' ||
        currentMood === 'peek_bottom' ||
        currentMood === 'peek_top';
      const isWalking = currentMood === 'walk' && Math.abs(walkVx) > 1.5;
      const isBouncyJoy =
        currentMood === 'happy' ||
        currentMood === 'cheer' ||
        currentMood === 'done' ||
        currentMood === 'wave' ||
        currentMood === 'hop';

      const breathFreq =
        currentMood === 'sleep' ? 1.15 :
        currentMood === 'rest' ? 1.35 :
        isPeeking ? 1.65 :
        currentMood === 'thinking' ? (1.95 + clamp(tokPerSec / 90, 0, 1.35)) :
        currentMood === 'high_burn' ? 3.2 :
        isBouncyJoy ? 4.4 : 1.95;

      breathPhase = (breathPhase + dt * breathFreq) % (Math.PI * 200);

      let sBreath = 0;
      let yBreath = 0;
      if (!isDragging && !isWalking) {
        if (currentMood === 'sleep') {
          sBreath = Math.sin(breathPhase) * 0.022;
          yBreath = -Math.sin(breathPhase) * 1.1;
        } else if (currentMood === 'rest') {
          sBreath = 0.03 + Math.sin(breathPhase) * 0.028;
          yBreath = -2.2 - Math.sin(breathPhase) * 1.8;
        } else if (isPeeking) {
          sBreath = Math.sin(breathPhase) * 0.015;
          yBreath = (currentMood === 'peek_bottom' || currentMood === 'peek_top')
            ? 0
            : -Math.sin(breathPhase) * 1.5;
        } else if (isBouncyJoy) {
          const hopWave = Math.abs(Math.sin(breathPhase));
          sBreath = (hopWave - 0.35) * 0.045;
          yBreath = -hopWave * 5.2;
        } else {
          sBreath = Math.sin(breathPhase) * 0.016;
          yBreath = -Math.sin(breathPhase) * 1.6;
        }
      }

      // Velocity-coupled footstep bob & contact squash strictly from walkDistPx (zero phase drift!)
      let yWalkBob = 0;
      let sWalk = 0;
      if (isWalking) {
        const speedRatio = clamp(Math.abs(walkVx) / 38, 0, 1);
        const bobWave = 0.5 * (1 - Math.cos(((walkDistPx - 7) / 28) * Math.PI * 2));
        yWalkBob = -bobWave * 3.8 * speedRatio;
        sWalk = (bobWave * 0.036 - 0.018) * speedRatio;
      }

      // Smooth cursor gaze interpolation
      const gazeAlpha = 1 - Math.exp(-11 * dt);
      gazeX += (gazeTargetX - gazeX) * gazeAlpha;
      gazeY += (gazeTargetY - gazeY) * gazeAlpha;

      // Target body lean: cursor gaze (±3.5°) + walk velocity forward lean + idle/peek bob + dizzy wobble
      const gazeLean = (!isDragging && currentMood !== 'sleep' && !isDizzy) ? gazeX * (isPeeking ? 2.2 : 3.5) : 0;
      const velTilt = isWalking ? clamp(walkVx / 85, -1, 1) * 3.2 : 0;
      const dizzyWobble = isDizzy ? Math.sin(nowMs * 0.0095) * 6.2 : 0;
      const toolBobTilt = (currentMood === 'tool' || isToolBurst) ? Math.sin(nowMs * 0.007) * 2.2 : 0;
      const peekMicroBob = isPeeking ? Math.sin(breathPhase * 0.72) * 1.6 : 0;
      const rotTarget = gazeLean + velTilt + idleTiltDeg + dizzyWobble + toolBobTilt + peekMicroBob;

      // Hooke spring-damper integration: Squash & Stretch (k=265, c=18.5)
      const accS = -265 * s - 18.5 * sv;
      sv += accS * dt;
      s += sv * dt;
      if (Math.abs(s) < 0.0002 && Math.abs(sv) < 0.001) { s = 0; sv = 0; }

      // Hooke spring-damper integration: Vertical jump/cushion (k=245, c=19.0)
      const accY = -245 * y - 19.0 * yv;
      yv += accY * dt;
      const prevY = y;
      y += yv * dt;
      if (prevY < -1.5 && y >= 0 && yv > 35) {
        // Convert jump touchdown downward speed into natural foot landing squash!
        sv -= Math.min(1.4, yv * 0.0055);
        y = 0;
        yv *= -0.18;
      }
      y = Math.min(3.5, y);
      if (Math.abs(y) < 0.02 && Math.abs(yv) < 0.08) { y = 0; yv = 0; }

      // Hooke spring-damper integration: Body rotation/lean (k=195, c=17.5)
      const accR = -195 * (rot - rotTarget) - 17.5 * rotv;
      rotv += accR * dt;
      rot += rotv * dt;

      // Collar pendulum dangle when dragging (k=145, c=10.5)
      let dangleTarget = 0;
      let yDragLift = 0;
      if (isDragging) {
        danglePhase += dt * 5.6;
        dangleTarget = dragVelTilt + Math.sin(danglePhase) * 5.2;
        yDragLift = -4.5 + Math.cos(danglePhase) * 1.5;
        dragVelTilt *= Math.pow(0.12, dt * 8);
      } else {
        danglePhase = 0;
        dragVelTilt = 0;
      }
      const accD = -145 * (dangle - dangleTarget) - 10.5 * danglev;
      danglev += accD * dt;
      dangle += danglev * dt;

      // Volume-preserving Squash & Stretch formula anchored at feet (50% 93%)
      const sTotal = s + sBreath + sWalk;
      const scaleY = clamp(1 + sTotal, 0.68, 1.38);
      const scaleX = 1 / Math.max(0.74, Math.min(1.32, scaleY));
      const totalY = y + yBreath + yWalkBob + yDragLift;

      rigEl.style.transform = `translate3d(0px, ${totalY.toFixed(2)}px, 0) rotate(${rot.toFixed(2)}deg) scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)})`;

      if (dangleEl) {
        if (Math.abs(dangle) > 0.04) {
          dangleEl.style.transform = `rotate(${dangle.toFixed(2)}deg)`;
        } else if (dangleEl.style.transform) {
          dangleEl.style.transform = '';
        }
      }

      if (fxEl) {
        if (Math.abs(gazeX) > 0.01 || Math.abs(gazeY) > 0.01) {
          fxEl.style.transform = `translate3d(${(gazeX * 3.4).toFixed(2)}px, ${(gazeY * 2.4).toFixed(2)}px, 0)`;
        } else if (fxEl.style.transform) {
          fxEl.style.transform = '';
        }
      }

      // 3D Elliptical Orbiting Swarm Companion Stars (behind z=1 & in front z=4)
      if (orbitStars.length > 0) {
        orbitPhase = (orbitPhase + dt * (isToolBurst ? 3.1 : 2.15)) % (Math.PI * 200);
        const rx = 56;
        const ry = 17;
        const count = orbitStars.length;
        for (let i = 0; i < count; i++) {
          const theta = orbitPhase + (i * Math.PI * 2) / count;
          const ox = Math.cos(theta) * rx;
          const depth = Math.sin(theta); // -1 (behind) .. +1 (in front)
          const oy = depth * ry - 8 + Math.sin(theta * 2 + i) * 2.5;
          const starScale = 0.68 + (depth + 1) * 0.21;
          const starOpacity = 0.56 + (depth + 1) * 0.22;
          const starEl = orbitStars[i];
          starEl.style.zIndex = depth >= 0 ? '4' : '1';
          starEl.style.opacity = starOpacity.toFixed(2);
          starEl.style.transform = `translate3d(${ox.toFixed(1)}px, ${oy.toFixed(1)}px, 0) scale(${starScale.toFixed(2)}) rotate(${((theta * 45) % 360).toFixed(0)}deg)`;
        }
      }

      rafId = requestAnimationFrame(stepPhysics);
    }

    function ensureRunning() {
      if (!rafId && !isPaused()) {
        lastFrameMs = 0;
        rafId = requestAnimationFrame(stepPhysics);
      }
    }

    function setFlipInternal(nextDir, withAnticipation = true) {
      const d = nextDir < 0 ? -1 : 1;
      if (d !== facingDir) {
        facingDir = d;
        if (stageEl) stageEl.classList.toggle('is-flipped', d < 0);
        if (withAnticipation) {
          // Crisp squash anticipation on turn (Fixes M4 Cardboard Flip)
          s = Math.min(s, -0.15);
          sv -= 0.55;
        }
        ensureRunning();
      }
    }

    function burstParticles(kind = 'stars', count = 5) {
      if (!particleLayer || isPaused()) return;
      const n = clamp(Math.round(count), 1, 14);
      for (let i = 0; i < n; i++) {
        const p = document.createElement('span');
        let cls = 'pet-particle is-star';
        let sym = '✦';
        let x0 = (Math.random() - 0.5) * 26;
        let y0 = -18 + (Math.random() - 0.5) * 14;
        let x1 = x0 + (Math.random() - 0.5) * 54;
        let y1 = y0 - 26 - Math.random() * 28;
        let dur = 680 + Math.round(Math.random() * 280);

        if (kind === 'hearts') {
          const isHeart = i % 2 === 0;
          cls = isHeart ? 'pet-particle is-heart' : 'pet-particle is-star';
          sym = isHeart ? '♥' : '✦';
          x0 = (Math.random() - 0.5) * 38;
          y0 = -36 + (Math.random() - 0.5) * 12;
          x1 = x0 + (Math.random() - 0.5) * 34;
          y1 = y0 - 28 - Math.random() * 24;
          dur = 780 + Math.round(Math.random() * 260);
        } else if (kind === 'dust') {
          cls = i % 3 === 0 ? 'pet-particle is-star' : 'pet-particle is-dust';
          sym = '✦';
          const side = i % 2 === 0 ? 1 : -1;
          x0 = side * (6 + Math.random() * 14);
          y0 = 46 + (Math.random() - 0.5) * 6;
          x1 = x0 + side * (18 + Math.random() * 26);
          y1 = y0 - 8 - Math.random() * 18;
          dur = 520 + Math.round(Math.random() * 200);
        } else if (kind === 'treat') {
          const mod = i % 3;
          cls = mod === 0 ? 'pet-particle is-gold' : (mod === 1 ? 'pet-particle is-heart' : 'pet-particle is-star');
          sym = mod === 1 ? '♥' : '✦';
          const angle = (Math.PI * 2 * i) / n + (Math.random() - 0.5) * 0.35;
          const dist = 28 + Math.random() * 32;
          x0 = (Math.random() - 0.5) * 10;
          y0 = -10 + (Math.random() - 0.5) * 10;
          x1 = x0 + Math.cos(angle) * dist;
          y1 = y0 + Math.sin(angle) * dist - 14;
          dur = 720 + Math.round(Math.random() * 260);
        }

        p.className = cls;
        p.textContent = sym;
        p.style.setProperty('--x0', `${x0.toFixed(1)}px`);
        p.style.setProperty('--y0', `${y0.toFixed(1)}px`);
        p.style.setProperty('--x1', `${x1.toFixed(1)}px`);
        p.style.setProperty('--y1', `${y1.toFixed(1)}px`);
        p.style.setProperty('--dur', `${dur}ms`);
        p.style.setProperty('--rot', `${Math.round((Math.random() - 0.5) * 50)}deg`);
        p.style.setProperty('--sc', (0.85 + Math.random() * 0.45).toFixed(2));
        particleLayer.appendChild(p);
        setTimeout(() => p.remove(), dur + 60);
      }
    }

    const onVisibilityChange = () => {
      if (isPaused()) {
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        lastFrameMs = 0;
      } else {
        ensureRunning();
      }
    };
    const onSuspendEvent = (evt) => {
      hostSuspended = Boolean(evt?.detail?.suspended ?? window.__agyIsSuspended);
      onVisibilityChange();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('agy:suspend-change', onSuspendEvent);

    ensureRunning();

    return {
      setMood(nextMood, withAnticipation = true) {
        const prev = currentMood;
        currentMood = nextMood || 'idle';
        if (withAnticipation && prev !== currentMood && currentMood !== 'walk' && currentMood !== 'drag') {
          if (currentMood === 'happy' || currentMood === 'cheer' || currentMood === 'done') {
            sv += 0.85;
            yv -= 48;
          } else {
            sv -= 0.45;
          }
        }
        ensureRunning();
      },
      stepWalk(dx, vx, dir, dy = 0) {
        lastNativeStepMs = performance.now();
        const d = Number(dir) || 0;
        const numDx = Number(dx) || 0;
        const numDy = Number(dy) || 0;
        const moved = Math.hypot(numDx, numDy);
        if (d !== 0) {
          setFlipInternal(d, true);
        }
        if (d === 0 || moved < 0.05) {
          walkVx = 0;
          ensureRunning();
          return;
        }
        walkDistPx += moved;
        const rawVx = Number(vx) || 0;
        const impliedSpeed = moved * 60;
        const speedMag = Math.max(Math.abs(rawVx), impliedSpeed);
        const speedSign = rawVx !== 0 ? Math.sign(rawVx) : (d < 0 ? -1 : 1);
        walkVx = speedSign * speedMag;
        if (onWalkStepIndex) {
          onWalkStepIndex(Math.floor(walkDistPx / 14) % 4);
        }
        ensureRunning();
      },
      setFlip(flipped, withAnticipation = true) {
        setFlipInternal(flipped ? -1 : 1, withAnticipation);
      },
      setIdleGlanceTilt(deg) {
        idleTiltDeg = clamp(Number(deg) || 0, -5, 5);
        ensureRunning();
      },
      impulse(imp = {}) {
        if (Number.isFinite(imp.s)) s = clamp(s + imp.s, -0.34, 0.34);
        if (Number.isFinite(imp.sv)) sv += imp.sv;
        if (Number.isFinite(imp.y)) y += imp.y;
        if (Number.isFinite(imp.yv)) yv += imp.yv;
        if (Number.isFinite(imp.rot)) rot += imp.rot;
        if (Number.isFinite(imp.rotv)) rotv += imp.rotv;
        if (Number.isFinite(imp.dangle)) dangle += imp.dangle;
        if (Number.isFinite(imp.danglev)) danglev += imp.danglev;
        ensureRunning();
      },
      setDragVelocity(vx) {
        dragVelTilt = clamp(-(Number(vx) || 0) * 0.028, -22, 22);
        ensureRunning();
      },
      setGaze(nx, ny, active) {
        gazeTargetX = active ? clamp(Number(nx) || 0, -1, 1) : 0;
        gazeTargetY = active ? clamp(Number(ny) || 0, -1, 1) : 0;
        ensureRunning();
      },
      setRosyBlush(active) {
        rigEl.classList.toggle('is-blushing', Boolean(active));
      },
      setDizzy(active) {
        isDizzy = Boolean(active);
        rigEl.classList.toggle('is-dizzy', isDizzy);
        ensureRunning();
      },
      setTelemetryFx(meta = {}) {
        isToolBurst = Boolean(meta.isToolBurst);
        tokPerSec = Math.max(0, Number(meta.tokPerSec) || 0);
        rigEl.classList.toggle('is-tool-burst', isToolBurst);
        const haloSpinDur = 6.2 / (1 + clamp(tokPerSec / 75, 0, 1.6));
        rigEl.style.setProperty('--halo-spin-dur', `${haloSpinDur.toFixed(2)}s`);
        const nodes = Array.isArray(meta.activeSubagentNodes) ? meta.activeSubagentNodes : [];
        const subCount = Math.max(Number(meta.activeSubagents) || 0, nodes.length);
        const wantSwarm = subCount > 0 || meta.mood === 'swarm';
        const nextCount = wantSwarm ? Math.min(6, Math.max(1, subCount || 3)) : 0;
        const nextColors = nodes.slice(0, 6).map((n, i) => n?.color || SWARM_STAR_COLORS[i % SWARM_STAR_COLORS.length]);
        const colorsChanged =
          nextColors.length !== orbitStarColors.length ||
          nextColors.some((c, i) => c !== orbitStarColors[i]);
        const prevCount = targetSwarmCount;
        orbitStarColors = nextColors;
        if (nextCount !== targetSwarmCount || colorsChanged) {
          targetSwarmCount = nextCount;
          syncOrbitStarPool();
          if (prevCount > nextCount && prevCount > 0) {
            burstParticles('stars', 4);
          }
        }
        ensureRunning();
      },
      burstParticles,
      setSuspended(flag) {
        hostSuspended = Boolean(flag);
        onVisibilityChange();
      },
      isPaused,
      destroy() {
        destroyed = true;
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        document.removeEventListener('visibilitychange', onVisibilityChange);
        window.removeEventListener('agy:suspend-change', onSuspendEvent);
        while (orbitStars.length) {
          const el = orbitStars.pop();
          if (el) el.remove();
        }
      },
    };
  }

  function renderSpritesheet(container, pack, initialState, opts = {}) {
    const sheet = pack.spritesheet || pack.sheet || {};
    const imgUrl = resolveAssetUrl(pack, sheet.src || sheet.image || pack.image || 'spritesheet.png', 'sheet');
    const fw = Math.max(16, Number(sheet.frameWidth || sheet.width || 96));
    const fh = Math.max(16, Number(sheet.frameHeight || sheet.height || 96));
    const defaultCols = Math.max(1, Number(sheet.framesPerRow || sheet.cols || sheet.columns || 4));
    const totalRows = Math.max(1, Number(sheet.totalRows || sheet.rowsCount || 1));
    const defaultFps = Math.max(1, Number(sheet.fps || 8));
    const rowsMap = sheet.rows || sheet.stateRows || {};
    const frameSequences = sheet.frameSequences && typeof sheet.frameSequences === 'object' ? sheet.frameSequences : null;
    const isPreview = Boolean(opts?.preview);

    // Scale display dimensions cleanly to match built-in pet proportions while keeping Retina crispness
    const targetDisplayW = isPreview
      ? 54
      : (frameSequences ? 96 : Math.min(132, Math.max(64, fw)));
    const displayW = Math.round(targetDisplayW);
    const displayH = Math.max(24, Math.round(displayW * (fh / fw)));

    const rig = document.createElement('div');
    rig.className = 'pet-hd-rig pet-spritesheet-rig';
    if (pack?.id) rig.dataset.petId = pack.id;
    rig.style.setProperty('--pet-accent', pack?.accentColor || '#6366f1');

    const dangleWrap = document.createElement('div');
    dangleWrap.className = 'pet-dangle-wrap';

    const flipWrap = document.createElement('div');
    flipWrap.className = 'pet-flip-target';

    const wrap = document.createElement('div');
    wrap.className = 'pet-spritesheet';
    wrap.style.width = `${displayW}px`;
    wrap.style.height = `${displayH}px`;
    if (isPreview) {
      wrap.style.transform = 'none';
    }
    const safeCssUrl = String(imgUrl || '').replace(/["\\]/g, '\\$&');
    wrap.style.backgroundImage = `url("${safeCssUrl}")`;
    wrap.style.backgroundRepeat = 'no-repeat';
    wrap.style.backgroundPosition = '0px 0px';

    let sheetCols = defaultCols;
    let sheetTotalRows = totalRows;
    let curDisplayW = displayW;
    let curDisplayH = displayH;
    function applySheetBgSize() {
      wrap.style.width = `${curDisplayW}px`;
      wrap.style.height = `${curDisplayH}px`;
      wrap.style.backgroundSize = `${sheetCols * curDisplayW}px ${sheetTotalRows * curDisplayH}px`;
    }
    if ((frameSequences && !sheet.autoTileAspect) || sheet.totalRows || sheet.cols || sheet.columns) {
      applySheetBgSize();
    }
    if (sheet.autoTileAspect || (!frameSequences && !sheet.totalRows && !sheet.cols && !sheet.columns)) {
      const probe = new Image();
      probe.onload = () => {
        if (sheet.autoTileAspect && probe.naturalWidth > 0 && probe.naturalHeight > 0 && sheetCols > 0 && sheetTotalRows > 0) {
          const tileW = probe.naturalWidth / sheetCols;
          const tileH = probe.naturalHeight / sheetTotalRows;
          if (tileW > 0 && tileH > 0) {
            curDisplayH = Math.max(24, Math.round(curDisplayW * (tileH / tileW)));
            applySheetBgSize();
          }
        } else if (probe.naturalWidth >= fw && probe.naturalHeight >= fh) {
          sheetCols = Math.max(1, Math.round(probe.naturalWidth / fw));
          sheetTotalRows = Math.max(1, Math.round(probe.naturalHeight / fh));
          applySheetBgSize();
        }
      };
      probe.src = imgUrl;
    }

    const isPixelated = Boolean(sheet.pixelated ?? pack?.pixelated);
    if (isPixelated) {
      rig.classList.add('is-pixelated');
      wrap.style.imageRendering = 'pixelated';
    }

    flipWrap.appendChild(wrap);
    dangleWrap.appendChild(flipWrap);
    rig.appendChild(dangleWrap);
    const { fx, propLayer, particleLayer } = createFxLayers(rig, dangleWrap);
    const setVisualOverlays = createOverlayController(rig, propLayer);

    container.textContent = '';
    container.appendChild(rig);

    let currentState = initialState || 'idle';
    let frameIdx = 0;
    let lastTs = 0;
    let sheetRafId = 0;
    let destroyed = false;
    let lastPaintedCellKey = '';

    function paintCell(col, row) {
      const c = Math.max(0, Math.min(sheetCols - 1, col));
      const r = Math.max(0, Math.min(sheetTotalRows - 1, row));
      const cellKey = `${c}:${r}:${curDisplayW}:${curDisplayH}`;
      if (cellKey === lastPaintedCellKey) return;
      lastPaintedCellKey = cellKey;
      wrap.style.backgroundPosition = `-${c * curDisplayW}px -${r * curDisplayH}px`;
    }

    function getSequenceForState(st) {
      if (!frameSequences) return null;
      const chain = getFallbackChain(st);
      for (const key of chain) {
        if (Array.isArray(frameSequences[key]) && frameSequences[key].length > 0) {
          return frameSequences[key];
        }
      }
      return Array.isArray(frameSequences.idle) && frameSequences.idle.length > 0 ? frameSequences.idle : [0];
    }

    function getRowSpec(st) {
      const chain = getFallbackChain(st);
      let spec = rowsMap.idle ?? 0;
      for (const key of chain) {
        if (rowsMap[key] !== undefined) {
          spec = rowsMap[key];
          break;
        }
      }
      if (typeof spec === 'number') {
        return { row: spec, frames: sheetCols, fps: defaultFps };
      }
      return {
        row: Number(spec?.row ?? 0),
        frames: Math.max(1, Number(spec?.frames ?? sheetCols)),
        fps: Math.max(1, Number(spec?.fps ?? defaultFps)),
      };
    }

    const engine = createSpringMotionEngine({
      container,
      rigEl: rig,
      dangleEl: dangleWrap,
      fxEl: fx,
      particleLayer,
      onWalkStepIndex(stepIdx) {
        if (currentState !== 'walk') return;
        const seq = getSequenceForState('walk');
        if (seq) {
          const tile = seq[stepIdx % seq.length];
          paintCell(tile % sheetCols, Math.floor(tile / sheetCols));
          return;
        }
        const spec = getRowSpec('walk');
        frameIdx = stepIdx % spec.frames;
        paintCell(frameIdx, spec.row);
      },
    });
    engine.setMood(currentState, false);

    function stepSheet(ts) {
      sheetRafId = 0;
      if (destroyed || engine.isPaused()) return;
      if (currentState !== 'walk') {
        const seq = getSequenceForState(currentState);
        if (seq) {
          const interval = 1000 / defaultFps;
          if (!lastTs || ts - lastTs >= interval) {
            lastTs = ts;
            frameIdx = (frameIdx + 1) % seq.length;
            const tile = seq[frameIdx];
            paintCell(tile % sheetCols, Math.floor(tile / sheetCols));
          }
        } else {
          const spec = getRowSpec(currentState);
          const interval = 1000 / spec.fps;
          if (!lastTs || ts - lastTs >= interval) {
            lastTs = ts;
            frameIdx = (frameIdx + 1) % spec.frames;
            paintCell(frameIdx, spec.row);
          }
        }
      }
      sheetRafId = requestAnimationFrame(stepSheet);
    }

    function syncSheetLoop() {
      if (destroyed || engine.isPaused()) {
        if (sheetRafId) { cancelAnimationFrame(sheetRafId); sheetRafId = 0; }
        return;
      }
      if (!sheetRafId) sheetRafId = requestAnimationFrame(stepSheet);
    }

    document.addEventListener('visibilitychange', syncSheetLoop);
    window.addEventListener('agy:suspend-change', syncSheetLoop);
    syncSheetLoop();

    const stop = () => {
      destroyed = true;
      if (sheetRafId) { cancelAnimationFrame(sheetRafId); sheetRafId = 0; }
      document.removeEventListener('visibilitychange', syncSheetLoop);
      window.removeEventListener('agy:suspend-change', syncSheetLoop);
      engine.destroy();
    };
    activeCleanups.set(container, stop);

    return {
      setState(next) {
        const nextState = next || 'idle';
        if (nextState !== currentState) {
          currentState = nextState;
          frameIdx = 0;
          lastTs = 0;
          engine.setMood(currentState, true);
        }
      },
      stepWalk: engine.stepWalk,
      setFlip: engine.setFlip,
      impulse: engine.impulse,
      setDragVelocity: engine.setDragVelocity,
      setGaze: engine.setGaze,
      setRosyBlush: engine.setRosyBlush,
      setDizzy: engine.setDizzy,
      setTelemetryFx: engine.setTelemetryFx,
      setVisualOverlays,
      burstParticles: engine.burstParticles,
      getVisualElement: () => wrap,
      setSuspended(flag) {
        engine.setSuspended(flag);
        syncSheetLoop();
      },
      destroy: stop,
    };
  }

  function renderHdPack(container, pack, initialState) {
    const rig = document.createElement('div');
    rig.className = 'pet-hd-rig';
    if (pack?.id) rig.dataset.petId = pack.id;
    rig.style.setProperty('--pet-accent', pack?.accentColor || '#6366f1');

    const dangleWrap = document.createElement('div');
    dangleWrap.className = 'pet-dangle-wrap';

    const flipWrap = document.createElement('div');
    flipWrap.className = 'pet-flip-target';

    const img = document.createElement('img');
    img.className = 'pet-custom-img';
    img.alt = pack?.name || 'GemiPulse Companion';
    img.draggable = false;
    if (pack?.pixelated) {
      rig.classList.add('is-pixelated');
      img.style.imageRendering = 'pixelated';
    }

    flipWrap.appendChild(img);
    dangleWrap.appendChild(flipWrap);
    rig.appendChild(dangleWrap);
    const { fx, propLayer, particleLayer } = createFxLayers(rig, dangleWrap);
    const setVisualOverlays = createOverlayController(rig, propLayer);

    const preloaded = preloadPackAssets(pack);

    let currentState = initialState || 'idle';
    let currentSrc = pickImageSrc(pack, currentState);
    let triedFallbackIdle = false;
    let destroyed = false;
    let blinkTimer = null;
    let blinkRevertTimer = null;
    let microTimer = null;
    let microRevertTimer = null;
    let lastWalkStepIdx = -1;

    function getWalkSequence() {
      if (hasPose(pack, 'walk1') && hasPose(pack, 'walk2')) {
        return hasPose(pack, 'walk_pass')
          ? ['walk1', 'walk_pass', 'walk2', 'walk_pass']
          : ['walk1', 'idle', 'walk2', 'idle'];
      }
      return ['idle', 'idle', 'idle', 'idle'];
    }

    function swapSrc(nextSrc) {
      if (destroyed || !nextSrc || nextSrc === currentSrc) return;
      triedFallbackIdle = false;
      currentSrc = nextSrc;
      img.src = nextSrc;
      if (img.complete && img.naturalWidth > 0) {
        rig.classList.remove('is-img-loading');
      }
    }

    function setActionClass(actName) {
      rig.classList.remove(
        'pet-hd-act-sit',
        'pet-hd-act-stretch',
        'pet-hd-act-thinking',
        'pet-hd-act-wave',
        'pet-hd-act-hop',
        'pet-hd-act-yawn',
        'pet-hd-act-look',
      );
      if (actName) rig.classList.add(`pet-hd-act-${actName}`);
    }

    const engine = createSpringMotionEngine({
      container,
      rigEl: rig,
      dangleEl: dangleWrap,
      fxEl: fx,
      particleLayer,
      onWalkStepIndex(stepIdx) {
        if (destroyed || currentState !== 'walk') return;
        if (stepIdx !== lastWalkStepIdx) {
          lastWalkStepIdx = stepIdx;
          const seq = getWalkSequence();
          swapSrc(pickImageSrc(pack, seq[stepIdx % seq.length]));
        }
      },
    });
    engine.setMood(currentState, false);

    function clearTimers() {
      if (blinkTimer) { clearTimeout(blinkTimer); blinkTimer = null; }
      if (blinkRevertTimer) { clearTimeout(blinkRevertTimer); blinkRevertTimer = null; }
      if (microTimer) { clearTimeout(microTimer); microTimer = null; }
      if (microRevertTimer) { clearTimeout(microRevertTimer); microRevertTimer = null; }
      setActionClass(null);
      engine.setIdleGlanceTilt(0);
    }

    function scheduleIdleBlink() {
      if (destroyed || engine.isPaused() || currentState !== 'idle' || !hasPose(pack, 'idle2')) return;
      const delay = 2500 + Math.floor(Math.random() * 1900);
      blinkTimer = setTimeout(() => {
        if (destroyed || engine.isPaused() || currentState !== 'idle') return;
        swapSrc(pickImageSrc(pack, 'idle2'));
        blinkRevertTimer = setTimeout(() => {
          if (destroyed || engine.isPaused() || currentState !== 'idle') return;
          swapSrc(pickImageSrc(pack, 'idle'));
          scheduleIdleBlink();
        }, 165);
      }, delay);
    }

    function isPeekState(st) {
      return st === 'peek' || st === 'peek_bottom' || st === 'peek_top';
    }

    function getPeekPosePair(st) {
      if (st === 'peek_bottom') {
        const hasDedicated = hasPose(pack, 'peek_bottom');
        return {
          openPose: hasDedicated ? 'peek_bottom' : (hasPose(pack, 'peek') ? 'peek' : 'idle'),
          blinkPose: hasDedicated
            ? (hasPose(pack, 'peek_bottom_blink') ? 'peek_bottom_blink' : null)
            : (hasPose(pack, 'idle2') ? 'idle2' : null),
        };
      }
      if (st === 'peek_top') {
        const hasDedicated = hasPose(pack, 'peek_top');
        return {
          openPose: hasDedicated ? 'peek_top' : (hasPose(pack, 'peek') ? 'peek' : 'idle'),
          blinkPose: hasDedicated
            ? (hasPose(pack, 'peek_top_blink') ? 'peek_top_blink' : null)
            : (hasPose(pack, 'idle2') ? 'idle2' : null),
        };
      }
      const hasPeekPose = hasPose(pack, 'peek');
      return {
        openPose: hasPeekPose ? 'peek' : 'idle',
        blinkPose: hasPeekPose
          ? (hasPose(pack, 'peek_blink') ? 'peek_blink' : null)
          : (hasPose(pack, 'idle2') ? 'idle2' : null),
      };
    }

    function scheduleIdleMicroAction() {
      if (destroyed || engine.isPaused() || currentState !== 'idle') return;
      const candidates = [];
      if (hasPose(pack, 'sit')) candidates.push({ pose: 'sit', act: 'sit', ms: 4200 + Math.floor(Math.random() * 2200) });
      if (hasPose(pack, 'stretch')) candidates.push({ pose: 'stretch', act: 'stretch', ms: 2100 });
      if (hasPose(pack, 'thinking')) candidates.push({ pose: 'thinking', act: 'thinking', ms: 2400 });
      if (hasPose(pack, 'wave')) candidates.push({ pose: 'wave', act: 'wave', ms: 1800 });
      if (hasPose(pack, 'hop')) candidates.push({ pose: 'hop', act: 'hop', ms: 1350, impulse: { s: 0.12, sv: 0.85, yv: -120 } });
      if (hasPose(pack, 'yawn')) candidates.push({ pose: 'yawn', act: 'yawn', ms: 2600 });
      if (hasPose(pack, 'look')) candidates.push({ pose: 'look', act: 'look', ms: 2200 });
      // Subtle ±3deg curious head tilt + soft perk-up instead of scaleX(-1) flip (preserves hairclip/heterochromia side!)
      candidates.push({ pose: null, tiltDeg: (Math.random() < 0.5 ? -3.0 : 3.0), ms: 1700 });

      const delay = 7200 + Math.floor(Math.random() * 5800);
      microTimer = setTimeout(() => {
        if (destroyed || engine.isPaused() || currentState !== 'idle') return;
        const pick = candidates[Math.floor(Math.random() * candidates.length)];
        if (blinkTimer) { clearTimeout(blinkTimer); blinkTimer = null; }
        if (blinkRevertTimer) { clearTimeout(blinkRevertTimer); blinkRevertTimer = null; }

        if (pick.tiltDeg) {
          engine.setIdleGlanceTilt(pick.tiltDeg);
          engine.impulse({ s: 0.035, yv: -22 });
        } else {
          engine.impulse(pick.impulse || { s: -0.05, sv: -0.35 });
          swapSrc(pickImageSrc(pack, pick.pose));
          setActionClass(pick.act);
        }

        microRevertTimer = setTimeout(() => {
          if (destroyed || currentState !== 'idle') return;
          setActionClass(null);
          engine.setIdleGlanceTilt(0);
          engine.impulse({ s: -0.04 });
          swapSrc(pickImageSrc(pack, 'idle'));
          if (!engine.isPaused()) {
            scheduleIdleBlink();
            scheduleIdleMicroAction();
          }
        }, pick.ms);
      }, delay);
    }

    function schedulePeekBlink() {
      if (destroyed || engine.isPaused() || !isPeekState(currentState)) return;
      const targetState = currentState;
      const { openPose, blinkPose } = getPeekPosePair(targetState);
      if (!blinkPose) return;
      const delay = 2800 + Math.floor(Math.random() * 2400);
      blinkTimer = setTimeout(() => {
        if (destroyed || engine.isPaused() || currentState !== targetState) return;
        swapSrc(pickImageSrc(pack, blinkPose));
        blinkRevertTimer = setTimeout(() => {
          if (destroyed || engine.isPaused() || currentState !== targetState) return;
          swapSrc(pickImageSrc(pack, openPose));
          schedulePeekBlink();
        }, 170);
      }, delay);
    }

    function schedulePeekMicroBob() {
      if (destroyed || engine.isPaused() || !isPeekState(currentState)) return;
      const targetState = currentState;
      const delay = 4400 + Math.floor(Math.random() * 3200);
      microTimer = setTimeout(() => {
        if (destroyed || engine.isPaused() || currentState !== targetState) return;
        const tilt = (Math.random() < 0.5 ? -2.2 : 2.2);
        engine.setIdleGlanceTilt(tilt);
        engine.impulse({ s: 0.032, yv: targetState === 'peek_top' ? 14 : -18 });
        microRevertTimer = setTimeout(() => {
          if (destroyed || currentState !== targetState) return;
          engine.setIdleGlanceTilt(0);
          if (!engine.isPaused()) schedulePeekMicroBob();
        }, 1250);
      }, delay);
    }

    function startStateLoop() {
      clearTimers();
      if (destroyed) return;
      lastWalkStepIdx = -1;
      if (currentState === 'idle') {
        swapSrc(pickImageSrc(pack, 'idle'));
        if (!engine.isPaused()) {
          scheduleIdleBlink();
          scheduleIdleMicroAction();
        }
      } else if (isPeekState(currentState)) {
        const { openPose } = getPeekPosePair(currentState);
        swapSrc(pickImageSrc(pack, openPose));
        if (!engine.isPaused()) {
          schedulePeekBlink();
          schedulePeekMicroBob();
        }
      } else if (currentState === 'walk') {
        const seq = getWalkSequence();
        swapSrc(pickImageSrc(pack, seq[0]));
      } else {
        swapSrc(pickImageSrc(pack, currentState));
      }
    }

    const onVisibilityOrSuspend = () => {
      if (engine.isPaused()) {
        clearTimers();
      } else if (currentState === 'idle') {
        clearTimers();
        swapSrc(pickImageSrc(pack, 'idle'));
        scheduleIdleBlink();
        scheduleIdleMicroAction();
      } else if (isPeekState(currentState)) {
        clearTimers();
        const { openPose } = getPeekPosePair(currentState);
        swapSrc(pickImageSrc(pack, openPose));
        schedulePeekBlink();
        schedulePeekMicroBob();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityOrSuspend);
    window.addEventListener('agy:suspend-change', onVisibilityOrSuspend);

    rig.classList.add('is-img-loading');
    const clearImgLoading = () => {
      if (!destroyed) rig.classList.remove('is-img-loading');
    };
    img.onload = clearImgLoading;
    img.onerror = () => {
      if (destroyed) return;
      const idleSrc = pickImageSrc(pack, 'idle');
      if (!triedFallbackIdle && idleSrc && idleSrc !== currentSrc) {
        triedFallbackIdle = true;
        currentSrc = idleSrc;
        img.src = idleSrc;
        if (img.complete && img.naturalWidth > 0) {
          clearImgLoading();
        }
        return;
      }
      clearImgLoading();
      clearTimers();
      flipWrap.innerHTML = getGeminiStarFallbackSvg(pack?.accentColor);
    };
    if (currentSrc) {
      img.src = currentSrc;
      if (img.complete && img.naturalWidth > 0) {
        clearImgLoading();
      }
    } else {
      clearImgLoading();
      flipWrap.innerHTML = getGeminiStarFallbackSvg(pack?.accentColor);
    }

    container.textContent = '';
    container.appendChild(rig);
    startStateLoop();

    const stop = () => {
      destroyed = true;
      img.onload = null;
      img.onerror = null;
      clearTimers();
      document.removeEventListener('visibilitychange', onVisibilityOrSuspend);
      window.removeEventListener('agy:suspend-change', onVisibilityOrSuspend);
      engine.destroy();
      preloaded.length = 0;
    };
    activeCleanups.set(container, stop);

    return {
      setState(next) {
        const nextState = next || 'idle';
        if (nextState === currentState) return;
        currentState = nextState;
        engine.setMood(currentState, true);
        startStateLoop();
      },
      stepWalk(dx, vx, dir, dy = 0) {
        engine.stepWalk(dx, vx, dir, dy);
      },
      setFlip: engine.setFlip,
      impulse: engine.impulse,
      setDragVelocity: engine.setDragVelocity,
      setGaze: engine.setGaze,
      setRosyBlush: engine.setRosyBlush,
      setDizzy: engine.setDizzy,
      setTelemetryFx: engine.setTelemetryFx,
      setVisualOverlays,
      burstParticles: engine.burstParticles,
      hasPose: (poseKey) => hasPose(pack, poseKey),
      getVisualElement: () => img,
      measureAlphaBounds: (poseKey = 'idle') => computeImageAlphaBounds(pickImageSrc(pack, poseKey)),
      setSuspended(flag) {
        engine.setSuspended(flag);
        onVisibilityOrSuspend();
      },
      destroy: stop,
    };
  }

  function render(container, pack, opts = {}) {
    if (!container) return { setState() {}, destroy() {} };
    destroy(container);

    const normalizedPack = pack && typeof pack === 'object' ? pack : { id: 'gemini-neko-tan', type: 'states' };
    const type = normalizedPack.type || 'states';
    const initialState = typeof opts === 'string' ? opts : (opts.state || 'idle');

    if (type === 'spritesheet') {
      return renderSpritesheet(container, normalizedPack, initialState, typeof opts === 'object' ? opts : {});
    }

    return renderHdPack(container, normalizedPack, initialState);
  }

  window.AgyPetSkins = {
    render,
    hasPose,
    computeImageAlphaBounds,
    getBuiltinSvg: getGeminiStarFallbackSvg,
    getFallbackSvg: getGeminiStarFallbackSvg,
    destroy,
  };
})();
