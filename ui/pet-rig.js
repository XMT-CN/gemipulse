(() => {
  'use strict';

  function resolveNativeBridge(channel) {
    const webkitBridge = window.webkit?.messageHandlers?.[channel];
    if (webkitBridge && typeof webkitBridge.postMessage === 'function') {
      return webkitBridge;
    }
    const webview2 = window.chrome?.webview;
    if (webview2 && typeof webview2.postMessage === 'function') {
      return {
        postMessage(payload) {
          webview2.postMessage({ channel, ...(payload && typeof payload === 'object' ? payload : { payload }) });
        },
      };
    }
    return null;
  }

  const petBridge = resolveNativeBridge('petBridge');
  const isNative = Boolean(petBridge && typeof petBridge.postMessage === 'function');
  const isMacPlatform = /mac|darwin/i.test(String(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || ''));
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
    activePetId: 'gemini-neko-tan',
    desktopPetEnabled: true,
    scale: 1.0,
    opacity: 1.0,
    privacyBlur: false,
    showSpeechBubble: true,
    showPill: false,
    compactPill: false,
    pillAutoTightest: false,
    roamEnabled: false,
    roamScope: 'fullscreen',
    edgePeekEnabled: true,
    edgePeekIdleSec: 35,
    restReminderEnabled: true,
    alwaysOnTop: true,
    themeMode: 'system',
    clickBehavior: 'interact',
    completionChimeEnabled: false,
    clipboardGuardEnabled: false,
    ghostModeEnabled: false,
    circadianGlowEnabled: true,
    weatherSyncEnabled: false,
    focusMinutes: 0,
    focusEndAtMs: 0,
    equippedProps: [],
    customPhrases: {},
  };

  const PEEK_FALLBACK_PHRASES = [
    '偷偷躲在屏幕边瞄你写代码喵～✦',
    '嘘…只露个小脑袋应该没人发现吧？',
    '探个小耳朵出来透透气～碰碰我就出来陪你哦！',
  ];

  const TOP_PULL_FALLBACK_PHRASES = [
    '呀！倒过来了…快扶正呀 >///<',
  ];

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
    popoverCloseBtn: document.getElementById('popoverCloseBtn'),
    popoverLiveSummary: document.getElementById('popoverLiveSummary'),
    popoverWorkspaceLabel: document.getElementById('popoverWorkspaceLabel'),
    popoverTodayLabel: document.getElementById('popoverTodayLabel'),
    popoverTpsLabel: document.getElementById('popoverTpsLabel'),
    popoverAlertBanner: document.getElementById('popoverAlertBanner'),
    pillAutoTightestBtn: document.getElementById('pillAutoTightestBtn'),
    accountSwitchBanner: document.getElementById('accountSwitchBanner'),
    popoverPools: document.getElementById('popoverPools'),
    popoverParallelRoots: document.getElementById('popoverParallelRoots'),
    quickCalBar: document.getElementById('quickCalBar'),
    quickPasteCalBtn: document.getElementById('quickPasteCalBtn'),
    switchAccountResetBtn: document.getElementById('switchAccountResetBtn'),
    quickPasteStatus: document.getElementById('quickPasteStatus'),
    calibrateToggleBtn: document.getElementById('calibrateToggleBtn'),
    calibrateDrawer: document.getElementById('calibrateDrawer'),
    calPasteInput: document.getElementById('calPasteInput'),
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
    pillSyncHint: document.getElementById('pillSyncHint'),
    petSpeechBubble: document.getElementById('petSpeechBubble'),
    petHoverHud: document.getElementById('petHoverHud'),
    hoverHudTps: document.getElementById('hoverHudTps'),
    hoverHudTrust: document.getElementById('hoverHudTrust'),
    hoverHud5h: document.getElementById('hoverHud5h'),
    hoverHud7d: document.getElementById('hoverHud7d'),
    hoverHudReset: document.getElementById('hoverHudReset'),
    hoverHudSubagents: document.getElementById('hoverHudSubagents'),
    petActionBadge: document.getElementById('petActionBadge'),
    petFocusRing: document.getElementById('petFocusRing'),
    petFocusBar: document.getElementById('petFocusBar'),
    petFocusText: document.getElementById('petFocusText'),
    petAlertIndicator: document.getElementById('petAlertIndicator'),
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
  let livePetMeta = { mood: 'idle', activeSubagents: 0, activeSubagentNodes: [], tokPerSec: 0, isToolBurst: false };
  let isDraggingNative = false;
  let walkDir = 0;
  let lastNotifiedHitlKey = '';
  let lastNotifiedCompletionId = '';
  const MAX_DISMISSED_COMPLETION_KEYS = 50;
  const dismissedCompletionKeys = new Set();
  function dismissCompletionKey(key) {
    if (!key) return;
    dismissedCompletionKeys.add(key);
    while (dismissedCompletionKeys.size > MAX_DISMISSED_COMPLETION_KEYS) {
      const oldest = dismissedCompletionKeys.values().next().value;
      if (oldest === undefined) break;
      dismissedCompletionKeys.delete(oldest);
    }
  }
  let clipboardSecretAlert = null; // { count, estTokens, expiresAt }
  let clipboardSecretClearTimer = null;
  let currentActionBadgeSpec = null;
  let lastActionBadgeSig = '';
  let focusTickTimer = null;
  let circadianBoundaryTimer = null;
  let focusPendingDeferredAlert = false;
  let eyeCarePendingDeferredAlert = false;
  let restPendingDeferredAlert = false;
  let lastEyeCareTipAt = 0;
  let wasLiveAgentActive = false;
  let nativeWalkZeroMoveTicks = 0;
  let nativeWalkWatchdogTimer = null;
  let peekLayoutFollowupTimer = null;

  function clearNativeWalkWatchdog() {
    if (nativeWalkWatchdogTimer) {
      clearTimeout(nativeWalkWatchdogTimer);
      nativeWalkWatchdogTimer = null;
    }
  }

  function armNativeWalkWatchdog() {
    clearNativeWalkWatchdog();
    if (!isNative) return;
    nativeWalkWatchdogTimer = setTimeout(() => {
      nativeWalkWatchdogTimer = null;
      nativeWalkZeroMoveTicks = 0;
      if (walkDir !== 0 || els.petStage.classList.contains('is-walking')) {
        walkDir = 0;
        els.petStage.classList.remove('is-walking');
        activeSkinCtrl?.stepWalk?.(0, 0, 0, 0);
        applyEffectiveMood();
      }
    }, 200);
  }

  // Edge-Peek & Edge-Aware Clamping state
  let edgePeekSide = null; // 'left' | 'right' | 'top' | 'bottom' | null
  let lastEdgePeekSide = null;
  let topPullHoldTimer = null;
  let topPullFlipTimer = null;
  let topPullActiveUntil = 0;
  let roamActionHopTimer = null;
  let peekEnteredAt = 0;
  let peekHoverWakeTimer = null;
  let browserIdlePeekTimer = null;
  let lastCuriousPeekSent = null;
  let currentStageShiftX = 0;
  let currentVisLeft = 4;
  let currentVisRight = 0;
  let cachedIdleAlphaRatios = null;
  let cachedPeekAlphaRatios = null;
  let cachedPeekBottomAlphaRatios = null;
  let cachedPeekTopAlphaRatios = null;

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
  let isStageHovered = false;

  // Hysteresis & Alerting state
  const hysteresisPctCache = new Map();
  let lastRenderedAccountKey = null;
  let lastRenderedAnchorSig = '';
  const lastAlertBubbleAtByKey = new Map();
  let activeAlerts = [];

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
    const raw = String(text || '')
      .trim()
      .toLowerCase()
      .replace(/^(?:resets?\s+in|重置(?:时间|于)?|剩余)\s*[:：]?\s*/i, '');
    if (!raw) return defaultMs;
    let totalMs = 0;
    let matched = false;
    const d = raw.match(/(\d+(?:\.\d+)?)\s*(?:d|day|days|天)/);
    if (d) { totalMs += Number(d[1]) * 86400000; matched = true; }
    const h = raw.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours|小时|时)/);
    if (h) { totalMs += Number(h[1]) * 3600000; matched = true; }
    const m = raw.match(/(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes|分钟|分)(?![a-z])/);
    if (m) { totalMs += Number(m[1]) * 60000; matched = true; }
    const s = raw.match(/(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds|秒)(?![a-z])/);
    if (s) { totalMs += Number(s[1]) * 1000; matched = true; }
    if (!matched) {
      const hm = raw.match(/^(\d{1,3})\s*:\s*(\d{1,2})$/);
      if (hm) {
        totalMs = Number(hm[1]) * 3600000 + Number(hm[2]) * 60000;
        matched = true;
      } else if (/^\d+(?:\.\d+)?$/.test(raw)) {
        totalMs = Number(raw) * 3600000;
        matched = true;
      }
    }
    return matched && totalMs > 0 ? Math.round(totalMs) : defaultMs;
  }

  function formatCleanResetText(text, defaultMs) {
    const ms = parseResetDurationMs(text, defaultMs);
    const dayMs = 86400000;
    const hourMs = 3600000;
    const minMs = 60000;
    if (ms >= dayMs) {
      const days = Math.floor(ms / dayMs);
      const hours = Math.floor((ms % dayMs) / hourMs);
      const mins = Math.round((ms % hourMs) / minMs);
      return mins > 0 && days === 0 ? `${hours}h ${mins}m` : `${days}d ${hours}h`;
    }
    if (ms >= hourMs) {
      const hours = Math.floor(ms / hourMs);
      const mins = Math.floor((ms % hourMs) / minMs);
      return `${hours}h ${mins}m`;
    }
    return `${Math.max(1, Math.ceil(ms / minMs))}m`;
  }

  function normalizeOcrDur(raw) {
    return String(raw || '')
      .replace(/[óòôöőơớờởỡợøб](?=\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|天|日|小时|分)\b)/gi, '6')
      .replace(/(?<=\d)[oO](?=\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|天|日|小时|分)\b)/g, '0')
      .replace(/(?<![a-zA-Z])[lI|](?=\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|天|日|小时|分)\b)/g, '1')
      .replace(/(?<![a-zA-Z])S(?=\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|天|日|小时|分)\b)/g, '5')
      .replace(/(?<![a-zA-Z])B(?=\s*(?:hours?|hrs?|h|minutes?|mins?|m|小时|分)\b)/g, '8')
      .trim();
  }

  function tryApplyViewUsagePaste(rawClipboard) {
    const txt = String(rawClipboard || '')
      .trim()
      .replace(/(limit|quota|window|left|remaining|used)(resets?)/gi, '$1 $2')
      .replace(/(weekly|5\s*h|7\s*d)(limit|quota|window)/gi, '$1 $2');
    if (!txt) return false;
    const hasMulti = /gemini\s+models|claude\s+and\s+gpt|weekly\s+limit|5h\s+limit/i.test(txt);
    if (!hasMulti) return false;

    const parseSection = (sectionText) => {
      if (!sectionText) return null;
      const out = {};
      const lines = sectionText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const order = [];
      let cur = null;
      for (const line of lines) {
        let lineWin = null;
        if (/\b5\s*h\s*limit\b/i.test(line)) { cur = 'fh'; lineWin = 'fh'; if (!order.includes('fh')) order.push('fh'); }
        else if (/\bweekly(?:\s+limit)?\b/i.test(line)) { cur = 'wk'; lineWin = 'wk'; if (!order.includes('wk')) order.push('wk'); }

        const pctMatches = [...line.matchAll(/(\d+(?:\.\d+)?)\s*%\s*(?:left|remaining)?/gi)];
        for (const pm of pctMatches) {
          const val = clampPct(pm[1], 100);
          const targets = order.length ? order : ['wk', 'fh'];
          const pick = (lineWin && out[lineWin + 'Pct'] === undefined)
            ? lineWin
            : (targets.find((k) => out[k + 'Pct'] === undefined) || cur || 'fh');
          out[pick + 'Pct'] = val;
        }
        const rm = line.match(/resets?\s+in\s+([^\n\r]+)/i);
        if (rm) {
          const durText = normalizeOcrDur(rm[1]);
          const hasDay = /\d+\s*(?:d|day|天)/i.test(durText);
          const target = lineWin || (hasDay ? 'wk' : (out.fhReset === undefined ? 'fh' : 'wk'));
          out[target + 'Reset'] = formatCleanResetText(durText, target === 'wk' ? 7 * 86400000 : 5 * 3600000);
        }
      }
      return (out.wkPct !== undefined || out.fhPct !== undefined) ? out : null;
    };

    const claudeIdx = txt.search(/claude\s+and\s+gpt/i);
    const gemSlice = claudeIdx >= 0 ? txt.slice(0, claudeIdx) : txt;
    const claudeSlice = claudeIdx >= 0 ? txt.slice(claudeIdx) : '';
    const gem = parseSection(gemSlice);
    const claude = parseSection(claudeSlice);
    if (!gem && !claude) return false;

    if (gem) {
      if (gem.fhPct !== undefined && els.calGem5hPct) els.calGem5hPct.value = gem.fhPct.toFixed(1);
      if (gem.fhReset && els.calGem5hReset) els.calGem5hReset.value = gem.fhReset;
      if (gem.wkPct !== undefined && els.calGem7dPct) els.calGem7dPct.value = gem.wkPct.toFixed(1);
      if (gem.wkReset && els.calGem7dReset) els.calGem7dReset.value = gem.wkReset;
    }
    if (claude) {
      if (claude.fhPct !== undefined && els.calClaude5hPct) els.calClaude5hPct.value = claude.fhPct.toFixed(1);
      if (claude.fhReset && els.calClaude5hReset) els.calClaude5hReset.value = claude.fhReset;
      if (claude.wkPct !== undefined && els.calClaude7dPct) els.calClaude7dPct.value = claude.wkPct.toFixed(1);
      if (claude.wkReset && els.calClaude7dReset) els.calClaude7dReset.value = claude.wkReset;
    }
    if (els.calStatus) {
      els.calStatus.classList.remove('error');
      els.calStatus.textContent = '已识别官方 View Usage';
    }
    return true;
  }

  function getActivePack() {
    const id = petSettings.activePetId || 'gemini-neko-tan';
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

  function clearTopPullTimers() {
    if (topPullHoldTimer) {
      clearTimeout(topPullHoldTimer);
      topPullHoldTimer = null;
    }
    if (topPullFlipTimer) {
      clearTimeout(topPullFlipTimer);
      topPullFlipTimer = null;
    }
    topPullActiveUntil = 0;
    document.body.classList.remove('is-top-pull', 'is-top-pull-recovering');
  }

  function clearInteractionOverride() {
    clearTimeout(interactionTimer);
    interactionTimer = null;
    if (topPullHoldTimer || topPullFlipTimer || topPullActiveUntil > 0 || document.body.classList.contains('is-top-pull')) {
      clearTopPullTimers();
    }
    interactionOverride = null;
    els.petStage.classList.remove('is-poked', 'is-patting');
    if (!roamActionHopTimer) {
      els.petStage.classList.remove('is-hop');
    }
    activeSkinCtrl?.setRosyBlush?.(false);
    activeSkinCtrl?.setDizzy?.(false);
  }

  function triggerTopPullSequence() {
    const pack = getActivePack();
    if (!hasPackPose(pack, 'top_pull')) return false;
    if (interactionOverride === 'top_pull' && performance.now() < topPullActiveUntil) {
      return true;
    }
    clearInteractionOverride();
    clearTopPullTimers();
    interactionOverride = 'top_pull';
    topPullActiveUntil = performance.now() + 1250 + 240;
    document.body.classList.add('is-top-pull');
    document.body.classList.remove('is-top-pull-recovering');
    els.petStage.dataset.mood = 'top_pull';
    activeSkinCtrl?.setFlip?.(false, false);
    activeSkinCtrl?.setState?.('top_pull');
    activeSkinCtrl?.setRosyBlush?.(true);
    activeSkinCtrl?.impulse?.({ s: -0.06, sv: -0.35, yv: 28 });

    const line = pickPackPhrase('top_pull', TOP_PULL_FALLBACK_PHRASES);
    if (line) showSpeechBubble(line, 2400, { allowWhileDragging: true });

    topPullHoldTimer = setTimeout(() => {
      topPullHoldTimer = null;
      if (interactionOverride !== 'top_pull') return;
      document.body.classList.add('is-top-pull-recovering');
      topPullFlipTimer = setTimeout(() => {
        topPullFlipTimer = null;
        if (interactionOverride !== 'top_pull') return;
        clearTopPullTimers();
        clearInteractionOverride();
        applyEffectiveMood();
        activeSkinCtrl?.impulse?.({ s: 0.1, sv: 0.65, yv: -40 });
      }, 240);
    }, 1250);
    return true;
  }

  function isCuriousTelemetryMood(mood) {
    return mood === 'thinking' || mood === 'working' || mood === 'tool' || mood === 'swarm' || mood === 'waiting_user' || mood === 'error_halted';
  }

  function syncCuriousPeekState() {
    const pack = getActivePack();
    const hasDedicatedSidePeek = hasPackPose(pack, 'peek');
    const hasDedicatedBottomPeek = hasPackPose(pack, 'peek_bottom');
    const hasDedicatedTopPeek = hasPackPose(pack, 'peek_top');
    const curious = Boolean(edgePeekSide) && isCuriousTelemetryMood(liveMood);
    els.petStage.classList.toggle('is-curious-peek', curious);
    const sig = `${edgePeekSide || ''}|${curious ? 1 : 0}|${hasDedicatedSidePeek ? 1 : 0}|${hasDedicatedBottomPeek ? 1 : 0}|${hasDedicatedTopPeek ? 1 : 0}`;
    if (sig !== lastCuriousPeekSent) {
      lastCuriousPeekSent = sig;
      postBridge({
        action: 'setCuriousPeek',
        curious,
        hasDedicatedPeek: hasDedicatedSidePeek,
        hasDedicatedBottomPeek,
        hasDedicatedTopPeek,
      });
    }
    if (!isNative && edgePeekSide) {
      if (edgePeekSide === 'right') {
        document.body.style.setProperty('--browser-peek-nudge-x', hasDedicatedSidePeek ? '0px' : (curious ? '0px' : '8px'));
      } else if (edgePeekSide === 'left') {
        document.body.style.setProperty('--browser-peek-nudge-x', hasDedicatedSidePeek ? '0px' : (curious ? '0px' : '-8px'));
      } else if (edgePeekSide === 'bottom') {
        document.body.style.setProperty('--browser-peek-nudge-y', curious ? '-8px' : '0px');
      } else if (edgePeekSide === 'top') {
        document.body.style.setProperty('--browser-peek-nudge-y', curious ? '8px' : '0px');
      }
    }
  }

  function applyEffectiveMood() {
    if (edgePeekSide && !isDraggingNative) {
      const pack = getActivePack();
      const hasDedicatedSidePeek = (edgePeekSide === 'left' || edgePeekSide === 'right') && hasPackPose(pack, 'peek');
      const hasDedicatedBottomPeek = edgePeekSide === 'bottom' && hasPackPose(pack, 'peek_bottom');
      const hasDedicatedTopPeek = edgePeekSide === 'top' && hasPackPose(pack, 'peek_top');
      const hasDedicatedPeek = hasDedicatedSidePeek || hasDedicatedBottomPeek || hasDedicatedTopPeek;

      document.body.classList.toggle('has-dedicated-bottom-peek', hasDedicatedBottomPeek);
      document.body.classList.toggle('has-dedicated-top-peek', hasDedicatedTopPeek);
      els.petStage.classList.toggle('is-fallback-peek', !hasDedicatedPeek);

      let peekPose = 'idle';
      if (edgePeekSide === 'bottom') {
        peekPose = hasDedicatedBottomPeek ? 'peek_bottom' : 'idle';
      } else if (edgePeekSide === 'top') {
        peekPose = hasDedicatedTopPeek ? 'peek_top' : 'idle';
      } else {
        peekPose = hasDedicatedSidePeek ? 'peek' : 'idle';
      }

      els.petStage.dataset.mood = isCuriousTelemetryMood(liveMood) ? liveMood : peekPose;
      activeSkinCtrl?.setState?.(peekPose);
      if (edgePeekSide === 'left') {
        activeSkinCtrl?.setFlip?.(true, false);
      } else {
        activeSkinCtrl?.setFlip?.(false, false);
      }
      activeSkinCtrl?.setTelemetryFx?.({
        ...livePetMeta,
        mood: liveMood,
      });
      syncCuriousPeekState();
      applyStageCapsuleSpacing();
      return;
    }
    applyStageCapsuleSpacing();
    if (interactionOverride === 'top_pull') return;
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

  function refreshPackAlphaBounds() {
    cachedIdleAlphaRatios = null;
    cachedPeekAlphaRatios = null;
    cachedPeekBottomAlphaRatios = null;
    cachedPeekTopAlphaRatios = null;
    const ctrl = activeSkinCtrl;
    if (!ctrl || typeof ctrl.measureAlphaBounds !== 'function') return;
    ctrl.measureAlphaBounds('idle').then((ratios) => {
      if (ctrl !== activeSkinCtrl || !ratios) return;
      cachedIdleAlphaRatios = ratios;
      measureAndReportLayout(false);
    });
    if (ctrl.hasPose?.('peek')) {
      ctrl.measureAlphaBounds('peek').then((ratios) => {
        if (ctrl !== activeSkinCtrl || !ratios) return;
        cachedPeekAlphaRatios = ratios;
        measureAndReportLayout(false);
      });
    }
    if (ctrl.hasPose?.('peek_bottom')) {
      ctrl.measureAlphaBounds('peek_bottom').then((ratios) => {
        if (ctrl !== activeSkinCtrl || !ratios) return;
        cachedPeekBottomAlphaRatios = ratios;
        measureAndReportLayout(false);
      });
    }
    if (ctrl.hasPose?.('peek_top')) {
      ctrl.measureAlphaBounds('peek_top').then((ratios) => {
        if (ctrl !== activeSkinCtrl || !ratios) return;
        cachedPeekTopAlphaRatios = ratios;
        measureAndReportLayout(false);
      });
    }
  }

  function getCombinedPetScale() {
    const pack = getActivePack();
    const userScale = Math.max(0.6, Math.min(1.6, Number(petSettings.scale) || 1.0));
    const packScale = Math.max(0.5, Math.min(1.6, Number(pack?.scale) || 1.0));
    return Math.max(0.6, Math.min(1.6, userScale * packScale));
  }

  function computeStageCapsuleTrim() {
    const scale = getCombinedPetScale();
    const dedicatedTop = edgePeekSide === 'top' && document.body.classList.contains('has-dedicated-top-peek');
    const dedicatedBottom = edgePeekSide === 'bottom' && document.body.classList.contains('has-dedicated-bottom-peek');
    const isFallback = els.petStage.classList.contains('is-fallback-peek');
    const stageH = (dedicatedTop ? 134 : 158) * scale;

    const idleRatios = cachedIdleAlphaRatios || { left: 0.21, right: 0.79, top: 0.128, bottom: 0.935 };
    const peekRatios = cachedPeekAlphaRatios || { left: 0.54, right: 1.0, top: 0.185, bottom: 0.89 };
    const peekBottomRatios = cachedPeekBottomAlphaRatios || { left: 0.22, right: 0.78, top: 0.565, bottom: 1.0 };
    const peekTopRatios = cachedPeekTopAlphaRatios || { left: 0.22, right: 0.78, top: 0.0, bottom: 0.92 };
    const controlMargin = 4;

    if (edgePeekSide === 'top') {
      const imgH = (dedicatedTop ? 132 : 156) * scale;
      const visBottom = dedicatedTop
        ? imgH * clamp(peekTopRatios.bottom, 0.45, 1.0)
        : imgH * clamp(1 - idleRatios.top, 0.5, 0.96);
      const naturalGapBelow = Math.max(0, stageH - visBottom) + 2;
      const targetGap = 8;
      const bottomTrim = Math.max(0, Math.min(stageH * 0.5, naturalGapBelow - targetGap));
      return {
        topTrim: 0,
        bottomTrim,
        visTopInStage: 0,
        visBottomInStage: visBottom,
      };
    }

    if (edgePeekSide === 'bottom') {
      const imgH = (dedicatedBottom ? 132 : 156) * scale;
      const visTop = dedicatedBottom
        ? (stageH - imgH) + imgH * clamp(peekBottomRatios.top, 0.2, 0.85)
        : (stageH - imgH) + imgH * clamp(idleRatios.top, 0.04, 0.45) + stageH * 0.36;
      const naturalGapAbove = visTop + controlMargin;
      const targetGap = 7;
      const topTrim = Math.max(0, Math.min(stageH - 28 * scale, naturalGapAbove - targetGap));
      return {
        topTrim,
        bottomTrim: 0,
        visTopInStage: visTop,
        visBottomInStage: stageH,
      };
    }

    if (edgePeekSide === 'left' || edgePeekSide === 'right') {
      const imgH = (isFallback ? 156 : 132) * scale;
      const visTop = !isFallback
        ? (stageH - imgH) * 0.5 + imgH * clamp(peekRatios.top, 0.05, 0.65)
        : (stageH - imgH) + imgH * clamp(idleRatios.top, 0.04, 0.45) + 18 * scale;
      const naturalGapAbove = visTop + controlMargin;
      const targetGap = 8;
      const topTrim = Math.max(0, Math.min(stageH * 0.55, naturalGapAbove - targetGap));
      return {
        topTrim,
        bottomTrim: 0,
        visTopInStage: visTop,
        visBottomInStage: stageH,
      };
    }

    const imgH = 156 * scale;
    const visTop = (stageH - imgH) + imgH * clamp(idleRatios.top, 0.04, 0.45);
    const naturalGapAbove = visTop + controlMargin;
    const targetGap = 8;
    const topTrim = Math.max(0, Math.min(stageH * 0.35, naturalGapAbove - targetGap));
    return {
      topTrim,
      bottomTrim: 0,
      visTopInStage: visTop,
      visBottomInStage: stageH,
    };
  }

  function applyStageCapsuleSpacing() {
    const { topTrim, bottomTrim } = computeStageCapsuleTrim();
    els.petStage.style.setProperty('--stage-top-trim', `${topTrim.toFixed(1)}px`);
    els.petStage.style.setProperty('--stage-bottom-trim', `${bottomTrim.toFixed(1)}px`);
  }

  function applyPetSkin(force = false) {
    const pack = getActivePack();
    const poseCount = Object.keys(pack?.assetUrls || pack?.poses || pack?.assets || {}).length;
    const key = `${pack.id}|${pack.type || 'states'}|${pack.version || ''}|${poseCount}|${pack.previewUrl || ''}|${pack.pixelated ? 1 : 0}`;
    const combinedScale = getCombinedPetScale();
    const scaleStr = combinedScale.toFixed(2);
    els.petStage.style.setProperty('--pet-scale', scaleStr);
    document.body.style.setProperty('--pet-scale', scaleStr);

    if (force || renderedPetKey !== key) {
      renderedPetKey = key;
      if (walkDir === 0 && !edgePeekSide) {
        els.petStage.classList.remove('is-flipped');
      }
      if (window.AgyPetSkins && typeof window.AgyPetSkins.render === 'function') {
        activeSkinCtrl = window.AgyPetSkins.render(els.petSkinHost, pack, els.petStage.dataset.mood || 'idle');
      }
      if (walkDir === 0 && !edgePeekSide) {
        els.petStage.classList.remove('is-flipped');
        activeSkinCtrl?.setFlip?.(false, false);
      }
      refreshPackAlphaBounds();
    }
    applyEffectiveMood();
    syncVisualOverlays();
  }

  function applyEdgeHorizontalClamping() {
    applyStageCapsuleSpacing();
    const vw = Math.max(200, window.innerWidth || 340);
    const visLeft = Number.isFinite(currentVisLeft) ? currentVisLeft : 4;
    const visRight = currentVisRight > visLeft ? currentVisRight : (vw - 4);
    const petCenterInView = vw * 0.5 + currentStageShiftX;

    els.petStage.style.setProperty('--pet-stage-shift-x', `${currentStageShiftX.toFixed(1)}px`);

    if (!els.controlBar.classList.contains('pill-hidden')) {
      const pillW = Math.max(80, els.quotaPill.offsetWidth || 168);
      const naturalLeft = vw * 0.5 - pillW * 0.5;
      let desiredLeft = petCenterInView - pillW * 0.5;
      if (edgePeekSide === 'right') {
        desiredLeft = visRight - pillW;
      } else if (edgePeekSide === 'left') {
        desiredLeft = visLeft;
      }
      const clampedLeft = clamp(desiredLeft, visLeft, Math.max(visLeft, visRight - pillW));
      const pillShift = clampedLeft - naturalLeft;
      els.controlBar.style.setProperty('--pill-shift-x', `${pillShift.toFixed(1)}px`);
    } else {
      els.controlBar.style.setProperty('--pill-shift-x', '0px');
    }

    if (popoverOpen) {
      const popW = Math.max(240, els.quotaPopover.offsetWidth || 316);
      const naturalPopLeft = vw * 0.5 - popW * 0.5;
      const clampedPopLeft = clamp(naturalPopLeft, visLeft, Math.max(visLeft, visRight - popW));
      const popShift = clampedPopLeft - naturalPopLeft;
      els.quotaPopover.style.setProperty('--popover-shift-x', `${popShift.toFixed(1)}px`);
    } else {
      els.quotaPopover.style.setProperty('--popover-shift-x', '0px');
    }

    if (els.petSpeechBubble.classList.contains('visible')) {
      const bubW = Math.max(80, els.petSpeechBubble.offsetWidth || 180);
      const naturalBubLeft = vw * 0.5 - bubW * 0.5;
      const desiredBubLeft = petCenterInView - bubW * 0.5;
      const clampedBubLeft = clamp(desiredBubLeft, visLeft, Math.max(visLeft, visRight - bubW));
      const bubShift = clampedBubLeft - naturalBubLeft;
      const bubCenterAfterClamp = clampedBubLeft + bubW * 0.5;
      const maxTailOffset = Math.max(0, bubW * 0.5 - 14);
      const tailOffset = clamp(petCenterInView - bubCenterAfterClamp, -maxTailOffset, maxTailOffset);
      els.petSpeechBubble.style.setProperty('--bubble-shift-x', `${bubShift.toFixed(1)}px`);
      els.petSpeechBubble.style.setProperty('--bubble-tail-x', `${tailOffset.toFixed(1)}px`);
    }

    if (els.petHoverHud && !els.petHoverHud.classList.contains('hidden')) {
      const hudW = Math.max(150, els.petHoverHud.offsetWidth || 190);
      const desiredLeft = petCenterInView - hudW * 0.5;
      const clampedLeft = clamp(desiredLeft, visLeft, Math.max(visLeft, visRight - hudW));
      const hudShift = clampedLeft - desiredLeft;
      els.petHoverHud.style.setProperty('--hover-hud-shift-x', `${hudShift.toFixed(1)}px`);
    }

    if (els.petActionBadge && !els.petActionBadge.classList.contains('hidden')) {
      const badgeW = Math.max(64, els.petActionBadge.offsetWidth || 88);
      const naturalLeft = vw * 0.5 - badgeW * 0.5;
      let desiredLeft = petCenterInView - badgeW * 0.5;
      if (edgePeekSide === 'right') {
        desiredLeft = visRight - badgeW;
      } else if (edgePeekSide === 'left') {
        desiredLeft = visLeft;
      }
      const clampedLeft = clamp(desiredLeft, visLeft, Math.max(visLeft, visRight - badgeW));
      const badgeShift = clampedLeft - naturalLeft;
      els.petActionBadge.style.setProperty('--badge-shift-x', `${badgeShift.toFixed(1)}px`);
    } else if (els.petActionBadge) {
      els.petActionBadge.style.setProperty('--badge-shift-x', '0px');
    }
  }

  function isPrivacyBlurEnabled() {
    return Boolean(petSettings.privacyBlur ?? currentState?.privacyBlur);
  }

  function applyPrivacyBlurState(enabled) {
    document.body.classList.toggle('gp-privacy-blur', Boolean(enabled));
  }

  function applyDisplayHysteresisLocal(key, rawPct, deadband = 0.4) {
    const next = clampPct(rawPct, 100);
    const prev = hysteresisPctCache.get(key);
    if (prev !== undefined && Math.abs(next - prev) <= deadband && next > 0 && next < 100) {
      return prev;
    }
    hysteresisPctCache.set(key, next);
    return next;
  }

  function buildPoolsAnchorSignature(state) {
    if (!state || typeof state !== 'object') return '';
    const pools = Array.isArray(state.pools) ? state.pools : [];
    const tier = state.planTier || '';
    const parts = [tier];
    for (const p of pools) {
      if (!p || typeof p !== 'object') continue;
      parts.push(
        `${p.id || ''}:${p.sourceMode || ''}:${p.fiveHour?.calibratedAt || ''}:${p.fiveHour?.anchoredAtRemainingPct ?? ''}:${p.weekly?.calibratedAt || ''}:${p.weekly?.anchoredAtRemainingPct ?? ''}`
      );
    }
    return parts.join('|');
  }

  function formatAgeMsShortZh(ageMs) {
    if (!Number.isFinite(ageMs) || ageMs < 0) return '';
    const mins = Math.round(ageMs / 60_000);
    if (mins < 1) return '刚刚';
    if (mins < 60) return `${mins}m前`;
    const hrs = ageMs / 3600_000;
    if (hrs < 24) return `${hrs.toFixed(1).replace(/\.0$/, '')}h前`;
    return `${Math.floor(hrs / 24)}d前`;
  }

  function getPetWindowAnchorAgeMs(w) {
    if (!w) return Infinity;
    const rawCalAt = w.actualCalibratedAt || (!w.waitingForFirstTurn ? w.calibratedAt : null);
    if (rawCalAt) {
      const ts = Date.parse(rawCalAt);
      if (Number.isFinite(ts)) {
        return Math.max(0, Date.now() - ts);
      }
    }
    if (!w.waitingForFirstTurn && w.hoursSinceAnchor != null && Number.isFinite(Number(w.hoursSinceAnchor))) {
      return Math.max(0, Number(w.hoursSinceAnchor) * 3600_000);
    }
    return Infinity;
  }

  function formatAnchorAgeShortZh(pool) {
    if (!pool || typeof pool !== 'object') return '';
    let minAgeMs = Math.min(getPetWindowAnchorAgeMs(pool.fiveHour), getPetWindowAnchorAgeMs(pool.weekly));
    if (!Number.isFinite(minAgeMs) && pool.trustMeta?.anchorAgeMs != null && Number.isFinite(Number(pool.trustMeta.anchorAgeMs))) {
      minAgeMs = Math.max(0, Number(pool.trustMeta.anchorAgeMs));
    }
    if (!Number.isFinite(minAgeMs)) return '';
    return formatAgeMsShortZh(minAgeMs);
  }

  function formatPetSourceShortZh(rawSrc) {
    const lower = String(rawSrc || '').trim().toLowerCase();
    if (lower.includes('mgy')) return 'mgy';
    if (lower.includes('swarm') || lower.includes('passive')) return 'Swarm';
    if (lower.includes('ocr') || lower.includes('clipboard') || lower.includes('vision')) return 'OCR';
    if (lower.includes('skill') || lower.includes('cli')) return 'CLI';
    return '校准';
  }

  function resolveAnchorSourceInfo(pool, state) {
    const raw = String(
      pool?.fiveHour?.anchorSource ||
      pool?.fiveHour?.calibrationSource ||
      pool?.fiveHour?.source ||
      pool?.weekly?.anchorSource ||
      pool?.weekly?.calibrationSource ||
      pool?.anchorSource ||
      pool?.calibrationSource ||
      state?.lastCalibrationSource ||
      ''
    ).trim();
    const lower = raw.toLowerCase();
    if (lower.includes('mgy') || pool?.trustMeta?.mode === 'mgy_live_sync') {
      return { raw, isPassiveSwarm: false, isMgyLive: true, label: 'mgy 实时对齐' };
    }
    if (lower.includes('swarm') || lower.includes('passive')) {
      return { raw, isPassiveSwarm: true, isMgyLive: false, label: 'Swarm 自动对齐' };
    }
    if (lower.includes('ocr') || lower.includes('clipboard') || lower.includes('vision')) {
      return { raw, isPassiveSwarm: false, isMgyLive: false, label: 'OCR 自动对齐' };
    }
    if (lower.includes('skill') || lower.includes('cli')) {
      return { raw, isPassiveSwarm: false, isMgyLive: false, label: 'CLI 同步' };
    }
    return { raw, isPassiveSwarm: false, isMgyLive: false, label: '官方校准' };
  }

  function buildPoolPrecisionMeta(pool, state) {
    if (!pool || typeof pool !== 'object') {
      return { isLearned: false, isManual: false, isPassiveSwarm: false, isMgyLive: false, shortSubParts: [], tooltip: '' };
    }
    const isUsage = pool.sourceMode === 'usage' || pool.sourceMode === 'budget' || pool.fiveHour?.remainingPct == null;
    const fiveSrc = pool.fiveHour?.budgetSource || (pool.fiveHour?.customBudgetUsd ? 'manual' : 'preset');
    const weekSrc = pool.weekly?.budgetSource || (pool.weekly?.customBudgetUsd ? 'manual' : 'preset');
    const isManual = fiveSrc === 'manual' || weekSrc === 'manual';
    const isLearned = !isManual && (fiveSrc === 'learned' || weekSrc === 'learned');
    const learnedWin = fiveSrc === 'learned' ? pool.fiveHour : (weekSrc === 'learned' ? pool.weekly : null);
    const srcInfo = resolveAnchorSourceInfo(pool, state);
    const fiveAgeMs = !isUsage ? getPetWindowAnchorAgeMs(pool.fiveHour) : Infinity;
    const weekAgeMs = !isUsage ? getPetWindowAnchorAgeMs(pool.weekly) : Infinity;
    const showSplitFreshness =
      !isUsage &&
      Number.isFinite(fiveAgeMs) &&
      Number.isFinite(weekAgeMs) &&
      (weekAgeMs - fiveAgeMs >= 2 * 3600_000 || (Boolean(pool.weekly?.stale) && !pool.fiveHour?.stale));
    const ageShort = !isUsage ? formatAnchorAgeShortZh(pool) : '';
    const fiveSrcShort = formatPetSourceShortZh(pool?.fiveHour?.anchorSource || srcInfo.raw);
    const weekSrcShort = formatPetSourceShortZh(pool?.weekly?.anchorSource || srcInfo.raw);
    const freshnessCombined = showSplitFreshness
      ? `5h ${formatAgeMsShortZh(fiveAgeMs)}${fiveSrcShort} · 周 ${formatAgeMsShortZh(weekAgeMs)}${weekSrcShort}`
      : (ageShort ? `${ageShort}${srcInfo.label}` : '');

    const shortSubParts = [];
    if (!isUsage && freshnessCombined) {
      shortSubParts.push(freshnessCombined);
    }
    if (isLearned) {
      const rmse = learnedWin?.wlsRmsePct != null && Number.isFinite(Number(learnedWin.wlsRmsePct))
        ? Number(learnedWin.wlsRmsePct)
        : null;
      shortSubParts.push(rmse !== null ? `WLS 自学习 · RMSE ${rmse.toFixed(1)}%` : 'WLS 自学习');
    } else if (isManual) {
      shortSubParts.push('手动预算');
    }

    const tipParts = [];
    if (!isUsage && freshnessCombined) {
      tipParts.push(`锚点新鲜度：${freshnessCombined}`);
    }
    const b5 = Number(pool.fiveHour?.budgetUsd || 0);
    const b7 = Number(pool.weekly?.budgetUsd || 0);
    if (isLearned) {
      const samples = Number(learnedWin?.wlsSamples ?? 0);
      const rmse = learnedWin?.wlsRmsePct != null && Number.isFinite(Number(learnedWin.wlsRmsePct))
        ? Number(learnedWin.wlsRmsePct)
        : null;
      const cumDp = learnedWin?.wlsCumDeltaPct != null && Number.isFinite(Number(learnedWin.wlsCumDeltaPct))
        ? Number(learnedWin.wlsCumDeltaPct)
        : null;
      const wlsDetail = ['quota_v3 贝叶斯 WLS 自学习'];
      if (samples > 0) wlsDetail.push(`${samples}跨度`);
      if (cumDp !== null) wlsDetail.push(`累计 ${cumDp.toFixed(1)}%`);
      if (rmse !== null) wlsDetail.push(`RMSE ${rmse.toFixed(1)}%`);
      tipParts.push(wlsDetail.join(' · '));
    } else if (isManual) {
      tipParts.push('手动覆盖预算（quota_v3 模型/缓存/档位加权）');
    } else {
      tipParts.push('quota_v3 模型家族 + 0.5x 缓存读 + 推理档位加权（累计 >= 6% 自动启用 WLS 自学习）');
    }
    if (b5 > 0 || b7 > 0) {
      tipParts.push(`有效预算：5h $${Math.round(b5)} / 周 $${Math.round(b7)}`);
    }
    const proj5 = Number(pool.fiveHour?.projectedTeammateDropPct || 0);
    const proj7 = Number(pool.weekly?.projectedTeammateDropPct || 0);
    if (proj5 > 0 || proj7 > 0) {
      const pParts = [];
      if (proj5 > 0) pParts.push(`5h -${proj5.toFixed(1)}%`);
      if (proj7 > 0) pParts.push(`周 -${proj7.toFixed(1)}%`);
      tipParts.push(`车友分时段推算：${pParts.join(' · ')}`);
    }

    return {
      isLearned,
      isManual,
      isMgyLive: !isUsage && Boolean(srcInfo.isMgyLive),
      isPassiveSwarm: !isUsage && srcInfo.isPassiveSwarm,
      shortSubParts,
      tooltip: tipParts.join(' · '),
    };
  }

  function resolveAccountMeta(state) {
    if (!state || typeof state !== 'object') return null;
    if (state.account && typeof state.account === 'object') return state.account;
    if (state.quota?.account && typeof state.quota.account === 'object') return state.quota.account;
    const pools = Array.isArray(state.pools) ? state.pools : [];
    if (pools.account && typeof pools.account === 'object') return pools.account;
    for (const p of pools) {
      if (p?.account && typeof p.account === 'object') return p.account;
    }
    return null;
  }

  function resolveDriftSyncMeta(state) {
    if (!state || typeof state !== 'object') return null;
    if (state.driftSync && typeof state.driftSync === 'object') return state.driftSync;
    if (state.quota?.driftSync && typeof state.quota.driftSync === 'object') return state.quota.driftSync;
    const pools = Array.isArray(state.pools) ? state.pools : [];
    for (const p of pools) {
      if (p?.driftSync && typeof p.driftSync === 'object') return p.driftSync;
    }
    return null;
  }

  function ensurePopoverAccountBadge() {
    if (els.popoverAccountBadge) return els.popoverAccountBadge;
    if (!els.popoverHeader) return null;
    let badge = document.getElementById('popoverAccountBadge');
    if (!badge) {
      badge = document.createElement('span');
      badge.id = 'popoverAccountBadge';
      badge.className = 'account-pill hidden gp-sensitive';
      const titleEl = els.popoverHeader.querySelector('.popover-title');
      if (titleEl && titleEl.nextSibling) {
        els.popoverHeader.insertBefore(badge, titleEl.nextSibling);
      } else {
        els.popoverHeader.appendChild(badge);
      }
    }
    els.popoverAccountBadge = badge;
    return badge;
  }

  function normalizeAlerts(rawAlerts) {
    const list = [];
    const pushItem = (item, fallbackPoolId = null) => {
      if (!item || typeof item !== 'object') return;
      const poolId = item.poolId || item.pool || fallbackPoolId || 'gemini';
      const active = Boolean(item.active);
      const triggered = Boolean(item.triggered);
      const usedPct = Number.isFinite(Number(item.usedPct)) ? Number(item.usedPct) : null;
      const remainingPct = Number.isFinite(Number(item.remainingPct)) ? Number(item.remainingPct) : null;
      list.push({
        ...item,
        poolId,
        active,
        triggered,
        usedPct,
        remainingPct,
      });
    };

    if (Array.isArray(rawAlerts)) {
      for (const item of rawAlerts) pushItem(item);
    } else if (rawAlerts && typeof rawAlerts === 'object') {
      const nested = rawAlerts.alerts || rawAlerts.active || rawAlerts.items || rawAlerts.list;
      if (Array.isArray(nested)) {
        for (const item of nested) pushItem(item);
      } else {
        for (const [key, val] of Object.entries(rawAlerts)) {
          if (val && typeof val === 'object' && !Array.isArray(val) && (
            'active' in val || 'triggered' in val || 'usedPct' in val || 'remainingPct' in val
          )) {
            pushItem(val, key);
          }
        }
      }
    }

    return {
      list,
      activeAlerts: list.filter((a) => a.active),
      triggeredAlerts: list.filter((a) => a.triggered),
    };
  }

  function formatRunwayText(runway, remainingPct = null) {
    if (!runway || typeof runway !== 'object') return '';
    const remNum = remainingPct !== null && remainingPct !== undefined ? Number(remainingPct) : null;
    const isDepleted = remNum !== null && Number.isFinite(remNum) && remNum <= 0;
    const rate = Number(runway.burnRatePpPerHour);
    if (runway.reliable && Number.isFinite(rate) && rate > 0) {
      let etaPart = '';
      const etaHours = Number(runway.etaHours);
      if (isDepleted || (Number.isFinite(etaHours) && etaHours <= 0)) {
        etaPart = ' · 已耗尽';
      } else if (Number.isFinite(etaHours) && etaHours > 0) {
        if (etaHours < 1) {
          etaPart = ` · ⏱️ ~${Math.max(1, Math.round(etaHours * 60))}m`;
        } else if (etaHours < 24) {
          etaPart = ` · ⏱️ ~${etaHours.toFixed(1).replace(/\.0$/, '')}h`;
        } else {
          const days = Math.floor(etaHours / 24);
          const remHours = Math.round(etaHours % 24);
          etaPart = remHours > 0 ? ` · ⏱️ ~${days}d ${remHours}h` : ` · ⏱️ ~${days}d`;
        }
      }
      return `🔥 ${rate.toFixed(1)} pp/h${etaPart}`;
    }
    if (isDepleted) return '已耗尽';
    return runway.label || 'Stable';
  }

  function getShortestResetCountdown(pools, activePool) {
    const now = Date.now();
    const candidates = [];
    const inspectPool = (pool) => {
      if (!pool) return;
      const isUsage = pool.sourceMode === 'usage' || pool.sourceMode === 'budget';
      for (const win of [pool.fiveHour, pool.weekly]) {
        if (!win) continue;
        const resetAtMs = win.resetAt ? Date.parse(win.resetAt) : NaN;
        if (Number.isFinite(resetAtMs) && resetAtMs > now) {
          candidates.push({
            ms: resetAtMs - now,
            text: formatCleanResetText(`${Math.max(1, Math.ceil((resetAtMs - now) / 60000))}m`, 3600000),
          });
          continue;
        }
        if (!isUsage && win.resetInText && win.resetInText !== '--') {
          const ms = parseResetDurationMs(win.resetInText, 0);
          if (ms > 0) {
            candidates.push({ ms, text: win.resetInText });
          }
        }
      }
    };

    inspectPool(activePool);
    if (candidates.length === 0 && Array.isArray(pools)) {
      for (const p of pools) inspectPool(p);
    }
    if (candidates.length === 0) return '--';
    candidates.sort((a, b) => a.ms - b.ms);
    return `⏳ ${candidates[0].text}`;
  }

  function normalizePoolId(id) {
    if (!id) return '';
    const raw = String(id).trim();
    if (raw === 'claude_gpt' || raw === 'claudeGpt' || raw === 'claude') return 'claudeGpt';
    if (raw === 'gemini') return 'gemini';
    return raw;
  }

  function getActivePool(state) {
    const pools = Array.isArray(state?.pools) ? state.pools : [];
    const targetId = normalizePoolId(state?.activePoolId || state?.pet?.activePoolId) || 'gemini';
    return pools.find((p) => normalizePoolId(p.id) === targetId) || pools[0] || null;
  }

  function updateHoverHud() {
    if (!els.petHoverHud) return;
    const isPillVisible = !els.controlBar.classList.contains('pill-hidden');
    const isBubbleVisible = els.petSpeechBubble?.classList.contains('visible');
    const shouldShow =
      isStageHovered &&
      !popoverOpen &&
      !edgePeekSide &&
      !isPillVisible &&
      !isBubbleVisible &&
      !isDraggingNative &&
      !window.__agyIsSuspended;

    els.petHoverHud.classList.toggle('hidden', !shouldShow);
    if (!shouldShow) return;

    const st = currentState || {};
    resetHysteresisIfAnchorOrAccountChanged(st);
    const pools = Array.isArray(st.pools) ? st.pools : [];
    const pill = st.pill || {};
    const activePool = getActivePool(st);
    const poolId = normalizePoolId(st.activePoolId || st.pet?.activePoolId || activePool?.id) || 'gemini';
    const usePillMetrics = Boolean(pill) && (!pill.poolId || normalizePoolId(pill.poolId) === poolId);

    const tps = Number(st.live?.tokPerSec ?? st.pet?.tokPerSec ?? 0);
    const rawTurnHit = st.live?.lastTurnCacheHitRate;
    const rawTodayHit = st.today?.cacheHitRate ?? (Number(st.today?.turns || 0) > 0 ? st.cacheHitRate : null);
    const hudHitPct = rawTurnHit != null && Number.isFinite(Number(rawTurnHit))
      ? Math.round(clamp(Number(rawTurnHit) * 100, 0, 100))
      : (rawTodayHit != null && Number.isFinite(Number(rawTodayHit))
          ? Math.round(clamp(Number(rawTodayHit) * 100, 0, 100))
          : null);
    const cacheSuffix = hudHitPct !== null ? ` · 缓 ${hudHitPct}%` : '';
    const isWorking =
      Boolean(st.live?.isActive) ||
      ['thinking', 'working', 'tool', 'swarm', 'high_burn'].includes(liveMood);
    if (tps > 0 && isWorking) {
      els.hoverHudTps.textContent = `⚡ ${Math.round(tps)} tok/s${cacheSuffix}`;
      els.hoverHudTps.classList.remove('is-idle');
    } else if (tps > 0) {
      els.hoverHudTps.textContent = `待机 · ${Math.round(tps)} tok/s${cacheSuffix}`;
      els.hoverHudTps.classList.add('is-idle');
    } else {
      els.hoverHudTps.textContent = `${liveMood === 'sleep' ? '休眠' : '待机'}${cacheSuffix}`;
      els.hoverHudTps.classList.add('is-idle');
    }

    const fiveRaw = activePool?.fiveHour?.remainingPct ?? (usePillMetrics ? pill.fiveHourRemainingPct : null) ?? null;
    const weekRaw = activePool?.weekly?.remainingPct ?? (usePillMetrics ? pill.weeklyRemainingPct : null) ?? null;
    const isEst =
      activePool?.sourceMode === 'usage' ||
      activePool?.sourceMode === 'budget' ||
      fiveRaw === null ||
      weekRaw === null;

    const est5 = isEst
      ? (activePool?.fiveHour?.estimatedRemainingPct ?? (usePillMetrics ? pill.estimatedFiveHourRemainingPct : null) ?? 100)
      : fiveRaw;
    const est7 = isEst
      ? (activePool?.weekly?.estimatedRemainingPct ?? (usePillMetrics ? pill.estimatedWeeklyRemainingPct : null) ?? 100)
      : weekRaw;

    const disp5 = applyDisplayHysteresisLocal(`${poolId}:5h`, est5, 0.4);
    const disp7 = applyDisplayHysteresisLocal(`${poolId}:7d`, est7, 0.4);
    const prefix = isEst ? '~' : '';

    els.hoverHud5h.textContent = `5h ${prefix}${Math.round(disp5)}%`;
    els.hoverHud7d.textContent = `周 ${prefix}${Math.round(disp7)}%`;
    els.hoverHud5h.className = `hover-hud-metric${statusTier(disp5) ? ` ${statusTier(disp5)}` : ''}`;
    els.hoverHud7d.className = `hover-hud-metric${statusTier(disp7) ? ` ${statusTier(disp7)}` : ''}`;
    els.hoverHudReset.textContent = getShortestResetCountdown(pools, activePool);

    const poolAlert = activeAlerts.some((a) => normalizePoolId(a.poolId || a.pool) === poolId);
    els.petHoverHud.classList.toggle('has-alert', poolAlert);
    if (poolAlert) {
      els.hoverHudTrust.textContent = '⚠ 余量偏低';
      els.hoverHudTrust.classList.add('is-alert');
    } else if (isEst) {
      els.hoverHudTrust.textContent = '本地估算';
      els.hoverHudTrust.classList.remove('is-alert');
    } else if (activePool?.fiveHour?.stale || activePool?.weekly?.stale) {
      els.hoverHudTrust.textContent = '建议校准';
      els.hoverHudTrust.classList.remove('is-alert');
    } else {
      els.hoverHudTrust.textContent = activePool?.sourceMode === 'snapshot' ? '快照' : '已校准';
      els.hoverHudTrust.classList.remove('is-alert');
    }

    if (els.hoverHudSubagents) {
      const nodes = Array.isArray(st.pet?.activeSubagentNodes) ? st.pet.activeSubagentNodes : [];
      const stall = st.pet?.ttftStall;
      if (nodes.length > 0) {
        els.hoverHudSubagents.textContent = '';
        for (const node of nodes.slice(0, 4)) {
          const item = document.createElement('span');
          item.className = 'hover-hud-sub-chip';
          const dot = document.createElement('span');
          dot.className = 'hover-hud-sub-dot';
          dot.style.background = node.color || '#38bdf8';
          const shortTitle = String(node.title || node.modelDisplay || 'Sub').slice(0, 12);
          const sec = Number.isFinite(Number(node.elapsedSec)) ? ` ${node.elapsedSec}s` : '';
          item.append(dot, document.createTextNode(`${shortTitle}${sec}`));
          els.hoverHudSubagents.appendChild(item);
        }
        els.hoverHudSubagents.classList.remove('hidden');
      } else if (stall?.stalled) {
        els.hoverHudSubagents.textContent = `📡 首字等待 ${stall.waitSec}s（高于 P90 ${stall.p90Sec}s）`;
        els.hoverHudSubagents.classList.remove('hidden');
      } else {
        els.hoverHudSubagents.classList.add('hidden');
        els.hoverHudSubagents.textContent = '';
      }
    }

    applyEdgeHorizontalClamping();
  }

  function resolveCircadianPhase() {
    if (petSettings.circadianGlowEnabled === false) return 'off';
    const now = new Date();
    const mins = now.getHours() * 60 + now.getMinutes();
    if (mins >= 23 * 60 + 30 || mins < 5 * 60 + 30) return 'night';
    if (mins >= 5 * 60 + 30 && mins < 11 * 60) return 'morning';
    if (mins >= 17 * 60 && mins < 21 * 60) return 'dusk';
    if (mins >= 21 * 60) return 'evening';
    return 'day';
  }

  function scheduleNextCircadianBoundary() {
    if (circadianBoundaryTimer) {
      clearTimeout(circadianBoundaryTimer);
      circadianBoundaryTimer = null;
    }
    if (petSettings.circadianGlowEnabled === false || window.__agyIsSuspended) return;
    const now = new Date();
    const curMin = now.getHours() * 60 + now.getMinutes();
    const curSec = now.getSeconds();
    const boundaries = [5 * 60 + 30, 11 * 60, 17 * 60, 21 * 60, 23 * 60 + 30];
    let nextMin = boundaries.find((m) => m > curMin);
    const deltaMin = nextMin !== undefined ? (nextMin - curMin) : (24 * 60 - curMin + boundaries[0]);
    const delayMs = Math.max(10_000, (deltaMin * 60 - curSec + 2) * 1000);
    circadianBoundaryTimer = setTimeout(() => {
      circadianBoundaryTimer = null;
      syncVisualOverlays();
      scheduleNextCircadianBoundary();
    }, delayMs);
  }

  function syncVisualOverlays() {
    const unlockedSet = new Set(currentState?.achievements?.unlockedPropIds || []);
    const rawEquipped = Array.isArray(petSettings.equippedProps) ? petSettings.equippedProps : [];
    const equippedProps = unlockedSet.size > 0
      ? rawEquipped.filter((id) => unlockedSet.has(id)).slice(0, 2)
      : rawEquipped.slice(0, 2);
    const weatherCondition = petSettings.weatherSyncEnabled
      ? (currentState?.weather?.condition || 'none')
      : 'none';
    activeSkinCtrl?.setVisualOverlays?.({
      equippedProps,
      weatherCondition,
      circadianPhase: resolveCircadianPhase(),
    });
    if (!circadianBoundaryTimer && petSettings.circadianGlowEnabled !== false && !window.__agyIsSuspended) {
      scheduleNextCircadianBoundary();
    }
  }

  function clearFocusTickTimer() {
    if (focusTickTimer) {
      clearInterval(focusTickTimer);
      focusTickTimer = null;
    }
  }

  function triggerDeferredWellnessNudge(kind) {
    if (popoverOpen || window.__agyIsSuspended || isDraggingNative) return false;
    if (kind === 'focus') {
      showSpeechBubble('🍅 专注计时完成啦！起来伸个懒腰，远眺 20 秒吧 ✦', 5200);
    } else if (kind === 'eye_care') {
      showSpeechBubble('👀 20-20-20 护眼时间：连续专注 20 分钟啦，远眺窗外 20 秒放松眼睛吧 ✦', 4600);
    } else {
      const msg = pickPackPhrase('rest', REST_FALLBACK_PHRASES);
      if (msg) showSpeechBubble(msg, 4800);
    }
    activeSkinCtrl?.impulse?.({ s: 0.08, yv: -65 });
    activeSkinCtrl?.burstParticles?.('stars', 4);
    return true;
  }

  function flushPendingWellnessNudges() {
    if (popoverOpen || window.__agyIsSuspended || currentState?.live?.isActive) return;
    if (focusPendingDeferredAlert) {
      if (triggerDeferredWellnessNudge('focus')) {
        focusPendingDeferredAlert = false;
      }
      return;
    }
    if (restPendingDeferredAlert && petSettings.restReminderEnabled !== false) {
      if (Date.now() - lastRestTipAt > 180000) {
        if (triggerDeferredWellnessNudge('rest')) {
          lastRestTipAt = Date.now();
          restPendingDeferredAlert = false;
          eyeCarePendingDeferredAlert = false;
        }
      } else {
        restPendingDeferredAlert = false;
      }
      return;
    }
    if (eyeCarePendingDeferredAlert && petSettings.restReminderEnabled !== false) {
      if (Date.now() - lastEyeCareTipAt > 20 * 60_000) {
        if (triggerDeferredWellnessNudge('eye_care')) {
          lastEyeCareTipAt = Date.now();
          eyeCarePendingDeferredAlert = false;
        }
      } else {
        eyeCarePendingDeferredAlert = false;
      }
    }
  }

  function renderFocusTimerTick() {
    if (!els.petFocusRing || !els.petFocusText || !els.petFocusBar) return;
    const totalMin = Number(petSettings.focusMinutes) || 0;
    const endAt = Number(petSettings.focusEndAtMs) || 0;
    const nowMs = Date.now();
    if (totalMin <= 0 || endAt <= 0) {
      els.petFocusRing.classList.add('hidden');
      clearFocusTickTimer();
      return;
    }
    const remMs = endAt - nowMs;
    if (remMs <= 0) {
      els.petFocusRing.classList.add('hidden');
      clearFocusTickTimer();
      // Smart Defer (F12): never interrupt while the agent is actively sprinting!
      const isAgentBusy = Boolean(currentState?.live?.isActive);
      petSettings.focusMinutes = 0;
      petSettings.focusEndAtMs = 0;
      apiFetch('/api/pet-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ focusMinutes: 0, focusEndAtMs: 0 }),
      }).catch(() => {});
      if (isAgentBusy) {
        focusPendingDeferredAlert = true;
      } else if (!triggerDeferredWellnessNudge('focus')) {
        focusPendingDeferredAlert = true;
      }
      return;
    }
    const totalSec = Math.max(1, totalMin * 60);
    const remSec = Math.ceil(remMs / 1000);
    const mm = String(Math.floor(remSec / 60)).padStart(2, '0');
    const ss = String(remSec % 60).padStart(2, '0');
    els.petFocusText.textContent = `${mm}:${ss}`;
    const circ = 2 * Math.PI * 14;
    const ratio = clamp(remSec / totalSec, 0, 1);
    els.petFocusBar.style.strokeDasharray = `${circ.toFixed(1)}`;
    els.petFocusBar.style.strokeDashoffset = `${(circ * (1 - ratio)).toFixed(1)}`;
    els.petFocusRing.classList.remove('hidden');
  }

  function syncFocusTimerUi() {
    const totalMin = Number(petSettings.focusMinutes) || 0;
    const endAt = Number(petSettings.focusEndAtMs) || 0;
    if (totalMin <= 0 || endAt <= Date.now()) {
      renderFocusTimerTick();
      return;
    }
    renderFocusTimerTick();
    if (!focusTickTimer && !window.__agyIsSuspended) {
      focusTickTimer = setInterval(() => {
        if (window.__agyIsSuspended || document.hidden) return;
        renderFocusTimerTick();
      }, 1000);
    }
  }

  function updateActionBadge() {
    if (!els.petActionBadge) return;
    const now = Date.now();
    if (clipboardSecretAlert && now >= clipboardSecretAlert.expiresAt) {
      clipboardSecretAlert = null;
    }

    let spec = null;
    const pet = currentState?.pet || {};
    if (clipboardSecretAlert) {
      spec = {
        kind: 'secret',
        tone: 'danger',
        text: `🛡️ 含${clipboardSecretAlert.count}密钥·脱敏`,
        tip: '点击一键就地脱敏剪贴板敏感凭证',
      };
    } else if (pet.hitl?.active) {
      spec = {
        kind: 'hitl',
        tone: 'warn',
        text: `? ${pet.hitl.label || '待拍板'}`,
        tip: `「${pet.hitl.title || 'Antigravity'}」等待你的确认 · 点击直达窗口`,
      };
    } else if (
      pet.completion?.active &&
      pet.completion.completionKey &&
      !dismissedCompletionKeys.has(pet.completion.completionKey)
    ) {
      spec = {
        kind: 'completion',
        tone: 'success',
        text: `✓ ${pet.completion.label || '已完成'}`,
        tip: `「${pet.completion.title || 'Antigravity'}」已完成 · 点击跳回会话`,
      };
    } else if (pet.ttftStall?.stalled && !popoverOpen) {
      spec = {
        kind: 'ttft_stall',
        tone: 'warn',
        text: `📡 ${pet.ttftStall.waitSec}s`,
        tip: `首字等待 ${pet.ttftStall.waitSec}s（高于该模型 P90 ${pet.ttftStall.p90Sec}s）`,
      };
    }

    if (popoverOpen || isDraggingNative || window.__agyIsSuspended) {
      spec = null;
    }

    currentActionBadgeSpec = spec;
    const sig = spec ? `${spec.kind}|${spec.tone}|${spec.text}|${spec.tip}` : 'hidden';
    if (sig === lastActionBadgeSig) return;
    lastActionBadgeSig = sig;

    if (!spec) {
      els.petActionBadge.classList.add('hidden');
      els.petActionBadge.textContent = '';
      els.petActionBadge.dataset.kind = '';
      els.petActionBadge.dataset.tone = '';
    } else {
      els.petActionBadge.textContent = spec.text;
      els.petActionBadge.dataset.kind = spec.kind;
      els.petActionBadge.dataset.tone = spec.tone;
      setPetTip(els.petActionBadge, spec.tip);
      els.petActionBadge.classList.remove('hidden');
    }
    measureAndReportLayout(false);
  }

  function hasNativePetBridge() {
    return Boolean(petBridge && typeof petBridge.postMessage === 'function');
  }

  async function requestSidecarFocusFallback({ conversationId, title, workspaceName }) {
    if (!conversationId) return false;
    try {
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 1200) : null;
      try {
        const res = await apiFetch('/api/focus-conversation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversationId, title, workspaceName }),
          ...(ctrl ? { signal: ctrl.signal } : {}),
        });
        if (res?.ok) {
          const data = await res.json().catch(() => null);
          return Boolean(data?.deliveredToSidecarUi);
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch {
      // Ignore network/timeout failure during fallback
    }
    return false;
  }

  async function jumpToConversation(target = {}) {
    const conversationId = String(target?.conversationId || '').trim() || null;
    const title = String(target?.title || '').trim();
    const workspaceName = String(target?.workspaceName || '').trim();
    const completionKey = String(target?.completionKey || '').trim() || null;

    // On macOS desktop pet, prefer Pure-AX direct navigation FIRST so clicking never pops open
    // the right-hand Sidecar Aux Pane and works immediately after Antigravity / Sidecar restarts.
    if (hasNativePetBridge()) {
      postBridge({
        action: 'activateAntigravityApp',
        conversationId,
        title,
        workspaceName,
        sidecarDelivered: false,
        ...(completionKey ? { completionKey } : {}),
      });
      return { delegatedToNative: true, sidecarDelivered: false };
    }

    const sidecarDelivered = await requestSidecarFocusFallback({ conversationId, title, workspaceName });
    postBridge({
      action: 'activateAntigravityApp',
      conversationId,
      title,
      workspaceName,
      sidecarDelivered,
      ...(completionKey ? { completionKey } : {}),
    });
    return { delegatedToNative: false, sidecarDelivered };
  }

  function renderParallelRoots(roots) {
    if (!els.popoverParallelRoots) return;
    const list = Array.isArray(roots) ? roots.slice(0, 3) : [];
    if (list.length <= 1 && !list.some((r) => r.status === 'running' || r.status === 'waiting')) {
      els.popoverParallelRoots.classList.add('hidden');
      els.popoverParallelRoots.textContent = '';
      return;
    }
    els.popoverParallelRoots.textContent = '';
    const head = document.createElement('div');
    head.className = 'parallel-roots-head';
    head.textContent = `并行会话雷达 (${list.length})`;
    els.popoverParallelRoots.appendChild(head);

    for (const item of list) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `parallel-root-row status-${item.status || 'idle'}`;
      const dot = document.createElement('span');
      dot.className = `parallel-root-dot status-${item.status || 'idle'}`;
      const titleSpan = document.createElement('span');
      titleSpan.className = 'parallel-root-title gp-sensitive';
      titleSpan.textContent = item.title || item.workspaceName || 'Antigravity';
      const metaSpan = document.createElement('span');
      metaSpan.className = 'parallel-root-meta tabular';
      const statusLabel = item.status === 'waiting'
        ? (item.hitlLabel || '待确认')
        : item.status === 'running'
          ? '运行中'
          : item.status === 'error'
            ? '中断'
            : `${Math.round(item.contextPct || 0)}%`;
      metaSpan.textContent = statusLabel;
      setPetTip(row, `${item.workspaceName || ''} · 上下文 ${Number(item.contextPct || 0).toFixed(0)}% · 点击切回 Antigravity`);
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        setPopoverOpen(false);
        const activeComp = currentState?.pet?.completion;
        const matchingCompKey =
          activeComp?.active && activeComp.conversationId && activeComp.conversationId === item.conversationId
            ? activeComp.completionKey || ''
            : '';
        jumpToConversation({
          conversationId: item.conversationId || null,
          title: item.title || '',
          workspaceName: item.workspaceName || '',
          ...(matchingCompKey ? { completionKey: matchingCompKey } : {}),
        });
      });
      row.append(dot, titleSpan, metaSpan);
      els.popoverParallelRoots.appendChild(row);
    }
    els.popoverParallelRoots.classList.remove('hidden');
  }

  if (els.petActionBadge) {
    els.petActionBadge.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!currentActionBadgeSpec) return;
      const kind = currentActionBadgeSpec.kind;
      if (kind === 'secret') {
        clipboardSecretAlert = null;
        clearTimeout(clipboardSecretClearTimer);
        updateActionBadge();
        postBridge({ action: 'redactClipboardSecrets' });
      } else if (kind === 'hitl') {
        const h = currentState?.pet?.hitl;
        jumpToConversation({
          conversationId: h?.conversationId || null,
          title: h?.title || '',
          workspaceName: h?.workspaceName || '',
        });
      } else if (kind === 'completion') {
        const c = currentState?.pet?.completion;
        const completionKey = c?.completionKey || '';
        jumpToConversation({
          conversationId: c?.conversationId || null,
          title: c?.title || '',
          workspaceName: c?.workspaceName || '',
          completionKey,
        }).then((res) => {
          if (res?.sidecarDelivered && completionKey) {
            dismissCompletionKey(completionKey);
            updateActionBadge();
          }
        });
      } else if (kind === 'ttft_stall') {
        const s = currentState?.pet?.ttftStall;
        showSpeechBubble(`📡 已等待 ${s?.waitSec || 0}s（模型 P90 ${s?.p90Sec || 12}s），可检查网络/代理链路`, 3600, { force: true });
        jumpToConversation({
          conversationId: s?.conversationId || null,
          title: s?.title || '',
          workspaceName: s?.workspaceName || '',
        });
      }
    });
  }

  function applyPetSettings(next, notifyNative = true) {
    if (!next || typeof next !== 'object') return;
    lastPetSettingsJson = JSON.stringify(next);
    petSettings = { ...DEFAULT_SETTINGS, ...petSettings, ...next };
    petSettings.opacity = clamp(Number(petSettings.opacity) || 1.0, 0.35, 1.0);
    petSettings.privacyBlur = Boolean(petSettings.privacyBlur);
    if (petSettings.themeMode) {
      applyThemeMode(petSettings.themeMode);
    }
    const showPill = Boolean(petSettings.showPill);
    document.body.classList.toggle('has-control-bar', showPill);
    els.controlBar.classList.toggle('pill-hidden', !showPill);
    els.controlBar.classList.toggle('compact', Boolean(petSettings.compactPill));
    applyPrivacyBlurState(isPrivacyBlurEnabled());
    if (petSettings.showSpeechBubble === false) {
      hideSpeechBubble();
    }
    if (petSettings.edgePeekEnabled === false && edgePeekSide) {
      exitEdgePeek('settings');
    }
    resetIdlePeekTimer();
    applyPetSkin(false);
    document.body.classList.toggle('is-ghost-mode', Boolean(petSettings.ghostModeEnabled));
    syncFocusTimerUi();
    syncVisualOverlays();
    updateActionBadge();
    applyEdgeHorizontalClamping();
    updateHoverHud();
    measureAndReportLayout(false);
    if (notifyNative) {
      postBridge({ action: 'setPetSettings', settings: petSettings });
    }
  }

  function showSpeechBubble(text, durationMs = 3400, opts = {}) {
    const allowDrag = Boolean(opts.allowWhileDragging || interactionOverride === 'top_pull');
    const allowPeek = Boolean(opts.allowWhilePeeking);
    const forceShow = Boolean(opts.force);
    if ((!forceShow && petSettings.showSpeechBubble === false) || (isDraggingNative && !allowDrag) || popoverOpen || (edgePeekSide && !allowPeek)) return;
    const msg = String(text || '').trim();
    if (!msg) return;
    clearTimeout(bubbleTimer);
    const shouldPlaceBelow =
      edgePeekSide === 'top' ||
      document.body.dataset.peekSide === 'top' ||
      document.body.classList.contains('is-top-pull') ||
      interactionOverride === 'top_pull' ||
      Boolean(opts.belowPet);
    els.petSpeechBubble.classList.toggle('is-below', shouldPlaceBelow);
    els.petSpeechBubble.textContent = msg;
    els.petSpeechBubble.classList.add('visible');
    updateHoverHud();
    applyEdgeHorizontalClamping();
    bubbleTimer = setTimeout(() => {
      els.petSpeechBubble.classList.remove('visible', 'is-below');
      updateHoverHud();
    }, durationMs);
  }

  function hideSpeechBubble() {
    clearTimeout(bubbleTimer);
    els.petSpeechBubble.classList.remove('visible', 'is-below');
    updateHoverHud();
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
    const blurOn = isPrivacyBlurEnabled();
    if (!blurOn && (Number(today.totalTokens) > 0 || Number(today.turns) > 0)) {
      list.push(`今日 ${formatTokensShort(today.totalTokens)} · 约 ${formatUsd(today.costUsd)}`);
    }
    if (!blurOn && Number(last30d.totalTokens) > 0) {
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
    const activeId = petSettings.activePetId || 'gemini-neko-tan';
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

  function pickPeekPhrase(side) {
    const pack = getActivePack();
    const peekFallback =
      Array.isArray(pack?.phrases?.peek) && pack.phrases.peek.length
        ? pack.phrases.peek
        : PEEK_FALLBACK_PHRASES;
    if (side === 'bottom') return pickPackPhrase('peek_bottom', peekFallback);
    if (side === 'top') return pickPackPhrase('peek_top', peekFallback);
    return pickPackPhrase('peek', PEEK_FALLBACK_PHRASES);
  }

  function computeUnshiftedSpriteBounds() {
    const vw = Math.max(200, window.innerWidth || 340);
    const vh = Math.max(180, window.innerHeight || 250);
    const stageBox = els.petStage.getBoundingClientRect();
    const stageW = Math.max(80, stageBox.width || 184);
    const stageH = Math.max(80, stageBox.height || 158);
    const unshiftedStageLeft = vw * 0.5 - stageW * 0.5;
    const stageTop = vh - stageH;

    const pack = getActivePack();
    const hasDedicatedPeek = hasPackPose(pack, 'peek');
    const hasDedicatedBottomPeek = hasPackPose(pack, 'peek_bottom');
    const hasDedicatedTopPeek = hasPackPose(pack, 'peek_top');
    const stackBox = els.petStack.getBoundingClientRect();
    const visualEl = activeSkinCtrl?.getVisualElement?.();
    let imgW = Math.min(stageW, 156 * (stageW / 184));
    let imgH = Math.min(stageH, 156 * (stageH / 158));
    if (visualEl) {
      const vb = visualEl.getBoundingClientRect();
      if (vb.width > 24 && vb.height > 24 && !edgePeekSide) {
        imgW = vb.width;
        imgH = vb.height;
      }
    }

    const centeredImgLeft = vw * 0.5 - imgW * 0.5;
    const centeredImgTop = vh - imgH;
    const idleRatios = cachedIdleAlphaRatios || { left: 0.21, right: 0.79, top: 0.11, bottom: 0.935 };
    const bodyX = centeredImgLeft + imgW * idleRatios.left;
    const bodyRight = centeredImgLeft + imgW * idleRatios.right;
    const bodyTop = centeredImgTop + imgH * idleRatios.top;
    const bodyBottom = centeredImgTop + imgH * idleRatios.bottom;

    const peekBottomBezelY = hasDedicatedBottomPeek
      ? Math.round(stageBox.bottom || vh)
      : null;
    const peekTopBezelY = hasDedicatedTopPeek
      ? Math.round(edgePeekSide === 'top' && Number.isFinite(stageBox.top) ? stageBox.top : 0)
      : null;

    let peekBounds = null;
    if (hasDedicatedPeek || hasDedicatedBottomPeek || hasDedicatedTopPeek) {
      const peekImgW = Math.min(stageW, 132 * (stageW / 184));
      const peekRatios = cachedPeekAlphaRatios || { left: 0.54, right: 1.0, top: 0.18, bottom: 0.89 };
      // Right-edge peek aligns img flush to right edge of .pet-stage; left-edge aligns img flush to left edge with scaleX(-1)
      const rightImgLeft = unshiftedStageLeft + stageW - peekImgW;
      const leftImgLeft = unshiftedStageLeft;
      peekBounds = {
        ...(hasDedicatedPeek ? {
          rightEdgeBezelX: Math.round(rightImgLeft + peekImgW * peekRatios.right),
          rightEdgeHeadLeftX: Math.round(rightImgLeft + peekImgW * peekRatios.left),
          leftEdgeBezelX: Math.round(leftImgLeft + peekImgW * (1 - peekRatios.right)),
          leftEdgeHeadRightX: Math.round(leftImgLeft + peekImgW * (1 - peekRatios.left)),
          visibleHeadWidth: Math.max(44, Math.round(peekImgW * (peekRatios.right - peekRatios.left))),
        } : {}),
        hasDedicatedBottomPeek,
        peekBottomBezelY,
        hasDedicatedTopPeek,
        peekTopBezelY,
      };
    }

    return {
      x: Math.round(bodyX),
      y: Math.round(bodyTop),
      width: Math.max(44, Math.round(bodyRight - bodyX)),
      height: Math.max(56, Math.round(bodyBottom - bodyTop)),
      stageLeft: Math.round(unshiftedStageLeft),
      stageRight: Math.round(unshiftedStageLeft + stageW),
      stageTop: Math.round(stageTop),
      stageBottom: Math.round(vh),
      stageBottomOffset: Math.max(0, Math.round(vh - stageBox.bottom)),
      hasDedicatedPeek,
      hasDedicatedBottomPeek,
      peekBottomBezelY,
      hasDedicatedTopPeek,
      peekTopBezelY,
      peekBounds,
    };
  }

  function toRoundedRect(box, pad = 0) {
    if (!box || box.width <= 0 || box.height <= 0) return null;
    return {
      x: Math.round(box.left - pad),
      y: Math.round(box.top - pad),
      width: Math.max(1, Math.round(box.width + pad * 2)),
      height: Math.max(1, Math.round(box.height + pad * 2)),
    };
  }

  function collectInteractiveHitRects() {
    const rects = [];
    const stageBox = els.petStage.getBoundingClientRect();
    if (stageBox.width > 0 && stageBox.height > 0) {
      const computeSidePeekHitWidth = () => {
        if (!els.petStage.classList.contains('is-fallback-peek') && cachedPeekAlphaRatios) {
          const peekImgW = Math.min(stageBox.width, 132 * (stageBox.width / 184));
          const span = Math.max(0.32, cachedPeekAlphaRatios.right - cachedPeekAlphaRatios.left);
          const visW = peekImgW * span;
          return Math.min(Math.round(stageBox.width * 0.68), Math.max(58, Math.round(visW * 1.18 + 10)));
        }
        return Math.max(58, Math.round(stageBox.width * 0.62));
      };
      if (edgePeekSide === 'right') {
        const w = computeSidePeekHitWidth();
        rects.push({
          x: Math.round(stageBox.right - w),
          y: Math.round(stageBox.top + 4),
          width: w,
          height: Math.max(48, Math.round(stageBox.height - 6)),
        });
      } else if (edgePeekSide === 'left') {
        const w = computeSidePeekHitWidth();
        rects.push({
          x: Math.round(stageBox.left),
          y: Math.round(stageBox.top + 4),
          width: w,
          height: Math.max(48, Math.round(stageBox.height - 6)),
        });
      } else if (edgePeekSide === 'top') {
        const trimInfo = computeStageCapsuleTrim();
        const h = Math.max(64, Math.min(stageBox.height, Math.round(trimInfo.visBottomInStage + 6)));
        const insetLeft = Math.round(stageBox.width * 0.08);
        rects.push({
          x: Math.round(stageBox.left + insetLeft),
          y: Math.round(stageBox.top),
          width: Math.max(56, Math.round(stageBox.width - insetLeft * 2)),
          height: h,
        });
      } else if (edgePeekSide === 'bottom') {
        const trimInfo = computeStageCapsuleTrim();
        const topOffset = Math.max(0, Math.min(stageBox.height - 44, Math.round(trimInfo.visTopInStage - 6)));
        const insetLeft = Math.round(stageBox.width * 0.08);
        rects.push({
          x: Math.round(stageBox.left + insetLeft),
          y: Math.round(stageBox.top + topOffset),
          width: Math.max(56, Math.round(stageBox.width - insetLeft * 2)),
          height: Math.max(44, Math.round(stageBox.height - topOffset)),
        });
      } else {
        const trimInfo = computeStageCapsuleTrim();
        const topOffset = Math.max(2, Math.min(stageBox.height - 48, Math.round(trimInfo.visTopInStage - 4)));
        const insetLeft = Math.round(stageBox.width * 0.08);
        const insetRight = 2;
        rects.push({
          x: Math.round(stageBox.left + insetLeft),
          y: Math.round(stageBox.top + topOffset),
          width: Math.max(48, Math.round(stageBox.width - insetLeft - insetRight)),
          height: Math.max(48, Math.round(stageBox.height - topOffset)),
        });
      }
    }
    if (!els.controlBar.classList.contains('pill-hidden')) {
      const pillBox = els.quotaPill.getBoundingClientRect();
      const r = toRoundedRect(pillBox, 3);
      if (r) rects.push(r);
    }
    if (els.petActionBadge && !els.petActionBadge.classList.contains('hidden')) {
      const badgeR = toRoundedRect(els.petActionBadge.getBoundingClientRect(), 4);
      if (badgeR) rects.push(badgeR);
    }
    if (popoverOpen && !els.quotaPopover.classList.contains('hidden')) {
      const popR = toRoundedRect(els.quotaPopover.getBoundingClientRect(), 2);
      if (popR) rects.push(popR);
    }
    return rects;
  }

  function collectDragAndControlRects() {
    const dragRects = [];
    const noDragRects = [];

    const stageBox = els.petStage.getBoundingClientRect();
    if (stageBox.width > 0 && stageBox.height > 0) {
      const trimInfo = computeStageCapsuleTrim();
      if (edgePeekSide === 'bottom') {
        const topOffset = Math.max(0, Math.min(stageBox.height - 44, Math.round(trimInfo.visTopInStage - 6)));
        dragRects.push({
          x: Math.round(stageBox.left),
          y: Math.round(stageBox.top + topOffset),
          width: Math.max(48, Math.round(stageBox.width)),
          height: Math.max(44, Math.round(stageBox.height - topOffset)),
        });
      } else if (edgePeekSide === 'top') {
        const h = Math.max(64, Math.min(stageBox.height, Math.round(trimInfo.visBottomInStage + 6)));
        dragRects.push({
          x: Math.round(stageBox.left),
          y: Math.round(stageBox.top),
          width: Math.max(48, Math.round(stageBox.width)),
          height: h,
        });
      } else {
        const topOffset = Math.max(0, Math.min(stageBox.height - 48, Math.round(trimInfo.visTopInStage - 4)));
        dragRects.push({
          x: Math.round(stageBox.left),
          y: Math.round(stageBox.top + topOffset),
          width: Math.max(48, Math.round(stageBox.width)),
          height: Math.max(48, Math.round(stageBox.height - topOffset)),
        });
      }
    }

    if (!els.controlBar.classList.contains('pill-hidden')) {
      const pillR = toRoundedRect(els.quotaPill.getBoundingClientRect(), 2);
      if (pillR) dragRects.push(pillR);
    }

    if (popoverOpen && !els.quotaPopover.classList.contains('hidden')) {
      const headR = toRoundedRect(els.popoverHeader.getBoundingClientRect(), 0);
      if (headR) dragRects.push(headR);
    }

    const controls = els.petStack.querySelectorAll('button:not(#quotaPill), input, select, textarea, a, label');
    for (const ctrl of controls) {
      if (ctrl.closest('.hidden')) continue;
      if (edgePeekSide && ctrl.id === 'petTreatBtn') continue;
      const box = ctrl.getBoundingClientRect();
      const r = toRoundedRect(box, 2);
      if (r) noDragRects.push(r);
    }

    return { dragRects, noDragRects };
  }

  function measureAndReportLayout(force = false) {
    requestAnimationFrame(() => {
      applyEdgeHorizontalClamping();
      const scale = Math.max(0.6, Math.min(1.6, Number(petSettings.scale) || 1.0));
      const baseCollapsed = Math.ceil((petSettings.showPill ? 256 : 235) * Math.max(0.88, scale));
      const rect = els.petStack.getBoundingClientRect();
      const scrollOverflow = popoverOpen && els.popoverScrollBody
        ? Math.max(0, els.popoverScrollBody.scrollHeight - els.popoverScrollBody.clientHeight)
        : 0;
      const rawHeight = Math.ceil(rect.height + scrollOverflow + 16);
      const maxPopoverWindowH = calibrateOpen ? 800 : 720;
      const height = popoverOpen
        ? Math.min(maxPopoverWindowH, Math.max(600, rawHeight))
        : Math.max(baseCollapsed, Math.min(360, rawHeight));

      const hitRects = collectInteractiveHitRects();
      const { dragRects, noDragRects } = collectDragAndControlRects();
      const spriteBounds = computeUnshiftedSpriteBounds();
      const rectsJson = JSON.stringify({ hitRects, dragRects, noDragRects, spriteBounds });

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
          dragRects,
          noDragRects,
          spriteBounds,
          hasDedicatedBottomPeek: spriteBounds.hasDedicatedBottomPeek,
          peekBottomBezelY: spriteBounds.peekBottomBezelY,
          hasDedicatedTopPeek: spriteBounds.hasDedicatedTopPeek,
          peekTopBezelY: spriteBounds.peekTopBezelY,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
        });
      } else if (rectsJson !== lastReportedRectsJson) {
        lastReportedRectsJson = rectsJson;
        postBridge({
          action: 'updateHitRects',
          hitRects,
          dragRects,
          noDragRects,
          spriteBounds,
          hasDedicatedBottomPeek: spriteBounds.hasDedicatedBottomPeek,
          peekBottomBezelY: spriteBounds.peekBottomBezelY,
          hasDedicatedTopPeek: spriteBounds.hasDedicatedTopPeek,
          peekTopBezelY: spriteBounds.peekTopBezelY,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
        });
      }
    });
  }

  function setPopoverOpen(nextOpen) {
    hidePetTooltip();
    const target = Boolean(nextOpen);
    if (target && edgePeekSide) {
      exitEdgePeek('popover');
    }
    popoverOpen = target;
    els.quotaPopover.classList.toggle('hidden', !popoverOpen);
    els.quotaPill.classList.toggle('open', popoverOpen);
    if (popoverOpen) {
      hideSpeechBubble();
      if (currentState) syncPopoverAccountUi(currentState);
      syncCalibrateInputsFromState();
    } else if (calibrateOpen) {
      setCalibrateOpen(false, false);
    }
    updateActionBadge();
    updateHoverHud();
    if (!popoverOpen) flushPendingWellnessNudges();
    noteUserInteraction();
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
      els.calPlanTierSelect.value = ['ultra', 'ultra5x', 'pro'].includes(tier) ? tier : 'ultra';
    }

    const gem5 = gem.fiveHour?.remainingPct ?? gem.fiveHour?.estimatedRemainingPct ?? 100;
    const gem7 = gem.weekly?.remainingPct ?? gem.weekly?.estimatedRemainingPct ?? 100;
    const claude5 = claude.fiveHour?.remainingPct ?? claude.fiveHour?.estimatedRemainingPct ?? 100;
    const claude7 = claude.weekly?.remainingPct ?? claude.weekly?.estimatedRemainingPct ?? 100;

    const setResetField = (el, resetInText, resetAt, fallbackText) => {
      if (!el) return;
      const val = resetInText || fallbackText;
      el.value = val;
      el.dataset.origResetText = val;
      el.dataset.origResetAt = resetAt || '';
    };

    if (els.calGem5hPct) els.calGem5hPct.value = clampPct(gem5, 100).toFixed(1);
    setResetField(els.calGem5hReset, gem.fiveHour?.resetInText, gem.fiveHour?.resetAt, '5h 0m');
    if (els.calGem7dPct) els.calGem7dPct.value = clampPct(gem7, 100).toFixed(1);
    setResetField(els.calGem7dReset, gem.weekly?.resetInText, gem.weekly?.resetAt, '7d 0h');

    if (els.calClaude5hPct) els.calClaude5hPct.value = clampPct(claude5, 100).toFixed(1);
    setResetField(els.calClaude5hReset, claude.fiveHour?.resetInText, claude.fiveHour?.resetAt, '5h 0m');
    if (els.calClaude7dPct) els.calClaude7dPct.value = clampPct(claude7, 100).toFixed(1);
    setResetField(els.calClaude7dReset, claude.weekly?.resetInText, claude.weekly?.resetAt, '7d 0h');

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

    const pace = windowObj?.pace;
    if (pace && Number.isFinite(Number(pace.expectedRemainingPct))) {
      const cursor = document.createElement('span');
      cursor.className = 'quota-pace-cursor';
      cursor.style.left = `${Math.max(1, Math.min(99, Number(pace.expectedRemainingPct))).toFixed(1)}%`;
      const sign = pace.deltaPct >= 0 ? '+' : '';
      setPetTip(
        cursor,
        `${pace.windowLabel || labelText}匀速参考：应剩 ${Number(pace.expectedRemainingPct).toFixed(1)}% · ${pace.label} ${sign}${Number(pace.deltaPct).toFixed(1)}%`
      );
      track.appendChild(cursor);
    }

    const remEl = document.createElement('span');
    remEl.className = `quota-rem-text is-bold${isEstimated ? ' is-est' : ''}`;
    const prefix = document.createElement('span');
    prefix.className = 'prefix';
    prefix.textContent = isEstimated ? '余 ~' : '余 ';
    remEl.append(prefix, document.createTextNode(formatRemainingPctText(rem)));

    const resetEl = document.createElement('span');
    resetEl.className = `quota-reset-text${isEstimated ? ' is-est' : ''}`;
    resetEl.textContent = isEstimated ? '估算' : (windowObj?.resetInText || '--');

    row.append(label, track, remEl, resetEl);
    return row;
  }

  function createRunwayRow(fiveWin, weeklyWin, isUsage = false) {
    const fiveRunway = fiveWin?.runway;
    const weeklyRunway = weeklyWin?.runway;
    const rem5 = isUsage ? (fiveWin?.estimatedRemainingPct ?? fiveWin?.remainingPct) : fiveWin?.remainingPct;
    const rem7 = isUsage ? (weeklyWin?.estimatedRemainingPct ?? weeklyWin?.remainingPct) : weeklyWin?.remainingPct;
    const fhText = fiveRunway ? formatRunwayText(fiveRunway, rem5) : '';
    const wkText = weeklyRunway ? formatRunwayText(weeklyRunway, rem7) : '';
    if (!fhText && !wkText) return null;

    const row = document.createElement('div');
    row.className = 'quota-runway-row tabular';

    if (fhText) {
      const span = document.createElement('span');
      const burning = Boolean(fiveRunway?.reliable && Number(fiveRunway?.burnRatePpPerHour) > 0);
      span.className = `quota-runway-pill${burning ? ' is-burning' : ''}`;
      span.textContent = `5h ${fhText}`;
      row.appendChild(span);
    }
    if (wkText) {
      const span = document.createElement('span');
      const burning = Boolean(weeklyRunway?.reliable && Number(weeklyRunway?.burnRatePpPerHour) > 0);
      span.className = `quota-runway-pill${burning ? ' is-burning' : ''}`;
      span.textContent = `周 ${wkText}`;
      row.appendChild(span);
    }
    return row;
  }

  function setPetTip(el, text) {
    if (!el) return;
    if (el.hasAttribute?.('title')) el.removeAttribute('title');
    const cleaned = String(text || '').trim();
    if (!cleaned) {
      if (el.dataset) delete el.dataset.ptip;
      if (activePetTipTarget === el) hidePetTooltip();
      return;
    }
    el.dataset.ptip = cleaned;
    if (petTipVisible && activePetTipTarget === el && petTipEl && petTipEl.textContent !== cleaned) {
      petTipEl.textContent = cleaned;
      positionPetTooltip(lastPetTipX, lastPetTipY);
    }
  }

  let petTipEl = null;
  let petTipVisible = false;
  let activePetTipTarget = null;
  let lastPetTipX = 120;
  let lastPetTipY = 80;
  let petTipW = 160;
  let petTipH = 32;
  let petTipRoBound = false;
  let lastNativePetPtrMs = 0;
  let lastPetSynthTarget = null;

  function ensurePetTooltipEl() {
    if (petTipEl && document.body.contains(petTipEl)) return petTipEl;
    petTipEl = document.getElementById('petTooltip');
    if (!petTipEl) {
      petTipEl = document.createElement('div');
      petTipEl.id = 'petTooltip';
      petTipEl.className = 'pet-instant-tooltip';
      petTipEl.setAttribute('role', 'tooltip');
      petTipEl.setAttribute('aria-hidden', 'true');
      document.body.appendChild(petTipEl);
    }
    if (!petTipRoBound && typeof ResizeObserver === 'function') {
      petTipRoBound = true;
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const w = entry.borderBoxSize?.[0]?.inlineSize || (entry.contentRect.width + 16);
          const h = entry.borderBoxSize?.[0]?.blockSize || (entry.contentRect.height + 10);
          if (w > 16 && h > 10) {
            const changed = Math.abs(w - petTipW) > 1.5 || Math.abs(h - petTipH) > 1.5;
            petTipW = w;
            petTipH = h;
            if (changed && petTipVisible) positionPetTooltip(lastPetTipX, lastPetTipY);
          }
        }
      });
      ro.observe(petTipEl);
    }
    return petTipEl;
  }

  function positionPetTooltip(cx, cy) {
    if (!petTipEl) return;
    const pad = 6;
    const vw = window.innerWidth || 340;
    const vh = window.innerHeight || 250;
    const tw = Math.min(petTipW || 160, Math.max(80, vw - pad * 2));
    const th = petTipH || 30;
    let left = Math.max(pad, Math.min(Math.max(pad, vw - tw - pad), cx - tw / 2));
    let top = cy - th - 10;
    if (top < pad) {
      top = Math.min(Math.max(pad, vh - th - pad), cy + 14);
    }
    petTipEl.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }

  function showPetTooltipFor(target, ev) {
    const raw = target?.dataset?.ptip;
    if (!raw || edgePeekSide || isDraggingNative) {
      hidePetTooltip();
      return;
    }
    const tip = ensurePetTooltipEl();
    if (ev && Number.isFinite(ev.clientX)) {
      lastPetTipX = ev.clientX;
      lastPetTipY = ev.clientY;
    }
    activePetTipTarget = target;
    if (tip.textContent !== raw) {
      tip.textContent = raw;
      const chars = raw.length;
      petTipW = Math.max(92, Math.min(288, Math.round(Math.min(chars, 32) * 7.8 + 18)));
      petTipH = chars > 34 ? 46 : 26;
    }
    petTipVisible = true;
    tip.classList.add('is-visible');
    tip.setAttribute('aria-hidden', 'false');
    positionPetTooltip(lastPetTipX, lastPetTipY);
  }

  function hidePetTooltip() {
    activePetTipTarget = null;
    if (!petTipEl || !petTipVisible) return;
    petTipVisible = false;
    petTipEl.classList.remove('is-visible');
    petTipEl.setAttribute('aria-hidden', 'true');
  }

  let lastPetDocPtrMs = 0;

  const handlePetOver = (ev, fromMouse = false) => {
    const now = performance.now();
    if (ev.isTrusted) lastNativePetPtrMs = now;
    if (fromMouse) {
      if (now - lastPetDocPtrMs < 20) return;
    } else {
      lastPetDocPtrMs = now;
    }
    const t = ev.target?.closest?.('[data-ptip]');
    if (!t) return;
    showPetTooltipFor(t, ev);
  };

  const handlePetMove = (ev, fromMouse = false) => {
    const now = performance.now();
    if (ev.isTrusted) lastNativePetPtrMs = now;
    if (fromMouse) {
      if (now - lastPetDocPtrMs < 20) return;
    } else {
      lastPetDocPtrMs = now;
    }
    if (!activePetTipTarget) {
      if (!petTipVisible) {
        const t = ev.target?.closest?.('[data-ptip]');
        if (t) showPetTooltipFor(t, ev);
      }
      return;
    }
    if (!activePetTipTarget.isConnected) {
      hidePetTooltip();
      return;
    }
    lastPetTipX = ev.clientX;
    lastPetTipY = ev.clientY;
    positionPetTooltip(lastPetTipX, lastPetTipY);
  };

  const handlePetOut = (ev) => {
    if (!activePetTipTarget) return;
    const rel = ev.relatedTarget;
    if (rel && activePetTipTarget.contains(rel)) return;
    const next = rel?.closest?.('[data-ptip]');
    if (next !== activePetTipTarget && !next) hidePetTooltip();
  };

  document.addEventListener('pointerover', (ev) => handlePetOver(ev, false), { passive: true });
  document.addEventListener('mouseover', (ev) => handlePetOver(ev, true), { passive: true });
  document.addEventListener('pointermove', (ev) => handlePetMove(ev, false), { passive: true });
  document.addEventListener('mousemove', (ev) => handlePetMove(ev, true), { passive: true });
  document.addEventListener('pointerout', handlePetOut, { passive: true });
  document.addEventListener('mouseout', handlePetOut, { passive: true });

  document.addEventListener('pointerdown', () => {
    if (petTipVisible) hidePetTooltip();
  }, { passive: true });

  window.__agyDispatchInactiveHover = (nx, ny, phase) => {
    if (phase === 'leave') {
      lastPetSynthTarget = null;
      hidePetTooltip();
      return;
    }
    if (performance.now() - lastNativePetPtrMs < 28) return;
    const vw = window.innerWidth || 340;
    const vh = window.innerHeight || 250;
    const cx = Math.max(1, Math.min(vw - 1, Number(nx || 0) * vw));
    const cy = Math.max(1, Math.min(vh - 1, Number(ny || 0) * vh));
    const el = document.elementFromPoint(cx, cy);
    if (!el) return;
    const tipTarget = el.closest?.('[data-ptip]') || null;
    if (tipTarget !== lastPetSynthTarget) {
      lastPetSynthTarget = tipTarget;
      if (tipTarget) showPetTooltipFor(tipTarget, { clientX: cx, clientY: cy });
      else hidePetTooltip();
    } else if (tipTarget && petTipVisible) {
      lastPetTipX = cx;
      lastPetTipY = cy;
      positionPetTooltip(cx, cy);
    }
  };

  function renderPools(pools) {
    const list = Array.isArray(pools) ? pools : [];
    els.popoverPools.textContent = '';

    for (const pool of list) {
      const section = document.createElement('div');
      const poolHasAlert = activeAlerts.some((a) => a.poolId === pool.id || a.pool === pool.id);
      section.className = `pool-section${poolHasAlert ? ' has-alert' : ''}`;

      const headRow = document.createElement('div');
      headRow.className = 'pool-header-row';
      const name = document.createElement('div');
      name.className = 'pool-name';
      name.textContent = pool.name || pool.id;
      headRow.appendChild(name);

      const isUsage = pool.sourceMode === 'usage' || pool.sourceMode === 'budget' || pool.fiveHour?.remainingPct == null;
      const rawTier = pool.planTier || pool.fiveHour?.planTier || currentState?.planTier || 'ultra';
      const tier = rawTier === 'pro' ? 'Pro' : (rawTier === 'ultra5x' ? 'Ultra 5x' : 'Ultra 20x');
      const pMeta = buildPoolPrecisionMeta(pool, currentState);

      if (isUsage) {
        const estBadge = document.createElement('span');
        estBadge.className = 'pool-status-badge';
        estBadge.textContent = pool.trustMeta?.labelZh || `本地估算 ±1~2% (${tier})`;
        if (pMeta.tooltip) setPetTip(estBadge, pMeta.tooltip);
        headRow.appendChild(estBadge);
      } else if (pool.sourceMode === 'snapshot') {
        const snapBadge = document.createElement('span');
        snapBadge.className = 'pool-status-badge snapshot';
        snapBadge.textContent = '快照';
        if (pMeta.tooltip) setPetTip(snapBadge, pMeta.tooltip);
        headRow.appendChild(snapBadge);
      } else if (pool.fiveHour?.stale || pool.weekly?.stale) {
        const stale = document.createElement('span');
        stale.className = 'stale-badge';
        stale.textContent = '建议更新校准';
        if (pMeta.tooltip) setPetTip(stale, pMeta.tooltip);
        headRow.appendChild(stale);
      } else {
        const calBadge = document.createElement('span');
        calBadge.className = 'pool-status-badge calibrated';
        calBadge.textContent = pMeta.isMgyLive
          ? 'mgy 对齐'
          : (pMeta.isPassiveSwarm ? 'Swarm 对齐' : (pMeta.isLearned ? '已校准 · WLS' : '已校准'));
        if (pMeta.tooltip) setPetTip(calBadge, pMeta.tooltip);
        headRow.appendChild(calBadge);
      }

      const sub = document.createElement('div');
      sub.className = 'pool-models-sub';
      const baseSub = pool.modelsLabel || '';
      sub.textContent = pMeta.shortSubParts.length > 0
        ? (baseSub ? `${baseSub} · ${pMeta.shortSubParts.join(' · ')}` : pMeta.shortSubParts.join(' · '))
        : baseSub;
      if (pMeta.tooltip) setPetTip(sub, pMeta.tooltip);
      section.append(headRow, sub);

      section.append(createQuotaRow('5h', pool.fiveHour, isUsage), createQuotaRow('周', pool.weekly, isUsage));

      const runwayRow = createRunwayRow(pool.fiveHour, pool.weekly, isUsage);
      if (runwayRow) {
        section.appendChild(runwayRow);
      }
      els.popoverPools.appendChild(section);
    }

    const badgePool = getActivePool(currentState) || list[0];
    const mode = badgePool?.sourceMode || (badgePool?.fiveHour?.remainingPct == null ? 'usage' : 'calibrated');
    const rawActiveTier = badgePool?.planTier || currentState?.planTier || 'ultra';
    const activeTier = rawActiveTier === 'pro' ? 'Pro' : (rawActiveTier === 'ultra5x' ? 'Ultra 5x' : 'Ultra 20x');
    const activeMeta = buildPoolPrecisionMeta(badgePool, currentState);
    els.popoverModeBadge.textContent = mode === 'usage' || mode === 'budget'
      ? `本地估算 (${activeTier})`
      : (activeMeta.isMgyLive ? 'mgy 对齐' : (activeMeta.isPassiveSwarm ? 'Swarm 对齐' : (MODE_LABELS[mode] || '已校准')));
    els.popoverModeBadge.className = `mode-badge mode-${mode}`;
    setPetTip(els.popoverModeBadge, activeMeta.tooltip || '');
    if (!activePetTipTarget || !activePetTipTarget.isConnected) {
      hidePetTooltip();
    }
    if (popoverOpen) measureAndReportLayout(false);
  }

  function resetHysteresisIfAnchorOrAccountChanged(state) {
    if (!state || typeof state !== 'object') return;
    const accountMeta = resolveAccountMeta(state);
    const nextAccountKey = accountMeta?.key || null;
    const nextAnchorSig = buildPoolsAnchorSignature(state);
    if (
      (lastRenderedAccountKey !== null && nextAccountKey !== lastRenderedAccountKey) ||
      (lastRenderedAnchorSig && nextAnchorSig !== lastRenderedAnchorSig)
    ) {
      hysteresisPctCache.clear();
    }
    lastRenderedAccountKey = nextAccountKey;
    lastRenderedAnchorSig = nextAnchorSig;
  }

  function syncPopoverAccountUi(state) {
    if (!state || typeof state !== 'object') {
      return { accountMeta: null, driftSync: null, needsAccountCal: false, showSwitchBanner: false };
    }
    resetHysteresisIfAnchorOrAccountChanged(state);
    const pools = Array.isArray(state.pools) ? state.pools : [];
    const activePool = getActivePool(state);
    const accountMeta = resolveAccountMeta(state);
    const driftSync = resolveDriftSyncMeta(state);

    const accountBadge = ensurePopoverAccountBadge();
    if (accountBadge) {
      const acctLabel = typeof accountMeta?.label === 'string' ? accountMeta.label.trim() : '';
      if (acctLabel) {
        accountBadge.textContent = acctLabel;
        setPetTip(accountBadge, accountMeta?.switchedAt
          ? `当前账号：${acctLabel}（切换于 ${accountMeta.switchedAt}）`
          : `当前账号：${acctLabel}`);
        accountBadge.classList.remove('hidden');
      } else {
        accountBadge.textContent = '';
        setPetTip(accountBadge, '');
        accountBadge.classList.add('hidden');
      }
    }

    const needsAccountCal = Boolean(accountMeta?.needsCalibration || driftSync?.needsCalibration);
    const possibleSwitch = Boolean(
      state.possibleAccountSwitchOrReset ||
      activePool?.possibleAccountSwitchOrReset ||
      pools.some((p) => p?.possibleAccountSwitchOrReset)
    );
    const showSwitchBanner = needsAccountCal || possibleSwitch;
    if (els.accountSwitchBanner) {
      els.accountSwitchBanner.classList.toggle('hidden', !showSwitchBanner);
      els.accountSwitchBanner.classList.toggle('is-needs-cal', needsAccountCal);
      const textEl = els.accountSwitchBanner.querySelector('.account-switch-text') || els.accountSwitchBanner;
      if (needsAccountCal) {
        textEl.textContent = '检测到账号切换，请确认档位并截屏 View Usage 对齐';
        setPetTip(els.accountSwitchBanner, accountMeta?.label
          ? `已切换至 ${accountMeta.label}，请确认档位并截屏 View Usage 对齐`
          : '检测到账号切换，请确认档位并截屏 View Usage 对齐');
      } else {
        textEl.textContent = '疑似已切换账号或已重置';
        setPetTip(els.accountSwitchBanner, '');
      }
    }
    if (els.switchAccountResetBtn) {
      els.switchAccountResetBtn.classList.toggle('hidden', !showSwitchBanner);
    }
    return { accountMeta, driftSync, needsAccountCal, showSwitchBanner };
  }

  function renderState(state) {
    if (!state || typeof state !== 'object') return;
    resetHysteresisIfAnchorOrAccountChanged(state);
    currentState = state;
    const { driftSync, needsAccountCal } = syncPopoverAccountUi(state);

    // Fix M5: ONLY call applyPetSettings when JSON.stringify(state.petSettings) actually changed!
    if (state.petSettings && typeof state.petSettings === 'object') {
      const nextSettingsJson = JSON.stringify(state.petSettings);
      if (nextSettingsJson !== lastPetSettingsJson) {
        lastPetSettingsJson = nextSettingsJson;
        applyPetSettings(state.petSettings, true);
      }
    } else {
      const patch = {};
      if (state.privacyBlur !== undefined && Boolean(state.privacyBlur) !== Boolean(petSettings.privacyBlur)) {
        patch.privacyBlur = Boolean(state.privacyBlur);
      }
      if (state.opacity !== undefined) {
        const nextOp = clamp(Number(state.opacity) || 1.0, 0.35, 1.0);
        if (Math.abs(nextOp - (Number(petSettings.opacity) || 1.0)) > 0.005) {
          patch.opacity = nextOp;
        }
      }
      if (Object.keys(patch).length > 0) {
        applyPetSettings(patch, true);
      } else if (state.privacyBlur !== undefined) {
        applyPrivacyBlurState(Boolean(state.privacyBlur));
      }
    }

    const alertSummary = normalizeAlerts(state.alerts);
    const anomalies = Array.isArray(state.alerts?.anomalies) ? state.alerts.anomalies : [];
    const triggeredAnomalies = Array.isArray(state.alerts?.triggeredAnomalies) ? state.alerts.triggeredAnomalies : [];
    const bonusResets = Array.isArray(state.alerts?.bonusResets) ? state.alerts.bonusResets : [];
    const triggeredBonusResets = Array.isArray(state.alerts?.triggeredBonusResets) ? state.alerts.triggeredBonusResets : [];
    activeAlerts = alertSummary.activeAlerts;
    const hasAlert = activeAlerts.length > 0 || anomalies.length > 0;
    const hasDangerAlert =
      anomalies.length > 0 ||
      activeAlerts.some(
        (a) => (a.remainingPct !== null && a.remainingPct < 10) || (a.usedPct !== null && a.usedPct >= 90)
      );

    if (els.petAlertIndicator) {
      els.petAlertIndicator.classList.toggle('hidden', !hasAlert);
      els.petAlertIndicator.classList.toggle('is-danger', hasDangerAlert);
    }
    if (els.quotaPill) {
      els.quotaPill.classList.toggle('has-alert', hasAlert);
    }
    if (els.popoverAlertBanner) {
      if (hasAlert || bonusResets.length > 0) {
        const lines = [];
        for (const anom of anomalies) {
          if (anom?.message) lines.push(anom.message);
        }
        if (activeAlerts.length > 0) {
          const parts = activeAlerts.map((a) => {
            const name = a.poolName || (a.poolId === 'claudeGpt' ? 'Claude / GPT' : 'Gemini');
            const remTxt = a.remainingPct !== null ? `余 ~${Math.round(a.remainingPct)}%` : (a.usedPct !== null ? `已用 ${Math.round(a.usedPct)}%` : '余量偏低');
            return `${name} ${remTxt}`;
          });
          lines.push(`⚠ 额度预警：${parts.join(' · ')}`);
        }
        for (const br of bonusResets) {
          if (br?.message) lines.push(br.message);
        }
        els.popoverAlertBanner.textContent = lines.join(' · ');
        els.popoverAlertBanner.classList.remove('hidden');
        els.popoverAlertBanner.classList.toggle('is-danger', hasDangerAlert);
      } else {
        els.popoverAlertBanner.classList.add('hidden');
        els.popoverAlertBanner.classList.remove('is-danger');
        els.popoverAlertBanner.textContent = '';
      }
    }

    const pill = state.pill || {};
    const pools = Array.isArray(state.pools) ? state.pools : [];
    const isAutoTightest = Boolean(pill.autoTightest ?? petSettings.pillAutoTightest);
    if (els.pillAutoTightestBtn) {
      els.pillAutoTightestBtn.classList.toggle('is-active', isAutoTightest);
      els.pillAutoTightestBtn.setAttribute('aria-pressed', isAutoTightest ? 'true' : 'false');
    }
    const pillTargetPoolId = isAutoTightest && pill.poolId ? normalizePoolId(pill.poolId) : null;
    const activePool = (pillTargetPoolId ? pools.find((p) => normalizePoolId(p.id) === pillTargetPoolId) : null) || getActivePool(state);
    const activePoolId = normalizePoolId(pillTargetPoolId || state.activePoolId || state.pet?.activePoolId || activePool?.id) || 'gemini';
    const usePillMetrics = Boolean(pill) && (!pill.poolId || normalizePoolId(pill.poolId) === activePoolId);
    const fivePct = activePool?.fiveHour?.remainingPct ?? (usePillMetrics ? pill.fiveHourRemainingPct : null) ?? null;
    const weekPct = activePool?.weekly?.remainingPct ?? (usePillMetrics ? pill.weeklyRemainingPct : null) ?? null;
    const isUsagePill = activePool?.sourceMode === 'usage' || activePool?.sourceMode === 'budget' || fivePct === null || weekPct === null;

    const val5 = isUsagePill
      ? (activePool?.fiveHour?.estimatedRemainingPct ?? (usePillMetrics ? pill.estimatedFiveHourRemainingPct : null) ?? 100)
      : fivePct;
    const val7 = isUsagePill
      ? (activePool?.weekly?.estimatedRemainingPct ?? (usePillMetrics ? pill.estimatedWeeklyRemainingPct : null) ?? 100)
      : weekPct;
    const dispPill5 = applyDisplayHysteresisLocal(`pill:${activePoolId}:5h`, val5, 0.15);
    const dispPill7 = applyDisplayHysteresisLocal(`pill:${activePoolId}:7d`, val7, 0.15);

    els.pillUsageText.classList.add('hidden');
    els.pillQuotaParts.classList.remove('hidden');
    const basePoolLabel = activePoolId === 'claudeGpt'
      ? 'Claude/GPT'
      : (activePool?.pillLabel || (usePillMetrics ? pill.poolLabel : null) || 'Gemini');
    const poolLabel = isAutoTightest ? `⚡${basePoolLabel}` : basePoolLabel;
    els.pillPoolLabel.textContent = poolLabel;
    els.pill5hVal.textContent = `${isUsagePill ? '~' : ''}${clampPct(dispPill5, 100).toFixed(1)}%`;
    els.pill7dVal.textContent = `${isUsagePill ? '~' : ''}${clampPct(dispPill7, 100).toFixed(1)}%`;
    els.pill5hDot.className = `pill-dot${statusTier(dispPill5) ? ` ${statusTier(dispPill5)}` : ''}`;
    els.pill7dDot.className = `pill-dot${statusTier(dispPill7) ? ` ${statusTier(dispPill7)}` : ''}`;
    if (els.quotaPill) {
      const pillMeta = buildPoolPrecisionMeta(activePool, state);
      const dualSummary = pools.map((p) => {
        const isCl = normalizePoolId(p.id) === 'claudeGpt';
        const nm = isCl ? 'Claude+GPT' : 'Gemini';
        const pfx = (p.sourceMode === 'calibrated' || p.sourceMode === 'snapshot') ? '' : '~';
        const r5 = p.fiveHour?.remainingPct ?? p.fiveHour?.estimatedRemainingPct;
        const r7 = p.weekly?.remainingPct ?? p.weekly?.estimatedRemainingPct;
        return `${nm}: 5h ${r5 != null ? `${pfx}${Number(r5).toFixed(1)}%` : '--'} · 周 ${r7 != null ? `${pfx}${Number(r7).toFixed(1)}%` : '--'}`;
      }).join('\n');
      const instHit = state.live?.lastTurnCacheHitRate;
      const sessHit = state.live?.sessionCacheHitRate;
      const todHit = state.today?.cacheHitRate;
      const cacheParts = [];
      if (instHit != null && Number.isFinite(Number(instHit))) {
        cacheParts.push(`当前轮缓存 ${clamp(Number(instHit) * 100, 0, 100).toFixed(1)}%`);
      } else if (sessHit != null && Number.isFinite(Number(sessHit))) {
        cacheParts.push(`本会话缓存 ${clamp(Number(sessHit) * 100, 0, 100).toFixed(1)}%`);
      }
      if (todHit != null && Number.isFinite(Number(todHit))) {
        cacheParts.push(`今日累计 ${clamp(Number(todHit) * 100, 0, 100).toFixed(1)}%`);
      }
      const cacheSummary = cacheParts.join(' · ');
      const tipBody = [dualSummary, cacheSummary, pillMeta.tooltip || '点击展开详情 · 拖拽移动'].filter(Boolean).join('\n');
      setPetTip(els.quotaPill, popoverOpen ? '点击收起额度面板' : tipBody);
    }
    if (els.pillSyncHint) {
      const needsSync = Boolean(
        needsAccountCal ||
        driftSync?.syncRecommended ||
        (!isUsagePill && (pill.needsSync || activePool?.fiveHour?.needsSync || activePool?.weekly?.needsSync))
      );
      els.pillSyncHint.classList.toggle('hidden', !needsSync);
      if (needsSync) {
        const hrs = pill.hoursSinceAnchor ?? activePool?.fiveHour?.hoursSinceAnchor;
        const spent = driftSync?.costSinceLastSyncUsd ?? pill.costSinceAnchorUsd ?? activePool?.fiveHour?.costSinceAnchorUsd ?? 0;
        const maxDrop = driftSync?.maxEstimatedDropPct;
        let reason = '建议同步';
        if (needsAccountCal) {
          reason = '检测到账号切换，请确认档位并截屏 View Usage 对齐';
        } else if (Number.isFinite(Number(maxDrop)) && Number(maxDrop) >= 3) {
          reason = `自上次对齐预计变动 ~${Number(maxDrop).toFixed(1)}%`;
        } else if (pill.syncHintReason === 'spend') {
          reason = `自上次对齐已消耗 $${Number(spent).toFixed(1)}`;
        } else if (hrs != null) {
          reason = `距上次对齐已 ${hrs}h`;
        }
        setPetTip(els.pillSyncHint, needsAccountCal
          ? reason
          : `${reason} · 截屏或复制官方 View Usage 可自动对齐`);
      }
    }

    if (els.popoverWorkspaceLabel && els.popoverTodayLabel && els.popoverTpsLabel) {
      const wsName = state.live?.currentSessionTitle || state.pet?.conversationTitle || 'Antigravity';
      const today = state.today || {};
      const tps = Number(state.live?.tokPerSec ?? state.pet?.tokPerSec ?? 0);
      const todayHitTxt = today.cacheHitRate != null && Number.isFinite(Number(today.cacheHitRate))
        ? `${clamp(Number(today.cacheHitRate) * 100, 0, 100).toFixed(1)}%`
        : (Number(today.turns || 0) > 0 && Number.isFinite(Number(state.cacheHitRate))
            ? `${clamp(Number(state.cacheHitRate) * 100, 0, 100).toFixed(1)}%`
            : null);
      const todaySaved = Number(today.cacheSavedUsd || 0);
      const planRoi = state.planRoi || null;
      const roiShort =
        planRoi && planRoi.planMonthlyUsd > 0 && planRoi.thisMonthCostUsd > 0
          ? (planRoi.carpoolEnabled
              ? `本月单席 ${Number(planRoi.seatRoiMultiple || 0).toFixed(1)}x`
              : `本月 ${planRoi.planLabel} ${Number(planRoi.roiMultiple || 0).toFixed(1)}x`)
          : '';
      els.popoverWorkspaceLabel.textContent = wsName;
      setPetTip(els.popoverWorkspaceLabel, wsName);
      els.popoverTodayLabel.textContent = `${formatUsd(today.costUsd)} · ${formatTokensShort(today.totalTokens)}${todayHitTxt ? ` · 缓存 ${todayHitTxt}` : ''}`;
      setPetTip(
        els.popoverTodayLabel,
        [
          todayHitTxt
            ? `今日缓存命中率 ${todayHitTxt}${todaySaved > 0 ? ` · 已省 ${formatUsd(todaySaved)}` : ''}`
            : `今日累计消耗 ${formatTokensShort(today.totalTokens)}`,
          roiShort ? `${roiShort} 回本（本月累计 ${formatUsd(planRoi.thisMonthCostUsd)}）` : '',
        ].filter(Boolean).join('\n')
      );
      if (tps > 0 && (state.live?.isActive || ['thinking', 'working', 'tool', 'swarm', 'high_burn'].includes(state.pet?.mood))) {
        els.popoverTpsLabel.textContent = `${Math.round(tps)} tok/s`;
        els.popoverTpsLabel.classList.remove('is-idle');
      } else {
        els.popoverTpsLabel.textContent = tps > 0 ? `${Math.round(tps)} tok/s` : '待机';
        els.popoverTpsLabel.classList.add('is-idle');
      }
    }

    renderPools(pools);
    renderParallelRoots(state.parallelRoots);

    const pet = state.pet || {};
    const validMoods = new Set([
      'idle',
      'walk',
      'thinking',
      'working',
      'tool',
      'swarm',
      'waiting_user',
      'error_halted',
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
    let nextMood = validMoods.has(pet.mood) ? pet.mood : 'idle';
    if (nextMood === 'rest' && petSettings.restReminderEnabled === false) {
      nextMood = 'idle';
    }
    if (hasAlert && (nextMood === 'idle' || nextMood === 'rest' || nextMood === 'sleep')) {
      nextMood = 'high_burn';
    }
    const prevMood = liveMood;
    const prevBurst = livePetMeta.isToolBurst;
    liveMood = nextMood;
    livePetMeta = {
      mood: nextMood,
      activeSubagents: Math.max(0, Number(pet.activeSubagents) || 0),
      activeSubagentNodes: Array.isArray(pet.activeSubagentNodes) ? pet.activeSubagentNodes : [],
      tokPerSec: Math.max(0, Number(state.live?.tokPerSec ?? pet.tokPerSec) || 0),
      isToolBurst: Boolean(pet.isToolBurst),
    };

    applyEffectiveMood();
    syncCuriousPeekState();
    syncVisualOverlays();
    updateActionBadge();
    updateHoverHud();

    // F12: Smart Defer — 20-20-20 eye-care & 45m stretch & focus timer fire only at natural breath gaps (P2-9, P2-11)
    const isNowActive = Boolean(state.live?.isActive);
    if (pet.restDeferred) {
      restPendingDeferredAlert = true;
    }
    if (pet.eyeCareDeferred) {
      eyeCarePendingDeferredAlert = true;
    } else if (
      hasRenderedOnce &&
      pet.eyeCareDue &&
      !isNowActive &&
      petSettings.restReminderEnabled !== false &&
      Date.now() - lastEyeCareTipAt > 20 * 60_000
    ) {
      eyeCarePendingDeferredAlert = true;
    }
    if ((wasLiveAgentActive && !isNowActive) || (!isNowActive && (focusPendingDeferredAlert || restPendingDeferredAlert || eyeCarePendingDeferredAlert))) {
      flushPendingWellnessNudges();
    }
    wasLiveAgentActive = isNowActive;

    // F01: HITL background peek alert (P1-2: soft tool_approval only displays badge, never fires background alert)
    if (pet.hitl?.active && !pet.hitl.isSoft) {
      const hitlKey = `${pet.hitl.conversationId || ''}:${pet.hitl.reason || ''}`;
      if (hitlKey !== lastNotifiedHitlKey) {
        lastNotifiedHitlKey = hitlKey;
        if (hasRenderedOnce) {
          postBridge({ action: 'notifyBackgroundAlert', reason: 'hitl', allowChime: false });
          if (!popoverOpen && !edgePeekSide) {
            showSpeechBubble(`? 「${pet.hitl.title || 'Antigravity'}」${pet.hitl.label || '等你拍板'} ✦`, 4200);
          }
        }
      }
    } else {
      lastNotifiedHitlKey = '';
    }

    // F02: Long-task completion / error split (P2-2: seed eventId on cold first frame so reload never replays stale chimes!)
    if (!hasRenderedOnce) {
      if (pet.completion?.eventId) {
        lastNotifiedCompletionId = pet.completion.eventId;
      }
    } else if (pet.completion?.eventId && pet.completion.eventId !== lastNotifiedCompletionId) {
      lastNotifiedCompletionId = pet.completion.eventId;
      if (pet.completion.isLongTask || pet.completion.outcome === 'error_halted') {
        postBridge({
          action: 'notifyBackgroundAlert',
          reason: pet.completion.outcome || 'done_success',
          allowChime: true,
        });
      }
      if (pet.completion.outcome === 'error_halted' && !popoverOpen && !edgePeekSide) {
        showSpeechBubble(`⚠ 后台任务「${pet.completion.title || 'Antigravity'}」异常中断`, 4200);
        activeSkinCtrl?.impulse?.({ s: -0.08, yv: -45 });
      }
    }

    if (livePetMeta.isToolBurst && !prevBurst && !isDraggingNative && !edgePeekSide) {
      activeSkinCtrl?.burstParticles?.('stars', 4);
      activeSkinCtrl?.impulse?.({ s: 0.06, yv: -32 });
    }

    const now = Date.now();
    if (hasRenderedOnce && triggeredAnomalies.length > 0 && !popoverOpen && !edgePeekSide) {
      const anom = triggeredAnomalies[0];
      const key = `anom:${anom.poolId}:${anom.window}:${anom.cause}`;
      const lastAt = lastAlertBubbleAtByKey.get(key) || 0;
      if (now - lastAt >= 14 * 60_000) {
        lastAlertBubbleAtByKey.set(key, now);
        showSpeechBubble(anom.message, 5200, { force: true });
      }
    } else if (hasRenderedOnce && triggeredBonusResets.length > 0 && !popoverOpen && !edgePeekSide) {
      const br = triggeredBonusResets[0];
      const key = `bonus:${br.poolId}:${br.newResetAt || br.confirmedAt}`;
      const lastAt = lastAlertBubbleAtByKey.get(key) || 0;
      if (now - lastAt >= 29 * 60_000) {
        lastAlertBubbleAtByKey.set(key, now);
        showSpeechBubble(br.message, 4800, { force: true });
      }
    } else if (hasRenderedOnce && alertSummary.triggeredAlerts.length > 0 && !popoverOpen && !edgePeekSide) {
      for (const trig of alertSummary.triggeredAlerts) {
        const key = `${trig.poolId || 'pool'}:${trig.window || '5h'}`;
        const lastAt = lastAlertBubbleAtByKey.get(key) || 0;
        if (now - lastAt >= 29 * 60_000) {
          lastAlertBubbleAtByKey.set(key, now);
          const poolLabel = trig.poolName || (trig.poolId === 'claudeGpt' ? 'Claude / GPT' : 'Gemini');
          const remTxt = trig.remainingPct !== null ? `余 ~${Math.round(trig.remainingPct)}%` : '余量已过阈值';
          showSpeechBubble(`⚠ ${poolLabel} 额度偏紧（${remTxt}），注意控制消耗节奏 ✦`, 4200);
          break;
        }
      }
    }
    if (hasRenderedOnce && prevMood !== nextMood && nextMood !== 'idle') {
      if (nextMood === 'rest' && now - lastRestTipAt > 180000) {
        lastRestTipAt = now;
        const msg = pickPackPhrase('rest', REST_FALLBACK_PHRASES);
        if (msg) showSpeechBubble(msg, 4600);
      } else if (nextMood === 'high_burn' && now - lastBurnTipAt > 120000) {
        lastBurnTipAt = now;
        const msg = pickPackPhrase('high_burn', HIGH_BURN_FALLBACK_PHRASES);
        if (msg) showSpeechBubble(msg, 3800);
      } else if (nextMood === 'done') {
        const basePhrase = pickPackPhrase('done') || '✦ 任务顺利完成啦！';
        const rawCache = Number(state.summary?.cacheHitRate ?? state.cacheHitRate);
        const tps = Number(pet.tokPerSec) || 0;
        const statParts = [];
        if (Number.isFinite(rawCache) && rawCache > 0) {
          const pct = rawCache <= 1 ? rawCache * 100 : rawCache;
          statParts.push(`缓存 ${pct.toFixed(0)}%`);
        }
        if (tps > 0) {
          statParts.push(`${Math.round(tps)} tok/s`);
        }
        const doneMsg = statParts.length > 0 ? `${basePhrase}（${statParts.join(' · ')}）` : basePhrase;
        showSpeechBubble(doneMsg, 3600);
        if (!edgePeekSide) {
          activeSkinCtrl?.impulse?.({ s: 0.1, yv: -145 });
          activeSkinCtrl?.burstParticles?.('stars', 6);
        }
      } else if (nextMood !== 'rest' && nextMood !== 'high_burn') {
        const phrase = pickPackPhrase(nextMood);
        if (phrase) showSpeechBubble(phrase, 2900);
      }
    }
    hasRenderedOnce = true;
  }

  // --- Rich Interactions: Poke, Multi-Poke Dizzy, Head-Pat, and Banana-Star Candy Treat ---

  function triggerPoke(withBubble = true) {
    if (interactionOverride === 'dizzy' || interactionOverride === 'treat' || interactionOverride === 'top_pull') return;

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
    if (isDraggingNative || interactionOverride === 'dizzy' || interactionOverride === 'treat' || interactionOverride === 'top_pull') return;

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
      hysteresisPctCache.clear();
      renderState(data);
      if (calibrateOpen) syncCalibrateInputsFromState();
      const deduplicated = Boolean(data?.deduplicated);
      const statusMsg = deduplicated ? '刚刚已自动对齐，无需重复校准' : '已保存';
      els.calStatus.textContent = statusMsg;
      setTimeout(() => { if (els.calStatus.textContent === statusMsg) els.calStatus.textContent = ''; }, deduplicated ? 2600 : 1800);
      return { ok: true, data, deduplicated };
    } catch (err) {
      els.calStatus.classList.add('error');
      els.calStatus.textContent = err.message || '保存失败';
      return { ok: false, error: err };
    } finally {
      els.calSaveBtn.disabled = false;
      els.calResetBtn.disabled = false;
    }
  }

  function clearPeekHoverWakeTimer() {
    if (peekHoverWakeTimer) {
      clearTimeout(peekHoverWakeTimer);
      peekHoverWakeTimer = null;
    }
  }

  function resetIdlePeekTimer() {
    if (browserIdlePeekTimer) {
      clearTimeout(browserIdlePeekTimer);
      browserIdlePeekTimer = null;
    }
    if (isNative) return;
    if (petSettings.edgePeekEnabled === false || petSettings.roamEnabled || edgePeekSide || popoverOpen || isDraggingNative || window.__agyIsSuspended) {
      return;
    }
    const sec = clamp(Number(petSettings.edgePeekIdleSec) || 35, 5, 600);
    browserIdlePeekTimer = setTimeout(() => {
      browserIdlePeekTimer = null;
      if (petSettings.edgePeekEnabled !== false && !petSettings.roamEnabled && !edgePeekSide && !popoverOpen && !isDraggingNative && !localPointerInside) {
        enterEdgePeek('right');
      }
    }, sec * 1000);
  }

  let lastActivityBridgeMs = 0;
  function noteUserInteraction({ throttled = false } = {}) {
    const now = performance.now();
    if (throttled && now - lastActivityBridgeMs < 1000) return;
    lastActivityBridgeMs = now;
    resetIdlePeekTimer();
    postBridge({ action: 'petActivity' });
  }

  function applyEdgePeekVisualState(side, phase = 'peeking', explicitPrevSide = '') {
    clearPeekHoverWakeTimer();
    const validSide = (side === 'left' || side === 'right' || side === 'top' || side === 'bottom') ? side : null;

    if (validSide) {
      const wasPopoverOpen = popoverOpen;
      edgePeekSide = validSide;
      lastEdgePeekSide = validSide;
      peekEnteredAt = performance.now();
      clearTopPullTimers();
      clearInteractionOverride();
      hideSpeechBubble();
      if (wasPopoverOpen) {
        popoverOpen = false;
        els.quotaPopover.classList.add('hidden');
        els.quotaPill.classList.remove('open');
        if (calibrateOpen) setCalibrateOpen(false, false);
      }
      document.body.classList.add('is-edge-peeking');
      document.body.classList.toggle('is-browser-edge-peeking', !isNative);
      document.body.dataset.peekSide = validSide;
      els.petStage.classList.add('is-edge-peeking');
      els.petStage.dataset.peekSide = validSide;

      applyEffectiveMood();
      activeSkinCtrl?.impulse?.({ s: -0.08, sv: -0.45 });
      measureAndReportLayout(true);
      clearTimeout(peekLayoutFollowupTimer);
      peekLayoutFollowupTimer = setTimeout(() => {
        peekLayoutFollowupTimer = null;
        measureAndReportLayout(false);
      }, 60);
      return;
    }

    const prevSide = (typeof explicitPrevSide === 'string' && explicitPrevSide) || edgePeekSide || lastEdgePeekSide;
    edgePeekSide = null;
    lastEdgePeekSide = null;
    document.body.classList.remove(
      'is-edge-peeking',
      'is-browser-edge-peeking',
      'has-dedicated-bottom-peek',
      'has-dedicated-top-peek'
    );
    delete document.body.dataset.peekSide;
    els.petStage.classList.remove('is-edge-peeking', 'is-fallback-peek', 'is-curious-peek');
    delete els.petStage.dataset.peekSide;

    if (prevSide === 'top' && phase !== 'instant' && triggerTopPullSequence()) {
      // Dedicated top_pull shy/flustered hold + flip recovery handles visual state cleanly
    } else if (phase === 'popout' && prevSide) {
      activeSkinCtrl?.setFlip?.(false, false);
      clearInteractionOverride();
      interactionOverride = 'popout';
      const popPose = hasPackPose(getActivePack(), 'wave') ? 'wave' : 'happy';
      els.petStage.dataset.mood = popPose;
      activeSkinCtrl?.setState?.(popPose);
      activeSkinCtrl?.impulse?.({ s: 0.15, sv: 0.95, yv: -165 });
      activeSkinCtrl?.burstParticles?.('stars', 4);

      const wakeLine = pickPeekPhrase(prevSide);
      if (wakeLine) showSpeechBubble(wakeLine, 2600);

      interactionTimer = setTimeout(() => {
        if (interactionOverride === 'popout') {
          clearInteractionOverride();
          applyEffectiveMood();
        }
      }, 520);
    } else {
      activeSkinCtrl?.setFlip?.(false, false);
      applyEffectiveMood();
    }

    updateActionBadge();
    resetIdlePeekTimer();
    measureAndReportLayout(true);
    clearTimeout(peekLayoutFollowupTimer);
    peekLayoutFollowupTimer = setTimeout(() => {
      peekLayoutFollowupTimer = null;
      measureAndReportLayout(false);
    }, 60);
  }

  function enterEdgePeek(side = 'right') {
    const normSide = (side === 'left' || side === 'top' || side === 'bottom' || side === 'right') ? side : 'right';
    if (popoverOpen) {
      popoverOpen = false;
      els.quotaPopover.classList.add('hidden');
      els.quotaPill.classList.remove('open');
      if (calibrateOpen) setCalibrateOpen(false, false);
    }
    if (isNative) {
      postBridge({ action: 'enterEdgePeek', side: normSide });
    } else {
      applyEdgePeekVisualState(normSide, 'peeking');
    }
  }

  function exitEdgePeek(reason = 'wake') {
    clearPeekHoverWakeTimer();
    if (!edgePeekSide) return;
    if (isNative) {
      postBridge({ action: 'exitEdgePeek', reason });
    } else {
      applyEdgePeekVisualState(null, 'popout');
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
      if (!dragging && Math.hypot(e.screenX - startX, e.screenY - startY) >= 5) {
        dragging = true;
        document.body.classList.add('is-window-dragging');
        const prevPeekSide = edgePeekSide || '';
        if (edgePeekSide) applyEdgePeekVisualState(null, 'drag', prevPeekSide);
        try { targetEl.setPointerCapture(pointerId); } catch {}
        if (!isNative && options.isPet) window.__agyNativeDrag('start', prevPeekSide);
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
      document.body.classList.remove('is-window-dragging');
      try { if (targetEl.hasPointerCapture(e.pointerId)) targetEl.releasePointerCapture(e.pointerId); } catch {}
      if (wasDragging) {
        suppressNextClick = true;
        setTimeout(() => { suppressNextClick = false; }, 180);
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
      { label: popoverOpen ? '收起实时额度小窗' : '查看实时额度小窗', fn: () => setPopoverOpen(!popoverOpen) },
      { label: '投喂香蕉星糖', fn: () => triggerFeedTreat() },
      {
        label: edgePeekSide ? '从屏幕边探出' : '躲进屏幕边探头',
        fn: () => (edgePeekSide ? exitEdgePeek('menu') : enterEdgePeek('right')),
      },
      {
        label: isPrivacyBlurEnabled() ? '✓ 隐私打码模式' : '隐私打码模式',
        fn: () => {
          const nextBlur = !isPrivacyBlurEnabled();
          applyPetSettings({ privacyBlur: nextBlur }, false);
          apiFetch('/api/pet-settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ privacyBlur: nextBlur }),
          }).catch(() => {});
        },
      },
      { label: '星灵定制工坊', fn: () => openModal({ subview: 'studio' }) },
      ...(petCatalog.length
        ? petCatalog
        : [{ id: 'gemini-neko-tan', name: '双子猫娘 · 胖次狐Q版' }]
      ).map((p) => ({
        label: `切换：${p.name || p.id}`,
        fn: () => applyPetSettings({ activePetId: p.id }, false),
      })),
    ];
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = item.label;
      btn.onclick = () => { closeBrowserContextMenu(); item.fn(); };
      menu.appendChild(btn);
    }
    menu.style.left = `${Math.min(window.innerWidth - 184, Math.max(6, x))}px`;
    menu.style.top = `${Math.min(window.innerHeight - 235, Math.max(6, y))}px`;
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

  let suppressClickTimer = null;
  function armClickSuppression(durationMs = 200) {
    suppressNextClick = true;
    clearTimeout(suppressClickTimer);
    suppressClickTimer = setTimeout(() => {
      suppressNextClick = false;
    }, durationMs);
  }

  window.addEventListener('click', (e) => {
    if (suppressNextClick) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }
  }, true);

  // Fix M3 + Issue #2: Proportional landing squash-and-rebound spring while keeping #quotaPopover open on drag!
  window.__agyNativeDrag = (phase, secondArg = 0) => {
    if (phase === 'start') {
      const prevSideArg = typeof secondArg === 'string' && secondArg ? secondArg : '';
      const detachSide = prevSideArg || edgePeekSide || lastEdgePeekSide;
      isDraggingNative = true;
      clearNativeWalkWatchdog();
      nativeWalkZeroMoveTicks = 0;
      walkDir = 0;
      els.petStage.classList.remove('is-walking');
      suppressNextClick = true;
      clearTimeout(suppressClickTimer);
      clearTimeout(dblClickTimer);
      if (edgePeekSide) {
        applyEdgePeekVisualState(null, 'drag', detachSide);
      } else if (detachSide === 'top') {
        lastEdgePeekSide = null;
        triggerTopPullSequence();
      }
      document.body.classList.add('is-window-dragging');
      els.petStage.classList.add('is-dragging');
      updateHoverHud();

      const keepingTopPull = interactionOverride === 'top_pull' && performance.now() < topPullActiveUntil;
      if (!keepingTopPull) {
        clearInteractionOverride();
        hideSpeechBubble();
        applyEffectiveMood();
        activeSkinCtrl?.impulse?.({ s: 0.08, yv: -35 });
      }
    } else if (phase === 'end') {
      isDraggingNative = false;
      clearNativeWalkWatchdog();
      nativeWalkZeroMoveTicks = 0;
      walkDir = 0;
      els.petStage.classList.remove('is-walking');
      armClickSuppression(220);
      document.body.classList.remove('is-window-dragging');
      els.petStage.classList.remove('is-dragging');
      activeSkinCtrl?.setDragVelocity?.(0, 0);
      updateHoverHud();
      noteUserInteraction();

      if (edgePeekSide) return;
      if (interactionOverride === 'top_pull' && performance.now() < topPullActiveUntil) return;

      const speed = Math.max(0, Number(secondArg) || 280);
      const normImpact = popoverOpen ? 0.24 : clamp(speed / 1100, 0.28, 1.0);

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
      activeSkinCtrl?.burstParticles?.('dust', Math.round(3 + normImpact * 5));

      if (!popoverOpen && speed > 720) {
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

  window.__agySyncEdgeLayout = (stageShiftX = 0, visLeft = 4, visRight = 0) => {
    const nextStageShiftX = Number.isFinite(Number(stageShiftX)) ? Number(stageShiftX) : 0;
    const nextVisLeft = Number.isFinite(Number(visLeft)) ? Number(visLeft) : 4;
    const nextVisRight = Number.isFinite(Number(visRight)) ? Number(visRight) : 0;
    const changed =
      Math.abs(nextStageShiftX - currentStageShiftX) > 0.2 ||
      Math.abs(nextVisLeft - currentVisLeft) > 0.2 ||
      Math.abs(nextVisRight - currentVisRight) > 0.2;
    currentStageShiftX = nextStageShiftX;
    currentVisLeft = nextVisLeft;
    currentVisRight = nextVisRight;
    applyEdgeHorizontalClamping();
    if (changed) {
      measureAndReportLayout(false);
    }
  };

  window.__agySetEdgePeekState = (sideOrNull, phase = 'peeking', prevSide = '') => {
    applyEdgePeekVisualState(sideOrNull, phase, prevSide);
  };

  window.__agyEnterEdgePeek = (side = 'right') => {
    enterEdgePeek(side);
  };

  window.__agyExitEdgePeek = () => {
    exitEdgePeek('api');
  };

  window.__agyNativeFlip = (flipped) => {
    activeSkinCtrl?.setFlip?.(Boolean(flipped), false);
  };

  window.__agyNativeDragMove = (vx, vy) => {
    activeSkinCtrl?.setDragVelocity?.(vx, vy);
  };

  window.__agyNativeBounce = (bounceSpeed = 320) => {
    const norm = clamp((Number(bounceSpeed) || 320) / 1000, 0.22, 0.9);
    activeSkinCtrl?.impulse?.({ s: -0.12 - 0.12 * norm, sv: -0.9 * norm });
    activeSkinCtrl?.burstParticles?.('dust', 3);
  };

  // Velocity-coupled 2D displacement walk step (Zero Moonwalking & Zero Border Walk-in-Place!)
  window.__agyNativeStep = (dx, vx, dir, dy = 0) => {
    const numDx = Number(dx) || 0;
    const numDy = Number(dy) || 0;
    const numVx = Number(vx) || 0;
    const d = Number(dir) || 0;
    const moved = Math.hypot(numDx, numDy);
    const prevDir = walkDir;

    if (d === 0) {
      nativeWalkZeroMoveTicks = 0;
      walkDir = 0;
      els.petStage.classList.remove('is-walking');
      clearNativeWalkWatchdog();
      activeSkinCtrl?.stepWalk?.(0, 0, 0, 0);
      if (prevDir !== 0) {
        applyEffectiveMood();
      }
      return;
    }

    if (moved < 0.05) {
      nativeWalkZeroMoveTicks += 1;
      if (nativeWalkZeroMoveTicks >= 2) {
        walkDir = 0;
        els.petStage.classList.remove('is-walking');
        clearNativeWalkWatchdog();
        activeSkinCtrl?.stepWalk?.(0, 0, 0, 0);
        if (prevDir !== 0) {
          applyEffectiveMood();
        }
        return;
      }
      if (els.petStage.classList.contains('is-walking')) {
        armNativeWalkWatchdog();
      }
      activeSkinCtrl?.stepWalk?.(0, 0, d, 0);
      return;
    }

    nativeWalkZeroMoveTicks = 0;
    if (interactionOverride === 'roam_action') {
      clearInteractionOverride();
    }
    walkDir = d;
    els.petStage.classList.add('is-walking');
    armNativeWalkWatchdog();
    if (prevDir === 0) {
      applyEffectiveMood();
    }
    activeSkinCtrl?.stepWalk?.(numDx, numVx, d, numDy);
  };

  window.__agyNativeWalk = (dir) => {
    const d = Number(dir) || 0;
    nativeWalkZeroMoveTicks = 0;
    walkDir = d;
    els.petStage.classList.toggle('is-walking', d !== 0);
    if (d === 0) {
      clearNativeWalkWatchdog();
      activeSkinCtrl?.stepWalk?.(0, 0, 0, 0);
    } else {
      armNativeWalkWatchdog();
      activeSkinCtrl?.setFlip?.(d < 0, true);
    }
    applyEffectiveMood();
  };

  window.__agyNativeRoamAction = (action) => {
    const act = String(action || '').trim().toLowerCase();
    const durations = {
      hop: 700,
      look: 2000,
      yawn: 2300,
      sit: 2600,
      stretch: 1900,
      wave: 1500,
    };
    if (!durations[act]) return;
    if (isDraggingNative || edgePeekSide || popoverOpen || window.__agyIsSuspended) return;
    if (interactionOverride && interactionOverride !== 'roam_action') return;
    if (['thinking', 'working', 'tool', 'swarm', 'high_burn'].includes(liveMood)) return;

    if (act === 'hop') {
      clearTimeout(roamActionHopTimer);
      els.petStage.classList.remove('is-hop');
      void els.petStage.offsetWidth;
      els.petStage.classList.add('is-hop');
      activeSkinCtrl?.impulse?.({ s: 0.14, sv: 0.9, yv: -135 });
      roamActionHopTimer = setTimeout(() => {
        roamActionHopTimer = null;
        els.petStage.classList.remove('is-hop');
      }, 650);
    }

    if (walkDir !== 0 && act === 'hop') {
      return;
    }

    clearInteractionOverride();
    interactionOverride = 'roam_action';
    if (act === 'hop') els.petStage.classList.add('is-hop');
    els.petStage.dataset.mood = act;
    activeSkinCtrl?.setState?.(act);
    if (act !== 'hop') {
      activeSkinCtrl?.impulse?.({ s: -0.05, sv: -0.35 });
    }
    interactionTimer = setTimeout(() => {
      if (interactionOverride === 'roam_action') {
        clearInteractionOverride();
        applyEffectiveMood();
      }
    }, durations[act]);
  };

  window.__agyNativeCursor = (nx, ny, near) => {
    if (localPointerInside) return;
    activeSkinCtrl?.setGaze?.(nx, ny, Boolean(near));
  };

  window.__agyNativeStageHover = (inside) => {
    isStageHovered = Boolean(inside);
    if (!isStageHovered) {
      localPointerInside = false;
    }
    updateHoverHud();
  };

  window.__agySetPrivacyBlur = (enabled) => {
    petSettings.privacyBlur = Boolean(enabled);
    applyPrivacyBlurState(petSettings.privacyBlur);
  };

  window.__agySetGhostMode = (enabled) => {
    petSettings.ghostModeEnabled = Boolean(enabled);
    document.body.classList.toggle('is-ghost-mode', petSettings.ghostModeEnabled);
  };

  window.__agyNativeDropHover = (hovering) => {
    const on = Boolean(hovering);
    els.petStage.classList.toggle('is-drop-hover', on);
    if (on) {
      activeSkinCtrl?.impulse?.({ s: 0.08, yv: -28 });
    }
  };

  window.__agyOnDropIngested = (summary, _kind) => {
    els.petStage.classList.remove('is-drop-hover');
    activeSkinCtrl?.impulse?.({ s: 0.12, yv: -115 });
    activeSkinCtrl?.burstParticles?.('stars', 6);
    if (summary) {
      showSpeechBubble(`🍱 ${summary}`, 4600);
    }
  };

  window.__agyOnClipboardAlert = (kind, secretCount, estTokens) => {
    if (kind === 'secret' && Number(secretCount) > 0) {
      clipboardSecretAlert = {
        count: Number(secretCount),
        estTokens: Number(estTokens) || 0,
        expiresAt: Date.now() + 8000,
      };
      clearTimeout(clipboardSecretClearTimer);
      clipboardSecretClearTimer = setTimeout(() => {
        clipboardSecretAlert = null;
        updateActionBadge();
      }, 8100);
      updateActionBadge();
      activeSkinCtrl?.impulse?.({ s: 0.06, yv: -24 });
    } else if (kind === 'long_text' && Number(estTokens) >= 2000 && !popoverOpen && !edgePeekSide) {
      const kTok = (Number(estTokens) / 1000).toFixed(1);
      showSpeechBubble(`📋 剪贴板约 ~${kTok}K tokens，长文本建议用 flash 子代理消化`, 3200);
    }
  };

  window.__agyFeedTreat = () => {
    triggerFeedTreat();
  };

  window.__agySetSuspended = (suspended) => {
    const next = Boolean(suspended);
    document.body.classList.toggle('is-suspended', next);
    if (next) {
      clearFocusTickTimer();
      if (circadianBoundaryTimer) {
        clearTimeout(circadianBoundaryTimer);
        circadianBoundaryTimer = null;
      }
    } else {
      syncFocusTimerUi();
      syncVisualOverlays();
      scheduleNextCircadianBoundary();
    }
    if (window.__agyIsSuspended === next) return;
    window.__agyIsSuspended = next;
    document.body.classList.toggle('is-suspended', next);
    activeSkinCtrl?.setSuspended?.(next);
    window.dispatchEvent(new CustomEvent('agy:suspend-change', { detail: { suspended: next } }));
  };

  window.__agyPetSetPopover = (open) => setPopoverOpen(Boolean(open));
  window.__agyPetTogglePopover = () => setPopoverOpen(!popoverOpen);
  window.__agyPetCollapsePopover = () => {
    setPopoverOpen(false);
    hideSpeechBubble();
  };
  window.__gemipulseCollapsePopover = window.__agyPetCollapsePopover;

  window.__gemipulseFocusFeedback = async (payload) => {
    if (!payload || typeof payload !== 'object') return;
    const dismissMatchingCompletion = () => {
      const doneKey = String(payload.completionKey || '').trim();
      if (doneKey) {
        dismissCompletionKey(doneKey);
        updateActionBadge();
        return;
      }
      const activeComp = currentState?.pet?.completion;
      if (
        activeComp?.active &&
        activeComp.completionKey &&
        payload.conversationId &&
        activeComp.conversationId === payload.conversationId
      ) {
        dismissCompletionKey(activeComp.completionKey);
        updateActionBadge();
      }
    };

    if (payload.matched === true) {
      dismissMatchingCompletion();
      return;
    }
    if (payload.matched !== false) return;

    // Fallback: if Pure-AX navigation could not complete (e.g. missing Accessibility permission),
    // try the Sidecar Aux Pane focus bridge before surfacing any manual fallback hint.
    const convId = String(payload.conversationId || '').trim();
    if (convId && payload.reason !== 'not_running') {
      const sidecarDelivered = await requestSidecarFocusFallback({
        conversationId: convId,
        title: String(payload.title || '').trim(),
        workspaceName: String(payload.workspaceName || '').trim(),
      });
      if (sidecarDelivered) {
        dismissMatchingCompletion();
        return;
      }
    }

    const rawTitle = String(payload.title || payload.workspaceName || '').trim();
    const shortTitle = rawTitle.length > 14 ? `${rawTitle.slice(0, 13)}…` : rawTitle;
    let msg = '';
    if (payload.reason === 'no_ax_permission') {
      msg = shortTitle
        ? `请授权辅助功能，或点右侧栏 Plugins→GemiPulse 跳转「${shortTitle}」`
        : '请授权辅助功能，或点右侧栏 Plugins→GemiPulse 直达会话';
    } else if (payload.reason === 'not_running') {
      msg = '正在启动 Antigravity…';
    } else if (payload.reason === 'workspace_only') {
      msg = shortTitle
        ? `已唤起工作区 · 点右侧栏 Plugins→GemiPulse 自动跳转「${shortTitle}」`
        : '已唤起 Antigravity 工作区窗口';
    } else {
      msg = shortTitle
        ? `未自动切到「${shortTitle}」· 可点右侧栏 Plugins→GemiPulse 直达`
        : '未挂载 GemiPulse 侧栏 · 点右侧栏 Plugins→GemiPulse 即可直达会话';
    }
    if (popoverOpen) {
      setQuickPasteFeedback(msg, false);
    } else {
      showSpeechBubble(msg, 5500, { allowWhilePeeking: true, force: true });
    }
  };

  // --- Wire UI & Gesture Events ---

  if (els.pillAutoTightestBtn) {
    els.pillAutoTightestBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const nextVal = !Boolean(petSettings.pillAutoTightest);
      petSettings.pillAutoTightest = nextVal;
      els.pillAutoTightestBtn.classList.toggle('is-active', nextVal);
      els.pillAutoTightestBtn.setAttribute('aria-pressed', nextVal ? 'true' : 'false');
      apiFetch('/api/pet-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pillAutoTightest: nextVal }),
      }).catch(() => {});
      showSpeechBubble(nextVal ? '⚡ 胶囊已开启「自动最紧」模式' : '已切回跟随当前活跃池', 2400, { force: true });
      if (currentState) {
        currentState.pill = { ...(currentState.pill || {}), autoTightest: nextVal };
        renderState(currentState);
      }
    });
  }

  els.quotaPill.addEventListener('click', (e) => {
    if (suppressNextClick) { e.preventDefault(); e.stopPropagation(); return; }
    setPopoverOpen(!popoverOpen);
  });

  els.openInsightsBtn.addEventListener('click', () => openModal({ subview: 'insights' }));
  els.openStudioBtn.addEventListener('click', () => openModal({ subview: 'studio' }));
  if (els.popoverCloseBtn) {
    els.popoverCloseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setPopoverOpen(false);
    });
  }

  function setQuickPasteFeedback(msg, isError = false) {
    if (!els.quickPasteStatus) return;
    els.quickPasteStatus.classList.toggle('error', Boolean(isError));
    els.quickPasteStatus.textContent = msg || '';
    if (msg) {
      setTimeout(() => {
        if (els.quickPasteStatus.textContent === msg) {
          els.quickPasteStatus.textContent = '';
          els.quickPasteStatus.classList.remove('error');
        }
      }, 2600);
    }
  }

  function openInlinePasteDrawer(hintMsg = `请按 ${isMacPlatform ? '⌘V' : 'Ctrl+V'} 粘贴 View Usage 全文`, isError = false) {
    if (!calibrateOpen) setCalibrateOpen(true);
    if (els.calStatus) {
      els.calStatus.classList.toggle('error', Boolean(isError));
      els.calStatus.textContent = hintMsg;
    }
    requestAnimationFrame(() => {
      els.calPasteInput?.focus();
    });
  }

  async function calibrateFromRawText(rawText) {
    const clean = String(rawText || '').trim();
    if (!clean) return { ok: false, empty: true };
    const result = await submitCalibration({ rawText: clean });
    if (result.ok) {
      if (els.calPasteInput) els.calPasteInput.value = '';
      setQuickPasteFeedback(result.deduplicated ? '刚刚已自动对齐，无需重复校准' : '✓ 已校准');
      return { ok: true, deduplicated: Boolean(result.deduplicated) };
    }
    return { ok: false, error: result.error };
  }

  window.__agyOnAutoQuotaSynced = (message, isError = false) => {
    if (typeof message === 'string' && message.trim()) {
      setQuickPasteFeedback(message, Boolean(isError));
      if (!isError) {
        activeSkinCtrl?.burstParticles?.('stars', 5);
        activeSkinCtrl?.impulse?.({ s: 0.08, yv: -36 });
      }
      showSpeechBubble(message, isError ? 3200 : 4200, { allowWhileDragging: false });
    }
    if (!isError) {
      hysteresisPctCache.clear();
      apiFetch('/api/state')
        .then((res) => (res && res.ok ? res.json() : null))
        .then((nextState) => {
          if (nextState) renderState(nextState);
        })
        .catch(() => {});
    }
  };

  async function readClipboardTextSmart() {
    if (typeof window.__agyReadClipboard === 'function') {
      try {
        const nativeRes = await window.__agyReadClipboard();
        if (nativeRes && typeof nativeRes === 'object' && nativeRes.alreadyAutoSynced) {
          return { text: typeof nativeRes.text === 'string' ? nativeRes.text : '', alreadyAutoSynced: true };
        }
        if (typeof nativeRes === 'string' && nativeRes.trim()) {
          return { text: nativeRes, alreadyAutoSynced: false };
        }
      } catch {}
    }
    try {
      if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
        const webText = await navigator.clipboard.readText();
        if (typeof webText === 'string') return { text: webText, alreadyAutoSynced: false };
      }
    } catch {}
    return { text: '', alreadyAutoSynced: false };
  }

  function buildCalibrationPayloadFromForm() {
    const now = Date.now();
    const rawTier = els.calPlanTierSelect?.value;
    const planTier = (rawTier === 'pro' || rawTier === 'ultra5x' || rawTier === 'ultra') ? rawTier : 'ultra';
    const gem5Raw = els.calGem5hReset?.value?.trim() || '5h 0m';
    const gem7Raw = els.calGem7dReset?.value?.trim() || '7d 0h';
    const claude5Raw = els.calClaude5hReset?.value?.trim() || '5h 0m';
    const claude7Raw = els.calClaude7dReset?.value?.trim() || '7d 0h';

    const gem5Ms = parseResetDurationMs(gem5Raw, 5 * 3600000);
    const gem7Ms = parseResetDurationMs(gem7Raw, 7 * 86400000);
    const claude5Ms = parseResetDurationMs(claude5Raw, 5 * 3600000);
    const claude7Ms = parseResetDurationMs(claude7Raw, 7 * 86400000);

    const gem5ResetText = formatCleanResetText(gem5Raw, 5 * 3600000);
    const gem7ResetText = formatCleanResetText(gem7Raw, 7 * 86400000);
    const claude5ResetText = formatCleanResetText(claude5Raw, 5 * 3600000);
    const claude7ResetText = formatCleanResetText(claude7Raw, 7 * 86400000);

    if (els.calGem5hReset) els.calGem5hReset.value = gem5ResetText;
    if (els.calGem7dReset) els.calGem7dReset.value = gem7ResetText;
    if (els.calClaude5hReset) els.calClaude5hReset.value = claude5ResetText;
    if (els.calClaude7dReset) els.calClaude7dReset.value = claude7ResetText;

    const resolveSubmitResetAt = (el, cleanText, ms) => {
      const origAt = el?.dataset?.origResetAt || '';
      if (el && cleanText === (el.dataset.origResetText || '') && origAt && Date.parse(origAt) > now) {
        return origAt;
      }
      return new Date(now + ms).toISOString();
    };

    return {
      mode: 'calibrated',
      planTier,
      pools: {
        gemini: {
          fiveHourRemainingPct: clampPct(els.calGem5hPct?.value, 100),
          fiveHourResetAt: resolveSubmitResetAt(els.calGem5hReset, gem5ResetText, gem5Ms),
          fiveHourResetInMinutes: Math.max(1, Math.round(gem5Ms / 60000)),
          fiveHourResetInText: gem5ResetText,
          weeklyRemainingPct: clampPct(els.calGem7dPct?.value, 100),
          weeklyResetAt: resolveSubmitResetAt(els.calGem7dReset, gem7ResetText, gem7Ms),
          weeklyResetInMinutes: Math.max(1, Math.round(gem7Ms / 60000)),
          weeklyResetInText: gem7ResetText,
        },
        claudeGpt: {
          fiveHourRemainingPct: clampPct(els.calClaude5hPct?.value, 100),
          fiveHourResetAt: resolveSubmitResetAt(els.calClaude5hReset, claude5ResetText, claude5Ms),
          fiveHourResetInMinutes: Math.max(1, Math.round(claude5Ms / 60000)),
          fiveHourResetInText: claude5ResetText,
          weeklyRemainingPct: clampPct(els.calClaude7dPct?.value, 100),
          weeklyResetAt: resolveSubmitResetAt(els.calClaude7dReset, claude7ResetText, claude7Ms),
          weeklyResetInMinutes: Math.max(1, Math.round(claude7Ms / 60000)),
          weeklyResetInText: claude7ResetText,
        },
      },
    };
  }

  async function submitCalibrateForm() {
    return submitCalibration(buildCalibrationPayloadFromForm());
  }

  if (els.quickPasteCalBtn) {
    els.quickPasteCalBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      noteUserInteraction();
      const clipRes = await readClipboardTextSmart();

      if (clipRes.alreadyAutoSynced) {
        setQuickPasteFeedback('刚刚已自动对齐，无需重复校准');
        return;
      }

      const clipText = clipRes.text;
      if (!clipText || !clipText.trim()) {
        openInlinePasteDrawer('剪贴板为空或不可用，请在此粘贴 View Usage', false);
        return;
      }

      els.quickPasteCalBtn.disabled = true;
      if (els.switchAccountResetBtn) els.switchAccountResetBtn.disabled = true;
      setQuickPasteFeedback('校准中...');
      try {
        const res = await calibrateFromRawText(clipText);
        if (!res.ok) {
          if (tryApplyViewUsagePaste(clipText)) {
            if (!calibrateOpen) setCalibrateOpen(true);
            const formRes = await submitCalibrateForm();
            if (formRes.ok) {
              if (els.calPasteInput) els.calPasteInput.value = '';
              setQuickPasteFeedback(formRes.deduplicated ? '刚刚已自动对齐，无需重复校准' : '✓ 已识别校准');
            } else {
              setQuickPasteFeedback(formRes.error?.message || '校准保存失败', true);
            }
          } else {
            openInlinePasteDrawer('未识别 View Usage 文本，请手动粘贴或填写', true);
            setQuickPasteFeedback('需手动粘贴', true);
          }
        }
      } finally {
        els.quickPasteCalBtn.disabled = false;
        if (els.switchAccountResetBtn) els.switchAccountResetBtn.disabled = false;
      }
    });
  }

  if (els.switchAccountResetBtn) {
    els.switchAccountResetBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      noteUserInteraction();
      els.switchAccountResetBtn.disabled = true;
      if (els.quickPasteCalBtn) els.quickPasteCalBtn.disabled = true;
      setQuickPasteFeedback('重置中...');
      try {
        const rawTier = els.calPlanTierSelect?.value || currentState?.planTier || 'ultra';
        const planTier = (rawTier === 'pro' || rawTier === 'ultra5x' || rawTier === 'ultra') ? rawTier : 'ultra';
        const res = await submitCalibration({ switchAccount: true, planTier });
        if (res.ok) {
          setQuickPasteFeedback('✓ 已重置新账号 100%');
          measureAndReportLayout(true);
        } else {
          setQuickPasteFeedback(res.error?.message || '重置失败', true);
        }
      } finally {
        els.switchAccountResetBtn.disabled = false;
        if (els.quickPasteCalBtn) els.quickPasteCalBtn.disabled = false;
      }
    });
  }

  if (els.calPasteInput) {
    els.calPasteInput.addEventListener('paste', (e) => {
      const pasted = e.clipboardData?.getData('text/plain') || '';
      if (!pasted.trim()) return;
      e.preventDefault();
      e.stopPropagation();
      els.calPasteInput.value = pasted.trim();
      tryApplyViewUsagePaste(pasted);
      calibrateFromRawText(pasted);
    });
  }

  if (els.petTreatBtn) {
    els.petTreatBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    els.petTreatBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      noteUserInteraction();
      triggerFeedTreat();
    });
    els.petTreatBtn.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
  }

  els.calibrateToggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    noteUserInteraction();
    setCalibrateOpen(!calibrateOpen);
  });

  els.calibrateDrawer.addEventListener('paste', (e) => {
    const pasted = e.clipboardData?.getData('text/plain') || '';
    if (tryApplyViewUsagePaste(pasted)) {
      e.preventDefault();
      return;
    }
    const target = e.target;
    if (target && (
      target === els.calGem5hReset ||
      target === els.calGem7dReset ||
      target === els.calClaude5hReset ||
      target === els.calClaude7dReset
    )) {
      if (/resets?\s+in/i.test(pasted)) {
        e.preventDefault();
        const defMs = (target === els.calGem7dReset || target === els.calClaude7dReset) ? 7 * 86400000 : 5 * 3600000;
        target.value = formatCleanResetText(pasted, defMs);
      }
    }
  });

  if (els.calPlanTierSelect) {
    els.calPlanTierSelect.addEventListener('change', () => {
      const rawTier = els.calPlanTierSelect.value;
      const planTier = (rawTier === 'pro' || rawTier === 'ultra5x' || rawTier === 'ultra') ? rawTier : 'ultra';
      submitCalibration({ planTier });
    });
  }

  els.calibrateDrawer.addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await submitCalibrateForm();
    if (res.ok) {
      setQuickPasteFeedback(res.deduplicated ? '刚刚已自动对齐，无需重复校准' : '✓ 已校准');
    }
  });

  els.calResetBtn.addEventListener('click', () => {
    const rawTier = els.calPlanTierSelect?.value;
    const planTier = (rawTier === 'pro' || rawTier === 'ultra5x' || rawTier === 'ultra') ? rawTier : 'ultra';
    submitCalibration({ mode: 'usage', resetToDefault: true, planTier });
  });

  function schedulePeekHoverWakeIfArmed() {
    if (!edgePeekSide || peekHoverWakeTimer) return;
    if (performance.now() - peekEnteredAt < 850) return;
    peekHoverWakeTimer = setTimeout(() => {
      peekHoverWakeTimer = null;
      if (edgePeekSide && localPointerInside && !isDraggingNative) {
        exitEdgePeek('hover');
      }
    }, 200);
  }

  // Cursor Gaze Lean, Edge-Peek 200ms Hover Wake, Hover Mini-HUD & Head-Patting (`摸头杀`)
  els.petStage.addEventListener('pointerenter', () => {
    localPointerInside = true;
    isStageHovered = true;
    if (edgePeekSide) {
      schedulePeekHoverWakeIfArmed();
    } else {
      noteUserInteraction();
      updateHoverHud();
    }
  });

  els.petStage.addEventListener('pointermove', (e) => {
    if (isDraggingNative || popoverOpen) return;
    localPointerInside = true;

    if (edgePeekSide) {
      schedulePeekHoverWakeIfArmed();
      return;
    }

    noteUserInteraction({ throttled: true });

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
    isStageHovered = false;
    clearPeekHoverWakeTimer();
    lastPatX = null;
    lastPatDir = 0;
    activeSkinCtrl?.setGaze?.(0, 0, false);
    updateHoverHud();
    resetIdlePeekTimer();
  });

  // Click / Edge-Peek Pop-Out / Multi-Poke (>=5 clicks within 2.2s -> Dizzy!) / Double-Click Modal Disambiguation
  els.petStage.addEventListener('click', (e) => {
    if (suppressNextClick) return;
    if (e.target.closest('#petTreatBtn')) return;

    if (edgePeekSide) {
      exitEdgePeek('click');
      return;
    }

    noteUserInteraction();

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
      if (popoverOpen) setPopoverOpen(false);
      triggerDizzy();
      return;
    }

    if (petSettings.clickBehavior === 'openModal') {
      openModal({ subview: 'insights' });
      return;
    }

    // Close popover if open so it doesn't cover the pet's poke reaction bubble, then poke!
    if (popoverOpen) {
      setPopoverOpen(false);
    }
    triggerPoke(true);
  });

  els.petStage.addEventListener('dblclick', (e) => {
    if (e.target.closest('#petTreatBtn')) return;
    e.preventDefault();
    if (edgePeekSide) {
      exitEdgePeek('dblclick');
      return;
    }
    clearTimeout(dblClickTimer);
    dblClickTimer = setTimeout(() => {
      dblClickTimer = null;
      if (interactionOverride === 'dizzy') return;
      hideSpeechBubble();
      toggleModal({ subview: 'insights' });
    }, 180);
  });

  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!postBridge({ action: 'openContextMenu' })) {
      showBrowserContextMenu(e.clientX, e.clientY);
    }
  });

  document.addEventListener('pointerdown', (e) => {
    if (browserMenuEl && !browserMenuEl.contains(e.target)) closeBrowserContextMenu();
    if (
      popoverOpen &&
      !els.quotaPopover.contains(e.target) &&
      !els.quotaPill.contains(e.target) &&
      !els.petStage.contains(e.target)
    ) {
      setPopoverOpen(false);
    }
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
    applyEdgeHorizontalClamping();
    measureAndReportLayout(false);
  });

  if (!isNative) {
    const noDragControls = 'button:not(#quotaPill), input, select, textarea, a, label';
    setupPointerDrag(els.popoverHeader, { ignoreSelector: noDragControls });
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
  resetIdlePeekTimer();
  measureAndReportLayout(true);
})();
