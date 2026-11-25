(() => {
  'use strict';

  const petBridge = window.webkit?.messageHandlers?.petBridge ?? null;
  const isNative = Boolean(petBridge && typeof petBridge.postMessage === 'function');
  const sidecarToken = new URLSearchParams(window.location.search).get('token') || '';
  const THEME_STORAGE_KEY = 'gemipulse.themeMode';

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function apiFetch(url, opts = {}) {
    if (window.sidecar && typeof window.sidecar.fetch === 'function') {
      return window.sidecar.fetch(url, opts);
    }
    const nextOpts = { ...opts };
    if (sidecarToken) {
      nextOpts.headers = {
        ...(opts.headers || {}),
        'X-Sidecar-Token': sidecarToken,
      };
    }
    return window.fetch(url, nextOpts);
  }

  function postBridge(payload) {
    if (isNative) {
      petBridge.postMessage(payload);
      return true;
    }
    return false;
  }

  const MODE_LABELS = {
    usage: '估算',
    budget: '估算',
    calibrated: '已校准',
    snapshot: '快照',
  };

  const DEFAULT_SETTINGS = {
    activePetId: 'gemini-star',
    desktopPetEnabled: true,
    scale: 1.0,
    showSpeechBubble: true,
    showPill: false,
    compactPill: false,
    roamEnabled: false,
    alwaysOnTop: true,
    themeMode: 'system',
    clickBehavior: 'interact',
    customPhrases: [],
  };

  const PAT_FALLBACK_PHRASES = [
    '喵呜～头顶暖暖的，灵感满格啦 ✦',
    '咕噜咕噜…再摸一下下嘛 ♥',
    '耳朵都要软掉啦～今天写代码一定超顺！✦',
    '嘿嘿，被夸奖啦～双子星也在发光呢 ♥',
  ];

  const DIZZY_FALLBACK_PHRASES = [
    '唔哇哇＠_＠ 星星在绕着耳朵转圈圈啦…',
    '晕乎乎…Token 都要被戳洒一地啦 ✦',
    '喵呜＞﹏＜ 别戳啦，猫耳天线要短路啦！',
    '转圈圈～哪边是 Gemini 哪边是 Claude 呀＠_＠',
  ];

  const TREAT_FALLBACK_PHRASES = [
    '嗷呜～香蕉星糖超甜！满血复活继续肝 🍌✦',
    '咔嚓咔嚓…是 Nano Banana 味的星糖耶！♥',
    '幸福感拉满 ✦ 算力与糖分双双充满啦！',
  ];

  const REST_FALLBACK_PHRASES = [
    '伸个懒腰吧～连续专注很久啦，喝口水远眺 20 秒吧 ☕✦',
    '喵呜～陪你奋战好久啦，眨眨眼放松一下肩膀吧！',
  ];

  const HIGH_BURN_FALLBACK_PHRASES = [
    '当前额度消耗速度较快，留意 5h 窗口余量哦 ✦',
    '火力全开高速运转中！记得关注燃速节奏呀～',
  ];

  const els = {
    petStack: document.getElementById('petStack'),
    quotaPopover: document.getElementById('quotaPopover'),
    popoverHeader: document.getElementById('popoverHeader'),
    popoverModeBadge: document.getElementById('popoverModeBadge'),
    popoverPools: document.getElementById('popoverPools'),
    calibrateToggleBtn: document.getElementById('calibrateToggleBtn'),
    calibrateDrawer: document.getElementById('calibrateDrawer'),
    calStaleBadge: document.getElementById('calStaleBadge'),
    calPlanTierSelect: document.getElementById('calPlanTierSelect'),
    calGem5hPct: document.getElementById('calGem5hPct'),
    calGem5hReset: document.getElementById('calGem5hReset'),
    calGem7dPct: document.getElementById('calGem7dPct'),
    calGem7dReset: document.getElementById('calGem7dReset'),
    calClaude5hPct: document.getElementById('calClaude5hPct'),
    calClaude5hReset: document.getElementById('calClaude5hReset'),
    calClaude7dPct: document.getElementById('calClaude7dPct'),
    calClaude7dReset: document.getElementById('calClaude7dReset'),
    calStatus: document.getElementById('calStatus'),
    calResetBtn: document.getElementById('calResetBtn'),
    calSaveBtn: document.getElementById('calSaveBtn'),
    openInsightsBtn: document.getElementById('openInsightsBtn'),
    openStudioBtn: document.getElementById('openStudioBtn'),
    controlBar: document.getElementById('controlBar'),
    quotaPill: document.getElementById('quotaPill'),
    pillUsageText: document.getElementById('pillUsageText'),
    pillQuotaParts: document.getElementById('pillQuotaParts'),
    pillPoolLabel: document.getElementById('pillPoolLabel'),
    pill5hDot: document.getElementById('pill5hDot'),
    pill5hVal: document.getElementById('pill5hVal'),
    pill7dDot: document.getElementById('pill7dDot'),
    pill7dVal: document.getElementById('pill7dVal'),
    analyticsBtn: document.getElementById('analyticsBtn'),
    petSpeechBubble: document.getElementById('petSpeechBubble'),
    petStage: document.getElementById('petStage'),
    petSkinHost: document.getElementById('petSkinHost'),
    petFlightLayer: document.getElementById('petFlightLayer'),
    petTreatBtn: document.getElementById('petTreatBtn'),
  };

  let currentState = null;
  let petCatalog = [];
  let petSettings = { ...DEFAULT_SETTINGS };
  let lastPetSettingsJson = '';
  let activeSkinCtrl = null;
  let renderedPetKey = '';
  let liveMood = 'idle';
  let livePetMeta = { mood: 'idle', activeSubagents: 0, tokPerSec: 0, isToolBurst: false };
  let isDraggingNative = false;
  let walkDir = 0;

  // Interactive override state ('poke' | 'pat' | 'dizzy' | 'treat' | 'landing' | null)
  let interactionOverride = null;
  let interactionTimer = null;
  let bubbleTimer = null;
  let dblClickTimer = null;
  let suppressNextClick = false;
  let bubbleCycleIdx = 0;
  let pokePoseIdx = 0;
  let patLineIdx = 0;
  let dizzyLineIdx = 0;
  let treatLineIdx = 0;
  let lastRestTipAt = 0;
  let lastBurnTipAt = 0;

  // Multi-poke & Head-pat gesture detectors
  const pokeClickTimes = [];
  let patReversalTimes = [];
  let lastPatX = null;
  let lastPatDir = 0;
  let lastPatImpulseAt = 0;
  let localPointerInside = false;

  // Layout & suspension state
  let popoverOpen = false;
  let calibrateOpen = false;
  let lastReportedHeight = 0;
  let lastReportedOpen = null;
  let lastReportedRectsJson = '';
  let hasRenderedOnce = false;
  let browserMenuEl = null;
  let candyFlightRaf = 0;
  window.__agyIsSuspended = false;

  // --- Unified Theme Controller ---
  let currentThemeMode = 'system';
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'system') currentThemeMode = saved;
  } catch {}
  const darkMediaQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function resolveThemeMode(mode) {
    if (mode === 'light' || mode === 'dark') return mode;
    return darkMediaQuery && !darkMediaQuery.matches ? 'light' : 'dark';
  }

  function applyThemeMode(mode, { persistLocal = true } = {}) {
    const valid = mode === 'light' || mode === 'dark' || mode === 'system' ? mode : 'system';
    currentThemeMode = valid;
    if (persistLocal) {
      try { localStorage.setItem(THEME_STORAGE_KEY, valid); } catch {}
    }
    const resolved = resolveThemeMode(valid);
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
  }

  if (darkMediaQuery && typeof darkMediaQuery.addEventListener === 'function') {
    darkMediaQuery.addEventListener('change', () => {
      if (currentThemeMode === 'system') applyThemeMode('system', { persistLocal: false });
    });
  }
  applyThemeMode(currentThemeMode, { persistLocal: false });

  window.GemiPulseTheme = {
    getMode: () => currentThemeMode,
    setMode(mode, opts = {}) {
      applyThemeMode(mode);
      petSettings.themeMode = currentThemeMode;
      if (opts.persist) {
        apiFetch('/api/pet-settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ themeMode: currentThemeMode }),
        }).catch(() => {});
      }
    },
  };

  function clampPct(value, fallback = 100) {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(0, Math.min(100, num));
  }

  function statusTier(remainingPct) {
    if (remainingPct === null || remainingPct === undefined) return '';
    const pct = Number(remainingPct);
    if (!Number.isFinite(pct)) return '';
    if (pct < 20) return 'danger';
    if (pct < 30) return 'warn';
    return '';
  }

  function formatTokensShort(n) {
    const num = Number(n);
    if (!Number.isFinite(num) || num <= 0) return '0';
    if (num >= 1e9) return `${(num / 1e9).toFixed(2)}B`;
    if (num >= 1e6) return `${(num / 1e6).toFixed(1)}M`;
    if (num >= 1e3) return `${(num / 1e3).toFixed(1)}K`;
    return String(Math.round(num));
  }

  function formatUsd(n) {
    const num = Number(n);
    if (!Number.isFinite(num) || num <= 0) return '$0.00';
    return num >= 100 ? `$${num.toFixed(1)}` : `$${num.toFixed(2)}`;
  }

  function parseResetDurationMs(text, defaultMs) {
    const raw = String(text || '').trim().toLowerCase();
    if (!raw) return defaultMs;
    let totalMs = 0;
    let matched = false;
    const d = raw.match(/(\d+(?:\.\d+)?)\s*(?:d|day|days|天)/);
    if (d) { totalMs += Number(d[1]) * 86400000; matched = true; }
    const h = raw.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours|小时|时)/);
    if (h) { totalMs += Number(h[1]) * 3600000; matched = true; }
    const m = raw.match(/(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes|分钟|分)/);
    if (m) { totalMs += Number(m[1]) * 60000; matched = true; }
    if (!matched && /^\d+(?:\.\d+)?$/.test(raw)) {
      totalMs = Number(raw) * 3600000;
      matched = true;
    }
    return matched && totalMs > 0 ? Math.round(totalMs) : defaultMs;
  }

  function getActivePack() {
    const id = petSettings.activePetId || 'gemini-star';
    return petCatalog.find((p) => p.id === id) || {
      id,
      type: 'states',
      name: id,
      scale: 1.0,
      assetUrls: {
        idle: `/api/pet-asset?id=${encodeURIComponent(id)}&file=idle.png`,
        happy: `/api/pet-asset?id=${encodeURIComponent(id)}&file=happy.png`,
        thinking: `/api/pet-asset?id=${encodeURIComponent(id)}&file=thinking.png`,
        sleep: `/api/pet-asset?id=${encodeURIComponent(id)}&file=sleep.png`,
      },
    };
  }

  function hasPackPose(pack, key) {
    return Boolean(
      pack?.assetUrls?.[key] ||
      pack?.poses?.[key] ||
      pack?.assets?.[key] ||
      pack?.states?.[key]
    );
  }

  function clearInteractionOverride() {
    clearTimeout(interactionTimer);
    interactionTimer = null;
    interactionOverride = null;
    els.petStage.classList.remove('is-poked', 'is-patting');
    activeSkinCtrl?.setRosyBlush?.(false);
    activeSkinCtrl?.setDizzy?.(false);
  }

  function applyEffectiveMood() {
    if (interactionOverride && !isDraggingNative) return;
    let mood = liveMood;
    if (isDraggingNative) mood = 'drag';
    else if (walkDir !== 0) mood = 'walk';
    els.petStage.dataset.mood = mood;
    activeSkinCtrl?.setState?.(mood);
    activeSkinCtrl?.setTelemetryFx?.({
      ...livePetMeta,
      mood: isDraggingNative ? 'drag' : liveMood,
    });
  }

  function applyPetSkin(force = false) {
    const pack = getActivePack();
    const key = `${pack.id}|${pack.type || 'states'}|${pack.version || ''}|${pack.previewUrl || ''}`;
    const userScale = Math.max(0.6, Math.min(1.6, Number(petSettings.scale) || 1.0));
    const packScale = Math.max(0.5, Math.min(1.6, Number(pack.scale) || 1.0));
    const combinedScale = Math.max(0.6, Math.min(1.6, userScale * packScale));
    els.petStage.style.setProperty('--pet-scale', combinedScale.toFixed(2));

    if (force || renderedPetKey !== key) {
      renderedPetKey = key;
      if (window.AgyPetSkins && typeof window.AgyPetSkins.render === 'function') {
        activeSkinCtrl = window.AgyPetSkins.render(els.petSkinHost, pack, els.petStage.dataset.mood || 'idle');
      }
    }
    applyEffectiveMood();
  }

  function applyPetSettings(next, notifyNative = true) {
    if (!next || typeof next !== 'object') return;
    lastPetSettingsJson = JSON.stringify(next);
    petSettings = { ...DEFAULT_SETTINGS, ...petSettings, ...next };
    if (petSettings.themeMode) {
      applyThemeMode(petSettings.themeMode);
    }
    els.controlBar.classList.toggle('pill-hidden', petSettings.showPill === false);
    els.controlBar.classList.toggle('compact', Boolean(petSettings.compactPill));
    if (petSettings.showSpeechBubble === false) {
      hideSpeechBubble();
    }
    applyPetSkin(false);
    measureAndReportLayout(false);
    if (notifyNative) {
      postBridge({ action: 'setPetSettings', settings: petSettings });
    }
  }

  function showSpeechBubble(text, durationMs = 3400) {
    if (petSettings.showSpeechBubble === false || isDraggingNative || popoverOpen) return;
    const msg = String(text || '').trim();
    if (!msg) return;
    clearTimeout(bubbleTimer);
    els.petSpeechBubble.textContent = msg;
    els.petSpeechBubble.classList.add('visible');
    bubbleTimer = setTimeout(() => {
      els.petSpeechBubble.classList.remove('visible');
    }, durationMs);
  }

  function hideSpeechBubble() {
    clearTimeout(bubbleTimer);
    els.petSpeechBubble.classList.remove('visible');
  }

  let browserModalWin = null;

  function openModal(opts = {}) {
    setPopoverOpen(false);
    hideSpeechBubble();
    const view = opts.view || 'overview';
    const subview = opts.subview || 'insights';
    const model = opts.model || null;
    const sent = postBridge({ action: 'openModal', view, subview, model });
    if (!sent) {
      const qs = new URLSearchParams({ view, subview });
      if (model) qs.set('model', model);
      browserModalWin = window.open(`/modal.html?${qs.toString()}`, '_blank');
    }
  }

  function toggleModal(opts = {}) {
    setPopoverOpen(false);
    hideSpeechBubble();
    const view = opts.view || 'overview';
    const subview = opts.subview || 'insights';
    const model = opts.model || null;
    const sent = postBridge({ action: 'toggleModal', view, subview, model });
    if (!sent) {
      if (browserModalWin && !browserModalWin.closed) {
        browserModalWin.close();
        browserModalWin = null;
      } else {
        const qs = new URLSearchParams({ view, subview });
        if (model) qs.set('model', model);
        browserModalWin = window.open(`/modal.html?${qs.toString()}`, '_blank');
      }
    }
  }

  function buildContextualPhrases() {
    const list = [];
    const st = currentState || {};
    const today = st.today || {};
    const last30d = st.last30d || {};
    if (Number(today.totalTokens) > 0 || Number(today.turns) > 0) {
      list.push(`今日 ${formatTokensShort(today.totalTokens)} · 约 ${formatUsd(today.costUsd)}`);
    }
    if (Number(last30d.totalTokens) > 0) {
      list.push(`近 30 天 ${formatTokensShort(last30d.totalTokens)} · 约 ${formatUsd(last30d.costUsd)}`);
    }
    const modelName = st.pet?.activeModelDisplay || st.activeModel?.displayName;
    const cacheRate = Number(st.cacheHitRate);
    if (modelName) {
      const cacheTxt = Number.isFinite(cacheRate) && cacheRate > 0
        ? ` · 缓存命中 ${(cacheRate * 100).toFixed(1)}%`
        : '';
      list.push(`${modelName}${cacheTxt}`);
    }
    const pill = st.pill || {};
    if (pill.fiveHourRemainingPct != null || pill.weeklyRemainingPct != null) {
      const p5 = clampPct(pill.fiveHourRemainingPct, 100).toFixed(1);
      const p7 = clampPct(pill.weeklyRemainingPct, 100).toFixed(1);
      list.push(`${pill.poolLabel || 'Gemini'} 额度 · 5h 余 ${p5}% · 周余 ${p7}%`);
    } else if (pill.estimatedFiveHourRemainingPct != null || pill.estimatedWeeklyRemainingPct != null) {
      const p5 = clampPct(pill.estimatedFiveHourRemainingPct, 100).toFixed(1);
      const p7 = clampPct(pill.estimatedWeeklyRemainingPct, 100).toFixed(1);
      list.push(`${pill.poolLabel || 'Gemini'} 估算余 · 5h ${p5}% · 周 ${p7}%`);
    }
    const activeId = petSettings.activePetId || 'gemini-star';
    const userPhrases = Array.isArray(petSettings.customPhrases)
      ? petSettings.customPhrases
      : (petSettings.customPhrases?.[activeId]?.idle || petSettings.customPhrases?.idle || []);
    for (const phrase of userPhrases) {
      if (typeof phrase === 'string' && phrase.trim()) list.push(phrase.trim());
    }
    const pack = getActivePack();
    const packPhrases = pack?.phrases?.happy || pack?.phrases?.idle || [];
    for (const p of packPhrases) {
      if (typeof p === 'string' && p.trim()) list.push(p.trim());
    }
    return list.length ? list : ['✦ 星灵已就位，双击打开 GemiPulse！'];
  }

  function pickPackPhrase(stateKey, fallbackList = null) {
    const pack = getActivePack();
    const arr =
      pack?.phrases?.[stateKey] ||
      (stateKey === 'tool' ? pack?.phrases?.working : null) ||
      (fallbackList ? null : pack?.phrases?.idle);
    if (Array.isArray(arr) && arr.length) {
      return arr[Math.floor(Math.random() * arr.length)];
    }
    if (Array.isArray(fallbackList) && fallbackList.length) {
      return fallbackList[Math.floor(Math.random() * fallbackList.length)];
    }
    return '';
  }

  function collectInteractiveHitRects() {
    const rects = [];
    const stageBox = els.petStage.getBoundingClientRect();
    if (stageBox.width > 0 && stageBox.height > 0) {
      // Tight interactive bounds covering character silhouette + 🍬 corner button while leaving outer window click-through
      const insetLeft = Math.round(stageBox.width * 0.08);
      const insetRight = 2;
      rects.push({
        x: Math.round(stageBox.left + insetLeft),
        y: Math.round(stageBox.top + 2),
        width: Math.max(48, Math.round(stageBox.width - insetLeft - insetRight)),
        height: Math.max(48, Math.round(stageBox.height - 2)),
      });
    }
    if (!els.controlBar.classList.contains('pill-hidden')) {
      const barBox = els.controlBar.getBoundingClientRect();
      if (barBox.width > 0 && barBox.height > 0) {
        rects.push({
          x: Math.round(barBox.left - 3),
          y: Math.round(barBox.top - 3),
          width: Math.round(barBox.width + 6),
          height: Math.round(barBox.height + 6),
        });
      }
    }
    return rects;
  }

  function measureAndReportLayout(force = false) {
    requestAnimationFrame(() => {
      const scale = Math.max(0.6, Math.min(1.6, Number(petSettings.scale) || 1.0));
      const baseCollapsed = Math.ceil(235 * Math.max(0.88, scale));
      const rect = els.petStack.getBoundingClientRect();
      const rawHeight = Math.ceil(rect.height + 16);
      const height = popoverOpen
        ? Math.min(620, Math.max(460, rawHeight))
        : Math.max(baseCollapsed, Math.min(360, rawHeight));

      const hitRects = collectInteractiveHitRects();
      const rectsJson = JSON.stringify(hitRects);

      if (force || lastReportedOpen !== popoverOpen || Math.abs(lastReportedHeight - height) > 3) {
        lastReportedOpen = popoverOpen;
        lastReportedHeight = height;
        lastReportedRectsJson = rectsJson;
        postBridge({
          action: 'setPopoverOpen',
          open: popoverOpen,
          height,
          scale,
          hitRects,
          viewportHeight: window.innerHeight,
        });
      } else if (rectsJson !== lastReportedRectsJson) {
        lastReportedRectsJson = rectsJson;
        postBridge({
          action: 'updateHitRects',
          hitRects,
          viewportHeight: window.innerHeight,
        });
      }
    });
  }

  function setPopoverOpen(nextOpen) {
    popoverOpen = Boolean(nextOpen);
    els.quotaPopover.classList.toggle('hidden', !popoverOpen);
    els.quotaPill.classList.toggle('open', popoverOpen);
    if (popoverOpen) {
      hideSpeechBubble();
      syncCalibrateInputsFromState();
    } else if (calibrateOpen) {
      setCalibrateOpen(false, false);
    }
    measureAndReportLayout(true);
  }

  function setCalibrateOpen(nextOpen, report = true) {
    calibrateOpen = Boolean(nextOpen);
    els.calibrateDrawer.classList.toggle('hidden', !calibrateOpen);
    els.calibrateToggleBtn.classList.toggle('active', calibrateOpen);
    els.calStatus.textContent = '';
    els.calStatus.classList.remove('error');
    if (calibrateOpen) syncCalibrateInputsFromState();
    if (report) measureAndReportLayout(true);
  }

  function syncCalibrateInputsFromState() {
    const pools = Array.isArray(currentState?.pools) ? currentState.pools : [];
    const gem = pools.find((p) => p.id === 'gemini') || pools[0] || {};
    const claude = pools.find((p) => p.id === 'claudeGpt') || pools[1] || {};
    const tier = currentState?.planTier || gem.planTier || gem.fiveHour?.planTier || 'ultra';

    if (els.calPlanTierSelect) {
      els.calPlanTierSelect.value = tier === 'pro' ? 'pro' : 'ultra';
    }

    const gem5 = gem.fiveHour?.remainingPct ?? gem.fiveHour?.estimatedRemainingPct ?? 100;
    const gem7 = gem.weekly?.remainingPct ?? gem.weekly?.estimatedRemainingPct ?? 100;
    const claude5 = claude.fiveHour?.remainingPct ?? claude.fiveHour?.estimatedRemainingPct ?? 100;
    const claude7 = claude.weekly?.remainingPct ?? claude.weekly?.estimatedRemainingPct ?? 100;

    if (els.calGem5hPct) els.calGem5hPct.value = clampPct(gem5, 100).toFixed(1);
    if (els.calGem5hReset) els.calGem5hReset.value = gem.fiveHour?.resetInText || '5h 0m';
    if (els.calGem7dPct) els.calGem7dPct.value = clampPct(gem7, 100).toFixed(1);
    if (els.calGem7dReset) els.calGem7dReset.value = gem.weekly?.resetInText || '7d 0h';

    if (els.calClaude5hPct) els.calClaude5hPct.value = clampPct(claude5, 100).toFixed(1);
    if (els.calClaude5hReset) els.calClaude5hReset.value = claude.fiveHour?.resetInText || '5h 0m';
    if (els.calClaude7dPct) els.calClaude7dPct.value = clampPct(claude7, 100).toFixed(1);
    if (els.calClaude7dReset) els.calClaude7dReset.value = claude.weekly?.resetInText || '7d 0h';

    const isStale = pools.some(
      (p) => p.sourceMode === 'calibrated' && Boolean(p.fiveHour?.stale || p.weekly?.stale)
    );
    if (els.calStaleBadge) {
      els.calStaleBadge.classList.toggle('hidden', !isStale);
    }
  }

  function formatRemainingPctText(rem) {
    return `${clampPct(rem, 100).toFixed(1)}%`;
  }

  function createQuotaRow(labelText, windowObj, isEstimated = false) {
    const rawRem = isEstimated
      ? (windowObj?.estimatedRemainingPct ?? windowObj?.remainingPct ?? 100)
      : (windowObj?.remainingPct ?? windowObj?.estimatedRemainingPct ?? 100);
    const rem = clampPct(rawRem, 100);
    const tier = statusTier(rem);
    const row = document.createElement('div');
    row.className = 'quota-row';

    const label = document.createElement('span');
    label.className = 'quota-win-label';
    label.textContent = labelText;

    const track = document.createElement('div');
    track.className = 'quota-track';
    const fill = document.createElement('div');
    fill.className = `quota-fill${tier ? ` ${tier}` : ''}`;
    fill.style.width = `${rem.toFixed(1)}%`;
    track.appendChild(fill);

    const remEl = document.createElement('span');
    remEl.className = `quota-rem-text is-bold${isEstimated ? ' is-est' : ''}`;
    const prefix = document.createElement('span');
    prefix.className = 'prefix';
    prefix.textContent = '余 ';
    remEl.append(prefix, document.createTextNode(formatRemainingPctText(rem)));

    const resetEl = document.createElement('span');
    resetEl.className = `quota-reset-text${isEstimated ? ' is-est' : ''}`;
    resetEl.textContent = isEstimated ? '估算' : (windowObj?.resetInText || '--');

    row.append(label, track, remEl, resetEl);
    return row;
  }

  function renderPools(pools) {
    const list = Array.isArray(pools) ? pools : [];
    els.popoverPools.textContent = '';
    let hasUsagePool = false;

    for (const pool of list) {
      const section = document.createElement('div');
      section.className = 'pool-section';

      const headRow = document.createElement('div');
      headRow.className = 'pool-header-row';
      const name = document.createElement('div');
      name.className = 'pool-name';
      name.textContent = pool.name || pool.id;
      headRow.appendChild(name);

      const isUsage = pool.sourceMode === 'usage' || pool.sourceMode === 'budget' || pool.fiveHour?.remainingPct == null;
      const tier = (pool.planTier || pool.fiveHour?.planTier || currentState?.planTier || 'ultra') === 'pro' ? 'Pro' : 'Ultra';

      if (isUsage) {
        hasUsagePool = true;
        const estBadge = document.createElement('span');
        estBadge.className = 'pool-status-badge';
        estBadge.textContent = `估算 (${tier})`;
        headRow.appendChild(estBadge);
      } else if (pool.sourceMode === 'snapshot') {
        const snapBadge = document.createElement('span');
        snapBadge.className = 'pool-status-badge snapshot';
        snapBadge.textContent = '快照';
        headRow.appendChild(snapBadge);
      } else if (pool.fiveHour?.stale || pool.weekly?.stale) {
        const stale = document.createElement('span');
        stale.className = 'stale-badge';
        stale.textContent = '建议更新校准';
        headRow.appendChild(stale);
      } else {
        const calBadge = document.createElement('span');
        calBadge.className = 'pool-status-badge calibrated';
        calBadge.textContent = '已校准';
        headRow.appendChild(calBadge);
      }

      const sub = document.createElement('div');
      sub.className = 'pool-models-sub';
      sub.textContent = pool.modelsLabel || '';
      section.append(headRow, sub);

      section.append(createQuotaRow('5h', pool.fiveHour, isUsage), createQuotaRow('周', pool.weekly, isUsage));
      els.popoverPools.appendChild(section);
    }

    if (hasUsagePool && !calibrateOpen) {
      const calRow = document.createElement('div');
      calRow.className = 'popover-cal-row';
      const calBtn = document.createElement('button');
      calBtn.type = 'button';
      calBtn.className = 'quota-cal-btn';
      calBtn.textContent = '对齐官方 %';
      calBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        setCalibrateOpen(true);
      });
      calRow.appendChild(calBtn);
      els.popoverPools.appendChild(calRow);
    }

    const activePoolId = currentState?.pet?.activePoolId;
    const badgePool = list.find((p) => p.id === activePoolId) || list[0];
    const mode = badgePool?.sourceMode || (badgePool?.fiveHour?.remainingPct == null ? 'usage' : 'calibrated');
    const activeTier = (badgePool?.planTier || currentState?.planTier || 'ultra') === 'pro' ? 'Pro' : 'Ultra';
    els.popoverModeBadge.textContent = mode === 'usage' || mode === 'budget'
      ? `估算 (${activeTier})`
      : (MODE_LABELS[mode] || '已校准');
    els.popoverModeBadge.className = `mode-badge mode-${mode}`;
    if (popoverOpen) measureAndReportLayout(false);
  }

  function renderState(state) {
    if (!state || typeof state !== 'object') return;
    currentState = state;

    // Fix M5: ONLY call applyPetSettings when JSON.stringify(state.petSettings) actually changed!
    if (state.petSettings && typeof state.petSettings === 'object') {
      const nextSettingsJson = JSON.stringify(state.petSettings);
      if (nextSettingsJson !== lastPetSettingsJson) {
        lastPetSettingsJson = nextSettingsJson;
        applyPetSettings(state.petSettings, true);
      }
    }

    const pill = state.pill || {};
    const pools = Array.isArray(state.pools) ? state.pools : [];
    const activePool = pools.find((p) => p.id === state.pet?.activePoolId) || pools[0];
    const fivePct = pill.fiveHourRemainingPct ?? activePool?.fiveHour?.remainingPct ?? null;
    const weekPct = pill.weeklyRemainingPct ?? activePool?.weekly?.remainingPct ?? null;
    const isUsagePill = activePool?.sourceMode === 'usage' || activePool?.sourceMode === 'budget' || fivePct === null || weekPct === null;

    const val5 = isUsagePill
      ? (pill.estimatedFiveHourRemainingPct ?? activePool?.fiveHour?.estimatedRemainingPct ?? 100)
      : fivePct;
    const val7 = isUsagePill
      ? (pill.estimatedWeeklyRemainingPct ?? activePool?.weekly?.estimatedRemainingPct ?? 100)
      : weekPct;

    els.pillUsageText.classList.add('hidden');
    els.pillQuotaParts.classList.remove('hidden');
    els.pillPoolLabel.textContent = pill.poolLabel || 'Gemini';
    els.pill5hVal.textContent = `${clampPct(val5, 100).toFixed(1)}%`;
    els.pill7dVal.textContent = `${clampPct(val7, 100).toFixed(1)}%`;
    els.pill5hDot.className = `pill-dot${statusTier(val5) ? ` ${statusTier(val5)}` : ''}`;
    els.pill7dDot.className = `pill-dot${statusTier(val7) ? ` ${statusTier(val7)}` : ''}`;

    renderPools(pools);

    const pet = state.pet || {};
    const validMoods = new Set([
      'idle',
      'walk',
      'thinking',
      'working',
      'tool',
      'swarm',
      'done',
      'high_burn',
      'rest',
      'sleep',
      'happy',
      'wave',
      'cheer',
      'stretch',
      'sit',
      'pat',
      'dizzy',
    ]);
    const nextMood = validMoods.has(pet.mood) ? pet.mood : 'idle';
    const prevMood = liveMood;
    const prevBurst = livePetMeta.isToolBurst;
    liveMood = nextMood;
    livePetMeta = {
      mood: nextMood,
      activeSubagents: Math.max(0, Number(pet.activeSubagents) || 0),
      tokPerSec: Math.max(0, Number(pet.tokPerSec) || 0),
      isToolBurst: Boolean(pet.isToolBurst),
    };

    applyEffectiveMood();

    if (livePetMeta.isToolBurst && !prevBurst && !isDraggingNative) {
      activeSkinCtrl?.burstParticles?.('stars', 4);
      activeSkinCtrl?.impulse?.({ s: 0.06, yv: -32 });
    }

    const now = Date.now();
    if (hasRenderedOnce && prevMood !== nextMood && nextMood !== 'idle') {
      if (nextMood === 'rest' && now - lastRestTipAt > 180000) {
        lastRestTipAt = now;
        const msg = pickPackPhrase('rest', REST_FALLBACK_PHRASES);
        if (msg) showSpeechBubble(msg, 4600);
      } else if (nextMood === 'high_burn' && now - lastBurnTipAt > 120000) {
        lastBurnTipAt = now;
        const msg = pickPackPhrase('high_burn', HIGH_BURN_FALLBACK_PHRASES);
        if (msg) showSpeechBubble(msg, 3800);
      } else if (nextMood !== 'rest' && nextMood !== 'high_burn') {
        const phrase = pickPackPhrase(nextMood);
        if (phrase) showSpeechBubble(phrase, 2900);
      }
      if (nextMood === 'done') {
        activeSkinCtrl?.impulse?.({ s: 0.1, yv: -145 });
        activeSkinCtrl?.burstParticles?.('stars', 6);
      }
    }
    hasRenderedOnce = true;
  }

  // --- Rich Interactions: Poke, Multi-Poke Dizzy, Head-Pat, and Banana-Star Candy Treat ---

  function triggerPoke(withBubble = true) {
    if (interactionOverride === 'dizzy' || interactionOverride === 'treat') return;

    const pack = getActivePack();
    const candidatePoses = ['happy', 'wave', 'cheer', 'stretch'].filter((k) => hasPackPose(pack, k));
    if (candidatePoses.length === 0) candidatePoses.push('happy');
    const pokeState = candidatePoses[pokePoseIdx % candidatePoses.length];
    const variant = pokePoseIdx % 3;
    pokePoseIdx += 1;

    clearInteractionOverride();
    interactionOverride = 'poke';
    els.petStage.classList.add('is-poked');
    els.petStage.dataset.mood = pokeState;
    activeSkinCtrl?.setState?.(pokeState);

    if (variant === 0) {
      activeSkinCtrl?.impulse?.({ s: -0.17, sv: -1.1, yv: -125 });
    } else if (variant === 1) {
      activeSkinCtrl?.impulse?.({ s: 0.12, yv: -195, rotv: -32 });
    } else {
      activeSkinCtrl?.impulse?.({ s: -0.12, yv: -155, rotv: 38 });
    }
    activeSkinCtrl?.burstParticles?.('stars', 4);

    interactionTimer = setTimeout(() => {
      clearInteractionOverride();
      applyEffectiveMood();
    }, 1050);

    if (withBubble) {
      const phrases = buildContextualPhrases();
      const msg = phrases[bubbleCycleIdx % phrases.length];
      bubbleCycleIdx = (bubbleCycleIdx + 1) % phrases.length;
      showSpeechBubble(msg, 3400);
    }
  }

  function triggerDizzy() {
    clearTimeout(dblClickTimer);
    clearInteractionOverride();
    interactionOverride = 'dizzy';

    els.petStage.dataset.mood = 'dizzy';
    activeSkinCtrl?.setState?.('dizzy');
    activeSkinCtrl?.setDizzy?.(true);
    activeSkinCtrl?.impulse?.({ s: -0.18, sv: -1.0, yv: -95, rotv: 48 });
    activeSkinCtrl?.burstParticles?.('stars', 7);

    const packLine = pickPackPhrase('dizzy', null);
    const msg = packLine || DIZZY_FALLBACK_PHRASES[dizzyLineIdx++ % DIZZY_FALLBACK_PHRASES.length];
    showSpeechBubble(msg, 3300);

    interactionTimer = setTimeout(() => {
      clearInteractionOverride();
      applyEffectiveMood();
    }, 3200);
  }

  function triggerHeadPat() {
    if (isDraggingNative || interactionOverride === 'dizzy' || interactionOverride === 'treat') return;

    const now = performance.now();
    const wasAlreadyPatting = interactionOverride === 'pat';

    clearTimeout(interactionTimer);
    interactionOverride = 'pat';
    els.petStage.classList.add('is-patting');
    els.petStage.dataset.mood = 'pat';
    activeSkinCtrl?.setState?.('pat');
    activeSkinCtrl?.setRosyBlush?.(true);

    if (now - lastPatImpulseAt >= 135) {
      lastPatImpulseAt = now;
      activeSkinCtrl?.impulse?.({
        s: -0.095,
        sv: -0.68,
        rot: (Math.random() - 0.5) * 4.5,
      });
      activeSkinCtrl?.burstParticles?.('hearts', 2);
    }

    if (!wasAlreadyPatting) {
      const packLine = pickPackPhrase('pat', null);
      const msg = packLine || PAT_FALLBACK_PHRASES[patLineIdx++ % PAT_FALLBACK_PHRASES.length];
      showSpeechBubble(msg, 3200);
    }

    interactionTimer = setTimeout(() => {
      clearInteractionOverride();
      applyEffectiveMood();
    }, 1750);
  }

  function createBananaStarCandyEl() {
    const el = document.createElement('div');
    el.className = 'pet-flying-candy';
    el.innerHTML = `
      <svg width="26" height="26" viewBox="0 0 28 28" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <defs>
          <linearGradient id="gpCandyGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#fef08a" />
            <stop offset="55%" stop-color="#fbbf24" />
            <stop offset="100%" stop-color="#f472b6" />
          </linearGradient>
        </defs>
        <path d="M5 17 L2 13 L6 12 Z M23 11 L26 15 L22 16 Z" fill="#f472b6" opacity="0.92" />
        <path d="M8 18 C8 10.5 14.5 6.5 21 9.5 C17.5 11.2 14.8 14.2 15.2 19.2 C11.8 20.5 8.8 19.8 8 18 Z" fill="url(#gpCandyGrad)" stroke="#fef9c3" stroke-width="1.1" />
        <path d="M19 4.5 C19.6 7.1 20.4 7.9 23 8.5 C20.4 9.1 19.6 9.9 19 12.5 C18.4 9.9 17.6 9.1 15 8.5 C17.6 7.9 18.4 7.1 19 4.5 Z" fill="#fef08a" />
      </svg>`;
    return el;
  }

  function triggerFeedTreat() {
    if (isDraggingNative || !els.petFlightLayer) return;
    if (candyFlightRaf) {
      cancelAnimationFrame(candyFlightRaf);
      candyFlightRaf = 0;
    }
    els.petFlightLayer.textContent = '';

    clearTimeout(dblClickTimer);
    clearInteractionOverride();
    interactionOverride = 'treat';

    const stageRect = els.petStage.getBoundingClientRect();
    const w = Math.max(120, stageRect.width || 184);
    const h = Math.max(110, stageRect.height || 158);

    // Anticipation wave while watching the incoming banana-star candy
    const anticipatePose = hasPackPose(getActivePack(), 'wave') ? 'wave' : 'happy';
    els.petStage.dataset.mood = anticipatePose;
    activeSkinCtrl?.setState?.(anticipatePose);
    activeSkinCtrl?.impulse?.({ s: 0.07, yv: -45 });

    const candyEl = createBananaStarCandyEl();
    els.petFlightLayer.appendChild(candyEl);

    const startX = w - 16;
    const startY = h - 18;
    const ctrlX = w * 0.82;
    const ctrlY = h * 0.05;
    const targetX = w * 0.5;
    const targetY = h * 0.45;
    const flightDurationMs = 430;
    const t0 = performance.now();

    function stepCandy(now) {
      const p = clamp((now - t0) / flightDurationMs, 0, 1);
      const inv = 1 - p;
      // Parabolic / quadratic Bezier arc into hands/mouth
      const cx = inv * inv * startX + 2 * inv * p * ctrlX + p * p * targetX;
      const cy = inv * inv * startY + 2 * inv * p * ctrlY + p * p * targetY;
      const sc = 0.78 + Math.sin(p * Math.PI) * 0.38;
      const deg = -25 + p * 380;
      candyEl.style.transform = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) scale(${sc.toFixed(2)}) rotate(${deg.toFixed(0)}deg)`;

      if (p < 1) {
        candyFlightRaf = requestAnimationFrame(stepCandy);
        return;
      }

      candyFlightRaf = 0;
      candyEl.remove();

      // Step 1: Chomp squash!
      activeSkinCtrl?.impulse?.({ s: -0.19, sv: -1.15 });
      const joyPose = hasPackPose(getActivePack(), 'cheer') ? 'cheer' : 'happy';
      els.petStage.dataset.mood = joyPose;
      activeSkinCtrl?.setState?.(joyPose);

      // Step 2: Joyful jump + golden sparkle & heart burst!
      setTimeout(() => {
        if (interactionOverride !== 'treat') return;
        activeSkinCtrl?.impulse?.({ s: 0.14, yv: -235, rotv: -18 });
        activeSkinCtrl?.burstParticles?.('treat', 11);
      }, 105);

      const packLine = pickPackPhrase('treat', null);
      const msg = packLine || TREAT_FALLBACK_PHRASES[treatLineIdx++ % TREAT_FALLBACK_PHRASES.length];
      showSpeechBubble(msg, 3500);

      interactionTimer = setTimeout(() => {
        clearInteractionOverride();
        applyEffectiveMood();
      }, 1950);
    }

    candyFlightRaf = requestAnimationFrame(stepCandy);
  }

  // --- Data & SSE Stream ---

  async function fetchPetsAndSettings() {
    try {
      const [petsRes, settingsRes] = await Promise.all([
        apiFetch('/api/pets', { cache: 'no-store' }).catch(() => null),
        apiFetch('/api/pet-settings', { cache: 'no-store' }).catch(() => null),
      ]);
      if (petsRes && petsRes.ok) {
        const data = await petsRes.json().catch(() => ({}));
        if (Array.isArray(data.pets)) petCatalog = data.pets;
      }
      if (settingsRes && settingsRes.ok) {
        const data = await settingsRes.json().catch(() => ({}));
        if (data.settings) applyPetSettings(data.settings, true);
      } else {
        applyPetSkin(true);
      }
    } catch {
      applyPetSkin(true);
    }
  }

  async function fetchInitialState() {
    if (document.hidden || window.__agyIsSuspended) return;
    try {
      const res = await apiFetch('/api/state', { cache: 'no-store' });
      if (!res.ok) return;
      renderState(await res.json());
    } catch {}
  }

  function connectEvents() {
    let source = null;
    let reconnectTimer = null;
    let fallbackPollTimer = null;

    function startFallbackPoll() {
      if (fallbackPollTimer) return;
      fallbackPollTimer = setInterval(() => {
        if (document.hidden || window.__agyIsSuspended) return;
        fetchInitialState();
      }, 3000);
    }

    function stopFallbackPoll() {
      if (fallbackPollTimer) {
        clearInterval(fallbackPollTimer);
        fallbackPollTimer = null;
      }
    }

    function handleIncomingStateRaw(rawData) {
      if (!rawData) return;
      try {
        const parsed = JSON.parse(rawData);
        if (parsed && typeof parsed === 'object') {
          stopFallbackPoll();
          renderState(parsed);
        }
      } catch {}
    }

    function openStream() {
      if (document.hidden || window.__agyIsSuspended) return;
      if (source) {
        try { source.close(); } catch {}
        source = null;
      }
      if (typeof EventSource !== 'function') {
        startFallbackPoll();
        return;
      }

      const sseUrl = sidecarToken
        ? `/api/events?token=${encodeURIComponent(sidecarToken)}`
        : '/api/events';

      try {
        source = new EventSource(sseUrl);
      } catch {
        startFallbackPoll();
        return;
      }

      source.onopen = () => {
        stopFallbackPoll();
      };

      // Supports both standard default SSE (`data: <state JSON>`) and named `event: state`
      source.onmessage = (evt) => handleIncomingStateRaw(evt.data);
      source.addEventListener('state', (evt) => handleIncomingStateRaw(evt.data));

      source.addEventListener('pet-settings', (evt) => {
        try {
          const parsed = JSON.parse(evt.data);
          const next = parsed?.settings || parsed;
          fetchPetsAndSettings().then(() => {
            if (next && typeof next === 'object') {
              const sig = JSON.stringify(next);
              if (sig !== lastPetSettingsJson) {
                applyPetSettings(next, true);
              }
            }
          });
        } catch {}
      });

      source.onerror = () => {
        try { source.close(); } catch {}
        source = null;
        startFallbackPoll();
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(openStream, 4500);
      };
    }

    const onWakeOrVisible = () => {
      if (document.hidden || window.__agyIsSuspended) {
        clearTimeout(reconnectTimer);
        if (source) {
          try { source.close(); } catch {}
          source = null;
        }
        stopFallbackPoll();
      } else {
        fetchInitialState();
        if (!source) openStream();
      }
    };

    document.addEventListener('visibilitychange', onWakeOrVisible);
    window.addEventListener('agy:suspend-change', onWakeOrVisible);

    openStream();
  }

  async function submitCalibration(payload) {
    els.calSaveBtn.disabled = true;
    els.calResetBtn.disabled = true;
    els.calStatus.classList.remove('error');
    els.calStatus.textContent = '保存中...';
    try {
      const res = await apiFetch('/api/quota/calibrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      renderState(data);
      els.calStatus.textContent = '已保存';
      setTimeout(() => { if (els.calStatus.textContent === '已保存') els.calStatus.textContent = ''; }, 1800);
    } catch (err) {
      els.calStatus.classList.add('error');
      els.calStatus.textContent = err.message || '保存失败';
    } finally {
      els.calSaveBtn.disabled = false;
      els.calResetBtn.disabled = false;
    }
  }

  function setupPointerDrag(targetEl, options = {}) {
    let startX = 0, startY = 0, lastX = 0, lastY = 0, lastTs = 0;
    let pointerId = null;
    let dragging = false;

    targetEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (options.ignoreSelector && e.target.closest(options.ignoreSelector)) return;
      pointerId = e.pointerId;
      startX = e.screenX; startY = e.screenY;
      lastX = e.screenX; lastY = e.screenY;
      lastTs = performance.now();
      dragging = false;
    });

    targetEl.addEventListener('pointermove', (e) => {
      if (pointerId !== e.pointerId) return;
      if (!dragging && Math.hypot(e.screenX - startX, e.screenY - startY) > 4) {
        dragging = true;
        try { targetEl.setPointerCapture(pointerId); } catch {}
        if (!isNative && options.isPet) window.__agyNativeDrag('start');
      }
      if (dragging) {
        const now = performance.now();
        const dt = Math.max(0.008, (now - lastTs) / 1000);
        const deltaX = e.screenX - lastX;
        const deltaY = e.screenY - lastY;
        lastX = e.screenX; lastY = e.screenY;
        lastTs = now;
        if (!isNative && options.isPet) {
          activeSkinCtrl?.setDragVelocity?.(deltaX / dt, deltaY / dt);
        }
        if (deltaX !== 0 || deltaY !== 0) {
          postBridge({ action: 'dragMove', deltaX, deltaY });
        }
      }
    });

    const endDrag = (e) => {
      if (pointerId !== e.pointerId) return;
      const wasDragging = dragging;
      pointerId = null;
      dragging = false;
      try { if (targetEl.hasPointerCapture(e.pointerId)) targetEl.releasePointerCapture(e.pointerId); } catch {}
      if (wasDragging) {
        suppressNextClick = true;
        setTimeout(() => { suppressNextClick = false; }, 80);
        if (isNative) postBridge({ action: 'dragEnd' });
        else if (options.isPet) window.__agyNativeDrag('end', 360);
      }
    };

    targetEl.addEventListener('pointerup', endDrag);
    targetEl.addEventListener('pointercancel', endDrag);
  }

  function showBrowserContextMenu(x, y) {
    closeBrowserContextMenu();
    const menu = document.createElement('div');
    menu.className = 'browser-context-menu';
    const items = [
      { label: '打开 GemiPulse', fn: () => openModal({ subview: 'insights' }) },
      { label: '投喂香蕉星糖', fn: () => triggerFeedTreat() },
      { label: '星灵定制工坊', fn: () => openModal({ subview: 'studio' }) },
      { label: '切换：双子猫娘 · 胖次狐Q版', fn: () => applyPetSettings({ activePetId: 'gemini-neko-tan' }, false) },
      { label: '切换：星穹双子娘', fn: () => applyPetSettings({ activePetId: 'gemini-star' }, false) },
      { label: '切换：星辉猫娘', fn: () => applyPetSettings({ activePetId: 'gemini-neko' }, false) },
      { label: '切换：星轨魔女', fn: () => applyPetSettings({ activePetId: 'gemini-witch' }, false) },
    ];
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = item.label;
      btn.onclick = () => { closeBrowserContextMenu(); item.fn(); };
      menu.appendChild(btn);
    }
    menu.style.left = `${Math.min(window.innerWidth - 184, Math.max(6, x))}px`;
    menu.style.top = `${Math.min(window.innerHeight - 210, Math.max(6, y))}px`;
    document.body.appendChild(menu);
    browserMenuEl = menu;
  }

  function closeBrowserContextMenu() {
    if (browserMenuEl) {
      browserMenuEl.remove();
      browserMenuEl = null;
    }
  }

  // --- Native Hooks Exposed to Swift WKWebView ---

  // Fix M3: Proportional landing squash-and-rebound spring + star dust WITHOUT calling triggerPoke!
  window.__agyNativeDrag = (phase, impactSpeed = 0) => {
    if (phase === 'start') {
      isDraggingNative = true;
      clearTimeout(dblClickTimer);
      clearInteractionOverride();
      els.petStage.classList.add('is-dragging');
      hideSpeechBubble();
      applyEffectiveMood();
      activeSkinCtrl?.impulse?.({ s: 0.08, yv: -35 });
    } else if (phase === 'end') {
      isDraggingNative = false;
      els.petStage.classList.remove('is-dragging');
      activeSkinCtrl?.setDragVelocity?.(0, 0);

      const speed = Math.max(0, Number(impactSpeed) || 280);
      const normImpact = clamp(speed / 1100, 0.28, 1.0);

      clearInteractionOverride();
      interactionOverride = 'landing';
      const landPose = hasPackPose(getActivePack(), 'happy') ? 'happy' : 'idle';
      els.petStage.dataset.mood = landPose;
      activeSkinCtrl?.setState?.(landPose);
      activeSkinCtrl?.impulse?.({
        s: -0.14 - 0.16 * normImpact,
        sv: -1.35 * normImpact,
        y: 2.2 * normImpact,
        yv: 42 * normImpact,
      });
      activeSkinCtrl?.burstParticles?.('dust', Math.round(4 + normImpact * 5));

      if (speed > 720) {
        showSpeechBubble('咻——安全着陆！✦', 2200);
      }

      interactionTimer = setTimeout(() => {
        if (interactionOverride === 'landing') {
          clearInteractionOverride();
          applyEffectiveMood();
        }
      }, 420);
    }
  };

  window.__agyNativeDragMove = (vx, vy) => {
    activeSkinCtrl?.setDragVelocity?.(vx, vy);
  };

  window.__agyNativeBounce = (bounceSpeed = 320) => {
    const norm = clamp((Number(bounceSpeed) || 320) / 1000, 0.22, 0.9);
    activeSkinCtrl?.impulse?.({ s: -0.12 - 0.12 * norm, sv: -0.9 * norm });
    activeSkinCtrl?.burstParticles?.('dust', 3);
  };

  // Velocity-coupled ground displacement walk step (Zero Moonwalking!)
  window.__agyNativeStep = (dx, vx, dir) => {
    const d = Number(dir) || 0;
    const prevDir = walkDir;
    walkDir = d;
    els.petStage.classList.toggle('is-walking', d !== 0);
    if ((prevDir === 0) !== (d === 0)) {
      applyEffectiveMood();
    }
    activeSkinCtrl?.stepWalk?.(dx, vx, d);
  };

  window.__agyNativeWalk = (dir) => {
    const d = Number(dir) || 0;
    walkDir = d;
    els.petStage.classList.toggle('is-walking', d !== 0);
    if (d !== 0) {
      activeSkinCtrl?.setFlip?.(d < 0, true);
    }
    applyEffectiveMood();
  };

  window.__agyNativeCursor = (nx, ny, near) => {
    if (localPointerInside) return;
    activeSkinCtrl?.setGaze?.(nx, ny, Boolean(near));
  };

  window.__agyFeedTreat = () => {
    triggerFeedTreat();
  };

  window.__agySetSuspended = (suspended) => {
    const next = Boolean(suspended);
    if (window.__agyIsSuspended === next) return;
    window.__agyIsSuspended = next;
    document.body.classList.toggle('is-suspended', next);
    activeSkinCtrl?.setSuspended?.(next);
    window.dispatchEvent(new CustomEvent('agy:suspend-change', { detail: { suspended: next } }));
  };

  window.__agyPetSetPopover = (open) => setPopoverOpen(Boolean(open));
  window.__agyPetCollapsePopover = () => {
    setPopoverOpen(false);
    hideSpeechBubble();
  };
  window.__gemipulseCollapsePopover = window.__agyPetCollapsePopover;

  // --- Wire UI & Gesture Events ---

  els.quotaPill.addEventListener('click', (e) => {
    if (suppressNextClick) { e.preventDefault(); e.stopPropagation(); return; }
    setPopoverOpen(!popoverOpen);
  });

  els.analyticsBtn.addEventListener('click', () => openModal({ subview: 'insights' }));
  els.openInsightsBtn.addEventListener('click', () => openModal({ subview: 'insights' }));
  els.openStudioBtn.addEventListener('click', () => openModal({ subview: 'studio' }));

  if (els.petTreatBtn) {
    els.petTreatBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    els.petTreatBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      triggerFeedTreat();
    });
    els.petTreatBtn.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
  }

  els.calibrateToggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setCalibrateOpen(!calibrateOpen);
  });

  if (els.calPlanTierSelect) {
    els.calPlanTierSelect.addEventListener('change', () => {
      const planTier = els.calPlanTierSelect.value === 'pro' ? 'pro' : 'ultra';
      const anyCalibrated = Array.isArray(currentState?.pools)
        && currentState.pools.some((p) => p.sourceMode === 'calibrated');
      if (!anyCalibrated) {
        submitCalibration({ planTier });
      }
    });
  }

  els.calibrateDrawer.addEventListener('submit', (e) => {
    e.preventDefault();
    const now = Date.now();
    const planTier = els.calPlanTierSelect?.value === 'pro' ? 'pro' : 'ultra';
    const gem5ResetText = els.calGem5hReset?.value?.trim() || '5h 0m';
    const gem7ResetText = els.calGem7dReset?.value?.trim() || '7d 0h';
    const claude5ResetText = els.calClaude5hReset?.value?.trim() || '5h 0m';
    const claude7ResetText = els.calClaude7dReset?.value?.trim() || '7d 0h';

    submitCalibration({
      mode: 'calibrated',
      planTier,
      pools: {
        gemini: {
          fiveHourRemainingPct: clampPct(els.calGem5hPct?.value, 100),
          fiveHourResetAt: new Date(now + parseResetDurationMs(gem5ResetText, 5 * 3600000)).toISOString(),
          fiveHourResetInText: gem5ResetText,
          weeklyRemainingPct: clampPct(els.calGem7dPct?.value, 100),
          weeklyResetAt: new Date(now + parseResetDurationMs(gem7ResetText, 7 * 86400000)).toISOString(),
          weeklyResetInText: gem7ResetText,
        },
        claudeGpt: {
          fiveHourRemainingPct: clampPct(els.calClaude5hPct?.value, 100),
          fiveHourResetAt: new Date(now + parseResetDurationMs(claude5ResetText, 5 * 3600000)).toISOString(),
          fiveHourResetInText: claude5ResetText,
          weeklyRemainingPct: clampPct(els.calClaude7dPct?.value, 100),
          weeklyResetAt: new Date(now + parseResetDurationMs(claude7ResetText, 7 * 86400000)).toISOString(),
          weeklyResetInText: claude7ResetText,
        },
      },
    });
  });

  els.calResetBtn.addEventListener('click', () => {
    const planTier = els.calPlanTierSelect?.value === 'pro' ? 'pro' : 'ultra';
    submitCalibration({ mode: 'usage', resetToDefault: true, planTier });
  });

  // Cursor Gaze Lean & Head-Patting (`摸头杀`: >=3 horizontal reversals within 800ms over upper 50% of .pet-stage)
  els.petStage.addEventListener('pointerenter', () => {
    localPointerInside = true;
  });

  els.petStage.addEventListener('pointermove', (e) => {
    if (isDraggingNative || popoverOpen) return;
    localPointerInside = true;

    const rect = els.petStage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.52;
    const nx = clamp((e.clientX - cx) / (rect.width * 0.55), -1, 1);
    const ny = clamp((e.clientY - cy) / (rect.height * 0.55), -1, 1);
    activeSkinCtrl?.setGaze?.(nx, ny, true);

    if (e.target.closest('#petTreatBtn')) return;

    const relY = (e.clientY - rect.top) / rect.height;
    if (relY >= 0 && relY <= 0.52) {
      const now = performance.now();
      if (lastPatX === null) {
        lastPatX = e.clientX;
        return;
      }
      const dx = e.clientX - lastPatX;
      if (Math.abs(dx) >= 5.5) {
        const dir = dx > 0 ? 1 : -1;
        lastPatX = e.clientX;
        if (lastPatDir !== 0 && dir !== lastPatDir) {
          patReversalTimes.push(now);
          patReversalTimes = patReversalTimes.filter((t) => now - t <= 800);
          if (patReversalTimes.length >= 3 || interactionOverride === 'pat') {
            triggerHeadPat();
          }
        }
        lastPatDir = dir;
      }
    } else {
      lastPatX = null;
      lastPatDir = 0;
    }
  });

  els.petStage.addEventListener('pointerleave', () => {
    localPointerInside = false;
    lastPatX = null;
    lastPatDir = 0;
    activeSkinCtrl?.setGaze?.(0, 0, false);
  });

  // Click / Multi-Poke (>=5 clicks within 2.2s -> Dizzy!) / Double-Click Modal Disambiguation
  els.petStage.addEventListener('click', (e) => {
    if (suppressNextClick) return;
    if (e.target.closest('#petTreatBtn')) return;

    // Cancel pending 2-click modal toggle if user continues rapid-poking (3rd+ click)
    if (e.detail >= 3) {
      clearTimeout(dblClickTimer);
      dblClickTimer = null;
    }

    const now = performance.now();
    pokeClickTimes.push(now);
    while (pokeClickTimes.length > 0 && now - pokeClickTimes[0] > 2200) {
      pokeClickTimes.shift();
    }

    if (pokeClickTimes.length >= 5) {
      pokeClickTimes.length = 0;
      triggerDizzy();
      return;
    }

    if (petSettings.clickBehavior === 'openModal') {
      openModal({ subview: 'insights' });
      return;
    }
    triggerPoke(true);
  });

  els.petStage.addEventListener('dblclick', (e) => {
    if (e.target.closest('#petTreatBtn')) return;
    e.preventDefault();
    clearTimeout(dblClickTimer);
    dblClickTimer = setTimeout(() => {
      dblClickTimer = null;
      if (interactionOverride === 'dizzy') return;
      hideSpeechBubble();
      toggleModal({ subview: 'insights' });
    }, 200);
  });

  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!postBridge({ action: 'openContextMenu' })) {
      showBrowserContextMenu(e.clientX, e.clientY);
    }
  });

  document.addEventListener('pointerdown', (e) => {
    if (browserMenuEl && !browserMenuEl.contains(e.target)) closeBrowserContextMenu();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeBrowserContextMenu();
      if (popoverOpen) setPopoverOpen(false);
    }
  });

  window.addEventListener('agy:refresh', () => {
    fetchPetsAndSettings();
    fetchInitialState();
  });

  window.addEventListener('resize', () => {
    measureAndReportLayout(false);
  });

  setupPointerDrag(els.popoverHeader, { ignoreSelector: 'button' });
  if (!isNative) {
    setupPointerDrag(els.petStage, { isPet: true, ignoreSelector: '#petTreatBtn' });
    setupPointerDrag(els.quotaPill);
  }

  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => {
      measureAndReportLayout(false);
    });
    ro.observe(els.petStack);
  }

  fetchPetsAndSettings();
  fetchInitialState();
  connectEvents();
  measureAndReportLayout(true);
})();
