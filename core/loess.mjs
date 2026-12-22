/**
 * Zero-dependency Cleveland tri-cube LOESS smoother with Student-t 95% confidence bands
 * and multi-model telemetry curve extraction.
 */

import { DECODE_TPS_MAX, DECODE_TPS_MIN, DECODE_TPS_PRIMARY_GATE } from "./decode-tps.mjs";
import { resolveModelInfo } from "./model-catalog.mjs";

const T_CRIT_95_TABLE = [
  12.7062, 4.3027, 3.1824, 2.7764, 2.5706, 2.4469, 2.3646, 2.306, 2.2622, 2.2281,
  2.201, 2.1788, 2.1604, 2.1448, 2.1314, 2.1199, 2.1098, 2.1009, 2.093, 2.086,
  2.0796, 2.0739, 2.0687, 2.0639, 2.0595, 2.0555, 2.0518, 2.0484, 2.0452, 2.0423,
];

function tCritical95(df) {
  const safeDf = Math.max(1, Number(df) || 1);
  if (safeDf <= 30) {
    const lo = Math.floor(safeDf);
    const hi = Math.ceil(safeDf);
    if (lo === hi) return T_CRIT_95_TABLE[lo - 1];
    const frac = safeDf - lo;
    return T_CRIT_95_TABLE[lo - 1] * (1 - frac) + T_CRIT_95_TABLE[hi - 1] * frac;
  }
  // Cornish-Fisher approximation for two-tailed 95% Student-t quantile (df > 30)
  return 1.95996 + 2.37228 / safeDf + 2.8225 / (safeDf * safeDf);
}

function clampBound(val, minVal, maxVal) {
  let out = val;
  if (Number.isFinite(minVal)) out = Math.max(minVal, out);
  if (Number.isFinite(maxVal)) out = Math.min(maxVal, out);
  return out;
}

function normalizePoints(points) {
  if (!Array.isArray(points)) return [];
  const valid = [];
  for (const pt of points) {
    const rawX = Array.isArray(pt) ? pt[0] : pt?.x;
    const rawY = Array.isArray(pt) ? pt[1] : pt?.y;
    const rawW = Array.isArray(pt) ? pt[2] : pt?.w;
    const x = Number(rawX);
    const y = Number(rawY);
    const parsedW = Number(rawW);
    const w = Number.isFinite(parsedW) && parsedW > 0 ? parsedW : 1;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      valid.push({ x, y, w });
    }
  }
  valid.sort((a, b) => a.x - b.x || a.y - b.y);
  return valid;
}

/**
 * Evaluate Cleveland tri-cube local linear regression at x0 over sorted points
 * using a zero-allocation contiguous sliding window [startIdx, endIdx].
 */
function evalLocalLinearAt(sortedPts, x0, q, selfIdx = -1) {
  const n = sortedPts.length;
  // Find q-th nearest distance using binary search + two pointers on sorted x
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedPts[mid].x < x0) lo = mid + 1;
    else hi = mid;
  }
  let left = lo - 1;
  let right = lo;
  let count = 0;
  let maxDist = 0;
  while (count < q && (left >= 0 || right < n)) {
    const dLeft = left >= 0 ? x0 - sortedPts[left].x : Infinity;
    const dRight = right < n ? sortedPts[right].x - x0 : Infinity;
    if (dLeft <= dRight) {
      if (dLeft > maxDist) maxDist = dLeft;
      left--;
    } else {
      if (dRight > maxDist) maxDist = dRight;
      right++;
    }
    count++;
  }

  // Also include any tied points at the exact boundary maxDist
  const bound = maxDist + 1e-12;
  while (left >= 0 && Math.abs(x0 - sortedPts[left].x) <= bound) {
    left--;
  }
  while (right < n && Math.abs(sortedPts[right].x - x0) <= bound) {
    right++;
  }

  const startIdx = left + 1;
  const endIdx = right - 1;
  const winLen = endIdx - startIdx + 1;

  if (maxDist <= 1e-12 || winLen <= 0) {
    if (winLen <= 0) {
      const ptLo = sortedPts[lo];
      const pLo = ptLo?.w > 0 ? ptLo.w : 1;
      return { yHat: ptLo?.y ?? 0, leverageNormSq: 1 / pLo, rawLevSq: 1, diagHat: 1 };
    }
    let sumP = 0;
    let sumPY = 0;
    for (let idx = startIdx; idx <= endIdx; idx++) {
      const pt = sortedPts[idx];
      const p = pt.w > 0 ? pt.w : 1;
      sumP += p;
      sumPY += p * pt.y;
    }
    const yHat = sumP > 0 ? sumPY / sumP : 0;
    let rawLevSq = 0;
    for (let idx = startIdx; idx <= endIdx; idx++) {
      const pt = sortedPts[idx];
      const p = pt.w > 0 ? pt.w : 1;
      const l = sumP > 0 ? p / sumP : 0;
      rawLevSq += l * l;
    }
    const selfP = selfIdx >= startIdx && selfIdx <= endIdx
      ? (sortedPts[selfIdx].w > 0 ? sortedPts[selfIdx].w : 1)
      : 0;
    return {
      yHat,
      leverageNormSq: sumP > 0 ? 1 / sumP : 1,
      rawLevSq,
      diagHat: sumP > 0 && selfP > 0 ? selfP / sumP : 0,
    };
  }

  const invH = 1 / (maxDist * 1.0001);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;

  for (let idx = startIdx; idx <= endIdx; idx++) {
    const pt = sortedPts[idx];
    const dx = pt.x - x0;
    const absDx = dx < 0 ? -dx : dx;
    const u = absDx * invH;
    if (u >= 1) continue;
    const t = 1 - u * u * u;
    const p = pt.w > 0 ? pt.w : 1;
    const w = p * (t * t * t);
    s0 += w;
    s1 += w * dx;
    s2 += w * dx * dx;
  }

  if (s0 <= 0) {
    const ptLo = sortedPts[lo];
    const pLo = ptLo?.w > 0 ? ptLo.w : 1;
    return { yHat: ptLo?.y ?? 0, leverageNormSq: 1 / pLo, rawLevSq: 1, diagHat: 1 };
  }

  const denom = s0 * s2 - s1 * s1;
  const useLinear = denom > 1e-12 * s0 * s2;
  const invDenom = useLinear ? 1 / denom : 1 / s0;

  let yHat = 0;
  let leverageNormSq = 0;
  let rawLevSq = 0;
  let diagHat = 0;

  for (let idx = startIdx; idx <= endIdx; idx++) {
    const pt = sortedPts[idx];
    const dx = pt.x - x0;
    const absDx = dx < 0 ? -dx : dx;
    const u = absDx * invH;
    if (u >= 1) continue;
    const t = 1 - u * u * u;
    const p = pt.w > 0 ? pt.w : 1;
    const w = p * (t * t * t);
    if (w <= 0) continue;
    const l = useLinear ? w * (s2 - s1 * dx) * invDenom : w * invDenom;
    yHat += l * pt.y;
    leverageNormSq += (l * l) / p;
    rawLevSq += l * l;
    if (idx === selfIdx) diagHat = l;
  }

  return { yHat, leverageNormSq, rawLevSq, diagHat };
}

function interpolateFromGrid(grid, x) {
  const m = grid.length;
  if (m === 0) return { yHat: 0, leverageNormSq: 0, rawLevSq: 0 };
  if (m === 1 || x <= grid[0].x) return grid[0];
  if (x >= grid[m - 1].x) return grid[m - 1];

  let lo = 0;
  let hi = m - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (grid[mid].x <= x) lo = mid;
    else hi = mid;
  }
  const a = grid[lo];
  const b = grid[hi];
  const span = b.x - a.x;
  const t = span > 0 ? (x - a.x) / span : 0;
  const aRaw = a.rawLevSq ?? a.leverageNormSq;
  const bRaw = b.rawLevSq ?? b.leverageNormSq;
  return {
    yHat: a.yHat + (b.yHat - a.yHat) * t,
    leverageNormSq: a.leverageNormSq + (b.leverageNormSq - a.leverageNormSq) * t,
    rawLevSq: aRaw + (bRaw - aRaw) * t,
  };
}

/**
 * Compute a LOESS curve (with OLS fallback for n <= 5 and O(M*N) grid interpolation for n > 200)
 * plus Student-t 95% confidence bands (ciLow / ciHigh).
 */
export function computeLoessCurve(points = [], options = {}) {
  const sorted = options.preSorted === true ? points : normalizePoints(points);
  const n = sorted.length;
  const span = Math.min(1.0, Math.max(0.15, Number(options.span) || 0.5));
  const gridSize = Math.max(8, Math.min(256, Math.round(Number(options.gridSize) || 64)));
  const minVal = Number.isFinite(Number(options.minVal)) ? Number(options.minVal) : -Infinity;
  const maxVal = Number.isFinite(Number(options.maxVal)) ? Number(options.maxVal) : Infinity;
  const includePoints = options.includePoints !== false;

  if (n === 0) {
    return { ok: false, method: "empty", n: 0, span, dfRes: 0, sigmaHat: 0, points: [], curve: [] };
  }

  const xMin = sorted[0].x;
  const xMax = sorted[n - 1].x;

  if (n === 1 || xMax - xMin <= 1e-12) {
    let sumW = 0;
    let sumWY = 0;
    for (const pt of sorted) {
      const p = pt.w > 0 ? pt.w : 1;
      sumW += p;
      sumWY += p * pt.y;
    }
    const meanY = sumW > 0 ? sumWY / sumW : 0;
    const clamped = clampBound(meanY, minVal, maxVal);
    return {
      ok: true,
      method: "constant",
      n,
      span,
      dfRes: Math.max(1, n - 1),
      sigmaHat: 0,
      points: includePoints
        ? sorted.map((p) => ({ x: p.x, y: p.y, yHat: clamped, ciLow: clamped, ciHigh: clamped }))
        : [],
      curve: [{ x: xMin, y: clamped, ciLow: clamped, ciHigh: clamped }],
    };
  }

  // Exact WLS/OLS + hyperbolic Student-t 95% CI when 2 <= n <= 5
  if (n <= 5) {
    let sumW = 0;
    let sumWX = 0;
    let sumWY = 0;
    for (const pt of sorted) {
      const p = pt.w > 0 ? pt.w : 1;
      sumW += p;
      sumWX += p * pt.x;
      sumWY += p * pt.y;
    }
    const meanX = sumW > 0 ? sumWX / sumW : 0;
    const meanY = sumW > 0 ? sumWY / sumW : 0;
    let sxx = 0;
    let sxy = 0;
    for (const pt of sorted) {
      const p = pt.w > 0 ? pt.w : 1;
      const dx = pt.x - meanX;
      sxx += p * dx * dx;
      sxy += p * dx * (pt.y - meanY);
    }
    const slope = sxx > 0 ? sxy / sxx : 0;
    const intercept = meanY - slope * meanX;
    let sse = 0;
    for (const pt of sorted) {
      const p = pt.w > 0 ? pt.w : 1;
      const err = pt.y - (intercept + slope * pt.x);
      sse += p * err * err;
    }
    const dfRes = Math.max(1, n - 2);
    const sigmaHat = Math.sqrt(sse / dfRes);
    const tCrit = tCritical95(dfRes);

    const evalOls = (x) => {
      const yHat = intercept + slope * x;
      const lev = (sumW > 0 ? 1 / sumW : 1 / n) + (sxx > 0 ? ((x - meanX) * (x - meanX)) / sxx : 0);
      const half = tCrit * sigmaHat * Math.sqrt(Math.max(0, lev));
      return {
        y: clampBound(yHat, minVal, maxVal),
        ciLow: clampBound(yHat - half, minVal, maxVal),
        ciHigh: clampBound(yHat + half, minVal, maxVal),
      };
    };

    const gridPts = [];
    const steps = Math.min(gridSize, 32);
    for (let i = 0; i < steps; i++) {
      const gx = xMin + ((xMax - xMin) * i) / (steps - 1);
      gridPts.push({ x: gx, ...evalOls(gx) });
    }

    return {
      ok: true,
      method: "ols",
      n,
      span,
      dfRes,
      sigmaHat,
      points: includePoints
        ? sorted.map((p) => {
            const res = evalOls(p.x);
            return { x: p.x, y: p.y, yHat: res.y, ciLow: res.ciLow, ciHigh: res.ciHigh };
          })
        : [],
      curve: gridPts,
    };
  }

  // Cleveland tri-cube LOESS (n >= 6)
  const q = Math.max(5, Math.min(n, Math.ceil(span * n)));
  const useGridMode = n > 200;

  const gridVertices = [];
  for (let i = 0; i < gridSize; i++) {
    const gx = xMin + ((xMax - xMin) * i) / (gridSize - 1);
    const fit = evalLocalLinearAt(sorted, gx, q, -1);
    gridVertices.push({
      x: gx,
      yHat: fit.yHat,
      leverageNormSq: fit.leverageNormSq,
      rawLevSq: fit.rawLevSq,
    });
  }

  let sse = 0;
  let traceL = 0;
  const sampleFits = includePoints ? new Array(n) : null;

  if (useGridMode) {
    // O(M * N) grid interpolation for n > 200
    for (let i = 0; i < n; i++) {
      const pt = sorted[i];
      const p = pt.w > 0 ? pt.w : 1;
      const interp = interpolateFromGrid(gridVertices, pt.x);
      const err = pt.y - interp.yHat;
      sse += p * err * err;
      traceL += Math.min(1, Math.max(0, interp.rawLevSq));
      if (sampleFits) sampleFits[i] = interp;
    }
  } else {
    for (let i = 0; i < n; i++) {
      const pt = sorted[i];
      const p = pt.w > 0 ? pt.w : 1;
      const fit = evalLocalLinearAt(sorted, pt.x, q, i);
      const err = pt.y - fit.yHat;
      sse += p * err * err;
      traceL += Math.min(1, Math.max(0, fit.diagHat));
      if (sampleFits) sampleFits[i] = fit;
    }
  }

  const dfRes = Math.max(1, n - traceL);
  const sigmaHat = Math.sqrt(sse / dfRes);
  const tCrit = tCritical95(dfRes);

  const curve = gridVertices.map((g) => {
    const half = tCrit * sigmaHat * Math.sqrt(Math.max(0, g.leverageNormSq));
    return {
      x: g.x,
      y: clampBound(g.yHat, minVal, maxVal),
      ciLow: clampBound(g.yHat - half, minVal, maxVal),
      ciHigh: clampBound(g.yHat + half, minVal, maxVal),
    };
  });

  const fittedPoints = includePoints
    ? sorted.map((p, i) => {
        const fit = sampleFits[i];
        const half = tCrit * sigmaHat * Math.sqrt(Math.max(0, fit.leverageNormSq));
        return {
          x: p.x,
          y: p.y,
          yHat: clampBound(fit.yHat, minVal, maxVal),
          ciLow: clampBound(fit.yHat - half, minVal, maxVal),
          ciHigh: clampBound(fit.yHat + half, minVal, maxVal),
        };
      })
    : [];

  return {
    ok: true,
    method: useGridMode ? "loess_grid" : "loess",
    n,
    span,
    dfRes,
    sigmaHat,
    points: fittedPoints,
    curve,
  };
}

function roundCompact(val, digits = 4) {
  if (!Number.isFinite(val)) return 0;
  return Number(val.toFixed(digits));
}

function summarizeAndSampleScatter(sortedPts, maxScatterPoints) {
  const n = sortedPts.length;
  if (n === 0) return { points: [], p98Y: 0, rawMaxY: 0 };

  const ys = new Float64Array(n);
  let rawMaxY = 0;
  for (let i = 0; i < n; i++) {
    const py = sortedPts[i].y;
    ys[i] = py;
    if (py > rawMaxY) rawMaxY = py;
  }
  ys.sort();
  const p98Y = roundCompact(ys[Math.min(n - 1, Math.floor(n * 0.98))], 4);
  const compactMaxY = roundCompact(rawMaxY, 4);

  if (!Number.isFinite(maxScatterPoints) || n <= maxScatterPoints) {
    return {
      points: sortedPts.map((p) => ({ x: Math.round(p.x), y: roundCompact(p.y, 4) })),
      p98Y,
      rawMaxY: compactMaxY,
    };
  }

  const picked = new Set([0, n - 1]);
  const stride = (n - 1) / Math.max(1, maxScatterPoints - 1);
  for (let k = 0; k < maxScatterPoints; k++) {
    picked.add(Math.min(n - 1, Math.round(k * stride)));
  }
  const orderedIdx = [...picked].sort((a, b) => a - b);
  const sampled = orderedIdx.map((idx) => ({
    x: Math.round(sortedPts[idx].x),
    y: roundCompact(sortedPts[idx].y, 4),
  }));
  return { points: sampled, p98Y, rawMaxY: compactMaxY };
}

function buildMetricModels(byModelMap, minPoints, maxModels, loessOptions, maxScatterPoints = 180) {
  const candidates = [];
  for (const [modelId, entry] of byModelMap.entries()) {
    if (entry.points.length < minPoints) continue;
    candidates.push(entry);
  }
  candidates.sort((a, b) => b.points.length - a.points.length || a.model.localeCompare(b.model));

  const keepFull = maxScatterPoints === Infinity;
  return candidates.slice(0, maxModels).map((entry) => {
    const sorted = normalizePoints(entry.points);
    const fit = computeLoessCurve(sorted, {
      ...loessOptions,
      preSorted: true,
      includePoints: keepFull,
    });
    const scatterInfo = keepFull
      ? { points: fit.points, p98Y: null, rawMaxY: null }
      : summarizeAndSampleScatter(sorted, maxScatterPoints);
    const compactCurve = keepFull
      ? fit.curve
      : fit.curve.map((c) => ({
          x: Math.round(c.x),
          y: roundCompact(c.y, 4),
          ciLow: roundCompact(c.ciLow, 4),
          ciHigh: roundCompact(c.ciHigh, 4),
        }));
    return {
      model: entry.model,
      modelDisplay: entry.modelDisplay,
      count: entry.points.length,
      method: fit.method,
      dfRes: roundCompact(fit.dfRes, 2),
      sigmaHat: roundCompact(fit.sigmaHat, 4),
      ...(Number.isFinite(scatterInfo.p98Y) ? { p98Y: scatterInfo.p98Y } : {}),
      ...(Number.isFinite(scatterInfo.rawMaxY) ? { rawMaxY: scatterInfo.rawMaxY } : {}),
      points: scatterInfo.points,
      curve: compactCurve,
    };
  });
}

/**
 * Compute multi-model LOESS curves for TTFT, Decode TPS, and Cost vs Context Tokens
 * across the top 5 models having >= 6 valid points each.
 */
export function computeMultiModelLoess(turns = [], options = {}) {
  const safeTurns = Array.isArray(turns) ? turns : [];
  const minPoints = Math.max(1, Math.round(Number(options.minPoints) || 6));
  const maxModels = Math.max(1, Math.round(Number(options.maxModels) || 5));
  const maxScatterPoints =
    options.maxScatterPoints === Infinity
      ? Infinity
      : Math.max(32, Math.round(Number(options.maxScatterPoints) || 180));
  const loessOptions = {
    span: options.span ?? 0.5,
    gridSize: options.gridSize ?? 56,
    minVal: 0,
  };

  const requestedMetric = ["ttftVsContext", "tpsVsContext", "costVsContext", "cacheHitVsContext"].includes(options.metric)
    ? options.metric
    : null;
  const wantTtft = !requestedMetric || requestedMetric === "ttftVsContext";
  const wantTps = !requestedMetric || requestedMetric === "tpsVsContext";
  const wantCost = !requestedMetric || requestedMetric === "costVsContext";
  const wantCache = !requestedMetric || requestedMetric === "cacheHitVsContext";

  const ttftMap = wantTtft ? new Map() : null;
  const tpsMap = wantTps ? new Map() : null;
  const costMap = wantCost ? new Map() : null;
  const cacheMap = wantCache ? new Map() : null;
  let totalValidTurns = 0;

  const ensureBucket = (map, info) => {
    let b = map.get(info.id);
    if (!b) {
      b = { model: info.id, modelDisplay: info.displayName, points: [] };
      map.set(info.id, b);
    }
    return b;
  };

  for (const t of safeTurns) {
    if (!t || typeof t !== "object") continue;
    const promptTokens = (Number(t.inputTokens) || 0) + (Number(t.cacheReadTokens) || 0);
    const contextTokens =
      promptTokens ||
      Number(t.contextUsed) ||
      Number(t.totalTokens) ||
      0;
    if (!Number.isFinite(contextTokens) || contextTokens <= 0) continue;

    const info = resolveModelInfo(t.model || "unknown");
    let turnHadMetric = false;

    if (wantTtft) {
      const ttft = Number(t.ttftSec);
      if (Number.isFinite(ttft) && ttft > 0) {
        ensureBucket(ttftMap, info).points.push({ x: contextTokens, y: ttft });
        turnHadMetric = true;
      }
    }

    if (wantTps) {
      const explicitTps = Number(t.decodeTps);
      const hasStreamSec = t.streamingSec !== undefined && t.streamingSec !== null;
      const hasOutTok = t.outputTokens !== undefined && t.outputTokens !== null;
      const streamSec = Number(t.streamingSec);
      const outTok = Number(t.outputTokens);
      const tps =
        Number.isFinite(explicitTps) && explicitTps > 0
          ? explicitTps
          : Number.isFinite(streamSec) && streamSec > 0 && Number.isFinite(outTok) && outTok > 0
            ? outTok / streamSec
            : null;
      const passesCleanGate =
        (!hasStreamSec || (Number.isFinite(streamSec) && streamSec >= DECODE_TPS_PRIMARY_GATE.minStreamingSec)) &&
        (!hasOutTok || (Number.isFinite(outTok) && outTok >= DECODE_TPS_PRIMARY_GATE.minOutputTokens));
      if (
        tps !== null &&
        Number.isFinite(tps) &&
        tps >= DECODE_TPS_MIN &&
        tps <= DECODE_TPS_MAX &&
        passesCleanGate
      ) {
        const point =
          Number.isFinite(streamSec) && streamSec > 0
            ? { x: contextTokens, y: tps, w: streamSec }
            : { x: contextTokens, y: tps };
        ensureBucket(tpsMap, info).points.push(point);
        turnHadMetric = true;
      }
    }

    if (wantCost) {
      const costUsd = Number(t.costUsd);
      if (Number.isFinite(costUsd) && costUsd >= 0 && (costUsd > 0 || t.priced === true)) {
        ensureBucket(costMap, info).points.push({ x: contextTokens, y: costUsd });
        turnHadMetric = true;
      }
    }

    if (wantCache && Number.isFinite(promptTokens) && promptTokens > 0) {
      const cacheRead = Math.max(0, Number(t.cacheReadTokens) || 0);
      const hitPct = Math.min(100, Math.max(0, (cacheRead / promptTokens) * 100));
      ensureBucket(cacheMap, info).points.push({ x: promptTokens, y: hitPct });
      turnHadMetric = true;
    }

    if (turnHadMetric) totalValidTurns += 1;
  }

  const metrics = {};
  if (wantTtft) {
    metrics.ttftVsContext = {
      models: buildMetricModels(ttftMap, minPoints, maxModels, loessOptions, maxScatterPoints),
    };
  }
  if (wantTps) {
    metrics.tpsVsContext = {
      models: buildMetricModels(tpsMap, minPoints, maxModels, loessOptions, maxScatterPoints),
    };
  }
  if (wantCost) {
    metrics.costVsContext = {
      models: buildMetricModels(costMap, minPoints, maxModels, loessOptions, maxScatterPoints),
    };
  }
  if (wantCache) {
    metrics.cacheHitVsContext = {
      models: buildMetricModels(
        cacheMap,
        minPoints,
        maxModels,
        { ...loessOptions, minVal: 0, maxVal: 100 },
        maxScatterPoints
      ),
    };
  }

  return {
    metrics,
    totalValidTurns,
  };
}
