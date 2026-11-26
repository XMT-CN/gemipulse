(() => {
  'use strict';

  const modalBridge = window.webkit?.messageHandlers?.modalBridge ?? null;
  const isSidecarHost =
    document.documentElement.dataset.host === 'sidecar' || Boolean(window.sidecar);
  const isEmbeddedFrame = (() => {
    try { return window.self !== window.top; } catch { return true; }
  })();
  const isStandaloneModalPopup =
    Boolean(modalBridge && typeof modalBridge.postMessage === 'function') && !isEmbeddedFrame;

  if (isStandaloneModalPopup) {
    document.documentElement.dataset.nativeModal = '1';
  } else {
    document.documentElement.classList.add('is-aux-pane');
  }

  const THEME_STORAGE_KEY = 'gemipulse.themeMode';
  const PRIVACY_STORAGE_KEY = 'gemipulse.privacyBlur';
  const SCALE_STORAGE_KEY = 'gemipulse.uiScale';

  const PLAN_TIER_USD_HINTS = {
    ultra: {
      gemini: { fiveHour: 200, weekly: 800 },
      claudeGpt: { fiveHour: 52, weekly: 105 },
    },
    pro: {
      gemini: { fiveHour: 40, weekly: 160 },
      claudeGpt: { fiveHour: 12, weekly: 25 },
    },
  };

  const ANOMALY_META = {
    slow_ttft: { label: '慢首字', cls: 'warn' },
    low_cache: { label: '低缓存', cls: 'warn' },
    high_cost: { label: '高消耗', cls: 'danger' },
    long_ctx: { label: '>200K', cls: 'info' },
    compressed: { label: '压缩', cls: 'purple' },
  };

  const RANK_COLORS = ['#3b82f6', '#10b981', '#8b5cf6', '#f59e0b', '#ec4899', '#14b8a6', '#6366f1'];

  function getTierPoolDefaults(planTier, poolId) {
    const tierKey = planTier === 'pro' ? 'pro' : 'ultra';
    const preset = PLAN_TIER_USD_HINTS[tierKey] || PLAN_TIER_USD_HINTS.ultra;
    return preset[poolId] || preset.gemini;
  }

  function apiFetch(url, opts) {
    if (window.sidecar && typeof window.sidecar.fetch === 'function') {
      return window.sidecar.fetch(url, opts);
    }
    return window.fetch(url, opts);
  }

  function postModalBridge(payload) {
    if (modalBridge && typeof modalBridge.postMessage === 'function') {
      modalBridge.postMessage(payload);
      return true;
    }
    return false;
  }

  function clamp(val, lo, hi, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, n));
  }

  function formatLocalYmd(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatTokens(val) {
    if (window.AgyCharts?.formatTokensCompact) return window.AgyCharts.formatTokensCompact(val);
    const num = Number(val || 0);
    if (!Number.isFinite(num) || num <= 0) return '0';
    if (num >= 1e9) return `${(num / 1e9).toFixed(2)}B`;
    if (num >= 1e6) return `${(num / 1e6).toFixed(1)}M`;
    if (num >= 1e3) return `${(num / 1e3).toFixed(1)}K`;
    return `${Math.round(num)}`;
  }

  function formatUsd(val) {
    if (window.AgyCharts?.formatUsd) return window.AgyCharts.formatUsd(val);
    const num = Number(val || 0);
    if (!Number.isFinite(num) || num <= 0) return '$0.00';
    return num < 0.01 ? `$${num.toFixed(3)}` : `$${num.toFixed(2)}`;
  }

  function formatDuration(sec) {
    if (window.AgyCharts?.formatDurationCompact) return window.AgyCharts.formatDurationCompact(sec);
    const s = Number(sec || 0);
    if (!Number.isFinite(s) || s <= 0) return '0s';
    if (s < 60) return `${s.toFixed(1)}s`;
    return `${Math.floor(s / 60)}m${Math.round(s % 60)}s`;
  }

  function formatBytesMB(bytes) {
    const mb = Number(bytes || 0) / (1024 * 1024);
    if (!Number.isFinite(mb) || mb <= 0) return '0 MB';
    if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
    if (mb >= 10) return `${mb.toFixed(1)} MB`;
    return `${mb.toFixed(2)} MB`;
  }

  function formatHHmm(ts) {
    if (!ts) return '--:--';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return String(ts).slice(11, 16) || '--:--';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function formatShortTime(ts) {
    if (!ts) return '--';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return String(ts).slice(5, 16);
    const now = new Date();
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (sameDay) return hm;
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hm}`;
  }

  function formatElapsedSince(startedAt) {
    const ms = typeof startedAt === 'number'
      ? startedAt
      : (/^\d{10,}$/.test(String(startedAt || '').trim()) ? Number(startedAt) : Date.parse(startedAt || ''));
    if (!Number.isFinite(ms) || ms <= 0) return '0s';
    const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    if (m < 60) return `${m}m${String(s).padStart(2, '0')}s`;
    const h = Math.floor(m / 60);
    return `${h}h${m % 60}m`;
  }

  function normPct(rate) {
    const n = Number(rate || 0);
    if (!Number.isFinite(n)) return 0;
    return n <= 1 ? n * 100 : n;
  }

  function formatPct1(pct) {
    const n = Number(pct || 0);
    if (!Number.isFinite(n)) return '0.0';
    return Math.max(0, Math.min(100, n)).toFixed(1);
  }

  function parseResetDurationInput(val) {
    if (typeof val === 'number') {
      return Number.isFinite(val) && val > 0 ? Math.round(val * 3600000) : null;
    }
    if (typeof val !== 'string') return null;
    const trimmed = val.trim();
    if (!trimmed) return null;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const hours = Number(trimmed);
      return Number.isFinite(hours) && hours > 0 ? Math.round(hours * 3600000) : null;
    }
    const colonMatch = trimmed.match(/^(\d+):(\d{1,2})$/);
    if (colonMatch) {
      const ms = Number(colonMatch[1]) * 3600000 + Number(colonMatch[2]) * 60000;
      return ms > 0 ? Math.round(ms) : null;
    }
    let totalMs = 0;
    let matched = false;
    const unitRe =
      /(\d+(?:\.\d+)?)\s*(days|day|d|hours|hour|hrs|hr|h|minutes|minute|mins|min|m|seconds|second|secs|sec|s|天|日|小时|时|分钟|分|秒)(?![a-zA-Z])/gi;
    let match;
    while ((match = unitRe.exec(trimmed)) !== null) {
      matched = true;
      const num = Number(match[1]);
      const unit = match[2].toLowerCase();
      if (unit === 'd' || unit === 'day' || unit === 'days' || unit === '天' || unit === '日') totalMs += num * 86400000;
      else if (unit === 'h' || unit === 'hr' || unit === 'hrs' || unit === 'hour' || unit === 'hours' || unit === '小时' || unit === '时') totalMs += num * 3600000;
      else if (unit === 's' || unit === 'sec' || unit === 'secs' || unit === 'second' || unit === 'seconds' || unit === '秒') totalMs += num * 1000;
      else totalMs += num * 60000;
    }
    return matched && totalMs > 0 ? Math.round(totalMs) : null;
  }

  function parseResetDurationMs(text, defaultMs) {
    const parsed = parseResetDurationInput(text);
    return parsed !== null && parsed > 0 ? parsed : defaultMs;
  }

  function getMonthDateBounds(monthStr) {
    const m = String(monthStr || '').match(/^(\d{4})-(\d{2})$/);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const lastDay = new Date(y, mo, 0).getDate();
    return {
      from: `${m[1]}-${m[2]}-01`,
      to: `${m[1]}-${m[2]}-${String(lastDay).padStart(2, '0')}`,
    };
  }

  // Shadow-DOM-safe editable target detector
  function isEditableKeyTarget(ev) {
    const path = typeof ev?.composedPath === 'function' ? ev.composedPath() : [ev?.target];
    for (const node of path) {
      if (!node || node.nodeType !== 1) continue;
      const tag = node.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (node.isContentEditable) return true;
      if (node.getAttribute && node.getAttribute('role') === 'textbox') return true;
    }
    return false;
  }

  // 1% anti-jitter display hysteresis map
  const hysteresisCache = new Map();
  function applyDisplayHysteresis(key, nextPct, deadband = 1) {
    const n = Number(nextPct);
    if (!Number.isFinite(n)) return null;
    const clamped = Math.max(0, Math.min(100, n));
    const prev = hysteresisCache.get(key);
    if (prev != null && Math.abs(clamped - prev) <= deadband && clamped > 0 && clamped < 100) {
      return prev;
    }
    hysteresisCache.set(key, clamped);
    return clamped;
  }

  // =========================================================
  // DOM REFERENCES
  // =========================================================
  const els = {
    modalShell: document.getElementById('modalShell'),
    modalHeader: document.getElementById('modalHeader'),
    backOverviewBtn: document.getElementById('backOverviewBtn'),
    modalTitle: document.getElementById('modalTitle'),
    liveStatusPill: document.getElementById('liveStatusPill'),
    liveStatusText: document.getElementById('liveStatusText'),
    privacyBlurBtn: document.getElementById('privacyBlurBtn'),
    copyReportBtn: document.getElementById('copyReportBtn'),
    copyReportIcon: document.getElementById('copyReportIcon'),
    exportMenuBtn: document.getElementById('exportMenuBtn'),
    exportDropdown: document.getElementById('exportDropdown'),
    refreshBtn: document.getElementById('refreshBtn'),
    closeBtn: document.getElementById('closeBtn'),
    mainTabNav: document.getElementById('mainTabNav'),
    stepsTabCount: document.getElementById('stepsTabCount'),

    // Tabs
    tabLive: document.getElementById('tabLive'),
    tabAnalytics: document.getElementById('tabAnalytics'),
    tabSteps: document.getElementById('tabSteps'),
    tabSettings: document.getElementById('tabSettings'),
    sessionView: document.getElementById('sessionView'),

    // Tab 1: Live
    sparkTps: document.getElementById('sparkTps'),
    sparkTtft: document.getElementById('sparkTtft'),
    sparkCost: document.getElementById('sparkCost'),
    sparkTokens: document.getElementById('sparkTokens'),
    kpiLiveTps: document.getElementById('kpiLiveTps'),
    kpiLiveTpsSub: document.getElementById('kpiLiveTpsSub'),
    kpiLiveTtft: document.getElementById('kpiLiveTtft'),
    kpiLiveTtftSub: document.getElementById('kpiLiveTtftSub'),
    kpiCacheSaved: document.getElementById('kpiCacheSaved'),
    kpiCacheRoiSub: document.getElementById('kpiCacheRoiSub'),
    kpiSessionCost: document.getElementById('kpiSessionCost'),
    kpiSessionCtxSub: document.getElementById('kpiSessionCtxSub'),
    liveContextCard: document.getElementById('liveContextCard'),
    liveCtxCompressedPill: document.getElementById('liveCtxCompressedPill'),
    liveCtxTokensText: document.getElementById('liveCtxTokensText'),
    liveCtxPctBadge: document.getElementById('liveCtxPctBadge'),
    liveContextBarHost: document.getElementById('liveContextBarHost'),
    jumpCalibrateBtn: document.getElementById('jumpCalibrateBtn'),
    quotaPoolsHost: document.getElementById('quotaPoolsHost'),
    liveTreeMeta: document.getElementById('liveTreeMeta'),
    liveAgentTreeHost: document.getElementById('liveAgentTreeHost'),

    // Tab 2: Analytics
    rangeBar: document.getElementById('rangeBar'),
    rangePills: Array.from(document.querySelectorAll('.range-pill')),
    customDateBox: document.getElementById('customDateBox'),
    customFromInput: document.getElementById('customFromInput'),
    customToInput: document.getElementById('customToInput'),
    poolFilterSeg: document.getElementById('poolFilterSeg'),
    clientSourceSeg: document.getElementById('clientSourceSeg'),
    analyticsActiveChips: document.getElementById('analyticsActiveChips'),
    aKpiTokens: document.getElementById('aKpiTokens'),
    aKpiCost: document.getElementById('aKpiCost'),
    aKpiRoi: document.getElementById('aKpiRoi'),
    aKpiRoiSub: document.getElementById('aKpiRoiSub'),
    aKpiCalls: document.getElementById('aKpiCalls'),
    aKpiSessions: document.getElementById('aKpiSessions'),
    aKpiTtft: document.getElementById('aKpiTtft'),
    adaptiveTrendTitle: document.getElementById('adaptiveTrendTitle'),
    adaptiveTrendSub: document.getElementById('adaptiveTrendSub'),
    trendMetricSeg: document.getElementById('trendMetricSeg'),
    adaptiveTrendChart: document.getElementById('adaptiveTrendChart'),
    monthlyActiveChip: document.getElementById('monthlyActiveChip'),
    monthlyMetricSeg: document.getElementById('monthlyMetricSeg'),
    monthlyStackedChart: document.getElementById('monthlyStackedChart'),
    rankDimSeg: document.getElementById('rankDimSeg'),
    rankMetricSeg: document.getElementById('rankMetricSeg'),
    rankingListHost: document.getElementById('rankingListHost'),

    // Tab 3: Steps & LOESS
    stepsSubNav: document.getElementById('stepsSubNav'),
    stepsListSubCount: document.getElementById('stepsListSubCount'),
    stepsListPane: document.getElementById('stepsListPane'),
    stepsLoessPane: document.getElementById('stepsLoessPane'),
    stepSearchInput: document.getElementById('stepSearchInput'),
    stepModelFilter: document.getElementById('stepModelFilter'),
    stepAnomalyChips: document.getElementById('stepAnomalyChips'),
    stepsTableBody: document.getElementById('stepsTableBody'),
    stepsEmptyState: document.getElementById('stepsEmptyState'),
    loessMetricSeg: document.getElementById('loessMetricSeg'),
    loessChartHost: document.getElementById('loessChartHost'),

    // Tab 4: Settings
    settingsSubNav: document.getElementById('settingsSubNav'),
    settingsStudioPane: document.getElementById('settingsStudioPane'),
    settingsCalPane: document.getElementById('settingsCalPane'),
    settingsAppearancePane: document.getElementById('settingsAppearancePane'),
    studioMount: document.getElementById('studioMount'),
    pasteUsageInput: document.getElementById('pasteUsageInput'),
    pasteClipboardBtn: document.getElementById('pasteClipboardBtn'),
    pasteClearBtn: document.getElementById('pasteClearBtn'),
    pasteApplyBtn: document.getElementById('pasteApplyBtn'),
    pasteCalStatus: document.getElementById('pasteCalStatus'),
    pastePreviewBox: document.getElementById('pastePreviewBox'),
    manualCalDetails: document.getElementById('manualCalDetails'),
    modalCalDrawer: document.getElementById('modalCalDrawer'),
    mCalTierHint: document.getElementById('mCalTierHint'),
    mCalStaleBadge: document.getElementById('mCalStaleBadge'),
    mCalPlanTierSeg: document.getElementById('mCalPlanTierSeg'),
    mCalPool: document.getElementById('mCalPool'),
    mCalMode: document.getElementById('mCalMode'),
    mCalCalibratedFields: document.getElementById('mCalCalibratedFields'),
    mCal5hPct: document.getElementById('mCal5hPct'),
    mCal5hReset: document.getElementById('mCal5hReset'),
    mCal5hBudgetUsd: document.getElementById('mCal5hBudgetUsd'),
    mCal7dPct: document.getElementById('mCal7dPct'),
    mCal7dReset: document.getElementById('mCal7dReset'),
    mCal7dBudgetUsd: document.getElementById('mCal7dBudgetUsd'),
    mCalCustomBudgetToggle: document.getElementById('mCalCustomBudgetToggle'),
    mCalCustomBudgetFields: document.getElementById('mCalCustomBudgetFields'),
    mCalStatus: document.getElementById('mCalStatus'),
    mCalResetBtn: document.getElementById('mCalResetBtn'),
    mCalSaveBtn: document.getElementById('mCalSaveBtn'),
    themeSwitcher: document.getElementById('themeSwitcher'),
    uiScaleLabel: document.getElementById('uiScaleLabel'),
    uiScaleSlider: document.getElementById('uiScaleSlider'),
    settingsPrivacyBlurToggle: document.getElementById('settingsPrivacyBlurToggle'),
    appearanceSaveStatus: document.getElementById('appearanceSaveStatus'),
    exportBackupBtn: document.getElementById('exportBackupBtn'),
    importBackupBtn: document.getElementById('importBackupBtn'),
    importBackupFile: document.getElementById('importBackupFile'),
    backupStatus: document.getElementById('backupStatus'),
    refreshBrainBtn: document.getElementById('refreshBrainBtn'),
    brainStatsHost: document.getElementById('brainStatsHost'),
    refreshDoctorBtn: document.getElementById('refreshDoctorBtn'),
    doctorHost: document.getElementById('doctorHost'),

    // Session Drill-down
    sessionDrillTitle: document.getElementById('sessionDrillTitle'),
    sessionDrillMeta: document.getElementById('sessionDrillMeta'),
    sKpiCtx: document.getElementById('sKpiCtx'),
    sKpiCtxSub: document.getElementById('sKpiCtxSub'),
    sKpiTokens: document.getElementById('sKpiTokens'),
    sKpiTokensSub: document.getElementById('sKpiTokensSub'),
    sKpiCache: document.getElementById('sKpiCache'),
    sKpiCacheSub: document.getElementById('sKpiCacheSub'),
    sKpiTiming: document.getElementById('sKpiTiming'),
    sKpiTimingSub: document.getElementById('sKpiTimingSub'),
    sessionCtxPct: document.getElementById('sessionCtxPct'),
    sessionContextBar: document.getElementById('sessionContextBar'),
    sessionTimelineChart: document.getElementById('sessionTimelineChart'),
  };

  if (!isStandaloneModalPopup && els.closeBtn) {
    els.closeBtn.classList.add('hidden');
  }

  // =========================================================
  // STATE
  // =========================================================
  const urlParams = new URLSearchParams(window.location.search);
  const uiState = {
    activeTab: ['live', 'analytics', 'steps', 'settings'].includes(urlParams.get('tab'))
      ? urlParams.get('tab')
      : (urlParams.get('subview') === 'studio' ? 'settings' : 'live'),
    sessionDrillId: urlParams.get('view') === 'session' ? (urlParams.get('session') || '') : '',
    range: urlParams.get('range') || 'today',
    from: urlParams.get('from') || '',
    to: urlParams.get('to') || '',
    day: urlParams.get('day') || '',
    activeMonth: '',
    pool: 'all',
    clientSource: 'all',
    trendMetric: 'tokens',
    monthlyMetric: 'tokens',
    rankDim: 'models',
    rankMetric: 'tokens',
    stepsSub: 'list',
    stepSearch: '',
    stepModel: urlParams.get('view') === 'model' ? (urlParams.get('model') || '') : '',
    stepAnomaly: '',
    expandedStepId: '',
    loessMetric: 'ttftVsContext',
    loessHiddenModels: new Set(),
    settingsSub: urlParams.get('subview') === 'studio' ? 'studio' : 'studio',
    privacyBlur: false,
    uiScale: 1.0,
  };

  if (urlParams.get('view') === 'model' && uiState.stepModel) {
    uiState.activeTab = 'steps';
  }

  let lastData = null;
  let lastSessionData = null;
  let lastBrainStats = null;
  let lastDoctorData = null;
  let selectedPlanTier = 'ultra';
  let customBudgetEdited = false;
  let activeFetchSeq = 0;
  let sseDebounce = null;
  let resetRefreshTimer = null;
  let pasteParseTimer = null;
  let scaleSaveTimer = null;
  let copyFeedbackTimer = null;
  let studioMounted = false;
  let brainLoadedOnce = false;
  let doctorLoadedOnce = false;

  // =========================================================
  // THEME, PRIVACY BLUR & UI SCALE CONTROLLERS
  // =========================================================
  let themeMode = 'system';
  try {
    const savedTheme = localStorage.getItem(THEME_STORAGE_KEY);
    if (savedTheme === 'light' || savedTheme === 'dark' || savedTheme === 'system') themeMode = savedTheme;
    uiState.privacyBlur = localStorage.getItem(PRIVACY_STORAGE_KEY) === '1';
    const savedScale = Number(localStorage.getItem(SCALE_STORAGE_KEY));
    if (Number.isFinite(savedScale) && savedScale >= 0.85 && savedScale <= 1.25) uiState.uiScale = savedScale;
  } catch {}

  let mcpHostTheme = null;
  const darkMediaQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function probeSidecarCssLuminance() {
    if (!isSidecarHost) return null;
    try {
      const rawBg = getComputedStyle(document.documentElement).getPropertyValue('--background').trim();
      if (!rawBg) return null;
      const probe = document.createElement('span');
      probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background)';
      document.documentElement.appendChild(probe);
      const computed = getComputedStyle(probe).color;
      probe.remove();
      const nums = (computed.match(/[\d.]+/g) || []).map(Number);
      if (nums.length < 3) return null;
      const scale = computed.startsWith('color(') ? 1 : 255;
      const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
      return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 0.5 ? 'dark' : 'light';
    } catch {
      return null;
    }
  }

  function resolveTheme(mode) {
    if (mode === 'light' || mode === 'dark') return mode;
    const sidecarTheme = probeSidecarCssLuminance();
    if (sidecarTheme) return sidecarTheme;
    if (mcpHostTheme === 'light' || mcpHostTheme === 'dark') return mcpHostTheme;
    return darkMediaQuery && !darkMediaQuery.matches ? 'light' : 'dark';
  }

  function updateThemeSwitcherUi(mode) {
    if (els.themeSwitcher) {
      for (const btn of els.themeSwitcher.querySelectorAll('.theme-switch-btn')) {
        btn.classList.toggle('active', btn.dataset.themeMode === mode);
      }
    }
    try {
      window.dispatchEvent(new CustomEvent('gemipulse:theme-changed', { detail: { mode } }));
    } catch {}
  }

  function applyTheme(mode, { persistLocal = true } = {}) {
    const valid = mode === 'light' || mode === 'dark' || mode === 'system' ? mode : 'system';
    themeMode = valid;
    if (persistLocal) {
      try { localStorage.setItem(THEME_STORAGE_KEY, valid); } catch {}
    }
    const resolved = resolveTheme(valid);
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    updateThemeSwitcherUi(valid);
  }

  async function persistPetSettingsPatch(patch, statusEl = null) {
    try {
      const res = await apiFetch('/api/pet-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out?.settings) {
        window.dispatchEvent(new CustomEvent('gemipulse:settings-synced', { detail: { settings: out.settings } }));
        if (statusEl) {
          statusEl.classList.remove('error');
          statusEl.textContent = '已保存';
          setTimeout(() => { if (statusEl.textContent === '已保存') statusEl.textContent = ''; }, 1500);
        }
      }
    } catch {}
  }

  async function setThemeMode(mode, { persist = true } = {}) {
    applyTheme(mode, { persistLocal: true });
    if (persist) {
      await persistPetSettingsPatch({ themeMode }, els.appearanceSaveStatus);
    }
  }

  function applyPrivacyBlur(enabled, { persist = false } = {}) {
    const on = Boolean(enabled);
    uiState.privacyBlur = on;
    document.documentElement.classList.toggle('privacy-blur-on', on);
    try { localStorage.setItem(PRIVACY_STORAGE_KEY, on ? '1' : '0'); } catch {}
    if (els.privacyBlurBtn) {
      els.privacyBlurBtn.classList.toggle('active', on);
      els.privacyBlurBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      els.privacyBlurBtn.title = on ? '关闭隐私打码模式' : '开启隐私打码模式（隐藏费用/路径/标题）';
    }
    if (els.settingsPrivacyBlurToggle) {
      els.settingsPrivacyBlurToggle.checked = on;
    }
    if (persist) {
      persistPetSettingsPatch({ privacyBlur: on }, els.appearanceSaveStatus);
    }
  }

  function applyUiScale(scaleVal, { persist = false } = {}) {
    const sc = Math.round(clamp(scaleVal, 0.85, 1.25, 1.0) * 100) / 100;
    uiState.uiScale = sc;
    document.documentElement.style.setProperty('--ui-scale', String(sc));
    try { localStorage.setItem(SCALE_STORAGE_KEY, String(sc)); } catch {}
    if (els.uiScaleSlider) els.uiScaleSlider.value = String(sc);
    if (els.uiScaleLabel) els.uiScaleLabel.textContent = `界面缩放: ${sc.toFixed(2)}×`;
    if (persist) {
      clearTimeout(scaleSaveTimer);
      scaleSaveTimer = setTimeout(() => {
        persistPetSettingsPatch({ uiScale: sc }, els.appearanceSaveStatus);
      }, 220);
    }
  }

  if (darkMediaQuery && typeof darkMediaQuery.addEventListener === 'function') {
    darkMediaQuery.addEventListener('change', () => {
      if (themeMode === 'system') applyTheme('system', { persistLocal: false });
    });
  }

  if (isSidecarHost && typeof MutationObserver === 'function') {
    new MutationObserver(() => {
      if (themeMode === 'system') applyTheme('system', { persistLocal: false });
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  }

  window.GemiPulseTheme = {
    getMode: () => themeMode,
    setMode: setThemeMode,
    syncFromSettings(mode) {
      if (mode === 'light' || mode === 'dark' || mode === 'system') applyTheme(mode, { persistLocal: true });
    },
    setHostTheme(hostTheme) {
      if (hostTheme === 'light' || hostTheme === 'dark') {
        mcpHostTheme = hostTheme;
        if (themeMode === 'system') applyTheme('system', { persistLocal: false });
      }
    },
  };

  applyTheme(themeMode, { persistLocal: false });
  applyPrivacyBlur(uiState.privacyBlur, { persist: false });
  applyUiScale(uiState.uiScale, { persist: false });

  // =========================================================
  // RESPONSIVE RESIZE OBSERVER (<260px ultra-narrow, <520px narrow)
  // =========================================================
  function updateResponsiveClasses(width) {
    if (!Number.isFinite(width) || width <= 0) return;
    const ultra = width < 260;
    const narrow = width < 520;
    const wide = width >= 760;
    for (const node of [document.documentElement, els.modalShell]) {
      if (!node) continue;
      node.classList.toggle('is-ultra-narrow', ultra);
      node.classList.toggle('is-narrow', narrow);
      node.classList.toggle('is-wide', wide);
    }
  }

  if (typeof ResizeObserver === 'function' && els.modalShell) {
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        updateResponsiveClasses(entry.contentRect.width);
      }
    });
    ro.observe(els.modalShell);
  }
  updateResponsiveClasses(window.innerWidth);
  window.addEventListener('resize', () => updateResponsiveClasses(els.modalShell?.clientWidth || window.innerWidth));

  // =========================================================
  // RESET-EDGE AUTO-REFRESH TIMER (+45s AFTER EARLIEST RESET)
  // =========================================================
  function scheduleResetRefresh(pools) {
    clearTimeout(resetRefreshTimer);
    resetRefreshTimer = null;
    if (!Array.isArray(pools) || !pools.length) return;
    const now = Date.now();
    let earliest = Infinity;
    for (const p of pools) {
      for (const w of [p?.fiveHour, p?.weekly]) {
        const ts = Date.parse(w?.resetAt || '');
        if (Number.isFinite(ts) && ts > now && ts < earliest) {
          earliest = ts;
        }
      }
    }
    if (!Number.isFinite(earliest)) return;
    const delay = Math.min(earliest - now + 45_000, 2_147_483_000);
    if (delay > 5000) {
      resetRefreshTimer = setTimeout(() => {
        loadAnalytics({ preserveScroll: true });
      }, delay);
    }
  }

  // =========================================================
  // SINGLE SHARED 1S ELAPSED TIMER FOR TAB 1 AGENT TREE
  // =========================================================
  setInterval(() => {
    if (document.hidden || uiState.activeTab !== 'live' || uiState.sessionDrillId) return;
    const nodes = els.liveAgentTreeHost?.querySelectorAll('[data-elapsed-start]');
    if (!nodes || !nodes.length) return;
    for (const node of nodes) {
      node.textContent = formatElapsedSince(node.dataset.elapsedStart);
    }
  }, 1000);

  // =========================================================
  // TAB & SUB-TAB NAVIGATION
  // =========================================================
  function renderTabVisibility() {
    const inSession = Boolean(uiState.sessionDrillId);
    els.backOverviewBtn?.classList.toggle('hidden', !inSession);
    els.mainTabNav?.classList.toggle('hidden', inSession);

    els.tabLive?.classList.toggle('hidden', inSession || uiState.activeTab !== 'live');
    els.tabAnalytics?.classList.toggle('hidden', inSession || uiState.activeTab !== 'analytics');
    els.tabSteps?.classList.toggle('hidden', inSession || uiState.activeTab !== 'steps');
    els.tabSettings?.classList.toggle('hidden', inSession || uiState.activeTab !== 'settings');
    els.sessionView?.classList.toggle('hidden', !inSession);

    if (els.mainTabNav) {
      for (const btn of els.mainTabNav.querySelectorAll('.main-tab-btn')) {
        const active = btn.dataset.tab === uiState.activeTab;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      }
    }

    if (!inSession && uiState.activeTab === 'settings') {
      renderSettingsSubVisibility();
    }
    if (!inSession && uiState.activeTab === 'steps') {
      renderStepsSubVisibility();
    }
  }

  function switchTab(tab) {
    if (!['live', 'analytics', 'steps', 'settings'].includes(tab)) return;
    uiState.sessionDrillId = '';
    uiState.activeTab = tab;
    window.AgyCharts?.hideGlobalTooltip?.();
    renderTabVisibility();
    if (lastData) renderAllViews(lastData);
    if (tab === 'settings') {
      if (uiState.settingsSub === 'studio') ensureStudioMounted();
      if (uiState.settingsSub === 'appearance') ensureDiagnosticsLoaded();
    }
  }

  function renderStepsSubVisibility() {
    const sub = uiState.stepsSub === 'loess' ? 'loess' : 'list';
    els.stepsListPane?.classList.toggle('hidden', sub !== 'list');
    els.stepsLoessPane?.classList.toggle('hidden', sub !== 'loess');
    if (els.stepsSubNav) {
      for (const btn of els.stepsSubNav.querySelectorAll('button')) {
        btn.classList.toggle('active', btn.dataset.sub === sub);
      }
    }
  }

  function switchStepsSub(sub) {
    uiState.stepsSub = sub === 'loess' ? 'loess' : 'list';
    window.AgyCharts?.hideGlobalTooltip?.();
    renderStepsSubVisibility();
    if (lastData) {
      if (uiState.stepsSub === 'loess') renderLoessView(lastData);
      else renderStepsTable(lastData);
    }
  }

  function renderSettingsSubVisibility() {
    const sub = ['studio', 'calibration', 'appearance'].includes(uiState.settingsSub) ? uiState.settingsSub : 'studio';
    els.settingsStudioPane?.classList.toggle('hidden', sub !== 'studio');
    els.settingsCalPane?.classList.toggle('hidden', sub !== 'calibration');
    els.settingsAppearancePane?.classList.toggle('hidden', sub !== 'appearance');
    if (els.settingsSubNav) {
      for (const btn of els.settingsSubNav.querySelectorAll('button')) {
        btn.classList.toggle('active', btn.dataset.sub === sub);
      }
    }
  }

  function ensureStudioMounted() {
    if (els.studioMount && window.AgyPetStudio?.mount) {
      window.AgyPetStudio.mount(els.studioMount);
      studioMounted = true;
    }
  }

  function ensureDiagnosticsLoaded() {
    if (!brainLoadedOnce) loadBrainStats(false);
    if (!doctorLoadedOnce) loadDoctorStats();
  }

  function switchSettingsSub(sub) {
    uiState.settingsSub = ['studio', 'calibration', 'appearance'].includes(sub) ? sub : 'studio';
    renderSettingsSubVisibility();
    if (uiState.settingsSub === 'studio') ensureStudioMounted();
    else if (uiState.settingsSub === 'calibration') syncManualCalFields(lastData);
    else if (uiState.settingsSub === 'appearance') ensureDiagnosticsLoaded();
  }

  // =========================================================
  // DATA LOADING & URL BUILDER
  // =========================================================
  function buildAnalyticsUrl() {
    const p = new URLSearchParams();
    if (uiState.sessionDrillId) {
      p.set('view', 'session');
      p.set('session', uiState.sessionDrillId);
    } else {
      p.set('view', 'overview');
    }
    p.set('range', uiState.range);
    if (uiState.range === 'custom') {
      if (uiState.from) p.set('from', uiState.from);
      if (uiState.to) p.set('to', uiState.to);
    }
    if (uiState.day) p.set('day', uiState.day);
    if (uiState.pool && uiState.pool !== 'all') p.set('pool', uiState.pool);
    if (uiState.clientSource && uiState.clientSource !== 'all') p.set('clientSource', uiState.clientSource);
    return `/api/analytics?${p.toString()}`;
  }

  async function syncSettingsFromServer() {
    try {
      const res = await apiFetch('/api/pet-settings', { cache: 'no-store' });
      if (!res || !res.ok) return;
      const data = await res.json().catch(() => null);
      const s = data?.settings;
      if (!s) return;
      if (s.themeMode) applyTheme(s.themeMode, { persistLocal: true });
      if (typeof s.privacyBlur === 'boolean') applyPrivacyBlur(s.privacyBlur, { persist: false });
      if (s.uiScale != null) applyUiScale(s.uiScale, { persist: false });
      window.dispatchEvent(new CustomEvent('gemipulse:settings-synced', { detail: { settings: s } }));
    } catch {}
  }

  async function loadAnalytics({ preserveScroll = false } = {}) {
    const seq = ++activeFetchSeq;
    const activePane = uiState.sessionDrillId
      ? els.sessionView
      : ({ live: els.tabLive, analytics: els.tabAnalytics, steps: els.tabSteps, settings: els.tabSettings }[uiState.activeTab]);
    const savedScroll = preserveScroll && activePane ? activePane.scrollTop : 0;

    try {
      const res = await apiFetch(buildAnalyticsUrl(), { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (seq !== activeFetchSeq) return;

      if (uiState.sessionDrillId) {
        lastSessionData = data;
        renderSessionDrillView(data);
      } else {
        lastData = data;
        renderAllViews(data);
        scheduleResetRefresh(getKnownPools(data));
      }

      if (preserveScroll && activePane) {
        activePane.scrollTop = savedScroll;
      }
    } catch (err) {
      if (seq !== activeFetchSeq) return;
      if (els.liveStatusText) els.liveStatusText.textContent = '离线';
    }
  }

  async function refreshNow() {
    els.refreshBtn?.classList.add('spinning');
    try {
      await apiFetch('/api/refresh', { method: 'POST' }).catch(() => null);
      await loadAnalytics({ preserveScroll: true });
      if (uiState.activeTab === 'settings' && uiState.settingsSub === 'appearance') {
        await Promise.all([loadBrainStats(true), loadDoctorStats()]);
      }
    } finally {
      setTimeout(() => els.refreshBtn?.classList.remove('spinning'), 320);
    }
  }

  function getKnownPools(data) {
    if (Array.isArray(data?.pools) && data.pools.length) return data.pools;
    if (data?.pool) return [data.pool];
    return [];
  }

  // =========================================================
  // RENDER TOP STATUS PILL (1% HYSTERESIS)
  // =========================================================
  function renderTopStatusPill(data) {
    const pools = getKnownPools(data);
    let minRem = null;
    for (const p of pools) {
      for (const w of [p?.fiveHour, p?.weekly]) {
        const rem = w?.remainingPct ?? w?.estimatedRemainingPct;
        if (rem != null && Number.isFinite(Number(rem))) {
          minRem = minRem == null ? Number(rem) : Math.min(minRem, Number(rem));
        }
      }
    }

    const isActive = Boolean(data?.live?.isActive);
    els.liveStatusPill?.classList.toggle('is-active', isActive);
    els.liveStatusPill?.classList.remove('is-warn', 'is-danger');

    if (minRem != null) {
      const stable = applyDisplayHysteresis('topPill', minRem, 1);
      const rounded = Math.round(stable ?? minRem);
      if (els.liveStatusText) els.liveStatusText.textContent = `~${rounded}%`;
      if (rounded < 15) els.liveStatusPill?.classList.add('is-danger');
      else if (rounded < 30) els.liveStatusPill?.classList.add('is-warn');
    } else {
      const kpiCost = Number(data?.kpi?.estimatedCostUsd || 0);
      if (els.liveStatusText) els.liveStatusText.textContent = isActive ? '运行中' : (kpiCost > 0 ? formatUsd(kpiCost) : '待机');
    }

    // Update steps tab count pill
    const stepsCount = Array.isArray(data?.stepDetails)
      ? data.stepDetails.length
      : Number(data?.kpi?.totalTurns || 0);
    if (els.stepsTabCount) els.stepsTabCount.textContent = `(${stepsCount})`;
    if (els.stepsListSubCount) els.stepsListSubCount.textContent = String(stepsCount);
  }

  // =========================================================
  // TAB 1: LIVE MONITORING RENDERER
  // =========================================================
  function renderLiveTab(data) {
    const live = data?.live || {};
    const kpi = data?.kpi || {};
    const roi = data?.cacheRoi || {};
    const ctx = live.context || {};
    const sparks = live.sparklines || {};

    // 1. 4-Tile Bento KPIs + 100x26 SVG Sparklines
    const tps = Number(live.tokPerSec || 0);
    const avgTps = Number(live.avgTokPerSec || kpi.avgDecodeTps || 0);
    els.kpiLiveTps.textContent = tps > 0 ? `${tps.toFixed(1)}` : (avgTps > 0 ? `${avgTps.toFixed(1)}` : '--');
    els.kpiLiveTpsSub.textContent = avgTps > 0 ? `均值 ${avgTps.toFixed(1)} tok/s` : 'tok/s · 暂无活跃流';

    const ttft = Number(live.lastTtftSec || 0);
    const avgTtft = Number(live.avgTtftSec || 0);
    els.kpiLiveTtft.textContent = ttft > 0 ? `${ttft.toFixed(2)}s` : (avgTtft > 0 ? `${avgTtft.toFixed(2)}s` : '--');
    els.kpiLiveTtftSub.textContent = avgTtft > 0 ? `均值 ${avgTtft.toFixed(2)}s` : '首字响应耗时';

    const savedUsd = Number(roi.dollarsSavedUsd ?? kpi.cacheSavedUsd ?? 0);
    const savingsPct = Number(roi.savingsPct ?? 0);
    const hitPct = Number(roi.cacheHitRatioPct ?? normPct(kpi.cacheHitRate));
    els.kpiCacheSaved.textContent = savedUsd > 0 ? `省 ${formatUsd(savedUsd)}` : '$0.00';
    els.kpiCacheRoiSub.textContent = `省费 ${formatPct1(savingsPct)}% · 命中 ${formatPct1(hitPct)}%`;

    const sessCost = Number(live.currentSessionCostUsd ?? kpi.estimatedCostUsd ?? 0);
    const ctxPct = clamp(ctx.pct ?? ((ctx.usedTokens && ctx.limitTokens) ? (ctx.usedTokens / ctx.limitTokens) * 100 : 0), 0, 100, 0);
    els.kpiSessionCost.textContent = formatUsd(sessCost);
    els.kpiSessionCtxSub.textContent = `上下文 ${ctxPct.toFixed(0)}% · ${Number(live.currentSessionTurns || 0)} 轮`;

    if (window.AgyCharts?.renderSparkline) {
      window.AgyCharts.renderSparkline(els.sparkTps, sparks.tokPerSec || [], { color: '#38bdf8' });
      window.AgyCharts.renderSparkline(els.sparkTtft, sparks.ttftSec || [], { color: '#f59e0b' });
      window.AgyCharts.renderSparkline(els.sparkCost, sparks.costUsd || [], { color: '#10b981' });
      window.AgyCharts.renderSparkline(els.sparkTokens, sparks.tokens || [], { color: '#8b5cf6' });
    }

    // 2. Context Window Bar (Fixed 5-Slot DOM updated in-place!)
    const usedTok = Number(ctx.usedTokens || 0);
    const limitTok = Number(ctx.limitTokens || 256000);
    const isCrit = ctxPct >= 95;
    const isWarn = !isCrit && ctxPct >= 80;
    els.liveContextCard?.classList.toggle('is-warn', isWarn);
    els.liveContextCard?.classList.toggle('is-crit', isCrit);

    if (els.liveCtxTokensText) {
      els.liveCtxTokensText.textContent = `${formatTokens(usedTok)} / ${formatTokens(limitTok)}`;
    }
    if (els.liveCtxPctBadge) {
      els.liveCtxPctBadge.textContent = `${ctxPct.toFixed(1)}%`;
      els.liveCtxPctBadge.className = `ctx-pct-badge tabular${isCrit ? ' crit' : isWarn ? ' warn' : ''}`;
    }
    if (els.liveCtxCompressedPill) {
      if (ctx.compressedAt) {
        els.liveCtxCompressedPill.textContent = `Compressed at ${formatHHmm(ctx.compressedAt)}`;
        els.liveCtxCompressedPill.classList.remove('hidden');
      } else {
        els.liveCtxCompressedPill.classList.add('hidden');
      }
    }
    window.AgyCharts?.updateContextBarInPlace?.(els.liveContextBarHost, ctx);

    // 3. 4-Pool Quota Card
    renderQuotaPools(data);

    // 4. Live Agent Hierarchy Tree
    renderLiveAgentTree(live.activeTree || []);
  }

  function renderQuotaPools(data) {
    const host = els.quotaPoolsHost;
    if (!host) return;
    host.textContent = '';

    const pools = getKnownPools(data);
    if (!pools.length) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.textContent = '暂无额度池数据';
      host.appendChild(empty);
      return;
    }

    for (const pool of pools) {
      const card = document.createElement('div');
      card.className = 'quota-pool-box';
      const isClaude = pool.id === 'claudeGpt' || pool.id === 'claude_gpt';

      const head = document.createElement('div');
      head.className = 'qpool-head';
      const titleWrap = document.createElement('div');
      titleWrap.className = 'qpool-title-wrap';
      const dot = document.createElement('span');
      dot.className = `banner-dot${isClaude ? ' claudeGpt' : ''}`;
      const name = document.createElement('span');
      name.className = 'qpool-name';
      name.textContent = pool.name || (isClaude ? 'Claude & GPT' : 'Gemini Models');
      titleWrap.append(dot, name);

      const isUsage = pool.sourceMode === 'usage' || (pool.fiveHour?.remainingPct == null && pool.weekly?.remainingPct == null);
      const badge = document.createElement('span');
      badge.className = `mode-badge mode-${isUsage ? 'usage' : 'calibrated'}`;
      badge.textContent = isUsage ? '本地实耗' : (pool.trustMeta?.isStale ? '估算 · 需校准' : '本地估算');
      head.append(titleWrap, badge);
      card.appendChild(head);

      const windows = [
        { key: '5h', label: '5H', win: pool.fiveHour || {} },
        { key: '7d', label: '7D', win: pool.weekly || {} },
      ];

      for (const item of windows) {
        const w = item.win;
        const rowWrap = document.createElement('div');
        rowWrap.className = 'qwin-block';

        const topRow = document.createElement('div');
        topRow.className = 'qwin-row';
        const lbl = document.createElement('span');
        lbl.className = 'qwin-lbl';
        lbl.textContent = item.label;

        const rawRem = w.remainingPct ?? w.estimatedRemainingPct;
        const hasPct = rawRem != null && Number.isFinite(Number(rawRem)) && !isUsage;

        if (hasPct) {
          const stableRem = applyDisplayHysteresis(`${pool.id}:${item.key}`, Number(rawRem), 1) ?? Number(rawRem);
          const track = document.createElement('div');
          track.className = 'qwin-track';
          const fill = document.createElement('div');
          fill.className = `qwin-fill${stableRem < 15 ? ' danger' : stableRem < 30 ? ' warn' : ''}`;
          fill.style.width = `${Math.max(0, Math.min(100, stableRem)).toFixed(1)}%`;
          track.appendChild(fill);

          const pctEl = document.createElement('span');
          pctEl.className = `qwin-pct tabular${stableRem < 15 ? ' text-danger' : stableRem < 30 ? ' text-warn' : ''}`;
          pctEl.textContent = `~${Math.round(stableRem)}%`;

          const resetEl = document.createElement('span');
          resetEl.className = 'qwin-reset tabular';
          resetEl.textContent = w.resetInText || '--';

          topRow.append(lbl, track, pctEl, resetEl);
        } else {
          const usageSpan = document.createElement('span');
          usageSpan.className = 'qwin-usage tabular gp-sensitive';
          usageSpan.textContent = `${formatTokens(w.usedTokens || 0)} · ${formatUsd(w.usedCostUsd || 0)} · ${Number(w.turns || 0)} 轮`;
          topRow.append(lbl, usageSpan);
        }

        rowWrap.appendChild(topRow);

        // Runway footer driven by window.runway.reliable
        const rw = w.runway;
        if (rw) {
          const foot = document.createElement('div');
          foot.className = `qwin-runway tabular${rw.reliable ? ' is-burning' : ''}`;
          if (rw.reliable && Number(rw.burnRatePpPerHour || 0) > 0) {
            const eta = rw.etaHours != null && Number.isFinite(Number(rw.etaHours))
              ? ` · ⏱️ ~${Number(rw.etaHours).toFixed(1)}h`
              : '';
            foot.textContent = `🔥 ${Number(rw.burnRatePpPerHour).toFixed(1)} pp/h${eta}`;
          } else {
            foot.textContent = 'Stable';
          }
          rowWrap.appendChild(foot);
        }

        card.appendChild(rowWrap);
      }

      host.appendChild(card);
    }
  }

  function renderLiveAgentTree(tree) {
    const host = els.liveAgentTreeHost;
    if (!host) return;
    host.textContent = '';

    const roots = Array.isArray(tree) ? tree : [];
    let activeTotal = 0;

    function countNodes(nodes) {
      for (const n of nodes) {
        if (n.isActive) activeTotal++;
        if (Array.isArray(n.children)) countNodes(n.children);
      }
    }
    countNodes(roots);

    if (els.liveTreeMeta) {
      els.liveTreeMeta.textContent = activeTotal > 0 ? `${activeTotal} 运行中` : `${roots.length} 最近会话`;
    }

    if (!roots.length) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.textContent = '当前暂无活跃或近期代理调用';
      host.appendChild(empty);
      return;
    }

    function buildBranch(node, depth) {
      const item = document.createElement('div');
      item.className = `tree-node${depth > 0 ? ' is-child' : ''}${node.isActive ? ' is-active' : ''}`;
      item.style.setProperty('--depth', String(Math.min(depth, 4)));

      const row = document.createElement('div');
      row.className = 'tree-row';

      const left = document.createElement('div');
      left.className = 'tree-left';
      const pulse = document.createElement('span');
      pulse.className = `tree-dot${node.isActive ? ' active' : ''}`;

      const title = document.createElement('span');
      title.className = 'tree-title gp-sensitive';
      const displayName = (node.isSubagent && node.agentName && node.agentName !== 'subagent')
        ? `${node.agentName} · ${node.title || ''}`
        : (node.title || node.conversationId || node.id || '未命名代理');
      title.textContent = displayName;
      title.title = displayName;

      if (node.isSubagent || depth > 0) {
        const tag = document.createElement('span');
        tag.className = 'tree-sub-tag';
        tag.textContent = node.agentName && node.agentName !== 'main' && node.agentName !== 'subagent' ? node.agentName.slice(0, 14) : '子代理';
        left.append(pulse, tag, title);
      } else {
        left.append(pulse, title);
      }

      const right = document.createElement('div');
      right.className = 'tree-right tabular';

      const mdlLabel = node.modelDisplay || node.model;
      if (mdlLabel) {
        const mdl = document.createElement('span');
        mdl.className = 'tree-model-badge';
        mdl.textContent = String(mdlLabel).replace(/^models\//, '').slice(0, 20);
        right.appendChild(mdl);
      }

      const stat = document.createElement('span');
      stat.className = 'tree-stat gp-sensitive';
      stat.textContent = `${formatTokens(node.tokens || node.totalTokens || 0)} · ${formatUsd(node.costUsd || 0)}`;
      right.appendChild(stat);

      const startVal = node.startedAtMs ?? node.startedAt ?? node.lastActiveMs ?? node.lastActiveAt;
      if (node.isActive && startVal) {
        const elap = document.createElement('span');
        elap.className = 'tree-elapsed tabular';
        elap.dataset.elapsedStart = String(startVal);
        elap.textContent = formatElapsedSince(startVal);
        right.appendChild(elap);
      }

      row.append(left, right);
      const navId = node.conversationId || node.id;
      if (navId) {
        row.classList.add('clickable');
        row.addEventListener('click', () => openSessionDrill(navId));
      }
      item.appendChild(row);

      if (Array.isArray(node.children) && node.children.length) {
        const kids = document.createElement('div');
        kids.className = 'tree-children';
        for (const child of node.children) {
          kids.appendChild(buildBranch(child, depth + 1));
        }
        item.appendChild(kids);
      }
      return item;
    }

    for (const root of roots.slice(0, 8)) {
      host.appendChild(buildBranch(root, 0));
    }
  }

  // =========================================================
  // TAB 2: ANALYTICS RENDERER
  // =========================================================
  function updateAnalyticsFilterControls(data) {
    for (const pill of els.rangePills) {
      pill.classList.toggle('active', pill.dataset.range === uiState.range);
    }
    els.customDateBox?.classList.toggle('hidden', uiState.range !== 'custom');
    if (uiState.from && els.customFromInput && els.customFromInput.value !== uiState.from) {
      els.customFromInput.value = uiState.from;
    }
    if (uiState.to && els.customToInput && els.customToInput.value !== uiState.to) {
      els.customToInput.value = uiState.to;
    }

    if (els.poolFilterSeg) {
      for (const b of els.poolFilterSeg.querySelectorAll('button')) {
        b.classList.toggle('active', b.dataset.pool === uiState.pool);
      }
    }

    // Hydrate client sources dynamically if backend supplies them
    if (els.clientSourceSeg) {
      const srcs = Array.isArray(data?.clientSources) ? data.clientSources : [];
      if (srcs.length) {
        const currentIds = new Set(['all', ...srcs.map((s) => s.id)]);
        const buttons = Array.from(els.clientSourceSeg.querySelectorAll('button'));
        const existingIds = new Set(buttons.map((b) => b.dataset.source));
        const same = currentIds.size === existingIds.size && [...currentIds].every((id) => existingIds.has(id));
        if (!same) {
          els.clientSourceSeg.textContent = '';
          const allBtn = document.createElement('button');
          allBtn.type = 'button';
          allBtn.className = 'mini-seg-btn';
          allBtn.dataset.source = 'all';
          allBtn.textContent = '全端';
          els.clientSourceSeg.appendChild(allBtn);
          for (const s of srcs) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'mini-seg-btn';
            btn.dataset.source = s.id;
            btn.textContent = s.label || s.id.toUpperCase();
            btn.title = `${s.label || s.id}: ${s.calls || 0} 次调用`;
            els.clientSourceSeg.appendChild(btn);
          }
          bindClientSourceButtons();
        }
      }
      for (const b of els.clientSourceSeg.querySelectorAll('button')) {
        b.classList.toggle('active', b.dataset.source === uiState.clientSource);
      }
    }

    // Dismissible active day / month chips
    if (els.monthlyActiveChip) {
      if (uiState.activeMonth) {
        els.monthlyActiveChip.textContent = `月份: ${uiState.activeMonth} ×`;
        els.monthlyActiveChip.classList.remove('hidden');
      } else {
        els.monthlyActiveChip.classList.add('hidden');
      }
    }

    if (els.analyticsActiveChips) {
      els.analyticsActiveChips.textContent = '';
      const chips = [];
      if (uiState.day) {
        chips.push({ label: `日期: ${uiState.day}`, onClear: () => { uiState.day = ''; loadAnalytics(); } });
      }
      if (uiState.activeMonth) {
        chips.push({
          label: `月份: ${uiState.activeMonth}`,
          onClear: () => {
            uiState.activeMonth = '';
            uiState.range = '30d';
            uiState.from = '';
            uiState.to = '';
            loadAnalytics();
          },
        });
      }
      els.analyticsActiveChips.classList.toggle('hidden', chips.length === 0);
      for (const c of chips) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'filter-chip';
        btn.textContent = `${c.label} ×`;
        btn.addEventListener('click', c.onClear);
        els.analyticsActiveChips.appendChild(btn);
      }
    }
  }

  function renderAnalyticsTab(data) {
    updateAnalyticsFilterControls(data);

    const kpi = data?.kpi || {};
    const roi = data?.cacheRoi || {};
    const live = data?.live || {};

    // 3-Big / 3-Small KPI Strip
    els.aKpiTokens.textContent = formatTokens(kpi.totalTokens || 0);
    els.aKpiCost.textContent = formatUsd(kpi.estimatedCostUsd || 0);
    const savedUsd = Number(roi.dollarsSavedUsd ?? kpi.cacheSavedUsd ?? 0);
    const savePct = Number(roi.savingsPct ?? 0);
    if (savedUsd > 0) {
      els.aKpiRoi.textContent = formatUsd(savedUsd);
      if (els.aKpiRoiSub) els.aKpiRoiSub.textContent = `省 ${formatPct1(savePct)}%`;
    } else {
      els.aKpiRoi.textContent = `${formatPct1(normPct(kpi.cacheHitRate))}%`;
      if (els.aKpiRoiSub) els.aKpiRoiSub.textContent = '缓存命中';
    }

    els.aKpiCalls.textContent = String(Number(kpi.totalTurns || 0));
    els.aKpiSessions.textContent = String(Number(kpi.sessionCount || 0));
    const avgTtft = Number(live.avgTtftSec ?? kpi.avgTtftSec ?? 0);
    els.aKpiTtft.textContent = avgTtft > 0 ? `${avgTtft.toFixed(2)}s` : '--';

    // Adaptive Trend / Heatmap
    const trend = data?.adaptiveTrend || buildFallbackTrend(data);
    const modeTitles = { hourly: '分时消耗趋势', daily: '每日消耗趋势', heatmap: '活跃热力日历' };
    if (els.adaptiveTrendTitle) els.adaptiveTrendTitle.textContent = modeTitles[trend.mode] || '趋势概览';
    if (els.adaptiveTrendSub) els.adaptiveTrendSub.textContent = trend.granularityLabel || '';
    window.AgyCharts?.renderAdaptiveTrend?.(els.adaptiveTrendChart, trend, {
      metric: uiState.trendMetric,
      activeDay: uiState.day,
      onSelectDay: (dayStr) => {
        uiState.day = uiState.day === dayStr ? '' : dayStr;
        loadAnalytics({ preserveScroll: true });
      },
    });

    // P1-A 12-Month Model-Stacked Bars
    window.AgyCharts?.renderMonthlyStackedBars?.(els.monthlyStackedChart, data?.monthlyModelSeries || [], {
      metric: uiState.monthlyMetric,
      activeMonth: uiState.activeMonth,
      onSelectMonth: (monthStr) => {
        if (uiState.activeMonth === monthStr) {
          uiState.activeMonth = '';
          uiState.range = '30d';
          uiState.from = '';
          uiState.to = '';
        } else {
          const bounds = getMonthDateBounds(monthStr);
          if (bounds) {
            uiState.activeMonth = monthStr;
            uiState.range = 'custom';
            uiState.day = '';
            uiState.from = bounds.from;
            uiState.to = bounds.to;
          }
        }
        loadAnalytics();
      },
    });

    // Unified 3-in-1 Ranking Card
    renderUnifiedRanking(data);
  }

  function buildFallbackTrend(data) {
    const ins = data?.insights || {};
    if (Array.isArray(ins.daily7d) && ins.daily7d.length) {
      return { mode: 'daily', granularityLabel: '日粒度', buckets: ins.daily7d };
    }
    if (Array.isArray(ins.heatmap8w) && ins.heatmap8w.length) {
      return { mode: 'heatmap', granularityLabel: '热力图', buckets: ins.heatmap8w };
    }
    return { mode: 'daily', granularityLabel: '', buckets: [] };
  }

  function renderUnifiedRanking(data) {
    const host = els.rankingListHost;
    if (!host) return;
    host.textContent = '';

    const dim = uiState.rankDim;
    const metric = uiState.rankMetric;
    let items = [];

    if (dim === 'models') {
      const models = Array.isArray(data?.models) ? data.models : [];
      items = models.map((m) => ({
        id: m.model,
        label: m.modelDisplay || m.model,
        sub: m.poolName || (m.poolId === 'claudeGpt' ? 'Claude+GPT' : 'Gemini'),
        tokens: Number(m.totalTokens || 0),
        cost: Number(m.estimatedCostUsd ?? m.costUsd ?? 0),
        calls: Number(m.totalTurns ?? m.calls ?? 0),
        sensitive: false,
        onClick: () => {
          uiState.stepModel = m.model || '';
          switchTab('steps');
          switchStepsSub('list');
        },
      }));
    } else if (dim === 'projects') {
      const projs = Array.isArray(data?.projectRankings) ? data.projectRankings : [];
      items = projs.map((p) => ({
        id: p.workspace,
        label: p.label || p.workspace || '未归类工作区',
        sub: `${Number(p.sessions || 0)} 会话 · 缓存 ${formatPct1(p.cacheHitPct || 0)}%`,
        tokens: Number(p.tokens || p.totalTokens || 0),
        cost: Number(p.costUsd || 0),
        calls: Number(p.calls || 0),
        sensitive: true,
        onClick: null,
      }));
    } else {
      const rawSess = Array.isArray(data?.sessions?.items)
        ? data.sessions.items
        : (Array.isArray(data?.sessions) ? data.sessions : (Array.isArray(data?.insights?.sessions) ? data.insights.sessions : []));
      items = rawSess.map((s) => ({
        id: s.conversationId || s.id,
        label: s.title || s.conversationId || '未命名会话',
        sub: [s.workspace, s.primaryModelDisplay || s.model].filter(Boolean).join(' · '),
        tokens: Number(s.totalTokens || s.tokens || 0),
        cost: Number(s.estimatedCostUsd ?? s.costUsd ?? 0),
        calls: Number(s.turns ?? s.calls ?? 0),
        sensitive: true,
        onClick: s.conversationId ? () => openSessionDrill(s.conversationId) : null,
      }));
    }

    const getVal = (it) => (metric === 'cost' ? it.cost : metric === 'calls' ? it.calls : it.tokens);
    items.sort((a, b) => getVal(b) - getVal(a));
    items = items.slice(0, 12);

    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.textContent = '当前筛选下暂无排行数据';
      host.appendChild(empty);
      return;
    }

    const maxVal = Math.max(1e-6, ...items.map(getVal));
    const totalVal = items.reduce((acc, it) => acc + getVal(it), 0);

    items.forEach((it, idx) => {
      const val = getVal(it);
      const fillPct = Math.max(3, Math.min(100, (val / maxVal) * 100));
      const sharePct = totalVal > 0 ? (val / totalVal) * 100 : 0;
      const color = RANK_COLORS[idx % RANK_COLORS.length];

      const row = document.createElement('button');
      row.type = 'button';
      row.className = `urank-row${it.onClick ? ' clickable' : ''}`;
      // Zero-dep CSS linear-gradient inline progress fill
      row.style.setProperty('--fill-pct', `${fillPct.toFixed(1)}%`);
      row.style.setProperty('--fill-color', color);

      const left = document.createElement('div');
      left.className = 'urank-left';
      const dot = document.createElement('i');
      dot.className = 'urank-dot';
      dot.style.background = color;
      const txtWrap = document.createElement('div');
      txtWrap.className = 'urank-txt';
      const nameEl = document.createElement('span');
      nameEl.className = `urank-name${it.sensitive ? ' gp-sensitive' : ''}`;
      nameEl.textContent = it.label;
      nameEl.title = it.label;
      txtWrap.appendChild(nameEl);
      if (it.sub) {
        const subEl = document.createElement('span');
        subEl.className = `urank-sub${it.sensitive ? ' gp-sensitive' : ''}`;
        subEl.textContent = it.sub;
        txtWrap.appendChild(subEl);
      }
      left.append(dot, txtWrap);

      const right = document.createElement('div');
      right.className = 'urank-right tabular';
      const mainVal = document.createElement('span');
      mainVal.className = `urank-val${metric !== 'calls' ? ' gp-sensitive' : ''}`;
      mainVal.textContent = metric === 'cost'
        ? formatUsd(it.cost)
        : metric === 'calls'
          ? `${it.calls} 轮`
          : formatTokens(it.tokens);
      const shareEl = document.createElement('span');
      shareEl.className = 'urank-share';
      shareEl.textContent = `${sharePct.toFixed(0)}%`;
      right.append(mainVal, shareEl);

      row.append(left, right);
      if (it.onClick) row.addEventListener('click', it.onClick);
      host.appendChild(row);
    });
  }

  // =========================================================
  // TAB 3: STEP DETAILS + DIAGNOSTIC DRAWER + LOESS
  // =========================================================
  function hydrateStepModelDropdown(steps) {
    if (!els.stepModelFilter) return;
    const prev = uiState.stepModel;
    const models = [...new Set(steps.map((s) => s.model).filter(Boolean))].sort();
    els.stepModelFilter.textContent = '';
    const allOpt = document.createElement('option');
    allOpt.value = '';
    allOpt.textContent = `全部模型 (${models.length})`;
    els.stepModelFilter.appendChild(allOpt);
    for (const m of models) {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      els.stepModelFilter.appendChild(opt);
    }
    if (prev && models.includes(prev)) els.stepModelFilter.value = prev;
    else if (!prev) els.stepModelFilter.value = '';
  }

  function renderStepsTable(data) {
    const tbody = els.stepsTableBody;
    if (!tbody) return;
    tbody.textContent = '';

    const rawSteps = Array.isArray(data?.stepDetails) ? data.stepDetails : [];
    hydrateStepModelDropdown(rawSteps);

    const q = uiState.stepSearch.trim().toLowerCase();
    const mdlFilter = uiState.stepModel;
    const anomFilter = uiState.stepAnomaly;

    const filtered = rawSteps.filter((s) => {
      if (mdlFilter && s.model !== mdlFilter) return false;
      if (anomFilter) {
        const list = Array.isArray(s.anomalies) ? s.anomalies : [];
        if (anomFilter === 'compressed') {
          if (!s.compressed && !list.includes('compressed')) return false;
        } else if (!list.includes(anomFilter)) {
          return false;
        }
      }
      if (q) {
        const hay = [
          s.model,
          s.convTitle,
          s.workspace,
          ...(Array.isArray(s.tools) ? s.tools : []),
        ].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (els.stepsListSubCount) els.stepsListSubCount.textContent = String(filtered.length);
    els.stepsEmptyState?.classList.toggle('hidden', filtered.length > 0);

    for (const step of filtered.slice(0, 150)) {
      const stepId = String(step.id || `${step.timestamp}-${step.model}`);
      const isExpanded = uiState.expandedStepId === stepId;

      const tr = document.createElement('tr');
      tr.className = `step-row${isExpanded ? ' is-expanded' : ''}`;

      // Time + anomaly badges
      const tdTime = document.createElement('td');
      tdTime.className = 'col-time tabular';
      const timeSpan = document.createElement('div');
      timeSpan.className = 'step-time-txt';
      timeSpan.textContent = formatShortTime(step.timestamp);
      tdTime.appendChild(timeSpan);

      const anoms = Array.isArray(step.anomalies) ? step.anomalies : [];
      if (anoms.length || step.compressed) {
        const badgeRow = document.createElement('div');
        badgeRow.className = 'step-badge-row';
        const set = new Set(anoms);
        if (step.compressed) set.add('compressed');
        for (const a of set) {
          const meta = ANOMALY_META[a] || { label: a, cls: 'info' };
          const b = document.createElement('span');
          b.className = `step-anom-badge ${meta.cls}`;
          b.textContent = meta.label;
          badgeRow.appendChild(b);
        }
        tdTime.appendChild(badgeRow);
      }

      // Model + title preview
      const tdModel = document.createElement('td');
      tdModel.className = 'col-model';
      const mName = document.createElement('div');
      mName.className = 'step-model-name';
      mName.textContent = String(step.modelDisplay || step.model || '--').replace(/^models\//, '');
      mName.title = step.modelDisplay || step.model || '';
      tdModel.appendChild(mName);
      if (step.convTitle) {
        const cTitle = document.createElement('div');
        cTitle.className = 'step-conv-sub gp-sensitive';
        cTitle.textContent = step.convTitle;
        cTitle.title = step.convTitle;
        tdModel.appendChild(cTitle);
      }

      // Tokens
      const tdTok = document.createElement('td');
      tdTok.className = 'col-num tabular gp-sensitive';
      tdTok.textContent = formatTokens(step.totalTokens || 0);

      // TTFT / TPS
      const tdPerf = document.createElement('td');
      tdPerf.className = 'col-num tabular';
      const ttftVal = Number(step.ttftSec || 0);
      const tpsVal = Number(step.decodeTps || 0);
      const p1 = document.createElement('div');
      p1.className = ttftVal >= 18 ? 'text-warn' : '';
      p1.textContent = ttftVal > 0 ? `${ttftVal.toFixed(1)}s` : '--';
      const p2 = document.createElement('div');
      p2.className = 'step-sub-dim';
      p2.textContent = tpsVal > 0 ? `${tpsVal.toFixed(0)} t/s` : '';
      tdPerf.append(p1, p2);

      // Cost
      const tdCost = document.createElement('td');
      tdCost.className = 'col-num tabular gp-sensitive';
      tdCost.textContent = formatUsd(step.costUsd || 0);

      tr.append(tdTime, tdModel, tdTok, tdPerf, tdCost);
      tr.addEventListener('click', () => {
        uiState.expandedStepId = uiState.expandedStepId === stepId ? '' : stepId;
        renderStepsTable(data);
      });
      tbody.appendChild(tr);

      // Inline Step Diagnostic Drawer
      if (isExpanded) {
        const drawerTr = document.createElement('tr');
        drawerTr.className = 'step-drawer-row';
        const drawerTd = document.createElement('td');
        drawerTd.colSpan = 5;
        drawerTd.appendChild(buildStepDiagnosticDrawer(step));
        drawerTr.appendChild(drawerTd);
        tbody.appendChild(drawerTr);
      }
    }
  }

  function buildStepDiagnosticDrawer(step) {
    const box = document.createElement('div');
    box.className = 'step-drawer';

    // 1. Horizontal Time Waterfall (TTFT / Stream / Tool)
    const ttft = Math.max(0, Number(step.ttftSec || 0));
    const stream = Math.max(0, Number(step.streamingSec || 0));
    const tool = Math.max(0, Number(step.toolTimeSec || 0));
    const timeSum = Math.max(0.001, ttft + stream + tool);

    const wfSec = document.createElement('div');
    wfSec.className = 'drawer-sec';
    const wfHead = document.createElement('div');
    wfHead.className = 'drawer-sec-head';
    wfHead.innerHTML = '<span>耗时瀑布 (TTFT / Stream / Tool)</span>';
    const wfTotal = document.createElement('span');
    wfTotal.className = 'tabular';
    wfTotal.textContent = formatDuration(step.activeTimeSec || (ttft + stream + tool));
    wfHead.appendChild(wfTotal);

    const wfBar = document.createElement('div');
    wfBar.className = 'waterfall-bar';
    const wfParts = [
      { key: 'ttft', label: 'TTFT', val: ttft, color: '#f59e0b' },
      { key: 'stream', label: 'Stream', val: stream, color: '#3b82f6' },
      { key: 'tool', label: 'Tool', val: tool, color: '#10b981' },
    ];
    for (const p of wfParts) {
      if (p.val <= 0) continue;
      const seg = document.createElement('div');
      seg.className = 'wf-seg';
      seg.style.width = `${Math.max(4, (p.val / timeSum) * 100).toFixed(1)}%`;
      seg.style.background = p.color;
      seg.title = `${p.label}: ${formatDuration(p.val)}`;
      wfBar.appendChild(seg);
    }

    const wfLegend = document.createElement('div');
    wfLegend.className = 'drawer-kv-row tabular';
    for (const p of wfParts) {
      const span = document.createElement('span');
      span.className = 'drawer-kv';
      const dot = document.createElement('i');
      dot.style.background = p.color;
      span.append(dot, document.createTextNode(`${p.label} ${formatDuration(p.val)}`));
      wfLegend.appendChild(span);
    }
    wfSec.append(wfHead, wfBar, wfLegend);
    box.appendChild(wfSec);

    // 2. 4-Way Token Breakdown (Input / CacheRead / Thinking / TextOut)
    const inp = Math.max(0, Number(step.inputTokens || 0));
    const cache = Math.max(0, Number(step.cacheReadTokens || 0));
    const think = Math.max(0, Number(step.thinkingTokens || 0));
    const textOut = Math.max(0, Number(step.textOutputTokens ?? Math.max(0, Number(step.outputTokens || 0) - think)));
    const tokSum = Math.max(1, inp + cache + think + textOut);

    const tokSec = document.createElement('div');
    tokSec.className = 'drawer-sec';
    const tokHead = document.createElement('div');
    tokHead.className = 'drawer-sec-head';
    const tokTitle = document.createElement('span');
    tokTitle.textContent = '4 向 Token 拆分';
    const cacheBadge = document.createElement('span');
    cacheBadge.className = 'tabular';
    cacheBadge.textContent = `缓存命中 ${formatPct1(step.cacheHitPct || 0)}%`;
    tokHead.append(tokTitle, cacheBadge);

    const tokBar = document.createElement('div');
    tokBar.className = 'waterfall-bar';
    const tokParts = [
      { label: 'Input', val: inp, color: '#3b82f6' },
      { label: 'CacheRead', val: cache, color: '#14b8a6' },
      { label: 'Thinking', val: think, color: '#a855f7' },
      { label: 'TextOut', val: textOut, color: '#ec4899' },
    ];
    for (const p of tokParts) {
      if (p.val <= 0) continue;
      const seg = document.createElement('div');
      seg.className = 'wf-seg';
      seg.style.width = `${Math.max(2, (p.val / tokSum) * 100).toFixed(1)}%`;
      seg.style.background = p.color;
      tokBar.appendChild(seg);
    }

    const tokLegend = document.createElement('div');
    tokLegend.className = 'drawer-kv-row tabular';
    for (const p of tokParts) {
      const span = document.createElement('span');
      span.className = 'drawer-kv';
      const dot = document.createElement('i');
      dot.style.background = p.color;
      const valSpan = document.createElement('span');
      valSpan.className = 'gp-sensitive';
      valSpan.textContent = formatTokens(p.val);
      span.append(dot, document.createTextNode(`${p.label} `), valSpan);
      tokLegend.appendChild(span);
    }
    tokSec.append(tokHead, tokBar, tokLegend);
    box.appendChild(tokSec);

    // 3. Context % & Tools
    const metaRow = document.createElement('div');
    metaRow.className = 'drawer-meta-row';
    const used = Number(step.usedTokens || 0);
    const lim = Math.max(1, Number(step.limitTokens || 256000));
    const ctxPct = Math.min(100, (used / lim) * 100);
    const ctxSpan = document.createElement('span');
    ctxSpan.className = 'drawer-ctx-pill tabular';
    ctxSpan.textContent = `上下文 ${ctxPct.toFixed(1)}% (${formatTokens(used)} / ${formatTokens(lim)})`;
    metaRow.appendChild(ctxSpan);

    if (step.clientSource) {
      const srcPill = document.createElement('span');
      srcPill.className = 'drawer-tool-tag';
      srcPill.textContent = String(step.clientSource).toUpperCase();
      metaRow.appendChild(srcPill);
    }

    const tools = Array.isArray(step.tools) ? step.tools : [];
    for (const t of tools.slice(0, 8)) {
      const tag = document.createElement('span');
      tag.className = 'drawer-tool-tag';
      tag.textContent = t;
      metaRow.appendChild(tag);
    }
    box.appendChild(metaRow);
    return box;
  }

  function renderLoessView(data) {
    const loess = data?.loess?.metrics || {};
    const block = loess[uiState.loessMetric] || null;
    window.AgyCharts?.renderLoessChart?.(els.loessChartHost, block, {
      metricKey: uiState.loessMetric,
      hiddenModels: uiState.loessHiddenModels,
      onToggleModel: (modelKey) => {
        if (uiState.loessHiddenModels.has(modelKey)) uiState.loessHiddenModels.delete(modelKey);
        else uiState.loessHiddenModels.add(modelKey);
        renderLoessView(data);
      },
    });
  }

  // =========================================================
  // TAB 4: 1-PASTE VIEW USAGE + MANUAL CALIBRATION + DIAGNOSTICS
  // =========================================================
  async function runPasteParsePreview(rawText) {
    const text = String(rawText || '').trim();
    if (!text) {
      els.pastePreviewBox?.classList.add('hidden');
      if (els.pasteApplyBtn) els.pasteApplyBtn.disabled = true;
      if (els.pasteCalStatus) els.pasteCalStatus.textContent = '';
      return;
    }
    try {
      const res = await apiFetch('/api/quota/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawText: text }),
      });
      const out = await res.json().catch(() => ({}));
      renderPasteParsePreview(out);
    } catch {
      if (els.pasteCalStatus) {
        els.pasteCalStatus.classList.add('error');
        els.pasteCalStatus.textContent = '解析接口暂不可用';
      }
    }
  }

  function renderPasteParsePreview(parsed) {
    const box = els.pastePreviewBox;
    if (!box) return;
    box.textContent = '';
    const pools = parsed?.pools || {};
    const rows = [];
    const poolEntries = [
      ['Gemini Models', pools.gemini],
      ['Claude & GPT', pools.claude_gpt || pools.claudeGpt],
    ];
    for (const [poolName, pObj] of poolEntries) {
      if (!pObj) continue;
      if (pObj.fiveHour) rows.push({ pool: poolName, win: '5H', ...pObj.fiveHour });
      if (pObj.weekly) rows.push({ pool: poolName, win: '7D', ...pObj.weekly });
    }

    if (!rows.length) {
      box.classList.remove('hidden');
      const warn = document.createElement('div');
      warn.className = 'paste-warn';
      warn.textContent = (parsed?.warnings?.[0]) || '未识别到有效的额度百分比，请粘贴完整 View Usage 文本';
      box.appendChild(warn);
      if (els.pasteApplyBtn) els.pasteApplyBtn.disabled = true;
      return;
    }

    const tbl = document.createElement('table');
    tbl.className = 'paste-preview-table tabular';
    tbl.innerHTML = '<thead><tr><th>额度池</th><th>窗口</th><th>剩余 %</th><th>重置倒计时</th></tr></thead>';
    const tb = document.createElement('tbody');
    for (const r of rows) {
      const tr = document.createElement('tr');
      const td1 = document.createElement('td'); td1.textContent = r.pool;
      const td2 = document.createElement('td'); td2.textContent = r.win;
      const td3 = document.createElement('td'); td3.textContent = `${formatPct1(r.remainingPct)}%`;
      const td4 = document.createElement('td'); td4.textContent = r.resetInText || (r.resetAt ? formatShortTime(r.resetAt) : '--');
      tr.append(td1, td2, td3, td4);
      tb.appendChild(tr);
    }
    tbl.appendChild(tb);
    box.appendChild(tbl);
    box.classList.remove('hidden');
    if (els.pasteApplyBtn) els.pasteApplyBtn.disabled = false;
    if (els.pasteCalStatus) {
      els.pasteCalStatus.classList.remove('error');
      els.pasteCalStatus.textContent = `已识别 ${rows.length} 项额度`;
    }
  }

  function updatePlanTierUi() {
    const tier = selectedPlanTier === 'pro' ? 'pro' : 'ultra';
    if (els.mCalPlanTierSeg) {
      for (const btn of els.mCalPlanTierSeg.querySelectorAll('.cal-tier-btn')) {
        btn.classList.toggle('active', btn.dataset.tier === tier);
      }
    }
    if (els.mCalTierHint) {
      els.mCalTierHint.textContent = tier === 'pro'
        ? '套餐参考 (Pro)：Gemini $40/$160 · Claude/GPT $12/$25（保留两点 EMA 自学习预算）'
        : '套餐参考 (Ultra)：Gemini $200/$800 · Claude/GPT $52/$105（保留两点 EMA 自学习预算）';
    }
    const poolId = els.mCalPool?.value || 'gemini';
    const defaults = getTierPoolDefaults(tier, poolId);
    if (els.mCal5hBudgetUsd) {
      els.mCal5hBudgetUsd.placeholder = String(defaults.fiveHour);
      if (!customBudgetEdited && !els.mCalCustomBudgetToggle?.checked) els.mCal5hBudgetUsd.value = String(defaults.fiveHour);
    }
    if (els.mCal7dBudgetUsd) {
      els.mCal7dBudgetUsd.placeholder = String(defaults.weekly);
      if (!customBudgetEdited && !els.mCalCustomBudgetToggle?.checked) els.mCal7dBudgetUsd.value = String(defaults.weekly);
    }
  }

  function toggleCustomBudgetInputs() {
    els.mCalCustomBudgetFields?.classList.toggle('hidden', !els.mCalCustomBudgetToggle?.checked);
  }

  function toggleCalModeInputs() {
    els.mCalCalibratedFields?.classList.toggle('hidden', els.mCalMode?.value !== 'calibrated');
  }

  // Preserves dataset.origResetAt & dataset.origResetText fix from v3.2.4!
  function syncManualCalFields(data, { resetCustomToggle = false } = {}) {
    const pools = getKnownPools(data || lastData);
    if (!pools.length || !els.mCalPool) return;
    const targetId = els.mCalPool.value || pools[0].id;
    const pool = pools.find((p) => p.id === targetId) || pools[0];
    if (!pool) return;
    els.mCalPool.value = pool.id;

    selectedPlanTier = (pool.planTier || data?.planTier || selectedPlanTier || 'ultra') === 'pro' ? 'pro' : 'ultra';
    if (resetCustomToggle) {
      customBudgetEdited = false;
      if (els.mCalCustomBudgetToggle) els.mCalCustomBudgetToggle.checked = false;
      toggleCustomBudgetInputs();
    }

    const defaults = getTierPoolDefaults(selectedPlanTier, pool.id);
    els.mCalMode.value = pool.sourceMode === 'calibrated' ? 'calibrated' : 'usage';
    toggleCalModeInputs();
    updatePlanTierUi();

    const rem5 = pool.fiveHour?.remainingPct ?? pool.fiveHour?.estimatedRemainingPct ?? 100;
    const rem7 = pool.weekly?.remainingPct ?? pool.weekly?.estimatedRemainingPct ?? 100;
    els.mCal5hPct.value = formatPct1(rem5);
    els.mCal5hReset.value = pool.fiveHour?.resetInText || '5h 0m';
    els.mCal5hReset.dataset.origResetText = els.mCal5hReset.value;
    els.mCal5hReset.dataset.origResetAt = pool.fiveHour?.resetAt || '';
    if (!customBudgetEdited) els.mCal5hBudgetUsd.value = Number(pool.fiveHour?.budgetUsd) > 0 ? pool.fiveHour.budgetUsd : defaults.fiveHour;

    els.mCal7dPct.value = formatPct1(rem7);
    els.mCal7dReset.value = pool.weekly?.resetInText || '7d 0h';
    els.mCal7dReset.dataset.origResetText = els.mCal7dReset.value;
    els.mCal7dReset.dataset.origResetAt = pool.weekly?.resetAt || '';
    if (!customBudgetEdited) els.mCal7dBudgetUsd.value = Number(pool.weekly?.budgetUsd) > 0 ? pool.weekly.budgetUsd : defaults.weekly;

    const isStale = pool.sourceMode === 'calibrated' && Boolean(pool.fiveHour?.stale || pool.weekly?.stale);
    els.mCalStaleBadge?.classList.toggle('hidden', !isStale);
  }

  async function submitCalibration(payload, statusEl) {
    if (statusEl) {
      statusEl.classList.remove('error');
      statusEl.textContent = '应用中...';
    }
    try {
      const res = await apiFetch('/api/quota/calibrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
      hysteresisCache.clear();
      if (statusEl) {
        statusEl.textContent = '已应用校准';
        setTimeout(() => { if (statusEl.textContent === '已应用校准') statusEl.textContent = ''; }, 2000);
      }
      await loadAnalytics({ preserveScroll: true });
      syncManualCalFields(lastData);
      return true;
    } catch (err) {
      if (statusEl) {
        statusEl.classList.add('error');
        statusEl.textContent = err.message || '校准失败';
      }
      return false;
    }
  }

  // P1-D: Read-Only Brain Disk Diagnostics (ZERO DELETE BUTTONS!)
  async function loadBrainStats(forceRefresh = false) {
    brainLoadedOnce = true;
    if (els.refreshBrainBtn) els.refreshBrainBtn.disabled = true;
    try {
      const res = await apiFetch(`/api/brain-stats${forceRefresh ? '?refresh=1' : ''}`, { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error('failed');
      lastBrainStats = data;
      renderBrainStats(data);
    } catch {
      if (els.brainStatsHost) {
        els.brainStatsHost.innerHTML = '<div class="chart-empty-state">无法读取 Brain 磁盘统计</div>';
      }
    } finally {
      if (els.refreshBrainBtn) els.refreshBrainBtn.disabled = false;
    }
  }

  function renderBrainStats(stats) {
    const host = els.brainStatsHost;
    if (!host) return;
    host.textContent = '';

    const totalBytes = Number(stats.totalBytes || 0);
    const totalMB = Number(stats.totalMB ?? (totalBytes / (1024 * 1024)));
    const bd = stats.breakdown || {};
    const cats = [
      { key: 'logs', label: '日志 logs', bytes: Number(bd.logsBytes || 0), color: '#f59e0b' },
      { key: 'scratch', label: '临时 scratch', bytes: Number(bd.scratchBytes || 0), color: '#a855f7' },
      { key: 'uploads', label: '上传 uploads', bytes: Number(bd.uploadsBytes || 0), color: '#3b82f6' },
      { key: 'artifacts', label: '产物 artifacts', bytes: Number(bd.artifactsBytes || 0), color: '#10b981' },
    ];

    const summary = document.createElement('div');
    summary.className = 'brain-summary-row tabular';
    summary.innerHTML = `<strong>${formatBytesMB(totalBytes)}</strong><span class="dsh-card-sub">${Number(stats.dirCount || 0)} 个会话目录</span>`;
    host.appendChild(summary);

    if (stats.overThreshold || totalMB > 500) {
      const hint = document.createElement('div');
      hint.className = 'brain-hint-banner';
      hint.textContent = `提示：Brain 占用已超 ${stats.thresholdMB || 500} MB，可通过下方「在 Finder 中显示」按需手动归档或清理。`;
      host.appendChild(hint);
    }

    // Category stacked bar
    const bar = document.createElement('div');
    bar.className = 'waterfall-bar brain-cat-bar';
    const catSum = Math.max(1, cats.reduce((a, c) => a + c.bytes, 0));
    for (const c of cats) {
      if (c.bytes <= 0) continue;
      const seg = document.createElement('div');
      seg.className = 'wf-seg';
      seg.style.width = `${Math.max(2, (c.bytes / catSum) * 100).toFixed(1)}%`;
      seg.style.background = c.color;
      seg.title = `${c.label}: ${formatBytesMB(c.bytes)}`;
      bar.appendChild(seg);
    }
    host.appendChild(bar);

    const leg = document.createElement('div');
    leg.className = 'drawer-kv-row tabular';
    for (const c of cats) {
      const span = document.createElement('span');
      span.className = 'drawer-kv';
      const dot = document.createElement('i');
      dot.style.background = c.color;
      span.append(dot, document.createTextNode(`${c.label} ${formatBytesMB(c.bytes)}`));
      leg.appendChild(span);
    }
    host.appendChild(leg);

    // Top sessions list with READ-ONLY Reveal in Finder button (STRICTLY ZERO DELETE BUTTONS)
    const topList = Array.isArray(stats.topSessions) ? stats.topSessions : [];
    if (topList.length) {
      const listEl = document.createElement('div');
      listEl.className = 'brain-sessions-list';
      for (const s of topList.slice(0, 8)) {
        const row = document.createElement('div');
        row.className = 'brain-sess-row';
        const info = document.createElement('div');
        info.className = 'brain-sess-info';
        const title = document.createElement('span');
        title.className = 'brain-sess-title gp-sensitive';
        title.textContent = s.title || s.id || '未命名会话';
        title.title = s.title || s.path || '';
        const sz = document.createElement('span');
        sz.className = 'brain-sess-size tabular';
        const sessBytes = Number(s.totalBytes ?? s.bytes ?? (Number(s.totalMB ?? s.mb ?? 0) * 1024 * 1024));
        sz.textContent = formatBytesMB(sessBytes);
        info.append(title, sz);

        const revealPath = s.path || (stats.brainDir && s.id ? `${stats.brainDir}/${s.id}` : '');
        const revealBtn = document.createElement('button');
        revealBtn.type = 'button';
        revealBtn.className = 'btn-xs';
        revealBtn.textContent = '在 Finder 中显示';
        revealBtn.disabled = !revealPath;
        revealBtn.addEventListener('click', async () => {
          if (!revealPath) return;
          revealBtn.disabled = true;
          try {
            await apiFetch('/api/reveal-path', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ path: revealPath }),
            });
          } finally {
            setTimeout(() => { revealBtn.disabled = false; }, 500);
          }
        });
        row.append(info, revealBtn);
        listEl.appendChild(row);
      }
      host.appendChild(listEl);
    }
  }

  async function loadDoctorStats() {
    doctorLoadedOnce = true;
    try {
      const res = await apiFetch('/api/doctor', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (res.ok && data) {
        lastDoctorData = data;
        renderDoctorCard(data);
        return;
      }
    } catch {}
    if (lastData?.doctor) renderDoctorCard(lastData.doctor);
  }

  function renderDoctorCard(doc) {
    const host = els.doctorHost;
    if (!host || !doc) return;
    host.textContent = '';

    const sq = doc.sqlite || {};
    const rows = [
      ['版本', `v${doc.version || '3.3.0'}`],
      ['价格表版本', doc.pricingVersion || '--'],
      ['SQLite 只读状态', `正常 ${sq.openedNormal ?? 0} · 回退 ${sq.openedImmutableFallback ?? 0} · 失败 ${sq.failedDbs ?? 0}`],
      ['额度锚点状态', doc.quotaStale ? '已过期 (>12h)' : '正常'],
      ['本地会话 / 轮次', `${doc.totalConversations ?? 0} 会话 · ${doc.totalTurns ?? 0} 轮`],
      ['缓存基准日', doc.midnightCacheDate || sq.cacheDate || '--'],
      ['Antigravity 目录', doc.antigravityDir || '--', true],
      ['配置目录', doc.configDir || '--', true],
    ];

    for (const [k, v, sensitive] of rows) {
      const item = document.createElement('div');
      item.className = 'doctor-kv';
      const kEl = document.createElement('span');
      kEl.className = 'doctor-k';
      kEl.textContent = k;
      const vEl = document.createElement('span');
      vEl.className = `doctor-v tabular${sensitive ? ' gp-sensitive' : ''}`;
      vEl.textContent = String(v);
      vEl.title = String(v);
      item.append(kEl, vEl);
      host.appendChild(item);
    }
  }

  // =========================================================
  // SESSION DRILL-DOWN RENDERER
  // =========================================================
  function openSessionDrill(sessionId) {
    if (!sessionId) return;
    uiState.sessionDrillId = String(sessionId);
    renderTabVisibility();
    loadAnalytics();
  }

  function renderSessionDrillView(data) {
    const sess = data?.session || {};
    if (els.sessionDrillTitle) els.sessionDrillTitle.textContent = sess.title || '会话详情';
    if (els.sessionDrillMeta) els.sessionDrillMeta.textContent = [sess.workspace, sess.primaryModelDisplay].filter(Boolean).join(' · ');

    const used = Number(sess.currentContextTokens || 0);
    const limit = Math.max(1, Number(sess.contextLimit || 256000));
    const pct = Math.min(100, (used / limit) * 100);
    if (els.sKpiCtx) els.sKpiCtx.textContent = formatTokens(used);
    if (els.sKpiCtxSub) els.sKpiCtxSub.textContent = `上限 ${formatTokens(limit)} (${pct.toFixed(1)}%)`;
    if (els.sKpiTokens) els.sKpiTokens.textContent = formatTokens(sess.totalTokens || 0);
    if (els.sKpiTokensSub) els.sKpiTokensSub.textContent = `主 ${sess.mainTurns || 0} · 子 ${sess.subagentTurns || 0}`;
    if (els.sKpiCache) els.sKpiCache.textContent = `${formatPct1(normPct(sess.cacheRate || 0))}%`;
    if (els.sKpiCacheSub) els.sKpiCacheSub.textContent = `命中 ${formatTokens(sess.cacheReadTokens || 0)}`;
    if (els.sKpiTiming) els.sKpiTiming.textContent = formatDuration(sess.activeSec || 0);
    if (els.sKpiTimingSub) els.sKpiTimingSub.textContent = `${Number(sess.decodeTps || 0).toFixed(1)} tok/s`;
    if (els.sessionCtxPct) els.sessionCtxPct.textContent = `${pct.toFixed(1)}%`;

    window.AgyCharts?.updateContextBarInPlace?.(els.sessionContextBar, {
      usedTokens: used,
      limitTokens: limit,
      breakdown: sess.contextComposition || {},
    });
    window.AgyCharts?.renderSessionTimeline?.(els.sessionTimelineChart, data?.timeline || sess.timeline || []);
  }

  function renderAllViews(data) {
    renderTopStatusPill(data);
    if (uiState.activeTab === 'live') renderLiveTab(data);
    else if (uiState.activeTab === 'analytics') renderAnalyticsTab(data);
    else if (uiState.activeTab === 'steps') {
      if (uiState.stepsSub === 'loess') renderLoessView(data);
      else renderStepsTable(data);
    } else if (uiState.activeTab === 'settings') {
      if (uiState.settingsSub === 'calibration') syncManualCalFields(data);
      else if (uiState.settingsSub === 'appearance' && data?.doctor && !lastDoctorData) renderDoctorCard(data.doctor);
    }
  }

  // =========================================================
  // EXPORT (MD / CSV / XLSX VIA POST /api/export) & COPY SUMMARY
  // =========================================================
  function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  async function runExport(format) {
    els.exportDropdown?.classList.add('hidden');
    els.exportMenuBtn?.setAttribute('aria-expanded', 'false');
    try {
      const res = await apiFetch('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format,
          range: uiState.range,
          startDate: uiState.from || undefined,
          endDate: uiState.to || undefined,
          pool: uiState.pool !== 'all' ? uiState.pool : undefined,
          clientSource: uiState.clientSource !== 'all' ? uiState.clientSource : undefined,
        }),
      });
      const out = await res.json().catch(() => null);
      if (!res.ok || !out?.ok) throw new Error(out?.error || `HTTP ${res.status}`);

      let blob;
      if (out.base64) {
        const bin = atob(out.base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        blob = new Blob([bytes], { type: out.mimeType || 'application/octet-stream' });
      } else {
        blob = new Blob([out.text || ''], { type: out.mimeType || 'text/plain;charset=utf-8' });
      }
      triggerBlobDownload(blob, out.filename || `gemipulse-report.${format}`);
    } catch {
      if (format === 'md' && lastData) {
        const md = buildLocalMarkdownSummary(lastData);
        triggerBlobDownload(new Blob([md], { type: 'text/markdown;charset=utf-8' }), `gemipulse-${formatLocalYmd()}.md`);
      }
    }
  }

  function buildLocalMarkdownSummary(data) {
    const kpi = data?.kpi || {};
    const roi = data?.cacheRoi || {};
    const lines = [
      `# GemiPulse v3.3 用量简报 (${data?.dateRange?.start || formatLocalYmd()} ~ ${data?.dateRange?.end || formatLocalYmd()})`,
      '',
      `- **总 Token**: ${formatTokens(kpi.totalTokens || 0)}`,
      `- **参考费用**: ${formatUsd(kpi.estimatedCostUsd || 0)}`,
      `- **Cache ROI**: 省 ${formatUsd(roi.dollarsSavedUsd ?? kpi.cacheSavedUsd ?? 0)} (${formatPct1(roi.savingsPct || 0)}%) · 命中 ${formatPct1(roi.cacheHitRatioPct ?? normPct(kpi.cacheHitRate))}%`,
      `- **活跃会话 / 轮次**: ${kpi.sessionCount || 0} 会话 · ${kpi.totalTurns || 0} 轮`,
    ];
    return lines.join('\n');
  }

  async function writeClipboardText(text) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    ta.remove();
    return ok;
  }

  async function copyMarkdownSummary() {
    let md = '';
    try {
      const res = await apiFetch('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format: 'md',
          range: uiState.range,
          startDate: uiState.from || undefined,
          endDate: uiState.to || undefined,
          pool: uiState.pool !== 'all' ? uiState.pool : undefined,
          clientSource: uiState.clientSource !== 'all' ? uiState.clientSource : undefined,
        }),
      });
      const out = await res.json().catch(() => null);
      if (res.ok && out?.text) md = out.text;
      else if (res.ok && out?.base64) md = new TextDecoder().decode(Uint8Array.from(atob(out.base64), (c) => c.charCodeAt(0)));
    } catch {}
    if (!md) md = buildLocalMarkdownSummary(lastData || {});

    const ok = await writeClipboardText(md);
    if (!ok || !els.copyReportBtn) return;
    clearTimeout(copyFeedbackTimer);
    els.copyReportBtn.classList.add('copied');
    if (els.copyReportIcon) els.copyReportIcon.textContent = '✓';
    copyFeedbackTimer = setTimeout(() => {
      els.copyReportBtn.classList.remove('copied');
      if (els.copyReportIcon) els.copyReportIcon.textContent = '📋';
    }, 1600);
  }

  // =========================================================
  // BACKUP EXPORT / IMPORT
  // =========================================================
  async function exportSettingsBackup() {
    if (els.backupStatus) { els.backupStatus.classList.remove('error'); els.backupStatus.textContent = '导出中...'; }
    try {
      const res = await apiFetch('/api/settings/backup', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
      triggerBlobDownload(blob, `gemipulse-backup-${formatLocalYmd()}.json`);
      if (els.backupStatus) els.backupStatus.textContent = '备份已导出';
    } catch (err) {
      if (els.backupStatus) {
        els.backupStatus.classList.add('error');
        els.backupStatus.textContent = err.message || '导出失败';
      }
    }
  }

  async function importSettingsBackup(file) {
    if (!file) return;
    if (els.backupStatus) { els.backupStatus.classList.remove('error'); els.backupStatus.textContent = '恢复中...'; }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await apiFetch('/api/settings/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out?.error || `HTTP ${res.status}`);
      if (els.backupStatus) els.backupStatus.textContent = '已恢复配置';
      await syncSettingsFromServer();
      await loadAnalytics({ preserveScroll: true });
      if (studioMounted) window.AgyPetStudio?.reload?.();
    } catch (err) {
      if (els.backupStatus) {
        els.backupStatus.classList.add('error');
        els.backupStatus.textContent = err.message || '导入失败（JSON 无效）';
      }
    }
  }

  // =========================================================
  // STANDALONE WINDOW DRAG & CLOSE
  // =========================================================
  function closeModal() {
    if (!isStandaloneModalPopup) return;
    if (!postModalBridge({ action: 'closeModal' })) window.close();
  }

  function setupHeaderDrag() {
    if (!isStandaloneModalPopup || !els.modalHeader) return;
    let pointerId = null;
    let lastX = 0;
    let lastY = 0;
    els.modalHeader.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button, input, select, nav')) return;
      pointerId = e.pointerId;
      lastX = e.screenX;
      lastY = e.screenY;
      try { els.modalHeader.setPointerCapture(pointerId); } catch {}
    });
    els.modalHeader.addEventListener('pointermove', (e) => {
      if (pointerId !== e.pointerId) return;
      const dx = e.screenX - lastX;
      const dy = e.screenY - lastY;
      lastX = e.screenX;
      lastY = e.screenY;
      if (dx !== 0 || dy !== 0) postModalBridge({ action: 'dragMove', deltaX: dx, deltaY: dy });
    });
    const stop = (e) => {
      if (pointerId !== e.pointerId) return;
      pointerId = null;
      try { if (els.modalHeader.hasPointerCapture(e.pointerId)) els.modalHeader.releasePointerCapture(e.pointerId); } catch {}
    };
    els.modalHeader.addEventListener('pointerup', stop);
    els.modalHeader.addEventListener('pointercancel', stop);
  }

  // =========================================================
  // SSE / POLLING LIVE UPDATES
  // =========================================================
  function connectEvents() {
    if (isSidecarHost) {
      setInterval(() => {
        if (!document.hidden) loadAnalytics({ preserveScroll: true });
      }, 5000);
      return;
    }
    let source = null;
    let reconnectTimer = null;
    function openStream() {
      if (source) { try { source.close(); } catch {} }
      source = new EventSource('/api/events');
      source.addEventListener('state', () => {
        clearTimeout(sseDebounce);
        sseDebounce = setTimeout(() => loadAnalytics({ preserveScroll: true }), 260);
      });
      source.addEventListener('pet-settings', () => syncSettingsFromServer());
      source.onerror = () => {
        try { source.close(); } catch {}
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(openStream, 3000);
      };
    }
    openStream();
  }

  // =========================================================
  // EVENT BINDINGS
  // =========================================================
  if (els.mainTabNav) {
    for (const btn of els.mainTabNav.querySelectorAll('.main-tab-btn')) {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    }
  }

  els.backOverviewBtn?.addEventListener('click', () => {
    uiState.sessionDrillId = '';
    renderTabVisibility();
    loadAnalytics();
  });

  els.privacyBlurBtn?.addEventListener('click', () => {
    applyPrivacyBlur(!uiState.privacyBlur, { persist: true });
  });

  els.copyReportBtn?.addEventListener('click', copyMarkdownSummary);
  els.refreshBtn?.addEventListener('click', refreshNow);
  els.closeBtn?.addEventListener('click', closeModal);

  // Export dropdown
  els.exportMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = els.exportDropdown?.classList.contains('hidden');
    els.exportDropdown?.classList.toggle('hidden', !isHidden);
    els.exportMenuBtn.setAttribute('aria-expanded', isHidden ? 'true' : 'false');
  });
  if (els.exportDropdown) {
    for (const opt of els.exportDropdown.querySelectorAll('.export-opt')) {
      opt.addEventListener('click', () => runExport(opt.dataset.format));
    }
  }
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.export-menu-wrap')) {
      els.exportDropdown?.classList.add('hidden');
      els.exportMenuBtn?.setAttribute('aria-expanded', 'false');
    }
  });

  // Tab 1 jump to calibration
  els.jumpCalibrateBtn?.addEventListener('click', () => {
    switchTab('settings');
    switchSettingsSub('calibration');
    setTimeout(() => els.pasteUsageInput?.focus(), 60);
  });

  // Tab 2 range pills & custom dates
  for (const pill of els.rangePills) {
    pill.addEventListener('click', () => {
      const next = pill.dataset.range;
      uiState.range = next;
      uiState.day = '';
      uiState.activeMonth = '';
      if (next === 'custom') {
        const today = lastData?.dateRange?.end || formatLocalYmd();
        if (!uiState.from) uiState.from = els.customFromInput?.value || today;
        if (!uiState.to) uiState.to = els.customToInput?.value || today;
      }
      updateAnalyticsFilterControls(lastData);
      loadAnalytics();
    });
  }

  const onCustomDate = () => {
    uiState.day = '';
    uiState.activeMonth = '';
    uiState.from = els.customFromInput?.value || '';
    uiState.to = els.customToInput?.value || '';
    if (uiState.range === 'custom' && uiState.from && uiState.to) loadAnalytics();
  };
  els.customFromInput?.addEventListener('change', onCustomDate);
  els.customToInput?.addEventListener('change', onCustomDate);

  if (els.poolFilterSeg) {
    for (const btn of els.poolFilterSeg.querySelectorAll('button')) {
      btn.addEventListener('click', () => {
        uiState.pool = btn.dataset.pool || 'all';
        loadAnalytics();
      });
    }
  }

  function bindClientSourceButtons() {
    if (!els.clientSourceSeg) return;
    for (const btn of els.clientSourceSeg.querySelectorAll('button')) {
      btn.onclick = () => {
        uiState.clientSource = btn.dataset.source || 'all';
        loadAnalytics();
      };
    }
  }
  bindClientSourceButtons();

  els.monthlyActiveChip?.addEventListener('click', () => {
    uiState.activeMonth = '';
    uiState.range = '30d';
    uiState.from = '';
    uiState.to = '';
    loadAnalytics();
  });

  if (els.trendMetricSeg) {
    for (const btn of els.trendMetricSeg.querySelectorAll('button')) {
      btn.addEventListener('click', () => {
        uiState.trendMetric = btn.dataset.metric === 'cost' ? 'cost' : 'tokens';
        for (const b of els.trendMetricSeg.querySelectorAll('button')) b.classList.toggle('active', b === btn);
        if (lastData) renderAnalyticsTab(lastData);
      });
    }
  }

  if (els.monthlyMetricSeg) {
    for (const btn of els.monthlyMetricSeg.querySelectorAll('button')) {
      btn.addEventListener('click', () => {
        uiState.monthlyMetric = btn.dataset.metric === 'cost' ? 'cost' : 'tokens';
        for (const b of els.monthlyMetricSeg.querySelectorAll('button')) b.classList.toggle('active', b === btn);
        if (lastData) renderAnalyticsTab(lastData);
      });
    }
  }

  if (els.rankDimSeg) {
    for (const btn of els.rankDimSeg.querySelectorAll('button')) {
      btn.addEventListener('click', () => {
        uiState.rankDim = btn.dataset.dim || 'models';
        for (const b of els.rankDimSeg.querySelectorAll('button')) b.classList.toggle('active', b === btn);
        if (lastData) renderUnifiedRanking(lastData);
      });
    }
  }

  if (els.rankMetricSeg) {
    for (const btn of els.rankMetricSeg.querySelectorAll('button')) {
      btn.addEventListener('click', () => {
        uiState.rankMetric = btn.dataset.metric || 'tokens';
        for (const b of els.rankMetricSeg.querySelectorAll('button')) b.classList.toggle('active', b === btn);
        if (lastData) renderUnifiedRanking(lastData);
      });
    }
  }

  // Tab 3 sub-nav, search, anomaly chips, LOESS metric switcher
  if (els.stepsSubNav) {
    for (const btn of els.stepsSubNav.querySelectorAll('button')) {
      btn.addEventListener('click', () => switchStepsSub(btn.dataset.sub));
    }
  }

  els.stepSearchInput?.addEventListener('input', () => {
    uiState.stepSearch = els.stepSearchInput.value;
    if (lastData) renderStepsTable(lastData);
  });

  els.stepModelFilter?.addEventListener('change', () => {
    uiState.stepModel = els.stepModelFilter.value;
    if (lastData) renderStepsTable(lastData);
  });

  if (els.stepAnomalyChips) {
    for (const chip of els.stepAnomalyChips.querySelectorAll('.anomaly-chip')) {
      chip.addEventListener('click', () => {
        uiState.stepAnomaly = chip.dataset.anomaly || '';
        for (const c of els.stepAnomalyChips.querySelectorAll('.anomaly-chip')) c.classList.toggle('active', c === chip);
        if (lastData) renderStepsTable(lastData);
      });
    }
  }

  if (els.loessMetricSeg) {
    for (const btn of els.loessMetricSeg.querySelectorAll('button')) {
      btn.addEventListener('click', () => {
        uiState.loessMetric = btn.dataset.lmetric || 'ttftVsContext';
        for (const b of els.loessMetricSeg.querySelectorAll('button')) b.classList.toggle('active', b === btn);
        if (lastData) renderLoessView(lastData);
      });
    }
  }

  // Tab 4 sub-nav & controls
  if (els.settingsSubNav) {
    for (const btn of els.settingsSubNav.querySelectorAll('button')) {
      btn.addEventListener('click', () => switchSettingsSub(btn.dataset.sub));
    }
  }

  // 1-Paste View Usage bindings
  els.pasteUsageInput?.addEventListener('input', () => {
    clearTimeout(pasteParseTimer);
    pasteParseTimer = setTimeout(() => runPasteParsePreview(els.pasteUsageInput.value), 180);
  });

  els.pasteClipboardBtn?.addEventListener('click', async () => {
    try {
      if (navigator.clipboard?.readText) {
        const txt = await navigator.clipboard.readText();
        if (txt) {
          els.pasteUsageInput.value = txt;
          runPasteParsePreview(txt);
          return;
        }
      }
      els.pasteUsageInput?.focus();
      if (els.pasteCalStatus) els.pasteCalStatus.textContent = '请按 ⌘V 直接粘贴到输入框';
    } catch {
      els.pasteUsageInput?.focus();
      if (els.pasteCalStatus) els.pasteCalStatus.textContent = '剪贴板权限受限，请按 ⌘V 手动粘贴';
    }
  });

  els.pasteClearBtn?.addEventListener('click', () => {
    if (els.pasteUsageInput) els.pasteUsageInput.value = '';
    runPasteParsePreview('');
  });

  els.pasteApplyBtn?.addEventListener('click', async () => {
    const rawText = String(els.pasteUsageInput?.value || '').trim();
    if (!rawText) return;
    els.pasteApplyBtn.disabled = true;
    const ok = await submitCalibration({ rawText }, els.pasteCalStatus);
    els.pasteApplyBtn.disabled = false;
    if (ok && els.pasteCalStatus) els.pasteCalStatus.textContent = '已应用全部校准 ✓';
  });

  // Manual calibration form (PRESERVING dataset.origResetAt fix from v3.2.4!)
  if (els.mCalPlanTierSeg) {
    for (const btn of els.mCalPlanTierSeg.querySelectorAll('.cal-tier-btn')) {
      btn.addEventListener('click', () => {
        selectedPlanTier = btn.dataset.tier === 'pro' ? 'pro' : 'ultra';
        updatePlanTierUi();
      });
    }
  }

  els.mCalCustomBudgetToggle?.addEventListener('change', () => {
    if (els.mCalCustomBudgetToggle.checked) customBudgetEdited = true;
    toggleCustomBudgetInputs();
  });

  const markCustomEdited = () => {
    customBudgetEdited = true;
    if (els.mCalCustomBudgetToggle && !els.mCalCustomBudgetToggle.checked) {
      els.mCalCustomBudgetToggle.checked = true;
      toggleCustomBudgetInputs();
    }
  };
  els.mCal5hBudgetUsd?.addEventListener('input', markCustomEdited);
  els.mCal7dBudgetUsd?.addEventListener('input', markCustomEdited);
  els.mCalPool?.addEventListener('change', () => syncManualCalFields(lastData, { resetCustomToggle: true }));
  els.mCalMode?.addEventListener('change', toggleCalModeInputs);

  els.mCalResetBtn?.addEventListener('click', () => {
    customBudgetEdited = false;
    if (els.mCalCustomBudgetToggle) els.mCalCustomBudgetToggle.checked = false;
    toggleCustomBudgetInputs();
    submitCalibration({
      poolId: els.mCalPool.value || 'gemini',
      planTier: selectedPlanTier,
      mode: 'usage',
      resetToDefault: true,
    }, els.mCalStatus);
  });

  els.modalCalDrawer?.addEventListener('submit', (e) => {
    e.preventDefault();
    const poolId = els.mCalPool.value || 'gemini';
    const mode = els.mCalMode.value;
    const defaults = getTierPoolDefaults(selectedPlanTier, poolId);

    if (mode === 'usage') {
      submitCalibration({ poolId, planTier: selectedPlanTier, mode: 'usage' }, els.mCalStatus);
      return;
    }

    const now = Date.now();
    const fiveResetText = els.mCal5hReset.value.trim() || '5h 0m';
    const weekResetText = els.mCal7dReset.value.trim() || '7d 0h';
    const fiveMs = parseResetDurationMs(fiveResetText, 5 * 3600000);
    const weekMs = parseResetDurationMs(weekResetText, 7 * 86400000);
    const orig5At = els.mCal5hReset.dataset.origResetAt || '';
    const orig7At = els.mCal7dReset.dataset.origResetAt || '';
    const fiveResetAt =
      fiveResetText === (els.mCal5hReset.dataset.origResetText || '') && orig5At && Date.parse(orig5At) > now
        ? orig5At
        : new Date(now + fiveMs).toISOString();
    const weekResetAt =
      weekResetText === (els.mCal7dReset.dataset.origResetText || '') && orig7At && Date.parse(orig7At) > now
        ? orig7At
        : new Date(now + weekMs).toISOString();

    const payload = {
      poolId,
      planTier: selectedPlanTier,
      mode: 'calibrated',
      fiveHourRemainingPct: clamp(els.mCal5hPct.value, 0, 100, 100),
      fiveHourResetAt: fiveResetAt,
      fiveHourResetInText: fiveResetText,
      weeklyRemainingPct: clamp(els.mCal7dPct.value, 0, 100, 100),
      weeklyResetAt: weekResetAt,
      weeklyResetInText: weekResetText,
    };
    if (els.mCalCustomBudgetToggle?.checked && customBudgetEdited) {
      payload.fiveHourBudgetUsd = Math.max(1, Number(els.mCal5hBudgetUsd.value || defaults.fiveHour));
      payload.weeklyBudgetUsd = Math.max(5, Number(els.mCal7dBudgetUsd.value || defaults.weekly));
    }
    submitCalibration(payload, els.mCalStatus);
  });

  // Appearance controls
  if (els.themeSwitcher) {
    for (const btn of els.themeSwitcher.querySelectorAll('.theme-switch-btn')) {
      btn.addEventListener('click', () => setThemeMode(btn.dataset.themeMode || 'system', { persist: true }));
    }
  }
  els.uiScaleSlider?.addEventListener('input', () => {
    applyUiScale(Number(els.uiScaleSlider.value), { persist: true });
  });
  els.settingsPrivacyBlurToggle?.addEventListener('change', () => {
    applyPrivacyBlur(els.settingsPrivacyBlurToggle.checked, { persist: true });
  });
  els.exportBackupBtn?.addEventListener('click', exportSettingsBackup);
  els.importBackupBtn?.addEventListener('click', () => els.importBackupFile?.click());
  els.importBackupFile?.addEventListener('change', () => {
    const f = els.importBackupFile.files?.[0];
    els.importBackupFile.value = '';
    if (f) importSettingsBackup(f);
  });
  els.refreshBrainBtn?.addEventListener('click', () => loadBrainStats(true));
  els.refreshDoctorBtn?.addEventListener('click', () => loadDoctorStats());

  // Keyboard shortcuts (Shadow-DOM-safe isEditableKeyTarget)
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      if (els.exportDropdown && !els.exportDropdown.classList.contains('hidden')) {
        els.exportDropdown.classList.add('hidden');
        els.exportMenuBtn?.setAttribute('aria-expanded', 'false');
        return;
      }
      if (uiState.expandedStepId) {
        uiState.expandedStepId = '';
        if (lastData) renderStepsTable(lastData);
        return;
      }
      if (uiState.sessionDrillId) {
        uiState.sessionDrillId = '';
        renderTabVisibility();
        return;
      }
      if (isStandaloneModalPopup) closeModal();
      return;
    }

    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (isEditableKeyTarget(ev)) return;

    if (ev.key === '1') { ev.preventDefault(); switchTab('live'); }
    else if (ev.key === '2') { ev.preventDefault(); switchTab('analytics'); }
    else if (ev.key === '3') { ev.preventDefault(); switchTab('steps'); }
    else if (ev.key === '4') { ev.preventDefault(); switchTab('settings'); }
    else if (ev.key === 'r' || ev.key === 'R') { ev.preventDefault(); refreshNow(); }
    else if (ev.key === '/') {
      ev.preventDefault();
      switchTab('steps');
      switchStepsSub('list');
      setTimeout(() => els.stepSearchInput?.focus(), 20);
    }
  });

  window.addEventListener('agy:refresh', () => {
    loadAnalytics({ preserveScroll: true });
    syncSettingsFromServer();
  });

  // Backwards-compatible external view hook (used by MCP App bridge & macOS helper)
  window.__agyModalSetView = (view, target, subview) => {
    const eff = target || subview || '';
    if (view === 'studio' || (view === 'overview' && eff === 'studio')) {
      uiState.sessionDrillId = '';
      uiState.activeTab = 'settings';
      uiState.settingsSub = 'studio';
      renderTabVisibility();
      ensureStudioMounted();
      if (!lastData) loadAnalytics();
      return;
    }
    if (view === 'session' && eff) {
      openSessionDrill(eff);
      return;
    }
    if (view === 'model' && eff) {
      uiState.sessionDrillId = '';
      uiState.stepModel = String(eff);
      uiState.activeTab = 'steps';
      uiState.stepsSub = 'list';
      renderTabVisibility();
      loadAnalytics();
      return;
    }
    uiState.sessionDrillId = '';
    if (eff === 'models' || eff === 'analytics') uiState.activeTab = 'analytics';
    else if (eff === 'steps') uiState.activeTab = 'steps';
    else if (eff === 'calibration') { uiState.activeTab = 'settings'; uiState.settingsSub = 'calibration'; }
    else uiState.activeTab = 'live';
    renderTabVisibility();
    loadAnalytics();
  };

  // Boot
  setupHeaderDrag();
  renderTabVisibility();
  if (uiState.activeTab === 'settings' && uiState.settingsSub === 'studio') ensureStudioMounted();
  syncSettingsFromServer();
  loadAnalytics();
  connectEvents();
})();
