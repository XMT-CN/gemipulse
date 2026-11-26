(() => {
  'use strict';

  const modalBridge = window.webkit?.messageHandlers?.modalBridge ?? null;
  const isSidecarHost =
    document.documentElement.dataset.host === 'sidecar' || Boolean(window.sidecar);
  const isEmbeddedFrame = (() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  })();
  const isStandaloneModalPopup =
    Boolean(modalBridge && typeof modalBridge.postMessage === 'function') && !isEmbeddedFrame;

  if (isStandaloneModalPopup) {
    document.documentElement.dataset.nativeModal = '1';
  } else {
    document.documentElement.classList.add('is-aux-pane');
  }

  const THEME_STORAGE_KEY = 'gemipulse.themeMode';

  const PLAN_TIER_USD_HINTS = {
    ultra: {
      gemini: { fiveHour: 204, weekly: 800 },
      claudeGpt: { fiveHour: 52, weekly: 105 },
    },
    pro: {
      gemini: { fiveHour: 40, weekly: 160 },
      claudeGpt: { fiveHour: 12, weekly: 25 },
    },
  };

  function getTierPoolDefaults(planTier, poolId) {
    const tierKey = planTier === 'pro' ? 'pro' : 'ultra';
    const preset = PLAN_TIER_USD_HINTS[tierKey] || PLAN_TIER_USD_HINTS.ultra;
    return preset[poolId] || preset.gemini;
  }

  function formatLocalYmd(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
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

  const MODE_LABELS = {
    usage: '本地实耗',
    budget: '本地预算',
    calibrated: '已校准',
    snapshot: '外部快照',
  };

  const els = {
    modalHeader: document.getElementById('modalHeader'),
    backOverviewBtn: document.getElementById('backOverviewBtn'),
    modalTitle: document.getElementById('modalTitle'),
    modalDrillBadge: document.getElementById('modalDrillBadge'),
    modalDateRange: document.getElementById('modalDateRange'),
    overviewModeSwitcher: document.getElementById('overviewModeSwitcher'),
    modeInsightsBtn: document.getElementById('modeInsightsBtn'),
    modeModelsBtn: document.getElementById('modeModelsBtn'),
    modeStudioBtn: document.getElementById('modeStudioBtn'),
    themeSwitcher: document.getElementById('themeSwitcher'),
    copyReportBtn: document.getElementById('copyReportBtn'),
    copyReportIcon: document.getElementById('copyReportIcon'),
    copyReportLabel: document.getElementById('copyReportLabel'),
    refreshBtn: document.getElementById('refreshBtn'),
    closeBtn: document.getElementById('closeBtn'),
    rangeBar: document.getElementById('rangeBar'),
    rangePills: Array.from(document.querySelectorAll('.range-pill')),
    customDateBox: document.getElementById('customDateBox'),
    customFromInput: document.getElementById('customFromInput'),
    customToInput: document.getElementById('customToInput'),
    quotaBanner: document.getElementById('quotaBanner'),
    quotaBannerRows: document.getElementById('quotaBannerRows'),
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
    mCalCancelBtn: document.getElementById('mCalCancelBtn'),
    mCalSaveBtn: document.getElementById('mCalSaveBtn'),
    insightsView: document.getElementById('insightsView'),
    sessionView: document.getElementById('sessionView'),
    classicView: document.getElementById('classicView'),
    studioView: document.getElementById('studioView'),
    modalFooter: document.getElementById('modalFooter'),
    costDisclaimerNote: document.getElementById('costDisclaimerNote'),
    activeFiltersBar: document.getElementById('activeFiltersBar'),
    iKpiSessions: document.getElementById('iKpiSessions'),
    iKpiSessionsSub: document.getElementById('iKpiSessionsSub'),
    iKpiTokens: document.getElementById('iKpiTokens'),
    iKpiTokensSub: document.getElementById('iKpiTokensSub'),
    iKpiQuotaLabel: document.getElementById('iKpiQuotaLabel'),
    iKpiQuota: document.getElementById('iKpiQuota'),
    iKpiQuotaSub: document.getElementById('iKpiQuotaSub'),
    iKpiCache: document.getElementById('iKpiCache'),
    iKpiCacheSaved: document.getElementById('iKpiCacheSaved'),
    iKpiCacheSub: document.getElementById('iKpiCacheSub'),
    iKpiTools: document.getElementById('iKpiTools'),
    iKpiToolsSub: document.getElementById('iKpiToolsSub'),
    iKpiTime: document.getElementById('iKpiTime'),
    iKpiTimeSub: document.getElementById('iKpiTimeSub'),
    agentSplitStrip: document.getElementById('agentSplitStrip'),
    agentSplitText: document.getElementById('agentSplitText'),
    agentSplitMeta: document.getElementById('agentSplitMeta'),
    agentSplitMainBar: document.getElementById('agentSplitMainBar'),
    agentSplitSubBar: document.getElementById('agentSplitSubBar'),
    dailyChartTitle: document.getElementById('dailyChartTitle'),
    daily7dSub: document.getElementById('daily7dSub'),
    dailyMetricSwitch: document.getElementById('dailyMetricSwitch'),
    daily7dChart: document.getElementById('daily7dChart'),
    dailyModelBreakdown: document.getElementById('dailyModelBreakdown'),
    tokenDonutSub: document.getElementById('tokenDonutSub'),
    tokenModeSeg: document.getElementById('tokenModeSeg'),
    tokenDonut: document.getElementById('tokenDonut'),
    tokenBreakdown: document.getElementById('tokenBreakdown'),
    timingTps: document.getElementById('timingTps'),
    timingDonut: document.getElementById('timingDonut'),
    timingBreakdown: document.getElementById('timingBreakdown'),
    heatmapChart: document.getElementById('heatmapChart'),
    skillSortSeg: document.getElementById('skillSortSeg'),
    skillCountSub: document.getElementById('skillCountSub'),
    skillSearch: document.getElementById('skillSearch'),
    skillRankList: document.getElementById('skillRankList'),
    toolSortSeg: document.getElementById('toolSortSeg'),
    toolCountSub: document.getElementById('toolCountSub'),
    toolSearch: document.getElementById('toolSearch'),
    toolRankList: document.getElementById('toolRankList'),
    cmdSortSeg: document.getElementById('cmdSortSeg'),
    cmdCountSub: document.getElementById('cmdCountSub'),
    cmdSearch: document.getElementById('cmdSearch'),
    cmdRankList: document.getElementById('cmdRankList'),
    sessionsTitle: document.getElementById('sessionsTitle'),
    sessionSearch: document.getElementById('sessionSearch'),
    workspacePills: document.getElementById('workspacePills'),
    sessionSortSeg: document.getElementById('sessionSortSeg'),
    sessionsCardsGrid: document.getElementById('sessionsCardsGrid'),
    sKpiCtx: document.getElementById('sKpiCtx'),
    sKpiCtxSub: document.getElementById('sKpiCtxSub'),
    sKpiTokens: document.getElementById('sKpiTokens'),
    sKpiTokensSub: document.getElementById('sKpiTokensSub'),
    sKpiCache: document.getElementById('sKpiCache'),
    sKpiCacheSaved: document.getElementById('sKpiCacheSaved'),
    sKpiCacheSub: document.getElementById('sKpiCacheSub'),
    sKpiTiming: document.getElementById('sKpiTiming'),
    sKpiTimingSub: document.getElementById('sKpiTimingSub'),
    sessionCtxTitle: document.getElementById('sessionCtxTitle'),
    sessionCtxPct: document.getElementById('sessionCtxPct'),
    sessionContextBar: document.getElementById('sessionContextBar'),
    sessionCompactBadge: document.getElementById('sessionCompactBadge'),
    sessionTimelineChart: document.getElementById('sessionTimelineChart'),
    sessionCallsTitle: document.getElementById('sessionCallsTitle'),
    sessionCallsMeta: document.getElementById('sessionCallsMeta'),
    sPrevPageBtn: document.getElementById('sPrevPageBtn'),
    sPageIndicator: document.getElementById('sPageIndicator'),
    sNextPageBtn: document.getElementById('sNextPageBtn'),
    sessionCallsHead: document.getElementById('sessionCallsHead'),
    sessionCallsBody: document.getElementById('sessionCallsBody'),
    sessionCallsEmpty: document.getElementById('sessionCallsEmpty'),
    kpi1Label: document.getElementById('kpi1Label'),
    kpi1Value: document.getElementById('kpi1Value'),
    kpi1Sub: document.getElementById('kpi1Sub'),
    kpi2Value: document.getElementById('kpi2Value'),
    kpi2Saved: document.getElementById('kpi2Saved'),
    kpi2Sub: document.getElementById('kpi2Sub'),
    kpi3Value: document.getElementById('kpi3Value'),
    kpi3Sub: document.getElementById('kpi3Sub'),
    kpi4Value: document.getElementById('kpi4Value'),
    kpi4Sub: document.getElementById('kpi4Sub'),
    topToolsList: document.getElementById('topToolsList'),
    tableTabs: document.getElementById('tableTabs'),
    pageSizeLabel: document.getElementById('pageSizeLabel'),
    pageControls: document.getElementById('pageControls'),
    prevPageBtn: document.getElementById('prevPageBtn'),
    pageIndicator: document.getElementById('pageIndicator'),
    nextPageBtn: document.getElementById('nextPageBtn'),
    tableScroll: document.getElementById('tableScroll'),
    tableHead: document.getElementById('tableHead'),
    tableBody: document.getElementById('tableBody'),
    tableEmpty: document.getElementById('tableEmpty'),
  };

  const urlParams = new URLSearchParams(window.location.search);
  const rawView = urlParams.get('view');
  const initialView =
    rawView === 'model' && urlParams.get('model')
      ? 'model'
      : rawView === 'session' && urlParams.get('session')
        ? 'session'
        : 'overview';

  const rawSub = urlParams.get('subview');
  const initialSubView = rawSub === 'models' || rawSub === 'studio' ? rawSub : 'insights';

  const uiState = {
    view: initialView,
    overviewSubView: initialSubView,
    model: initialView === 'model' ? urlParams.get('model') || '' : '',
    session: initialView === 'session' ? urlParams.get('session') || '' : '',
    range: urlParams.get('range') || 'today',
    from: urlParams.get('from') || '',
    to: urlParams.get('to') || '',
    day: urlParams.get('day') || '',
    workspace: urlParams.get('workspace') || '',
    skill: urlParams.get('skill') || '',
    command: urlParams.get('command') || '',
    q: urlParams.get('q') || '',
    sort: urlParams.get('sort') || 'recent',
    tab: urlParams.get('tab') || (initialView === 'model' ? 'calls' : 'models'),
    page: Math.max(1, Number(urlParams.get('page') || 1) || 1),
    pageSize: 10,
    tool: urlParams.get('tool') || '',
    dailyMetric: 'tokens',
    tokenMode: 'category',
    skillSort: 'count',
    toolSort: 'count',
    cmdSort: 'count',
    skillSearch: '',
    toolSearch: '',
    cmdSearch: '',
  };

  let lastData = null;
  let calDrawerOpen = false;
  let selectedPlanTier = 'ultra';
  let customBudgetEdited = false;
  let copyFeedbackTimer = null;
  let activeFetchSeq = 0;
  let sseDebounce = null;

  if (!isStandaloneModalPopup && els.closeBtn) {
    els.closeBtn.classList.add('hidden');
  }

  // --- Unified 3-Mode Theme Controller ---
  let themeMode = 'system';
  try {
    const savedTheme = localStorage.getItem(THEME_STORAGE_KEY);
    if (savedTheme === 'light' || savedTheme === 'dark' || savedTheme === 'system') {
      themeMode = savedTheme;
    }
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
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      return lum < 0.5 ? 'dark' : 'light';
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

  async function setThemeMode(mode, { persist = true } = {}) {
    applyTheme(mode, { persistLocal: true });
    if (persist) {
      try {
        await apiFetch('/api/pet-settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ themeMode }),
        });
      } catch {}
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
      if (mode === 'light' || mode === 'dark' || mode === 'system') {
        applyTheme(mode, { persistLocal: true });
      }
    },
    setHostTheme(hostTheme) {
      if (hostTheme === 'light' || hostTheme === 'dark') {
        mcpHostTheme = hostTheme;
        if (themeMode === 'system') applyTheme('system', { persistLocal: false });
      }
    },
  };

  applyTheme(themeMode, { persistLocal: false });

  function formatTokens(val) {
    const num = Number(val || 0);
    if (!Number.isFinite(num) || num <= 0) return '0';
    if (num >= 1e9) return `${(num / 1e9).toFixed(2)}B`;
    if (num >= 1e6) return `${(num / 1e6).toFixed(2)}M`;
    if (num >= 1e3) return `${(num / 1e3).toFixed(1)}K`;
    return `${Math.round(num)}`;
  }

  function formatUsd(val) {
    if (window.AgyCharts?.formatUsd) return window.AgyCharts.formatUsd(val);
    const num = Number(val || 0);
    if (!Number.isFinite(num) || num <= 0) return '$0.00';
    return num < 0.01 ? `$${num.toFixed(3)}` : `$${num.toFixed(2)}`;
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

  function pctClass(remainingPct) {
    const rem = Number(remainingPct);
    if (!Number.isFinite(rem)) return 'pct-ok';
    if (rem < 20) return 'pct-danger';
    if (rem < 30) return 'pct-warn';
    return 'pct-ok';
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
      if (unit === 'd' || unit === 'day' || unit === 'days' || unit === '天' || unit === '日') {
        totalMs += num * 86400000;
      } else if (
        unit === 'h' ||
        unit === 'hr' ||
        unit === 'hrs' ||
        unit === 'hour' ||
        unit === 'hours' ||
        unit === '小时' ||
        unit === '时'
      ) {
        totalMs += num * 3600000;
      } else if (
        unit === 's' ||
        unit === 'sec' ||
        unit === 'secs' ||
        unit === 'second' ||
        unit === 'seconds' ||
        unit === '秒'
      ) {
        totalMs += num * 1000;
      } else {
        totalMs += num * 60000;
      }
    }
    return matched && totalMs > 0 ? Math.round(totalMs) : null;
  }

  function parseResetDurationMs(text, defaultMs) {
    const parsed = parseResetDurationInput(text);
    return parsed !== null && parsed > 0 ? parsed : defaultMs;
  }

  function syncUrl() {
    try {
      const p = new URLSearchParams();
      p.set('view', uiState.view);
      if (uiState.view === 'overview' && (uiState.overviewSubView === 'models' || uiState.overviewSubView === 'studio')) {
        p.set('subview', uiState.overviewSubView);
      }
      if (uiState.view === 'model' && uiState.model) p.set('model', uiState.model);
      if (uiState.view === 'session' && uiState.session) p.set('session', uiState.session);
      p.set('range', uiState.range);
      if (uiState.range === 'custom') {
        if (uiState.from) p.set('from', uiState.from);
        if (uiState.to) p.set('to', uiState.to);
      }
      if (uiState.day) p.set('day', uiState.day);
      if (uiState.workspace) p.set('workspace', uiState.workspace);
      if (uiState.skill) p.set('skill', uiState.skill);
      if (uiState.command) p.set('command', uiState.command);
      if (uiState.q) p.set('q', uiState.q);
      if (uiState.sort && uiState.sort !== 'recent') p.set('sort', uiState.sort);
      if (uiState.tab) p.set('tab', uiState.tab);
      if (uiState.page > 1) p.set('page', String(uiState.page));
      if (uiState.tool) p.set('tool', uiState.tool);
      window.history.replaceState(null, '', `${window.location.pathname}?${p.toString()}`);
    } catch {}
  }

  function buildAnalyticsUrl() {
    const p = new URLSearchParams();
    p.set('view', uiState.view);
    if (uiState.view === 'model' && uiState.model) p.set('model', uiState.model);
    if (uiState.view === 'session' && uiState.session) p.set('session', uiState.session);
    p.set('range', uiState.range);
    if (uiState.range === 'custom') {
      if (uiState.from) p.set('from', uiState.from);
      if (uiState.to) p.set('to', uiState.to);
    }
    if (uiState.day) p.set('day', uiState.day);
    if (uiState.workspace) p.set('workspace', uiState.workspace);
    if (uiState.skill) p.set('skill', uiState.skill);
    if (uiState.command) p.set('command', uiState.command);
    if (uiState.q) p.set('q', uiState.q);
    if (uiState.sort) p.set('sort', uiState.sort);
    p.set('tab', uiState.tab);
    p.set('page', String(uiState.page));
    p.set('pageSize', String(uiState.pageSize));
    if (uiState.tool) p.set('tool', uiState.tool);
    return `/api/analytics?${p.toString()}`;
  }

  function updateRangeControls() {
    for (const btn of els.rangePills) {
      btn.classList.toggle('active', btn.dataset.range === uiState.range);
    }
    els.customDateBox.classList.toggle('hidden', uiState.range !== 'custom');
    if (uiState.from && !els.customFromInput.value) els.customFromInput.value = uiState.from;
    if (uiState.to && !els.customToInput.value) els.customToInput.value = uiState.to;
  }

  function getKnownPools(data) {
    if (Array.isArray(data?.pools) && data.pools.length) return data.pools;
    if (data?.pool) return [data.pool];
    return [];
  }

  function resolvePoolForecast(pool, data) {
    if (!pool || typeof pool !== 'object') return null;
    const altKey = pool.id === 'claudeGpt' ? 'claude' : pool.id;
    const quotaPools = data?.quota?.pools;
    const externalPool = quotaPools && typeof quotaPools === 'object'
      ? (quotaPools[pool.id] || quotaPools[altKey] || null)
      : null;
    const candidates = [pool, pool.forecast, pool.burnForecast, externalPool, pool.fiveHour];
    const src = candidates.find(
      (c) => c && (c.burnRateUsdPerHour !== undefined || c.estExhaustHours !== undefined || c.willExhaustBeforeReset !== undefined)
    );
    if (!src) return null;
    const rawBurn = Number(src.burnRateUsdPerHour);
    const rawHours = src.estExhaustHours != null && src.estExhaustHours !== '' && Number.isFinite(Number(src.estExhaustHours))
      ? Number(src.estExhaustHours)
      : null;
    return {
      burnRateUsdPerHour: Number.isFinite(rawBurn) && rawBurn > 0 ? rawBurn : 0,
      estExhaustHours: rawHours !== null && rawHours >= 0 ? rawHours : null,
      willExhaustBeforeReset: Boolean(src.willExhaustBeforeReset),
    };
  }

  function renderCacheSavedBadge(el, savedUsd) {
    if (!el) return;
    const val = Number(savedUsd || 0);
    if (Number.isFinite(val) && val > 0) {
      el.textContent = `已省 ~${formatUsd(val)}`;
      el.title = `缓存命中相比标准输入单价预估已省 ${formatUsd(val)}`;
      el.classList.remove('hidden');
    } else {
      el.textContent = '';
      el.classList.add('hidden');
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
        ? '套餐参考 (Pro)：Gemini $40/$160 · Claude/GPT $12/$25（默认保留两点 EMA 自动学习预算，无需手填 $）'
        : '套餐参考 (Ultra)：Gemini $204/$800 · Claude/GPT $52/$105（默认保留两点 EMA 自动学习预算，无需手填 $）';
    }
    const poolId = els.mCalPool?.value || 'gemini';
    const defaults = getTierPoolDefaults(tier, poolId);
    if (els.mCal5hBudgetUsd) {
      els.mCal5hBudgetUsd.placeholder = String(defaults.fiveHour);
      if (!customBudgetEdited && !els.mCalCustomBudgetToggle?.checked) {
        els.mCal5hBudgetUsd.value = String(defaults.fiveHour);
      }
    }
    if (els.mCal7dBudgetUsd) {
      els.mCal7dBudgetUsd.placeholder = String(defaults.weekly);
      if (!customBudgetEdited && !els.mCalCustomBudgetToggle?.checked) {
        els.mCal7dBudgetUsd.value = String(defaults.weekly);
      }
    }
  }

  function toggleCustomBudgetInputs() {
    if (els.mCalCustomBudgetFields) {
      els.mCalCustomBudgetFields.classList.toggle('hidden', !els.mCalCustomBudgetToggle?.checked);
    }
  }

  function toggleCalModeInputs() {
    const mode = els.mCalMode.value;
    els.mCalCalibratedFields.classList.toggle('hidden', mode !== 'calibrated');
  }

  function syncCalibrateDrawerFields(data, { resetCustomToggle = false } = {}) {
    const pools = getKnownPools(data || lastData);
    if (!pools.length) return;
    const targetId = els.mCalPool.value || pools[0].id;
    const pool = pools.find((p) => p.id === targetId) || pools[0];
    if (!pool) return;
    els.mCalPool.value = pool.id;

    const detectedTier = (pool.planTier || pool.fiveHour?.planTier || data?.planTier || selectedPlanTier || 'ultra') === 'pro'
      ? 'pro'
      : 'ultra';
    selectedPlanTier = detectedTier;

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
    if (!customBudgetEdited) {
      els.mCal5hBudgetUsd.value = Number(pool.fiveHour?.budgetUsd) > 0 ? pool.fiveHour.budgetUsd : defaults.fiveHour;
    }

    els.mCal7dPct.value = formatPct1(rem7);
    els.mCal7dReset.value = pool.weekly?.resetInText || '7d 0h';
    els.mCal7dReset.dataset.origResetText = els.mCal7dReset.value;
    els.mCal7dReset.dataset.origResetAt = pool.weekly?.resetAt || '';
    if (!customBudgetEdited) {
      els.mCal7dBudgetUsd.value = Number(pool.weekly?.budgetUsd) > 0 ? pool.weekly.budgetUsd : defaults.weekly;
    }

    const isStale = pool.sourceMode === 'calibrated' && Boolean(pool.fiveHour?.stale || pool.weekly?.stale);
    if (els.mCalStaleBadge) {
      els.mCalStaleBadge.classList.toggle('hidden', !isStale);
    }
  }

  function renderQuotaBanner(data) {
    els.quotaBannerRows.textContent = '';
    const isModelView = uiState.view === 'model';
    const pools = isModelView && data.pool ? [data.pool] : getKnownPools(data);

    if (!pools.length) {
      const row = document.createElement('div');
      row.className = 'quota-banner-row';
      row.textContent = '额度与实耗数据加载中...';
      els.quotaBannerRows.appendChild(row);
      return;
    }

    pools.forEach((pool, idx) => {
      const row = document.createElement('div');
      row.className = 'quota-banner-row';
      if (idx > 0) row.style.marginTop = '4px';

      const left = document.createElement('div');
      left.className = 'quota-banner-left';

      const dot = document.createElement('span');
      dot.className = `banner-dot${pool.id === 'claudeGpt' ? ' claudeGpt' : ''}`;

      const label = document.createElement('span');
      label.className = 'quota-pool-title';
      label.textContent = isModelView
        ? `所属额度池: ${pool.name || pool.id}`
        : `${pool.name || pool.id}`;

      const isUsage = pool.sourceMode === 'usage' || pool.fiveHour?.remainingPct == null;
      const mode = isUsage ? 'usage' : (pool.sourceMode || 'calibrated');
      const badge = document.createElement('span');
      badge.className = `mode-badge mode-${mode}`;
      badge.textContent = MODE_LABELS[mode] || '本地实耗';

      left.append(dot, label, badge);

      const right = document.createElement('div');
      right.className = 'quota-banner-right';

      if (isUsage) {
        const fiveTok = formatTokens(pool.fiveHour?.usedTokens || 0);
        const fiveCost = formatUsd(pool.fiveHour?.usedCostUsd || 0);
        const fiveTurns = Number(pool.fiveHour?.turns || 0);
        const weekTok = formatTokens(pool.weekly?.usedTokens || 0);
        const weekCost = formatUsd(pool.weekly?.usedCostUsd || 0);
        const weekTurns = Number(pool.weekly?.turns || 0);

        const summary = document.createElement('div');
        summary.className = 'quota-usage-summary';

        const chip5 = document.createElement('span');
        chip5.className = 'quota-usage-chip';
        chip5.textContent = `5h实耗: ${fiveTok} · ~${fiveCost} · ${fiveTurns} 轮`;

        const chip7 = document.createElement('span');
        chip7.className = 'quota-usage-chip';
        chip7.textContent = `7d实耗: ${weekTok} · ~${weekCost} · ${weekTurns} 轮`;

        summary.append(chip5, chip7);
        right.appendChild(summary);
      } else {
        const fiveUsed = formatPct1(pool.fiveHour?.usedPct ?? (100 - (pool.fiveHour?.remainingPct ?? 100)));
        const fiveRem = formatPct1(pool.fiveHour?.remainingPct ?? 100);
        const weekUsed = formatPct1(pool.weekly?.usedPct ?? (100 - (pool.weekly?.remainingPct ?? 100)));
        const weekRem = formatPct1(pool.weekly?.remainingPct ?? 100);
        const resetTxt = pool.weekly?.resetInText || '--';

        const textWrap = document.createElement('span');
        textWrap.className = 'quota-cal-summary';
        textWrap.append(
          document.createTextNode('5h 已消耗 '),
          makePctSpan(`${fiveUsed}%`, pctClass(pool.fiveHour?.remainingPct ?? 100)),
          document.createTextNode(` (余 ${fiveRem}%) · 周已消耗 `),
          makePctSpan(`${weekUsed}%`, pctClass(pool.weekly?.remainingPct ?? 100)),
          document.createTextNode(` (余 ${weekRem}% · ${resetTxt} 重置)`),
        );
        right.appendChild(textWrap);

        if (pool.fiveHour?.stale || pool.weekly?.stale) {
          const stale = document.createElement('span');
          stale.className = 'stale-badge';
          stale.textContent = '需更新校准';
          right.appendChild(stale);
        }
      }

      // Burn-Rate & Forecast Telemetry Badges
      const forecast = resolvePoolForecast(pool, data);
      const effRem5h = Number(pool.fiveHour?.remainingPct ?? pool.fiveHour?.estimatedRemainingPct ?? 100);
      if (forecast && forecast.burnRateUsdPerHour > 0) {
        const burnPill = document.createElement('span');
        burnPill.className = 'burn-rate-pill tabular';
        burnPill.textContent = `~${formatUsd(forecast.burnRateUsdPerHour)}/h`;
        burnPill.title = `近期消耗速率约 ${formatUsd(forecast.burnRateUsdPerHour)} / 小时`;
        right.appendChild(burnPill);
      }
      if (forecast?.willExhaustBeforeReset) {
        const fBadge = document.createElement('span');
        fBadge.className = 'forecast-badge warn tabular';
        fBadge.textContent = forecast.estExhaustHours != null
          ? `预计 ${forecast.estExhaustHours.toFixed(1)}h 触顶`
          : '预计重置前触顶';
        fBadge.title = '按当前燃烧速率预计将在窗口重置前触及额度上限';
        right.appendChild(fBadge);
      } else if (forecast || effRem5h >= 20) {
        const fBadge = document.createElement('span');
        fBadge.className = 'forecast-badge safe';
        fBadge.textContent = effRem5h < 20 ? '余量偏低' : '余量充裕';
        if (effRem5h < 20) fBadge.classList.add('warn');
        else if (forecast?.estExhaustHours != null) {
          fBadge.title = `按当前速率预计可持续约 ${forecast.estExhaustHours.toFixed(1)}h`;
        }
        right.appendChild(fBadge);
      }

      if (idx === 0) {
        const calBtn = document.createElement('button');
        calBtn.type = 'button';
        calBtn.className = `quota-cal-btn${calDrawerOpen ? ' active' : ''}`;
        calBtn.title = '校准 Antigravity 官方剩余 %';
        calBtn.textContent = calDrawerOpen ? '收起校准' : '校准官方 %';
        calBtn.addEventListener('click', () => {
          calDrawerOpen = !calDrawerOpen;
          els.modalCalDrawer.classList.toggle('hidden', !calDrawerOpen);
          calBtn.classList.toggle('active', calDrawerOpen);
          calBtn.textContent = calDrawerOpen ? '收起校准' : '校准官方 %';
          if (calDrawerOpen) {
            els.mCalPool.value = pool.id || 'gemini';
            syncCalibrateDrawerFields(lastData, { resetCustomToggle: true });
          }
        });
        right.appendChild(calBtn);
      }

      row.append(left, right);
      els.quotaBannerRows.appendChild(row);
    });
  }

  function makePctSpan(text, cls) {
    const span = document.createElement('span');
    span.className = cls;
    span.textContent = text;
    return span;
  }

  function cacheRateClass(rate, extra = '') {
    const cls = normPct(rate) <= 0 ? 'num-right cache-zero' : 'num-right cell-green';
    return extra ? `${cls} ${extra}` : cls;
  }

  function renderHeader(data) {
    const isDetail = uiState.view === 'model' || uiState.view === 'session';
    const isStudio = uiState.view === 'overview' && uiState.overviewSubView === 'studio';
    els.backOverviewBtn.classList.toggle('hidden', !isDetail);
    els.overviewModeSwitcher.classList.toggle('hidden', isDetail);
    els.rangeBar.classList.toggle('hidden', uiState.view === 'session' || isStudio);
    els.quotaBanner.classList.toggle('hidden', uiState.view === 'session' || isStudio);
    if (els.copyReportBtn) els.copyReportBtn.classList.toggle('hidden', isStudio);

    els.modalTitle.textContent = 'GemiPulse';

    if (uiState.view === 'model') {
      const modelName = data?.modelDisplay || uiState.model || '模型详情';
      if (els.modalDrillBadge) {
        els.modalDrillBadge.textContent = modelName;
        els.modalDrillBadge.title = modelName;
        els.modalDrillBadge.classList.remove('hidden');
      }
      const start = data?.dateRange?.start || uiState.from || '';
      const end = data?.dateRange?.end || uiState.to || '';
      els.modalDateRange.textContent = start && end ? `${start} ~ ${end}` : '';
    } else if (uiState.view === 'session') {
      const sessTitle = data?.session?.title || '会话详情';
      if (els.modalDrillBadge) {
        els.modalDrillBadge.textContent = sessTitle;
        els.modalDrillBadge.title = sessTitle;
        els.modalDrillBadge.classList.remove('hidden');
      }
      const ws = data?.session?.workspace || '';
      const mdl = data?.session?.primaryModelDisplay || '';
      els.modalDateRange.textContent = [ws, mdl].filter(Boolean).join(' · ');
    } else {
      if (els.modalDrillBadge) {
        els.modalDrillBadge.textContent = '';
        els.modalDrillBadge.classList.add('hidden');
      }
      els.modeInsightsBtn.classList.toggle('active', uiState.overviewSubView === 'insights');
      els.modeModelsBtn.classList.toggle('active', uiState.overviewSubView === 'models');
      if (els.modeStudioBtn) els.modeStudioBtn.classList.toggle('active', isStudio);
      if (isStudio) {
        els.modalDateRange.textContent = '外观 · 主题 · 自定义图包';
      } else {
        const start = data?.dateRange?.start || uiState.from || '';
        const end = data?.dateRange?.end || uiState.to || '';
        els.modalDateRange.textContent = start && end ? `${start} ~ ${end}` : '';
      }
    }
  }

  async function syncThemeFromPetSettings() {
    try {
      const res = await apiFetch('/api/pet-settings', { cache: 'no-store' });
      if (!res || !res.ok) return;
      const data = await res.json().catch(() => null);
      if (data?.settings?.themeMode) {
        applyTheme(data.settings.themeMode, { persistLocal: true });
      }
    } catch {}
  }

  function renderKpis(data) {
    const kpi = data.kpi || {};
    const isModel = uiState.view === 'model';
    const hasCost = Number(kpi.estimatedCostUsd || 0) > 0;

    els.kpi1Label.textContent = isModel ? '模型总消耗' : '全局总消耗';
    els.kpi1Value.textContent = formatTokens(kpi.totalTokens);
    els.kpi1Sub.textContent = hasCost
      ? `约 ${formatUsd(kpi.estimatedCostUsd)} · 均轮 ${formatTokens(kpi.avgPerTurn)}`
      : `均轮 ${formatTokens(kpi.avgPerTurn)}`;

    els.kpi2Value.textContent = `${formatPct1(normPct(kpi.cacheHitRate))}%`;
    renderCacheSavedBadge(els.kpi2Saved, kpi.cacheSavedUsd);
    els.kpi2Sub.textContent = `命中 ${formatTokens(kpi.cacheReadTokens)}`;

    els.kpi3Value.textContent = '';
    els.kpi3Value.append(
      document.createTextNode(formatTokens(kpi.inputTokens)),
      Object.assign(document.createElement('span'), { className: 'slash', textContent: ' / ' }),
      document.createTextNode(formatTokens(kpi.outputTokens)),
    );
    els.kpi3Sub.textContent = `主 ${Number(kpi.mainTurns || 0)} 轮 · 子代理 ${Number(kpi.subagentTurns || 0)} 轮`;

    els.kpi4Value.textContent = `${Number(kpi.sessionCount || 0)} 会话`;
    els.kpi4Sub.textContent = `${Number(kpi.totalTurns || 0)} 轮 · ${Number(kpi.toolCallCount || 0)} 次工具`;
  }

  function renderTopTools(data) {
    const tools = Array.isArray(data.topTools) ? data.topTools : [];
    els.topToolsList.textContent = '';

    if (!tools.length) {
      const none = document.createElement('span');
      none.className = 'cell-muted';
      none.textContent = '暂无工具调用';
      els.topToolsList.appendChild(none);
      return;
    }

    for (const t of tools) {
      const chip = document.createElement('button');
      chip.type = 'button';
      const isActive = uiState.tool === t.name;
      chip.className = `tool-chip${isActive ? ' active' : ''}`;
      chip.title = isActive ? `点击清除筛选: ${t.name}` : `按工具筛选: ${t.name}`;

      const nameEl = document.createElement('span');
      nameEl.textContent = t.name;

      const countEl = document.createElement('span');
      countEl.className = 'tool-chip-count';
      countEl.textContent = String(t.count ?? 0);

      chip.append(nameEl, countEl);
      chip.addEventListener('click', () => {
        uiState.tool = uiState.tool === t.name ? '' : t.name;
        uiState.page = 1;
        loadAnalytics();
      });

      els.topToolsList.appendChild(chip);
    }
  }

  function renderTableTabsAndPagination(data) {
    els.tableTabs.textContent = '';
    const isModel = uiState.view === 'model';

    if (isModel) {
      const callsTotal = Number(data.calls?.total ?? 0);
      const sessionsTotal = Number(data.sessions?.total ?? 0);
      const activeTab = uiState.tab === 'sessions' ? 'sessions' : 'calls';

      els.tableTabs.append(
        makeTabBtn(`调用明细 (${callsTotal})`, activeTab === 'calls', () => {
          uiState.tab = 'calls';
          uiState.page = 1;
          loadAnalytics();
        }),
        makeTabBtn(`按对话汇总 (${sessionsTotal})`, activeTab === 'sessions', () => {
          uiState.tab = 'sessions';
          uiState.page = 1;
          loadAnalytics();
        }),
      );

      const activeBlock = activeTab === 'sessions' ? data.sessions : data.calls;
      const totalPages = Math.max(1, Number(activeBlock?.totalPages ?? 1));
      const curPage = Math.max(1, Math.min(totalPages, Number(activeBlock?.page ?? uiState.page)));
      uiState.page = curPage;

      els.pageSizeLabel.textContent = `每页 ${activeBlock?.pageSize || uiState.pageSize} 条`;
      els.pageControls.classList.toggle('hidden', totalPages <= 1);
      els.pageIndicator.textContent = `${curPage} / ${totalPages}`;
      els.prevPageBtn.disabled = curPage <= 1;
      els.nextPageBtn.disabled = curPage >= totalPages;
    } else {
      const modelsCount = Array.isArray(data.models) ? data.models.length : 0;
      const hasSessionsBlock = Boolean(data.sessions);
      const sessionsCount = Number(data.sessions?.total ?? data.kpi?.sessionCount ?? 0);
      const activeTab = uiState.tab === 'sessions' ? 'sessions' : 'models';

      els.tableTabs.append(
        makeTabBtn(`模型分布 (${modelsCount})`, activeTab === 'models', () => {
          uiState.tab = 'models';
          uiState.page = 1;
          loadAnalytics();
        }),
        makeTabBtn(`按对话汇总 (${sessionsCount})`, activeTab === 'sessions', () => {
          uiState.tab = 'sessions';
          uiState.page = 1;
          loadAnalytics();
        }),
      );

      if (activeTab === 'sessions' && hasSessionsBlock) {
        const totalPages = Math.max(1, Number(data.sessions.totalPages ?? 1));
        const curPage = Math.max(1, Math.min(totalPages, Number(data.sessions.page ?? uiState.page)));
        uiState.page = curPage;
        els.pageSizeLabel.textContent = `每页 ${data.sessions.pageSize || uiState.pageSize} 条`;
        els.pageControls.classList.toggle('hidden', totalPages <= 1);
        els.pageIndicator.textContent = `${curPage} / ${totalPages}`;
        els.prevPageBtn.disabled = curPage <= 1;
        els.nextPageBtn.disabled = curPage >= totalPages;
      } else {
        els.pageSizeLabel.textContent = `共 ${modelsCount} 个模型`;
        els.pageControls.classList.add('hidden');
      }
    }
  }

  function makeTabBtn(text, active, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tab-pill${active ? ' active' : ''}`;
    btn.textContent = text;
    btn.addEventListener('click', onClick);
    return btn;
  }

  function makeHeaderRow(cols) {
    const tr = document.createElement('tr');
    for (const col of cols) {
      const th = document.createElement('th');
      if (col.width) th.style.width = col.width;
      const cls = [];
      if (col.right) cls.push('num-right');
      if (col.fit) cls.push('col-fit');
      if (cls.length) th.className = cls.join(' ');
      th.textContent = col.label;
      tr.appendChild(th);
    }
    return tr;
  }

  function makeCell(text, opts = {}) {
    const td = document.createElement('td');
    if (opts.className) td.className = opts.className;
    if (opts.title) td.title = opts.title;
    td.textContent = text;
    return td;
  }

  function renderTable(data) {
    const tableEl = els.tableHead.parentElement;
    els.tableHead.textContent = '';
    els.tableBody.textContent = '';

    const isModel = uiState.view === 'model';
    const activeTab = uiState.tab;
    tableEl.classList.toggle('auto-table', !isModel && activeTab !== 'sessions');

    if (!isModel && activeTab !== 'sessions') {
      els.tableHead.appendChild(makeHeaderRow([
        { label: '模型' },
        { label: '总消耗', right: true, fit: true },
        { label: '估算费用', right: true, fit: true },
        { label: '均轮', right: true, fit: true },
        { label: '缓存率', right: true, fit: true },
        { label: '新输入 / 缓存 / 输出', right: true, fit: true },
        { label: '轮次 (主/子)', right: true, fit: true },
        { label: '会话 / 工具', right: true, fit: true },
      ]));

      const models = Array.isArray(data.models) ? data.models : [];
      els.tableEmpty.classList.toggle('hidden', models.length > 0);

      for (const m of models) {
        const tr = document.createElement('tr');
        tr.className = 'clickable-row';
        tr.title = `点击查看 ${m.modelDisplay || m.model} 调用明细`;
        tr.addEventListener('click', () => {
          window.__agyModalSetView('model', m.model);
        });

        const modelTd = document.createElement('td');
        modelTd.className = 'col-wrap';
        const wrap = document.createElement('div');
        wrap.className = 'model-name-cell';
        const poolDot = document.createElement('span');
        poolDot.className = `pool-dot-mini${m.poolId === 'claudeGpt' ? ' claudeGpt' : ''}`;
        poolDot.title = m.poolName || (m.poolId === 'claudeGpt' ? 'Claude and GPT models' : 'Gemini Models');
        const nameSpan = document.createElement('span');
        nameSpan.className = 'cell-strong';
        nameSpan.textContent = m.modelDisplay || m.model;
        wrap.append(poolDot, nameSpan);
        modelTd.appendChild(wrap);

        const sharePct = Math.max(0, Math.min(100, Number(m.sharePct ?? 0)));
        const totalTd = makeCell(formatTokens(m.totalTokens), {
          className: 'num-right cell-strong col-fit',
          title: `占比 ${sharePct.toFixed(1)}%`,
        });

        const costVal = Number(m.estimatedCostUsd || 0);
        const costShare = Number(m.costSharePct || 0);
        const costTd = makeCell(costVal > 0 ? formatUsd(costVal) : '--', {
          className: `num-right col-fit ${costVal > 0 ? 'cost-cell' : 'cell-muted'}`,
          title: costVal > 0 ? `费用占比 ${costShare.toFixed(1)}%` : '暂无公开参考单价',
        });

        const ioText = `${formatTokens(m.inputTokens)} / ${formatTokens(m.cacheReadTokens)} / ${formatTokens(m.outputTokens)}`;
        const turnsText = `${m.totalTurns ?? 0} (${m.mainTurns ?? 0}/${m.subagentTurns ?? 0})`;
        const sessToolText = `${m.sessionCount ?? 0} / ${m.toolCallCount ?? 0}`;

        tr.append(
          modelTd,
          totalTd,
          costTd,
          makeCell(formatTokens(m.avgPerTurn), { className: 'num-right cell-muted col-fit' }),
          makeCell(`${formatPct1(normPct(m.cacheHitRate))}%`, { className: cacheRateClass(m.cacheHitRate, 'col-fit') }),
          makeCell(ioText, { className: 'num-right cell-muted col-fit' }),
          makeCell(turnsText, { className: 'num-right cell-muted col-fit' }),
          makeCell(sessToolText, { className: 'num-right cell-muted col-fit' }),
        );
        els.tableBody.appendChild(tr);
      }
      return;
    }

    if (activeTab === 'sessions') {
      tableEl.classList.add('auto-table');
      els.tableHead.appendChild(makeHeaderRow([
        { label: '所属对话' },
        { label: '总消耗', right: true, fit: true },
        { label: '缓存率', right: true, fit: true },
        { label: '新输入 / 缓存 / 输出', right: true, fit: true },
        { label: '轮次 (主/子)', right: true, fit: true },
        { label: '工具数', right: true, fit: true },
        { label: '最近活跃', right: true, fit: true },
      ]));

      const items = Array.isArray(data.sessions?.items) ? data.sessions.items : [];
      els.tableEmpty.classList.toggle('hidden', items.length > 0);

      for (const s of items) {
        const tr = document.createElement('tr');
        tr.className = 'clickable-row';
        tr.title = '点击查看会话上下文与时间线';
        tr.addEventListener('click', () => {
          if (s.conversationId) window.__agyModalSetView('session', s.conversationId);
        });
        const ioText = `${formatTokens(s.inputTokens)} / ${formatTokens(s.cacheReadTokens)} / ${formatTokens(s.outputTokens)}`;
        const turnsText = `${s.turns ?? 0} (${s.mainTurns ?? 0}/${s.subagentTurns ?? 0})`;
        const title = s.title || s.conversationId || '未命名对话';

        tr.append(
          makeCell(title, { className: 'cell-strong col-ellipsis-fill', title }),
          makeCell(formatTokens(s.totalTokens), { className: 'num-right cell-strong col-fit' }),
          makeCell(`${formatPct1(normPct(s.cacheRate))}%`, { className: cacheRateClass(s.cacheRate, 'col-fit') }),
          makeCell(ioText, { className: 'num-right cell-muted col-fit' }),
          makeCell(turnsText, { className: 'num-right cell-muted col-fit' }),
          makeCell(String(s.toolCount ?? 0), { className: 'num-right cell-muted col-fit' }),
          makeCell(s.lastActiveTime || '--', { className: 'num-right cell-muted col-fit' }),
        );
        els.tableBody.appendChild(tr);
      }
      return;
    }

    els.tableHead.appendChild(makeHeaderRow([
      { label: '时间', width: '17%' },
      { label: '所属对话', width: '25%' },
      { label: '总消耗', width: '10%', right: true },
      { label: '缓存率', width: '9%', right: true },
      { label: '新输入 / 缓存 / 输出', width: '22%', right: true },
      { label: '工具', width: '17%' },
    ]));

    const items = Array.isArray(data.calls?.items) ? data.calls.items : [];
    els.tableEmpty.classList.toggle('hidden', items.length > 0);

    for (const c of items) {
      const tr = document.createElement('tr');
      const convTitle = c.conversationTitle || c.rootConversationId || c.conversationId || '未命名对话';
      const convTd = document.createElement('td');
      convTd.className = 'cell-strong';
      convTd.title = convTitle;
      convTd.textContent = convTitle;
      if (c.isSubagent) {
        const tag = document.createElement('span');
        tag.className = 'subagent-tag';
        tag.textContent = '子';
        convTd.appendChild(tag);
      }

      const ioText = `${formatTokens(c.inputTokens)} / ${formatTokens(c.cacheReadTokens)} / ${formatTokens(c.outputTokens)}`;
      const toolList = Array.isArray(c.tools) ? c.tools : [];
      const toolsText = toolList.length ? toolList.join(', ') : '—';

      tr.append(
        makeCell(c.time || '--', { className: 'cell-muted' }),
        convTd,
        makeCell(formatTokens(c.totalTokens), { className: 'num-right cell-strong' }),
        makeCell(`${formatPct1(normPct(c.cacheRate))}%`, { className: cacheRateClass(c.cacheRate) }),
        makeCell(ioText, { className: 'num-right cell-muted', title: ioText }),
        makeCell(toolsText, { className: 'cell-muted', title: toolsText }),
      );
      els.tableBody.appendChild(tr);
    }
  }

  const MODEL_PALETTE = ['#3b82f6', '#22c55e', '#a855f7', '#f59e0b', '#14b8a6', '#ec4899'];

  function renderDonutRows(container, segments, centerText, subKey = 'tokens', onRowClick = null) {
    container.textContent = '';
    if (!segments.length) {
      const empty = document.createElement('div');
      empty.className = 'rank-empty';
      empty.textContent = '暂无统计数据';
      container.appendChild(empty);
      return;
    }
    for (const seg of segments) {
      const row = document.createElement('div');
      row.className = `donut-row${seg.model || onRowClick ? ' clickable' : ''}`;
      if (seg.model || onRowClick) {
        row.addEventListener('click', () => {
          if (seg.model) window.__agyModalSetView('model', seg.model);
          else if (onRowClick) onRowClick(seg);
        });
      }

      const left = document.createElement('div');
      left.className = 'donut-row-left';
      const dot = document.createElement('span');
      dot.className = 'donut-row-dot';
      dot.style.background = seg.color || '#3b82f6';

      const meta = document.createElement('div');
      meta.style.minWidth = '0';
      const lbl = document.createElement('div');
      lbl.className = 'donut-row-label';
      lbl.textContent = seg.label;
      lbl.title = seg.label;
      const sub = document.createElement('div');
      sub.className = 'donut-row-sub';
      sub.textContent = seg[subKey] || '';
      meta.append(lbl, sub);
      left.append(dot, meta);

      const pct = document.createElement('div');
      pct.className = 'donut-row-pct';
      pct.textContent = `${Number(seg.pct || 0).toFixed(1)}%`;

      row.append(left, pct);
      container.appendChild(row);
    }
  }

  function renderActiveFiltersBar(data) {
    els.activeFiltersBar.textContent = '';
    const f = data.insights?.activeFilters || {};
    const chips = [];
    if (f.day) chips.push({ key: 'day', label: `日期: ${f.day}` });
    if (f.workspace) chips.push({ key: 'workspace', label: `工作区: ${f.workspace}` });
    if (f.skill) chips.push({ key: 'skill', label: `技能: ${f.skill}` });
    if (f.tool) chips.push({ key: 'tool', label: `工具: ${f.tool}` });
    if (f.command) chips.push({ key: 'command', label: `命令: ${f.command}` });

    els.activeFiltersBar.classList.toggle('hidden', chips.length === 0);
    for (const c of chips) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'filter-tag';
      btn.textContent = `${c.label} ×`;
      btn.addEventListener('click', () => {
        uiState[c.key] = '';
        uiState.page = 1;
        loadAnalytics();
      });
      els.activeFiltersBar.appendChild(btn);
    }
  }

  const DAILY_CHART_TITLES = {
    today: '今日分时用量',
    '7d': '近 7 天用量',
    '30d': '近 30 天用量',
    all: '全部用量趋势',
    custom: '区间用量趋势',
  };

  function renderDaily7dSection(ins, data) {
    const charts = window.AgyCharts;
    const series = Array.isArray(ins?.dailySeries) && ins.dailySeries.length ? ins.dailySeries : (ins?.daily7d || []);
    const granularity = ins?.dailyGranularity || 'day';
    const rangeKey = data?.range || uiState.range || '7d';
    const totalTokens = series.reduce((acc, d) => acc + (d.totalTokens || 0), 0);
    const totalCost = series.reduce((acc, d) => acc + Number(d.costUsd || 0), 0);
    const isCost = uiState.dailyMetric === 'cost';

    const subPrefixMap = {
      today: '今日',
      '7d': '7 日',
      '30d': '30 日',
      all: `近 ${series.length} 日`,
      custom: granularity === 'hour' ? '当日' : `${series.length} 日`,
    };
    const subPrefix = subPrefixMap[rangeKey] || `${series.length || 7} 日`;

    if (els.dailyChartTitle) {
      els.dailyChartTitle.textContent = DAILY_CHART_TITLES[rangeKey] || '近 7 天用量';
    }

    if (els.dailyMetricSwitch) {
      for (const b of els.dailyMetricSwitch.querySelectorAll('button')) {
        b.classList.toggle('active', b.dataset.metric === uiState.dailyMetric);
      }
    }

    els.daily7dSub.textContent = isCost
      ? `${subPrefix}约 ${formatUsd(totalCost)}`
      : (totalCost > 0 ? `${subPrefix} ${formatTokens(totalTokens)} · ${formatUsd(totalCost)}` : `${subPrefix}合计 ${formatTokens(totalTokens)}`);

    charts.renderDaily7d(
      els.daily7dChart,
      series,
      granularity === 'hour' ? null : uiState.day,
      (day) => {
        if (granularity === 'hour') return;
        uiState.day = uiState.day === day ? '' : day;
        loadAnalytics();
      },
      { metric: uiState.dailyMetric, granularity }
    );

    if (!els.dailyModelBreakdown) return;
    els.dailyModelBreakdown.textContent = '';

    const selectedDayObj = granularity !== 'hour' && uiState.day ? series.find((d) => d.date === uiState.day) : null;
    let modelRows = [];
    let labelPrefix = '';

    if (selectedDayObj && Array.isArray(selectedDayObj.byModel) && selectedDayObj.byModel.length) {
      modelRows = selectedDayObj.byModel;
      labelPrefix = `${selectedDayObj.label || selectedDayObj.date} 模型拆分:`;
    } else if (isCost) {
      const agg = new Map();
      for (const d of series) {
        for (const m of d.byModel || []) {
          const prev = agg.get(m.id) || { id: m.id, displayName: m.displayName || m.id, totalTokens: 0, costUsd: 0, turns: 0 };
          prev.totalTokens += Number(m.totalTokens || 0);
          prev.costUsd += Number(m.costUsd || 0);
          prev.turns += Number(m.turns || 0);
          agg.set(m.id, prev);
        }
      }
      modelRows = Array.from(agg.values()).sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens).slice(0, 4);
      labelPrefix = `${subPrefix}费用构成:`;
    }

    if (!modelRows.length) {
      els.dailyModelBreakdown.classList.add('hidden');
      return;
    }

    els.dailyModelBreakdown.classList.remove('hidden');
    const titleSpan = document.createElement('span');
    titleSpan.className = 'daily-breakdown-label';
    titleSpan.textContent = labelPrefix;
    els.dailyModelBreakdown.appendChild(titleSpan);

    for (const m of modelRows.slice(0, 4)) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'daily-breakdown-pill';
      pill.title = `${m.displayName || m.id} · ${formatTokens(m.totalTokens)} · ${m.turns || 0} 次调用`;
      pill.textContent = Number(m.costUsd || 0) > 0
        ? `${m.displayName || m.id} ${formatUsd(m.costUsd)}`
        : `${m.displayName || m.id} ${formatTokens(m.totalTokens)}`;
      if (m.id) {
        pill.addEventListener('click', () => window.__agyModalSetView('model', m.id));
      }
      els.dailyModelBreakdown.appendChild(pill);
    }
  }

  function renderInsightsView(data) {
    const charts = window.AgyCharts;
    const ins = data.insights || {};
    const kpi = data.kpi || {};
    const timing = ins.timing || {};
    const pools = getKnownPools(data);
    const primaryPool = pools[0] || {};

    renderActiveFiltersBar(data);

    // 6-KPI tiles
    els.iKpiSessions.textContent = String(kpi.sessionCount || 0);
    els.iKpiSessionsSub.textContent = `主 ${kpi.mainTurns || 0} · 子 ${kpi.subagentTurns || 0} 轮`;

    els.iKpiTokens.textContent = formatTokens(kpi.totalTokens);
    els.iKpiTokensSub.textContent = `均轮 ${formatTokens(kpi.avgPerTurn)} · 新+出 ${formatTokens((kpi.inputTokens || 0) + (kpi.outputTokens || 0))}`;

    const totalCost = Number(kpi.estimatedCostUsd || 0);
    const totalTurns = Number(kpi.totalTurns || 0);
    const avgTurnCost = totalTurns > 0 ? totalCost / totalTurns : 0;
    const rangeStartMs = data.dateRange?.start ? Date.parse(`${data.dateRange.start}T00:00:00Z`) : NaN;
    const rangeEndMs = data.dateRange?.end ? Date.parse(`${data.dateRange.end}T00:00:00Z`) : NaN;
    const spanDays = Number.isFinite(rangeStartMs) && Number.isFinite(rangeEndMs) && rangeEndMs >= rangeStartMs
      ? Math.max(1, Math.round((rangeEndMs - rangeStartMs) / 86400_000) + 1)
      : (Array.isArray(ins.dailySeries) && ins.dailyGranularity === 'day' ? Math.max(1, ins.dailySeries.length) : 1);

    if (els.iKpiQuotaLabel) els.iKpiQuotaLabel.textContent = '参考费用';
    els.iKpiQuota.textContent = totalCost > 0 ? formatUsd(totalCost) : '$0.00';
    els.iKpiQuota.className = 'kpi6-val';
    els.iKpiQuotaSub.textContent = spanDays > 1
      ? `日均 ${formatUsd(totalCost / spanDays)} · 均轮 ${formatUsd(avgTurnCost)}`
      : `均轮 ${formatUsd(avgTurnCost)} · ${totalTurns} 轮`;

    els.iKpiCache.textContent = `${formatPct1(normPct(kpi.cacheHitRate))}%`;
    renderCacheSavedBadge(els.iKpiCacheSaved, kpi.cacheSavedUsd);
    els.iKpiCacheSub.textContent = `命中 ${formatTokens(kpi.cacheReadTokens)}`;

    els.iKpiTools.textContent = String(kpi.toolCallCount || 0);
    els.iKpiToolsSub.textContent = `执行 ${charts.formatDurationCompact(timing.toolTimeSec || 0)}`;

    els.iKpiTime.textContent = charts.formatDurationCompact(timing.activeTimeSec || 0);
    els.iKpiTimeSub.textContent = `模型调用 ${kpi.totalTurns || 0}`;

    // Main vs Swarm/Subagent Split Bar
    if (els.agentSplitStrip) {
      const split = ins.agentSplit || {};
      const mainTurns = Math.max(0, Number(split.mainTurns ?? kpi.mainTurns ?? 0));
      const subTurns = Math.max(0, Number(split.subagentTurns ?? kpi.subagentTurns ?? 0));
      const mainTok = Math.max(0, Number(split.mainTokens || 0));
      const subTok = Math.max(0, Number(split.subagentTokens || 0));
      const mainCost = Math.max(0, Number(split.mainCostUsd || 0));
      const subCost = Math.max(0, Number(split.subagentCostUsd || 0));
      const tokSum = mainTok + subTok;
      const turnSum = mainTurns + subTurns;
      let mainPct = 0;
      let subPct = 0;
      if (tokSum > 0) {
        mainPct = Math.round((mainTok / tokSum) * 100);
        subPct = 100 - mainPct;
      } else if (turnSum > 0) {
        mainPct = Math.round((mainTurns / turnSum) * 100);
        subPct = 100 - mainPct;
      }
      if (els.agentSplitText) {
        els.agentSplitText.textContent = `主代理 ${mainPct}% · 子代理 ${subPct}%`;
      }
      if (els.agentSplitMeta) {
        if (tokSum > 0) {
          const costMeta = (mainCost + subCost) > 0 ? ` · ${formatUsd(mainCost)}/${formatUsd(subCost)}` : '';
          els.agentSplitMeta.textContent = `${formatTokens(mainTok)} / ${formatTokens(subTok)}${costMeta}`;
        } else {
          els.agentSplitMeta.textContent = `${mainTurns} / ${subTurns} 轮`;
        }
      }
      els.agentSplitStrip.title = tokSum > 0
        ? `主代理: ${formatTokens(mainTok)} (${mainTurns} 轮 · ${formatUsd(mainCost)}) | 子代理: ${formatTokens(subTok)} (${subTurns} 轮 · ${formatUsd(subCost)})`
        : `主代理 ${mainTurns} 轮 · 子代理 ${subTurns} 轮`;
      if (els.agentSplitMainBar && els.agentSplitSubBar) {
        if (tokSum === 0 && turnSum === 0) {
          els.agentSplitMainBar.style.width = '0%';
          els.agentSplitSubBar.style.width = '0%';
        } else {
          els.agentSplitMainBar.style.width = `${mainPct}%`;
          els.agentSplitSubBar.style.width = `${subPct}%`;
        }
      }
    }

    renderDaily7dSection(ins, data);

    // Token Composition Donut
    const tc = ins.tokenComposition || {};
    let tokenSegs = [];
    let tokenCenter = formatTokens(kpi.totalTokens);
    let tokenSubLabel = '总用量';

    if (uiState.tokenMode === 'model') {
      if (els.tokenDonutSub) {
        els.tokenDonutSub.textContent = '区间累计 · 按模型';
        els.tokenDonutSub.title = '按模型拆分当前区间多轮累计 Token 消耗';
      }
      const models = Array.isArray(data.models) ? data.models : [];
      const top5 = models.slice(0, 5);
      const rest = models.slice(5);
      const restTok = rest.reduce((acc, m) => acc + (m.totalTokens || 0), 0);
      tokenSegs = top5.map((m, i) => ({
        label: m.modelDisplay || m.model,
        model: m.model,
        color: MODEL_PALETTE[i % MODEL_PALETTE.length],
        value: m.totalTokens,
        subText: `${formatTokens(m.totalTokens)} · ${m.totalTurns} 轮`,
        pct: m.sharePct,
      }));
      if (restTok > 0) {
        const pct = kpi.totalTokens > 0 ? (restTok / kpi.totalTokens) * 100 : 0;
        tokenSegs.push({
          label: `其他 ${rest.length} 个模型`,
          color: '#64748b',
          value: restTok,
          subText: formatTokens(restTok),
          pct,
        });
      }
    } else if (uiState.tokenMode === 'billing') {
      if (els.tokenDonutSub) {
        els.tokenDonutSub.textContent = '区间累计 · 按计费';
        els.tokenDonutSub.title = '按缓存命中 / 新输入 / 输出拆分当前区间多轮累计 Token 消耗';
      }
      tokenSegs = (tc.byBilling || []).map((s) => ({
        label: s.label,
        color: s.color,
        value: s.tokens,
        subText: formatTokens(s.tokens),
        pct: s.pct,
      }));
    } else {
      const hasCtx = Number(tc.contextTotal || 0) > 0;
      if (hasCtx) {
        tokenCenter = formatTokens(tc.contextTotal);
        tokenSubLabel = '窗口构成';
        if (els.tokenDonutSub) {
          els.tokenDonutSub.textContent = '单会话峰值窗口构成';
          els.tokenDonutSub.title = '展示活跃会话单会话峰值窗口构成，不等同于顶部 KPI 多轮累计 Token 消耗';
        }
      } else if (els.tokenDonutSub) {
        els.tokenDonutSub.textContent = '区间累计构成';
        els.tokenDonutSub.title = '当前会话无独立窗口拆解快照，回退展示区间累计计费构成';
      }
      tokenSegs = (tc.byCategory || []).map((s) => ({
        label: s.label,
        color: s.color,
        value: s.tokens,
        subText: `≈${formatTokens(s.tokens)}`,
        pct: s.pct,
      }));
    }
    charts.renderDonut(els.tokenDonut, {
      centerMain: tokenCenter,
      centerSub: tokenSubLabel,
      segments: tokenSegs,
    });
    if (els.tokenDonut) {
      els.tokenDonut.title = uiState.tokenMode === 'category' && Number(tc.contextTotal || 0) > 0
        ? '单会话峰值窗口构成（非多轮累计流水；累计消耗见顶部 KPI 或切换按模型/按计费）'
        : '区间多轮累计 Token 统计';
    }
    renderDonutRows(els.tokenBreakdown, tokenSegs, tokenCenter, 'subText');

    // Timing Donut
    const actSec = Number(timing.activeTimeSec || 0);
    els.timingTps.textContent = timing.decodeTps > 0 ? `输出速度 ${timing.decodeTps} tok/s` : '输出速度 --';
    const timingSegs = [
      {
        label: '模型等待 (TTFT)',
        color: '#3b82f6',
        value: timing.ttftSec || 0,
        subText: `${charts.formatDurationCompact(timing.ttftSec || 0)} · ${timing.ttftCalls || 0} 次`,
        pct: actSec > 0 ? ((timing.ttftSec || 0) / actSec) * 100 : 0,
      },
      {
        label: '模型输出与思考',
        color: '#a855f7',
        value: timing.streamingSec || 0,
        subText: `${charts.formatDurationCompact(timing.streamingSec || 0)} · ${timing.streamBlocks || 0} 块`,
        pct: actSec > 0 ? ((timing.streamingSec || 0) / actSec) * 100 : 0,
      },
      {
        label: '工具执行',
        color: '#14b8a6',
        value: timing.toolTimeSec || 0,
        subText: `${charts.formatDurationCompact(timing.toolTimeSec || 0)} · ${timing.toolRuns || 0} 次`,
        pct: actSec > 0 ? ((timing.toolTimeSec || 0) / actSec) * 100 : 0,
      },
    ];
    charts.renderDonut(els.timingDonut, {
      centerMain: charts.formatDurationCompact(actSec),
      centerSub: '活跃时长',
      segments: timingSegs,
    });
    renderDonutRows(els.timingBreakdown, timingSegs, '', 'subText');

    charts.renderHeatmap8w(els.heatmapChart, ins.heatmap8w || [], uiState.day, (day) => {
      uiState.day = uiState.day === day ? '' : day;
      loadAnalytics();
    });

    const skills = ins.skills || [];
    const skillTot = skills.reduce((a, b) => a + b.count, 0);
    els.skillCountSub.textContent = `${skills.length} 个技能 · ${skillTot} 次加载`;
    charts.renderRankList(els.skillRankList, skills, {
      activeKey: uiState.skill,
      emptyText: '暂无技能加载记录',
      searchQuery: uiState.skillSearch,
      sortBy: uiState.skillSort,
      onSelect: (name) => {
        uiState.skill = uiState.skill === name ? '' : name;
        loadAnalytics();
      },
    });

    const tools = ins.tools || [];
    const toolTot = tools.reduce((a, b) => a + b.count, 0);
    els.toolCountSub.textContent = `${tools.length} 个工具 · ${toolTot} 次调用`;
    charts.renderRankList(els.toolRankList, tools, {
      activeKey: uiState.tool,
      emptyText: '暂无工具调用记录',
      searchQuery: uiState.toolSearch,
      sortBy: uiState.toolSort,
      onSelect: (name) => {
        uiState.tool = uiState.tool === name ? '' : name;
        loadAnalytics();
      },
    });

    const cmds = ins.commands || [];
    const cmdTot = cmds.reduce((a, b) => a + b.count, 0);
    els.cmdCountSub.textContent = `${cmds.length} 个程序 · ${cmdTot} 次执行`;
    charts.renderRankList(els.cmdRankList, cmds, {
      activeKey: uiState.command,
      emptyText: '暂无命令执行记录',
      searchQuery: uiState.cmdSearch,
      sortBy: uiState.cmdSort,
      onSelect: (name) => {
        uiState.command = uiState.command === name ? '' : name;
        loadAnalytics();
      },
    });

    const workspaces = ins.workspaces || [];
    els.workspacePills.textContent = '';
    const allWsBtn = document.createElement('button');
    allWsBtn.type = 'button';
    allWsBtn.className = `ws-pill${!uiState.workspace ? ' active' : ''}`;
    allWsBtn.textContent = `全部 ${(ins.sessionCards || []).length}`;
    allWsBtn.addEventListener('click', () => {
      uiState.workspace = '';
      loadAnalytics();
    });
    els.workspacePills.appendChild(allWsBtn);

    for (const ws of workspaces) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ws-pill${uiState.workspace === ws.name ? ' active' : ''}`;
      btn.textContent = `${ws.name} ${ws.count}`;
      btn.addEventListener('click', () => {
        uiState.workspace = uiState.workspace === ws.name ? '' : ws.name;
        loadAnalytics();
      });
      els.workspacePills.appendChild(btn);
    }

    const cards = ins.sessionCards || [];
    els.sessionsTitle.textContent = `会话 (${cards.length})`;
    els.sessionsCardsGrid.textContent = '';

    if (!cards.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.style.gridColumn = '1 / -1';
      empty.textContent = '当前筛选条件下暂无匹配会话';
      els.sessionsCardsGrid.appendChild(empty);
      return;
    }

    for (const c of cards) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'session-card';
      card.title = '点击查看当前上下文与时间线';
      card.addEventListener('click', () => {
        window.__agyModalSetView('session', c.conversationId);
      });

      const head = document.createElement('div');
      head.className = 'session-card-head';
      const title = document.createElement('div');
      title.className = 'session-card-title';
      title.textContent = c.title || c.conversationId;
      const timeBox = document.createElement('div');
      timeBox.className = 'session-card-time';
      timeBox.textContent = `${c.lastActiveRel}\n${c.lastActiveDate || ''}`;
      timeBox.style.whiteSpace = 'pre';
      head.append(title, timeBox);

      const badges = document.createElement('div');
      badges.className = 'session-card-badges';
      const wsTag = document.createElement('span');
      wsTag.className = 'ws-badge';
      wsTag.textContent = c.workspace || 'default-workspace';
      const mdlTag = document.createElement('span');
      mdlTag.className = 'ws-badge';
      mdlTag.textContent = c.primaryModelDisplay || '';
      badges.append(wsTag, mdlTag);

      const mid = document.createElement('div');
      mid.className = 'session-card-mid';
      const ringBox = document.createElement('div');
      const pct = Number(c.contextPct || 0);
      const ringColor = pct >= 85 ? '#f43f5e' : pct >= 60 ? '#f59e0b' : '#14b8a6';
      charts.renderDonut(ringBox, {
        size: 54,
        stroke: 6,
        centerMain: c.contextUsed > 0 ? formatTokens(c.contextUsed) : '0',
        centerSub: c.contextUsed > 0 ? `${pct.toFixed(0)}%` : '',
        segments: [
          { value: Math.max(0, c.contextUsed), color: ringColor },
          { value: Math.max(1, c.contextLimit - c.contextUsed), color: 'var(--chart-track, rgba(255,255,255,0.06))' },
        ],
      });

      const stats = document.createElement('div');
      stats.className = 'session-card-stats';
      const r1 = document.createElement('div');
      r1.className = 'session-stat-row';
      r1.append(
        Object.assign(document.createElement('span'), { textContent: '轮次 / 步数' }),
        Object.assign(document.createElement('span'), { textContent: `${c.turns} 轮 ${c.steps} 步` }),
      );
      const r2 = document.createElement('div');
      r2.className = 'session-stat-row';
      r2.append(
        Object.assign(document.createElement('span'), { textContent: 'Token 总用量' }),
        Object.assign(document.createElement('span'), { textContent: formatTokens(c.totalTokens) }),
      );
      const r3 = document.createElement('div');
      r3.className = 'session-stat-row';
      r3.append(
        Object.assign(document.createElement('span'), { textContent: '缓存命中率' }),
        Object.assign(document.createElement('span'), { textContent: `${formatPct1(normPct(c.cacheRate))}%` }),
      );
      stats.append(r1, r2, r3);
      if (Number(c.estimatedCostUsd || 0) > 0) {
        const r4 = document.createElement('div');
        r4.className = 'session-stat-row';
        const costSpan = document.createElement('span');
        costSpan.className = 'cost-badge';
        costSpan.textContent = `约 ${formatUsd(c.estimatedCostUsd)}`;
        r4.append(
          Object.assign(document.createElement('span'), { textContent: '估算费用' }),
          costSpan,
        );
        stats.appendChild(r4);
      }
      mid.append(ringBox, stats);

      const foot = document.createElement('div');
      foot.className = 'session-card-foot';
      foot.textContent = c.lastMessage ? `最后消息: ${c.lastMessage}` : `主 ${c.mainTurns} · 子代理 ${c.subagentTurns} 轮`;

      card.append(head, badges, mid, foot);
      els.sessionsCardsGrid.appendChild(card);
    }
  }

  function renderSessionView(data) {
    const charts = window.AgyCharts;
    const sess = data.session || {};
    const kpi = data.kpi || {};
    const timing = data.timing || {};

    els.sKpiCtx.textContent = formatTokens(sess.contextUsed);
    els.sKpiCtxSub.textContent = `窗口 ${formatTokens(sess.contextLimit)} (${Number(sess.contextPct || 0).toFixed(1)}%)`;

    els.sKpiTokens.textContent = formatTokens(kpi.totalTokens);
    const sCostPart = Number(kpi.estimatedCostUsd || 0) > 0 ? ` · 约 ${formatUsd(kpi.estimatedCostUsd)}` : '';
    els.sKpiTokensSub.textContent = `主 ${kpi.mainTurns || 0} 轮 · 子代理 ${kpi.subagentTurns || 0} 轮${sCostPart}`;

    els.sKpiCache.textContent = `${formatPct1(normPct(kpi.cacheHitRate))}%`;
    renderCacheSavedBadge(els.sKpiCacheSaved, kpi.cacheSavedUsd);
    els.sKpiCacheSub.textContent = `命中 ${formatTokens(kpi.cacheReadTokens)}`;

    els.sKpiTiming.textContent = charts.formatDurationCompact(timing.activeTimeSec || 0);
    els.sKpiTimingSub.textContent = timing.decodeTps > 0 ? `${timing.decodeTps} tok/s · ${kpi.toolCallCount || 0} 次工具` : `${kpi.toolCallCount || 0} 次工具`;

    els.sessionCtxTitle.textContent = `当前上下文 (${formatTokens(sess.contextUsed)} / ${formatTokens(sess.contextLimit)})`;
    els.sessionCtxPct.textContent = `占用 ${Number(sess.contextPct || 0).toFixed(1)}%`;
    charts.renderContextBar(els.sessionContextBar, sess.composition, sess.contextUsed, sess.contextLimit);

    els.sessionCompactBadge.textContent =
      sess.compactedCount > 0 ? `共 ${(data.timeline || []).length} 步 · 已压缩 ×${sess.compactedCount}` : `共 ${(data.timeline || []).length} 步`;
    charts.renderSessionTimeline(els.sessionTimelineChart, data.timeline || []);

    const calls = data.calls || {};
    const items = Array.isArray(calls.items) ? calls.items : [];
    const totalPages = Math.max(1, Number(calls.totalPages || 1));
    const curPage = Math.max(1, Math.min(totalPages, Number(calls.page || uiState.page)));
    uiState.page = curPage;

    els.sessionCallsTitle.textContent = `调用明细 (${calls.total || 0})`;
    els.sessionCallsMeta.textContent = `每页 ${calls.pageSize || 10} 条`;
    els.sPageIndicator.textContent = `${curPage} / ${totalPages}`;
    els.sPrevPageBtn.disabled = curPage <= 1;
    els.sNextPageBtn.disabled = curPage >= totalPages;

    els.sessionCallsHead.textContent = '';
    els.sessionCallsHead.appendChild(makeHeaderRow([
      { label: '时间', width: '18%' },
      { label: '类型', width: '12%' },
      { label: '总消耗', width: '12%', right: true },
      { label: '缓存率', width: '10%', right: true },
      { label: '新输入 / 缓存 / 输出', width: '24%', right: true },
      { label: '工具', width: '24%' },
    ]));

    els.sessionCallsBody.textContent = '';
    els.sessionCallsEmpty.classList.toggle('hidden', items.length > 0);
    for (const c of items) {
      const tr = document.createElement('tr');
      const ioText = `${formatTokens(c.inputTokens)} / ${formatTokens(c.cacheReadTokens)} / ${formatTokens(c.outputTokens)}`;
      const toolList = Array.isArray(c.tools) ? c.tools : [];
      const toolsText = toolList.length ? toolList.join(', ') : '—';
      tr.append(
        makeCell(c.time || '--', { className: 'cell-muted' }),
        makeCell(c.isSubagent ? '子代理' : '主会话', { className: c.isSubagent ? 'cell-strong' : 'cell-muted' }),
        makeCell(formatTokens(c.totalTokens), { className: 'num-right cell-strong' }),
        makeCell(`${formatPct1(normPct(c.cacheRate))}%`, { className: cacheRateClass(c.cacheRate) }),
        makeCell(ioText, { className: 'num-right cell-muted', title: ioText }),
        makeCell(toolsText, { className: 'cell-muted', title: toolsText }),
      );
      els.sessionCallsBody.appendChild(tr);
    }
  }

  function applyStudioViewState() {
    renderHeader(lastData);
    els.insightsView.classList.add('hidden');
    els.sessionView.classList.add('hidden');
    els.classicView.classList.add('hidden');
    if (els.studioView) els.studioView.classList.remove('hidden');
    if (els.modalFooter) els.modalFooter.classList.add('hidden');
    window.AgyPetStudio?.mount(els.studioView);
  }

  function renderAnalytics(data, preserveScroll = false) {
    if (!data || typeof data !== 'object') return;
    const prevScrollTop = preserveScroll ? els.tableScroll.scrollTop : 0;
    const prevInsightsScroll = preserveScroll ? els.insightsView.scrollTop : 0;
    lastData = data;

    if (data.dateRange?.start && !els.customFromInput.value) {
      els.customFromInput.value = data.dateRange.start;
    }
    if (data.dateRange?.end && !els.customToInput.value) {
      els.customToInput.value = data.dateRange.end;
    }

    updateRangeControls();
    renderHeader(data);
    renderQuotaBanner(data);

    const showSession = uiState.view === 'session';
    const showStudio = uiState.view === 'overview' && uiState.overviewSubView === 'studio';
    const showInsights = uiState.view === 'overview' && uiState.overviewSubView === 'insights';
    const showClassic = !showSession && !showInsights && !showStudio;

    els.insightsView.classList.toggle('hidden', !showInsights);
    els.sessionView.classList.toggle('hidden', !showSession);
    els.classicView.classList.toggle('hidden', !showClassic);
    if (els.studioView) els.studioView.classList.toggle('hidden', !showStudio);

    const disclaimer = data.kpi?.costDisclaimer || '';
    if (els.costDisclaimerNote) els.costDisclaimerNote.textContent = disclaimer;
    if (els.modalFooter) els.modalFooter.classList.toggle('hidden', showStudio || !disclaimer);

    if (showStudio) {
      window.AgyPetStudio?.mount(els.studioView);
    } else if (showInsights) {
      renderInsightsView(data);
      els.insightsView.scrollTop = preserveScroll ? prevInsightsScroll : 0;
    } else if (showSession) {
      renderSessionView(data);
      if (!preserveScroll) els.sessionView.scrollTop = 0;
    } else {
      renderKpis(data);
      renderTopTools(data);
      renderTableTabsAndPagination(data);
      renderTable(data);
      els.tableScroll.scrollTop = preserveScroll ? prevScrollTop : 0;
    }

    if (calDrawerOpen) {
      syncCalibrateDrawerFields(data);
    }
  }

  async function loadAnalytics({ preserveScroll = false } = {}) {
    const seq = ++activeFetchSeq;
    syncUrl();
    try {
      const res = await apiFetch(buildAnalyticsUrl(), { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (seq !== activeFetchSeq) return;
      renderAnalytics(data, preserveScroll);
    } catch {}
  }

  async function refreshNow() {
    els.refreshBtn.classList.add('spinning');
    els.refreshBtn.disabled = true;
    try {
      await apiFetch('/api/refresh', { method: 'POST' });
      const tasks = [loadAnalytics({ preserveScroll: true }), syncThemeFromPetSettings()];
      if (uiState.view === 'overview' && uiState.overviewSubView === 'studio' && window.AgyPetStudio?.reload) {
        tasks.push(window.AgyPetStudio.reload());
      }
      await Promise.all(tasks);
    } catch {
    } finally {
      els.refreshBtn.classList.remove('spinning');
      els.refreshBtn.disabled = false;
    }
  }

  function buildMarkdownSummary(data) {
    if (!data || typeof data !== 'object') return '### GemiPulse 简报\n- 暂无可复制统计数据';
    const kpi = data.kpi || {};
    const ins = data.insights || {};
    const start = data.dateRange?.start || uiState.from || formatLocalYmd();
    const end = data.dateRange?.end || uiState.to || start;
    const spanText = start === end ? start : `${start} ~ ${end}`;
    const hitPct = formatPct1(normPct(kpi.cacheHitRate));
    const savedUsd = Number(kpi.cacheSavedUsd || 0);
    const savedPart = savedUsd > 0 ? `，已省 ~${formatUsd(savedUsd)}` : '';

    const lines = [
      `### GemiPulse 简报 (${spanText})`,
      `- **总 Token**: ${formatTokens(kpi.totalTokens)}（新输入 ${formatTokens(kpi.inputTokens)} · 缓存 ${formatTokens(kpi.cacheReadTokens)} · 输出 ${formatTokens(kpi.outputTokens)}）`,
      `- **参考费用**: ~${formatUsd(kpi.estimatedCostUsd)}（缓存命中 ${hitPct}%${savedPart}）`,
    ];

    const split = ins.agentSplit;
    const mTurns = Number(split?.mainTurns ?? kpi.mainTurns ?? 0);
    const sTurns = Number(split?.subagentTurns ?? kpi.subagentTurns ?? 0);
    const mTok = Number(split?.mainTokens || 0);
    const sTok = Number(split?.subagentTokens || 0);
    if (mTok + sTok > 0) {
      const mPct = Math.round((mTok / (mTok + sTok)) * 100);
      lines.push(`- **会话与代理**: ${Number(kpi.sessionCount || 0)} 会话 · ${Number(kpi.totalTurns || 0)} 轮（主代理 ${mPct}% · 子代理 ${100 - mPct}%）`);
    } else {
      lines.push(`- **会话与轮次**: ${Number(kpi.sessionCount || 0)} 会话 · ${Number(kpi.totalTurns || 0)} 轮（主 ${mTurns} · 子 ${sTurns}）`);
    }

    const models = Array.isArray(data.models) ? data.models.slice(0, 3) : [];
    if (models.length > 0) {
      const topStr = models
        .map((m, idx) => `${idx + 1}. ${m.modelDisplay || m.model} (${formatTokens(m.totalTokens)} · ~${formatUsd(m.estimatedCostUsd)})`)
        .join('；');
      lines.push(`- **Top 模型**: ${topStr}`);
    } else if (uiState.view === 'model' && (data.modelDisplay || uiState.model)) {
      lines.push(`- **当前模型**: ${data.modelDisplay || uiState.model}`);
    }

    const pools = uiState.view === 'model' && data.pool ? [data.pool] : getKnownPools(data);
    if (pools.length > 0) {
      const poolParts = pools.map((p) => {
        const isUsage = p.sourceMode === 'usage' || p.fiveHour?.remainingPct == null;
        const p5 = formatPct1(isUsage ? (p.fiveHour?.estimatedRemainingPct ?? 100) : p.fiveHour?.remainingPct);
        const p7 = formatPct1(isUsage ? (p.weekly?.estimatedRemainingPct ?? 100) : p.weekly?.remainingPct);
        const prefix = isUsage ? '估算余 ' : '余 ';
        const fc = resolvePoolForecast(p, data);
        const fcNote = fc?.willExhaustBeforeReset && fc.estExhaustHours != null
          ? ` (预计 ${fc.estExhaustHours.toFixed(1)}h 触顶)`
          : '';
        return `${p.name || p.id}: 5h ${prefix}${p5}% / 周${prefix}${p7}%${fcNote}`;
      });
      lines.push(`- **额度池状态**: ${poolParts.join(' ｜ ')}`);
    }

    return lines.join('\n');
  }

  async function writeClipboardText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {}
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }

  async function copySummaryReport() {
    if (!els.copyReportBtn) return;
    const md = buildMarkdownSummary(lastData);
    const ok = await writeClipboardText(md);
    if (!ok) return;
    clearTimeout(copyFeedbackTimer);
    els.copyReportBtn.classList.add('copied');
    if (els.copyReportIcon) els.copyReportIcon.textContent = '✓';
    if (els.copyReportLabel) els.copyReportLabel.textContent = '已复制';
    copyFeedbackTimer = setTimeout(() => {
      els.copyReportBtn.classList.remove('copied');
      if (els.copyReportIcon) els.copyReportIcon.textContent = '⎘';
      if (els.copyReportLabel) els.copyReportLabel.textContent = '复制简报';
    }, 1800);
  }

  function closeModal() {
    if (!isStandaloneModalPopup) return;
    const sent = postModalBridge({ action: 'closeModal' });
    if (!sent) {
      window.close();
    }
  }

  function setupHeaderDrag() {
    if (!isStandaloneModalPopup) return;
    let pointerId = null;
    let lastX = 0;
    let lastY = 0;

    els.modalHeader.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('button, input, select')) return;
      pointerId = e.pointerId;
      lastX = e.screenX;
      lastY = e.screenY;
      try { els.modalHeader.setPointerCapture(pointerId); } catch {}
    });

    els.modalHeader.addEventListener('pointermove', (e) => {
      if (pointerId !== e.pointerId) return;
      const deltaX = e.screenX - lastX;
      const deltaY = e.screenY - lastY;
      lastX = e.screenX;
      lastY = e.screenY;
      if (deltaX !== 0 || deltaY !== 0) {
        postModalBridge({ action: 'dragMove', deltaX, deltaY });
      }
    });

    const stop = (e) => {
      if (pointerId !== e.pointerId) return;
      pointerId = null;
      try {
        if (els.modalHeader.hasPointerCapture(e.pointerId)) {
          els.modalHeader.releasePointerCapture(e.pointerId);
        }
      } catch {}
    };

    els.modalHeader.addEventListener('pointerup', stop);
    els.modalHeader.addEventListener('pointercancel', stop);
  }

  async function submitModalCalibration(payload) {
    els.mCalSaveBtn.disabled = true;
    els.mCalResetBtn.disabled = true;
    els.mCalStatus.classList.remove('error');
    els.mCalStatus.textContent = '保存中...';

    try {
      const res = await apiFetch('/api/quota/calibrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
      els.mCalStatus.textContent = '已保存';
      await loadAnalytics({ preserveScroll: true });
      setTimeout(() => {
        if (els.mCalStatus.textContent === '已保存') els.mCalStatus.textContent = '';
      }, 1800);
    } catch (err) {
      els.mCalStatus.classList.add('error');
      els.mCalStatus.textContent = err.message || '保存失败';
    } finally {
      els.mCalSaveBtn.disabled = false;
      els.mCalResetBtn.disabled = false;
    }
  }

  function connectEvents() {
    if (isSidecarHost) {
      setInterval(() => {
        if (document.hidden) return;
        loadAnalytics({ preserveScroll: true });
      }, 5000);
      return;
    }

    let source = null;
    let reconnectTimer = null;

    function openStream() {
      if (source) {
        try { source.close(); } catch {}
      }
      source = new EventSource('/api/events');
      source.addEventListener('state', () => {
        clearTimeout(sseDebounce);
        sseDebounce = setTimeout(() => {
          loadAnalytics({ preserveScroll: true });
        }, 250);
      });
      source.addEventListener('pet-settings', () => {
        syncThemeFromPetSettings();
      });
      source.onerror = () => {
        try { source.close(); } catch {}
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(openStream, 3000);
      };
    }

    openStream();
  }

  // Event bindings
  if (els.themeSwitcher) {
    for (const btn of els.themeSwitcher.querySelectorAll('.theme-switch-btn')) {
      btn.addEventListener('click', () => {
        setThemeMode(btn.dataset.themeMode || 'system', { persist: true });
      });
    }
  }

  window.addEventListener('agy:refresh', () => {
    loadAnalytics({ preserveScroll: true });
    syncThemeFromPetSettings();
  });

  els.backOverviewBtn.addEventListener('click', () => {
    window.__agyModalSetView('overview');
  });

  els.modeInsightsBtn.addEventListener('click', () => {
    uiState.overviewSubView = 'insights';
    if (lastData && uiState.view === 'overview') {
      syncUrl();
      renderAnalytics(lastData, true);
    } else {
      window.__agyModalSetView('overview');
    }
  });

  els.modeModelsBtn.addEventListener('click', () => {
    uiState.overviewSubView = 'models';
    uiState.tab = 'models';
    if (lastData && uiState.view === 'overview') {
      syncUrl();
      renderAnalytics(lastData, false);
    } else {
      window.__agyModalSetView('overview', 'models');
    }
  });

  if (els.modeStudioBtn) {
    els.modeStudioBtn.addEventListener('click', () => {
      uiState.overviewSubView = 'studio';
      if (uiState.view === 'overview') {
        syncUrl();
        applyStudioViewState();
      } else {
        window.__agyModalSetView('studio');
      }
    });
  }

  if (els.dailyMetricSwitch) {
    for (const btn of els.dailyMetricSwitch.querySelectorAll('button')) {
      btn.addEventListener('click', () => {
        uiState.dailyMetric = btn.dataset.metric === 'cost' ? 'cost' : 'tokens';
        if (lastData && uiState.view === 'overview' && uiState.overviewSubView === 'insights') {
          renderDaily7dSection(lastData.insights, lastData);
        }
      });
    }
  }

  if (els.copyReportBtn) {
    els.copyReportBtn.addEventListener('click', copySummaryReport);
  }
  els.refreshBtn.addEventListener('click', refreshNow);
  els.closeBtn.addEventListener('click', closeModal);

  for (const pill of els.rangePills) {
    pill.addEventListener('click', () => {
      const nextRange = pill.dataset.range;
      uiState.range = nextRange;
      uiState.day = '';
      uiState.page = 1;
      if (nextRange === 'custom') {
        const today = lastData?.dateRange?.end || formatLocalYmd();
        if (!uiState.from) uiState.from = els.customFromInput.value || today;
        if (!uiState.to) uiState.to = els.customToInput.value || today;
        els.customFromInput.value = uiState.from;
        els.customToInput.value = uiState.to;
      }
      updateRangeControls();
      loadAnalytics();
    });
  }

  const onCustomDateChange = () => {
    uiState.day = '';
    uiState.from = els.customFromInput.value;
    uiState.to = els.customToInput.value;
    if (uiState.range === 'custom' && uiState.from && uiState.to) {
      uiState.page = 1;
      loadAnalytics();
    }
  };
  els.customFromInput.addEventListener('change', onCustomDateChange);
  els.customToInput.addEventListener('change', onCustomDateChange);

  for (const btn of els.tokenModeSeg.querySelectorAll('button')) {
    btn.addEventListener('click', () => {
      uiState.tokenMode = btn.dataset.tmode || 'category';
      for (const b of els.tokenModeSeg.querySelectorAll('button')) {
        b.classList.toggle('active', b === btn);
      }
      if (lastData && uiState.view === 'overview') renderInsightsView(lastData);
    });
  }

  function bindRankSort(segEl, stateKey) {
    for (const btn of segEl.querySelectorAll('button')) {
      btn.addEventListener('click', () => {
        uiState[stateKey] = btn.dataset.sort || 'count';
        for (const b of segEl.querySelectorAll('button')) {
          b.classList.toggle('active', b === btn);
        }
        if (lastData && uiState.view === 'overview') renderInsightsView(lastData);
      });
    }
  }
  bindRankSort(els.skillSortSeg, 'skillSort');
  bindRankSort(els.toolSortSeg, 'toolSort');
  bindRankSort(els.cmdSortSeg, 'cmdSort');

  els.skillSearch.addEventListener('input', () => {
    uiState.skillSearch = els.skillSearch.value;
    if (lastData && uiState.view === 'overview') renderInsightsView(lastData);
  });
  els.toolSearch.addEventListener('input', () => {
    uiState.toolSearch = els.toolSearch.value;
    if (lastData && uiState.view === 'overview') renderInsightsView(lastData);
  });
  els.cmdSearch.addEventListener('input', () => {
    uiState.cmdSearch = els.cmdSearch.value;
    if (lastData && uiState.view === 'overview') renderInsightsView(lastData);
  });

  let searchDebounce = null;
  els.sessionSearch.value = uiState.q;
  els.sessionSearch.addEventListener('input', () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      uiState.q = els.sessionSearch.value.trim();
      loadAnalytics({ preserveScroll: true });
    }, 220);
  });

  for (const btn of els.sessionSortSeg.querySelectorAll('button')) {
    btn.classList.toggle('active', btn.dataset.ssort === uiState.sort);
    btn.addEventListener('click', () => {
      uiState.sort = btn.dataset.ssort || 'recent';
      for (const b of els.sessionSortSeg.querySelectorAll('button')) {
        b.classList.toggle('active', b === btn);
      }
      loadAnalytics({ preserveScroll: true });
    });
  }

  const onPrevPage = () => {
    if (uiState.page > 1) {
      uiState.page -= 1;
      loadAnalytics();
    }
  };
  const onNextPage = () => {
    uiState.page += 1;
    loadAnalytics();
  };
  els.prevPageBtn.addEventListener('click', onPrevPage);
  els.nextPageBtn.addEventListener('click', onNextPage);
  els.sPrevPageBtn.addEventListener('click', onPrevPage);
  els.sNextPageBtn.addEventListener('click', onNextPage);

  if (els.mCalPlanTierSeg) {
    for (const btn of els.mCalPlanTierSeg.querySelectorAll('.cal-tier-btn')) {
      btn.addEventListener('click', () => {
        selectedPlanTier = btn.dataset.tier === 'pro' ? 'pro' : 'ultra';
        updatePlanTierUi();
      });
    }
  }

  if (els.mCalCustomBudgetToggle) {
    els.mCalCustomBudgetToggle.addEventListener('change', () => {
      if (els.mCalCustomBudgetToggle.checked) {
        customBudgetEdited = true;
      }
      toggleCustomBudgetInputs();
    });
  }

  const markCustomBudgetEdited = () => {
    customBudgetEdited = true;
    if (els.mCalCustomBudgetToggle && !els.mCalCustomBudgetToggle.checked) {
      els.mCalCustomBudgetToggle.checked = true;
      toggleCustomBudgetInputs();
    }
  };
  els.mCal5hBudgetUsd.addEventListener('input', markCustomBudgetEdited);
  els.mCal7dBudgetUsd.addEventListener('input', markCustomBudgetEdited);

  els.mCalPool.addEventListener('change', () => syncCalibrateDrawerFields(lastData, { resetCustomToggle: true }));
  els.mCalMode.addEventListener('change', toggleCalModeInputs);

  els.mCalCancelBtn.addEventListener('click', () => {
    calDrawerOpen = false;
    els.modalCalDrawer.classList.add('hidden');
    if (lastData) renderQuotaBanner(lastData);
  });

  els.mCalResetBtn.addEventListener('click', () => {
    customBudgetEdited = false;
    if (els.mCalCustomBudgetToggle) els.mCalCustomBudgetToggle.checked = false;
    toggleCustomBudgetInputs();
    submitModalCalibration({
      poolId: els.mCalPool.value || 'gemini',
      planTier: selectedPlanTier,
      mode: 'usage',
      resetToDefault: true,
    });
  });

  els.modalCalDrawer.addEventListener('submit', (e) => {
    e.preventDefault();
    const poolId = els.mCalPool.value || 'gemini';
    const mode = els.mCalMode.value;
    const defaults = getTierPoolDefaults(selectedPlanTier, poolId);

    if (mode === 'usage') {
      submitModalCalibration({ poolId, planTier: selectedPlanTier, mode: 'usage' });
    } else {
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
        fiveHourRemainingPct: Math.max(0, Math.min(100, Number(els.mCal5hPct.value || 100))),
        fiveHourResetAt: fiveResetAt,
        fiveHourResetInText: fiveResetText,
        weeklyRemainingPct: Math.max(0, Math.min(100, Number(els.mCal7dPct.value || 100))),
        weeklyResetAt: weekResetAt,
        weeklyResetInText: weekResetText,
      };
      // Only include custom USD budgets when explicitly toggled/edited, preserving two-point EMA self-learning!
      if (els.mCalCustomBudgetToggle?.checked && customBudgetEdited) {
        payload.fiveHourBudgetUsd = Math.max(1, Number(els.mCal5hBudgetUsd.value || defaults.fiveHour));
        payload.weeklyBudgetUsd = Math.max(5, Number(els.mCal7dBudgetUsd.value || defaults.weekly));
      }
      submitModalCalibration(payload);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (calDrawerOpen) {
        calDrawerOpen = false;
        els.modalCalDrawer.classList.add('hidden');
        if (lastData) renderQuotaBanner(lastData);
        return;
      }
      if (isStandaloneModalPopup) {
        closeModal();
      }
    }
  });

  window.__agyModalSetView = (view, target, subview) => {
    const effTarget = target || subview || '';
    if (view === 'studio' || (view === 'overview' && effTarget === 'studio')) {
      uiState.view = 'overview';
      uiState.overviewSubView = 'studio';
      uiState.model = '';
      uiState.session = '';
      uiState.page = 1;
      syncUrl();
      applyStudioViewState();
      if (!lastData) loadAnalytics();
      return;
    }
    if (view === 'model' && effTarget) {
      uiState.view = 'model';
      uiState.model = String(effTarget);
      uiState.session = '';
      uiState.tab = 'calls';
    } else if (view === 'session' && effTarget) {
      uiState.view = 'session';
      uiState.session = String(effTarget);
      uiState.model = '';
      uiState.tab = 'calls';
    } else {
      uiState.view = 'overview';
      if (effTarget === 'models' || effTarget === 'insights') {
        uiState.overviewSubView = effTarget;
      } else if (uiState.overviewSubView === 'studio') {
        uiState.overviewSubView = 'insights';
      }
      uiState.model = '';
      uiState.session = '';
      uiState.tab = 'models';
    }
    uiState.page = 1;
    if (view === 'overview') {
      uiState.tool = '';
    }
    loadAnalytics();
  };

  setupHeaderDrag();
  updateRangeControls();
  if (uiState.view === 'overview' && uiState.overviewSubView === 'studio') {
    applyStudioViewState();
  }
  syncThemeFromPetSettings();
  loadAnalytics();
  connectEvents();
})();
