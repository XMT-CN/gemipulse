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

  const modalBridge = resolveNativeBridge('modalBridge');
  const navPlatformRaw = String(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '').toLowerCase();
  const hostPlatformState = {
    isMac: /mac|darwin/.test(navPlatformRaw),
    isWindows: /win/.test(navPlatformRaw),
    fileManagerLabel: /win/.test(navPlatformRaw) ? '文件资源管理器' : (/mac|darwin/.test(navPlatformRaw) ? 'Finder' : '文件管理器'),
    shortcutMod: /mac|darwin/.test(navPlatformRaw) ? '⌘' : 'Ctrl+',
  };
  function syncPlatformFromServer(info) {
    const plat = String(info?.platform || info?.capabilities?.platform || '').toLowerCase();
    if (!plat) return;
    hostPlatformState.isMac = plat === 'darwin';
    hostPlatformState.isWindows = plat === 'win32';
    hostPlatformState.fileManagerLabel = info?.capabilities?.fileManagerLabel
      || (plat === 'darwin' ? 'Finder' : (plat === 'win32' ? '文件资源管理器' : '文件管理器'));
    hostPlatformState.shortcutMod = info?.capabilities?.shortcutMod || (plat === 'darwin' ? '⌘' : 'Ctrl+');
    applyPlatformShortcutLabels();
  }
  function applyPlatformShortcutLabels() {
    const closeShortcut = `${hostPlatformState.shortcutMod}W`;
    const backBtn = document.getElementById('backOverviewBtn');
    const closeBtn = document.getElementById('closeBtn');
    const closeKeyEl = document.getElementById('shortcutCloseKey');
    if (backBtn) backBtn.setAttribute('data-gtip', `返回 (${closeShortcut})`);
    if (closeBtn) closeBtn.setAttribute('data-gtip', `关闭面板 (${closeShortcut})`);
    if (closeKeyEl) closeKeyEl.textContent = closeShortcut;
  }
  applyPlatformShortcutLabels();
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
      label: 'Ultra 20x',
      gemini: { fiveHour: 455, weekly: 1110 },
      claudeGpt: { fiveHour: 30, weekly: 55 },
    },
    ultra5x: {
      label: 'Ultra 5x',
      gemini: { fiveHour: 147, weekly: 635 },
      claudeGpt: { fiveHour: 10, weekly: 19 },
    },
    pro: {
      label: 'Pro',
      gemini: { fiveHour: 45, weekly: 190 },
      claudeGpt: { fiveHour: 3, weekly: 5.5 },
    },
  };

  function normalizeTierUi(raw) {
    if (raw === 'pro' || raw === 'ultra5x' || raw === 'ultra') return raw;
    return 'ultra';
  }

  function tierLabelUi(raw) {
    return (PLAN_TIER_USD_HINTS[normalizeTierUi(raw)] || PLAN_TIER_USD_HINTS.ultra).label;
  }

  const ANOMALY_META = {
    slow_ttft: { label: '慢首字', cls: 'warn' },
    low_cache: { label: '低缓存', cls: 'warn' },
    high_cost: { label: '高消耗', cls: 'danger' },
    long_ctx: { label: '>200K', cls: 'info' },
    compressed: { label: '压缩', cls: 'purple' },
  };

  const RANK_COLORS = ['#3b82f6', '#10b981', '#8b5cf6', '#f59e0b', '#ec4899', '#14b8a6', '#6366f1'];

  function getTierPoolDefaults(planTier, poolId) {
    const tierKey = normalizeTierUi(planTier);
    const preset = PLAN_TIER_USD_HINTS[tierKey] || PLAN_TIER_USD_HINTS.ultra;
    return preset[poolId] || preset.gemini;
  }

  const clientAnalyticsCache = new Map();
  const CLIENT_ANALYTICS_CACHE_TTL_MS = 8000;
  const CLIENT_ANALYTICS_CACHE_MAX = 16;

  function clearClientAnalyticsCache() {
    clientAnalyticsCache.clear();
  }

  function putClientAnalyticsCache(key, data) {
    if (!key || !data || typeof data !== 'object') return;
    if (clientAnalyticsCache.has(key)) clientAnalyticsCache.delete(key);
    clientAnalyticsCache.set(key, { ts: Date.now(), data });
    if (clientAnalyticsCache.size > CLIENT_ANALYTICS_CACHE_MAX) {
      const oldest = clientAnalyticsCache.keys().next().value;
      clientAnalyticsCache.delete(oldest);
    }
  }

  function apiFetch(url, opts) {
    const method = String(opts?.method || 'GET').toUpperCase();
    if (
      method === 'POST' &&
      typeof url === 'string' &&
      (url.startsWith('/api/refresh') ||
        url.startsWith('/api/quota/calibrate') ||
        url.startsWith('/api/settings/import'))
    ) {
      clearClientAnalyticsCache();
    }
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

  function formatUsdCompactKpi(val) {
    const num = Number(val || 0);
    if (!Number.isFinite(num) || num <= 0) return '$0.00';
    if (num >= 100_000) return `$${(num / 1000).toFixed(0)}K`;
    if (num >= 10_000) return `$${(num / 1000).toFixed(1)}K`;
    if (num >= 1000) return `$${(num / 1000).toFixed(2)}K`;
    if (num >= 100) return `$${Math.round(num)}`;
    return formatUsd(num);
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

  function setTip(el, spec) {
    if (!el) return;
    if (window.AgyCharts?.setElementTooltip) {
      window.AgyCharts.setElementTooltip(el, spec);
      return;
    }
    if (el.hasAttribute?.('title')) el.removeAttribute('title');
    if (!spec) {
      if (el.dataset) delete el.dataset.gtip;
      delete el.__gtip;
      return;
    }
    if (typeof spec === 'string') {
      el.dataset.gtip = spec;
    } else {
      el.__gtip = spec;
      el.dataset.gtipRich = '1';
    }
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

  function ratioToPct(rate) {
    const n = Number(rate);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(100, n * 100));
  }

  function clampPct(pct) {
    const n = Number(pct);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(100, n));
  }

  function resolveStepCachePct(step) {
    if (!step || typeof step !== 'object') return 0;
    if (step.cacheHitPct !== undefined && step.cacheHitPct !== null) {
      return clampPct(step.cacheHitPct);
    }
    return ratioToPct(step.cacheRate ?? step.cacheHitRate ?? 0);
  }

  function resolveRoiHitPct(roi, kpi, fallbackObj = null) {
    if (roi?.cacheHitRatioPct !== undefined && roi?.cacheHitRatioPct !== null) {
      return clampPct(roi.cacheHitRatioPct);
    }
    if (kpi?.cacheHitRate !== undefined && kpi?.cacheHitRate !== null) {
      return ratioToPct(kpi.cacheHitRate);
    }
    if (fallbackObj?.cacheHitPct !== undefined && fallbackObj?.cacheHitPct !== null) {
      return clampPct(fallbackObj.cacheHitPct);
    }
    return ratioToPct(fallbackObj?.cacheHitRate ?? fallbackObj?.cacheRate ?? 0);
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

  // 0.4% anti-jitter display hysteresis map
  const hysteresisCache = new Map();
  let lastModalAccountKey = null;
  let lastModalAnchorSig = '';

  function applyDisplayHysteresis(key, nextPct, deadband = 0.4) {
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

  function buildModalAnchorSignature(data) {
    const pools = getKnownPools(data);
    const parts = [data?.planTier || ''];
    for (const p of pools) {
      if (!p || typeof p !== 'object') continue;
      parts.push(
        `${p.id || ''}:${p.sourceMode || ''}:${p.fiveHour?.calibratedAt || ''}:${p.fiveHour?.anchoredAtRemainingPct ?? ''}:${p.weekly?.calibratedAt || ''}:${p.weekly?.anchoredAtRemainingPct ?? ''}`
      );
    }
    return parts.join('|');
  }

  function formatDurationAgeShortZh(ageMs) {
    if (!Number.isFinite(ageMs) || ageMs < 0) return '';
    const mins = Math.round(ageMs / 60_000);
    if (mins < 1) return '刚刚';
    if (mins < 60) return `${mins}m前`;
    const hrs = ageMs / 3600_000;
    if (hrs < 24) return `${hrs.toFixed(1).replace(/\.0$/, '')}h前`;
    return `${Math.floor(hrs / 24)}d前`;
  }

  function getWindowAnchorAgeMs(w) {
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

  function formatModalAnchorAgeShortZh(pool) {
    if (!pool || typeof pool !== 'object') return '';
    let minAgeMs = Math.min(getWindowAnchorAgeMs(pool.fiveHour), getWindowAnchorAgeMs(pool.weekly));
    if (!Number.isFinite(minAgeMs) && pool.trustMeta?.anchorAgeMs != null && Number.isFinite(Number(pool.trustMeta.anchorAgeMs))) {
      minAgeMs = Math.max(0, Number(pool.trustMeta.anchorAgeMs));
    }
    if (!Number.isFinite(minAgeMs)) return '';
    return formatDurationAgeShortZh(minAgeMs);
  }

  function formatAnchorSourceShortZh(rawSrc) {
    const lower = String(rawSrc || '').trim().toLowerCase();
    if (lower.includes('mgy')) return 'mgy';
    if (lower.includes('swarm') || lower.includes('passive')) return 'Swarm';
    if (lower.includes('ocr') || lower.includes('clipboard') || lower.includes('vision')) return 'OCR';
    if (lower.includes('skill') || lower.includes('cli')) return 'CLI';
    return '校准';
  }

  function buildModalPoolPrecisionMeta(pool, data) {
    if (!pool || typeof pool !== 'object') {
      return { isLearned: false, isManual: false, isPassiveSwarm: false, isMgyLive: false, freshnessLabel: '', subtitleText: '', tooltip: '' };
    }
    const isCalibrated = pool.sourceMode === 'calibrated';
    const fiveSrc = pool.fiveHour?.budgetSource || (pool.fiveHour?.customBudgetUsd ? 'manual' : 'preset');
    const weekSrc = pool.weekly?.budgetSource || (pool.weekly?.customBudgetUsd ? 'manual' : 'preset');
    const isManual = fiveSrc === 'manual' || weekSrc === 'manual';
    const isLearned = !isManual && (fiveSrc === 'learned' || weekSrc === 'learned');
    const learnedWin = fiveSrc === 'learned' ? pool.fiveHour : (weekSrc === 'learned' ? pool.weekly : null);

    const fiveRawSource = String(
      pool.fiveHour?.anchorSource ||
      pool.fiveHour?.calibrationSource ||
      pool.fiveHour?.source ||
      ''
    ).trim();
    const weekRawSource = String(
      pool.weekly?.anchorSource ||
      pool.weekly?.calibrationSource ||
      pool.weekly?.source ||
      ''
    ).trim();
    const rawSource = String(
      fiveRawSource ||
      weekRawSource ||
      pool.anchorSource ||
      pool.calibrationSource ||
      data?.lastCalibrationSource ||
      ''
    ).trim();
    const lowerSource = rawSource.toLowerCase();
    const isMgyLive = isCalibrated && (lowerSource.includes('mgy') || pool.trustMeta?.mode === 'mgy_live_sync');
    const isPassiveSwarm = isCalibrated && !isMgyLive && (lowerSource.includes('swarm') || lowerSource.includes('passive'));
    const sourceLabel = isMgyLive
      ? 'mgy 实时对齐'
      : (isPassiveSwarm
          ? 'Swarm 自动对齐'
          : (lowerSource.includes('ocr') || lowerSource.includes('clipboard') || lowerSource.includes('vision')
              ? 'OCR 自动对齐'
              : (lowerSource.includes('skill') || lowerSource.includes('cli') ? 'CLI 同步' : '官方校准')));
    const fiveAgeMs = isCalibrated ? getWindowAnchorAgeMs(pool.fiveHour) : Infinity;
    const weekAgeMs = isCalibrated ? getWindowAnchorAgeMs(pool.weekly) : Infinity;
    const showSplitFreshness =
      isCalibrated &&
      Number.isFinite(fiveAgeMs) &&
      Number.isFinite(weekAgeMs) &&
      (weekAgeMs - fiveAgeMs >= 2 * 3600_000 || (Boolean(pool.weekly?.stale) && !pool.fiveHour?.stale));
    const ageShort = isCalibrated ? formatModalAnchorAgeShortZh(pool) : '';
    const freshnessLabel = showSplitFreshness
      ? `5h ${formatDurationAgeShortZh(fiveAgeMs)}${formatAnchorSourceShortZh(fiveRawSource || rawSource)} · 周 ${formatDurationAgeShortZh(weekAgeMs)}${formatAnchorSourceShortZh(weekRawSource || rawSource)}`
      : (ageShort ? `${ageShort}${sourceLabel}` : '');

    const subParts = [];
    if (freshnessLabel) subParts.push(freshnessLabel);
    if (isLearned) {
      const rmse = learnedWin?.wlsRmsePct != null && Number.isFinite(Number(learnedWin.wlsRmsePct))
        ? Number(learnedWin.wlsRmsePct)
        : null;
      subParts.push(rmse !== null ? `WLS 自学习 · RMSE ${rmse.toFixed(1)}%` : 'WLS 自学习');
    } else if (isManual) {
      subParts.push('手动预算');
    } else {
      subParts.push('quota_v3 档位预设');
    }

    const tipParts = [];
    if (freshnessLabel) tipParts.push(`锚点新鲜度：${freshnessLabel}`);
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
      const wlsParts = ['quota_v3 贝叶斯 WLS 自学习'];
      if (samples > 0) wlsParts.push(`${samples}跨度`);
      if (cumDp !== null) wlsParts.push(`累计 ${cumDp.toFixed(1)}%`);
      if (rmse !== null) wlsParts.push(`RMSE ${rmse.toFixed(1)}%`);
      tipParts.push(wlsParts.join(' · '));
    } else if (isManual) {
      tipParts.push('手动覆盖预算（quota_v3 模型/缓存/档位加权）');
    } else {
      tipParts.push('quota_v3 模型家族 + 0.5x 缓存读 + 推理档位加权（累计观测 >= 6% 自动启用 WLS 自学习）');
    }
    if (b5 > 0 || b7 > 0) {
      const rawEq = Number(pool.carpool?.estimatedRawWeeklyBudgetUsd || 0);
      tipParts.push(
        rawEq > 0
          ? `本周总容量约 ~$${Math.round(rawEq)}`
          : `预算参考：5h $${Math.round(b5)} / 周 $${Math.round(b7)}`
      );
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
      isMgyLive,
      isPassiveSwarm,
      freshnessLabel,
      subtitleText: subParts.join(' · '),
      tooltip: tipParts.join(' · '),
    };
  }

  function resolveAccountMeta(data) {
    if (!data || typeof data !== 'object') return null;
    if (data.account && typeof data.account === 'object') return data.account;
    if (data.quota?.account && typeof data.quota.account === 'object') return data.quota.account;
    const pools = getKnownPools(data);
    if (pools.account && typeof pools.account === 'object') return pools.account;
    for (const p of pools) {
      if (p?.account && typeof p.account === 'object') return p.account;
    }
    return null;
  }

  function ensureInlineAccountBadge(id, titleEl) {
    if (!titleEl) return null;
    let badge = document.getElementById(id);
    if (!badge) {
      badge = document.createElement('span');
      badge.id = id;
      badge.className = 'account-pill hidden gp-sensitive';
      titleEl.appendChild(badge);
    }
    return badge;
  }

  function syncModalAccountBadges(data) {
    const account = resolveAccountMeta(data);
    const nextKey = account?.key || null;
    const nextAnchorSig = buildModalAnchorSignature(data);
    if (
      (lastModalAccountKey !== null && nextKey !== lastModalAccountKey) ||
      (lastModalAnchorSig && nextAnchorSig !== lastModalAnchorSig)
    ) {
      hysteresisCache.clear();
    }
    lastModalAccountKey = nextKey;
    lastModalAnchorSig = nextAnchorSig;

    const label = typeof account?.label === 'string' ? account.label.trim() : '';
    const tooltip = label
      ? (account?.switchedAt ? `当前账号：${label}（切换于 ${account.switchedAt}）` : `当前账号：${label}`)
      : '';

    const liveTitle = document.querySelector('#liveQuotaCard .dsh-card-title');
    const calTitle = document.querySelector('#settingsCalPane .switch-acct-card .dsh-card-title');
    for (const [id, hostEl] of [['modalQuotaAccountBadge', liveTitle], ['calAccountBadge', calTitle]]) {
      const badge = ensureInlineAccountBadge(id, hostEl);
      if (!badge) continue;
      if (label) {
        badge.textContent = label;
        setTip(badge, tooltip);
        badge.classList.remove('hidden');
      } else {
        badge.textContent = '';
        setTip(badge, null);
        badge.classList.add('hidden');
      }
    }

    const pools = getKnownPools(data);
    const poolDriftSync = pools.find((p) => p?.driftSync && typeof p.driftSync === 'object')?.driftSync || null;
    const needsCal = Boolean(
      account?.needsCalibration ||
      data?.driftSync?.needsCalibration ||
      data?.quota?.driftSync?.needsCalibration ||
      poolDriftSync?.needsCalibration
    );
    if (els.settingsCalPane) {
      let calBanner = document.getElementById('calAutoSwitchBanner');
      if (!calBanner && needsCal) {
        calBanner = document.createElement('div');
        calBanner.id = 'calAutoSwitchBanner';
        calBanner.className = 'acct-switch-banner is-needs-cal';
        const txt = document.createElement('span');
        txt.className = 'acct-switch-text';
        calBanner.appendChild(txt);
        els.settingsCalPane.insertBefore(calBanner, els.settingsCalPane.firstChild);
      }
      if (calBanner) {
        calBanner.classList.toggle('hidden', !needsCal);
        const txtEl = calBanner.querySelector('.acct-switch-text');
        if (txtEl && needsCal) {
          txtEl.textContent = label
            ? `检测到账号切换（${label}），请确认上方套餐档位并粘贴 / 截屏 View Usage 对齐`
            : '检测到账号切换，请确认上方套餐档位并粘贴 / 截屏 View Usage 对齐';
        }
      }
    }
    return { account, needsCal };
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
    kpiCacheTile: document.getElementById('kpiCacheTile'),
    kpiCacheSaved: document.getElementById('kpiCacheSaved'),
    kpiCacheRoiSub: document.getElementById('kpiCacheRoiSub'),
    kpiSessionCost: document.getElementById('kpiSessionCost'),
    kpiSessionCtxSub: document.getElementById('kpiSessionCtxSub'),
    liveContextCard: document.getElementById('liveContextCard'),
    liveCtxCompressedPill: document.getElementById('liveCtxCompressedPill'),
    liveCtxCacheBadge: document.getElementById('liveCtxCacheBadge'),
    liveCtxTokensText: document.getElementById('liveCtxTokensText'),
    liveCtxPctBadge: document.getElementById('liveCtxPctBadge'),
    liveContextBarHost: document.getElementById('liveContextBarHost'),
    jumpCalibrateBtn: document.getElementById('jumpCalibrateBtn'),
    quotaTrustSubtitle: document.getElementById('quotaTrustSubtitle'),
    quotaCarpoolBadge: document.getElementById('quotaCarpoolBadge'),
    copyCarpoolReportBtn: document.getElementById('copyCarpoolReportBtn'),
    quotaSwitchBanner: document.getElementById('quotaSwitchBanner'),
    quotaAnomalyBanner: document.getElementById('quotaAnomalyBanner'),
    quickSwitchAccountBtn: document.getElementById('quickSwitchAccountBtn'),
    quickBannerCalBtn: document.getElementById('quickBannerCalBtn'),
    quotaPoolsHost: document.getElementById('quotaPoolsHost'),
    liveTreeMeta: document.getElementById('liveTreeMeta'),
    liveAgentTreeHost: document.getElementById('liveAgentTreeHost'),

    // Tab 2: Analytics (Plan B Compact Bento)
    rangeBar: document.getElementById('rangeBar'),
    rangePills: Array.from(document.querySelectorAll('.range-pill')),
    rangeSpanBadge: document.getElementById('rangeSpanBadge'),
    customDateBox: document.getElementById('customDateBox'),
    customFromInput: document.getElementById('customFromInput'),
    customToInput: document.getElementById('customToInput'),
    poolFilterSeg: document.getElementById('poolFilterSeg'),
    clientSourceSeg: document.getElementById('clientSourceSeg'),
    analyticsActiveChips: document.getElementById('analyticsActiveChips'),
    aKpiTokens: document.getElementById('aKpiTokens'),
    aKpiTokensSub: document.getElementById('aKpiTokensSub'),
    aKpiCostCell: document.getElementById('aKpiCostCell'),
    aKpiCost: document.getElementById('aKpiCost'),
    aKpiCostSub: document.getElementById('aKpiCostSub'),
    aKpiPlanRoiBar: document.getElementById('aKpiPlanRoiBar'),
    aKpiPlanRoiText: document.getElementById('aKpiPlanRoiText'),
    aKpiPlanRoiPill: document.getElementById('aKpiPlanRoiPill'),
    aKpiRoiCell: document.getElementById('aKpiRoiCell'),
    aKpiRoi: document.getElementById('aKpiRoi'),
    aKpiRoiSub: document.getElementById('aKpiRoiSub'),
    cacheMissDiagCard: document.getElementById('cacheMissDiagCard'),
    cacheMissDiagSub: document.getElementById('cacheMissDiagSub'),
    cacheMissDiagBadge: document.getElementById('cacheMissDiagBadge'),
    cacheMissDiagHost: document.getElementById('cacheMissDiagHost'),
    aKpiCalls: document.getElementById('aKpiCalls'),
    aKpiSessions: document.getElementById('aKpiSessions'),
    aKpiTtft: document.getElementById('aKpiTtft'),
    agentSplitStrip: document.getElementById('agentSplitStrip'),
    agentSplitText: document.getElementById('agentSplitText'),
    agentSplitMeta: document.getElementById('agentSplitMeta'),
    agentSplitMainBar: document.getElementById('agentSplitMainBar'),
    agentSplitSubBar: document.getElementById('agentSplitSubBar'),
    adaptiveTrendTitle: document.getElementById('adaptiveTrendTitle'),
    adaptiveTrendSub: document.getElementById('adaptiveTrendSub'),
    trendMetricSeg: document.getElementById('trendMetricSeg'),
    adaptiveTrendChart: document.getElementById('adaptiveTrendChart'),
    tokenDonutSub: document.getElementById('tokenDonutSub'),
    tokenModeSeg: document.getElementById('tokenModeSeg'),
    tokenDonut: document.getElementById('tokenDonut'),
    tokenBreakdown: document.getElementById('tokenBreakdown'),
    timingTps: document.getElementById('timingTps'),
    timingDonut: document.getElementById('timingDonut'),
    timingBreakdown: document.getElementById('timingBreakdown'),
    monthlyMetricSeg: document.getElementById('monthlyMetricSeg'),
    monthlyStackedChart: document.getElementById('monthlyStackedChart'),
    heatmap8wSub: document.getElementById('heatmap8wSub'),
    heatmap8wChart: document.getElementById('heatmap8wChart'),
    rankDimSeg: document.getElementById('rankDimSeg'),
    rankMetricSeg: document.getElementById('rankMetricSeg'),
    rankingListHost: document.getElementById('rankingListHost'),
    behaviorTabSeg: document.getElementById('behaviorTabSeg'),
    behaviorSortSeg: document.getElementById('behaviorSortSeg'),
    behaviorCountSub: document.getElementById('behaviorCountSub'),
    behaviorSearch: document.getElementById('behaviorSearch'),
    behaviorRankList: document.getElementById('behaviorRankList'),
    sessionsSection: document.getElementById('sessionsSection'),
    sessionsTitle: document.getElementById('sessionsTitle'),
    sessionSearch: document.getElementById('sessionSearch'),
    sessionSortSeg: document.getElementById('sessionSortSeg'),
    workspacePills: document.getElementById('workspacePills'),
    sessionsCardsGrid: document.getElementById('sessionsCardsGrid'),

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
    stepsCapFooter: document.getElementById('stepsCapFooter'),
    loessMetricSeg: document.getElementById('loessMetricSeg'),
    loessChartHost: document.getElementById('loessChartHost'),

    // Tab 4: Settings
    settingsSubNav: document.getElementById('settingsSubNav'),
    settingsStudioPane: document.getElementById('settingsStudioPane'),
    settingsCalPane: document.getElementById('settingsCalPane'),
    settingsAppearancePane: document.getElementById('settingsAppearancePane'),
    studioMount: document.getElementById('studioMount'),
    switchPlanTierSeg: document.getElementById('switchPlanTierSeg'),
    switchAccountBtn: document.getElementById('switchAccountBtn'),
    switchAccountStatus: document.getElementById('switchAccountStatus'),
    pasteUsageInput: document.getElementById('pasteUsageInput'),
    pasteClipboardBtn: document.getElementById('pasteClipboardBtn'),
    pasteClearBtn: document.getElementById('pasteClearBtn'),
    pasteApplyBtn: document.getElementById('pasteApplyBtn'),
    pasteCalStatus: document.getElementById('pasteCalStatus'),
    pastePreviewBox: document.getElementById('pastePreviewBox'),
    carpoolSettingsCard: document.getElementById('carpoolSettingsCard'),
    carpoolStatusBadge: document.getElementById('carpoolStatusBadge'),
    carpoolEnabledToggle: document.getElementById('carpoolEnabledToggle'),
    carpoolConfigBody: document.getElementById('carpoolConfigBody'),
    carpoolSeatsSeg: document.getElementById('carpoolSeatsSeg'),
    carpoolWarnPctInput: document.getElementById('carpoolWarnPctInput'),
    carpoolSaveBtn: document.getElementById('carpoolSaveBtn'),
    carpoolPoolsMiniHost: document.getElementById('carpoolPoolsMiniHost'),
    carpoolSaveStatus: document.getElementById('carpoolSaveStatus'),
    carpoolCopyReportBtn: document.getElementById('carpoolCopyReportBtn'),
    carpoolResetCycleBtn: document.getElementById('carpoolResetCycleBtn'),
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
    sessionLoadingState: document.getElementById('sessionLoadingState'),
    sessionContentWrap: document.getElementById('sessionContentWrap'),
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
    sessionCompactBadge: document.getElementById('sessionCompactBadge'),
    sessionTimelineChart: document.getElementById('sessionTimelineChart'),
    sessionCallsCard: document.getElementById('sessionCallsCard'),
    sessionCallsTitle: document.getElementById('sessionCallsTitle'),
    sessionCallsMeta: document.getElementById('sessionCallsMeta'),
    sPrevPageBtn: document.getElementById('sPrevPageBtn'),
    sPageIndicator: document.getElementById('sPageIndicator'),
    sNextPageBtn: document.getElementById('sNextPageBtn'),
    sessionCallsBody: document.getElementById('sessionCallsBody'),
    sessionCallsEmpty: document.getElementById('sessionCallsEmpty'),
    modalToast: document.getElementById('modalToast'),
  };

  if (!isStandaloneModalPopup && els.closeBtn) {
    els.closeBtn.classList.add('hidden');
  }

  let toastTimer = null;
  function showToast(msg, { isError = false, duration = 2400 } = {}) {
    if (!els.modalToast || !msg) return;
    clearTimeout(toastTimer);
    els.modalToast.textContent = String(msg);
    els.modalToast.classList.toggle('is-error', Boolean(isError));
    els.modalToast.classList.remove('hidden');
    toastTimer = setTimeout(() => {
      els.modalToast?.classList.add('hidden');
    }, duration);
  }

  const COPY_ICON_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="4.5" width="7.5" height="9" rx="1.4"/><path d="M3.5 11.5V3.4A1.4 1.4 0 0 1 4.9 2h5.6"/></svg>';
  const CHECK_ICON_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 8.4l3.1 3.1 6.5-6.8"/></svg>';

  // =========================================================
  // STATE
  // =========================================================
  const urlParams = new URLSearchParams(window.location.search);
  const initialTabParam = urlParams.get('tab') || '';
  const initialViewParam = urlParams.get('view') || '';
  const initialSubParam = urlParams.get('subview') || '';
  const resolvedInitialTab = ['live', 'analytics', 'steps', 'settings'].includes(initialTabParam)
    ? initialTabParam
    : (initialViewParam === 'analytics' || initialSubParam === 'insights' || initialSubParam === 'analytics' || initialSubParam === 'models')
      ? 'analytics'
      : (initialViewParam === 'steps' || initialSubParam === 'steps')
        ? 'steps'
        : (['studio', 'calibration', 'appearance'].includes(initialSubParam) || initialViewParam === 'studio')
          ? 'settings'
          : 'live';
  const resolvedInitialSettingsSub = ['studio', 'calibration', 'appearance'].includes(initialSubParam)
    ? initialSubParam
    : 'studio';
  const uiState = {
    activeTab: resolvedInitialTab,
    sessionDrillId: initialViewParam === 'session' ? (urlParams.get('session') || '') : '',
    sessionPage: 1,
    sessionExpandedStepId: '',
    range: urlParams.get('range') || 'today',
    from: urlParams.get('from') || '',
    to: urlParams.get('to') || '',
    day: urlParams.get('day') || '',
    activeMonth: '',
    monthlyModelFilter: '',
    monthlyModelLabel: '',
    pool: 'all',
    clientSource: 'all',
    workspace: '',
    skill: '',
    tool: '',
    command: '',
    trendMetric: 'tokens',
    monthlyMetric: 'tokens',
    tokenMode: 'category',
    rankDim: 'models',
    rankMetric: 'tokens',
    behaviorTab: 'skills',
    behaviorSort: 'count',
    behaviorSearch: '',
    sessionSearch: '',
    sessionSort: 'recent',
    stepsSub: 'list',
    stepSearch: '',
    stepModel: urlParams.get('view') === 'model' ? (urlParams.get('model') || '') : '',
    stepAnomaly: '',
    expandedStepId: '',
    loessMetric: 'ttftVsContext',
    loessHiddenModels: new Set(),
    settingsSub: resolvedInitialSettingsSub,
    privacyBlur: false,
    uiScale: 1.0,
    tabScrollTop: { live: 0, analytics: 0, steps: 0, settings: 0 },
  };

  if (urlParams.get('view') === 'model' && uiState.stepModel) {
    uiState.activeTab = 'steps';
  }

  let lastData = null;
  let lastSessionData = null;
  let lastBrainStats = null;
  let lastDoctorData = null;
  let selectedPlanTier = 'ultra';
  let isPersistingPlanTier = false;
  let planTierRequestSeq = 0;
  let customBudgetEdited = false;
  let activeFetchSeq = 0;
  let activeFetchController = null;
  let activeFetchIndicatorTimer = null;
  const lastTabRenderSig = { live: '', analytics: '', steps: '', settings: '' };
  let lastAdaptiveTrendSig = '';
  let lastDonutsSig = '';
  let lastMonthlyChartSig = '';
  let lastHeatmap8wSig = '';
  let lastRankingSig = '';
  let lastBehaviorSig = '';
  let lastSessionsWallSig = '';
  let sseDebounce = null;
  let resetRefreshTimer = null;
  let pasteParseTimer = null;
  let sessionSearchTimer = null;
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
      setTip(els.privacyBlurBtn, on ? '关闭隐私打码模式' : '开启隐私打码模式（隐藏费用/路径/标题）');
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

  let lastChartRenderWidth = 0;
  let chartResizeTimer = null;
  function scheduleChartResizeRerender(width) {
    if (!Number.isFinite(width) || width < 180) return;
    if (lastChartRenderWidth > 0 && Math.abs(width - lastChartRenderWidth) < 24) return;
    lastChartRenderWidth = width;
    lastAdaptiveTrendSig = '';
    lastMonthlyChartSig = '';
    clearTimeout(chartResizeTimer);
    chartResizeTimer = setTimeout(() => {
      if (uiState.sessionDrillId && lastSessionData) {
        renderSessionDrillView(lastSessionData);
      } else if (lastData && (uiState.activeTab === 'analytics' || (uiState.activeTab === 'steps' && uiState.stepsSub === 'loess'))) {
        renderAllViews(lastData);
      }
    }, 100);
  }

  if (typeof ResizeObserver === 'function' && els.modalShell) {
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        updateResponsiveClasses(entry.contentRect.width);
        scheduleChartResizeRerender(entry.contentRect.width);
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

  function getTabPaneEl(tabName) {
    return { live: els.tabLive, analytics: els.tabAnalytics, steps: els.tabSteps, settings: els.tabSettings }[tabName] || null;
  }

  function closeExportDropdown() {
    els.exportDropdown?.classList.add('hidden');
    els.exportMenuBtn?.setAttribute('aria-expanded', 'false');
  }

  function buildTabRenderSig(data, tabName) {
    if (!data || typeof data !== 'object') return '';
    const k = data.kpi || {};
    const dr = data.dateRange || {};
    if (tabName === 'analytics') {
      return JSON.stringify([
        data.range || '',
        dr.start || '',
        dr.end || '',
        k.totalTokens || 0,
        k.totalTurns || 0,
        Number(k.estimatedCostUsd || 0).toFixed(4),
        Number(k.cacheHitRate || 0).toFixed(4),
        k.sessionCount || 0,
        data.insights?.activeFilters || null,
        uiState.trendMetric,
        uiState.monthlyMetric,
        uiState.tokenMode,
        uiState.rankDim,
        uiState.rankMetric,
        uiState.behaviorDim,
        uiState.monthlyModelFilter,
        uiState.activeMonth,
      ]);
    }
    if (tabName === 'steps') {
      const firstStep = Array.isArray(data.stepDetails) && data.stepDetails[0] ? data.stepDetails[0] : null;
      return JSON.stringify([
        data.range || '',
        dr.start || '',
        dr.end || '',
        data.stepDetailsTotal || 0,
        firstStep?.time || '',
        firstStep?.totalTokens || 0,
        uiState.stepsSub,
        uiState.loessMetric,
        uiState.stepModel,
        uiState.stepSearch,
        uiState.stepAnomaly,
        [...uiState.loessHiddenModels].sort().join(','),
      ]);
    }
    if (tabName === 'live') {
      const lv = data.live || {};
      const poolSig = (data.pools || []).map((p) => [
        p.id,
        p.sourceMode,
        p.fiveHour?.remainingPct,
        p.fiveHour?.usedTokens,
        p.fiveHour?.resetAt,
        p.weekly?.remainingPct,
        p.weekly?.usedTokens,
        p.weekly?.resetAt,
        p.carpool?.enabled ? 1 : 0,
        p.carpool?.seats,
        p.carpool?.warnThresholdPct,
        p.carpool?.localSharePct,
        p.carpool?.teammatesSharePct,
        p.carpool?.accountUsedPct,
        p.carpool?.alertLevel,
        p.carpool?.weeklyBudgetUsd,
      ]);
      return JSON.stringify([
        lv.isActive,
        lv.currentSessionId,
        lv.currentModel,
        lv.currentSessionTurns,
        lv.currentSessionCostUsd,
        lv.lastTurnCacheHitRate,
        lv.currentSessionCacheHitRate,
        lv.tokPerSec,
        lv.avgTokPerSec,
        lv.context?.usedTokens,
        lv.context?.pct,
        Number(k.todayCostUsd || 0).toFixed(4),
        Number(data.todayCacheRoi?.cacheHitRatioPct || 0).toFixed(1),
        Number(k.last30dCostUsd || 0).toFixed(4),
        poolSig,
      ]);
    }
    return '';
  }

  function dataSatisfiesTab(data, tabName, stepsSub = uiState.stepsSub) {
    if (!data || typeof data !== 'object') return false;
    if (tabName === 'steps') {
      if (stepsSub === 'loess') return Boolean(data.loess && data.loess.metrics);
      return Array.isArray(data.stepDetails);
    }
    return true;
  }

  function switchTab(tab) {
    if (!['live', 'analytics', 'steps', 'settings'].includes(tab)) return;
    closeExportDropdown();
    if (!uiState.sessionDrillId) {
      const curPane = getTabPaneEl(uiState.activeTab);
      if (curPane) uiState.tabScrollTop[uiState.activeTab] = curPane.scrollTop;
    }
    uiState.sessionDrillId = '';
    uiState.activeTab = tab;
    window.AgyCharts?.hideGlobalTooltip?.();
    renderTabVisibility();
    if (lastData && dataSatisfiesTab(lastData, tab)) {
      const sig = buildTabRenderSig(lastData, tab);
      if (!sig || lastTabRenderSig[tab] !== sig) {
        renderAllViews(lastData);
      } else {
        renderTopStatusPill(lastData);
      }
    } else {
      loadAnalytics();
    }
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
    if (lastData && dataSatisfiesTab(lastData, 'steps', uiState.stepsSub)) {
      if (uiState.stepsSub === 'loess') renderLoessView(lastData);
      else renderStepsTable(lastData);
      lastTabRenderSig.steps = buildTabRenderSig(lastData, 'steps');
    } else {
      loadAnalytics({ preserveScroll: true });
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
      p.set('page', String(uiState.sessionPage || 1));
      p.set('pageSize', '15');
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
    if (!uiState.sessionDrillId && uiState.stepModel) p.set('stepModel', uiState.stepModel);
    if (uiState.clientSource && uiState.clientSource !== 'all') p.set('clientSource', uiState.clientSource);
    if (uiState.workspace) p.set('workspace', uiState.workspace);
    if (uiState.skill) p.set('skill', uiState.skill);
    if (uiState.tool) p.set('tool', uiState.tool);
    if (uiState.command) p.set('command', uiState.command);
    if (uiState.sessionSearch) p.set('q', uiState.sessionSearch);
    if (uiState.sessionSort && uiState.sessionSort !== 'recent') p.set('sort', uiState.sessionSort);
    if (!uiState.sessionDrillId) {
      const scope =
        uiState.activeTab === 'steps'
          ? (uiState.stepsSub === 'loess' ? 'loess' : 'steps')
          : uiState.activeTab;
      if (scope) p.set('tabScope', scope);
    }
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

  async function loadAnalytics({ preserveScroll = false, silent = false, force = false } = {}) {
    const seq = ++activeFetchSeq;
    const activePane = uiState.sessionDrillId
      ? els.sessionView
      : ({ live: els.tabLive, analytics: els.tabAnalytics, steps: els.tabSteps, settings: els.tabSettings }[uiState.activeTab]);
    const savedScroll = preserveScroll && activePane ? activePane.scrollTop : 0;
    const baseUrl = buildAnalyticsUrl();

    // Instant client-side cache hit for rapid range/filter switching (skipped on background sync or forced refresh).
    if (!silent && !force) {
      const hit = clientAnalyticsCache.get(baseUrl);
      if (hit && Date.now() - hit.ts < CLIENT_ANALYTICS_CACHE_TTL_MS) {
        if (activeFetchController) {
          try { activeFetchController.abort(); } catch {}
          activeFetchController = null;
        }
        clearTimeout(activeFetchIndicatorTimer);
        activePane?.classList.remove('is-fetching');
        const data = hit.data;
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
        return;
      }
    }

    // Cancel superseded in-flight HTTP requests immediately on user interactions.
    if (!silent && activeFetchController) {
      try { activeFetchController.abort(); } catch {}
      activeFetchController = null;
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    if (!silent) {
      activeFetchController = controller;
      clearTimeout(activeFetchIndicatorTimer);
      if (activePane) {
        activeFetchIndicatorTimer = setTimeout(() => {
          if (seq === activeFetchSeq) activePane.classList.add('is-fetching');
        }, 120);
      }
    }

    const fetchUrl = silent ? `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}_bg=1` : baseUrl;

    try {
      const fetchOpts = { cache: 'no-store' };
      if (controller) fetchOpts.signal = controller.signal;
      const res = await apiFetch(fetchUrl, fetchOpts);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (seq !== activeFetchSeq) return;

      putClientAnalyticsCache(baseUrl, data);

      if (uiState.sessionDrillId) {
        lastSessionData = data;
        renderSessionDrillView(data);
      } else {
        const nextSig = buildTabRenderSig(data, uiState.activeTab);
        const unchanged = Boolean(silent && lastData && nextSig && lastTabRenderSig[uiState.activeTab] === nextSig);
        lastData = data;
        if (unchanged) {
          renderTopStatusPill(data);
        } else {
          renderAllViews(data);
        }
        scheduleResetRefresh(getKnownPools(data));
      }

      if (preserveScroll && activePane) {
        activePane.scrollTop = savedScroll;
      }
    } catch (err) {
      if (seq !== activeFetchSeq || err?.name === 'AbortError') return;
      if (els.liveStatusText) els.liveStatusText.textContent = '离线';
    } finally {
      if (seq === activeFetchSeq) {
        clearTimeout(activeFetchIndicatorTimer);
        activePane?.classList.remove('is-fetching');
        if (activeFetchController === controller) activeFetchController = null;
      }
    }
  }

  window.__agySoftRefresh = () => {
    if (document.hidden) return;
    loadAnalytics({ preserveScroll: true, silent: true });
  };

  async function refreshNow() {
    els.refreshBtn?.classList.add('spinning');
    try {
      clearClientAnalyticsCache();
      await apiFetch('/api/refresh', { method: 'POST' }).catch(() => null);
      await loadAnalytics({ preserveScroll: true, force: true });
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
  // RENDER SMART ACTIVE-POOL TOP STATUS PILL (1% HYSTERESIS)
  // =========================================================
  function resolveActivePool(data, pools) {
    if (!pools.length) return null;
    const rawActive = String(data?.activePoolId || '').trim();
    if (rawActive) {
      const norm = rawActive === 'claude_gpt' ? 'claudeGpt' : rawActive;
      const match = pools.find((p) => p.id === rawActive || p.id === norm || (norm === 'claudeGpt' && p.id === 'claude_gpt'));
      if (match) return match;
    }
    // Fallback: infer from live.currentModel or default to Gemini
    const curMdl = String(data?.live?.currentModel || '').toLowerCase();
    if (curMdl && (curMdl.includes('claude') || curMdl.includes('gpt') || curMdl.includes('o1') || curMdl.includes('o3'))) {
      const cPool = pools.find((p) => p.id === 'claudeGpt' || p.id === 'claude_gpt');
      if (cPool) return cPool;
    }
    return pools.find((p) => p.id === 'gemini') || pools[0];
  }

  function renderTopStatusPill(data) {
    const pools = getKnownPools(data);
    const activePool = resolveActivePool(data, pools);

    let activeMinRem = null;
    if (activePool) {
      for (const w of [activePool.fiveHour, activePool.weekly]) {
        const rem = w?.remainingPct ?? w?.estimatedRemainingPct;
        if (rem != null && Number.isFinite(Number(rem))) {
          activeMinRem = activeMinRem == null ? Number(rem) : Math.min(activeMinRem, Number(rem));
        }
      }
    }

    // Build rich dual-pool instant tooltip showing BOTH Gemini & Claude/GPT 5H/7D!
    if (els.liveStatusPill && pools.length) {
      const tipRows = pools.map((p) => {
        const isCl = p.id === 'claudeGpt' || p.id === 'claude_gpt';
        const name = isCl ? 'Claude+GPT' : 'Gemini';
        const isCal = p.sourceMode === 'calibrated' || p.sourceMode === 'snapshot';
        const pfx = isCal ? '' : '~';
        const r5 = p.fiveHour?.remainingPct ?? p.fiveHour?.estimatedRemainingPct;
        const r7 = p.weekly?.remainingPct ?? p.weekly?.estimatedRemainingPct;
        const s5 = r5 != null ? `${pfx}${Number(r5).toFixed(1)}%` : '--';
        const s7 = r7 != null ? `${pfx}${Number(r7).toFixed(1)}%` : '--';
        const star = activePool && p.id === activePool.id ? ' ★' : '';
        return {
          color: isCl ? '#a855f7' : '#3b82f6',
          label: `${name}${star}`,
          value: `5h ${s5} · 周 ${s7}`,
        };
      });
      const instRate = data?.live?.lastTurnCacheHitRate;
      const tRoi = data?.todayCacheRoi || (data?.range === 'today' ? data?.cacheRoi : null);
      const tHasPrompt = data?.todayHasPromptTokens !== undefined
        ? Boolean(data.todayHasPromptTokens)
        : (data?.range === 'today' && (Number(data?.kpi?.inputTokens || 0) + Number(data?.kpi?.cacheReadTokens || 0)) > 0);
      tipRows.push({
        color: '#14b8a6',
        label: '本轮即时缓存',
        value: instRate != null && Number.isFinite(Number(instRate))
          ? `${formatPct1(ratioToPct(instRate))}%`
          : '—',
      });
      tipRows.push({
        color: '#2dd4bf',
        label: '今日累计缓存',
        value: tHasPrompt && tRoi
          ? `${formatPct1(clampPct(tRoi.cacheHitRatioPct))}%${Number(tRoi.dollarsSavedUsd || 0) > 0 ? ` · 省 ${formatUsd(tRoi.dollarsSavedUsd)}` : ''}`
          : '—',
        sensitive: Number(tRoi?.dollarsSavedUsd || 0) > 0,
      });
      setTip(els.liveStatusPill, {
        key: `topPill:${tipRows.map((r) => `${r.label}=${r.value}`).join('|')}`,
        title: '双模型池与缓存实时状态',
        badge: data?.live?.isActive ? '活跃输出中' : '实时跟踪',
        rows: tipRows,
      });
    }

    const isActive = Boolean(data?.live?.isActive);
    els.liveStatusPill?.classList.toggle('is-active', isActive);
    els.liveStatusPill?.classList.remove('is-warn', 'is-danger');

    if (activeMinRem != null && activePool) {
      const isCal = activePool.sourceMode === 'calibrated' || activePool.sourceMode === 'snapshot';
      const stable = applyDisplayHysteresis(`topPill:${activePool.id}`, activeMinRem, 0.4);
      const rounded = Math.round(stable ?? activeMinRem);
      const prefix = isCal ? '' : '~';
      if (els.liveStatusText) els.liveStatusText.textContent = `${prefix}${rounded}%`;
      if (rounded < 15) els.liveStatusPill?.classList.add('is-danger');
      else if (rounded < 30) els.liveStatusPill?.classList.add('is-warn');
    } else {
      const kpiCost = Number(data?.kpi?.estimatedCostUsd || 0);
      if (els.liveStatusText) els.liveStatusText.textContent = isActive ? '运行中' : (kpiCost > 0 ? formatUsd(kpiCost) : '待机');
    }

    // Update steps tab count pill (prefer total filtered turns if available!)
    const totalTurns = Number(data?.stepDetailsTotal ?? data?.kpi?.totalTurns ?? (Array.isArray(data?.stepDetails) ? data.stepDetails.length : 0));
    if (els.stepsTabCount) els.stepsTabCount.textContent = `(${totalTurns})`;
    if (els.stepsListSubCount && uiState.activeTab !== 'steps') {
      els.stepsListSubCount.textContent = String(Array.isArray(data?.stepDetails) ? data.stepDetails.length : totalTurns);
    }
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

    // 1. 4-Tile Bento KPIs + 100x26 SVG Sparklines (ping gated on live.isActive!)
    const tps = Number(live.tokPerSec || 0);
    const avgTps = Number(live.avgTokPerSec || kpi.avgDecodeTps || 0);
    els.kpiLiveTps.textContent = tps > 0 ? `${tps.toFixed(1)}` : (avgTps > 0 ? `${avgTps.toFixed(1)}` : '--');
    els.kpiLiveTpsSub.textContent = avgTps > 0 ? `均值 ${avgTps.toFixed(1)} tok/s` : 'tok/s · 暂无活跃流';

    const ttft = Number(live.lastTtftSec || 0);
    const avgTtft = Number(live.avgTtftSec || 0);
    els.kpiLiveTtft.textContent = ttft > 0 ? `${ttft.toFixed(2)}s` : (avgTtft > 0 ? `${avgTtft.toFixed(2)}s` : '--');
    els.kpiLiveTtftSub.textContent = avgTtft > 0 ? `均值 ${avgTtft.toFixed(2)}s` : '首字响应耗时';

    const liveRoi = data?.todayCacheRoi || roi;
    const todayHasPrompt = data?.todayHasPromptTokens !== undefined
      ? Boolean(data.todayHasPromptTokens)
      : ((Number(kpi.inputTokens || 0) + Number(kpi.cacheReadTokens || 0)) > 0);
    const savedUsd = Number(liveRoi.dollarsSavedUsd ?? kpi.cacheSavedUsd ?? 0);
    const savingsPct = clampPct(liveRoi.savingsPct ?? 0);
    const hitPct = data?.todayCacheRoi ? clampPct(liveRoi.cacheHitRatioPct) : resolveRoiHitPct(roi, kpi);
    els.kpiCacheSaved.textContent = todayHasPrompt ? `${formatPct1(hitPct)}%` : '--';
    els.kpiCacheRoiSub.textContent = todayHasPrompt
      ? `已省 ${savedUsd >= 1000 ? formatUsdCompactKpi(savedUsd) : formatUsd(savedUsd)} · 省费 ${formatPct1(savingsPct)}%`
      : '今日暂无输入缓存';
    setTip(els.kpiCacheTile || els.kpiCacheSaved, {
      key: `liveCacheKpi:${todayHasPrompt ? 1 : 0}:${formatPct1(hitPct)}:${savedUsd.toFixed(3)}`,
      title: '今日缓存命中率与省费拆解',
      badge: '输入侧加权',
      rows: [
        { color: '#14b8a6', label: '今日缓存命中率', value: todayHasPrompt ? `${formatPct1(hitPct)}%` : '—' },
        { color: '#2dd4bf', label: '缓存读取 Token', value: formatTokens(liveRoi.cacheReadTokens ?? kpi.cacheReadTokens ?? 0), sensitive: true },
        { color: '#64748b', label: '无缓存原价', value: formatUsd(liveRoi.costWithoutCacheUsd || 0), sensitive: true },
        { color: '#3b82f6', label: '折后参考费用', value: formatUsd(liveRoi.actualCostUsd ?? kpi.todayCostUsd ?? 0), sensitive: true },
        { color: '#10b981', label: '净省费用', value: `${formatUsd(savedUsd)} (${formatPct1(savingsPct)}%)`, sensitive: true },
      ],
    });

    const sessCost = Number(live.currentSessionCostUsd ?? kpi.estimatedCostUsd ?? 0);
    const ctxPct = clamp(ctx.pct ?? ((ctx.usedTokens && ctx.limitTokens) ? (ctx.usedTokens / ctx.limitTokens) * 100 : 0), 0, 100, 0);
    els.kpiSessionCost.textContent = formatUsd(sessCost);
    els.kpiSessionCtxSub.textContent = `上下文 ${ctxPct.toFixed(0)}% · ${Number(live.currentSessionTurns || 0)} 轮`;

    const isLivePing = Boolean(live.isActive);
    if (window.AgyCharts?.renderSparkline) {
      window.AgyCharts.renderSparkline(els.sparkTps, sparks.tokPerSec || [], {
        color: '#38bdf8',
        ping: isLivePing,
        label: '实时吞吐 (tok/s)',
        formatValue: (v) => `${Number(v || 0).toFixed(1)} tok/s`,
      });
      window.AgyCharts.renderSparkline(els.sparkTtft, sparks.ttftSec || [], {
        color: '#f59e0b',
        ping: isLivePing,
        label: '首字延迟 (TTFT)',
        formatValue: (v) => `${Number(v || 0).toFixed(2)}s`,
      });
      window.AgyCharts.renderSparkline(els.sparkCost, sparks.cacheHitPct || [], {
        color: '#14b8a6',
        ping: isLivePing,
        label: '单轮缓存命中率',
        sensitive: false,
        formatValue: (v) => `${formatPct1(v)}%`,
      });
      window.AgyCharts.renderSparkline(els.sparkTokens, sparks.tokens || [], {
        color: '#8b5cf6',
        ping: isLivePing,
        label: '单轮 Token 用量',
        sensitive: true,
        formatValue: (v) => formatTokens(v),
      });
    }

    // 2. Context Window Bar (Fixed 5-Slot DOM updated in-place!)
    const usedTok = Number(ctx.usedTokens || 0);
    const limitTok = Number(ctx.limitTokens || 256000);
    const isCrit = ctxPct >= 95;
    const isWarn = !isCrit && ctxPct >= 80;
    els.liveContextCard?.classList.toggle('is-warn', isWarn);
    els.liveContextCard?.classList.toggle('is-crit', isCrit);

    if (els.liveCtxCacheBadge) {
      const instRate = live.lastTurnCacheHitRate;
      const sessRate = live.currentSessionCacheHitRate;
      const hasInst = instRate != null && Number.isFinite(Number(instRate));
      const hasSess = sessRate != null && Number.isFinite(Number(sessRate));
      const instPct = hasInst ? ratioToPct(instRate) : 0;
      const sessPct = hasSess ? ratioToPct(sessRate) : 0;
      if (hasInst) {
        els.liveCtxCacheBadge.textContent = `缓存 ${formatPct1(instPct)}%`;
        els.liveCtxCacheBadge.className = `ctx-cache-badge tabular${instPct < 50 ? ' warn' : ''}`;
      } else {
        els.liveCtxCacheBadge.textContent = '缓存 --%';
        els.liveCtxCacheBadge.className = 'ctx-cache-badge tabular muted';
      }
      setTip(els.liveCtxCacheBadge, {
        key: `ctxCache:${hasInst ? formatPct1(instPct) : 'na'}:${hasSess ? formatPct1(sessPct) : 'na'}:${live.currentSessionCacheReadTokens || 0}`,
        title: '当前会话缓存状态',
        badge: '最新轮即时',
        rows: [
          { color: '#14b8a6', label: '最新一轮即时命中', value: hasInst ? `${formatPct1(instPct)}%` : '暂无记录' },
          { color: '#2dd4bf', label: '本会话累计命中', value: hasSess ? `${formatPct1(sessPct)}%` : '暂无记录' },
          { color: '#3b82f6', label: '会话缓存读取', value: formatTokens(live.currentSessionCacheReadTokens || 0), sensitive: true },
          { color: '#10b981', label: '会话已省费用', value: formatUsd(live.currentSessionCacheSavedUsd || 0), sensitive: true },
        ],
      });
    }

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

  function buildCarpoolReportTextClient(data) {
    const pools = getKnownPools(data || lastData);
    const cp = data?.quota?.carpool || pools.find((p) => p?.carpool)?.carpool || null;
    if (!cp || !cp.enabled) return '';
    const tierRaw = String(data?.quota?.planTier || pools[0]?.planTier || 'ultra').toLowerCase();
    const tierLabel = tierRaw === 'ultra5x' ? 'Ultra 5x' : tierRaw === 'pro' ? 'Pro' : 'Ultra 20x';
    const seats = Number(cp.seats) || 3;
    const warnPct = Number(cp.warnThresholdPct) || 33.3;
    const lines = [`🚗 ${seats}人拼车周账单 (${tierLabel} · 个人上限 ${warnPct}%)`];
    for (const p of pools) {
      const c = p?.carpool;
      if (!c) continue;
      const name = (p.id === 'claudeGpt' || p.id === 'claude_gpt') ? 'Claude+GPT' : 'Gemini';
      const localStr = `${Number(c.localSharePct ?? 0).toFixed(1)}%`;
      const mateStr = c.teammatesSharePct != null ? `~${Number(c.teammatesSharePct).toFixed(1)}%` : '--';
      const totStr = c.accountUsedPct != null ? `${Number(c.accountUsedPct).toFixed(1)}%` : '--';
      const remStr = c.accountRemainingPct != null ? `剩余 ${Number(c.accountRemainingPct).toFixed(1)}%` : '待粘贴总余量';
      const resetStr = p.weekly?.resetInText ? ` · ${p.weekly.resetInText}后重置` : '';
      lines.push(`- ${name}：本机 ${localStr} / 车友 ${mateStr} / 账号总已用 ${totStr}（${remStr}${resetStr}）`);
    }
    return lines.join('\n');
  }

  async function copyCarpoolReport(statusEl = null) {
    const text = buildCarpoolReportTextClient(lastData);
    if (!text) {
      showToast('请先开启拼车模式');
      return;
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      if (statusEl) {
        statusEl.classList.remove('error');
        statusEl.textContent = '已复制拼车账单 ✓';
      }
      showToast('已复制拼车周占比对账单');
    } catch {
      showToast('复制失败，请检查剪贴板权限');
    }
  }

  function renderQuotaPools(data) {
    const host = els.quotaPoolsHost;
    if (!host) return;
    host.textContent = '';

    const pools = getKnownPools(data);
    const { account, needsCal } = syncModalAccountBadges(data);
    const anyMgyLive = pools.some((p) => p?.trustMeta?.mode === 'mgy_live_sync');
    if (els.quotaTrustSubtitle) {
      els.quotaTrustSubtitle.textContent = anyMgyLive
        ? 'Token/费用: 精确本地统计 · 额度条: mgy 实时对齐 ±0.1%'
        : 'Token/费用: 精确本地统计 · 额度条: 本地估算 ±1~2%';
    }
    if (els.quotaAnomalyBanner) {
      const anomalies = Array.isArray(data?.quota?.anomalies) ? data.quota.anomalies : [];
      const bonusResets = Array.isArray(data?.quota?.bonusResets) ? data.quota.bonusResets : [];
      const msgs = [
        ...anomalies.map((a) => a.message).filter(Boolean),
        ...bonusResets.map((b) => b.message).filter(Boolean),
      ];
      els.quotaAnomalyBanner.textContent = '';
      if (msgs.length > 0) {
        els.quotaAnomalyBanner.classList.remove('hidden');
        els.quotaAnomalyBanner.classList.toggle('is-bonus', anomalies.length === 0 && bonusResets.length > 0);
        for (const msg of msgs) {
          const line = document.createElement('div');
          line.textContent = msg;
          els.quotaAnomalyBanner.appendChild(line);
        }
      } else {
        els.quotaAnomalyBanner.classList.add('hidden');
        els.quotaAnomalyBanner.classList.remove('is-bonus');
      }
    }
    const carpoolMeta = data?.quota?.carpool || pools.find((p) => p?.carpool)?.carpool || null;
    const isCarpoolOn = Boolean(carpoolMeta?.enabled);
    if (els.quotaCarpoolBadge) {
      els.quotaCarpoolBadge.classList.toggle('hidden', !isCarpoolOn);
      if (isCarpoolOn) {
        els.quotaCarpoolBadge.textContent = `🚗 ${carpoolMeta.seats || 3}人拼车 · 上限 ${carpoolMeta.warnThresholdPct ?? 33.3}%`;
      }
    }
    if (els.copyCarpoolReportBtn) {
      els.copyCarpoolReportBtn.classList.toggle('hidden', !isCarpoolOn);
    }

    // Non-alarming Account-Switch / Reset Hint Banner
    const possibleSwitch = Boolean(
      data?.possibleAccountSwitchOrReset ||
      pools.some((p) => Boolean(p?.possibleAccountSwitchOrReset))
    );
    const showSwitchHint = needsCal || possibleSwitch;
    if (els.quotaSwitchBanner) {
      els.quotaSwitchBanner.classList.toggle('hidden', !showSwitchHint);
      els.quotaSwitchBanner.classList.toggle('is-needs-cal', needsCal);
      const txtEl = els.quotaSwitchBanner.querySelector('.acct-switch-text');
      if (txtEl) {
        if (needsCal) {
          const acctLabel = typeof account?.label === 'string' ? account.label.trim() : '';
          txtEl.textContent = acctLabel
            ? `检测到账号切换（${acctLabel}），请确认档位并粘贴 / 截屏 View Usage 对齐`
            : '检测到账号切换，请确认档位并粘贴 / 截屏 View Usage 对齐';
        } else {
          txtEl.textContent = '检测到额度触底后仍有新调用，疑似已切换账号或官方已重置';
        }
      }
    }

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

      const mode = pool.sourceMode || 'usage';
      const isCalibrated = mode === 'calibrated';
      const isSnapshot = mode === 'snapshot';
      const isUsage = !isCalibrated && !isSnapshot;
      const pMeta = buildModalPoolPrecisionMeta(pool, data);
      const badge = document.createElement('span');
      badge.className = `mode-badge mode-${isSnapshot ? 'snapshot' : isCalibrated ? 'calibrated' : 'usage'}`;
      if (isSnapshot) {
        badge.textContent = '官方快照';
      } else if (isCalibrated) {
        badge.textContent = pool.trustMeta?.isStale
          ? '已校准 · 需更新'
          : (pMeta.isMgyLive ? 'mgy 实时对齐' : (pMeta.isPassiveSwarm ? 'Swarm 对齐' : (pMeta.isLearned ? '已校准 · WLS' : '已校准')));
      } else {
        const hasEstBar = (pool.fiveHour?.estimatedRemainingPct != null || pool.weekly?.estimatedRemainingPct != null);
        badge.textContent = hasEstBar ? '本地估算' : '本地实耗';
      }
      if (pMeta.tooltip) setTip(badge, pMeta.tooltip);
      head.append(titleWrap, badge);
      card.appendChild(head);

      if (pMeta.subtitleText) {
        const metaSub = document.createElement('div');
        metaSub.className = 'pool-models-sub';
        metaSub.textContent = pMeta.subtitleText;
        if (pMeta.tooltip) setTip(metaSub, pMeta.tooltip);
        card.appendChild(metaSub);
      }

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

        const rawRem = isCalibrated || isSnapshot
          ? (w.remainingPct ?? w.estimatedRemainingPct)
          : (w.estimatedRemainingPct ?? w.remainingPct);
        const hasPct = rawRem != null && Number.isFinite(Number(rawRem));

        if (hasPct) {
          const isMgyWin = w.anchorSource === 'mgy_passive';
          const stableRem = applyDisplayHysteresis(`${pool.id}:${item.key}`, Number(rawRem), isMgyWin ? 0.05 : 0.4) ?? Number(rawRem);
          const track = document.createElement('div');
          track.className = 'qwin-track';
          const fill = document.createElement('div');
          fill.className = `qwin-fill${stableRem < 15 ? ' danger' : stableRem < 30 ? ' warn' : ''}`;
          fill.style.width = `${Math.max(0, Math.min(100, stableRem)).toFixed(1)}%`;
          track.appendChild(fill);

          const pace = w.pace;
          if (pace && Number.isFinite(Number(pace.expectedRemainingPct))) {
            const cursor = document.createElement('span');
            cursor.className = 'qwin-pace-cursor';
            cursor.style.left = `${Math.max(1, Math.min(99, Number(pace.expectedRemainingPct))).toFixed(1)}%`;
            const sign = pace.deltaPct >= 0 ? '+' : '';
            setTip(
              cursor,
              `${pace.windowLabel || item.label}匀速参考：此刻应剩 ${Number(pace.expectedRemainingPct).toFixed(1)}%\n实际余 ${Number(pace.actualRemainingPct).toFixed(1)}%（${pace.label} ${sign}${Number(pace.deltaPct).toFixed(1)}%）`
            );
            track.appendChild(cursor);
          }

          const pctEl = document.createElement('span');
          pctEl.className = `qwin-pct tabular${stableRem < 15 ? ' text-danger' : stableRem < 30 ? ' text-warn' : ''}`;
          pctEl.textContent = `${isUsage ? '~' : ''}${isMgyWin ? stableRem.toFixed(1) : Math.round(stableRem)}%`;

          const resetEl = document.createElement('span');
          resetEl.className = 'qwin-reset tabular';
          resetEl.textContent = w.resetInText || (isUsage ? formatUsd(w.usedCostUsd || 0) : '--');

          topRow.append(lbl, track, pctEl, resetEl);
        } else {
          const usageSpan = document.createElement('span');
          usageSpan.className = 'qwin-usage tabular gp-sensitive';
          usageSpan.textContent = `${formatTokens(w.usedTokens || 0)} · ${formatUsd(w.usedCostUsd || 0)} · ${Number(w.turns || 0)} 轮`;
          topRow.append(lbl, usageSpan);
        }

        rowWrap.appendChild(topRow);

        // Runway & Pace footer driven by window.runway.reliable (NEVER print ~0.0h when depleted!)
        const rw = w.runway;
        const pace = w.pace;
        const isDepleted = hasPct && Number(rawRem) <= 0;
        if (rw || pace || isDepleted) {
          const foot = document.createElement('div');
          const burning = Boolean(rw?.reliable && Number(rw?.burnRatePpPerHour || 0) > 0);
          foot.className = `qwin-runway tabular${burning || isDepleted ? ' is-burning' : ''}`;
          let baseTxt = '';
          if (isDepleted) {
            baseTxt = burning
              ? `🔥 ${Number(rw.burnRatePpPerHour).toFixed(1)} pp/h · 已耗尽`
              : '已耗尽';
          } else if (burning) {
            const etaNum = rw.etaHours != null ? Number(rw.etaHours) : null;
            const eta = etaNum != null && Number.isFinite(etaNum)
              ? (etaNum <= 0 ? ' · 已耗尽' : ` · ⏱️ ~${etaNum.toFixed(1)}h`)
              : '';
            baseTxt = `🔥 ${Number(rw.burnRatePpPerHour).toFixed(1)} pp/h${eta}`;
          } else {
            baseTxt = isUsage && hasPct
              ? `实耗 ${formatTokens(w.usedTokens || 0)} · ${formatUsd(w.usedCostUsd || 0)}`
              : 'Stable';
          }
          foot.appendChild(document.createTextNode(baseTxt));
          if (pace && !isDepleted) {
            const pTag = document.createElement('span');
            pTag.className = `qwin-pace-tag${pace.status === 'fast' ? ' is-fast' : pace.status === 'ahead' ? ' is-ahead' : ''}`;
            const sign = pace.deltaPct >= 0 ? '+' : '';
            pTag.textContent = `· ${pace.label} ${sign}${Number(pace.deltaPct).toFixed(1)}%`;
            foot.appendChild(pTag);
          }
          rowWrap.appendChild(foot);
        }

        card.appendChild(rowWrap);
      }

      // Carpool Weekly Share Stacked Bar Row (when carpool mode is enabled)
      const cp = pool.carpool;
      if (cp && cp.enabled) {
        const cpBlock = document.createElement('div');
        cpBlock.className = 'qcarpool-block';

        const cpTop = document.createElement('div');
        cpTop.className = 'qcarpool-head';

        const cpLeft = document.createElement('span');
        const alertCls = cp.alertLevel === 'danger' ? ' text-danger' : cp.alertLevel === 'warn' ? ' text-warn' : '';
        cpLeft.className = `qcarpool-local tabular${alertCls}`;
        cpLeft.textContent = `🚗 本机周占比 ${Number(cp.localSharePct ?? 0).toFixed(1)}% / ${Number(cp.warnThresholdPct ?? 33.3)}%`;

        const cpRight = document.createElement('span');
        cpRight.className = 'qcarpool-meta tabular';
        if (cp.accountUsedPct != null) {
          cpRight.textContent = `车友 ~${Number(cp.teammatesSharePct ?? 0).toFixed(1)}% · 总 ${Number(cp.accountUsedPct).toFixed(0)}%`;
        } else {
          cpRight.textContent = `个人余 ${Number(cp.personalRemainingPct ?? 0).toFixed(1)}% · 待粘贴总余量`;
        }
        cpTop.append(cpLeft, cpRight);

        const cpTrack = document.createElement('div');
        cpTrack.className = 'qcarpool-track';

        const localW = Math.max(0, Math.min(100, Number(cp.localSharePct) || 0));
        const acctRaw = cp.accountUsedPct != null ? Math.max(0, Math.min(100, Number(cp.accountUsedPct))) : localW;
        const acctW = Math.max(localW, acctRaw);
        const warnPos = Math.max(1, Math.min(99, Number(cp.warnThresholdPct) || 33.3));

        const acctFill = document.createElement('div');
        acctFill.className = 'qcarpool-fill-account';
        acctFill.style.width = `${acctW.toFixed(1)}%`;

        const localFill = document.createElement('div');
        localFill.className = `qcarpool-fill-local${cp.alertLevel === 'danger' ? ' danger' : cp.alertLevel === 'warn' ? ' warn' : ''}`;
        localFill.style.width = `${localW.toFixed(1)}%`;

        const thresholdMark = document.createElement('div');
        thresholdMark.className = 'qcarpool-threshold-mark';
        thresholdMark.style.left = `${warnPos.toFixed(1)}%`;

        cpTrack.append(acctFill, localFill, thresholdMark);

        const formatShortCycleTs = (iso) => {
          if (!iso) return '';
          const d = new Date(iso);
          if (!Number.isFinite(d.getTime())) return '';
          const pad = (n) => String(n).padStart(2, '0');
          return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
        };
        const cycleStartStr = formatShortCycleTs(cp.cycleStartAt);
        const cycleResetStr = formatShortCycleTs(cp.cycleResetAt);
        const cycleRangeText =
          cycleStartStr && cycleResetStr
            ? `${cycleStartStr} ~ ${cycleResetStr}`
            : cycleStartStr
              ? `${cycleStartStr} 起`
              : '';
        const rawEqWeekly = Number(cp.estimatedRawWeeklyBudgetUsd || 0);
        const costText = rawEqWeekly > 0
          ? `${formatUsd(cp.localCycleRawCostUsd || 0)} / ~${formatUsd(rawEqWeekly)}`
          : `${formatUsd(cp.localCycleRawCostUsd || 0)}`;
        const inferredMateDrop = Number(pool.weekly?.inferredTeammateDropPct || 0);
        const projected5hMateDrop = Number(pool.fiveHour?.projectedTeammateDropPct || 0);
        const projected7dMateDrop = Number(pool.weekly?.projectedTeammateDropPct || 0);
        const weekHoursOld = Number(pool.weekly?.hoursSinceAnchor || 0);
        const tipRows = [
          { color: '#10b981', label: '本机已用', value: `${Number(cp.localSharePct ?? 0).toFixed(1)}%（上限 ${Number(cp.warnThresholdPct ?? 33.3)}%）` },
          ...(cp.accountUsedPct != null
            ? [
                { color: '#94a3b8', label: '车友已用', value: `~${Number(cp.teammatesSharePct ?? 0).toFixed(1)}%` },
                { color: '#6366f1', label: '账号总计', value: `已用 ${Number(cp.accountUsedPct).toFixed(1)}% · 剩 ${Number(cp.accountRemainingPct ?? 0).toFixed(1)}%` },
              ]
            : [{ color: '#94a3b8', label: '车友已用', value: '粘贴总余量后估算' }]),
          ...(inferredMateDrop > 0
            ? [{ color: '#f97316', label: '5h联动车友', value: `已推算追加 +${inferredMateDrop.toFixed(1)}%（基于锚点后5h实测）` }]
            : []),
          ...(projected5hMateDrop > 0 || projected7dMateDrop > 0
            ? [{
                color: '#fb923c',
                label: '车友时段推算',
                value: `${[projected5hMateDrop > 0 ? `5h +${projected5hMateDrop.toFixed(1)}%` : '', projected7dMateDrop > 0 ? `周 +${projected7dMateDrop.toFixed(1)}%` : ''].filter(Boolean).join(' · ')}（近14天分时段模型）`,
              }]
            : []),
          { color: '#f59e0b', label: '本周期花费', value: costText, sensitive: true },
          { color: '#38bdf8', label: '本机用量', value: `${formatTokens(cp.localCycleTokens || 0)} · ${cp.localCycleTurns || 0} 轮`, sensitive: true },
          ...(cycleRangeText ? [{ color: '#a855f7', label: '统计时段', value: cycleRangeText }] : []),
          ...(pool.weekly?.stale && weekHoursOld > 0
            ? [{ color: '#f59e0b', label: '周锚点提醒', value: `已 ${weekHoursOld.toFixed(1)}h 未校准，车友近期消耗待截屏对齐` }]
            : []),
          { color: '#64748b', label: '统计口径', value: `仅 ${isClaude ? 'Claude+GPT' : 'Gemini'} 池 · 按重置时刻截断` },
        ];
        setTip(cpBlock, {
          key: `carpool:${pool.id}:${cp.localSharePct}:${cp.accountUsedPct}:${rawEqWeekly}:${cp.localCycleTurns}`,
          title: `${isClaude ? 'Claude+GPT' : 'Gemini'} · ${cp.seats}人拼车`,
          badge: pool.weekly?.resetInText ? `${pool.weekly.resetInText}后重置` : '',
          rows: tipRows,
        });

        cpBlock.append(cpTop, cpTrack);
        card.appendChild(cpBlock);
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

      const nodeHasPrompt = node.hasPromptTokens !== undefined
        ? Boolean(node.hasPromptTokens)
        : ((Number(node.inputTokens || 0) + Number(node.cacheReadTokens || 0)) > 0);
      const nodeHitStr = nodeHasPrompt ? `${formatPct1(ratioToPct(node.cacheRate || 0))}%` : null;

      const stat = document.createElement('span');
      stat.className = 'tree-stat gp-sensitive';
      stat.textContent = `${formatTokens(node.tokens || node.totalTokens || 0)}${nodeHitStr ? ` · 缓 ${nodeHitStr}` : ''} · ${formatUsd(node.costUsd || 0)}`;
      right.appendChild(stat);

      const startVal = node.startedAtMs ?? node.startedAt ?? node.lastActiveMs ?? node.lastActiveAt;
      if (node.isActive && startVal) {
        const elap = document.createElement('span');
        elap.className = 'tree-elapsed tabular';
        elap.dataset.elapsedStart = String(startVal);
        elap.textContent = formatElapsedSince(startVal);
        right.appendChild(elap);
      }

      const navId = node.conversationId || node.id;
      if (navId) {
        const chev = document.createElement('span');
        chev.className = 'row-chevron';
        chev.textContent = '›';
        chev.setAttribute('aria-hidden', 'true');
        right.appendChild(chev);
        row.classList.add('clickable');
        row.addEventListener('click', () => openSessionDrill(navId));
      }

      setTip(row, {
        key: `tree:${navId || displayName}:${node.tokens || node.totalTokens || 0}:${nodeHitStr || 'na'}:${node.isActive ? 1 : 0}`,
        title: displayName,
        badge: navId ? '点击查看详情' : (node.isActive ? '运行中' : ''),
        rows: [
          ...(mdlLabel ? [{ color: '#6366f1', label: '模型', value: String(mdlLabel).replace(/^models\//, '') }] : []),
          { color: '#3b82f6', label: '累计 Token', value: formatTokens(node.tokens || node.totalTokens || 0), sensitive: true },
          { color: '#14b8a6', label: '缓存命中率', value: nodeHitStr ? `${nodeHitStr} (读 ${formatTokens(node.cacheReadTokens || 0)})` : '—', sensitive: Boolean(nodeHitStr) },
          { color: '#10b981', label: '参考费用', value: formatUsd(node.costUsd || 0), sensitive: true },
        ],
      });

      row.append(left, right);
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
  // TAB 2: ANALYTICS RENDERER (PLAN B: M1 + M2 + M3 + M4 + M5-7 + M8)
  // =========================================================
  function formatRangeSpanText(dateRange) {
    const start = dateRange?.start;
    const end = dateRange?.end;
    if (!start || !end) return '';
    if (start === end) return start;
    const sameYear = start.slice(0, 4) === end.slice(0, 4);
    return sameYear ? `${start.slice(5)} ~ ${end.slice(5)}` : `${start} ~ ${end}`;
  }

  function updateAnalyticsFilterControls(data) {
    for (const pill of els.rangePills) {
      pill.classList.toggle('active', pill.dataset.range === uiState.range);
    }
    const todayMax = formatLocalYmd();
    if (els.customFromInput) els.customFromInput.max = todayMax;
    if (els.customToInput) els.customToInput.max = todayMax;
    els.customDateBox?.classList.toggle('hidden', uiState.range !== 'custom');
    if (uiState.from && els.customFromInput && els.customFromInput.value !== uiState.from) {
      els.customFromInput.value = uiState.from;
    }
    if (uiState.to && els.customToInput && els.customToInput.value !== uiState.to) {
      els.customToInput.value = uiState.to;
    }
    if (els.rangeSpanBadge) {
      const spanText = formatRangeSpanText(data?.dateRange);
      els.rangeSpanBadge.textContent = spanText;
      setTip(els.rangeSpanBadge, data?.dateRange?.start && data?.dateRange?.end
        ? `统计区间：${data.dateRange.start} ~ ${data.dateRange.end}`
        : null);
      els.rangeSpanBadge.classList.toggle('hidden', !spanText);
    }

    if (els.poolFilterSeg) {
      for (const b of els.poolFilterSeg.querySelectorAll('button')) {
        b.classList.toggle('active', b.dataset.pool === uiState.pool);
      }
    }

    // Hydrate client sources only when meaningful; hide when all local data has empty/single unknown source
    if (els.clientSourceSeg) {
      const srcs = Array.isArray(data?.clientSources) ? data.clientSources : [];
      const hasKnownSources = srcs.length > 1 || (srcs.length === 1 && srcs[0].id !== 'unknown');
      els.clientSourceSeg.classList.toggle('hidden', !hasKnownSources && uiState.clientSource === 'all');
      if (hasKnownSources) {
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
            els.clientSourceSeg.appendChild(btn);
          }
          bindClientSourceButtons();
        }
        const srcMap = new Map(srcs.map((s) => [s.id, s]));
        for (const b of els.clientSourceSeg.querySelectorAll('button[data-source]')) {
          const s = srcMap.get(b.dataset.source);
          if (s) setTip(b, `${s.label || s.id}：${s.calls || 0} 次调用`);
        }
      }
      for (const b of els.clientSourceSeg.querySelectorAll('button')) {
        b.classList.toggle('active', b.dataset.source === uiState.clientSource);
      }
    }

    // Single deduplicated active filter chips bar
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
      if (uiState.monthlyModelFilter) {
        chips.push({
          label: `月度高亮: ${uiState.monthlyModelLabel || uiState.monthlyModelFilter}`,
          onClear: () => {
            uiState.monthlyModelFilter = '';
            uiState.monthlyModelLabel = '';
            if (lastData) renderAnalyticsTab(lastData);
          },
        });
      }
      if (uiState.workspace) {
        chips.push({ label: `工作区: ${uiState.workspace}`, onClear: () => { uiState.workspace = ''; loadAnalytics(); } });
      }
      if (uiState.skill) {
        chips.push({ label: `技能: ${uiState.skill}`, onClear: () => { uiState.skill = ''; loadAnalytics(); } });
      }
      if (uiState.tool) {
        chips.push({ label: `工具: ${uiState.tool}`, onClear: () => { uiState.tool = ''; loadAnalytics(); } });
      }
      if (uiState.command) {
        chips.push({ label: `命令: ${uiState.command}`, onClear: () => { uiState.command = ''; loadAnalytics(); } });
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

  function navigateDonutSegment(seg, onRowClick = null) {
    if (!seg) return;
    if (seg.model) {
      uiState.stepModel = seg.model;
      switchTab('steps');
      switchStepsSub('list');
      loadAnalytics({ preserveScroll: true });
    } else if (typeof onRowClick === 'function') {
      onRowClick(seg);
    }
  }

  function renderDonutRows(container, segments, { onRowClick = null, donutHost = null, valueLabel = '数值明细', centerSub = '' } = {}) {
    if (!container) return [];
    container.textContent = '';
    if (!segments.length) {
      const empty = document.createElement('div');
      empty.className = 'rank-empty';
      empty.textContent = '暂无统计数据';
      container.appendChild(empty);
      return [];
    }
    const rowEls = [];
    segments.forEach((seg, idx) => {
      const row = document.createElement('div');
      const clickable = Boolean(seg.model || onRowClick);
      row.className = `donut-row${clickable ? ' clickable' : ''}`;
      if (clickable) {
        row.addEventListener('click', () => navigateDonutSegment(seg, onRowClick));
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
      const sub = document.createElement('div');
      sub.className = `donut-row-sub${seg.sensitive ? ' gp-sensitive' : ''}`;
      sub.textContent = seg.subText || '';
      meta.append(lbl, sub);
      left.append(dot, meta);

      const pct = document.createElement('div');
      pct.className = 'donut-row-pct';
      pct.textContent = `${Number(seg.pct || 0).toFixed(1)}%`;

      setTip(row, {
        key: `drow:${centerSub}:${idx}:${seg.label}:${seg.value}:${seg.subText || ''}`,
        title: seg.label,
        badge: clickable ? '点击筛选明细' : centerSub,
        rows: [
          { color: seg.color || '#3b82f6', label: valueLabel, value: seg.subText || formatTokens(seg.value), sensitive: Boolean(seg.sensitive) },
          { color: '#64748b', label: '区间占比', value: `${Number(seg.pct || 0).toFixed(1)}%` },
          ...(Array.isArray(seg.extraTipRows) ? seg.extraTipRows : []),
        ],
      });

      const onRowEnter = () => donutHost?.__setDonutHoverIdx?.(idx);
      const onRowLeave = () => donutHost?.__setDonutHoverIdx?.(-1);
      row.addEventListener('pointerenter', onRowEnter, { passive: true });
      row.addEventListener('mouseenter', onRowEnter, { passive: true });
      row.addEventListener('pointerleave', onRowLeave, { passive: true });
      row.addEventListener('mouseleave', onRowLeave, { passive: true });

      row.append(left, pct);
      rowEls.push(row);
      container.appendChild(row);
    });
    return rowEls;
  }

  function renderTokenAndTimingDonuts(data, force = false) {
    const charts = window.AgyCharts;
    if (!charts?.renderDonut) return;
    const ins = data?.insights || {};
    const kpi = data?.kpi || {};
    const tc = ins.tokenComposition || {};
    const timing = ins.timing || {};

    const donutsSig = [
      document.documentElement.getAttribute('data-theme') || '',
      uiState.tokenMode,
      kpi.totalTokens || 0,
      Number(kpi.cacheHitRate || 0).toFixed(4),
      tc.contextTotal || 0,
      (data?.models || []).length,
      timing.activeTimeSec ?? timing.activeDurationSec ?? 0,
      timing.ttftSec || 0,
      timing.streamingSec || 0,
      timing.toolTimeSec || 0,
      timing.decodeTps || 0,
    ].join('|');
    if (!force && donutsSig === lastDonutsSig && els.tokenDonut?.childElementCount > 0 && els.timingDonut?.childElementCount > 0) {
      return;
    }
    lastDonutsSig = donutsSig;

    // M2: Token Statistics Donut
    let tokenSegs = [];
    let tokenCenter = formatTokens(kpi.totalTokens || 0);
    let tokenSubLabel = '总用量';

    if (uiState.tokenMode === 'model') {
      if (els.tokenDonutSub) els.tokenDonutSub.textContent = '区间累计 · 按模型';
      const models = Array.isArray(data?.models) ? data.models : [];
      const top5 = models.slice(0, 5);
      const rest = models.slice(5);
      const restTok = rest.reduce((acc, m) => acc + Number(m.totalTokens || 0), 0);
      const restIn = rest.reduce((acc, m) => acc + Number(m.inputTokens || 0), 0);
      const restCr = rest.reduce((acc, m) => acc + Number(m.cacheReadTokens || 0), 0);
      tokenSegs = top5.map((m, i) => {
        const mHasPrompt = (Number(m.inputTokens || 0) + Number(m.cacheReadTokens || 0)) > 0;
        const mHitStr = mHasPrompt ? `${formatPct1(ratioToPct(m.cacheHitRate || 0))}%` : '—';
        return {
          label: m.modelDisplay || m.model,
          model: m.model,
          color: RANK_COLORS[i % RANK_COLORS.length],
          value: Number(m.totalTokens || 0),
          subText: `${formatTokens(m.totalTokens)} · ${m.totalTurns || 0} 轮${mHasPrompt ? ` · 缓 ${mHitStr}` : ''}`,
          pct: Number(m.sharePct || 0),
          sensitive: true,
          extraTipRows: [
            { color: '#14b8a6', label: '缓存命中率', value: mHasPrompt ? `${mHitStr} (读 ${formatTokens(m.cacheReadTokens || 0)})` : '—', sensitive: mHasPrompt },
          ],
        };
      });
      if (restTok > 0) {
        const pct = Number(kpi.totalTokens || 0) > 0 ? (restTok / kpi.totalTokens) * 100 : 0;
        const rHasPrompt = (restIn + restCr) > 0;
        const rHitStr = rHasPrompt ? `${formatPct1((restCr / (restIn + restCr)) * 100)}%` : '—';
        tokenSegs.push({
          label: `其他 ${rest.length} 个模型`,
          color: '#64748b',
          value: restTok,
          subText: `${formatTokens(restTok)}${rHasPrompt ? ` · 缓 ${rHitStr}` : ''}`,
          pct,
          sensitive: true,
          extraTipRows: [
            { color: '#14b8a6', label: '缓存命中率', value: rHitStr },
          ],
        });
      }
    } else if (uiState.tokenMode === 'billing') {
      const promptTok = Number(tc.promptTokens ?? ((kpi.inputTokens || 0) + (kpi.cacheReadTokens || 0)));
      const promptHitPct = promptTok > 0 ? ratioToPct(tc.promptCacheHitRate ?? kpi.cacheHitRate ?? 0) : 0;
      tokenCenter = promptTok > 0 ? `${formatPct1(promptHitPct)}%` : '0.0%';
      tokenSubLabel = '输入命中率';
      if (els.tokenDonutSub) {
        els.tokenDonutSub.textContent = promptTok > 0
          ? `扇区占总 Token · 输入命中率 ${formatPct1(promptHitPct)}%`
          : '区间累计 · 按计费';
      }
      tokenSegs = (tc.byBilling || []).map((s) => ({
        label: s.label,
        color: s.color,
        value: Number(s.tokens || 0),
        subText: formatTokens(s.tokens),
        pct: Number(s.pct || 0),
        sensitive: true,
        extraTipRows: [
          { color: '#14b8a6', label: '输入侧命中率', value: promptTok > 0 ? `${formatPct1(promptHitPct)}%` : '—' },
        ],
      }));
    } else {
      const hasCtx = Number(tc.contextTotal || 0) > 0;
      if (hasCtx) {
        tokenCenter = formatTokens(tc.contextTotal);
        tokenSubLabel = '窗口构成';
        if (els.tokenDonutSub) els.tokenDonutSub.textContent = '单会话峰值窗口构成';
      } else if (els.tokenDonutSub) {
        els.tokenDonutSub.textContent = '区间累计构成';
      }
      tokenSegs = (tc.byCategory || []).map((s) => ({
        label: s.label,
        color: s.color,
        value: Number(s.tokens || 0),
        subText: `≈${formatTokens(s.tokens)}`,
        pct: Number(s.pct || 0),
        sensitive: true,
      }));
    }

    if (els.tokenModeSeg) {
      for (const b of els.tokenModeSeg.querySelectorAll('button')) {
        b.classList.toggle('active', b.dataset.tmode === uiState.tokenMode);
      }
    }
    let tokenRowEls = [];
    charts.renderDonut(els.tokenDonut, {
      size: 92,
      stroke: 10,
      centerMain: tokenCenter,
      centerSub: tokenSubLabel,
      valueLabel: 'Token 用量',
      segments: tokenSegs,
      onHoverSegment: (idx) => {
        tokenRowEls.forEach((r, i) => r.classList.toggle('is-hovered', i === idx));
      },
      onSegmentClick: (seg) => {
        if (seg?.model) navigateDonutSegment(seg);
      },
    });
    tokenRowEls = renderDonutRows(els.tokenBreakdown, tokenSegs, {
      donutHost: els.tokenDonut,
      valueLabel: 'Token 用量',
      centerSub: tokenSubLabel,
    });

    // M3: Timing Statistics Donut
    const actSec = Number(timing.activeTimeSec ?? timing.activeDurationSec ?? 0);
    const tpsVal = Number(timing.decodeTps || 0);
    if (els.timingTps) {
      els.timingTps.textContent = tpsVal > 0 ? `输出速度 ${tpsVal.toFixed(1)} tok/s` : '输出速度 --';
    }
    const ttftSec = Number(timing.ttftSec || 0);
    const streamSec = Number(timing.streamingSec || 0);
    const toolSec = Number(timing.toolTimeSec || 0);
    const sumSec = Math.max(actSec, ttftSec + streamSec + toolSec);
    const timingSegs = [
      {
        label: '首字等待 (TTFT)',
        color: '#3b82f6',
        value: ttftSec,
        subText: `${formatDuration(ttftSec)} · ${timing.ttftCalls || 0} 次`,
        pct: sumSec > 0 ? (ttftSec / sumSec) * 100 : 0,
      },
      {
        label: '流式输出与思考',
        color: '#a855f7',
        value: streamSec,
        subText: `${formatDuration(streamSec)} · ${timing.streamBlocks || 0} 块`,
        pct: sumSec > 0 ? (streamSec / sumSec) * 100 : 0,
      },
      {
        label: '工具执行',
        color: '#14b8a6',
        value: toolSec,
        subText: `${formatDuration(toolSec)} · ${timing.toolRuns || 0} 次`,
        pct: sumSec > 0 ? (toolSec / sumSec) * 100 : 0,
      },
    ];
    let timingRowEls = [];
    charts.renderDonut(els.timingDonut, {
      size: 92,
      stroke: 10,
      centerMain: formatDuration(actSec),
      centerSub: '活跃时长',
      valueLabel: '累计耗时',
      segments: timingSegs,
      onHoverSegment: (idx) => {
        timingRowEls.forEach((r, i) => r.classList.toggle('is-hovered', i === idx));
      },
    });
    timingRowEls = renderDonutRows(els.timingBreakdown, timingSegs, {
      donutHost: els.timingDonut,
      valueLabel: '累计耗时',
      centerSub: '活跃时长',
    });
  }

  function renderBehaviorInsightsCard(data, force = false) {
    const ins = data?.insights || {};
    const tab = uiState.behaviorTab;
    const cfgMap = {
      skills: { items: ins.skills || [], unit: '个技能', verb: '次加载', empty: '暂无技能加载记录', stateKey: 'skill' },
      tools: { items: ins.tools || [], unit: '个工具', verb: '次调用', empty: '暂无工具调用记录', stateKey: 'tool' },
      commands: { items: ins.commands || [], unit: '个程序', verb: '次执行', empty: '暂无命令执行记录', stateKey: 'command' },
    };
    const cfg = cfgMap[tab] || cfgMap.skills;
    const totalCount = cfg.items.reduce((acc, it) => acc + Number(it.count || 0), 0);

    const bSig = `${tab}|${uiState.behaviorSort}|${uiState.behaviorSearch}|${uiState[cfg.stateKey] || ''}|${cfg.items.length}|${totalCount}`;
    if (!force && bSig === lastBehaviorSig && els.behaviorRankList?.childElementCount > 0) {
      return;
    }
    lastBehaviorSig = bSig;

    if (els.behaviorCountSub) {
      els.behaviorCountSub.textContent = `${cfg.items.length} ${cfg.unit} · ${totalCount} ${cfg.verb}`;
    }
    if (els.behaviorTabSeg) {
      for (const b of els.behaviorTabSeg.querySelectorAll('button')) {
        b.classList.toggle('active', b.dataset.btab === tab);
      }
    }
    if (els.behaviorSortSeg) {
      for (const b of els.behaviorSortSeg.querySelectorAll('button')) {
        b.classList.toggle('active', b.dataset.bsort === uiState.behaviorSort);
      }
    }

    window.AgyCharts?.renderRankList?.(els.behaviorRankList, cfg.items, {
      activeKey: uiState[cfg.stateKey],
      emptyText: cfg.empty,
      searchQuery: uiState.behaviorSearch,
      sortBy: uiState.behaviorSort,
      onSelect: (name) => {
        uiState[cfg.stateKey] = uiState[cfg.stateKey] === name ? '' : name;
        loadAnalytics({ preserveScroll: true });
      },
    });
  }

  function renderWorkspaceSessionsWall(data, force = false) {
    const ins = data?.insights || {};
    const workspaces = Array.isArray(ins.workspaces) ? ins.workspaces : [];
    const allCards = Array.isArray(ins.sessionCards) ? ins.sessionCards : [];

    const firstCard = allCards[0] || null;
    const swSig = `${uiState.workspace}|${uiState.sessionSort}|${uiState.sessionSearch}|${workspaces.length}|${allCards.length}|${firstCard?.conversationId || ''}:${firstCard?.totalTokens || 0}`;
    if (!force && swSig === lastSessionsWallSig && els.sessionsCardsGrid?.childElementCount > 0) {
      return;
    }
    lastSessionsWallSig = swSig;

    // Workspace filter pills
    if (els.workspacePills) {
      els.workspacePills.textContent = '';
      const allBtn = document.createElement('button');
      allBtn.type = 'button';
      allBtn.className = `ws-pill${!uiState.workspace ? ' active' : ''}`;
      allBtn.textContent = `全部 ${allCards.length}`;
      allBtn.addEventListener('click', () => {
        uiState.workspace = '';
        loadAnalytics({ preserveScroll: true });
      });
      els.workspacePills.appendChild(allBtn);

      for (const ws of workspaces) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `ws-pill gp-sensitive${uiState.workspace === ws.name ? ' active' : ''}`;
        btn.textContent = `${ws.name} ${ws.count}`;
        setTip(btn, `${ws.name}（${ws.count} 个会话）`);
        btn.addEventListener('click', () => {
          uiState.workspace = uiState.workspace === ws.name ? '' : ws.name;
          loadAnalytics({ preserveScroll: true });
        });
        els.workspacePills.appendChild(btn);
      }
    }

    if (els.sessionSortSeg) {
      for (const b of els.sessionSortSeg.querySelectorAll('button')) {
        b.classList.toggle('active', b.dataset.ssort === uiState.sessionSort);
      }
    }

    // Client-side instant filtering & sorting for responsive search/sort
    const q = uiState.sessionSearch.trim().toLowerCase();
    let cards = allCards.filter((c) => {
      if (!q) return true;
      const hay = [c.title, c.workspace, c.primaryModelDisplay, c.lastMessage, c.conversationId]
        .filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });
    if (uiState.sessionSort === 'tokens') {
      cards = [...cards].sort((a, b) => Number(b.totalTokens || 0) - Number(a.totalTokens || 0));
    } else if (uiState.sessionSort === 'context') {
      cards = [...cards].sort((a, b) => Number(b.contextPct || 0) - Number(a.contextPct || 0));
    }

    if (els.sessionsTitle) els.sessionsTitle.textContent = `工作区会话 (${cards.length})`;
    if (!els.sessionsCardsGrid) return;
    els.sessionsCardsGrid.textContent = '';

    if (!cards.length) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.style.gridColumn = '1 / -1';
      empty.textContent = '当前筛选条件下暂无匹配会话';
      els.sessionsCardsGrid.appendChild(empty);
      return;
    }

    for (const c of cards.slice(0, 36)) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'session-card';
      card.addEventListener('click', () => openSessionDrill(c.drillConversationId || c.conversationId));

      const fullTitle = c.title || c.conversationId || '未命名会话';
      const wsName = c.workspace || 'default-workspace';
      const pct = clamp(c.contextPct || 0, 0, 100, 0);

      const head = document.createElement('div');
      head.className = 'session-card-head';
      const title = document.createElement('div');
      title.className = 'session-card-title gp-sensitive';
      title.textContent = fullTitle;
      const timeBox = document.createElement('div');
      timeBox.className = 'session-card-time tabular';
      timeBox.textContent = c.lastActiveRel || c.lastActiveDate || '';
      head.append(title, timeBox);

      const badges = document.createElement('div');
      badges.className = 'session-card-badges';
      const wsTag = document.createElement('span');
      wsTag.className = 'ws-badge gp-sensitive';
      wsTag.textContent = wsName;
      badges.appendChild(wsTag);
      if (c.primaryModelDisplay) {
        const mdlTag = document.createElement('span');
        mdlTag.className = 'ws-badge';
        mdlTag.textContent = c.primaryModelDisplay;
        badges.appendChild(mdlTag);
      }
      if (c.archived) {
        const archTag = document.createElement('span');
        archTag.className = 'ws-badge ws-badge--archived';
        archTag.textContent = '已归档';
        badges.appendChild(archTag);
      }

      const barColor = pct >= 85 ? 'var(--rose)' : pct >= 60 ? 'var(--amber)' : '#14b8a6';
      const ctxRow = document.createElement('div');
      ctxRow.className = 'session-card-ctx-bar';
      const track = document.createElement('div');
      track.className = 'session-ctx-track';
      const fill = document.createElement('div');
      fill.className = 'session-ctx-fill';
      fill.style.width = `${Math.max(pct > 0 ? 3 : 0, pct).toFixed(1)}%`;
      fill.style.background = barColor;
      track.appendChild(fill);
      const ctxLbl = document.createElement('span');
      ctxLbl.className = 'session-ctx-lbl tabular gp-sensitive';
      ctxLbl.textContent = `Ctx ${pct.toFixed(0)}% (${formatTokens(c.contextUsed || 0)})`;
      ctxRow.append(track, ctxLbl);

      const cHitPct = formatPct1(ratioToPct(c.cacheRate ?? c.cacheHitRate ?? 0));
      const cSavedUsd = Number(c.cacheSavedUsd || 0);
      const metrics = document.createElement('div');
      metrics.className = 'session-card-metrics tabular';
      const mLeft = document.createElement('span');
      mLeft.className = 'gp-sensitive';
      mLeft.textContent = `${formatTokens(c.totalTokens || 0)} · ${c.turns || 0} 轮 · 缓存 ${cHitPct}%`;
      const mRight = document.createElement('span');
      mRight.className = 'session-cost-pill gp-sensitive';
      mRight.textContent = formatUsd(c.estimatedCostUsd || 0);
      metrics.append(mLeft, mRight);

      setTip(card, {
        key: `scard:${c.conversationId || fullTitle}:${c.totalTokens || 0}:${pct.toFixed(0)}:${cHitPct}`,
        title: fullTitle,
        badge: '点击钻取详情',
        rows: [
          { color: '#6366f1', label: '工作区', value: wsName, sensitive: true },
          ...(c.primaryModelDisplay ? [{ color: '#8b5cf6', label: '主模型', value: c.primaryModelDisplay }] : []),
          { color: '#3b82f6', label: '累计消耗', value: `${formatTokens(c.totalTokens || 0)} (${c.turns || 0} 轮)`, sensitive: true },
          { color: '#14b8a6', label: '缓存命中率', value: `${cHitPct}%` },
          ...(c.cacheReadTokens != null ? [{
            color: '#2dd4bf',
            label: '缓存读取',
            value: `${formatTokens(c.cacheReadTokens || 0)}${cSavedUsd > 0 ? ` (省 ${formatUsd(cSavedUsd)})` : ''}`,
            sensitive: true,
          }] : []),
          { color: '#10b981', label: '参考费用', value: formatUsd(c.estimatedCostUsd || 0), sensitive: true },
          { color: '#f59e0b', label: '上下文占用', value: `${pct.toFixed(1)}% (${formatTokens(c.contextUsed || 0)})`, sensitive: true },
        ],
      });

      card.append(head, badges, ctxRow, metrics);
      els.sessionsCardsGrid.appendChild(card);
    }
  }

  function buildAdaptiveTrendSig(trend) {
    const buckets = Array.isArray(trend?.buckets) ? trend.buckets : [];
    const lastB = buckets[buckets.length - 1] || null;
    const tokSum = buckets.reduce((a, b) => a + Number(b?.totalTokens || 0), 0);
    const costSum = buckets.reduce((a, b) => a + Number(b?.costUsd || 0), 0);
    const hitSig = Number(trend?.cacheHitRate || 0).toFixed(4);
    const w = els.adaptiveTrendChart ? Math.round(els.adaptiveTrendChart.clientWidth || 0) : 0;
    const theme = document.documentElement.getAttribute('data-theme') || '';
    return `${theme}|${w}|${trend?.mode || ''}|${buckets.length}|${lastB?.date || ''}:${lastB?.hour ?? ''}|${tokSum}|${costSum.toFixed(4)}|${hitSig}|${uiState.trendMetric}|${uiState.day}`;
  }

  function renderAdaptiveTrendCard(data, force = false) {
    const trend = data?.adaptiveTrend || buildFallbackTrend(data);
    const modeTitles = { hourly: '分时消耗趋势', daily: '每日消耗趋势', heatmap: '活跃热力日历' };
    if (els.adaptiveTrendTitle) els.adaptiveTrendTitle.textContent = modeTitles[trend.mode] || '趋势概览';
    if (els.adaptiveTrendSub) els.adaptiveTrendSub.textContent = trend.granularityLabel || '';
    const sig = buildAdaptiveTrendSig(trend);
    if (!force && sig === lastAdaptiveTrendSig && els.adaptiveTrendChart?.childElementCount > 0) {
      return;
    }
    lastAdaptiveTrendSig = sig;
    window.AgyCharts?.renderAdaptiveTrend?.(els.adaptiveTrendChart, trend, {
      metric: uiState.trendMetric,
      activeDay: uiState.day,
      onSelectDay: (dayStr) => {
        uiState.day = uiState.day === dayStr ? '' : dayStr;
        loadAnalytics({ preserveScroll: true });
      },
    });
  }

  function buildMonthlyChartSig(data) {
    const series = Array.isArray(data?.monthlyModelSeries) ? data.monthlyModelSeries : [];
    const lastM = series[series.length - 1] || null;
    const totalTok = series.reduce((acc, m) => acc + Number(m?.totalTokens || 0), 0);
    const totalCost = series.reduce((acc, m) => acc + Number(m?.costUsd || 0), 0);
    const hitSig = Number(lastM?.cacheRate || 0).toFixed(4);
    const w = els.monthlyStackedChart ? Math.round(els.monthlyStackedChart.clientWidth || 0) : 0;
    const theme = document.documentElement.getAttribute('data-theme') || '';
    return `${theme}|${w}|${series.length}|${lastM?.month || ''}|${totalTok}|${totalCost.toFixed(4)}|${hitSig}|${uiState.monthlyMetric}|${uiState.activeMonth}|${uiState.monthlyModelFilter}`;
  }

  function buildHeatmap8wSig(data) {
    const cells = Array.isArray(data?.insights?.heatmap8w) ? data.insights.heatmap8w : [];
    const totalTok = cells.reduce((acc, c) => acc + Number(c?.totalTokens || 0), 0);
    const levelSig = cells.map((c) => (c?.isFuture ? 'f' : String(c?.level ?? 0))).join('');
    const lastC = cells[cells.length - 1] || null;
    const hitSig = Number(lastC?.cacheRate || 0).toFixed(4);
    const theme = document.documentElement.getAttribute('data-theme') || '';
    return `${theme}|${cells.length}|${lastC?.date || ''}|${totalTok}|${hitSig}|${levelSig}|${uiState.day}`;
  }

  function renderMonthlyStackedCard(data, force = false) {
    const sig = buildMonthlyChartSig(data);
    if (!force && sig === lastMonthlyChartSig && els.monthlyStackedChart?.childElementCount > 0) {
      return;
    }
    lastMonthlyChartSig = sig;
    window.AgyCharts?.renderMonthlyStackedBars?.(els.monthlyStackedChart, data?.monthlyModelSeries || [], {
      metric: uiState.monthlyMetric,
      activeMonth: uiState.activeMonth,
      activeModel: uiState.monthlyModelFilter,
      onSelectModel: (modelKey, label) => {
        uiState.monthlyModelFilter = modelKey || '';
        uiState.monthlyModelLabel = label || modelKey || '';
        renderMonthlyStackedCard(data, true);
        lastTabRenderSig.analytics = buildTabRenderSig(data, 'analytics');
      },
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
  }

  function renderAnalyticsTab(data) {
    updateAnalyticsFilterControls(data);

    const kpi = data?.kpi || {};
    const roi = data?.cacheRoi || {};
    const ins = data?.insights || {};
    const timing = ins.timing || {};

    // Row 1 Left: 3-Big / 3-Small KPI Card + Dedicated Monthly Plan ROI Footer Strip
    const totalTokensNum = Number(kpi.totalTokens || 0);
    const totalTurnsNum = Number(kpi.totalTurns || 0);
    const rangeCostUsd = Number(kpi.estimatedCostUsd || 0);
    const spanDays = (() => {
      const s = data?.dateRange?.start;
      const e = data?.dateRange?.end;
      if (!s || !e) return 1;
      const ms = Date.parse(`${e}T00:00:00Z`) - Date.parse(`${s}T00:00:00Z`);
      return Number.isFinite(ms) && ms >= 0 ? Math.max(1, Math.round(ms / 86400_000) + 1) : 1;
    })();
    els.aKpiTokens.textContent = formatTokens(totalTokensNum);
    if (els.aKpiTokensSub) {
      els.aKpiTokensSub.textContent = totalTurnsNum > 0
        ? `均 ${formatTokens(Math.round(totalTokensNum / totalTurnsNum))}/轮`
        : '暂无调用';
    }
    els.aKpiCost.textContent = formatUsd(rangeCostUsd);
    if (els.aKpiCostSub) {
      if (spanDays > 1 && rangeCostUsd > 0) {
        const dailyAvg = rangeCostUsd / spanDays;
        els.aKpiCostSub.textContent = `日均 ${dailyAvg >= 1000 ? formatUsdCompactKpi(dailyAvg) : formatUsd(dailyAvg)}`;
      } else if (totalTurnsNum > 0 && rangeCostUsd > 0) {
        els.aKpiCostSub.textContent = `均 ${formatUsd(rangeCostUsd / totalTurnsNum)}/轮`;
      } else {
        els.aKpiCostSub.textContent = '';
      }
    }

    const planRoi = data?.planRoi || null;
    const showPlanRoi = Boolean(planRoi && planRoi.planMonthlyUsd > 0 && planRoi.thisMonthCostUsd > 0);
    if (els.aKpiPlanRoiBar) {
      els.aKpiPlanRoiBar.classList.toggle('hidden', !showPlanRoi);
      if (showPlanRoi) {
        const monthCostCompact = planRoi.thisMonthCostUsd >= 1000
          ? formatUsdCompactKpi(planRoi.thisMonthCostUsd)
          : formatUsd(planRoi.thisMonthCostUsd);
        if (els.aKpiPlanRoiText) {
          els.aKpiPlanRoiText.textContent = planRoi.carpoolEnabled
            ? `本月已用 ${monthCostCompact} · ${planRoi.planLabel} ${planRoi.carpoolSeats}人拼车 ($${Number(planRoi.seatMonthlyUsd).toFixed(1)}/席)`
            : `本月已用 ${monthCostCompact} · ${planRoi.planLabel} ($${Math.round(planRoi.planMonthlyUsd)}/月)`;
        }
        if (els.aKpiPlanRoiPill) {
          const effMult = planRoi.carpoolEnabled ? planRoi.seatRoiMultiple : planRoi.roiMultiple;
          els.aKpiPlanRoiPill.textContent = `${Number(effMult || 0).toFixed(1)}x 回本`;
        }
      }
    }
    if (planRoi && planRoi.planMonthlyUsd > 0) {
      const tipRows = [];
      if (Math.abs(rangeCostUsd - planRoi.thisMonthCostUsd) >= 0.5) {
        tipRows.push({
          color: '#3b82f6',
          label: `当前区间 (${spanDays > 1 ? `${spanDays}天` : '今日'})`,
          value: formatUsd(rangeCostUsd),
          sensitive: true,
        });
      }
      tipRows.push(
        { color: '#8b5cf6', label: '本月 API 折算价值', value: formatUsd(planRoi.thisMonthCostUsd || 0), sensitive: true },
        { color: '#64748b', label: `${planRoi.planLabel} 官方月费`, value: `${formatUsd(planRoi.planMonthlyUsd)} / 月` },
        { color: '#10b981', label: '整号月回本', value: `${Number(planRoi.roiMultiple || 0).toFixed(1)}x` }
      );
      if (planRoi.carpoolEnabled) {
        tipRows.push(
          { color: '#f59e0b', label: `${planRoi.carpoolSeats}人拼车单席月费`, value: `${formatUsd(planRoi.seatMonthlyUsd)} / 月` },
          { color: '#10b981', label: '单席月回本', value: `${Number(planRoi.seatRoiMultiple || 0).toFixed(1)}x` }
        );
      }
      const roiTip = {
        key: `planRoi:${planRoi.planTier}:${planRoi.thisMonthCostUsd}:${planRoi.carpoolSeats}:${rangeCostUsd.toFixed(1)}`,
        title: '本月套餐回本拆解',
        badge: planRoi.planLabel,
        rows: tipRows,
      };
      if (els.aKpiCostCell) setTip(els.aKpiCostCell, roiTip);
      if (els.aKpiPlanRoiBar) setTip(els.aKpiPlanRoiBar, roiTip);
    }

    // P2: Session-level Prompt Cache Miss Streak Diagnostics Card
    if (els.cacheMissDiagHost) {
      const diag = data?.cacheMissDiagnostics || roi?.missDiagnostics || null;
      const totalEp = Number(diag?.totalEpisodes || 0);
      const ongoing = Number(diag?.ongoingCount || 0);
      const recovered = Number(diag?.selfRecoveredCount || 0);
      const wasted = Number(diag?.totalWastedUsd || 0);
      if (els.cacheMissDiagBadge) {
        if (totalEp === 0) {
          els.cacheMissDiagBadge.textContent = '✓ 无连续失命中';
          els.cacheMissDiagBadge.className = 'cache-miss-pill is-ok tabular';
        } else {
          els.cacheMissDiagBadge.textContent = `${totalEp} 次事件 · 浪费 ${formatUsd(wasted)}`;
          els.cacheMissDiagBadge.className = 'cache-miss-pill is-warn tabular';
        }
      }
      if (els.cacheMissDiagSub) {
        els.cacheMissDiagSub.textContent = totalEp > 0
          ? `进行中 ${ongoing} · 已自恢复 ${recovered} · 估算额外冷输入浪费 ${formatUsd(wasted)}`
          : '连续 2 轮及以上冷输入（热上下文后命中率 <35%）自动追踪';
      }
      els.cacheMissDiagHost.textContent = '';
      const sessions = Array.isArray(diag?.worstSessions) ? diag.worstSessions : [];
      if (sessions.length === 0) {
        const ok = document.createElement('div');
        ok.className = 'cache-miss-empty';
        ok.textContent = '✅ 当前区间未检测到连续 Prompt Cache 失命中事件，前缀缓存工作健康。';
        els.cacheMissDiagHost.appendChild(ok);
      } else {
        for (const ep of sessions) {
          const row = document.createElement('div');
          row.className = 'cache-miss-row';
          const main = document.createElement('div');
          main.className = 'cache-miss-main';
          const title = document.createElement('div');
          title.className = 'cache-miss-title gp-sensitive';
          title.textContent = ep.title || ep.conversationId || '未命名会话';
          const meta = document.createElement('div');
          meta.className = 'cache-miss-meta tabular';
          meta.textContent = `${ep.modelDisplay || ep.model} · 连续 ${ep.streakLen} 轮 · 均命中 ${Number(ep.avgHitPct || 0).toFixed(1)}% · 峰值冷输入 ${formatTokens(ep.peakMissInputTokens || 0)}`;
          main.append(title, meta);

          const right = document.createElement('div');
          right.className = 'cache-miss-right tabular';
          const waste = document.createElement('span');
          waste.className = 'cache-miss-waste gp-sensitive';
          waste.textContent = `-${formatUsd(ep.wastedUsd || 0)}`;
          const st = document.createElement('span');
          st.className = `cache-miss-status${ep.selfRecovered ? ' is-recovered' : ''}`;
          st.textContent = ep.selfRecovered ? '已自恢复' : '进行中';
          right.append(waste, st);

          row.append(main, right);
          els.cacheMissDiagHost.appendChild(row);
        }
      }
    }
    const savedUsd = Number(roi.dollarsSavedUsd ?? kpi.cacheSavedUsd ?? 0);
    const savePct = clampPct(roi.savingsPct ?? 0);
    const hitPct = resolveRoiHitPct(roi, kpi);
    const hasRangePrompt = (Number(kpi.inputTokens || 0) + Number(kpi.cacheReadTokens || 0)) > 0;
    els.aKpiRoi.textContent = hasRangePrompt ? `${formatPct1(hitPct)}%` : '--';
    if (els.aKpiRoiSub) {
      els.aKpiRoiSub.textContent = hasRangePrompt
        ? `省 ${formatUsdCompactKpi(savedUsd)} · ${formatPct1(savePct)}%`
        : '暂无输入缓存';
    }
    setTip(els.aKpiRoiCell || els.aKpiRoi, {
      key: `aRoiKpi:${hasRangePrompt ? 1 : 0}:${formatPct1(hitPct)}:${savedUsd.toFixed(3)}`,
      title: '区间缓存命中率与省费拆解',
      badge: '输入侧加权',
      rows: [
        { color: '#14b8a6', label: '缓存命中率', value: hasRangePrompt ? `${formatPct1(hitPct)}%` : '—' },
        { color: '#2dd4bf', label: '缓存读取 Token', value: formatTokens(roi.cacheReadTokens ?? kpi.cacheReadTokens ?? 0), sensitive: true },
        { color: '#64748b', label: '无缓存原价', value: formatUsd(roi.costWithoutCacheUsd || 0), sensitive: true },
        { color: '#3b82f6', label: '实际参考费用', value: formatUsd(roi.actualCostUsd ?? kpi.estimatedCostUsd ?? 0), sensitive: true },
        { color: '#10b981', label: '净省费用', value: `${formatUsd(savedUsd)} (${formatPct1(savePct)}%)`, sensitive: true },
      ],
    });

    els.aKpiCalls.textContent = Number(kpi.totalTurns || 0).toLocaleString('en-US');
    els.aKpiSessions.textContent = Number(kpi.sessionCount || 0).toLocaleString('en-US');
    const rangeAvgTtft = Number(
      kpi.avgTtftSec ??
      timing.avgTtftSec ??
      (Number(timing.ttftCalls || 0) > 0 ? Number(timing.summedTtftSec ?? timing.ttftSec ?? 0) / Number(timing.ttftCalls) : 0)
    );
    els.aKpiTtft.textContent = rangeAvgTtft > 0 ? `${rangeAvgTtft.toFixed(2)}s` : '--';

    // M1: Main vs Subagent Split Strip
    if (els.agentSplitStrip) {
      const split = ins.agentSplit || {};
      const mainTurns = Math.max(0, Number(split.mainTurns ?? kpi.mainTurns ?? 0));
      const subTurns = Math.max(0, Number(split.subagentTurns ?? kpi.subagentTurns ?? 0));
      const mainTok = Math.max(0, Number(split.mainTokens || 0));
      const subTok = Math.max(0, Number(split.subagentTokens || 0));
      const mainCost = Math.max(0, Number(split.mainCostUsd || 0));
      const subCost = Math.max(0, Number(split.subagentCostUsd || 0));
      const mainHasPrompt = split.mainHasPromptTokens !== undefined
        ? Boolean(split.mainHasPromptTokens)
        : ((Number(split.mainInputTokens || 0) + Number(split.mainCacheReadTokens || 0)) > 0);
      const subHasPrompt = split.subagentHasPromptTokens !== undefined
        ? Boolean(split.subagentHasPromptTokens)
        : ((Number(split.subagentInputTokens || 0) + Number(split.subagentCacheReadTokens || 0)) > 0);
      const mainHitTxt = mainHasPrompt
        ? `${formatPct1(split.mainCacheHitPct != null ? clampPct(split.mainCacheHitPct) : ratioToPct(split.mainCacheHitRate || 0))}%`
        : '—';
      const subHitTxt = subHasPrompt
        ? `${formatPct1(split.subagentCacheHitPct != null ? clampPct(split.subagentCacheHitPct) : ratioToPct(split.subagentCacheHitRate || 0))}%`
        : '—';
      const mainSaved = Number(split.mainCacheSavedUsd || 0);
      const subSaved = Number(split.subagentCacheSavedUsd || 0);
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
      if (els.agentSplitText) els.agentSplitText.textContent = `主代理 ${mainPct}% · 子代理 ${subPct}%`;
      if (els.agentSplitMeta) {
        if (tokSum > 0) {
          els.agentSplitMeta.textContent = `主命中 ${mainHitTxt} · 子命中 ${subHitTxt} · ${formatTokens(mainTok)}/${formatTokens(subTok)}`;
        } else {
          els.agentSplitMeta.textContent = `${mainTurns} / ${subTurns} 轮`;
        }
      }
      setTip(els.agentSplitStrip, {
        key: `asplit:${mainTok}:${subTok}:${mainTurns}:${subTurns}:${mainHitTxt}:${subHitTxt}`,
        title: '主代理 vs 子代理分流明细',
        badge: `${turnSum} 轮调用`,
        rows: [
          {
            color: '#3b82f6',
            label: `主代理 (${mainPct}%)`,
            value: tokSum > 0 ? `${formatTokens(mainTok)} · ${mainTurns} 轮 · ${formatUsd(mainCost)}` : `${mainTurns} 轮`,
            sensitive: tokSum > 0,
          },
          {
            color: '#14b8a6',
            label: '主代理缓存命中',
            value: mainHasPrompt ? `${mainHitTxt}${mainSaved > 0 ? ` · 省 ${formatUsd(mainSaved)}` : ''}` : '—',
            sensitive: mainSaved > 0,
          },
          {
            color: '#a855f7',
            label: `子代理 (${subPct}%)`,
            value: tokSum > 0 ? `${formatTokens(subTok)} · ${subTurns} 轮 · ${formatUsd(subCost)}` : `${subTurns} 轮`,
            sensitive: tokSum > 0,
          },
          {
            color: '#2dd4bf',
            label: '子代理缓存命中',
            value: subHasPrompt ? `${subHitTxt}${subSaved > 0 ? ` · 省 ${formatUsd(subSaved)}` : ''}` : '—',
            sensitive: subSaved > 0,
          },
        ],
      });
      if (els.agentSplitMainBar && els.agentSplitSubBar) {
        els.agentSplitMainBar.style.width = (tokSum === 0 && turnSum === 0) ? '0%' : `${mainPct}%`;
        els.agentSplitSubBar.style.width = (tokSum === 0 && turnSum === 0) ? '0%' : `${subPct}%`;
      }
    }

    // Row 1 Right: Tightened Adaptive Trend / Heatmap
    renderAdaptiveTrendCard(data);

    // Row 2: M2 Token Donut + M3 Timing Donut
    renderTokenAndTimingDonuts(data);

    // Row 3 Left: Tightened 12-Month Model-Stacked Bars (interactive legend!)
    renderMonthlyStackedCard(data);

    // Row 3 Right: M4 8-Week Activity Heatmap (Always visible, skipped when range-invariant data unchanged!)
    if (els.heatmap8wSub) {
      els.heatmap8wSub.textContent = uiState.day ? `已筛选 ${uiState.day}` : '点击日期筛选';
    }
    const hmSig = buildHeatmap8wSig(data);
    if (hmSig !== lastHeatmap8wSig || !els.heatmap8wChart?.childElementCount) {
      lastHeatmap8wSig = hmSig;
      window.AgyCharts?.renderHeatmap8w?.(els.heatmap8wChart, ins.heatmap8w || [], uiState.day, (dayStr) => {
        uiState.day = uiState.day === dayStr ? '' : dayStr;
        loadAnalytics({ preserveScroll: true });
      });
    }

    // Row 4 Left: Unified 3-in-1 Ranking Card
    renderUnifiedRanking(data);

    // Row 4 Right: M5-7 Behavior Insights 3-in-1 Card
    renderBehaviorInsightsCard(data);

    // Row 5 Full: M8 Workspace Session Cards Wall
    renderWorkspaceSessionsWall(data);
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

  function renderUnifiedRanking(data, force = false) {
    const host = els.rankingListHost;
    if (!host) return;

    const dim = uiState.rankDim;
    const metric = uiState.rankMetric;
    const isCacheRank = metric === 'cache';
    const kpi = data?.kpi || {};
    const rSig = `${dim}|${metric}|${kpi.totalTokens || 0}|${kpi.totalTurns || 0}|${Number(kpi.cacheHitRate || 0).toFixed(4)}|${(data?.models || []).length}|${(data?.projectRankings || []).length}|${(data?.insights?.sessionCards || []).length}`;
    if (!force && rSig === lastRankingSig && host.childElementCount > 0) {
      return;
    }
    lastRankingSig = rSig;
    host.textContent = '';

    let items = [];

    if (dim === 'models') {
      const models = Array.isArray(data?.models) ? data.models : [];
      items = models.map((m) => {
        const poolLbl = m.poolName || (m.poolId === 'claudeGpt' ? 'Claude+GPT' : 'Gemini');
        const hasPrompt = (Number(m.inputTokens || 0) + Number(m.cacheReadTokens || 0)) > 0;
        const hitPct = ratioToPct(m.cacheHitRate || 0);
        const turnsCnt = Number(m.totalTurns ?? m.calls ?? 0);
        const costVal = Number(m.estimatedCostUsd ?? m.costUsd ?? 0);
        return {
          id: m.model,
          label: m.modelDisplay || m.model,
          sub: `${poolLbl} · 缓存 ${hasPrompt ? `${formatPct1(hitPct)}%` : '—'}`,
          tipSpec: {
            key: `urm:${m.model}:${m.totalTokens || 0}:${formatPct1(hitPct)}`,
            title: m.modelDisplay || m.model,
            badge: '点击筛选明细',
            rows: [
              { color: '#3b82f6', label: '总 Token', value: formatTokens(m.totalTokens || 0), sensitive: true },
              { color: '#6366f1', label: '新输入 / 输出', value: `${formatTokens(m.inputTokens || 0)} / ${formatTokens(m.outputTokens || 0)}`, sensitive: true },
              { color: '#14b8a6', label: '缓存读取', value: hasPrompt ? `${formatTokens(m.cacheReadTokens || 0)} (${formatPct1(hitPct)}%)` : '—', sensitive: hasPrompt },
              { color: '#10b981', label: '轮次 · 费用', value: `${turnsCnt} 轮 · ${formatUsd(costVal)}`, sensitive: true },
            ],
          },
          tokens: Number(m.totalTokens || 0),
          cost: costVal,
          calls: turnsCnt,
          cacheHitPct: hitPct,
          cacheReadTokens: Number(m.cacheReadTokens || 0),
          hasPrompt,
          sensitive: false,
          onClick: () => {
            uiState.stepModel = m.model || '';
            switchTab('steps');
            switchStepsSub('list');
            loadAnalytics({ preserveScroll: true });
          },
        };
      });
    } else if (dim === 'projects') {
      const projs = Array.isArray(data?.projectRankings) ? data.projectRankings : [];
      items = projs.map((p) => {
        const lbl = p.label || p.workspace || '未归类工作区';
        const tokVal = Number(p.tokens || p.totalTokens || 0);
        const costVal = Number(p.costUsd || p.estimatedCostUsd || 0);
        const callsVal = Number(p.calls || 0);
        const hitPct = p.cacheHitPct != null ? clampPct(p.cacheHitPct) : ratioToPct(p.cacheHitRate || 0);
        const hasPrompt = p.hasPromptTokens !== undefined
          ? Boolean(p.hasPromptTokens)
          : ((Number(p.inputTokens || 0) + Number(p.cacheReadTokens || 0)) > 0 || hitPct > 0);
        const savedVal = Number(p.cacheSavedUsd || 0);
        return {
          id: p.workspace,
          label: lbl,
          sub: `${Number(p.sessions || 0)} 会话 · 缓存 ${hasPrompt ? `${formatPct1(hitPct)}%` : '—'}`,
          tipSpec: {
            key: `urp:${lbl}:${tokVal}:${formatPct1(hitPct)}`,
            title: lbl,
            badge: `${Number(p.sessions || 0)} 个会话`,
            rows: [
              { color: '#3b82f6', label: '累计 Token', value: formatTokens(tokVal), sensitive: true },
              { color: '#10b981', label: '参考费用', value: formatUsd(costVal), sensitive: true },
              { color: '#14b8a6', label: '缓存命中率', value: hasPrompt ? `${formatPct1(hitPct)}%` : '—' },
              {
                color: '#2dd4bf',
                label: '缓存读取',
                value: hasPrompt
                  ? `${formatTokens(p.cacheReadTokens || 0)}${savedVal > 0 ? ` (省 ${formatUsd(savedVal)})` : ''}`
                  : '—',
                sensitive: hasPrompt,
              },
              { color: '#a855f7', label: '调用轮次', value: `${callsVal} 轮` },
            ],
          },
          tokens: tokVal,
          cost: costVal,
          calls: callsVal,
          cacheHitPct: hitPct,
          cacheReadTokens: Number(p.cacheReadTokens || 0),
          hasPrompt,
          sensitive: true,
          onClick: null,
        };
      });
    } else {
      // Prefer full data.insights.sessionCards (contains workspace + primaryModelDisplay!)
      const rawSess = Array.isArray(data?.insights?.sessionCards) && data.insights.sessionCards.length
        ? data.insights.sessionCards
        : (Array.isArray(data?.sessions?.items) ? data.sessions.items : (Array.isArray(data?.sessions) ? data.sessions : []));
      items = rawSess.map((s) => {
        const lbl = s.title || s.conversationId || '未命名会话';
        const tokVal = Number(s.totalTokens || s.tokens || 0);
        const costVal = Number(s.estimatedCostUsd ?? s.costUsd ?? 0);
        const callsVal = Number(s.turns ?? s.calls ?? 0);
        const hitPct = s.cacheHitPct != null ? clampPct(s.cacheHitPct) : ratioToPct(s.cacheRate ?? s.cacheHitRate ?? 0);
        const hasPrompt = ((Number(s.inputTokens || 0) + Number(s.cacheReadTokens || 0)) > 0) || tokVal > 0;
        const savedVal = Number(s.cacheSavedUsd || 0);
        const drillId = s.drillConversationId || s.conversationId;
        return {
          id: s.conversationId || s.id,
          label: lbl,
          sub: [s.workspace, s.primaryModelDisplay || s.model, `缓存 ${hasPrompt ? `${formatPct1(hitPct)}%` : '—'}`].filter(Boolean).join(' · '),
          tipSpec: {
            key: `urs:${drillId || lbl}:${tokVal}:${formatPct1(hitPct)}`,
            title: lbl,
            badge: drillId ? '点击钻取详情' : '',
            rows: [
              ...(s.workspace ? [{ color: '#6366f1', label: '工作区', value: s.workspace, sensitive: true }] : []),
              ...((s.primaryModelDisplay || s.model) ? [{ color: '#8b5cf6', label: '主模型', value: s.primaryModelDisplay || s.model }] : []),
              { color: '#3b82f6', label: '累计 Token', value: formatTokens(tokVal), sensitive: true },
              { color: '#14b8a6', label: '缓存命中率', value: hasPrompt ? `${formatPct1(hitPct)}%` : '—' },
              ...(s.cacheReadTokens != null ? [{
                color: '#2dd4bf',
                label: '缓存读取',
                value: `${formatTokens(s.cacheReadTokens || 0)}${savedVal > 0 ? ` (省 ${formatUsd(savedVal)})` : ''}`,
                sensitive: true,
              }] : []),
              { color: '#10b981', label: '参考费用', value: formatUsd(costVal), sensitive: true },
              { color: '#a855f7', label: '调用轮次', value: `${callsVal} 轮` },
            ],
          },
          tokens: tokVal,
          cost: costVal,
          calls: callsVal,
          cacheHitPct: hitPct,
          cacheReadTokens: Number(s.cacheReadTokens || 0),
          hasPrompt,
          sensitive: true,
          onClick: drillId ? () => openSessionDrill(drillId) : null,
        };
      });
    }

    const getVal = (it) =>
      isCacheRank
        ? (it.hasPrompt ? it.cacheHitPct : -1)
        : (metric === 'cost' ? it.cost : metric === 'calls' ? it.calls : it.tokens);
    items.sort((a, b) => {
      if (isCacheRank) {
        if (Boolean(b.hasPrompt) !== Boolean(a.hasPrompt)) return Number(b.hasPrompt) - Number(a.hasPrompt);
        return b.cacheHitPct - a.cacheHitPct || b.tokens - a.tokens;
      }
      return getVal(b) - getVal(a);
    });

    // Compute totalVal over FULL items list BEFORE .slice(0, 12)!
    const totalVal = isCacheRank ? 100 : items.reduce((acc, it) => acc + Math.max(0, getVal(it)), 0);
    items = items.slice(0, 12);

    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.textContent = '当前筛选下暂无排行数据';
      host.appendChild(empty);
      return;
    }

    const maxVal = isCacheRank ? 100 : Math.max(1e-6, ...items.map((it) => Math.max(0, getVal(it))));

    items.forEach((it, idx) => {
      const val = getVal(it);
      const fillPct = isCacheRank
        ? (it.hasPrompt ? Math.max(it.cacheHitPct > 0 ? 3 : 0, Math.min(100, it.cacheHitPct)) : 0)
        : Math.max(3, Math.min(100, (val / maxVal) * 100));
      const sharePct = !isCacheRank && totalVal > 0 ? (val / totalVal) * 100 : 0;
      const color = isCacheRank ? '#14b8a6' : RANK_COLORS[idx % RANK_COLORS.length];

      // Non-clickable rows render as <div>, clickable rows as <button> with trailing › chevron!
      const isClickable = typeof it.onClick === 'function';
      const row = document.createElement(isClickable ? 'button' : 'div');
      if (isClickable) row.type = 'button';
      row.className = `urank-row${isClickable ? ' clickable' : ''}`;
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
      mainVal.className = `urank-val${metric !== 'calls' && !isCacheRank ? ' gp-sensitive' : ''}`;
      mainVal.textContent = isCacheRank
        ? (it.hasPrompt ? `${formatPct1(it.cacheHitPct)}%` : '—')
        : metric === 'cost'
          ? formatUsd(it.cost)
          : metric === 'calls'
            ? `${it.calls} 轮`
            : formatTokens(it.tokens);
      const shareEl = document.createElement('span');
      shareEl.className = `urank-share${isCacheRank && it.cacheReadTokens > 0 ? ' gp-sensitive' : ''}`;
      shareEl.textContent = isCacheRank
        ? (it.cacheReadTokens > 0 ? `读 ${formatTokens(it.cacheReadTokens)}` : (it.hasPrompt ? '0 读' : ''))
        : `${sharePct.toFixed(0)}%`;
      right.append(mainVal, shareEl);

      if (isClickable) {
        const chev = document.createElement('span');
        chev.className = 'row-chevron';
        chev.textContent = '›';
        chev.setAttribute('aria-hidden', 'true');
        right.appendChild(chev);
        row.addEventListener('click', it.onClick);
      }

      if (it.tipSpec) {
        setTip(row, it.tipSpec);
      }

      row.append(left, right);
      host.appendChild(row);
    });
  }

  // =========================================================
  // TAB 3: STEP DETAILS + DIAGNOSTIC DRAWER + LOESS
  // =========================================================
  function resolveStepRole(step) {
    const cid = step?.convId || step?.conversationId || '';
    const rid = step?.rootConversationId || '';
    const isSub = step?.isSubagent != null
      ? Boolean(step.isSubagent)
      : Boolean(cid && rid && cid !== rid);
    const rawAgent = String(step?.agentName || '').trim();
    const cleanAgent = rawAgent && rawAgent !== 'main' && rawAgent !== 'subagent' ? rawAgent : '';
    const label = isSub ? (cleanAgent ? `子代理 · ${cleanAgent}` : '子代理') : '主会话';
    return { isSub, agentName: cleanAgent, label };
  }

  function hydrateStepModelDropdown(steps, allModels = []) {
    if (!els.stepModelFilter) return;
    const prev = uiState.stepModel;
    const modelMeta = new Map();
    for (const m of Array.isArray(allModels) ? allModels : []) {
      if (!m?.model) continue;
      modelMeta.set(m.model, {
        label: m.modelDisplay || m.model,
        turns: Number(m.totalTurns ?? m.calls ?? 0),
      });
    }
    for (const s of steps) {
      if (!s?.model) continue;
      if (!modelMeta.has(s.model)) {
        modelMeta.set(s.model, { label: s.modelDisplay || s.model, turns: 0 });
      }
    }
    if (prev && !modelMeta.has(prev)) {
      modelMeta.set(prev, { label: prev, turns: 0 });
    }
    const models = [...modelMeta.keys()].sort();
    els.stepModelFilter.textContent = '';
    const allOpt = document.createElement('option');
    allOpt.value = '';
    allOpt.textContent = `全部模型 (${models.length})`;
    els.stepModelFilter.appendChild(allOpt);
    for (const m of models) {
      const info = modelMeta.get(m);
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = info?.turns > 0 ? `${info.label} (${info.turns})` : (info?.label || m);
      els.stepModelFilter.appendChild(opt);
    }
    els.stepModelFilter.value = prev || '';
  }

  function renderStepsTable(data) {
    const tbody = els.stepsTableBody;
    if (!tbody) return;
    tbody.textContent = '';

    const rawSteps = Array.isArray(data?.stepDetails) ? data.stepDetails : [];
    const totalAvailable = Number(data?.stepDetailsTotal ?? data?.kpi?.totalTurns ?? rawSteps.length);
    hydrateStepModelDropdown(rawSteps, data?.models);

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

    const CAP = 150;
    const shown = filtered.slice(0, CAP);
    if (els.stepsCapFooter) {
      if (filtered.length > CAP || totalAvailable > rawSteps.length) {
        els.stepsCapFooter.textContent = filtered.length > CAP
          ? `仅展示前 ${CAP} 条 / 当前匹配 ${filtered.length} 条（区间共 ${totalAvailable} 条）`
          : `已加载最近 ${rawSteps.length} 条 / 区间共 ${totalAvailable} 条`;
        els.stepsCapFooter.classList.remove('hidden');
      } else {
        els.stepsCapFooter.classList.add('hidden');
      }
    }

    for (const step of shown) {
      const stepId = String(step.id || `${step.timestamp}-${step.model}`);
      const isExpanded = uiState.expandedStepId === stepId;

      const tr = document.createElement('tr');
      tr.className = `step-row${isExpanded ? ' is-expanded' : ''}`;

      const timeStr = formatShortTime(step.timestamp);
      const anoms = Array.isArray(step.anomalies) ? step.anomalies : [];
      const anomSet = new Set(anoms);
      if (step.compressed) anomSet.add('compressed');

      const buildAnomRow = () => {
        if (!anomSet.size) return null;
        const badgeRow = document.createElement('div');
        badgeRow.className = 'step-badge-row';
        for (const a of anomSet) {
          const meta = ANOMALY_META[a] || { label: a, cls: 'info' };
          const b = document.createElement('span');
          b.className = `step-anom-badge ${meta.cls}`;
          b.textContent = meta.label;
          badgeRow.appendChild(b);
        }
        return badgeRow;
      };

      // Time + anomaly badges (wide/medium)
      const tdTime = document.createElement('td');
      tdTime.className = 'col-time tabular';
      const timeSpan = document.createElement('div');
      timeSpan.className = 'step-time-txt';
      const chev = document.createElement('span');
      chev.className = 'step-expand-chevron';
      chev.textContent = isExpanded ? '▾' : '▸';
      timeSpan.append(chev, document.createTextNode(timeStr));
      tdTime.appendChild(timeSpan);
      const wideBadges = buildAnomRow();
      if (wideBadges) tdTime.appendChild(wideBadges);

      // Model + title preview (+ inline time/badges in narrow 320px mode)
      const stepRole = resolveStepRole(step);
      const tdModel = document.createElement('td');
      tdModel.className = 'col-model';
      const mName = document.createElement('div');
      mName.className = 'step-model-name';
      mName.textContent = String(step.modelDisplay || step.model || '--').replace(/^models\//, '');
      setTip(mName, step.modelDisplay || step.model || '');
      tdModel.appendChild(mName);
      if (step.convTitle || stepRole.isSub) {
        const cTitle = document.createElement('div');
        cTitle.className = 'step-conv-sub gp-sensitive';
        const subText = stepRole.isSub
          ? (step.convTitle ? `${stepRole.label} · ${step.convTitle}` : stepRole.label)
          : step.convTitle;
        cTitle.textContent = subText;
        setTip(cTitle, subText);
        tdModel.appendChild(cTitle);
      }
      const inlineTime = document.createElement('div');
      inlineTime.className = 'step-inline-time tabular';
      inlineTime.textContent = `${isExpanded ? '▾' : '▸'} ${timeStr}`;
      tdModel.appendChild(inlineTime);
      if (anomSet.size) {
        const narrowBadges = buildAnomRow();
        if (narrowBadges) {
          narrowBadges.classList.add('step-inline-time');
          tdModel.appendChild(narrowBadges);
        }
      }

      // Tokens (+ inline cache/perf in narrow 320px mode)
      const ttftVal = Number(step.ttftSec || 0);
      const tpsVal = Number(step.decodeTps || 0);
      const stepInTok = Math.max(0, Number(step.inputTokens || 0));
      const stepCrTok = Math.max(0, Number(step.cacheReadTokens || 0));
      const stepPromptTok = stepInTok + stepCrTok;
      const stepHitPct = resolveStepCachePct(step);
      const stepSavedUsd = Number(step.cacheSavedUsd || 0);
      const tdTok = document.createElement('td');
      tdTok.className = 'col-num col-tok tabular';
      const tokMain = document.createElement('div');
      tokMain.className = 'gp-sensitive';
      tokMain.textContent = formatTokens(step.totalTokens || 0);
      tdTok.appendChild(tokMain);
      const inlinePerf = document.createElement('div');
      inlinePerf.className = `step-inline-perf${ttftVal >= 18 ? ' text-warn' : ''}`;
      inlinePerf.textContent = [
        stepPromptTok > 0 ? `缓存 ${formatPct1(stepHitPct)}%` : '',
        ttftVal > 0 ? `${ttftVal.toFixed(1)}s` : '',
        tpsVal > 0 ? `${tpsVal.toFixed(0)}t/s` : '',
      ].filter(Boolean).join(' · ');
      if (inlinePerf.textContent) tdTok.appendChild(inlinePerf);

      // Cache Hit Rate (wide/medium)
      const tdCache = document.createElement('td');
      tdCache.className = 'col-num col-cache tabular';
      const c1 = document.createElement('div');
      c1.className = stepPromptTok > 0
        ? (stepHitPct >= 75 ? 'cache-pill-good' : (stepPromptTok >= 10000 && stepHitPct < 50 ? 'cache-pill-warn' : ''))
        : 'step-sub-dim';
      c1.textContent = stepPromptTok > 0 ? `${formatPct1(stepHitPct)}%` : '—';
      const c2 = document.createElement('div');
      c2.className = 'step-sub-dim gp-sensitive';
      c2.textContent = stepCrTok > 0 ? formatTokens(stepCrTok) : '';
      tdCache.append(c1, c2);
      setTip(tdCache, {
        key: `stepCache:${stepId}:${formatPct1(stepHitPct)}:${stepCrTok}`,
        title: '单步缓存命中明细',
        badge: stepPromptTok > 0 ? `${formatPct1(stepHitPct)}%` : '无输入',
        rows: [
          { color: '#14b8a6', label: '缓存读取', value: formatTokens(stepCrTok), sensitive: true },
          { color: '#3b82f6', label: '新输入 Token', value: formatTokens(stepInTok), sensitive: true },
          ...(stepSavedUsd > 0 ? [{ color: '#10b981', label: '单步省费', value: formatUsd(stepSavedUsd), sensitive: true }] : []),
        ],
      });

      // TTFT / TPS (wide/medium)
      const tdPerf = document.createElement('td');
      tdPerf.className = 'col-num col-perf tabular';
      const p1 = document.createElement('div');
      p1.className = ttftVal >= 18 ? 'text-warn' : '';
      p1.textContent = ttftVal > 0 ? `${ttftVal.toFixed(1)}s` : '--';
      const p2 = document.createElement('div');
      p2.className = 'step-sub-dim';
      p2.textContent = tpsVal > 0 ? `${tpsVal.toFixed(0)} t/s` : '';
      tdPerf.append(p1, p2);

      // Cost
      const tdCost = document.createElement('td');
      tdCost.className = 'col-num col-cost tabular gp-sensitive';
      tdCost.textContent = formatUsd(step.costUsd || 0);

      tr.append(tdTime, tdModel, tdTok, tdCache, tdPerf, tdCost);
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
        drawerTd.colSpan = 6;
        drawerTd.appendChild(buildStepDiagnosticDrawer(step));
        drawerTr.appendChild(drawerTd);
        tbody.appendChild(drawerTr);
      }
    }
  }

  function buildStepDiagnosticDrawer(step, { hideSessionLink = false } = {}) {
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
      const pctVal = (p.val / timeSum) * 100;
      seg.style.width = `${Math.max(4, pctVal).toFixed(1)}%`;
      seg.style.background = p.color;
      setTip(seg, {
        key: `wf:${p.key}:${p.val.toFixed(3)}`,
        title: p.label === 'TTFT' ? '首字等待 (TTFT)' : p.label === 'Stream' ? '流式输出与思考' : '工具调用执行',
        badge: `${pctVal.toFixed(1)}%`,
        rows: [{ color: p.color, label: '阶段耗时', value: formatDuration(p.val) }],
      });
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

    // 2. Token Breakdown (Input / CacheRead / Thinking / TextOut, or combined Output when provider omits thinking split)
    const inp = Math.max(0, Number(step.inputTokens || 0));
    const cache = Math.max(0, Number(step.cacheReadTokens || 0));
    const think = Math.max(0, Number(step.thinkingTokens || 0));
    const rawOut = Math.max(0, Number(step.outputTokens || 0));
    const hasThinkingSplit = step.hasThinkingSplit !== false && (step.hasThinkingSplit === true || think > 0);
    const textOut = Math.max(0, Number(step.textOutputTokens ?? Math.max(0, rawOut - think)));
    const combinedOut = Math.max(rawOut, think + textOut);
    const tokSum = Math.max(1, inp + cache + (hasThinkingSplit ? (think + textOut) : combinedOut));

    const tokSec = document.createElement('div');
    tokSec.className = 'drawer-sec';
    const tokHead = document.createElement('div');
    tokHead.className = 'drawer-sec-head';
    const tokTitle = document.createElement('span');
    tokTitle.textContent = hasThinkingSplit ? '4 向 Token 拆分' : '3 向 Token 拆分 (输出含思考)';
    const cacheBadge = document.createElement('span');
    cacheBadge.className = 'tabular';
    cacheBadge.textContent = `缓存命中 ${formatPct1(resolveStepCachePct(step))}%`;
    tokHead.append(tokTitle, cacheBadge);

    const tokBar = document.createElement('div');
    tokBar.className = 'waterfall-bar';
    const tokParts = hasThinkingSplit
      ? [
          { label: 'Input', val: inp, color: '#3b82f6' },
          { label: 'CacheRead', val: cache, color: '#14b8a6' },
          { label: 'Thinking', val: think, color: '#a855f7' },
          { label: 'TextOut', val: textOut, color: '#ec4899' },
        ]
      : [
          { label: 'Input', val: inp, color: '#3b82f6' },
          { label: 'CacheRead', val: cache, color: '#14b8a6' },
          { label: 'Output(含思考)', val: combinedOut, color: '#ec4899' },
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

    // 3. Context % (Privacy-Blur-safe!) + Tools + View Session Detail link
    const metaRow = document.createElement('div');
    metaRow.className = 'drawer-meta-row';
    const used = Number(step.usedTokens ?? (inp + cache));
    const lim = Math.max(1, Number(step.limitTokens || 256000));
    const ctxPct = Math.min(100, (used / lim) * 100);
    const ctxSpan = document.createElement('span');
    ctxSpan.className = 'drawer-ctx-pill tabular gp-sensitive';
    ctxSpan.textContent = `上下文 ${ctxPct.toFixed(1)}% (${formatTokens(used)} / ${formatTokens(lim)})`;
    metaRow.appendChild(ctxSpan);

    const roleInfo = resolveStepRole(step);
    const rolePill = document.createElement('span');
    rolePill.className = roleInfo.isSub ? 'tree-sub-tag' : 'drawer-ctx-pill';
    rolePill.textContent = roleInfo.label;
    metaRow.appendChild(rolePill);

    const rawSrc = String(step.clientSource || '').trim();
    if (rawSrc && rawSrc.toLowerCase() !== 'unknown') {
      const srcPill = document.createElement('span');
      srcPill.className = 'drawer-tool-tag';
      srcPill.textContent = rawSrc.toUpperCase();
      metaRow.appendChild(srcPill);
    }

    const tools = Array.isArray(step.tools) ? step.tools : [];
    for (const t of tools.slice(0, 8)) {
      const tag = document.createElement('span');
      tag.className = 'drawer-tool-tag';
      tag.textContent = t;
      metaRow.appendChild(tag);
    }

    const sessId = step.rootConversationId || step.conversationId;
    if (!hideSessionLink && sessId) {
      const sessBtn = document.createElement('button');
      sessBtn.type = 'button';
      sessBtn.className = 'drawer-session-link';
      sessBtn.textContent = '查看会话详情 ›';
      sessBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openSessionDrill(sessId);
      });
      metaRow.appendChild(sessBtn);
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
    const tier = normalizeTierUi(selectedPlanTier);
    for (const seg of [els.mCalPlanTierSeg, els.switchPlanTierSeg]) {
      if (!seg) continue;
      for (const btn of seg.querySelectorAll('.cal-tier-btn')) {
        btn.classList.toggle('active', btn.dataset.tier === tier);
      }
    }
    if (els.mCalTierHint) {
      const p = PLAN_TIER_USD_HINTS[tier] || PLAN_TIER_USD_HINTS.ultra;
      els.mCalTierHint.textContent = `套餐参考 (${p.label} · quota_v3 模型/缓存/档位加权)：Gemini $${p.gemini.fiveHour}/$${p.gemini.weekly} · Claude/GPT $${p.claudeGpt.fiveHour}/$${p.claudeGpt.weekly}（保留贝叶斯 WLS 自学习预算）`;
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

  function renderBudgetSourceBadge(pool) {
    const toggleLabel = els.mCalCustomBudgetToggle?.closest('.cal-custom-toggle');
    if (!toggleLabel) return;
    const textSpan = toggleLabel.querySelector('span:not(.budget-source-badge)');
    if (textSpan && !textSpan.dataset.v2LabelApplied) {
      textSpan.textContent = '手动覆盖自定义预算 ($)（不勾选则保留贝叶斯 WLS 自学习）';
      textSpan.dataset.v2LabelApplied = '1';
    }
    let badge = document.getElementById('mCalBudgetSourceBadge');
    if (!badge) {
      badge = document.createElement('span');
      badge.id = 'mCalBudgetSourceBadge';
      badge.className = 'budget-source-badge hidden';
      toggleLabel.appendChild(badge);
    }

    const fiveSrc = pool.fiveHour?.budgetSource || (pool.fiveHour?.customBudgetUsd ? 'manual' : 'preset');
    const weekSrc = pool.weekly?.budgetSource || (pool.weekly?.customBudgetUsd ? 'manual' : 'preset');
    const isManual = fiveSrc === 'manual' || weekSrc === 'manual';
    const isLearned = !isManual && (fiveSrc === 'learned' || weekSrc === 'learned');
    const pMeta = buildModalPoolPrecisionMeta(pool, lastData);

    badge.classList.remove('hidden', 'is-learned', 'is-manual', 'is-preset');
    if (isManual) {
      badge.classList.add('is-manual');
      badge.textContent = '手动覆盖';
      setTip(badge, pMeta.freshnessLabel
        ? `当前已手动锁定预算（${pMeta.freshnessLabel}），取消勾选并恢复估算可重新启用 WLS 自学习`
        : '当前已手动锁定预算，取消勾选并恢复估算可重新启用 WLS 自学习');
    } else if (isLearned) {
      const learnedWin = fiveSrc === 'learned' ? pool.fiveHour : pool.weekly;
      const samples = Number(learnedWin?.wlsSamples ?? 0);
      const rmse = learnedWin?.wlsRmsePct != null && Number.isFinite(Number(learnedWin.wlsRmsePct))
        ? Number(learnedWin.wlsRmsePct)
        : null;
      const cumDp = learnedWin?.wlsCumDeltaPct != null && Number.isFinite(Number(learnedWin.wlsCumDeltaPct))
        ? Number(learnedWin.wlsCumDeltaPct)
        : null;
      const parts = ['WLS 自学习'];
      if (samples > 0) parts.push(`${samples}跨度`);
      if (rmse !== null) parts.push(`RMSE ${rmse.toFixed(1)}%`);
      badge.classList.add('is-learned');
      badge.textContent = parts.join(' · ');
      const b5 = Number(pool.fiveHour?.budgetUsd || 0);
      const b7 = Number(pool.weekly?.budgetUsd || 0);
      const rawEqWls = Number(pool.carpool?.estimatedRawWeeklyBudgetUsd || 0);
      setTip(badge, {
        key: `wls:${pool.id}:${b5.toFixed(1)}:${b7.toFixed(1)}:${rawEqWls}:${samples}`,
        title: '自动学习额度估算',
        badge: pMeta.freshnessLabel || '',
        rows: [
          ...(rawEqWls > 0 ? [{ color: '#10b981', label: '本周总容量约', value: `~$${Math.round(rawEqWls)}`, sensitive: true }] : []),
          ...(cumDp !== null ? [{ color: '#3b82f6', label: '累计校准降幅', value: `${cumDp.toFixed(1)}%` }] : []),
          ...(rmse !== null ? [{ color: '#a855f7', label: '估算平均误差', value: `±${rmse.toFixed(1)}%` }] : []),
        ],
      });
    } else {
      badge.classList.add('is-preset');
      badge.textContent = pMeta.freshnessLabel ? `档位预设 · ${pMeta.freshnessLabel}` : '档位预设';
      setTip(badge, '使用当前套餐档位的 quota_v3 默认预算（模型家族 + 0.5x 缓存读 + 推理档位加权），累积观测 >= 6% 后自动启用 WLS 自学习');
    }
  }

  // Preserves dataset.origResetAt & dataset.origResetText fix from v3.2.4!
  function syncManualCalFields(data, { resetCustomToggle = false, fromAutoRefresh = false } = {}) {
    syncModalAccountBadges(data || lastData);
    const pools = getKnownPools(data || lastData);
    if (!pools.length || !els.mCalPool) return;
    const targetId = els.mCalPool.value || pools[0].id;
    const pool = pools.find((p) => p.id === targetId) || pools[0];
    if (!pool) return;
    els.mCalPool.value = pool.id;

    if (!isPersistingPlanTier) {
      selectedPlanTier = normalizeTierUi(pool.planTier || data?.planTier || selectedPlanTier || 'ultra');
    }

    const fiveSrc = pool.fiveHour?.budgetSource || (pool.fiveHour?.customBudgetUsd ? 'manual' : 'preset');
    const weekSrc = pool.weekly?.budgetSource || (pool.weekly?.customBudgetUsd ? 'manual' : 'preset');
    const isManualBudget = fiveSrc === 'manual' || weekSrc === 'manual';

    if (resetCustomToggle) {
      customBudgetEdited = false;
      if (els.mCalCustomBudgetToggle) els.mCalCustomBudgetToggle.checked = isManualBudget;
      toggleCustomBudgetInputs();
    } else if (!customBudgetEdited) {
      if (els.mCalCustomBudgetToggle) els.mCalCustomBudgetToggle.checked = isManualBudget;
      toggleCustomBudgetInputs();
    }

    renderBudgetSourceBadge(pool);

    const defaults = getTierPoolDefaults(selectedPlanTier, pool.id);
    updatePlanTierUi();

    if (fromAutoRefresh && document.activeElement && els.modalCalDrawer?.contains(document.activeElement)) {
      return;
    }

    els.mCalMode.value = pool.sourceMode === 'calibrated' ? 'calibrated' : 'usage';
    toggleCalModeInputs();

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
    syncCarpoolSettingsUi(data || lastData, { fromAutoRefresh });
  }

  let carpoolResetConfirmArmed = false;
  let carpoolResetConfirmTimer = null;

  function syncCarpoolSettingsUi(data, { fromAutoRefresh = false } = {}) {
    if (!els.carpoolSettingsCard) return;
    const pools = getKnownPools(data || lastData);
    const cp = data?.quota?.carpool || pools.find((p) => p?.carpool)?.carpool || { enabled: false, seats: 3, warnThresholdPct: 33.3 };
    const enabled = Boolean(cp.enabled);
    const seats = Number(cp.seats) || 3;
    const warnPct = Number(cp.warnThresholdPct) || Number((100 / seats).toFixed(1));

    if (els.carpoolEnabledToggle && !(fromAutoRefresh && document.activeElement === els.carpoolEnabledToggle)) {
      els.carpoolEnabledToggle.checked = enabled;
    }
    if (els.carpoolStatusBadge) {
      els.carpoolStatusBadge.textContent = enabled ? `${seats}人 · 上限 ${warnPct}%` : '已关闭';
      els.carpoolStatusBadge.classList.toggle('is-on', enabled);
    }
    if (els.carpoolConfigBody) {
      els.carpoolConfigBody.classList.toggle('hidden', !enabled);
    }
    if (els.carpoolSeatsSeg) {
      for (const btn of els.carpoolSeatsSeg.querySelectorAll('.cal-tier-btn')) {
        btn.classList.toggle('active', Number(btn.dataset.seats) === seats);
      }
      if (enabled && typeof window.__agyInitLiquidGlassSegments === 'function') {
        window.__agyInitLiquidGlassSegments(els.carpoolSettingsCard);
      }
    }
    if (els.carpoolWarnPctInput && !(fromAutoRefresh && document.activeElement === els.carpoolWarnPctInput)) {
      els.carpoolWarnPctInput.value = String(warnPct);
    }

    if (els.carpoolPoolsMiniHost && enabled) {
      if (fromAutoRefresh && document.activeElement && els.carpoolPoolsMiniHost.contains(document.activeElement)) {
        return;
      }
      els.carpoolPoolsMiniHost.textContent = '';
      for (const p of pools) {
        const pc = p?.carpool;
        if (!pc) continue;
        const box = document.createElement('div');
        box.className = 'carpool-mini-box';

        const top = document.createElement('div');
        top.className = 'carpool-mini-top';
        const nm = document.createElement('strong');
        nm.textContent = (p.id === 'claudeGpt' || p.id === 'claude_gpt') ? 'Claude+GPT' : 'Gemini';
        const pct = document.createElement('span');
        pct.className = `tabular${pc.alertLevel === 'danger' ? ' text-danger' : pc.alertLevel === 'warn' ? ' text-warn' : ''}`;
        const matePart = pc.teammatesSharePct != null ? ` · 车友 ~${pc.teammatesSharePct}%` : '';
        pct.textContent = `本机 ${pc.localSharePct}%${matePart}`;
        top.append(nm, pct);

        const sub = document.createElement('div');
        sub.className = 'carpool-mini-sub tabular gp-sensitive';
        const rawEqMini = Number(pc.estimatedRawWeeklyBudgetUsd || 0);
        sub.textContent = rawEqMini > 0
          ? `本周期约 ${formatUsd(pc.localCycleRawCostUsd || 0)} / ~${formatUsd(rawEqMini)}`
          : `本周期约 ${formatUsd(pc.localCycleRawCostUsd || 0)}`;

        const calRow = document.createElement('div');
        calRow.className = 'carpool-mini-cal';
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.className = 'cal-input carpool-mini-input tabular';
        inp.min = '0.5';
        inp.max = '100';
        inp.step = '0.1';
        inp.placeholder = '已知本机占比%';
        inp.setAttribute('aria-label', `${nm.textContent} 已知本机占比百分比`);

        const applyBtn = document.createElement('button');
        applyBtn.type = 'button';
        applyBtn.className = 'btn-xs';
        applyBtn.textContent = '反算锁定';
        applyBtn.addEventListener('click', async () => {
          const val = Number(inp.value);
          if (!Number.isFinite(val) || val <= 0 || val > 100) {
            showToast('请输入 0.5 ~ 100 之间的本机占比 %');
            return;
          }
          applyBtn.disabled = true;
          const ok = await submitCalibration(
            { carpool: { calibrateLocalShare: { poolId: p.id, targetLocalPct: val } } },
            els.carpoolSaveStatus,
            `已按 ${val}% 反算锁定 ${nm.textContent} 周预算 ✓`
          );
          if (ok) inp.value = '';
          applyBtn.disabled = false;
        });

        calRow.append(inp, applyBtn);
        if (pc.budgetSource === 'manual') {
          const unlockBtn = document.createElement('button');
          unlockBtn.type = 'button';
          unlockBtn.className = 'btn-xs';
          unlockBtn.textContent = '解锁';
          unlockBtn.addEventListener('click', async () => {
            unlockBtn.disabled = true;
            await submitCalibration(
              { carpool: { unlockBudgetPoolId: p.id } },
              els.carpoolSaveStatus,
              `已恢复 ${nm.textContent} 抗污染自学习 ✓`
            );
            unlockBtn.disabled = false;
          });
          calRow.appendChild(unlockBtn);
        }

        box.append(top, sub, calRow);
        els.carpoolPoolsMiniHost.appendChild(box);
      }
    }
  }

  async function submitCalibration(payload, statusEl, successMsg = '已应用校准 ✓') {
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
      const deduplicated = Boolean(out?.deduplicated);
      const finalMsg = deduplicated ? '刚刚已自动对齐，无需重复校准' : successMsg;
      if (statusEl) {
        statusEl.textContent = finalMsg;
        setTimeout(() => { if (statusEl.textContent === finalMsg) statusEl.textContent = ''; }, deduplicated ? 2600 : 2000);
      }
      await loadAnalytics({ preserveScroll: true });
      syncManualCalFields(lastData);
      return deduplicated ? 'deduplicated' : true;
    } catch (err) {
      if (statusEl) {
        statusEl.classList.add('error');
        statusEl.textContent = err.message || '校准失败';
      }
      showToast(err.message || '校准失败', { isError: true });
      return false;
    }
  }

  async function selectAndPersistPlanTier(rawTier, statusEl = els.switchAccountStatus) {
    const nextTier = normalizeTierUi(rawTier);
    selectedPlanTier = nextTier;
    updatePlanTierUi();
    const reqSeq = ++planTierRequestSeq;
    isPersistingPlanTier = true;
    try {
      const ok = await submitCalibration(
        { planTier: nextTier },
        statusEl,
        `已切换套餐档位：${tierLabelUi(nextTier)} ✓`
      );
      if (ok && reqSeq === planTierRequestSeq) {
        showToast(`已切换套餐档位：${tierLabelUi(nextTier)}`);
      }
      return ok;
    } finally {
      if (reqSeq === planTierRequestSeq) {
        isPersistingPlanTier = false;
        if (lastData) syncManualCalFields(lastData);
      }
    }
  }

  async function runSwitchAccountReset(statusEl = els.switchAccountStatus) {
    const lbl = tierLabelUi(selectedPlanTier);
    const ok = await submitCalibration(
      { switchAccount: true, planTier: selectedPlanTier },
      statusEl,
      `已切换新账号并重置双池锚点 (${lbl}) ✓`
    );
    if (ok) {
      showToast(`已重置新账号锚点为 100% (${lbl})`);
    }
    return ok;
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

    const fmLabel = hostPlatformState.fileManagerLabel;
    if (stats.overThreshold || totalMB > 500) {
      const hint = document.createElement('div');
      hint.className = 'brain-hint-banner';
      hint.textContent = `提示：Brain 占用已超 ${stats.thresholdMB || 500} MB，可通过下方「在${fmLabel}中显示」按需手动归档或清理。`;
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
      const pctVal = (c.bytes / catSum) * 100;
      seg.style.width = `${Math.max(2, pctVal).toFixed(1)}%`;
      seg.style.background = c.color;
      setTip(seg, {
        key: `braincat:${c.label}:${c.bytes}`,
        title: c.label,
        badge: `${pctVal.toFixed(1)}%`,
        rows: [{ color: c.color, label: '磁盘占用', value: formatBytesMB(c.bytes) }],
      });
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
        setTip(title, s.title || s.path || '');
        const sz = document.createElement('span');
        sz.className = 'brain-sess-size tabular';
        const sessBytes = Number(s.totalBytes ?? s.bytes ?? (Number(s.totalMB ?? s.mb ?? 0) * 1024 * 1024));
        sz.textContent = formatBytesMB(sessBytes);
        info.append(title, sz);

        const brainSep = String(stats.brainDir || '').includes('\\') ? '\\' : '/';
        const revealPath = s.path || (stats.brainDir && s.id ? `${stats.brainDir}${brainSep}${s.id}` : '');
        const revealBtn = document.createElement('button');
        revealBtn.type = 'button';
        revealBtn.className = 'btn-xs';
        revealBtn.textContent = `在${fmLabel}中显示`;
        revealBtn.disabled = !revealPath;
        revealBtn.addEventListener('click', async () => {
          if (!revealPath) return;
          revealBtn.disabled = true;
          try {
            const res = await apiFetch('/api/reveal-path', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ path: revealPath }),
            });
            const out = await res.json().catch(() => ({}));
            if (!res.ok || out?.ok === false) {
              showToast(out?.error || `无法打开${fmLabel}（沙盒或路径受限）`, { isError: true });
            }
          } catch {
            showToast(`无法调用${fmLabel}打开路径`, { isError: true });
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
    if (els.refreshDoctorBtn) {
      els.refreshDoctorBtn.disabled = true;
      els.refreshDoctorBtn.textContent = '检查中...';
    }
    try {
      const res = await apiFetch('/api/doctor', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (res.ok && data) {
        lastDoctorData = data;
        renderDoctorCard(data);
        return;
      }
      throw new Error(`HTTP ${res.status}`);
    } catch {
      if (lastData?.doctor) {
        renderDoctorCard(lastData.doctor);
      } else if (els.doctorHost) {
        els.doctorHost.innerHTML = '<div class="chart-empty-state">无法读取 Doctor 诊断信息，请稍后重试</div>';
      }
    } finally {
      if (els.refreshDoctorBtn) {
        els.refreshDoctorBtn.disabled = false;
        els.refreshDoctorBtn.textContent = '↻ 检查';
      }
    }
  }

  function renderDoctorCard(doc) {
    const host = els.doctorHost;
    if (!host || !doc) return;
    syncPlatformFromServer(doc);
    host.textContent = '';

    const sq = doc.sqlite || {};
    const platformName = doc.platform === 'win32'
      ? 'Windows'
      : (doc.platform === 'darwin' ? 'macOS' : (doc.platform || (hostPlatformState.isWindows ? 'Windows' : 'macOS')));
    const rows = [
      ['版本', `v${doc.version || '3.5.0'} (${platformName})`],
      ['价格表版本', doc.pricingVersion || '--'],
      ['SQLite 只读状态', `正常 ${sq.openedNormal ?? 0} · 回退 ${sq.openedImmutableFallback ?? 0} · 失败 ${sq.failedDbs ?? 0}`],
      ['额度锚点状态', doc.quotaStale ? '已过期 (>12h)' : '正常'],
      [
        '本地会话 / 轮次',
        doc.archivedConversations > 0
          ? `${doc.totalConversations ?? 0} 会话 (含 ${doc.archivedConversations} 已归档) · ${doc.totalTurns ?? 0} 轮`
          : `${doc.totalConversations ?? 0} 会话 · ${doc.totalTurns ?? 0} 轮`,
      ],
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
      setTip(vEl, String(v));
      item.append(kEl, vEl);
      host.appendChild(item);
    }
  }

  // =========================================================
  // SESSION DRILL-DOWN RENDERER (FIXED SCHEMA + CALLS TABLE + SCROLL RESTORE)
  // =========================================================
  function openSessionDrill(sessionId) {
    if (!sessionId) return;
    if (!uiState.sessionDrillId) {
      const curPane = getTabPaneEl(uiState.activeTab);
      if (curPane) uiState.tabScrollTop[uiState.activeTab] = curPane.scrollTop;
    }
    uiState.sessionDrillId = String(sessionId);
    uiState.sessionPage = 1;
    uiState.sessionExpandedStepId = '';
    window.AgyCharts?.hideGlobalTooltip?.();

    // Show clean loading state immediately (prevents flashing previous session!)
    els.sessionLoadingState?.classList.remove('hidden');
    els.sessionContentWrap?.classList.add('hidden');
    renderTabVisibility();
    if (els.sessionView) els.sessionView.scrollTop = 0;
    loadAnalytics();
  }

  function exitSessionDrill() {
    if (!uiState.sessionDrillId) return;
    uiState.sessionDrillId = '';
    uiState.sessionExpandedStepId = '';
    window.AgyCharts?.hideGlobalTooltip?.();
    renderTabVisibility();
    if (lastData) {
      renderAllViews(lastData);
      const pane = getTabPaneEl(uiState.activeTab);
      const savedTop = uiState.tabScrollTop[uiState.activeTab] || 0;
      if (pane) requestAnimationFrame(() => { pane.scrollTop = savedTop; });
    } else {
      loadAnalytics();
    }
  }

  function renderSessionCallsTable(data) {
    const tbody = els.sessionCallsBody;
    if (!tbody) return;
    tbody.textContent = '';

    // Prefer rich stepDetails (clickable inline diagnostic drawer!), fallback to calls.items
    const richSteps = Array.isArray(data?.stepDetails) && data.stepDetails.length ? data.stepDetails : null;
    const callsObj = data?.calls || {};
    const pageSize = 15;
    let pageItems = [];
    let totalCount = 0;
    let totalPages = 1;
    let curPage = Math.max(1, uiState.sessionPage || 1);

    if (richSteps) {
      totalCount = richSteps.length;
      totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
      curPage = Math.min(curPage, totalPages);
      uiState.sessionPage = curPage;
      const start = (curPage - 1) * pageSize;
      pageItems = richSteps.slice(start, start + pageSize);
    } else {
      pageItems = Array.isArray(callsObj.items) ? callsObj.items : [];
      totalCount = Number(callsObj.total || pageItems.length);
      totalPages = Math.max(1, Number(callsObj.totalPages || 1));
      curPage = Math.max(1, Math.min(totalPages, Number(callsObj.page || curPage)));
      uiState.sessionPage = curPage;
    }

    const totalTurnsAll = Number(data?.stepDetailsTotal ?? data?.kpi?.totalTurns ?? totalCount);
    const isCapped = Boolean(richSteps && totalTurnsAll > richSteps.length);
    if (els.sessionCallsTitle) {
      els.sessionCallsTitle.textContent = isCapped
        ? `会话调用明细 (${richSteps.length} / ${totalTurnsAll})`
        : `会话调用明细 (${totalCount})`;
    }
    if (els.sessionCallsMeta) {
      els.sessionCallsMeta.textContent = isCapped
        ? `仅含最近 ${richSteps.length} 条 · 每页 ${pageSize} 条`
        : `第 ${curPage} 页 · 每页 ${pageSize} 条`;
    }
    if (els.sPageIndicator) els.sPageIndicator.textContent = `${curPage} / ${totalPages}`;
    if (els.sPrevPageBtn) els.sPrevPageBtn.disabled = curPage <= 1;
    if (els.sNextPageBtn) els.sNextPageBtn.disabled = curPage >= totalPages;
    els.sessionCallsEmpty?.classList.toggle('hidden', pageItems.length > 0);

    for (let idx = 0; idx < pageItems.length; idx++) {
      const step = pageItems[idx];
      const stepId = String(step.id || `${step.timestamp || step.time || idx}-${idx}`);
      const isExpanded = uiState.sessionExpandedStepId === stepId;

      const tr = document.createElement('tr');
      tr.className = `step-row${isExpanded ? ' is-expanded' : ''}`;

      const timeStr = step.timestamp ? formatShortTime(step.timestamp) : (step.time || '--');
      const tdTime = document.createElement('td');
      tdTime.className = 'col-time tabular';
      const tDiv = document.createElement('div');
      tDiv.className = 'step-time-txt';
      const chev = document.createElement('span');
      chev.className = 'step-expand-chevron';
      chev.textContent = isExpanded ? '▾' : '▸';
      tDiv.append(chev, document.createTextNode(timeStr));
      tdTime.appendChild(tDiv);

      const roleInfo = resolveStepRole(step);
      const tdModel = document.createElement('td');
      tdModel.className = 'col-model';
      const mName = document.createElement('div');
      mName.className = 'step-model-name';
      mName.textContent = String(step.modelDisplay || step.model || roleInfo.label).replace(/^models\//, '');
      tdModel.appendChild(mName);
      const subLine = document.createElement('div');
      subLine.className = 'step-conv-sub';
      const toolsStr = Array.isArray(step.tools) && step.tools.length ? ` · ${step.tools.slice(0, 3).join(', ')}` : '';
      subLine.textContent = `${roleInfo.label}${toolsStr}`;
      setTip(subLine, subLine.textContent);
      tdModel.appendChild(subLine);
      const inlineT = document.createElement('div');
      inlineT.className = 'step-inline-time tabular';
      inlineT.textContent = `${isExpanded ? '▾' : '▸'} ${timeStr}`;
      tdModel.appendChild(inlineT);

      const cachePct = formatPct1(resolveStepCachePct(step));
      const ttftVal = Number(step.ttftSec || 0);

      const tdTok = document.createElement('td');
      tdTok.className = 'col-num col-tok tabular';
      const tokMain = document.createElement('div');
      tokMain.className = 'gp-sensitive';
      tokMain.textContent = formatTokens(step.totalTokens || 0);
      tdTok.appendChild(tokMain);
      const inlineP = document.createElement('div');
      inlineP.className = 'step-inline-perf';
      inlineP.textContent = `缓存 ${cachePct}%${ttftVal > 0 ? ` · ${ttftVal.toFixed(1)}s` : ''}`;
      tdTok.appendChild(inlineP);

      const tdPerf = document.createElement('td');
      tdPerf.className = 'col-num col-perf tabular';
      const p1 = document.createElement('div');
      p1.textContent = `${cachePct}%`;
      const p2 = document.createElement('div');
      p2.className = 'step-sub-dim';
      p2.textContent = ttftVal > 0 ? `${ttftVal.toFixed(1)}s` : '';
      tdPerf.append(p1, p2);

      const tdCost = document.createElement('td');
      tdCost.className = 'col-num col-cost tabular gp-sensitive';
      tdCost.textContent = formatUsd(step.costUsd ?? step.estimatedCostUsd ?? 0);

      tr.append(tdTime, tdModel, tdTok, tdPerf, tdCost);
      tr.addEventListener('click', () => {
        uiState.sessionExpandedStepId = uiState.sessionExpandedStepId === stepId ? '' : stepId;
        renderSessionCallsTable(data);
      });
      tbody.appendChild(tr);

      if (isExpanded) {
        const drawerTr = document.createElement('tr');
        drawerTr.className = 'step-drawer-row';
        const drawerTd = document.createElement('td');
        drawerTd.colSpan = 5;
        drawerTd.appendChild(buildStepDiagnosticDrawer(step, { hideSessionLink: true }));
        drawerTr.appendChild(drawerTd);
        tbody.appendChild(drawerTr);
      }
    }
  }

  function renderSessionDrillView(data) {
    renderTopStatusPill(data);

    els.sessionLoadingState?.classList.add('hidden');
    els.sessionContentWrap?.classList.remove('hidden');

    const sess = data?.session || {};
    const kpi = data?.kpi || {};
    const timing = data?.timing || {};
    const roi = data?.cacheRoi || {};

    if (els.sessionDrillTitle) els.sessionDrillTitle.textContent = sess.title || '会话详情';
    if (els.sessionDrillMeta) els.sessionDrillMeta.textContent = [sess.workspace, sess.primaryModelDisplay].filter(Boolean).join(' · ');

    const used = Number(sess.contextUsed ?? sess.currentContextTokens ?? 0);
    const limit = Math.max(1, Number(sess.contextLimit || 256000));
    const pct = Number.isFinite(Number(sess.contextPct)) && Number(sess.contextPct) > 0
      ? Math.min(100, Number(sess.contextPct))
      : Math.min(100, (used / limit) * 100);

    const totalTok = Number(kpi.totalTokens ?? sess.totalTokens ?? 0);
    const mainTurns = Number(kpi.mainTurns ?? sess.mainTurns ?? 0);
    const subTurns = Number(kpi.subagentTurns ?? sess.subagentTurns ?? 0);
    const drillHitPct = resolveRoiHitPct(roi, kpi, sess);
    const cacheReadTok = Number(kpi.cacheReadTokens ?? sess.cacheReadTokens ?? 0);
    const activeSec = Number(timing.activeTimeSec ?? timing.activeDurationSec ?? sess.activeTimeSec ?? sess.activeSec ?? 0);
    const decodeTps = Number(timing.decodeTps ?? sess.decodeTps ?? 0);
    const mainTps = Number(timing.mainDecodeTps ?? sess.mainDecodeTps ?? 0);
    const subTps = Number(timing.subagentDecodeTps ?? sess.subagentDecodeTps ?? 0);

    if (els.sKpiCtx) els.sKpiCtx.textContent = formatTokens(used);
    if (els.sKpiCtxSub) els.sKpiCtxSub.textContent = `上限 ${formatTokens(limit)} (${pct.toFixed(1)}%)`;
    if (els.sKpiTokens) els.sKpiTokens.textContent = formatTokens(totalTok);
    const costNote = Number(kpi.estimatedCostUsd || 0) > 0 ? ` · ${formatUsd(kpi.estimatedCostUsd)}` : '';
    if (els.sKpiTokensSub) els.sKpiTokensSub.textContent = `主 ${mainTurns} · 子 ${subTurns}${costNote}`;
    if (els.sKpiCache) els.sKpiCache.textContent = `${formatPct1(drillHitPct)}%`;
    if (els.sKpiCacheSub) els.sKpiCacheSub.textContent = `命中 ${formatTokens(cacheReadTok)}`;
    if (els.sKpiTiming) els.sKpiTiming.textContent = formatDuration(activeSec);
    if (els.sKpiTimingSub) {
      els.sKpiTimingSub.textContent =
        mainTps > 0 && subTps > 0
          ? `主 ${Math.round(mainTps)} · 子 ${Math.round(subTps)} tok/s`
          : decodeTps > 0
            ? `${decodeTps.toFixed(1)} tok/s`
            : `${Number(kpi.toolCallCount || 0)} 次工具`;
    }
    if (els.sessionCtxPct) els.sessionCtxPct.textContent = `${pct.toFixed(1)}%`;

    window.AgyCharts?.updateContextBarInPlace?.(els.sessionContextBar, {
      usedTokens: used,
      limitTokens: limit,
      breakdown: sess.composition || sess.contextComposition || {},
    });

    const timeline = Array.isArray(data?.timeline) ? data.timeline : (Array.isArray(sess.timeline) ? sess.timeline : []);
    if (els.sessionCompactBadge) {
      els.sessionCompactBadge.textContent = sess.compactedCount > 0
        ? `共 ${timeline.length} 步 · 已压缩 ×${sess.compactedCount}`
        : `共 ${timeline.length} 步 · 红线表示触发压缩`;
    }
    window.AgyCharts?.renderSessionTimeline?.(els.sessionTimelineChart, timeline);
    renderSessionCallsTable(data);
    window.AgyCharts?.reconcileGlobalTooltipAnchor?.();
  }

  function renderAllViews(data) {
    renderTopStatusPill(data);
    if (uiState.activeTab === 'live') {
      renderLiveTab(data);
      lastTabRenderSig.live = buildTabRenderSig(data, 'live');
    } else if (uiState.activeTab === 'analytics') {
      renderAnalyticsTab(data);
      lastTabRenderSig.analytics = buildTabRenderSig(data, 'analytics');
    } else if (uiState.activeTab === 'steps') {
      if (uiState.stepsSub === 'loess') renderLoessView(data);
      else renderStepsTable(data);
      lastTabRenderSig.steps = buildTabRenderSig(data, 'steps');
    } else if (uiState.activeTab === 'settings') {
      if (uiState.settingsSub === 'calibration') syncManualCalFields(data, { fromAutoRefresh: true });
      else if (uiState.settingsSub === 'appearance' && data?.doctor && !lastDoctorData) renderDoctorCard(data.doctor);
    }
    window.AgyCharts?.reconcileGlobalTooltipAnchor?.();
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

  async function deliverExportPayload({ blob, text, filename, isText }) {
    let downloadOk = false;
    try {
      triggerBlobDownload(blob, filename);
      downloadOk = true;
    } catch {
      downloadOk = false;
    }
    if (isEmbeddedFrame && isText && text) {
      const copied = await writeClipboardText(text);
      if (copied) {
        showToast(downloadOk ? `已导出 ${filename}（已同步复制到剪贴板）` : `沙盒限制下载，已复制 ${filename} 到剪贴板`);
        return true;
      }
    }
    if (downloadOk) {
      showToast(`已导出 ${filename}`);
      return true;
    }
    if (isText && text) {
      const copied = await writeClipboardText(text);
      if (copied) {
        showToast('下载受限，已复制到剪贴板');
        return true;
      }
    }
    showToast('导出失败：当前环境阻止文件下载', { isError: true });
    return false;
  }

  async function runExport(format) {
    closeExportDropdown();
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
      let textPayload = out.text || '';
      const isText = format === 'md' || format === 'csv' || format === 'json';
      if (out.base64) {
        const bin = atob(out.base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        blob = new Blob([bytes], { type: out.mimeType || 'application/octet-stream' });
        if (isText && !textPayload) textPayload = new TextDecoder().decode(bytes);
      } else {
        blob = new Blob([textPayload], { type: out.mimeType || 'text/plain;charset=utf-8' });
      }
      await deliverExportPayload({
        blob,
        text: textPayload,
        filename: out.filename || `gemipulse-report.${format}`,
        isText,
      });
    } catch (err) {
      if (format === 'md' && lastData) {
        const md = buildLocalMarkdownSummary(lastData);
        await deliverExportPayload({
          blob: new Blob([md], { type: 'text/markdown;charset=utf-8' }),
          text: md,
          filename: `gemipulse-${formatLocalYmd()}.md`,
          isText: true,
        });
      } else {
        showToast(`导出失败：${err?.message || '请稍后重试'}`, { isError: true });
      }
    }
  }

  function buildLocalMarkdownSummary(data) {
    const kpi = data?.kpi || {};
    const roi = data?.cacheRoi || {};
    const lines = [
      `# GemiPulse v3.5.0 用量简报 (${data?.dateRange?.start || formatLocalYmd()} ~ ${data?.dateRange?.end || formatLocalYmd()})`,
      '',
      `- **总 Token**: ${formatTokens(kpi.totalTokens || 0)}`,
      `- **参考费用**: ${formatUsd(kpi.estimatedCostUsd || 0)}`,
      `- **缓存命中率**: ${formatPct1(resolveRoiHitPct(roi, kpi))}% · 已省 ${formatUsd(roi.dollarsSavedUsd ?? kpi.cacheSavedUsd ?? 0)} (${formatPct1(clampPct(roi.savingsPct || 0))}%)`,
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
    if (!ok) {
      showToast('复制失败，请检查剪贴板权限', { isError: true });
      return;
    }
    showToast('已复制 Markdown 简报到剪贴板');
    if (!els.copyReportBtn) return;
    clearTimeout(copyFeedbackTimer);
    els.copyReportBtn.classList.add('copied');
    if (els.copyReportIcon) els.copyReportIcon.innerHTML = CHECK_ICON_SVG;
    copyFeedbackTimer = setTimeout(() => {
      els.copyReportBtn.classList.remove('copied');
      if (els.copyReportIcon) els.copyReportIcon.innerHTML = COPY_ICON_SVG;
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
      const jsonText = JSON.stringify(data, null, 2);
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
      const ok = await deliverExportPayload({
        blob,
        text: jsonText,
        filename: `gemipulse-backup-${formatLocalYmd()}.json`,
        isText: true,
      });
      if (els.backupStatus) els.backupStatus.textContent = ok ? '备份已导出' : '已尝试导出';
    } catch (err) {
      if (els.backupStatus) {
        els.backupStatus.classList.add('error');
        els.backupStatus.textContent = err.message || '导出失败';
      }
      showToast(err.message || '备份导出失败', { isError: true });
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
  function startSidecarFocusListener() {
    if (
      !isSidecarHost ||
      !isEmbeddedFrame ||
      isStandaloneModalPopup ||
      typeof window.sidecar?.ui?.toggleConversation !== 'function'
    ) {
      return;
    }
    let stopped = false;
    let lastSeq = 0;
    let lastHandledSeq = 0;
    let lastHandledAt = 0;
    window.addEventListener('beforeunload', () => {
      stopped = true;
    });
    (async function pollLoop() {
      while (!stopped) {
        try {
          const res = await apiFetch(`/api/focus-conversation/wait?after=${encodeURIComponent(String(lastSeq))}`, {
            method: 'GET',
            cache: 'no-store',
            headers: { 'X-Sidecar-Background-Poll': '1' },
          });
          if (!res.ok) {
            await new Promise((r) => setTimeout(r, 1500));
            continue;
          }
          const data = await res.json();
          if (data?.shutdown) {
            await new Promise((r) => setTimeout(r, 1500));
            continue;
          }
          const seq = Number(data?.seq) || 0;
          if (seq > lastSeq || seq < lastSeq) {
            lastSeq = seq;
          }
          const convId = typeof data?.conversationId === 'string' ? data.conversationId.trim() : '';
          if (convId && seq > 0 && !(seq === lastHandledSeq && Date.now() - lastHandledAt < 400)) {
            lastHandledSeq = seq;
            lastHandledAt = Date.now();
            try {
              window.sidecar.ui.toggleConversation(convId);
            } catch {
              // ignore host UI error
            }
          }
        } catch {
          if (stopped) break;
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
    })();
  }

  function connectEvents() {
    if (isSidecarHost) {
      startSidecarFocusListener();
      setInterval(() => {
        if (document.hidden || uiState.activeTab === 'settings') return;
        const el = document.activeElement;
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return;
        loadAnalytics({ preserveScroll: true, silent: true });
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
        sseDebounce = setTimeout(() => loadAnalytics({ preserveScroll: true, silent: true }), 260);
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

  els.backOverviewBtn?.addEventListener('click', exitSessionDrill);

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
      closeExportDropdown();
    }
  });

  // Tab 1 jump to calibration & account-switch banner actions
  const jumpToCalibration = () => {
    switchTab('settings');
    switchSettingsSub('calibration');
    setTimeout(() => els.pasteUsageInput?.focus(), 60);
  };
  els.jumpCalibrateBtn?.addEventListener('click', jumpToCalibration);
  els.quickBannerCalBtn?.addEventListener('click', jumpToCalibration);
  els.quickSwitchAccountBtn?.addEventListener('click', async () => {
    els.quickSwitchAccountBtn.disabled = true;
    await runSwitchAccountReset(null);
    els.quickSwitchAccountBtn.disabled = false;
  });

  // Tab 2 range pills & custom dates
  for (const pill of els.rangePills) {
    pill.addEventListener('click', () => {
      const next = pill.dataset.range;
      if (next === uiState.range && !uiState.day && !uiState.activeMonth && next !== 'custom') {
        return;
      }
      uiState.range = next;
      uiState.day = '';
      uiState.activeMonth = '';
      if (next === 'custom') {
        const curStart = lastData?.dateRange?.start || formatLocalYmd();
        const curEnd = lastData?.dateRange?.end || curStart;
        if (!uiState.from) uiState.from = els.customFromInput?.value || curStart;
        if (!uiState.to) uiState.to = els.customToInput?.value || curEnd;
      }
      updateAnalyticsFilterControls(lastData);
      loadAnalytics();
    });
  }

  const onCustomDate = () => {
    uiState.day = '';
    uiState.activeMonth = '';
    let fromVal = els.customFromInput?.value || '';
    let toVal = els.customToInput?.value || '';
    if (fromVal && toVal && fromVal > toVal) {
      [fromVal, toVal] = [toVal, fromVal];
      if (els.customFromInput) els.customFromInput.value = fromVal;
      if (els.customToInput) els.customToInput.value = toVal;
    }
    uiState.from = fromVal;
    uiState.to = toVal;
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

  if (els.trendMetricSeg) {
    for (const btn of els.trendMetricSeg.querySelectorAll('button')) {
      btn.addEventListener('click', () => {
        const nextMetric = btn.dataset.metric === 'cost'
          ? 'cost'
          : (btn.dataset.metric === 'cache' ? 'cache' : 'tokens');
        if (uiState.trendMetric === nextMetric) return;
        uiState.trendMetric = nextMetric;
        for (const b of els.trendMetricSeg.querySelectorAll('button')) b.classList.toggle('active', b === btn);
        if (lastData) {
          renderAdaptiveTrendCard(lastData);
          lastTabRenderSig.analytics = buildTabRenderSig(lastData, 'analytics');
        }
      });
    }
  }

  if (els.monthlyMetricSeg) {
    for (const btn of els.monthlyMetricSeg.querySelectorAll('button')) {
      btn.addEventListener('click', () => {
        const nextMetric = btn.dataset.metric === 'cost' ? 'cost' : 'tokens';
        if (uiState.monthlyMetric === nextMetric) return;
        uiState.monthlyMetric = nextMetric;
        for (const b of els.monthlyMetricSeg.querySelectorAll('button')) b.classList.toggle('active', b === btn);
        if (lastData) {
          renderMonthlyStackedCard(lastData);
          lastTabRenderSig.analytics = buildTabRenderSig(lastData, 'analytics');
        }
      });
    }
  }

  // Plan B M2 Token Donut mode switcher
  if (els.tokenModeSeg) {
    for (const btn of els.tokenModeSeg.querySelectorAll('button')) {
      btn.addEventListener('click', () => {
        uiState.tokenMode = btn.dataset.tmode || 'category';
        if (lastData) renderTokenAndTimingDonuts(lastData);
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

  // Plan B M5-7 Behavior Insights 3-in-1 bindings
  if (els.behaviorTabSeg) {
    for (const btn of els.behaviorTabSeg.querySelectorAll('button')) {
      btn.addEventListener('click', () => {
        uiState.behaviorTab = btn.dataset.btab || 'skills';
        if (lastData) renderBehaviorInsightsCard(lastData);
      });
    }
  }
  if (els.behaviorSortSeg) {
    for (const btn of els.behaviorSortSeg.querySelectorAll('button')) {
      btn.addEventListener('click', () => {
        uiState.behaviorSort = btn.dataset.bsort === 'recent' ? 'recent' : 'count';
        if (lastData) renderBehaviorInsightsCard(lastData);
      });
    }
  }
  els.behaviorSearch?.addEventListener('input', () => {
    uiState.behaviorSearch = els.behaviorSearch.value;
    if (lastData) renderBehaviorInsightsCard(lastData);
  });

  // Plan B M8 Workspace Sessions Wall search & sort
  els.sessionSearch?.addEventListener('input', () => {
    uiState.sessionSearch = els.sessionSearch.value;
    if (lastData) renderWorkspaceSessionsWall(lastData);
    clearTimeout(sessionSearchTimer);
    sessionSearchTimer = setTimeout(() => {
      if (uiState.activeTab === 'analytics' && !uiState.sessionDrillId) {
        loadAnalytics({ preserveScroll: true });
      }
    }, 320);
  });
  if (els.sessionSortSeg) {
    for (const btn of els.sessionSortSeg.querySelectorAll('button')) {
      btn.addEventListener('click', () => {
        uiState.sessionSort = btn.dataset.ssort || 'recent';
        if (lastData) renderWorkspaceSessionsWall(lastData);
      });
    }
  }

  // Session Detail calls pagination
  els.sPrevPageBtn?.addEventListener('click', () => {
    if (uiState.sessionPage <= 1) return;
    uiState.sessionPage -= 1;
    uiState.sessionExpandedStepId = '';
    if (lastSessionData?.stepDetails?.length) renderSessionCallsTable(lastSessionData);
    else loadAnalytics({ preserveScroll: true });
  });
  els.sNextPageBtn?.addEventListener('click', () => {
    uiState.sessionPage += 1;
    uiState.sessionExpandedStepId = '';
    if (lastSessionData?.stepDetails?.length) renderSessionCallsTable(lastSessionData);
    else loadAnalytics({ preserveScroll: true });
  });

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
    loadAnalytics({ preserveScroll: true });
  });

  if (els.stepAnomalyChips) {
    const anomalyChipTips = {
      '': '显示当前筛选范围内的全部调用轮次',
      slow_ttft: '首字响应延迟 (TTFT) ≥ 18 秒的慢请求',
      low_cache: '单步输入上下文 ≥ 10K Token 且缓存命中率 < 50%（自动过滤新会话首轮冷启动）',
      high_cost: '单步参考消耗费用 ≥ $0.50 的高开销请求',
      long_ctx: '单步上下文窗口占用 > 200K Token 的长上下文调用',
      compressed: '触发上下文自动摘要压缩 (/compact) 的轮次',
    };
    for (const chip of els.stepAnomalyChips.querySelectorAll('.anomaly-chip')) {
      const code = chip.dataset.anomaly || '';
      if (anomalyChipTips[code]) {
        setTip(chip, anomalyChipTips[code]);
      }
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

  // Account Switch / Anchor Reset controls
  if (els.switchPlanTierSeg) {
    for (const btn of els.switchPlanTierSeg.querySelectorAll('.cal-tier-btn')) {
      btn.addEventListener('click', () => {
        selectAndPersistPlanTier(btn.dataset.tier, els.switchAccountStatus);
      });
    }
  }
  els.switchAccountBtn?.addEventListener('click', async () => {
    els.switchAccountBtn.disabled = true;
    await runSwitchAccountReset(els.switchAccountStatus);
    els.switchAccountBtn.disabled = false;
  });

  // 1-Paste View Usage bindings (immediate parse on paste + debounced input!)
  els.pasteUsageInput?.addEventListener('paste', () => {
    clearTimeout(pasteParseTimer);
    setTimeout(() => runPasteParsePreview(els.pasteUsageInput.value), 0);
  });
  els.pasteUsageInput?.addEventListener('input', () => {
    clearTimeout(pasteParseTimer);
    pasteParseTimer = setTimeout(() => runPasteParsePreview(els.pasteUsageInput.value), 160);
  });

  async function readClipboardUniversal() {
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
    if (navigator.clipboard?.readText) {
      const txt = await navigator.clipboard.readText();
      if (typeof txt === 'string' && txt.trim()) return { text: txt, alreadyAutoSynced: false };
    }
    return { text: '', alreadyAutoSynced: false };
  }

  els.pasteClipboardBtn?.addEventListener('click', async () => {
    try {
      const clipRes = await readClipboardUniversal();
      if (clipRes.alreadyAutoSynced) {
        if (els.pasteCalStatus) {
          els.pasteCalStatus.classList.remove('error');
          els.pasteCalStatus.textContent = '刚刚已自动对齐，无需重复校准';
        }
        showToast('刚刚已自动对齐，无需重复校准');
        return;
      }
      const txt = clipRes.text;
      if (txt) {
        els.pasteUsageInput.value = txt;
        runPasteParsePreview(txt);
        return;
      }
      els.pasteUsageInput?.focus();
      const pasteKey = `${hostPlatformState.shortcutMod}V`;
      if (els.pasteCalStatus) els.pasteCalStatus.textContent = `剪贴板为空，请按 ${pasteKey} 直接粘贴到输入框`;
    } catch {
      els.pasteUsageInput?.focus();
      const pasteKey = `${hostPlatformState.shortcutMod}V`;
      if (els.pasteCalStatus) els.pasteCalStatus.textContent = `剪贴板权限受限，请按 ${pasteKey} 手动粘贴`;
      showToast(`请直接按 ${pasteKey} 粘贴到输入框`);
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
    const ok = await submitCalibration({ rawText, planTier: selectedPlanTier }, els.pasteCalStatus, '已应用全部校准 ✓');
    if (ok) {
      if (els.pasteUsageInput) els.pasteUsageInput.value = '';
      els.pastePreviewBox?.classList.add('hidden');
      showToast(ok === 'deduplicated' ? '刚刚已自动对齐，无需重复校准' : '已应用官方 View Usage 全部校准');
    } else {
      els.pasteApplyBtn.disabled = false;
    }
  });

  // Carpool mode controls (Tab 1 copy button + Tab 4.2 carpool config card)
  els.copyCarpoolReportBtn?.addEventListener('click', () => copyCarpoolReport());
  els.carpoolCopyReportBtn?.addEventListener('click', () => copyCarpoolReport(els.carpoolSaveStatus));

  els.carpoolEnabledToggle?.addEventListener('change', async () => {
    const enabled = Boolean(els.carpoolEnabledToggle.checked);
    await submitCalibration(
      { carpool: { enabled } },
      els.carpoolSaveStatus,
      enabled ? '已开启拼车周占比模式 ✓' : '已关闭拼车模式 ✓'
    );
  });

  if (els.carpoolSeatsSeg) {
    for (const btn of els.carpoolSeatsSeg.querySelectorAll('.cal-tier-btn')) {
      btn.addEventListener('click', async () => {
        const seats = Number.parseInt(btn.dataset.seats || '3', 10);
        if (!Number.isFinite(seats) || seats < 2 || seats > 10) return;
        const defaultWarn = Number((100 / seats).toFixed(1));
        if (els.carpoolWarnPctInput) els.carpoolWarnPctInput.value = String(defaultWarn);
        await submitCalibration(
          { carpool: { enabled: true, seats, warnThresholdPct: defaultWarn } },
          els.carpoolSaveStatus,
          `已切换为 ${seats}人拼车（个人上限 ${defaultWarn}%）✓`
        );
      });
    }
  }

  els.carpoolSaveBtn?.addEventListener('click', async () => {
    const warnVal = Number(els.carpoolWarnPctInput?.value);
    if (!Number.isFinite(warnVal) || warnVal < 1 || warnVal > 100) {
      if (els.carpoolSaveStatus) {
        els.carpoolSaveStatus.classList.add('error');
        els.carpoolSaveStatus.textContent = '个人周上限需在 1 ~ 100 之间';
      }
      return;
    }
    const activeSeatBtn = els.carpoolSeatsSeg?.querySelector('.cal-tier-btn.active');
    const seats = Number.parseInt(activeSeatBtn?.dataset?.seats || '3', 10) || 3;
    els.carpoolSaveBtn.disabled = true;
    await submitCalibration(
      { carpool: { enabled: Boolean(els.carpoolEnabledToggle?.checked ?? true), seats, warnThresholdPct: Number(warnVal.toFixed(1)) } },
      els.carpoolSaveStatus,
      `已保存拼车上限 ${Number(warnVal.toFixed(1))}% ✓`
    );
    els.carpoolSaveBtn.disabled = false;
  });

  els.carpoolResetCycleBtn?.addEventListener('click', async () => {
    if (!carpoolResetConfirmArmed) {
      carpoolResetConfirmArmed = true;
      els.carpoolResetCycleBtn.textContent = '确认重置本周期?';
      clearTimeout(carpoolResetConfirmTimer);
      carpoolResetConfirmTimer = setTimeout(() => {
        carpoolResetConfirmArmed = false;
        if (els.carpoolResetCycleBtn) els.carpoolResetCycleBtn.textContent = '↻ 重置本周期';
      }, 3500);
      return;
    }
    clearTimeout(carpoolResetConfirmTimer);
    carpoolResetConfirmArmed = false;
    els.carpoolResetCycleBtn.textContent = '↻ 重置本周期';
    els.carpoolResetCycleBtn.disabled = true;
    await submitCalibration(
      { carpool: { resetCycle: true } },
      els.carpoolSaveStatus,
      '已归档并重置本周期计数 ✓'
    );
    els.carpoolResetCycleBtn.disabled = false;
  });

  // Manual calibration form (PRESERVING dataset.origResetAt fix from v3.2.4!)
  if (els.mCalPlanTierSeg) {
    for (const btn of els.mCalPlanTierSeg.querySelectorAll('.cal-tier-btn')) {
      btn.addEventListener('click', () => {
        selectAndPersistPlanTier(btn.dataset.tier, els.mCalStatus);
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

  function handleExitShortcut() {
    if (uiState.sessionDrillId) {
      exitSessionDrill();
      return true;
    }
    if (isStandaloneModalPopup) {
      closeModal();
      return true;
    }
    return false;
  }
  window.__agyModalHandleExitShortcut = handleExitShortcut;

  // Keyboard shortcuts (Shadow-DOM-safe isEditableKeyTarget)
  document.addEventListener('keydown', (ev) => {
    const modPressed = hostPlatformState.isMac
      ? (ev.metaKey && !ev.ctrlKey)
      : (ev.ctrlKey && !ev.metaKey);
    const isCloseShortcut = modPressed && !ev.altKey && !ev.shiftKey
      && (ev.key === 'w' || ev.key === 'W' || ev.code === 'KeyW');
    if (isCloseShortcut) {
      if (uiState.sessionDrillId || isStandaloneModalPopup) {
        ev.preventDefault();
        ev.stopPropagation();
        handleExitShortcut();
      }
      return;
    }

    if (ev.key === 'Escape') {
      if (els.exportDropdown && !els.exportDropdown.classList.contains('hidden')) {
        closeExportDropdown();
        return;
      }
      if (uiState.sessionDrillId && uiState.sessionExpandedStepId) {
        uiState.sessionExpandedStepId = '';
        if (lastSessionData) renderSessionCallsTable(lastSessionData);
        return;
      }
      if (uiState.expandedStepId) {
        uiState.expandedStepId = '';
        if (lastData) renderStepsTable(lastData);
        return;
      }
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
  }, true);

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
      if (!lastData) loadAnalytics({ force: true });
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
      loadAnalytics({ force: true });
      return;
    }
    uiState.sessionDrillId = '';
    if (view === 'analytics' || eff === 'models' || eff === 'analytics' || eff === 'insights') uiState.activeTab = 'analytics';
    else if (view === 'steps' || eff === 'steps') uiState.activeTab = 'steps';
    else if (eff === 'calibration') { uiState.activeTab = 'settings'; uiState.settingsSub = 'calibration'; }
    else if (eff === 'appearance') { uiState.activeTab = 'settings'; uiState.settingsSub = 'appearance'; ensureDiagnosticsLoaded(); }
    else uiState.activeTab = 'live';
    renderTabVisibility();
    loadAnalytics({ force: true });
  };

  // =========================================================
  // APPLE LIQUID GLASS SLIDING LENS (ZERO IDLE CPU / ZERO WEBGL)
  // =========================================================
  const LG_SEG_SELECTOR = '.main-tab-nav, .mini-seg, .seg-mini, .theme-switcher, .cal-tier-seg';
  const lgTracked = new Map();
  let lgResizeObserver = null;
  let lgFontsBound = false;

  function pruneDisconnectedLiquidGlassSegments() {
    for (const [container, st] of lgTracked.entries()) {
      if (!container.isConnected) {
        if (st.rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(st.rafId);
        st.mo?.disconnect();
        lgResizeObserver?.unobserve(container);
        lgTracked.delete(container);
      }
    }
  }

  function syncLiquidGlassContainer(container, instant = false) {
    const st = lgTracked.get(container);
    if (!st || !container.isConnected) return;
    try {
      if (!st.lens.isConnected) {
        container.appendChild(st.lens);
      }
      const activeBtn = container.querySelector(':scope > button.active');
      if (!activeBtn || container.offsetWidth <= 0 || activeBtn.offsetWidth <= 0) {
        st.wasHidden = true;
        st.lastKey = '';
        if (st.lens.classList.contains('is-ready')) {
          st.lens.classList.remove('is-ready');
        }
        return;
      }
      const x = activeBtn.offsetLeft;
      const y = activeBtn.offsetTop;
      const w = activeBtn.offsetWidth;
      const h = activeBtn.offsetHeight;
      const key = `${x},${y},${w},${h}`;
      const shouldInstant = instant || st.wasHidden || !st.initialized;
      if (key === st.lastKey && st.initialized && !st.wasHidden && st.lens.classList.contains('is-ready')) {
        return;
      }
      if (shouldInstant) {
        if (!st.lens.classList.contains('is-instant')) st.lens.classList.add('is-instant');
      } else if (st.lens.classList.contains('is-instant')) {
        st.lens.classList.remove('is-instant');
      }
      st.lens.style.width = `${w}px`;
      st.lens.style.height = `${h}px`;
      st.lens.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      if (!st.lens.classList.contains('is-ready')) {
        st.lens.classList.add('is-ready');
      }
      if (shouldInstant) {
        // Force style commit once so subsequent active switches animate smoothly
        void st.lens.offsetWidth;
        if (st.lens.classList.contains('is-instant')) st.lens.classList.remove('is-instant');
      }
      st.lastKey = key;
      st.initialized = true;
      st.wasHidden = false;
    } finally {
      st.mo?.takeRecords();
    }
  }

  function scheduleLiquidGlassSync(container, instant = false) {
    const st = lgTracked.get(container);
    if (!st) return;
    if (instant) st.pendingInstant = true;
    if (st.rafId) return;
    const run = () => {
      st.rafId = 0;
      const useInstant = st.pendingInstant;
      st.pendingInstant = false;
      syncLiquidGlassContainer(container, useInstant);
    };
    if (typeof requestAnimationFrame === 'function') {
      st.rafId = requestAnimationFrame(run);
    } else {
      st.rafId = setTimeout(run, 0);
    }
  }

  function initLiquidGlassSegments(root = document) {
    pruneDisconnectedLiquidGlassSegments();
    const scope = root && typeof root.querySelectorAll === 'function' ? root : document;
    const containers = Array.from(scope.querySelectorAll(LG_SEG_SELECTOR));
    if (containers.length === 0) return;

    if (!lgResizeObserver && typeof ResizeObserver === 'function') {
      lgResizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          scheduleLiquidGlassSync(entry.target, true);
        }
      });
    }

    for (const container of containers) {
      if (lgTracked.has(container)) {
        scheduleLiquidGlassSync(container, true);
        continue;
      }
      const lens = document.createElement('span');
      lens.className = 'lg-lens';
      lens.setAttribute('aria-hidden', 'true');
      container.classList.add('has-lg-lens');
      container.appendChild(lens);

      const st = {
        lens,
        initialized: false,
        wasHidden: true,
        lastKey: '',
        rafId: 0,
        pendingInstant: false,
        mo: null,
      };
      lgTracked.set(container, st);
      lgResizeObserver?.observe(container);

      const mo = new MutationObserver((records) => {
        let relevant = false;
        for (const r of records) {
          if (r.type === 'attributes') {
            if (r.target !== lens && r.target.nodeName === 'BUTTON') {
              relevant = true;
              break;
            }
          } else if (r.type === 'childList') {
            for (const n of r.addedNodes) {
              if (n !== lens) { relevant = true; break; }
            }
            if (!relevant) {
              for (const n of r.removedNodes) {
                if (n !== lens) { relevant = true; break; }
              }
            }
            if (relevant) break;
          }
        }
        if (relevant) scheduleLiquidGlassSync(container, false);
      });
      st.mo = mo;
      mo.observe(container, {
        attributes: true,
        attributeFilter: ['class'],
        childList: true,
        subtree: true,
      });

      syncLiquidGlassContainer(container, true);
    }

    if (!lgFontsBound && document.fonts && typeof document.fonts.ready?.then === 'function') {
      lgFontsBound = true;
      document.fonts.ready.then(() => {
        for (const container of lgTracked.keys()) scheduleLiquidGlassSync(container, true);
      });
    }
  }
  window.__agyInitLiquidGlassSegments = initLiquidGlassSegments;

  // Boot
  setupHeaderDrag();
  initLiquidGlassSegments();
  renderTabVisibility();
  if (uiState.activeTab === 'settings' && uiState.settingsSub === 'studio') ensureStudioMounted();
  syncSettingsFromServer();
  loadAnalytics();
  connectEvents();
})();
