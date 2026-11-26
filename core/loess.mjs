/**
 * Zero-dependency Cleveland tri-cube LOESS smoother with Student-t 95% confidence bands
 * and multi-model telemetry curve extraction.
 */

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
  for (const p of points) {
    const rawX = Array.isArray(p) ? p[0] : p?.x;
    const rawY = Array.isArray(p) ? p[1] : p?.y;
    const x = Number(rawX);
    const y = Number(rawY);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      valid.push({ x, y });
    }
  }
  valid.sort((a, b) => a.x - b.x || a.y - b.y);
  return valid;
}

/**
 * Evaluate Cleveland tri-cube local linear regression at x0 over sorted points.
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
  const indices = [];
  let maxDist = 0;
  while (indices.length < q && (left >= 0 || right < n)) {
    const dLeft = left >= 0 ? Math.abs(x0 - sortedPts[left].x) : Infinity;
    const dRight = right < n ? Math.abs(sortedPts[right].x - x0) : Infinity;
    if (dLeft <= dRight) {
      indices.push(left);
      if (dLeft > maxDist) maxDist = dLeft;
      left--;
    } else {
      indices.push(right);
      if (dRight > maxDist) maxDist = dRight;
      right++;
    }
  }

  // Also include any tied points at the exact boundary maxDist
  while (left >= 0 && Math.abs(x0 - sortedPts[left].x) <= maxDist + 1e-12) {
    indices.push(left--);
  }
  while (right < n && Math.abs(sortedPts[right].x - x0) <= maxDist + 1e-12) {
    indices.push(right++);
  }

  if (maxDist <= 1e-12) {
    const k = indices.length;
    let sumY = 0;
    for (const idx of indices) sumY += sortedPts[idx].y;
    const yHat = sumY / k;
    return {
      yHat,
      leverageNormSq: 1 / k,
      diagHat: selfIdx >= 0 && indices.includes(selfIdx) ? 1 / k : 1 / k,
    };
  }

  const h = maxDist * 1.0001;
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  const localWeights = new Float64Array(indices.length);
  const localDx = new Float64Array(indices.length);

  for (let m = 0; m < indices.length; m++) {
    const idx = indices[m];
    const dx = sortedPts[idx].x - x0;
    const u = Math.min(1, Math.abs(dx) / h);
    const t = 1 - u * u * u;
    const w = t * t * t;
    localWeights[m] = w;
    localDx[m] = dx;
    s0 += w;
    s1 += w * dx;
    s2 += w * dx * dx;
  }

  if (s0 <= 0) {
    return { yHat: sortedPts[lo]?.y ?? 0, leverageNormSq: 1, diagHat: 1 };
  }

  const denom = s0 * s2 - s1 * s1;
  const useLinear = denom > 1e-12 * s0 * s2;

  let yHat = 0;
  let leverageNormSq = 0;
  let diagHat = 0;

  for (let m = 0; m < indices.length; m++) {
    const idx = indices[m];
    const w = localWeights[m];
    if (w <= 0) continue;
    const l = useLinear ? (w * (s2 - s1 * localDx[m])) / denom : w / s0;
    yHat += l * sortedPts[idx].y;
    leverageNormSq += l * l;
    if (idx === selfIdx) diagHat = l;
  }

  return { yHat, leverageNormSq, diagHat };
}

function interpolateFromGrid(grid, x) {
  const m = grid.length;
  if (m === 0) return { yHat: 0, leverageNormSq: 0 };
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
  return {
    yHat: a.yHat + (b.yHat - a.yHat) * t,
    leverageNormSq: a.leverageNormSq + (b.leverageNormSq - a.leverageNormSq) * t,
  };
}

/**
 * Compute a LOESS curve (with OLS fallback for n <= 5 and O(M*N) grid interpolation for n > 200)
 * plus Student-t 95% confidence bands (ciLow / ciHigh).
 */
export function computeLoessCurve(points = [], options = {}) {
  const sorted = normalizePoints(points);
  const n = sorted.length;
  const span = Math.min(1.0, Math.max(0.15, Number(options.span) || 0.5));
  const gridSize = Math.max(8, Math.min(256, Math.round(Number(options.gridSize) || 64)));
  const minVal = Number.isFinite(Number(options.minVal)) ? Number(options.minVal) : -Infinity;
  const maxVal = Number.isFinite(Number(options.maxVal)) ? Number(options.maxVal) : Infinity;

  if (n === 0) {
    return { ok: false, method: "empty", n: 0, span, dfRes: 0, sigmaHat: 0, points: [], curve: [] };
  }

  const xMin = sorted[0].x;
  const xMax = sorted[n - 1].x;

  if (n === 1 || xMax - xMin <= 1e-12) {
    const meanY = sorted.reduce((acc, p) => acc + p.y, 0) / n;
    const clamped = clampBound(meanY, minVal, maxVal);
    return {
      ok: true,
      method: "constant",
      n,
      span,
      dfRes: Math.max(1, n - 1),
      sigmaHat: 0,
      points: sorted.map((p) => ({ x: p.x, y: p.y, yHat: clamped, ciLow: clamped, ciHigh: clamped })),
      curve: [{ x: xMin, y: clamped, ciLow: clamped, ciHigh: clamped }],
    };
  }

  // Exact OLS + hyperbolic Student-t 95% CI when 2 <= n <= 5
  if (n <= 5) {
    let sumX = 0;
    let sumY = 0;
    for (const p of sorted) {
      sumX += p.x;
      sumY += p.y;
    }
    const meanX = sumX / n;
    const meanY = sumY / n;
    let sxx = 0;
    let sxy = 0;
    for (const p of sorted) {
      const dx = p.x - meanX;
      sxx += dx * dx;
      sxy += dx * (p.y - meanY);
    }
    const slope = sxx > 0 ? sxy / sxx : 0;
    const intercept = meanY - slope * meanX;
    let sse = 0;
    for (const p of sorted) {
      const err = p.y - (intercept + slope * p.x);
      sse += err * err;
    }
    const dfRes = Math.max(1, n - 2);
    const sigmaHat = Math.sqrt(sse / dfRes);
    const tCrit = tCritical95(dfRes);

    const evalOls = (x) => {
      const yHat = intercept + slope * x;
      const lev = 1 / n + (sxx > 0 ? ((x - meanX) * (x - meanX)) / sxx : 0);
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
      points: sorted.map((p) => {
        const res = evalOls(p.x);
        return { x: p.x, y: p.y, yHat: res.y, ciLow: res.ciLow, ciHigh: res.ciHigh };
      }),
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
    gridVertices.push({ x: gx, yHat: fit.yHat, leverageNormSq: fit.leverageNormSq });
  }

  let sse = 0;
  let traceL = 0;
  const sampleFits = new Array(n);

  if (useGridMode) {
    // O(M * N) grid interpolation for n > 200
    for (let i = 0; i < n; i++) {
      const p = sorted[i];
      const interp = interpolateFromGrid(gridVertices, p.x);
      const err = p.y - interp.yHat;
      sse += err * err;
      traceL += Math.min(1, Math.max(0, interp.leverageNormSq));
      sampleFits[i] = interp;
    }
  } else {
    for (let i = 0; i < n; i++) {
      const p = sorted[i];
      const fit = evalLocalLinearAt(sorted, p.x, q, i);
      const err = p.y - fit.yHat;
      sse += err * err;
      traceL += Math.min(1, Math.max(0, fit.diagHat));
      sampleFits[i] = fit;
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

  const fittedPoints = sorted.map((p, i) => {
    const fit = sampleFits[i];
    const half = tCrit * sigmaHat * Math.sqrt(Math.max(0, fit.leverageNormSq));
    return {
      x: p.x,
      y: p.y,
      yHat: clampBound(fit.yHat, minVal, maxVal),
      ciLow: clampBound(fit.yHat - half, minVal, maxVal),
      ciHigh: clampBound(fit.yHat + half, minVal, maxVal),
    };
  });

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

function buildMetricModels(byModelMap, minPoints, maxModels, loessOptions) {
  const candidates = [];
  for (const [modelId, entry] of byModelMap.entries()) {
    if (entry.points.length < minPoints) continue;
    candidates.push(entry);
  }
  candidates.sort((a, b) => b.points.length - a.points.length || a.model.localeCompare(b.model));

  return candidates.slice(0, maxModels).map((entry) => {
    const fit = computeLoessCurve(entry.points, loessOptions);
    return {
      model: entry.model,
      modelDisplay: entry.modelDisplay,
      count: entry.points.length,
      method: fit.method,
      dfRes: fit.dfRes,
      sigmaHat: fit.sigmaHat,
      points: fit.points,
      curve: fit.curve,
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
  const loessOptions = {
    span: options.span ?? 0.5,
    gridSize: options.gridSize ?? 56,
    minVal: 0,
  };

  const ttftMap = new Map();
  const tpsMap = new Map();
  const costMap = new Map();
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
    const contextTokens =
      (Number(t.inputTokens) || 0) + (Number(t.cacheReadTokens) || 0) ||
      Number(t.contextUsed) ||
      Number(t.totalTokens) ||
      0;
    if (!Number.isFinite(contextTokens) || contextTokens <= 0) continue;

    const info = resolveModelInfo(t.model || "unknown");
    let turnHadMetric = false;

    const ttft = Number(t.ttftSec);
    if (Number.isFinite(ttft) && ttft > 0) {
      ensureBucket(ttftMap, info).points.push({ x: contextTokens, y: ttft });
      turnHadMetric = true;
    }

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
    const microBurst =
      (hasStreamSec && (!Number.isFinite(streamSec) || streamSec < 0.3)) ||
      (hasOutTok && (!Number.isFinite(outTok) || outTok < 20));
    if (tps !== null && Number.isFinite(tps) && tps > 0 && tps <= 1500 && !microBurst) {
      ensureBucket(tpsMap, info).points.push({ x: contextTokens, y: tps });
      turnHadMetric = true;
    }

    const costUsd = Number(t.costUsd);
    if (Number.isFinite(costUsd) && costUsd >= 0 && (costUsd > 0 || t.priced === true)) {
      ensureBucket(costMap, info).points.push({ x: contextTokens, y: costUsd });
      turnHadMetric = true;
    }

    if (turnHadMetric) totalValidTurns += 1;
  }

  return {
    metrics: {
      ttftVsContext: {
        models: buildMetricModels(ttftMap, minPoints, maxModels, loessOptions),
      },
      tpsVsContext: {
        models: buildMetricModels(tpsMap, minPoints, maxModels, loessOptions),
      },
      costVsContext: {
        models: buildMetricModels(costMap, minPoints, maxModels, loessOptions),
      },
    },
    totalValidTurns,
  };
}
