/**
 * Shared Clean Decode TPS gating contract & accumulators (aligned with agy-ctx-ring).
 *
 * Strictly orthogonal to TTFT: measures post-first-token streaming output speed
 * (outputTokens / streamingSec, including thinkingTokens + textOutputTokens).
 */

export const DECODE_TPS_MIN = 5;
export const DECODE_TPS_MAX = 1000;

export const DECODE_TPS_PRIMARY_GATE = Object.freeze({
  minStreamingSec: 0.8,
  minOutputTokens: 50,
  minTps: DECODE_TPS_MIN,
  maxTps: DECODE_TPS_MAX,
});

export const DECODE_TPS_FALLBACK_GATE = Object.freeze({
  minStreamingSec: 0.2,
  minOutputTokens: 10,
  minTps: DECODE_TPS_MIN,
  maxTps: DECODE_TPS_MAX,
});

/**
 * Classify a single streaming sample against Primary Clean Gate and Short-Session Fallback Gate.
 * Returns null if the sample fails rate bounds [5, 1000] tok/s or both duration/token gates.
 */
export function classifyDecodeTpsSample(outputTokens, streamingSec) {
  const out = Math.max(0, Number(outputTokens) || 0);
  const stream = Math.max(0, Number(streamingSec) || 0);
  if (out <= 0 || stream <= 0) return null;

  const tps = out / stream;
  if (!Number.isFinite(tps) || tps < DECODE_TPS_MIN || tps > DECODE_TPS_MAX) {
    return null;
  }

  const isPrimary =
    stream >= DECODE_TPS_PRIMARY_GATE.minStreamingSec &&
    out >= DECODE_TPS_PRIMARY_GATE.minOutputTokens;
  const isFallback =
    stream >= DECODE_TPS_FALLBACK_GATE.minStreamingSec &&
    out >= DECODE_TPS_FALLBACK_GATE.minOutputTokens;

  if (!isPrimary && !isFallback) return null;

  return {
    outputTokens: out,
    streamingSec: stream,
    tps,
    isPrimary,
    isFallback,
  };
}

/**
 * Compute clean single-turn decode TPS (rounded to 1 decimal place), or null if filtered out.
 * Defaults to Primary Clean Gate (>= 0.8s, >= 50 tok, 5..1000 tok/s); pass { allowFallback: true }
 * to allow Short-Session Fallback Gate (>= 0.2s, >= 10 tok, 5..1000 tok/s).
 */
export function computeValidDecodeTps(turn, { allowFallback = false } = {}) {
  const sample = classifyDecodeTpsSample(turn?.outputTokens, turn?.streamingSec);
  if (!sample) return null;
  if (sample.isPrimary) return Number(sample.tps.toFixed(1));
  if (allowFallback && sample.isFallback) return Number(sample.tps.toFixed(1));
  return null;
}

/**
 * Compute aggregate token-weighted decode TPS = sum(outputTokens) / sum(streamingSec)
 * across turns using dual-tier clean streaming gates (with transcript turnDurationSec fallback).
 */
export function computeCleanAggregateDecodeTps(turns) {
  if (!Array.isArray(turns) || turns.length === 0) return 0;

  let cleanOut = 0;
  let cleanStream = 0;
  let fallbackOut = 0;
  let fallbackStream = 0;
  let transcriptOut = 0;
  let transcriptStream = 0;

  for (const t of turns) {
    if (!t || typeof t !== "object") continue;
    const outputTokens = Math.max(0, Number(t.outputTokens) || 0);
    const hasExplicitStreaming =
      t.source === "sqlite" || (t.streamingSec !== undefined && t.streamingSec !== null);

    if (hasExplicitStreaming) {
      const sample = classifyDecodeTpsSample(outputTokens, t.streamingSec);
      if (!sample) continue;
      if (sample.isPrimary) {
        cleanOut += sample.outputTokens;
        cleanStream += sample.streamingSec;
      }
      if (sample.isFallback) {
        fallbackOut += sample.outputTokens;
        fallbackStream += sample.streamingSec;
      }
    } else {
      const durSec = Math.max(0, Number(t.turnDurationSec) || 0);
      if (durSec > 0 && durSec <= 300 && outputTokens > 0) {
        transcriptOut += outputTokens;
        transcriptStream += durSec;
      }
    }
  }

  if (cleanStream > 0 && cleanOut > 0) {
    return Number((cleanOut / cleanStream).toFixed(1));
  }
  if (fallbackStream > 0 && fallbackOut > 0) {
    return Number((fallbackOut / fallbackStream).toFixed(1));
  }
  if (transcriptStream > 0 && transcriptOut > 0) {
    const tps = transcriptOut / transcriptStream;
    if (Number.isFinite(tps) && tps > 0 && tps <= DECODE_TPS_MAX) {
      return Number(tps.toFixed(1));
    }
  }
  return 0;
}
