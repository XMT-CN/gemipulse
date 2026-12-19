/**
 * Model catalog & quota pool mapping for Antigravity telemetry.
 */

export const POOLS = Object.freeze({
  gemini: Object.freeze({
    id: "gemini",
    name: "Gemini Models",
    pillLabel: "Gemini",
    modelsLabel:
      "Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Argon, Gemini 4 Hydrogen, Gemini 4 Helium, Orchestrator (Neon/Carbon/Argon), Gemini 3.8 Flash, Gemini Flash Worker",
  }),
  claudeGpt: Object.freeze({
    id: "claudeGpt",
    name: "Claude and GPT models",
    pillLabel: "Claude/GPT",
    modelsLabel:
      "Claude Opus 5.5, Claude Sonnet 5.5, Claude Opus 4.6, Claude Sonnet 4.6, GPT-OSS 120B",
  }),
});

const TIER_LABELS = Object.freeze({
  xhigh: "XHigh",
  "tiered-xhigh": "Tiered XHigh",
  "tiered-high": "Tiered High",
  "tiered-medium": "Tiered Medium",
  high: "High",
  medium: "Medium",
  low: "Low",
  minimal: "Minimal",
  lite: "Lite",
  thinking: "Thinking",
  "high-thinking": "High Thinking",
  "medium-thinking": "Medium Thinking",
});

const SUPPRESSED_TIER_SUFFIXES = new Set(["n", "default", "standard", "base"]);

const EXACT_MODEL_MAP = Object.freeze({
  "gemini-4-hydrogen": {
    displayName: "Gemini 4 Hydrogen",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  "gemini-4-neon": {
    displayName: "Gemini 4 Neon",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  "gemini-4-carbon": {
    displayName: "Gemini 4 Carbon",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  "gemini-4-argon": {
    displayName: "Gemini 4 Argon",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  "gemini-4-helium": {
    displayName: "Gemini 4 Helium",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  "gemini-3.8-flash": {
    displayName: "Gemini 3.8 Flash",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  "gemini-3.8-flash-n": {
    displayName: "Gemini 3.8 Flash",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  "gemini-flash-worker-agy": {
    displayName: "Gemini Flash Worker (AGY)",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  "gemini-pro-orchestrator": {
    displayName: "Orchestrator (Carbon)",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  "gemini-pro-orchestrator-carbon": {
    displayName: "Orchestrator (Carbon)",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  "gemini-pro-orchestrator-argon": {
    displayName: "Orchestrator (Argon)",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  "gemini-pro-orchestrator-neon": {
    displayName: "Orchestrator (Neon)",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  "gemini-pro-orchestrator-hydrogen": {
    displayName: "Orchestrator (Hydrogen)",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  "gemini-pro-orchestrator-helium": {
    displayName: "Orchestrator (Helium)",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  "claude-opus-5-5": {
    displayName: "Claude Opus 5.5",
    poolId: "claudeGpt",
    contextWindow: 1_000_000,
  },
  "claude-sonnet-5-5": {
    displayName: "Claude Sonnet 5.5",
    poolId: "claudeGpt",
    contextWindow: 1_000_000,
  },
  "claude-opus-4-6": {
    displayName: "Claude Opus 4.6",
    poolId: "claudeGpt",
    contextWindow: 1_000_000,
  },
  "claude-opus-4-6-thinking": {
    displayName: "Claude Opus 4.6 (Thinking)",
    poolId: "claudeGpt",
    contextWindow: 1_000_000,
  },
  "claude-sonnet-4-6": {
    displayName: "Claude Sonnet 4.6",
    poolId: "claudeGpt",
    contextWindow: 1_000_000,
  },
  "claude-opus-4-5": {
    displayName: "Claude Opus 4.5",
    poolId: "claudeGpt",
    contextWindow: 200_000,
  },
  "claude-sonnet-4-5": {
    displayName: "Claude Sonnet 4.5",
    poolId: "claudeGpt",
    contextWindow: 200_000,
  },
  "gpt-oss-120b": {
    displayName: "GPT-OSS 120B",
    poolId: "claudeGpt",
    contextWindow: 128_000,
  },
});

const FAMILY_RULES = [
  {
    prefix: "gemini-4-neon-",
    baseName: "Gemini 4 Neon",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  {
    prefix: "gemini-4-carbon-",
    baseName: "Gemini 4 Carbon",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  {
    prefix: "gemini-4-argon-",
    baseName: "Gemini 4 Argon",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  {
    prefix: "gemini-4-hydrogen-",
    baseName: "Gemini 4 Hydrogen",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  {
    prefix: "gemini-4-helium-",
    baseName: "Gemini 4 Helium",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  {
    prefix: "gemini-pro-orchestrator-neon-",
    baseName: "Orchestrator (Neon)",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  {
    prefix: "gemini-pro-orchestrator-argon-",
    baseName: "Orchestrator (Argon)",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  {
    prefix: "gemini-pro-orchestrator-carbon-",
    baseName: "Orchestrator (Carbon)",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  {
    prefix: "gemini-pro-orchestrator-hydrogen-",
    baseName: "Orchestrator (Hydrogen)",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  {
    prefix: "gemini-pro-orchestrator-helium-",
    baseName: "Orchestrator (Helium)",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  {
    prefix: "gemini-3.8-flash-",
    baseName: "Gemini 3.8 Flash",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  {
    prefix: "gemini-flash-worker-",
    baseName: "Gemini Flash Worker",
    poolId: "gemini",
    contextWindow: 1_000_000,
  },
  {
    prefix: "claude-opus-5-5-",
    baseName: "Claude Opus 5.5",
    poolId: "claudeGpt",
    contextWindow: 1_000_000,
  },
  {
    prefix: "claude-sonnet-5-5-",
    baseName: "Claude Sonnet 5.5",
    poolId: "claudeGpt",
    contextWindow: 1_000_000,
  },
  {
    prefix: "claude-opus-4-6-",
    baseName: "Claude Opus 4.6",
    poolId: "claudeGpt",
    contextWindow: 1_000_000,
  },
  {
    prefix: "claude-sonnet-4-6-",
    baseName: "Claude Sonnet 4.6",
    poolId: "claudeGpt",
    contextWindow: 1_000_000,
  },
  {
    prefix: "claude-opus-4-5-",
    baseName: "Claude Opus 4.5",
    poolId: "claudeGpt",
    contextWindow: 200_000,
  },
  {
    prefix: "claude-sonnet-4-5-",
    baseName: "Claude Sonnet 4.5",
    poolId: "claudeGpt",
    contextWindow: 200_000,
  },
  {
    prefix: "gpt-oss-120b-",
    baseName: "GPT-OSS 120B",
    poolId: "claudeGpt",
    contextWindow: 128_000,
  },
];

function formatTierSuffix(rawTier) {
  if (!rawTier) return "";
  const key = rawTier.toLowerCase();
  if (SUPPRESSED_TIER_SUFFIXES.has(key)) return "";
  if (TIER_LABELS[key]) return TIER_LABELS[key];
  if (key === "agy") return "AGY";
  return rawTier
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase();
      if (lower === "agy") return "AGY";
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ");
}

function formatFallbackName(modelId, prefixToPreserve = {}) {
  const parts = modelId.split(/[-_]+/).filter(Boolean);
  return parts
    .map((part) => {
      const lower = part.toLowerCase();
      if (prefixToPreserve[lower]) return prefixToPreserve[lower];
      if (/^\d+(\.\d+)?$/.test(part)) return part;
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ");
}

function slugifyDisplayPart(rawPart) {
  return String(rawPart || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function appendDisplayTierSuffix(base, rawParen) {
  const paren = typeof rawParen === "string" ? rawParen.trim() : "";
  if (!paren || SUPPRESSED_TIER_SUFFIXES.has(paren.toLowerCase())) {
    return base;
  }
  const tierSlug = slugifyDisplayPart(paren);
  return tierSlug ? `${base}-${tierSlug}` : base;
}

const ORCHESTRATOR_VARIANT_MAP = Object.freeze({
  neon: "gemini-pro-orchestrator-neon",
  carbon: "gemini-pro-orchestrator",
  argon: "gemini-pro-orchestrator-argon",
  hydrogen: "gemini-pro-orchestrator-hydrogen",
  helium: "gemini-pro-orchestrator-helium",
});

/**
 * Infer a canonical model ID from an Antigravity display name (gen_metadata field m[21])
 * when raw model ID (m[19]) is empty or "unknown". Returns null if unrecognized.
 */
export function inferModelIdFromDisplayName(rawDisplayName) {
  const normalized =
    typeof rawDisplayName === "string" ? rawDisplayName.trim().replace(/\s+/g, " ") : "";
  if (!normalized) return null;
  const lower = normalized.toLowerCase();
  if (
    lower === "unknown" ||
    lower === "unknown (legacy)" ||
    lower === "other" ||
    lower === "other models"
  ) {
    return null;
  }

  // Must run before generic Gemini 4 Hydrogen (...) rule.
  if (/^gemini\s+4\s+hydrogen\s*\(\s*orchestrator\s*\)$/i.test(normalized)) {
    return "gemini-flash-worker-agy";
  }

  const workerMatch = normalized.match(/^gemini\s+flash\s+worker(?:\s*\(\s*([^)]+?)\s*\))?$/i);
  if (workerMatch) {
    const suffix = (workerMatch[1] || "").trim().toLowerCase();
    if (!suffix || suffix === "agy" || suffix === "orchestrator") {
      return "gemini-flash-worker-agy";
    }
    const slug = slugifyDisplayPart(suffix);
    return slug ? `gemini-flash-worker-${slug}` : "gemini-flash-worker-agy";
  }

  const orchMatch = normalized.match(
    /^(?:gemini\s+pro\s+)?orchestrator(?:\s*\(\s*([^)]+?)\s*\))?(?:\s*\(\s*([^)]+?)\s*\))?$/i
  );
  if (orchMatch) {
    const first = (orchMatch[1] || "").trim().toLowerCase();
    const mappedBase = ORCHESTRATOR_VARIANT_MAP[first];
    if (mappedBase) {
      const fullBase =
        first === "carbon" && orchMatch[2] ? "gemini-pro-orchestrator-carbon" : mappedBase;
      return appendDisplayTierSuffix(fullBase, orchMatch[2]);
    }
    return "gemini-pro-orchestrator";
  }

  const gemini4Match = normalized.match(
    /^gemini\s+(?:4\s+)?(neon|carbon|argon|hydrogen|helium)(?:\s*\(\s*([^)]+?)\s*\))?$/i
  );
  if (gemini4Match) {
    const family = gemini4Match[1].toLowerCase();
    const paren = (gemini4Match[2] || "").trim();
    if (family === "hydrogen" && /^tiered[\s-]+/i.test(paren)) {
      const tieredSlug = slugifyDisplayPart(paren);
      if (tieredSlug) return `gemini-4-hydrogen-${tieredSlug}`;
    }
    return `gemini-4-${family}`;
  }

  if (/^gemini\s+3\.8\s+flash(?:\s*\(\s*([^)]+?)\s*\))?$/i.test(normalized)) {
    return "gemini-3.8-flash";
  }

  if (/^gemini\s+flash(?:\s*\(\s*([^)]+?)\s*\))?$/i.test(normalized)) {
    return "gemini-flash";
  }

  const geminiGenericMatch = normalized.match(
    /^gemini\s+(\d+(?:\.\d+)?)\s+([a-z0-9]+)(?:\s*\(\s*([^)]+?)\s*\))?$/i
  );
  if (geminiGenericMatch) {
    return `gemini-${geminiGenericMatch[1]}-${geminiGenericMatch[2].toLowerCase()}`;
  }

  const claudeMatch = normalized.match(
    /^claude\s+(opus|sonnet|haiku)(?:\s+(\d+(?:[.\-]\d+)?))?(?:\s*\(\s*([^)]+?)\s*\))?$/i
  );
  if (claudeMatch) {
    const family = claudeMatch[1].toLowerCase();
    const ver = claudeMatch[2] ? `-${claudeMatch[2].replace(/\./g, "-")}` : "";
    return appendDisplayTierSuffix(`claude-${family}${ver}`, claudeMatch[3]);
  }

  const gptOssMatch = normalized.match(/^gpt[\s-]+oss[\s-]+(\d+b)(?:\s*\(\s*([^)]+?)\s*\))?$/i);
  if (gptOssMatch) {
    return appendDisplayTierSuffix(`gpt-oss-${gptOssMatch[1].toLowerCase()}`, gptOssMatch[2]);
  }

  return null;
}

/**
 * List the configured quota pool definitions in display order.
 */
export function listPools() {
  return [POOLS.gemini, POOLS.claudeGpt];
}

/**
 * Look up a pool definition by ID.
 */
export function getPoolById(poolId) {
  return POOLS[poolId] ?? null;
}

/**
 * Resolve a raw model ID from transcript logs into display metadata and pool assignment.
 */
export function resolveModelInfo(rawModelId) {
  const normalized = typeof rawModelId === "string" ? rawModelId.trim() : "";
  if (!normalized || normalized === "unknown") {
    return {
      id: "unknown",
      displayName: "Unknown (Legacy)",
      poolId: "other",
      poolName: "Other / Legacy",
      poolPillLabel: "Other",
      contextWindow: 1_000_000,
    };
  }

  const lower = normalized.toLowerCase();
  const exact = EXACT_MODEL_MAP[lower];
  if (exact) {
    const pool = POOLS[exact.poolId];
    return {
      id: normalized,
      displayName: exact.displayName,
      poolId: exact.poolId,
      poolName: pool.name,
      poolPillLabel: pool.pillLabel,
      contextWindow: exact.contextWindow,
    };
  }

  for (const rule of FAMILY_RULES) {
    if (lower.startsWith(rule.prefix)) {
      const suffix = normalized.slice(rule.prefix.length);
      const tier = formatTierSuffix(suffix);
      const pool = POOLS[rule.poolId];
      return {
        id: normalized,
        displayName: tier ? `${rule.baseName} (${tier})` : rule.baseName,
        poolId: rule.poolId,
        poolName: pool.name,
        poolPillLabel: pool.pillLabel,
        contextWindow: rule.contextWindow,
      };
    }
  }

  if (lower.startsWith("gemini-")) {
    return {
      id: normalized,
      displayName: formatFallbackName(normalized, { agy: "AGY" }),
      poolId: "gemini",
      poolName: POOLS.gemini.name,
      poolPillLabel: POOLS.gemini.pillLabel,
      contextWindow: 1_000_000,
    };
  }

  if (lower.startsWith("claude-") || lower.startsWith("gpt-")) {
    return {
      id: normalized,
      displayName: formatFallbackName(normalized, { gpt: "GPT", oss: "OSS" }),
      poolId: "claudeGpt",
      poolName: POOLS.claudeGpt.name,
      poolPillLabel: POOLS.claudeGpt.pillLabel,
      contextWindow: lower.startsWith("gpt-") ? 128_000 : 200_000,
    };
  }

  return {
    id: normalized,
    displayName: formatFallbackName(normalized),
    poolId: "other",
    poolName: "Other Models",
    poolPillLabel: "Other",
    contextWindow: 1_000_000,
  };
}
