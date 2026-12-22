/**
 * Agent-readable <100-token decision brief builder for GemiPulse.
 * Single source of truth: derives directly from computePetState() output.
 */

function round1(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  return Number(n.toFixed(1));
}

function round2(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Number(n.toFixed(2));
}

function formatResetCompact(win, nowMs) {
  if (!win || typeof win !== "object") return "--";
  let sec = Number(win.resetInSec);
  if (!Number.isFinite(sec) && win.resetAt) {
    const targetMs = Date.parse(win.resetAt);
    if (Number.isFinite(targetMs)) {
      sec = Math.max(0, Math.round((targetMs - nowMs) / 1000));
    }
  }
  if (!Number.isFinite(sec) || sec <= 0) return "--";
  const totalMin = Math.round(sec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const totalHrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (totalHrs < 24) {
    return `${totalHrs}h${String(mins).padStart(2, "0")}m`;
  }
  const days = Math.floor(totalHrs / 24);
  const hrs = totalHrs % 24;
  return `${days}d${hrs}h`;
}

function formatLocalIsoMinute(nowMs) {
  const d = new Date(nowMs);
  const pad = (n) => String(n).padStart(2, "0");
  const offMin = -d.getTimezoneOffset();
  const sign = offMin >= 0 ? "+" : "-";
  const offH = pad(Math.floor(Math.abs(offMin) / 60));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}${sign}${offH}`;
}

function normalizePct(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  const pct = n <= 1 && n >= 0 ? n * 100 : n;
  return round1(Math.max(0, Math.min(100, pct)));
}

function resolvePoolRemaining(win, sourceMode) {
  if (!win || typeof win !== "object") return null;
  if (sourceMode === "calibrated" || sourceMode === "snapshot") {
    return round1(win.remainingPct ?? win.estimatedRemainingPct);
  }
  return round1(win.estimatedRemainingPct ?? win.remainingPct);
}

function formatPaceDelta(win) {
  if (!win || typeof win !== "object") return null;
  const raw = win.paceDeltaPct ?? win.pacingDeltaPct ?? win.budgetDeltaPct;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n);
  return `${r >= 0 ? "+" : ""}${r}%`;
}

function extractCompactSessionTag(title, fallbackId = "") {
  const raw = String(title || "").trim();
  if (!raw) return String(fallbackId || "sess").slice(0, 8);
  const codeMatch = raw.match(/\b([A-Za-z]{1,4}\d{2,4})\b/);
  if (codeMatch) return codeMatch[1];
  const cleaned = raw.replace(/\s+/g, "");
  return cleaned.length <= 10 ? cleaned : cleaned.slice(0, 10);
}

function resolveStablePoolId(state, pools) {
  const counts = state?.live?.poolActiveCounts || state?.poolActiveCounts || null;
  if (counts && typeof counts === "object") {
    const g = Number(counts.gemini || 0);
    const c = Number(counts.claudeGpt || 0);
    if (g > 0 || c > 0) {
      if (g >= c && pools.some((p) => p?.id === "gemini")) return "gemini";
      if (c > g && pools.some((p) => p?.id === "claudeGpt")) return "claudeGpt";
    }
  }
  return state.activePoolId === "claudeGpt" ? "claudeGpt" : "gemini";
}

function buildCompactShare(activePool, p7d, nowMs) {
  const cp = activePool?.carpool;
  if (!cp?.enabled) return null;
  const me = round1(cp.localSharePct);
  const cap = round1(cp.warnThresholdPct);
  if (me === null || cap === null) return null;
  const fc = cp.forecast;
  if (fc?.status === "exceeded" || me >= cap) {
    return { me, cap, over: true };
  }
  if (fc?.status === "tight" && fc.earlyCompact) {
    return { me, cap, early: fc.earlyCompact };
  }
  return null;
}

function buildCompactTodo(state) {
  const list = Array.isArray(state?.live?.runningSessions)
    ? state.live.runningSessions
    : Array.isArray(state?.runningSessions)
      ? state.runningSessions
      : [];
  const out = [];
  for (const s of list) {
    if (!s || !s.advice || !s.advice.code) continue;
    const tag = extractCompactSessionTag(s.title, s.conversationId);
    const kind = s.advice.code === "compact"
      ? "compact"
      : s.advice.code === "long_ctx"
        ? "200k"
        : "cold";
    out.push([tag, kind, Math.round(Number(s.contextPct || 0))]);
    if (out.length >= 2) break;
  }
  return out;
}

/**
 * Build a deterministic, <100-token Agent-readable decision brief from pet/dashboard state.
 * @param {object} state - Output of computePetState()
 * @param {object} [options]
 * @param {number} [options.nowMs]
 * @param {number} [options.cacheMissCount]
 */
export function buildQuotaBrief(state = {}, options = {}) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const pools = Array.isArray(state.pools) ? state.pools : [];
  const activePoolId = resolveStablePoolId(state, pools);
  const activePool = pools.find((p) => p?.id === activePoolId) || pools[0] || null;
  const altPools = pools.filter((p) => p?.id && p.id !== (activePool?.id || activePoolId));

  const p5hRem = activePool ? resolvePoolRemaining(activePool.fiveHour, activePool.sourceMode) : null;
  const p7dRem = activePool ? resolvePoolRemaining(activePool.weekly, activePool.sourceMode) : null;

  const p5h = {
    rem: p5hRem,
    rst: formatResetCompact(activePool?.fiveHour, nowMs),
  };
  const p5hPace = formatPaceDelta(activePool?.fiveHour);
  if (p5hPace !== null) p5h.pace = p5hPace;

  const p7d = {
    rem: p7dRem,
    rst: formatResetCompact(activePool?.weekly, nowMs),
  };
  if (activePool?.carpool?.enabled) {
    const me = round1(activePool.carpool.localSharePct);
    const cap = round1(activePool.carpool.warnThresholdPct);
    if (me !== null) p7d.me = me;
    if (cap !== null) p7d.cap = cap;
  }

  const share = buildCompactShare(activePool, p7d, nowMs);

  const alt = {};
  let bestAlt5h = null;
  let bestAlt7d = null;
  for (const ap of altPools) {
    const r5 = resolvePoolRemaining(ap.fiveHour, ap.sourceMode);
    const r7 = resolvePoolRemaining(ap.weekly, ap.sourceMode);
    alt[ap.id] = { rem5h: r5, rem7d: r7 };
    if (r5 !== null && (bestAlt5h === null || r5 > bestAlt5h)) bestAlt5h = r5;
    if (r7 !== null && (bestAlt7d === null || r7 > bestAlt7d)) bestAlt7d = r7;
  }

  const live = state.live || {};
  const ctxPct = Math.round(Number(state.contextPct ?? live.contextPct ?? state.pet?.contextPct ?? 0));
  const rawCache =
    live.lastTurnCacheHitRate ??
    live.sessionCacheHitRate ??
    state.cacheHitRate ??
    state.today?.cacheHitRate ??
    null;
  const cachePct = rawCache !== null && rawCache !== undefined ? normalizePct(rawCache) : null;

  const lastStepMs = Number(live.lastStepMs || state.pet?.lastStepMs || 0);
  const idleSec = lastStepMs > 0 && nowMs >= lastStepMs ? Math.round((nowMs - lastStepMs) / 1000) : null;
  let cacheRisk = "low";
  if (cachePct !== null && cachePct < 35 && Number(live.sessionTurns || state.today?.turns || 0) >= 2) {
    cacheRisk = "cold";
  } else if (idleSec !== null && idleSec >= 240 && idleSec <= 360) {
    cacheRisk = "expiring";
  }

  const curUsd = live.sessionCostUsd ?? live.currentSessionCostUsd ?? 0;
  const cur = {
    ctx: Math.max(0, Math.min(100, ctxPct)),
    cache: cachePct,
    cacheRisk,
    usd: round2(curUsd),
  };

  const today = {
    usd: round2(state.today?.costUsd ?? 0),
    miss: Number.isFinite(options.cacheMissCount) ? Math.max(0, Math.round(options.cacheMissCount)) : 0,
  };

  const todo = buildCompactTodo(state);

  const hints = [];
  let action = "ok";

  const needsCal =
    Boolean(state.possibleAccountSwitchOrReset) ||
    Boolean(activePool?.calibrationStale);
  const carpoolOver =
    p7d.me !== undefined && p7d.cap !== undefined && p7d.me >= p7d.cap;
  const poolTight =
    (p5hRem !== null && p5hRem <= 20) ||
    (p7dRem !== null && p7dRem <= 15) ||
    carpoolOver;
  const altHealthy =
    (bestAlt5h !== null && bestAlt5h >= 50) &&
    (bestAlt7d === null || bestAlt7d >= 30);

  if (needsCal) {
    action = "calibrate";
    hints.push("recalibrate");
  } else if (cur.ctx >= 75) {
    action = "compact_soon";
    hints.push(`ctx_${cur.ctx}pct`);
  } else if (poolTight) {
    action = altHealthy ? "switch_pool" : "throttle_model";
    hints.push(carpoolOver ? "carpool_cap" : `pool_${activePool?.id || activePoolId}_low`);
  }

  if (hints.length < 2 && cacheRisk === "expiring") {
    hints.push("cache_ttl");
  } else if (hints.length < 2 && cacheRisk === "cold") {
    hints.push("cache_cold");
  }

  const result = {
    ts: formatLocalIsoMinute(nowMs),
    pool: activePool?.id || activePoolId,
    p5h,
    p7d,
    ...(share ? { share } : {}),
    alt,
    cur,
    today,
    ...(todo.length > 0 ? { todo } : {}),
    action,
    hints,
  };
  return result;
}

/**
 * Format a brief object as a single ~35-token plain-text line.
 * @param {ReturnType<typeof buildQuotaBrief>} brief
 */
export function formatQuotaBriefText(brief) {
  if (!brief || typeof brief !== "object") return "gemipulse: unavailable";
  const p5 = brief.p5h || {};
  const p7 = brief.p7d || {};
  const cur = brief.cur || {};
  const today = brief.today || {};
  const p5Str = `5h:${p5.rem ?? "--"}%(${p5.rst || "--"}${p5.pace ? `,${p5.pace}` : ""})`;
  const earlyStr = brief.share?.early ? `,-${brief.share.early}` : brief.share?.over ? ",over" : "";
  const carpoolStr = p7.me != null && p7.cap != null ? `,me${p7.me}/${p7.cap}%${earlyStr}` : "";
  const p7Str = `7d:${p7.rem ?? "--"}%(${p7.rst || "--"}${carpoolStr})`;
  const altEntries = Object.entries(brief.alt || {});
  const altStr = altEntries.length
    ? ` alt:${altEntries.map(([k, v]) => `${k === "claudeGpt" ? "cg" : k}:${v.rem5h ?? "--"}%`).join(",")}`
    : "";
  const todoStr = Array.isArray(brief.todo) && brief.todo.length
    ? ` todo:${brief.todo.map(([t, k, p]) => `${t}:${k}(${p}%)`).join(",")}`
    : "";
  const hintsStr = Array.isArray(brief.hints) && brief.hints.length ? ` [${brief.hints.join(",")}]` : "";
  return `${brief.pool} ${p5Str} ${p7Str}${altStr} | ctx:${cur.ctx ?? 0}% cache:${cur.cache ?? "--"}%(${cur.cacheRisk || "low"}) today:$${today.usd ?? 0}${todoStr} | act:${brief.action || "ok"}${hintsStr}`;
}
