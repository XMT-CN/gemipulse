import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { classifyDecodeTpsSample } from "./decode-tps.mjs";
import { inferModelIdFromDisplayName, resolveModelInfo } from "./model-catalog.mjs";
import { isPathInsideDir } from "./platform.mjs";

const DEFAULT_ANTIGRAVITY_DIR = path.join(os.homedir(), ".gemini", "antigravity");
const ID_RE = /^[0-9a-f-]{8,}$/i;

const STEP_USER_INPUT = 14;
const STEP_PLANNER_RESPONSE = 15;
const STEP_CHECKPOINT = 23;
const STEP_TOOL_GENERIC = 132;

const TOP_WANT = new Set([1]);
const META_WANT = new Set([4, 9, 11, 12, 19, 21]);
const USAGE_WANT = new Set([2, 3, 4, 5, 9, 10, 11]);
const CTX_PARENT_WANT = new Set([1, 10]);
const CTX_WANT = new Set([1, 3, 4]);
const DUR_WANT = new Set([1, 2]);
const STEP_TIME_WANT = new Set([1, 6, 7, 8, 32]);
const STEP_CHECKPOINT_WANT = new Set([1, 6, 7, 8, 9, 28, 32]);
const STEP_CHECKPOINT_FALLBACK_WANT = new Set([2]);

const MIN_VALID_MS = Date.UTC(2020, 0, 1);
const MAX_VALID_MS = Date.UTC(2100, 0, 1);

const MAX_CACHE_SIZE = 4096;
const convDbCache = new Map();
const diskHydratedConvDb = new Map();
const dbStatusByPath = new Map();
const lastImmutableSigByPath = new Map();
let lastDbError = null;
let lastCacheDate = getLocalYmd();
let convDbRevision = 1;

export function getConvDbRevision() {
  return convDbRevision;
}

export function hydrateConvDbCacheEntries(entriesMap) {
  if (!entriesMap || typeof entriesMap !== "object") return 0;
  let count = 0;
  for (const [dbPath, rec] of Object.entries(entriesMap)) {
    if (!dbPath || !rec || typeof rec.sig !== "string" || !rec.data || !Array.isArray(rec.data.calls)) {
      continue;
    }
    if (!convDbCache.has(dbPath)) {
      diskHydratedConvDb.set(dbPath, { sig: rec.sig, data: rec.data });
      count += 1;
    }
  }
  return count;
}

export function exportConvDbCacheEntries(antigravityDir = DEFAULT_ANTIGRAVITY_DIR) {
  const convDir = path.join(antigravityDir, "conversations");
  const out = {};
  for (const [dbPath, rec] of convDbCache.entries()) {
    if (!isPathInsideDir(dbPath, convDir, { strict: true })) continue;
    if (!rec || typeof rec.sig !== "string" || !rec.data) continue;
    if (rec.openMode === "immutable" && (rec.walSize || 0) > 0) continue;
    out[dbPath] = { sig: rec.sig, data: rec.data };
  }
  return out;
}

export function getLocalYmd(nowMs = Date.now()) {
  const dt = new Date(nowMs);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function statSafe(targetPath) {
  try {
    return fs.statSync(targetPath);
  } catch {
    return null;
  }
}

export function clearConvDbCache() {
  convDbCache.clear();
  diskHydratedConvDb.clear();
  dbStatusByPath.clear();
  lastImmutableSigByPath.clear();
  lastDbError = null;
  lastCacheDate = getLocalYmd();
  convDbRevision += 1;
}

/**
 * Prune deleted DB paths from convDbCache while keeping valid (size, mtimeMs) entries warm.
 */
export function pruneConvDbCache() {
  let deleted = false;
  for (const dbPath of [...convDbCache.keys()]) {
    if (!statSafe(dbPath)) {
      convDbCache.delete(dbPath);
      dbStatusByPath.delete(dbPath);
      deleted = true;
    }
  }
  if (deleted) {
    convDbRevision += 1;
  }
}

export function getConvDbHealth() {
  let openedNormal = 0;
  let openedImmutableFallback = 0;
  let failedDbs = 0;
  for (const status of dbStatusByPath.values()) {
    if (status === "normal") openedNormal += 1;
    else if (status === "immutable") openedImmutableFallback += 1;
    else if (status === "failed") failedDbs += 1;
  }
  return {
    totalDbs: dbStatusByPath.size,
    openedNormal,
    openedImmutableFallback,
    failedDbs,
    lastError: lastDbError ? { ...lastDbError } : null,
    cacheDate: getLocalYmd(),
  };
}

function setLruCache(key, value, isHit = false) {
  if (isHit && convDbCache.size < MAX_CACHE_SIZE) {
    return;
  }
  if (convDbCache.has(key)) {
    convDbCache.delete(key);
  }
  convDbCache.set(key, value);
  if (convDbCache.size > MAX_CACHE_SIZE) {
    const oldestKey = convDbCache.keys().next().value;
    convDbCache.delete(oldestKey);
    convDbRevision += 1;
  }
}

function readFields(buf, wantSet = null) {
  const out = Object.create(null);
  if (!buf || buf.length === 0) return out;
  let o = 0;
  const len = buf.length;

  const readVarint = () => {
    let v = 0n;
    let s = 0n;
    while (o < len) {
      const b = buf[o++];
      v |= BigInt(b & 0x7f) << s;
      if ((b & 0x80) === 0) {
        return Number(v);
      }
      s += 7n;
      if (s > 63n) break;
    }
    return 0;
  };

  while (o < len) {
    const tag = readVarint();
    const fn = Math.floor(tag / 8);
    const wire = tag & 7;
    if (fn <= 0) break;

    if (wire === 0) {
      const v = readVarint();
      if (!wantSet || wantSet.has(fn)) out[fn] = v;
    } else if (wire === 1) {
      if (o + 8 > len) break;
      o += 8;
    } else if (wire === 5) {
      if (o + 4 > len) break;
      o += 4;
    } else if (wire === 2) {
      const blen = readVarint();
      if (blen < 0 || o + blen > len) break;
      if (!wantSet || wantSet.has(fn)) {
        out[fn] = buf.subarray(o, o + blen);
      }
      o += blen;
    } else {
      break;
    }
  }
  return out;
}

function readAllFields(buf) {
  const out = [];
  if (!buf || buf.length === 0) return out;
  let o = 0;
  const len = buf.length;

  const readVarint = () => {
    let v = 0n;
    let s = 0n;
    while (o < len) {
      const b = buf[o++];
      v |= BigInt(b & 0x7f) << s;
      if ((b & 0x80) === 0) {
        return Number(v);
      }
      s += 7n;
      if (s > 63n) break;
    }
    return 0;
  };

  while (o < len) {
    const tag = readVarint();
    const fn = Math.floor(tag / 8);
    const wire = tag & 7;
    if (fn <= 0) break;
    if (wire === 0) {
      out.push([fn, "v", readVarint()]);
    } else if (wire === 1) {
      if (o + 8 > len) break;
      o += 8;
    } else if (wire === 5) {
      if (o + 4 > len) break;
      o += 4;
    } else if (wire === 2) {
      const blen = readVarint();
      if (blen < 0 || o + blen > len) break;
      out.push([fn, "b", buf.subarray(o, o + blen)]);
      o += blen;
    } else {
      break;
    }
  }
  return out;
}

function decodeDuration(buf) {
  if (!buf || buf.length === 0) return null;
  const f = readFields(buf, DUR_WANT);
  const sec = Number(f[1] || 0);
  const nanos = Number(f[2] || 0);
  const total = sec + nanos / 1e9;
  return Number.isFinite(total) && total >= 0 ? total : null;
}

function decodeTimestamp(buf) {
  if (!buf || buf.length === 0) return null;
  const f = readFields(buf, DUR_WANT);
  const sec = Number(f[1] || 0);
  if (!Number.isFinite(sec) || sec <= 0) return null;
  const nanos = Number(f[2] || 0);
  return sec + nanos / 1e9;
}

function decodeUtf8(buf) {
  if (!buf || buf.length === 0) return "";
  try {
    return Buffer.from(buf).toString("utf8").trim();
  } catch {
    return "";
  }
}

function sumMergedIntervals(intervals) {
  if (!intervals || intervals.length === 0) return 0;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  let total = 0;
  let curStart = sorted[0][0];
  let curEnd = sorted[0][1];
  for (let i = 1; i < sorted.length; i++) {
    const [s, e] = sorted[i];
    if (s <= curEnd) {
      if (e > curEnd) curEnd = e;
    } else {
      total += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  total += curEnd - curStart;
  return total;
}

function scaleBucketsToTotal(counts, targetTotal) {
  const safe = counts.map((v) => Math.max(0, Number(v) || 0));
  const rawSum = safe.reduce((acc, v) => acc + v, 0);
  if (targetTotal <= 0) return safe.map(() => 0);
  const goal = Math.round(targetTotal);
  if (rawSum <= 0) {
    const out = safe.map(() => 0);
    out[0] = goal;
    return out;
  }
  const scale = goal / rawSum;
  const scaled = safe.map((v) => Math.round(v * scale));
  let diff = goal - scaled.reduce((acc, v) => acc + v, 0);
  if (diff > 0) {
    let maxIdx = 0;
    for (let i = 1; i < scaled.length; i++) {
      if (scaled[i] > scaled[maxIdx]) maxIdx = i;
    }
    scaled[maxIdx] += diff;
  } else if (diff < 0) {
    let rem = -diff;
    const order = scaled.map((_, i) => i).sort((a, b) => scaled[b] - scaled[a]);
    for (const idx of order) {
      if (rem <= 0) break;
      const take = Math.min(rem, scaled[idx]);
      scaled[idx] -= take;
      rem -= take;
    }
  }
  return scaled;
}

function decodeCtx3Breakdown(ctx3Buf, usedTokens) {
  if (!ctx3Buf || ctx3Buf.length === 0) return null;
  const entries = readAllFields(ctx3Buf);
  let systemTok = 0;
  let injectedTok = 0;
  let toolsTok = 0;
  let modelTok = 0;
  let userTok = 0;

  for (const [fn, wt, val] of entries) {
    if (fn !== 1 || wt !== "b") continue;
    const subs = readAllFields(val);
    let secName = "";
    let typeId = 0;
    let secTok = 0;
    const childBufs = [];

    for (const [sf, swt, sv] of subs) {
      if (sf === 1 && swt === "b") secName = decodeUtf8(sv);
      else if (sf === 2 && swt === "v") typeId = Number(sv || 0);
      else if (sf === 4 && swt === "v") secTok = Number(sv || 0);
      else if (sf === 5 && swt === "b") childBufs.push(sv);
    }

    if (typeId === 7 || secName === "Chat Messages") {
      let childrenSum = 0;
      for (const cb of childBufs) {
        const ch = readAllFields(cb);
        let label = "";
        let ctok = 0;
        for (const [cf, cwt, cv] of ch) {
          if (cf === 1 && cwt === "b") label = decodeUtf8(cv);
          else if (cf === 3 && cwt === "v") ctok = Number(cv || 0);
        }
        if (ctok <= 0) continue;
        childrenSum += ctok;
        const idxColon = label.indexOf(": ");
        const stepName = (idxColon >= 0 ? label.slice(idxColon + 2) : label).trim();
        if (stepName === "USER_INPUT") {
          userTok += ctok;
        } else if (stepName === "PLANNER_RESPONSE") {
          modelTok += ctok;
        } else if (
          stepName === "SYSTEM_MESSAGE" ||
          stepName === "CHECKPOINT" ||
          stepName === "ERROR_MESSAGE" ||
          stepName === "EPHEMERAL_MESSAGE"
        ) {
          injectedTok += ctok;
        } else {
          toolsTok += ctok;
        }
      }
      if (secTok > childrenSum) {
        const rem = secTok - childrenSum;
        if (childrenSum > 0) toolsTok += rem;
        else injectedTok += rem;
      }
    } else {
      systemTok += secTok;
    }
  }

  const total = systemTok + injectedTok + toolsTok + modelTok + userTok;
  if (total <= 0) return null;
  const target = usedTokens > 0 ? usedTokens : total;
  const [system, injected, tools, model, user] = scaleBucketsToTotal(
    [systemTok, injectedTok, toolsTok, modelTok, userTok],
    target
  );
  return { system, injected, tools, model, user };
}

function extractStepTimestampMs(metadataBuf) {
  if (!metadataBuf || metadataBuf.length === 0) return null;
  const sm = readFields(metadataBuf, STEP_TIME_WANT);
  for (const field of [1, 8, 6, 7, 32]) {
    if (!sm[field]) continue;
    const tsSec = decodeTimestamp(sm[field]);
    if (tsSec === null) continue;
    const ms = Math.round(tsSec * 1000);
    if (ms >= MIN_VALID_MS && ms <= MAX_VALID_MS) {
      return ms;
    }
  }
  return null;
}

function createEmptyAccumulator() {
  return {
    gmRowCount: 0,
    maxGmIdx: -1,
    stepRowCount: 0,
    maxStepIdx: -1,
    usedTokens: 0,
    explicitLimitTokens: null,
    latestModel: "unknown",
    latestCtx3Buf: null,
    lastCpStart: 0,
    gmCompactedCount: 0,
    ttftSec: 0,
    streamingSec: 0,
    ttftCalls: 0,
    streamBlocks: 0,
    streamOutputTokens: 0,
    tpsCleanOut: 0,
    tpsCleanStream: 0,
    tpsFallbackOut: 0,
    tpsFallbackStream: 0,
    rawCalls: [],
    gmResponseIds: new Set(),
    cpResponseIds: new Set(),
    checkpointCalls: [],
    userTurns: 0,
    plannerSteps: 0,
    toolRuns: 0,
    checkpointSteps: 0,
    toolIntervalsSec: [],
    s15Timestamps: [],
    toolsByS15: [],
    prePlannerTools: { toolRuns: 0, toolIntervalsMs: [] },
  };
}

function appendGmRows(acc, gmRows) {
  for (const r of gmRows) {
    acc.gmRowCount += 1;
    const rowIdx = Number(r.idx);
    if (Number.isFinite(rowIdx) && rowIdx > acc.maxGmIdx) {
      acc.maxGmIdx = rowIdx;
    }

    const top = readFields(r.data, TOP_WANT);
    if (!top[1]) continue;
    const m = readFields(top[1], META_WANT);
    const u = m[4] ? readFields(m[4], USAGE_WANT) : {};
    const c9 = m[9] ? readFields(m[9], CTX_PARENT_WANT) : {};
    const ctx = c9[10] ? readFields(c9[10], CTX_WANT) : {};

    const inputTokens = Math.max(0, Number(u[2] || 0));
    // CRITICAL: u[3] already equals u[9] + u[10] — never add u[9] onto u[3].
    const outputTokens = Math.max(0, Number(u[3] || 0));
    const cacheCreationTokens = Math.max(0, Number(u[4] || 0));
    const cacheReadTokens = Math.max(0, Number(u[5] || 0));
    const hasThinkingSplit = u[9] !== undefined;
    const thinkingTokens = Math.max(0, Number(u[9] || 0));
    const textOutputTokens =
      u[10] !== undefined
        ? Math.max(0, Number(u[10] || 0))
        : Math.max(0, outputTokens - thinkingTokens);
    const totalTokens = inputTokens + cacheCreationTokens + outputTokens + cacheReadTokens;
    const responseId = decodeUtf8(u[11]);
    if (responseId) {
      acc.gmResponseIds.add(responseId);
    }

    const ctxUsed = Number(ctx[1] || 0);
    const ctxCap = Number(ctx[4] || 0);
    const cpStart = Number(c9[1] || 0);
    const rawModelName = decodeUtf8(m[19]);
    const modelDisplayName = decodeUtf8(m[21]) || "";
    const modelName =
      rawModelName && rawModelName !== "unknown"
        ? rawModelName
        : inferModelIdFromDisplayName(modelDisplayName) || "unknown";
    if (modelName !== "unknown") {
      acc.latestModel = modelName;
    }

    if (ctxCap > 0) acc.explicitLimitTokens = ctxCap;
    if (cpStart > acc.lastCpStart) {
      acc.gmCompactedCount += 1;
      acc.lastCpStart = cpStart;
    }
    if (inputTokens + cacheCreationTokens + cacheReadTokens > 0) {
      acc.usedTokens = inputTokens + cacheCreationTokens + cacheReadTokens;
    } else if (ctxUsed > 0) {
      acc.usedTokens = ctxUsed;
    }
    if (ctx[3] && ctx[3].length > 0) {
      acc.latestCtx3Buf = Buffer.from(ctx[3]);
    }

    const ttft = m[11] ? decodeDuration(m[11]) : null;
    const streaming = m[12] ? decodeDuration(m[12]) : null;
    if (ttft !== null && ttft > 0) {
      acc.ttftSec += ttft;
      acc.ttftCalls += 1;
    }
    if (streaming !== null && streaming > 0) {
      acc.streamingSec += streaming;
      acc.streamBlocks += 1;
      if (outputTokens > 0) {
        acc.streamOutputTokens += outputTokens;
        const sample = classifyDecodeTpsSample(outputTokens, streaming);
        if (sample) {
          if (sample.isPrimary) {
            acc.tpsCleanOut += sample.outputTokens;
            acc.tpsCleanStream += sample.streamingSec;
          }
          if (sample.isFallback) {
            acc.tpsFallbackOut += sample.outputTokens;
            acc.tpsFallbackStream += sample.streamingSec;
          }
        }
      }
    }

    if (totalTokens > 0) {
      const blobHash =
        r.data && r.data.length > 0
          ? crypto.createHash("sha256").update(r.data).digest("hex")
          : "";
      acc.rawCalls.push({
        idx: Number.isFinite(rowIdx) ? rowIdx : 0,
        blobHash,
        model: modelName,
        modelDisplayName,
        inputTokens,
        cacheCreationTokens,
        outputTokens,
        cacheReadTokens,
        thinkingTokens,
        textOutputTokens,
        hasThinkingSplit,
        totalTokens,
        contextUsed: ctxUsed,
        contextLimit: ctxCap > 0 ? ctxCap : acc.explicitLimitTokens,
        cpStart,
        ttftSec: ttft !== null && ttft > 0 ? ttft : 0,
        streamingSec: streaming !== null && streaming > 0 ? streaming : 0,
      });
    }
  }
}

function appendStepRows(acc, stepRows) {
  for (const s of stepRows) {
    acc.stepRowCount += 1;
    const rowIdx = Number(s.idx);
    if (Number.isFinite(rowIdx) && rowIdx > acc.maxStepIdx) {
      acc.maxStepIdx = rowIdx;
    }

    if (s.step_type === STEP_USER_INPUT) {
      acc.userTurns += 1;
    } else if (s.step_type === STEP_PLANNER_RESPONSE) {
      acc.plannerSteps += 1;
      acc.s15Timestamps.push(extractStepTimestampMs(s.metadata));
      acc.toolsByS15.push({ toolRuns: 0, toolIntervalsMs: [] });
    } else if (s.step_type === STEP_CHECKPOINT) {
      acc.checkpointSteps += 1;
      if (s.metadata && s.metadata.length > 0) {
        const sm = readFields(s.metadata, STEP_CHECKPOINT_WANT);
        let usageBuf = sm[9];
        if (!usageBuf && sm[28]) {
          const f28 = readFields(sm[28], STEP_CHECKPOINT_FALLBACK_WANT);
          usageBuf = f28[2];
        }
        if (usageBuf && usageBuf.length > 0) {
          const u = readFields(usageBuf, USAGE_WANT);
          const inputTokens = Math.max(0, Number(u[2] || 0));
          const outputTokens = Math.max(0, Number(u[3] || 0));
          const cacheCreationTokens = Math.max(0, Number(u[4] || 0));
          const cacheReadTokens = Math.max(0, Number(u[5] || 0));
          const hasThinkingSplit = u[9] !== undefined;
          const thinkingTokens = Math.max(0, Number(u[9] || 0));
          const textOutputTokens =
            u[10] !== undefined
              ? Math.max(0, Number(u[10] || 0))
              : Math.max(0, outputTokens - thinkingTokens);
          const totalTokens = inputTokens + cacheCreationTokens + outputTokens + cacheReadTokens;
          const responseId = decodeUtf8(u[11]);
          if (
            totalTokens > 0 &&
            (!responseId || (!acc.gmResponseIds.has(responseId) && !acc.cpResponseIds.has(responseId)))
          ) {
            if (responseId) {
              acc.cpResponseIds.add(responseId);
            }
            const blobHash = responseId
              ? crypto.createHash("sha256").update(`cp:${responseId}`).digest("hex")
              : crypto.createHash("sha256").update(s.metadata).digest("hex");
            acc.checkpointCalls.push({
              stepIdx: Number.isFinite(rowIdx) ? rowIdx : 0,
              afterS15Count: acc.s15Timestamps.length,
              blobHash,
              inputTokens,
              cacheCreationTokens,
              outputTokens,
              cacheReadTokens,
              thinkingTokens,
              textOutputTokens,
              hasThinkingSplit,
              totalTokens,
              createdAtMs: extractStepTimestampMs(s.metadata),
            });
          }
        }
      }
    } else if (s.step_type === STEP_TOOL_GENERIC) {
      acc.toolRuns += 1;
      const bucket =
        acc.toolsByS15.length > 0
          ? acc.toolsByS15[acc.toolsByS15.length - 1]
          : acc.prePlannerTools;
      bucket.toolRuns += 1;

      if (s.metadata) {
        const sm = readFields(s.metadata, STEP_TIME_WANT);
        const tStart = decodeTimestamp(sm[1]);
        const tEnd = decodeTimestamp(sm[8]) ?? decodeTimestamp(sm[32]);
        if (tStart !== null && tEnd !== null && tEnd >= tStart && tEnd - tStart < 3600) {
          acc.toolIntervalsSec.push([tStart, tEnd]);
          const startMs = Math.round(tStart * 1000);
          const endMs = Math.round(tEnd * 1000);
          if (startMs >= MIN_VALID_MS && endMs <= MAX_VALID_MS) {
            bucket.toolIntervalsMs.push([startMs, endMs]);
          }
        }
      }
    }
  }
}

function finalizeAccumulator(acc, fallbackMtimeMs) {
  const N = acc.rawCalls.length;
  const M = acc.s15Timestamps.length;

  const callToolBuckets = Array.from({ length: N }, () => ({
    toolRuns: 0,
    toolIntervalsMs: [],
  }));
  if (N > 0 && acc.prePlannerTools.toolRuns > 0) {
    callToolBuckets[0].toolRuns += acc.prePlannerTools.toolRuns;
    callToolBuckets[0].toolIntervalsMs.push(...acc.prePlannerTools.toolIntervalsMs);
  }
  if (N > 0 && M > 0) {
    for (let m = 0; m < M; m++) {
      const tb = acc.toolsByS15[m];
      if (!tb || tb.toolRuns === 0) continue;
      const targetIdx = M === N ? m : Math.min(N - 1, Math.floor((m * N) / M));
      callToolBuckets[targetIdx].toolRuns += tb.toolRuns;
      callToolBuckets[targetIdx].toolIntervalsMs.push(...tb.toolIntervalsMs);
    }
  }

  const calls = new Array(N);
  for (let i = 0; i < N; i++) {
    let tsMs = null;
    let timestampSource = "fallback";
    if (M === N && M > 0) {
      tsMs = acc.s15Timestamps[i];
      if (tsMs !== null) timestampSource = "step15_exact";
    } else if (M > 0) {
      const mappedIdx = Math.min(M - 1, Math.floor((i * M) / N));
      tsMs = acc.s15Timestamps[mappedIdx];
      if (tsMs !== null) {
        timestampSource = "step15_prop";
      } else {
        for (let offset = 1; offset < M; offset++) {
          if (mappedIdx - offset >= 0 && acc.s15Timestamps[mappedIdx - offset] !== null) {
            tsMs = acc.s15Timestamps[mappedIdx - offset];
            timestampSource = "step15_nearest";
            break;
          }
          if (mappedIdx + offset < M && acc.s15Timestamps[mappedIdx + offset] !== null) {
            tsMs = acc.s15Timestamps[mappedIdx + offset];
            timestampSource = "step15_nearest";
            break;
          }
        }
      }
    }
    if (tsMs === null) {
      tsMs = fallbackMtimeMs;
      timestampSource = "fallback";
    }

    const tb = callToolBuckets[i];
    calls[i] = {
      ...acc.rawCalls[i],
      createdAtMs: tsMs,
      timestampSource,
      toolRuns: tb.toolRuns,
      toolIntervalsMs: tb.toolIntervalsMs,
    };
  }

  if (acc.checkpointCalls.length > 0) {
    for (const cp of acc.checkpointCalls) {
      let inheritedModel = acc.latestModel || "unknown";
      let inheritedDisplayName = "";
      if (N > 0) {
        let refIdx = 0;
        if (cp.afterS15Count > 0) {
          refIdx =
            M > 0
              ? Math.min(N - 1, Math.max(0, Math.floor(((cp.afterS15Count - 1) * N) / M)))
              : Math.min(N - 1, cp.afterS15Count - 1);
        }
        const refCall = acc.rawCalls[refIdx];
        if (refCall) {
          if (refCall.model && refCall.model !== "unknown") inheritedModel = refCall.model;
          if (refCall.modelDisplayName) inheritedDisplayName = refCall.modelDisplayName;
        }
      }
      const tsMs = cp.createdAtMs !== null ? cp.createdAtMs : fallbackMtimeMs;
      const timestampSource = cp.createdAtMs !== null ? "checkpoint_step23" : "fallback";
      calls.push({
        idx: cp.stepIdx,
        blobHash: cp.blobHash,
        model: inheritedModel,
        modelDisplayName: inheritedDisplayName,
        inputTokens: cp.inputTokens,
        cacheCreationTokens: cp.cacheCreationTokens,
        outputTokens: cp.outputTokens,
        cacheReadTokens: cp.cacheReadTokens,
        thinkingTokens: cp.thinkingTokens,
        textOutputTokens: cp.textOutputTokens,
        hasThinkingSplit: cp.hasThinkingSplit,
        totalTokens: cp.totalTokens,
        contextUsed: cp.inputTokens + cp.cacheCreationTokens + cp.cacheReadTokens,
        contextLimit: acc.explicitLimitTokens,
        cpStart: 0,
        ttftSec: 0,
        streamingSec: 0,
        createdAtMs: tsMs,
        timestampSource,
        toolRuns: 0,
        toolIntervalsMs: [],
        isCheckpoint: true,
      });
    }
    calls.sort((a, b) => a.createdAtMs - b.createdAtMs || (a.idx || 0) - (b.idx || 0));
  }

  const compactedCount = Math.max(acc.gmCompactedCount, acc.checkpointSteps);
  const toolTimeSec = sumMergedIntervals(acc.toolIntervalsSec);
  const activeTimeSec = acc.ttftSec + acc.streamingSec + toolTimeSec;
  const decodeTps =
    acc.tpsCleanStream > 0 && acc.tpsCleanOut > 0
      ? Number((acc.tpsCleanOut / acc.tpsCleanStream).toFixed(1))
      : acc.tpsFallbackStream > 0 && acc.tpsFallbackOut > 0
        ? Number((acc.tpsFallbackOut / acc.tpsFallbackStream).toFixed(1))
        : 0;

  const hasExplicitLimit = acc.explicitLimitTokens !== null && acc.explicitLimitTokens > 0;
  const limitTokens = hasExplicitLimit
    ? acc.explicitLimitTokens
    : acc.latestModel !== "unknown"
      ? resolveModelInfo(acc.latestModel).contextWindow
      : null;
  const contextPct =
    limitTokens && limitTokens > 0
      ? Number(Math.min(100, (acc.usedTokens / limitTokens) * 100).toFixed(1))
      : 0;

  const metrics = {
    usedTokens: acc.usedTokens,
    limitTokens,
    hasExplicitLimit,
    contextPct,
    composition: decodeCtx3Breakdown(acc.latestCtx3Buf, acc.usedTokens),
    ttftSec: acc.ttftSec,
    streamingSec: acc.streamingSec,
    toolTimeSec,
    activeTimeSec,
    ttftCalls: acc.ttftCalls,
    streamBlocks: acc.streamBlocks,
    toolRuns: acc.toolRuns,
    streamOutputTokens: acc.streamOutputTokens,
    decodeTps,
    compactedCount,
    stepsCount: acc.plannerSteps + acc.toolRuns,
    userTurns: acc.userTurns,
  };

  return {
    calls,
    metrics,
    compactedCount,
    step15Count: M,
  };
}

function queryConvDbFull(db, fallbackMtimeMs) {
  const tables = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => t.name)
  );
  const acc = createEmptyAccumulator();
  if (tables.has("gen_metadata")) {
    const gmRows = db.prepare("SELECT idx, data FROM gen_metadata ORDER BY idx ASC").all();
    appendGmRows(acc, gmRows);
  }
  if (tables.has("steps")) {
    const stepRows = db
      .prepare("SELECT idx, step_type, metadata FROM steps ORDER BY idx ASC")
      .all();
    appendStepRows(acc, stepRows);
  }
  return { parsed: finalizeAccumulator(acc, fallbackMtimeMs) };
}

function isRetryableSqliteOpenOrLockError(err) {
  if (!err) return false;
  const hay = `${err.code || ""} ${err.errstr || ""} ${err.message || ""}`;
  return /SQLITE_BUSY|SQLITE_LOCKED|SQLITE_CANTOPEN|SQLITE_READONLY|SQLITE_IOERR|database is locked|database is busy|unable to open|readonly database|disk I\/O error/i.test(
    hay
  );
}

function readConvDbEntry(dbPath, todayOverride = null) {
  if (typeof dbPath !== "string" || !dbPath.trim()) return null;
  const st = statSafe(dbPath);
  if (!st || !st.isFile()) return null;

  const today = todayOverride || getLocalYmd();
  if (today !== lastCacheDate) {
    let evicted = false;
    for (const [k, v] of convDbCache.entries()) {
      if (v?.cachedDate !== today) {
        convDbCache.delete(k);
        evicted = true;
      }
    }
    lastCacheDate = today;
    if (evicted) convDbRevision += 1;
  }

  const fallbackMtimeMs = Math.round(st.mtimeMs || Date.now());
  const rawBirth = Number(st.birthtimeMs);
  const rawCtime = Number(st.ctimeMs);
  const birthtimeMs =
    Number.isFinite(rawBirth) && rawBirth > 0
      ? Math.round(rawBirth)
      : Number.isFinite(rawCtime) && rawCtime > 0
        ? Math.round(rawCtime)
        : fallbackMtimeMs;

  const walSt = statSafe(`${dbPath}-wal`);
  const walMtimeMs = walSt ? walSt.mtimeMs : 0;
  const walSize = walSt ? walSt.size : 0;
  const sig = `${birthtimeMs}:${st.mtimeMs}:${st.size}:${walMtimeMs}:${walSize}`;
  const cached = convDbCache.get(dbPath);
  if (cached && cached.sig === sig && cached.cachedDate === today) {
    setLruCache(dbPath, cached, true);
    return cached.data;
  }
  if (!cached) {
    const diskRec = diskHydratedConvDb.get(dbPath);
    if (diskRec) {
      diskHydratedConvDb.delete(dbPath);
      if (diskRec.sig === sig && diskRec.data) {
        dbStatusByPath.set(dbPath, "normal");
        setLruCache(dbPath, {
          sig,
          cachedDate: today,
          openMode: "normal",
          walSize,
          data: diskRec.data,
        });
        convDbRevision += 1;
        return diskRec.data;
      }
    }
  }
  if (cached && cached.cachedDate !== today) {
    convDbCache.delete(dbPath);
    convDbRevision += 1;
  }

  const fileUriBase = pathToFileURL(path.resolve(dbPath)).href;
  let db = null;
  let result = null;
  let openMode = "normal";

  try {
    db = new DatabaseSync(`${fileUriBase}?mode=ro`, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 3000;");
    result = queryConvDbFull(db, fallbackMtimeMs);
  } catch (err) {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
      db = null;
    }

    if (isRetryableSqliteOpenOrLockError(err)) {
      try {
        openMode = "immutable";
        db = new DatabaseSync(`${fileUriBase}?mode=ro&immutable=1`, { readOnly: true });
        result = queryConvDbFull(db, fallbackMtimeMs);
      } catch (immErr) {
        dbStatusByPath.set(dbPath, "failed");
        lastDbError = {
          dbPath,
          code: String(immErr?.code || err?.code || ""),
          message: String(immErr?.message || immErr || err?.message || err),
          at: new Date().toISOString(),
        };
        return cached?.data || null;
      }
    } else {
      dbStatusByPath.set(dbPath, "failed");
      lastDbError = {
        dbPath,
        code: String(err?.code || ""),
        message: String(err?.message || err),
        at: new Date().toISOString(),
      };
      return cached?.data || null;
    }
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }

  dbStatusByPath.set(dbPath, openMode);

  const convId = path.basename(dbPath, ".db");
  const entry = {
    conversationId: convId,
    dbPath,
    birthtimeMs,
    mtimeMs: fallbackMtimeMs,
    ...result.parsed,
  };

  if (!(openMode === "immutable" && walSize > 0)) {
    lastImmutableSigByPath.delete(dbPath);
    setLruCache(dbPath, { sig, cachedDate: today, openMode, walSize, data: entry });
    convDbRevision += 1;
  } else {
    const lastCall = entry.calls.length > 0 ? entry.calls[entry.calls.length - 1] : null;
    const immContentSig = `${entry.calls.length}:${lastCall?.createdAtMs || 0}:${lastCall?.totalTokens || 0}`;
    if (lastImmutableSigByPath.get(dbPath) !== immContentSig) {
      lastImmutableSigByPath.set(dbPath, immContentSig);
      convDbRevision += 1;
    }
  }
  return entry;
}

/**
 * Read all LLM call rows and metrics from a single conversation SQLite database.
 */
export function readConversationDbCalls(dbPath) {
  return readConvDbEntry(dbPath);
}

/**
 * Load all conversation SQLite parsed entries indexed by conversationId.
 */
export function loadAllConvDbEntries(antigravityDir = DEFAULT_ANTIGRAVITY_DIR) {
  const result = new Map();
  const convDir = path.join(antigravityDir, "conversations");
  if (!fs.existsSync(convDir)) return result;

  let entries = [];
  try {
    entries = fs.readdirSync(convDir, { withFileTypes: true });
  } catch {
    return result;
  }

  const today = getLocalYmd();
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".db") || entry.name.startsWith(".")) {
      continue;
    }
    const convId = entry.name.slice(0, -3);
    if (!convId) continue;
    const dbPath = path.join(convDir, entry.name);
    const parsed = readConvDbEntry(dbPath, today);
    if (parsed) {
      result.set(convId, parsed);
    }
  }
  return result;
}

/**
 * Load all conversation SQLite call arrays indexed by conversationId.
 */
export function loadAllConvDbCalls(antigravityDir = DEFAULT_ANTIGRAVITY_DIR) {
  const result = new Map();
  for (const [convId, entry] of loadAllConvDbEntries(antigravityDir).entries()) {
    if (Array.isArray(entry.calls)) {
      result.set(convId, entry.calls);
    }
  }
  return result;
}

/**
 * Load all conversation SQLite metrics indexed by conversationId.
 */
export function loadAllConvDbMetrics(antigravityDir = DEFAULT_ANTIGRAVITY_DIR) {
  const result = new Map();
  for (const [convId, entry] of loadAllConvDbEntries(antigravityDir).entries()) {
    if (entry.metrics) {
      result.set(convId, entry.metrics);
    }
  }
  return result;
}

/**
 * Read read-only conversation SQLite metrics (`gen_metadata` + `steps`), cached by mtime/size + WAL sig.
 */
export function readConversationDbMetrics(convId, options = {}) {
  if (typeof convId !== "string" || !ID_RE.test(convId.trim())) {
    return null;
  }
  const cleanId = convId.trim();
  const antigravityDir = options.antigravityDir || DEFAULT_ANTIGRAVITY_DIR;
  const dbPath = path.join(antigravityDir, "conversations", `${cleanId}.db`);
  const entry = readConvDbEntry(dbPath);
  return entry ? entry.metrics : null;
}
