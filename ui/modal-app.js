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

  const RANK_COLORS = ['#3d7be0', '#d4912a', '#25272d', '#555964', '#7d8089', '#9b9fa7'];
  const SESSION_RIBBON_COLORS = ['#3d7be0', '#d4912a', '#1d8048', '#7d8089', '#b4610a', '#555964'];
  function hashSessionRibbonColor(key) {
    const s = String(key || '');
    let h = 0;
    for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    return SESSION_RIBBON_COLORS[Math.abs(h) % SESSION_RIBBON_COLORS.length];
  }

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
    if (lower.includes('mgy')) return '实时同步';
    if (lower.includes('swarm') || lower.includes('passive')) return '自动同步';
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
      ? '实时同步'
      : (isPassiveSwarm
          ? '自动同步'
          : (lowerSource.includes('ocr') || lowerSource.includes('clipboard') || lowerSource.includes('vision')
              ? 'OCR 校准'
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
      ? `5h ${formatDurationAgeShortZh(fiveAgeMs)} · ${formatAnchorSourceShortZh(fiveRawSource || rawSource)} / 周 ${formatDurationAgeShortZh(weekAgeMs)}`
      : (ageShort ? `${ageShort} · ${sourceLabel}` : '');

    const subParts = [];
    if (freshnessLabel) subParts.push(freshnessLabel);
    if (isLearned) {
      subParts.push('自动校准');
    } else if (isManual) {
      subParts.push('手动预算');
    } else {
      subParts.push('档位估算');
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
    liveVerdict: document.getElementById('liveVerdict'),
    liveVerdictDot: document.getElementById('liveVerdictDot'),
    liveVerdictTitle: document.getElementById('liveVerdictTitle'),
    liveVerdictSub: document.getElementById('liveVerdictSub'),
    kpiTodayCost: document.getElementById('kpiTodayCost'),
    kpiTodaySessionsSub: document.getElementById('kpiTodaySessionsSub'),
    kpiTodayTokens: document.getElementById('kpiTodayTokens'),
    kpiTodayTurnsSub: document.getElementById('kpiTodayTurnsSub'),
    kpiCacheTile: document.getElementById('kpiCacheTile'),
    kpiCacheSaved: document.getElementById('kpiCacheSaved'),
    kpiCacheRoiSub: document.getElementById('kpiCacheRoiSub'),
    jumpCalibrateBtn: document.getElementById('jumpCalibrateBtn'),
    copyCarpoolReportBtn: document.getElementById('copyCarpoolReportBtn'),
    quotaSwitchBanner: document.getElementById('quotaSwitchBanner'),
    quotaAnomalyBanner: document.getElementById('quotaAnomalyBanner'),
    quickSwitchAccountBtn: document.getElementById('quickSwitchAccountBtn'),
    quickBannerCalBtn: document.getElementById('quickBannerCalBtn'),
    quotaPoolsHost: document.getElementById('quotaPoolsHost'),
    liveTreeMeta: document.getElementById('liveTreeMeta'),
    liveRunningHost: document.getElementById('liveRunningHost'),
    liveSyncFoot: document.getElementById('liveSyncFoot'),
    liveCarpoolFoot: document.getElementById('liveCarpoolFoot'),

    // Tab 2: Analytics (ROI-First Quiet Precision)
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
    aKpiCostLbl: document.getElementById('aKpiCostLbl'),
    aKpiCost: document.getElementById('aKpiCost'),
    aKpiCostSub: document.getElementById('aKpiCostSub'),
    aKpiPlanRoiBar: document.getElementById('aKpiPlanRoiBar'),
    aKpiPlanRoiText: document.getElementById('aKpiPlanRoiText'),
    aKpiPlanRoiPill: document.getElementById('aKpiPlanRoiPill'),
    aKpiPlanRoiFill: document.getElementById('aKpiPlanRoiFill'),
    aKpiPlanRoiHint: document.getElementById('aKpiPlanRoiHint'),
    aKpiRoiCell: document.getElementById('aKpiRoiCell'),
    aKpiRoi: document.getElementById('aKpiRoi'),
    aKpiRoiSub: document.getElementById('aKpiRoiSub'),
    cacheMissDiagCard: document.getElementById('cacheMissDiagCard'),
    cacheMissDiagSub: document.getElementById('cacheMissDiagSub'),
    cacheMissDiagBadge: document.getElementById('cacheMissDiagBadge'),
    cacheMissDiagHost: document.getElementById('cacheMissDiagHost'),
    cacheHealthLine: document.getElementById('cacheHealthLine'),
    cacheHealthText: document.getElementById('cacheHealthText'),
    agentSplitStrip: document.getElementById('agentSplitStrip'),
    agentSplitText: document.getElementById('agentSplitText'),
    agentSplitMeta: document.getElementById('agentSplitMeta'),
    adaptiveTrendTitle: document.getElementById('adaptiveTrendTitle'),
    adaptiveTrendSub: document.getElementById('adaptiveTrendSub'),
    trendMetricSeg: document.getElementById('trendMetricSeg'),
    adaptiveTrendChart: document.getElementById('adaptiveTrendChart'),
    timingCardTitle: document.getElementById('timingCardTitle'),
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
    stepsPerfStrip: document.getElementById('stepsPerfStrip'),
    stepsPerfTtft: document.getElementById('stepsPerfTtft'),
    stepsPerfTps: document.getElementById('stepsPerfTps'),
    stepsPerfSamples: document.getElementById('stepsPerfSamples'),
    stepSearchInput: document.getElementById('stepSearchInput'),
    stepModelFilter: document.getElementById('stepModelFilter'),
    stepGroupBySessionBtn: document.getElementById('stepGroupBySessionBtn'),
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
    sessionSort: 'cost',
    stepsSub: 'list',
    stepSearch: '',
    stepModel: urlParams.get('view') === 'model' ? (urlParams.get('model') || '') : '',
    stepAnomaly: '',
    stepGroupBySession: false,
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
      if (uiState.stepsSub === 'loess') {
        const curBlock = data.loess?.metrics?.[uiState.loessMetric];
        const modelTotal = Array.isArray(curBlock?.models)
          ? curBlock.models.reduce((acc, m) => acc + Number(m?.count || m?.points?.length || 0), 0)
          : 0;
        // Bucket sample count by 5% so minor live turn increments don't trigger full LOESS SVG redraw
        const sampleBucket = modelTotal > 0 ? Math.floor(Math.log(modelTotal) / Math.log(1.05)) : 0;
        return JSON.stringify([
          data.range || '',
          dr.start || '',
          dr.end || '',
          'loess',
          uiState.loessMetric,
          sampleBucket,
          [...uiState.loessHiddenModels].sort().join(','),
        ]);
      }
      return JSON.stringify([
        data.range || '',
        dr.start || '',
        dr.end || '',
        data.stepDetailsTotal || 0,
        firstStep?.time || '',
        firstStep?.totalTokens || 0,
        uiState.stepsSub,
        uiState.stepModel,
        uiState.stepSearch,
        uiState.stepAnomaly,
        uiState.stepGroupBySession ? 1 : 0,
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
      if (stepsSub === 'loess') return Boolean(data.loess?.metrics?.[uiState.loessMetric]);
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
    if (tab === 'steps' && (!lastData || !dataSatisfiesTab(lastData, 'steps'))) {
      if (els.stepsTableBody && uiState.stepsSub !== 'loess') {
        els.stepsEmptyState?.classList.add('hidden');
        els.stepsTableBody.innerHTML = '<tr class="skel-row"><td colspan="6"><div class="skel skel-md"></div></td></tr><tr class="skel-row"><td colspan="6"><div class="skel skel-md"></div></td></tr><tr class="skel-row"><td colspan="6"><div class="skel skel-md"></div></td></tr>';
      }
    }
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
  function buildStepsUrl() {
    const p = new URLSearchParams();
    p.set('range', uiState.range);
    if (uiState.range === 'custom') {
      if (uiState.from) p.set('from', uiState.from);
      if (uiState.to) p.set('to', uiState.to);
    }
    if (uiState.day) p.set('day', uiState.day);
    if (uiState.pool && uiState.pool !== 'all') p.set('pool', uiState.pool);
    if (uiState.stepModel) p.set('stepModel', uiState.stepModel);
    if (uiState.clientSource && uiState.clientSource !== 'all') p.set('clientSource', uiState.clientSource);
    if (uiState.workspace) p.set('workspace', uiState.workspace);
    if (uiState.skill) p.set('skill', uiState.skill);
    if (uiState.tool) p.set('tool', uiState.tool);
    if (uiState.command) p.set('command', uiState.command);
    p.set('include', uiState.stepsSub === 'loess' ? 'loess' : 'steps');
    if (uiState.stepsSub === 'loess' && uiState.loessMetric) {
      p.set('loessMetric', uiState.loessMetric);
    }
    return `/api/analytics/steps?${p.toString()}`;
  }

  function buildAnalyticsUrl() {
    if (!uiState.sessionDrillId && uiState.activeTab === 'steps') {
      return buildStepsUrl();
    }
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
    if (uiState.sessionSort) p.set('sort', uiState.sessionSort);
    if (!uiState.sessionDrillId) {
      const scope = uiState.activeTab === 'live' ? 'live' : 'analytics';
      p.set('tabScope', scope);
      p.set('sessionLimit', String(sessionsWallExpanded || uiState.sessionSearch ? 120 : 8));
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

      const isStepsPayload = baseUrl.startsWith('/api/analytics/steps');
      const mergedLoess = isStepsPayload
        ? (data.loess
            ? {
                ...(lastData?.loess || {}),
                ...data.loess,
                metrics: {
                  ...((lastData?.range === (data.range || lastData?.range) && lastData?.dateRange?.start === data.dateRange?.start && lastData?.dateRange?.end === data.dateRange?.end)
                    ? (lastData?.loess?.metrics || {})
                    : {}),
                  ...(data.loess.metrics || {}),
                },
              }
            : lastData?.loess)
        : data.loess;
      const mergedData = isStepsPayload && lastData
        ? {
            ...lastData,
            range: data.range || lastData.range,
            dateRange: data.dateRange || lastData.dateRange,
            stepDetails: data.stepDetails !== undefined && data.stepDetails !== null ? data.stepDetails : lastData.stepDetails,
            stepDetailsTotal: data.stepDetailsTotal ?? lastData.stepDetailsTotal,
            loess: mergedLoess,
            perfSummary: data.perfSummary ?? lastData.perfSummary,
            models: Array.isArray(data.models) && data.models.length ? data.models : lastData.models,
          }
        : data;
      putClientAnalyticsCache(baseUrl, mergedData);

      let didRender = false;
      if (uiState.sessionDrillId) {
        lastSessionData = mergedData;
        renderSessionDrillView(mergedData);
        didRender = true;
      } else {
        const prevStepsTotal = Number(lastData?.stepDetailsTotal || 0);
        const nextStepsTotal = Number(mergedData?.stepDetailsTotal || 0);
        const userReadingSteps = Boolean(
          silent &&
          uiState.activeTab === 'steps' &&
          uiState.stepsSub === 'list' &&
          (savedScroll > 40 || uiState.expandedStepId)
        );
        const nextSig = buildTabRenderSig(mergedData, uiState.activeTab);
        const unchanged = Boolean(silent && lastData && nextSig && lastTabRenderSig[uiState.activeTab] === nextSig);
        lastData = mergedData;
        if (userReadingSteps) {
          // Avoid 221ms forced reflow while user is scrolling/inspecting steps; show lightweight refresh prompt
          const delta = Math.max(0, nextStepsTotal - prevStepsTotal);
          if (delta > 0 && els.stepsCapFooter) {
            els.stepsCapFooter.textContent = `有 ${delta} 条新调用，点击顶部刷新或滚回顶部查看`;
          }
          renderTopStatusPill(mergedData);
        } else if (unchanged) {
          renderTopStatusPill(mergedData);
        } else {
          renderAllViews(mergedData);
          didRender = true;
        }
        scheduleResetRefresh(getKnownPools(mergedData));
      }

      if (preserveScroll && didRender && activePane && savedScroll > 0) {
        requestAnimationFrame(() => {
          if (activePane) activePane.scrollTop = savedScroll;
        });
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
    // Update steps tab count pill only (unlabeled jumping % badge removed per taste review)
    const totalTurns = Number(data?.stepDetailsTotal ?? data?.kpi?.totalTurns ?? (Array.isArray(data?.stepDetails) ? data.stepDetails.length : 0));
    if (els.stepsTabCount) els.stepsTabCount.textContent = totalTurns > 0 ? `(${totalTurns})` : '';
    if (els.stepsListSubCount && uiState.activeTab !== 'steps') {
      els.stepsListSubCount.textContent = String(Array.isArray(data?.stepDetails) ? data.stepDetails.length : totalTurns);
    }
  }

  function formatExhaustWeekdayTime(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    const days = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${days[d.getDay()]} ${hh}:${mm}`;
  }

  function formatResetShortZh(resetInText) {
    const raw = String(resetInText || '').trim();
    if (!raw || raw === '--') return '--';
    return raw
      .replace(/\s*后重置$/u, '')
      .replace(/\s*resets?\s*in\s*/i, '')
      .trim();
  }

  function renderLiveVerdict(data) {
    if (!els.liveVerdict) return;
    els.liveVerdict.classList.remove('is-loading');

    const pools = getKnownPools(data);
    const geminiPool = pools.find((p) => p.id === 'gemini') || pools[0] || null;
    const claudePool = pools.find((p) => p.id === 'claudeGpt' || p.id === 'claude_gpt') || null;
    const counts = data?.live?.poolActiveCounts || {};
    const primaryPool = (Number(counts.claudeGpt || 0) > Number(counts.gemini || 0) && claudePool)
      ? claudePool
      : (geminiPool || claudePool);

    const pName = primaryPool && (primaryPool.id === 'claudeGpt' || primaryPool.id === 'claude_gpt') ? 'Claude / GPT' : 'Gemini';
    const isCal = primaryPool && (primaryPool.sourceMode === 'calibrated' || primaryPool.sourceMode === 'snapshot');
    const r5 = primaryPool ? Number(isCal ? (primaryPool.fiveHour?.remainingPct ?? primaryPool.fiveHour?.estimatedRemainingPct) : (primaryPool.fiveHour?.estimatedRemainingPct ?? primaryPool.fiveHour?.remainingPct)) : null;
    const r7 = primaryPool ? Number(isCal ? (primaryPool.weekly?.remainingPct ?? primaryPool.weekly?.estimatedRemainingPct) : (primaryPool.weekly?.estimatedRemainingPct ?? primaryPool.weekly?.remainingPct)) : null;
    const hasR5 = r5 !== null && Number.isFinite(r5);
    const hasR7 = r7 !== null && Number.isFinite(r7);

    const cp = primaryPool?.carpool?.enabled ? primaryPool.carpool : null;
    const fc = cp?.forecast || null;
    const runningList = Array.isArray(data?.live?.runningSessions) ? data.live.runningSessions : [];
    const actionable = runningList.filter((s) => s?.advice && s.advice.code);
    const topAction = actionable[0] || null;
    const compactCount = actionable.filter((s) => s.advice.code === 'compact').length;

    let severity = 'ok'; // ok | warn | crit
    const titleParts = [];

    // 1. 5h status
    if (hasR5 && r5 <= 15) {
      severity = 'crit';
      titleParts.push('5h 告急');
    } else if (hasR5 && r5 <= 30) {
      if (severity === 'ok') severity = 'warn';
      titleParts.push('5h 偏紧');
    } else {
      titleParts.push('5h 放开跑');
    }

    // 2. 7d / personal share status
    if (fc?.status === 'exceeded' || (cp && Number(cp.localSharePct || 0) >= Number(cp.warnThresholdPct || 33.3))) {
      severity = 'crit';
      titleParts.push('周份额已超上限');
    } else if (hasR7 && r7 <= 15) {
      severity = 'crit';
      titleParts.push('周池告急');
    } else if (fc?.status === 'tight' && fc.earlyCompact) {
      if (severity === 'ok') severity = 'warn';
      titleParts.push('周份额偏紧');
    } else if (hasR7 && r7 <= 30) {
      if (severity === 'ok') severity = 'warn';
      titleParts.push('周池偏紧');
    } else {
      titleParts.push('周额度充裕');
    }

    // 3. Actionable sessions
    if (compactCount > 0) {
      if (severity === 'ok') severity = 'warn';
      titleParts.push(`${compactCount} 个会话该处理`);
    } else if (actionable.length > 0) {
      titleParts.push(`${actionable.length} 个会话需关注`);
    }

    if (els.liveVerdictDot) {
      els.liveVerdictDot.className = `verdict-dot${severity === 'crit' ? ' is-crit' : severity === 'warn' ? ' is-warn' : ' is-ok'}`;
    }
    if (els.liveVerdictTitle) {
      els.liveVerdictTitle.textContent = titleParts.join(' · ');
    }

    // Plain-Chinese actionable subtitle
    if (els.liveVerdictSub) {
      els.liveVerdictSub.textContent = '';
      const subSegs = [];
      if (hasR5) {
        const rst5 = formatResetShortZh(primaryPool?.fiveHour?.resetInText);
        const rstTxt = rst5 && rst5 !== '--' ? `，${rst5}后重置` : '';
        subSegs.push(`${pName} 5h 还剩 ${Math.round(r5)}%${rstTxt}`);
      }
      if (fc?.status === 'exceeded') {
        subSegs.push(`你的周份额已用 ${Number(cp.localSharePct || 0).toFixed(1)}%（超出 ${Number(cp.warnThresholdPct || 33.3)}% 上限）`);
      } else if (fc?.status === 'tight' && fc.earlyCompact) {
        const atStr = formatExhaustWeekdayTime(fc.exhaustAtMs);
        subSegs.push(
          atStr
            ? `按本周速度你的份额约 ${atStr} 触顶（早于重置 ~${fc.earlyCompact}）`
            : `按本周速度你的份额将早于重置 ~${fc.earlyCompact} 触顶`
        );
      } else if (cp) {
        subSegs.push(`本周个人份额 ${Number(cp.localSharePct || 0).toFixed(1)}% / ${Number(cp.warnThresholdPct || 33.3)}%，节奏稳健`);
      } else if (hasR7) {
        const rst7 = formatResetShortZh(primaryPool?.weekly?.resetInText);
        subSegs.push(`7d 还剩 ${Math.round(r7)}%${rst7 && rst7 !== '--' ? `（${rst7}后重置）` : ''}`);
      }
      if (topAction) {
        const shortT = String(topAction.title || '').slice(0, 18);
        const advText = topAction.advice.code === 'compact'
          ? `${shortT} 上下文 ${Math.round(topAction.contextPct)}%，建议 /compact`
          : topAction.advice.code === 'long_ctx'
            ? `${shortT} 已进入 >200K 高价档`
            : `${shortT} 缓存已冷`;
        subSegs.push(advText);
      }
      els.liveVerdictSub.textContent = subSegs.length ? `${subSegs.join('；')}。` : '本地遥测运行正常，暂无异常待办。';
    }
  }

  // =========================================================
  // TAB 1: LIVE MONITORING RENDERER (Decision-First Cockpit)
  // =========================================================
  function renderLiveTab(data) {
    const kpi = data?.kpi || {};
    const roi = data?.todayCacheRoi || data?.cacheRoi || {};

    // 1. Top Verdict Hero
    renderLiveVerdict(data);

    // 2. Fixed-Order Quota Pool Card
    renderQuotaPools(data);

    // 3. 3-Cell Today Summary Strip (Zero duplication!)
    const todayCost = Number(kpi.todayCostUsd ?? kpi.estimatedCostUsd ?? 0);
    const todaySessions = Number(kpi.todaySessionsCount ?? kpi.sessionCount ?? 0);
    const todayTokens = Number(kpi.todayTotalTokens ?? kpi.totalTokens ?? 0);
    const todayTurns = Number(kpi.todayTurnsCount ?? kpi.totalTurns ?? 0);
    const todayHasPrompt = data?.todayHasPromptTokens !== undefined
      ? Boolean(data.todayHasPromptTokens)
      : ((Number(kpi.inputTokens || 0) + Number(kpi.cacheReadTokens || 0)) > 0);
    const savedUsd = Number(roi.dollarsSavedUsd ?? kpi.cacheSavedUsd ?? 0);
    const hitPct = data?.todayCacheRoi ? clampPct(roi.cacheHitRatioPct) : resolveRoiHitPct(roi, kpi);

    if (els.kpiTodayCost) els.kpiTodayCost.textContent = formatUsd(todayCost);
    if (els.kpiTodaySessionsSub) els.kpiTodaySessionsSub.textContent = `${todaySessions} 个会话`;
    if (els.kpiTodayTokens) els.kpiTodayTokens.textContent = formatTokens(todayTokens);
    if (els.kpiTodayTurnsSub) els.kpiTodayTurnsSub.textContent = `${todayTurns.toLocaleString('en-US')} 轮`;
    if (els.kpiCacheSaved) els.kpiCacheSaved.textContent = todayHasPrompt ? `${formatPct1(hitPct)}%` : '--';
    if (els.kpiCacheRoiSub) {
      els.kpiCacheRoiSub.textContent = todayHasPrompt
        ? `省 ${savedUsd >= 1000 ? formatUsdCompactKpi(savedUsd) : formatUsd(savedUsd)}`
        : '暂无缓存';
    }
    if (els.kpiCacheTile) {
      setTip(els.kpiCacheTile, {
        key: `liveCacheKpi:${todayHasPrompt ? 1 : 0}:${formatPct1(hitPct)}:${savedUsd.toFixed(2)}`,
        title: '今日缓存命中与省费',
        badge: '输入侧加权',
        rows: [
          { color: '#25272d', label: '缓存命中率', value: todayHasPrompt ? `${formatPct1(hitPct)}%` : '—' },
          { color: '#7d8089', label: '缓存读取', value: formatTokens(roi.cacheReadTokens ?? kpi.cacheReadTokens ?? 0), sensitive: true },
          { color: '#1d8048', label: '净省费用', value: formatUsd(savedUsd), sensitive: true },
        ],
      });
    }

    // 4. Running / Actionable Sessions (sorted by needs-action priority)
    renderLiveRunningSessions(data);

    // 5. Minimal Footer (sync age · carpool seats · calibrate)
    const pools = getKnownPools(data);
    let minAgeMs = Infinity;
    for (const p of pools) {
      const a = Math.min(getWindowAnchorAgeMs(p?.fiveHour), getWindowAnchorAgeMs(p?.weekly));
      if (Number.isFinite(a) && a < minAgeMs) minAgeMs = a;
    }
    if (els.liveSyncFoot) {
      els.liveSyncFoot.textContent = Number.isFinite(minAgeMs)
        ? `${formatDurationAgeShortZh(minAgeMs)}同步`
        : '本地实时统计';
    }
    const carpoolMeta = data?.quota?.carpool || pools.find((p) => p?.carpool)?.carpool || null;
    const isCarpoolOn = Boolean(carpoolMeta?.enabled);
    if (els.liveCarpoolFoot) {
      els.liveCarpoolFoot.classList.toggle('hidden', !isCarpoolOn);
      if (isCarpoolOn) {
        els.liveCarpoolFoot.textContent = `${carpoolMeta.seats || 3} 人拼车`;
      }
    }
    if (els.copyCarpoolReportBtn) {
      els.copyCarpoolReportBtn.classList.toggle('hidden', !isCarpoolOn);
    }
  }

  function buildCarpoolReportTextClient(data) {
    const pools = getKnownPools(data || lastData);
    const cp = data?.quota?.carpool || pools.find((p) => p?.carpool)?.carpool || null;
    if (!cp || !cp.enabled) return '';
    const tierRaw = String(data?.quota?.planTier || pools[0]?.planTier || 'ultra').toLowerCase();
    const tierLabel = tierRaw === 'ultra5x' ? 'Ultra 5x' : tierRaw === 'pro' ? 'Pro' : 'Ultra 20x';
    const seats = Number(cp.seats) || 3;
    const warnPct = Number(cp.warnThresholdPct) || 33.3;
    const lines = [`${seats}人拼车周账单 (${tierLabel} · 个人上限 ${warnPct}%)`];
    for (const p of pools) {
      const c = p?.carpool;
      if (!c) continue;
      const name = (p.id === 'claudeGpt' || p.id === 'claude_gpt') ? 'Claude / GPT' : 'Gemini';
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
      const ok = await writeClipboardText(text);
      if (!ok) throw new Error('clipboard denied');
      if (statusEl) {
        statusEl.classList.remove('error');
        statusEl.textContent = '已复制拼车账单';
      }
      showToast('已复制拼车周占比对账单');
    } catch {
      showToast('复制失败，请检查剪贴板权限');
    }
  }

  const expandedIdlePools = new Set();
  let sessionsWallExpanded = false;

  function renderQuotaPools(data) {
    const host = els.quotaPoolsHost;
    if (!host) return;
    host.textContent = '';

    const pools = getKnownPools(data);
    const { account, needsCal } = syncModalAccountBadges(data);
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
            ? `检测到账号切换（${acctLabel}），请确认档位并重新校准`
            : '检测到账号切换，请确认档位并重新校准';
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

    // FIXED deterministic pool order: Gemini ALWAYS first, Claude / GPT ALWAYS second!
    const fixedPools = [...pools].sort((a, b) => {
      const rank = (p) => (p?.id === 'gemini' ? 0 : (p?.id === 'claudeGpt' || p?.id === 'claude_gpt' ? 1 : 2));
      return rank(a) - rank(b);
    });

    const poolActiveCounts = data?.live?.poolActiveCounts || {};
    const liveSessionsList = Array.isArray(data?.live?.runningSessions) ? data.live.runningSessions : [];

    for (const pool of fixedPools) {
      const isClaude = pool.id === 'claudeGpt' || pool.id === 'claude_gpt';
      const activeCount = Number(isClaude ? (poolActiveCounts.claudeGpt || 0) : (poolActiveCounts.gemini || 0));
      const recentCount = liveSessionsList.filter((s) => (isClaude ? (s.poolId === 'claudeGpt' || s.poolId === 'claude_gpt') : s.poolId === 'gemini')).length;
      const mode = pool.sourceMode || 'usage';
      const isCalibrated = mode === 'calibrated' || mode === 'snapshot';
      const fhRem = Number(isCalibrated ? (pool.fiveHour?.remainingPct ?? pool.fiveHour?.estimatedRemainingPct) : (pool.fiveHour?.estimatedRemainingPct ?? pool.fiveHour?.remainingPct));
      const wkRem = Number(isCalibrated ? (pool.weekly?.remainingPct ?? pool.weekly?.estimatedRemainingPct) : (pool.weekly?.estimatedRemainingPct ?? pool.weekly?.remainingPct));
      const cp = pool.carpool?.enabled ? pool.carpool : null;
      const isSecondaryIdle =
        fixedPools.length >= 2 &&
        isClaude &&
        activeCount === 0 &&
        (!Number.isFinite(fhRem) || fhRem >= 85) &&
        (!Number.isFinite(wkRem) || wkRem >= 85) &&
        (!cp || (cp.alertLevel === 'normal' && cp.forecast?.status !== 'tight' && cp.forecast?.status !== 'exceeded')) &&
        !expandedIdlePools.has(pool.id);

      if (isSecondaryIdle) {
        const idleRow = document.createElement('button');
        idleRow.type = 'button';
        idleRow.className = 'pool-idle-row tabular';
        const dot = document.createElement('span');
        dot.className = 'pool-id-dot is-claude';
        const nameEl = document.createElement('span');
        nameEl.className = 'pool-idle-name';
        nameEl.textContent = 'Claude / GPT';
        const summaryParts = [];
        if (Number.isFinite(fhRem)) summaryParts.push(`5h ${Math.round(fhRem)}%`);
        if (Number.isFinite(wkRem)) summaryParts.push(`7d ${Math.round(wkRem)}%`);
        if (cp) summaryParts.push(`我的 ${Number(cp.localSharePct || 0).toFixed(1)}%`);
        const summaryEl = document.createElement('span');
        summaryEl.className = 'pool-idle-stats';
        summaryEl.textContent = summaryParts.join(' · ') || '满额可用';
        const rightEl = document.createElement('span');
        rightEl.className = 'pool-idle-action';
        rightEl.textContent = '闲置 ›';
        idleRow.append(dot, nameEl, summaryEl, rightEl);
        idleRow.addEventListener('click', () => {
          expandedIdlePools.add(pool.id);
          renderQuotaPools(data);
        });
        host.appendChild(idleRow);
        continue;
      }

      const box = document.createElement('div');
      box.className = 'pool-block';
      const pMeta = buildModalPoolPrecisionMeta(pool, data);

      // Pool header: identity dot + name + "N 个会话在用" tag (replaces jumping sort!)
      const head = document.createElement('div');
      head.className = 'pool-head';
      if (pMeta.tooltip) setTip(head, pMeta.tooltip);
      const dot = document.createElement('span');
      dot.className = `pool-id-dot${isClaude ? ' is-claude' : ' is-gemini'}`;
      const name = document.createElement('span');
      name.className = 'pool-name';
      name.textContent = isClaude ? 'Claude / GPT' : 'Gemini';
      head.append(dot, name);

      const rightWrap = document.createElement('div');
      rightWrap.className = 'pool-head-right';
      const usageTag = document.createElement('span');
      usageTag.className = `pool-live-tag${activeCount > 0 ? ' is-live' : ''}`;
      usageTag.textContent = activeCount > 0
        ? `${activeCount} 个会话在用`
        : recentCount > 0
          ? `近期 ${recentCount} 个会话`
          : '空闲';
      rightWrap.appendChild(usageTag);

      if (isClaude && expandedIdlePools.has(pool.id)) {
        const collapseBtn = document.createElement('button');
        collapseBtn.type = 'button';
        collapseBtn.className = 'pool-collapse-btn';
        collapseBtn.textContent = '收起';
        collapseBtn.addEventListener('click', () => {
          expandedIdlePools.delete(pool.id);
          renderQuotaPools(data);
        });
        rightWrap.appendChild(collapseBtn);
      }
      head.appendChild(rightWrap);
      box.appendChild(head);

      // 5h & 7d rows (neutral ink bars; color ONLY on warn/crit!)
      const windows = [
        { key: '5h', label: '5h', win: pool.fiveHour || {} },
        { key: '7d', label: '7d', win: pool.weekly || {} },
      ];
      for (const item of windows) {
        const w = item.win;
        const row = document.createElement('div');
        row.className = 'qrow tabular';
        const lbl = document.createElement('span');
        lbl.className = 'qlab';
        lbl.textContent = item.label;

        const rawRem = isCalibrated
          ? (w.remainingPct ?? w.estimatedRemainingPct)
          : (w.estimatedRemainingPct ?? w.remainingPct);
        const hasPct = rawRem != null && Number.isFinite(Number(rawRem));

        if (hasPct) {
          const stableRem = applyDisplayHysteresis(`${pool.id}:${item.key}`, Number(rawRem), 0.2) ?? Number(rawRem);
          const bar = document.createElement('div');
          bar.className = 'qbar';
          const fill = document.createElement('i');
          fill.className = stableRem <= 15 ? 'is-crit' : stableRem <= 30 ? 'is-warn' : '';
          fill.style.width = `${Math.max(0, Math.min(100, stableRem)).toFixed(1)}%`;
          bar.appendChild(fill);

          const pctEl = document.createElement('span');
          pctEl.className = `qpct${stableRem <= 15 ? ' text-crit' : stableRem <= 30 ? ' text-warn' : ''}`;
          pctEl.textContent = `${!isCalibrated ? '~' : ''}${Math.round(stableRem)}%`;

          const rstRaw = formatResetShortZh(w.resetInText);
          const rstEl = document.createElement('span');
          rstEl.className = 'qrst';
          rstEl.textContent = item.key === '5h' && rstRaw !== '--' ? `${rstRaw} 后重置` : rstRaw;
          row.append(lbl, bar, pctEl, rstEl);
        } else {
          const usageSpan = document.createElement('span');
          usageSpan.className = 'qwin-usage gp-sensitive';
          usageSpan.textContent = `${formatTokens(w.usedTokens || 0)} · ${formatUsd(w.usedCostUsd || 0)}`;
          row.append(lbl, usageSpan);
        }
        // Rich hover tooltip on 5h / 7d rows (weekly/5h total budget, pace, local usage, sync precision)
        const budgetQuotaUsd = Number(w.budgetUsd ?? w.estimatedBudgetUsd ?? 0);
        const rawEqWinBudget = item.key === '7d' ? Number(cp?.estimatedRawWeeklyBudgetUsd || 0) : 0;
        const winSrc = w.budgetSource === 'learned' ? '自学习' : (w.budgetSource === 'manual' ? '手动设置' : '套餐默认');
        const pace = w.pace;
        const winTipRows = [];
        if (hasPct) {
          winTipRows.push({ color: isClaude ? '#d4912a' : '#3d7be0', label: '当前剩余', value: `${Number(rawRem).toFixed(1)}%${w.resetInText ? ` · ${w.resetInText}后重置` : ''}` });
        }
        if (pace && Number.isFinite(Number(pace.expectedRemainingPct))) {
          const sign = pace.deltaPct >= 0 ? '+' : '';
          winTipRows.push({
            color: pace.deltaPct >= 0 ? '#1d8048' : '#b4610a',
            label: '匀速参考',
            value: `此刻应剩 ${Number(pace.expectedRemainingPct).toFixed(1)}%（${pace.label || (pace.deltaPct >= 0 ? '充裕' : '偏快')} ${sign}${Number(pace.deltaPct).toFixed(1)}%）`,
          });
        }
        if (rawEqWinBudget > 0) {
          winTipRows.push({ color: '#d4912a', label: '周套餐总额度', value: `~${formatUsd(rawEqWinBudget)}（API 等效 · ${winSrc}）`, sensitive: true });
        } else if (budgetQuotaUsd > 0) {
          winTipRows.push({
            color: '#d4912a',
            label: item.key === '7d' ? '周套餐总额度' : '5h 窗口总额度',
            value: `${formatUsd(budgetQuotaUsd)}（${winSrc}）`,
            sensitive: true,
          });
        }
        if (Number(w.usedCostUsd || 0) > 0 || Number(w.usedTokens || 0) > 0) {
          winTipRows.push({
            color: '#7d8089',
            label: item.key === '7d' ? '本周本机实耗' : '近 5h 本机实耗',
            value: `${formatUsd(w.usedCostUsd || 0)} · ${formatTokens(w.usedTokens || 0)}`,
            sensitive: true,
          });
        }
        if (pMeta.freshnessLabel) {
          winTipRows.push({ color: '#9b9fa7', label: '同步状态', value: pMeta.freshnessLabel });
        }
        if (winTipRows.length > 0) {
          setTip(row, {
            key: `qwin:${pool.id}:${item.key}:${rawRem}:${budgetQuotaUsd}:${rawEqWinBudget}:${w.usedCostUsd || 0}`,
            title: `${isClaude ? 'Claude / GPT' : 'Gemini'} · ${item.key === '7d' ? '7 天周额度详情' : '5 小时滚动额度详情'}`,
            badge: w.resetInText ? `${formatResetShortZh(w.resetInText)}后重置` : '',
            rows: winTipRows,
          });
        }
        box.appendChild(row);
      }

      // Direct plain-Chinese forecast line (replaces obscure "节奏充裕 +65.8%" & tick mark)
      const fore = document.createElement('div');
      fore.className = 'pool-forecast tabular';
      const wkTight = Number.isFinite(wkRem) && wkRem <= 20;
      const poolPaceText = wkTight ? '整池周额度偏紧' : '整池周额度够用';
      if (cp) {
        const fc = cp.forecast;
        if (fc?.status === 'exceeded' || Number(cp.localSharePct || 0) >= Number(cp.warnThresholdPct || 33.3)) {
          fore.append(
            document.createTextNode(`${poolPaceText}；`),
            Object.assign(document.createElement('strong'), {
              className: 'is-crit',
              textContent: `我的份额已超上限 (+${Number(fc?.overPct || Math.max(0, Number(cp.localSharePct) - Number(cp.warnThresholdPct))).toFixed(1)}%)`,
            })
          );
        } else if (fc?.status === 'tight' && fc.earlyCompact) {
          fore.append(
            document.createTextNode(`${poolPaceText}；`),
            Object.assign(document.createElement('strong'), {
              className: 'is-warn',
              textContent: `我的份额将早于重置 ~${fc.earlyCompact} 触顶`,
            })
          );
        } else {
          fore.append(
            document.createTextNode(`${poolPaceText}；`),
            Object.assign(document.createElement('strong'), {
              className: 'is-ok',
              textContent: '我的份额够用到重置',
            })
          );
        }
      } else {
        fore.textContent = wkTight ? '本周额度偏紧，建议高耗任务切换备选池' : '本周额度充裕，可正常使用';
      }
      box.appendChild(fore);

      // Carpool "我的份额" dual-layer bar (matching demo + preserving test class names!)
      if (cp) {
        const localPct = Math.max(0, Math.min(100, Number(cp.localSharePct) || 0));
        const matePct = cp.teammatesSharePct != null ? Math.max(0, Math.min(100 - localPct, Number(cp.teammatesSharePct) || 0)) : 0;
        const capPct = Math.max(1, Math.min(99, Number(cp.warnThresholdPct) || 33.3));

        const shareRow = document.createElement('div');
        shareRow.className = 'share-row tabular';

        const sLab = document.createElement('span');
        sLab.className = 'share-lab';
        sLab.textContent = '我的份额';

        const sBar = document.createElement('div');
        sBar.className = 'share-bar';

        const acctFill = document.createElement('i');
        acctFill.className = 'qcarpool-fill-account share-mate';
        acctFill.style.left = `${localPct.toFixed(1)}%`;
        acctFill.style.width = `${matePct.toFixed(1)}%`;

        const localFill = document.createElement('i');
        localFill.className = `qcarpool-fill-local share-me${cp.alertLevel === 'danger' ? ' is-crit' : cp.alertLevel === 'warn' ? ' is-warn' : ''}`;
        localFill.style.width = `${localPct.toFixed(1)}%`;

        const capMark = document.createElement('span');
        capMark.className = 'qcarpool-threshold-mark share-cap';
        capMark.style.left = `${capPct.toFixed(1)}%`;

        sBar.append(localFill, acctFill, capMark);

        const sVal = document.createElement('span');
        sVal.className = 'share-val';
        const sBold = document.createElement('b');
        sBold.textContent = localPct.toFixed(1);
        sVal.append(sBold, document.createTextNode(` / ${capPct}%`));

        shareRow.append(sLab, sBar, sVal);

        const legend = document.createElement('div');
        legend.className = 'share-legend tabular';
        legend.textContent = cp.accountUsedPct != null
          ? `实心=我 · 斜纹=车友 ${matePct.toFixed(1)}% · 竖线=我的上限`
          : '实心=我 · 竖线=我的上限 · 粘贴官方余量后显示车友占比';

        const fmtCycleTs = (iso) => {
          if (!iso) return '';
          const d = new Date(iso);
          if (!Number.isFinite(d.getTime())) return '';
          const pad = (n) => String(n).padStart(2, '0');
          return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
        };
        const cStart = fmtCycleTs(cp.cycleStartAt);
        const cReset = fmtCycleTs(cp.cycleResetAt);
        const cRange = cStart && cReset ? `${cStart} ~ ${cReset}` : cStart ? `${cStart} 起` : '';
        const rawEqWeekly = Number(cp.estimatedRawWeeklyBudgetUsd || 0);
        const spendVal = rawEqWeekly > 0
          ? `${formatUsd(cp.localCycleRawCostUsd || 0)} / ~${formatUsd(rawEqWeekly)}`
          : formatUsd(cp.localCycleRawCostUsd || 0);
        const carpoolTipSpec = {
          key: `carpool:${pool.id}:${localPct}:${matePct}:${rawEqWeekly}:${cp.localCycleTurns}`,
          title: `${isClaude ? 'Claude / GPT' : 'Gemini'} · ${cp.seats} 人拼车`,
          badge: pool.weekly?.resetInText ? `${formatResetShortZh(pool.weekly.resetInText)}后重置` : '',
          rows: [
            { color: '#25272d', label: '我的份额', value: `${localPct.toFixed(1)}% / ${capPct}%` },
            ...(cp.accountUsedPct != null
              ? [
                  { color: '#9b9fa7', label: '车友估算', value: `~${matePct.toFixed(1)}%` },
                  ...(Number(cp.inferredTeammateDropPct || 0) > 0
                    ? [{ color: '#9b9fa7', label: '5h 推算车友消耗', value: `~${Number(cp.inferredTeammateDropPct).toFixed(1)}%` }]
                    : []),
                  { color: '#3d7be0', label: '整池已用', value: `${Number(cp.accountUsedPct).toFixed(1)}%` },
                ]
              : []),
            ...(rawEqWeekly > 0
              ? [{ color: '#d4912a', label: '周套餐总额度', value: `~${formatUsd(rawEqWeekly)}（API 等效）`, sensitive: true }]
              : []),
            { color: '#d4912a', label: '本周期花费', value: spendVal, sensitive: true },
            { color: '#7d8089', label: '本机用量', value: `${formatTokens(cp.localCycleTokens || 0)} · ${cp.localCycleTurns || 0} 轮`, sensitive: true },
            ...(cRange ? [{ color: '#7d8089', label: '统计时段', value: cRange }] : []),
            ...(pMeta.freshnessLabel ? [{ color: '#9b9fa7', label: '同步状态', value: pMeta.freshnessLabel }] : []),
          ],
        };
        setTip(shareRow, carpoolTipSpec);
        setTip(legend, carpoolTipSpec);

        box.append(shareRow, legend);
      }

      host.appendChild(box);
    }
  }

  function renderLiveRunningSessions(data) {
    const host = els.liveRunningHost;
    if (!host) return;
    host.textContent = '';

    const sessions = Array.isArray(data?.live?.runningSessions) ? data.live.runningSessions : [];
    const runningCount = Number(data?.live?.runningCount ?? sessions.filter((s) => s.isRunning).length);

    if (els.liveTreeMeta) {
      els.liveTreeMeta.textContent = runningCount > 0
        ? `运行中 · ${runningCount}`
        : sessions.length > 0
          ? `近期活跃 · ${sessions.length}`
          : '运行中 · 0';
    }

    if (!sessions.length) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.textContent = '当前暂无运行中或近期活跃会话';
      host.appendChild(empty);
      return;
    }

    // Wide table (hidden on <720px via CSS) + Narrow 2-line cards (hidden on >=720px via CSS)
    const tableWrap = document.createElement('div');
    tableWrap.className = 'run-table-wrap';
    const table = document.createElement('table');
    table.className = 'gp-tbl tabular';
    table.innerHTML = '<thead><tr><th class="col-dot"></th><th>会话</th><th>模型</th><th>上下文</th><th class="r">Token</th><th class="r">缓存</th><th class="r">费用</th><th class="r">建议</th></tr></thead>';
    const tbody = document.createElement('tbody');

    const narrowList = document.createElement('div');
    narrowList.className = 'run-narrow-list';

    for (const s of sessions) {
      const pct = clamp(s.contextPct || 0, 0, 100, 0);
      const barCls = pct >= 75 ? 'is-crit' : (s.contextUsed > 200_000 || pct >= 60 ? 'is-warn' : '');
      const hitStr = s.hasPromptTokens ? `${formatPct1(ratioToPct(s.cacheRate || 0))}%` : '—';
      const costStr = formatUsd(s.costUsd || 0);
      const tokStr = formatTokens(s.totalTokens || 0);
      const shortMdl = s.shortModel || s.modelDisplay || '--';
      const adv = s.advice;

      // 1. Wide table row
      const tr = document.createElement('tr');
      tr.className = 'clickable';
      tr.addEventListener('click', () => openSessionDrill(s.conversationId));

      const tdDot = document.createElement('td');
      tdDot.className = 'col-dot';
      tdDot.appendChild(Object.assign(document.createElement('span'), {
        className: `run-dot${s.isRunning ? '' : ' is-off'}`,
      }));

      const tdTitle = document.createElement('td');
      tdTitle.className = 'col-title gp-sensitive';
      tdTitle.textContent = s.title || s.conversationId;
      setTip(tdTitle, s.title || s.conversationId);

      const tdModel = document.createElement('td');
      tdModel.className = 'dimc';
      tdModel.textContent = shortMdl;

      const tdCtx = document.createElement('td');
      const ctxSpan = document.createElement('span');
      ctxSpan.className = 'ctx-inline';
      const mini = document.createElement('span');
      mini.className = `ctx-mini ${barCls}`;
      const miniFill = document.createElement('i');
      miniFill.style.width = `${Math.max(pct > 0 ? 3 : 0, pct).toFixed(0)}%`;
      mini.appendChild(miniFill);
      ctxSpan.append(mini, document.createTextNode(`${Math.round(pct)}%`));
      tdCtx.appendChild(ctxSpan);

      const tdTok = document.createElement('td');
      tdTok.className = 'r gp-sensitive';
      tdTok.textContent = tokStr;

      const tdCache = document.createElement('td');
      tdCache.className = 'r';
      tdCache.textContent = hitStr;

      const tdCost = document.createElement('td');
      tdCost.className = 'r gp-sensitive';
      tdCost.textContent = costStr;

      const tdAdv = document.createElement('td');
      tdAdv.className = 'r';
      if (adv?.label) {
        const chip = document.createElement('span');
        chip.className = `adv-chip is-${adv.level || 'warn'}`;
        chip.textContent = adv.label;
        tdAdv.appendChild(chip);
      } else {
        tdAdv.className = 'r dimc';
        tdAdv.textContent = '—';
      }

      tr.append(tdDot, tdTitle, tdModel, tdCtx, tdTok, tdCache, tdCost, tdAdv);
      tbody.appendChild(tr);

      // 2. Narrow 2-line card row
      const nrow = document.createElement('button');
      nrow.type = 'button';
      nrow.className = 'run-narrow-row';
      nrow.addEventListener('click', () => openSessionDrill(s.conversationId));

      const line1 = document.createElement('div');
      line1.className = 'run-n1';
      line1.appendChild(Object.assign(document.createElement('span'), {
        className: `run-dot${s.isRunning ? '' : ' is-off'}`,
      }));
      const nTitle = document.createElement('span');
      nTitle.className = 'run-ntitle gp-sensitive';
      nTitle.textContent = s.title || s.conversationId;
      line1.appendChild(nTitle);
      if (adv?.shortLabel || adv?.label) {
        const chip = document.createElement('span');
        chip.className = `adv-chip is-${adv.level || 'warn'}`;
        chip.textContent = adv.shortLabel || adv.label;
        line1.appendChild(chip);
      }

      const line2 = document.createElement('div');
      line2.className = 'run-n2 tabular';
      const nMdl = document.createElement('span');
      nMdl.textContent = shortMdl;
      const nCtx = document.createElement('span');
      nCtx.className = 'ctx-inline';
      const nMini = document.createElement('span');
      nMini.className = `ctx-mini ${barCls}`;
      const nMiniFill = document.createElement('i');
      nMiniFill.style.width = `${Math.max(pct > 0 ? 3 : 0, pct).toFixed(0)}%`;
      nMini.appendChild(nMiniFill);
      nCtx.append(nMini, document.createTextNode(`${Math.round(pct)}%`));
      const nCache = document.createElement('span');
      nCache.textContent = `缓存 ${hitStr}`;
      const nCost = document.createElement('span');
      nCost.className = 'run-ncost gp-sensitive';
      nCost.textContent = costStr;
      line2.append(nMdl, nCtx, nCache, nCost);

      nrow.append(line1, line2);
      narrowList.appendChild(nrow);
    }

    table.appendChild(tbody);
    tableWrap.appendChild(table);
    host.append(tableWrap, narrowList);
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
    const ins = data?.insights || {};
    const timing = ins.timing || {};

    const donutsSig = [
      document.documentElement.getAttribute('data-theme') || '',
      timing.activeTimeSec ?? timing.activeDurationSec ?? 0,
      timing.ttftSec || 0,
      timing.streamingSec || 0,
      timing.toolTimeSec || 0,
      timing.decodeTps || 0,
    ].join('|');
    if (!force && donutsSig === lastDonutsSig && els.timingDonut?.childElementCount > 0) {
      return;
    }
    lastDonutsSig = donutsSig;

    const actSec = Number(timing.activeTimeSec ?? timing.activeDurationSec ?? 0);
    const tpsVal = Number(timing.decodeTps || 0);
    if (els.timingCardTitle) {
      els.timingCardTitle.textContent = actSec > 0
        ? `时间花在哪 · 活跃 ${formatDuration(actSec)}`
        : '时间花在哪';
    }
    if (els.timingTps) {
      els.timingTps.textContent = tpsVal > 0 ? `输出 ${tpsVal.toFixed(1)} tok/s` : '输出 -- tok/s';
    }

    const ttftSec = Number(timing.ttftSec || 0);
    const streamSec = Number(timing.streamingSec || 0);
    const toolSec = Number(timing.toolTimeSec || 0);
    const sumSec = Math.max(0.001, ttftSec + streamSec + toolSec);
    const hasTiming = (ttftSec + streamSec + toolSec) > 0;

    // Order matches demo: 工具执行 (ink) / 等首字 (mid-gray) / 流式输出 (light-gray)
    const timingSegs = [
      { key: 'tool', label: '工具执行', color: 'var(--fill, #25272d)', sec: toolSec, pct: hasTiming ? (toolSec / sumSec) * 100 : 0 },
      { key: 'ttft', label: '等首字', color: 'var(--shade-2, #7d8089)', sec: ttftSec, pct: hasTiming ? (ttftSec / sumSec) * 100 : 0 },
      { key: 'stream', label: '流式输出', color: 'var(--shade-3, #c5c7cd)', sec: streamSec, pct: hasTiming ? (streamSec / sumSec) * 100 : 0 },
    ];

    if (els.timingDonut) {
      els.timingDonut.textContent = '';
      const bar = document.createElement('div');
      bar.className = 'timebar-track';
      if (hasTiming) {
        for (const s of timingSegs) {
          if (s.pct <= 0) continue;
          const seg = document.createElement('i');
          seg.style.width = `${s.pct.toFixed(2)}%`;
          seg.style.background = s.color;
          setTip(seg, {
            key: `tseg:${s.key}:${s.sec.toFixed(1)}`,
            title: s.label,
            badge: `${s.pct.toFixed(1)}%`,
            rows: [{ color: s.color, label: '累计耗时', value: formatDuration(s.sec) }],
          });
          bar.appendChild(seg);
        }
      }
      els.timingDonut.appendChild(bar);
    }

    if (els.timingBreakdown) {
      els.timingBreakdown.textContent = '';
      for (const s of timingSegs) {
        const item = document.createElement('span');
        item.className = 'tleg-item';
        const sw = document.createElement('i');
        sw.className = 'tleg-sw';
        sw.style.background = s.color;
        const pctB = document.createElement('b');
        pctB.textContent = `${s.pct.toFixed(1)}%`;
        item.append(
          sw,
          document.createTextNode(`${s.label} `),
          pctB,
          document.createTextNode(` · ${formatDuration(s.sec)}`)
        );
        els.timingBreakdown.appendChild(item);
      }
    }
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
    const totalSessionsCount = Math.max(allCards.length, Number(ins.sessionCardsTotal || 0));
    const isServerTruncated = Boolean(ins.sessionCardsTruncated) || totalSessionsCount > allCards.length;

    const firstCard = allCards[0] || null;
    const swSig = `${uiState.workspace}|${uiState.sessionSort}|${uiState.sessionSearch}|${workspaces.length}|${allCards.length}|${totalSessionsCount}|${sessionsWallExpanded ? 1 : 0}|${firstCard?.conversationId || ''}:${firstCard?.totalTokens || 0}`;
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
      allBtn.textContent = `全部 ${totalSessionsCount}`;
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
    if (uiState.sessionSort === 'cost') {
      cards = [...cards].sort((a, b) => Number(b.estimatedCostUsd || 0) - Number(a.estimatedCostUsd || 0) || Number(b.totalTokens || 0) - Number(a.totalTokens || 0));
    } else if (uiState.sessionSort === 'tokens') {
      cards = [...cards].sort((a, b) => Number(b.totalTokens || 0) - Number(a.totalTokens || 0));
    } else if (uiState.sessionSort === 'context') {
      cards = [...cards].sort((a, b) => Number(b.contextPct || 0) - Number(a.contextPct || 0));
    } else {
      cards = [...cards].sort((a, b) => Number(b.lastActiveMs || 0) - Number(a.lastActiveMs || 0));
    }

    const shownTotalCount = q ? cards.length : totalSessionsCount;
    if (els.sessionsTitle) els.sessionsTitle.textContent = `会话 · ${shownTotalCount}`;
    if (!els.sessionsCardsGrid) return;
    els.sessionsCardsGrid.textContent = '';

    if (!cards.length) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.textContent = '当前筛选条件下暂无匹配会话';
      els.sessionsCardsGrid.appendChild(empty);
      return;
    }

    const limit = sessionsWallExpanded ? 36 : 8;
    const visibleCards = cards.slice(0, limit);

    const tbl = document.createElement('table');
    tbl.className = 'gp-tbl sessions-tbl tabular';
    tbl.innerHTML = '<thead><tr><th>会话</th><th class="col-ws">工作区</th><th class="col-mdl">模型</th><th class="col-ctx">上下文</th><th class="r col-turns">轮次</th><th class="r col-tok">Token</th><th class="r col-cache">缓存</th><th class="r">费用</th><th class="r col-rec">最近</th></tr></thead>';
    const tbody = document.createElement('tbody');

    for (const c of visibleCards) {
      const tr = document.createElement('tr');
      tr.className = 'clickable';
      tr.addEventListener('click', () => openSessionDrill(c.drillConversationId || c.conversationId));

      const fullTitle = c.title || c.conversationId || '未命名会话';
      const wsName = c.workspace || 'default-workspace';
      const pct = clamp(c.contextPct || 0, 0, 100, 0);
      const barCls = pct >= 75 ? 'is-crit' : (Number(c.contextUsed || 0) > 200_000 || pct >= 60 ? 'is-warn' : '');
      const cHitPct = formatPct1(ratioToPct(c.cacheRate ?? c.cacheHitRate ?? 0));
      const cSavedUsd = Number(c.cacheSavedUsd || 0);

      const tdTitle = document.createElement('td');
      tdTitle.className = 'col-title gp-sensitive';
      tdTitle.textContent = fullTitle;

      const tdWs = document.createElement('td');
      tdWs.className = 'col-ws dimc gp-sensitive';
      tdWs.textContent = wsName;

      const tdMdl = document.createElement('td');
      tdMdl.className = 'col-mdl dimc';
      tdMdl.textContent = c.shortModel || c.primaryModelDisplay || '--';

      const tdCtx = document.createElement('td');
      tdCtx.className = 'col-ctx';
      const ctxWrap = document.createElement('span');
      ctxWrap.className = 'ctx-inline';
      const mini = document.createElement('span');
      mini.className = `ctx-mini ${barCls}`;
      const fill = document.createElement('i');
      fill.style.width = `${Math.max(pct > 0 ? 3 : 0, pct).toFixed(0)}%`;
      mini.appendChild(fill);
      ctxWrap.append(mini, document.createTextNode(`${pct.toFixed(0)}%`));
      tdCtx.appendChild(ctxWrap);

      const tdTurns = document.createElement('td');
      tdTurns.className = 'r col-turns';
      tdTurns.textContent = String(c.turns || 0);

      const tdTok = document.createElement('td');
      tdTok.className = 'r col-tok gp-sensitive';
      tdTok.textContent = formatTokens(c.totalTokens || 0);

      const tdCache = document.createElement('td');
      tdCache.className = 'r col-cache';
      tdCache.textContent = `${cHitPct}%`;

      const tdCost = document.createElement('td');
      tdCost.className = 'r gp-sensitive';
      tdCost.textContent = formatUsd(c.estimatedCostUsd || 0);

      const tdRecent = document.createElement('td');
      tdRecent.className = 'r col-rec dimc';
      tdRecent.textContent = c.lastActiveRel || c.lastActiveDate || '';

      setTip(tr, {
        key: `scard:${c.conversationId || fullTitle}:${c.totalTokens || 0}:${pct.toFixed(0)}:${cHitPct}`,
        title: fullTitle,
        badge: '点击钻取详情',
        rows: [
          { color: '#25272d', label: '工作区', value: wsName, sensitive: true },
          ...(c.primaryModelDisplay ? [{ color: '#7d8089', label: '主模型', value: c.primaryModelDisplay }] : []),
          { color: '#3d7be0', label: '累计消耗', value: `${formatTokens(c.totalTokens || 0)} (${c.turns || 0} 轮)`, sensitive: true },
          { color: '#1d8048', label: '缓存命中', value: `${cHitPct}%${cSavedUsd > 0 ? ` (省 ${formatUsd(cSavedUsd)})` : ''}` },
          { color: '#25272d', label: '参考费用', value: formatUsd(c.estimatedCostUsd || 0), sensitive: true },
          { color: '#b4610a', label: '上下文占用', value: `${pct.toFixed(1)}% (${formatTokens(c.contextUsed || 0)})`, sensitive: true },
        ],
      });

      tr.append(tdTitle, tdWs, tdMdl, tdCtx, tdTurns, tdTok, tdCache, tdCost, tdRecent);
      tbody.appendChild(tr);
    }

    tbl.appendChild(tbody);
    els.sessionsCardsGrid.appendChild(tbl);

    if (shownTotalCount > 8 || isServerTruncated) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'sessions-expand-btn';
      moreBtn.textContent = sessionsWallExpanded
        ? '收起会话列表'
        : `展开全部 ${shownTotalCount} 个会话`;
      moreBtn.addEventListener('click', () => {
        sessionsWallExpanded = !sessionsWallExpanded;
        lastSessionsWallSig = '';
        if (sessionsWallExpanded && isServerTruncated) {
          loadAnalytics({ preserveScroll: true });
        } else {
          renderWorkspaceSessionsWall(data, true);
        }
      });
      els.sessionsCardsGrid.appendChild(moreBtn);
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
    const metricLabel = uiState.trendMetric === 'cost' ? '费用' : (uiState.trendMetric === 'cache' ? '命中率' : 'Token');
    const modePrefix = trend.mode === 'hourly' ? '分时消耗' : (trend.mode === 'heatmap' ? '活跃日历' : '每日消耗');
    if (els.adaptiveTrendTitle) els.adaptiveTrendTitle.textContent = `${modePrefix} · ${metricLabel}`;
    if (els.adaptiveTrendSub) {
      const buckets = Array.isArray(trend?.buckets) ? trend.buckets : [];
      let peakB = null;
      let peakVal = 0;
      for (const b of buckets) {
        const v = uiState.trendMetric === 'cost'
          ? Number(b.costUsd || 0)
          : uiState.trendMetric === 'cache'
            ? Number(b.cacheHitPct ?? ((b.cacheRate ?? 0) * 100))
            : Number(b.totalTokens || 0);
        if (v > peakVal) { peakVal = v; peakB = b; }
      }
      if (peakB && peakVal > 0) {
        const pkLbl = trend.mode === 'hourly'
          ? `${String(peakB.hour ?? peakB.label ?? '').padStart(2, '0')}:00`
          : (peakB.date || peakB.label || '');
        const pkValStr = uiState.trendMetric === 'cost'
          ? formatUsd(peakVal)
          : uiState.trendMetric === 'cache'
            ? `${peakVal.toFixed(1)}%`
            : formatTokens(peakVal);
        els.adaptiveTrendSub.textContent = `峰值 ${pkLbl} · ${pkValStr}`;
      } else {
        els.adaptiveTrendSub.textContent = trend.granularityLabel || '';
      }
    }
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

    // Hero Slot 1: Monthly Plan ROI front-and-center!
    const planRoi = data?.planRoi || null;
    const hasPlanRoi = Boolean(planRoi && planRoi.planMonthlyUsd > 0 && planRoi.thisMonthCostUsd > 0);
    if (els.aKpiPlanRoiPill) {
      if (hasPlanRoi) {
        const effMult = Number(planRoi.carpoolEnabled ? planRoi.seatRoiMultiple : planRoi.roiMultiple) || 0;
        els.aKpiPlanRoiPill.innerHTML = `${effMult.toFixed(1)}<small>×</small>`;
      } else {
        els.aKpiPlanRoiPill.textContent = '--';
      }
    }
    if (els.aKpiPlanRoiText) {
      if (hasPlanRoi) {
        const monthCostStr = planRoi.thisMonthCostUsd >= 1000
          ? `$${Math.round(planRoi.thisMonthCostUsd).toLocaleString('en-US')}`
          : formatUsd(planRoi.thisMonthCostUsd);
        const seatFee = planRoi.carpoolEnabled ? Number(planRoi.seatMonthlyUsd) : Number(planRoi.planMonthlyUsd);
        const seatTag = planRoi.carpoolEnabled
          ? `${planRoi.planLabel} · ${planRoi.carpoolSeats} 人拼车`
          : planRoi.planLabel;
        els.aKpiPlanRoiText.textContent = `等效 API 费用 ${monthCostStr} ÷ 席位 $${seatFee.toFixed(seatFee % 1 === 0 ? 0 : 1)}（${seatTag}）`;
      } else {
        els.aKpiPlanRoiText.textContent = '本月暂无计费消耗记录';
      }
    }
    if (els.aKpiPlanRoiFill) {
      if (hasPlanRoi) {
        const effMult = Math.max(0.01, Number(planRoi.carpoolEnabled ? planRoi.seatRoiMultiple : planRoi.roiMultiple) || 1);
        const seatRatioPct = Math.max(1.5, Math.min(100, (1 / effMult) * 100));
        els.aKpiPlanRoiFill.style.width = `${seatRatioPct.toFixed(1)}%`;
      } else {
        els.aKpiPlanRoiFill.style.width = '0%';
      }
    }

    // Hero Slot 2: Range Equivalent Cost
    if (els.aKpiCostLbl) {
      const rangeLabels = { today: '今日等效费用', '3d': '3 天等效费用', '7d': '7 天等效费用', '15d': '15 天等效费用', '30d': '30 天等效费用', month: '本月等效费用', '90d': '3 个月等效费用', all: '累计等效费用', custom: '区间等效费用' };
      els.aKpiCostLbl.textContent = rangeLabels[uiState.range] || '区间等效费用';
    }
    if (els.aKpiCost) els.aKpiCost.textContent = formatUsd(rangeCostUsd);
    if (els.aKpiCostSub) {
      if (spanDays > 1 && rangeCostUsd > 0) {
        const dailyAvg = rangeCostUsd / spanDays;
        els.aKpiCostSub.textContent = `日均 ${dailyAvg >= 1000 ? formatUsdCompactKpi(dailyAvg) : formatUsd(dailyAvg)} · ${totalTurnsNum.toLocaleString('en-US')} 轮`;
      } else if (totalTurnsNum > 0 && rangeCostUsd > 0) {
        els.aKpiCostSub.textContent = `均 ${formatUsd(rangeCostUsd / totalTurnsNum)} / 轮 · ${totalTurnsNum.toLocaleString('en-US')} 轮`;
      } else {
        els.aKpiCostSub.textContent = `${totalTurnsNum} 轮`;
      }
    }

    // Hero Slot 3: Tokens + Main/Subagent split (no fake full bar before data arrives)
    if (els.aKpiTokens) els.aKpiTokens.textContent = formatTokens(totalTokensNum);
    const split = ins.agentSplit || {};
    const mainTok = Math.max(0, Number(split.mainTokens || 0));
    const subTok = Math.max(0, Number(split.subagentTokens || 0));
    const mainTurns = Math.max(0, Number(split.mainTurns ?? kpi.mainTurns ?? 0));
    const subTurns = Math.max(0, Number(split.subagentTurns ?? kpi.subagentTurns ?? 0));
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
      els.agentSplitText.textContent = (tokSum > 0 || turnSum > 0)
        ? `主代理 ${mainPct}% · 子代理 ${subPct}%`
        : '暂无调用';
    }

    // Hero Slot 4: Cache Hit Rate + Cache Miss Diagnostics (1-line when healthy, expanded card ONLY when episodes > 0!)
    const diag = data?.cacheMissDiagnostics || roi?.missDiagnostics || null;
    const totalEp = Number(diag?.totalEpisodes || 0);
    const ongoing = Number(diag?.ongoingCount || 0);
    const recovered = Number(diag?.selfRecoveredCount || 0);
    const wasted = Number(diag?.totalWastedUsd || 0);
    const savedUsd = Number(roi.dollarsSavedUsd ?? kpi.cacheSavedUsd ?? 0);
    const hitPct = resolveRoiHitPct(roi, kpi);
    const hasRangePrompt = (Number(kpi.inputTokens || 0) + Number(kpi.cacheReadTokens || 0)) > 0;
    if (els.aKpiRoi) els.aKpiRoi.textContent = hasRangePrompt ? `${formatPct1(hitPct)}%` : '--';
    if (els.aKpiRoiSub) {
      if (!hasRangePrompt) {
        els.aKpiRoiSub.textContent = '暂无输入缓存';
      } else {
        const missNote = totalEp > 0 ? `${totalEp} 次失命中` : '无连续失命中';
        els.aKpiRoiSub.textContent = `省 ${formatUsdCompactKpi(savedUsd)} · ${missNote}`;
      }
    }

    // Conditional Cache Miss Diagnostics Card vs 1-line healthy indicator
    if (els.cacheMissDiagCard) {
      els.cacheMissDiagCard.classList.toggle('hidden', totalEp === 0);
    }
    if (els.cacheHealthLine) {
      els.cacheHealthLine.classList.toggle('hidden', totalEp > 0);
    }
    if (els.cacheMissDiagHost && totalEp > 0) {
      if (els.cacheMissDiagBadge) {
        els.cacheMissDiagBadge.textContent = `${totalEp} 次事件 · 浪费 ${formatUsd(wasted)}`;
        els.cacheMissDiagBadge.className = 'cache-miss-pill is-warn tabular';
      }
      if (els.cacheMissDiagSub) {
        els.cacheMissDiagSub.textContent = `进行中 ${ongoing} · 已自恢复 ${recovered} · 估算额外冷输入浪费 ${formatUsd(wasted)}`;
      }
      els.cacheMissDiagHost.textContent = '';
      const sessions = Array.isArray(diag?.worstSessions) ? diag.worstSessions : [];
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

    // Tooltips on Hero cards
    if (planRoi && planRoi.planMonthlyUsd > 0 && els.aKpiPlanRoiBar) {
      setTip(els.aKpiPlanRoiBar, {
        key: `planRoi:${planRoi.planTier}:${planRoi.thisMonthCostUsd}:${planRoi.carpoolSeats}`,
        title: '本月订阅回本拆解',
        badge: planRoi.planLabel,
        rows: [
          { color: '#25272d', label: '本月 API 等效费用', value: formatUsd(planRoi.thisMonthCostUsd || 0), sensitive: true },
          { color: '#7d8089', label: `${planRoi.planLabel} 月费`, value: `${formatUsd(planRoi.planMonthlyUsd)} / 月` },
          ...(planRoi.carpoolEnabled
            ? [
                { color: '#d4912a', label: `${planRoi.carpoolSeats} 人单席月费`, value: `${formatUsd(planRoi.seatMonthlyUsd)} / 月` },
                { color: '#1d8048', label: '单席回本倍数', value: `${Number(planRoi.seatRoiMultiple || 0).toFixed(1)}×` },
              ]
            : [{ color: '#1d8048', label: '回本倍数', value: `${Number(planRoi.roiMultiple || 0).toFixed(1)}×` }]),
        ],
      });
    }

    // Core Charts & Tables
    renderAdaptiveTrendCard(data);
    renderUnifiedRanking(data);
    renderTokenAndTimingDonuts(data);
    renderWorkspaceSessionsWall(data);
    renderBehaviorInsightsCard(data);

    // Long-term Trends Drawer (only heavy-draw when open or already rendered)
    const drawer = document.getElementById('longTermTrendsDrawer');
    if (drawer?.open) {
      renderMonthlyStackedCard(data);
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
    }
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
          poolId: m.poolId === 'claudeGpt' ? 'claudeGpt' : 'gemini',
          tipSpec: {
            key: `urm:${m.model}:${m.totalTokens || 0}:${formatPct1(hitPct)}`,
            title: m.modelDisplay || m.model,
            badge: '点击筛选明细',
            rows: [
              { color: m.poolId === 'claudeGpt' ? '#d4912a' : '#3d7be0', label: '额度池', value: poolLbl },
              { color: '#25272d', label: '总 Token', value: formatTokens(m.totalTokens || 0), sensitive: true },
              { color: '#7d8089', label: '新输入 / 输出', value: `${formatTokens(m.inputTokens || 0)} / ${formatTokens(m.outputTokens || 0)}`, sensitive: true },
              { color: '#1d8048', label: '缓存命中', value: hasPrompt ? `${formatTokens(m.cacheReadTokens || 0)} (${formatPct1(hitPct)}%)` : '—', sensitive: hasPrompt },
              { color: '#25272d', label: '轮次 · 费用', value: `${turnsCnt} 轮 · ${formatUsd(costVal)}`, sensitive: true },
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
              ...(s.workspace ? [{ color: '#7d8089', label: '工作区', value: s.workspace, sensitive: true }] : []),
              ...((s.primaryModelDisplay || s.model) ? [{ color: '#25272d', label: '主模型', value: s.primaryModelDisplay || s.model }] : []),
              { color: '#3d7be0', label: '累计 Token', value: formatTokens(tokVal), sensitive: true },
              { color: '#1d8048', label: '缓存命中率', value: hasPrompt ? `${formatPct1(hitPct)}%` : '—' },
              ...(s.cacheReadTokens != null ? [{
                color: '#7d8089',
                label: '缓存读取',
                value: `${formatTokens(s.cacheReadTokens || 0)}${savedVal > 0 ? ` (省 ${formatUsd(savedVal)})` : ''}`,
                sensitive: true,
              }] : []),
              { color: '#25272d', label: '参考费用', value: formatUsd(costVal), sensitive: true },
              { color: '#7d8089', label: '调用轮次', value: `${callsVal} 轮` },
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

    // Compute totalVal over FULL items list BEFORE slicing!
    const totalVal = isCacheRank ? 100 : items.reduce((acc, it) => acc + Math.max(0, getVal(it)), 0);
    const topCap = dim === 'models' ? 5 : 6;
    const shownItems = items.slice(0, topCap);
    const restItems = items.slice(topCap);

    if (!shownItems.length) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.textContent = '当前筛选下暂无排行数据';
      host.appendChild(empty);
      return;
    }

    const maxVal = isCacheRank ? 100 : Math.max(1e-6, ...shownItems.map((it) => Math.max(0, getVal(it))));

    shownItems.forEach((it) => {
      const val = getVal(it);
      const fillPct = isCacheRank
        ? (it.hasPrompt ? Math.max(it.cacheHitPct > 0 ? 3 : 0, Math.min(100, it.cacheHitPct)) : 0)
        : Math.max(2, Math.min(100, (val / maxVal) * 100));
      const sharePct = !isCacheRank && totalVal > 0 ? (val / totalVal) * 100 : 0;

      // Pool identity dot ONLY (blue = Gemini, amber = Claude/GPT, neutral gray for projects/sessions)
      const isClickable = typeof it.onClick === 'function';
      const row = document.createElement(isClickable ? 'button' : 'div');
      if (isClickable) row.type = 'button';
      row.className = `mrow tabular${isClickable ? ' clickable' : ''}`;

      const nameWrap = document.createElement('span');
      nameWrap.className = `mrow-name${it.sensitive ? ' gp-sensitive' : ''}`;
      if (dim === 'models') {
        const dot = document.createElement('span');
        dot.className = `pool-id-dot${it.poolId === 'claudeGpt' ? ' is-claude' : ' is-gemini'}`;
        nameWrap.appendChild(dot);
      }
      const nameTxt = document.createElement('span');
      nameTxt.className = 'mrow-label';
      nameTxt.textContent = it.label;
      nameWrap.appendChild(nameTxt);

      const bar = document.createElement('span');
      bar.className = 'mrow-bar';
      const fill = document.createElement('i');
      fill.style.width = `${fillPct.toFixed(1)}%`;
      bar.appendChild(fill);

      const mainVal = document.createElement('span');
      mainVal.className = `mrow-val r${metric !== 'calls' && !isCacheRank ? ' gp-sensitive' : ''}`;
      mainVal.textContent = isCacheRank
        ? (it.hasPrompt ? `${formatPct1(it.cacheHitPct)}%` : '—')
        : metric === 'cost'
          ? formatUsd(it.cost)
          : metric === 'calls'
            ? `${it.calls}`
            : formatTokens(it.tokens);

      const shareEl = document.createElement('span');
      shareEl.className = 'mrow-share r dimc';
      shareEl.textContent = isCacheRank
        ? (it.cacheReadTokens > 0 ? formatTokens(it.cacheReadTokens) : '—')
        : (sharePct > 0 && sharePct < 1 ? '<1%' : `${Math.round(sharePct)}%`);

      if (isClickable) row.addEventListener('click', it.onClick);
      if (it.tipSpec) setTip(row, it.tipSpec);

      row.append(nameWrap, bar, mainVal, shareEl);
      host.appendChild(row);
    });

    if (restItems.length > 0 && !isCacheRank) {
      const restVal = restItems.reduce((acc, it) => acc + Math.max(0, getVal(it)), 0);
      const restShare = totalVal > 0 ? (restVal / totalVal) * 100 : 0;
      const restRow = document.createElement('div');
      restRow.className = 'mrow mrow-rest tabular';
      const rName = document.createElement('span');
      rName.className = 'mrow-name dimc';
      rName.textContent = `其余 ${restItems.length} 个${dim === 'models' ? '模型' : dim === 'projects' ? '项目' : '会话'}`;
      const rVal = document.createElement('span');
      rVal.className = 'mrow-val r dimc gp-sensitive';
      rVal.textContent = metric === 'cost' ? formatUsd(restVal) : metric === 'calls' ? `${restVal}` : formatTokens(restVal);
      const rShare = document.createElement('span');
      rShare.className = 'mrow-share r dimc';
      rShare.textContent = restShare > 0 && restShare < 1 ? '<1%' : `${Math.round(restShare)}%`;
      restRow.append(rName, document.createElement('span'), rVal, rShare);
      host.appendChild(restRow);
    }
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

  function renderStepsPerfStrip(data) {
    const ps = data?.perfSummary || null;
    const timing = data?.insights?.timing || {};
    const avgTtft = Number(ps?.avgTtftSec || data?.kpi?.avgTtftSec || timing.avgTtftSec || 0);
    const p95Ttft = Number(ps?.p95TtftSec || 0);
    const avgTps = Number(ps?.avgDecodeTps || timing.decodeTps || data?.live?.avgTokPerSec || 0);
    const p50Tps = Number(ps?.p50DecodeTps || 0);
    const totalSamples = Number(data?.stepDetailsTotal ?? ps?.ttftSamples ?? 0);

    if (els.stepsPerfTtft) {
      els.stepsPerfTtft.textContent = avgTtft > 0
        ? (p95Ttft > 0 ? `${avgTtft.toFixed(2)}s / P95 ${p95Ttft.toFixed(1)}s` : `${avgTtft.toFixed(2)}s`)
        : '--';
    }
    if (els.stepsPerfTps) {
      els.stepsPerfTps.textContent = avgTps > 0
        ? (p50Tps > 0 ? `${avgTps.toFixed(1)} / P50 ${p50Tps.toFixed(0)} tok/s` : `${avgTps.toFixed(1)} tok/s`)
        : '--';
    }
    if (els.stepsPerfSamples) {
      els.stepsPerfSamples.textContent = `${totalSamples.toLocaleString('en-US')} 轮`;
    }
  }

  function renderStepsTable(data) {
    renderStepsPerfStrip(data);
    const tbody = els.stepsTableBody;
    if (!tbody) return;
    tbody.textContent = '';

    const rawSteps = Array.isArray(data?.stepDetails) ? data.stepDetails : [];
    const totalAvailable = Number(data?.stepDetailsTotal ?? data?.kpi?.totalTurns ?? rawSteps.length);
    hydrateStepModelDropdown(rawSteps, data?.models);

    if (els.stepGroupBySessionBtn) {
      els.stepGroupBySessionBtn.classList.toggle('active', uiState.stepGroupBySession);
      els.stepGroupBySessionBtn.setAttribute('aria-pressed', uiState.stepGroupBySession ? 'true' : 'false');
    }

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

    const appendStepRow = (step, { hideSessionTitle = false, repeatedSession = false, ribbonColor = '' } = {}) => {
      const stepId = String(step.id || `${step.timestamp}-${step.model}`);
      const isExpanded = uiState.expandedStepId === stepId;

      const tr = document.createElement('tr');
      tr.className = `step-row${isExpanded ? ' is-expanded' : ''}${repeatedSession ? ' is-same-sess' : ''}`;
      if (ribbonColor) tr.style.setProperty('--sess-ribbon', ribbonColor);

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

      // Narrowed Time column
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

      // Model + session title (omitted when grouped under session header; dimmed when consecutive repeat!)
      const stepRole = resolveStepRole(step);
      const tdModel = document.createElement('td');
      tdModel.className = 'col-model';
      const mName = document.createElement('div');
      mName.className = 'step-model-name';
      mName.textContent = String(step.modelDisplay || step.model || '--').replace(/^models\//, '');
      setTip(mName, step.modelDisplay || step.model || '');
      tdModel.appendChild(mName);
      if (!hideSessionTitle && (step.convTitle || stepRole.isSub)) {
        const cTitle = document.createElement('div');
        cTitle.className = `step-conv-sub gp-sensitive${repeatedSession ? ' is-repeat' : ''}`;
        const subText = stepRole.isSub
          ? (step.convTitle ? `${stepRole.label} · ${step.convTitle}` : stepRole.label)
          : step.convTitle;
        cTitle.textContent = subText;
        setTip(cTitle, subText);
        tdModel.appendChild(cTitle);
      } else if (hideSessionTitle && stepRole.isSub) {
        const cTitle = document.createElement('div');
        cTitle.className = 'step-conv-sub';
        cTitle.textContent = stepRole.label;
        tdModel.appendChild(cTitle);
      }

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

      // Cache column: NEUTRAL by default, ONLY highlight <50% in red!
      const tdCache = document.createElement('td');
      tdCache.className = 'col-num col-cache tabular';
      const c1 = document.createElement('div');
      c1.className = stepPromptTok > 0
        ? (stepHitPct < 50 ? 'cache-pill-crit' : '')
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
          { color: '#25272d', label: '缓存读取', value: formatTokens(stepCrTok), sensitive: true },
          { color: '#7d8089', label: '新输入 Token', value: formatTokens(stepInTok), sensitive: true },
          ...(stepSavedUsd > 0 ? [{ color: '#1d8048', label: '单步省费', value: formatUsd(stepSavedUsd), sensitive: true }] : []),
        ],
      });

      const tdPerf = document.createElement('td');
      tdPerf.className = 'col-num col-perf tabular';
      const p1 = document.createElement('div');
      p1.className = ttftVal >= 18 ? 'text-warn' : '';
      p1.textContent = ttftVal > 0 ? `${ttftVal.toFixed(1)}s` : '--';
      const p2 = document.createElement('div');
      p2.className = 'step-sub-dim';
      p2.textContent = tpsVal > 0 ? `${tpsVal.toFixed(0)} t/s` : '';
      tdPerf.append(p1, p2);

      const tdCost = document.createElement('td');
      tdCost.className = 'col-num col-cost tabular gp-sensitive';
      tdCost.textContent = formatUsd(step.costUsd || 0);

      tr.append(tdTime, tdModel, tdTok, tdCache, tdPerf, tdCost);
      tr.addEventListener('click', () => {
        uiState.expandedStepId = uiState.expandedStepId === stepId ? '' : stepId;
        renderStepsTable(data);
      });
      tbody.appendChild(tr);

      if (isExpanded) {
        const drawerTr = document.createElement('tr');
        drawerTr.className = 'step-drawer-row';
        const drawerTd = document.createElement('td');
        drawerTd.colSpan = 6;
        drawerTd.appendChild(buildStepDiagnosticDrawer(step));
        drawerTr.appendChild(drawerTd);
        tbody.appendChild(drawerTr);
      }
    };

    if (uiState.stepGroupBySession) {
      const groups = new Map();
      for (const step of shown) {
        const gKey = step.rootConversationId || step.convId || step.conversationId || step.convTitle || 'unknown';
        let g = groups.get(gKey);
        if (!g) {
          g = { key: gKey, title: step.convTitle || gKey.slice(0, 12), steps: [], totalTok: 0, totalCost: 0 };
          groups.set(gKey, g);
        }
        g.steps.push(step);
        g.totalTok += Number(step.totalTokens || 0);
        g.totalCost += Number(step.costUsd || 0);
      }
      for (const g of groups.values()) {
        const ribbon = hashSessionRibbonColor(g.key);
        const hdrTr = document.createElement('tr');
        hdrTr.className = 'step-group-header';
        hdrTr.style.setProperty('--sess-ribbon', ribbon);
        const hdrTd = document.createElement('td');
        hdrTd.colSpan = 6;
        const wrap = document.createElement('div');
        wrap.className = 'step-group-header-inner tabular';
        const titleEl = document.createElement('span');
        titleEl.className = 'step-group-title gp-sensitive';
        titleEl.textContent = g.title;
        const metaEl = document.createElement('span');
        metaEl.className = 'step-group-meta gp-sensitive';
        metaEl.textContent = `${g.steps.length} 轮 · ${formatTokens(g.totalTok)} · ${formatUsd(g.totalCost)}`;
        wrap.append(titleEl, metaEl);
        hdrTd.appendChild(wrap);
        hdrTr.appendChild(hdrTd);
        tbody.appendChild(hdrTr);
        for (const step of g.steps) {
          appendStepRow(step, { hideSessionTitle: true, repeatedSession: false, ribbonColor: ribbon });
        }
      }
    } else {
      let prevSessKey = '';
      for (const step of shown) {
        const sKey = step.rootConversationId || step.convId || step.conversationId || step.convTitle || '';
        const repeated = Boolean(sKey && sKey === prevSessKey);
        prevSessKey = sKey;
        appendStepRow(step, {
          hideSessionTitle: false,
          repeatedSession: repeated,
          ribbonColor: hashSessionRibbonColor(sKey),
        });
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
      ['版本', `v${doc.version || '3.6.0'} (${platformName})`],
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
      `# GemiPulse v3.6.0 用量简报 (${data?.dateRange?.start || formatLocalYmd()} ~ ${data?.dateRange?.end || formatLocalYmd()})`,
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

  const BG_ANALYTICS_THROTTLE_MS = 30_000;
  const BG_LIVE_THROTTLE_MS = 2_500;
  const BG_UNFOCUSED_LIVE_THROTTLE_MS = 15_000;
  const BG_UNFOCUSED_ANALYTICS_THROTTLE_MS = 60_000;
  let lastBgFetchAtMs = 0;
  let lastUserInteractAtMs = Date.now();
  let isShellIntersecting = true;
  let sidecarPollTimer = null;

  function isPanelVisiblyMounted() {
    if (document.hidden || document.visibilityState === 'hidden') return false;
    if (!isShellIntersecting) return false;
    if (window.innerWidth < 40 || window.innerHeight < 40) return false;
    const host = els.modalShell || document.body;
    if (host) {
      const r = host.getBoundingClientRect();
      if (r.width < 40 || r.height < 40) return false;
    }
    return true;
  }

  function isCurrentRangeIncludingToday() {
    const todayStr = formatLocalYmd();
    if (uiState.day && uiState.day < todayStr) return false;
    if (uiState.range === 'custom' && uiState.to && uiState.to < todayStr) return false;
    const drEnd = lastData?.dateRange?.end;
    if (drEnd && drEnd < todayStr) return false;
    return true;
  }

  function requestSilentRefresh() {
    if (!isPanelVisiblyMounted() || uiState.activeTab === 'settings') return;
    const el = document.activeElement;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return;
    const isHeavyTab = !uiState.sessionDrillId && (uiState.activeTab === 'analytics' || uiState.activeTab === 'steps');
    if (isHeavyTab && !isCurrentRangeIncludingToday()) {
      // Historical range excluding today never needs silent background reloads
      return;
    }
    const now = Date.now();
    const isActivelyFocused = Boolean(document.hasFocus?.() && now - lastUserInteractAtMs < 60_000);
    const minInterval = isHeavyTab
      ? (isActivelyFocused ? BG_ANALYTICS_THROTTLE_MS : BG_UNFOCUSED_ANALYTICS_THROTTLE_MS)
      : (isActivelyFocused ? BG_LIVE_THROTTLE_MS : BG_UNFOCUSED_LIVE_THROTTLE_MS);
    if (now - lastBgFetchAtMs < minInterval) return;
    lastBgFetchAtMs = now;
    loadAnalytics({ preserveScroll: true, silent: true });
  }

  function stopSidecarPollTimer() {
    if (sidecarPollTimer) {
      clearInterval(sidecarPollTimer);
      sidecarPollTimer = null;
    }
  }

  function ensureSidecarPollTimer() {
    if (!isSidecarHost) return;
    if (!isPanelVisiblyMounted()) {
      stopSidecarPollTimer();
      return;
    }
    if (!sidecarPollTimer) {
      sidecarPollTimer = setInterval(() => {
        if (!isPanelVisiblyMounted()) {
          stopSidecarPollTimer();
          return;
        }
        requestSilentRefresh();
      }, 5000);
    }
  }

  function wakeSidecarPanelIfVisible() {
    lastUserInteractAtMs = Date.now();
    if (isPanelVisiblyMounted()) {
      ensureSidecarPollTimer();
      const now = Date.now();
      if (now - lastBgFetchAtMs >= 5000) {
        lastBgFetchAtMs = now;
        loadAnalytics({ preserveScroll: true, silent: true });
      }
    } else {
      stopSidecarPollTimer();
    }
  }

  function connectEvents() {
    const touchInteract = () => { lastUserInteractAtMs = Date.now(); };
    window.addEventListener('pointerdown', touchInteract, { passive: true });
    window.addEventListener('keydown', touchInteract, { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopSidecarPollTimer();
      else wakeSidecarPanelIfVisible();
    });
    window.addEventListener('focus', wakeSidecarPanelIfVisible);
    window.addEventListener('resize', () => {
      if (!isPanelVisiblyMounted()) stopSidecarPollTimer();
      else ensureSidecarPollTimer();
    }, { passive: true });
    if (typeof IntersectionObserver === 'function' && (els.modalShell || document.body)) {
      try {
        const io = new IntersectionObserver((entries) => {
          const ent = entries[entries.length - 1];
          const nextVis = Boolean(ent && ent.isIntersecting && ent.intersectionRect.width >= 40 && ent.intersectionRect.height >= 40);
          const wasVis = isShellIntersecting;
          isShellIntersecting = nextVis;
          if (!nextVis) {
            stopSidecarPollTimer();
          } else if (!wasVis) {
            wakeSidecarPanelIfVisible();
          }
        }, { threshold: 0.01 });
        io.observe(els.modalShell || document.body);
      } catch {}
    }

    if (isSidecarHost) {
      startSidecarFocusListener();
      ensureSidecarPollTimer();
      return;
    }
    let source = null;
    let reconnectTimer = null;
    function openStream() {
      if (source) { try { source.close(); } catch {} }
      source = new EventSource('/api/events');
      source.addEventListener('state', () => {
        clearTimeout(sseDebounce);
        sseDebounce = setTimeout(() => requestSilentRefresh(), 260);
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

  if (els.liveContextCard && els.liveContextCard.tagName === 'DETAILS') {
    els.liveContextCard.addEventListener('toggle', () => {
      els.liveContextCard.dataset.userToggled = '1';
    });
  }

  const longTermDrawer = document.getElementById('longTermTrendsDrawer');
  if (longTermDrawer) {
    longTermDrawer.addEventListener('toggle', () => {
      if (longTermDrawer.open && lastData) {
        requestAnimationFrame(() => {
          renderMonthlyStackedCard(lastData, true);
          const ins = lastData?.insights || {};
          window.AgyCharts?.renderHeatmap8w?.(els.heatmap8wChart, ins.heatmap8w || [], uiState.day, (dayStr) => {
            uiState.day = uiState.day === dayStr ? '' : dayStr;
            loadAnalytics({ preserveScroll: true });
          });
        });
      }
    });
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
        if (lastData?.insights?.sessionCardsTruncated) {
          loadAnalytics({ preserveScroll: true });
        } else if (lastData) {
          renderWorkspaceSessionsWall(lastData);
        }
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

  els.stepGroupBySessionBtn?.addEventListener('click', () => {
    uiState.stepGroupBySession = !uiState.stepGroupBySession;
    if (lastData) renderStepsTable(lastData);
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
        if (lastData?.loess?.metrics?.[uiState.loessMetric]) {
          renderLoessView(lastData);
        } else {
          loadAnalytics({ preserveScroll: true });
        }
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
