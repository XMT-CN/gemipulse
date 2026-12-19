import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG_DIR, ensureMigratedConfigDir } from "./config-dir.mjs";
import { writeFileAtomicSync } from "./platform.mjs";

export { DEFAULT_CONFIG_DIR };

export const PRICING_VERSION = "3.4.1";
export const DYNAMIC_PRICING_CACHE_FILENAME = "dynamic_pricing_cache.json";
export const DYNAMIC_PRICING_TTL_MS = 24 * 3600_000;
export const MODELS_DEV_API_URL = "https://models.dev/api.json";

export const PLAN_MONTHLY_PRICE_USD = Object.freeze({
  free: 0,
  pro: 20,
  ultra5x: 100,
  ultra: 200,
});

export const PLAN_TIER_DISPLAY_LABELS = Object.freeze({
  free: "Free",
  pro: "Pro",
  ultra5x: "Ultra 5x",
  ultra: "Ultra 20x",
});

export const PRICING_DISCLAIMER =
  "本地用量 × 公开 API 参考价 · 并非 Antigravity 官方账单或额度";

export const LONG_CONTEXT_THRESHOLD_TOKENS = 200_000;

export const DEFAULT_PRICING_TABLE = Object.freeze({
  // Antigravity routes Model: "flash" / teamwork subagents to gemini-4-hydrogen-tiered-*.
  // Empirically solved across consecutive -9% weekly spans (32% vs 73% tiered mix): k = 0.254 => 0.5x hydrogen ($1/$6/$0.10).
  "gemini-4-hydrogen-tiered-xhigh": Object.freeze({ input: 1.0, output: 6.0, cacheRead: 0.1 }),
  "gemini-4-hydrogen-tiered-high": Object.freeze({ input: 1.0, output: 6.0, cacheRead: 0.1 }),
  "gemini-4-hydrogen-tiered-medium": Object.freeze({ input: 0.75, output: 4.5, cacheRead: 0.075 }),
  "gemini-4-hydrogen": Object.freeze({ input: 2.0, output: 12.0, cacheRead: 0.2 }),
  "gemini-4-helium": Object.freeze({ input: 2.0, output: 12.0, cacheRead: 0.2 }),
  "gemini-4-neon": Object.freeze({ input: 2.5, output: 15.0, cacheRead: 0.25 }),
  "gemini-4-carbon": Object.freeze({ input: 6.25, output: 50.0, cacheRead: 0.625 }),
  "gemini-4-argon": Object.freeze({ input: 1.25, output: 10.0, cacheRead: 0.125 }),
  "gemini-pro-orchestrator-neon": Object.freeze({ input: 2.5, output: 15.0, cacheRead: 0.25 }),
  "gemini-pro-orchestrator-hydrogen": Object.freeze({ input: 2.0, output: 12.0, cacheRead: 0.2 }),
  "gemini-pro-orchestrator-helium": Object.freeze({ input: 2.0, output: 12.0, cacheRead: 0.2 }),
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
  const rawCacheCreation =
    raw.cacheCreation !== undefined
      ? Number(raw.cacheCreation)
      : fallback?.cacheCreation !== undefined
        ? Number(fallback.cacheCreation)
        : NaN;
  if (Number.isFinite(rawCacheCreation) && rawCacheCreation >= 0) {
    res.cacheCreation = rawCacheCreation;
  }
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
const dynamicPricingInFlight = new Map();

/**
 * Compute monthly subscription ROI multiple (e.g. Ultra 4.8x, carpool per-seat 14.4x).
 */
export function computeMonthlyPlanRoi({
  thisMonthCostUsd = 0,
  planTier = "ultra",
  carpoolEnabled = false,
  carpoolSeats = 1,
} = {}) {
  const normTier = String(planTier || "ultra").trim().toLowerCase();
  const tierKey =
    normTier === "pro" || normTier === "free" || normTier === "ultra5x" || normTier === "ultra"
      ? normTier
      : "ultra";
  const planMonthlyUsd = PLAN_MONTHLY_PRICE_USD[tierKey] ?? PLAN_MONTHLY_PRICE_USD.ultra;
  const planLabel = PLAN_TIER_DISPLAY_LABELS[tierKey] || "Ultra";
  const costUsd = Math.max(0, Number(thisMonthCostUsd) || 0);
  const seats = carpoolEnabled && Number(carpoolSeats) > 1 ? Math.round(Number(carpoolSeats)) : 1;
  const seatMonthlyUsd = planMonthlyUsd > 0 ? Number((planMonthlyUsd / seats).toFixed(2)) : 0;
  const roiMultiple = planMonthlyUsd > 0 ? Number((costUsd / planMonthlyUsd).toFixed(2)) : 0;
  const seatRoiMultiple = seatMonthlyUsd > 0 ? Number((costUsd / seatMonthlyUsd).toFixed(2)) : 0;
  return {
    planTier: tierKey,
    planLabel,
    planMonthlyUsd,
    carpoolEnabled: Boolean(carpoolEnabled && seats > 1),
    carpoolSeats: seats,
    seatMonthlyUsd,
    thisMonthCostUsd: Number(costUsd.toFixed(2)),
    roiMultiple,
    seatRoiMultiple,
  };
}

/**
 * Extract normalized per-1M USD rates from a models.dev /api.json catalog payload.
 * Focuses on google / anthropic / openai providers so newly released models are priced automatically.
 */
export function parseModelsDevCatalog(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return {};
  }
  const allowedProviders = new Set(["google", "anthropic", "openai", "google-vertex", "google-vertex-anthropic"]);
  const out = {};
  for (const [providerId, providerObj] of Object.entries(payload)) {
    if (!allowedProviders.has(String(providerId || "").toLowerCase())) continue;
    const models = providerObj?.models;
    if (!models || typeof models !== "object") continue;
    for (const [rawModelId, modelObj] of Object.entries(models)) {
      const cost = modelObj?.cost;
      if (!cost || typeof cost !== "object") continue;
      const input = Number(cost.input);
      const output = Number(cost.output);
      if (!Number.isFinite(input) || input < 0 || !Number.isFinite(output) || output < 0) continue;
      if (input === 0 && output === 0) continue;
      const rawCacheRead = Number(cost.cache_read ?? cost.cacheRead);
      const cacheRead =
        Number.isFinite(rawCacheRead) && rawCacheRead >= 0
          ? rawCacheRead
          : Number((input * 0.1).toFixed(4));
      const rawCacheWrite = Number(cost.cache_write ?? cost.cacheWrite ?? cost.cache_creation);
      const entry = { input, output, cacheRead };
      if (Number.isFinite(rawCacheWrite) && rawCacheWrite >= 0) {
        entry.cacheCreation = rawCacheWrite;
      }
      const cleanKey = String(rawModelId || "")
        .trim()
        .toLowerCase()
        .replace(/^(google|anthropic|openai)\//, "");
      if (!cleanKey) continue;
      // Keep canonical provider entry if already present from primary provider
      if (!out[cleanKey] || ["google", "anthropic", "openai"].includes(String(providerId).toLowerCase())) {
        out[cleanKey] = entry;
      }
    }
  }
  return out;
}

/**
 * Synchronously persist a parsed dynamic pricing catalog to <configDir>/dynamic_pricing_cache.json.
 */
export function writeDynamicPricingCache(configDir, modelsMap, fetchedAtMs = Date.now()) {
  if (!configDir || typeof configDir !== "string" || !modelsMap || typeof modelsMap !== "object") {
    return null;
  }
  fs.mkdirSync(configDir, { recursive: true });
  const cachePath = path.join(configDir, DYNAMIC_PRICING_CACHE_FILENAME);
  const payload = {
    version: 1,
    source: MODELS_DEV_API_URL,
    fetchedAtMs: Math.round(Number(fetchedAtMs) || Date.now()),
    fetchedAt: new Date(Number(fetchedAtMs) || Date.now()).toISOString(),
    models: modelsMap,
  };
  writeFileAtomicSync(cachePath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8" });
  pricingFileCache.clear();
  return cachePath;
}

/**
 * Fetch and cache dynamic pricing rates from models.dev (with strict timeout & offline resilience).
 */
export async function syncDynamicPricingCatalog(configDir = DEFAULT_CONFIG_DIR, options = {}) {
  const url = typeof options.url === "string" && options.url.trim() ? options.url.trim() : MODELS_DEV_API_URL;
  const timeoutMs = Number.isFinite(Number(options.timeoutMs)) ? Number(options.timeoutMs) : 5000;
  const fetchImpl = typeof options.fetchImpl === "function" ? options.fetchImpl : globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return { ok: false, reason: "fetch_unavailable", count: 0 };
  }
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const resp = await fetchImpl(url, {
      headers: { Accept: "application/json", "User-Agent": `GemiPulse/${PRICING_VERSION}` },
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    if (!resp || !resp.ok) {
      return { ok: false, reason: `http_${resp?.status || 0}`, count: 0 };
    }
    const payload = await resp.json();
    const models = parseModelsDevCatalog(payload);
    const count = Object.keys(models).length;
    if (count === 0) {
      return { ok: false, reason: "empty_catalog", count: 0 };
    }
    const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
    const cachePath = writeDynamicPricingCache(configDir, models, nowMs);
    return { ok: true, count, cachePath, fetchedAtMs: nowMs };
  } catch (err) {
    return { ok: false, reason: err?.name === "AbortError" ? "timeout" : "network_error", count: 0 };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Non-blocking 24h TTL refresh of dynamic pricing cache. Safe to call on startup/poll;
 * skipped automatically for non-default temp configDirs unless options.force === true.
 */
export function maybeRefreshDynamicPricingAsync(configDir = DEFAULT_CONFIG_DIR, options = {}) {
  if (!configDir || typeof configDir !== "string" || options.noNetwork === true) return false;
  if (options.force !== true) {
    try {
      if (path.resolve(configDir) !== path.resolve(DEFAULT_CONFIG_DIR)) {
        return false;
      }
    } catch {
      return false;
    }
  }
  const cacheKey = path.resolve(configDir);
  if (dynamicPricingInFlight.has(cacheKey)) return false;

  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const cachePath = path.join(configDir, DYNAMIC_PRICING_CACHE_FILENAME);
  if (options.force !== true) {
    try {
      const raw = JSON.parse(fs.readFileSync(cachePath, "utf8"));
      const fetchedAtMs = Number(raw?.fetchedAtMs || 0);
      if (Number.isFinite(fetchedAtMs) && fetchedAtMs > 0 && nowMs - fetchedAtMs < DYNAMIC_PRICING_TTL_MS) {
        return false;
      }
    } catch {
      // missing or corrupt -> refresh
    }
  }

  const p = syncDynamicPricingCatalog(configDir, options)
    .catch(() => ({ ok: false }))
    .finally(() => {
      dynamicPricingInFlight.delete(cacheKey);
    });
  dynamicPricingInFlight.set(cacheKey, p);
  return true;
}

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
  if (!matched) {
    // Fallback dot/dash version normalization (e.g. claude-opus-5-5 <-> claude-opus-5.5)
    const altDot = normalizedModel.replace(/-(\d+)-(\d+)(?=$|-)/g, "-$1.$2");
    const altDash = normalizedModel.replace(/-(\d+)\.(\d+)(?=$|-)/g, "-$1-$2");
    const alts = [];
    if (altDot !== normalizedModel) alts.push(altDot);
    if (altDash !== normalizedModel && altDash !== altDot) alts.push(altDash);
    for (const alt of alts) {
      for (let i = 0; i < index.entries.length; i++) {
        const entry = index.entries[i];
        if (alt.startsWith(entry[0])) {
          matched = { prefix: entry[0], rates: entry[1] };
          break;
        }
      }
      if (matched) break;
    }
  }
  if (index.byModel.size < 2048) {
    index.byModel.set(normalizedModel, matched);
  }
  return matched;
}

function cloneRates(rates) {
  return rates.longContext
    ? { ...rates, longContext: { ...rates.longContext } }
    : { ...rates };
}

function scaleRates(rates, factor) {
  if (!rates || !Number.isFinite(factor) || factor <= 0) return null;
  const round4 = (n) => Number((Number(n || 0) * factor).toFixed(4));
  const scaled = {
    input: round4(rates.input),
    output: round4(rates.output),
    cacheRead: round4(rates.cacheRead),
  };
  if (Number.isFinite(rates.cacheCreation) && rates.cacheCreation >= 0) {
    scaled.cacheCreation = round4(rates.cacheCreation);
  }
  return scaled;
}

function loadPricingTableInternal(configDir = DEFAULT_CONFIG_DIR, mode = "quota") {
  ensureMigratedConfigDir(configDir);
  const rawKey = typeof configDir === "string" ? configDir : "";
  const cacheKey = `${mode}:${rawKey}`;
  const pricingPath = rawKey ? path.join(rawKey, "pricing.json") : "";
  const dynamicPath = rawKey ? path.join(rawKey, DYNAMIC_PRICING_CACHE_FILENAME) : "";
  let fileSig = "missing";
  let dynSig = "missing";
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
  if (dynamicPath) {
    try {
      const st = fs.statSync(dynamicPath);
      if (st.isFile()) {
        dynSig = `${st.mtimeMs}:${st.size}`;
      }
    } catch {
      dynSig = "missing";
    }
  }
  const combinedSig = `${fileSig}|${dynSig}`;
  const cached = pricingFileCache.get(cacheKey);
  if (cached && cached.sig === combinedSig) {
    return cached.table;
  }

  let dynEntries = null;
  if (rawKey && dynSig !== "missing") {
    try {
      const dynParsed = JSON.parse(fs.readFileSync(dynamicPath, "utf8"));
      const dynModels =
        dynParsed?.models && typeof dynParsed.models === "object" && !Array.isArray(dynParsed.models)
          ? dynParsed.models
          : null;
      if (dynModels) {
        dynEntries = {};
        for (const [rawModelKey, rawVal] of Object.entries(dynModels)) {
          const prefix = String(rawModelKey || "").trim().toLowerCase();
          if (!prefix) continue;
          const valid = sanitizeRates(rawVal, null);
          if (valid) {
            dynEntries[prefix] = valid;
          }
        }
      }
    } catch {
      dynEntries = null;
    }
  }

  const table = {};
  if (mode === "display") {
    // Display reference cost mode:
    // Layer 1 (lowest): built-in defaults (covers Antigravity-only models not yet on models.dev)
    for (const [key, rates] of Object.entries(DEFAULT_PRICING_TABLE)) {
      table[key.toLowerCase()] = cloneRates(rates);
    }
    // Layer 2: models.dev live API catalog wins for public reference pricing
    if (dynEntries) {
      for (const [prefix, valid] of Object.entries(dynEntries)) {
        table[prefix] = cloneRates(valid);
      }
      // Keep Antigravity orchestrator & tiered aliases synchronized with upstream base models
      const aliasMirrors = [
        ["gemini-pro-orchestrator-neon", "gemini-4-neon", 1],
        ["gemini-pro-orchestrator-carbon", "gemini-4-carbon", 1],
        ["gemini-pro-orchestrator", "gemini-4-carbon", 1],
        ["gemini-pro-orchestrator-argon", "gemini-4-argon", 1],
        ["gemini-pro-orchestrator-hydrogen", "gemini-4-hydrogen", 1],
        ["gemini-pro-orchestrator-helium", "gemini-4-helium", 1],
        ["gemini-4-hydrogen-tiered-xhigh", "gemini-4-hydrogen", 0.5],
        ["gemini-4-hydrogen-tiered-high", "gemini-4-hydrogen", 0.5],
        ["gemini-4-hydrogen-tiered-medium", "gemini-4-hydrogen", 0.375],
      ];
      for (const [aliasKey, baseKey, factor] of aliasMirrors) {
        if (!dynEntries[aliasKey] && dynEntries[baseKey]) {
          const derived = factor === 1 ? cloneRates(dynEntries[baseKey]) : scaleRates(dynEntries[baseKey], factor);
          if (derived) table[aliasKey] = derived;
        }
      }
    }
  } else {
    // Quota weighting mode (quota_v3):
    // Layer 1 (lowest): cached models.dev catalog for newly released upstream models
    if (dynEntries) {
      for (const [prefix, valid] of Object.entries(dynEntries)) {
        table[prefix] = cloneRates(valid);
      }
    }
    // Layer 2: empirically calibrated built-in DEFAULT_PRICING_TABLE (authoritative for quota_v3 weights)
    for (const [key, rates] of Object.entries(DEFAULT_PRICING_TABLE)) {
      table[key.toLowerCase()] = cloneRates(rates);
    }
  }

  if (!rawKey || fileSig === "missing") {
    pricingFileCache.set(cacheKey, { sig: combinedSig, table });
    return table;
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(pricingPath, "utf8"));
  } catch {
    pricingFileCache.set(cacheKey, { sig: combinedSig, table });
    return table;
  }
  if (!parsed || typeof parsed !== "object") {
    pricingFileCache.set(cacheKey, { sig: combinedSig, table });
    return table;
  }

  const overrides =
    parsed.models && typeof parsed.models === "object" && !Array.isArray(parsed.models)
      ? parsed.models
      : parsed;

  // Layer 3 (highest priority): explicit user overrides in pricing.json
  for (const [rawModelKey, rawVal] of Object.entries(overrides)) {
    if (rawModelKey === "version" || rawModelKey === "updatedAt" || rawModelKey === "currency") continue;
    const prefix = String(rawModelKey || "").trim().toLowerCase();
    if (!prefix) continue;
    const valid = sanitizeRates(rawVal, table[prefix]);
    if (valid) {
      table[prefix] = valid;
    }
  }

  pricingFileCache.set(cacheKey, { sig: combinedSig, table });
  return table;
}

/**
 * Load quota-calibration pricing table: dynamic_pricing_cache < DEFAULT_PRICING_TABLE < pricing.json.
 * Keeps empirically calibrated quota_v3 weights stable against upstream API price changes.
 */
export function loadPricingTable(configDir = DEFAULT_CONFIG_DIR) {
  return loadPricingTableInternal(configDir, "quota");
}

/**
 * Load display reference pricing table: DEFAULT_PRICING_TABLE < dynamic_pricing_cache (models.dev) < pricing.json.
 * Keeps dashboard reference costs & monthly ROI aligned with current public API rates.
 */
export function loadDisplayPricingTable(configDir = DEFAULT_CONFIG_DIR) {
  return loadPricingTableInternal(configDir, "display");
}

/**
 * Estimate reference USD cost and cache savings for one model call using longest case-insensitive prefix match.
 */
export function estimateCallCost(
  { model, inputTokens = 0, cacheCreationTokens = 0, outputTokens = 0, cacheReadTokens = 0 } = {},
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
  const cc = Math.max(0, Number(cacheCreationTokens) || 0);
  const out = Math.max(0, Number(outputTokens) || 0);
  const cr = Math.max(0, Number(cacheReadTokens) || 0);
  const promptTokens = inp + cc + cr;
  const activeRates =
    promptTokens > LONG_CONTEXT_THRESHOLD_TOKENS && bestRates.longContext
      ? bestRates.longContext
      : bestRates;
  const cacheWriteRate =
    Number.isFinite(activeRates.cacheCreation) && activeRates.cacheCreation >= 0
      ? activeRates.cacheCreation
      : activeRates.input;
  const costUsd =
    (inp * activeRates.input + cc * cacheWriteRate + out * activeRates.output + cr * activeRates.cacheRead) /
    1_000_000;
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
  { model, inputTokens = 0, cacheCreationTokens = 0, outputTokens = 0, cacheReadTokens = 0 } = {},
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
  const cc = Math.max(0, Number(cacheCreationTokens) || 0);
  const out = Math.max(0, Number(outputTokens) || 0);
  const cr = Math.max(0, Number(cacheReadTokens) || 0);
  const promptTokens = inp + cc + cr;
  const activeRates =
    promptTokens > LONG_CONTEXT_THRESHOLD_TOKENS && bestRates.longContext
      ? bestRates.longContext
      : bestRates;
  const cacheWriteRate =
    Number.isFinite(activeRates.cacheCreation) && activeRates.cacheCreation >= 0
      ? activeRates.cacheCreation
      : activeRates.input;
  const costUsd =
    (inp * activeRates.input + cc * cacheWriteRate + out * activeRates.output + cr * activeRates.cacheRead) /
    1_000_000;
  const costWithoutCacheUsd =
    cr > 0
      ? ((inp + cc + cr) * activeRates.input + out * activeRates.output) / 1_000_000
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
