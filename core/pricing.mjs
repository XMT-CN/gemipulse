import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG_DIR, ensureMigratedConfigDir } from "./config-dir.mjs";

export { DEFAULT_CONFIG_DIR };

export const PRICING_VERSION = "3.4.1";

export const PRICING_DISCLAIMER =
  "本地用量 × 公开 API 参考价 · 并非 Antigravity 官方账单或额度";

export const LONG_CONTEXT_THRESHOLD_TOKENS = 200_000;

export const DEFAULT_PRICING_TABLE = Object.freeze({
  // Antigravity routes Model: "flash" / teamwork subagents to gemini-4-hydrogen-tiered-high.
  // Empirically solved across consecutive -9% weekly spans (32% vs 73% tiered mix): k = 0.254 => 0.5x hydrogen ($1/$6/$0.10).
  "gemini-4-hydrogen-tiered-high": Object.freeze({ input: 1.0, output: 6.0, cacheRead: 0.1 }),
  "gemini-4-hydrogen-tiered-medium": Object.freeze({ input: 0.75, output: 4.5, cacheRead: 0.075 }),
  "gemini-4-hydrogen": Object.freeze({ input: 2.0, output: 12.0, cacheRead: 0.2 }),
  "gemini-4-neon": Object.freeze({ input: 2.5, output: 15.0, cacheRead: 0.25 }),
  "gemini-4-carbon": Object.freeze({ input: 6.25, output: 50.0, cacheRead: 0.625 }),
  "gemini-4-argon": Object.freeze({ input: 1.25, output: 10.0, cacheRead: 0.125 }),
  "gemini-pro-orchestrator-neon": Object.freeze({ input: 2.5, output: 15.0, cacheRead: 0.25 }),
  "gemini-pro-orchestrator-hydrogen": Object.freeze({ input: 2.0, output: 12.0, cacheRead: 0.2 }),
  "gemini-pro-orchestrator-argon": Object.freeze({ input: 1.25, output: 10.0, cacheRead: 0.125 }),
  "gemini-pro-orchestrator-carbon": Object.freeze({ input: 6.25, output: 50.0, cacheRead: 0.625 }),
  "gemini-pro-orchestrator": Object.freeze({ input: 6.25, output: 50.0, cacheRead: 0.625 }),
  "gemini-3.8-flash": Object.freeze({ input: 0.3, output: 2.5, cacheRead: 0.03 }),
  "gemini-flash-worker-agy": Object.freeze({ input: 0.3, output: 2.5, cacheRead: 0.03 }),
  "gemini-flash": Object.freeze({ input: 0.3, output: 2.5, cacheRead: 0.03 }),
  "claude-opus-5-5": Object.freeze({ input: 5.0, output: 25.0, cacheRead: 0.5 }),
  "claude-sonnet-5-5": Object.freeze({ input: 3.0, output: 15.0, cacheRead: 0.3 }),
  "claude-opus-4-7": Object.freeze({ input: 5.0, output: 25.0, cacheRead: 0.5 }),
  "claude-sonnet-4-7": Object.freeze({ input: 3.0, output: 15.0, cacheRead: 0.3 }),
  "claude-opus-4-6": Object.freeze({ input: 5.0, output: 25.0, cacheRead: 0.5 }),
  "claude-sonnet-4-6": Object.freeze({ input: 3.0, output: 15.0, cacheRead: 0.3 }),
  "claude-opus-4-5": Object.freeze({ input: 5.0, output: 25.0, cacheRead: 0.5 }),
  "claude-sonnet-4-5": Object.freeze({ input: 3.0, output: 15.0, cacheRead: 0.3 }),
  "claude-haiku-4-5": Object.freeze({ input: 1.0, output: 5.0, cacheRead: 0.1 }),
  "claude-opus": Object.freeze({ input: 5.0, output: 25.0, cacheRead: 0.5 }),
  "claude-sonnet": Object.freeze({ input: 3.0, output: 15.0, cacheRead: 0.3 }),
  "claude-haiku": Object.freeze({ input: 1.0, output: 5.0, cacheRead: 0.1 }),
  "gpt-oss-120b": Object.freeze({ input: 0.5, output: 1.5, cacheRead: 0.05 }),
});

function sanitizeRates(raw, fallback = null) {
  if (!raw || typeof raw !== "object") return null;
  const input = Number(raw.input);
  const output = Number(raw.output);
  const cacheRead = raw.cacheRead !== undefined ? Number(raw.cacheRead) : fallback?.cacheRead ?? 0;
  if (
    !Number.isFinite(input) ||
    input < 0 ||
    !Number.isFinite(output) ||
    output < 0 ||
    !Number.isFinite(cacheRead) ||
    cacheRead < 0
  ) {
    return null;
  }
  const res = { input, output, cacheRead };
  if (raw.longContext && typeof raw.longContext === "object") {
    const lc = sanitizeRates(raw.longContext, fallback?.longContext || null);
    if (lc) res.longContext = lc;
  } else if (fallback?.longContext && raw.longContext !== null) {
    res.longContext = { ...fallback.longContext };
  }
  return res;
}

const pricingFileCache = new Map();
const pricingIndexCache = new WeakMap();

function getPricingIndex(pricingTable) {
  let index = pricingIndexCache.get(pricingTable);
  if (index) return index;
  const entries = [];
  for (const [rawPrefix, rates] of Object.entries(pricingTable)) {
    const prefix = rawPrefix.toLowerCase();
    if (!prefix || !rates) continue;
    entries.push([prefix, rates]);
  }
  // Longest prefix first so the first match wins immediately.
  entries.sort((a, b) => b[0].length - a[0].length);
  index = { entries, byModel: new Map() };
  pricingIndexCache.set(pricingTable, index);
  return index;
}

function resolveModelRates(normalizedModel, pricingTable) {
  const index = getPricingIndex(pricingTable);
  if (index.byModel.has(normalizedModel)) {
    return index.byModel.get(normalizedModel);
  }
  let matched = null;
  for (let i = 0; i < index.entries.length; i++) {
    const entry = index.entries[i];
    if (normalizedModel.startsWith(entry[0])) {
      matched = { prefix: entry[0], rates: entry[1] };
      break;
    }
  }
  if (index.byModel.size < 2048) {
    index.byModel.set(normalizedModel, matched);
  }
  return matched;
}

/**
 * Load pricing table from <configDir>/pricing.json merged over DEFAULT_PRICING_TABLE.
 */
export function loadPricingTable(configDir = DEFAULT_CONFIG_DIR) {
  ensureMigratedConfigDir(configDir);
  const cacheKey = typeof configDir === "string" ? configDir : "";
  const pricingPath = cacheKey ? path.join(cacheKey, "pricing.json") : "";
  let fileSig = "missing";
  if (pricingPath) {
    try {
      const st = fs.statSync(pricingPath);
      if (st.isFile()) {
        fileSig = `${st.mtimeMs}:${st.size}`;
      }
    } catch {
      fileSig = "missing";
    }
  }
  const cached = pricingFileCache.get(cacheKey);
  if (cached && cached.sig === fileSig) {
    return cached.table;
  }

  const table = {};
  for (const [key, rates] of Object.entries(DEFAULT_PRICING_TABLE)) {
    table[key.toLowerCase()] = rates.longContext
      ? { ...rates, longContext: { ...rates.longContext } }
      : { ...rates };
  }

  if (!cacheKey || fileSig === "missing") {
    pricingFileCache.set(cacheKey, { sig: fileSig, table });
    return table;
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(pricingPath, "utf8"));
  } catch {
    pricingFileCache.set(cacheKey, { sig: fileSig, table });
    return table;
  }
  if (!parsed || typeof parsed !== "object") {
    pricingFileCache.set(cacheKey, { sig: fileSig, table });
    return table;
  }

  const overrides =
    parsed.models && typeof parsed.models === "object" && !Array.isArray(parsed.models)
      ? parsed.models
      : parsed;

  for (const [rawKey, rawVal] of Object.entries(overrides)) {
    if (rawKey === "version" || rawKey === "updatedAt" || rawKey === "currency") continue;
    const prefix = String(rawKey || "").trim().toLowerCase();
    if (!prefix) continue;
    const valid = sanitizeRates(rawVal, table[prefix]);
    if (valid) {
      table[prefix] = valid;
    }
  }

  pricingFileCache.set(cacheKey, { sig: fileSig, table });
  return table;
}

/**
 * Estimate reference USD cost and cache savings for one model call using longest case-insensitive prefix match.
 */
export function estimateCallCost(
  { model, inputTokens = 0, outputTokens = 0, cacheReadTokens = 0 } = {},
  pricingTable = DEFAULT_PRICING_TABLE
) {
  const normalized = typeof model === "string" ? model.trim().toLowerCase() : "";
  if (!normalized || normalized === "unknown" || !pricingTable || typeof pricingTable !== "object") {
    return { costUsd: 0, priced: false };
  }

  const matched = resolveModelRates(normalized, pricingTable);
  if (!matched) {
    return { costUsd: 0, priced: false };
  }

  const bestPrefix = matched.prefix;
  const bestRates = matched.rates;
  const inp = Math.max(0, Number(inputTokens) || 0);
  const out = Math.max(0, Number(outputTokens) || 0);
  const cr = Math.max(0, Number(cacheReadTokens) || 0);
  const promptTokens = inp + cr;
  const activeRates =
    promptTokens > LONG_CONTEXT_THRESHOLD_TOKENS && bestRates.longContext
      ? bestRates.longContext
      : bestRates;
  const costUsd =
    (inp * activeRates.input + out * activeRates.output + cr * activeRates.cacheRead) / 1_000_000;
  const cacheSavedUsd =
    (cr * Math.max(0, activeRates.input - activeRates.cacheRead)) / 1_000_000;

  return {
    costUsd: Number.isFinite(costUsd) ? costUsd : 0,
    cacheSavedUsd: Number.isFinite(cacheSavedUsd) ? cacheSavedUsd : 0,
    priced: true,
    matchedPrefix: bestPrefix,
  };
}

/**
 * Fast combined estimate returning costUsd, costWithoutCacheUsd, and cacheSavedUsd in a single lookup.
 */
export function estimateCallCostBundle(
  { model, inputTokens = 0, outputTokens = 0, cacheReadTokens = 0 } = {},
  pricingTable = DEFAULT_PRICING_TABLE
) {
  const normalized = typeof model === "string" ? model.trim().toLowerCase() : "";
  if (!normalized || normalized === "unknown" || !pricingTable || typeof pricingTable !== "object") {
    return { costUsd: 0, costWithoutCacheUsd: 0, cacheSavedUsd: 0, priced: false };
  }
  const matched = resolveModelRates(normalized, pricingTable);
  if (!matched) {
    return { costUsd: 0, costWithoutCacheUsd: 0, cacheSavedUsd: 0, priced: false };
  }
  const bestRates = matched.rates;
  const inp = Math.max(0, Number(inputTokens) || 0);
  const out = Math.max(0, Number(outputTokens) || 0);
  const cr = Math.max(0, Number(cacheReadTokens) || 0);
  const promptTokens = inp + cr;
  const activeRates =
    promptTokens > LONG_CONTEXT_THRESHOLD_TOKENS && bestRates.longContext
      ? bestRates.longContext
      : bestRates;
  const costUsd =
    (inp * activeRates.input + out * activeRates.output + cr * activeRates.cacheRead) / 1_000_000;
  const costWithoutCacheUsd =
    cr > 0
      ? ((inp + cr) * activeRates.input + out * activeRates.output) / 1_000_000
      : costUsd;
  const cacheSavedUsd =
    (cr * Math.max(0, activeRates.input - activeRates.cacheRead)) / 1_000_000;
  return {
    costUsd: Number.isFinite(costUsd) ? costUsd : 0,
    costWithoutCacheUsd: Number.isFinite(costWithoutCacheUsd) ? costWithoutCacheUsd : 0,
    cacheSavedUsd: Number.isFinite(cacheSavedUsd) ? cacheSavedUsd : 0,
    priced: true,
    matchedPrefix: matched.prefix,
  };
}

/**
 * Estimate reference USD cost for a single turn (reusing precomputed turn.costUsd when valid).
 */
export function estimateTurnCostUsd(turn, pricingTable = DEFAULT_PRICING_TABLE) {
  if (!turn || typeof turn !== "object") return 0;
  if (Number.isFinite(turn.costUsd) && turn.costUsd >= 0) {
    return turn.costUsd;
  }
  const hasBreakdown =
    turn.inputTokens !== undefined ||
    turn.outputTokens !== undefined ||
    turn.cacheReadTokens !== undefined;
  const payload = hasBreakdown
    ? turn
    : {
        model: turn.model,
        inputTokens: Math.max(0, Number(turn.totalTokens) || 0),
        outputTokens: 0,
        cacheReadTokens: 0,
      };
  return estimateCallCost(payload, pricingTable).costUsd;
}
