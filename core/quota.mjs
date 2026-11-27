import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG_DIR, ensureMigratedConfigDir } from "./config-dir.mjs";
import { listPools, resolveModelInfo } from "./model-catalog.mjs";
import { estimateTurnCostUsd, loadPricingTable } from "./pricing.mjs";

export { DEFAULT_CONFIG_DIR };

export const FIVE_HOUR_MS = 5 * 3600_000;
export const WEEKLY_MS = 7 * 86400_000;
export const STALE_CALIBRATION_MS = 12 * 3600_000;
export const DRIFT_SYNC_MAX_AGE_MS = 2 * 3600_000;
export const DRIFT_SYNC_MAX_COST_USD = 15;
export const CALIBRATION_HISTORY_FILENAME = "calibration_history.jsonl";
export const EWLS_MAX_AGE_DAYS = 14;
export const EWLS_HALF_LIFE_DAYS = 5;
export const EWLS_MIN_DELTA_PCT = 4;

export const DEFAULT_POOL_BUDGETS = Object.freeze({
  gemini: Object.freeze({
    fiveHourBudgetTokens: 250_000_000,
    weeklyBudgetTokens: 2_000_000_000,
  }),
  claudeGpt: Object.freeze({
    fiveHourBudgetTokens: 80_000_000,
    weeklyBudgetTokens: 600_000_000,
  }),
});

export const PLAN_TIERS = Object.freeze(["ultra", "ultra5x", "pro"]);
export const DEFAULT_PLAN_TIER = "ultra";

export const PLAN_TIER_USD_PRESETS = Object.freeze({
  // Ultra (20x): empirically calibrated from 20x ground-truth spans
  // (Claude Opus 5.5 @$5/$25/$0.50: $18.63 -> -38% 5h / -19% wk => ~$50/$100; Gemini $21.77 -> -4% 5h / -2% wk => ~$600/$2000)
  ultra: Object.freeze({
    gemini: Object.freeze({ fiveHourBudgetUsd: 600, weeklyBudgetUsd: 2000 }),
    claudeGpt: Object.freeze({ fiveHourBudgetUsd: 50, weeklyBudgetUsd: 100 }),
  }),
  // Ultra (5x): empirically calibrated across 8 ground-truth spans (incl. -35% 5h / -39% full 5h cycle & -26% full 7d cycle)
  // with $1/$6/$0.10 tiered-high & $5/$25/$0.50 Opus pricing
  // (Gemini: $50.69 -> -39% 5h & $45.55 -> -35% 5h => $130 5h; $167.44 -> -26% wk => $640 wk)
  ultra5x: Object.freeze({
    gemini: Object.freeze({ fiveHourBudgetUsd: 130, weeklyBudgetUsd: 640 }),
    claudeGpt: Object.freeze({ fiveHourBudgetUsd: 17, weeklyBudgetUsd: 35 }),
  }),
  pro: Object.freeze({
    gemini: Object.freeze({ fiveHourBudgetUsd: 40, weeklyBudgetUsd: 160 }),
    claudeGpt: Object.freeze({ fiveHourBudgetUsd: 4, weeklyBudgetUsd: 8 }),
  }),
});

export const DEFAULT_POOL_USD_BUDGETS = PLAN_TIER_USD_PRESETS.ultra;

export const LEGACY_DEFAULT_USD_BUDGETS = new Set([12, 25, 35, 52, 105, 150, 155, 180, 196, 200, 204, 260, 300, 680, 780, 800]);

export function normalizePlanTier(rawTier) {
  if (typeof rawTier !== "string") return DEFAULT_PLAN_TIER;
  const clean = rawTier.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (clean === "ultra5x" || clean === "5x" || clean === "pro5x") return "ultra5x";
  if (clean === "ultra20x" || clean === "20x" || clean === "ultra") return "ultra";
  if (clean === "pro") return "pro";
  return PLAN_TIERS.includes(clean) ? clean : DEFAULT_PLAN_TIER;
}

function getTierPoolBudgets(planTier, poolId) {
  const tier = normalizePlanTier(planTier);
  const preset = PLAN_TIER_USD_PRESETS[tier] || PLAN_TIER_USD_PRESETS.ultra;
  return preset[poolId] || preset.gemini;
}

function round1(num) {
  return Number(num.toFixed(1));
}

function clamp(num, min, max) {
  return Math.min(max, Math.max(min, num));
}

function getTurnCostUsd(turn, pricingTable) {
  if (Number.isFinite(turn?.costUsd) && turn.costUsd >= 0) {
    return turn.costUsd;
  }
  return estimateTurnCostUsd(turn, pricingTable);
}

function measureRollingWindow(poolTurns, windowMs, nowMs, pricingTable) {
  const windowStart = nowMs - windowMs;
  let usedTokens = 0;
  let usedCostUsd = 0;
  let turns = 0;
  let oldestTurnMs = 0;

  for (const t of poolTurns) {
    if (t.createdAtMs > windowStart && t.createdAtMs <= nowMs) {
      usedTokens += Math.max(0, Number(t.totalTokens) || 0);
      usedCostUsd += getTurnCostUsd(t, pricingTable);
      turns += 1;
      if (oldestTurnMs === 0 || t.createdAtMs < oldestTurnMs) {
        oldestTurnMs = t.createdAtMs;
      }
    }
  }

  return {
    usedTokens,
    usedCostUsd,
    turns,
    oldestTurnMs,
  };
}

/**
 * Format a remaining millisecond duration as "6d 18h", "4h 42m", or "15m".
 */
export function formatResetIn(diffMs) {
  if (!Number.isFinite(diffMs) || diffMs <= 0) return "0m";
  const dayMs = 86400_000;
  const hourMs = 3600_000;
  const minMs = 60_000;

  if (diffMs >= dayMs) {
    const days = Math.floor(diffMs / dayMs);
    const hours = Math.floor((diffMs % dayMs) / hourMs);
    return `${days}d ${hours}h`;
  }
  if (diffMs >= hourMs) {
    const hours = Math.floor(diffMs / hourMs);
    const mins = Math.floor((diffMs % hourMs) / minMs);
    return `${hours}h ${mins}m`;
  }
  const mins = Math.max(1, Math.ceil(diffMs / minMs));
  return `${mins}m`;
}

/**
 * Parse official View Usage duration strings ("3h 6m", "5d 12h", "2h45m", "45m",
 * "Resets in 5d 20h", "5天12小时", "3:06") or plain decimal hours into milliseconds.
 */
export function parseResetDurationInput(val) {
  if (typeof val === "number") {
    return Number.isFinite(val) && val > 0 ? Math.round(val * 3600_000) : null;
  }
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const hours = Number(trimmed);
    return Number.isFinite(hours) && hours > 0 ? Math.round(hours * 3600_000) : null;
  }

  const colonMatch = trimmed.match(/^(\d+):(\d{1,2})$/);
  if (colonMatch) {
    const h = Number(colonMatch[1]);
    const m = Number(colonMatch[2]);
    const ms = h * 3600_000 + m * 60_000;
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
    if (unit === "d" || unit === "day" || unit === "days" || unit === "天" || unit === "日") {
      totalMs += num * 86400_000;
    } else if (
      unit === "h" ||
      unit === "hr" ||
      unit === "hrs" ||
      unit === "hour" ||
      unit === "hours" ||
      unit === "小时" ||
      unit === "时"
    ) {
      totalMs += num * 3600_000;
    } else if (
      unit === "s" ||
      unit === "sec" ||
      unit === "secs" ||
      unit === "second" ||
      unit === "seconds" ||
      unit === "秒"
    ) {
      totalMs += num * 1000;
    } else {
      totalMs += num * 60_000;
    }
  }
  return matched && totalMs > 0 ? Math.round(totalMs) : null;
}

function parseDurationTextMs(text) {
  return parseResetDurationInput(text);
}

function resolveResetAtIso(input, nowMs, defaultWindowMs) {
  if (input?.resetAt) {
    let ms = typeof input.resetAt === "number" ? input.resetAt : Date.parse(input.resetAt);
    if (Number.isFinite(ms) && ms > 0) {
      if (ms <= nowMs && Number.isFinite(defaultWindowMs) && defaultWindowMs > 0) {
        const steps = Math.floor((nowMs - ms) / defaultWindowMs) + 1;
        ms += steps * defaultWindowMs;
      }
      if (ms > nowMs) {
        return new Date(ms).toISOString();
      }
    }
  }
  if (typeof input?.resetInText === "string" && input.resetInText.trim()) {
    const parsedMs = parseResetDurationInput(input.resetInText);
    if (parsedMs !== null && parsedMs > 0) {
      return new Date(nowMs + parsedMs).toISOString();
    }
  }
  if (input?.resetIn !== undefined && input?.resetIn !== null && input?.resetIn !== "") {
    const parsedMs = parseResetDurationInput(input.resetIn);
    if (parsedMs !== null && parsedMs > 0) {
      return new Date(nowMs + parsedMs).toISOString();
    }
  }
  if (Number.isFinite(Number(input?.resetInMinutes)) && input.resetInMinutes !== "" && input.resetInMinutes !== null) {
    return new Date(nowMs + Math.max(1, Number(input.resetInMinutes)) * 60_000).toISOString();
  }
  if (input?.resetInHours !== undefined && input?.resetInHours !== null && input?.resetInHours !== "") {
    if (typeof input.resetInHours === "string" && !/^\d+(?:\.\d+)?$/.test(input.resetInHours.trim())) {
      const parsedMs = parseResetDurationInput(input.resetInHours);
      if (parsedMs !== null && parsedMs > 0) {
        return new Date(nowMs + parsedMs).toISOString();
      }
    }
    if (Number.isFinite(Number(input.resetInHours))) {
      return new Date(nowMs + Math.max(0.02, Number(input.resetInHours)) * 3600_000).toISOString();
    }
  }
  if (Number.isFinite(Number(input?.resetInDays)) && input.resetInDays !== "" && input.resetInDays !== null) {
    return new Date(nowMs + Math.max(0.01, Number(input?.resetInDays)) * 86400_000).toISOString();
  }
  return new Date(nowMs + defaultWindowMs).toISOString();
}

function createDefaultPoolConfig(poolId, planTier = DEFAULT_PLAN_TIER) {
  const defaults = DEFAULT_POOL_BUDGETS[poolId] || DEFAULT_POOL_BUDGETS.gemini;
  const usdDefaults = getTierPoolBudgets(planTier, poolId);
  return {
    mode: "usage",
    fiveHour: {
      budgetTokens: defaults.fiveHourBudgetTokens,
      budgetUsd: usdDefaults.fiveHourBudgetUsd,
      customBudgetUsd: false,
      deductBy: "usd",
      anchorAt: null,
      remainingPct: null,
      resetAt: null,
    },
    weekly: {
      budgetTokens: defaults.weeklyBudgetTokens,
      budgetUsd: usdDefaults.weeklyBudgetUsd,
      customBudgetUsd: false,
      deductBy: "usd",
      anchorAt: null,
      remainingPct: null,
      resetAt: null,
    },
  };
}

function normalizePoolConfig(poolId, rawPool, planTier = DEFAULT_PLAN_TIER) {
  const base = createDefaultPoolConfig(poolId, planTier);
  if (!rawPool || typeof rawPool !== "object") return base;

  const hasAnchorOrPct =
    Boolean(rawPool.fiveHour?.anchorAt) ||
    Boolean(rawPool.weekly?.anchorAt) ||
    (rawPool.fiveHour?.remainingPct !== null && rawPool.fiveHour?.remainingPct !== undefined) ||
    (rawPool.weekly?.remainingPct !== null && rawPool.weekly?.remainingPct !== undefined);

  let mode = "usage";
  if (rawPool.mode === "calibrated") {
    mode = "calibrated";
  } else if (rawPool.mode === "budget") {
    mode = hasAnchorOrPct || rawPool.explicitBudget === true ? "budget" : "usage";
  } else if (rawPool.mode === "usage") {
    mode = "usage";
  }

  const normalizeWin = (winRaw, defWin) => {
    const budget = Number(winRaw?.budgetTokens);
    const budgetUsdRaw = Number(winRaw?.budgetUsd);
    const hasBudgetUsd = Number.isFinite(budgetUsdRaw) && budgetUsdRaw > 0;
    const isCustomUsd =
      hasBudgetUsd &&
      (winRaw?.customBudgetUsd === true ||
        (winRaw?.customBudgetUsd !== false &&
          budgetUsdRaw !== defWin.budgetUsd &&
          !LEGACY_DEFAULT_USD_BUDGETS.has(budgetUsdRaw)));
    const hasCustomTokenBudget =
      Number.isFinite(budget) && budget > 0 && Math.round(budget) !== defWin.budgetTokens;
    const rem = winRaw?.remainingPct;
    const deductBy =
      winRaw?.deductBy === "tokens" ||
      (winRaw?.deductBy !== "usd" && !hasBudgetUsd && (hasCustomTokenBudget || rem != null))
        ? "tokens"
        : "usd";

    return {
      budgetTokens: Number.isFinite(budget) && budget > 0 ? Math.round(budget) : defWin.budgetTokens,
      budgetUsd: isCustomUsd ? Number(budgetUsdRaw) : defWin.budgetUsd,
      customBudgetUsd: Boolean(isCustomUsd),
      deductBy,
      anchorAt: typeof winRaw?.anchorAt === "string" && winRaw.anchorAt ? winRaw.anchorAt : null,
      remainingPct:
        rem !== null && rem !== undefined && Number.isFinite(Number(rem))
          ? round1(clamp(Number(rem), 0, 100))
          : null,
      resetAt: typeof winRaw?.resetAt === "string" && winRaw.resetAt ? winRaw.resetAt : null,
    };
  };

  const out = {
    mode,
    fiveHour: normalizeWin(rawPool.fiveHour, base.fiveHour),
    weekly: normalizeWin(rawPool.weekly, base.weekly),
  };
  if (mode === "budget" && rawPool.explicitBudget === true) {
    out.explicitBudget = true;
  }
  return out;
}

/**
 * Load persistent quota_config.json (or defaults if not yet created).
 */
export function loadQuotaConfig(configDir = DEFAULT_CONFIG_DIR) {
  ensureMigratedConfigDir(configDir);
  const configPath = path.join(configDir, "quota_config.json");
  let raw = null;
  if (fs.existsSync(configPath)) {
    try {
      raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
    } catch {
      raw = null;
    }
  }

  const planTier = normalizePlanTier(raw?.planTier);
  return {
    version: 1,
    planTier,
    updatedAt: typeof raw?.updatedAt === "string" ? raw.updatedAt : null,
    pools: {
      gemini: normalizePoolConfig("gemini", raw?.pools?.gemini, planTier),
      claudeGpt: normalizePoolConfig("claudeGpt", raw?.pools?.claudeGpt, planTier),
    },
  };
}

function normalizeSnapshotWindow(winRaw, defaultBudget, defaultBudgetUsd, nowMs, defaultWindowMs, windowLabel) {
  if (!winRaw || typeof winRaw !== "object") return null;
  const rawRem = Number(winRaw.remainingPct);
  const rawUsed = Number(winRaw.usedPct);
  const budgetTokens =
    Number.isFinite(Number(winRaw.budgetTokens)) && Number(winRaw.budgetTokens) > 0
      ? Math.round(Number(winRaw.budgetTokens))
      : defaultBudget;
  const budgetUsd =
    Number.isFinite(Number(winRaw.budgetUsd)) && Number(winRaw.budgetUsd) > 0
      ? Number(winRaw.budgetUsd)
      : defaultBudgetUsd;

  let remainingPct;
  if (Number.isFinite(rawRem)) {
    remainingPct = round1(clamp(rawRem, 0, 100));
  } else if (Number.isFinite(rawUsed)) {
    remainingPct = round1(clamp(100 - rawUsed, 0, 100));
  } else {
    return null;
  }

  const usedPct = round1(100 - remainingPct);
  const hasExplicitUsedTokens =
    Number.isFinite(Number(winRaw.usedTokens)) && Number(winRaw.usedTokens) >= 0;
  const usedTokens = hasExplicitUsedTokens
    ? Math.round(Number(winRaw.usedTokens))
    : Math.round((usedPct / 100) * budgetTokens);

  const hasExplicitCost =
    Number.isFinite(Number(winRaw.usedCostUsd)) && Number(winRaw.usedCostUsd) >= 0;
  const hasExplicitTurns =
    Number.isFinite(Number(winRaw.turns)) && Number(winRaw.turns) >= 0;

  const resetMs = winRaw.resetAt ? Date.parse(winRaw.resetAt) : NaN;
  const hasValidResetAt = Number.isFinite(resetMs) && resetMs > 0;
  const parsedTextMs =
    !hasValidResetAt && typeof winRaw.resetInText === "string"
      ? parseResetDurationInput(winRaw.resetInText)
      : null;
  const effectiveResetMs = hasValidResetAt
    ? resetMs
    : parsedTextMs !== null && parsedTextMs > 0
      ? nowMs + parsedTextMs
      : nowMs + defaultWindowMs;
  const resetAt = new Date(effectiveResetMs).toISOString();
  const resetInText = hasValidResetAt
    ? formatResetIn(resetMs - nowMs)
    : typeof winRaw.resetInText === "string" && winRaw.resetInText.trim()
      ? winRaw.resetInText.trim()
      : formatResetIn(defaultWindowMs);

  return {
    remainingPct,
    usedPct,
    usedTokens,
    usedCostUsd: hasExplicitCost ? Number(winRaw.usedCostUsd) : null,
    turns: hasExplicitTurns ? Math.round(Number(winRaw.turns)) : null,
    budgetTokens,
    budgetUsd,
    windowLabel,
    resetAt,
    resetInText,
    _hasExplicitUsedTokens: hasExplicitUsedTokens,
  };
}

/**
 * Load optional external quota_snapshot.json if present and valid.
 */
export function loadQuotaSnapshot(configDir = DEFAULT_CONFIG_DIR, nowMs = Date.now()) {
  ensureMigratedConfigDir(configDir);
  const snapshotPath = path.join(configDir, "quota_snapshot.json");
  if (!fs.existsSync(snapshotPath)) return null;

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(snapshotPath, "utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;

  const mapById = new Map();
  if (Array.isArray(raw.pools)) {
    for (const p of raw.pools) {
      if (p?.id) mapById.set(p.id, p);
    }
  } else if (raw.pools && typeof raw.pools === "object") {
    for (const [id, p] of Object.entries(raw.pools)) {
      mapById.set(id, p);
    }
  } else {
    if (raw.gemini) mapById.set("gemini", raw.gemini);
    if (raw.claudeGpt) mapById.set("claudeGpt", raw.claudeGpt);
  }

  const result = new Map();
  for (const poolDef of listPools()) {
    const entry = mapById.get(poolDef.id);
    if (!entry) continue;
    const defaults = DEFAULT_POOL_BUDGETS[poolDef.id];
    const usdDefaults = DEFAULT_POOL_USD_BUDGETS[poolDef.id];
    const fiveHour = normalizeSnapshotWindow(
      entry.fiveHour,
      defaults.fiveHourBudgetTokens,
      usdDefaults.fiveHourBudgetUsd,
      nowMs,
      FIVE_HOUR_MS,
      "5h"
    );
    const weekly = normalizeSnapshotWindow(
      entry.weekly,
      defaults.weeklyBudgetTokens,
      usdDefaults.weeklyBudgetUsd,
      nowMs,
      WEEKLY_MS,
      "7d"
    );
    if (fiveHour || weekly) {
      result.set(poolDef.id, { fiveHour, weekly });
    }
  }

  return result.size > 0 ? result : null;
}

function evaluateUsageWindow(
  poolTurns,
  winConfig,
  windowMs,
  windowLabel,
  nowMs,
  pricingTable,
  options = {}
) {
  const rolling = measureRollingWindow(poolTurns, windowMs, nowMs, pricingTable);
  const planTier = normalizePlanTier(options.planTier);
  const tierBudgetUsd =
    Number(options.tierBudgetUsd) > 0 ? Number(options.tierBudgetUsd) : winConfig.budgetUsd;
  const rawUsedPct = tierBudgetUsd > 0 ? (rolling.usedCostUsd / tierBudgetUsd) * 100 : 0;
  const estimatedRemainingPct = round1(clamp(100 - rawUsedPct, 0, 100));
  const estimatedUsedPct = round1(100 - estimatedRemainingPct);

  return {
    remainingPct: null,
    usedPct: null,
    estimatedRemainingPct,
    estimatedUsedPct,
    estimatedBudgetUsd: tierBudgetUsd,
    planTier,
    usedTokens: rolling.usedTokens,
    usedCostUsd: rolling.usedCostUsd,
    turns: rolling.turns,
    budgetTokens: winConfig.budgetTokens,
    budgetUsd: winConfig.budgetUsd,
    windowLabel,
    resetAt: null,
    resetInText: null,
  };
}

function evaluateRollingBudgetWindow(poolTurns, winConfig, windowMs, windowLabel, nowMs, pricingTable) {
  const budgetTokens = winConfig.budgetTokens;
  const rolling = measureRollingWindow(poolTurns, windowMs, nowMs, pricingTable);
  const usedPctRaw = budgetTokens > 0 ? clamp((rolling.usedTokens / budgetTokens) * 100, 0, 100) : 100;
  const remainingPct = round1(clamp(100 - usedPctRaw, 0, 100));
  const usedPct = round1(100 - remainingPct);
  const resetMs = rolling.oldestTurnMs > 0 ? rolling.oldestTurnMs + windowMs : nowMs + windowMs;

  return {
    remainingPct,
    usedPct,
    usedTokens: rolling.usedTokens,
    usedCostUsd: rolling.usedCostUsd,
    turns: rolling.turns,
    budgetTokens,
    budgetUsd: winConfig.budgetUsd,
    windowLabel,
    resetAt: new Date(resetMs).toISOString(),
    resetInText: formatResetIn(resetMs - nowMs),
  };
}

/**
 * Advance an expired 5h quota window by anchoring each new 5h cycle to the
 * earliest pool turn timestamp >= the previous cycle's expiration.
 * If no turn has occurred since expiration, the pool stays at 100% waiting for the first turn.
 */
export function rollForwardFiveHourWindow(
  poolTurns,
  expiredResetMs,
  nowMs,
  windowMs = FIVE_HOUR_MS
) {
  const postResetTimes = [];
  if (Array.isArray(poolTurns)) {
    for (const t of poolTurns) {
      const ts = Number(t?.createdAtMs);
      if (Number.isFinite(ts) && ts >= expiredResetMs && ts <= nowMs) {
        postResetTimes.push(ts);
      }
    }
  }
  postResetTimes.sort((a, b) => a - b);

  let cursorMs = expiredResetMs;
  for (let i = 0; i < postResetTimes.length; i++) {
    const tFirst = postResetTimes[i];
    if (tFirst < cursorMs) continue;
    const candidateEndMs = tFirst + windowMs;
    if (candidateEndMs > nowMs) {
      return {
        waitingForFirstTurn: false,
        windowStartMs: tFirst,
        resetMs: candidateEndMs,
      };
    }
    cursorMs = candidateEndMs;
  }

  return {
    waitingForFirstTurn: true,
    windowStartMs: cursorMs,
    resetMs: nowMs + windowMs,
  };
}

function evaluateCalibratedWindow(
  poolTurns,
  winConfig,
  windowMs,
  windowLabel,
  nowMs,
  pricingTable,
  usageOptions = {}
) {
  const budgetTokens = winConfig.budgetTokens;
  const effectiveBudgetUsd =
    winConfig.customBudgetUsd && Number(winConfig.budgetUsd) > 0
      ? Number(winConfig.budgetUsd)
      : Number(usageOptions.tierBudgetUsd) > 0
        ? Number(usageOptions.tierBudgetUsd)
        : Number(winConfig.budgetUsd);
  if (
    winConfig.remainingPct === null ||
    !winConfig.anchorAt ||
    !winConfig.resetAt
  ) {
    return evaluateUsageWindow(
      poolTurns,
      winConfig,
      windowMs,
      windowLabel,
      nowMs,
      pricingTable,
      usageOptions
    );
  }

  const rawAnchorMs = Date.parse(winConfig.anchorAt);
  const rawResetMs = Date.parse(winConfig.resetAt);
  if (!Number.isFinite(rawAnchorMs) || !Number.isFinite(rawResetMs)) {
    return evaluateUsageWindow(
      poolTurns,
      winConfig,
      windowMs,
      windowLabel,
      nowMs,
      pricingTable,
      usageOptions
    );
  }

  let effectiveAnchorMs = rawAnchorMs;
  let effectiveBaseRemaining = clamp(winConfig.remainingPct, 0, 100);
  let effectiveResetMs = rawResetMs;
  let rolledOverFiveHour = false;
  let rolledOverWeekly = false;
  let waitingForFirstTurn = false;

  // Auto-reset whenever the calibrated resetAt boundary has passed.
  if (nowMs >= effectiveResetMs) {
    if (windowMs === FIVE_HOUR_MS) {
      const rolled = rollForwardFiveHourWindow(poolTurns, effectiveResetMs, nowMs, windowMs);
      rolledOverFiveHour = true;
      waitingForFirstTurn = rolled.waitingForFirstTurn;
      effectiveAnchorMs = rolled.windowStartMs;
      effectiveBaseRemaining = 100;
      effectiveResetMs = rolled.resetMs;
    } else {
      let cycleStartMs = effectiveResetMs;
      let nextResetMs = effectiveResetMs + windowMs;
      while (nextResetMs <= nowMs) {
        cycleStartMs = nextResetMs;
        nextResetMs += windowMs;
      }
      rolledOverWeekly = true;
      effectiveAnchorMs = cycleStartMs;
      effectiveBaseRemaining = 100;
      effectiveResetMs = nextResetMs;
    }
  }

  let incrementalTokens = 0;
  let incrementalCostUsd = 0;
  let turnsSinceAnchor = 0;
  if (!waitingForFirstTurn) {
    const inclusiveStart = rolledOverFiveHour || rolledOverWeekly;
    for (const t of poolTurns) {
      const inSpan = inclusiveStart
        ? t.createdAtMs >= effectiveAnchorMs && t.createdAtMs <= nowMs
        : t.createdAtMs > effectiveAnchorMs && t.createdAtMs <= nowMs;
      if (inSpan) {
        turnsSinceAnchor += 1;
        incrementalTokens += Math.max(0, Number(t.totalTokens) || 0);
        incrementalCostUsd += getTurnCostUsd(t, pricingTable);
      }
    }
  }

  const useTokens = winConfig.deductBy === "tokens";
  const incrementalPct = useTokens
    ? (budgetTokens > 0 ? (incrementalTokens / budgetTokens) * 100 : 0)
    : (effectiveBudgetUsd > 0 ? (incrementalCostUsd / effectiveBudgetUsd) * 100 : 0);
  const remainingPct = waitingForFirstTurn
    ? 100
    : round1(clamp(effectiveBaseRemaining - incrementalPct, 0, 100));
  const usedPct = round1(100 - remainingPct);
  const rolling = measureRollingWindow(poolTurns, windowMs, nowMs, pricingTable);

  const anchorAgeMs = waitingForFirstTurn ? 0 : Math.max(0, nowMs - effectiveAnchorMs);
  const hoursSinceAnchor = Number((anchorAgeMs / 3600_000).toFixed(2));
  const costSinceAnchorUsd = Number(incrementalCostUsd.toFixed(4));
  const needsSync = waitingForFirstTurn
    ? false
    : anchorAgeMs >= DRIFT_SYNC_MAX_AGE_MS || incrementalCostUsd >= DRIFT_SYNC_MAX_COST_USD;
  const syncHintReason = !needsSync
    ? null
    : incrementalCostUsd >= DRIFT_SYNC_MAX_COST_USD
      ? "spend"
      : "age";

  return {
    remainingPct,
    usedPct,
    usedTokens: rolling.usedTokens,
    usedCostUsd: rolling.usedCostUsd,
    turns: rolling.turns,
    turnsSinceAnchor,
    costSinceAnchorUsd,
    hoursSinceAnchor,
    needsSync,
    syncHintReason,
    anchoredAtRemainingPct: effectiveBaseRemaining,
    budgetTokens,
    budgetUsd: effectiveBudgetUsd,
    calibratedAt: new Date(effectiveAnchorMs).toISOString(),
    stale: waitingForFirstTurn ? false : anchorAgeMs > STALE_CALIBRATION_MS,
    waitingForFirstTurn,
    windowLabel,
    resetAt: new Date(effectiveResetMs).toISOString(),
    resetInText: waitingForFirstTurn ? "5h 0m" : formatResetIn(effectiveResetMs - nowMs),
  };
}

function finalizeSnapshotWindow(
  snapWin,
  poolTurns,
  winConfig,
  windowMs,
  windowLabel,
  nowMs,
  pricingTable,
  usageOptions = {}
) {
  if (!snapWin) {
    return evaluateUsageWindow(
      poolTurns,
      winConfig,
      windowMs,
      windowLabel,
      nowMs,
      pricingTable,
      usageOptions
    );
  }
  const rolling = measureRollingWindow(poolTurns, windowMs, nowMs, pricingTable);
  const { _hasExplicitUsedTokens, ...rest } = snapWin;
  return {
    ...rest,
    usedTokens: _hasExplicitUsedTokens ? rest.usedTokens : rolling.usedTokens,
    usedCostUsd: rest.usedCostUsd !== null ? rest.usedCostUsd : rolling.usedCostUsd,
    turns: rest.turns !== null ? rest.turns : rolling.turns,
    windowLabel,
  };
}

function computePoolBurnForecast(poolTurns, fiveHour, weekly, tierBudgets, nowMs, pricingTable) {
  // After an account switch / fresh 100% calibration with 0 turns since anchor, ignore pre-anchor turns from the previous account.
  const freshFullAnchorMs =
    fiveHour?.calibratedAt &&
    fiveHour?.anchoredAtRemainingPct === 100 &&
    fiveHour?.turnsSinceAnchor === 0
      ? Date.parse(fiveHour.calibratedAt)
      : NaN;
  const anchorCutoffMs = Number.isFinite(freshFullAnchorMs) ? freshFullAnchorMs : 0;
  const oneHourStart = Math.max(nowMs - 3600_000, anchorCutoffMs);
  const fiveHourStart = Math.max(nowMs - FIVE_HOUR_MS, anchorCutoffMs);
  let cost1h = 0;
  let cost5h = 0;
  let oldest5hMs = 0;

  for (const t of poolTurns) {
    if (t.createdAtMs > fiveHourStart && t.createdAtMs <= nowMs) {
      const c = getTurnCostUsd(t, pricingTable);
      cost5h += c;
      if (oldest5hMs === 0 || t.createdAtMs < oldest5hMs) {
        oldest5hMs = t.createdAtMs;
      }
      if (t.createdAtMs > oneHourStart) {
        cost1h += c;
      }
    }
  }

  const rawRate = cost1h > 0 ? cost1h : cost5h > 0 ? cost5h / 5 : 0;
  const burnRateUsdPerHour = Number(rawRate.toFixed(2));

  if (burnRateUsdPerHour <= 0.05) {
    return {
      burnRateUsdPerHour,
      estExhaustHours: null,
      willExhaustBeforeReset: false,
    };
  }

  const b5Usd = Number(
    fiveHour?.budgetUsd || fiveHour?.estimatedBudgetUsd || tierBudgets?.fiveHourBudgetUsd || 0
  );
  const rem5Pct =
    fiveHour?.remainingPct !== null && fiveHour?.remainingPct !== undefined
      ? fiveHour.remainingPct
      : fiveHour?.estimatedRemainingPct ?? 100;
  const rem5Usd = Math.max(0, b5Usd * (clamp(rem5Pct, 0, 100) / 100));

  const b7Usd = Number(
    weekly?.budgetUsd || weekly?.estimatedBudgetUsd || tierBudgets?.weeklyBudgetUsd || 0
  );
  const rem7Pct =
    weekly?.remainingPct !== null && weekly?.remainingPct !== undefined
      ? weekly.remainingPct
      : weekly?.estimatedRemainingPct ?? 100;
  const rem7Usd = Math.max(0, b7Usd * (clamp(rem7Pct, 0, 100) / 100));

  const est5hHours = rem5Usd / burnRateUsdPerHour;
  const est7dHours = rem7Usd / burnRateUsdPerHour;
  const estExhaustHours = Number(Math.max(0, Math.min(est5hHours, est7dHours)).toFixed(1));

  const reset5Ms = fiveHour?.resetAt ? Date.parse(fiveHour.resetAt) : NaN;
  const hoursTo5hReset =
    Number.isFinite(reset5Ms) && reset5Ms > nowMs
      ? (reset5Ms - nowMs) / 3600_000
      : oldest5hMs > 0
        ? Math.max(0, (oldest5hMs + FIVE_HOUR_MS - nowMs) / 3600_000)
        : 5;

  const reset7Ms = weekly?.resetAt ? Date.parse(weekly.resetAt) : NaN;
  const hoursTo7dReset =
    Number.isFinite(reset7Ms) && reset7Ms > nowMs ? (reset7Ms - nowMs) / 3600_000 : 168;

  const willExhaust5h = est5hHours < hoursTo5hReset;
  const willExhaust7d =
    est7dHours < hoursTo7dReset && (est7dHours <= 8 || clamp(rem7Pct, 0, 100) <= 15);

  return {
    burnRateUsdPerHour,
    estExhaustHours,
    willExhaustBeforeReset: Boolean(willExhaust5h || willExhaust7d),
  };
}

function attachBurnForecast(poolObj, poolTurns, tierBudgets, nowMs, pricingTable) {
  const forecast = computePoolBurnForecast(
    poolTurns,
    poolObj.fiveHour,
    poolObj.weekly,
    tierBudgets,
    nowMs,
    pricingTable
  );
  return {
    ...poolObj,
    ...forecast,
    fiveHour: poolObj.fiveHour ? { ...poolObj.fiveHour, ...forecast } : poolObj.fiveHour,
  };
}

function normalizeOcrDurationText(raw) {
  return String(raw || "")
    .replace(/[óòôöőơớờởỡợøб](?=\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|天|日|小时|分)\b)/gi, "6")
    .replace(/(?<=\d)[oO](?=\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|天|日|小时|分)\b)/g, "0")
    .replace(/(?<![a-zA-Z])[lI|](?=\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|天|日|小时|分)\b)/g, "1")
    .replace(/(?<![a-zA-Z])S(?=\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|天|日|小时|分)\b)/g, "5")
    .replace(/(?<![a-zA-Z])B(?=\s*(?:hours?|hrs?|h|minutes?|mins?|m|小时|分)\b)/g, "8")
    .trim();
}

/**
 * Parse multi-line pasted text from Antigravity "View Usage" (English & Chinese labels),
 * including 2-column macOS Live Text / OCR output (left column headers/resets followed by
 * right column percentages) and common OCR glitches (e.g. "limitResets", "ód 23h" -> "6d 23h").
 */
export function parseOfficialUsageText(rawText, nowMs = Date.now()) {
  const warnings = [];
  const rawMatchedLines = [];
  const pools = {};

  if (typeof rawText !== "string" || !rawText.trim()) {
    return {
      ok: false,
      pools,
      parsedCount: 0,
      warnings: ["Empty usage text"],
      rawMatchedLines,
    };
  }

  const lines = rawText.split(/\r?\n/);
  let currentPool = null;
  let currentWindow = null;
  const poolWindowOrders = { gemini: [], claude_gpt: [] };

  const ensureWindowObj = (poolKey, winKey) => {
    if (!pools[poolKey]) pools[poolKey] = {};
    if (!pools[poolKey][winKey]) {
      pools[poolKey][winKey] = {
        remainingPct: null,
        resetInText: null,
        resetAt: null,
      };
    }
    return pools[poolKey][winKey];
  };

  const recordWindowOrder = (poolKey, winKey) => {
    if (!poolKey || !winKey) return;
    const order = poolWindowOrders[poolKey];
    if (order && !order.includes(winKey)) {
      order.push(winKey);
    }
  };

  const pickPctTargetWindow = (poolKey, lineWindow) => {
    const order = poolWindowOrders[poolKey] || [];
    if (lineWindow) {
      const existing = pools[poolKey]?.[lineWindow];
      if (!existing || existing.remainingPct == null) return lineWindow;
    }
    const candidates = order.length > 0 ? order : ["weekly", "fiveHour"];
    for (const wk of candidates) {
      if (!pools[poolKey]?.[wk] || pools[poolKey][wk].remainingPct == null) {
        return wk;
      }
    }
    return lineWindow || currentWindow || candidates[candidates.length - 1];
  };

  const pickResetTargetWindow = (poolKey, lineWindow, durMs) => {
    if (lineWindow) return lineWindow;
    const order = poolWindowOrders[poolKey] || [];
    if (durMs > FIVE_HOUR_MS + 600_000) {
      recordWindowOrder(poolKey, "weekly");
      return "weekly";
    }
    if (
      (order.includes("fiveHour") || currentWindow === "fiveHour") &&
      (!pools[poolKey]?.fiveHour || pools[poolKey].fiveHour.resetAt == null)
    ) {
      return "fiveHour";
    }
    const candidates = order.length > 0 ? order : ["fiveHour", "weekly"];
    for (const wk of candidates) {
      if (!pools[poolKey]?.[wk] || pools[poolKey][wk].resetAt == null) {
        return wk;
      }
    }
    return currentWindow || "fiveHour";
  };

  for (const rawLine of lines) {
    const origLine = rawLine.trim();
    if (!origLine) continue;
    const line = origLine
      .replace(/(limit|quota|window|left|remaining|used)(resets?)/gi, "$1 $2")
      .replace(/(weekly|5\s*h|7\s*d)(limit|quota|window)/gi, "$1 $2");

    let lineMatched = false;

    // 1. Detect pool header
    let detectedPool = null;
    if (/claude\s*(?:and|&|\/|和|与)?\s*gpt/i.test(line) || /\bclaude\s+models?\b/i.test(line) || /claude.*模型/i.test(line)) {
      detectedPool = "claude_gpt";
    } else if (/gemini\s*models?/i.test(line) || /gemini\s*模型/i.test(line) || /^gemini$/i.test(line)) {
      detectedPool = "gemini";
    }

    if (detectedPool) {
      currentPool = detectedPool;
      currentWindow = null;
      lineMatched = true;
    }

    // 2. Detect window header (avoid false match on reset durations like "Resets in 2d 5h")
    let restAfterLabels = line;
    let lineWindow = null;
    const fiveHourHeaderRe =
      /\b5\s*h(?:ours?|rs?)?\s*(?:limit|quota|window|限额|限制|额度)|^\s*5\s*h(?:ours?|rs?)?\s*$|5\s*小时\s*(?:限额|限制|额度)?/i;
    const weeklyHeaderRe =
      /\bweekly\b(?:\s*(?:limit|quota|window))?|\b7\s*d(?:ays?)?\s*(?:limit|quota|window|限额|限制|额度)|^\s*7\s*d(?:ays?)?\s*$|每周(?:限额|限制|额度)?|周限额?|7\s*天(?:限额|限制|额度)?/i;

    if (fiveHourHeaderRe.test(line)) {
      currentWindow = "fiveHour";
      lineWindow = "fiveHour";
      if (currentPool) {
        recordWindowOrder(currentPool, "fiveHour");
        ensureWindowObj(currentPool, "fiveHour");
      }
      lineMatched = true;
      restAfterLabels = restAfterLabels.replace(
        /\b5\s*h(?:ours?|rs?)?\s*(?:limit|quota|window|限额|限制|额度)|^\s*5\s*h(?:ours?|rs?)?\s*$|5\s*小时\s*(?:限额|限制|额度)?/gi,
        " "
      );
    } else if (weeklyHeaderRe.test(line)) {
      currentWindow = "weekly";
      lineWindow = "weekly";
      if (currentPool) {
        recordWindowOrder(currentPool, "weekly");
        ensureWindowObj(currentPool, "weekly");
      }
      lineMatched = true;
      restAfterLabels = restAfterLabels.replace(
        /\bweekly\b(?:\s*(?:limit|quota|window))?|\b7\s*d(?:ays?)?\s*(?:limit|quota|window|限额|限制|额度)|^\s*7\s*d(?:ays?)?\s*$|每周(?:限额|限制|额度)?|周限额?|7\s*天(?:限额|限制|额度)?/gi,
        " "
      );
    }

    // 3. Detect one or more percentages (handles both row-order and 2-column OCR order)
    if (currentPool) {
      const pctPatterns = [
        { re: /(\d+(?:\.\d+)?)\s*%\s*(?:left|remaining|可用|剩余)/gi, invert: false },
        { re: /(?:剩余|可用)\s*(\d+(?:\.\d+)?)\s*%/gi, invert: false },
        { re: /(\d+(?:\.\d+)?)\s*%\s*(?:used|已用)/gi, invert: true },
        { re: /(?:已用)\s*(\d+(?:\.\d+)?)\s*%/gi, invert: true },
      ];
      let extractedAnyPct = false;
      for (const { re, invert } of pctPatterns) {
        let m;
        while ((m = re.exec(restAfterLabels)) !== null) {
          const rawNum = Number(m[1]);
          if (!Number.isFinite(rawNum)) continue;
          const remPct = invert ? 100 - rawNum : rawNum;
          const targetWin = pickPctTargetWindow(currentPool, extractedAnyPct ? null : lineWindow);
          if (remPct < 0 || remPct > 100) {
            warnings.push(`Clamped out-of-range percentage (${remPct}%) in ${currentPool}.${targetWin}`);
          }
          const winObj = ensureWindowObj(currentPool, targetWin);
          winObj.remainingPct = round1(clamp(remPct, 0, 100));
          extractedAnyPct = true;
          lineMatched = true;
        }
        restAfterLabels = restAfterLabels.replace(re, " ");
      }

      if (!extractedAnyPct && (currentWindow || poolWindowOrders[currentPool].length > 0)) {
        const barePct = restAfterLabels.match(/(\d+(?:\.\d+)?)\s*%/);
        if (barePct) {
          const targetWin = pickPctTargetWindow(currentPool, lineWindow);
          if (!pools[currentPool]?.[targetWin] || pools[currentPool][targetWin].remainingPct == null) {
            const remPct = Number(barePct[1]);
            if (Number.isFinite(remPct)) {
              const winObj = ensureWindowObj(currentPool, targetWin);
              winObj.remainingPct = round1(clamp(remPct, 0, 100));
              lineMatched = true;
            }
          }
          restAfterLabels = restAfterLabels.replace(barePct[0], " ");
        }
      }

      // 4. Detect reset duration (e.g. "Resets in 4d 23h", "Resets in ód 23h", "45m", "4天23小时后重置")
      const explicitResetMatch = restAfterLabels.match(
        /(?:resets?\s*(?:in|at)?|重置(?:于|倒计时)?|距离重置(?:还有)?)\s*[:：]?\s*(.+)$/i
      );
      const durationCandidate = explicitResetMatch
        ? explicitResetMatch[1]
        : /^\s*(?:[\dóòôöőơớờởỡợøбlI|SB]+(?:\.\d+)?\s*(?:days|day|d|hours|hour|hrs|hr|h|minutes|minute|mins|min|m|seconds|second|secs|sec|s|天|日|小时|时|分钟|分|秒)\s*)+/i.test(
              restAfterLabels
            )
          ? restAfterLabels
          : "";

      if (durationCandidate && !/^(?:resets?\s*in)?\s*$/i.test(durationCandidate)) {
        const cleanedDur = normalizeOcrDurationText(
          durationCandidate.replace(/(?:后重置|重置|left|remaining)/gi, " ")
        );
        const durMs = parseResetDurationInput(cleanedDur);
        if (durMs !== null && durMs > 0) {
          const targetWin = pickResetTargetWindow(currentPool, lineWindow, durMs);
          const winObj = ensureWindowObj(currentPool, targetWin);
          winObj.resetInText = formatResetIn(durMs);
          winObj.resetAt = new Date(nowMs + durMs).toISOString();
          lineMatched = true;
        }
      }
    }

    if (lineMatched) {
      rawMatchedLines.push(origLine);
    }
  }

  let parsedCount = 0;
  for (const poolKey of ["gemini", "claude_gpt"]) {
    const p = pools[poolKey];
    if (!p) continue;
    for (const winKey of ["fiveHour", "weekly"]) {
      if (p[winKey] && p[winKey].remainingPct !== null) {
        parsedCount += 1;
      } else if (p[winKey]) {
        delete p[winKey];
        warnings.push(`Missing percentage for ${poolKey}.${winKey}`);
      }
    }
    if (Object.keys(p).length === 0) {
      delete pools[poolKey];
    }
  }

  if (parsedCount === 0) {
    warnings.push("No quota windows parsed from pasted text");
  }

  return {
    ok: parsedCount > 0,
    pools,
    parsedCount,
    warnings,
    rawMatchedLines,
  };
}

/**
 * Cycle-cut OLS linear regression on remaining percentage samples [{ tMs, pct }].
 */
export function computeRunwayRegression(samples = [], options = {}) {
  const minSamples = Number.isFinite(Number(options.minSamples)) ? Number(options.minSamples) : 3;
  const minSpanMs = Number.isFinite(Number(options.minSpanMs)) ? Number(options.minSpanMs) : 1800_000;
  const minRSquared = Number.isFinite(Number(options.minRSquared)) ? Number(options.minRSquared) : 0.4;
  const minBurnRate = Number.isFinite(Number(options.minBurnRatePpPerHour))
    ? Number(options.minBurnRatePpPerHour)
    : 0.05;
  const cycleCutJumpPp = Number.isFinite(Number(options.cycleCutJumpPp))
    ? Number(options.cycleCutJumpPp)
    : 15;

  const rawValid = [];
  if (Array.isArray(samples)) {
    for (const s of samples) {
      const tMs = Number(s?.tMs ?? s?.createdAtMs);
      const pct = Number(s?.pct ?? s?.remainingPct);
      if (Number.isFinite(tMs) && Number.isFinite(pct)) {
        rawValid.push({ tMs, pct: clamp(pct, 0, 100) });
      }
    }
  }
  rawValid.sort((a, b) => a.tMs - b.tMs);

  // Cycle-cut at the most recent large upward reset jump
  let cutStart = 0;
  for (let i = 1; i < rawValid.length; i++) {
    if (rawValid[i].pct - rawValid[i - 1].pct >= cycleCutJumpPp) {
      cutStart = i;
    }
  }
  const active = cutStart > 0 ? rawValid.slice(cutStart) : rawValid;
  const sampleCount = active.length;

  if (sampleCount < minSamples) {
    return {
      reliable: false,
      label: "Stable",
      burnRatePpPerHour: 0,
      etaHours: null,
      etaAt: null,
      rSquared: 0,
      sampleCount,
    };
  }

  const tFirst = active[0].tMs;
  const tLast = active[sampleCount - 1].tMs;
  const pctLast = active[sampleCount - 1].pct;
  if (tLast - tFirst < minSpanMs) {
    return {
      reliable: false,
      label: "Stable",
      burnRatePpPerHour: 0,
      etaHours: null,
      etaAt: null,
      rSquared: 0,
      sampleCount,
    };
  }

  let sumX = 0;
  let sumY = 0;
  const xs = new Float64Array(sampleCount);
  const ys = new Float64Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    const x = (active[i].tMs - tFirst) / 3600_000;
    const y = active[i].pct;
    xs[i] = x;
    ys[i] = y;
    sumX += x;
    sumY += y;
  }

  const meanX = sumX / sampleCount;
  const meanY = sumY / sampleCount;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < sampleCount; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }

  if (sxx <= 0 || syy <= 0) {
    return {
      reliable: false,
      label: "Stable",
      burnRatePpPerHour: 0,
      etaHours: null,
      etaAt: null,
      rSquared: 0,
      sampleCount,
    };
  }

  const slopePerHour = sxy / sxx;
  const burnRateRaw = -slopePerHour;
  const rSquaredRaw = clamp((sxy * sxy) / (sxx * syy), 0, 1);
  const rSquared = Number(rSquaredRaw.toFixed(4));

  if (rSquaredRaw < minRSquared || burnRateRaw <= minBurnRate) {
    return {
      reliable: false,
      label: "Stable",
      burnRatePpPerHour: 0,
      etaHours: null,
      etaAt: null,
      rSquared,
      sampleCount,
    };
  }

  const etaHoursRaw = Math.max(0, pctLast) / burnRateRaw;
  const burnRatePpPerHour = Number(burnRateRaw.toFixed(2));
  const etaHours = Number(etaHoursRaw.toFixed(2));
  const etaAt = new Date(tLast + etaHoursRaw * 3600_000).toISOString();

  return {
    reliable: true,
    label: "burning",
    burnRatePpPerHour,
    etaHours,
    etaAt,
    rSquared,
    sampleCount,
  };
}

/**
 * Suppress minor +/- deadbandPct UI jitter while preserving exact 0% and 100% boundaries.
 */
export function applyDisplayHysteresis(nextPct, prevPct, deadband = 1) {
  if (
    prevPct !== null &&
    prevPct !== undefined &&
    Number.isFinite(Number(prevPct)) &&
    Number.isFinite(Number(nextPct)) &&
    Math.abs(nextPct - Number(prevPct)) <= deadband &&
    nextPct > 0 &&
    nextPct < 100
  ) {
    return Number(prevPct);
  }
  return nextPct;
}

/**
 * Evaluate pool usage alert with hysteresis (re-arm below threshold - hysteresisPct) and cooldown.
 */
export function evaluatePoolAlert(pool, prevState = {}, options = {}) {
  const thresholdUsedPct = Number.isFinite(Number(options.thresholdUsedPct))
    ? Number(options.thresholdUsedPct)
    : 80;
  const hysteresisPct = Number.isFinite(Number(options.hysteresisPct))
    ? Number(options.hysteresisPct)
    : 5;
  const cooldownMs = Number.isFinite(Number(options.cooldownMs))
    ? Number(options.cooldownMs)
    : 30 * 60_000;
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();

  let usedPct = 0;
  if (Number.isFinite(Number(pool?.usedPct))) {
    usedPct = clamp(Number(pool.usedPct), 0, 100);
  } else if (Number.isFinite(Number(pool?.remainingPct))) {
    usedPct = clamp(100 - Number(pool.remainingPct), 0, 100);
  } else {
    const winCandidates = [pool?.fiveHour, pool?.weekly].filter(Boolean);
    for (const w of winCandidates) {
      if (
        pool?.sourceMode === "calibrated" &&
        w.anchoredAtRemainingPct !== undefined &&
        w.anchoredAtRemainingPct <= 1 &&
        (w.turnsSinceAnchor ?? 0) === 0
      ) {
        continue;
      }
      const candidateUsed =
        w.usedPct !== null && w.usedPct !== undefined
          ? Number(w.usedPct)
          : w.estimatedUsedPct !== null && w.estimatedUsedPct !== undefined
            ? Number(w.estimatedUsedPct)
            : w.remainingPct !== null && w.remainingPct !== undefined
              ? 100 - Number(w.remainingPct)
              : w.estimatedRemainingPct !== null && w.estimatedRemainingPct !== undefined
                ? 100 - Number(w.estimatedRemainingPct)
                : 0;
      if (Number.isFinite(candidateUsed) && candidateUsed > usedPct) {
        usedPct = clamp(candidateUsed, 0, 100);
      }
    }
  }

  const remainingPct = round1(clamp(100 - usedPct, 0, 100));
  const usedRounded = round1(usedPct);

  const wasActive = Boolean(prevState?.active);
  const lastTriggeredAtMs = Number.isFinite(Number(prevState?.lastTriggeredAtMs))
    ? Number(prevState.lastTriggeredAtMs)
    : 0;
  const rearmUsedPct = thresholdUsedPct - hysteresisPct;

  let active = wasActive;
  let triggered = false;
  let nextLastTriggeredAtMs = lastTriggeredAtMs;

  if (usedPct >= thresholdUsedPct) {
    active = true;
    const cooldownElapsed = lastTriggeredAtMs <= 0 || nowMs - lastTriggeredAtMs >= cooldownMs;
    if (!wasActive && cooldownElapsed) {
      triggered = true;
      nextLastTriggeredAtMs = nowMs;
    }
  } else if (usedPct < rearmUsedPct) {
    active = false;
  }

  return {
    triggered,
    active,
    usedPct: usedRounded,
    remainingPct,
    nextState: {
      active,
      lastTriggeredAtMs: nextLastTriggeredAtMs,
      lastUsedPct: usedRounded,
    },
  };
}

function buildWindowTrajectorySamples(poolTurns, winObj, winConfig, windowMs, sourceMode, nowMs, pricingTable) {
  if (!winObj) return [];
  if (winObj.waitingForFirstTurn) return [];

  let startMs = nowMs - windowMs;
  let inclusiveStart = false;
  let baseRemaining = 100;
  const useTokens = sourceMode === "budget" || (sourceMode === "calibrated" && winConfig?.deductBy === "tokens");
  const budgetDenom = useTokens
    ? Number(winObj.budgetTokens || winConfig?.budgetTokens || 0)
    : Number(winObj.budgetUsd || winObj.estimatedBudgetUsd || winConfig?.budgetUsd || 0);

  if (sourceMode === "calibrated" && winObj.calibratedAt) {
    const effAnchorMs = Date.parse(winObj.calibratedAt);
    const rawAnchorMs = winConfig?.anchorAt ? Date.parse(winConfig.anchorAt) : NaN;
    if (Number.isFinite(effAnchorMs)) {
      startMs = effAnchorMs;
      const rolledOver = Number.isFinite(rawAnchorMs) && effAnchorMs > rawAnchorMs;
      inclusiveStart = rolledOver;
      baseRemaining = rolledOver ? 100 : clamp(winConfig?.remainingPct ?? 100, 0, 100);
    }
  }

  const cycleTurns = [];
  for (const t of poolTurns) {
    const ts = Number(t?.createdAtMs);
    if (!Number.isFinite(ts) || ts > nowMs) continue;
    if (inclusiveStart ? ts >= startMs : ts > startMs) {
      cycleTurns.push(t);
    }
  }
  cycleTurns.sort((a, b) => a.createdAtMs - b.createdAtMs);

  if (sourceMode === "snapshot") {
    let totalBurnPct = 0;
    for (const t of cycleTurns) {
      const delta = useTokens
        ? budgetDenom > 0 ? (Math.max(0, Number(t.totalTokens) || 0) / budgetDenom) * 100 : 0
        : budgetDenom > 0 ? (getTurnCostUsd(t, pricingTable) / budgetDenom) * 100 : 0;
      totalBurnPct += delta;
    }
    const endRem = winObj.remainingPct ?? winObj.estimatedRemainingPct ?? 100;
    baseRemaining = clamp(endRem + totalBurnPct, 0, 100);
  }

  const samples = [];
  if (sourceMode === "calibrated" && Number.isFinite(startMs) && !inclusiveStart) {
    samples.push({ tMs: startMs, pct: baseRemaining });
  }

  let runningPct = baseRemaining;
  for (const t of cycleTurns) {
    const deltaPct = useTokens
      ? budgetDenom > 0 ? (Math.max(0, Number(t.totalTokens) || 0) / budgetDenom) * 100 : 0
      : budgetDenom > 0 ? (getTurnCostUsd(t, pricingTable) / budgetDenom) * 100 : 0;
    runningPct = clamp(runningPct - deltaPct, 0, 100);
    const prev = samples[samples.length - 1];
    if (prev && prev.tMs === t.createdAtMs) {
      prev.pct = runningPct;
    } else {
      samples.push({ tMs: t.createdAtMs, pct: runningPct });
    }
  }

  return samples;
}

function attachWindowRunwaysAndTrust(poolObj, poolTurns, poolConfig, nowMs, pricingTable) {
  const fiveHourSamples = buildWindowTrajectorySamples(
    poolTurns,
    poolObj.fiveHour,
    poolConfig?.fiveHour,
    FIVE_HOUR_MS,
    poolObj.sourceMode,
    nowMs,
    pricingTable
  );
  const weeklySamples = buildWindowTrajectorySamples(
    poolTurns,
    poolObj.weekly,
    poolConfig?.weekly,
    WEEKLY_MS,
    poolObj.sourceMode,
    nowMs,
    pricingTable
  );

  let anchorAgeMs = null;
  let isStale = false;
  if (poolObj.sourceMode === "calibrated") {
    const candidates = [
      poolObj.fiveHour?.calibratedAt ? Date.parse(poolObj.fiveHour.calibratedAt) : NaN,
      poolObj.weekly?.calibratedAt ? Date.parse(poolObj.weekly.calibratedAt) : NaN,
      poolConfig?.fiveHour?.anchorAt ? Date.parse(poolConfig.fiveHour.anchorAt) : NaN,
      poolConfig?.weekly?.anchorAt ? Date.parse(poolConfig.weekly.anchorAt) : NaN,
    ].filter((ms) => Number.isFinite(ms) && ms > 0);
    if (candidates.length > 0) {
      anchorAgeMs = Math.max(0, nowMs - Math.max(...candidates));
    }
    isStale = Boolean(
      poolObj.fiveHour?.stale ||
      poolObj.weekly?.stale ||
      (anchorAgeMs !== null && anchorAgeMs > STALE_CALIBRATION_MS)
    );
  } else if (poolObj.sourceMode === "snapshot") {
    anchorAgeMs = 0;
    isStale = false;
  }

  return {
    ...poolObj,
    fiveHour: poolObj.fiveHour
      ? { ...poolObj.fiveHour, runway: computeRunwayRegression(fiveHourSamples) }
      : poolObj.fiveHour,
    weekly: poolObj.weekly
      ? { ...poolObj.weekly, runway: computeRunwayRegression(weeklySamples) }
      : poolObj.weekly,
    trustMeta: {
      mode: "local_estimate",
      tolerancePp: 2,
      labelZh: "本地估算 ±1~2%",
      anchorAgeMs,
      isStale,
    },
  };
}

function detectPossibleAccountSwitchOrReset(poolObj, poolTurns, poolConfig, nowMs, pricingTable) {
  if (poolObj?.sourceMode !== "calibrated") return false;
  const recentCutoffMs = nowMs - 15 * 60_000;
  const windows = [
    { winObj: poolObj.fiveHour, winCfg: poolConfig?.fiveHour },
    { winObj: poolObj.weekly, winCfg: poolConfig?.weekly },
  ];
  for (const { winObj, winCfg } of windows) {
    if (!winObj || winObj.waitingForFirstTurn) continue;
    if (winObj.remainingPct === null || winObj.remainingPct === undefined || winObj.remainingPct > 1) {
      continue;
    }
    const effAnchorMs = winObj.calibratedAt
      ? Date.parse(winObj.calibratedAt)
      : Date.parse(winCfg?.anchorAt || "");
    if (!Number.isFinite(effAnchorMs)) continue;
    const rawAnchorMs = winCfg?.anchorAt ? Date.parse(winCfg.anchorAt) : NaN;
    const rolledOver = Number.isFinite(rawAnchorMs) && effAnchorMs > rawAnchorMs;
    const baseRemaining = rolledOver ? 100 : clamp(winCfg?.remainingPct ?? 100, 0, 100);
    const useTokens = winCfg?.deductBy === "tokens";
    const budgetDenom = useTokens
      ? Number(winObj.budgetTokens || winCfg?.budgetTokens || 0)
      : Number(winObj.budgetUsd || winCfg?.budgetUsd || 0);

    const cycleTurns = poolTurns
      .filter((t) => {
        const ts = Number(t?.createdAtMs);
        return Number.isFinite(ts) && ts <= nowMs && (rolledOver ? ts >= effAnchorMs : ts > effAnchorMs);
      })
      .sort((a, b) => a.createdAtMs - b.createdAtMs);

    if (cycleTurns.length === 0) continue;

    if (baseRemaining <= 1) {
      if (cycleTurns.some((t) => t.createdAtMs >= recentCutoffMs)) return true;
      continue;
    }

    let runningPct = baseRemaining;
    let hitOnePctAtMs = null;
    let totalBurnPct = 0;
    for (const t of cycleTurns) {
      const deltaPct =
        budgetDenom > 0
          ? ((useTokens ? Math.max(0, Number(t.totalTokens) || 0) : getTurnCostUsd(t, pricingTable)) /
              budgetDenom) *
            100
          : 0;
      totalBurnPct += deltaPct;
      if (hitOnePctAtMs !== null && t.createdAtMs >= recentCutoffMs && t.createdAtMs > hitOnePctAtMs) {
        return true;
      }
      runningPct = clamp(runningPct - deltaPct, 0, 100);
      if (hitOnePctAtMs === null && runningPct <= 1) {
        hitOnePctAtMs = t.createdAtMs;
      }
    }
    if (totalBurnPct > baseRemaining && cycleTurns.some((t) => t.createdAtMs >= recentCutoffMs)) {
      return true;
    }
  }
  return false;
}

/**
 * Compute current quota status for every model pool using usage, calibrated, budget, or snapshot mode.
 */
export function computeQuotaPools(allTurns = [], options = {}) {
  const configDir = options.configDir || DEFAULT_CONFIG_DIR;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();

  const config = options.config || loadQuotaConfig(configDir);
  const pricingTable = options.pricingTable || loadPricingTable(configDir);
  const snapshotMap =
    options.snapshotMap !== undefined
      ? options.snapshotMap
      : loadQuotaSnapshot(configDir, nowMs);

  const turnsByPool = {
    gemini: [],
    claudeGpt: [],
  };
  for (const t of allTurns) {
    const info = resolveModelInfo(t.model);
    if (info.poolId === "gemini") turnsByPool.gemini.push(t);
    else if (info.poolId === "claudeGpt") turnsByPool.claudeGpt.push(t);
  }

  const planTier = normalizePlanTier(config.planTier);

  return listPools().map((poolDef) => {
    const poolTurns = turnsByPool[poolDef.id] || [];
    const poolConfig = config.pools[poolDef.id] || createDefaultPoolConfig(poolDef.id);
    const tierBudgets = getTierPoolBudgets(planTier, poolDef.id);
    const fiveHourUsageOpts = { planTier, tierBudgetUsd: tierBudgets.fiveHourBudgetUsd };
    const weeklyUsageOpts = { planTier, tierBudgetUsd: tierBudgets.weeklyBudgetUsd };
    const snap = snapshotMap?.get(poolDef.id);

    let poolResult;
    if (snap) {
      poolResult = attachBurnForecast(
        {
          id: poolDef.id,
          name: poolDef.name,
          modelsLabel: poolDef.modelsLabel,
          sourceMode: "snapshot",
          planTier,
          fiveHour: finalizeSnapshotWindow(
            snap.fiveHour,
            poolTurns,
            poolConfig.fiveHour,
            FIVE_HOUR_MS,
            "5h",
            nowMs,
            pricingTable,
            fiveHourUsageOpts
          ),
          weekly: finalizeSnapshotWindow(
            snap.weekly,
            poolTurns,
            poolConfig.weekly,
            WEEKLY_MS,
            "7d",
            nowMs,
            pricingTable,
            weeklyUsageOpts
          ),
        },
        poolTurns,
        tierBudgets,
        nowMs,
        pricingTable
      );
    } else if (poolConfig.mode === "calibrated") {
      poolResult = attachBurnForecast(
        {
          id: poolDef.id,
          name: poolDef.name,
          modelsLabel: poolDef.modelsLabel,
          sourceMode: "calibrated",
          planTier,
          fiveHour: evaluateCalibratedWindow(
            poolTurns,
            poolConfig.fiveHour,
            FIVE_HOUR_MS,
            "5h",
            nowMs,
            pricingTable,
            fiveHourUsageOpts
          ),
          weekly: evaluateCalibratedWindow(
            poolTurns,
            poolConfig.weekly,
            WEEKLY_MS,
            "7d",
            nowMs,
            pricingTable,
            weeklyUsageOpts
          ),
        },
        poolTurns,
        tierBudgets,
        nowMs,
        pricingTable
      );
    } else if (poolConfig.mode === "budget") {
      poolResult = attachBurnForecast(
        {
          id: poolDef.id,
          name: poolDef.name,
          modelsLabel: poolDef.modelsLabel,
          sourceMode: "budget",
          planTier,
          fiveHour: evaluateRollingBudgetWindow(
            poolTurns,
            poolConfig.fiveHour,
            FIVE_HOUR_MS,
            "5h",
            nowMs,
            pricingTable
          ),
          weekly: evaluateRollingBudgetWindow(
            poolTurns,
            poolConfig.weekly,
            WEEKLY_MS,
            "7d",
            nowMs,
            pricingTable
          ),
        },
        poolTurns,
        tierBudgets,
        nowMs,
        pricingTable
      );
    } else {
      poolResult = attachBurnForecast(
        {
          id: poolDef.id,
          name: poolDef.name,
          modelsLabel: poolDef.modelsLabel,
          sourceMode: "usage",
          planTier,
          fiveHour: evaluateUsageWindow(
            poolTurns,
            poolConfig.fiveHour,
            FIVE_HOUR_MS,
            "5h",
            nowMs,
            pricingTable,
            fiveHourUsageOpts
          ),
          weekly: evaluateUsageWindow(
            poolTurns,
            poolConfig.weekly,
            WEEKLY_MS,
            "7d",
            nowMs,
            pricingTable,
            weeklyUsageOpts
          ),
        },
        poolTurns,
        tierBudgets,
        nowMs,
        pricingTable
      );
    }

    const withRunways = attachWindowRunwaysAndTrust(
      poolResult,
      poolTurns,
      poolConfig,
      nowMs,
      pricingTable
    );
    return {
      ...withRunways,
      possibleAccountSwitchOrReset: detectPossibleAccountSwitchOrReset(
        withRunways,
        poolTurns,
        poolConfig,
        nowMs,
        pricingTable
      ),
    };
  });
}

function measureSpanCostUsd(poolTurns, fromMs, toMs, pricingTable, inclusiveFrom = false) {
  let costUsd = 0;
  for (const t of poolTurns) {
    if ((inclusiveFrom ? t.createdAtMs >= fromMs : t.createdAtMs > fromMs) && t.createdAtMs <= toMs) {
      costUsd += getTurnCostUsd(t, pricingTable);
    }
  }
  return costUsd;
}

function measureSpanDetail(poolTurns, fromMs, toMs, pricingTable, inclusiveFrom = false) {
  let costUsd = 0;
  let turns = 0;
  const byModel = {};
  for (const t of poolTurns) {
    if ((inclusiveFrom ? t.createdAtMs >= fromMs : t.createdAtMs > fromMs) && t.createdAtMs <= toMs) {
      const c = getTurnCostUsd(t, pricingTable);
      costUsd += c;
      turns += 1;
      const m = String(t.model || "unknown");
      byModel[m] = (byModel[m] || 0) + c;
    }
  }
  const topModels = Object.entries(byModel)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([model, cost]) => ({
      model,
      costUsd: Number(cost.toFixed(3)),
      sharePct: costUsd > 0 ? Number(((cost / costUsd) * 100).toFixed(1)) : 0,
    }));
  return { costUsd: Number(costUsd.toFixed(4)), turns, topModels };
}

/**
 * Load immutable calibration snapshot ledger from <configDir>/calibration_history.jsonl.
 */
export function loadCalibrationHistory(configDir = DEFAULT_CONFIG_DIR) {
  ensureMigratedConfigDir(configDir);
  if (!configDir || typeof configDir !== "string") return [];
  const histPath = path.join(configDir, CALIBRATION_HISTORY_FILENAME);
  if (!fs.existsSync(histPath)) return [];
  let raw = "";
  try {
    raw = fs.readFileSync(histPath, "utf8");
  } catch {
    return [];
  }
  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && parsed.capturedAt) {
        const ms = Date.parse(parsed.capturedAt);
        if (Number.isFinite(ms)) {
          entries.push({ ...parsed, capturedAtMs: ms });
        }
      }
    } catch {
      // ignore malformed JSONL line
    }
  }
  entries.sort((a, b) => a.capturedAtMs - b.capturedAtMs);
  return entries;
}

/**
 * Append one immutable official calibration snapshot record to <configDir>/calibration_history.jsonl.
 */
export function appendCalibrationHistory(entry, configDir = DEFAULT_CONFIG_DIR) {
  if (!entry || typeof entry !== "object" || !configDir || typeof configDir !== "string") {
    return false;
  }
  ensureMigratedConfigDir(configDir);
  fs.mkdirSync(configDir, { recursive: true });
  const histPath = path.join(configDir, CALIBRATION_HISTORY_FILENAME);
  const clean = { ...entry };
  delete clean.capturedAtMs;
  const capturedMs = Date.parse(clean.capturedAt || "");
  if (!Number.isFinite(capturedMs)) return false;

  // Deduplicate identical rapid retries (same timestamp within 5s & identical pool percentages)
  const existing = loadCalibrationHistory(configDir);
  const last = existing[existing.length - 1];
  if (
    last &&
    Math.abs(capturedMs - last.capturedAtMs) <= 5000 &&
    last.planTier === clean.planTier &&
    JSON.stringify(last.pools || {}) === JSON.stringify(clean.pools || {})
  ) {
    return false;
  }

  fs.appendFileSync(histPath, `${JSON.stringify(clean)}\n`, "utf8");
  return true;
}

/**
 * Exponentially-Weighted Least Squares (EWLS) online budget estimator over calibration_history.jsonl spans.
 * Minimizes sum_i w_i * (cost_i / B - delta_i)^2 with half-life time decay plus weak Bayesian prior to tierBudgetUsd.
 * Returns null when fewer than minSpans valid same-tier spans exist (caller falls back to 2-point EMA).
 */
export function computeEwlsBudgetUsd(historyEntries, options = {}) {
  const planTier = normalizePlanTier(options.planTier);
  const poolId = options.poolId === "claudeGpt" ? "claudeGpt" : "gemini";
  const winKey = options.windowKey === "weekly" ? "weekly" : "fiveHour";
  const tierBudgetUsd = Number(options.tierBudgetUsd);
  if (!Number.isFinite(tierBudgetUsd) || tierBudgetUsd <= 0) return null;

  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const maxAgeMs = (Number(options.maxAgeDays) || EWLS_MAX_AGE_DAYS) * 86400_000;
  const halfLifeMs = (Number(options.halfLifeDays) || EWLS_HALF_LIFE_DAYS) * 86400_000;
  const minDeltaPct = Number.isFinite(Number(options.minDeltaPct))
    ? Number(options.minDeltaPct)
    : EWLS_MIN_DELTA_PCT;
  const minSpans = Math.max(2, Number(options.minSpans) || 2);

  const valid = [];
  if (Array.isArray(historyEntries)) {
    for (const rec of historyEntries) {
      if (!rec || normalizePlanTier(rec.planTier) !== planTier) continue;
      const capMs = Number.isFinite(rec.capturedAtMs) ? rec.capturedAtMs : Date.parse(rec.capturedAt || "");
      if (!Number.isFinite(capMs)) continue;
      const ageMs = nowMs - capMs;
      if (ageMs < -60_000 || ageMs > maxAgeMs) continue;
      const span = rec.spans?.[poolId]?.[winKey];
      if (!span) continue;
      const deltaPct = Number(span.deltaPct);
      const spanCostUsd = Number(span.spanCostUsd);
      if (!Number.isFinite(deltaPct) || deltaPct < minDeltaPct) continue;
      if (!Number.isFinite(spanCostUsd) || spanCostUsd <= 0) continue;
      const implied = spanCostUsd / (deltaPct / 100);
      if (implied < tierBudgetUsd * 0.3 || implied > tierBudgetUsd * 3.0) continue;
      const w = Math.exp((-Math.LN2 * Math.max(0, ageMs)) / halfLifeMs);
      valid.push({ cost: spanCostUsd, delta: deltaPct / 100, weight: w, implied });
    }
  }

  if (valid.length < minSpans) {
    return null;
  }

  // Weak Bayesian prior equivalent to one synthetic 10% span at tierBudgetUsd (weight = 0.25)
  const priorCost = tierBudgetUsd * 0.1;
  const priorDelta = 0.1;
  const priorWeight = 0.25;
  let num = priorWeight * priorCost * priorCost;
  let den = priorWeight * priorCost * priorDelta;
  for (const s of valid) {
    num += s.weight * s.cost * s.cost;
    den += s.weight * s.cost * s.delta;
  }
  if (den <= 0) return null;

  const estimated = clamp(num / den, tierBudgetUsd * 0.3, tierBudgetUsd * 3.0);
  // Compute weighted RMSE in percentage points across valid spans
  let wSse = 0;
  let wSum = 0;
  for (const s of valid) {
    const errPp = (s.cost / estimated - s.delta) * 100;
    wSse += s.weight * errPp * errPp;
    wSum += s.weight;
  }
  return {
    budgetUsd: round1(estimated),
    spanCount: valid.length,
    weightedRmsePp: wSum > 0 ? Number(Math.sqrt(wSse / wSum).toFixed(2)) : 0,
  };
}

function applyWindowCalibration(
  existingWin,
  inputWin,
  tokenBudgetOverride,
  usdBudgetOverride,
  nowMs,
  defaultWindowMs,
  learnCtx = null
) {
  const next = { ...existingWin };
  const usdCandidate = Number(inputWin?.budgetUsd ?? usdBudgetOverride);
  const tokenCandidate = Number(inputWin?.budgetTokens ?? tokenBudgetOverride);
  const hasUsd = Number.isFinite(usdCandidate) && usdCandidate > 0;
  const hasTokens = Number.isFinite(tokenCandidate) && tokenCandidate > 0;

  if (hasUsd) {
    next.budgetUsd = Number(usdCandidate);
    next.customBudgetUsd = inputWin?.customBudgetUsd !== false;
    next.deductBy = "usd";
  }
  if (hasTokens) {
    next.budgetTokens = Math.round(tokenCandidate);
    if (!hasUsd) {
      next.deductBy = "tokens";
    }
  }

  const remCandidate = inputWin?.remainingPct;
  const hasRem = hasNumericRem(remCandidate);
  let anchorMs = nowMs;
  if (inputWin?.anchorAt) {
    const parsedAnchor =
      typeof inputWin.anchorAt === "number" ? inputWin.anchorAt : Date.parse(inputWin.anchorAt);
    if (Number.isFinite(parsedAnchor) && parsedAnchor > 0) {
      anchorMs = parsedAnchor;
    }
  }

  // Two-point self-learning: refine budgetUsd when user recalibrates later in the same active cycle.
  if (
    !learnCtx?.disableEmaLearn &&
    !hasUsd &&
    !hasTokens &&
    hasRem &&
    learnCtx?.poolTurns?.length > 0 &&
    existingWin.anchorAt &&
    existingWin.resetAt &&
    existingWin.remainingPct !== null &&
    existingWin.remainingPct !== undefined
  ) {
    const prevAnchorMs = Date.parse(existingWin.anchorAt);
    const prevResetMs = Date.parse(existingWin.resetAt);
    if (
      Number.isFinite(prevAnchorMs) &&
      Number.isFinite(prevResetMs) &&
      anchorMs > prevAnchorMs
    ) {
      let effPrevAnchorMs = null;
      let effPrevResetMs = null;
      let effPrevRem = null;
      let inclusiveFrom = false;

      if (anchorMs < prevResetMs) {
        effPrevAnchorMs = prevAnchorMs;
        effPrevResetMs = prevResetMs;
        effPrevRem = existingWin.remainingPct;
      } else if (defaultWindowMs === FIVE_HOUR_MS) {
        const rolled = rollForwardFiveHourWindow(
          learnCtx.poolTurns,
          prevResetMs,
          anchorMs,
          defaultWindowMs
        );
        if (!rolled.waitingForFirstTurn) {
          effPrevAnchorMs = rolled.windowStartMs;
          effPrevResetMs = rolled.resetMs;
          effPrevRem = 100;
          inclusiveFrom = true;
        }
      } else {
        let cycleStartMs = prevResetMs;
        let nextResetMs = prevResetMs + defaultWindowMs;
        while (nextResetMs <= anchorMs) {
          cycleStartMs = nextResetMs;
          nextResetMs += defaultWindowMs;
        }
        effPrevAnchorMs = cycleStartMs;
        effPrevResetMs = nextResetMs;
        effPrevRem = 100;
        inclusiveFrom = true;
      }

      if (
        effPrevAnchorMs !== null &&
        effPrevResetMs !== null &&
        anchorMs >= effPrevAnchorMs &&
        anchorMs < effPrevResetMs
      ) {
        const hasResetInput = Boolean(
          inputWin?.resetAt ||
          (typeof inputWin?.resetInText === "string" && inputWin.resetInText.trim()) ||
          (inputWin?.resetIn !== undefined && inputWin?.resetIn !== null && inputWin?.resetIn !== "") ||
          (Number.isFinite(Number(inputWin?.resetInMinutes)) &&
            inputWin.resetInMinutes !== "" &&
            inputWin.resetInMinutes !== null) ||
          (inputWin?.resetInHours !== undefined &&
            inputWin?.resetInHours !== null &&
            inputWin?.resetInHours !== "") ||
          (Number.isFinite(Number(inputWin?.resetInDays)) &&
            inputWin.resetInDays !== "" &&
            inputWin.resetInDays !== null)
        );
        let cycleAligned = true;
        if (hasResetInput) {
          const nextResetMs = Date.parse(resolveResetAtIso(inputWin, anchorMs, defaultWindowMs));
          // Weekly View Usage displays hour-only granularity ("6d 9h", "6d 6h"), so two pastes in
          // the same weekly cycle naturally drift by up to ±60m; 5h displays minute granularity.
          const alignToleranceMs = defaultWindowMs === WEEKLY_MS ? 90 * 60_000 : 20 * 60_000;
          if (!Number.isFinite(nextResetMs) || Math.abs(nextResetMs - effPrevResetMs) > alignToleranceMs) {
            cycleAligned = false;
          }
        }
        const newRem = round1(clamp(Number(remCandidate), 0, 100));
        if (cycleAligned && newRem < effPrevRem) {
          const deltaPct = round1(effPrevRem - newRem);
          const spanDetail = measureSpanDetail(
            learnCtx.poolTurns,
            effPrevAnchorMs,
            anchorMs,
            learnCtx.pricingTable,
            inclusiveFrom
          );
          const deltaCostUsd = spanDetail.costUsd;
          const prevBudgetUsed =
            existingWin.customBudgetUsd && existingWin.budgetUsd > 0
              ? existingWin.budgetUsd
              : Number(learnCtx.tierBudgetUsd) > 0
                ? Number(learnCtx.tierBudgetUsd)
                : existingWin.budgetUsd;
          const blindPredPct =
            prevBudgetUsed > 0
              ? round1(clamp(effPrevRem - (deltaCostUsd / prevBudgetUsed) * 100, 0, 100))
              : null;
          if (learnCtx.spanRecorder && deltaPct > 0) {
            learnCtx.spanRecorder({
              fromAt: new Date(effPrevAnchorMs).toISOString(),
              toAt: new Date(anchorMs).toISOString(),
              fromRemainingPct: effPrevRem,
              toRemainingPct: newRem,
              deltaPct,
              spanCostUsd: deltaCostUsd,
              turns: spanDetail.turns,
              impliedBudgetUsd: deltaCostUsd > 0 ? round1(deltaCostUsd / (deltaPct / 100)) : null,
              blindPredPct,
              blindErrorPp: blindPredPct !== null ? round1(blindPredPct - newRem) : null,
              topModels: spanDetail.topModels,
            });
          }
          if (deltaPct >= 3 && deltaCostUsd > 0) {
            const tierBudget =
              Number(learnCtx.tierBudgetUsd) > 0
                ? Number(learnCtx.tierBudgetUsd)
                : existingWin.budgetUsd;
            const observed = clamp(
              deltaCostUsd / (deltaPct / 100),
              tierBudget * 0.3,
              tierBudget * 3.0
            );
            // If >=2 historical spans exist (including this fresh observation), use EWLS; otherwise 2-point EMA.
            let learnedBudget = null;
            if (Array.isArray(learnCtx.historyEntries) && learnCtx.poolId && learnCtx.windowKey) {
              const syntheticRec = {
                capturedAt: new Date(anchorMs).toISOString(),
                capturedAtMs: anchorMs,
                planTier: learnCtx.planTier,
                spans: {
                  [learnCtx.poolId]: {
                    [learnCtx.windowKey]: { deltaPct, spanCostUsd: deltaCostUsd },
                  },
                },
              };
              const ewls = computeEwlsBudgetUsd([...learnCtx.historyEntries, syntheticRec], {
                planTier: learnCtx.planTier,
                poolId: learnCtx.poolId,
                windowKey: learnCtx.windowKey,
                nowMs: anchorMs,
                tierBudgetUsd: tierBudget,
              });
              if (ewls) {
                learnedBudget = ewls.budgetUsd;
              }
            }
            if (learnedBudget === null) {
              const prevBase =
                existingWin.customBudgetUsd && existingWin.budgetUsd > 0
                  ? existingWin.budgetUsd
                  : tierBudget;
              learnedBudget = round1(prevBase * 0.5 + observed * 0.5);
            }
            next.budgetUsd = learnedBudget;
            next.customBudgetUsd = true;
            next.deductBy = "usd";
          }
        }
      }
    }
  }

  if (hasRem) {
    next.remainingPct = round1(clamp(Number(remCandidate), 0, 100));
    next.anchorAt = new Date(anchorMs).toISOString();
    next.resetAt = resolveResetAtIso(inputWin, anchorMs, defaultWindowMs);
  }
  return next;
}

function hasNumericRem(value) {
  return (
    value !== undefined &&
    value !== null &&
    value !== "" &&
    Number.isFinite(Number(value))
  );
}

function applyPoolCalibration(poolId, existingPoolCfg, poolPayload, fallbackMode, nowMs, poolLearnCtx = null) {
  if (!poolPayload || typeof poolPayload !== "object") {
    return existingPoolCfg;
  }
  const planTier = poolLearnCtx?.planTier || DEFAULT_PLAN_TIER;
  if (poolPayload.resetToDefault === true) {
    return createDefaultPoolConfig(poolId, planTier);
  }

  const poolCfg = {
    ...existingPoolCfg,
    fiveHour: { ...existingPoolCfg.fiveHour },
    weekly: { ...existingPoolCfg.weekly },
  };

  const fiveHourInput = {
    ...(poolPayload.fiveHour || {}),
    ...(poolPayload.fiveHourRemainingPct !== undefined
      ? { remainingPct: poolPayload.fiveHourRemainingPct }
      : {}),
    ...(poolPayload.fiveHourResetAt !== undefined ? { resetAt: poolPayload.fiveHourResetAt } : {}),
    ...(poolPayload.fiveHourResetInMinutes !== undefined
      ? { resetInMinutes: poolPayload.fiveHourResetInMinutes }
      : {}),
    ...(poolPayload.fiveHourResetInHours !== undefined
      ? { resetInHours: poolPayload.fiveHourResetInHours }
      : {}),
    ...(poolPayload.fiveHourResetInText !== undefined
      ? { resetInText: poolPayload.fiveHourResetInText }
      : {}),
  };
  const weeklyInput = {
    ...(poolPayload.weekly || {}),
    ...(poolPayload.weeklyRemainingPct !== undefined
      ? { remainingPct: poolPayload.weeklyRemainingPct }
      : {}),
    ...(poolPayload.weeklyResetAt !== undefined ? { resetAt: poolPayload.weeklyResetAt } : {}),
    ...(poolPayload.weeklyResetInMinutes !== undefined
      ? { resetInMinutes: poolPayload.weeklyResetInMinutes }
      : {}),
    ...(poolPayload.weeklyResetInHours !== undefined
      ? { resetInHours: poolPayload.weeklyResetInHours }
      : {}),
    ...(poolPayload.weeklyResetInDays !== undefined
      ? { resetInDays: poolPayload.weeklyResetInDays }
      : {}),
    ...(poolPayload.weeklyResetInText !== undefined
      ? { resetInText: poolPayload.weeklyResetInText }
      : {}),
  };

  const hasCalibrationInput =
    hasNumericRem(fiveHourInput.remainingPct) || hasNumericRem(weeklyInput.remainingPct);

  const explicitMode = poolPayload.mode ?? fallbackMode;
  let requestedMode = poolCfg.mode;
  if (explicitMode === "usage" || explicitMode === "budget" || explicitMode === "calibrated") {
    requestedMode = explicitMode;
  } else if (hasCalibrationInput) {
    requestedMode = "calibrated";
  }

  const tierBudgets = getTierPoolBudgets(planTier, poolId);
  const fiveHourLearnCtx = poolLearnCtx
    ? {
        planTier,
        poolId,
        windowKey: "fiveHour",
        poolTurns: poolLearnCtx.poolTurns,
        pricingTable: poolLearnCtx.pricingTable,
        tierBudgetUsd: tierBudgets.fiveHourBudgetUsd,
        disableEmaLearn: poolLearnCtx.disableEmaLearn,
        historyEntries: poolLearnCtx.historyEntries,
        spanRecorder: poolLearnCtx.recordSpan
          ? (span) => poolLearnCtx.recordSpan(poolId, "fiveHour", span)
          : null,
      }
    : null;
  const weeklyLearnCtx = poolLearnCtx
    ? {
        planTier,
        poolId,
        windowKey: "weekly",
        poolTurns: poolLearnCtx.poolTurns,
        pricingTable: poolLearnCtx.pricingTable,
        tierBudgetUsd: tierBudgets.weeklyBudgetUsd,
        disableEmaLearn: poolLearnCtx.disableEmaLearn,
        historyEntries: poolLearnCtx.historyEntries,
        spanRecorder: poolLearnCtx.recordSpan
          ? (span) => poolLearnCtx.recordSpan(poolId, "weekly", span)
          : null,
      }
    : null;

  poolCfg.fiveHour = applyWindowCalibration(
    poolCfg.fiveHour,
    fiveHourInput,
    poolPayload.fiveHourBudgetTokens,
    poolPayload.fiveHourBudgetUsd,
    nowMs,
    FIVE_HOUR_MS,
    fiveHourLearnCtx
  );
  poolCfg.weekly = applyWindowCalibration(
    poolCfg.weekly,
    weeklyInput,
    poolPayload.weeklyBudgetTokens,
    poolPayload.weeklyBudgetUsd,
    nowMs,
    WEEKLY_MS,
    weeklyLearnCtx
  );

  if (requestedMode === "usage") {
    poolCfg.mode = "usage";
    delete poolCfg.explicitBudget;
    poolCfg.fiveHour.anchorAt = null;
    poolCfg.fiveHour.remainingPct = null;
    poolCfg.fiveHour.resetAt = null;
    poolCfg.weekly.anchorAt = null;
    poolCfg.weekly.remainingPct = null;
    poolCfg.weekly.resetAt = null;
  } else if (requestedMode === "budget") {
    poolCfg.mode = "budget";
    poolCfg.explicitBudget = true;
    poolCfg.fiveHour.anchorAt = null;
    poolCfg.fiveHour.remainingPct = null;
    poolCfg.fiveHour.resetAt = null;
    poolCfg.weekly.anchorAt = null;
    poolCfg.weekly.remainingPct = null;
    poolCfg.weekly.resetAt = null;
  } else {
    poolCfg.mode = "calibrated";
    delete poolCfg.explicitBudget;
  }

  return poolCfg;
}

function createFreshSwitchedPoolConfig(poolId, planTier, nowMs) {
  const defaults = DEFAULT_POOL_BUDGETS[poolId] || DEFAULT_POOL_BUDGETS.gemini;
  const usdDefaults = getTierPoolBudgets(planTier, poolId);
  const nowIso = new Date(nowMs).toISOString();
  return {
    mode: "calibrated",
    fiveHour: {
      budgetTokens: defaults.fiveHourBudgetTokens,
      budgetUsd: usdDefaults.fiveHourBudgetUsd,
      customBudgetUsd: false,
      deductBy: "usd",
      anchorAt: nowIso,
      remainingPct: 100,
      resetAt: new Date(nowMs + FIVE_HOUR_MS).toISOString(),
    },
    weekly: {
      budgetTokens: defaults.weeklyBudgetTokens,
      budgetUsd: usdDefaults.weeklyBudgetUsd,
      customBudgetUsd: false,
      deductBy: "usd",
      anchorAt: nowIso,
      remainingPct: 100,
      resetAt: new Date(nowMs + WEEKLY_MS).toISOString(),
    },
  };
}

/**
 * Update and persist ~/.gemini/config/gemipulse/quota_config.json.
 */
export function calibrateQuota(payload = {}, options = {}) {
  const configDir = options.configDir || DEFAULT_CONFIG_DIR;
  ensureMigratedConfigDir(configDir);
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const config = loadQuotaConfig(configDir);
  const isSwitchAccount = payload.switchAccount === true;

  if (typeof payload.planTier === "string" && payload.planTier.trim()) {
    config.planTier = normalizePlanTier(payload.planTier);
  }
  // Always keep non-custom pool budgets synced to the active tier's current defaults
  // so legacy on-disk defaults (e.g. 200/800 or 52/105) refresh cleanly even on same-tier saves.
  for (const poolId of ["gemini", "claudeGpt"]) {
    const tierBudgets = getTierPoolBudgets(config.planTier, poolId);
    const poolCfg = config.pools[poolId];
    if (!poolCfg.fiveHour.customBudgetUsd) {
      poolCfg.fiveHour.budgetUsd = tierBudgets.fiveHourBudgetUsd;
    }
    if (!poolCfg.weekly.customBudgetUsd) {
      poolCfg.weekly.budgetUsd = tierBudgets.weeklyBudgetUsd;
    }
  }

  let turnsByPool = null;
  let pricingTable = null;
  if (Array.isArray(options.allTurns) && options.allTurns.length > 0) {
    turnsByPool = { gemini: [], claudeGpt: [] };
    for (const t of options.allTurns) {
      const info = resolveModelInfo(t.model);
      if (info.poolId === "gemini") turnsByPool.gemini.push(t);
      else if (info.poolId === "claudeGpt") turnsByPool.claudeGpt.push(t);
    }
    pricingTable = options.pricingTable || loadPricingTable(configDir);
  }

  const existingHistory =
    !isSwitchAccount && payload.resetToDefault !== true && options.skipHistory !== true
      ? loadCalibrationHistory(configDir)
      : [];
  const recordedSpans = {};
  const recordSpan = (poolId, winKey, span) => {
    if (!recordedSpans[poolId]) recordedSpans[poolId] = {};
    recordedSpans[poolId][winKey] = span;
  };

  const getPoolLearnCtx = (poolId) => ({
    planTier: config.planTier,
    poolTurns: turnsByPool ? turnsByPool[poolId] : null,
    pricingTable,
    disableEmaLearn: isSwitchAccount || options.disableEmaLearn === true,
    historyEntries: existingHistory,
    recordSpan,
  });

  let parsedOfficial = null;
  let effectivePoolsPayload =
    payload.pools && typeof payload.pools === "object" && !Array.isArray(payload.pools)
      ? { ...payload.pools }
      : null;

  if (typeof payload.rawText === "string" && payload.rawText.trim()) {
    parsedOfficial = parseOfficialUsageText(payload.rawText, nowMs);
    if (parsedOfficial.ok) {
      const fromText = {};
      const mapParsedPool = (src) => {
        if (!src) return null;
        const out = { mode: "calibrated" };
        if (src.fiveHour) {
          out.fiveHour = {
            remainingPct: src.fiveHour.remainingPct,
            ...(src.fiveHour.resetAt ? { resetAt: src.fiveHour.resetAt } : {}),
            ...(src.fiveHour.resetInText ? { resetInText: src.fiveHour.resetInText } : {}),
          };
        }
        if (src.weekly) {
          out.weekly = {
            remainingPct: src.weekly.remainingPct,
            ...(src.weekly.resetAt ? { resetAt: src.weekly.resetAt } : {}),
            ...(src.weekly.resetInText ? { resetInText: src.weekly.resetInText } : {}),
          };
        }
        return out;
      };
      if (parsedOfficial.pools.gemini) {
        fromText.gemini = mapParsedPool(parsedOfficial.pools.gemini);
      }
      if (parsedOfficial.pools.claude_gpt) {
        fromText.claudeGpt = mapParsedPool(parsedOfficial.pools.claude_gpt);
      }
      effectivePoolsPayload = {
        ...fromText,
        ...(effectivePoolsPayload || {}),
      };
    }
  }

  const hasSinglePoolFields =
    payload.poolId !== undefined ||
    payload.mode !== undefined ||
    payload.fiveHour !== undefined ||
    payload.weekly !== undefined ||
    payload.fiveHourRemainingPct !== undefined ||
    payload.weeklyRemainingPct !== undefined ||
    payload.fiveHourBudgetTokens !== undefined ||
    payload.fiveHourBudgetUsd !== undefined ||
    payload.weeklyBudgetTokens !== undefined ||
    payload.weeklyBudgetUsd !== undefined;

  if (isSwitchAccount) {
    config.pools.gemini = createFreshSwitchedPoolConfig("gemini", config.planTier, nowMs);
    config.pools.claudeGpt = createFreshSwitchedPoolConfig("claudeGpt", config.planTier, nowMs);
  }

  if (payload.resetToDefault === true && !isSwitchAccount) {
    const targetPoolId = payload.poolId;
    if (targetPoolId && config.pools[targetPoolId]) {
      config.pools[targetPoolId] = createDefaultPoolConfig(targetPoolId, config.planTier);
    } else {
      config.pools.gemini = createDefaultPoolConfig("gemini", config.planTier);
      config.pools.claudeGpt = createDefaultPoolConfig("claudeGpt", config.planTier);
    }
  } else if (effectivePoolsPayload) {
    for (const poolId of ["gemini", "claudeGpt"]) {
      const poolPayload = effectivePoolsPayload[poolId];
      if (!poolPayload || typeof poolPayload !== "object") continue;
      config.pools[poolId] = applyPoolCalibration(
        poolId,
        config.pools[poolId] || createDefaultPoolConfig(poolId, config.planTier),
        poolPayload,
        payload.mode,
        nowMs,
        getPoolLearnCtx(poolId)
      );
    }
  } else if (hasSinglePoolFields) {
    const isGlobalUsageReset =
      !payload.poolId &&
      payload.mode === "usage" &&
      payload.fiveHour === undefined &&
      payload.weekly === undefined &&
      payload.fiveHourRemainingPct === undefined &&
      payload.weeklyRemainingPct === undefined;

    if (isGlobalUsageReset) {
      for (const poolId of ["gemini", "claudeGpt"]) {
        config.pools[poolId] = applyPoolCalibration(
          poolId,
          config.pools[poolId] || createDefaultPoolConfig(poolId, config.planTier),
          { mode: "usage" },
          "usage",
          nowMs,
          getPoolLearnCtx(poolId)
        );
      }
    } else {
      const poolId = payload.poolId === "claudeGpt" ? "claudeGpt" : "gemini";
      config.pools[poolId] = applyPoolCalibration(
        poolId,
        config.pools[poolId] || createDefaultPoolConfig(poolId, config.planTier),
        payload,
        payload.mode,
        nowMs,
        getPoolLearnCtx(poolId)
      );
    }
  }

  config.updatedAt = new Date(nowMs).toISOString();

  fs.mkdirSync(configDir, { recursive: true });
  const configPath = path.join(configDir, "quota_config.json");
  const tmpPath = `${configPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, configPath);

  // Append official calibration snapshot to immutable calibration_history.jsonl ledger
  const shouldRecordHistory =
    !isSwitchAccount &&
    payload.resetToDefault !== true &&
    options.skipHistory !== true &&
    Boolean(effectivePoolsPayload || hasSinglePoolFields);
  let historyRecorded = false;
  if (shouldRecordHistory) {
    const snapPools = {};
    for (const poolId of ["gemini", "claudeGpt"]) {
      const srcPool = effectivePoolsPayload
        ? effectivePoolsPayload[poolId]
        : hasSinglePoolFields && (payload.poolId === "claudeGpt" ? "claudeGpt" : "gemini") === poolId
          ? payload
          : null;
      if (!srcPool || typeof srcPool !== "object") continue;
      const has5 = hasNumericRem(srcPool.fiveHour?.remainingPct ?? srcPool.fiveHourRemainingPct);
      const hasW = hasNumericRem(srcPool.weekly?.remainingPct ?? srcPool.weeklyRemainingPct);
      if (!has5 && !hasW) continue;
      const poolCfg = config.pools[poolId];
      snapPools[poolId] = {};
      if (has5) {
        snapPools[poolId].fiveHour = {
          remainingPct: poolCfg.fiveHour.remainingPct,
          resetAt: poolCfg.fiveHour.resetAt,
          budgetUsd: poolCfg.fiveHour.budgetUsd,
        };
      }
      if (hasW) {
        snapPools[poolId].weekly = {
          remainingPct: poolCfg.weekly.remainingPct,
          resetAt: poolCfg.weekly.resetAt,
          budgetUsd: poolCfg.weekly.budgetUsd,
        };
      }
    }
    if (Object.keys(snapPools).length > 0) {
      const source =
        typeof payload.source === "string" && payload.source.trim()
          ? payload.source.trim()
          : parsedOfficial?.ok
            ? "raw_text"
            : "manual";
      historyRecorded = appendCalibrationHistory(
        {
          capturedAt: new Date(nowMs).toISOString(),
          planTier: config.planTier,
          source,
          pools: snapPools,
          ...(Object.keys(recordedSpans).length > 0 ? { spans: recordedSpans } : {}),
        },
        configDir
      );
    }
  }

  const baseResult = {
    config,
    configPath,
    ...(historyRecorded ? { historyRecorded: true } : {}),
    ...(Object.keys(recordedSpans).length > 0 ? { recordedSpans } : {}),
  };
  return parsedOfficial ? { ...baseResult, parsed: parsedOfficial } : baseResult;
}
