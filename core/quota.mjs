import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_CONFIG_DIR, ensureMigratedConfigDir } from "./config-dir.mjs";
import { listPools, resolveModelInfo } from "./model-catalog.mjs";
import { resolveAntigravityAppStoragePaths, writeFileAtomicSync } from "./platform.mjs";
import { DEFAULT_PRICING_TABLE, estimateTurnCostUsd, loadPricingTable } from "./pricing.mjs";

export { DEFAULT_CONFIG_DIR };

export const QUOTA_COST_BASIS = "quota_v3";
export const QUOTA_CACHE_READ_WEIGHT = 0.50;
export const GEMINI_EFFORT_QUOTA_MULTIPLIERS = Object.freeze({
  low: 0.30,
  medium: 0.50,
  high: 1.00,
  xhigh: 1.40,
});
export const GEMINI_FAMILY_QUOTA_MULTIPLIERS = Object.freeze({
  neon: 1.40,
  carbon: 0.80,
  default: 1.00,
});

export const FIVE_HOUR_MS = 5 * 3600_000;
export const WEEKLY_MS = 7 * 86400_000;
export const STALE_CALIBRATION_MS = 12 * 3600_000;
export const DRIFT_SYNC_MAX_AGE_MS = 2 * 3600_000;
export const DRIFT_SYNC_MAX_COST_USD = 15;
export const DRIFT_SYNC_FIVE_HOUR_DROP_PCT = 8;
export const DRIFT_SYNC_WEEKLY_DROP_PCT = 3;
export const CALIBRATION_HISTORY_FILENAME = "calibration_history.jsonl";
export const EWLS_MAX_AGE_DAYS = 14;
export const EWLS_HALF_LIFE_DAYS = 5;
export const EWLS_MIN_DELTA_PCT = 1;
export const EWLS_MIN_CUM_DELTA_PCT = 6;
export const EWLS_PRIOR_PCT = 10;
export const EWLS_PRIOR_WEIGHT = 0.50;
export const EWLS_MIN_IMPLIED_MULT = 0.15;
export const EWLS_MAX_IMPLIED_MULT = 3.5;

export const CARPOOL_RESET_SHIFT_TOLERANCE_MS = 3 * 3600_000;
export const CARPOOL_REBOUND_PCT_THRESHOLD = 10;
export const CARPOOL_FULL_REBOUND_MIN_PREV_PCT = 95;
export const CARPOOL_FULL_REBOUND_TARGET_PCT = 99.5;
export const CARPOOL_CONTAMINATION_RATIO = 1.25;
export const CARPOOL_RATE_QUANTILE = 0.80;
export const CARPOOL_STRONG_SPAN_MIN_DELTA_PCT = 5;
export const CARPOOL_INTERVAL_OCR_NOISE_PCT = 0.8;
export const CARPOOL_INTERVAL_SOLO_MIN_SHARE_RATIO = 0.70;
export const CARPOOL_PASSIVE_5H_TEAMMATE_NOISE_PCT = 1.5;
export const CARPOOL_TEAMMATE_MAX_RATE_PP5H_PER_HOUR = 4.5;
export const CARPOOL_TEAMMATE_MIN_SPANS = 2;
export const CARPOOL_TEAMMATE_MIN_POSITIVE_SPANS = 2;
export const CARPOOL_TEAMMATE_MIN_OBSERVED_HOURS = 3;
export const CARPOOL_TEAMMATE_POSITIVE_MIN_PP5H = 1.5;
export const CARPOOL_TEAMMATE_RIDGE_LAMBDA = 1.5;
export const CARPOOL_TEAMMATE_WEEKDAY_SMOOTH = 0.6;
export const CARPOOL_TEAMMATE_MAX_PROJECTION_HOURS = 48;
export const CARPOOL_TEAMMATE_5H_ROLLOVER_MIN_DROP_PCT = 1.0;
export const CARPOOL_WEEKLY_FALLBACK_MAX_AGE_DAYS = 28;
export const CARPOOL_TINY_SPAN_MAX_DELTA_PCT = 2;
export const CARPOOL_TINY_SPAN_UPPER_SPIKE_RATIO = 1.65;
export const CARPOOL_OUTLIER_SPIKE_RATIO = 2.0;
export const CARPOOL_MAX_PREVIOUS_CYCLES = 5;
export const CARPOOL_DEFAULT_SEATS = 3;

// P0: Read-only Multigravity (mgy) calibration sync & 6-minute weekly reset debounce constants
export const WEEKLY_RESET_SHIFT_MIN_MS = 2 * 3600_000;
export const EARLY_WEEKLY_RESET_LEAD_MS = 2 * 3600_000;
export const EARLY_WEEKLY_RESET_CONFIRM_MS = 6 * 60_000;
export const EARLY_WEEKLY_RESET_MATCH_TOL_MS = 2 * 60_000;

// P1: 15-minute sudden drop anomaly & carpool teammate spike alert constants
export const ANOMALY_WINDOW_MS = 15 * 60_000;
export const ANOMALY_RING_RETENTION_MS = 20 * 60_000;
export const ANOMALY_COOLDOWN_MS = 15 * 60_000;
export const ANOMALY_FIVE_HOUR_DROP_PCT = 45;
export const ANOMALY_WEEKLY_DROP_PCT = 15;
export const ANOMALY_CARPOOL_TEAMMATE_5H_DROP_PCT = 10;
export const ANOMALY_CARPOOL_TEAMMATE_7D_DROP_PCT = 5;
export const BONUS_RESET_BANNER_TTL_MS = 30 * 60_000;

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
  // Ultra (20x) quota_v3 quota USD presets
  ultra: Object.freeze({
    gemini: Object.freeze({ fiveHourBudgetUsd: 455, weeklyBudgetUsd: 1110 }),
    claudeGpt: Object.freeze({ fiveHourBudgetUsd: 30, weeklyBudgetUsd: 55 }),
  }),
  // Ultra (5x) quota_v3 quota USD presets
  ultra5x: Object.freeze({
    gemini: Object.freeze({ fiveHourBudgetUsd: 147, weeklyBudgetUsd: 635 }),
    claudeGpt: Object.freeze({ fiveHourBudgetUsd: 10, weeklyBudgetUsd: 19 }),
  }),
  // Pro quota_v3 quota USD presets
  pro: Object.freeze({
    gemini: Object.freeze({ fiveHourBudgetUsd: 45, weeklyBudgetUsd: 190 }),
    claudeGpt: Object.freeze({ fiveHourBudgetUsd: 3, weeklyBudgetUsd: 5.5 }),
  }),
});

export const DEFAULT_POOL_USD_BUDGETS = PLAN_TIER_USD_PRESETS.ultra;

export const LEGACY_DEFAULT_USD_BUDGETS = new Set([
  4, 8, 12, 17, 25, 35, 40, 50, 52, 62, 100, 105, 130, 150, 155, 160, 180, 196, 200, 204, 205, 240, 260, 300, 400, 600, 640, 680, 780, 800, 950, 1350, 2000,
]);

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

const quotaPricingIndexCache = new WeakMap();

function resolveBaseModelRates(model, pricingTable = DEFAULT_PRICING_TABLE) {
  const table = pricingTable && typeof pricingTable === "object" ? pricingTable : DEFAULT_PRICING_TABLE;
  const normalized = typeof model === "string" ? model.trim().toLowerCase() : "";
  if (!normalized || normalized === "unknown") return null;
  let index = quotaPricingIndexCache.get(table);
  if (!index) {
    const entries = [];
    for (const [rawPrefix, rates] of Object.entries(table)) {
      const prefix = String(rawPrefix || "").toLowerCase();
      if (!prefix || !rates) continue;
      entries.push([prefix, rates]);
    }
    entries.sort((a, b) => b[0].length - a[0].length);
    index = { entries, byModel: new Map() };
    quotaPricingIndexCache.set(table, index);
  }
  if (index.byModel.has(normalized)) {
    return index.byModel.get(normalized);
  }
  let matched = null;
  for (let i = 0; i < index.entries.length; i++) {
    if (normalized.startsWith(index.entries[i][0])) {
      matched = index.entries[i][1];
      break;
    }
  }
  if (index.byModel.size < 2048) {
    index.byModel.set(normalized, matched);
  }
  return matched;
}

/**
 * Compute model-family quota multiplier for Gemini models.
 */
export function getGeminiQuotaFamilyMultiplier(model) {
  const m = String(model || "").trim().toLowerCase();
  if (m.includes("neon")) return GEMINI_FAMILY_QUOTA_MULTIPLIERS.neon;
  if (m.includes("carbon") || m === "gemini-pro-orchestrator") {
    return GEMINI_FAMILY_QUOTA_MULTIPLIERS.carbon;
  }
  return GEMINI_FAMILY_QUOTA_MULTIPLIERS.default;
}

/**
 * Compute quota_v3 weighted quota USD cost for a single turn.
 * Applies QUOTA_CACHE_READ_WEIGHT (0.50) to cacheReadTokens without >200k surcharge.
 * For "gemini", applies effortTier multiplier * getGeminiQuotaFamilyMultiplier(model).
 * For "claudeGpt", effortMult = 1.0 and familyMult = 1.0 (cacheRead weight 0.50 still applies).
 */
export function getTurnQuotaCostUsd(turn, poolId = null, pricingTable = DEFAULT_PRICING_TABLE) {
  const inp = Math.max(0, Number(turn?.inputTokens) || 0);
  const cc = Math.max(0, Number(turn?.cacheCreationTokens) || 0);
  const out = Math.max(0, Number(turn?.outputTokens) || 0);
  const cr = Math.max(0, Number(turn?.cacheReadTokens) || 0);
  const hasTokenBreakdown = inp > 0 || cc > 0 || out > 0 || cr > 0;

  let baseUsd = 0;
  if (hasTokenBreakdown) {
    const r = resolveBaseModelRates(turn?.model, pricingTable);
    if (r) {
      const ccRate =
        Number.isFinite(Number(r.cacheCreation)) && Number(r.cacheCreation) >= 0
          ? Number(r.cacheCreation)
          : Number(r.input) || 0;
      baseUsd =
        (inp * (Number(r.input) || 0) +
          cc * ccRate +
          cr * (Number(r.cacheRead) || 0) * QUOTA_CACHE_READ_WEIGHT +
          out * (Number(r.output) || 0)) /
        1_000_000;
    } else {
      baseUsd = getTurnCostUsd(turn, pricingTable);
    }
  } else {
    baseUsd = Math.max(0, Number(turn?.costUsd) || 0);
  }

  if (!Number.isFinite(baseUsd) || baseUsd <= 0) return 0;
  const resolvedPoolId = poolId || resolveModelInfo(turn?.model).poolId;
  if (resolvedPoolId !== "gemini") return baseUsd;

  const tier = typeof turn?.effortTier === "string" ? turn.effortTier.trim().toLowerCase() : "";
  const effortMult =
    tier && Object.prototype.hasOwnProperty.call(GEMINI_EFFORT_QUOTA_MULTIPLIERS, tier)
      ? GEMINI_EFFORT_QUOTA_MULTIPLIERS[tier]
      : 1.0;
  const familyMult = getGeminiQuotaFamilyMultiplier(turn?.model);
  return baseUsd * effortMult * familyMult;
}

function measureRollingWindow(
  poolTurns,
  windowMs,
  nowMs,
  pricingTable,
  poolId = "gemini",
  minTurnMs = 0
) {
  const windowStart = nowMs - windowMs;
  const effectiveMinMs = Number.isFinite(minTurnMs) && minTurnMs > 0 ? minTurnMs : 0;
  let usedTokens = 0;
  let usedCostUsd = 0;
  let usedQuotaCostUsd = 0;
  let turns = 0;
  let oldestTurnMs = 0;

  for (const t of poolTurns) {
    if (
      t.createdAtMs > windowStart &&
      t.createdAtMs <= nowMs &&
      t.createdAtMs >= effectiveMinMs
    ) {
      usedTokens += Math.max(0, Number(t.totalTokens) || 0);
      usedCostUsd += getTurnCostUsd(t, pricingTable);
      usedQuotaCostUsd += getTurnQuotaCostUsd(t, poolId, pricingTable);
      turns += 1;
      if (oldestTurnMs === 0 || t.createdAtMs < oldestTurnMs) {
        oldestTurnMs = t.createdAtMs;
      }
    }
  }

  return {
    usedTokens,
    usedCostUsd,
    usedQuotaCostUsd,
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
  if (Number.isFinite(Number(input?.resetInSeconds)) && input.resetInSeconds !== "" && input.resetInSeconds !== null) {
    return new Date(nowMs + Math.max(1, Number(input.resetInSeconds)) * 1000).toISOString();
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

function maskEmailLabel(email) {
  if (typeof email !== "string") return null;
  const trimmed = email.trim();
  if (!trimmed) return null;
  const atIdx = trimmed.indexOf("@");
  if (atIdx > 0) {
    const local = trimmed.slice(0, atIdx);
    const domain = trimmed.slice(atIdx + 1);
    if (local.length <= 2) return `${local[0]}***@${domain}`;
    if (local.length <= 4) return `${local.slice(0, 2)}***@${domain}`;
    return `${local.slice(0, 3)}***${local.slice(-2)}@${domain}`;
  }
  if (trimmed.length <= 3) return "***";
  return `${trimmed.slice(0, 2)}***${trimmed.slice(-2)}`;
}

const appStorageAccountCache = new Map();

/**
 * Read-only, strictly non-secret Antigravity active account detector.
 * Reads ONLY "agy.onboarding.lastLoginUsername" from app_storage.json (cached by mtimeMs + size).
 */
export function detectActiveAntigravityAccount(opts = {}) {
  const explicitPath = opts?.appStoragePath ?? process.env.GEMIPULSE_APP_STORAGE_PATH;
  let storagePath = null;
  if (typeof explicitPath === "string") {
    storagePath = explicitPath.trim() ? explicitPath : null;
  } else {
    const candidates = resolveAntigravityAppStoragePaths({
      platform: opts?.platform || process.platform,
      env: opts?.env || process.env,
      homedir: opts?.homedir || os.homedir(),
    });
    storagePath = candidates.find((cand) => {
      try {
        return fs.statSync(cand).isFile();
      } catch {
        return false;
      }
    }) || candidates[0] || null;
  }
  if (typeof storagePath !== "string" || !storagePath.trim()) return null;
  try {
    const stat = fs.statSync(storagePath);
    if (!stat.isFile()) return null;
    const cached = appStorageAccountCache.get(storagePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.result;
    }
    const raw = fs.readFileSync(storagePath, "utf8");
    const parsed = JSON.parse(raw);
    let result = null;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rawUser = parsed["agy.onboarding.lastLoginUsername"];
      if (typeof rawUser === "string") {
        const normalized = rawUser.trim().toLowerCase();
        if (normalized) {
          const accountKey = crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 12);
          const accountLabel = maskEmailLabel(rawUser.trim());
          result = { accountKey, accountLabel };
        }
      }
    }
    if (appStorageAccountCache.size >= 32) {
      const oldest = appStorageAccountCache.keys().next().value;
      appStorageAccountCache.delete(oldest);
    }
    appStorageAccountCache.set(storagePath, { mtimeMs: stat.mtimeMs, size: stat.size, result });
    return result;
  } catch {
    return null;
  }
}

function writeQuotaConfigAtomic(configDir, config) {
  fs.mkdirSync(configDir, { recursive: true });
  const configPath = path.join(configDir, "quota_config.json");
  writeFileAtomicSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8" });
  return configPath;
}

function createDefaultPoolConfig(poolId, planTier = DEFAULT_PLAN_TIER) {
  const defaults = DEFAULT_POOL_BUDGETS[poolId] || DEFAULT_POOL_BUDGETS.gemini;
  const usdDefaults = getTierPoolBudgets(planTier, poolId);
  return {
    mode: "usage",
    fiveHour: {
      budgetTokens: defaults.fiveHourBudgetTokens,
      budgetUsd: usdDefaults.fiveHourBudgetUsd,
      budgetSource: "preset",
      customBudgetUsd: false,
      deductBy: "usd",
      anchorAt: null,
      remainingPct: null,
      resetAt: null,
    },
    weekly: {
      budgetTokens: defaults.weeklyBudgetTokens,
      budgetUsd: usdDefaults.weeklyBudgetUsd,
      budgetSource: "preset",
      customBudgetUsd: false,
      deductBy: "usd",
      anchorAt: null,
      remainingPct: null,
      resetAt: null,
    },
  };
}

function normalizePoolConfig(poolId, rawPool, planTier = DEFAULT_PLAN_TIER, opts = {}) {
  const base = createDefaultPoolConfig(poolId, planTier);
  if (!rawPool || typeof rawPool !== "object") return base;
  const isLegacyCostBasis = opts?.isLegacyCostBasis === true;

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
    const rawSource =
      winRaw?.budgetSource === "manual" ||
      winRaw?.budgetSource === "learned" ||
      winRaw?.budgetSource === "preset"
        ? winRaw.budgetSource
        : null;

    let budgetSource = "preset";
    if (isLegacyCostBasis) {
      if (rawSource === "manual" && hasBudgetUsd) {
        budgetSource = "manual";
      } else if (
        poolId === "claudeGpt" &&
        !rawSource &&
        hasBudgetUsd &&
        winRaw?.customBudgetUsd === true &&
        budgetUsdRaw !== defWin.budgetUsd &&
        !LEGACY_DEFAULT_USD_BUDGETS.has(budgetUsdRaw)
      ) {
        budgetSource = "learned";
      } else {
        // Migrate non-manual (including effort_v2 "learned" / "preset" and legacy defaults)
        // on BOTH gemini and claudeGpt cleanly to quota_v3 presets
        budgetSource = "preset";
      }
    } else if (rawSource) {
      budgetSource = hasBudgetUsd || rawSource === "preset" ? rawSource : "preset";
    } else if (
      hasBudgetUsd &&
      (winRaw?.customBudgetUsd === true ||
        (winRaw?.customBudgetUsd !== false &&
          budgetUsdRaw !== defWin.budgetUsd &&
          !LEGACY_DEFAULT_USD_BUDGETS.has(budgetUsdRaw)))
    ) {
      budgetSource = "manual";
    }

    const customBudgetUsd = budgetSource === "manual";
    const useWinBudget =
      (budgetSource === "manual" || budgetSource === "learned") && hasBudgetUsd;
    const hasCustomTokenBudget =
      Number.isFinite(budget) && budget > 0 && Math.round(budget) !== defWin.budgetTokens;
    const rem = winRaw?.remainingPct;
    const deductBy =
      winRaw?.deductBy === "tokens" ||
      (winRaw?.deductBy !== "usd" && !hasBudgetUsd && (hasCustomTokenBudget || rem != null))
        ? "tokens"
        : "usd";

    const outWin = {
      budgetTokens: Number.isFinite(budget) && budget > 0 ? Math.round(budget) : defWin.budgetTokens,
      budgetUsd: useWinBudget ? Number(budgetUsdRaw) : defWin.budgetUsd,
      budgetSource,
      customBudgetUsd,
      deductBy,
      anchorAt: typeof winRaw?.anchorAt === "string" && winRaw.anchorAt ? winRaw.anchorAt : null,
      remainingPct:
        rem !== null && rem !== undefined && Number.isFinite(Number(rem))
          ? round1(clamp(Number(rem), 0, 100))
          : null,
      resetAt: typeof winRaw?.resetAt === "string" && winRaw.resetAt ? winRaw.resetAt : null,
      ...(typeof winRaw?.anchorSource === "string" && winRaw.anchorSource.trim()
        ? { anchorSource: winRaw.anchorSource.trim() }
        : {}),
    };
    if (budgetSource === "learned") {
      if (Number.isFinite(Number(winRaw?.wlsSamples))) {
        outWin.wlsSamples = Number(winRaw.wlsSamples);
      }
      if (Number.isFinite(Number(winRaw?.wlsCumDeltaPct))) {
        outWin.wlsCumDeltaPct = Number(winRaw.wlsCumDeltaPct);
      }
      if (Number.isFinite(Number(winRaw?.wlsRmsePct))) {
        outWin.wlsRmsePct = Number(winRaw.wlsRmsePct);
      }
    }
    return outWin;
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

function createDefaultCarpoolPoolState() {
  return {
    cycleStartAt: null,
    cycleResetAt: null,
    cycleResetReason: "auto",
    manualOffsetPct: 0,
    previousCycles: [],
  };
}

export function createDefaultCarpoolConfig() {
  return {
    enabled: false,
    seats: CARPOOL_DEFAULT_SEATS,
    warnThresholdPct: round1(100 / CARPOOL_DEFAULT_SEATS),
    pools: {
      gemini: createDefaultCarpoolPoolState(),
      claudeGpt: createDefaultCarpoolPoolState(),
    },
  };
}

function normalizeCarpoolPoolState(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const cycleStartAt =
    typeof src.cycleStartAt === "string" && Number.isFinite(Date.parse(src.cycleStartAt))
      ? new Date(Date.parse(src.cycleStartAt)).toISOString()
      : null;
  const cycleResetAt =
    typeof src.cycleResetAt === "string" && Number.isFinite(Date.parse(src.cycleResetAt))
      ? new Date(Date.parse(src.cycleResetAt)).toISOString()
      : null;
  const allowedReasons = new Set([
    "auto",
    "natural_reset",
    "reset_time_shifted",
    "fraction_rebounded",
    "manual_reset",
  ]);
  const cycleResetReason = allowedReasons.has(src.cycleResetReason) ? src.cycleResetReason : "auto";
  const rawOff = Number(src.manualOffsetPct);
  const manualOffsetPct = Number.isFinite(rawOff) ? round1(clamp(rawOff, 0, 100)) : 0;
  const prevRaw = Array.isArray(src.previousCycles) ? src.previousCycles : [];
  const previousCycles = prevRaw
    .filter((item) => item && typeof item === "object")
    .slice(0, CARPOOL_MAX_PREVIOUS_CYCLES)
    .map((item) => ({
      startedAt: typeof item.startedAt === "string" ? item.startedAt : null,
      endedAt: typeof item.endedAt === "string" ? item.endedAt : null,
      resetAt: typeof item.resetAt === "string" ? item.resetAt : null,
      reason: typeof item.reason === "string" ? item.reason : "natural_reset",
      localSharePct: Number.isFinite(Number(item.localSharePct))
        ? round1(clamp(Number(item.localSharePct), 0, 100))
        : null,
      accountUsedPct: Number.isFinite(Number(item.accountUsedPct))
        ? round1(clamp(Number(item.accountUsedPct), 0, 100))
        : null,
      localQuotaCostUsd: Number.isFinite(Number(item.localQuotaCostUsd))
        ? Number(Number(item.localQuotaCostUsd).toFixed(4))
        : null,
    }));
  return {
    cycleStartAt,
    cycleResetAt,
    cycleResetReason,
    manualOffsetPct,
    previousCycles,
  };
}

export function normalizeCarpoolConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const rawSeats = Number.parseInt(String(src.seats ?? CARPOOL_DEFAULT_SEATS), 10);
  const seats = Number.isFinite(rawSeats) ? clamp(rawSeats, 2, 10) : CARPOOL_DEFAULT_SEATS;
  const rawWarn = Number(src.warnThresholdPct);
  const warnThresholdPct =
    Number.isFinite(rawWarn) && rawWarn >= 1 && rawWarn <= 100
      ? round1(rawWarn)
      : round1(100 / seats);
  return {
    enabled: Boolean(src.enabled),
    seats,
    warnThresholdPct,
    pools: {
      gemini: normalizeCarpoolPoolState(src.pools?.gemini),
      claudeGpt: normalizeCarpoolPoolState(src.pools?.claudeGpt),
    },
  };
}

function loadQuotaConfigInternal(configDir = DEFAULT_CONFIG_DIR, opts = {}) {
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

  const isLegacyCostBasis = Boolean(raw) && raw.costBasis !== QUOTA_COST_BASIS;
  let planTier = normalizePlanTier(raw?.planTier);
  let carpool = normalizeCarpoolConfig(raw?.carpool);
  let pools = {
    gemini: normalizePoolConfig("gemini", raw?.pools?.gemini, planTier, { isLegacyCostBasis }),
    claudeGpt: normalizePoolConfig("claudeGpt", raw?.pools?.claudeGpt, planTier, { isLegacyCostBasis }),
  };

  const accounts = {};
  if (raw?.accounts && typeof raw.accounts === "object" && !Array.isArray(raw.accounts)) {
    for (const [key, prof] of Object.entries(raw.accounts)) {
      if (!key || !prof || typeof prof !== "object") continue;
      const pTier = normalizePlanTier(prof.planTier);
      const profIsLegacy = isLegacyCostBasis || (prof.costBasis && prof.costBasis !== QUOTA_COST_BASIS);
      accounts[key] = {
        accountLabel: typeof prof.accountLabel === "string" ? prof.accountLabel : null,
        planTier: pTier,
        carpool: normalizeCarpoolConfig(prof.carpool),
        pools: {
          gemini: normalizePoolConfig("gemini", prof.pools?.gemini, pTier, {
            isLegacyCostBasis: Boolean(profIsLegacy),
          }),
          claudeGpt: normalizePoolConfig("claudeGpt", prof.pools?.claudeGpt, pTier, {
            isLegacyCostBasis: Boolean(profIsLegacy),
          }),
        },
        updatedAt: typeof prof.updatedAt === "string" ? prof.updatedAt : null,
        lastSeenAt: typeof prof.lastSeenAt === "string" ? prof.lastSeenAt : null,
        accountSwitchedAt:
          typeof prof.accountSwitchedAt === "string" && prof.accountSwitchedAt
            ? prof.accountSwitchedAt
            : null,
        needsCalibration: Boolean(prof.needsCalibration),
      };
    }
  }

  let activeAccountKey =
    typeof raw?.activeAccountKey === "string" && raw.activeAccountKey.trim()
      ? raw.activeAccountKey.trim()
      : null;
  let activeAccountLabel =
    typeof raw?.activeAccountLabel === "string" && raw.activeAccountLabel.trim()
      ? raw.activeAccountLabel.trim()
      : null;
  let accountSwitchedAt =
    typeof raw?.accountSwitchedAt === "string" && raw.accountSwitchedAt
      ? raw.accountSwitchedAt
      : null;
  let needsCalibration = Boolean(raw?.needsCalibration);
  let updatedAt = typeof raw?.updatedAt === "string" ? raw.updatedAt : null;
  let autoSwitched = false;
  let switchedOnDisk = false;

  const explicitAccountKey =
    typeof opts?.accountKey === "string" && opts.accountKey.trim()
      ? opts.accountKey.trim()
      : null;
  const explicitAccountLabel =
    typeof opts?.accountLabel === "string" && opts.accountLabel.trim()
      ? opts.accountLabel.trim()
      : null;
  const detectedFromStorage =
    opts?.detectAccount === false ? null : detectActiveAntigravityAccount(opts);
  const detected = explicitAccountKey
    ? {
        accountKey: explicitAccountKey,
        accountLabel:
          explicitAccountLabel ||
          accounts[explicitAccountKey]?.accountLabel ||
          (explicitAccountKey === activeAccountKey ? activeAccountLabel : null) ||
          (detectedFromStorage?.accountKey === explicitAccountKey
            ? detectedFromStorage.accountLabel
            : null),
      }
    : detectedFromStorage;
  const nowMs = Number.isFinite(opts?.nowMs) ? opts.nowMs : Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (detected) {
    if (!activeAccountKey) {
      // First detection on an existing/new config: bind cleanly without wiping anchors or setting accountSwitchedAt
      activeAccountKey = detected.accountKey;
      activeAccountLabel = detected.accountLabel;
      accounts[activeAccountKey] = {
        accountLabel: activeAccountLabel,
        planTier,
        carpool: structuredClone(carpool),
        pools: structuredClone(pools),
        updatedAt,
        lastSeenAt: nowIso,
        accountSwitchedAt,
        needsCalibration,
      };
    } else if (detected.accountKey !== activeAccountKey) {
      // Outgoing account state saved to profile map
      accounts[activeAccountKey] = {
        accountLabel: activeAccountLabel || null,
        planTier,
        carpool: structuredClone(carpool),
        pools: structuredClone(pools),
        updatedAt,
        lastSeenAt: nowIso,
        accountSwitchedAt,
        needsCalibration,
      };
      const nextProf = accounts[detected.accountKey];
      activeAccountKey = detected.accountKey;
      activeAccountLabel = detected.accountLabel;
      accountSwitchedAt = nowIso;
      autoSwitched = true;
      switchedOnDisk = true;

      if (nextProf) {
        planTier = normalizePlanTier(nextProf.planTier);
        carpool = normalizeCarpoolConfig(nextProf.carpool);
        pools = {
          gemini: normalizePoolConfig("gemini", nextProf.pools?.gemini, planTier),
          claudeGpt: normalizePoolConfig("claudeGpt", nextProf.pools?.claudeGpt, planTier),
        };
        updatedAt = nextProf.updatedAt || null;
        const profUpdatedMs = nextProf.updatedAt ? Date.parse(nextProf.updatedAt) : NaN;
        const isStaleProfile = !Number.isFinite(profUpdatedMs) || nowMs - profUpdatedMs > 15 * 60_000;
        needsCalibration = Boolean(nextProf.needsCalibration) || isStaleProfile;
        accounts[activeAccountKey] = {
          ...nextProf,
          accountLabel: activeAccountLabel,
          carpool: structuredClone(carpool),
          lastSeenAt: nowIso,
          accountSwitchedAt,
          needsCalibration,
        };
      } else {
        planTier = DEFAULT_PLAN_TIER;
        carpool = createDefaultCarpoolConfig();
        pools = {
          gemini: createDefaultPoolConfig("gemini", planTier),
          claudeGpt: createDefaultPoolConfig("claudeGpt", planTier),
        };
        updatedAt = null;
        needsCalibration = true;
        accounts[activeAccountKey] = {
          accountLabel: activeAccountLabel,
          planTier,
          carpool: structuredClone(carpool),
          pools: structuredClone(pools),
          updatedAt: null,
          lastSeenAt: nowIso,
          accountSwitchedAt,
          needsCalibration: true,
        };
      }
    } else {
      activeAccountLabel = detected.accountLabel || activeAccountLabel;
      if (!accounts[activeAccountKey]) {
        accounts[activeAccountKey] = {
          accountLabel: activeAccountLabel,
          planTier,
          carpool: structuredClone(carpool),
          pools: structuredClone(pools),
          updatedAt,
          lastSeenAt: nowIso,
          accountSwitchedAt,
          needsCalibration,
        };
      } else {
        accounts[activeAccountKey] = {
          ...accounts[activeAccountKey],
          accountLabel: activeAccountLabel,
        };
      }
    }
  }

  const pendingWeeklyResets =
    raw?.pendingWeeklyResets && typeof raw.pendingWeeklyResets === "object" && !Array.isArray(raw.pendingWeeklyResets)
      ? structuredClone(raw.pendingWeeklyResets)
      : {};
  const lastBonusResets =
    raw?.lastBonusResets && typeof raw.lastBonusResets === "object" && !Array.isArray(raw.lastBonusResets)
      ? structuredClone(raw.lastBonusResets)
      : {};

  const config = {
    version: 1,
    costBasis: QUOTA_COST_BASIS,
    planTier,
    carpool,
    activeAccountKey,
    activeAccountLabel,
    accountSwitchedAt,
    needsCalibration,
    updatedAt,
    pools,
    accounts,
    pendingWeeklyResets,
    lastBonusResets,
  };

  if (switchedOnDisk && opts?.persistAccountSwitch !== false && !opts?.dryRun) {
    writeQuotaConfigAtomic(configDir, config);
  }

  return { config, autoSwitched };
}

/**
 * Load persistent quota_config.json (or defaults if not yet created).
 */
export function loadQuotaConfig(configDir = DEFAULT_CONFIG_DIR, opts = {}) {
  return loadQuotaConfigInternal(configDir, opts).config;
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

function buildWinWlsMeta(winConfig) {
  const out = {
    budgetSource: winConfig?.budgetSource || (winConfig?.customBudgetUsd ? "manual" : "preset"),
    customBudgetUsd: winConfig?.budgetSource === "manual",
  };
  if (typeof winConfig?.anchorSource === "string" && winConfig.anchorSource.trim()) {
    out.anchorSource = winConfig.anchorSource.trim();
  }
  if (Number.isFinite(Number(winConfig?.wlsSamples))) {
    out.wlsSamples = Number(winConfig.wlsSamples);
  }
  if (Number.isFinite(Number(winConfig?.wlsCumDeltaPct))) {
    out.wlsCumDeltaPct = Number(winConfig.wlsCumDeltaPct);
  }
  if (Number.isFinite(Number(winConfig?.wlsRmsePct))) {
    out.wlsRmsePct = Number(winConfig.wlsRmsePct);
  }
  return out;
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
  const poolId = options.poolId || "gemini";
  const minTurnMs = Number(options.accountSwitchedAtMs) || 0;
  const rolling = measureRollingWindow(poolTurns, windowMs, nowMs, pricingTable, poolId, minTurnMs);
  const planTier = normalizePlanTier(options.planTier);
  const tierBudgetUsd =
    Number(options.tierBudgetUsd) > 0 ? Number(options.tierBudgetUsd) : winConfig.budgetUsd;
  const rawUsedPct = tierBudgetUsd > 0 ? (rolling.usedQuotaCostUsd / tierBudgetUsd) * 100 : 0;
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
    usedQuotaCostUsd: rolling.usedQuotaCostUsd,
    turns: rolling.turns,
    budgetTokens: winConfig.budgetTokens,
    budgetUsd: winConfig.budgetUsd,
    ...buildWinWlsMeta(winConfig),
    windowLabel,
    resetAt: null,
    resetInText: null,
  };
}

function evaluateRollingBudgetWindow(
  poolTurns,
  winConfig,
  windowMs,
  windowLabel,
  nowMs,
  pricingTable,
  options = {}
) {
  const poolId = options.poolId || "gemini";
  const minTurnMs = Number(options.accountSwitchedAtMs) || 0;
  const budgetTokens = winConfig.budgetTokens;
  const rolling = measureRollingWindow(poolTurns, windowMs, nowMs, pricingTable, poolId, minTurnMs);
  const usedPctRaw = budgetTokens > 0 ? clamp((rolling.usedTokens / budgetTokens) * 100, 0, 100) : 100;
  const remainingPct = round1(clamp(100 - usedPctRaw, 0, 100));
  const usedPct = round1(100 - remainingPct);
  const resetMs = rolling.oldestTurnMs > 0 ? rolling.oldestTurnMs + windowMs : nowMs + windowMs;

  return {
    remainingPct,
    usedPct,
    usedTokens: rolling.usedTokens,
    usedCostUsd: rolling.usedCostUsd,
    usedQuotaCostUsd: rolling.usedQuotaCostUsd,
    turns: rolling.turns,
    budgetTokens,
    budgetUsd: winConfig.budgetUsd,
    ...buildWinWlsMeta(winConfig),
    windowLabel,
    resetAt: new Date(resetMs).toISOString(),
    resetInText: formatResetIn(resetMs - nowMs),
  };
}

function isIdleWindowPlaceholder(winConfig, rawAnchorMs, rawResetMs, windowMs) {
  if (!winConfig || !Number.isFinite(rawAnchorMs) || !Number.isFinite(rawResetMs) || !(windowMs > 0)) {
    return false;
  }
  const rem = Number(winConfig.remainingPct);
  if (!Number.isFinite(rem) || rem < 99.9) return false;
  if (String(winConfig.anchorSource || "").toLowerCase().includes("swarm")) return false;
  return Math.abs(rawResetMs - rawAnchorMs - windowMs) <= 2 * 60_000;
}

/**
 * Advance an expired 5h quota window.
 * - Default (solo) mode: anchors each new 5h cycle to the earliest pool turn >= expiration.
 * - Phase-locked active mode (`options.phaseLockActive === true`, used for carpool active 5h clocks):
 *   preserves Antigravity's exact +5h00m server reset phase across active slots (matching 23/23 empirical
 *   same-day rollovers within <=1.4m), and transitions to idle/wake-up only after a completely empty
 *   5h slot (zero local turns and negligible expected teammate burn, e.g. overnight sleep).
 */
export function rollForwardFiveHourWindow(
  poolTurns,
  expiredResetMs,
  nowMs,
  windowMs = FIVE_HOUR_MS,
  minTurnMs = 0,
  options = null
) {
  const effectiveFloorMs =
    Number.isFinite(minTurnMs) && minTurnMs > 0
      ? Math.max(expiredResetMs, minTurnMs)
      : expiredResetMs;
  const postResetTimes = [];
  if (Array.isArray(poolTurns)) {
    for (const t of poolTurns) {
      const ts = Number(t?.createdAtMs);
      if (Number.isFinite(ts) && ts >= effectiveFloorMs && ts <= nowMs) {
        postResetTimes.push(ts);
      }
    }
  }
  postResetTimes.sort((a, b) => a - b);

  if (options?.phaseLockActive) {
    const isSlotActiveFn = typeof options.isSlotActiveFn === "function" ? options.isSlotActiveFn : null;
    const findWakeMsFn = typeof options.findWakeMsFn === "function" ? options.findWakeMsFn : null;
    const hasLocalInSlot = (slotStartMs, slotEndMs) => {
      for (let i = 0; i < postResetTimes.length; i++) {
        const ts = postResetTimes[i];
        if (ts >= slotEndMs) break;
        if (ts >= slotStartMs) return true;
      }
      return false;
    };
    const firstLocalAfter = (floorMs) => {
      for (let i = 0; i < postResetTimes.length; i++) {
        if (postResetTimes[i] >= floorMs) return postResetTimes[i];
      }
      return null;
    };

    let startMs = expiredResetMs;
    let endMs = startMs + windowMs;
    // Slot 1 [expiredResetMs, expiredResetMs + 5h] is immediately phase-locked after an active cycle.
    while (endMs <= nowMs) {
      const slotActive =
        hasLocalInSlot(startMs, endMs) || Boolean(isSlotActiveFn && isSlotActiveFn(startMs, endMs));
      if (slotActive) {
        startMs = endMs;
        endMs = startMs + windowMs;
      } else {
        // Entire 5h slot had 0 local turns and 0 expected teammate burn (overnight sleep) -> server went idle.
        const idleFloorMs = Math.max(endMs, effectiveFloorMs);
        const locWake = firstLocalAfter(idleFloorMs);
        const tmWake = findWakeMsFn ? findWakeMsFn(idleFloorMs, nowMs) : null;
        const candidates = [locWake, tmWake].filter((v) => Number.isFinite(v) && v >= idleFloorMs && v <= nowMs);
        if (candidates.length === 0) {
          return {
            waitingForFirstTurn: true,
            windowStartMs: idleFloorMs,
            resetMs: nowMs + windowMs,
            phaseLocked: false,
          };
        }
        const wakeStartMs = Math.min(...candidates);
        // Never allow an unconfirmed inferred teammate wake-up to prematurely expire right before nowMs.
        if (
          !Number.isFinite(locWake) &&
          Number.isFinite(tmWake) &&
          wakeStartMs === tmWake &&
          wakeStartMs + windowMs <= nowMs
        ) {
          const clampedStart = Math.max(idleFloorMs, nowMs - windowMs + 30 * 60_000);
          return {
            waitingForFirstTurn: false,
            windowStartMs: clampedStart,
            resetMs: clampedStart + windowMs,
            phaseLocked: false,
          };
        }
        startMs = wakeStartMs;
        endMs = startMs + windowMs;
      }
    }
    return {
      waitingForFirstTurn: false,
      windowStartMs: startMs,
      resetMs: endMs,
      phaseLocked: true,
    };
  }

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
    windowStartMs: Math.max(cursorMs, effectiveFloorMs),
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
  const poolId = usageOptions.poolId || "gemini";
  const minTurnMs = Number(usageOptions.accountSwitchedAtMs) || 0;
  const budgetTokens = winConfig.budgetTokens;
  const budgetSource = winConfig.budgetSource || (winConfig.customBudgetUsd ? "manual" : "preset");
  const effectiveBudgetUsd =
    (budgetSource === "manual" || budgetSource === "learned") && Number(winConfig.budgetUsd) > 0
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

  const idlePlaceholder = isIdleWindowPlaceholder(winConfig, rawAnchorMs, rawResetMs, windowMs);
  const refinedResetMs =
    !idlePlaceholder &&
    Number.isFinite(Number(usageOptions.refinedResetMs)) &&
    Number(usageOptions.refinedResetMs) > rawAnchorMs
      ? Number(usageOptions.refinedResetMs)
      : rawResetMs;

  let effectiveAnchorMs = rawAnchorMs;
  let effectiveBaseRemaining = clamp(winConfig.remainingPct, 0, 100);
  let effectiveResetMs = refinedResetMs;
  let rolledOverFiveHour = false;
  let rolledOverWeekly = false;
  let waitingForFirstTurn = false;
  let phaseLockedRollover = false;

  // Idle 100% placeholder (e.g. OCR saw "100% · 5h 0m" or "100% · 7d 0h" while idle):
  // timer does not start until the first post-anchor turn (or teammate wake-up in carpool mode).
  if (idlePlaceholder) {
    const floorMs = minTurnMs > 0 ? Math.max(rawAnchorMs, minTurnMs) : rawAnchorMs;
    let firstTurnMs = Infinity;
    for (const t of poolTurns) {
      const ts = Number(t?.createdAtMs);
      if (Number.isFinite(ts) && ts > floorMs && ts <= nowMs && ts < firstTurnMs) {
        firstTurnMs = ts;
      }
    }
    const tmWakeMs =
      windowMs === FIVE_HOUR_MS && typeof usageOptions.findWakeMsFn === "function"
        ? usageOptions.findWakeMsFn(floorMs, nowMs)
        : null;
    const hasLocalTurn = Number.isFinite(firstTurnMs);
    const hasTmWake = Number.isFinite(tmWakeMs) && tmWakeMs > floorMs && tmWakeMs <= nowMs;
    if (!hasLocalTurn && !hasTmWake) {
      waitingForFirstTurn = true;
      effectiveBaseRemaining = 100;
      effectiveResetMs = nowMs + windowMs;
    } else {
      let startMs = hasLocalTurn && hasTmWake ? Math.min(firstTurnMs, tmWakeMs) : hasLocalTurn ? firstTurnMs : tmWakeMs;
      if (!hasLocalTurn && hasTmWake && startMs + windowMs <= nowMs) {
        startMs = Math.max(floorMs, nowMs - windowMs + 30 * 60_000);
      }
      effectiveAnchorMs = startMs;
      effectiveBaseRemaining = 100;
      effectiveResetMs = startMs + windowMs;
      if (windowMs === FIVE_HOUR_MS) {
        rolledOverFiveHour = true;
        if (nowMs >= effectiveResetMs) {
          const rolled = rollForwardFiveHourWindow(
            poolTurns,
            effectiveResetMs,
            nowMs,
            windowMs,
            minTurnMs,
            usageOptions.phaseLockActive
              ? {
                  phaseLockActive: true,
                  isSlotActiveFn: usageOptions.isSlotActiveFn,
                  findWakeMsFn: usageOptions.findWakeMsFn,
                }
              : null
          );
          waitingForFirstTurn = rolled.waitingForFirstTurn;
          effectiveAnchorMs = rolled.windowStartMs;
          effectiveBaseRemaining = 100;
          effectiveResetMs = rolled.resetMs;
          phaseLockedRollover = Boolean(rolled.phaseLocked);
        }
      } else {
        rolledOverWeekly = true;
        if (nowMs >= effectiveResetMs) {
          let cycleStartMs = effectiveResetMs;
          let nextResetMs = effectiveResetMs + windowMs;
          while (nextResetMs <= nowMs) {
            cycleStartMs = nextResetMs;
            nextResetMs += windowMs;
          }
          effectiveAnchorMs = cycleStartMs;
          effectiveResetMs = nextResetMs;
        }
      }
    }
  } else if (nowMs >= effectiveResetMs) {
    // Auto-reset whenever the calibrated resetAt boundary has passed.
    if (windowMs === FIVE_HOUR_MS) {
      const rolled = rollForwardFiveHourWindow(
        poolTurns,
        effectiveResetMs,
        nowMs,
        windowMs,
        minTurnMs,
        usageOptions.phaseLockActive
          ? {
              phaseLockActive: true,
              isSlotActiveFn: usageOptions.isSlotActiveFn,
              findWakeMsFn: usageOptions.findWakeMsFn,
            }
          : null
      );
      rolledOverFiveHour = true;
      waitingForFirstTurn = rolled.waitingForFirstTurn;
      effectiveAnchorMs = rolled.windowStartMs;
      effectiveBaseRemaining = 100;
      effectiveResetMs = rolled.resetMs;
      phaseLockedRollover = Boolean(rolled.phaseLocked);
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
  let incrementalQuotaCostUsd = 0;
  let turnsSinceAnchor = 0;
  if (!waitingForFirstTurn) {
    const inclusiveStart = rolledOverFiveHour || rolledOverWeekly;
    for (const t of poolTurns) {
      if (minTurnMs > 0 && t.createdAtMs < minTurnMs) continue;
      const inSpan = inclusiveStart
        ? t.createdAtMs >= effectiveAnchorMs && t.createdAtMs <= nowMs
        : t.createdAtMs > effectiveAnchorMs && t.createdAtMs <= nowMs;
      if (inSpan) {
        turnsSinceAnchor += 1;
        incrementalTokens += Math.max(0, Number(t.totalTokens) || 0);
        incrementalCostUsd += getTurnCostUsd(t, pricingTable);
        incrementalQuotaCostUsd += getTurnQuotaCostUsd(t, poolId, pricingTable);
      }
    }
  }

  const useTokens = winConfig.deductBy === "tokens";
  const incrementalPct = useTokens
    ? (budgetTokens > 0 ? (incrementalTokens / budgetTokens) * 100 : 0)
    : (effectiveBudgetUsd > 0 ? (incrementalQuotaCostUsd / effectiveBudgetUsd) * 100 : 0);
  const remainingPct = waitingForFirstTurn
    ? 100
    : round1(clamp(effectiveBaseRemaining - incrementalPct, 0, 100));
  const usedPct = round1(100 - remainingPct);
  const rolling = measureRollingWindow(
    poolTurns,
    windowMs,
    nowMs,
    pricingTable,
    poolId,
    minTurnMs
  );

  const anchorAgeMs = waitingForFirstTurn ? 0 : Math.max(0, nowMs - effectiveAnchorMs);
  const hoursSinceAnchor = Number((anchorAgeMs / 3600_000).toFixed(2));
  const costSinceAnchorUsd = Number(incrementalCostUsd.toFixed(4));
  const quotaCostSinceAnchorUsd = Number(incrementalQuotaCostUsd.toFixed(4));
  const dropThresholdPct =
    windowMs === FIVE_HOUR_MS ? DRIFT_SYNC_FIVE_HOUR_DROP_PCT : DRIFT_SYNC_WEEKLY_DROP_PCT;
  const ageDriftHit = anchorAgeMs >= DRIFT_SYNC_MAX_AGE_MS && turnsSinceAnchor > 0;
  const dropDriftHit = incrementalPct >= dropThresholdPct;
  const needsCalibrationFlag = Boolean(usageOptions.needsCalibration);
  const needsSync = waitingForFirstTurn
    ? needsCalibrationFlag
    : needsCalibrationFlag || ageDriftHit || dropDriftHit;
  const syncHintReason = !needsSync
    ? null
    : needsCalibrationFlag
      ? "account_switch"
      : dropDriftHit
        ? "spend"
        : "age";

  return {
    remainingPct,
    usedPct,
    usedTokens: rolling.usedTokens,
    usedCostUsd: rolling.usedCostUsd,
    usedQuotaCostUsd: rolling.usedQuotaCostUsd,
    turns: rolling.turns,
    turnsSinceAnchor,
    costSinceAnchorUsd,
    quotaCostSinceAnchorUsd,
    estimatedDropPct: Number(incrementalPct.toFixed(2)),
    hoursSinceAnchor,
    needsSync,
    syncHintReason,
    anchoredAtRemainingPct: effectiveBaseRemaining,
    budgetTokens,
    budgetUsd: effectiveBudgetUsd,
    ...buildWinWlsMeta(winConfig),
    calibratedAt: new Date(effectiveAnchorMs).toISOString(),
    actualCalibratedAt: new Date(rawAnchorMs).toISOString(),
    rolledOver: rolledOverFiveHour || rolledOverWeekly,
    ...(phaseLockedRollover ? { phaseLockedRollover: true } : {}),
    stale: waitingForFirstTurn ? false : anchorAgeMs > STALE_CALIBRATION_MS,
    waitingForFirstTurn,
    windowLabel,
    resetAt: new Date(effectiveResetMs).toISOString(),
    resetInText: waitingForFirstTurn
      ? (windowMs === FIVE_HOUR_MS ? "5h 0m" : "7d 0h")
      : formatResetIn(effectiveResetMs - nowMs),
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
  const poolId = usageOptions.poolId || "gemini";
  const minTurnMs = Number(usageOptions.accountSwitchedAtMs) || 0;
  const rolling = measureRollingWindow(poolTurns, windowMs, nowMs, pricingTable, poolId, minTurnMs);
  const { _hasExplicitUsedTokens, ...rest } = snapWin;
  return {
    ...rest,
    ...buildWinWlsMeta(winConfig),
    usedTokens: _hasExplicitUsedTokens ? rest.usedTokens : rolling.usedTokens,
    usedCostUsd: rest.usedCostUsd !== null ? rest.usedCostUsd : rolling.usedCostUsd,
    usedQuotaCostUsd: rolling.usedQuotaCostUsd,
    turns: rest.turns !== null ? rest.turns : rolling.turns,
    windowLabel,
  };
}

function computePoolBurnForecast(
  poolTurns,
  fiveHour,
  weekly,
  tierBudgets,
  nowMs,
  pricingTable,
  options = {}
) {
  const poolId = options.poolId || "gemini";
  const minTurnMs = Number(options.accountSwitchedAtMs) || 0;
  // After an account switch / fresh 100% calibration with 0 turns since anchor, ignore pre-anchor turns from the previous account.
  const freshFullAnchorMs =
    fiveHour?.calibratedAt &&
    fiveHour?.anchoredAtRemainingPct === 100 &&
    fiveHour?.turnsSinceAnchor === 0
      ? Date.parse(fiveHour.calibratedAt)
      : NaN;
  const anchorCutoffMs = Number.isFinite(freshFullAnchorMs) ? freshFullAnchorMs : 0;
  const floorCutoffMs = Math.max(anchorCutoffMs, minTurnMs);
  const oneHourStart = Math.max(nowMs - 3600_000, floorCutoffMs);
  const fiveHourStart = Math.max(nowMs - FIVE_HOUR_MS, floorCutoffMs);
  let cost1h = 0;
  let cost5h = 0;
  let oldest5hMs = 0;

  for (const t of poolTurns) {
    if (minTurnMs > 0 && t.createdAtMs < minTurnMs) continue;
    if (t.createdAtMs > fiveHourStart && t.createdAtMs <= nowMs) {
      const c = getTurnQuotaCostUsd(t, poolId, pricingTable);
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

function attachBurnForecast(poolObj, poolTurns, tierBudgets, nowMs, pricingTable, options = {}) {
  const forecast = computePoolBurnForecast(
    poolTurns,
    poolObj.fiveHour,
    poolObj.weekly,
    tierBudgets,
    nowMs,
    pricingTable,
    { poolId: poolObj.id, accountSwitchedAtMs: options.accountSwitchedAtMs }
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
    .replace(/(?<![a-zA-Z])[s§](?=\s*(?:days?|d|天|日)\b)/g, "5")
    .replace(/(?<![a-zA-Z])B(?=\s*(?:hours?|hrs?|h|minutes?|mins?|m|小时|分)\b)/g, "8")
    .trim();
}

/**
 * Detect and heal OCR-truncated weekly reset durations where the leading "<N>d" was dropped
 * (e.g. "5d 15h" misread as "15h"), causing candidateResetMs to fall an integer number of days
 * earlier than refResetMs in the same active weekly cycle while remainingPct did not rebound.
 */
function repairOcrMissingDaysWeeklyResetMs(candidateResetMs, refResetMs, anchorMs) {
  if (
    !Number.isFinite(candidateResetMs) ||
    !Number.isFinite(refResetMs) ||
    !Number.isFinite(anchorMs)
  ) {
    return null;
  }
  if (refResetMs <= anchorMs + CARPOOL_RESET_SHIFT_TOLERANCE_MS) return null;
  if (candidateResetMs <= anchorMs) return null;
  const diffMs = refResetMs - candidateResetMs;
  if (diffMs < 20 * 3600_000 || diffMs > 6.5 * 86400_000) return null;
  // Truncated duration from anchor only carries hours/minutes (or <36h)
  if (candidateResetMs - anchorMs > 36 * 3600_000) return null;
  const missingDays = Math.round(diffMs / 86400_000);
  if (missingDays < 1 || missingDays > 6) return null;
  const repairedMs = candidateResetMs + missingDays * 86400_000;
  if (Math.abs(repairedMs - refResetMs) <= CARPOOL_RESET_SHIFT_TOLERANCE_MS) {
    return repairedMs;
  }
  return null;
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

function buildWindowTrajectorySamples(
  poolTurns,
  winObj,
  winConfig,
  windowMs,
  sourceMode,
  nowMs,
  pricingTable,
  poolId = "gemini",
  minTurnMs = 0
) {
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
    if (minTurnMs > 0 && ts < minTurnMs) continue;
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
        : budgetDenom > 0 ? (getTurnQuotaCostUsd(t, poolId, pricingTable) / budgetDenom) * 100 : 0;
      totalBurnPct += delta;
    }
    const endRem = winObj.remainingPct ?? winObj.estimatedRemainingPct ?? 100;
    baseRemaining = clamp(endRem + totalBurnPct, 0, 100);
  }

  const samples = [];
  if (sourceMode === "calibrated" && Number.isFinite(startMs) && !inclusiveStart) {
    samples.push({ tMs: startMs, pct: baseRemaining });
  }

  const extraTeammateDropPct =
    sourceMode === "calibrated"
      ? Math.max(0, Number(winObj.inferredTeammateDropPct || 0)) +
        Math.max(0, Number(winObj.projectedTeammateDropPct || 0))
      : 0;
  const trajSpanMs = Math.max(1, nowMs - startMs);

  let runningPct = baseRemaining;
  for (const t of cycleTurns) {
    const deltaPct = useTokens
      ? budgetDenom > 0 ? (Math.max(0, Number(t.totalTokens) || 0) / budgetDenom) * 100 : 0
      : budgetDenom > 0 ? (getTurnQuotaCostUsd(t, poolId, pricingTable) / budgetDenom) * 100 : 0;
    runningPct = clamp(runningPct - deltaPct, 0, 100);
    const elapsedFrac =
      extraTeammateDropPct > 0 ? clamp((t.createdAtMs - startMs) / trajSpanMs, 0, 1) : 0;
    const adjPct =
      extraTeammateDropPct > 0
        ? clamp(runningPct - extraTeammateDropPct * elapsedFrac, 0, 100)
        : runningPct;
    const prev = samples[samples.length - 1];
    if (prev && prev.tMs === t.createdAtMs) {
      prev.pct = adjPct;
    } else {
      samples.push({ tMs: t.createdAtMs, pct: adjPct });
    }
  }
  if (extraTeammateDropPct > 0 && samples.length >= 1) {
    const lastSample = samples[samples.length - 1];
    const finalRem = Number.isFinite(Number(winObj.remainingPct))
      ? clamp(Number(winObj.remainingPct), 0, 100)
      : clamp(runningPct - extraTeammateDropPct, 0, 100);
    if (nowMs > lastSample.tMs + 60_000) {
      samples.push({ tMs: nowMs, pct: finalRem });
    } else if (nowMs >= lastSample.tMs) {
      lastSample.pct = finalRem;
    }
  }

  return samples;
}

function attachWindowRunwaysAndTrust(
  poolObj,
  poolTurns,
  poolConfig,
  nowMs,
  pricingTable,
  minTurnMs = 0
) {
  const fiveHourSamples = buildWindowTrajectorySamples(
    poolTurns,
    poolObj.fiveHour,
    poolConfig?.fiveHour,
    FIVE_HOUR_MS,
    poolObj.sourceMode,
    nowMs,
    pricingTable,
    poolObj.id,
    minTurnMs
  );
  const weeklySamples = buildWindowTrajectorySamples(
    poolTurns,
    poolObj.weekly,
    poolConfig?.weekly,
    WEEKLY_MS,
    poolObj.sourceMode,
    nowMs,
    pricingTable,
    poolObj.id,
    minTurnMs
  );

  let anchorAgeMs = null;
  let isStale = false;
  if (poolObj.sourceMode === "calibrated") {
    const candidates = [
      poolObj.fiveHour?.actualCalibratedAt ? Date.parse(poolObj.fiveHour.actualCalibratedAt) : NaN,
      poolObj.weekly?.actualCalibratedAt ? Date.parse(poolObj.weekly.actualCalibratedAt) : NaN,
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
      ? {
          ...poolObj.fiveHour,
          runway: computeRunwayRegression(fiveHourSamples),
          pace: computeWindowPace(poolObj.fiveHour, FIVE_HOUR_MS, nowMs, "5小时"),
        }
      : poolObj.fiveHour,
    weekly: poolObj.weekly
      ? {
          ...poolObj.weekly,
          runway: computeRunwayRegression(weeklySamples),
          pace: computeWindowPace(poolObj.weekly, WEEKLY_MS, nowMs, "7天"),
        }
      : poolObj.weekly,
    trustMeta: {
      mode:
        poolObj.fiveHour?.anchorSource === "mgy_passive" ||
        poolObj.weekly?.anchorSource === "mgy_passive"
          ? "mgy_live_sync"
          : "local_estimate",
      tolerancePp:
        poolObj.fiveHour?.anchorSource === "mgy_passive" ||
        poolObj.weekly?.anchorSource === "mgy_passive"
          ? 0.2
          : 2,
      labelZh:
        poolObj.fiveHour?.anchorSource === "mgy_passive" ||
        poolObj.weekly?.anchorSource === "mgy_passive"
          ? "mgy 实时对齐 ±0.1%"
          : "本地估算 ±1~2%",
      anchorAgeMs,
      isStale,
    },
  };
}

/**
 * Compute time-based uniform pace cursor metrics for a 5h or 7d quota window.
 * Returns null when window is idle/waiting for first turn or lacks a valid future resetAt.
 */
export function computeWindowPace(winObj, windowMs, nowMs = Date.now(), windowLabel = null) {
  if (!winObj || typeof winObj !== "object" || winObj.waitingForFirstTurn) {
    return null;
  }
  const rawRem =
    winObj.remainingPct !== null && winObj.remainingPct !== undefined
      ? Number(winObj.remainingPct)
      : winObj.estimatedRemainingPct !== null && winObj.estimatedRemainingPct !== undefined
        ? Number(winObj.estimatedRemainingPct)
        : NaN;
  if (!Number.isFinite(rawRem) || !winObj.resetAt) return null;
  const resetMs = Date.parse(winObj.resetAt);
  if (!Number.isFinite(resetMs) || !Number.isFinite(windowMs) || windowMs <= 0) return null;
  const remainingMs = resetMs - nowMs;
  if (remainingMs <= 0 || remainingMs > windowMs + 5 * 60_000) return null;

  const actualRemainingPct = round1(clamp(rawRem, 0, 100));
  const expectedRemainingPct = round1(clamp((remainingMs / windowMs) * 100, 0, 100));
  const deltaPct = round1(actualRemainingPct - expectedRemainingPct);
  const status = deltaPct < -1.5 ? "fast" : deltaPct > 1.5 ? "ahead" : "steady";
  const label = status === "fast" ? "消耗偏快" : status === "ahead" ? "节奏充裕" : "匀速正常";
  const resolvedWinLabel = windowLabel || (windowMs <= FIVE_HOUR_MS + 60_000 ? "5小时" : "7天");

  return {
    actualRemainingPct,
    expectedRemainingPct,
    usedPct: round1(clamp(100 - actualRemainingPct, 0, 100)),
    expectedUsedPct: round1(clamp(100 - expectedRemainingPct, 0, 100)),
    deltaPct,
    isOver: status === "fast",
    status,
    label,
    windowLabel: resolvedWinLabel,
  };
}

/**
 * Evaluate 15-minute same-cycle sudden quota drop anomalies (including carpool teammate spikes)
 * and recently confirmed early weekly bonus resets.
 */
export function evaluateQuotaDropAnomaly(pools = [], prevState = {}, options = {}) {
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const windowMs = Number.isFinite(Number(options.windowMs)) ? Number(options.windowMs) : ANOMALY_WINDOW_MS;
  const retentionMs = Math.max(windowMs + 5 * 60_000, ANOMALY_RING_RETENTION_MS);
  const cooldownMs = Number.isFinite(Number(options.cooldownMs)) ? Number(options.cooldownMs) : ANOMALY_COOLDOWN_MS;
  const fiveHourDropThreshold = Number.isFinite(Number(options.fiveHourDropThresholdPct))
    ? Number(options.fiveHourDropThresholdPct)
    : ANOMALY_FIVE_HOUR_DROP_PCT;
  const weeklyDropThreshold = Number.isFinite(Number(options.weeklyDropThresholdPct))
    ? Number(options.weeklyDropThresholdPct)
    : ANOMALY_WEEKLY_DROP_PCT;
  const teammate5hThreshold = Number.isFinite(Number(options.teammate5hDropThresholdPct))
    ? Number(options.teammate5hDropThresholdPct)
    : ANOMALY_CARPOOL_TEAMMATE_5H_DROP_PCT;
  const teammate7dThreshold = Number.isFinite(Number(options.teammate7dDropThresholdPct))
    ? Number(options.teammate7dDropThresholdPct)
    : ANOMALY_CARPOOL_TEAMMATE_7D_DROP_PCT;

  const prevRings = prevState?.rings && typeof prevState.rings === "object" ? prevState.rings : {};
  const prevCooldowns = prevState?.cooldowns && typeof prevState.cooldowns === "object" ? prevState.cooldowns : {};
  const nextRings = {};
  const nextCooldowns = { ...prevCooldowns };
  const anomalies = [];
  const triggeredAnomalies = [];
  const bonusResets = [];
  const triggeredBonusResets = [];

  for (const pool of Array.isArray(pools) ? pools : []) {
    if (!pool?.id) continue;
    const isCalOrSnap = pool.sourceMode === "calibrated" || pool.sourceMode === "snapshot";
    const carpoolEnabled = Boolean(pool.carpool?.enabled);

    // Surface confirmed early weekly bonus reset (if within TTL)
    const br = pool.bonusReset;
    if (br && br.confirmedAt) {
      const brMs = Date.parse(br.confirmedAt);
      if (Number.isFinite(brMs) && nowMs - brMs >= 0 && nowMs - brMs <= BONUS_RESET_BANNER_TTL_MS) {
        const brKey = `bonus:${pool.id}:${br.newResetAt || br.confirmedAt}`;
        const alreadyNotified = Number(prevCooldowns[brKey] || 0) > 0;
        const item = {
          poolId: pool.id,
          poolName: pool.name || pool.id,
          confirmedAt: br.confirmedAt,
          prevResetAt: br.prevResetAt || null,
          newResetAt: br.newResetAt || null,
          triggered: !alreadyNotified,
          message: `🎉 ${pool.name || pool.id} 周池检测到提前福利重置`,
        };
        bonusResets.push(item);
        if (!alreadyNotified) {
          triggeredBonusResets.push(item);
          nextCooldowns[brKey] = nowMs;
        }
      }
    }

    if (!isCalOrSnap) continue;

    for (const [winKey, winLabel, dropThreshold, tmThreshold] of [
      ["fiveHour", "5H", fiveHourDropThreshold, teammate5hThreshold],
      ["weekly", "周池", weeklyDropThreshold, teammate7dThreshold],
    ]) {
      const w = pool[winKey];
      if (!w || w.waitingForFirstTurn || w.remainingPct === null || w.remainingPct === undefined) continue;
      const curRem = Number(w.remainingPct);
      const curResetMs = w.resetAt ? Date.parse(w.resetAt) : NaN;
      if (!Number.isFinite(curRem) || !Number.isFinite(curResetMs)) continue;

      const curLocalCostUsd = Math.max(0, Number(w.usedCostUsd || 0));
      const budgetUsd = Number(w.budgetUsd || w.estimatedBudgetUsd || 0);
      const ringKey = `${pool.id}:${winKey}`;
      const existing = Array.isArray(prevRings[ringKey]) ? prevRings[ringKey] : [];
      const pruned = existing.filter(
        (s) =>
          s &&
          Number.isFinite(s.tsMs) &&
          nowMs - s.tsMs >= 0 &&
          nowMs - s.tsMs <= retentionMs
      );

      // Find largest same-cycle drop over the last 15 minutes
      let bestDrop = 0;
      let bestBaseline = null;
      for (const s of pruned) {
        if (nowMs - s.tsMs > windowMs) continue;
        if (!Number.isFinite(s.resetMs) || Math.abs(s.resetMs - curResetMs) > 15 * 60_000) continue;
        const drop = s.remainingPct - curRem;
        if (drop > bestDrop) {
          bestDrop = drop;
          bestBaseline = s;
        }
      }

      const lastSample = pruned[pruned.length - 1];
      const shouldAppend =
        !lastSample ||
        nowMs - lastSample.tsMs >= 15_000 ||
        Math.abs(lastSample.remainingPct - curRem) >= 0.1 ||
        Math.abs((lastSample.resetMs || 0) - curResetMs) > 60_000;
      const nextRing = shouldAppend
        ? [
            ...pruned,
            {
              tsMs: nowMs,
              remainingPct: round1(curRem),
              resetMs: curResetMs,
              localCostUsd: curLocalCostUsd,
            },
          ].slice(-40)
        : pruned;
      nextRings[ringKey] = nextRing;

      if (!bestBaseline || bestDrop <= 0.1) continue;

      const deltaLocalUsd = Math.max(0, curLocalCostUsd - Number(bestBaseline.localCostUsd || 0));
      const localDropPct = budgetUsd > 0 ? round1((deltaLocalUsd / budgetUsd) * 100) : 0;
      const teammateDropPct = carpoolEnabled ? round1(Math.max(0, bestDrop - localDropPct)) : 0;
      const dropRounded = round1(bestDrop);
      const elapsedMin = Math.max(1, Math.round((nowMs - bestBaseline.tsMs) / 60_000));

      const isGlobalSuddenDrop = dropRounded >= dropThreshold;
      const isTeammateSpike =
        carpoolEnabled &&
        teammateDropPct >= tmThreshold &&
        dropRounded >= tmThreshold &&
        teammateDropPct >= dropRounded * 0.55;

      if (!isGlobalSuddenDrop && !isTeammateSpike) continue;

      const cause = isTeammateSpike ? "teammate_spike" : "sudden_drop";
      const cdKey = `anom:${pool.id}:${winKey}:${cause}`;
      const lastFiredMs = Number(prevCooldowns[cdKey] || 0);
      const triggered = lastFiredMs <= 0 || nowMs - lastFiredMs >= cooldownMs;
      if (triggered) {
        nextCooldowns[cdKey] = nowMs;
      }

      const poolShort = pool.id === "claudeGpt" ? "Claude+GPT" : "Gemini";
      const message = isTeammateSpike
        ? `🚗 车友 ${elapsedMin}m 内猛耗 ${poolShort} ${winLabel} -${teammateDropPct.toFixed(1)}%（总降 -${dropRounded.toFixed(1)}%，余 ${round1(curRem).toFixed(1)}%）`
        : `⚡ ${poolShort} ${winLabel} ${elapsedMin}m 内突降 -${dropRounded.toFixed(1)}%（当前余 ${round1(curRem).toFixed(1)}%）`;

      const item = {
        poolId: pool.id,
        poolName: pool.name || poolShort,
        window: winKey,
        windowLabel: winLabel,
        cause,
        dropPct: dropRounded,
        localDropPct,
        teammateDropPct,
        remainingPct: round1(curRem),
        elapsedMin,
        triggered,
        message,
        detectedAt: new Date(nowMs).toISOString(),
      };
      anomalies.push(item);
      if (triggered) {
        triggeredAnomalies.push(item);
      }
    }
  }

  return {
    anomalies,
    triggeredAnomalies,
    bonusResets,
    triggeredBonusResets,
    nextState: {
      rings: nextRings,
      cooldowns: nextCooldowns,
    },
  };
}

function detectPossibleAccountSwitchOrReset(
  poolObj,
  poolTurns,
  poolConfig,
  nowMs,
  pricingTable,
  minTurnMs = 0
) {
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
        if (!Number.isFinite(ts) || ts > nowMs) return false;
        if (minTurnMs > 0 && ts < minTurnMs) return false;
        return rolledOver ? ts >= effAnchorMs : ts > effAnchorMs;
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
          ? ((useTokens
              ? Math.max(0, Number(t.totalTokens) || 0)
              : getTurnQuotaCostUsd(t, poolObj.id, pricingTable)) /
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
 * Compute adaptive percent-based drift sync metadata across pools.
 */
export function computeDriftSyncMeta(pools = [], config = {}, nowMs = Date.now()) {
  let maxElapsedMs = 0;
  let totalTurnsSinceAnchor = 0;
  let max5hDropPct = 0;
  let maxWeeklyDropPct = 0;
  let maxProjectedTeammateDropPct = 0;
  let costSinceLastSyncUsd = 0;
  let quotaCostSinceLastSyncUsd = 0;

  for (const p of Array.isArray(pools) ? pools : []) {
    if (!p || p.sourceMode !== "calibrated") continue;
    for (const [winKey, w] of [
      ["fiveHour", p.fiveHour],
      ["weekly", p.weekly],
    ]) {
      if (!w || w.waitingForFirstTurn) continue;
      const anchorMs = w.calibratedAt ? Date.parse(w.calibratedAt) : NaN;
      if (Number.isFinite(anchorMs)) {
        maxElapsedMs = Math.max(maxElapsedMs, Math.max(0, nowMs - anchorMs));
      }
      totalTurnsSinceAnchor += Number(w.turnsSinceAnchor || 0);
      const drop = Number(
        w.estimatedDropPct ?? Math.max(0, (w.anchoredAtRemainingPct ?? 100) - (w.remainingPct ?? 100))
      );
      if (winKey === "fiveHour") max5hDropPct = Math.max(max5hDropPct, drop);
      else maxWeeklyDropPct = Math.max(maxWeeklyDropPct, drop);
      maxProjectedTeammateDropPct = Math.max(
        maxProjectedTeammateDropPct,
        Number(w.projectedTeammateDropPct || 0)
      );
      costSinceLastSyncUsd = Math.max(costSinceLastSyncUsd, Number(w.costSinceAnchorUsd || 0));
      quotaCostSinceLastSyncUsd = Math.max(
        quotaCostSinceLastSyncUsd,
        Number(w.quotaCostSinceAnchorUsd || 0)
      );
    }
  }

  const needsCalibration = Boolean(config?.needsCalibration);
  const ageTrigger =
    maxElapsedMs >= DRIFT_SYNC_MAX_AGE_MS &&
    (totalTurnsSinceAnchor > 0 || maxProjectedTeammateDropPct >= CARPOOL_PASSIVE_5H_TEAMMATE_NOISE_PCT);
  const fiveHourTrigger = max5hDropPct >= DRIFT_SYNC_FIVE_HOUR_DROP_PCT;
  const weeklyTrigger = maxWeeklyDropPct >= DRIFT_SYNC_WEEKLY_DROP_PCT;
  const syncRecommended = Boolean(
    needsCalibration || ageTrigger || fiveHourTrigger || weeklyTrigger
  );
  const reason = !syncRecommended
    ? null
    : needsCalibration
      ? "account_switch"
      : fiveHourTrigger || weeklyTrigger
        ? "spend"
        : "age";

  return {
    syncRecommended,
    reason,
    needsCalibration,
    elapsedMs: maxElapsedMs,
    turnsSinceAnchor: totalTurnsSinceAnchor,
    max5hDropPct: Number(max5hDropPct.toFixed(2)),
    maxWeeklyDropPct: Number(maxWeeklyDropPct.toFixed(2)),
    maxEstimatedDropPct: Number(Math.max(max5hDropPct, maxWeeklyDropPct).toFixed(2)),
    costSinceLastSyncUsd: Number(costSinceLastSyncUsd.toFixed(4)),
    quotaCostSinceLastSyncUsd: Number(quotaCostSinceLastSyncUsd.toFixed(4)),
  };
}

const dynamicWlsMemo = new Map();
const MAX_DYNAMIC_WLS_MEMO = 128;

function getDynamicEwlsForWindow({
  configDir,
  histStat,
  historyEntriesRef,
  planTier,
  accountKey,
  poolId,
  winKey,
  nowMs,
  tierBudgetUsd,
  poolTurns,
  minTelemetryTurnMs,
  accountSwitchedAtMs,
  pricingTable,
  carpoolEnabled = false,
}) {
  if (!histStat || histStat.size <= 0) return null;
  if (!historyEntriesRef.loaded) {
    historyEntriesRef.entries = loadCalibrationHistory(configDir);
    historyEntriesRef.loaded = true;
  }
  const maxHistCapMs = historyEntriesRef.entries.length > 0
    ? historyEntriesRef.entries[historyEntriesRef.entries.length - 1].capturedAtMs
    : 0;
  const preHistFp = getPoolPreTimestampFingerprint(poolTurns, poolId, pricingTable, maxHistCapMs);
  const nowBucket = Math.floor(nowMs / 300_000);
  const memoKey = [
    path.resolve(configDir),
    histStat.mtimeMs,
    histStat.size,
    accountKey || "",
    planTier,
    QUOTA_COST_BASIS,
    poolId,
    winKey,
    accountSwitchedAtMs || 0,
    getPricingTableKey(pricingTable),
    preHistFp,
    nowBucket,
    carpoolEnabled ? 1 : 0,
  ].join("|");

  if (dynamicWlsMemo.has(memoKey)) {
    return dynamicWlsMemo.get(memoKey);
  }
  let res =
    historyEntriesRef.entries.length > 0
      ? computeEwlsBudgetUsd(historyEntriesRef.entries, {
          planTier,
          accountKey,
          poolId,
          windowKey: winKey,
          nowMs,
          tierBudgetUsd,
          poolTurns,
          minTelemetryTurnMs,
          accountSwitchedAtMs,
          pricingTable,
          carpoolEnabled,
        })
      : null;
  if (!res && carpoolEnabled && winKey === "weekly" && historyEntriesRef.entries.length > 0) {
    res = computeEwlsBudgetUsd(historyEntriesRef.entries, {
      planTier,
      accountKey,
      poolId,
      windowKey: winKey,
      nowMs,
      maxAgeDays: CARPOOL_WEEKLY_FALLBACK_MAX_AGE_DAYS,
      tierBudgetUsd,
      poolTurns,
      minTelemetryTurnMs,
      accountSwitchedAtMs,
      pricingTable,
      carpoolEnabled,
    });
  }
  if (dynamicWlsMemo.size >= MAX_DYNAMIC_WLS_MEMO) {
    const oldest = dynamicWlsMemo.keys().next().value;
    dynamicWlsMemo.delete(oldest);
  }
  dynamicWlsMemo.set(memoKey, res);
  return res;
}

const passiveAnchorMemo = new Map();
const MAX_PASSIVE_ANCHOR_MEMO = 64;

/**
 * Opportunistically apply a passive Gemini 5h anchor from swarm(models) output
 * when the Gemini pool is already calibrated, not pending calibration, post-switch,
 * and strictly newer than the active anchor by >30s.
 */
export function tryApplyPassivePool5hAnchor(poolId, configDir, anchor, allTurns = [], options = {}) {
  const targetPoolId = poolId === "claudeGpt" ? "claudeGpt" : "gemini";
  if (!anchor || typeof anchor !== "object" || !configDir || typeof configDir !== "string") {
    return false;
  }
  const capturedAtMs = Number.isFinite(anchor.capturedAtMs)
    ? anchor.capturedAtMs
    : Date.parse(anchor.capturedAt || "");
  const remainingPct = Number(anchor.remainingPct);
  const resetMs = Date.parse(anchor.resetAt || "");
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  if (
    !Number.isFinite(capturedAtMs) ||
    capturedAtMs <= 0 ||
    capturedAtMs > nowMs + 60_000 ||
    !Number.isFinite(remainingPct) ||
    remainingPct < 0 ||
    remainingPct > 100 ||
    !Number.isFinite(resetMs) ||
    resetMs <= capturedAtMs ||
    resetMs - capturedAtMs > FIVE_HOUR_MS + 5 * 60_000
  ) {
    return false;
  }

  let cfgMtimeMs = 0;
  let cfgSize = 0;
  if (!options.config) {
    try {
      const st = fs.statSync(path.join(configDir, "quota_config.json"));
      if (st.isFile()) {
        cfgMtimeMs = st.mtimeMs;
        cfgSize = st.size;
      }
    } catch {
      cfgMtimeMs = 0;
      cfgSize = 0;
    }
  }
  const resetIso = new Date(resetMs).toISOString();
  const memoKey = !options.config
    ? [
        targetPoolId,
        path.resolve(configDir),
        cfgMtimeMs,
        cfgSize,
        capturedAtMs,
        remainingPct,
        resetIso,
        options.accountKey || "",
        options.appStoragePath || "",
      ].join("|")
    : null;
  if (memoKey && passiveAnchorMemo.has(memoKey)) {
    return passiveAnchorMemo.get(memoKey);
  }
  const cacheSkip = () => {
    if (memoKey) {
      if (passiveAnchorMemo.size >= MAX_PASSIVE_ANCHOR_MEMO) {
        const oldest = passiveAnchorMemo.keys().next().value;
        passiveAnchorMemo.delete(oldest);
      }
      passiveAnchorMemo.set(memoKey, false);
    }
    return false;
  };

  let cfg = options.config || null;
  if (!cfg) {
    cfg = loadQuotaConfigInternal(configDir, {
      nowMs,
      appStoragePath: options.appStoragePath,
      detectAccount: options.detectAccount,
      accountKey: options.accountKey,
      accountLabel: options.accountLabel,
      persistAccountSwitch: false,
    }).config;
  }
  if (!cfg || cfg.pools?.[targetPoolId]?.mode !== "calibrated" || cfg.needsCalibration) {
    return cacheSkip();
  }
  const acctSwitchedMs = cfg.accountSwitchedAt ? Date.parse(cfg.accountSwitchedAt) : 0;
  if (Number.isFinite(acctSwitchedMs) && acctSwitchedMs > 0 && capturedAtMs < acctSwitchedMs) {
    return cacheSkip();
  }
  const p5 = cfg.pools?.[targetPoolId]?.fiveHour;
  const currentAnchorMs = p5?.anchorAt ? Date.parse(p5.anchorAt) : 0;
  const effCurrentAnchorMs = Number.isFinite(currentAnchorMs) && currentAnchorMs > 0 ? currentAnchorMs : 0;
  if (capturedAtMs <= effCurrentAnchorMs + 30_000) {
    return cacheSkip();
  }
  // Avoid spamming idle 100% Claude+GPT snapshots when both current and incoming are 100% idle
  const currentRem = p5?.remainingPct;
  if (
    targetPoolId === "claudeGpt" &&
    remainingPct >= 99.9 &&
    (currentRem === null || currentRem === undefined || Number(currentRem) >= 99.9)
  ) {
    return cacheSkip();
  }
  // Same-cycle monotonicity guard: quota cannot regenerate mid-cycle
  const currentResetMs = p5?.resetAt ? Date.parse(p5.resetAt) : NaN;
  if (
    Number.isFinite(currentResetMs) &&
    Math.abs(resetMs - currentResetMs) <= 20 * 60_000 &&
    Number.isFinite(Number(currentRem)) &&
    remainingPct > Number(currentRem)
  ) {
    return cacheSkip();
  }

  try {
    const res = calibrateQuota(
      {
        pools: {
          [targetPoolId]: {
            mode: "calibrated",
            fiveHour: {
              remainingPct,
              resetAt: resetIso,
              anchorAt: new Date(capturedAtMs).toISOString(),
            },
          },
        },
        source: "swarm_models_passive",
      },
      {
        configDir,
        nowMs: capturedAtMs,
        allTurns: Array.isArray(allTurns) ? allTurns : [],
        pricingTable: options.pricingTable,
        appStoragePath: options.appStoragePath,
        detectAccount: options.detectAccount,
        accountKey: cfg.activeAccountKey || options.accountKey,
        accountLabel: cfg.activeAccountLabel || options.accountLabel,
      }
    );
    const applied = Boolean(res && !res.deduplicated);
    if (!applied) return cacheSkip();
    return true;
  } catch {
    return cacheSkip();
  }
}

export function tryApplyPassiveGemini5hAnchor(configDir, anchor, allTurns = [], options = {}) {
  return tryApplyPassivePool5hAnchor("gemini", configDir, anchor, allTurns, options);
}

export function tryApplyPassiveClaude5hAnchor(configDir, anchor, allTurns = [], options = {}) {
  return tryApplyPassivePool5hAnchor("claudeGpt", configDir, anchor, allTurns, options);
}

const mgyCalibrationFileCache = new Map();
const mgyPassiveApplyMemo = new Map();
const MAX_MGY_PASSIVE_MEMO = 64;

/**
 * Resolve default path to Multigravity (mgy)'s non-secret local quota_calibration.json.
 * Only auto-discovers ~/.multigravity/quota_calibration.json when running against the real
 * DEFAULT_CONFIG_DIR (so isolated temp-dir tests never accidentally pick up host files).
 */
export function resolveDefaultMgyCalibrationPath(configDir = DEFAULT_CONFIG_DIR, options = {}) {
  if (options.mgySync === false || options.mgyCalibrationPath === false || options.mgyCalibrationPath === null) {
    return null;
  }
  if (typeof options.mgyCalibrationPath === "string" && options.mgyCalibrationPath.trim()) {
    return options.mgyCalibrationPath.trim();
  }
  if (typeof process.env.GEMIPULSE_MGY_CALIBRATION_PATH === "string" && process.env.GEMIPULSE_MGY_CALIBRATION_PATH.trim()) {
    return process.env.GEMIPULSE_MGY_CALIBRATION_PATH.trim();
  }
  try {
    if (path.resolve(String(configDir || "")) !== path.resolve(DEFAULT_CONFIG_DIR)) {
      return null;
    }
  } catch {
    return null;
  }
  return path.join(os.homedir(), ".multigravity", "quota_calibration.json");
}

/**
 * Pure read-only parser for Multigravity (mgy) ~/.multigravity/quota_calibration.json.
 * Reads ONLY non-secret 4-pool remaining fractions and exact reset timestamps.
 */
export function readMgyCalibrationFile(filePath, options = {}) {
  if (!filePath || typeof filePath !== "string") return null;
  let stat;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size <= 2 || stat.size > 512 * 1024) return null;
  } catch {
    return null;
  }

  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const capturedAtMs = Math.min(Math.round(stat.mtimeMs), nowMs);
  if (!Number.isFinite(capturedAtMs) || capturedAtMs <= 0) return null;

  let parsed = null;
  const cached = mgyCalibrationFileCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    parsed = cached.parsed;
  } else {
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {
      return null;
    }
    if (mgyCalibrationFileCache.size >= 16) {
      const oldest = mgyCalibrationFileCache.keys().next().value;
      mgyCalibrationFileCache.delete(oldest);
    }
    mgyCalibrationFileCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, parsed });
  }

  const entries = parsed?.entries;
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) return null;

  const byEmail = new Map();
  for (const [rawKey, val] of Object.entries(entries)) {
    if (!val || typeof val !== "object") continue;
    const sepIdx = rawKey.lastIndexOf("|");
    if (sepIdx <= 0) continue;
    const emailLower = rawKey.slice(0, sepIdx).trim().toLowerCase();
    const bucketKey = rawKey.slice(sepIdx + 1).trim().toLowerCase();
    if (!emailLower || !bucketKey) continue;
    if (!byEmail.has(emailLower)) byEmail.set(emailLower, {});
    byEmail.get(emailLower)[bucketKey] = val;
  }
  if (byEmail.size === 0) return null;

  const targetAccountKey =
    typeof options.accountKey === "string" && options.accountKey.trim()
      ? options.accountKey.trim().toLowerCase()
      : null;
  const targetAccountLabel =
    typeof options.accountLabel === "string" && options.accountLabel.trim()
      ? options.accountLabel.trim().toLowerCase()
      : null;

  let matchedEmail = null;
  let matchedBuckets = null;
  if (targetAccountKey) {
    for (const [emailLower, buckets] of byEmail.entries()) {
      const key = crypto.createHash("sha256").update(emailLower).digest("hex").slice(0, 12);
      if (key === targetAccountKey || emailLower === targetAccountKey) {
        matchedEmail = emailLower;
        matchedBuckets = buckets;
        break;
      }
    }
  }
  if (!matchedBuckets && targetAccountLabel) {
    for (const [emailLower, buckets] of byEmail.entries()) {
      const masked = maskEmailLabel(emailLower).toLowerCase();
      if (emailLower === targetAccountLabel || masked === targetAccountLabel) {
        matchedEmail = emailLower;
        matchedBuckets = buckets;
        break;
      }
    }
  }
  if (!matchedBuckets && !targetAccountKey && !targetAccountLabel && byEmail.size === 1) {
    const [onlyEmail, onlyBuckets] = byEmail.entries().next().value;
    matchedEmail = onlyEmail;
    matchedBuckets = onlyBuckets;
  }
  if (!matchedBuckets) return null;

  const mapBucket = (raw, windowMs) => {
    if (!raw || typeof raw !== "object") return null;
    const rawFrac = Number(raw.last_fraction);
    if (!Number.isFinite(rawFrac) || rawFrac < 0 || rawFrac > 1.001) return null;
    const clampedFrac = clamp(rawFrac, 0, 1);
    const remainingPct = round1(clampedFrac * 100);
    const rawResetMs = Number(raw.last_reset_ms);
    if (Number.isFinite(rawResetMs) && rawResetMs > 0) {
      if (rawResetMs <= capturedAtMs - 60_000 || rawResetMs > capturedAtMs + windowMs + 10 * 60_000) {
        return null;
      }
      return {
        remainingPct,
        rawFraction: clampedFrac,
        resetMs: Math.round(rawResetMs),
        resetAt: new Date(Math.round(rawResetMs)).toISOString(),
        idleReady: false,
      };
    }
    if (clampedFrac >= 0.999) {
      const idleResetMs = capturedAtMs + windowMs;
      return {
        remainingPct: 100,
        rawFraction: 1,
        resetMs: idleResetMs,
        resetAt: new Date(idleResetMs).toISOString(),
        idleReady: true,
      };
    }
    return null;
  };

  const pools = {};
  const g5 = mapBucket(matchedBuckets.gemini_5h, FIVE_HOUR_MS);
  const g7 = mapBucket(matchedBuckets.gemini_weekly, WEEKLY_MS);
  if (g5 || g7) {
    pools.gemini = {
      ...(g5 ? { fiveHour: g5 } : {}),
      ...(g7 ? { weekly: g7 } : {}),
    };
  }
  const c5 = mapBucket(matchedBuckets.claude_5h, FIVE_HOUR_MS);
  const c7 = mapBucket(matchedBuckets.claude_weekly, WEEKLY_MS);
  if (c5 || c7) {
    pools.claudeGpt = {
      ...(c5 ? { fiveHour: c5 } : {}),
      ...(c7 ? { weekly: c7 } : {}),
    };
  }
  if (Object.keys(pools).length === 0) return null;

  return {
    filePath,
    email: matchedEmail,
    accountKey: crypto.createHash("sha256").update(matchedEmail).digest("hex").slice(0, 12),
    capturedAtMs,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    pools,
  };
}

/**
 * Guard weekly cycle calibration against transient upstream shard flaps (e.g. cached 100% + future resetTime
 * that rolls back within LS cache TTL): require early forward weekly reset shifts (>2h shift while >2h before
 * current cycle reset; avoids false holds when upgrading from hour-floored OCR to exact-second mgy) to persist
 * across EARLY_WEEKLY_RESET_CONFIRM_MS (6 minutes) before committing.
 */
export function evaluateWeeklyResetDebounce(poolId, incomingResetMs, prevResetMs, nowMs, pendingMap = {}) {
  const map = pendingMap && typeof pendingMap === "object" ? pendingMap : {};
  const isEarlyForwardShift =
    Number.isFinite(incomingResetMs) &&
    Number.isFinite(prevResetMs) &&
    prevResetMs > 0 &&
    incomingResetMs - prevResetMs > WEEKLY_RESET_SHIFT_MIN_MS &&
    nowMs < prevResetMs - EARLY_WEEKLY_RESET_LEAD_MS;

  if (isEarlyForwardShift) {
    const prevPend = map[poolId];
    const samePending =
      prevPend &&
      Number.isFinite(prevPend.resetMs) &&
      Number.isFinite(prevPend.firstSeenMs) &&
      Math.abs(prevPend.resetMs - incomingResetMs) <= EARLY_WEEKLY_RESET_MATCH_TOL_MS;
    if (!samePending) {
      map[poolId] = { resetMs: incomingResetMs, firstSeenMs: nowMs };
      return { allow: false, pending: true, bonusResetConfirmed: false, stateChanged: true, rolledBack: false };
    }
    if (nowMs - prevPend.firstSeenMs < EARLY_WEEKLY_RESET_CONFIRM_MS) {
      return { allow: false, pending: true, bonusResetConfirmed: false, stateChanged: false, rolledBack: false };
    }
    delete map[poolId];
    return { allow: true, pending: false, bonusResetConfirmed: true, stateChanged: true, rolledBack: false };
  }

  if (map[poolId]) {
    delete map[poolId];
    return { allow: true, pending: false, bonusResetConfirmed: false, stateChanged: true, rolledBack: true };
  }
  return { allow: true, pending: false, bonusResetConfirmed: false, stateChanged: false, rolledBack: false };
}

/**
 * Opportunistically apply high-precision 4-pool quota anchors from Multigravity (mgy)'s
 * non-secret local quota_calibration.json, with 6-minute early weekly reset debounce.
 */
export function tryApplyMgyPassiveCalibration(configDir, allTurns = [], options = {}) {
  if (!configDir || typeof configDir !== "string" || options.dryRun || options.mgySync === false) {
    return false;
  }
  const mgyPath = resolveDefaultMgyCalibrationPath(configDir, options);
  if (!mgyPath) return false;

  let mgyStat;
  try {
    mgyStat = fs.statSync(mgyPath);
    if (!mgyStat.isFile()) return false;
  } catch {
    return false;
  }

  let cfgMtimeMs = 0;
  let cfgSize = 0;
  if (!options.config) {
    try {
      const st = fs.statSync(path.join(configDir, "quota_config.json"));
      if (st.isFile()) {
        cfgMtimeMs = st.mtimeMs;
        cfgSize = st.size;
      }
    } catch {
      cfgMtimeMs = 0;
      cfgSize = 0;
    }
  }

  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const memoKey = !options.config
    ? [
        path.resolve(configDir),
        cfgMtimeMs,
        cfgSize,
        mgyPath,
        mgyStat.mtimeMs,
        mgyStat.size,
        options.accountKey || "",
        Math.floor(nowMs / 60_000),
      ].join("|")
    : null;
  if (memoKey && mgyPassiveApplyMemo.has(memoKey)) {
    return mgyPassiveApplyMemo.get(memoKey);
  }
  const cacheResult = (val) => {
    if (memoKey) {
      if (mgyPassiveApplyMemo.size >= MAX_MGY_PASSIVE_MEMO) {
        const oldest = mgyPassiveApplyMemo.keys().next().value;
        mgyPassiveApplyMemo.delete(oldest);
      }
      mgyPassiveApplyMemo.set(memoKey, val);
    }
    return val;
  };

  let cfg = options.config || null;
  if (!cfg) {
    cfg = loadQuotaConfigInternal(configDir, {
      nowMs,
      appStoragePath: options.appStoragePath,
      detectAccount: options.detectAccount,
      accountKey: options.accountKey,
      accountLabel: options.accountLabel,
      persistAccountSwitch: false,
    }).config;
  }
  if (!cfg) return cacheResult(false);

  const mgyData = readMgyCalibrationFile(mgyPath, {
    nowMs,
    accountKey: cfg.activeAccountKey || options.accountKey || null,
    accountLabel: cfg.activeAccountLabel || options.accountLabel || null,
  });
  if (!mgyData) return cacheResult(false);

  const capturedAtMs = mgyData.capturedAtMs;
  const acctSwitchedMs = cfg.accountSwitchedAt ? Date.parse(cfg.accountSwitchedAt) : 0;
  if (Number.isFinite(acctSwitchedMs) && acctSwitchedMs > 0 && capturedAtMs < acctSwitchedMs) {
    return cacheResult(false);
  }

  const pendingMap = { ...(cfg.pendingWeeklyResets || {}) };
  const bonusMap = { ...(cfg.lastBonusResets || {}) };
  let debounceStateChanged = false;
  let bonusConfirmedAny = false;
  const poolsToApply = {};
  let shouldRecordHistory = false;

  for (const poolId of ["gemini", "claudeGpt"]) {
    const srcPool = mgyData.pools[poolId];
    if (!srcPool) continue;
    const curPool = cfg.pools?.[poolId];
    const isCurrentlyCalibrated = curPool?.mode === "calibrated" && !cfg.needsCalibration;
    const nextPoolPayload = { mode: "calibrated" };
    let poolHasUpdate = false;

    for (const [winKey, winMs] of [
      ["fiveHour", FIVE_HOUR_MS],
      ["weekly", WEEKLY_MS],
    ]) {
      const inc = srcPool[winKey];
      if (!inc) continue;
      const curWin = curPool?.[winKey];
      const curAnchorMs = curWin?.anchorAt ? Date.parse(curWin.anchorAt) : 0;
      const effCurAnchorMs = Number.isFinite(curAnchorMs) && curAnchorMs > 0 ? curAnchorMs : 0;
      const curRem = curWin?.remainingPct;
      const curResetMs = curWin?.resetAt ? Date.parse(curWin.resetAt) : NaN;
      const curIsMgy = curWin?.anchorSource === "mgy_passive";

      // Guard against stale mgy file older than our newer anchor (allow upgrade within 60s when upgrading from non-mgy)
      if (isCurrentlyCalibrated) {
        if (curIsMgy && capturedAtMs <= effCurAnchorMs + 15_000) continue;
        if (!curIsMgy && capturedAtMs + 60_000 < effCurAnchorMs) continue;
      }

      // Skip unchanged idle 100% windows when already calibrated at 100%
      if (
        isCurrentlyCalibrated &&
        inc.idleReady &&
        curRem !== null &&
        curRem !== undefined &&
        Number(curRem) >= 99.9 &&
        curIsMgy
      ) {
        continue;
      }

      // Apply 6-minute weekly reset debounce against transient upstream shard flaps
      if (winKey === "weekly" && isCurrentlyCalibrated && !inc.idleReady && Number.isFinite(curResetMs)) {
        const deb = evaluateWeeklyResetDebounce(poolId, inc.resetMs, curResetMs, nowMs, pendingMap);
        if (deb.stateChanged) debounceStateChanged = true;
        if (!deb.allow) {
          continue;
        }
        if (deb.bonusResetConfirmed) {
          bonusConfirmedAny = true;
          bonusMap[poolId] = {
            confirmedAt: new Date(nowMs).toISOString(),
            prevResetAt: new Date(curResetMs).toISOString(),
            newResetAt: inc.resetAt,
          };
          shouldRecordHistory = true;
        }
      }

      const pctDiff =
        curRem !== null && curRem !== undefined && Number.isFinite(Number(curRem))
          ? Math.abs(inc.remainingPct - Number(curRem))
          : Infinity;
      const resetDiffMs = Number.isFinite(curResetMs) ? Math.abs(inc.resetMs - curResetMs) : Infinity;

      // Skip no-op updates if already mgy-synced with identical reading & reset within 5m
      if (
        isCurrentlyCalibrated &&
        curIsMgy &&
        pctDiff < 0.05 &&
        resetDiffMs <= 30_000 &&
        capturedAtMs - effCurAnchorMs < 5 * 60_000
      ) {
        continue;
      }

      nextPoolPayload[winKey] = {
        remainingPct: inc.remainingPct,
        resetAt: inc.resetAt,
        anchorAt: new Date(capturedAtMs).toISOString(),
      };
      poolHasUpdate = true;

      if (
        !isCurrentlyCalibrated ||
        !curIsMgy ||
        pctDiff >= 0.5 ||
        resetDiffMs > 2 * 60_000 ||
        capturedAtMs - effCurAnchorMs >= 15 * 60_000
      ) {
        shouldRecordHistory = true;
      }
    }

    if (poolHasUpdate) {
      poolsToApply[poolId] = nextPoolPayload;
    }
  }

  if (Object.keys(poolsToApply).length === 0) {
    if (debounceStateChanged) {
      try {
        cfg.pendingWeeklyResets = pendingMap;
        cfg.lastBonusResets = bonusMap;
        writeQuotaConfigAtomic(configDir, cfg);
      } catch {
        // non-fatal
      }
    }
    return cacheResult(false);
  }

  try {
    const res = calibrateQuota(
      {
        pools: poolsToApply,
        source: "mgy_passive",
        pendingWeeklyResets: pendingMap,
        lastBonusResets: bonusMap,
      },
      {
        configDir,
        nowMs: capturedAtMs,
        allTurns: Array.isArray(allTurns) ? allTurns : [],
        pricingTable: options.pricingTable,
        appStoragePath: options.appStoragePath,
        detectAccount: options.detectAccount,
        accountKey: cfg.activeAccountKey || options.accountKey,
        accountLabel: cfg.activeAccountLabel || options.accountLabel,
        skipHistory: !shouldRecordHistory,
      }
    );
    const applied = Boolean(res && !res.deduplicated) || bonusConfirmedAny;
    return cacheResult(applied);
  } catch {
    return cacheResult(false);
  }
}

/**
 * Compute current quota status for every model pool using usage, calibrated, budget, or snapshot mode.
 */
export function computeQuotaPools(allTurns = [], options = {}) {
  const configDir = options.configDir || DEFAULT_CONFIG_DIR;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();

  let config;
  let autoSwitched = false;
  if (options.config) {
    config = options.config;
  } else {
    const loaded = loadQuotaConfigInternal(configDir, {
      nowMs,
      appStoragePath: options.appStoragePath,
      detectAccount: options.detectAccount,
      accountKey: options.accountKey,
      accountLabel: options.accountLabel,
      persistAccountSwitch: options.persistAccountSwitch,
      dryRun: options.dryRun,
    });
    config = loaded.config;
    autoSwitched = loaded.autoSwitched;
  }

  const pricingTable = options.pricingTable || loadPricingTable(configDir);
  const passiveAnchor = options.passiveGemini5hAnchor || options.snapshot?.latestSwarmGemini5hQuota || null;
  const passiveClaudeAnchor = options.passiveClaude5hAnchor || options.snapshot?.latestSwarmClaude5hQuota || null;
  let passiveUpdated = false;
  if (!options.config && !options.dryRun && options.passiveSync !== false) {
    if (
      tryApplyMgyPassiveCalibration(configDir, allTurns, {
        nowMs,
        config,
        pricingTable,
        appStoragePath: options.appStoragePath,
        detectAccount: options.detectAccount,
        accountKey: options.accountKey,
        accountLabel: options.accountLabel,
        mgyCalibrationPath: options.mgyCalibrationPath,
        mgySync: options.mgySync,
      })
    ) {
      passiveUpdated = true;
    }
    if (
      passiveAnchor &&
      tryApplyPassiveGemini5hAnchor(configDir, passiveAnchor, allTurns, {
        nowMs,
        config: passiveUpdated ? undefined : config,
        pricingTable,
        appStoragePath: options.appStoragePath,
        detectAccount: options.detectAccount,
        accountKey: options.accountKey,
        accountLabel: options.accountLabel,
      })
    ) {
      passiveUpdated = true;
    }
    if (
      passiveClaudeAnchor &&
      tryApplyPassiveClaude5hAnchor(configDir, passiveClaudeAnchor, allTurns, {
        nowMs,
        config: passiveUpdated ? undefined : config,
        pricingTable,
        appStoragePath: options.appStoragePath,
        detectAccount: options.detectAccount,
        accountKey: options.accountKey,
        accountLabel: options.accountLabel,
      })
    ) {
      passiveUpdated = true;
    }
  }
  if (passiveUpdated) {
    const reloaded = loadQuotaConfigInternal(configDir, {
      nowMs,
      appStoragePath: options.appStoragePath,
      detectAccount: options.detectAccount,
      accountKey: options.accountKey,
      accountLabel: options.accountLabel,
      persistAccountSwitch: false,
    });
    config = reloaded.config;
  }

  const accountSwitchedAtMs = config.accountSwitchedAt ? Date.parse(config.accountSwitchedAt) : 0;
  const minTurnMs = Number.isFinite(accountSwitchedAtMs) && accountSwitchedAtMs > 0 ? accountSwitchedAtMs : 0;

  const snapshotMap =
    options.snapshotMap !== undefined
      ? options.snapshotMap
      : loadQuotaSnapshot(configDir, nowMs);

  const { turnsByPool, minTelemetryTurnMs: effMinTelemetryTurnMs } = getOrUpdateTurnsByPool(
    allTurns,
    minTurnMs,
    pricingTable
  );

  let histStat = null;
  if (
    Array.isArray(allTurns) &&
    allTurns.length > 0 &&
    !config.needsCalibration &&
    options.skipDynamicWls !== true &&
    typeof configDir === "string" &&
    configDir
  ) {
    try {
      const st = fs.statSync(path.join(configDir, CALIBRATION_HISTORY_FILENAME));
      if (st.isFile() && st.size > 0) histStat = st;
    } catch {
      histStat = null;
    }
  }
  const historyEntriesRef = { loaded: false, entries: [] };

  const planTier = normalizePlanTier(config.planTier);
  const carpoolConfig = normalizeCarpoolConfig(config.carpool);
  const carpoolEnabled = Boolean(carpoolConfig.enabled);
  const accountMeta = {
    key: config.activeAccountKey || null,
    label: config.activeAccountLabel || null,
    switchedAt: config.accountSwitchedAt || null,
    autoSwitched: Boolean(autoSwitched),
    needsCalibration: Boolean(config.needsCalibration),
  };

  const poolResults = listPools().map((poolDef) => {
    const poolTurns = turnsByPool[poolDef.id] || [];
    const basePoolConfig = config.pools[poolDef.id] || createDefaultPoolConfig(poolDef.id, planTier);
    const tierBudgets = getTierPoolBudgets(planTier, poolDef.id);
    const poolConfig = {
      ...basePoolConfig,
      fiveHour: { ...basePoolConfig.fiveHour },
      weekly: { ...basePoolConfig.weekly },
    };

    let weeklyContaminatedSpansSkipped = 0;
    let weeklyWlsCleanSamples = 0;
    if (histStat && poolConfig.mode === "calibrated") {
      for (const [winKey, tierField] of [
        ["fiveHour", "fiveHourBudgetUsd"],
        ["weekly", "weeklyBudgetUsd"],
      ]) {
        const winCfg = poolConfig[winKey];
        const winSource = winCfg?.budgetSource || (winCfg?.customBudgetUsd ? "manual" : "preset");
        if (winSource !== "manual") {
          const ewls = getDynamicEwlsForWindow({
            configDir,
            histStat,
            historyEntriesRef,
            planTier,
            accountKey: config.activeAccountKey || null,
            poolId: poolDef.id,
            winKey,
            nowMs,
            tierBudgetUsd: tierBudgets[tierField],
            poolTurns,
            minTelemetryTurnMs: effMinTelemetryTurnMs,
            accountSwitchedAtMs: minTurnMs,
            pricingTable,
            carpoolEnabled,
          });
          if (ewls) {
            winCfg.budgetUsd = ewls.budgetUsd;
            winCfg.budgetSource = "learned";
            winCfg.customBudgetUsd = false;
            winCfg.wlsSamples = ewls.sampleCount;
            winCfg.wlsCumDeltaPct = ewls.totalDeltaPct;
            winCfg.wlsRmsePct = ewls.rmsePct;
            if (winKey === "weekly") {
              weeklyContaminatedSpansSkipped = Number(ewls.contaminatedSpansSkipped) || 0;
              weeklyWlsCleanSamples = Number(ewls.sampleCount) || 0;
            }
          }
        }
      }
    }
    if (
      (carpoolEnabled || histStat) &&
      !config.needsCalibration &&
      !historyEntriesRef.loaded &&
      typeof configDir === "string" &&
      configDir
    ) {
      historyEntriesRef.entries = loadCalibrationHistory(configDir);
      historyEntriesRef.loaded = true;
    }
    const baseWindowOpts = {
      planTier,
      poolId: poolDef.id,
      accountSwitchedAtMs: minTurnMs,
      needsCalibration: Boolean(config.needsCalibration),
    };
    let precomputedCarpoolModel = null;
    if (carpoolEnabled && poolConfig.mode === "calibrated" && !config.needsCalibration) {
      const fiveHourBudgetForModel = Number(poolConfig.fiveHour?.budgetUsd || tierBudgets.fiveHourBudgetUsd || 0);
      const weeklyBudgetForModel = Number(poolConfig.weekly?.budgetUsd || tierBudgets.weeklyBudgetUsd || 0);
      if (fiveHourBudgetForModel > 0 && weeklyBudgetForModel > 0) {
        precomputedCarpoolModel = getMemoizedCarpoolTeammateModel({
          configDir,
          histStat,
          historyEntries: historyEntriesRef.entries,
          planTier,
          accountKey: config.activeAccountKey || null,
          poolId: poolDef.id,
          fiveHourBudgetUsd: fiveHourBudgetForModel,
          weeklyBudgetUsd: weeklyBudgetForModel,
          poolTurns,
          pricingTable,
          minTurnMs,
          nowMs,
          tzOffsetMin: options.tzOffsetMin,
        });
      }
    }
    const refinedWeeklyResetMs =
      poolConfig.mode === "calibrated" && poolConfig.weekly?.resetAt && poolConfig.weekly?.anchorAt
        ? poolConfig.weekly.anchorSource === "mgy_passive"
          ? Date.parse(poolConfig.weekly.resetAt)
          : refineWeeklyResetMsFromHistory({
              rawResetMs: Date.parse(poolConfig.weekly.resetAt),
              rawAnchorMs: Date.parse(poolConfig.weekly.anchorAt),
              remainingPct: poolConfig.weekly.remainingPct,
              historyEntries: historyEntriesRef.entries,
              poolId: poolDef.id,
              planTier,
              accountKey: config.activeAccountKey || null,
              previousCycleResetAt: carpoolConfig.pools?.[poolDef.id]?.previousCycles?.[0]?.resetAt || null,
              minTurnMs,
            })
        : null;
    const fiveHourUsageOpts = {
      ...baseWindowOpts,
      tierBudgetUsd: tierBudgets.fiveHourBudgetUsd,
      ...(carpoolEnabled && poolConfig.mode === "calibrated"
        ? {
            phaseLockActive: true,
            isSlotActiveFn: precomputedCarpoolModel?.active
              ? (slotStartMs, slotEndMs) =>
                  integrateCarpoolTeammatePp5h(
                    precomputedCarpoolModel,
                    slotStartMs,
                    slotEndMs,
                    options.tzOffsetMin
                  ) >= 0.5
              : null,
            findWakeMsFn: precomputedCarpoolModel?.active
              ? (floorMs, endMs) =>
                  findCarpoolTeammateWakeMs(
                    precomputedCarpoolModel,
                    floorMs,
                    endMs,
                    1.5,
                    options.tzOffsetMin
                  )
              : null,
          }
        : {}),
    };
    const weeklyUsageOpts = {
      ...baseWindowOpts,
      tierBudgetUsd: tierBudgets.weeklyBudgetUsd,
      ...(Number.isFinite(refinedWeeklyResetMs) ? { refinedResetMs: refinedWeeklyResetMs } : {}),
    };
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
          costBasis: QUOTA_COST_BASIS,
          account: accountMeta,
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
        pricingTable,
        { accountSwitchedAtMs: minTurnMs }
      );
    } else if (poolConfig.mode === "calibrated") {
      poolResult = attachBurnForecast(
        {
          id: poolDef.id,
          name: poolDef.name,
          modelsLabel: poolDef.modelsLabel,
          sourceMode: "calibrated",
          planTier,
          costBasis: QUOTA_COST_BASIS,
          account: accountMeta,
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
        pricingTable,
        { accountSwitchedAtMs: minTurnMs }
      );
    } else if (poolConfig.mode === "budget") {
      poolResult = attachBurnForecast(
        {
          id: poolDef.id,
          name: poolDef.name,
          modelsLabel: poolDef.modelsLabel,
          sourceMode: "budget",
          planTier,
          costBasis: QUOTA_COST_BASIS,
          account: accountMeta,
          fiveHour: evaluateRollingBudgetWindow(
            poolTurns,
            poolConfig.fiveHour,
            FIVE_HOUR_MS,
            "5h",
            nowMs,
            pricingTable,
            fiveHourUsageOpts
          ),
          weekly: evaluateRollingBudgetWindow(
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
        pricingTable,
        { accountSwitchedAtMs: minTurnMs }
      );
    } else {
      poolResult = attachBurnForecast(
        {
          id: poolDef.id,
          name: poolDef.name,
          modelsLabel: poolDef.modelsLabel,
          sourceMode: "usage",
          planTier,
          costBasis: QUOTA_COST_BASIS,
          account: accountMeta,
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
        pricingTable,
        { accountSwitchedAtMs: minTurnMs }
      );
    }

    if (carpoolEnabled && poolResult.sourceMode === "calibrated") {
      const passive5hResult = poolResult.weekly
        ? applyCarpoolPassive5hTeammateWeeklyDeduction({
            poolId: poolDef.id,
            poolResult,
            poolConfig,
            poolTurns,
            historyEntries: historyEntriesRef.entries,
            planTier,
            accountKey: config.activeAccountKey || null,
            nowMs,
            pricingTable,
            minTurnMs,
          })
        : null;
      applyCarpoolTeammateProjection({
        poolId: poolDef.id,
        poolResult,
        poolConfig,
        poolTurns,
        historyEntries: historyEntriesRef.entries,
        planTier,
        accountKey: config.activeAccountKey || null,
        nowMs,
        pricingTable,
        minTurnMs,
        passive5hResult,
        configDir,
        histStat,
        tzOffsetMin: options.tzOffsetMin,
        needsCalibrationFlag: Boolean(config.needsCalibration),
        precomputedModel: precomputedCarpoolModel,
      });
    }

    const withRunways = attachWindowRunwaysAndTrust(
      poolResult,
      poolTurns,
      poolConfig,
      nowMs,
      pricingTable,
      minTurnMs
    );
    const carpoolMetrics = computePoolCarpoolMetrics({
      poolId: poolDef.id,
      poolResult: withRunways,
      poolTurns,
      poolConfig,
      carpoolConfig,
      tierBudgets,
      nowMs,
      pricingTable,
      minTurnMs,
      contaminatedSpansSkipped: weeklyContaminatedSpansSkipped,
      wlsCleanSamples: weeklyWlsCleanSamples,
      historyEntries: historyEntriesRef.entries,
      accountKey: config.activeAccountKey || null,
      planTier,
    });
    const bonusResetMeta = config.lastBonusResets?.[poolDef.id] || null;
    const pendingWeeklyMeta = config.pendingWeeklyResets?.[poolDef.id] || null;
    return {
      ...withRunways,
      carpool: carpoolMetrics,
      ...(bonusResetMeta ? { bonusReset: bonusResetMeta } : {}),
      ...(pendingWeeklyMeta ? { pendingWeeklyReset: pendingWeeklyMeta } : {}),
      possibleAccountSwitchOrReset: detectPossibleAccountSwitchOrReset(
        withRunways,
        poolTurns,
        poolConfig,
        nowMs,
        pricingTable,
        minTurnMs
      ),
    };
  });

  const driftSync = computeDriftSyncMeta(poolResults, config, nowMs);
  for (const p of poolResults) {
    p.driftSync = driftSync;
  }
  return Object.assign(poolResults, {
    costBasis: QUOTA_COST_BASIS,
    account: accountMeta,
    carpool: carpoolConfig,
    driftSync,
  });
}

function mergeTimeIntervals(intervals = []) {
  if (!Array.isArray(intervals) || intervals.length === 0) return [];
  const valid = intervals
    .filter((iv) => Array.isArray(iv) && Number.isFinite(iv[0]) && Number.isFinite(iv[1]) && iv[1] > iv[0])
    .sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [a, b] of valid) {
    if (merged.length > 0 && a <= merged[merged.length - 1][1]) {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], b);
    } else {
      merged.push([a, b]);
    }
  }
  return merged;
}

function subtractTimeIntervals(startMs, endMs, intervals = []) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || !(endMs > startMs)) return [];
  const clipped = [];
  if (Array.isArray(intervals)) {
    for (const iv of intervals) {
      if (!Array.isArray(iv) || !Number.isFinite(iv[0]) || !Number.isFinite(iv[1])) continue;
      const a = Math.max(startMs, iv[0]);
      const b = Math.min(endMs, iv[1]);
      if (b > a) clipped.push([a, b]);
    }
  }
  const merged = mergeTimeIntervals(clipped);
  const gaps = [];
  let cursor = startMs;
  for (const [a, b] of merged) {
    if (a > cursor) gaps.push([cursor, a]);
    cursor = Math.max(cursor, b);
  }
  if (cursor < endMs) gaps.push([cursor, endMs]);
  return gaps;
}

/**
 * Refine a weekly resetAt timestamp by intersecting View Usage's exact floor-granularity
 * intervals ([r, r + 1h) when >=24h remaining, [r, r + 1m) when <24h remaining) across
 * all same-cycle calibration observations, and snapping to a previous cycle's minute-precision
 * reset (+ k * 7d) whenever it falls inside the intersection.
 */
export function refineWeeklyResetMsFromHistory({
  rawResetMs,
  rawAnchorMs,
  remainingPct = null,
  historyEntries = null,
  poolId = "gemini",
  planTier = DEFAULT_PLAN_TIER,
  accountKey = null,
  previousCycleResetAt = null,
  minTurnMs = 0,
}) {
  if (!Number.isFinite(rawResetMs) || !Number.isFinite(rawAnchorMs) || rawResetMs <= rawAnchorMs) {
    return null;
  }
  if (
    remainingPct !== null &&
    remainingPct !== undefined &&
    Number(remainingPct) >= 99.9 &&
    Math.abs(rawResetMs - rawAnchorMs - WEEKLY_MS) <= 2 * 60_000
  ) {
    return null;
  }

  const targetPlanTier = normalizePlanTier(planTier);
  const sameCycleObs = [];
  const prevCycleAnchorsMs = [];

  if (previousCycleResetAt) {
    const prevMs = Date.parse(previousCycleResetAt);
    if (Number.isFinite(prevMs) && prevMs < rawResetMs - 3 * 3600_000) {
      prevCycleAnchorsMs.push(prevMs);
    }
  }

  if (Array.isArray(historyEntries)) {
    for (const rec of historyEntries) {
      if (!rec || typeof rec !== "object") continue;
      if (rec.planTier && normalizePlanTier(rec.planTier) !== targetPlanTier) continue;
      const recAcct =
        typeof rec.accountKey === "string" && rec.accountKey.trim() ? rec.accountKey.trim() : null;
      if (accountKey && recAcct && recAcct !== accountKey) continue;
      const capMs = Number.isFinite(rec.capturedAtMs) ? rec.capturedAtMs : Date.parse(rec.capturedAt || "");
      if (!Number.isFinite(capMs) || capMs <= 0) continue;
      if (minTurnMs > 0 && !recAcct && capMs < minTurnMs) continue;
      const w = rec.pools?.[poolId]?.weekly;
      if (!w || !w.resetAt || w.remainingPct === undefined || w.remainingPct === null) continue;
      let rMs = Date.parse(w.resetAt);
      if (!Number.isFinite(rMs) || rMs <= capMs) continue;
      if (Number(w.remainingPct) >= 99.9 && Math.abs(rMs - capMs - WEEKLY_MS) <= 2 * 60_000) {
        continue;
      }
      // Heal OCR missing-days glitches against rawResetMs if applicable
      if (Math.abs(rMs - rawResetMs) > 2.5 * 3600_000 && rMs < rawResetMs) {
        const healed = repairOcrMissingDaysWeeklyResetMs(rMs, rawResetMs, capMs);
        if (healed !== null) rMs = healed;
      }
      if (Math.abs(rMs - rawResetMs) <= 2.5 * 3600_000) {
        sameCycleObs.push({ capMs, rMs, exact: rec.source === "mgy_passive" });
      } else if (rMs < rawResetMs - 3 * 3600_000 && (rMs - capMs < 24 * 3600_000 || rec.source === "mgy_passive")) {
        // Minute/second-precision observation from a prior weekly cycle
        prevCycleAnchorsMs.push(rMs);
      }
    }
  }

  // Always include the active anchor observation (dedup if already last entry in history)
  if (
    !sameCycleObs.some(
      (o) => Math.abs(o.capMs - rawAnchorMs) <= 5_000 && Math.abs(o.rMs - rawResetMs) <= 5_000
    )
  ) {
    sameCycleObs.push({ capMs: rawAnchorMs, rMs: rawResetMs });
  }

  let lo = -Infinity;
  let hi = Infinity;
  let usedCount = 0;
  for (const o of sameCycleObs) {
    const remMs = o.rMs - o.capMs;
    const isHourGran = !o.exact && remMs >= 24 * 3600_000;
    const rowLo = o.exact ? o.rMs - 5_000 : o.rMs;
    const rowHi = o.exact ? o.rMs + 5_000 : isHourGran ? o.rMs + 3600_000 : o.rMs + 60_000;
    if (usedCount === 0) {
      lo = rowLo;
      hi = rowHi;
      usedCount = 1;
    } else if (rowLo <= hi + 2 * 60_000 && rowHi >= lo - 2 * 60_000) {
      lo = Math.max(lo, rowLo);
      hi = Math.min(hi, rowHi);
      if (hi < lo) {
        const mid = Math.round((lo + hi) / 2);
        lo = mid;
        hi = mid;
      }
      usedCount += 1;
    }
  }

  if (usedCount === 0 || !Number.isFinite(lo) || !Number.isFinite(hi)) {
    return null;
  }

  // Prefer exact carry-forward from a previous cycle's minute-precision reset when it lies inside [lo, hi]
  for (let i = prevCycleAnchorsMs.length - 1; i >= 0; i--) {
    const prevMs = prevCycleAnchorsMs[i];
    const k = Math.round((lo - prevMs) / WEEKLY_MS);
    if (k >= 1 && k <= 6) {
      const carriedMs = prevMs + k * WEEKLY_MS;
      if (carriedMs >= lo - 2 * 60_000 && carriedMs <= hi + 2 * 60_000) {
        return carriedMs;
      }
    }
  }

  // Only shift away from rawResetMs when >=2 same-cycle observations have narrowed the interval
  if (usedCount >= 2) {
    return Math.round((lo + hi) / 2);
  }
  return null;
}

function findCarpoolTeammateWakeMs(model, floorMs, nowMs, threshPp = 1.5, tzOffsetMin = null) {
  if (!model || !model.active || !Number.isFinite(floorMs) || !Number.isFinite(nowMs) || !(nowMs > floorMs)) {
    return null;
  }
  const stepMs = 10 * 60_000;
  let t = floorMs;
  let acc = 0;
  let firstActiveMs = null;
  while (t < nowMs) {
    const next = Math.min(nowMs, t + stepMs);
    const seg = integrateCarpoolTeammatePp5h(model, t, next, tzOffsetMin);
    if (seg > 0.02 && firstActiveMs === null) {
      firstActiveMs = t;
    }
    acc += seg;
    if (acc >= threshPp) {
      return t;
    }
    t = next;
  }
  return null;
}

function applyCarpoolPassive5hTeammateWeeklyDeduction({
  poolId,
  poolResult,
  poolConfig,
  poolTurns,
  historyEntries = null,
  planTier = DEFAULT_PLAN_TIER,
  accountKey = null,
  nowMs = Date.now(),
  pricingTable = DEFAULT_PRICING_TABLE,
  minTurnMs = 0,
}) {
  const weekly = poolResult?.weekly;
  const fiveHour = poolResult?.fiveHour;
  if (!weekly || weekly.waitingForFirstTurn) return;
  if (weekly.remainingPct === null || weekly.remainingPct === undefined) return;
  const rawAnchorMs = poolConfig?.weekly?.anchorAt ? Date.parse(poolConfig.weekly.anchorAt) : NaN;
  const effAnchorMs = weekly.calibratedAt ? Date.parse(weekly.calibratedAt) : NaN;
  const weeklyResetMs = weekly.resetAt ? Date.parse(weekly.resetAt) : NaN;
  // Skip if weekly rolled over past its anchor or anchor is invalid
  if (!Number.isFinite(rawAnchorMs) || !Number.isFinite(effAnchorMs)) return;
  if (Math.abs(effAnchorMs - rawAnchorMs) > 5_000) return;
  if (Number.isFinite(weeklyResetMs) && nowMs >= weeklyResetMs) return;

  const fiveHourBudgetUsd = Number(fiveHour?.budgetUsd || poolConfig?.fiveHour?.budgetUsd || 0);
  const weeklyBudgetUsd = Number(weekly?.budgetUsd || poolConfig?.weekly?.budgetUsd || 0);
  if (!(fiveHourBudgetUsd > 0) || !(weeklyBudgetUsd > 0)) return;

  const targetPlanTier = normalizePlanTier(planTier);
  const snaps = [];
  if (Array.isArray(historyEntries)) {
    for (const rec of historyEntries) {
      if (!rec || typeof rec !== "object") continue;
      if (rec.planTier && normalizePlanTier(rec.planTier) !== targetPlanTier) continue;
      const recAcct =
        typeof rec.accountKey === "string" && rec.accountKey.trim()
          ? rec.accountKey.trim()
          : null;
      if (accountKey && recAcct && recAcct !== accountKey) continue;
      const capMs = Number.isFinite(rec.capturedAtMs) ? rec.capturedAtMs : Date.parse(rec.capturedAt || "");
      if (!Number.isFinite(capMs)) continue;
      if (minTurnMs > 0 && !recAcct && capMs < minTurnMs) continue;
      if (capMs < rawAnchorMs - 60_000 || capMs > nowMs + 60_000) continue;
      const w5 = rec.pools?.[poolId]?.fiveHour;
      if (!w5 || w5.remainingPct === undefined || w5.remainingPct === null) continue;
      const rem = Number(w5.remainingPct);
      const resetMs = w5.resetAt ? Date.parse(w5.resetAt) : NaN;
      if (!Number.isFinite(rem) || rem < 0 || rem > 100 || !Number.isFinite(resetMs) || resetMs <= capMs) {
        continue;
      }
      snaps.push({ capMs, rem, resetMs });
    }
  }

  // Include active 5h anchor if newer or missing from history
  const active5h = poolConfig?.fiveHour;
  if (active5h?.anchorAt && active5h.remainingPct !== undefined && active5h.remainingPct !== null && active5h.resetAt) {
    const capMs = Date.parse(active5h.anchorAt);
    const rem = Number(active5h.remainingPct);
    const resetMs = Date.parse(active5h.resetAt);
    if (
      Number.isFinite(capMs) &&
      Number.isFinite(rem) &&
      rem >= 0 &&
      rem <= 100 &&
      Number.isFinite(resetMs) &&
      resetMs > capMs &&
      capMs >= rawAnchorMs - 60_000 &&
      capMs <= nowMs + 60_000
    ) {
      snaps.push({ capMs, rem, resetMs });
    }
  }

  if (snaps.length === 0) return;
  snaps.sort((a, b) => a.capMs - b.capMs);
  const dedup = [];
  for (const s of snaps) {
    if (dedup.length > 0 && s.capMs - dedup[dedup.length - 1].capMs <= 5_000) {
      dedup[dedup.length - 1] = s;
    } else {
      dedup.push(s);
    }
  }

  let totalExcess5hPct = 0;
  let latestObservedMs = 0;
  const rawObservedIntervals = [];
  let prev = null;
  for (const s of dedup) {
    if (s.capMs <= rawAnchorMs + 30_000) {
      prev = s;
      continue;
    }
    let spanFromMs = null;
    let fromRem = null;
    let inclusiveFrom = false;
    const same5hAsPrev =
      prev &&
      Math.abs(s.resetMs - prev.resetMs) <= 20 * 60_000 &&
      s.capMs <= prev.resetMs + 5 * 60_000 &&
      prev.capMs >= rawAnchorMs - 60_000;
    if (same5hAsPrev) {
      spanFromMs = Math.max(prev.capMs, rawAnchorMs);
      fromRem = prev.rem;
      inclusiveFrom = false;
    } else {
      const cycleOriginMs = s.resetMs - FIVE_HOUR_MS;
      if (cycleOriginMs >= rawAnchorMs - 5 * 60_000 && s.capMs > cycleOriginMs) {
        spanFromMs = Math.max(cycleOriginMs, rawAnchorMs);
        fromRem = 100;
        inclusiveFrom = true;
      }
    }
    prev = s;
    if (spanFromMs === null || fromRem === null) continue;
    if (s.capMs > latestObservedMs) {
      latestObservedMs = s.capMs;
    }
    const ivStart = Math.max(rawAnchorMs, spanFromMs);
    const ivEnd = Math.min(nowMs, s.capMs);
    if (ivEnd > ivStart) {
      rawObservedIntervals.push([ivStart, ivEnd]);
    }
    const obsDrop5h = round1(fromRem - s.rem);
    if (obsDrop5h <= 0) continue;
    const localCostUsd = measureSpanQuotaCostUsd(
      poolTurns,
      spanFromMs,
      s.capMs,
      pricingTable,
      inclusiveFrom,
      poolId,
      minTurnMs
    );
    const localDrop5h = (localCostUsd / fiveHourBudgetUsd) * 100;
    const excess5h = obsDrop5h - localDrop5h;
    if (excess5h >= CARPOOL_PASSIVE_5H_TEAMMATE_NOISE_PCT) {
      totalExcess5hPct += excess5h;
    }
  }
  const observedIntervals = mergeTimeIntervals(rawObservedIntervals);

  if (totalExcess5hPct <= 0) {
    return { inferredWeeklyDrop: 0, totalExcess5hPct: 0, latestObservedMs, observedIntervals };
  }
  const ratio = clamp(weeklyBudgetUsd / fiveHourBudgetUsd, 2.0, 8.0);
  const inferredWeeklyDrop = round1(totalExcess5hPct / ratio);
  if (!(inferredWeeklyDrop > 0)) {
    return { inferredWeeklyDrop: 0, totalExcess5hPct: round1(totalExcess5hPct), latestObservedMs, observedIntervals };
  }

  const nextRem = round1(clamp(Number(weekly.remainingPct) - inferredWeeklyDrop, 0, 100));
  weekly.remainingPct = nextRem;
  weekly.usedPct = round1(100 - nextRem);
  weekly.estimatedDropPct = Number(
    (Number(weekly.estimatedDropPct || 0) + inferredWeeklyDrop).toFixed(2)
  );
  weekly.inferredTeammateDropPct = inferredWeeklyDrop;
  weekly.inferredTeammate5hExcessPct = round1(totalExcess5hPct);
  return {
    inferredWeeklyDrop,
    totalExcess5hPct: round1(totalExcess5hPct),
    latestObservedMs,
    observedIntervals,
  };
}

/**
 * Split [fromMs, toMs] into 6 local-clock activity blocks (hours per block):
 *   0: weekday 00-08, 1: weekday 08-12, 2: weekday 12-18, 3: weekday 18-24,
 *   4: weekend 00-08, 5: weekend 08-24.
 * Uses host local timezone unless an explicit tzOffsetMin is provided (for deterministic tests).
 */
function splitCircadianTimeBlocks(fromMs, toMs, tzOffsetMin = null) {
  const hrs = [0, 0, 0, 0, 0, 0];
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || !(toMs > fromMs)) {
    return hrs;
  }
  const useFixedOffset = Number.isFinite(tzOffsetMin);
  const offsetMs = useFixedOffset ? tzOffsetMin * 60_000 : 0;
  const stepMs = 10 * 60_000;
  let t = fromMs;
  while (t < toMs) {
    const next = Math.min(toMs, t + stepMs);
    const mid = (t + next) / 2;
    let h;
    let dow;
    if (useFixedOffset) {
      const d = new Date(mid + offsetMs);
      h = d.getUTCHours();
      dow = d.getUTCDay();
    } else {
      const d = new Date(mid);
      h = d.getHours();
      dow = d.getDay();
    }
    const dtH = (next - t) / 3600_000;
    if (dow === 0 || dow === 6) {
      hrs[h < 8 ? 4 : 5] += dtH;
    } else {
      hrs[h < 8 ? 0 : h < 12 ? 1 : h < 18 ? 2 : 3] += dtH;
    }
    t = next;
  }
  return hrs;
}

function getCircadianBucketIndex(ms, tzOffsetMin = null) {
  let h;
  let dow;
  if (Number.isFinite(tzOffsetMin)) {
    const d = new Date(ms + tzOffsetMin * 60_000);
    h = d.getUTCHours();
    dow = d.getUTCDay();
  } else {
    const d = new Date(ms);
    h = d.getHours();
    dow = d.getDay();
  }
  if (dow === 0 || dow === 6) return h < 8 ? 4 : 5;
  return h < 8 ? 0 : h < 12 ? 1 : h < 18 ? 2 : 3;
}

function integrateCarpoolTeammatePp5h(model, fromMs, toMs, tzOffsetMin = null) {
  if (!model || !model.active || !Array.isArray(model.rates)) return 0;
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || !(toMs > fromMs)) return 0;
  const hrs = splitCircadianTimeBlocks(fromMs, toMs, tzOffsetMin);
  let total = 0;
  for (let j = 0; j < 6; j++) {
    total += hrs[j] * (Number(model.rates[j]) || 0);
  }
  return total;
}

/**
 * Fit a scale-invariant, circadian + day-of-week teammate burn model (in 5h-equivalent pp/hour)
 * using regularized non-negative weighted least squares over recent carpool calibration spans
 * (both 5h and 7d, including 0% overnight spans so sleep hours naturally learn 0.00 pp/h).
 */
export function fitCarpoolTeammateBurnModel(historyEntries = [], options = {}) {
  const empty = {
    active: false,
    rates: [0, 0, 0, 0, 0, 0],
    sampleCount: 0,
    positiveSpanCount: 0,
    totalObservedHours: 0,
  };
  if (!Array.isArray(historyEntries) || historyEntries.length === 0) return empty;

  const poolId = options.poolId === "claudeGpt" ? "claudeGpt" : "gemini";
  const planTier = normalizePlanTier(options.planTier);
  const accountKey =
    typeof options.accountKey === "string" && options.accountKey.trim()
      ? options.accountKey.trim()
      : null;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const maxAgeDays = Number(options.maxAgeDays) > 0 ? Number(options.maxAgeDays) : EWLS_MAX_AGE_DAYS;
  const halfLifeDays = Number(options.halfLifeDays) > 0 ? Number(options.halfLifeDays) : EWLS_HALF_LIFE_DAYS;
  const maxAgeMs = maxAgeDays * 86400_000;
  const fiveHourBudgetUsd = Number(options.fiveHourBudgetUsd) || 0;
  const weeklyBudgetUsd = Number(options.weeklyBudgetUsd) || 0;
  if (!(fiveHourBudgetUsd > 0) || !(weeklyBudgetUsd > 0)) return empty;
  const ratio = clamp(weeklyBudgetUsd / fiveHourBudgetUsd, 2.0, 8.0);
  const poolTurns = Array.isArray(options.poolTurns) ? options.poolTurns : null;
  const pricingTable = options.pricingTable || DEFAULT_PRICING_TABLE;
  const minTurnMs = Number(options.minTurnMs) > 0 ? Number(options.minTurnMs) : 0;
  const tzOffsetMin = Number.isFinite(options.tzOffsetMin) ? options.tzOffsetMin : null;
  const effMinTelemetryTurnMs =
    options.minTelemetryTurnMs !== undefined
      ? options.minTelemetryTurnMs
      : computeMinTelemetryTurnMs(poolTurns);
  const canRecomputeFromTurns = (fromMs) =>
    Boolean(
      poolTurns &&
        poolTurns.length > 0 &&
        Number.isFinite(fromMs) &&
        effMinTelemetryTurnMs !== null &&
        effMinTelemetryTurnMs <= fromMs + 5 * 60_000 &&
        (!minTurnMs || minTurnMs <= fromMs)
    );

  const filtered = [];
  for (const rec of historyEntries) {
    if (!rec || typeof rec !== "object") continue;
    if (rec.planTier && normalizePlanTier(rec.planTier) !== planTier) continue;
    const recAcct =
      typeof rec.accountKey === "string" && rec.accountKey.trim() ? rec.accountKey.trim() : null;
    if (accountKey && recAcct && recAcct !== accountKey) continue;
    const capMs = Number.isFinite(rec.capturedAtMs) ? rec.capturedAtMs : Date.parse(rec.capturedAt || "");
    if (!Number.isFinite(capMs)) continue;
    if (minTurnMs > 0 && !recAcct && capMs < minTurnMs) continue;
    const ageMs = nowMs - capMs;
    if (ageMs < -60_000 || ageMs > maxAgeMs) continue;
    filtered.push({ rec, capMs, recAcct: recAcct || "" });
  }
  if (filtered.length === 0) return empty;
  filtered.sort((a, b) => a.capMs - b.capMs);

  const observations = [];
  for (const winKey of ["fiveHour", "weekly"]) {
    const winBudgetUsd = winKey === "fiveHour" ? fiveHourBudgetUsd : weeklyBudgetUsd;
    const alignTolMs = winKey === "weekly" ? 90 * 60_000 : 20 * 60_000;
    const prevByAcct = new Map();

    for (const { rec, capMs, recAcct } of filtered) {
      const winSnap = rec.pools?.[poolId]?.[winKey];
      const span = rec.spans?.[poolId]?.[winKey];
      const recRem =
        winSnap?.remainingPct !== undefined &&
        winSnap?.remainingPct !== null &&
        Number.isFinite(Number(winSnap.remainingPct))
          ? Number(winSnap.remainingPct)
          : null;
      let recResetMs =
        span?.resetAt || winSnap?.resetAt ? Date.parse(span?.resetAt || winSnap?.resetAt) : NaN;
      if (winKey === "weekly" && Number.isFinite(recResetMs) && recRem !== null) {
        const prev = prevByAcct.get(recAcct);
        if (prev && Number.isFinite(prev.resetMs) && recRem <= prev.rem + 1.5) {
          const healed = repairOcrMissingDaysWeeklyResetMs(recResetMs, prev.resetMs, capMs);
          if (healed !== null) recResetMs = healed;
        }
      }

      let fromMs = NaN;
      let toMs = NaN;
      let dp = NaN;
      let qUsd = NaN;
      let inclusiveFrom = false;

      if (span && typeof span === "object") {
        fromMs = span.fromAt
          ? Date.parse(span.fromAt)
          : span.spanStartAt
            ? Date.parse(span.spanStartAt)
            : NaN;
        toMs = span.toAt ? Date.parse(span.toAt) : capMs;
        dp = Number(span.deltaPct);
        const fromRem = Number(span.fromRemainingPct);
        inclusiveFrom = Boolean(span.syntheticOrigin || span.inclusiveFrom || (Number.isFinite(fromRem) && fromRem >= 99.9));
        if (Number.isFinite(fromMs) && Number.isFinite(toMs) && toMs > fromMs && canRecomputeFromTurns(fromMs)) {
          qUsd = measureSpanQuotaCostUsd(poolTurns, fromMs, toMs, pricingTable, inclusiveFrom, poolId, minTurnMs);
        } else {
          qUsd = Number(span.spanQuotaCostUsd ?? span.spanCostUsd);
        }
      } else if (recRem !== null) {
        const prev = prevByAcct.get(recAcct);
        if (
          prev &&
          capMs > prev.capMs &&
          recRem <= prev.rem &&
          Number.isFinite(prev.resetMs) &&
          Number.isFinite(recResetMs) &&
          Math.abs(recResetMs - prev.resetMs) <= alignTolMs &&
          capMs <= prev.resetMs + alignTolMs &&
          canRecomputeFromTurns(prev.capMs)
        ) {
          fromMs = prev.capMs;
          toMs = capMs;
          dp = round1(prev.rem - recRem);
          qUsd = measureSpanQuotaCostUsd(poolTurns, fromMs, toMs, pricingTable, false, poolId, minTurnMs);
        }
      }

      if (recRem !== null) {
        prevByAcct.set(recAcct, { capMs, rem: recRem, resetMs: recResetMs });
      }

      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || !(toMs > fromMs)) continue;
      if (!Number.isFinite(dp) || dp < 0 || !Number.isFinite(qUsd) || qUsd < 0) continue;
      const durH = (toMs - fromMs) / 3600_000;
      const minDurH = winKey === "weekly" ? 1.5 : 0.15;
      if (durH < minDurH || durH > 72) continue;

      const localPct = (qUsd / winBudgetUsd) * 100;
      // Preserve bounded negative integer-quantization residuals so zero-teammate spans cancel
      // positive rounding noise cleanly before NNLS enforces non-negative rates >= 0.
      const negFloor = winKey === "fiveHour" ? -1.5 : -0.6;
      const excessPct = Math.max(negFloor, dp - localPct);
      const matePp5h = winKey === "fiveHour" ? excessPct : excessPct * ratio;
      observations.push({ winKey, fromMs, toMs, durH, matePp5h });
    }
  }

  let positiveSpanCount = 0;
  let totalObservedHours = 0;
  for (const obs of observations) {
    totalObservedHours += obs.durH;
    if (obs.matePp5h >= CARPOOL_TEAMMATE_POSITIVE_MIN_PP5H) {
      positiveSpanCount += 1;
    }
  }
  if (
    observations.length < CARPOOL_TEAMMATE_MIN_SPANS ||
    positiveSpanCount < CARPOOL_TEAMMATE_MIN_POSITIVE_SPANS ||
    totalObservedHours < CARPOOL_TEAMMATE_MIN_OBSERVED_HOURS
  ) {
    return {
      ...empty,
      sampleCount: observations.length,
      positiveSpanCount,
      totalObservedHours: Number(totalObservedHours.toFixed(2)),
    };
  }

  const fitRows = observations.map((obs) => {
    const ageDays = Math.max(0, (nowMs - obs.toMs) / 86400_000);
    // Quantization-aware weighting: 1% weekly integer quantization maps to ~5pp5h,
    // so short weekly spans carry higher rate variance than 5h spans.
    const weeklyQuantFactor = obs.winKey === "weekly" ? obs.durH / (obs.durH + 2.0) : 1.0;
    const w =
      Math.pow(0.5, ageDays / halfLifeDays) *
      (obs.winKey === "fiveHour" ? 1.0 : 0.7 * weeklyQuantFactor);
    const y = Math.min(obs.matePp5h, CARPOOL_TEAMMATE_MAX_RATE_PP5H_PER_HOUR * obs.durH);
    const x = splitCircadianTimeBlocks(obs.fromMs, obs.toMs, tzOffsetMin);
    const invSqrtH = 1 / Math.sqrt(Math.max(0.5, obs.durH));
    return {
      w,
      x: [
        x[0] * invSqrtH,
        x[1] * invSqrtH,
        x[2] * invSqrtH,
        x[3] * invSqrtH,
        x[4] * invSqrtH,
        x[5] * invSqrtH,
      ],
      y: y * invSqrtH,
    };
  });

  const rates = [0, 0, 0, 0, 0, 0];
  for (let iter = 0; iter < 40; iter++) {
    const wkActiveMean = (rates[1] + rates[2] + rates[3]) / 3;
    for (let j = 0; j < 6; j++) {
      let num = 0;
      let den = 0;
      for (const row of fitRows) {
        const xj = row.x[j];
        if (xj <= 0) continue;
        const pred =
          row.x[0] * rates[0] +
          row.x[1] * rates[1] +
          row.x[2] * rates[2] +
          row.x[3] * rates[3] +
          row.x[4] * rates[4] +
          row.x[5] * rates[5];
        num += row.w * xj * (row.y - (pred - xj * rates[j]));
        den += row.w * xj * xj;
      }
      den += CARPOOL_TEAMMATE_RIDGE_LAMBDA;
      if (j >= 1 && j <= 3) {
        num += CARPOOL_TEAMMATE_WEEKDAY_SMOOTH * wkActiveMean;
        den += CARPOOL_TEAMMATE_WEEKDAY_SMOOTH;
      }
      rates[j] =
        den > 0 ? clamp(num / den, 0, CARPOOL_TEAMMATE_MAX_RATE_PP5H_PER_HOUR) : 0;
    }
  }

  return {
    active: rates.some((r) => r >= 0.05),
    rates: rates.map((r) => Number(r.toFixed(4))),
    sampleCount: observations.length,
    positiveSpanCount,
    totalObservedHours: Number(totalObservedHours.toFixed(2)),
  };
}

const carpoolTeammateModelMemo = new Map();
const MAX_CARPOOL_TEAMMATE_MODEL_MEMO = 64;

function getMemoizedCarpoolTeammateModel({
  configDir,
  histStat,
  historyEntries,
  planTier,
  accountKey,
  poolId,
  fiveHourBudgetUsd,
  weeklyBudgetUsd,
  poolTurns,
  pricingTable,
  minTurnMs,
  nowMs,
  tzOffsetMin,
}) {
  const canMemo = Boolean(histStat && histStat.size > 0 && typeof configDir === "string" && configDir);
  let memoKey = null;
  if (canMemo) {
    const maxHistCapMs = Array.isArray(historyEntries) && historyEntries.length > 0
      ? historyEntries[historyEntries.length - 1].capturedAtMs
      : 0;
    const preHistFp = getPoolPreTimestampFingerprint(poolTurns, poolId, pricingTable, maxHistCapMs);
    const nowBucket = Math.floor(nowMs / 300_000);
    memoKey = [
      path.resolve(configDir),
      histStat.mtimeMs,
      histStat.size,
      accountKey || "",
      planTier,
      poolId,
      Math.round(fiveHourBudgetUsd * 10),
      Math.round(weeklyBudgetUsd * 10),
      minTurnMs || 0,
      getPricingTableKey(pricingTable),
      preHistFp,
      nowBucket,
      Number.isFinite(tzOffsetMin) ? tzOffsetMin : "local",
    ].join("|");
    if (carpoolTeammateModelMemo.has(memoKey)) {
      return carpoolTeammateModelMemo.get(memoKey);
    }
  }
  const model = fitCarpoolTeammateBurnModel(historyEntries, {
    poolId,
    planTier,
    accountKey,
    nowMs,
    fiveHourBudgetUsd,
    weeklyBudgetUsd,
    poolTurns,
    pricingTable,
    minTurnMs,
    tzOffsetMin,
  });
  if (memoKey) {
    if (carpoolTeammateModelMemo.size >= MAX_CARPOOL_TEAMMATE_MODEL_MEMO) {
      const oldest = carpoolTeammateModelMemo.keys().next().value;
      carpoolTeammateModelMemo.delete(oldest);
    }
    carpoolTeammateModelMemo.set(memoKey, model);
  }
  return model;
}

function applyCarpoolTeammateProjection({
  poolId,
  poolResult,
  poolConfig,
  poolTurns,
  historyEntries = null,
  planTier = DEFAULT_PLAN_TIER,
  accountKey = null,
  nowMs = Date.now(),
  pricingTable = DEFAULT_PRICING_TABLE,
  minTurnMs = 0,
  passive5hResult = null,
  configDir = null,
  histStat = null,
  tzOffsetMin = null,
  needsCalibrationFlag = false,
  precomputedModel = null,
}) {
  const fiveHour = poolResult?.fiveHour;
  const weekly = poolResult?.weekly;
  if (!fiveHour && !weekly) return;

  const fiveHourBudgetUsd = Number(fiveHour?.budgetUsd || poolConfig?.fiveHour?.budgetUsd || 0);
  const weeklyBudgetUsd = Number(weekly?.budgetUsd || poolConfig?.weekly?.budgetUsd || 0);
  if (!(fiveHourBudgetUsd > 0) || !(weeklyBudgetUsd > 0)) return;

  const model =
    precomputedModel ||
    getMemoizedCarpoolTeammateModel({
      configDir,
      histStat,
      historyEntries,
      planTier,
      accountKey,
      poolId,
      fiveHourBudgetUsd,
      weeklyBudgetUsd,
      poolTurns,
      pricingTable,
      minTurnMs,
      nowMs,
      tzOffsetMin,
    });
  if (!model || !model.active) return;

  const ratio = clamp(weeklyBudgetUsd / fiveHourBudgetUsd, 2.0, 8.0);
  const curBucket = getCircadianBucketIndex(nowMs, tzOffsetMin);
  const curRate5hPpPerHour = Number((model.rates[curBucket] || 0).toFixed(2));
  const curRate7dPpPerHour = Number(((model.rates[curBucket] || 0) / ratio).toFixed(2));

  // 1. Project teammate burn onto 5h window (aligned with phase-locked rollover / idle wake-up)
  if (fiveHour && fiveHour.remainingPct !== null && fiveHour.remainingPct !== undefined) {
    const raw5hResetMs = poolConfig?.fiveHour?.resetAt ? Date.parse(poolConfig.fiveHour.resetAt) : NaN;
    const raw5hAnchorMs = poolConfig?.fiveHour?.anchorAt ? Date.parse(poolConfig.fiveHour.anchorAt) : NaN;
    const eff5hAnchorMs = fiveHour.calibratedAt ? Date.parse(fiveHour.calibratedAt) : NaN;
    const eff5hResetMs = fiveHour.resetAt ? Date.parse(fiveHour.resetAt) : NaN;
    const wasIdlePlaceholder = isIdleWindowPlaceholder(
      poolConfig?.fiveHour,
      raw5hAnchorMs,
      raw5hResetMs,
      FIVE_HOUR_MS
    );

    let proj5hStartMs = NaN;
    let proj5hEndMs = nowMs;
    let rolloverCycleStartMs = NaN;
    if (!fiveHour.waitingForFirstTurn && Number.isFinite(eff5hAnchorMs) && nowMs > eff5hAnchorMs) {
      proj5hStartMs = eff5hAnchorMs;
      proj5hEndMs = Math.min(
        nowMs,
        Number.isFinite(eff5hResetMs) && eff5hResetMs > eff5hAnchorMs
          ? eff5hResetMs
          : eff5hAnchorMs + FIVE_HOUR_MS
      );
    } else if (fiveHour.waitingForFirstTurn) {
      const floorMs = wasIdlePlaceholder
        ? raw5hAnchorMs
        : Number.isFinite(eff5hAnchorMs)
          ? eff5hAnchorMs
          : raw5hResetMs;
      if (Number.isFinite(floorMs) && nowMs > floorMs) {
        const spanStart = Math.max(floorMs, nowMs - FIVE_HOUR_MS);
        rolloverCycleStartMs = spanStart;
        proj5hStartMs = spanStart;
      }
    }

    if (Number.isFinite(proj5hStartMs) && proj5hEndMs > proj5hStartMs) {
      const rawProj5h = integrateCarpoolTeammatePp5h(model, proj5hStartMs, proj5hEndMs, tzOffsetMin);
      const proj5hDrop = round1(rawProj5h);
      const canApplyOnWaiting =
        !fiveHour.waitingForFirstTurn || proj5hDrop >= CARPOOL_TEAMMATE_5H_ROLLOVER_MIN_DROP_PCT;
      if (proj5hDrop > 0 && canApplyOnWaiting) {
        if (fiveHour.waitingForFirstTurn && Number.isFinite(rolloverCycleStartMs)) {
          fiveHour.waitingForFirstTurn = false;
          fiveHour.calibratedAt = new Date(rolloverCycleStartMs).toISOString();
          fiveHour.resetAt = new Date(rolloverCycleStartMs + FIVE_HOUR_MS).toISOString();
          fiveHour.resetInText = formatResetIn(rolloverCycleStartMs + FIVE_HOUR_MS - nowMs);
          fiveHour.hoursSinceAnchor = Number(((nowMs - rolloverCycleStartMs) / 3600_000).toFixed(2));
        }
        const next5Rem = round1(clamp(Number(fiveHour.remainingPct) - proj5hDrop, 0, 100));
        fiveHour.remainingPct = next5Rem;
        fiveHour.usedPct = round1(100 - next5Rem);
        fiveHour.estimatedDropPct = Number(
          (Number(fiveHour.estimatedDropPct || 0) + proj5hDrop).toFixed(2)
        );
        fiveHour.projectedTeammateDropPct = proj5hDrop;
        fiveHour.teammateBurnPpPerHour = curRate5hPpPerHour;
        fiveHour.teammateModelSamples = model.sampleCount;

        const ageMs5 = Number.isFinite(Date.parse(fiveHour.calibratedAt || ""))
          ? Math.max(0, nowMs - Date.parse(fiveHour.calibratedAt))
          : 0;
        const dropHit5 = fiveHour.estimatedDropPct >= DRIFT_SYNC_FIVE_HOUR_DROP_PCT;
        const ageHit5 =
          ageMs5 >= DRIFT_SYNC_MAX_AGE_MS &&
          (Number(fiveHour.turnsSinceAnchor || 0) > 0 || proj5hDrop >= CARPOOL_PASSIVE_5H_TEAMMATE_NOISE_PCT);
        if (dropHit5 || ageHit5 || needsCalibrationFlag) {
          fiveHour.needsSync = true;
          fiveHour.syncHintReason = needsCalibrationFlag ? "account_switch" : dropHit5 ? "spend" : "age";
        }
      } else if (curRate5hPpPerHour > 0) {
        fiveHour.teammateBurnPpPerHour = curRate5hPpPerHour;
        fiveHour.teammateModelSamples = model.sampleCount;
      }
    }
  }

  // 2. Project teammate burn onto 7d window strictly over all uncovered gaps NOT observed by passive 5h
  if (weekly && !weekly.waitingForFirstTurn && weekly.remainingPct !== null && weekly.remainingPct !== undefined) {
    const eff7dAnchorMs = weekly.calibratedAt ? Date.parse(weekly.calibratedAt) : NaN;
    const weeklyResetMs = weekly.resetAt ? Date.parse(weekly.resetAt) : NaN;
    const withinCycle = !Number.isFinite(weeklyResetMs) || nowMs < weeklyResetMs;
    if (withinCycle && Number.isFinite(eff7dAnchorMs) && nowMs > eff7dAnchorMs) {
      const obsIntervals = Array.isArray(passive5hResult?.observedIntervals)
        ? passive5hResult.observedIntervals
        : Number(passive5hResult?.latestObservedMs || 0) > eff7dAnchorMs
          ? [[eff7dAnchorMs, Math.min(Number(passive5hResult.latestObservedMs), nowMs)]]
          : [];
      const uncoveredGaps = subtractTimeIntervals(eff7dAnchorMs, nowMs, obsIntervals);
      const maxProjMs = CARPOOL_TEAMMATE_MAX_PROJECTION_HOURS * 3600_000;
      let remainingProjBudgetMs = maxProjMs;
      let rawProjPp5h = 0;
      for (const [segStart, segEnd] of uncoveredGaps) {
        if (remainingProjBudgetMs <= 0) break;
        const effEnd = Math.min(segEnd, segStart + remainingProjBudgetMs);
        if (effEnd > segStart) {
          rawProjPp5h += integrateCarpoolTeammatePp5h(model, segStart, effEnd, tzOffsetMin);
          remainingProjBudgetMs -= effEnd - segStart;
        }
      }
      if (rawProjPp5h > 0) {
        const proj7dDrop = round1(rawProjPp5h / ratio);
        if (proj7dDrop > 0) {
          const next7Rem = round1(clamp(Number(weekly.remainingPct) - proj7dDrop, 0, 100));
          weekly.remainingPct = next7Rem;
          weekly.usedPct = round1(100 - next7Rem);
          weekly.estimatedDropPct = Number(
            (Number(weekly.estimatedDropPct || 0) + proj7dDrop).toFixed(2)
          );
          weekly.projectedTeammateDropPct = proj7dDrop;
          weekly.teammateBurnPpPerHour = curRate7dPpPerHour;
          weekly.teammateModelSamples = model.sampleCount;

          const ageMs7 = Math.max(0, nowMs - eff7dAnchorMs);
          const dropHit7 = weekly.estimatedDropPct >= DRIFT_SYNC_WEEKLY_DROP_PCT;
          const ageHit7 =
            ageMs7 >= DRIFT_SYNC_MAX_AGE_MS &&
            (Number(weekly.turnsSinceAnchor || 0) > 0 || proj7dDrop >= 0.5);
          if (dropHit7 || ageHit7 || needsCalibrationFlag) {
            weekly.needsSync = true;
            weekly.syncHintReason = needsCalibrationFlag ? "account_switch" : dropHit7 ? "spend" : "age";
          }
        } else if (curRate7dPpPerHour > 0) {
          weekly.teammateBurnPpPerHour = curRate7dPpPerHour;
          weekly.teammateModelSamples = model.sampleCount;
        }
      } else if (curRate7dPpPerHour > 0) {
        weekly.teammateBurnPpPerHour = curRate7dPpPerHour;
        weekly.teammateModelSamples = model.sampleCount;
      }
    }
  }

  // 3. Reflect current teammate burn rate in pool burn forecast (estExhaustHours / willExhaustBeforeReset)
  if (curRate5hPpPerHour > 0) {
    const mateUsdPerHour = (curRate5hPpPerHour / 100) * fiveHourBudgetUsd;
    const totalRateUsdPerHour = Number(
      (Number(poolResult.burnRateUsdPerHour || 0) + mateUsdPerHour).toFixed(2)
    );
    if (totalRateUsdPerHour > 0.05) {
      const rem5Pct = Number(fiveHour?.remainingPct ?? 100);
      const rem7Pct = Number(weekly?.remainingPct ?? 100);
      const rem5Usd = Math.max(0, fiveHourBudgetUsd * (clamp(rem5Pct, 0, 100) / 100));
      const rem7Usd = Math.max(0, weeklyBudgetUsd * (clamp(rem7Pct, 0, 100) / 100));
      const est5hHours = rem5Usd / totalRateUsdPerHour;
      const est7dHours = rem7Usd / totalRateUsdPerHour;
      const estExhaustHours = Number(Math.max(0, Math.min(est5hHours, est7dHours)).toFixed(1));
      const reset5Ms = fiveHour?.resetAt ? Date.parse(fiveHour.resetAt) : NaN;
      const hoursTo5hReset =
        Number.isFinite(reset5Ms) && reset5Ms > nowMs ? (reset5Ms - nowMs) / 3600_000 : 5;
      const reset7Ms = weekly?.resetAt ? Date.parse(weekly.resetAt) : NaN;
      const hoursTo7dReset =
        Number.isFinite(reset7Ms) && reset7Ms > nowMs ? (reset7Ms - nowMs) / 3600_000 : 168;
      const willExhaustBeforeReset = Boolean(
        est5hHours < hoursTo5hReset ||
          (est7dHours < hoursTo7dReset && (est7dHours <= 8 || clamp(rem7Pct, 0, 100) <= 15))
      );
      poolResult.burnRateUsdPerHour = totalRateUsdPerHour;
      poolResult.estExhaustHours = estExhaustHours;
      poolResult.willExhaustBeforeReset = willExhaustBeforeReset;
      if (fiveHour) {
        fiveHour.burnRateUsdPerHour = totalRateUsdPerHour;
        fiveHour.estExhaustHours = estExhaustHours;
        fiveHour.willExhaustBeforeReset = willExhaustBeforeReset;
      }
    }
  }
}

function resolveCarpoolCycleBounds(weeklyResult, poolCarpoolCfg, nowMs, minTurnMs = 0) {
  const rawResetMs = weeklyResult?.resetAt ? Date.parse(weeklyResult.resetAt) : NaN;
  const hasReset = Number.isFinite(rawResetMs) && rawResetMs > 0;
  const cycleResetMs = hasReset ? rawResetMs : nowMs;
  let cycleStartMs = hasReset ? rawResetMs - WEEKLY_MS : nowMs - WEEKLY_MS;

  const savedStartMs = poolCarpoolCfg?.cycleStartAt ? Date.parse(poolCarpoolCfg.cycleStartAt) : NaN;
  const savedResetMs = poolCarpoolCfg?.cycleResetAt ? Date.parse(poolCarpoolCfg.cycleResetAt) : NaN;
  const reason = poolCarpoolCfg?.cycleResetReason || "auto";
  if (Number.isFinite(savedStartMs) && savedStartMs > 0) {
    const resetMatches =
      !hasReset ||
      !Number.isFinite(savedResetMs) ||
      Math.abs(savedResetMs - cycleResetMs) <= CARPOOL_RESET_SHIFT_TOLERANCE_MS;
    if (resetMatches && savedStartMs <= nowMs) {
      const isExplicitCut =
        reason === "manual_reset" ||
        reason === "fraction_rebounded" ||
        reason === "reset_time_shifted";
      if (isExplicitCut) {
        cycleStartMs = Math.max(cycleStartMs, savedStartMs);
      } else if (Math.abs(savedStartMs - cycleStartMs) <= 90 * 60_000) {
        // Prevent OCR hour-truncation jitter (e.g. "5d 8h" ±59m) from sliding cycleStart forward
        // and silently dropping local turns in the first hour after a natural weekly reset.
        const prevResetIso = poolCarpoolCfg?.previousCycles?.[0]?.resetAt || null;
        const prevResetMs = prevResetIso ? Date.parse(prevResetIso) : NaN;
        const earliestCandidate = Math.min(cycleStartMs, savedStartMs);
        cycleStartMs =
          Number.isFinite(prevResetMs) && prevResetMs <= nowMs && earliestCandidate < prevResetMs - 90 * 60_000
            ? Math.max(earliestCandidate, prevResetMs)
            : earliestCandidate;
      } else {
        cycleStartMs = Math.max(cycleStartMs, savedStartMs);
      }
    }
  }
  if (minTurnMs > 0 && minTurnMs <= nowMs) {
    cycleStartMs = Math.max(cycleStartMs, minTurnMs);
  }
  return {
    cycleStartMs,
    cycleResetMs: hasReset ? cycleResetMs : null,
    cycleStartAt: new Date(cycleStartMs).toISOString(),
    cycleResetAt: hasReset ? new Date(cycleResetMs).toISOString() : null,
  };
}

function measureLocalCycleSpend(poolTurns, cycleStartMs, nowMs, poolId, pricingTable, minTurnMs = 0) {
  let quotaCostUsd = 0;
  let rawCostUsd = 0;
  let tokens = 0;
  let turns = 0;
  for (const t of poolTurns) {
    const ts = Number(t?.createdAtMs);
    if (!Number.isFinite(ts) || ts < cycleStartMs || ts > nowMs) continue;
    if (minTurnMs > 0 && ts < minTurnMs) continue;
    turns += 1;
    tokens += Math.max(0, Number(t.totalTokens) || 0);
    rawCostUsd += getTurnCostUsd(t, pricingTable);
    quotaCostUsd += getTurnQuotaCostUsd(t, poolId, pricingTable);
  }
  return {
    quotaCostUsd: Number(quotaCostUsd.toFixed(4)),
    rawCostUsd: Number(rawCostUsd.toFixed(4)),
    tokens,
    turns,
  };
}

function computePoolCarpoolMetrics({
  poolId,
  poolResult,
  poolTurns,
  poolConfig,
  carpoolConfig,
  tierBudgets,
  nowMs,
  pricingTable,
  minTurnMs = 0,
  contaminatedSpansSkipped = 0,
  wlsCleanSamples = 0,
  historyEntries = null,
  accountKey = null,
  planTier = DEFAULT_PLAN_TIER,
}) {
  const cfg = normalizeCarpoolConfig(carpoolConfig);
  const poolState = cfg.pools?.[poolId] || createDefaultCarpoolPoolState();
  const weekly = poolResult?.weekly || {};
  const bounds = resolveCarpoolCycleBounds(weekly, poolState, nowMs, minTurnMs);
  const spend = measureLocalCycleSpend(
    poolTurns,
    bounds.cycleStartMs,
    nowMs,
    poolId,
    pricingTable,
    minTurnMs
  );
  const weeklyBudgetUsd =
    Number(weekly.budgetUsd) > 0
      ? Number(weekly.budgetUsd)
      : Number(poolConfig?.weekly?.budgetUsd) > 0
        ? Number(poolConfig.weekly.budgetUsd)
        : Number(tierBudgets?.weeklyBudgetUsd) || 0;
  const budgetSource =
    weekly.budgetSource ||
    poolConfig?.weekly?.budgetSource ||
    (poolConfig?.weekly?.customBudgetUsd ? "manual" : "preset");
  const manualOffsetPct = Number(poolState.manualOffsetPct) || 0;

  const isCalibratedOrSnap =
    poolResult?.sourceMode === "calibrated" || poolResult?.sourceMode === "snapshot";
  const accountUsedPct =
    isCalibratedOrSnap && weekly.usedPct != null && Number.isFinite(Number(weekly.usedPct))
      ? round1(clamp(Number(weekly.usedPct), 0, 100))
      : null;

  let attributionMode = "global";
  let observedIntervals = 0;
  let teammateActiveIntervals = 0;
  let rawLocalSharePct =
    weeklyBudgetUsd > 0 ? (spend.quotaCostUsd / weeklyBudgetUsd) * 100 : 0;

  if (
    cfg.enabled &&
    isCalibratedOrSnap &&
    weeklyBudgetUsd > 0 &&
    Array.isArray(historyEntries) &&
    historyEntries.length > 0 &&
    Number.isFinite(bounds.cycleStartMs)
  ) {
    const targetPlanTier = normalizePlanTier(planTier);
    const targetResetMs = Number.isFinite(bounds.cycleResetMs)
      ? bounds.cycleResetMs
      : bounds.cycleStartMs + WEEKLY_MS;
    const rawSnaps = [];
    for (const rec of historyEntries) {
      if (!rec || typeof rec !== "object") continue;
      if (rec.planTier && normalizePlanTier(rec.planTier) !== targetPlanTier) continue;
      const recAcct =
        typeof rec.accountKey === "string" && rec.accountKey.trim()
          ? rec.accountKey.trim()
          : null;
      if (accountKey && recAcct && recAcct !== accountKey) continue;
      const capMs = rec.capturedAt ? Date.parse(rec.capturedAt) : NaN;
      if (!Number.isFinite(capMs)) continue;
      if (minTurnMs > 0 && !recAcct && capMs < minTurnMs) continue;
      if (capMs < bounds.cycleStartMs - 60_000 || capMs > nowMs + 60_000) continue;
      const winSnap = rec.pools?.[poolId]?.weekly;
      if (!winSnap || winSnap.remainingPct === undefined || winSnap.remainingPct === null) continue;
      const rem = Number(winSnap.remainingPct);
      if (!Number.isFinite(rem) || rem < 0 || rem > 100) continue;
      let recResetMs = winSnap.resetAt ? Date.parse(winSnap.resetAt) : NaN;
      if (
        Number.isFinite(recResetMs) &&
        Math.abs(recResetMs - targetResetMs) > CARPOOL_RESET_SHIFT_TOLERANCE_MS
      ) {
        const repairedResetMs = repairOcrMissingDaysWeeklyResetMs(recResetMs, targetResetMs, capMs);
        if (repairedResetMs !== null) {
          recResetMs = repairedResetMs;
        } else {
          continue;
        }
      }
      rawSnaps.push({ capMs, rem });
    }

    // Include current active weekly anchor if newer or missing from history
    const activeWinCfg = poolConfig?.weekly;
    const activeAnchorIso = activeWinCfg?.anchorAt || activeWinCfg?.calibratedAt || null;
    if (
      activeWinCfg &&
      activeAnchorIso &&
      activeWinCfg.remainingPct !== undefined &&
      activeWinCfg.remainingPct !== null
    ) {
      const anchorMs = Date.parse(activeAnchorIso);
      const anchorRem = Number(activeWinCfg.remainingPct);
      const anchorResetMs = activeWinCfg.resetAt ? Date.parse(activeWinCfg.resetAt) : NaN;
      const repairedAnchorResetMs =
        Number.isFinite(anchorResetMs) &&
        Math.abs(anchorResetMs - targetResetMs) > CARPOOL_RESET_SHIFT_TOLERANCE_MS
          ? repairOcrMissingDaysWeeklyResetMs(anchorResetMs, targetResetMs, anchorMs)
          : anchorResetMs;
      const resetOk =
        !Number.isFinite(anchorResetMs) ||
        (repairedAnchorResetMs !== null &&
          Math.abs(repairedAnchorResetMs - targetResetMs) <= CARPOOL_RESET_SHIFT_TOLERANCE_MS);
      if (
        Number.isFinite(anchorMs) &&
        Number.isFinite(anchorRem) &&
        anchorRem >= 0 &&
        anchorRem <= 100 &&
        anchorMs >= bounds.cycleStartMs - 60_000 &&
        anchorMs <= nowMs + 60_000 &&
        resetOk
      ) {
        rawSnaps.push({ capMs: anchorMs, rem: anchorRem });
      }
    }

    rawSnaps.sort((a, b) => a.capMs - b.capMs);
    const dedupSnaps = [];
    for (const s of rawSnaps) {
      if (dedupSnaps.length > 0 && s.capMs - dedupSnaps[dedupSnaps.length - 1].capMs <= 5_000) {
        dedupSnaps[dedupSnaps.length - 1] = s;
      } else {
        dedupSnaps.push(s);
      }
    }

    if (dedupSnaps.length > 0) {
      let prevMs = bounds.cycleStartMs;
      let prevRem = 100;
      let isFirst = true;
      let carriedCost = 0;
      let creditedTotal = 0;
      let intervals = 0;
      let mateIntervals = 0;

      for (const snap of dedupSnaps) {
        if (snap.capMs <= prevMs) continue;
        const cI = measureSpanQuotaCostUsd(
          poolTurns,
          prevMs,
          snap.capMs,
          pricingTable,
          isFirst,
          poolId,
          minTurnMs
        );
        const dI = round1(prevRem - snap.rem);
        if (dI <= 0) {
          carriedCost += cI;
          prevMs = snap.capMs;
          isFirst = false;
        } else {
          const intervalCost = carriedCost + cI;
          carriedCost = 0;
          const rawIntervalPct = (intervalCost / weeklyBudgetUsd) * 100;
          const isWithinSoloRoundingNoise =
            intervalCost > 0 &&
            dI - rawIntervalPct < CARPOOL_INTERVAL_OCR_NOISE_PCT &&
            rawIntervalPct >= dI * CARPOOL_INTERVAL_SOLO_MIN_SHARE_RATIO;
          const creditedI =
            intervalCost <= 0
              ? 0
              : isWithinSoloRoundingNoise
                ? dI
                : Math.min(dI, rawIntervalPct);
          creditedTotal += creditedI;
          intervals += 1;
          if (dI - creditedI >= CARPOOL_INTERVAL_OCR_NOISE_PCT) {
            mateIntervals += 1;
          }
          prevMs = snap.capMs;
          prevRem = snap.rem;
          isFirst = false;
        }
      }

      if (intervals >= 1) {
        const tailCost =
          carriedCost +
          (nowMs > prevMs
            ? measureSpanQuotaCostUsd(
                poolTurns,
                prevMs,
                nowMs,
                pricingTable,
                false,
                poolId,
                minTurnMs
              )
            : 0);
        const tailDrop = (tailCost / weeklyBudgetUsd) * 100;
        rawLocalSharePct = creditedTotal + tailDrop;
        attributionMode = "per_span";
        observedIntervals = intervals;
        teammateActiveIntervals = mateIntervals;
      }
    }
  }

  const maxLocalCapPct =
    accountUsedPct !== null && (attributionMode === "per_span" || manualOffsetPct === 0)
      ? accountUsedPct
      : 100;
  const localSharePct = round1(clamp(rawLocalSharePct + manualOffsetPct, 0, maxLocalCapPct));

  const accountRemainingPct =
    accountUsedPct !== null ? round1(Math.max(0, 100 - accountUsedPct)) : null;
  const teammatesSharePct =
    accountUsedPct !== null ? round1(Math.max(0, accountUsedPct - localSharePct)) : null;
  const warnThresholdPct = cfg.warnThresholdPct;
  const personalRemainingPct = round1(Math.max(0, warnThresholdPct - localSharePct));
  const personalUsageRatioPct =
    warnThresholdPct > 0 ? round1((localSharePct / warnThresholdPct) * 100) : 0;
  const alertLevel =
    localSharePct >= warnThresholdPct
      ? "danger"
      : localSharePct >= warnThresholdPct * 0.8
        ? "warn"
        : "normal";

  const rawToQuotaRatio =
    spend.quotaCostUsd > 0 && spend.rawCostUsd > 0
      ? spend.rawCostUsd / spend.quotaCostUsd
      : null;
  const estimatedRawWeeklyBudgetUsd =
    weeklyBudgetUsd > 0 && rawToQuotaRatio !== null
      ? round1(weeklyBudgetUsd * rawToQuotaRatio)
      : null;

  // Personal weekly share exhaustion forecast (single source of truth for UI verdict + /api/brief)
  const formatHoursCompact = (hours) => {
    const h = Math.max(0, Math.round(Number(hours) || 0));
    if (h < 48) return `${h}h`;
    const d = Math.floor(h / 24);
    const rem = h % 24;
    return rem > 0 ? `${d}d${rem}h` : `${d}d`;
  };
  const cycleStartMs = Date.parse(bounds.cycleStartAt || "");
  const cycleResetMs = Date.parse(bounds.cycleResetAt || "");
  const resetInSec =
    Number.isFinite(cycleResetMs) && cycleResetMs > nowMs
      ? Math.round((cycleResetMs - nowMs) / 1000)
      : Math.max(0, Number(weekly?.resetInSec || 0));
  const daysToReset = resetInSec > 0 ? resetInSec / 86400 : 0;
  const elapsedDays = Number.isFinite(cycleStartMs) && nowMs > cycleStartMs
    ? (nowMs - cycleStartMs) / 86_400_000
    : (daysToReset > 0 && daysToReset < 7 ? 7 - daysToReset : 0);

  let forecast;
  if (localSharePct >= warnThresholdPct && warnThresholdPct > 0) {
    const earlyHours = Math.max(0, Math.round(daysToReset * 24));
    forecast = {
      status: "exceeded",
      overPct: round1(localSharePct - warnThresholdPct),
      meRatePerDay: elapsedDays >= 0.08 ? round1(localSharePct / elapsedDays) : null,
      daysToCap: 0,
      daysToReset: round1(daysToReset),
      earlyHours,
      earlyCompact: earlyHours >= 1 ? formatHoursCompact(earlyHours) : null,
      exhaustAtMs: null,
    };
  } else if (elapsedDays >= 0.08 && localSharePct > 0 && warnThresholdPct > 0 && daysToReset > 0) {
    const meRatePerDay = localSharePct / elapsedDays;
    const daysToCap = personalRemainingPct / meRatePerDay;
    const earlyHours = (daysToReset - daysToCap) * 24;
    if (earlyHours >= 1) {
      const roundedEarly = Math.round(earlyHours);
      forecast = {
        status: "tight",
        overPct: 0,
        meRatePerDay: round1(meRatePerDay),
        daysToCap: round1(daysToCap),
        daysToReset: round1(daysToReset),
        earlyHours: roundedEarly,
        earlyCompact: formatHoursCompact(roundedEarly),
        exhaustAtMs: Math.round(nowMs + daysToCap * 86_400_000),
      };
    } else {
      forecast = {
        status: "ok",
        overPct: 0,
        meRatePerDay: round1(meRatePerDay),
        daysToCap: round1(daysToCap),
        daysToReset: round1(daysToReset),
        earlyHours: 0,
        earlyCompact: null,
        exhaustAtMs: null,
      };
    }
  } else {
    forecast = {
      status: "ok",
      overPct: 0,
      meRatePerDay: null,
      daysToCap: null,
      daysToReset: round1(daysToReset),
      earlyHours: 0,
      earlyCompact: null,
      exhaustAtMs: null,
    };
  }

  return {
    enabled: cfg.enabled,
    seats: cfg.seats,
    warnThresholdPct,
    localSharePct,
    rawLocalSharePct: round1(rawLocalSharePct),
    manualOffsetPct,
    accountUsedPct,
    accountRemainingPct,
    teammatesSharePct,
    personalRemainingPct,
    personalUsageRatioPct,
    alertLevel,
    forecast,
    localCycleQuotaCostUsd: spend.quotaCostUsd,
    localCycleRawCostUsd: spend.rawCostUsd,
    localCycleTokens: spend.tokens,
    localCycleTurns: spend.turns,
    weeklyBudgetUsd: round1(weeklyBudgetUsd),
    estimatedRawWeeklyBudgetUsd,
    budgetSource,
    cycleStartAt: bounds.cycleStartAt,
    cycleResetAt: bounds.cycleResetAt,
    cycleResetReason: poolState.cycleResetReason || "auto",
    attributionMode,
    observedIntervals,
    teammateActiveIntervals,
    wlsCleanSamples: Number(wlsCleanSamples) || 0,
    contaminatedSpansSkipped: Number(contaminatedSpansSkipped) || 0,
    projected5hTeammateDropPct: Number(poolResult?.fiveHour?.projectedTeammateDropPct || 0),
    projectedWeeklyTeammateDropPct: Number(weekly?.projectedTeammateDropPct || 0),
    teammateModelActive: Boolean(
      Number(poolResult?.fiveHour?.teammateModelSamples || 0) > 0 ||
        Number(weekly?.teammateModelSamples || 0) > 0
    ),
    teammateModelSamples: Number(
      poolResult?.fiveHour?.teammateModelSamples || weekly?.teammateModelSamples || 0
    ),
    previousCyclesCount: Array.isArray(poolState.previousCycles) ? poolState.previousCycles.length : 0,
  };
}

/**
 * Format a compact shareable carpool weekly usage report text for clipboard copying.
 */
export function formatCarpoolReportText(pools = [], carpoolConfig = null, options = {}) {
  const list = Array.isArray(pools) ? pools : [];
  const cfg = normalizeCarpoolConfig(carpoolConfig || list.carpool || list[0]?.carpool);
  const tierRaw = String(options.planTier || list[0]?.planTier || "ultra").toLowerCase();
  const tierLabel = tierRaw === "ultra5x" ? "Ultra 5x" : tierRaw === "pro" ? "Pro" : "Ultra 20x";
  const header = `🚗 ${cfg.seats}人拼车周账单 (${tierLabel} · 个人上限 ${cfg.warnThresholdPct}%)`;
  const lines = [header];
  for (const p of list) {
    if (!p || !p.carpool) continue;
    const c = p.carpool;
    const name = p.id === "claudeGpt" ? "Claude+GPT" : "Gemini";
    const localStr = `${Number(c.localSharePct ?? 0).toFixed(1)}%`;
    const totalStr = c.accountUsedPct != null ? `${Number(c.accountUsedPct).toFixed(1)}%` : "--";
    const mateStr = c.teammatesSharePct != null ? `~${Number(c.teammatesSharePct).toFixed(1)}%` : "--";
    const remStr = c.accountRemainingPct != null ? `剩余 ${Number(c.accountRemainingPct).toFixed(1)}%` : "待粘贴总余量";
    const resetStr = p.weekly?.resetInText ? ` · ${p.weekly.resetInText}后重置` : "";
    lines.push(`- ${name}：本机 ${localStr} / 车友 ${mateStr} / 账号总已用 ${totalStr}（${remStr}${resetStr}）`);
  }
  return lines.join("\n");
}

function measureSpanDetail(
  poolTurns,
  fromMs,
  toMs,
  pricingTable,
  inclusiveFrom = false,
  poolId = "gemini",
  minTurnMs = 0
) {
  let costUsd = 0;
  let quotaCostUsd = 0;
  let turns = 0;
  const byModel = {};
  for (const t of poolTurns) {
    if (minTurnMs > 0 && t.createdAtMs < minTurnMs) continue;
    if ((inclusiveFrom ? t.createdAtMs >= fromMs : t.createdAtMs > fromMs) && t.createdAtMs <= toMs) {
      const c = getTurnCostUsd(t, pricingTable);
      const qc = getTurnQuotaCostUsd(t, poolId, pricingTable);
      costUsd += c;
      quotaCostUsd += qc;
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
  return {
    costUsd: Number(costUsd.toFixed(4)),
    quotaCostUsd: Number(quotaCostUsd.toFixed(4)),
    turns,
    topModels,
  };
}

const pricingTableIds = new WeakMap();
let nextPricingTableId = 1;

function getPricingTableKey(pricingTable) {
  if (!pricingTable || typeof pricingTable !== "object") return "default";
  let id = pricingTableIds.get(pricingTable);
  if (!id) {
    id = nextPricingTableId++;
    pricingTableIds.set(pricingTable, id);
  }
  return `p${id}`;
}

function lowerBoundFloat64(arr, target) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBoundFloat64(arr, target) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const poolPrefixWeakMap = new WeakMap();

function buildPoolPrefixIndex(poolTurns, poolId, pricingTable) {
  const n = Array.isArray(poolTurns) ? poolTurns.length : 0;
  if (n === 0) {
    return {
      len: 0,
      firstTs: 0,
      lastTs: 0,
      ts: new Float64Array(0),
      prefix: new Float64Array(1),
    };
  }
  const pairs = [];
  let sorted = true;
  let prevTs = -Infinity;
  for (let i = 0; i < n; i++) {
    const t = poolTurns[i];
    const ts = Number(t?.createdAtMs);
    if (!Number.isFinite(ts)) continue;
    if (ts < prevTs) sorted = false;
    prevTs = ts;
    pairs.push({ ts, cost: getTurnQuotaCostUsd(t, poolId, pricingTable) });
  }
  if (!sorted && pairs.length > 1) {
    pairs.sort((a, b) => a.ts - b.ts);
  }
  const m = pairs.length;
  const tsArr = new Float64Array(m);
  const prefix = new Float64Array(m + 1);
  let acc = 0;
  for (let i = 0; i < m; i++) {
    tsArr[i] = pairs[i].ts;
    acc += pairs[i].cost;
    prefix[i + 1] = acc;
  }
  return {
    len: n,
    firstTs: Number(poolTurns[0]?.createdAtMs) || 0,
    lastTs: Number(poolTurns[n - 1]?.createdAtMs) || 0,
    ts: tsArr,
    prefix,
  };
}

function getPoolPrefixIndex(poolTurns, poolId, pricingTable) {
  if (!Array.isArray(poolTurns) || poolTurns.length === 0) {
    return { len: 0, firstTs: 0, lastTs: 0, ts: new Float64Array(0), prefix: new Float64Array(1) };
  }
  const n = poolTurns.length;
  const firstTs = Number(poolTurns[0]?.createdAtMs) || 0;
  const lastTs = Number(poolTurns[n - 1]?.createdAtMs) || 0;
  const key = `${poolId}|${getPricingTableKey(pricingTable)}`;
  let byKey = poolPrefixWeakMap.get(poolTurns);
  if (byKey) {
    const cached = byKey.get(key);
    if (cached && cached.len === n && cached.firstTs === firstTs && cached.lastTs === lastTs) {
      return cached;
    }
  } else {
    byKey = new Map();
    poolPrefixWeakMap.set(poolTurns, byKey);
  }
  const built = buildPoolPrefixIndex(poolTurns, poolId, pricingTable);
  byKey.set(key, built);
  return built;
}

function getPoolPreTimestampFingerprint(poolTurns, poolId, pricingTable, cutoffMs) {
  if (!Array.isArray(poolTurns) || poolTurns.length === 0 || !Number.isFinite(cutoffMs) || cutoffMs <= 0) {
    return "0:0";
  }
  const idx = getPoolPrefixIndex(poolTurns, poolId, pricingTable);
  const cut = upperBoundFloat64(idx.ts, cutoffMs);
  return `${cut}:${idx.prefix[cut].toFixed(4)}`;
}

let cachedTurnsSplit = null;

function appendPoolPrefixIndex(prevIdx, poolTurns, appendedTurns, poolId, pricingTable) {
  if (!prevIdx || appendedTurns.length === 0) {
    return buildPoolPrefixIndex(poolTurns, poolId, pricingTable);
  }
  const prevM = prevIdx.ts.length;
  let lastTs = prevM > 0 ? prevIdx.ts[prevM - 1] : -Infinity;
  const extra = [];
  for (const t of appendedTurns) {
    const ts = Number(t?.createdAtMs);
    if (!Number.isFinite(ts)) continue;
    if (ts < lastTs) {
      // Out-of-order append: rebuild cleanly
      return buildPoolPrefixIndex(poolTurns, poolId, pricingTable);
    }
    lastTs = ts;
    extra.push({ ts, cost: getTurnQuotaCostUsd(t, poolId, pricingTable) });
  }
  const newM = prevM + extra.length;
  const tsArr = new Float64Array(newM);
  const prefix = new Float64Array(newM + 1);
  tsArr.set(prevIdx.ts, 0);
  prefix.set(prevIdx.prefix, 0);
  let acc = prevIdx.prefix[prevM];
  for (let i = 0; i < extra.length; i++) {
    tsArr[prevM + i] = extra[i].ts;
    acc += extra[i].cost;
    prefix[prevM + i + 1] = acc;
  }
  return {
    len: poolTurns.length,
    firstTs: poolTurns.length > 0 ? Number(poolTurns[0]?.createdAtMs) || 0 : 0,
    lastTs: poolTurns.length > 0 ? Number(poolTurns[poolTurns.length - 1]?.createdAtMs) || 0 : 0,
    ts: tsArr,
    prefix,
  };
}

function getOrUpdateTurnsByPool(allTurns, minTurnMs, pricingTable) {
  const n = Array.isArray(allTurns) ? allTurns.length : 0;
  const firstTs = n > 0 ? Number(allTurns[0]?.createdAtMs) || 0 : 0;
  const lastTs = n > 0 ? Number(allTurns[n - 1]?.createdAtMs) || 0 : 0;
  const pricingKey = getPricingTableKey(pricingTable);

  if (
    cachedTurnsSplit &&
    cachedTurnsSplit.minTurnMs === minTurnMs &&
    cachedTurnsSplit.pricingKey === pricingKey &&
    cachedTurnsSplit.len === n &&
    cachedTurnsSplit.firstTs === firstTs &&
    cachedTurnsSplit.lastTs === lastTs &&
    (n === 0 || (cachedTurnsSplit.firstRef === allTurns[0] && cachedTurnsSplit.lastRef === allTurns[n - 1]))
  ) {
    return {
      turnsByPool: cachedTurnsSplit.turnsByPool,
      minTelemetryTurnMs: cachedTurnsSplit.minTelemetryTurnMs,
    };
  }

  // Incremental tail-append fast path when new turns are appended to the same telemetry stream
  if (
    cachedTurnsSplit &&
    n > cachedTurnsSplit.len &&
    cachedTurnsSplit.len > 0 &&
    cachedTurnsSplit.minTurnMs === minTurnMs &&
    cachedTurnsSplit.pricingKey === pricingKey &&
    cachedTurnsSplit.firstTs === firstTs &&
    cachedTurnsSplit.firstRef === allTurns[0] &&
    allTurns[cachedTurnsSplit.len - 1] === cachedTurnsSplit.lastRef
  ) {
    const addedGem = [];
    const addedCla = [];
    let minMs = cachedTurnsSplit.minTelemetryTurnMs ?? Infinity;
    for (let i = cachedTurnsSplit.len; i < n; i++) {
      const t = allTurns[i];
      const ts = Number(t?.createdAtMs);
      if (Number.isFinite(ts) && ts > 0 && ts < minMs) minMs = ts;
      if (minTurnMs > 0 && ts < minTurnMs) continue;
      const info = resolveModelInfo(t.model);
      if (info.poolId === "gemini") {
        cachedTurnsSplit.turnsByPool.gemini.push(t);
        addedGem.push(t);
      } else if (info.poolId === "claudeGpt") {
        cachedTurnsSplit.turnsByPool.claudeGpt.push(t);
        addedCla.push(t);
      }
    }
    const updatePrefix = (poolId, added) => {
      const arr = cachedTurnsSplit.turnsByPool[poolId];
      const key = `${poolId}|${pricingKey}`;
      let byKey = poolPrefixWeakMap.get(arr);
      if (!byKey) {
        byKey = new Map();
        poolPrefixWeakMap.set(arr, byKey);
      }
      const prevIdx = cachedTurnsSplit.prefixByPool[poolId];
      const nextIdx = added.length > 0
        ? appendPoolPrefixIndex(prevIdx, arr, added, poolId, pricingTable)
        : prevIdx;
      cachedTurnsSplit.prefixByPool[poolId] = nextIdx;
      byKey.set(key, nextIdx);
    };
    updatePrefix("gemini", addedGem);
    updatePrefix("claudeGpt", addedCla);

    cachedTurnsSplit.len = n;
    cachedTurnsSplit.lastTs = lastTs;
    cachedTurnsSplit.lastRef = allTurns[n - 1];
    cachedTurnsSplit.minTelemetryTurnMs = Number.isFinite(minMs) ? minMs : null;
    return {
      turnsByPool: cachedTurnsSplit.turnsByPool,
      minTelemetryTurnMs: cachedTurnsSplit.minTelemetryTurnMs,
    };
  }

  // Full split + pre-build prefix indices
  const turnsByPool = { gemini: [], claudeGpt: [] };
  let minMs = Infinity;
  for (let i = 0; i < n; i++) {
    const t = allTurns[i];
    const ts = Number(t?.createdAtMs);
    if (Number.isFinite(ts) && ts > 0 && ts < minMs) minMs = ts;
    if (minTurnMs > 0 && ts < minTurnMs) continue;
    const info = resolveModelInfo(t.model);
    if (info.poolId === "gemini") turnsByPool.gemini.push(t);
    else if (info.poolId === "claudeGpt") turnsByPool.claudeGpt.push(t);
  }
  const minTelemetryTurnMs = Number.isFinite(minMs) ? minMs : null;
  const prefixByPool = {
    gemini: getPoolPrefixIndex(turnsByPool.gemini, "gemini", pricingTable),
    claudeGpt: getPoolPrefixIndex(turnsByPool.claudeGpt, "claudeGpt", pricingTable),
  };
  cachedTurnsSplit = {
    minTurnMs,
    pricingKey,
    len: n,
    firstTs,
    lastTs,
    firstRef: n > 0 ? allTurns[0] : null,
    lastRef: n > 0 ? allTurns[n - 1] : null,
    turnsByPool,
    prefixByPool,
    minTelemetryTurnMs,
  };
  return { turnsByPool, minTelemetryTurnMs };
}

export function measureSpanQuotaCostUsdLinearForTest(
  poolTurns,
  fromMs,
  toMs,
  pricingTable,
  inclusiveFrom = false,
  poolId = "gemini",
  minTurnMs = 0
) {
  let quotaCostUsd = 0;
  for (const t of poolTurns) {
    const ts = Number(t?.createdAtMs);
    if (!Number.isFinite(ts)) continue;
    if (minTurnMs > 0 && ts < minTurnMs) continue;
    if ((inclusiveFrom ? ts >= fromMs : ts > fromMs) && ts <= toMs) {
      quotaCostUsd += getTurnQuotaCostUsd(t, poolId, pricingTable);
    }
  }
  return Number(quotaCostUsd.toFixed(4));
}

export function measureSpanQuotaCostUsd(
  poolTurns,
  fromMs,
  toMs,
  pricingTable,
  inclusiveFrom = false,
  poolId = "gemini",
  minTurnMs = 0
) {
  if (!Array.isArray(poolTurns) || poolTurns.length === 0) return 0;
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return 0;
  if (inclusiveFrom ? toMs < fromMs : toMs <= fromMs) return 0;
  if (minTurnMs > 0 && toMs < minTurnMs) return 0;

  const idx = getPoolPrefixIndex(poolTurns, poolId, pricingTable);
  if (idx.ts.length === 0) return 0;

  let lo;
  if (minTurnMs > 0 && minTurnMs > fromMs) {
    lo = lowerBoundFloat64(idx.ts, minTurnMs);
  } else if (inclusiveFrom) {
    lo = lowerBoundFloat64(idx.ts, fromMs);
  } else {
    lo = upperBoundFloat64(idx.ts, fromMs);
  }
  const hi = upperBoundFloat64(idx.ts, toMs);
  if (lo >= hi) return 0;
  const sum = idx.prefix[hi] - idx.prefix[lo];
  return Number(Math.max(0, sum).toFixed(4));
}

function computeMinTelemetryTurnMs(turns) {
  if (!Array.isArray(turns) || turns.length === 0) return null;
  let minMs = Infinity;
  for (const t of turns) {
    const ts = Number(t?.createdAtMs);
    if (Number.isFinite(ts) && ts > 0 && ts < minMs) {
      minMs = ts;
    }
  }
  return Number.isFinite(minMs) ? minMs : null;
}

const calibrationHistoryFileMemo = new Map();
const MAX_CALIBRATION_HISTORY_MEMO = 16;

function readCalibrationHistoryFile(histPath) {
  if (!histPath || typeof histPath !== "string") return [];
  let st = null;
  try {
    st = fs.statSync(histPath);
  } catch {
    return [];
  }
  if (!st.isFile() || st.size <= 0) return [];
  const absPath = path.resolve(histPath);
  const cached = calibrationHistoryFileMemo.get(absPath);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cached.entries;
  }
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
  if (calibrationHistoryFileMemo.size >= MAX_CALIBRATION_HISTORY_MEMO) {
    const oldest = calibrationHistoryFileMemo.keys().next().value;
    calibrationHistoryFileMemo.delete(oldest);
  }
  calibrationHistoryFileMemo.set(absPath, { mtimeMs: st.mtimeMs, size: st.size, entries });
  return entries;
}

/**
 * Load immutable calibration snapshot ledger from <configDir>/calibration_history.jsonl.
 */
export function loadCalibrationHistory(configDir = DEFAULT_CONFIG_DIR) {
  ensureMigratedConfigDir(configDir);
  if (!configDir || typeof configDir !== "string") return [];
  return readCalibrationHistoryFile(path.join(configDir, CALIBRATION_HISTORY_FILENAME));
}

function extractFourPoolRemainingPcts(poolsObj) {
  return [
    poolsObj?.gemini?.fiveHour?.remainingPct ?? null,
    poolsObj?.gemini?.weekly?.remainingPct ?? null,
    poolsObj?.claudeGpt?.fiveHour?.remainingPct ?? null,
    poolsObj?.claudeGpt?.weekly?.remainingPct ?? null,
  ];
}

/**
 * Append one immutable official calibration snapshot record to <configDir>/calibration_history.jsonl.
 * Deduplicates identical 4-pool remainingPct snapshots for the same (accountKey, planTier) within 60s
 * regardless of minor resetAt second jitter.
 */
export function appendCalibrationHistory(entry, configDir = DEFAULT_CONFIG_DIR) {
  if (!entry || typeof entry !== "object" || !configDir || typeof configDir !== "string") {
    return false;
  }
  ensureMigratedConfigDir(configDir);
  fs.mkdirSync(configDir, { recursive: true });
  const histPath = path.join(configDir, CALIBRATION_HISTORY_FILENAME);
  const clean = {
    costBasis: QUOTA_COST_BASIS,
    ...entry,
  };
  delete clean.capturedAtMs;
  const capturedMs = Date.parse(clean.capturedAt || "");
  if (!Number.isFinite(capturedMs)) return false;

  const existing = loadCalibrationHistory(configDir);
  const last = existing[existing.length - 1];
  if (
    last &&
    Math.abs(capturedMs - last.capturedAtMs) <= 60_000 &&
    normalizePlanTier(last.planTier) === normalizePlanTier(clean.planTier) &&
    (last.accountKey || "") === (clean.accountKey || "")
  ) {
    const prevPcts = extractFourPoolRemainingPcts(last.pools);
    const nextPcts = extractFourPoolRemainingPcts(clean.pools);
    const allPctsMatch = prevPcts.every((v, idx) => v === nextPcts[idx]);
    let allResetsMatch = true;
    if (allPctsMatch) {
      for (const poolId of ["gemini", "claudeGpt"]) {
        for (const [winKey, tolMs] of [
          ["fiveHour", 20 * 60_000],
          ["weekly", 90 * 60_000],
        ]) {
          const prevReset = last.pools?.[poolId]?.[winKey]?.resetAt;
          const nextReset = clean.pools?.[poolId]?.[winKey]?.resetAt;
          if (prevReset && nextReset) {
            const prevMs = Date.parse(prevReset);
            const nextMs = Date.parse(nextReset);
            if (!Number.isFinite(prevMs) || !Number.isFinite(nextMs) || Math.abs(nextMs - prevMs) > tolMs) {
              allResetsMatch = false;
            }
          }
        }
      }
    }
    if (allPctsMatch && allResetsMatch) {
      return false;
    }
  }

  fs.appendFileSync(histPath, `${JSON.stringify(clean)}\n`, "utf8");
  return true;
}

/**
 * Bayesian Zero-Intercept WLS online budget estimator over calibration_history.jsonl spans
 * with cross-costBasis live-turn backfill, 5h cycle-origin/idle recovery, full same-cycle
 * telescoping macro-span aggregation, quantization confidence weighting, and adaptive prior.
 * Returns null (or diagnostic object when includeDiagnostics=true) when total valid deltaPct < minCumDeltaPct (6%).
 */
function computeWeightedQuantileImplied(candidates, quantile = CARPOOL_RATE_QUANTILE) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const sorted = [...candidates]
    .filter((s) => Number.isFinite(s.implied) && s.implied > 0 && Number.isFinite(s.weight) && s.weight > 0)
    .sort((a, b) => a.implied - b.implied);
  if (sorted.length === 0) return null;
  let pool = sorted;
  if (pool.length >= 3) {
    const top = pool[pool.length - 1];
    const second = pool[pool.length - 2];
    if (top.implied > second.implied * CARPOOL_OUTLIER_SPIKE_RATIO) {
      pool = pool.slice(0, -1);
    }
  }
  const totalW = pool.reduce((sum, s) => sum + s.weight, 0);
  if (!(totalW > 0)) return pool[pool.length - 1].implied;
  const targetW = totalW * quantile;
  let accW = 0;
  for (const s of pool) {
    accW += s.weight;
    if (accW >= targetW) return s.implied;
  }
  return pool[pool.length - 1].implied;
}

export function computeEwlsBudgetUsd(historyEntriesOrOpts, maybeOptions = {}) {
  const isOptsFirst =
    !Array.isArray(historyEntriesOrOpts) &&
    historyEntriesOrOpts &&
    typeof historyEntriesOrOpts === "object";
  const options = isOptsFirst ? historyEntriesOrOpts : (maybeOptions || {});
  const planTier = normalizePlanTier(options.planTier);
  const poolId = options.poolId === "claudeGpt" ? "claudeGpt" : "gemini";
  const rawWinKey = options.windowKey || options.winKey;
  const winKey = rawWinKey === "weekly" ? "weekly" : "fiveHour";
  const tierBudgets = getTierPoolBudgets(planTier, poolId);
  const rawTierBudget = Number(options.tierBudgetUsd ?? options.priorBudgetUsd);
  const tierBudgetUsd =
    Number.isFinite(rawTierBudget) && rawTierBudget > 0
      ? rawTierBudget
      : winKey === "weekly"
        ? tierBudgets.weeklyBudgetUsd
        : tierBudgets.fiveHourBudgetUsd;
  if (!Number.isFinite(tierBudgetUsd) || tierBudgetUsd <= 0) return null;

  let historyEntries = isOptsFirst ? options.historyEntries : historyEntriesOrOpts;
  if (!Array.isArray(historyEntries)) {
    if (typeof options.ledgerPath === "string" && options.ledgerPath.trim()) {
      historyEntries = readCalibrationHistoryFile(options.ledgerPath.trim());
    } else if (typeof options.configDir === "string" && options.configDir.trim()) {
      historyEntries = loadCalibrationHistory(options.configDir.trim());
    } else {
      historyEntries = [];
    }
  }

  const accountKey =
    typeof options.accountKey === "string" && options.accountKey.trim()
      ? options.accountKey.trim()
      : null;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const maxAgeMs = (Number(options.maxAgeDays) || EWLS_MAX_AGE_DAYS) * 86400_000;
  const halfLifeMs = (Number(options.halfLifeDays) || EWLS_HALF_LIFE_DAYS) * 86400_000;
  const minDeltaPct = Number.isFinite(Number(options.minDeltaPct))
    ? Number(options.minDeltaPct)
    : EWLS_MIN_DELTA_PCT;
  const minCumDeltaPct = Number.isFinite(Number(options.minCumDeltaPct))
    ? Number(options.minCumDeltaPct)
    : EWLS_MIN_CUM_DELTA_PCT;
  const priorPct = Number.isFinite(Number(options.priorPct))
    ? Number(options.priorPct)
    : EWLS_PRIOR_PCT;
  const hasExplicitPriorW =
    options.priorWeight !== undefined &&
    options.priorWeight !== null &&
    Number.isFinite(Number(options.priorWeight));
  const explicitPriorW = hasExplicitPriorW ? Number(options.priorWeight) : EWLS_PRIOR_WEIGHT;
  const carpoolEnabled = Boolean(options.carpoolEnabled);
  const alignToleranceMs = winKey === "weekly" ? 90 * 60_000 : 20 * 60_000;
  const defaultWindowMs = winKey === "weekly" ? WEEKLY_MS : FIVE_HOUR_MS;
  const poolTurns = Array.isArray(options.poolTurns) ? options.poolTurns : null;
  const pricingTable = options.pricingTable || DEFAULT_PRICING_TABLE;
  const acctSwitchMs =
    Number.isFinite(Number(options.accountSwitchedAtMs)) && Number(options.accountSwitchedAtMs) > 0
      ? Number(options.accountSwitchedAtMs)
      : 0;
  const effMinTelemetryTurnMs =
    options.minTelemetryTurnMs !== undefined
      ? (options.minTelemetryTurnMs === null || !Number.isFinite(Number(options.minTelemetryTurnMs))
          ? null
          : Number(options.minTelemetryTurnMs))
      : computeMinTelemetryTurnMs(poolTurns);

  const filtered = [];
  if (Array.isArray(historyEntries)) {
    for (const rec of historyEntries) {
      if (!rec || typeof rec !== "object") continue;
      if (normalizePlanTier(rec.planTier) !== planTier) continue;
      const recAcct =
        typeof rec.accountKey === "string" && rec.accountKey.trim() ? rec.accountKey.trim() : null;
      if (accountKey && recAcct && recAcct !== accountKey) continue;
      const capMs = Number.isFinite(rec.capturedAtMs) ? rec.capturedAtMs : Date.parse(rec.capturedAt || "");
      if (!Number.isFinite(capMs)) continue;
      const ageMs = nowMs - capMs;
      if (ageMs < -60_000 || ageMs > maxAgeMs) continue;
      filtered.push({ rec, capMs, recAcct: recAcct || "" });
    }
  }
  filtered.sort((a, b) => a.capMs - b.capMs);

  const canBackfillFromTurns = (fromMs) =>
    Boolean(
      poolTurns &&
        poolTurns.length > 0 &&
        Number.isFinite(fromMs) &&
        effMinTelemetryTurnMs !== null &&
        effMinTelemetryTurnMs <= fromMs + 5 * 60_000 &&
        (!acctSwitchMs || acctSwitchMs <= fromMs)
    );

  // Step 1: Collect raw spans (with cross-costBasis backfill + missing consecutive/5h-origin reconstruction)
  const rawSpans = [];
  const prevByAcct = new Map();
  const cycleSawSpanByAcct = new Map();

  for (const { rec, capMs, recAcct } of filtered) {
    const winSnap = rec.pools?.[poolId]?.[winKey];
    const span = rec.spans?.[poolId]?.[winKey];
    const poolResetStr = span?.resetAt || winSnap?.resetAt || null;
    let recResetMs = poolResetStr ? Date.parse(poolResetStr) : NaN;
    const recRem =
      winSnap?.remainingPct !== undefined && winSnap?.remainingPct !== null && Number.isFinite(Number(winSnap.remainingPct))
        ? Number(winSnap.remainingPct)
        : null;
    if (winKey === "weekly" && Number.isFinite(recResetMs) && recRem !== null) {
      const prevForHeal = prevByAcct.get(recAcct);
      if (prevForHeal && Number.isFinite(prevForHeal.resetMs) && recRem <= prevForHeal.rem + 1.5) {
        const repairedMs = repairOcrMissingDaysWeeklyResetMs(recResetMs, prevForHeal.resetMs, capMs);
        if (repairedMs !== null) {
          recResetMs = repairedMs;
        }
      }
    }

    let emittedForRec = false;

    if (span && typeof span === "object") {
      const dp = Number(span.deltaPct);
      const fromRem =
        span.fromRemainingPct !== undefined &&
        span.fromRemainingPct !== null &&
        Number.isFinite(Number(span.fromRemainingPct))
          ? Number(span.fromRemainingPct)
          : NaN;
      const toRem =
        span.toRemainingPct !== undefined &&
        span.toRemainingPct !== null &&
        Number.isFinite(Number(span.toRemainingPct))
          ? Number(span.toRemainingPct)
          : recRem !== null
            ? recRem
            : NaN;
      const spanToMs = span.toAt ? Date.parse(span.toAt) : capMs;
      const spanFromMs = span.fromAt
        ? Date.parse(span.fromAt)
        : span.spanStartAt
          ? Date.parse(span.spanStartAt)
          : NaN;
      const spanResetMs = span.resetAt ? Date.parse(span.resetAt) : recResetMs;

      let sqc = NaN;
      const canRecomputeFromTurns =
        Number.isFinite(spanFromMs) &&
        Number.isFinite(spanToMs) &&
        spanToMs > spanFromMs &&
        canBackfillFromTurns(spanFromMs);
      if (carpoolEnabled && canRecomputeFromTurns) {
        const inclusiveFrom = Boolean(
          span.syntheticOrigin ||
            span.inclusiveFrom ||
            (Number.isFinite(fromRem) &&
              fromRem >= 99.9 &&
              Number.isFinite(spanResetMs) &&
              Math.abs(spanResetMs - defaultWindowMs - spanFromMs) <= 60_000)
        );
        sqc = measureSpanQuotaCostUsd(
          poolTurns,
          spanFromMs,
          spanToMs,
          pricingTable,
          inclusiveFrom,
          poolId,
          acctSwitchMs
        );
      } else if (rec.costBasis === QUOTA_COST_BASIS) {
        sqc = Number(span.spanQuotaCostUsd ?? span.spanCostUsd);
      } else if (canRecomputeFromTurns) {
        const inclusiveFrom = Boolean(
          span.syntheticOrigin ||
            span.inclusiveFrom ||
            (Number.isFinite(fromRem) &&
              fromRem >= 99.9 &&
              Number.isFinite(spanResetMs) &&
              Math.abs(spanResetMs - defaultWindowMs - spanFromMs) <= 60_000)
        );
        sqc = measureSpanQuotaCostUsd(
          poolTurns,
          spanFromMs,
          spanToMs,
          pricingTable,
          inclusiveFrom,
          poolId,
          acctSwitchMs
        );
      }

      const isMinorBridge =
        Number.isFinite(fromRem) &&
        Number.isFinite(toRem) &&
        toRem > fromRem &&
        toRem - fromRem <= 1.5;
      if (
        Number.isFinite(dp) &&
        dp >= 0 &&
        Number.isFinite(sqc) &&
        sqc >= 0 &&
        (dp > 0 || sqc > 0 || isMinorBridge)
      ) {
        rawSpans.push({
          capMs,
          fromMs: spanFromMs,
          toMs: spanToMs,
          resetMs: spanResetMs,
          fromRem,
          toRem,
          deltaPct: dp,
          quotaCost: sqc,
          recAcct,
        });
        emittedForRec = true;
        if (Number.isFinite(spanResetMs)) {
          cycleSawSpanByAcct.set(recAcct, spanResetMs);
        }
      }
    } else if (recRem !== null && (!acctSwitchMs || recAcct || capMs >= acctSwitchMs)) {
      const prev = prevByAcct.get(recAcct);
      let matchedSameCycle = false;
      let effResetMs = recResetMs;

      if (prev && capMs > prev.capMs && (recRem <= prev.rem || recRem - prev.rem <= 1.5)) {
        const normalAligned =
          Number.isFinite(prev.resetMs) &&
          Number.isFinite(recResetMs) &&
          Math.abs(recResetMs - prev.resetMs) <= alignToleranceMs &&
          capMs <= prev.resetMs + alignToleranceMs;
        let idleAligned = false;
        if (
          !normalAligned &&
          winKey === "fiveHour" &&
          prev.rem >= 99.9 &&
          recRem < 100 &&
          Number.isFinite(recResetMs) &&
          recResetMs > capMs
        ) {
          const impliedCycleStartMs = recResetMs - FIVE_HOUR_MS;
          if (
            impliedCycleStartMs >= prev.capMs - 20 * 60_000 &&
            capMs - prev.capMs <= FIVE_HOUR_MS + 20 * 60_000
          ) {
            idleAligned = true;
          }
        }

        if (normalAligned || idleAligned) {
          matchedSameCycle = true;
          const spanStartMs = idleAligned
            ? Math.max(prev.capMs, recResetMs - FIVE_HOUR_MS - 60_000)
            : prev.capMs;
          const inclusiveFrom = idleAligned && spanStartMs > prev.capMs;
          if (canBackfillFromTurns(spanStartMs)) {
            const isMinorBridge = normalAligned && recRem > prev.rem && recRem - prev.rem <= 1.5;
            const dp = recRem > prev.rem ? 0 : round1(prev.rem - recRem);
            const sqc = measureSpanQuotaCostUsd(
              poolTurns,
              spanStartMs,
              capMs,
              pricingTable,
              inclusiveFrom,
              poolId,
              acctSwitchMs
            );
            if (dp > 0 || sqc > 0 || isMinorBridge) {
              rawSpans.push({
                capMs,
                fromMs: spanStartMs,
                toMs: capMs,
                resetMs: effResetMs,
                fromRem: prev.rem,
                toRem: recRem,
                deltaPct: dp,
                quotaCost: sqc,
                recAcct,
              });
              emittedForRec = true;
              if (Number.isFinite(effResetMs)) {
                cycleSawSpanByAcct.set(recAcct, effResetMs);
              }
            }
          }
        }
      }

      if (
        !matchedSameCycle &&
        !emittedForRec &&
        winKey === "fiveHour" &&
        recRem < 100 &&
        Number.isFinite(recResetMs) &&
        recResetMs > capMs &&
        recResetMs - capMs <= FIVE_HOUR_MS + 5 * 60_000
      ) {
        const prevCycleResetMs = cycleSawSpanByAcct.get(recAcct);
        const alreadyCoveredCycle =
          Number.isFinite(prevCycleResetMs) && Math.abs(recResetMs - prevCycleResetMs) <= alignToleranceMs;
        const cycleStartMs = recResetMs - FIVE_HOUR_MS;
        if (!alreadyCoveredCycle && capMs > cycleStartMs && canBackfillFromTurns(cycleStartMs)) {
          const originCost = measureSpanQuotaCostUsd(
            poolTurns,
            cycleStartMs,
            capMs,
            pricingTable,
            true,
            poolId,
            acctSwitchMs
          );
          if (originCost > 0) {
            rawSpans.push({
              capMs,
              fromMs: cycleStartMs,
              toMs: capMs,
              resetMs: recResetMs,
              fromRem: 100,
              toRem: recRem,
              deltaPct: round1(100 - recRem),
              quotaCost: originCost,
              recAcct,
              syntheticOrigin: true,
            });
            cycleSawSpanByAcct.set(recAcct, recResetMs);
          }
        }
      }
    }

    if (recRem !== null) {
      prevByAcct.set(recAcct, {
        capMs,
        rem: recRem,
        resetMs: recResetMs,
      });
    }
  }

  // Step 2: Same-Cycle Telescoping (Solo: full-cycle telescoping; Carpool: atomic spans, only bridge dp<=0 within 48h)
  const macroSpans = [];
  let contaminatedSpansSkipped = 0;
  let acc = null;
  const flushAcc = () => {
    if (!acc) return;
    if (acc.deltaPct >= minDeltaPct && acc.quotaCost > 0) {
      macroSpans.push({
        deltaPct: round1(acc.deltaPct),
        quotaCost: acc.quotaCost,
        capMs: acc.capMs,
        fromMs: acc.fromMs,
        toMs: acc.toMs,
        resetMs: acc.resetMs,
        fromRem: acc.fromRem,
        toRem: acc.toRem,
      });
    } else if (carpoolEnabled && acc.deltaPct >= minDeltaPct && acc.quotaCost <= 0) {
      // Pure teammate drop (account dropped while local spend was $0)
      contaminatedSpansSkipped += 1;
    }
    acc = null;
  };

  const CARPOOL_BRIDGE_MAX_MS = 48 * 3600_000;
  for (const s of rawSpans) {
    if (!acc) {
      acc = { ...s };
      continue;
    }

    const sameAccount = s.recAcct === acc.recAcct;
    const sameCycle =
      Number.isFinite(acc.resetMs) && Number.isFinite(s.resetMs)
        ? Math.abs(s.resetMs - acc.resetMs) <= alignToleranceMs
        : s.capMs - acc.capMs <= defaultWindowMs;

    const accHasPcts = Number.isFinite(acc.fromRem) && Number.isFinite(acc.toRem);
    const sHasPcts = Number.isFinite(s.fromRem) && Number.isFinite(s.toRem);
    const hasTimestamps = Number.isFinite(s.fromMs) && Number.isFinite(acc.toMs);
    const timeContiguous = hasTimestamps
      ? s.fromMs >= acc.toMs - 5_000
      : s.capMs >= acc.capMs - 5_000;

    if (sameAccount && sameCycle && timeContiguous) {
      const pctsContiguous =
        accHasPcts && sHasPcts && s.fromRem <= acc.toRem + 0.5 && s.fromRem >= acc.toRem - 0.5;
      const shouldMerge = carpoolEnabled
        ? acc.deltaPct <= 0 &&
          s.capMs - acc.capMs <= CARPOOL_BRIDGE_MAX_MS &&
          (pctsContiguous || (!accHasPcts && !sHasPcts))
        : pctsContiguous || (!accHasPcts && !sHasPcts && acc.deltaPct < 2);
      if (shouldMerge) {
        acc.quotaCost += s.quotaCost;
        acc.capMs = s.capMs;
        if (Number.isFinite(s.toMs)) acc.toMs = s.toMs;
        if (Number.isFinite(s.resetMs)) acc.resetMs = s.resetMs;
        if (accHasPcts && sHasPcts) {
          acc.toRem = s.toRem;
          acc.deltaPct = round1(acc.fromRem - acc.toRem);
        } else {
          acc.deltaPct = round1(acc.deltaPct + s.deltaPct);
        }
        continue;
      }
    }

    // Overlapping same-cycle spans (e.g. duplicate origin spans, even with >20m OCR resetAt jitter): replace with superset or merge/drop subset
    const overlapsWithinWindow =
      sameCycle ||
      (hasTimestamps &&
        Number.isFinite(acc.fromMs) &&
        Number.isFinite(s.toMs) &&
        Math.max(acc.toMs, s.toMs) - Math.min(acc.fromMs, s.fromMs) <= defaultWindowMs + 90 * 60_000);
    if (
      sameAccount &&
      overlapsWithinWindow &&
      hasTimestamps &&
      Number.isFinite(acc.fromMs) &&
      Number.isFinite(s.toMs) &&
      s.fromMs < acc.toMs - 5_000
    ) {
      const isSuperset = s.fromMs <= acc.fromMs + 60_000 && s.toMs >= acc.toMs;
      if (isSuperset) {
        acc = { ...s };
        continue;
      }
      const isSubset = acc.fromMs <= s.fromMs + 60_000 && acc.toMs >= s.toMs;
      if (isSubset) {
        continue;
      }
      const minFrom = Math.min(acc.fromMs, s.fromMs);
      const maxTo = Math.max(acc.toMs, s.toMs);
      if (canBackfillFromTurns(minFrom) && maxTo > minFrom) {
        const mergedFromRem = acc.fromMs <= s.fromMs ? acc.fromRem : s.fromRem;
        const mergedToRem = s.toMs >= acc.toMs ? s.toRem : acc.toRem;
        const inclusiveFrom = Boolean(
          (acc.fromMs <= s.fromMs ? acc.syntheticOrigin : s.syntheticOrigin) ||
            (Number.isFinite(mergedFromRem) && mergedFromRem >= 99.9)
        );
        const recomputedCost = measureSpanQuotaCostUsd(
          poolTurns,
          minFrom,
          maxTo,
          pricingTable,
          inclusiveFrom,
          poolId,
          acctSwitchMs
        );
        acc.fromMs = minFrom;
        acc.toMs = maxTo;
        acc.capMs = Math.max(acc.capMs, s.capMs);
        if (Number.isFinite(s.resetMs)) acc.resetMs = s.resetMs;
        if (Number.isFinite(mergedFromRem) && Number.isFinite(mergedToRem)) {
          acc.fromRem = mergedFromRem;
          acc.toRem = mergedToRem;
          acc.deltaPct = round1(mergedFromRem - mergedToRem);
        }
        if (recomputedCost > 0) {
          acc.quotaCost = recomputedCost;
        }
        continue;
      }
      // Cannot backfill merged window: keep wider span, drop subset
      const accDur = acc.toMs - acc.fromMs;
      const sDur = s.toMs - s.fromMs;
      if (sDur > accDur) {
        acc = { ...s };
      }
      continue;
    }

    flushAcc();
    acc = { ...s };
  }
  flushAcc();

  const rawCandidates = [];
  for (const s of macroSpans) {
    if (!Number.isFinite(s.deltaPct) || s.deltaPct < minDeltaPct) continue;
    if (!Number.isFinite(s.quotaCost) || s.quotaCost <= 0) continue;
    const implied = (100 * s.quotaCost) / s.deltaPct;
    if (
      implied < tierBudgetUsd * EWLS_MIN_IMPLIED_MULT ||
      implied > tierBudgetUsd * EWLS_MAX_IMPLIED_MULT
    ) {
      continue;
    }
    const ageMs = Math.max(0, nowMs - s.capMs);
    const qWeight = Math.min(1, s.deltaPct / 8);
    const w = Math.pow(0.5, ageMs / halfLifeMs) * qWeight;
    rawCandidates.push({
      cost: s.quotaCost,
      deltaPct: s.deltaPct,
      weight: w,
      qWeight,
      implied,
      capMs: s.capMs,
      fromMs: s.fromMs,
      toMs: s.toMs,
      resetMs: s.resetMs,
      fromRemainingPct: Number.isFinite(s.fromRem) ? s.fromRem : null,
      toRemainingPct: Number.isFinite(s.toRem) ? s.toRem : null,
    });
  }

  let valid = rawCandidates;
  if (carpoolEnabled && rawCandidates.length > 0) {
    const substantialCandidates = rawCandidates.filter((c) => c.deltaPct >= 3);
    const quantilePool = substantialCandidates.length > 0 ? substantialCandidates : rawCandidates;
    const q80Implied = computeWeightedQuantileImplied(quantilePool, CARPOOL_RATE_QUANTILE);
    const strongCandidates = rawCandidates.filter(
      (c) => c.deltaPct >= CARPOOL_STRONG_SPAN_MIN_DELTA_PCT
    );
    const upperEnvelopeImplied =
      strongCandidates.length > 0
        ? strongCandidates.reduce((mx, c) => Math.max(mx, c.implied), 0)
        : 0;
    const refBudget = Math.max(
      tierBudgetUsd * 0.85,
      q80Implied || 0,
      upperEnvelopeImplied || 0
    );
    const minCleanImplied = refBudget / CARPOOL_CONTAMINATION_RATIO;
    const maxTinySpanImplied = refBudget * CARPOOL_TINY_SPAN_UPPER_SPIKE_RATIO;
    const clean = [];
    for (const cand of rawCandidates) {
      if (cand.implied < minCleanImplied) {
        contaminatedSpansSkipped += 1;
      } else if (
        rawCandidates.length >= 3 &&
        cand.deltaPct <= CARPOOL_TINY_SPAN_MAX_DELTA_PCT &&
        cand.implied > maxTinySpanImplied
      ) {
        // Skip tiny-delta (1-2%) upper quantization spikes without inflating contaminatedSpansSkipped
        continue;
      } else {
        clean.push(cand);
      }
    }
    valid = clean;
  }

  let totalDeltaPct = 0;
  for (const s of valid) {
    totalDeltaPct += s.deltaPct;
  }

  if (valid.length === 0 || totalDeltaPct < minCumDeltaPct) {
    if (options.includeDiagnostics) {
      return {
        budgetUsd: null,
        sampleCount: valid.length,
        spanCount: valid.length,
        totalDeltaPct: round1(totalDeltaPct),
        rmsePct: null,
        weightedRmsePp: null,
        priorBudgetUsd: tierBudgetUsd,
        effectivePriorWeight: explicitPriorW,
        contaminatedSpansSkipped,
        source: "insufficient_delta",
        spans: valid,
      };
    }
    return null;
  }

  let sumWcDp = 0;
  let sumWc2 = 0;
  for (const s of valid) {
    sumWcDp += s.weight * s.cost * s.deltaPct;
    sumWc2 += s.weight * s.cost * s.cost;
  }
  if (sumWcDp <= 0 || sumWc2 <= 0) return null;

  const empTheta = sumWcDp / sumWc2;
  const empBudget = 100 / empTheta;
  const priorRelDiff = Math.abs(empBudget - tierBudgetUsd) / tierBudgetUsd;
  const effPriorWeight = hasExplicitPriorW
    ? explicitPriorW
    : totalDeltaPct >= 10 && priorRelDiff > 0.35
      ? 0.15
      : totalDeltaPct >= 25 && priorRelDiff > 0.20
        ? 0.20
        : EWLS_PRIOR_WEIGHT;

  // Bayesian Zero-Intercept WLS: dp_i = theta * c_i + eps_i, budget = 100 / theta
  const priorCost = tierBudgetUsd * (priorPct / 100);
  const thetaNum = effPriorWeight * priorCost * priorPct + sumWcDp;
  const thetaDen = effPriorWeight * priorCost * priorCost + sumWc2;
  if (thetaNum <= 0 || thetaDen <= 0) return null;

  const theta = thetaNum / thetaDen;
  const estimated = clamp(
    100 / theta,
    tierBudgetUsd * EWLS_MIN_IMPLIED_MULT,
    tierBudgetUsd * EWLS_MAX_IMPLIED_MULT
  );
  const budgetUsd = round1(estimated);

  // Weighted residual RMSE in percentage points across valid macro-spans
  let wSse = 0;
  let wSum = 0;
  for (const s of valid) {
    const errPp = (s.cost / estimated) * 100 - s.deltaPct;
    wSse += s.weight * errPp * errPp;
    wSum += s.weight;
  }
  const rmsePct = wSum > 0 ? Number(Math.sqrt(wSse / wSum).toFixed(2)) : 0;

  const out = {
    budgetUsd,
    sampleCount: valid.length,
    spanCount: valid.length,
    totalDeltaPct: round1(totalDeltaPct),
    rmsePct,
    weightedRmsePp: rmsePct,
    contaminatedSpansSkipped,
    source: "bayesian_wls",
  };
  if (options.includeDiagnostics) {
    out.priorBudgetUsd = tierBudgetUsd;
    out.effectivePriorWeight = effPriorWeight;
    out.empiricalBudgetUsd = round1(empBudget);
    out.spans = valid;
  }
  return out;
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
  const explicitPresetReset =
    !hasUsd && (inputWin?.budgetSource === "preset" || inputWin?.customBudgetUsd === false);

  if (hasUsd) {
    next.budgetUsd = Number(usdCandidate);
    const isManual = inputWin?.customBudgetUsd !== false && inputWin?.budgetSource !== "preset";
    next.budgetSource = isManual ? "manual" : "preset";
    next.customBudgetUsd = isManual;
    next.deductBy = "usd";
    delete next.wlsSamples;
    delete next.wlsCumDeltaPct;
    delete next.wlsRmsePct;
  } else if (explicitPresetReset) {
    const tierBudget = Number(learnCtx?.tierBudgetUsd) > 0 ? Number(learnCtx.tierBudgetUsd) : next.budgetUsd;
    next.budgetUsd = tierBudget;
    next.budgetSource = "preset";
    next.customBudgetUsd = false;
    next.deductBy = "usd";
    delete next.wlsSamples;
    delete next.wlsCumDeltaPct;
    delete next.wlsRmsePct;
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

  const poolId = learnCtx?.poolId || "gemini";
  const minTurnMs = Number(learnCtx?.accountSwitchedAtMs) || 0;
  const minTelemetryTurnMs =
    learnCtx?.minTelemetryTurnMs !== undefined
      ? (learnCtx.minTelemetryTurnMs === null || !Number.isFinite(Number(learnCtx.minTelemetryTurnMs))
          ? null
          : Number(learnCtx.minTelemetryTurnMs))
      : computeMinTelemetryTurnMs(learnCtx?.poolTurns);

  // Online Bayesian WLS learning when user recalibrates later in the same active cycle (or 5h origin/idle recovery).
  if (
    !learnCtx?.disableEmaLearn &&
    !hasUsd &&
    !hasTokens &&
    hasRem &&
    learnCtx?.poolTurns?.length > 0
  ) {
    const hasResetInput = Boolean(
      inputWin?.resetAt ||
      (typeof inputWin?.resetInText === "string" && inputWin.resetInText.trim()) ||
      (inputWin?.resetIn !== undefined && inputWin?.resetIn !== null && inputWin?.resetIn !== "") ||
      (Number.isFinite(Number(inputWin?.resetInSeconds)) &&
        inputWin.resetInSeconds !== "" &&
        inputWin.resetInSeconds !== null) ||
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
    let resolvedNextResetIso = resolveResetAtIso(inputWin, anchorMs, defaultWindowMs);
    let nextResetMs = Date.parse(resolvedNextResetIso);
    const newRem = round1(clamp(Number(remCandidate), 0, 100));
    if (
      defaultWindowMs === WEEKLY_MS &&
      hasResetInput &&
      existingWin.resetAt &&
      existingWin.remainingPct !== null &&
      existingWin.remainingPct !== undefined &&
      newRem <= Number(existingWin.remainingPct) + 1.5
    ) {
      const prevResetMsForHeal = Date.parse(existingWin.resetAt);
      const repairedMs = repairOcrMissingDaysWeeklyResetMs(nextResetMs, prevResetMsForHeal, anchorMs);
      if (repairedMs !== null) {
        nextResetMs = repairedMs;
        resolvedNextResetIso = new Date(repairedMs).toISOString();
      }
    }
    const alignToleranceMs = defaultWindowMs === WEEKLY_MS ? 90 * 60_000 : 20 * 60_000;

    let recordedAlignedSpan = false;
    let sameResetCycle = false;
    let spanFromMs = null;
    let spanToMs = anchorMs;
    let spanResetMs = null;
    let spanFromRem = null;
    let spanDetail = null;
    let isSyntheticOrigin = false;

    if (
      existingWin.anchorAt &&
      existingWin.resetAt &&
      existingWin.remainingPct !== null &&
      existingWin.remainingPct !== undefined
    ) {
      const prevAnchorMs = Date.parse(existingWin.anchorAt);
      const prevResetMs = Date.parse(existingWin.resetAt);
      if (
        hasResetInput &&
        Number.isFinite(prevResetMs) &&
        Number.isFinite(nextResetMs) &&
        Math.abs(nextResetMs - prevResetMs) <= alignToleranceMs
      ) {
        sameResetCycle = true;
      }
      if (
        Number.isFinite(prevAnchorMs) &&
        Number.isFinite(prevResetMs) &&
        anchorMs > prevAnchorMs &&
        (minTurnMs <= 0 || prevAnchorMs >= minTurnMs)
      ) {
        let effPrevAnchorMs = null;
        let effPrevResetMs = null;
        let effPrevRem = null;
        let inclusiveFrom = false;
        let idleRecovered = false;

        // Flaw 1 Fix: 100%-idle -> active 5h span recovery when idle placeholder resetAt shifts
        if (
          defaultWindowMs === FIVE_HOUR_MS &&
          existingWin.remainingPct >= 99.9 &&
          newRem < 100 &&
          hasResetInput &&
          Number.isFinite(nextResetMs) &&
          nextResetMs > anchorMs
        ) {
          const impliedCycleStartMs = nextResetMs - FIVE_HOUR_MS;
          if (
            impliedCycleStartMs >= prevAnchorMs - 20 * 60_000 &&
            anchorMs - prevAnchorMs <= FIVE_HOUR_MS + 20 * 60_000
          ) {
            idleRecovered = true;
            sameResetCycle = true;
            effPrevAnchorMs = Math.max(prevAnchorMs, impliedCycleStartMs - 60_000);
            effPrevResetMs = nextResetMs;
            effPrevRem = existingWin.remainingPct;
            inclusiveFrom = effPrevAnchorMs > prevAnchorMs;
          }
        }

        if (!idleRecovered) {
          if (anchorMs < prevResetMs) {
            effPrevAnchorMs = prevAnchorMs;
            effPrevResetMs = prevResetMs;
            effPrevRem = existingWin.remainingPct;
          } else if (defaultWindowMs === FIVE_HOUR_MS) {
            const rolled = rollForwardFiveHourWindow(
              learnCtx.poolTurns,
              prevResetMs,
              anchorMs,
              defaultWindowMs,
              minTurnMs
            );
            if (!rolled.waitingForFirstTurn) {
              effPrevAnchorMs = rolled.windowStartMs;
              effPrevResetMs = rolled.resetMs;
              effPrevRem = 100;
              inclusiveFrom = true;
            }
          } else {
            let cycleStartMs = prevResetMs;
            let rolledNextResetMs = prevResetMs + defaultWindowMs;
            while (rolledNextResetMs <= anchorMs) {
              cycleStartMs = rolledNextResetMs;
              rolledNextResetMs += defaultWindowMs;
            }
            effPrevAnchorMs = cycleStartMs;
            effPrevResetMs = rolledNextResetMs;
            effPrevRem = 100;
            inclusiveFrom = true;
          }
        }

        if (
          effPrevAnchorMs !== null &&
          effPrevResetMs !== null &&
          anchorMs >= effPrevAnchorMs &&
          anchorMs < effPrevResetMs
        ) {
          let cycleAligned = true;
          if (hasResetInput && !idleRecovered) {
            if (!Number.isFinite(nextResetMs) || Math.abs(nextResetMs - effPrevResetMs) > alignToleranceMs) {
              cycleAligned = false;
            }
          }
          if (cycleAligned) {
            sameResetCycle = true;
          }
          const minorUpwardBridge =
            cycleAligned && newRem > effPrevRem && newRem - effPrevRem <= 1.5;
          if (cycleAligned && (newRem <= effPrevRem || minorUpwardBridge)) {
            spanFromMs = effPrevAnchorMs;
            spanResetMs = effPrevResetMs;
            spanFromRem = effPrevRem;
            spanDetail = measureSpanDetail(
              learnCtx.poolTurns,
              effPrevAnchorMs,
              anchorMs,
              learnCtx.pricingTable,
              inclusiveFrom,
              poolId,
              minTurnMs
            );
            recordedAlignedSpan = true;
          }
        }
      }
    }

    // Flaw 3 Fix: Canonical 5h cycle-origin 100% span synthesis ONLY when !sameResetCycle
    if (
      !recordedAlignedSpan &&
      !sameResetCycle &&
      defaultWindowMs === FIVE_HOUR_MS &&
      newRem < 100 &&
      hasResetInput &&
      Number.isFinite(nextResetMs) &&
      nextResetMs > anchorMs &&
      nextResetMs - anchorMs <= FIVE_HOUR_MS + 5 * 60_000
    ) {
      const cycleStartMs = nextResetMs - FIVE_HOUR_MS;
      if (
        anchorMs > cycleStartMs &&
        minTelemetryTurnMs !== null &&
        minTelemetryTurnMs <= cycleStartMs + 5 * 60_000 &&
        (!minTurnMs || minTurnMs <= cycleStartMs)
      ) {
        const originDetail = measureSpanDetail(
          learnCtx.poolTurns,
          cycleStartMs,
          anchorMs,
          learnCtx.pricingTable,
          true,
          poolId,
          minTurnMs
        );
        if (originDetail.quotaCostUsd > 0) {
          spanFromMs = cycleStartMs;
          spanResetMs = nextResetMs;
          spanFromRem = 100;
          spanDetail = originDetail;
          isSyntheticOrigin = true;
          recordedAlignedSpan = true;
        }
      }
    }

    if (recordedAlignedSpan && spanDetail && spanFromMs !== null && spanResetMs !== null) {
      const isMinorUpwardBridge =
        !isSyntheticOrigin && newRem > spanFromRem && newRem - spanFromRem <= 1.5;
      const deltaPct = isMinorUpwardBridge ? 0 : round1(spanFromRem - newRem);
      const deltaCostUsd = spanDetail.costUsd;
      const deltaQuotaCostUsd = spanDetail.quotaCostUsd;
      const shouldEmitSpan = isMinorUpwardBridge || deltaPct > 0 || deltaQuotaCostUsd > 0;
      const prevSource =
        existingWin.budgetSource || (existingWin.customBudgetUsd ? "manual" : "preset");
      const prevBudgetUsed =
        (prevSource === "manual" || prevSource === "learned") && existingWin.budgetUsd > 0
          ? existingWin.budgetUsd
          : Number(learnCtx.tierBudgetUsd) > 0
            ? Number(learnCtx.tierBudgetUsd)
            : existingWin.budgetUsd;
      const blindPredPct =
        prevBudgetUsed > 0
          ? round1(clamp(spanFromRem - (deltaQuotaCostUsd / prevBudgetUsed) * 100, 0, 100))
          : null;
      const spanStartIso = new Date(spanFromMs).toISOString();
      if (learnCtx.spanRecorder && shouldEmitSpan) {
        learnCtx.spanRecorder({
          fromAt: spanStartIso,
          spanStartAt: spanStartIso,
          toAt: new Date(spanToMs).toISOString(),
          resetAt: new Date(spanResetMs).toISOString(),
          fromRemainingPct: spanFromRem,
          toRemainingPct: newRem,
          deltaPct,
          ...(isSyntheticOrigin ? { syntheticOrigin: true } : {}),
          spanCostUsd: deltaCostUsd,
          spanQuotaCostUsd: deltaQuotaCostUsd,
          turns: spanDetail.turns,
          impliedBudgetUsd:
            deltaPct > 0 && deltaQuotaCostUsd > 0
              ? round1(deltaQuotaCostUsd / (deltaPct / 100))
              : null,
          blindPredPct,
          blindErrorPp: blindPredPct !== null ? round1(blindPredPct - newRem) : null,
          topModels: spanDetail.topModels,
        });
      }

      if (
        next.budgetSource !== "manual" &&
        shouldEmitSpan &&
        Array.isArray(learnCtx.historyEntries) &&
        learnCtx.poolId &&
        learnCtx.windowKey
      ) {
        const tierBudget =
          Number(learnCtx.tierBudgetUsd) > 0
            ? Number(learnCtx.tierBudgetUsd)
            : existingWin.budgetUsd;
        const syntheticRec = {
          capturedAt: new Date(anchorMs).toISOString(),
          capturedAtMs: anchorMs,
          costBasis: QUOTA_COST_BASIS,
          planTier: learnCtx.planTier,
          ...(learnCtx.accountKey ? { accountKey: learnCtx.accountKey } : {}),
          pools: {
            [learnCtx.poolId]: {
              [learnCtx.windowKey]: {
                remainingPct: newRem,
                resetAt: resolvedNextResetIso,
              },
            },
          },
          spans: {
            [learnCtx.poolId]: {
              [learnCtx.windowKey]: {
                fromAt: spanStartIso,
                spanStartAt: spanStartIso,
                toAt: new Date(spanToMs).toISOString(),
                deltaPct,
                ...(isSyntheticOrigin ? { syntheticOrigin: true } : {}),
                spanCostUsd: deltaCostUsd,
                spanQuotaCostUsd: deltaQuotaCostUsd,
                fromRemainingPct: spanFromRem,
                toRemainingPct: newRem,
                resetAt: new Date(spanResetMs).toISOString(),
              },
            },
          },
        };
        let ewls = computeEwlsBudgetUsd([...learnCtx.historyEntries, syntheticRec], {
          planTier: learnCtx.planTier,
          accountKey: learnCtx.accountKey,
          poolId: learnCtx.poolId,
          windowKey: learnCtx.windowKey,
          nowMs: anchorMs,
          tierBudgetUsd: tierBudget,
          poolTurns: learnCtx.poolTurns,
          minTelemetryTurnMs,
          accountSwitchedAtMs: minTurnMs,
          pricingTable: learnCtx.pricingTable,
          carpoolEnabled: Boolean(learnCtx.carpoolEnabled),
        });
        if (!ewls && learnCtx.carpoolEnabled && learnCtx.windowKey === "weekly") {
          ewls = computeEwlsBudgetUsd([...learnCtx.historyEntries, syntheticRec], {
            planTier: learnCtx.planTier,
            accountKey: learnCtx.accountKey,
            poolId: learnCtx.poolId,
            windowKey: learnCtx.windowKey,
            nowMs: anchorMs,
            maxAgeDays: CARPOOL_WEEKLY_FALLBACK_MAX_AGE_DAYS,
            tierBudgetUsd: tierBudget,
            poolTurns: learnCtx.poolTurns,
            minTelemetryTurnMs,
            accountSwitchedAtMs: minTurnMs,
            pricingTable: learnCtx.pricingTable,
            carpoolEnabled: true,
          });
        }
        if (ewls) {
          next.budgetUsd = ewls.budgetUsd;
          next.budgetSource = "learned";
          next.customBudgetUsd = false;
          next.deductBy = "usd";
          next.wlsSamples = ewls.sampleCount;
          next.wlsCumDeltaPct = ewls.totalDeltaPct;
          next.wlsRmsePct = ewls.rmsePct;
        }
      }
    }
  }

  if (hasRem) {
    next.remainingPct = round1(clamp(Number(remCandidate), 0, 100));
    next.anchorAt = new Date(anchorMs).toISOString();
    let finalResetIso = resolveResetAtIso(inputWin, anchorMs, defaultWindowMs);
    if (
      defaultWindowMs === WEEKLY_MS &&
      existingWin.resetAt &&
      existingWin.remainingPct !== null &&
      existingWin.remainingPct !== undefined &&
      next.remainingPct <= Number(existingWin.remainingPct) + 1.5
    ) {
      const prevResetMsForHeal = Date.parse(existingWin.resetAt);
      const candResetMs = Date.parse(finalResetIso);
      const repairedMs = repairOcrMissingDaysWeeklyResetMs(candResetMs, prevResetMsForHeal, anchorMs);
      if (repairedMs !== null) {
        finalResetIso = new Date(repairedMs).toISOString();
      }
    }
    next.resetAt = finalResetIso;
    const src =
      typeof inputWin?.anchorSource === "string" && inputWin.anchorSource.trim()
        ? inputWin.anchorSource.trim()
        : typeof inputWin?.source === "string" && inputWin.source.trim()
          ? inputWin.source.trim()
          : typeof learnCtx?.source === "string" && learnCtx.source.trim()
            ? learnCtx.source.trim()
            : null;
    if (src) {
      next.anchorSource = src;
    }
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
    ...(poolPayload.fiveHourResetInSeconds !== undefined
      ? { resetInSeconds: poolPayload.fiveHourResetInSeconds }
      : {}),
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
    ...(poolPayload.weeklyResetInSeconds !== undefined
      ? { resetInSeconds: poolPayload.weeklyResetInSeconds }
      : {}),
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
        accountKey: poolLearnCtx.accountKey || null,
        accountSwitchedAtMs: poolLearnCtx.accountSwitchedAtMs || 0,
        minTelemetryTurnMs: poolLearnCtx.minTelemetryTurnMs,
        source: poolLearnCtx.source || null,
        poolId,
        windowKey: "fiveHour",
        poolTurns: poolLearnCtx.poolTurns,
        pricingTable: poolLearnCtx.pricingTable,
        tierBudgetUsd: tierBudgets.fiveHourBudgetUsd,
        disableEmaLearn: poolLearnCtx.disableEmaLearn,
        carpoolEnabled: Boolean(poolLearnCtx.carpoolEnabled),
        historyEntries: poolLearnCtx.historyEntries,
        spanRecorder: poolLearnCtx.recordSpan
          ? (span) => poolLearnCtx.recordSpan(poolId, "fiveHour", span)
          : null,
      }
    : { tierBudgetUsd: tierBudgets.fiveHourBudgetUsd };
  const weeklyLearnCtx = poolLearnCtx
    ? {
        planTier,
        accountKey: poolLearnCtx.accountKey || null,
        accountSwitchedAtMs: poolLearnCtx.accountSwitchedAtMs || 0,
        minTelemetryTurnMs: poolLearnCtx.minTelemetryTurnMs,
        source: poolLearnCtx.source || null,
        poolId,
        windowKey: "weekly",
        poolTurns: poolLearnCtx.poolTurns,
        pricingTable: poolLearnCtx.pricingTable,
        tierBudgetUsd: tierBudgets.weeklyBudgetUsd,
        disableEmaLearn: poolLearnCtx.disableEmaLearn,
        carpoolEnabled: Boolean(poolLearnCtx.carpoolEnabled),
        historyEntries: poolLearnCtx.historyEntries,
        spanRecorder: poolLearnCtx.recordSpan
          ? (span) => poolLearnCtx.recordSpan(poolId, "weekly", span)
          : null,
      }
    : { tierBudgetUsd: tierBudgets.weeklyBudgetUsd };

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
      budgetSource: "preset",
      customBudgetUsd: false,
      deductBy: "usd",
      anchorAt: nowIso,
      remainingPct: 100,
      resetAt: new Date(nowMs + FIVE_HOUR_MS).toISOString(),
    },
    weekly: {
      budgetTokens: defaults.weeklyBudgetTokens,
      budgetUsd: usdDefaults.weeklyBudgetUsd,
      budgetSource: "preset",
      customBudgetUsd: false,
      deductBy: "usd",
      anchorAt: nowIso,
      remainingPct: 100,
      resetAt: new Date(nowMs + WEEKLY_MS).toISOString(),
    },
  };
}

function hasExplicitPoolBudgetEdit(poolObj) {
  if (!poolObj || typeof poolObj !== "object") return false;
  if (poolObj.resetToDefault === true) return true;
  if (poolObj.mode === "usage" || poolObj.mode === "budget") return true;
  const directKeys = [
    "budgetUsd",
    "budgetTokens",
    "fiveHourBudgetUsd",
    "weeklyBudgetUsd",
    "fiveHourBudgetTokens",
    "weeklyBudgetTokens",
    "customBudgetUsd",
    "budgetSource",
  ];
  for (const k of directKeys) {
    if (poolObj[k] !== undefined) return true;
  }
  for (const wk of ["fiveHour", "weekly"]) {
    const w = poolObj[wk];
    if (w && typeof w === "object") {
      if (
        w.budgetUsd !== undefined ||
        w.budgetTokens !== undefined ||
        w.customBudgetUsd !== undefined ||
        w.budgetSource !== undefined
      ) {
        return true;
      }
    }
  }
  return false;
}

function syncActiveAccountProfile(config, nowIso) {
  if (!config.activeAccountKey) return;
  if (!config.accounts || typeof config.accounts !== "object") {
    config.accounts = {};
  }
  config.accounts[config.activeAccountKey] = {
    accountLabel: config.activeAccountLabel || null,
    planTier: config.planTier,
    carpool: structuredClone(normalizeCarpoolConfig(config.carpool)),
    pools: structuredClone(config.pools),
    updatedAt: config.updatedAt,
    lastSeenAt: nowIso,
    accountSwitchedAt: config.accountSwitchedAt || null,
    needsCalibration: Boolean(config.needsCalibration),
  };
}

/**
 * Update and persist ~/.gemini/config/gemipulse/quota_config.json.
 */
export function calibrateQuota(payload = {}, options = {}) {
  const configDir = options.configDir || DEFAULT_CONFIG_DIR;
  ensureMigratedConfigDir(configDir);
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const explicitAccountKey =
    typeof payload.accountKey === "string" && payload.accountKey.trim()
      ? payload.accountKey.trim()
      : typeof options.accountKey === "string" && options.accountKey.trim()
        ? options.accountKey.trim()
        : null;
  const explicitAccountLabel =
    typeof payload.accountLabel === "string" && payload.accountLabel.trim()
      ? payload.accountLabel.trim()
      : typeof options.accountLabel === "string" && options.accountLabel.trim()
        ? options.accountLabel.trim()
        : null;
  const { config, autoSwitched } = loadQuotaConfigInternal(configDir, {
    nowMs,
    appStoragePath: options.appStoragePath,
    detectAccount: options.detectAccount,
    accountKey: explicitAccountKey,
    accountLabel: explicitAccountLabel,
    persistAccountSwitch: false,
  });
  const isSwitchAccount = payload.switchAccount === true;
  const prevPlanTier = config.planTier;
  const nextPlanTier =
    typeof payload.planTier === "string" && payload.planTier.trim()
      ? normalizePlanTier(payload.planTier)
      : prevPlanTier;
  const tierChanged = nextPlanTier !== prevPlanTier;
  config.planTier = nextPlanTier;
  config.costBasis = QUOTA_COST_BASIS;

  const existingHistory =
    !isSwitchAccount && payload.resetToDefault !== true && options.skipHistory !== true
      ? loadCalibrationHistory(configDir)
      : [];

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

  const hasBudgetEdit =
    hasExplicitPoolBudgetEdit(payload) ||
    Boolean(effectivePoolsPayload && Object.values(effectivePoolsPayload).some(hasExplicitPoolBudgetEdit));
  const hasCarpoolEdit = Boolean(payload.carpool && typeof payload.carpool === "object");

  const hasExplicitWinResetInput = (winObj) =>
    Boolean(
      winObj &&
        (winObj.resetAt ||
          (typeof winObj.resetInText === "string" && winObj.resetInText.trim()) ||
          (winObj.resetIn !== undefined && winObj.resetIn !== null && winObj.resetIn !== "") ||
          (Number.isFinite(Number(winObj.resetInSeconds)) &&
            winObj.resetInSeconds !== "" &&
            winObj.resetInSeconds !== null) ||
          (Number.isFinite(Number(winObj.resetInMinutes)) &&
            winObj.resetInMinutes !== "" &&
            winObj.resetInMinutes !== null) ||
          (winObj.resetInHours !== undefined &&
            winObj.resetInHours !== null &&
            winObj.resetInHours !== "") ||
          (Number.isFinite(Number(winObj.resetInDays)) &&
            winObj.resetInDays !== "" &&
            winObj.resetInDays !== null))
    );

  const effectiveSource =
    typeof payload.source === "string" && payload.source.trim()
      ? payload.source.trim()
      : parsedOfficial?.ok
        ? "raw_text"
        : "manual";

  // Smart 60s dedup for identical percentage + cycle-aligned calibrations on same (accountKey, planTier)
  // Check each incoming window against its OWN anchorAt (never global config.updatedAt), and bypass for passive swarm sync.
  if (
    effectiveSource !== "swarm_models_passive" &&
    effectiveSource !== "mgy_passive" &&
    !isSwitchAccount &&
    !config.needsCalibration &&
    payload.resetToDefault !== true &&
    !hasBudgetEdit &&
    !hasCarpoolEdit &&
    !tierChanged &&
    !autoSwitched &&
    (effectivePoolsPayload || hasSinglePoolFields)
  ) {
    let incomingPctCount = 0;
    let allPctsMatch = true;
    for (const poolId of ["gemini", "claudeGpt"]) {
      const srcPool = effectivePoolsPayload
        ? effectivePoolsPayload[poolId]
        : hasSinglePoolFields && (payload.poolId === "claudeGpt" ? "claudeGpt" : "gemini") === poolId
          ? payload
          : null;
      if (!srcPool || typeof srcPool !== "object") continue;
      const cfgPool = config.pools[poolId];
      const winInputs = {
        fiveHour: {
          ...(srcPool.fiveHour || {}),
          ...(srcPool.fiveHourRemainingPct !== undefined
            ? { remainingPct: srcPool.fiveHourRemainingPct }
            : {}),
          ...(srcPool.fiveHourResetAt !== undefined ? { resetAt: srcPool.fiveHourResetAt } : {}),
          ...(srcPool.fiveHourResetInSeconds !== undefined
            ? { resetInSeconds: srcPool.fiveHourResetInSeconds }
            : {}),
          ...(srcPool.fiveHourResetInMinutes !== undefined
            ? { resetInMinutes: srcPool.fiveHourResetInMinutes }
            : {}),
          ...(srcPool.fiveHourResetInHours !== undefined
            ? { resetInHours: srcPool.fiveHourResetInHours }
            : {}),
          ...(srcPool.fiveHourResetInText !== undefined
            ? { resetInText: srcPool.fiveHourResetInText }
            : {}),
        },
        weekly: {
          ...(srcPool.weekly || {}),
          ...(srcPool.weeklyRemainingPct !== undefined
            ? { remainingPct: srcPool.weeklyRemainingPct }
            : {}),
          ...(srcPool.weeklyResetAt !== undefined ? { resetAt: srcPool.weeklyResetAt } : {}),
          ...(srcPool.weeklyResetInSeconds !== undefined
            ? { resetInSeconds: srcPool.weeklyResetInSeconds }
            : {}),
          ...(srcPool.weeklyResetInMinutes !== undefined
            ? { resetInMinutes: srcPool.weeklyResetInMinutes }
            : {}),
          ...(srcPool.weeklyResetInHours !== undefined
            ? { resetInHours: srcPool.weeklyResetInHours }
            : {}),
          ...(srcPool.weeklyResetInDays !== undefined
            ? { resetInDays: srcPool.weeklyResetInDays }
            : {}),
          ...(srcPool.weeklyResetInText !== undefined
            ? { resetInText: srcPool.weeklyResetInText }
            : {}),
        },
      };
      for (const [winKey, defWindowMs, tolMs] of [
        ["fiveHour", FIVE_HOUR_MS, 20 * 60_000],
        ["weekly", WEEKLY_MS, 90 * 60_000],
      ]) {
        const wIn = winInputs[winKey];
        if (hasNumericRem(wIn.remainingPct)) {
          incomingPctCount += 1;
          const winAnchorMs = cfgPool?.[winKey]?.anchorAt ? Date.parse(cfgPool[winKey].anchorAt) : NaN;
          if (!Number.isFinite(winAnchorMs) || Math.abs(nowMs - winAnchorMs) > 60_000) {
            allPctsMatch = false;
            continue;
          }
          const normRem = round1(clamp(Number(wIn.remainingPct), 0, 100));
          if (cfgPool?.mode !== "calibrated" || cfgPool?.[winKey]?.remainingPct !== normRem) {
            allPctsMatch = false;
          } else if (hasExplicitWinResetInput(wIn)) {
            const incResetMs = Date.parse(resolveResetAtIso(wIn, nowMs, defWindowMs));
            const cfgResetMs = cfgPool?.[winKey]?.resetAt ? Date.parse(cfgPool[winKey].resetAt) : NaN;
            if (
              !Number.isFinite(incResetMs) ||
              !Number.isFinite(cfgResetMs) ||
              Math.abs(incResetMs - cfgResetMs) > tolMs
            ) {
              allPctsMatch = false;
            }
          }
        }
      }
    }
    if (incomingPctCount > 0 && allPctsMatch) {
      return {
        config,
        configPath: path.join(configDir, "quota_config.json"),
        account: {
          key: config.activeAccountKey || null,
          label: config.activeAccountLabel || null,
          switchedAt: config.accountSwitchedAt || null,
          autoSwitched: Boolean(autoSwitched),
          needsCalibration: Boolean(config.needsCalibration),
        },
        deduplicated: true,
        ...(parsedOfficial ? { parsed: parsedOfficial } : {}),
      };
    }
  }

  if (isSwitchAccount) {
    config.accountSwitchedAt = nowIso;
    config.needsCalibration = true;
    config.pools.gemini = createFreshSwitchedPoolConfig("gemini", config.planTier, nowMs);
    config.pools.claudeGpt = createFreshSwitchedPoolConfig("claudeGpt", config.planTier, nowMs);
  }

  config.carpool = normalizeCarpoolConfig(config.carpool);
  const prevWeeklyStateByPool = {
    gemini: {
      remainingPct: config.pools.gemini?.weekly?.remainingPct ?? null,
      resetAt: config.pools.gemini?.weekly?.resetAt || null,
      budgetUsd: config.pools.gemini?.weekly?.budgetUsd || null,
    },
    claudeGpt: {
      remainingPct: config.pools.claudeGpt?.weekly?.remainingPct ?? null,
      resetAt: config.pools.claudeGpt?.weekly?.resetAt || null,
      budgetUsd: config.pools.claudeGpt?.weekly?.budgetUsd || null,
    },
  };

  if (hasCarpoolEdit) {
    const cp = payload.carpool;
    if (typeof cp.enabled === "boolean") {
      config.carpool.enabled = cp.enabled;
    }
    let seatsChanged = false;
    if (cp.seats !== undefined && cp.seats !== null && cp.seats !== "") {
      const parsedSeats = Number.parseInt(String(cp.seats), 10);
      if (Number.isFinite(parsedSeats)) {
        const clampedSeats = clamp(parsedSeats, 2, 10);
        seatsChanged = clampedSeats !== config.carpool.seats;
        config.carpool.seats = clampedSeats;
      }
    }
    if (cp.warnThresholdPct !== undefined && cp.warnThresholdPct !== null && cp.warnThresholdPct !== "") {
      const parsedWarn = Number(cp.warnThresholdPct);
      if (Number.isFinite(parsedWarn) && parsedWarn >= 1 && parsedWarn <= 100) {
        config.carpool.warnThresholdPct = round1(parsedWarn);
      }
    } else if (seatsChanged) {
      config.carpool.warnThresholdPct = round1(100 / config.carpool.seats);
    }
  }

  const accountSwitchedAtMs = config.accountSwitchedAt ? Date.parse(config.accountSwitchedAt) : 0;
  const minTurnMs = Number.isFinite(accountSwitchedAtMs) && accountSwitchedAtMs > 0 ? accountSwitchedAtMs : 0;

  let turnsByPool = null;
  let pricingTable = null;
  let effMinTelemetryTurnMs = null;
  if (Array.isArray(options.allTurns) && options.allTurns.length > 0) {
    turnsByPool = { gemini: [], claudeGpt: [] };
    let minAllMs = Infinity;
    for (const t of options.allTurns) {
      const ts = Number(t?.createdAtMs);
      if (Number.isFinite(ts) && ts > 0 && ts < minAllMs) minAllMs = ts;
      if (minTurnMs > 0 && ts < minTurnMs) continue;
      const info = resolveModelInfo(t.model);
      if (info.poolId === "gemini") turnsByPool.gemini.push(t);
      else if (info.poolId === "claudeGpt") turnsByPool.claudeGpt.push(t);
    }
    effMinTelemetryTurnMs = Number.isFinite(minAllMs) ? minAllMs : null;
    pricingTable = options.pricingTable || loadPricingTable(configDir);
  }

  // Tier switch fix & preset budget synchronization
  if (!isSwitchAccount) {
    for (const poolId of ["gemini", "claudeGpt"]) {
      const tierBudgets = getTierPoolBudgets(config.planTier, poolId);
      const poolCfg = config.pools[poolId];
      for (const [winKey, tierField] of [
        ["fiveHour", "fiveHourBudgetUsd"],
        ["weekly", "weeklyBudgetUsd"],
      ]) {
        const winCfg = poolCfg[winKey];
        const tierBudgetUsd = tierBudgets[tierField];
        const winSource = winCfg.budgetSource || (winCfg.customBudgetUsd ? "manual" : "preset");
        if (tierChanged) {
          if (winSource !== "manual") {
            const ewls =
              existingHistory.length > 0
                ? computeEwlsBudgetUsd(existingHistory, {
                    planTier: config.planTier,
                    accountKey: config.activeAccountKey,
                    poolId,
                    windowKey: winKey,
                    nowMs,
                    tierBudgetUsd,
                    poolTurns: turnsByPool ? turnsByPool[poolId] : null,
                    minTelemetryTurnMs: effMinTelemetryTurnMs,
                    accountSwitchedAtMs: minTurnMs,
                    pricingTable,
                    carpoolEnabled: Boolean(config.carpool?.enabled),
                  })
                : null;
            if (ewls) {
              winCfg.budgetUsd = ewls.budgetUsd;
              winCfg.budgetSource = "learned";
              winCfg.customBudgetUsd = false;
              winCfg.wlsSamples = ewls.sampleCount;
              winCfg.wlsCumDeltaPct = ewls.totalDeltaPct;
              winCfg.wlsRmsePct = ewls.rmsePct;
            } else {
              winCfg.budgetUsd = tierBudgetUsd;
              winCfg.budgetSource = "preset";
              winCfg.customBudgetUsd = false;
              delete winCfg.wlsSamples;
              delete winCfg.wlsCumDeltaPct;
              delete winCfg.wlsRmsePct;
            }
          }
        } else if (winSource === "preset") {
          winCfg.budgetUsd = tierBudgetUsd;
          winCfg.budgetSource = "preset";
          winCfg.customBudgetUsd = false;
        }
      }
    }
  }

  const recordedSpans = {};
  const recordSpan = (poolId, winKey, span) => {
    if (!recordedSpans[poolId]) recordedSpans[poolId] = {};
    recordedSpans[poolId][winKey] = span;
  };

  const getPoolLearnCtx = (poolId) => ({
    planTier: config.planTier,
    accountKey: config.activeAccountKey || null,
    accountSwitchedAtMs: minTurnMs,
    minTelemetryTurnMs: effMinTelemetryTurnMs,
    source: effectiveSource,
    poolTurns: turnsByPool ? turnsByPool[poolId] : null,
    pricingTable,
    disableEmaLearn: isSwitchAccount || options.disableEmaLearn === true,
    carpoolEnabled: Boolean(config.carpool?.enabled),
    historyEntries: existingHistory,
    recordSpan,
  });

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

  // Carpool cycle reconciliation (natural expiry / resetAt shift > 3h / rebound >= 10%) & explicit carpool actions
  const archiveCarpoolCycleForPool = (poolId, reason, prevWeekly, nextResetIso) => {
    const cpState = config.carpool.pools[poolId] || createDefaultCarpoolPoolState();
    const prevBounds = resolveCarpoolCycleBounds(prevWeekly, cpState, nowMs, minTurnMs);
    const prevResetMs = prevWeekly?.resetAt ? Date.parse(prevWeekly.resetAt) : NaN;
    const spendEndMs =
      reason === "natural_reset" &&
      Number.isFinite(prevResetMs) &&
      prevResetMs > prevBounds.cycleStartMs &&
      prevResetMs < nowMs
        ? prevResetMs
        : nowMs;
    const prevSpend = turnsByPool
      ? measureLocalCycleSpend(
          turnsByPool[poolId] || [],
          prevBounds.cycleStartMs,
          spendEndMs,
          poolId,
          pricingTable || DEFAULT_PRICING_TABLE,
          minTurnMs
        )
      : { quotaCostUsd: 0 };
    const prevBudgetUsd =
      Number(prevWeekly?.budgetUsd) > 0
        ? Number(prevWeekly.budgetUsd)
        : getTierPoolBudgets(config.planTier, poolId).weeklyBudgetUsd;
    const prevAccountUsedPct =
      prevWeekly?.remainingPct != null && Number.isFinite(Number(prevWeekly.remainingPct))
        ? round1(clamp(100 - Number(prevWeekly.remainingPct), 0, 100))
        : null;
    const maxLocalCap = prevAccountUsedPct !== null ? prevAccountUsedPct : 100;
    const prevLocalPct =
      prevBudgetUsd > 0
        ? round1(
            clamp(
              (prevSpend.quotaCostUsd / prevBudgetUsd) * 100 + (Number(cpState.manualOffsetPct) || 0),
              0,
              maxLocalCap
            )
          )
        : 0;
    const archived = {
      startedAt: prevBounds.cycleStartAt,
      endedAt: new Date(spendEndMs).toISOString(),
      resetAt: prevWeekly?.resetAt || cpState.cycleResetAt || null,
      reason,
      localSharePct: prevLocalPct,
      accountUsedPct: prevAccountUsedPct,
      localQuotaCostUsd: prevSpend.quotaCostUsd,
    };
    const prevList = Array.isArray(cpState.previousCycles)
      ? cpState.previousCycles.slice(0, CARPOOL_MAX_PREVIOUS_CYCLES - 1)
      : [];
    const nextResetMs = nextResetIso ? Date.parse(nextResetIso) : NaN;
    let nextStartIso = nowIso;
    if (reason === "natural_reset" && Number.isFinite(nextResetMs) && nextResetMs > nowMs) {
      nextStartIso = new Date(Math.min(nowMs, nextResetMs - WEEKLY_MS)).toISOString();
    }
    config.carpool.pools[poolId] = {
      cycleStartAt: nextStartIso,
      cycleResetAt: Number.isFinite(nextResetMs) ? new Date(nextResetMs).toISOString() : null,
      cycleResetReason: reason,
      manualOffsetPct: 0,
      previousCycles: [archived, ...prevList].slice(0, CARPOOL_MAX_PREVIOUS_CYCLES),
    };
  };

  if (!isSwitchAccount && payload.resetToDefault !== true) {
    for (const poolId of ["gemini", "claudeGpt"]) {
      const prevW = prevWeeklyStateByPool[poolId];
      const nextW = config.pools[poolId]?.weekly;
      const cpState = config.carpool.pools[poolId] || createDefaultCarpoolPoolState();
      const prevResetMs = prevW?.resetAt ? Date.parse(prevW.resetAt) : NaN;
      const nextResetMs = nextW?.resetAt ? Date.parse(nextW.resetAt) : NaN;
      const prevRem =
        prevW?.remainingPct !== null && prevW?.remainingPct !== undefined && Number.isFinite(Number(prevW.remainingPct))
          ? Number(prevW.remainingPct)
          : null;
      const nextRem =
        nextW?.remainingPct !== null && nextW?.remainingPct !== undefined && Number.isFinite(Number(nextW.remainingPct))
          ? Number(nextW.remainingPct)
          : null;

      let resetReason = null;
      if (Number.isFinite(prevResetMs) && nowMs >= prevResetMs && Number.isFinite(nextResetMs) && nextResetMs > prevResetMs) {
        resetReason = "natural_reset";
      } else if (
        Number.isFinite(prevResetMs) &&
        Number.isFinite(nextResetMs) &&
        Math.abs(nextResetMs - prevResetMs) > CARPOOL_RESET_SHIFT_TOLERANCE_MS &&
        (nextRem === null || prevRem === null || nextRem > prevRem || nextRem >= 95)
      ) {
        resetReason = "reset_time_shifted";
      } else if (
        prevRem !== null &&
        nextRem !== null &&
        (nextRem - prevRem >= CARPOOL_REBOUND_PCT_THRESHOLD ||
          (nextRem >= CARPOOL_FULL_REBOUND_TARGET_PCT && prevRem <= CARPOOL_FULL_REBOUND_MIN_PREV_PCT))
      ) {
        resetReason = "fraction_rebounded";
      }

      if (resetReason) {
        archiveCarpoolCycleForPool(poolId, resetReason, prevW, nextW?.resetAt || null);
      } else if (Number.isFinite(nextResetMs)) {
        cpState.cycleResetAt = new Date(nextResetMs).toISOString();
      }
    }
  }

  if (hasCarpoolEdit) {
    const cp = payload.carpool;
    if (cp.resetCycle === true || cp.resetCycle === "gemini" || cp.resetCycle === "claudeGpt") {
      const targetPools = cp.resetCycle === true ? ["gemini", "claudeGpt"] : [cp.resetCycle];
      for (const pid of targetPools) {
        archiveCarpoolCycleForPool(pid, "manual_reset", config.pools[pid]?.weekly, config.pools[pid]?.weekly?.resetAt || null);
      }
    }
    if (cp.unlockBudgetPoolId === "gemini" || cp.unlockBudgetPoolId === "claudeGpt") {
      const pid = cp.unlockBudgetPoolId;
      const tierB = getTierPoolBudgets(config.planTier, pid).weeklyBudgetUsd;
      const win = config.pools[pid]?.weekly;
      if (win) {
        win.budgetSource = "preset";
        win.customBudgetUsd = false;
        win.budgetUsd = tierB;
        delete win.wlsSamples;
        delete win.wlsCumDeltaPct;
        delete win.wlsRmsePct;
      }
      if (config.carpool.pools[pid]) {
        config.carpool.pools[pid].manualOffsetPct = 0;
      }
    }
    if (cp.calibrateLocalShare && typeof cp.calibrateLocalShare === "object") {
      const pid = cp.calibrateLocalShare.poolId === "claudeGpt" ? "claudeGpt" : "gemini";
      const targetPct = Number(cp.calibrateLocalShare.targetLocalPct);
      if (Number.isFinite(targetPct) && targetPct > 0 && targetPct <= 100) {
        const cpState = config.carpool.pools[pid] || createDefaultCarpoolPoolState();
        const bounds = resolveCarpoolCycleBounds(config.pools[pid]?.weekly, cpState, nowMs, minTurnMs);
        const spend = turnsByPool
          ? measureLocalCycleSpend(
              turnsByPool[pid] || [],
              bounds.cycleStartMs,
              nowMs,
              pid,
              pricingTable || DEFAULT_PRICING_TABLE,
              minTurnMs
            )
          : { quotaCostUsd: 0 };
        const tierB = getTierPoolBudgets(config.planTier, pid).weeklyBudgetUsd;
        if (spend.quotaCostUsd > 0.01) {
          const inferredBudget = round1(
            clamp((spend.quotaCostUsd / targetPct) * 100, tierB * 0.25, tierB * 4.0)
          );
          config.pools[pid].weekly.budgetUsd = inferredBudget;
          config.pools[pid].weekly.budgetSource = "manual";
          config.pools[pid].weekly.customBudgetUsd = true;
          config.pools[pid].weekly.deductBy = "usd";
          cpState.manualOffsetPct = 0;
        } else {
          cpState.manualOffsetPct = round1(clamp(targetPct, 0, 100));
        }
        config.carpool.pools[pid] = cpState;
      }
    }
  }

  // Build calibration snapshot for history ledger and detect if a real calibration occurred
  const snapPools = {};
  if (payload.resetToDefault !== true && (effectivePoolsPayload || hasSinglePoolFields)) {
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
  }

  const hasRealCalibration = Boolean(parsedOfficial?.ok) || Object.keys(snapPools).length > 0;
  if (hasRealCalibration) {
    config.needsCalibration = false;
  }

  if (payload.pendingWeeklyResets && typeof payload.pendingWeeklyResets === "object") {
    config.pendingWeeklyResets = structuredClone(payload.pendingWeeklyResets);
  }
  if (payload.lastBonusResets && typeof payload.lastBonusResets === "object") {
    config.lastBonusResets = structuredClone(payload.lastBonusResets);
  }
  const prevUpdatedMs = config.updatedAt ? Date.parse(config.updatedAt) : NaN;
  config.updatedAt =
    (effectiveSource === "swarm_models_passive" || effectiveSource === "mgy_passive") &&
    Number.isFinite(prevUpdatedMs) &&
    prevUpdatedMs > nowMs
      ? new Date(prevUpdatedMs).toISOString()
      : nowIso;
  syncActiveAccountProfile(config, nowIso);

  const configPath = writeQuotaConfigAtomic(configDir, config);
  dynamicWlsMemo.clear();
  passiveAnchorMemo.clear();
  mgyPassiveApplyMemo.clear();

  // Append official calibration snapshot to immutable calibration_history.jsonl ledger
  const shouldRecordHistory =
    !isSwitchAccount &&
    payload.resetToDefault !== true &&
    options.skipHistory !== true &&
    Object.keys(snapPools).length > 0;
  let historyRecorded = false;
  if (shouldRecordHistory) {
    historyRecorded = appendCalibrationHistory(
      {
        capturedAt: nowIso,
        costBasis: QUOTA_COST_BASIS,
        planTier: config.planTier,
        accountKey: config.activeAccountKey || null,
        source: effectiveSource,
        pools: snapPools,
        ...(Object.keys(recordedSpans).length > 0 ? { spans: recordedSpans } : {}),
      },
      configDir
    );
  }

  const baseResult = {
    config,
    configPath,
    account: {
      key: config.activeAccountKey || null,
      label: config.activeAccountLabel || null,
      switchedAt: config.accountSwitchedAt || null,
      autoSwitched: Boolean(autoSwitched),
      needsCalibration: Boolean(config.needsCalibration),
    },
    deduplicated: false,
    ...(historyRecorded ? { historyRecorded: true } : {}),
    ...(Object.keys(recordedSpans).length > 0 ? { recordedSpans } : {}),
  };
  return parsedOfficial ? { ...baseResult, parsed: parsedOfficial } : baseResult;
}
