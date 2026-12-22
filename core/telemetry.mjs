import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { computeAchievements } from "./achievements.mjs";
import { DEFAULT_CONFIG_DIR, ensureMigratedConfigDir } from "./config-dir.mjs";
import {
  isPathInsideDir,
  isSameResolvedPath,
  normalizePathKey,
  openReadOnlySqlite,
  writeFileAtomicSync,
} from "./platform.mjs";
import {
  clearHistoryStoreMemoryCache,
  computeConversationSourceSig,
  loadArchivedConversationsForSnapshot,
  seedHistoryFromParseCache,
  upsertTelemetryHistoryBatch,
} from "./history-store.mjs";
import { getCachedWeatherState } from "./weather.mjs";
import {
  clearConvDbCache,
  exportConvDbCacheEntries,
  getConvDbHealth,
  getConvDbRevision,
  hydrateConvDbCacheEntries,
  loadAllConvDbEntries,
  pruneConvDbCache,
  readConversationDbMetrics,
} from "./conv-db.mjs";
import {
  buildMarkdownReport,
  buildSafeCsv,
  buildSafeXlsxBuffer,
} from "./export-xlsx.mjs";
import {
  DECODE_TPS_FALLBACK_GATE,
  DECODE_TPS_MAX,
  DECODE_TPS_MIN,
  DECODE_TPS_PRIMARY_GATE,
  computeCleanAggregateDecodeTps,
  computeValidDecodeTps,
} from "./decode-tps.mjs";
import { computeMultiModelLoess } from "./loess.mjs";
import {
  getPoolById,
  inferModelIdFromDisplayName,
  resolveModelInfo,
} from "./model-catalog.mjs";
import { loadPetSettings, savePetSettings } from "./pet-store.mjs";
import {
  PRICING_DISCLAIMER,
  PRICING_VERSION,
  computeMonthlyPlanRoi,
  estimateCallCost,
  estimateCallCostBundle,
  loadDisplayPricingTable,
  loadPricingTable,
  maybeRefreshDynamicPricingAsync,
} from "./pricing.mjs";
import {
  QUOTA_COST_BASIS,
  STALE_CALIBRATION_MS,
  computeQuotaPools,
  evaluatePoolAlert,
  evaluateQuotaDropAnomaly,
  loadQuotaConfig,
  normalizePlanTier,
  tryApplyMgyPassiveCalibration,
  tryApplyPassiveClaude5hAnchor,
  tryApplyPassiveGemini5hAnchor,
} from "./quota.mjs";

export const DEFAULT_ANTIGRAVITY_DIR = path.join(os.homedir(), ".gemini", "antigravity");
export {
  DEFAULT_CONFIG_DIR,
  DECODE_TPS_FALLBACK_GATE,
  DECODE_TPS_PRIMARY_GATE,
  computeCleanAggregateDecodeTps,
  computeValidDecodeTps,
};

const MAX_TRANSCRIPT_CACHE_SIZE = 4096;
const MAX_CONV_FUSED_CACHE_SIZE = 4096;
const MAX_SNAPSHOT_MEMO_ENTRIES = 64;
const EMPTY_TURNS = Object.freeze([]);
const DISK_PARSE_CACHE_VERSION = 6;
const DISK_PARSE_CACHE_FILENAME = "telemetry_parse_cache_v6.json.gz";
const transcriptCache = new Map();
const convFusedTurnsCache = new Map();
const diskHydratedTranscripts = new Map();
const diskHydratedKeys = new Set();
const diskLastFlushedRev = new Map();
const diskFlushTimers = new Map();
const historyFlushTimers = new Map();
const pendingHistoryBatches = new Map();
const summariesDbCache = new Map();
const snapshotMemoCache = new Map();
const dateFormatterCache = new Map();
const timeFormatterCache = new Map();
const poolAlertStateMap = new Map();
const poolAnomalyStateMap = new Map();
const LOCAL_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
let transcriptCacheRevision = 1;
let summariesCacheRevision = 1;
let snapshotSeq = 1;

export function resetAlertState() {
  poolAlertStateMap.clear();
  poolAnomalyStateMap.clear();
}

export function normalizeClientSource(rawSource) {
  const raw = typeof rawSource === "string" ? rawSource.trim() : "";
  if (!raw) return "unknown";
  const lower = raw.toLowerCase();
  if (lower.includes("cli") || lower.includes("terminal") || lower.includes("headless")) {
    return "cli";
  }
  if (
    lower.includes("ide") ||
    lower.includes("vscode") ||
    lower.includes("cursor") ||
    lower.includes("windsurf") ||
    lower.includes("editor") ||
    lower.includes("extension")
  ) {
    return "ide";
  }
  if (
    lower.includes("app") ||
    lower.includes("desktop") ||
    lower.includes("electron") ||
    lower.includes("gui") ||
    lower.includes("standalone") ||
    lower.includes("web")
  ) {
    return "app";
  }
  return "unknown";
}

const EFFORT_TIER_PARENS_RE = /\(\s*(?:tiered[\s-]+)?(xhigh|high|medium|low)\s*\)/i;
const EFFORT_TIER_SUFFIX_RE = /(?:^|[-_\s])(xhigh|high|medium|low)$/i;

/**
 * Extract reasoning effort tier ("xhigh" | "high" | "medium" | "low" | null)
 * from modelDisplayName (e.g. "Gemini 4 Neon (XHigh)") or transcript/base model IDs.
 */
export function extractEffortTier(modelDisplayName, transcriptModel, baseModel) {
  if (typeof modelDisplayName === "string" && modelDisplayName.trim()) {
    const parenMatch = modelDisplayName.match(EFFORT_TIER_PARENS_RE);
    if (parenMatch) return parenMatch[1].toLowerCase();
    const dispSuffixMatch = modelDisplayName.trim().match(EFFORT_TIER_SUFFIX_RE);
    if (dispSuffixMatch) return dispSuffixMatch[1].toLowerCase();
  }
  for (const candidate of [transcriptModel, baseModel]) {
    if (typeof candidate === "string" && candidate.trim()) {
      const m = candidate.trim().match(EFFORT_TIER_SUFFIX_RE);
      if (m) return m[1].toLowerCase();
    }
  }
  return null;
}

function statSafe(targetPath) {
  try {
    return fs.statSync(targetPath);
  } catch {
    return null;
  }
}

function setTranscriptLru(filePath, entry, isHit = false) {
  if (isHit && transcriptCache.size < MAX_TRANSCRIPT_CACHE_SIZE) {
    return;
  }
  if (transcriptCache.has(filePath)) {
    transcriptCache.delete(filePath);
  }
  transcriptCache.set(filePath, entry);
  if (transcriptCache.size > MAX_TRANSCRIPT_CACHE_SIZE) {
    const oldestKey = transcriptCache.keys().next().value;
    transcriptCache.delete(oldestKey);
    transcriptCacheRevision += 1;
  }
}

export function getDefaultTimeZone() {
  return LOCAL_TIME_ZONE;
}

function pad2(n) {
  return n < 10 ? `0${n}` : String(n);
}

function getDateFormatter(timeZone) {
  let fmt = dateFormatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dateFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

function getTimeFormatter(timeZone) {
  let fmt = timeFormatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    timeFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

/**
 * Format an epoch millisecond timestamp as YYYY-MM-DD in the given time zone.
 */
export function formatLocalDate(ms, timeZone = LOCAL_TIME_ZONE) {
  if (timeZone === LOCAL_TIME_ZONE) {
    const dt = new Date(ms);
    if (!Number.isNaN(dt.getTime())) {
      const y = dt.getFullYear();
      const yStr = y < 1000 ? String(y).padStart(4, "0") : String(y);
      return `${yStr}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
    }
  }
  const parts = getDateFormatter(timeZone).formatToParts(ms);
  let y = "0000";
  let m = "01";
  let d = "01";
  for (const p of parts) {
    if (p.type === "year") y = p.value;
    else if (p.type === "month") m = p.value;
    else if (p.type === "day") d = p.value;
  }
  return `${y}-${m}-${d}`;
}

/**
 * Format an epoch millisecond timestamp as "MM-DD HH:mm:ss" in the given time zone.
 */
export function formatDisplayTime(ms, timeZone = LOCAL_TIME_ZONE) {
  if (timeZone === LOCAL_TIME_ZONE) {
    const dt = new Date(ms);
    if (!Number.isNaN(dt.getTime())) {
      return `${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}:${pad2(dt.getSeconds())}`;
    }
  }
  const parts = getTimeFormatter(timeZone).formatToParts(ms);
  let month = "01";
  let day = "01";
  let hour = "00";
  let minute = "00";
  let second = "00";
  for (const p of parts) {
    if (p.type === "month") month = p.value;
    else if (p.type === "day") day = p.value;
    else if (p.type === "hour") hour = p.value;
    else if (p.type === "minute") minute = p.value;
    else if (p.type === "second") second = p.value;
  }
  return `${month}-${day} ${hour}:${minute}:${second}`;
}

function formatHourInTimeZone(ms, timeZone = LOCAL_TIME_ZONE) {
  if (timeZone === LOCAL_TIME_ZONE) {
    const dt = new Date(ms);
    if (!Number.isNaN(dt.getTime())) {
      return dt.getHours();
    }
  }
  const parts = getTimeFormatter(timeZone).formatToParts(ms);
  for (const p of parts) {
    if (p.type === "hour") {
      const h = Number.parseInt(p.value, 10);
      if (h >= 0 && h <= 23) return h;
    }
  }
  return 0;
}

/**
 * Shift a YYYY-MM-DD date string by deltaDays using pure UTC calendar math.
 */
export function addCalendarDays(ymd, deltaDays) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = String(dt.getUTCFullYear()).padStart(4, "0");
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function calendarDaysBetweenInclusive(startYmd, endYmd) {
  if (!isValidYmd(startYmd) || !isValidYmd(endYmd)) return 1;
  const [sy, sm, sd] = startYmd.split("-").map(Number);
  const [ey, em, ed] = endYmd.split("-").map(Number);
  const startUtc = Date.UTC(sy, sm - 1, sd);
  const endUtc = Date.UTC(ey, em - 1, ed);
  const diffDays = Math.round((endUtc - startUtc) / 86400_000) + 1;
  return Math.max(1, diffDays);
}

function isValidYmd(str) {
  return typeof str === "string" && /^\d{4}-\d{2}-\d{2}$/.test(str);
}

/**
 * Resolve date boundaries for today, 7d, 30d, all, or custom YYYY-MM-DD ranges.
 */
export function resolveDateRange(range = "today", options = {}) {
  const timeZone = options.timeZone || getDefaultTimeZone();
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const today = formatLocalDate(nowMs, timeZone);
  const rawRange = range === "3m" ? "90d" : range;
  const normalizedRange = ["today", "3d", "7d", "15d", "30d", "month", "90d", "all", "custom"].includes(rawRange)
    ? rawRange
    : "today";

  if (normalizedRange === "today") {
    return { range: "today", start: today, end: today };
  }
  if (normalizedRange === "month") {
    return { range: "month", start: `${today.slice(0, 7)}-01`, end: today };
  }
  if (normalizedRange === "3d") {
    return { range: "3d", start: addCalendarDays(today, -2), end: today };
  }
  if (normalizedRange === "7d") {
    return { range: "7d", start: addCalendarDays(today, -6), end: today };
  }
  if (normalizedRange === "15d") {
    return { range: "15d", start: addCalendarDays(today, -14), end: today };
  }
  if (normalizedRange === "30d") {
    return { range: "30d", start: addCalendarDays(today, -29), end: today };
  }
  if (normalizedRange === "90d") {
    return { range: "90d", start: addCalendarDays(today, -89), end: today };
  }
  if (normalizedRange === "custom") {
    let start = isValidYmd(options.from) ? options.from : isValidYmd(options.to) ? options.to : today;
    let end = isValidYmd(options.to) ? options.to : start;
    if (start > end) {
      [start, end] = [end, start];
    }
    return { range: "custom", start, end };
  }

  // "all"
  const turns = Array.isArray(options.allTurns) ? options.allTurns : [];
  if (turns.length === 0) {
    return { range: "all", start: today, end: today };
  }
  let minDate = turns[0].localDate;
  let maxDate = turns[0].localDate;
  for (let i = 1; i < turns.length; i++) {
    const d = turns[i].localDate;
    if (d < minDate) minDate = d;
    if (d > maxDate) maxDate = d;
  }
  return { range: "all", start: minDate, end: maxDate };
}

/**
 * Clear all in-memory transcript, summaries DB, and conversation DB parse caches (cold reset).
 */
function isTempConfigDir(dirPath) {
  if (typeof dirPath !== "string" || !dirPath) return true;
  return isPathInsideDir(dirPath, os.tmpdir(), { strict: false });
}

function hydrateDiskParseCacheOnce(configDir, antigravityDir) {
  if (process.env.GEMIPULSE_DISABLE_DISK_CACHE === "1") return false;
  if (!configDir || !antigravityDir) return false;
  const key = `${normalizePathKey(configDir)}|${normalizePathKey(antigravityDir)}`;
  if (diskHydratedKeys.has(key)) return false;
  diskHydratedKeys.add(key);

  const cachePath = path.join(configDir, DISK_PARSE_CACHE_FILENAME);
  if (!fs.existsSync(cachePath)) return false;

  try {
    const rawGz = fs.readFileSync(cachePath);
    const parsed = JSON.parse(zlib.gunzipSync(rawGz).toString("utf8"));
    if (
      !parsed ||
      parsed.version !== DISK_PARSE_CACHE_VERSION ||
      !isSameResolvedPath(String(parsed.antigravityDir || ""), antigravityDir)
    ) {
      return false;
    }
    if (parsed.convDbs && typeof parsed.convDbs === "object") {
      hydrateConvDbCacheEntries(parsed.convDbs);
    }
    if (parsed.transcripts && typeof parsed.transcripts === "object") {
      for (const [filePath, rec] of Object.entries(parsed.transcripts)) {
        if (
          !filePath ||
          !rec ||
          !Number.isFinite(rec.mtimeMs) ||
          !Number.isFinite(rec.size) ||
          typeof rec.timeZone !== "string" ||
          !rec.data
        ) {
          continue;
        }
        if (!transcriptCache.has(filePath)) {
          diskHydratedTranscripts.set(filePath, rec);
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

const DISK_PARSE_CACHE_FLUSH_MS = 600_000;
const diskFlushInFlight = new Set();
const diskFlushPendingTargets = new Map();
const diskFlushLastCompletedMs = new Map();
let diskFlushSerialChain = Promise.resolve();

function buildDiskParseCachePayload(configDir, antigravityDir) {
  if (process.env.GEMIPULSE_DISABLE_DISK_CACHE === "1") return null;
  if (!configDir || !antigravityDir) return null;
  const brainRoot = path.join(antigravityDir, "brain");
  const transcripts = {};
  for (const [filePath, rec] of transcriptCache.entries()) {
    if (!isPathInsideDir(filePath, brainRoot, { strict: true })) continue;
    if (!rec || !rec.data) continue;
    transcripts[filePath] = {
      mtimeMs: rec.mtimeMs,
      size: rec.size,
      timeZone: rec.timeZone,
      data: rec.data,
    };
  }
  const convDbs = exportConvDbCacheEntries(antigravityDir);
  if (Object.keys(convDbs).length === 0 && Object.keys(transcripts).length === 0) {
    return null;
  }
  return {
    version: DISK_PARSE_CACHE_VERSION,
    antigravityDir: path.resolve(antigravityDir),
    savedAt: Date.now(),
    convDbs,
    transcripts,
  };
}

function cleanupLegacyDiskParseCaches(configDir) {
  for (const staleName of [
    "telemetry_parse_cache_v1.json.gz",
    "telemetry_parse_cache_v2.json.gz",
    "telemetry_parse_cache_v3.json.gz",
    "telemetry_parse_cache_v4.json.gz",
    "telemetry_parse_cache_v5.json.gz",
  ]) {
    try {
      fs.unlinkSync(path.join(configDir, staleName));
    } catch {
      // ignore ENOENT / unlink errors for legacy v1..v5 cache
    }
  }
}

/**
 * Persist validated conv-db & transcript parse caches atomically into <configDir>/telemetry_parse_cache_v6.json.gz
 * so cold restarts skip re-opening hundreds of unchanged historical SQLite files.
 */
export function flushTelemetryParseCache(configDir = DEFAULT_CONFIG_DIR, antigravityDir = DEFAULT_ANTIGRAVITY_DIR) {
  const payload = buildDiskParseCachePayload(configDir, antigravityDir);
  if (!payload) return false;
  try {
    fs.mkdirSync(configDir, { recursive: true });
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8"), { level: 1 });
    const targetPath = path.join(configDir, DISK_PARSE_CACHE_FILENAME);
    writeFileAtomicSync(targetPath, gz);
    cleanupLegacyDiskParseCaches(configDir);
    const revKey = `${normalizePathKey(configDir)}|${normalizePathKey(antigravityDir)}`;
    diskLastFlushedRev.set(revKey, `${getConvDbRevision()}:${transcriptCacheRevision}`);
    diskFlushPendingTargets.delete(revKey);
    return true;
  } catch {
    return false;
  }
}

/**
 * Async non-blocking parse cache flush: strictly serialized via diskFlushSerialChain so
 * concurrent flushes can never stack on libuv workers (prevents macOS EDR rename/close queueing),
 * runs zlib.gzip in libuv's worker threadpool, and writes atomically in the same directory.
 */
export function flushTelemetryParseCacheAsync(configDir = DEFAULT_CONFIG_DIR, antigravityDir = DEFAULT_ANTIGRAVITY_DIR) {
  const revKey = `${normalizePathKey(configDir)}|${normalizePathKey(antigravityDir)}`;
  if (diskFlushInFlight.has(revKey)) return Promise.resolve(false);
  const payload = buildDiskParseCachePayload(configDir, antigravityDir);
  if (!payload) return Promise.resolve(false);
  const revSnapshot = `${getConvDbRevision()}:${transcriptCacheRevision}`;
  diskFlushInFlight.add(revKey);
  let rawBuf;
  try {
    rawBuf = Buffer.from(JSON.stringify(payload), "utf8");
  } catch {
    diskFlushInFlight.delete(revKey);
    return Promise.resolve(false);
  }
  const runOne = () =>
    new Promise((resolve) => {
      zlib.gzip(rawBuf, { level: 1 }, async (err, gz) => {
        try {
          if (err || !gz) {
            resolve(false);
            return;
          }
          await fs.promises.mkdir(configDir, { recursive: true });
          const targetPath = path.join(configDir, DISK_PARSE_CACHE_FILENAME);
          // Same-directory temp file for atomic rename
          const tmpPath = path.join(configDir, `.${DISK_PARSE_CACHE_FILENAME}.${process.pid}.${Date.now()}.tmp`);
          await fs.promises.writeFile(tmpPath, gz);
          try {
            await fs.promises.rename(tmpPath, targetPath);
          } catch {
            writeFileAtomicSync(targetPath, gz);
            try { await fs.promises.unlink(tmpPath); } catch {}
          }
          cleanupLegacyDiskParseCaches(configDir);
          diskLastFlushedRev.set(revKey, revSnapshot);
          diskFlushPendingTargets.delete(revKey);
          diskFlushLastCompletedMs.set(revKey, Date.now());
          resolve(true);
        } catch {
          resolve(false);
        } finally {
          diskFlushInFlight.delete(revKey);
        }
      });
    });
  const chained = diskFlushSerialChain.then(runOne, runOne);
  diskFlushSerialChain = chained.catch(() => false);
  return chained;
}

export function flushPendingTelemetryParseCachesSync() {
  let count = 0;
  for (const [revKey, target] of [...diskFlushPendingTargets.entries()]) {
    const timer = diskFlushTimers.get(revKey);
    if (timer) {
      clearTimeout(timer);
      diskFlushTimers.delete(revKey);
    }
    if (flushTelemetryParseCache(target.configDir, target.antigravityDir)) {
      count += 1;
    }
  }
  return count;
}

function scheduleDiskParseCacheFlush(configDir, antigravityDir) {
  if (process.env.GEMIPULSE_DISABLE_DISK_CACHE === "1") return;
  if (!configDir || !antigravityDir || isTempConfigDir(configDir)) return;
  const revKey = `${normalizePathKey(configDir)}|${normalizePathKey(antigravityDir)}`;
  const curRev = `${getConvDbRevision()}:${transcriptCacheRevision}`;
  if (diskLastFlushedRev.get(revKey) === curRev) return;
  diskFlushPendingTargets.set(revKey, { configDir, antigravityDir });
  if (diskFlushTimers.has(revKey) || diskFlushInFlight.has(revKey)) return;
  const lastDone = diskFlushLastCompletedMs.get(revKey) || 0;
  const elapsed = lastDone > 0 ? Date.now() - lastDone : DISK_PARSE_CACHE_FLUSH_MS;
  const delayMs = Math.max(DISK_PARSE_CACHE_FLUSH_MS, DISK_PARSE_CACHE_FLUSH_MS - elapsed);
  const timer = setTimeout(() => {
    diskFlushTimers.delete(revKey);
    flushTelemetryParseCacheAsync(configDir, antigravityDir);
  }, delayMs);
  timer.unref?.();
  diskFlushTimers.set(revKey, timer);
}

function scheduleTelemetryHistoryFlush(configDir, antigravityDir, dirtyRecords) {
  if (!configDir || !antigravityDir || !Array.isArray(dirtyRecords) || dirtyRecords.length === 0) {
    return;
  }
  const resolvedConfigDir = path.resolve(configDir);
  const resolvedAntigravityDir = path.resolve(antigravityDir);
  const key = `${resolvedConfigDir}|${resolvedAntigravityDir}`;
  let pending = pendingHistoryBatches.get(key);
  if (!pending) {
    pending = {
      configDir: resolvedConfigDir,
      antigravityDir: resolvedAntigravityDir,
      recordsById: new Map(),
    };
    pendingHistoryBatches.set(key, pending);
  }
  for (const rec of dirtyRecords) {
    if (rec?.conversationId) {
      pending.recordsById.set(rec.conversationId, rec);
    }
  }
  if (historyFlushTimers.has(key)) return;
  const timer = setTimeout(() => {
    historyFlushTimers.delete(key);
    const batch = pendingHistoryBatches.get(key);
    if (!batch) return;
    pendingHistoryBatches.delete(key);
    const records = [...batch.recordsById.values()];
    if (records.length > 0) {
      upsertTelemetryHistoryBatch(batch.configDir, batch.antigravityDir, records);
    }
  }, 600);
  timer.unref?.();
  historyFlushTimers.set(key, timer);
}

function flushPendingTelemetryHistory() {
  for (const timer of historyFlushTimers.values()) clearTimeout(timer);
  historyFlushTimers.clear();
  const batches = [...pendingHistoryBatches.values()];
  pendingHistoryBatches.clear();
  let totalWritten = 0;
  for (const batch of batches) {
    const records = [...batch.recordsById.values()];
    if (records.length > 0) {
      const res = upsertTelemetryHistoryBatch(batch.configDir, batch.antigravityDir, records);
      totalWritten += res.written || 0;
    }
  }
  return totalWritten;
}

export function flushTelemetryHistory(
  configDir = DEFAULT_CONFIG_DIR,
  antigravityDir = DEFAULT_ANTIGRAVITY_DIR
) {
  const key = `${path.resolve(configDir)}|${path.resolve(antigravityDir)}`;
  const timer = historyFlushTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    historyFlushTimers.delete(key);
  }
  const batch = pendingHistoryBatches.get(key);
  if (!batch) return 0;
  pendingHistoryBatches.delete(key);
  const records = [...batch.recordsById.values()];
  if (records.length === 0) return 0;
  return upsertTelemetryHistoryBatch(batch.configDir, batch.antigravityDir, records).written || 0;
}

export function clearTelemetryCache() {
  transcriptCache.clear();
  diskHydratedTranscripts.clear();
  diskHydratedKeys.clear();
  diskLastFlushedRev.clear();
  for (const timer of diskFlushTimers.values()) clearTimeout(timer);
  diskFlushTimers.clear();
  diskFlushPendingTargets.clear();
  diskFlushLastCompletedMs.clear();
  for (const timer of historyFlushTimers.values()) clearTimeout(timer);
  historyFlushTimers.clear();
  pendingHistoryBatches.clear();
  summariesDbCache.clear();
  snapshotMemoCache.clear();
  convFusedTurnsCache.clear();
  persistentAnalyticsCache.clear();
  persistentHistoryStatsCache.clear();
  persistentStepsCache.clear();
  transcriptCacheRevision += 1;
  summariesCacheRevision += 1;
  clearConvDbCache();
  clearHistoryStoreMemoryCache();
}

/**
 * Fast incremental refresh: prune deleted files while preserving unchanged (size, mtimeMs) cache entries.
 */
export function refreshTelemetryCache() {
  flushPendingTelemetryHistory();

  let deletedTranscript = false;
  for (const filePath of [...transcriptCache.keys()]) {
    if (!statSafe(filePath)) {
      transcriptCache.delete(filePath);
      deletedTranscript = true;
    }
  }
  if (deletedTranscript) transcriptCacheRevision += 1;

  let deletedSummary = false;
  for (const dbPath of [...summariesDbCache.keys()]) {
    if (!statSafe(dbPath)) {
      summariesDbCache.delete(dbPath);
      deletedSummary = true;
    }
  }
  if (deletedSummary) summariesCacheRevision += 1;

  snapshotMemoCache.clear();
  pruneConvDbCache();
}

/**
 * Format an epoch millisecond timestamp as a short Chinese relative duration.
 */
export function formatRelativeTime(ms, nowMs = Date.now()) {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 30 * 86400) return `${Math.floor(diffSec / 86400)} 天前`;
  return `${Math.floor(diffSec / (30 * 86400))} 月前`;
}

function parseWorkspaceLabel(rawWorkspaceUris) {
  if (typeof rawWorkspaceUris !== "string" || !rawWorkspaceUris.trim()) {
    return "default-workspace";
  }
  try {
    const arr = JSON.parse(rawWorkspaceUris);
    if (!Array.isArray(arr) || arr.length === 0) return "default-workspace";
    const first = String(arr[0] || "").trim();
    if (!first) return "default-workspace";
    let clean = first;
    if (/^file:\/\//i.test(clean)) {
      try {
        clean = fileURLToPath(clean);
      } catch {
        clean = clean.replace(/^file:\/\//i, "");
        try {
          clean = decodeURIComponent(clean);
        } catch {
          // keep raw path
        }
      }
    } else {
      try {
        clean = decodeURIComponent(clean);
      } catch {
        // keep raw path
      }
    }
    clean = clean.replace(/\\/g, "/").replace(/^\/+([A-Za-z]:\/)/, "$1").replace(/\/+$/, "");
    if (/^[A-Za-z]:$/.test(clean)) return clean;
    const base = path.posix.basename(clean);
    return base || "default-workspace";
  } catch {
    return "default-workspace";
  }
}

function parseSqliteTimestamp(value) {
  if (!value || typeof value !== "string") return 0;
  const iso = value.trim().replace(" ", "T");
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function querySummariesFromConnection(db) {
  const summaryById = new Map();
  const parentMap = new Map();

  let cols = new Set();
  try {
    cols = new Set(
      db.prepare("PRAGMA table_info(conversation_summaries)").all().map((c) => c.name)
    );
  } catch {
    // ignore
  }
  const hasWorkspaceUris = cols.has("workspace_uris");
  const hasPreview = cols.has("preview");

  const rows = db
    .prepare(
      `SELECT conversation_id, title, step_count, last_modified_time,
              ${hasPreview ? "preview," : ""}
              ${hasWorkspaceUris ? "workspace_uris," : ""}
              status, source, agent_name, parent_conversation_id, nesting_depth,
              not_fully_idle, killed, last_user_input_time
       FROM conversation_summaries`
    )
    .all();

  for (const row of rows) {
    const id = row.conversation_id;
    if (!id) continue;
    summaryById.set(id, {
      conversationId: id,
      title: typeof row.title === "string" ? row.title.trim() : "",
      preview: hasPreview && typeof row.preview === "string" ? row.preview.trim() : "",
      workspace: hasWorkspaceUris ? parseWorkspaceLabel(row.workspace_uris) : "default-workspace",
      stepCount: Number(row.step_count) || 0,
      lastModifiedMs: parseSqliteTimestamp(row.last_modified_time),
      status: typeof row.status === "string" ? row.status : "",
      source: typeof row.source === "string" ? row.source : "",
      agentName: typeof row.agent_name === "string" ? row.agent_name.trim() : "",
      parentConversationId:
        typeof row.parent_conversation_id === "string" ? row.parent_conversation_id.trim() : "",
      nestingDepth: Number(row.nesting_depth) || 0,
      notFullyIdle: Boolean(row.not_fully_idle),
      killed: Boolean(row.killed),
      lastUserInputMs: parseSqliteTimestamp(row.last_user_input_time),
    });
  }

  try {
    const parentRows = db
      .prepare("SELECT conversation_id, parent_id FROM conversation_parents")
      .all();
    for (const row of parentRows) {
      if (row.conversation_id && row.parent_id) {
        parentMap.set(row.conversation_id, row.parent_id);
      }
    }
  } catch {
    // Table may not exist in older or minimal fixture databases.
  }

  return { summaryById, parentMap };
}

/**
 * Read conversation metadata and parent edges from conversation_summaries.db using read-only SQLite,
 * cached by (mtimeMs, size, walMtimeMs, walSize). Never uses unsafe immutable=1 on live WAL DBs.
 */
const EMPTY_SUMMARIES_DATA = Object.freeze({
  summaryById: new Map(),
  parentMap: new Map(),
});

export function readConversationSummaries(dbPath) {
  if (!dbPath) {
    return EMPTY_SUMMARIES_DATA;
  }
  const st = statSafe(dbPath);
  if (!st || !st.isFile()) {
    return EMPTY_SUMMARIES_DATA;
  }

  const walSt = statSafe(`${dbPath}-wal`);
  const sig = `${st.mtimeMs}:${st.size}:${walSt ? walSt.mtimeMs : 0}:${walSt ? walSt.size : 0}`;
  const cached = summariesDbCache.get(dbPath);
  if (cached && cached.sig === sig) {
    return cached.data;
  }

  let db;
  try {
    ({ db } = openReadOnlySqlite(dbPath, { busyTimeoutMs: 3000 }));
    const data = querySummariesFromConnection(db);
    summariesDbCache.set(dbPath, { sig, data });
    summariesCacheRevision += 1;
    return data;
  } catch {
    return cached ? cached.data : { summaryById: new Map(), parentMap: new Map() };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
}

function extractCleanUserPrompt(content, maxLen = 48) {
  if (typeof content !== "string" || !content) return "";
  let text = content;
  const reqMatch = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (reqMatch) {
    text = reqMatch[1];
  } else {
    text = text.replace(/<ADDITIONAL_METADATA>[\s\S]*$/i, "");
  }
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (!singleLine) return "";
  return singleLine.length > maxLen ? `${singleLine.slice(0, maxLen - 1)}…` : singleLine;
}

function extractSenderUuid(content) {
  if (typeof content !== "string") return "";
  const match = content.match(/\bsender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i);
  return match ? match[1] : "";
}

function stripOuterQuotes(value) {
  if (typeof value !== "string") return "";
  return value.trim().replace(/^["']+|["']+$/g, "");
}

const COMMAND_WRAPPERS = new Set(["sudo", "env", "time", "command", "nohup", "nice", "caffeinate"]);
const SHELL_NOISE = new Set([
  "if", "then", "else", "elif", "fi", "for", "in", "do", "done",
  "while", "until", "case", "esac", "true", "false", "cd", "export",
  "{", "}", "(", ")", "[", "]", "[[", "]]", ":", ".",
]);

function tokenizeShellSegment(seg) {
  const tokens = [];
  const re = /"([^"]+)"|'([^']+)'|(\S+)/g;
  let m;
  while ((m = re.exec(seg)) !== null) {
    tokens.push(m[1] ?? m[2] ?? m[3]);
  }
  return tokens;
}

function extractCommandNamesFromLine(rawCmdLine) {
  const clean = typeof rawCmdLine === "string" ? rawCmdLine.trim() : "";
  if (!clean) return [];
  const out = [];
  const segments = clean.split(/\s*(?:&&|\|\||;|\|)\s*/);
  for (const seg of segments) {
    const tokens = tokenizeShellSegment(seg.trim()).filter(Boolean);
    let idx = 0;
    while (idx < tokens.length) {
      const tok = stripOuterQuotes(tokens[idx]);
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok) || COMMAND_WRAPPERS.has(tok)) {
        idx++;
        continue;
      }
      const cmd = path.posix.basename(tok.replace(/\\/g, "/"));
      if (cmd && !SHELL_NOISE.has(cmd) && /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(cmd)) {
        out.push(cmd);
      }
      break;
    }
  }
  return out;
}

function extractToolDetails(toolCalls) {
  const tools = [];
  const skills = [];
  const commands = [];
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
    return { tools, skills, commands };
  }
  for (const tc of toolCalls) {
    if (!tc || typeof tc.name !== "string" || !tc.name) continue;
    tools.push(tc.name);

    if (tc.name === "read_file" && tc.args && typeof tc.args === "object") {
      const filePath = stripOuterQuotes(String(tc.args.Path ?? tc.args.path ?? ""));
      const skillMatch = filePath.match(/(?:^|[/\\])skills[/\\]([^/\\]+)[/\\]SKILL\.md$/i);
      if (skillMatch && skillMatch[1]) {
        skills.push(skillMatch[1]);
      }
    } else if (tc.name === "run_command" && tc.args && typeof tc.args === "object") {
      const cmdLine = String(tc.args.CommandLine ?? tc.args.commandLine ?? "");
      for (const cmd of extractCommandNamesFromLine(cmdLine)) {
        commands.push(cmd);
      }
    }
  }
  return { tools, skills, commands };
}

function extractSwarm5hQuotasFromText(rawText, fallbackCreatedAtMs) {
  if (typeof rawText !== "string" || !rawText) return null;
  if (rawText.includes("Command output:") || rawText.includes("Command exited with code")) {
    return null;
  }
  let capturedAtMs = fallbackCreatedAtMs;
  const completedMatch = rawText.match(/Completed At:\s*([^\r\n]+)/);
  if (completedMatch) {
    const parsedMs = Date.parse(completedMatch[1].trim());
    if (Number.isFinite(parsedMs) && parsedMs > 0) {
      capturedAtMs = parsedMs;
    }
  }
  if (!Number.isFinite(capturedAtMs) || capturedAtMs <= 0) return null;

  const lines = rawText.split(/\r?\n/);
  let firstBodyLine = "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^(?:Created At|Completed At):\s*/.test(trimmed)) continue;
    firstBodyLine = trimmed;
    break;
  }
  if (!firstBodyLine || !firstBodyLine.startsWith('{"models":[')) {
    return null;
  }

  const validate5h = (remRaw, resetRaw) => {
    const remainingPct = Number(String(remRaw ?? "").replace(/%$/, "").trim());
    const resetMs = Date.parse(String(resetRaw || "").trim());
    if (!Number.isFinite(remainingPct) || remainingPct < 0 || remainingPct > 100) return null;
    if (!Number.isFinite(resetMs)) return null;
    const diffMs = resetMs - capturedAtMs;
    if (diffMs <= 0 || diffMs > 5 * 3600_000 + 5 * 60_000) return null;
    return {
      capturedAt: new Date(capturedAtMs).toISOString(),
      capturedAtMs,
      remainingPct,
      resetAt: new Date(resetMs).toISOString(),
    };
  };

  // Prefer strict JSON parse on firstBodyLine (the swarm(models) JSON payload)
  try {
    const parsed = JSON.parse(firstBodyLine);
    const validDisplayNames =
      parsed?.display_names === undefined ||
      (parsed.display_names !== null &&
        typeof parsed.display_names === "object" &&
        !Array.isArray(parsed.display_names));
    if (
      !parsed ||
      !Array.isArray(parsed.models) ||
      !validDisplayNames ||
      !parsed.quotas ||
      typeof parsed.quotas !== "object" ||
      Array.isArray(parsed.quotas)
    ) {
      return null;
    }
    let gemini = null;
    const preferredGem = parsed.quotas["gemini-4-carbon-high"];
    if (preferredGem && typeof preferredGem === "object") {
      gemini = validate5h(preferredGem.quota_remaining, preferredGem.quota_resets);
    }
    if (!gemini) {
      for (const [modelId, q] of Object.entries(parsed.quotas)) {
        if (!modelId.toLowerCase().startsWith("gemini-") || !q || typeof q !== "object") continue;
        const hit = validate5h(q.quota_remaining, q.quota_resets);
        if (hit) {
          gemini = hit;
          break;
        }
      }
    }
    let claudeGpt = null;
    const preferredClaude =
      parsed.quotas["claude-opus-5-5-high"] || parsed.quotas["claude-sonnet-5-5-high"];
    if (preferredClaude && typeof preferredClaude === "object") {
      claudeGpt = validate5h(preferredClaude.quota_remaining, preferredClaude.quota_resets);
    }
    if (!claudeGpt) {
      for (const [modelId, q] of Object.entries(parsed.quotas)) {
        const lower = modelId.toLowerCase();
        if ((!lower.startsWith("claude-") && !lower.startsWith("gpt-")) || !q || typeof q !== "object") {
          continue;
        }
        const hit = validate5h(q.quota_remaining, q.quota_resets);
        if (hit) {
          claudeGpt = hit;
          break;
        }
      }
    }
    if (!gemini && !claudeGpt) return null;
    return { gemini, claudeGpt };
  } catch {
    // May be middle-truncated in transcript.jsonl; fall through to guarded regex below
  }

  // Fallback for middle-truncated swarm(models) JSON in transcript.jsonl
  if (!rawText.includes("<truncated") || !rawText.includes('"quota_remaining"')) {
    return null;
  }
  const entryRe =
    /"((?:gemini|claude|gpt)-[^"]+)":\s*\{\s*"quota_remaining"\s*:\s*"(\d+(?:\.\d+)?)%"\s*,\s*"quota_resets"\s*:\s*"([^"]+)"\s*\}/gi;
  let gemini = null;
  let claudeGpt = null;
  let firstGemMatch = null;
  let firstClaudeMatch = null;
  let match;
  while ((match = entryRe.exec(rawText)) !== null) {
    const mid = match[1].toLowerCase();
    if (mid.startsWith("gemini-")) {
      if (mid === "gemini-4-carbon-high") {
        gemini = validate5h(match[2], match[3]);
      } else if (!firstGemMatch) {
        firstGemMatch = match;
      }
    } else if (mid.startsWith("claude-") || mid.startsWith("gpt-")) {
      if (mid === "claude-opus-5-5-high" || mid === "claude-sonnet-5-5-high") {
        claudeGpt = validate5h(match[2], match[3]);
      } else if (!firstClaudeMatch) {
        firstClaudeMatch = match;
      }
    }
  }
  if (!gemini && firstGemMatch) gemini = validate5h(firstGemMatch[2], firstGemMatch[3]);
  if (!claudeGpt && firstClaudeMatch) claudeGpt = validate5h(firstClaudeMatch[2], firstClaudeMatch[3]);
  if (!gemini && !claudeGpt) return null;
  return { gemini, claudeGpt };
}

function extractSwarm5hQuotasFromEntry(obj, transcriptFilePath) {
  if (!obj || obj.type !== "GENERIC" || typeof obj.content !== "string" || !obj.content) return null;
  const content = obj.content;
  if (content.includes("Command output:") || content.includes("Command exited with code")) {
    return null;
  }
  const fallbackMs = typeof obj.created_at === "string" ? Date.parse(obj.created_at) : NaN;

  if (
    content.includes('"quota_remaining"') &&
    (content.includes("gemini-") || content.includes("claude-") || content.includes("gpt-"))
  ) {
    const direct = extractSwarm5hQuotasFromText(content, fallbackMs);
    if (direct) return direct;
  }

  const hasTruncatedFileRef =
    (content.includes(".system_generated/steps/") || content.includes(".system_generated\\steps\\")) &&
    content.includes("output.txt") &&
    (content.includes('"models"') || content.includes('"display_names"') || content.includes('"quotas"'));
  if (!hasTruncatedFileRef) return null;

  const refMatch = content.match(/file:\/\/([^\s"'<>]+[/\\]\.system_generated[/\\]steps[/\\]\d+[/\\]output\.txt)/);
  if (!refMatch) return null;

  let rawOutPath;
  try {
    rawOutPath = fileURLToPath(`file://${refMatch[1].replace(/\\/g, "/")}`);
  } catch {
    rawOutPath = refMatch[1].replace(/^\/+([A-Za-z]:[/\\])/, "$1");
  }
  const outPath = path.resolve(rawOutPath);
  const convRoot = path.dirname(path.dirname(path.dirname(path.resolve(transcriptFilePath))));
  let st;
  try {
    st = fs.lstatSync(outPath);
  } catch {
    return null;
  }
  if (!st || st.isSymbolicLink() || !st.isFile() || st.size > 65536) return null;

  let realOutPath;
  let realConvRoot;
  try {
    realOutPath = fs.realpathSync(outPath);
    realConvRoot = fs.realpathSync(convRoot);
  } catch {
    return null;
  }
  if (!isPathInsideDir(realOutPath, realConvRoot, { strict: true })) return null;
  const relPath = path.relative(realConvRoot, realOutPath);
  if (!/^\.system_generated[/\\]steps[/\\]\d+[/\\]output\.txt$/.test(relPath)) return null;

  try {
    const outRaw = fs.readFileSync(realOutPath, "utf8");
    return extractSwarm5hQuotasFromText(outRaw, fallbackMs);
  } catch {
    return null;
  }
}

/**
 * Parse a single transcript.jsonl file, caching the result by (mtimeMs, size, timeZone).
 */
export function parseTranscriptFile(filePath, timeZone = getDefaultTimeZone()) {
  const stat = statSafe(filePath);
  if (!stat || !stat.isFile()) {
    return null;
  }

  const cached = transcriptCache.get(filePath);
  if (
    cached &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.size === stat.size &&
    cached.timeZone === timeZone
  ) {
    setTranscriptLru(filePath, cached, true);
    return cached.data;
  }
  if (!cached) {
    const diskRec = diskHydratedTranscripts.get(filePath);
    if (diskRec) {
      diskHydratedTranscripts.delete(filePath);
      if (
        diskRec.mtimeMs === stat.mtimeMs &&
        diskRec.size === stat.size &&
        diskRec.timeZone === timeZone &&
        diskRec.data
      ) {
        setTranscriptLru(filePath, diskRec);
        transcriptCacheRevision += 1;
        return diskRec.data;
      }
    }
  }

  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }

  const lines = raw.split("\n");
  let firstLineIdx = -1;
  let lastLineIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim()) {
      firstLineIdx = i;
      break;
    }
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim()) {
      lastLineIdx = i;
      break;
    }
  }

  let firstStepIsSystemMessage = false;
  let firstUserPrompt = "";
  let lastUserPrompt = "";
  let senderHint = "";
  let lastStep = null;
  let lastStepMs = 0;
  let lastUserInputMs = 0;
  let lastAskQuestionMs = 0;
  let lastRequestFeedbackMs = 0;
  let prevStepMs = 0;
  let lastTokPerSec = 0;
  let latestSwarmGemini5hQuota = null;
  let latestSwarmClaude5hQuota = null;
  const turns = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    const isFirst = i === firstLineIdx;
    const isLast = i === lastLineIdx;
    const mayBePlanner = line.includes("PLANNER_RESPONSE");
    const mayBeUserOrSystem = line.includes("USER_INPUT") || line.includes("SYSTEM_MESSAGE");
    const mayBeSwarmModels =
      line.includes("GENERIC") &&
      ((line.includes("quota_remaining") &&
        (line.includes("gemini-") || line.includes("claude-") || line.includes("gpt-"))) ||
        (line.includes(".system_generated/steps/") &&
          line.includes("output.txt") &&
          (line.includes('\\"models\\"') ||
            line.includes('\\"display_names\\"') ||
            line.includes('\\"quotas\\"'))));
    const needStepTiming =
      line.includes("created_at") && (isFirst || isLast || mayBePlanner || i === lastLineIdx - 1);

    if (!isFirst && !isLast && !mayBePlanner && !mayBeUserOrSystem && !mayBeSwarmModels && !needStepTiming) {
      continue;
    }

    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }

    if (obj.type === "GENERIC") {
      const qSnaps = extractSwarm5hQuotasFromEntry(obj, filePath);
      if (qSnaps?.gemini && (!latestSwarmGemini5hQuota || qSnaps.gemini.capturedAtMs >= latestSwarmGemini5hQuota.capturedAtMs)) {
        latestSwarmGemini5hQuota = qSnaps.gemini;
      }
      if (qSnaps?.claudeGpt && (!latestSwarmClaude5hQuota || qSnaps.claudeGpt.capturedAtMs >= latestSwarmClaude5hQuota.capturedAtMs)) {
        latestSwarmClaude5hQuota = qSnaps.claudeGpt;
      }
    }

    const stepMs = typeof obj.created_at === "string" ? Date.parse(obj.created_at) : NaN;
    const createdAtMs = Number.isFinite(stepMs) && stepMs > 0 ? stepMs : 0;

    if (isFirst) {
      firstStepIsSystemMessage =
        obj.type === "SYSTEM_MESSAGE" || obj.source === "SYSTEM";
      if (firstStepIsSystemMessage && typeof obj.content === "string") {
        senderHint = extractSenderUuid(obj.content);
      }
    }

    if (obj.type === "USER_INPUT") {
      if (createdAtMs >= lastUserInputMs) {
        lastUserInputMs = createdAtMs;
      }
      const prompt = extractCleanUserPrompt(obj.content, 76);
      if (prompt) {
        if (!firstUserPrompt) firstUserPrompt = prompt.length > 48 ? `${prompt.slice(0, 47)}…` : prompt;
        lastUserPrompt = prompt;
      }
    }

    let stepHasRequestFeedback = false;
    let stepHasAskQuestion = false;
    if (obj.type === "PLANNER_RESPONSE") {
      const inputTokens = Math.max(0, Number(obj.input_tokens) || 0);
      const cacheReadTokens = Math.max(0, Number(obj.cache_read_tokens) || 0);
      const outputTokens = Math.max(0, Number(obj.output_tokens) || 0);
      const totalTokens = inputTokens + cacheReadTokens + outputTokens;
      const denom = inputTokens + cacheReadTokens;
      const cacheRate = denom > 0 ? cacheReadTokens / denom : 0;
      const { tools, skills, commands } = extractToolDetails(obj.tool_calls);
      if (Array.isArray(obj.tool_calls)) {
        for (const tc of obj.tool_calls) {
          const tName = typeof tc?.name === "string" ? tc.name : "";
          if (tName === "ask_question") {
            stepHasAskQuestion = true;
          } else if ((tName === "write_file" || tName === "edit_file") && tc?.args) {
            const metaStr =
              typeof tc.args.ArtifactMetadata === "string"
                ? tc.args.ArtifactMetadata
                : JSON.stringify(tc.args.ArtifactMetadata || "");
            if (/RequestFeedback["\\]*\s*:\s*true/i.test(metaStr)) {
              stepHasRequestFeedback = true;
            }
          }
        }
      }
      if (stepHasAskQuestion && createdAtMs >= lastAskQuestionMs) {
        lastAskQuestionMs = createdAtMs;
      }
      if (stepHasRequestFeedback && createdAtMs >= lastRequestFeedbackMs) {
        lastRequestFeedbackMs = createdAtMs;
      }
      const model = typeof obj.model === "string" && obj.model.trim() ? obj.model.trim() : "unknown";

      let turnDurationSec = 0;
      if (createdAtMs > 0 && prevStepMs > 0 && createdAtMs >= prevStepMs) {
        const dtSec = (createdAtMs - prevStepMs) / 1000;
        if (dtSec > 0 && dtSec <= 300) {
          turnDurationSec = Number(dtSec.toFixed(3));
        }
        if (outputTokens > 0 && dtSec >= 0.5 && dtSec <= 300) {
          const tps = outputTokens / dtSec;
          if (Number.isFinite(tps) && tps <= DECODE_TPS_MAX) {
            lastTokPerSec = Number(tps.toFixed(1));
          }
        }
      }

      const turn = {
        stepIndex: Number.isFinite(obj.step_index) ? obj.step_index : turns.length,
        createdAtMs,
        localDate: createdAtMs > 0 ? formatLocalDate(createdAtMs, timeZone) : "1970-01-01",
        timeStr: createdAtMs > 0 ? formatDisplayTime(createdAtMs, timeZone) : "01-01 00:00:00",
        _tz: timeZone,
        model,
        inputTokens,
        cacheReadTokens,
        outputTokens,
        totalTokens,
        cacheRate,
        tools,
        skills,
        commands,
        turnDurationSec,
        hasContent: typeof obj.content === "string" && obj.content.length > 0,
        status: typeof obj.status === "string" ? obj.status : "DONE",
      };
      turns.push(turn);
    }

    if (createdAtMs > 0) {
      prevStepMs = createdAtMs;
      if (createdAtMs >= lastStepMs) {
        lastStepMs = createdAtMs;
      }
    }

    if (isLast) {
      const rawStatus = typeof obj.status === "string" ? obj.status : "";
      let completedAtMs = createdAtMs;
      if (obj.type === "GENERIC" && typeof obj.content === "string") {
        const compMatches = [...obj.content.matchAll(/Completed At:\s*([^\r\n]+)/g)];
        if (compMatches.length > 0) {
          const parsedComp = Date.parse(compMatches[compMatches.length - 1][1].trim());
          if (Number.isFinite(parsedComp) && parsedComp > completedAtMs) {
            completedAtMs = parsedComp;
          }
        }
      }
      lastStep = {
        type: typeof obj.type === "string" ? obj.type : "",
        source: typeof obj.source === "string" ? obj.source : "",
        status: rawStatus,
        createdAtMs,
        completedAtMs,
        tools: extractToolDetails(obj.tool_calls).tools,
        hasContent: typeof obj.content === "string" && obj.content.length > 0,
        hasRequestFeedback: stepHasRequestFeedback,
        hasAskQuestion: stepHasAskQuestion,
        isErrorStatus: /ERROR|FAILED|ABORT/i.test(rawStatus),
      };
    }
  }

  const lastStepEndMs = Math.max(lastStepMs, lastStep?.completedAtMs || 0);
  const parsed = {
    mtimeMs: stat.mtimeMs,
    firstStepIsSystemMessage,
    firstUserPrompt,
    lastUserPrompt,
    senderHint,
    lastStepMs,
    lastStepEndMs,
    lastUserInputMs,
    lastAskQuestionMs,
    lastRequestFeedbackMs,
    lastStep,
    lastTokPerSec,
    latestSwarmGemini5hQuota,
    latestSwarmClaude5hQuota,
    turns,
  };

  setTranscriptLru(filePath, {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    timeZone,
    data: parsed,
  });
  transcriptCacheRevision += 1;

  return parsed;
}

function resolveRootConversation(convId, convMap, summaryById, parentMap) {
  const visited = new Set([convId]);
  let currentId = convId;

  while (true) {
    const summary = summaryById.get(currentId);
    const conv = convMap.get(currentId);
    let nextParent =
      summary?.parentConversationId || parentMap.get(currentId) || "";

    if (!nextParent && conv?.firstStepIsSystemMessage && conv.senderHint) {
      if (summaryById.has(conv.senderHint) || convMap.has(conv.senderHint)) {
        nextParent = conv.senderHint;
      }
    }

    if (!nextParent || visited.has(nextParent)) {
      break;
    }
    visited.add(nextParent);
    currentId = nextParent;
  }

  return currentId;
}

function getSnapshotMemo(snapshot, key, computeFn) {
  if (!snapshot || typeof snapshot !== "object") return computeFn();
  if (!(snapshot._memo instanceof Map)) {
    snapshot._memo = new Map();
  }
  if (snapshot._memo.has(key)) {
    return snapshot._memo.get(key);
  }
  const value = computeFn();
  if (snapshot._memo.size >= MAX_SNAPSHOT_MEMO_ENTRIES) {
    const oldest = snapshot._memo.keys().next().value;
    snapshot._memo.delete(oldest);
  }
  snapshot._memo.set(key, value);
  return value;
}

const persistentAnalyticsCache = new Map();
const persistentHistoryStatsCache = new Map();
const persistentStepsCache = new Map();
const MAX_PERSISTENT_CACHE_ENTRIES = 24;

function putBoundedCache(map, key, entry) {
  if (map.has(key)) map.delete(key);
  map.set(key, entry);
  while (map.size > MAX_PERSISTENT_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

function fingerprintTurns(turns) {
  const len = Array.isArray(turns) ? turns.length : 0;
  if (len === 0) return "0|0|0|0|0";
  let totalTok = 0;
  let totalCost = 0;
  let maxMs = 0;
  let firstMs = Number.POSITIVE_INFINITY;
  for (let i = 0; i < len; i++) {
    const t = turns[i];
    totalTok += t.totalTokens || 0;
    totalCost += t.costUsd || 0;
    const ms = t.createdAtMs || 0;
    if (ms > maxMs) maxMs = ms;
    if (ms > 0 && ms < firstMs) firstMs = ms;
  }
  return `${len}|${totalTok}|${Math.round(totalCost * 1000)}|${firstMs === Number.POSITIVE_INFINITY ? 0 : firstMs}|${maxMs}`;
}

function shortenModelName(displayName) {
  const raw = String(displayName || "").replace(/^models\//, "").trim();
  if (!raw) return "--";
  if (/neon/i.test(raw)) return "Neon";
  if (/carbon/i.test(raw)) return "Carbon";
  if (/helium/i.test(raw)) return "Helium";
  if (/hydrogen/i.test(raw)) return "Hydrogen";
  if (/opus\s*5\.5/i.test(raw)) return "Opus 5.5";
  if (/opus/i.test(raw)) return "Opus";
  if (/sonnet/i.test(raw)) return "Sonnet";
  if (/haiku/i.test(raw)) return "Haiku";
  if (/flash/i.test(raw)) return "Flash";
  if (/pro/i.test(raw)) return "Pro";
  return raw.length > 14 ? raw.slice(0, 14) : raw;
}

export function buildRunningSessions(snapshot, nowMs, antigravityDir) {
  const convList = [...snapshot.conversations.values()].filter((c) => !c.isArchived && !c.isSubagent);
  const recentRootIds = new Set();
  for (const c of convList) {
    const tMs = Math.max(c.lastStepMs || 0, c.lastModifiedMs || 0);
    if (tMs <= 0) continue;
    const ageMs = Math.max(0, nowMs - tMs);
    const isRunning = c.status === "CASCADE_RUN_STATUS_RUNNING" && !c.killed && ageMs < 300_000;
    if (isRunning || ageMs <= 60 * 60_000) {
      recentRootIds.add(c.conversationId);
    }
  }

  const byRootTurns = new Map();
  const accumulateTurn = (rid, t) => {
    let agg = byRootTurns.get(rid);
    if (!agg) {
      agg = {
        totalTokens: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
        turns: 0,
        lastTurnMs: 0,
        latestModel: "unknown",
        latestTurnCtx: 0,
        lastTurnCacheRate: null,
      };
      byRootTurns.set(rid, agg);
    }
    agg.totalTokens += t.totalTokens || 0;
    agg.inputTokens += t.inputTokens || 0;
    agg.cacheReadTokens += t.cacheReadTokens || 0;
    agg.costUsd += t.costUsd || 0;
    agg.turns += 1;
    if ((t.createdAtMs || 0) >= agg.lastTurnMs) {
      agg.lastTurnMs = t.createdAtMs || 0;
      if (t.model && t.model !== "unknown") agg.latestModel = t.model;
      const pTok = (t.inputTokens || 0) + (t.cacheReadTokens || 0);
      if (pTok > 0) {
        agg.latestTurnCtx = pTok;
        agg.lastTurnCacheRate = (t.cacheReadTokens || 0) / pTok;
      }
    }
  };

  if (recentRootIds.size > 0) {
    if (snapshot._hasMaxTurnMsIndex) {
      for (const c of snapshot.conversations.values()) {
        if (c.isArchived) continue;
        const rid = c.rootConversationId || c.conversationId;
        if (!rid || !recentRootIds.has(rid)) continue;
        const turns = c.turns;
        if (!Array.isArray(turns) || turns.length === 0) continue;
        for (let i = 0; i < turns.length; i++) {
          accumulateTurn(rid, turns[i]);
        }
      }
    } else {
      for (const t of snapshot.allTurns) {
        if (t.isArchived) continue;
        const rid = t.rootConversationId || t.conversationId;
        if (!rid || !recentRootIds.has(rid)) continue;
        accumulateTurn(rid, t);
      }
    }
  }

  const poolActiveCounts = { gemini: 0, claudeGpt: 0 };
  const candidates = [];

  for (const c of convList) {
    const tMs = Math.max(c.lastStepMs || 0, c.lastModifiedMs || 0);
    if (tMs <= 0) continue;
    const ageMs = Math.max(0, nowMs - tMs);
    const isRunning = c.status === "CASCADE_RUN_STATUS_RUNNING" && !c.killed && ageMs < 300_000;
    const agg = byRootTurns.get(c.conversationId);
    if (!isRunning && ageMs > 60 * 60_000) continue;
    if (!isRunning && (!agg || agg.turns === 0)) continue;

    let latestModel = agg?.latestModel || "unknown";
    if (latestModel === "unknown" && Array.isArray(c.turns) && c.turns.length > 0) {
      for (let i = c.turns.length - 1; i >= 0; i--) {
        if (c.turns[i]?.model && c.turns[i].model !== "unknown") {
          latestModel = c.turns[i].model;
          break;
        }
      }
    }
    const mInfo = resolveModelInfo(latestModel === "unknown" ? "gemini-4-neon-xhigh" : latestModel);
    const poolId = mInfo.poolId === "claudeGpt" ? "claudeGpt" : "gemini";
    if (isRunning) {
      poolActiveCounts[poolId] = (poolActiveCounts[poolId] || 0) + 1;
    }

    const dbMetrics = getSnapshotDbMetrics(c.conversationId, snapshot, antigravityDir);
    const contextLimit = resolveEffectiveContextWindow(dbMetrics, mInfo);
    const contextUsed = dbMetrics?.usedTokens || agg?.latestTurnCtx || 0;
    const contextPct =
      contextLimit > 0 && contextUsed > 0
        ? Number(Math.min(100, (contextUsed / contextLimit) * 100).toFixed(1))
        : dbMetrics?.contextPct || 0;

    const denom = (agg?.inputTokens || 0) + (agg?.cacheReadTokens || 0);
    const hasPromptTokens = denom > 0;
    const cacheRate = hasPromptTokens ? (agg.cacheReadTokens || 0) / denom : 0;
    const turns = agg?.turns || 0;
    const lastTurnAgeSec = agg?.lastTurnMs > 0 ? Math.max(0, Math.round((nowMs - agg.lastTurnMs) / 1000)) : 0;

    let advice = null;
    if (contextPct >= 75) {
      advice = {
        code: "compact",
        label: "/compact",
        shortLabel: "该 /compact",
        level: "crit",
        priority: 3,
      };
    } else if (contextUsed > 200_000) {
      advice = {
        code: "long_ctx",
        label: ">200K 高价档",
        shortLabel: ">200K 高价档",
        level: "warn",
        priority: 2,
      };
    } else if (
      (hasPromptTokens && turns >= 2 && cacheRate < 0.5) ||
      (hasPromptTokens && agg?.lastTurnCacheRate != null && agg.lastTurnCacheRate < 0.35 && turns >= 3) ||
      (isRunning && turns >= 2 && lastTurnAgeSec >= 300)
    ) {
      advice = {
        code: "cold_cache",
        label: "缓存已冷",
        shortLabel: "缓存已冷",
        level: "warn",
        priority: 1,
      };
    }

    candidates.push({
      conversationId: c.conversationId,
      title: c.rootTitle || c.title || c.firstUserPrompt || c.conversationId.slice(0, 8),
      workspace: c.workspace || "default-workspace",
      isRunning,
      status: isRunning ? "running" : (c.killed || c.lastStep?.isErrorStatus ? "error" : "idle"),
      model: mInfo.id,
      modelDisplay: mInfo.displayName,
      shortModel: shortenModelName(mInfo.displayName),
      poolId,
      contextUsed,
      contextLimit,
      contextPct,
      totalTokens: agg?.totalTokens || 0,
      turns,
      hasPromptTokens,
      cacheRate,
      costUsd: Number((agg?.costUsd || 0).toFixed(4)),
      lastActiveMs: tMs,
      lastActiveRel: formatRelativeTime(tMs, nowMs),
      advice,
    });
  }

  candidates.sort((a, b) => {
    const pa = a.advice?.priority || 0;
    const pb = b.advice?.priority || 0;
    if (pa !== pb) return pb - pa;
    if (a.isRunning !== b.isRunning) return Number(b.isRunning) - Number(a.isRunning);
    return b.lastActiveMs - a.lastActiveMs;
  });

  // Prioritize running sessions + any recent session needing attention (max 8)
  const runningOnly = candidates.filter((c) => c.isRunning || (c.advice && c.advice.priority > 0));
  const sessions = runningOnly.length >= 2 ? runningOnly.slice(0, 8) : candidates.slice(0, 6);

  return {
    runningSessions: sessions,
    runningCount: candidates.filter((c) => c.isRunning).length,
    poolActiveCounts,
  };
}

function resolveStableActivePoolId(poolActiveCounts, fallbackPoolId = "gemini") {
  const g = Number(poolActiveCounts?.gemini || 0);
  const c = Number(poolActiveCounts?.claudeGpt || 0);
  if (g > 0 || c > 0) {
    return c > g ? "claudeGpt" : "gemini";
  }
  return fallbackPoolId === "claudeGpt" ? "claudeGpt" : "gemini";
}

function computePerfSummaryFromTurns(turns) {
  const ttfts = [];
  const tpss = [];
  let sumTtft = 0;
  for (const t of Array.isArray(turns) ? turns : []) {
    const ttft = Number(t?.ttftSec || 0);
    if (Number.isFinite(ttft) && ttft > 0 && ttft < 600) {
      ttfts.push(ttft);
      sumTtft += ttft;
    }
    const tps = computeValidDecodeTps(t);
    if (tps !== null && Number.isFinite(tps) && tps > 0) {
      tpss.push(tps);
    }
  }
  ttfts.sort((a, b) => a - b);
  tpss.sort((a, b) => a - b);
  const quantile = (arr, q) => {
    if (!arr.length) return 0;
    const idx = Math.min(arr.length - 1, Math.max(0, Math.floor((arr.length - 1) * q)));
    return arr[idx];
  };
  const avgDecodeTps = computeCleanAggregateDecodeTps(turns) || (tpss.length ? tpss.reduce((a, b) => a + b, 0) / tpss.length : 0);
  return {
    avgTtftSec: ttfts.length ? Number((sumTtft / ttfts.length).toFixed(2)) : 0,
    p50TtftSec: ttfts.length ? Number(quantile(ttfts, 0.5).toFixed(2)) : 0,
    p95TtftSec: ttfts.length ? Number(quantile(ttfts, 0.95).toFixed(2)) : 0,
    avgDecodeTps: Number((avgDecodeTps || 0).toFixed(1)),
    p50DecodeTps: tpss.length ? Number(quantile(tpss, 0.5).toFixed(1)) : 0,
    ttftSamples: ttfts.length,
    tpsSamples: tpss.length,
  };
}

function getSnapshotDbMetrics(convId, snapshot, antigravityDir = null) {
  if (!convId) return null;
  if (snapshot?._dbMetricsById instanceof Map) {
    if (snapshot._dbMetricsById.has(convId)) {
      return snapshot._dbMetricsById.get(convId);
    }
    if (snapshot._hasCompleteDbMetricsIndex) {
      return null;
    }
  }
  const resolvedDir = antigravityDir || snapshot?.antigravityDir || DEFAULT_ANTIGRAVITY_DIR;
  return readConversationDbMetrics(convId, { antigravityDir: resolvedDir });
}

function getSnapshotSortedTurns(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.allTurns)) return [];
  if (Array.isArray(snapshot._sortedTurns)) return snapshot._sortedTurns;
  const sorted = [...snapshot.allTurns].sort(
    (a, b) => a.createdAtMs - b.createdAtMs || a.stepIndex - b.stepIndex
  );
  snapshot._sortedTurns = sorted;
  return sorted;
}

/**
 * Load all local conversations, resolve main/subagent relationships, and collect turns.
 */
export function loadTelemetrySnapshot(options = {}) {
  const antigravityDir = options.antigravityDir || DEFAULT_ANTIGRAVITY_DIR;
  const dbPath = options.dbPath || path.join(antigravityDir, "conversation_summaries.db");
  const brainDir = options.brainDir || path.join(antigravityDir, "brain");
  const configDir = options.configDir || DEFAULT_CONFIG_DIR;
  ensureMigratedConfigDir(configDir);
  if (options.useDiskCache !== false) {
    hydrateDiskParseCacheOnce(configDir, antigravityDir);
  }
  const useHistoryArchive =
    options.useHistoryArchive !== false &&
    process.env.GEMIPULSE_DISABLE_HISTORY_ARCHIVE !== "1";
  const shouldAutoPersistHistory =
    useHistoryArchive &&
    (options.persistHistory === true ||
      (options.persistHistory !== false && !isTempConfigDir(configDir)));
  if (shouldAutoPersistHistory) {
    seedHistoryFromParseCache(configDir, antigravityDir);
  }
  const timeZone = options.timeZone || getDefaultTimeZone();
  const pricingTable = options.pricingTable || loadDisplayPricingTable(configDir);

  const summariesData = readConversationSummaries(dbPath);
  const { summaryById, parentMap } = summariesData;
  const dbEntriesMap = loadAllConvDbEntries(antigravityDir);
  const transcriptMap = new Map();
  const convMap = new Map();

  let entries = [];
  if (fs.existsSync(brainDir)) {
    try {
      entries = fs.readdirSync(brainDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const convId = entry.name;
    const logPath = path.join(brainDir, convId, ".system_generated", "logs", "transcript.jsonl");
    const parsed = parseTranscriptFile(logPath, timeZone);
    if (!parsed) continue;
    transcriptMap.set(convId, parsed);
  }

  const liveConvIds = new Set([...dbEntriesMap.keys(), ...transcriptMap.keys()]);
  const liveMissingDbIds = new Set();
  for (const convId of transcriptMap.keys()) {
    if (!dbEntriesMap.has(convId)) liveMissingDbIds.add(convId);
  }
  const historyState = useHistoryArchive
    ? loadArchivedConversationsForSnapshot(configDir, antigravityDir, liveConvIds, liveMissingDbIds)
    : null;
  let archivedOnlyCount = 0;
  if (historyState?.archivedMap) {
    for (const cid of historyState.archivedMap.keys()) {
      if (!liveConvIds.has(cid)) archivedOnlyCount += 1;
    }
  }
  const historyRev = historyState?.rev || 0;

  const convDbRev = getConvDbRevision();
  const memoKey = `${antigravityDir}|${dbPath}|${brainDir}|${configDir}|${timeZone}`;
  const memoEntry = snapshotMemoCache.get(memoKey);
  if (
    options.persistHistory !== true &&
    memoEntry &&
    memoEntry.summariesData === summariesData &&
    memoEntry.summariesRev === summariesCacheRevision &&
    memoEntry.convDbRev === convDbRev &&
    memoEntry.dbCount === dbEntriesMap.size &&
    memoEntry.transcriptRev === transcriptCacheRevision &&
    memoEntry.transcriptCount === transcriptMap.size &&
    memoEntry.pricingTable === pricingTable &&
    memoEntry.useHistoryArchive === useHistoryArchive &&
    memoEntry.historyRev === historyRev &&
    memoEntry.archivedCount === archivedOnlyCount
  ) {
    return memoEntry.snapshot;
  }

  const dbMetricsById = new Map();
  for (const [convId, dbEntry] of dbEntriesMap.entries()) {
    dbMetricsById.set(convId, dbEntry?.metrics || null);
  }

  let effectiveSummaryById = summaryById;
  let summaryCloned = false;
  const setEffectiveSummary = (id, sumObj) => {
    if (!sumObj) return;
    if (!summaryCloned) {
      effectiveSummaryById = new Map(summaryById);
      summaryCloned = true;
    }
    effectiveSummaryById.set(id, sumObj);
  };
  let effectiveParentMap = parentMap;
  let parentCloned = false;
  const setEffectiveParent = (id, pid) => {
    if (!pid) return;
    if (!parentCloned) {
      effectiveParentMap = new Map(parentMap);
      parentCloned = true;
    }
    effectiveParentMap.set(id, pid);
  };

  const dirtyHistoryRecords = [];
  for (const convId of liveConvIds) {
    const parsed = transcriptMap.get(convId) || null;
    const rawDbEntry = dbEntriesMap.get(convId) || null;
    const archivedRec = historyState?.archivedMap?.get(convId) || null;
    let dbEntry = rawDbEntry;
    if (
      (!dbEntry || !Array.isArray(dbEntry.calls) || dbEntry.calls.length === 0) &&
      archivedRec?.dbEntry?.calls?.length > 0
    ) {
      dbEntry = archivedRec.dbEntry;
      if (dbEntry.metrics) dbMetricsById.set(convId, dbEntry.metrics);
    }
    const dbCalls = dbEntry?.calls || null;
    if (!parsed && (!dbCalls || dbCalls.length === 0)) continue;

    const liveSummary = summaryById.get(convId) || null;
    const liveParentEdge = parentMap.get(convId) || "";
    if (archivedRec?.summary) {
      if (!liveSummary) {
        setEffectiveSummary(convId, archivedRec.summary);
      }
      if (archivedRec.summary.parentConversationId && !liveParentEdge) {
        setEffectiveParent(convId, archivedRec.summary.parentConversationId);
      }
    }

    if (shouldAutoPersistHistory) {
      const incomingSig = computeConversationSourceSig(
        rawDbEntry,
        parsed,
        liveSummary,
        liveParentEdge
      );
      const archivedMeta = historyState?.metaById?.get(convId);
      const isPartialDeletionShrink = Boolean(
        archivedMeta &&
          ((archivedMeta.hasDb === 1 && !rawDbEntry) ||
            (archivedMeta.hasTranscript === 1 && !parsed))
      );
      if (!archivedMeta || (archivedMeta.sourceSig !== incomingSig && !isPartialDeletionShrink)) {
        dirtyHistoryRecords.push({
          conversationId: convId,
          dbEntry: rawDbEntry,
          transcript: parsed,
          summary: liveSummary,
          parentIdFromMap: liveParentEdge,
          sourceSig: incomingSig,
        });
      }
    }

    convMap.set(convId, {
      conversationId: convId,
      isArchived: false,
      firstStepIsSystemMessage: parsed?.firstStepIsSystemMessage || false,
      firstUserPrompt: parsed?.firstUserPrompt || "",
      lastUserPrompt: parsed?.lastUserPrompt || "",
      senderHint: parsed?.senderHint || "",
      lastStepMs: parsed?.lastStepMs || 0,
      lastStepEndMs: parsed?.lastStepEndMs || parsed?.lastStepMs || 0,
      transcriptMtimeMs: parsed?.mtimeMs || 0,
      lastUserInputMs: parsed?.lastUserInputMs || 0,
      lastAskQuestionMs: parsed?.lastAskQuestionMs || 0,
      lastRequestFeedbackMs: parsed?.lastRequestFeedbackMs || 0,
      lastStep: parsed?.lastStep || null,
      lastTokPerSec: parsed?.lastTokPerSec || 0,
      turns: parsed?.turns || EMPTY_TURNS,
      dbCalls,
      dbBirthtimeMs: dbEntry ? dbEntry.birthtimeMs : Number.MAX_SAFE_INTEGER,
      dbMtimeMs: dbEntry ? dbEntry.mtimeMs : Number.MAX_SAFE_INTEGER,
    });
  }

  if (historyState?.archivedMap) {
    for (const [convId, archivedRec] of historyState.archivedMap.entries()) {
      if (convMap.has(convId)) continue;
      const dbEntry = archivedRec?.dbEntry || null;
      const tr = archivedRec?.transcript || null;
      const dbCalls = Array.isArray(dbEntry?.calls) && dbEntry.calls.length > 0 ? dbEntry.calls : null;
      const trTurns = Array.isArray(tr?.turns) ? tr.turns : EMPTY_TURNS;
      if (!dbCalls && trTurns.length === 0) continue;

      if (archivedRec.summary) {
        if (!effectiveSummaryById.has(convId)) {
          setEffectiveSummary(convId, archivedRec.summary);
        }
        if (archivedRec.summary.parentConversationId && !effectiveParentMap.has(convId)) {
          setEffectiveParent(convId, archivedRec.summary.parentConversationId);
        }
      }
      if (dbEntry?.metrics) {
        dbMetricsById.set(convId, dbEntry.metrics);
      }

      convMap.set(convId, {
        conversationId: convId,
        isArchived: true,
        firstStepIsSystemMessage: Boolean(tr?.firstStepIsSystemMessage),
        firstUserPrompt: tr?.firstUserPrompt || "",
        lastUserPrompt: tr?.lastUserPrompt || "",
        senderHint: tr?.senderHint || "",
        lastStepMs: tr?.lastStepMs || 0,
        lastStepEndMs: tr?.lastStepEndMs || tr?.lastStepMs || 0,
        transcriptMtimeMs: tr?.mtimeMs || 0,
        lastUserInputMs: tr?.lastUserInputMs || 0,
        lastAskQuestionMs: 0,
        lastRequestFeedbackMs: 0,
        lastStep: null,
        lastTokPerSec: tr?.lastTokPerSec || 0,
        turns: trTurns,
        dbCalls,
        dbBirthtimeMs: dbEntry ? dbEntry.birthtimeMs : Number.MAX_SAFE_INTEGER,
        dbMtimeMs: dbEntry ? dbEntry.mtimeMs : Number.MAX_SAFE_INTEGER,
      });
    }
  }

  let storedTotal = historyState?.storedTotal || 0;
  if (shouldAutoPersistHistory && dirtyHistoryRecords.length > 0) {
    if (options.persistHistory === true) {
      const upsertRes = upsertTelemetryHistoryBatch(
        configDir,
        antigravityDir,
        dirtyHistoryRecords
      );
      if (upsertRes.storedTotal > 0) storedTotal = upsertRes.storedTotal;
    } else {
      scheduleTelemetryHistoryFlush(configDir, antigravityDir, dirtyHistoryRecords);
    }
  }

  const orderedConvIds = [...convMap.keys()].sort((aId, bId) => {
    const a = convMap.get(aId);
    const b = convMap.get(bId);
    if (a.dbBirthtimeMs !== b.dbBirthtimeMs) return a.dbBirthtimeMs - b.dbBirthtimeMs;
    if (a.dbMtimeMs !== b.dbMtimeMs) return a.dbMtimeMs - b.dbMtimeMs;
    return aId.localeCompare(bId);
  });

  const seenBlobHashes = new Set();
  const seenCrossConvFingerprints = new Set();
  const allTurns = [];
  const conversations = new Map();
  let archivedConversationsCount = 0;

  for (const convId of orderedConvIds) {
    const parsed = convMap.get(convId);
    const isArchived = Boolean(parsed.isArchived);
    const summary = effectiveSummaryById.get(convId);
    const directParentId =
      summary?.parentConversationId || effectiveParentMap.get(convId) || "";
    const nestingDepth = summary?.nestingDepth ?? 0;
    const isSubagent =
      nestingDepth > 0 ||
      Boolean(directParentId) ||
      Boolean(parsed.firstStepIsSystemMessage);

    const rootConversationId = resolveRootConversation(
      convId,
      convMap,
      effectiveSummaryById,
      effectiveParentMap
    );
    const rootSummary = effectiveSummaryById.get(rootConversationId);
    const rootConv = convMap.get(rootConversationId);

    const rootTitle =
      rootSummary?.title ||
      summary?.title ||
      rootConv?.firstUserPrompt ||
      parsed.firstUserPrompt ||
      (summary?.agentName ? `Subagent (${summary.agentName})` : "") ||
      rootConversationId.slice(0, 8);

    const workspace =
      rootSummary?.workspace ||
      summary?.workspace ||
      "default-workspace";

    const clientSourceRaw = String(summary?.source || rootSummary?.source || "").trim();
    const clientSource = normalizeClientSource(clientSourceRaw);

    const promptText = parsed.lastUserPrompt || parsed.firstUserPrompt || "";
    const agentName = summary?.agentName || "";
    const firstUserPrompt = parsed.firstUserPrompt || "";
    const decoratedMetaKey = `${rootConversationId}\0${rootTitle}\0${workspace}\0${clientSource}\0${clientSourceRaw}\0${isSubagent ? 1 : 0}\0${isArchived ? 1 : 0}\0${agentName}\0${directParentId}\0${firstUserPrompt}`;

    const buildDecoratedTurns = (turnsList) => {
      const out = new Array(turnsList.length);
      for (let ti = 0; ti < turnsList.length; ti++) {
        out[ti] = {
          ...turnsList[ti],
          conversationId: convId,
          rootConversationId,
          conversationTitle: rootTitle,
          workspace,
          clientSource,
          clientSourceRaw,
          isSubagent,
          isArchived,
          agentName,
          parentConversationId: directParentId,
          firstUserPrompt,
        };
      }
      return out;
    };

    const cachedFused = convFusedTurnsCache.get(convId);
    let fusedTurns;
    let decoratedTurns = null;
    let maxTurnMs = 0;
    const computeMaxTurnMs = (turnsList) => {
      let m = 0;
      for (let ti = 0; ti < turnsList.length; ti++) {
        const ts = turnsList[ti]?.createdAtMs || 0;
        if (ts > m) m = ts;
      }
      return m;
    };
    if (parsed.dbCalls && parsed.dbCalls.length > 0) {
      const dbCalls = parsed.dbCalls;
      const tTurns = parsed.turns || EMPTY_TURNS;
      let canReuseCached = false;
      if (
        cachedFused &&
        cachedFused.mode === "db" &&
        cachedFused.dbCalls === dbCalls &&
        cachedFused.tTurns === tTurns &&
        cachedFused.pricingTable === pricingTable &&
        cachedFused.timeZone === timeZone &&
        cachedFused.promptText === promptText
      ) {
        let hasBlobCollision = false;
        const cachedHashes = cachedFused.blobHashes;
        for (let hi = 0; hi < cachedHashes.length; hi++) {
          if (seenBlobHashes.has(cachedHashes[hi])) {
            hasBlobCollision = true;
            break;
          }
        }
        canReuseCached = !hasBlobCollision;
      }

      if (canReuseCached) {
        fusedTurns = cachedFused.fusedTurns;
        maxTurnMs = cachedFused.maxTurnMs || 0;
        const cachedHashes = cachedFused.blobHashes;
        for (let hi = 0; hi < cachedHashes.length; hi++) {
          seenBlobHashes.add(cachedHashes[hi]);
        }
        const cachedFps = cachedFused.fingerprints;
        for (let fi = 0; fi < cachedFps.length; fi++) {
          seenCrossConvFingerprints.add(cachedFps[fi]);
        }
        if (cachedFused.decoratedMetaKey === decoratedMetaKey) {
          decoratedTurns = cachedFused.decoratedTurns;
        } else {
          decoratedTurns = buildDecoratedTurns(fusedTurns);
          cachedFused.decoratedMetaKey = decoratedMetaKey;
          cachedFused.decoratedTurns = decoratedTurns;
        }
      } else {
        const N = dbCalls.length;
        const K = tTurns.length;
        // Align transcript PLANNER_RESPONSE turns only against non-checkpoint DB calls
        // so /compact CHECKPOINT calls do not shift tool/skill/command metadata alignment.
        let plannerTotal = 0;
        for (let i = 0; i < N; i++) {
          if (!dbCalls[i]?.isCheckpoint) plannerTotal += 1;
        }
        const alignedCount = Math.min(plannerTotal, K);
        const dbPlannerStartIdx = plannerTotal - alignedCount;
        const tStartIdx = K - alignedCount;

        const convSeenHashes = new Set();
        const convSeenFingerprints = new Set();
        // Only activate secondary fingerprint dedup when this conversation is a confirmed Fork
        // (already shares >=1 byte-identical gen_metadata blobHash with an earlier conversation).
        const isConfirmedForkConv = dbCalls.some((c) => c.blobHash && seenBlobHashes.has(c.blobHash));
        fusedTurns = [];
        let plannerOrdinal = 0;
        for (let i = 0; i < N; i++) {
          const c = dbCalls[i];
          const isCheckpoint = Boolean(c?.isCheckpoint);
          const curPlannerIdx = isCheckpoint ? -1 : plannerOrdinal++;
          const cacheCreationTokens = Math.max(0, Number(c.cacheCreationTokens) || 0);
          const callFp =
            c.timestampSource !== "fallback" &&
            c.createdAtMs > 0 &&
            ((Number(c.inputTokens) || 0) > 0 || cacheCreationTokens > 0 || (Number(c.outputTokens) || 0) > 0)
              ? `${c.createdAtMs}|${c.model || ""}|${c.inputTokens || 0}|${cacheCreationTokens}|${c.cacheReadTokens || 0}|${c.outputTokens || 0}`
              : "";
          // Skip byte-identical gen_metadata rows (or exact-fingerprint rows inside a confirmed Fork)
          // cloned from an earlier conversation on Fork /btw.
          if (
            (c.blobHash && seenBlobHashes.has(c.blobHash)) ||
            (isConfirmedForkConv && callFp && seenCrossConvFingerprints.has(callFp))
          ) {
            continue;
          }
          if (c.blobHash) {
            convSeenHashes.add(c.blobHash);
          }
          if (callFp) {
            convSeenFingerprints.add(callFp);
          }

          const tTurn =
            !isCheckpoint && curPlannerIdx >= dbPlannerStartIdx
              ? tTurns[tStartIdx + (curPlannerIdx - dbPlannerStartIdx)]
              : null;
          const createdAtMs =
            c.timestampSource === "fallback" && tTurn && tTurn.createdAtMs > 0
              ? tTurn.createdAtMs
              : c.createdAtMs;
          const model =
            c.model && c.model !== "unknown"
              ? c.model
              : tTurn?.model && tTurn.model !== "unknown"
                ? tTurn.model
                : inferModelIdFromDisplayName(c.modelDisplayName) || "unknown";
          const effortTier = extractEffortTier(c.modelDisplayName, tTurn?.model, model);
          const denom = c.inputTokens + cacheCreationTokens + c.cacheReadTokens;
          const cost = estimateCallCostBundle(
            {
              model,
              inputTokens: c.inputTokens,
              cacheCreationTokens,
              outputTokens: c.outputTokens,
              cacheReadTokens: c.cacheReadTokens,
            },
            pricingTable
          );

          fusedTurns.push({
            stepIndex: tTurn ? tTurn.stepIndex : c.idx,
            createdAtMs,
            localDate: createdAtMs > 0 ? formatLocalDate(createdAtMs, timeZone) : "1970-01-01",
            timeStr: createdAtMs > 0 ? formatDisplayTime(createdAtMs, timeZone) : "01-01 00:00:00",
            _tz: timeZone,
            model,
            effortTier,
            inputTokens: c.inputTokens,
            cacheCreationTokens,
            cacheReadTokens: c.cacheReadTokens,
            outputTokens: c.outputTokens,
            thinkingTokens: c.thinkingTokens,
            textOutputTokens: c.textOutputTokens,
            hasThinkingSplit: Boolean(c.hasThinkingSplit),
            totalTokens: c.totalTokens,
            cacheRate: denom > 0 ? c.cacheReadTokens / denom : 0,
            tools: tTurn ? [...tTurn.tools] : [],
            skills: tTurn ? [...tTurn.skills] : [],
            commands: tTurn ? [...tTurn.commands] : [],
            userPrompt: tTurn ? promptText : "",
            hasContent: tTurn ? tTurn.hasContent : c.textOutputTokens > 0,
            status: tTurn ? tTurn.status : "DONE",
            costUsd: cost.costUsd,
            costWithoutCacheUsd: cost.costWithoutCacheUsd,
            cacheSavedUsd: cost.cacheSavedUsd || 0,
            priced: cost.priced,
            ttftSec: c.ttftSec || 0,
            streamingSec: c.streamingSec || 0,
            toolRuns: c.toolRuns || 0,
            toolIntervalsMs: Array.isArray(c.toolIntervalsMs) ? c.toolIntervalsMs : [],
            turnDurationSec: tTurn?.turnDurationSec || 0,
            contextUsed: Number(c.contextUsed) > 0 ? Number(c.contextUsed) : 0,
            contextLimit: Number(c.contextLimit) > 0 ? Number(c.contextLimit) : null,
            isCheckpoint,
            source: "sqlite",
          });
        }

        for (const h of convSeenHashes) {
          seenBlobHashes.add(h);
        }
        for (const fp of convSeenFingerprints) {
          seenCrossConvFingerprints.add(fp);
        }

        if (tStartIdx > 0 && fusedTurns.length > 0) {
          const targetTurn = fusedTurns[0];
          for (let u = 0; u < tStartIdx; u++) {
            const extra = tTurns[u];
            if (extra.tools?.length) targetTurn.tools.push(...extra.tools);
            if (extra.skills?.length) targetTurn.skills.push(...extra.skills);
            if (extra.commands?.length) targetTurn.commands.push(...extra.commands);
          }
        }

        decoratedTurns = buildDecoratedTurns(fusedTurns);
        maxTurnMs = computeMaxTurnMs(fusedTurns);
        if (!isConfirmedForkConv) {
          if (convFusedTurnsCache.size >= MAX_CONV_FUSED_CACHE_SIZE && !convFusedTurnsCache.has(convId)) {
            const oldestKey = convFusedTurnsCache.keys().next().value;
            if (oldestKey !== undefined) convFusedTurnsCache.delete(oldestKey);
          }
          convFusedTurnsCache.set(convId, {
            mode: "db",
            dbCalls,
            tTurns,
            pricingTable,
            timeZone,
            promptText,
            fusedTurns,
            maxTurnMs,
            blobHashes: [...convSeenHashes],
            fingerprints: [...convSeenFingerprints],
            decoratedMetaKey,
            decoratedTurns,
          });
        }
      }
    } else {
      const tTurns = parsed.turns || EMPTY_TURNS;
      if (
        cachedFused &&
        cachedFused.mode === "transcript" &&
        cachedFused.tTurns === tTurns &&
        cachedFused.pricingTable === pricingTable &&
        cachedFused.promptText === promptText
      ) {
        fusedTurns = cachedFused.fusedTurns;
        maxTurnMs = cachedFused.maxTurnMs || 0;
        if (cachedFused.decoratedMetaKey === decoratedMetaKey) {
          decoratedTurns = cachedFused.decoratedTurns;
        } else {
          decoratedTurns = buildDecoratedTurns(fusedTurns);
          cachedFused.decoratedMetaKey = decoratedMetaKey;
          cachedFused.decoratedTurns = decoratedTurns;
        }
      } else {
        fusedTurns = tTurns.map((turn) => {
          const cost = estimateCallCostBundle(turn, pricingTable);
          return {
            ...turn,
            effortTier: extractEffortTier(null, turn.model, turn.model),
            hasThinkingSplit: false,
            userPrompt: promptText,
            costUsd: cost.costUsd,
            costWithoutCacheUsd: cost.costWithoutCacheUsd,
            cacheSavedUsd: cost.cacheSavedUsd || 0,
            priced: cost.priced,
          };
        });
        decoratedTurns = buildDecoratedTurns(fusedTurns);
        maxTurnMs = computeMaxTurnMs(fusedTurns);
        if (convFusedTurnsCache.size >= MAX_CONV_FUSED_CACHE_SIZE && !convFusedTurnsCache.has(convId)) {
          const oldestKey = convFusedTurnsCache.keys().next().value;
          if (oldestKey !== undefined) convFusedTurnsCache.delete(oldestKey);
        }
        convFusedTurnsCache.set(convId, {
          mode: "transcript",
          tTurns,
          pricingTable,
          promptText,
          fusedTurns,
          maxTurnMs,
          decoratedMetaKey,
          decoratedTurns,
        });
      }
    }

    const lastDbCallMs =
      parsed.dbCalls && parsed.dbCalls.length > 0 && fusedTurns.length > 0
        ? fusedTurns[fusedTurns.length - 1].createdAtMs
        : 0;

    const convRecord = {
      conversationId: convId,
      rootConversationId,
      rootTitle,
      workspace,
      clientSource,
      clientSourceRaw,
      title: summary?.title || rootTitle,
      lastMessage: parsed.lastUserPrompt || summary?.preview || parsed.firstUserPrompt || "",
      stepCount: summary?.stepCount || fusedTurns.length,
      isSubagent,
      isArchived,
      parentConversationId: directParentId,
      firstUserPrompt,
      status: isArchived ? "" : summary?.status || "",
      killed: isArchived ? false : summary?.killed || false,
      agentName,
      lastModifiedMs: Math.max(summary?.lastModifiedMs || 0, parsed.lastStepMs || 0, lastDbCallMs),
      lastStepMs: parsed.lastStepMs || lastDbCallMs || summary?.lastModifiedMs || 0,
      lastStepEndMs: parsed.lastStepEndMs || parsed.lastStepMs || lastDbCallMs || summary?.lastModifiedMs || 0,
      transcriptMtimeMs: parsed.transcriptMtimeMs || 0,
      lastUserInputMs: parsed.lastUserInputMs || 0,
      lastAskQuestionMs: isArchived ? 0 : parsed.lastAskQuestionMs || 0,
      lastRequestFeedbackMs: isArchived ? 0 : parsed.lastRequestFeedbackMs || 0,
      lastStep: isArchived ? null : parsed.lastStep,
      lastTokPerSec: parsed.lastTokPerSec,
      maxTurnMs,
      turns: fusedTurns,
    };
    if (isArchived) archivedConversationsCount += 1;
    conversations.set(convId, convRecord);

    for (let di = 0; di < decoratedTurns.length; di++) {
      allTurns.push(decoratedTurns[di]);
    }
  }

  let latestSwarmGemini5hQuota = null;
  let latestSwarmClaude5hQuota = null;
  for (const [convId, parsed] of transcriptMap.entries()) {
    const q = parsed?.latestSwarmGemini5hQuota;
    if (q && (!latestSwarmGemini5hQuota || q.capturedAtMs > latestSwarmGemini5hQuota.capturedAtMs)) {
      latestSwarmGemini5hQuota = { ...q, convId };
    }
    const qc = parsed?.latestSwarmClaude5hQuota;
    if (qc && (!latestSwarmClaude5hQuota || qc.capturedAtMs > latestSwarmClaude5hQuota.capturedAtMs)) {
      latestSwarmClaude5hQuota = { ...qc, convId };
    }
  }

  const snapshot = {
    antigravityDir,
    configDir,
    timeZone,
    pricingTable,
    conversations,
    allTurns,
    summaryById: effectiveSummaryById,
    latestSwarmGemini5hQuota,
    latestSwarmClaude5hQuota,
    archivedConversationsCount,
    liveConversationsCount: Math.max(0, conversations.size - archivedConversationsCount),
    historyArchiveMeta: historyState
      ? {
          enabled: historyState.enabled,
          dbPath: historyState.dbPath,
          storedTotal,
        }
      : { enabled: false, dbPath: null, storedTotal: 0 },
    _rev: snapshotSeq++,
    _dbMetricsById: dbMetricsById,
    _hasCompleteDbMetricsIndex: true,
    _hasMaxTurnMsIndex: true,
    _memo: new Map(),
  };

  if (snapshotMemoCache.size >= 8) {
    const oldest = snapshotMemoCache.keys().next().value;
    snapshotMemoCache.delete(oldest);
  }
  snapshotMemoCache.set(memoKey, {
    summariesData,
    summariesRev: summariesCacheRevision,
    convDbRev,
    dbCount: dbEntriesMap.size,
    transcriptRev: transcriptCacheRevision,
    transcriptCount: transcriptMap.size,
    pricingTable,
    useHistoryArchive,
    historyRev,
    archivedCount: archivedOnlyCount,
    snapshot,
  });

  if (options.useDiskCache !== false) {
    scheduleDiskParseCacheFlush(configDir, antigravityDir);
  }

  return snapshot;
}

function reprojectTurnsToTimeZone(allTurns, timeZone) {
  return allTurns.map((t) => {
    if (!Number.isFinite(t.createdAtMs) || t.createdAtMs <= 0 || t._tz === timeZone) {
      return t;
    }
    return {
      ...t,
      localDate: formatLocalDate(t.createdAtMs, timeZone),
      timeStr: formatDisplayTime(t.createdAtMs, timeZone),
      _tz: timeZone,
    };
  });
}

function summarizeTurns(turns) {
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let mainTurns = 0;
  let subagentTurns = 0;
  let toolCallCount = 0;
  let estimatedCostUsd = 0;
  let cacheSavedUsdSum = 0;
  let unpricedTurns = 0;
  const sessionIds = new Set();
  const toolCounts = new Map();

  for (const t of turns) {
    inputTokens += t.inputTokens;
    cacheReadTokens += t.cacheReadTokens;
    outputTokens += t.outputTokens;
    estimatedCostUsd += t.costUsd || 0;
    cacheSavedUsdSum += t.cacheSavedUsd || 0;
    if (t.priced === false) unpricedTurns++;
    if (t.isSubagent) subagentTurns++;
    else mainTurns++;
    sessionIds.add(t.rootConversationId);
    for (const toolName of t.tools) {
      toolCallCount++;
      toolCounts.set(toolName, (toolCounts.get(toolName) || 0) + 1);
    }
  }

  const totalTokens = inputTokens + cacheReadTokens + outputTokens;
  const totalTurns = turns.length;
  const cacheDenom = inputTokens + cacheReadTokens;
  const cacheHitRate = cacheDenom > 0 ? cacheReadTokens / cacheDenom : 0;
  const avgPerTurn = totalTurns > 0 ? totalTokens / totalTurns : 0;
  const cacheSavedUsd = Number(cacheSavedUsdSum.toFixed(4));

  const topTools = [...toolCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 12);

  return {
    kpi: {
      totalTokens,
      avgPerTurn,
      cacheHitRate,
      cacheReadTokens,
      cacheSavedUsd,
      inputTokens,
      outputTokens,
      mainTurns,
      subagentTurns,
      totalTurns,
      sessionCount: sessionIds.size,
      toolCallCount,
      estimatedCostUsd,
      unpricedTurns,
      costDisclaimer: PRICING_DISCLAIMER,
    },
    topTools,
  };
}

function buildAgentSplit(turns) {
  let mainTurns = 0;
  let subagentTurns = 0;
  let mainTokens = 0;
  let subagentTokens = 0;
  let mainCostUsd = 0;
  let subagentCostUsd = 0;
  let mainInputTokens = 0;
  let mainCacheReadTokens = 0;
  let mainCacheSavedUsd = 0;
  let subagentInputTokens = 0;
  let subagentCacheReadTokens = 0;
  let subagentCacheSavedUsd = 0;

  for (const t of turns) {
    if (t.isSubagent) {
      subagentTurns += 1;
      subagentTokens += t.totalTokens || 0;
      subagentCostUsd += t.costUsd || 0;
      subagentInputTokens += t.inputTokens || 0;
      subagentCacheReadTokens += t.cacheReadTokens || 0;
      subagentCacheSavedUsd += t.cacheSavedUsd || 0;
    } else {
      mainTurns += 1;
      mainTokens += t.totalTokens || 0;
      mainCostUsd += t.costUsd || 0;
      mainInputTokens += t.inputTokens || 0;
      mainCacheReadTokens += t.cacheReadTokens || 0;
      mainCacheSavedUsd += t.cacheSavedUsd || 0;
    }
  }

  const mainPromptTokens = mainInputTokens + mainCacheReadTokens;
  const subagentPromptTokens = subagentInputTokens + subagentCacheReadTokens;
  const mainCacheHitRate = mainPromptTokens > 0 ? mainCacheReadTokens / mainPromptTokens : 0;
  const subagentCacheHitRate =
    subagentPromptTokens > 0 ? subagentCacheReadTokens / subagentPromptTokens : 0;

  return {
    mainTurns,
    subagentTurns,
    mainTokens,
    subagentTokens,
    mainCostUsd: Number(mainCostUsd.toFixed(4)),
    subagentCostUsd: Number(subagentCostUsd.toFixed(4)),
    mainInputTokens,
    mainCacheReadTokens,
    mainCacheSavedUsd: Number(mainCacheSavedUsd.toFixed(4)),
    mainHasPromptTokens: mainPromptTokens > 0,
    mainCacheHitRate,
    mainCacheHitPct: Number((mainCacheHitRate * 100).toFixed(1)),
    subagentInputTokens,
    subagentCacheReadTokens,
    subagentCacheSavedUsd: Number(subagentCacheSavedUsd.toFixed(4)),
    subagentHasPromptTokens: subagentPromptTokens > 0,
    subagentCacheHitRate,
    subagentCacheHitPct: Number((subagentCacheHitRate * 100).toFixed(1)),
  };
}

function resolveEffectivePoolsWithPassiveSync(pools, snapshot, configDir, nowMs, options = {}) {
  const list = Array.isArray(pools) ? pools : [];
  const passiveAnchor = snapshot?.latestSwarmGemini5hQuota || null;
  const passiveClaudeAnchor = snapshot?.latestSwarmClaude5hQuota || null;
  const appStoragePath = options?.appStoragePath ?? snapshot?.appStoragePath;
  const accountKey = options?.accountKey;
  const detectAccount = options?.detectAccount;
  const passiveOpts = {
    nowMs,
    ...(appStoragePath !== undefined ? { appStoragePath } : {}),
    ...(accountKey !== undefined ? { accountKey } : {}),
    ...(detectAccount !== undefined ? { detectAccount } : {}),
    ...(options?.mgyCalibrationPath !== undefined ? { mgyCalibrationPath: options.mgyCalibrationPath } : {}),
    ...(options?.mgySync !== undefined ? { mgySync: options.mgySync } : {}),
  };
  let updated = false;
  if (configDir && Array.isArray(snapshot?.allTurns)) {
    if (tryApplyMgyPassiveCalibration(configDir, snapshot.allTurns, passiveOpts)) {
      updated = true;
    }
    if (passiveAnchor && tryApplyPassiveGemini5hAnchor(configDir, passiveAnchor, snapshot.allTurns, passiveOpts)) {
      updated = true;
    }
    if (passiveClaudeAnchor && tryApplyPassiveClaude5hAnchor(configDir, passiveClaudeAnchor, snapshot.allTurns, passiveOpts)) {
      updated = true;
    }
  }
  if (updated) {
    return computeQuotaPools(snapshot.allTurns, {
      configDir,
      nowMs,
      passiveSync: false,
      ...(appStoragePath !== undefined ? { appStoragePath } : {}),
      ...(accountKey !== undefined ? { accountKey } : {}),
      ...(detectAccount !== undefined ? { detectAccount } : {}),
    });
  }
  return list;
}

/**
 * Pick the tightest quota pool (lowest remaining percentage across 5h and 7d windows).
 */
export function resolveTightestQuotaPool(pools = []) {
  let best = null;
  for (const p of Array.isArray(pools) ? pools : []) {
    if (!p?.id) continue;
    const isCalOrSnap = p.sourceMode === "calibrated" || p.sourceMode === "snapshot";
    const r5 = isCalOrSnap
      ? (p.fiveHour?.remainingPct ?? p.fiveHour?.estimatedRemainingPct)
      : (p.fiveHour?.estimatedRemainingPct ?? p.fiveHour?.remainingPct);
    const r7 = isCalOrSnap
      ? (p.weekly?.remainingPct ?? p.weekly?.estimatedRemainingPct)
      : (p.weekly?.estimatedRemainingPct ?? p.weekly?.remainingPct);
    const candidates = [];
    if (r5 !== null && r5 !== undefined && Number.isFinite(Number(r5))) {
      candidates.push({ window: "5h", remainingPct: Number(r5) });
    }
    if (r7 !== null && r7 !== undefined && Number.isFinite(Number(r7))) {
      candidates.push({ window: "7d", remainingPct: Number(r7) });
    }
    if (candidates.length === 0) continue;
    candidates.sort((a, b) => a.remainingPct - b.remainingPct);
    const tightest = candidates[0];
    if (!best || tightest.remainingPct < best.remainingPct) {
      best = {
        pool: p,
        poolId: p.id,
        window: tightest.window,
        remainingPct: tightest.remainingPct,
      };
    }
  }
  return best;
}

function buildQuotaSummaryObject(pools, opts = {}) {
  let list = Array.isArray(pools) ? pools : [];
  const appStoragePath = opts?.appStoragePath;
  const accountKey = opts?.accountKey;
  const detectAccount = opts?.detectAccount;
  const passiveOpts = {
    nowMs: opts?.nowMs,
    ...(appStoragePath !== undefined ? { appStoragePath } : {}),
    ...(accountKey !== undefined ? { accountKey } : {}),
    ...(detectAccount !== undefined ? { detectAccount } : {}),
    ...(opts?.mgyCalibrationPath !== undefined ? { mgyCalibrationPath: opts.mgyCalibrationPath } : {}),
    ...(opts?.mgySync !== undefined ? { mgySync: opts.mgySync } : {}),
  };
  let updated = false;
  if (opts?.configDir && Array.isArray(opts?.allTurns)) {
    if (tryApplyMgyPassiveCalibration(opts.configDir, opts.allTurns, passiveOpts)) {
      updated = true;
    }
    if (opts?.passiveGemini5hAnchor && tryApplyPassiveGemini5hAnchor(opts.configDir, opts.passiveGemini5hAnchor, opts.allTurns, passiveOpts)) {
      updated = true;
    }
    if (opts?.passiveClaude5hAnchor && tryApplyPassiveClaude5hAnchor(opts.configDir, opts.passiveClaude5hAnchor, opts.allTurns, passiveOpts)) {
      updated = true;
    }
  }
  if (updated) {
    list = computeQuotaPools(opts.allTurns, {
      configDir: opts.configDir,
      nowMs: opts.nowMs,
      passiveSync: false,
      ...(appStoragePath !== undefined ? { appStoragePath } : {}),
      ...(accountKey !== undefined ? { accountKey } : {}),
      ...(detectAccount !== undefined ? { detectAccount } : {}),
    });
  }
  const gemini = list.find((p) => p.id === "gemini") || null;
  const claude = list.find((p) => p.id === "claudeGpt") || null;
  const costBasis = list.costBasis || gemini?.costBasis || claude?.costBasis || QUOTA_COST_BASIS;
  const account = list.account || gemini?.account || claude?.account || null;
  const carpool = list.carpool || (gemini?.carpool ? {
    enabled: Boolean(gemini.carpool.enabled),
    seats: gemini.carpool.seats,
    warnThresholdPct: gemini.carpool.warnThresholdPct,
  } : null);
  const driftSync = list.driftSync || gemini?.driftSync || claude?.driftSync || null;
  const tightest = resolveTightestQuotaPool(list);
  const anomalies = Array.isArray(opts?.anomalies) ? opts.anomalies : [];
  const bonusResets = Array.isArray(opts?.bonusResets) ? opts.bonusResets : [];
  return {
    costBasis,
    planTier: gemini?.planTier || claude?.planTier || "ultra",
    account,
    ...(carpool ? { carpool } : {}),
    ...(driftSync ? { driftSync } : {}),
    ...(tightest ? { tightest: { poolId: tightest.poolId, window: tightest.window, remainingPct: tightest.remainingPct } } : {}),
    ...(anomalies.length > 0 ? { anomalies } : {}),
    ...(bonusResets.length > 0 ? { bonusResets } : {}),
    pools: {
      gemini,
      claude,
      claudeGpt: claude,
    },
  };
}

function buildSessionsPage(turns, page, pageSize) {
  const byRoot = new Map();

  for (const t of turns) {
    let agg = byRoot.get(t.rootConversationId);
    if (!agg) {
      agg = {
        conversationId: t.rootConversationId,
        title: t.conversationTitle,
        turns: 0,
        mainTurns: 0,
        subagentTurns: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        toolCount: 0,
        lastActiveMs: 0,
        lastActiveTime: t.timeStr,
      };
      byRoot.set(t.rootConversationId, agg);
    }
    agg.turns += 1;
    if (t.isSubagent) agg.subagentTurns += 1;
    else agg.mainTurns += 1;
    agg.inputTokens += t.inputTokens;
    agg.cacheReadTokens += t.cacheReadTokens;
    agg.outputTokens += t.outputTokens;
    agg.totalTokens += t.totalTokens;
    agg.estimatedCostUsd += t.costUsd || 0;
    agg.toolCount += t.tools.length;
    if (t.createdAtMs >= agg.lastActiveMs) {
      agg.lastActiveMs = t.createdAtMs;
      agg.lastActiveTime = t.timeStr;
    }
  }

  const allSessions = [...byRoot.values()]
    .map((s) => {
      const denom = s.inputTokens + s.cacheReadTokens;
      return {
        conversationId: s.conversationId,
        title: s.title,
        turns: s.turns,
        mainTurns: s.mainTurns,
        subagentTurns: s.subagentTurns,
        totalTokens: s.totalTokens,
        estimatedCostUsd: s.estimatedCostUsd,
        cacheRate: denom > 0 ? s.cacheReadTokens / denom : 0,
        inputTokens: s.inputTokens,
        cacheReadTokens: s.cacheReadTokens,
        outputTokens: s.outputTokens,
        toolCount: s.toolCount,
        lastActiveTime: s.lastActiveTime,
        lastActiveMs: s.lastActiveMs,
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens || b.lastActiveMs - a.lastActiveMs);

  const total = allSessions.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIdx = (safePage - 1) * pageSize;

  return {
    total,
    page: safePage,
    pageSize,
    totalPages,
    items: allSessions.slice(startIdx, startIdx + pageSize),
  };
}

function buildCallsPage(turns, page, pageSize) {
  const sorted = [...turns].sort((a, b) => b.createdAtMs - a.createdAtMs || b.stepIndex - a.stepIndex);
  const total = sorted.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIdx = (safePage - 1) * pageSize;

  return {
    total,
    page: safePage,
    pageSize,
    totalPages,
    items: sorted.slice(startIdx, startIdx + pageSize).map((t) => ({
      time: t.timeStr,
      createdAtMs: t.createdAtMs,
      conversationId: t.conversationId,
      rootConversationId: t.rootConversationId,
      conversationTitle: t.conversationTitle,
      isSubagent: t.isSubagent,
      totalTokens: t.totalTokens,
      costUsd: t.costUsd || 0,
      cacheSavedUsd: Number((t.cacheSavedUsd || 0).toFixed(4)),
      model: t.model,
      cacheRate: t.cacheRate,
      inputTokens: t.inputTokens,
      cacheReadTokens: t.cacheReadTokens,
      outputTokens: t.outputTokens,
      tools: t.tools,
    })),
  };
}

function weekdayMon0(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (dt.getUTCDay() + 6) % 7;
}

function createUsageBucket(fields) {
  return {
    ...fields,
    totalTokens: 0,
    activeTokens: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    mainTokens: 0,
    subagentTokens: 0,
    costUsd: 0,
    cacheSavedUsd: 0,
    turns: 0,
    sessionSet: new Set(),
    modelMap: new Map(),
  };
}

function accumulateTurnIntoBucket(b, t) {
  b.totalTokens += t.totalTokens;
  b.inputTokens += t.inputTokens;
  b.cacheReadTokens += t.cacheReadTokens;
  b.outputTokens += t.outputTokens;
  b.activeTokens += t.inputTokens + t.outputTokens;
  if (t.isSubagent) b.subagentTokens += t.totalTokens;
  else b.mainTokens += t.totalTokens;
  b.costUsd += t.costUsd || 0;
  b.cacheSavedUsd += t.cacheSavedUsd || 0;
  b.turns += 1;
  b.sessionSet.add(t.rootConversationId);

  const mKey = t.model || "unknown";
  let mAgg = b.modelMap.get(mKey);
  if (!mAgg) {
    const info = resolveModelInfo(mKey);
    mAgg = {
      id: info.id,
      displayName: info.displayName,
      totalTokens: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheSavedUsd: 0,
      costUsd: 0,
      turns: 0,
    };
    b.modelMap.set(mKey, mAgg);
  }
  mAgg.totalTokens += t.totalTokens;
  mAgg.inputTokens += t.inputTokens || 0;
  mAgg.cacheReadTokens += t.cacheReadTokens || 0;
  mAgg.cacheSavedUsd += t.cacheSavedUsd || 0;
  mAgg.costUsd += t.costUsd || 0;
  mAgg.turns += 1;
}

function finalizeUsageBucket(b) {
  const denom = b.inputTokens + b.cacheReadTokens;
  const out = {
    date: b.date,
    label: b.label,
    totalTokens: b.totalTokens,
    activeTokens: b.activeTokens,
    inputTokens: b.inputTokens,
    cacheReadTokens: b.cacheReadTokens,
    outputTokens: b.outputTokens,
    mainTokens: b.mainTokens,
    subagentTokens: b.subagentTokens,
    costUsd: b.costUsd,
    cacheSavedUsd: Number(b.cacheSavedUsd.toFixed(4)),
    cacheRate: denom > 0 ? b.cacheReadTokens / denom : 0,
    hasPromptTokens: denom > 0,
    turns: b.turns,
    sessions: b.sessionSet.size,
    byModel: [...b.modelMap.values()]
      .sort((a, z) => z.costUsd - a.costUsd || z.totalTokens - a.totalTokens)
      .slice(0, 4)
      .map((m) => {
        const mDenom = m.inputTokens + m.cacheReadTokens;
        return {
          id: m.id,
          displayName: m.displayName,
          totalTokens: m.totalTokens,
          inputTokens: m.inputTokens,
          cacheReadTokens: m.cacheReadTokens,
          cacheSavedUsd: Number(m.cacheSavedUsd.toFixed(4)),
          cacheRate: mDenom > 0 ? m.cacheReadTokens / mDenom : 0,
          hasPromptTokens: mDenom > 0,
          costUsd: m.costUsd,
          turns: m.turns,
        };
      }),
  };
  if (b.hour !== undefined) {
    out.hour = b.hour;
  }
  return out;
}

function parseTurnHour(turn, timeZone = getDefaultTimeZone()) {
  if (
    typeof turn?.timeStr === "string" &&
    (!turn._tz || !timeZone || turn._tz === timeZone)
  ) {
    const match = turn.timeStr.match(/\b(\d{2}):\d{2}:\d{2}\b/);
    if (match) {
      const hour = Number.parseInt(match[1], 10);
      if (hour >= 0 && hour <= 23) return hour;
    }
  }
  if (Number.isFinite(turn?.createdAtMs) && turn.createdAtMs > 0) {
    return formatHourInTimeZone(turn.createdAtMs, timeZone || getDefaultTimeZone());
  }
  return 0;
}

function buildDaily7d(allTurns, today) {
  const startDay = addCalendarDays(today, -6);
  const buckets = new Map();
  for (let i = 0; i < 7; i++) {
    const date = addCalendarDays(startDay, i);
    buckets.set(date, createUsageBucket({ date, label: date.slice(5) }));
  }
  for (const t of allTurns) {
    const b = buckets.get(t.localDate);
    if (b) accumulateTurnIntoBucket(b, t);
  }
  return [...buckets.values()].map(finalizeUsageBucket);
}

/**
 * Build hourly (single-day) or daily (multi-day, capped at 90 days) usage series for a dateRange.
 */
export function buildUsageChartSeries(allTurns, dateRange, options = {}) {
  const timeZone = options.timeZone || getDefaultTimeZone();
  const rawTurns = Array.isArray(allTurns) ? allTurns : [];
  const turns = options.timeZone ? reprojectTurnsToTimeZone(rawTurns, timeZone) : rawTurns;
  const startRaw = isValidYmd(dateRange?.start)
    ? dateRange.start
    : formatLocalDate(Date.now(), timeZone);
  const endRaw = isValidYmd(dateRange?.end) ? dateRange.end : startRaw;
  const start = startRaw <= endRaw ? startRaw : endRaw;
  const end = startRaw <= endRaw ? endRaw : startRaw;

  if (start === end) {
    const buckets = [];
    for (let h = 0; h < 24; h++) {
      buckets.push(
        createUsageBucket({
          hour: h,
          date: start,
          label: String(h).padStart(2, "0"),
        })
      );
    }
    for (const t of turns) {
      if (t.localDate !== start) continue;
      const h = parseTurnHour(t, timeZone);
      accumulateTurnIntoBucket(buckets[h], t);
    }
    return {
      granularity: "hour",
      series: buckets.map(finalizeUsageBucket),
    };
  }

  const minStart = addCalendarDays(end, -89);
  const effectiveStart = start < minStart ? minStart : start;
  const buckets = new Map();
  let cur = effectiveStart;
  for (let i = 0; i < 90 && cur <= end; i++) {
    buckets.set(cur, createUsageBucket({ date: cur, label: cur.slice(5) }));
    cur = addCalendarDays(cur, 1);
  }
  for (const t of turns) {
    const b = buckets.get(t.localDate);
    if (b) accumulateTurnIntoBucket(b, t);
  }
  return {
    granularity: "day",
    series: [...buckets.values()].map(finalizeUsageBucket),
  };
}

export function computeHeatmapScale(positiveValues = []) {
  const sorted = [];
  for (const raw of positiveValues) {
    const v = Number(raw);
    if (Number.isFinite(v) && v > 0) sorted.push(v);
  }
  const activeDays = sorted.length;
  if (activeDays === 0) {
    return { mode: "empty", thresholds: [0, 0, 0], min: 0, max: 0, activeDays: 0 };
  }
  sorted.sort((a, b) => a - b);
  const min = sorted[0];
  const max = sorted[activeDays - 1];

  if (activeDays >= 4 && min < max) {
    const quantile = (p) => {
      const pos = (activeDays - 1) * p;
      const lo = Math.floor(pos);
      const hi = Math.ceil(pos);
      return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
    };
    const t1 = quantile(0.25);
    const t2 = quantile(0.5);
    const t3 = quantile(0.75);
    if (t3 > t1) {
      return { mode: "quantile", thresholds: [t1, t2, t3], min, max, activeDays };
    }
  }

  return {
    mode: "linear",
    thresholds: [max * 0.25, max * 0.5, max * 0.75],
    min,
    max,
    activeDays,
  };
}

export function classifyHeatmapLevel(value, scale) {
  const v = Number(value || 0);
  if (!Number.isFinite(v) || v <= 0 || !scale || !(scale.max > 0)) return 0;
  if (scale.mode === "quantile" && Array.isArray(scale.thresholds) && scale.thresholds.length === 3) {
    const [t1, t2, t3] = scale.thresholds;
    if (v <= t1) return 1;
    if (v <= t2) return 2;
    if (v <= t3) return 3;
    return 4;
  }
  return Math.min(4, Math.max(1, Math.ceil((v / scale.max) * 4)));
}

function buildHeatmap8w(allTurns, today) {
  const thisMonday = addCalendarDays(today, -weekdayMon0(today));
  const startDay = addCalendarDays(thisMonday, -49);
  const byDay = new Map();

  for (const t of allTurns) {
    if (t.localDate < startDay || t.localDate > today) continue;
    let d = byDay.get(t.localDate);
    if (!d) {
      d = {
        totalTokens: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheSavedUsd: 0,
        costUsd: 0,
        turns: 0,
        sessionSet: new Set(),
      };
      byDay.set(t.localDate, d);
    }
    d.totalTokens += t.totalTokens;
    d.inputTokens += t.inputTokens || 0;
    d.cacheReadTokens += t.cacheReadTokens || 0;
    d.cacheSavedUsd += t.cacheSavedUsd || 0;
    d.costUsd += t.costUsd || 0;
    d.turns += 1;
    d.sessionSet.add(t.rootConversationId);
  }

  const positiveTokens = [];
  for (const d of byDay.values()) {
    if (d.totalTokens > 0) positiveTokens.push(d.totalTokens);
  }
  const scale = computeHeatmapScale(positiveTokens);

  const cells = [];
  for (let i = 0; i < 56; i++) {
    const date = addCalendarDays(startDay, i);
    const weekIdx = Math.floor(i / 7);
    const weekday = i % 7;
    const isFuture = date > today;
    const rec = !isFuture ? byDay.get(date) : null;
    const totalTokens = rec ? rec.totalTokens : 0;
    const inputTokens = rec ? rec.inputTokens : 0;
    const cacheReadTokens = rec ? rec.cacheReadTokens : 0;
    const cacheSavedUsd = rec ? Number(rec.cacheSavedUsd.toFixed(4)) : 0;
    const promptDenom = inputTokens + cacheReadTokens;
    const costUsd = rec ? rec.costUsd : 0;
    const turns = rec ? rec.turns : 0;
    const sessions = rec ? rec.sessionSet.size : 0;
    const level = isFuture ? 0 : classifyHeatmapLevel(totalTokens, scale);
    let monthLabel = "";
    if (i === 0 || date.endsWith("-01")) {
      monthLabel = `${Number.parseInt(date.slice(5, 7), 10)}月`;
    }
    cells.push({
      date,
      weekday,
      weekIdx,
      monthLabel,
      totalTokens,
      inputTokens,
      cacheReadTokens,
      cacheSavedUsd,
      cacheRate: promptDenom > 0 ? cacheReadTokens / promptDenom : 0,
      hasPromptTokens: promptDenom > 0,
      costUsd,
      turns,
      sessions,
      level,
      isFuture,
    });
  }
  return cells;
}

function buildActivityItems(turns, field, nowMs, limit = 30) {
  const counts = new Map();
  for (const t of turns) {
    const arr = Array.isArray(t[field]) ? t[field] : [];
    for (const item of arr) {
      if (!item) continue;
      let rec = counts.get(item);
      if (!rec) {
        rec = { name: item, count: 0, lastUsedMs: 0 };
        counts.set(item, rec);
      }
      rec.count += 1;
      if (t.createdAtMs > rec.lastUsedMs) rec.lastUsedMs = t.createdAtMs;
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || b.lastUsedMs - a.lastUsedMs || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((r) => ({
      name: r.name,
      count: r.count,
      lastUsedMs: r.lastUsedMs,
      lastUsedRel: formatRelativeTime(r.lastUsedMs, nowMs),
    }));
}

function aggregateDbMetricsForTurns(turns, snapshot, rootOnly = false) {
  const antigravityDir = snapshot.antigravityDir || DEFAULT_ANTIGRAVITY_DIR;
  const ids = new Set();
  if (!rootOnly) {
    for (const t of turns) {
      ids.add(t.conversationId);
    }
  } else {
    // Prefer root DB when the root itself has matching turns; if a filter (e.g. pool=claudeGpt)
    // matched only subagent turns under a Gemini root, read those actual subagent DBs instead.
    const byRoot = new Map();
    for (const t of turns) {
      const rid = t.rootConversationId || t.conversationId;
      let grp = byRoot.get(rid);
      if (!grp) {
        grp = { hasRoot: false, convIds: new Set() };
        byRoot.set(rid, grp);
      }
      if (t.conversationId === rid) grp.hasRoot = true;
      grp.convIds.add(t.conversationId);
    }
    for (const [rid, grp] of byRoot.entries()) {
      if (grp.hasRoot) {
        ids.add(rid);
      } else {
        for (const cid of grp.convIds) ids.add(cid);
      }
    }
  }
  const metricsById = new Map();
  for (const id of ids) {
    const m = getSnapshotDbMetrics(id, snapshot, antigravityDir);
    if (m) metricsById.set(id, m);
  }
  return metricsById;
}

function sumMergedIntervalsMs(intervals) {
  if (!intervals || intervals.length === 0) return 0;
  const valid = [];
  for (const iv of intervals) {
    if (Array.isArray(iv) && iv[1] > iv[0]) {
      valid.push(iv);
    }
  }
  if (valid.length === 0) return 0;
  valid.sort((a, b) => a[0] - b[0]);

  let totalMs = 0;
  let curStart = valid[0][0];
  let curEnd = valid[0][1];
  for (let i = 1; i < valid.length; i++) {
    const [s, e] = valid[i];
    if (s <= curEnd) {
      if (e > curEnd) curEnd = e;
    } else {
      totalMs += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  totalMs += curEnd - curStart;
  return totalMs;
}

/**
 * Compute timing summary strictly scoped to the filtered turns, using Interval Union
 * across concurrent conversations/subagents for true wall-clock activeDurationSec.
 */
function buildTimingSummary(turns, dateRange = null) {
  let rawTtftSec = 0;
  let rawStreamingSec = 0;
  let ttftCalls = 0;
  let streamBlocks = 0;
  let toolRuns = 0;
  let streamOutputTokens = 0;

  const activeIntervalsMs = [];
  const toolIntervalsMs = [];

  for (const t of turns) {
    const tsMs = Number(t.createdAtMs) || 0;
    if (t.source === "sqlite") {
      const tTtft = Math.max(0, Number(t.ttftSec) || 0);
      const tStream = Math.max(0, Number(t.streamingSec) || 0);
      if (tTtft > 0) {
        rawTtftSec += tTtft;
        ttftCalls += 1;
      }
      if (tStream > 0) {
        rawStreamingSec += tStream;
        streamBlocks += 1;
        if (t.outputTokens > 0) streamOutputTokens += t.outputTokens;
      }

      const llmDurMs = Math.min(3600_000, Math.round((tTtft + tStream) * 1000));
      if (tsMs > 0 && llmDurMs > 0) {
        activeIntervalsMs.push([tsMs, tsMs + llmDurMs]);
      }

      const tToolRuns =
        Number(t.toolRuns) > 0
          ? Number(t.toolRuns)
          : Array.isArray(t.tools)
            ? t.tools.length
            : 0;
      toolRuns += tToolRuns;

      if (Array.isArray(t.toolIntervalsMs) && t.toolIntervalsMs.length > 0) {
        for (const iv of t.toolIntervalsMs) {
          if (Array.isArray(iv) && iv[1] > iv[0] && iv[1] - iv[0] <= 3600_000) {
            toolIntervalsMs.push(iv);
            activeIntervalsMs.push(iv);
          }
        }
      }
    } else {
      const tToolCount = Array.isArray(t.tools) ? t.tools.length : 0;
      toolRuns += tToolCount;
      const durSec = Math.max(0, Number(t.turnDurationSec) || 0);
      if (tsMs > 0 && durSec > 0 && durSec <= 300) {
        const durMs = Math.round(durSec * 1000);
        activeIntervalsMs.push([Math.max(0, tsMs - durMs), tsMs]);
        rawStreamingSec += durSec;
        streamBlocks += 1;
        if (t.outputTokens > 0) streamOutputTokens += t.outputTokens;
      }
    }
  }

  const mergedToolTimeSec = sumMergedIntervalsMs(toolIntervalsMs) / 1000;
  let activeDurationSec = sumMergedIntervalsMs(activeIntervalsMs) / 1000;

  if (dateRange && dateRange.range !== "all" && isValidYmd(dateRange.start) && isValidYmd(dateRange.end)) {
    const maxWallSec = calendarDaysBetweenInclusive(dateRange.start, dateRange.end) * 86400;
    if (activeDurationSec > maxWallSec) {
      activeDurationSec = maxWallSec;
    }
  }

  const rawPhaseSum = rawTtftSec + rawStreamingSec + mergedToolTimeSec;
  if (activeDurationSec <= 0 && rawPhaseSum > 0) {
    activeDurationSec = rawPhaseSum;
  }

  const scale =
    rawPhaseSum > 0 && rawPhaseSum > activeDurationSec
      ? activeDurationSec / rawPhaseSum
      : 1;

  const ttftSec = Number((rawTtftSec * scale).toFixed(2));
  const streamingSec = Number((rawStreamingSec * scale).toFixed(2));
  const toolTimeSec = Number((mergedToolTimeSec * scale).toFixed(2));
  const roundedActiveSec = Number(activeDurationSec.toFixed(2));

  const decodeTps = computeCleanAggregateDecodeTps(turns);
  const avgTtftSec =
    ttftCalls > 0 ? Number((rawTtftSec / ttftCalls).toFixed(2)) : 0;

  return {
    ttftSec,
    streamingSec,
    toolTimeSec,
    activeTimeSec: roundedActiveSec,
    activeDurationSec: roundedActiveSec,
    summedTtftSec: Number(rawTtftSec.toFixed(2)),
    summedStreamingSec: Number(rawStreamingSec.toFixed(2)),
    summedToolTimeSec: Number(mergedToolTimeSec.toFixed(2)),
    ttftCalls,
    avgTtftSec,
    streamBlocks,
    toolRuns,
    streamOutputTokens,
    decodeTps,
  };
}

function buildTokenComposition(kpi, turns, snapshot) {
  const byRootDb = aggregateDbMetricsForTurns(turns, snapshot, true);
  let system = 0;
  let tools = 0;
  let injected = 0;
  let model = 0;
  let user = 0;

  for (const m of byRootDb.values()) {
    if (!m.composition) continue;
    system += m.composition.system;
    tools += m.composition.tools;
    injected += m.composition.injected;
    model += m.composition.model;
    user += m.composition.user;
  }

  const catSum = system + tools + injected + model + user;
  const toPct = (v, denom) => (denom > 0 ? Number(((v / denom) * 100).toFixed(1)) : 0);

  const byCategory =
    catSum > 0
      ? [
          { key: "system", label: "系统提示词", color: "#6366f1", tokens: system, pct: toPct(system, catSum) },
          { key: "tools", label: "工具与结果", color: "#f59e0b", tokens: tools, pct: toPct(tools, catSum) },
          { key: "injected", label: "注入上下文", color: "#a855f7", tokens: injected, pct: toPct(injected, catSum) },
          { key: "model", label: "模型思考回复", color: "#3b82f6", tokens: model, pct: toPct(model, catSum) },
          { key: "user", label: "用户输入", color: "#22c55e", tokens: user, pct: toPct(user, catSum) },
        ]
      : [
          { key: "cacheRead", label: "缓存命中", color: "#14b8a6", tokens: kpi.cacheReadTokens, pct: toPct(kpi.cacheReadTokens, kpi.totalTokens) },
          { key: "input", label: "新输入", color: "#3b82f6", tokens: kpi.inputTokens, pct: toPct(kpi.inputTokens, kpi.totalTokens) },
          { key: "output", label: "模型输出", color: "#a855f7", tokens: kpi.outputTokens, pct: toPct(kpi.outputTokens, kpi.totalTokens) },
        ];

  const byBilling = [
    { key: "cacheRead", label: "缓存命中", color: "#14b8a6", tokens: kpi.cacheReadTokens, pct: toPct(kpi.cacheReadTokens, kpi.totalTokens) },
    { key: "input", label: "新输入", color: "#3b82f6", tokens: kpi.inputTokens, pct: toPct(kpi.inputTokens, kpi.totalTokens) },
    { key: "output", label: "模型输出", color: "#a855f7", tokens: kpi.outputTokens, pct: toPct(kpi.outputTokens, kpi.totalTokens) },
  ];

  const promptTokens = (kpi.inputTokens || 0) + (kpi.cacheReadTokens || 0);
  return {
    totalTokens: kpi.totalTokens,
    promptTokens,
    promptCacheHitRate: promptTokens > 0 ? (kpi.cacheReadTokens || 0) / promptTokens : 0,
    hasPromptTokens: promptTokens > 0,
    inputTokens: kpi.inputTokens || 0,
    cacheReadTokens: kpi.cacheReadTokens || 0,
    outputTokens: kpi.outputTokens || 0,
    cacheSavedUsd: Number((kpi.cacheSavedUsd || 0).toFixed(4)),
    contextTotal: catSum,
    byCategory,
    byBilling,
  };
}

function resolveEffectiveContextWindow(dbMetrics, modelInfo) {
  if (dbMetrics?.hasExplicitLimit && Number(dbMetrics.limitTokens) > 0) {
    return dbMetrics.limitTokens;
  }
  return modelInfo?.contextWindow || dbMetrics?.limitTokens || 1_000_000;
}

function buildSessionCards(turns, snapshot, nowMs, sortMode = "recent", searchQuery = "") {
  const antigravityDir = snapshot.antigravityDir || DEFAULT_ANTIGRAVITY_DIR;
  const byRoot = new Map();

  for (const t of turns) {
    let agg = byRoot.get(t.rootConversationId);
    if (!agg) {
      const rootConv = snapshot.conversations.get(t.rootConversationId);
      agg = {
        conversationId: t.rootConversationId,
        title: t.conversationTitle,
        workspace: t.workspace || rootConv?.workspace || "default-workspace",
        lastMessage: rootConv?.lastMessage || "",
        stepCount: rootConv?.stepCount || 0,
        turns: 0,
        mainTurns: 0,
        subagentTurns: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        cacheSavedUsd: 0,
        toolCount: 0,
        lastActiveMs: 0,
        lastActiveDate: t.localDate,
        lastActiveTime: t.timeStr,
        modelTokens: new Map(),
        hasRootTurn: false,
        hasLiveTurn: false,
        convTokens: new Map(),
      };
      byRoot.set(t.rootConversationId, agg);
    }
    agg.turns += 1;
    if (!t.isArchived) agg.hasLiveTurn = true;
    if (t.isSubagent) agg.subagentTurns += 1;
    else agg.mainTurns += 1;
    if (t.conversationId === t.rootConversationId) agg.hasRootTurn = true;
    agg.convTokens.set(
      t.conversationId,
      (agg.convTokens.get(t.conversationId) || 0) + (t.totalTokens || 0)
    );
    agg.inputTokens += t.inputTokens;
    agg.cacheReadTokens += t.cacheReadTokens;
    agg.outputTokens += t.outputTokens;
    agg.totalTokens += t.totalTokens;
    agg.estimatedCostUsd += t.costUsd || 0;
    agg.cacheSavedUsd += t.cacheSavedUsd || 0;
    agg.toolCount += t.tools.length;
    agg.modelTokens.set(t.model, (agg.modelTokens.get(t.model) || 0) + t.totalTokens);
    if (t.createdAtMs >= agg.lastActiveMs) {
      agg.lastActiveMs = t.createdAtMs;
      agg.lastActiveDate = t.localDate;
      agg.lastActiveTime = t.timeStr;
    }
  }

  const qLower = typeof searchQuery === "string" ? searchQuery.trim().toLowerCase() : "";
  const cards = [];

  for (const s of byRoot.values()) {
    let primaryModel = "gemini-4-neon-xhigh";
    let maxModelTok = -1;
    for (const [m, tok] of s.modelTokens.entries()) {
      if (tok > maxModelTok) {
        maxModelTok = tok;
        primaryModel = m;
      }
    }
    const primaryInfo = resolveModelInfo(primaryModel);
    let metricsConvId = s.conversationId;
    if (!s.hasRootTurn && s.convTokens.size > 0) {
      let bestTok = -1;
      for (const [cid, tok] of s.convTokens.entries()) {
        if (tok > bestTok) {
          bestTok = tok;
          metricsConvId = cid;
        }
      }
    }
    const dbMetrics = getSnapshotDbMetrics(metricsConvId, snapshot, antigravityDir);
    const denom = s.inputTokens + s.cacheReadTokens;
    const contextLimit = resolveEffectiveContextWindow(dbMetrics, primaryInfo);
    const contextUsed = dbMetrics?.usedTokens || 0;
    const contextPct =
      contextLimit > 0 && contextUsed > 0
        ? Number(Math.min(100, (contextUsed / contextLimit) * 100).toFixed(1))
        : dbMetrics?.contextPct || 0;

    const card = {
      conversationId: s.conversationId,
      drillConversationId: !s.hasRootTurn && s.convTokens.size === 1 ? metricsConvId : s.conversationId,
      title: s.title,
      workspace: s.workspace,
      lastActiveMs: s.lastActiveMs,
      lastActiveDate: s.lastActiveDate,
      lastActiveTime: s.lastActiveTime,
      lastActiveRel: formatRelativeTime(s.lastActiveMs, nowMs),
      turns: s.turns,
      mainTurns: s.mainTurns,
      subagentTurns: s.subagentTurns,
      steps: Math.max(s.stepCount, dbMetrics?.stepsCount || 0, s.turns),
      totalTokens: s.totalTokens,
      estimatedCostUsd: s.estimatedCostUsd,
      cacheSavedUsd: Number(s.cacheSavedUsd.toFixed(4)),
      cacheRate: denom > 0 ? s.cacheReadTokens / denom : 0,
      inputTokens: s.inputTokens,
      cacheReadTokens: s.cacheReadTokens,
      outputTokens: s.outputTokens,
      toolCount: s.toolCount,
      contextUsed,
      contextLimit,
      contextPct,
      compactedCount: dbMetrics?.compactedCount || 0,
      lastMessage: typeof s.lastMessage === "string" && s.lastMessage.length > 120 ? `${s.lastMessage.slice(0, 120)}…` : s.lastMessage,
      primaryModel: primaryInfo.id,
      primaryModelDisplay: primaryInfo.displayName,
      shortModel: shortenModelName(primaryInfo.displayName),
      poolId: primaryInfo.poolId === "claudeGpt" ? "claudeGpt" : "gemini",
      archived: !s.hasLiveTurn && s.turns > 0,
    };

    if (qLower) {
      const hay = `${card.title} ${card.workspace} ${card.lastMessage} ${card.primaryModelDisplay}`.toLowerCase();
      if (!hay.includes(qLower)) continue;
    }
    cards.push(card);
  }

  if (sortMode === "cost") {
    cards.sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd || b.totalTokens - a.totalTokens || b.lastActiveMs - a.lastActiveMs);
  } else if (sortMode === "tokens") {
    cards.sort((a, b) => b.totalTokens - a.totalTokens || b.lastActiveMs - a.lastActiveMs);
  } else if (sortMode === "context") {
    cards.sort((a, b) => b.contextPct - a.contextPct || b.contextUsed - a.contextUsed || b.lastActiveMs - a.lastActiveMs);
  } else {
    cards.sort((a, b) => b.lastActiveMs - a.lastActiveMs || b.totalTokens - a.totalTokens);
  }
  return cards;
}

const CLIENT_SOURCE_LABELS = Object.freeze({
  app: "App",
  ide: "IDE",
  cli: "CLI",
  unknown: "未知",
});

function buildCacheRoi(turns, pricingTable) {
  let actualCostUsd = 0;
  let costWithoutCacheUsd = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;

  for (const t of turns) {
    const actual = Number(t.costUsd) || 0;
    actualCostUsd += actual;
    inputTokens += Math.max(0, Number(t.inputTokens) || 0);
    cacheReadTokens += Math.max(0, Number(t.cacheReadTokens) || 0);
    if (Number.isFinite(t.costWithoutCacheUsd) && t.costWithoutCacheUsd >= 0) {
      costWithoutCacheUsd += t.costWithoutCacheUsd;
    } else if ((t.cacheReadTokens || 0) > 0) {
      const est = estimateCallCost(
        {
          model: t.model,
          inputTokens: (t.inputTokens || 0) + (t.cacheReadTokens || 0),
          outputTokens: t.outputTokens || 0,
          cacheReadTokens: 0,
        },
        pricingTable
      );
      if (est.priced) {
        costWithoutCacheUsd += est.costUsd;
      } else {
        costWithoutCacheUsd += actual + (Number(t.cacheSavedUsd) || 0);
      }
    } else {
      costWithoutCacheUsd += actual;
    }
  }

  const dollarsSavedUsd = Math.max(0, costWithoutCacheUsd - actualCostUsd);
  const savingsPct =
    costWithoutCacheUsd > 0
      ? Number(((dollarsSavedUsd / costWithoutCacheUsd) * 100).toFixed(1))
      : 0;
  const denom = inputTokens + cacheReadTokens;
  const cacheHitRatioPct =
    denom > 0 ? Number(((cacheReadTokens / denom) * 100).toFixed(1)) : 0;

  return {
    costWithoutCacheUsd: Number(costWithoutCacheUsd.toFixed(4)),
    actualCostUsd: Number(actualCostUsd.toFixed(4)),
    dollarsSavedUsd: Number(dollarsSavedUsd.toFixed(4)),
    savingsPct,
    cacheHitRatioPct,
  };
}

/**
 * Session-level Prompt Cache Miss Streak diagnostics (inspired by Multigravity cache_miss_shadow).
 * Detects consecutive cold/low-hit turns (>=2 in a row after warm context) per session,
 * quantifies wasted uncached input cost, and tracks self-recovery vs ongoing streaks.
 */
export function buildCacheMissDiagnostics(turns = [], options = {}) {
  const minPromptTokens = Number.isFinite(Number(options.minPromptTokens))
    ? Number(options.minPromptTokens)
    : 20_000;
  const warmContextTokens = Number.isFinite(Number(options.warmContextTokens))
    ? Number(options.warmContextTokens)
    : 10_000;
  const missHitRateThreshold = Number.isFinite(Number(options.missHitRateThreshold))
    ? Number(options.missHitRateThreshold)
    : 0.35;
  const minStreakLen = Number.isFinite(Number(options.minStreakLen))
    ? Number(options.minStreakLen)
    : 2;
  const maxSessions = Number.isFinite(Number(options.maxSessions))
    ? Number(options.maxSessions)
    : 6;
  const pricingTable = options.pricingTable || null;
  const conversations = options.conversations instanceof Map ? options.conversations : null;

  const bySession = new Map();
  for (const t of Array.isArray(turns) ? turns : []) {
    if (!t || typeof t !== "object") continue;
    const sid = t.rootConversationId || t.conversationId;
    if (!sid) continue;
    let arr = bySession.get(sid);
    if (!arr) {
      arr = [];
      bySession.set(sid, arr);
    }
    arr.push(t);
  }

  const episodes = [];
  const modelAgg = new Map();

  for (const [sid, sessTurns] of bySession.entries()) {
    sessTurns.sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
    let hadWarmPrior = false;
    let curEp = null;

    const closeEpisode = (selfRecovered) => {
      if (!curEp) return;
      if (curEp.streakLen >= minStreakLen) {
        curEp.selfRecovered = Boolean(selfRecovered);
        curEp.ongoing = !selfRecovered;
        curEp.wastedUsd = Number(curEp.wastedUsd.toFixed(4));
        curEp.avgHitPct =
          curEp.streakLen > 0 ? Number(((curEp.hitRateSum / curEp.streakLen) * 100).toFixed(1)) : 0;
        delete curEp.hitRateSum;
        episodes.push(curEp);
      }
      curEp = null;
    };

    for (const t of sessTurns) {
      const inp = Math.max(0, Number(t.inputTokens) || 0);
      const cr = Math.max(0, Number(t.cacheReadTokens) || 0);
      const promptTokens = inp + cr;
      if (promptTokens <= 0) continue;

      const hitRate = cr / promptTokens;
      const modelId = t.model || "unknown";
      const mInfo = resolveModelInfo(modelId);
      const mKey = mInfo.id;
      if (!modelAgg.has(mKey)) {
        modelAgg.set(mKey, {
          model: mKey,
          modelDisplay: mInfo.displayName,
          eligibleTurns: 0,
          missTurns: 0,
          episodes: 0,
          wastedUsd: 0,
        });
      }
      const mStat = modelAgg.get(mKey);

      const isEligible = hadWarmPrior && promptTokens >= minPromptTokens;
      if (isEligible) {
        mStat.eligibleTurns += 1;
        if (hitRate < missHitRateThreshold) {
          mStat.missTurns += 1;
          let wastedTurnUsd = 0;
          if (pricingTable && inp > 0) {
            const fullInput = estimateCallCost({ model: modelId, inputTokens: inp, outputTokens: 0, cacheReadTokens: 0 }, pricingTable);
            const cachedInput = estimateCallCost({ model: modelId, inputTokens: 0, outputTokens: 0, cacheReadTokens: inp }, pricingTable);
            wastedTurnUsd = Math.max(0, (fullInput.costUsd || 0) - (cachedInput.costUsd || 0));
          } else {
            wastedTurnUsd = Math.max(0, Number(t.costUsd || 0) * 0.65);
          }
          if (!curEp) {
            const convMeta = conversations?.get(sid) || null;
            curEp = {
              conversationId: sid,
              title: convMeta?.rootTitle || convMeta?.title || t.rootTitle || t.title || sid.slice(0, 8),
              workspace: convMeta?.workspace || t.workspace || "default-workspace",
              model: mKey,
              modelDisplay: mInfo.displayName,
              streakLen: 0,
              wastedUsd: 0,
              wastedInputTokens: 0,
              peakMissInputTokens: 0,
              hitRateSum: 0,
              startedAtMs: t.createdAtMs || 0,
              lastMissAtMs: t.createdAtMs || 0,
              lastMissAt: t.createdAtMs ? new Date(t.createdAtMs).toISOString() : null,
            };
          }
          curEp.streakLen += 1;
          curEp.wastedUsd += wastedTurnUsd;
          curEp.wastedInputTokens += inp;
          if (inp > curEp.peakMissInputTokens) curEp.peakMissInputTokens = inp;
          curEp.hitRateSum += hitRate;
          curEp.model = mKey;
          curEp.modelDisplay = mInfo.displayName;
          curEp.lastMissAtMs = t.createdAtMs || curEp.lastMissAtMs;
          curEp.lastMissAt = curEp.lastMissAtMs ? new Date(curEp.lastMissAtMs).toISOString() : null;
        } else if (curEp) {
          closeEpisode(true);
        }
      } else if (curEp && promptTokens >= warmContextTokens && hitRate >= 0.6) {
        closeEpisode(true);
      }

      if (promptTokens >= warmContextTokens) {
        hadWarmPrior = true;
      }
    }
    if (curEp) {
      closeEpisode(false);
    }
  }

  for (const ep of episodes) {
    const mStat = modelAgg.get(ep.model);
    if (mStat) {
      mStat.episodes += 1;
      mStat.wastedUsd += ep.wastedUsd;
    }
  }

  episodes.sort((a, b) => {
    if (a.ongoing !== b.ongoing) return a.ongoing ? -1 : 1;
    return b.wastedUsd - a.wastedUsd || b.streakLen - a.streakLen || b.lastMissAtMs - a.lastMissAtMs;
  });

  const totalWastedUsd = Number(episodes.reduce((s, e) => s + (e.wastedUsd || 0), 0).toFixed(4));
  const ongoingCount = episodes.filter((e) => e.ongoing).length;
  const selfRecoveredCount = episodes.filter((e) => e.selfRecovered).length;

  const byModel = [...modelAgg.values()]
    .filter((m) => m.episodes > 0 || m.missTurns > 0)
    .map((m) => ({
      ...m,
      missRatePct: m.eligibleTurns > 0 ? Number(((m.missTurns / m.eligibleTurns) * 100).toFixed(1)) : 0,
      wastedUsd: Number(m.wastedUsd.toFixed(4)),
    }))
    .sort((a, b) => b.wastedUsd - a.wastedUsd || b.missTurns - a.missTurns);

  return {
    totalEpisodes: episodes.length,
    ongoingCount,
    selfRecoveredCount,
    totalWastedUsd,
    worstSessions: episodes.slice(0, maxSessions),
    byModel: byModel.slice(0, 6),
  };
}

function buildClientSources(turns) {
  const buckets = new Map();
  for (const t of turns) {
    const id = ["app", "ide", "cli"].includes(t.clientSource) ? t.clientSource : "unknown";
    let b = buckets.get(id);
    if (!b) {
      b = {
        id,
        label: CLIENT_SOURCE_LABELS[id] || id,
        calls: 0,
        tokens: 0,
        costUsd: 0,
      };
      buckets.set(id, b);
    }
    b.calls += 1;
    b.tokens += t.totalTokens || 0;
    b.costUsd += t.costUsd || 0;
  }
  return [...buckets.values()]
    .map((b) => ({
      ...b,
      costUsd: Number(b.costUsd.toFixed(4)),
    }))
    .sort((a, b) => b.tokens - a.tokens || b.calls - a.calls || a.id.localeCompare(b.id));
}

function buildProjectRankings(turns) {
  const byWs = new Map();
  for (const t of turns) {
    const ws = t.workspace || "default-workspace";
    let agg = byWs.get(ws);
    if (!agg) {
      agg = {
        workspace: ws,
        label: ws === "default-workspace" ? "默认工作区" : ws,
        sessionSet: new Set(),
        calls: 0,
        tokens: 0,
        costUsd: 0,
        cacheSavedUsd: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        lastActiveMs: 0,
      };
      byWs.set(ws, agg);
    }
    agg.sessionSet.add(t.rootConversationId);
    agg.calls += 1;
    agg.tokens += t.totalTokens || 0;
    agg.costUsd += t.costUsd || 0;
    agg.cacheSavedUsd += t.cacheSavedUsd || 0;
    agg.inputTokens += t.inputTokens || 0;
    agg.cacheReadTokens += t.cacheReadTokens || 0;
    if ((t.createdAtMs || 0) > agg.lastActiveMs) {
      agg.lastActiveMs = t.createdAtMs;
    }
  }

  return [...byWs.values()]
    .map((p) => {
      const denom = p.inputTokens + p.cacheReadTokens;
      const cacheHitRate = denom > 0 ? p.cacheReadTokens / denom : 0;
      return {
        workspace: p.workspace,
        label: p.label,
        sessions: p.sessionSet.size,
        calls: p.calls,
        tokens: p.tokens,
        inputTokens: p.inputTokens,
        cacheReadTokens: p.cacheReadTokens,
        costUsd: Number(p.costUsd.toFixed(4)),
        cacheSavedUsd: Number(p.cacheSavedUsd.toFixed(4)),
        cacheHitRate,
        hasPromptTokens: denom > 0,
        cacheHitPct: denom > 0 ? Number((cacheHitRate * 100).toFixed(1)) : 0,
        lastActiveAt: p.lastActiveMs > 0 ? new Date(p.lastActiveMs).toISOString() : null,
      };
    })
    .sort((a, b) => b.costUsd - a.costUsd || b.tokens - a.tokens || b.calls - a.calls);
}

function buildMonthlyModelSeries(turns, nowMs, timeZone) {
  const todayYmd = formatLocalDate(nowMs, timeZone);
  const [curY, curM] = todayYmd.slice(0, 7).split("-").map(Number);
  const months = [];
  const monthSet = new Set();
  for (let offset = 11; offset >= 0; offset--) {
    const d = new Date(Date.UTC(curY, curM - 1 - offset, 1));
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    months.push(ym);
    monthSet.add(ym);
  }

  const globalModelTotals = new Map();
  const byMonth = new Map();
  for (const ym of months) {
    byMonth.set(ym, new Map());
  }

  for (const t of turns) {
    const ym = typeof t.localDate === "string" ? t.localDate.slice(0, 7) : "";
    if (!monthSet.has(ym)) continue;
    const info = resolveModelInfo(t.model);
    let g = globalModelTotals.get(info.id);
    if (!g) {
      g = { model: info.id, label: info.displayName, tokens: 0, costUsd: 0, calls: 0 };
      globalModelTotals.set(info.id, g);
    }
    g.tokens += t.totalTokens || 0;
    g.costUsd += t.costUsd || 0;
    g.calls += 1;

    const mMap = byMonth.get(ym);
    let mEntry = mMap.get(info.id);
    if (!mEntry) {
      mEntry = {
        model: info.id,
        label: info.displayName,
        tokens: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheSavedUsd: 0,
        costUsd: 0,
        calls: 0,
      };
      mMap.set(info.id, mEntry);
    }
    mEntry.tokens += t.totalTokens || 0;
    mEntry.inputTokens += t.inputTokens || 0;
    mEntry.cacheReadTokens += t.cacheReadTokens || 0;
    mEntry.cacheSavedUsd += t.cacheSavedUsd || 0;
    mEntry.costUsd += t.costUsd || 0;
    mEntry.calls += 1;
  }

  const top5 = [...globalModelTotals.values()]
    .sort((a, b) => b.costUsd - a.costUsd || b.tokens - a.tokens || b.calls - a.calls)
    .slice(0, 5)
    .map((m) => m.model);
  const top5Set = new Set(top5);

  return months.map((ym) => {
    const mMap = byMonth.get(ym);
    let totalTokens = 0;
    let totalInputTokens = 0;
    let totalCacheReadTokens = 0;
    let totalCacheSavedUsd = 0;
    let totalCostUsd = 0;
    let totalCalls = 0;
    const other = {
      model: "other",
      label: "Other",
      tokens: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheSavedUsd: 0,
      costUsd: 0,
      calls: 0,
    };
    const topSegs = [];

    for (const modelId of top5) {
      const seg = mMap.get(modelId);
      if (seg && (seg.tokens > 0 || seg.calls > 0)) {
        const segDenom = seg.inputTokens + seg.cacheReadTokens;
        topSegs.push({
          model: seg.model,
          label: seg.label,
          tokens: seg.tokens,
          inputTokens: seg.inputTokens,
          cacheReadTokens: seg.cacheReadTokens,
          cacheSavedUsd: Number(seg.cacheSavedUsd.toFixed(4)),
          cacheRate: segDenom > 0 ? seg.cacheReadTokens / segDenom : 0,
          hasPromptTokens: segDenom > 0,
          costUsd: Number(seg.costUsd.toFixed(4)),
          calls: seg.calls,
        });
      }
    }

    for (const seg of mMap.values()) {
      totalTokens += seg.tokens;
      totalInputTokens += seg.inputTokens;
      totalCacheReadTokens += seg.cacheReadTokens;
      totalCacheSavedUsd += seg.cacheSavedUsd;
      totalCostUsd += seg.costUsd;
      totalCalls += seg.calls;
      if (!top5Set.has(seg.model)) {
        other.tokens += seg.tokens;
        other.inputTokens += seg.inputTokens;
        other.cacheReadTokens += seg.cacheReadTokens;
        other.cacheSavedUsd += seg.cacheSavedUsd;
        other.costUsd += seg.costUsd;
        other.calls += seg.calls;
      }
    }

    if (other.tokens > 0 || other.calls > 0) {
      const otherDenom = other.inputTokens + other.cacheReadTokens;
      topSegs.push({
        model: "other",
        label: "Other",
        tokens: other.tokens,
        inputTokens: other.inputTokens,
        cacheReadTokens: other.cacheReadTokens,
        cacheSavedUsd: Number(other.cacheSavedUsd.toFixed(4)),
        cacheRate: otherDenom > 0 ? other.cacheReadTokens / otherDenom : 0,
        hasPromptTokens: otherDenom > 0,
        costUsd: Number(other.costUsd.toFixed(4)),
        calls: other.calls,
      });
    }

    const monthDenom = totalInputTokens + totalCacheReadTokens;
    return {
      month: ym,
      totalTokens,
      inputTokens: totalInputTokens,
      cacheReadTokens: totalCacheReadTokens,
      cacheSavedUsd: Number(totalCacheSavedUsd.toFixed(4)),
      cacheRate: monthDenom > 0 ? totalCacheReadTokens / monthDenom : 0,
      hasPromptTokens: monthDenom > 0,
      totalCostUsd: Number(totalCostUsd.toFixed(4)),
      totalCalls,
      segments: topSegs,
    };
  });
}

function computeActiveStreakDays(allTurns, todayStr) {
  const activeDates = new Set();
  for (const t of allTurns) {
    if (isValidYmd(t.localDate) && (t.totalTokens > 0 || t.createdAtMs > 0)) {
      activeDates.add(t.localDate);
    }
  }
  if (activeDates.size === 0) return 0;
  let cursor = activeDates.has(todayStr) ? todayStr : addCalendarDays(todayStr, -1);
  let streak = 0;
  while (activeDates.has(cursor) && streak < 3650) {
    streak += 1;
    cursor = addCalendarDays(cursor, -1);
  }
  return streak;
}

function buildAdaptiveTrend(filteredTurns, allTurns, dateRange, todayStr, timeZone) {
  const spanDays = calendarDaysBetweenInclusive(dateRange.start, dateRange.end);
  const dailyTotals = new Map();
  for (const t of filteredTurns) {
    if (!isValidYmd(t.localDate)) continue;
    dailyTotals.set(t.localDate, (dailyTotals.get(t.localDate) || 0) + (t.totalTokens || 0));
  }
  const activeDaysCount = dailyTotals.size;
  let maxDayTokens = 0;
  for (const v of dailyTotals.values()) {
    if (v > maxDayTokens) maxDayTokens = v;
  }
  const streakDays = computeActiveStreakDays(allTurns, todayStr);

  if (spanDays <= 3) {
    const buckets = [];
    const bucketByKey = new Map();
    for (let d = 0; d < spanDays; d++) {
      const date = addCalendarDays(dateRange.start, d);
      for (let h = 0; h < 24; h++) {
        const hh = String(h).padStart(2, "0");
        const label = spanDays === 1 ? hh : `${date.slice(5)} ${hh}`;
        const b = createUsageBucket({ hour: h, date, label });
        buckets.push(b);
        bucketByKey.set(`${date}:${h}`, b);
      }
    }
    for (const t of filteredTurns) {
      const h = parseTurnHour(t, timeZone);
      const b = bucketByKey.get(`${t.localDate}:${h}`);
      if (b) accumulateTurnIntoBucket(b, t);
    }
    const finalized = buckets.map((b) => {
      const f = finalizeUsageBucket(b);
      return { ...f, hasData: f.turns > 0 };
    });
    let peakIndex = -1;
    let peakVal = 0;
    let sumIn = 0;
    let sumCacheRead = 0;
    let sumCacheSavedUsd = 0;
    for (let i = 0; i < finalized.length; i++) {
      sumIn += finalized[i].inputTokens || 0;
      sumCacheRead += finalized[i].cacheReadTokens || 0;
      sumCacheSavedUsd += finalized[i].cacheSavedUsd || 0;
      if (finalized[i].totalTokens > peakVal) {
        peakVal = finalized[i].totalTokens;
        peakIndex = i;
      }
    }
    const promptDenom = sumIn + sumCacheRead;
    return {
      mode: "hourly",
      granularityLabel: spanDays === 1 ? "24小时分时" : `${spanDays}天分时`,
      buckets: finalized,
      peakIndex,
      streakDays,
      activeDaysCount,
      maxDayTokens,
      cacheHitRate: promptDenom > 0 ? sumCacheRead / promptDenom : 0,
      hasPromptTokens: promptDenom > 0,
      cacheSavedUsd: Number(sumCacheSavedUsd.toFixed(4)),
    };
  }

  if (spanDays <= 90) {
    const buckets = new Map();
    let cur = dateRange.start;
    for (let i = 0; i < 90 && cur <= dateRange.end; i++) {
      buckets.set(cur, createUsageBucket({ date: cur, label: cur.slice(5) }));
      cur = addCalendarDays(cur, 1);
    }
    for (const t of filteredTurns) {
      const b = buckets.get(t.localDate);
      if (b) accumulateTurnIntoBucket(b, t);
    }
    const finalized = [...buckets.values()].map((b) => {
      const f = finalizeUsageBucket(b);
      return { ...f, hasData: f.turns > 0 };
    });
    let peakIndex = -1;
    let peakVal = 0;
    let sumIn = 0;
    let sumCacheRead = 0;
    let sumCacheSavedUsd = 0;
    for (let i = 0; i < finalized.length; i++) {
      sumIn += finalized[i].inputTokens || 0;
      sumCacheRead += finalized[i].cacheReadTokens || 0;
      sumCacheSavedUsd += finalized[i].cacheSavedUsd || 0;
      if (finalized[i].totalTokens > peakVal) {
        peakVal = finalized[i].totalTokens;
        peakIndex = i;
      }
    }
    const promptDenom = sumIn + sumCacheRead;
    return {
      mode: "daily",
      granularityLabel: dateRange.range === "90d" ? "近 3 个月趋势" : `${finalized.length}天趋势`,
      buckets: finalized,
      peakIndex,
      streakDays,
      activeDaysCount,
      maxDayTokens,
      cacheHitRate: promptDenom > 0 ? sumCacheRead / promptDenom : 0,
      hasPromptTokens: promptDenom > 0,
      cacheSavedUsd: Number(sumCacheSavedUsd.toFixed(4)),
    };
  }

  // > 90d -> calendar heatmap (up to 53 weeks ending on dateRange.end's week)
  const endDate = isValidYmd(dateRange.end) ? dateRange.end : todayStr;
  const endMonday = addCalendarDays(endDate, -weekdayMon0(endDate));
  const desiredWeeks = Math.min(53, Math.max(12, Math.ceil(spanDays / 7)));
  const startDay = addCalendarDays(endMonday, -(desiredWeeks - 1) * 7);
  const totalCells = desiredWeeks * 7;

  const byDay = new Map();
  for (const t of filteredTurns) {
    if (!isValidYmd(t.localDate) || t.localDate < startDay || t.localDate > endDate) continue;
    let rec = byDay.get(t.localDate);
    if (!rec) {
      rec = {
        totalTokens: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheSavedUsd: 0,
        costUsd: 0,
        turns: 0,
        sessionSet: new Set(),
      };
      byDay.set(t.localDate, rec);
    }
    rec.totalTokens += t.totalTokens || 0;
    rec.inputTokens += t.inputTokens || 0;
    rec.cacheReadTokens += t.cacheReadTokens || 0;
    rec.cacheSavedUsd += t.cacheSavedUsd || 0;
    rec.costUsd += t.costUsd || 0;
    rec.turns += 1;
    rec.sessionSet.add(t.rootConversationId);
  }

  let heatmapMax = 0;
  for (const d of byDay.values()) {
    if (d.totalTokens > heatmapMax) heatmapMax = d.totalTokens;
  }

  const cells = [];
  let peakIndex = -1;
  let peakVal = 0;
  let sumIn = 0;
  let sumCacheRead = 0;
  let sumCacheSavedUsd = 0;
  for (let i = 0; i < totalCells; i++) {
    const date = addCalendarDays(startDay, i);
    const weekIdx = Math.floor(i / 7);
    const weekday = i % 7;
    const isFuture = date > todayStr || date > endDate;
    const rec = !isFuture ? byDay.get(date) : null;
    const totalTokens = rec ? rec.totalTokens : 0;
    const inputTokens = rec ? rec.inputTokens : 0;
    const cacheReadTokens = rec ? rec.cacheReadTokens : 0;
    const cacheSavedUsd = rec ? Number(rec.cacheSavedUsd.toFixed(4)) : 0;
    const cellPromptDenom = inputTokens + cacheReadTokens;
    sumIn += inputTokens;
    sumCacheRead += cacheReadTokens;
    sumCacheSavedUsd += cacheSavedUsd;
    const costUsd = rec ? Number(rec.costUsd.toFixed(4)) : 0;
    const turns = rec ? rec.turns : 0;
    const sessions = rec ? rec.sessionSet.size : 0;
    const level =
      totalTokens <= 0 || heatmapMax <= 0
        ? 0
        : Math.min(4, Math.max(1, Math.ceil((totalTokens / heatmapMax) * 4)));
    let monthLabel = "";
    if (i === 0 || date.endsWith("-01")) {
      monthLabel = `${Number.parseInt(date.slice(5, 7), 10)}月`;
    }
    if (totalTokens > peakVal) {
      peakVal = totalTokens;
      peakIndex = i;
    }
    cells.push({
      date,
      label: date.slice(5),
      weekday,
      weekIdx,
      monthLabel,
      totalTokens,
      inputTokens,
      cacheReadTokens,
      cacheSavedUsd,
      cacheRate: cellPromptDenom > 0 ? cacheReadTokens / cellPromptDenom : 0,
      hasPromptTokens: cellPromptDenom > 0,
      costUsd,
      sessions,
      turns,
      level,
      hasData: turns > 0,
      isFuture,
    });
  }

  const totalPromptDenom = sumIn + sumCacheRead;
  return {
    mode: "heatmap",
    granularityLabel: `${desiredWeeks}周热力图`,
    buckets: cells,
    peakIndex,
    streakDays,
    activeDaysCount,
    maxDayTokens: Math.max(maxDayTokens, heatmapMax),
    cacheHitRate: totalPromptDenom > 0 ? sumCacheRead / totalPromptDenom : 0,
    hasPromptTokens: totalPromptDenom > 0,
    cacheSavedUsd: Number(sumCacheSavedUsd.toFixed(4)),
  };
}

function detectCompressedTurnSet(turns) {
  const byConv = new Map();
  for (const t of turns) {
    let arr = byConv.get(t.conversationId);
    if (!arr) {
      arr = [];
      byConv.set(t.conversationId, arr);
    }
    arr.push(t);
  }
  const compressedSet = new Set();
  for (const arr of byConv.values()) {
    arr.sort((a, b) => a.createdAtMs - b.createdAtMs || a.stepIndex - b.stepIndex);
    let prevCtx;
    for (const t of arr) {
      const ctx = (t.inputTokens || 0) + (t.cacheReadTokens || 0);
      if (prevCtx !== undefined && prevCtx > 20_000 && ctx < prevCtx * 0.72) {
        compressedSet.add(t);
      }
      prevCtx = ctx;
    }
  }
  return compressedSet;
}

function buildStepDetails(turns, limit = 500, snapshot = null, explicitDbMetrics = null) {
  const sorted = [...turns].sort(
    (a, b) => b.createdAtMs - a.createdAtMs || b.stepIndex - a.stepIndex
  );
  const topTurns = sorted.slice(0, limit);
  const targetConvIds = new Set();
  for (const t of topTurns) {
    targetConvIds.add(t.conversationId);
  }
  const relevantTurns =
    targetConvIds.size > 0 && topTurns.length < turns.length
      ? turns.filter((t) => targetConvIds.has(t.conversationId))
      : turns;
  const compressedSet = detectCompressedTurnSet(relevantTurns);
  const antigravityDir = snapshot?.antigravityDir || DEFAULT_ANTIGRAVITY_DIR;
  const dbMetricsByRoot = new Map();
  const getDbMetricsForTurn = (t) => {
    if (explicitDbMetrics) return explicitDbMetrics;
    const rootId = t.rootConversationId || t.conversationId;
    if (!rootId || !snapshot) return null;
    if (!dbMetricsByRoot.has(rootId)) {
      dbMetricsByRoot.set(rootId, getSnapshotDbMetrics(rootId, snapshot, antigravityDir));
    }
    return dbMetricsByRoot.get(rootId);
  };
  return topTurns.map((t) => {
    const info = resolveModelInfo(t.model);
    const inputTokens = Math.max(0, Number(t.inputTokens) || 0);
    const cacheReadTokens = Math.max(0, Number(t.cacheReadTokens) || 0);
    const outputTokens = Math.max(0, Number(t.outputTokens) || 0);
    const thinkingTokens = Math.max(0, Number(t.thinkingTokens) || 0);
    const textOutputTokens =
      t.textOutputTokens !== undefined
        ? Math.max(0, Number(t.textOutputTokens) || 0)
        : Math.max(0, outputTokens - thinkingTokens);
    const totalTokens = Math.max(0, Number(t.totalTokens) || inputTokens + cacheReadTokens + outputTokens);
    const promptTokens = inputTokens + cacheReadTokens;
    const usedTokens =
      promptTokens > 0
        ? promptTokens
        : Number(t.contextUsed) > 0
          ? Number(t.contextUsed)
          : 0;
    const dbMetrics = Number(t.contextLimit) > 0 ? null : getDbMetricsForTurn(t);
    const limitTokens =
      (Number(t.contextLimit) > 0 ? Number(t.contextLimit) : null) ||
      (dbMetrics?.hasExplicitLimit && Number(dbMetrics.limitTokens) > 0
        ? Number(dbMetrics.limitTokens)
        : null) ||
      info.contextWindow ||
      1_000_000;
    const cacheHitPct =
      promptTokens > 0 ? Number(((cacheReadTokens / promptTokens) * 100).toFixed(1)) : 0;
    const ttftSec = Number(Math.max(0, Number(t.ttftSec) || 0).toFixed(2));
    const streamingSec = Number(Math.max(0, Number(t.streamingSec) || 0).toFixed(2));
    const toolTimeSec = Number((sumMergedIntervalsMs(t.toolIntervalsMs) / 1000).toFixed(2));
    const activeTimeSec =
      t.source === "sqlite"
        ? Number((ttftSec + streamingSec + toolTimeSec).toFixed(2))
        : Number(Math.max(0, Number(t.turnDurationSec) || 0).toFixed(2));
    const decodeTps = computeValidDecodeTps(t);
    const costUsd = Number((Number(t.costUsd) || 0).toFixed(4));
    const compressed = compressedSet.has(t);

    const anomalies = [];
    if (ttftSec >= 18) anomalies.push("slow_ttft");
    if (usedTokens >= 10_000 && cacheHitPct < 50) anomalies.push("low_cache");
    if (costUsd >= 0.5) anomalies.push("high_cost");
    if (usedTokens >= 200_000) anomalies.push("long_ctx");
    if (compressed) anomalies.push("compressed");

    const convRecord = snapshot?.conversations?.get(t.conversationId);
    const summaryRec = snapshot?.summaryById?.get(t.conversationId);
    const isSubagent = Boolean(
      t.isSubagent ||
      (t.conversationId && t.rootConversationId && t.conversationId !== t.rootConversationId)
    );
    const agentName =
      (typeof t.agentName === "string" && t.agentName.trim()) ||
      (typeof convRecord?.agentName === "string" && convRecord.agentName.trim()) ||
      (typeof summaryRec?.agentName === "string" && summaryRec.agentName.trim()) ||
      "";

    return {
      id: `${t.conversationId}:${t.stepIndex}`,
      timestamp: t.createdAtMs > 0 ? new Date(t.createdAtMs).toISOString() : t.timeStr,
      timeStr: t.timeStr,
      createdAtMs: t.createdAtMs,
      convId: t.conversationId,
      rootConversationId: t.rootConversationId,
      convTitle: t.conversationTitle,
      isSubagent,
      agentName,
      workspace: t.workspace || "default-workspace",
      clientSource: t.clientSource || "unknown",
      model: info.id,
      modelDisplay: info.displayName,
      pool: info.poolId,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      thinkingTokens,
      textOutputTokens,
      hasThinkingSplit: t.hasThinkingSplit === true || thinkingTokens > 0,
      totalTokens,
      usedTokens,
      limitTokens,
      costUsd,
      ttftSec,
      streamingSec,
      toolTimeSec,
      activeTimeSec,
      decodeTps,
      cacheHitPct,
      tools: Array.isArray(t.tools) ? t.tools : [],
      anomalies,
      compressed,
    };
  });
}

function buildActiveTree(snapshot, activeConv, nowMs) {
  const convMap = new Map();
  for (const [cid, conv] of snapshot.conversations.entries()) {
    if (!conv?.isArchived) convMap.set(cid, conv);
  }
  const childrenMap = new Map();

  for (const conv of convMap.values()) {
    let parentId = conv.parentConversationId;
    if (!parentId && conv.isSubagent && conv.rootConversationId && conv.rootConversationId !== conv.conversationId) {
      parentId = conv.rootConversationId;
    }
    if (parentId && parentId !== conv.conversationId && convMap.has(parentId)) {
      let arr = childrenMap.get(parentId);
      if (!arr) {
        arr = [];
        childrenMap.set(parentId, arr);
      }
      arr.push(conv);
    }
  }

  const rootCandidates = [];
  for (const conv of convMap.values()) {
    if (conv.rootConversationId === conv.conversationId || !conv.isSubagent) {
      rootCandidates.push(conv);
    }
  }

  const activeRootId = activeConv ? (activeConv.rootConversationId || activeConv.conversationId) : null;
  const isConvLive = (c) => {
    const tMs = Math.max(c.lastStepMs || 0, c.lastModifiedMs || 0);
    return (
      c.status === "CASCADE_RUN_STATUS_RUNNING" &&
      !c.killed &&
      tMs > 0 &&
      nowMs - tMs < 300_000
    );
  };

  const hasLiveDescendant = (rootId, visited = new Set()) => {
    if (visited.has(rootId)) return false;
    visited.add(rootId);
    const c = convMap.get(rootId);
    if (c && isConvLive(c)) return true;
    const kids = childrenMap.get(rootId) || [];
    for (const k of kids) {
      if (hasLiveDescendant(k.conversationId, visited)) return true;
    }
    return false;
  };

  const buildNode = (conv, visited = new Set()) => {
    visited.add(conv.conversationId);
    const turns = Array.isArray(conv.turns) ? conv.turns : [];
    let nodeTokens = 0;
    let nodeInputTokens = 0;
    let nodeCacheReadTokens = 0;
    let nodeCacheSavedUsd = 0;
    let nodeCostUsd = 0;
    let firstTurnMs = 0;
    let latestModel = "unknown";
    for (const t of turns) {
      nodeTokens += t.totalTokens || 0;
      nodeInputTokens += t.inputTokens || 0;
      nodeCacheReadTokens += t.cacheReadTokens || 0;
      nodeCacheSavedUsd += t.cacheSavedUsd || 0;
      nodeCostUsd += t.costUsd || 0;
      if (t.createdAtMs > 0 && (firstTurnMs === 0 || t.createdAtMs < firstTurnMs)) {
        firstTurnMs = t.createdAtMs;
      }
      if (t.model && t.model !== "unknown") latestModel = t.model;
    }
    const nodeDenom = nodeInputTokens + nodeCacheReadTokens;
    const mInfo = resolveModelInfo(latestModel);
    const lastActiveMs = Math.max(conv.lastStepMs || 0, conv.lastModifiedMs || 0);
    const startMs = firstTurnMs || lastActiveMs || nowMs;
    const isActive = isConvLive(conv);
    const kids = (childrenMap.get(conv.conversationId) || [])
      .filter((k) => !visited.has(k.conversationId))
      .map((k) => buildNode(k, new Set(visited)))
      .sort((a, b) => Number(b.isActive) - Number(a.isActive) || b.lastActiveMs - a.lastActiveMs);

    return {
      conversationId: conv.conversationId,
      title: conv.title || conv.agentName || conv.firstUserPrompt || conv.conversationId.slice(0, 8),
      agentName: conv.agentName || (conv.isSubagent ? "subagent" : "main"),
      isSubagent: Boolean(conv.isSubagent),
      status: conv.status || (isActive ? "RUNNING" : "IDLE"),
      isActive,
      model: mInfo.id,
      modelDisplay: mInfo.displayName,
      tokens: nodeTokens,
      inputTokens: nodeInputTokens,
      cacheReadTokens: nodeCacheReadTokens,
      cacheSavedUsd: Number(nodeCacheSavedUsd.toFixed(4)),
      cacheRate: nodeDenom > 0 ? nodeCacheReadTokens / nodeDenom : 0,
      hasPromptTokens: nodeDenom > 0,
      costUsd: Number(nodeCostUsd.toFixed(4)),
      turns: turns.length,
      startedAtMs: startMs,
      lastActiveMs,
      elapsedSec: Math.max(0, Math.round((nowMs - startMs) / 1000)),
      children: kids,
    };
  };

  const recentRoots = rootCandidates
    .filter((c) => {
      if (c.conversationId === activeRootId) return true;
      if (hasLiveDescendant(c.conversationId)) return true;
      const tMs = Math.max(c.lastStepMs || 0, c.lastModifiedMs || 0);
      return tMs > 0 && nowMs - tMs <= 30 * 60_000;
    })
    .sort((a, b) => {
      const aLive = Number(hasLiveDescendant(a.conversationId));
      const bLive = Number(hasLiveDescendant(b.conversationId));
      if (aLive !== bLive) return bLive - aLive;
      return (b.lastModifiedMs || 0) - (a.lastModifiedMs || 0);
    })
    .slice(0, 5);

  return recentRoots.map((r) => buildNode(r));
}

function buildLiveTelemetry(snapshot, nowMs, antigravityDir) {
  const convList = [...snapshot.conversations.values()].filter((c) => !c.isArchived);
  const runningConvs = convList
    .filter((c) => c.status === "CASCADE_RUN_STATUS_RUNNING" && !c.killed)
    .sort((a, b) => b.lastModifiedMs - a.lastModifiedMs);
  const recentConvs = [...convList]
    .filter((c) => c.turns.length > 0 || c.lastStepMs > 0)
    .sort((a, b) => b.lastStepMs - a.lastStepMs || b.lastModifiedMs - a.lastModifiedMs);

  const activeConv =
    runningConvs.find((c) => c.turns.length > 0 || c.lastStepMs > 0) ||
    runningConvs[0] ||
    recentConvs[0] ||
    null;

  const activeAgeMs = activeConv
    ? Math.max(0, nowMs - Math.max(activeConv.lastStepMs || 0, activeConv.lastModifiedMs || 0))
    : Infinity;
  const isActive = Boolean(
    activeConv && activeConv.status === "CASCADE_RUN_STATUS_RUNNING" && !activeConv.killed && activeAgeMs < 300_000
  );

  const currentSessionId = activeConv ? (activeConv.rootConversationId || activeConv.conversationId) : null;
  const currentSessionTitle = activeConv?.rootTitle || activeConv?.title || "Antigravity";
  const sessionTurns = currentSessionId
    ? snapshot.allTurns
        .filter((t) => t.rootConversationId === currentSessionId || t.conversationId === currentSessionId)
        .sort((a, b) => a.createdAtMs - b.createdAtMs || a.stepIndex - b.stepIndex)
    : [];

  let latestModelTurn = null;
  for (let i = sessionTurns.length - 1; i >= 0; i--) {
    if (sessionTurns[i].model && sessionTurns[i].model !== "unknown") {
      latestModelTurn = sessionTurns[i];
      break;
    }
  }
  if (!latestModelTurn && snapshot.allTurns.length > 0) {
    for (let i = snapshot.allTurns.length - 1; i >= 0; i--) {
      if (snapshot.allTurns[i].model && snapshot.allTurns[i].model !== "unknown") {
        latestModelTurn = snapshot.allTurns[i];
        break;
      }
    }
  }

  const currentModel = latestModelTurn?.model || "gemini-4-neon-xhigh";
  const currentModelInfo = resolveModelInfo(currentModel);
  const dbMetrics = currentSessionId
    ? getSnapshotDbMetrics(currentSessionId, snapshot, antigravityDir)
    : activeConv
      ? getSnapshotDbMetrics(activeConv.conversationId, snapshot, antigravityDir)
      : null;

  let currentSessionCostUsd = 0;
  let currentSessionInputTokens = 0;
  let currentSessionCacheReadTokens = 0;
  let currentSessionCacheSavedUsd = 0;
  let lastTurnCacheHitRate = null;
  let lastTtftSec = 0;
  let sumTtft = 0;
  let ttftCnt = 0;
  let lastTurnTps = 0;
  let fallbackTurnTps = 0;
  let compressedAt = null;
  let prevCtx;

  for (const t of sessionTurns) {
    currentSessionCostUsd += t.costUsd || 0;
    currentSessionInputTokens += t.inputTokens || 0;
    currentSessionCacheReadTokens += t.cacheReadTokens || 0;
    currentSessionCacheSavedUsd += t.cacheSavedUsd || 0;
    const turnPrompt = (t.inputTokens || 0) + (t.cacheReadTokens || 0);
    if (turnPrompt > 0) {
      lastTurnCacheHitRate = (t.cacheReadTokens || 0) / turnPrompt;
    }
    const tps = computeValidDecodeTps(t);
    if (tps !== null) {
      lastTurnTps = tps;
    } else {
      const fbTps = computeValidDecodeTps(t, { allowFallback: true });
      if (fbTps !== null) fallbackTurnTps = fbTps;
    }
    if ((t.ttftSec || 0) > 0) {
      lastTtftSec = t.ttftSec;
      sumTtft += t.ttftSec;
      ttftCnt += 1;
    }
    if (t.conversationId === currentSessionId) {
      const ctx = (t.inputTokens || 0) + (t.cacheReadTokens || 0);
      if (prevCtx !== undefined && prevCtx > 20_000 && ctx < prevCtx * 0.72 && t.createdAtMs > 0) {
        compressedAt = new Date(t.createdAtMs).toISOString();
      }
      prevCtx = ctx;
    }
  }
  if (!lastTurnTps && fallbackTurnTps > 0) {
    lastTurnTps = fallbackTurnTps;
  }
  const sessionPromptDenom = currentSessionInputTokens + currentSessionCacheReadTokens;
  const currentSessionCacheHitRate =
    sessionPromptDenom > 0 ? currentSessionCacheReadTokens / sessionPromptDenom : null;

  const sortedGlobalTurns = getSnapshotSortedTurns(snapshot);
  if (!lastTurnTps) {
    for (let i = sortedGlobalTurns.length - 1; i >= 0; i--) {
      const tps = computeValidDecodeTps(sortedGlobalTurns[i]);
      if (tps !== null) {
        lastTurnTps = tps;
        break;
      }
    }
  }
  if (!lastTurnTps) {
    for (let i = sortedGlobalTurns.length - 1; i >= 0; i--) {
      const tps = computeValidDecodeTps(sortedGlobalTurns[i], { allowFallback: true });
      if (tps !== null) {
        lastTurnTps = tps;
        break;
      }
    }
  }

  const tokPerSec = Number((lastTurnTps || 0).toFixed(1));
  const sessionMainTurns = sessionTurns.filter((t) => !t.isSubagent);
  const sessionMainModelTurns = sessionMainTurns.filter(
    (t) => resolveModelInfo(t.model).displayName === currentModelInfo.displayName
  );
  const avgTokPerSec =
    computeCleanAggregateDecodeTps(sessionMainModelTurns) ||
    computeCleanAggregateDecodeTps(sessionMainTurns) ||
    tokPerSec;
  const avgTtftSec = ttftCnt > 0 ? Number((sumTtft / ttftCnt).toFixed(2)) : Number(lastTtftSec.toFixed(2));

  const limitTokens = resolveEffectiveContextWindow(dbMetrics, currentModelInfo);
  const usedTokens =
    dbMetrics?.usedTokens ||
    (latestModelTurn ? (latestModelTurn.inputTokens || 0) + (latestModelTurn.cacheReadTokens || 0) : 0);
  const pct =
    limitTokens > 0 && usedTokens > 0
      ? Number(Math.min(100, (usedTokens / limitTokens) * 100).toFixed(1))
      : dbMetrics?.contextPct || 0;

  const breakdown = dbMetrics?.composition || {
    system: 0,
    injected: 0,
    tools: 0,
    model: 0,
    user: 0,
  };

  const recentGlobalTurns = sortedGlobalTurns.slice(-16);
  const validTpsSparkline = [];
  for (let i = sortedGlobalTurns.length - 1; i >= 0 && validTpsSparkline.length < 16; i--) {
    const tps = computeValidDecodeTps(sortedGlobalTurns[i]);
    if (tps !== null) validTpsSparkline.push(tps);
  }
  if (validTpsSparkline.length === 0) {
    for (let i = sortedGlobalTurns.length - 1; i >= 0 && validTpsSparkline.length < 16; i--) {
      const tps = computeValidDecodeTps(sortedGlobalTurns[i], { allowFallback: true });
      if (tps !== null) validTpsSparkline.push(tps);
    }
  }
  validTpsSparkline.reverse();

  const cacheHitSparkline = [];
  for (const t of recentGlobalTurns) {
    const pTok = (Number(t.inputTokens) || 0) + (Number(t.cacheReadTokens) || 0);
    if (pTok > 0) {
      cacheHitSparkline.push(Number((((Number(t.cacheReadTokens) || 0) / pTok) * 100).toFixed(1)));
    }
  }

  const sparklines = {
    tokPerSec: validTpsSparkline,
    ttftSec: recentGlobalTurns.map((t) => Number(Math.max(0, Number(t.ttftSec) || 0).toFixed(2))),
    costUsd: recentGlobalTurns.map((t) => Number(Math.max(0, Number(t.costUsd) || 0).toFixed(4))),
    tokens: recentGlobalTurns.map((t) => Math.max(0, Number(t.totalTokens) || 0)),
    cacheHitPct: cacheHitSparkline,
  };

  const runningInfo = buildRunningSessions(snapshot, nowMs, antigravityDir);
  return {
    updatedAt: new Date(nowMs).toISOString(),
    isActive,
    currentSessionId,
    currentSessionTitle,
    currentModel: currentModelInfo.id,
    currentModelDisplay: currentModelInfo.displayName,
    tokPerSec,
    avgTokPerSec,
    lastTtftSec: Number(lastTtftSec.toFixed(2)),
    avgTtftSec,
    lastTurnCacheHitRate,
    currentSessionCacheHitRate,
    currentSessionInputTokens,
    currentSessionCacheReadTokens,
    currentSessionCacheSavedUsd: Number(currentSessionCacheSavedUsd.toFixed(4)),
    currentSessionCostUsd: Number(currentSessionCostUsd.toFixed(4)),
    currentSessionTurns: sessionTurns.length,
    runningSessions: runningInfo.runningSessions,
    runningCount: runningInfo.runningCount,
    poolActiveCounts: runningInfo.poolActiveCounts,
    context: {
      usedTokens,
      limitTokens,
      pct,
      compressedAt,
      breakdown: {
        system: breakdown.system || 0,
        injected: breakdown.injected || 0,
        tools: breakdown.tools || 0,
        model: breakdown.model || 0,
        user: breakdown.user || 0,
      },
    },
    activeTree: buildActiveTree(snapshot, activeConv, nowMs),
    sparklines,
  };
}

/**
 * Build doctor diagnostics summary for /api/analytics and /api/doctor.
 */
export function buildDoctorInfo(snapshot, pools = [], options = {}) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const timeZone = options.timeZone || snapshot?.timeZone || getDefaultTimeZone();
  const configDir = snapshot?.configDir || options.configDir || DEFAULT_CONFIG_DIR;
  const antigravityDir = snapshot?.antigravityDir || options.antigravityDir || DEFAULT_ANTIGRAVITY_DIR;
  const sqlite = getConvDbHealth();

  let quotaAnchorAgeMs = null;
  let quotaStale = false;
  for (const p of pools) {
    if (p?.trustMeta?.anchorAgeMs != null && Number.isFinite(p.trustMeta.anchorAgeMs)) {
      quotaAnchorAgeMs =
        quotaAnchorAgeMs === null
          ? p.trustMeta.anchorAgeMs
          : Math.max(quotaAnchorAgeMs, p.trustMeta.anchorAgeMs);
    }
    if (p?.trustMeta?.isStale) quotaStale = true;
  }
  if (quotaAnchorAgeMs === null) {
    const qCfg = loadQuotaConfig(configDir);
    for (const poolCfg of Object.values(qCfg?.pools || {})) {
      for (const winKey of ["fiveHour", "weekly"]) {
        const anchorAt = poolCfg?.[winKey]?.anchorAt;
        if (anchorAt) {
          const age = Math.max(0, nowMs - Date.parse(anchorAt));
          if (Number.isFinite(age)) {
            quotaAnchorAgeMs = quotaAnchorAgeMs === null ? age : Math.max(quotaAnchorAgeMs, age);
            if (age >= STALE_CALIBRATION_MS) quotaStale = true;
          }
        }
      }
    }
  }

  return {
    version: "3.6.0",
    pricingVersion: PRICING_VERSION,
    sqlite,
    quotaAnchorAgeMs,
    quotaStale,
    totalConversations: snapshot?.conversations?.size || 0,
    liveConversations: snapshot?.liveConversationsCount ?? (snapshot?.conversations?.size || 0),
    archivedConversations: snapshot?.archivedConversationsCount || 0,
    historyArchive: {
      enabled: Boolean(snapshot?.historyArchiveMeta?.enabled),
      dbPath: snapshot?.historyArchiveMeta?.dbPath || null,
      archivedCount: snapshot?.archivedConversationsCount || 0,
      storedTotal: snapshot?.historyArchiveMeta?.storedTotal || 0,
    },
    totalTurns: snapshot?.allTurns?.length || 0,
    configDir,
    antigravityDir,
    midnightCacheDate: sqlite?.cacheDate || formatLocalDate(nowMs, timeZone),
  };
}

/**
 * Compute overview, per-model, or per-session analytics for the requested time window, filters, and pagination.
 */
export function computeAnalytics(query = {}, options = {}) {
  const snapshot = options.snapshot || loadTelemetrySnapshot(options);
  const timeZone = options.timeZone || snapshot.timeZone || getDefaultTimeZone();
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const configDir = snapshot.configDir || options.configDir || DEFAULT_CONFIG_DIR;
  const passiveForwardOpts = {
    ...(options.appStoragePath !== undefined ? { appStoragePath: options.appStoragePath } : {}),
    ...(options.accountKey !== undefined ? { accountKey: options.accountKey } : {}),
    ...(options.detectAccount !== undefined ? { detectAccount: options.detectAccount } : {}),
    ...(options.mgyCalibrationPath !== undefined ? { mgyCalibrationPath: options.mgyCalibrationPath } : {}),
    ...(options.mgySync !== undefined ? { mgySync: options.mgySync } : {}),
  };
  maybeRefreshDynamicPricingAsync(configDir, { noNetwork: Boolean(options.noNetwork) });
  const pools = resolveEffectivePoolsWithPassiveSync(options.pools, snapshot, configDir, nowMs, passiveForwardOpts);
  const anomKey = `${configDir}:anomalies`;
  const anomEval = evaluateQuotaDropAnomaly(pools, poolAnomalyStateMap.get(anomKey) || {}, { nowMs });
  poolAnomalyStateMap.set(anomKey, anomEval.nextState);
  const quota = buildQuotaSummaryObject(pools, {
    passiveGemini5hAnchor: snapshot?.latestSwarmGemini5hQuota || null,
    passiveClaude5hAnchor: snapshot?.latestSwarmClaude5hQuota || null,
    configDir,
    allTurns: snapshot?.allTurns,
    nowMs,
    anomalies: anomEval.anomalies,
    bonusResets: anomEval.bonusResets,
    ...passiveForwardOpts,
  });
  const antigravityDir = snapshot.antigravityDir || options.antigravityDir || DEFAULT_ANTIGRAVITY_DIR;

  const allTurns =
    timeZone !== snapshot.timeZone
      ? reprojectTurnsToTimeZone(snapshot.allTurns, timeZone)
      : snapshot.allTurns;

  const view =
    query.view === "model" ? "model" : query.view === "session" ? "session" : "overview";
  const dayFilter = isValidYmd(query.day) ? query.day : null;
  const dateRange = dayFilter
    ? { range: "custom", start: dayFilter, end: dayFilter }
    : resolveDateRange(query.range || "today", {
        from: query.from,
        to: query.to,
        nowMs,
        timeZone,
        allTurns,
      });

  const pageSize = Math.min(100, Math.max(1, Number.parseInt(query.pageSize, 10) || 10));
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const toolFilter = typeof query.tool === "string" && query.tool.trim() ? query.tool.trim() : null;
  const skillFilter = typeof query.skill === "string" && query.skill.trim() ? query.skill.trim() : null;
  const commandFilter = typeof query.command === "string" && query.command.trim() ? query.command.trim() : null;
  const workspaceFilter = typeof query.workspace === "string" && query.workspace.trim() ? query.workspace.trim() : null;
  const rawClientSource = typeof query.clientSource === "string" ? query.clientSource.trim().toLowerCase() : "";
  const clientSourceFilter = ["app", "ide", "cli", "unknown"].includes(rawClientSource) ? rawClientSource : null;
  const rawPool = typeof query.pool === "string" ? query.pool.trim() : "";
  const poolFilter = ["gemini", "claudeGpt"].includes(rawPool) ? rawPool : null;
  const stepModelFilter =
    typeof query.stepModel === "string" && query.stepModel.trim() ? query.stepModel.trim() : null;
  const searchQuery = typeof query.q === "string" ? query.q.trim() : "";
  const sortMode = ["cost", "recent", "tokens", "context"].includes(query.sort) ? query.sort : "recent";
  const rawTabScope = typeof query.tabScope === "string" ? query.tabScope.trim() : "";
  const tabScope = ["live", "analytics", "steps", "loess", "settings"].includes(rawTabScope)
    ? rawTabScope
    : null;
  const pricingTable = snapshot.pricingTable || loadDisplayPricingTable(snapshot.configDir || DEFAULT_CONFIG_DIR);
  const liveBucket = Math.floor(nowMs / 2000);
  const liveBase = getSnapshotMemo(snapshot, `live:${antigravityDir}:${liveBucket}`, () =>
    buildLiveTelemetry(snapshot, nowMs, antigravityDir)
  );
  const live = { ...liveBase, updatedAt: new Date(nowMs).toISOString() };
  const doctor = buildDoctorInfo(snapshot, pools, { nowMs, timeZone, antigravityDir });
  const activeModelInfo = resolveModelInfo(live.currentModel || "gemini-4-neon-xhigh");
  const fallbackPoolId = activeModelInfo.poolId === "claudeGpt" ? "claudeGpt" : "gemini";
  const activePoolId = resolveStableActivePoolId(live.poolActiveCounts, fallbackPoolId);
  const possibleAccountSwitchOrReset = pools.some((p) => Boolean(p?.possibleAccountSwitchOrReset));

  const rangedTurns =
    dateRange.range === "all" && !dayFilter
      ? allTurns
      : allTurns.filter(
          (t) => t.localDate >= dateRange.start && t.localDate <= dateRange.end
        );

  if (view === "session") {
    const requestedSession =
      typeof query.session === "string" && query.session.trim() ? query.session.trim() : "";
    const sessionTurnsAll = allTurns
      .filter((t) => t.rootConversationId === requestedSession || t.conversationId === requestedSession)
      .sort((a, b) => a.createdAtMs - b.createdAtMs || a.stepIndex - b.stepIndex);

    const rootConv = snapshot.conversations.get(requestedSession);
    const dbMetrics = getSnapshotDbMetrics(requestedSession, snapshot, antigravityDir);
    const { kpi, topTools } = summarizeTurns(sessionTurnsAll);
    const filteredTurns = toolFilter
      ? sessionTurnsAll.filter((t) => t.tools.includes(toolFilter))
      : sessionTurnsAll;

    const rootOnlyTurns = sessionTurnsAll.filter((t) => t.conversationId === requestedSession);
    const timelineSource = rootOnlyTurns.length > 0 ? rootOnlyTurns : sessionTurnsAll;

    const prevCtxByConv = new Map();
    const timeline = timelineSource.map((t, idx) => {
      const info = resolveModelInfo(t.model);
      const contextTokens = t.inputTokens + t.cacheReadTokens;
      const prevCtx = prevCtxByConv.get(t.conversationId);
      const deltaTokens = prevCtx === undefined ? contextTokens : contextTokens - prevCtx;
      const compacted = prevCtx !== undefined && prevCtx > 20000 && contextTokens < prevCtx * 0.72;
      prevCtxByConv.set(t.conversationId, contextTokens);
      return {
        idx: idx + 1,
        stepIndex: t.stepIndex,
        time: t.timeStr,
        model: info.id,
        modelDisplay: info.displayName,
        isSubagent: t.isSubagent,
        contextTokens,
        inputTokens: t.inputTokens,
        cacheReadTokens: t.cacheReadTokens,
        outputTokens: t.outputTokens,
        totalTokens: t.totalTokens,
        cacheRate: t.cacheRate,
        deltaTokens,
        compacted,
        tools: t.tools,
      };
    });

    const latestTurn = timelineSource[timelineSource.length - 1] || null;
    const latestInfo = resolveModelInfo(latestTurn?.model || "gemini-4-neon-xhigh");
    const contextLimit = resolveEffectiveContextWindow(dbMetrics, latestInfo);
    const contextUsed =
      dbMetrics?.usedTokens || (latestTurn ? latestTurn.inputTokens + latestTurn.cacheReadTokens : 0);
    const contextPct =
      contextLimit > 0 && contextUsed > 0
        ? Number(Math.min(100, (contextUsed / contextLimit) * 100).toFixed(1))
        : dbMetrics?.contextPct || 0;

    const sessionTimingBase = buildTimingSummary(sessionTurnsAll, { range: "all" });
    const mainAllTurns = sessionTurnsAll.filter((t) => !t.isSubagent);
    const mainModelTurns = mainAllTurns.filter(
      (t) => resolveModelInfo(t.model).displayName === latestInfo.displayName
    );
    const mainDecodeTps =
      computeCleanAggregateDecodeTps(mainModelTurns) ||
      computeCleanAggregateDecodeTps(mainAllTurns);
    const subagentTurns = sessionTurnsAll.filter((t) => t.isSubagent);
    const subagentDecodeTps = computeCleanAggregateDecodeTps(subagentTurns);
    const sessionDecodeTps = mainDecodeTps || sessionTimingBase.decodeTps;
    const sessionTiming = {
      ...sessionTimingBase,
      decodeTps: sessionDecodeTps,
      mainDecodeTps,
      subagentDecodeTps,
    };
    const sessionComposition = dbMetrics?.composition || null;
    const sessionKpi = {
      ...kpi,
      avgTtftSec: sessionTiming.avgTtftSec,
    };

    return {
      view: "session",
      range: dateRange.range,
      dateRange: { start: dateRange.start, end: dateRange.end },
      activePoolId,
      possibleAccountSwitchOrReset,
      costBasis: quota.costBasis,
      account: quota.account,
      pools,
      quota,
      session: {
        conversationId: requestedSession,
        archived: Boolean(
          rootConv?.isArchived ||
            (sessionTurnsAll.length > 0 && sessionTurnsAll.every((t) => t.isArchived))
        ),
        title: rootConv?.rootTitle || sessionTurnsAll[0]?.conversationTitle || requestedSession.slice(0, 8),
        workspace: rootConv?.workspace || sessionTurnsAll[0]?.workspace || "default-workspace",
        primaryModelDisplay: latestInfo.displayName,
        contextUsed,
        contextLimit,
        contextPct,
        composition: sessionComposition,
        contextComposition: sessionComposition,
        totalTokens: sessionKpi.totalTokens,
        mainTurns: sessionKpi.mainTurns,
        subagentTurns: sessionKpi.subagentTurns,
        cacheHitRate: sessionKpi.cacheHitRate,
        cacheRate: sessionKpi.cacheHitRate,
        cacheReadTokens: sessionKpi.cacheReadTokens,
        activeTimeSec: sessionTiming.activeTimeSec,
        activeSec: sessionTiming.activeTimeSec,
        decodeTps: sessionDecodeTps,
        mainDecodeTps,
        subagentDecodeTps,
        compactedCount:
          dbMetrics?.compactedCount || timeline.filter((step) => step.compacted).length,
      },
      kpi: sessionKpi,
      timing: sessionTiming,
      agentSplit: buildAgentSplit(sessionTurnsAll),
      topTools,
      skills: buildActivityItems(sessionTurnsAll, "skills", nowMs, 20),
      commands: buildActivityItems(sessionTurnsAll, "commands", nowMs, 20),
      activeToolFilter: toolFilter,
      timeline,
      calls: buildCallsPage(filteredTurns, page, pageSize),
      cacheRoi: buildCacheRoi(sessionTurnsAll, pricingTable),
      live,
      stepDetails: buildStepDetails(filteredTurns, 500, snapshot, dbMetrics),
      stepDetailsTotal: filteredTurns.length,
      loess: computeMultiModelLoess(filteredTurns),
      doctor,
    };
  }

  if (view === "overview") {
    const todayStr = formatLocalDate(nowMs, timeZone);
    const historyFilterKey = `${antigravityDir}|${workspaceFilter || ""}|${clientSourceFilter || ""}|${poolFilter || ""}|${todayStr}|${timeZone}`;
    const baseFilterKey = `${dateRange.range}|${dateRange.start}|${dateRange.end}|${historyFilterKey}|${skillFilter || ""}|${toolFilter || ""}|${commandFilter || ""}`;
    const rangedFp = fingerprintTurns(rangedTurns);
    const allFp = `${allTurns.length}|${allTurns.length ? allTurns[allTurns.length - 1].createdAtMs : 0}`;
    const parsedSessionLimit = query.sessionLimit !== undefined && query.sessionLimit !== null && query.sessionLimit !== ""
      ? Math.max(0, Math.min(500, Math.round(Number(query.sessionLimit) || 0)))
      : (tabScope === "analytics" || tabScope === "live" ? 8 : 0);
    const loessMetric = ["ttftVsContext", "tpsVsContext", "costVsContext", "cacheHitVsContext"].includes(String(query.loessMetric || ""))
      ? String(query.loessMetric)
      : null;
    const ovPersistKey = `${baseFilterKey}|${tabScope || "all"}|${page}|${pageSize}|${sortMode}|${searchQuery}|${stepModelFilter || ""}|sl:${parsedSessionLimit}|lm:${loessMetric || "all"}`;
    const cachedOv = persistentAnalyticsCache.get(ovPersistKey);
    const isHistoricalRange = dateRange.end < todayStr;
    const cacheMaxAgeMs = isHistoricalRange ? 120_000 : 15_000;

    let ovCore;
    if (
      cachedOv &&
      cachedOv.rangedFp === rangedFp &&
      cachedOv.allFp === allFp &&
      Math.abs(nowMs - cachedOv.nowMs) < cacheMaxAgeMs
    ) {
      ovCore = cachedOv.value;
    } else {
      const workspaceCountMap = new Map();
      const seenRootWs = new Set();
      for (const t of rangedTurns) {
        if (seenRootWs.has(t.rootConversationId)) continue;
        seenRootWs.add(t.rootConversationId);
        const ws = t.workspace || "default-workspace";
        workspaceCountMap.set(ws, (workspaceCountMap.get(ws) || 0) + 1);
      }
      const workspaces = [...workspaceCountMap.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

      const clientSources = buildClientSources(rangedTurns);

      let scopedTurns = rangedTurns;
      if (workspaceFilter) {
        scopedTurns = scopedTurns.filter((t) => (t.workspace || "default-workspace") === workspaceFilter);
      }
      if (clientSourceFilter) {
        scopedTurns = scopedTurns.filter((t) => (t.clientSource || "unknown") === clientSourceFilter);
      }
      if (poolFilter) {
        scopedTurns = scopedTurns.filter((t) => resolveModelInfo(t.model).poolId === poolFilter);
      }

      let baseTurns = scopedTurns;
      if (skillFilter) {
        const matchedRoots = new Set(
          baseTurns.filter((t) => t.skills.includes(skillFilter)).map((t) => t.rootConversationId)
        );
        baseTurns = baseTurns.filter((t) => matchedRoots.has(t.rootConversationId));
      }
      if (toolFilter) {
        baseTurns = baseTurns.filter((t) => t.tools.includes(toolFilter));
      }
      if (commandFilter) {
        baseTurns = baseTurns.filter((t) => t.commands.includes(commandFilter));
      }

      const baseSummary = summarizeTurns(baseTurns);
      const rawKpi = baseSummary.kpi;
      const topTools = baseTurns === scopedTurns ? baseSummary.topTools : summarizeTurns(scopedTurns).topTools;
      const timingSummary = buildTimingSummary(baseTurns, dateRange);

      const cachedHist = persistentHistoryStatsCache.get(historyFilterKey);
      let historyStats;
      if (cachedHist && cachedHist.allFp === allFp) {
        historyStats = cachedHist.value;
      } else {
        let monthlyHistoryTurns = allTurns;
        if (workspaceFilter) {
          monthlyHistoryTurns = monthlyHistoryTurns.filter(
            (t) => (t.workspace || "default-workspace") === workspaceFilter
          );
        }
        if (clientSourceFilter) {
          monthlyHistoryTurns = monthlyHistoryTurns.filter(
            (t) => (t.clientSource || "unknown") === clientSourceFilter
          );
        }
        if (poolFilter) {
          monthlyHistoryTurns = monthlyHistoryTurns.filter(
            (t) => resolveModelInfo(t.model).poolId === poolFilter
          );
        }

        const start30d = addCalendarDays(todayStr, -29);
        const thisMonthPrefix = todayStr.slice(0, 7);
        let todayCostUsd = 0;
        let last30dCostUsd = 0;
        let last30dTokens = 0;
        let last30dTurns = 0;
        let thisMonthCostUsd = 0;
        let thisMonthTokens = 0;
        let thisMonthTurns = 0;
        const todayTurns = [];
        const todaySessionIds = new Set();
        for (const t of monthlyHistoryTurns) {
          if (t.localDate === todayStr) {
            todayCostUsd += t.costUsd || 0;
            todayTurns.push(t);
            if (t.rootConversationId) todaySessionIds.add(t.rootConversationId);
          }
          if (t.localDate >= start30d && t.localDate <= todayStr) {
            last30dCostUsd += t.costUsd || 0;
            last30dTokens += t.totalTokens || 0;
            last30dTurns += 1;
          }
          if (typeof t.localDate === "string" && t.localDate.startsWith(thisMonthPrefix)) {
            thisMonthCostUsd += t.costUsd || 0;
            thisMonthTokens += t.totalTokens || 0;
            thisMonthTurns += 1;
          }
        }
        const todayHasPromptTokens = todayTurns.some(
          (t) => (t.inputTokens || 0) + (t.cacheReadTokens || 0) > 0
        );
        const todayTotalTokens = todayTurns.reduce((a, t) => a + (t.totalTokens || 0), 0);
        historyStats = {
          monthlyHistoryTurns,
          todayCostUsd,
          todayTotalTokens,
          todayTurnsCount: todayTurns.length,
          todaySessionsCount: todaySessionIds.size,
          todayHasPromptTokens,
          todayCacheRoi: buildCacheRoi(todayTurns, pricingTable),
          last30dCostUsd,
          last30dTokens,
          last30dTurns,
          thisMonthCostUsd: Number(thisMonthCostUsd.toFixed(4)),
          thisMonthTokens,
          thisMonthTurns,
          monthlyModelSeries: buildMonthlyModelSeries(monthlyHistoryTurns, nowMs, timeZone),
          daily7d: buildDaily7d(monthlyHistoryTurns, todayStr),
          heatmap8w: buildHeatmap8w(monthlyHistoryTurns, todayStr),
        };
        putBoundedCache(persistentHistoryStatsCache, historyFilterKey, { allFp, value: historyStats });
      }

      const {
        monthlyHistoryTurns,
        todayCostUsd,
        todayTotalTokens,
        todayTurnsCount,
        todaySessionsCount,
        todayHasPromptTokens,
        todayCacheRoi,
        last30dCostUsd,
        last30dTokens,
        last30dTurns,
        thisMonthCostUsd,
        thisMonthTokens,
        thisMonthTurns,
        monthlyModelSeries,
        daily7d,
        heatmap8w,
      } = historyStats;

      const kpi = {
        ...rawKpi,
        avgTtftSec: timingSummary.avgTtftSec,
        todayCostUsd,
        todayTotalTokens,
        todayTurnsCount,
        todaySessionsCount,
        last30dCostUsd,
        last30dTokens,
        last30dTurns,
        thisMonthCostUsd,
        thisMonthTokens,
        thisMonthTurns,
      };

      const byModel = new Map();
      for (const t of baseTurns) {
        let arr = byModel.get(t.model);
        if (!arr) {
          arr = [];
          byModel.set(t.model, arr);
        }
        arr.push(t);
      }

      const models = [...byModel.entries()]
        .map(([modelId, modelTurns]) => {
          const info = resolveModelInfo(modelId);
          const summary = summarizeTurns(modelTurns).kpi;
          const sharePct =
            kpi.totalTokens > 0
              ? Number(((summary.totalTokens / kpi.totalTokens) * 100).toFixed(1))
              : 0;
          const costSharePct =
            kpi.estimatedCostUsd > 0
              ? Number(((summary.estimatedCostUsd / kpi.estimatedCostUsd) * 100).toFixed(1))
              : 0;
          return {
            model: info.id,
            modelDisplay: info.displayName,
            poolId: info.poolId,
            poolName: info.poolName,
            ...summary,
            sharePct,
            costSharePct,
          };
        })
        .sort((a, b) => b.totalTokens - a.totalTokens || a.model.localeCompare(b.model));

      const sessions = buildSessionsPage(baseTurns, page, pageSize);
      const includeLegacySeries = !tabScope;
      const usageChart = includeLegacySeries
        ? getSnapshotMemo(snapshot, `usageChart:${dateRange.range}|${dateRange.start}|${dateRange.end}|${historyFilterKey}`, () =>
            buildUsageChartSeries(monthlyHistoryTurns, dateRange, { timeZone })
          )
        : { series: null, granularity: null };
      const tokenComposition = buildTokenComposition(kpi, baseTurns, snapshot);
      const stepTurns = stepModelFilter
        ? baseTurns.filter((t) => t.model === stepModelFilter)
        : baseTurns;
      const adaptiveTrend = getSnapshotMemo(snapshot, `adaptiveTrend:${baseFilterKey}`, () =>
        buildAdaptiveTrend(baseTurns, monthlyHistoryTurns, dateRange, todayStr, timeZone)
      );
      const includeStepDetails = !tabScope || tabScope === "steps";
      const includeLoess = !tabScope || tabScope === "loess";
      const stepsFp = fingerprintTurns(stepTurns);
      let stepDetails = null;
      if (includeStepDetails) {
        const sKey = `steps:${baseFilterKey}|${stepModelFilter || ""}`;
        const hit = persistentStepsCache.get(sKey);
        if (hit && hit.fp === stepsFp) {
          stepDetails = hit.value;
        } else {
          stepDetails = buildStepDetails(stepTurns, 500, snapshot);
          putBoundedCache(persistentStepsCache, sKey, { fp: stepsFp, value: stepDetails });
        }
      }
      let loess = null;
      if (includeLoess) {
        const lKey = `loess:${baseFilterKey}|${loessMetric || "all"}`;
        const baseFp = fingerprintTurns(baseTurns);
        const hit = persistentStepsCache.get(lKey);
        if (hit && hit.fp === baseFp) {
          loess = hit.value;
        } else {
          loess = computeMultiModelLoess(baseTurns, loessMetric ? { metric: loessMetric } : {});
          putBoundedCache(persistentStepsCache, lKey, { fp: baseFp, value: loess });
        }
      }
      const perfSummary = (includeStepDetails || includeLoess)
        ? computePerfSummaryFromTurns(stepTurns)
        : null;
      const cardsBucket = Math.floor(nowMs / 10_000);
      const allSessionCards = getSnapshotMemo(
        snapshot,
        `cards:${baseFilterKey}|${sortMode}|${searchQuery}|${cardsBucket}`,
        () => buildSessionCards(baseTurns, snapshot, nowMs, sortMode, searchQuery)
      );
      const sessionCards = parsedSessionLimit > 0 ? allSessionCards.slice(0, parsedSessionLimit) : allSessionCards;
      const sessionCardsTotal = allSessionCards.length;
      const sessionCardsTruncated = sessionCardsTotal > sessionCards.length;

      const cacheRoi = buildCacheRoi(baseTurns, pricingTable);
      const cacheMissDiagnostics = buildCacheMissDiagnostics(baseTurns, {
        pricingTable,
        conversations: snapshot?.conversations,
      });
      ovCore = {
        kpi,
        topTools,
        models,
        sessions,
        cacheRoi: { ...cacheRoi, missDiagnostics: cacheMissDiagnostics },
        cacheMissDiagnostics,
        todayHasPromptTokens,
        todayCacheRoi,
        clientSources,
        projectRankings: buildProjectRankings(baseTurns),
        monthlyModelSeries,
        adaptiveTrend,
        stepDetails,
        stepDetailsTotal: stepTurns.length,
        loess,
        perfSummary,
        insights: {
          activeFilters: {
            day: dayFilter,
            workspace: workspaceFilter,
            clientSource: clientSourceFilter || "all",
            pool: poolFilter || "all",
            stepModel: stepModelFilter,
            skill: skillFilter,
            tool: toolFilter,
            command: commandFilter,
            q: searchQuery || null,
            sort: sortMode,
          },
          agentSplit: buildAgentSplit(baseTurns),
          ...(includeLegacySeries ? { daily7d, dailySeries: usageChart.series, dailyGranularity: usageChart.granularity } : {}),
          heatmap8w,
          tokenComposition,
          tokenBreakdown: tokenComposition,
          timing: timingSummary,
          skills: buildActivityItems(scopedTurns, "skills", nowMs, 30),
          tools: buildActivityItems(scopedTurns, "tools", nowMs, 30),
          commands: buildActivityItems(scopedTurns, "commands", nowMs, 30),
          workspaces,
          sessionCards,
          sessionCardsTotal,
          sessionCardsTruncated,
        },
      };
      putBoundedCache(persistentAnalyticsCache, ovPersistKey, {
        rangedFp,
        allFp,
        nowMs,
        value: ovCore,
      });
    }

    const planRoi = computeMonthlyPlanRoi({
      thisMonthCostUsd: ovCore.kpi.thisMonthCostUsd,
      planTier: quota.planTier,
      carpoolEnabled: Boolean(quota.carpool?.enabled),
      carpoolSeats: quota.carpool?.seats || 1,
    });
    return {
      view: "overview",
      _tabScope: tabScope || "all",
      range: dateRange.range,
      dateRange: { start: dateRange.start, end: dateRange.end },
      activePoolId,
      possibleAccountSwitchOrReset,
      costBasis: quota.costBasis,
      account: quota.account,
      pools,
      quota,
      planRoi,
      kpi: ovCore.kpi,
      topTools: ovCore.topTools,
      activeToolFilter: toolFilter,
      models: ovCore.models,
      sessions: ovCore.sessions,
      cacheRoi: ovCore.cacheRoi,
      cacheMissDiagnostics: ovCore.cacheMissDiagnostics,
      todayHasPromptTokens: ovCore.todayHasPromptTokens,
      todayCacheRoi: ovCore.todayCacheRoi,
      live,
      clientSources: ovCore.clientSources,
      projectRankings: ovCore.projectRankings,
      monthlyModelSeries: ovCore.monthlyModelSeries,
      adaptiveTrend: ovCore.adaptiveTrend,
      stepDetails: ovCore.stepDetails,
      stepDetailsTotal: ovCore.stepDetailsTotal,
      loess: ovCore.loess,
      perfSummary: ovCore.perfSummary,
      doctor,
      insights: ovCore.insights,
    };
  }

  // view === "model"
  const requestedModel = typeof query.model === "string" && query.model.trim()
    ? query.model.trim()
    : "gemini-4-neon-xhigh";
  const modelInfo = resolveModelInfo(requestedModel);
  const modelTurns = rangedTurns.filter((t) => t.model === modelInfo.id);
  const { kpi: rawModelKpi, topTools } = summarizeTurns(modelTurns);
  const filteredTurns = toolFilter
    ? modelTurns.filter((t) => t.tools.includes(toolFilter))
    : modelTurns;
  const modelTiming = buildTimingSummary(filteredTurns, dateRange);

  const matchedPool =
    pools.find((p) => p.id === modelInfo.poolId) ||
    getPoolById(modelInfo.poolId) || {
      id: modelInfo.poolId,
      name: modelInfo.poolName,
      modelsLabel: modelInfo.displayName,
      sourceMode: "untracked",
      fiveHour: null,
      weekly: null,
    };

  return {
    view: "model",
    range: dateRange.range,
    dateRange: { start: dateRange.start, end: dateRange.end },
    activePoolId,
    possibleAccountSwitchOrReset,
    costBasis: quota.costBasis,
    account: quota.account,
    model: modelInfo.id,
    modelDisplay: modelInfo.displayName,
    pool: matchedPool,
    pools,
    quota,
    kpi: {
      ...rawModelKpi,
      avgTtftSec: modelTiming.avgTtftSec,
    },
    timing: modelTiming,
    topTools,
    activeToolFilter: toolFilter,
    calls: buildCallsPage(filteredTurns, page, pageSize),
    sessions: buildSessionsPage(filteredTurns, page, pageSize),
    cacheRoi: buildCacheRoi(filteredTurns, pricingTable),
    live,
    stepDetails: buildStepDetails(filteredTurns, 500, snapshot),
    stepDetailsTotal: filteredTurns.length,
    loess: computeMultiModelLoess(filteredTurns),
    doctor,
  };
}

function computeContinuousActiveMinutesFromSnapshot(snapshot, nowMs) {
  if (!snapshot?._hasMaxTurnMsIndex) {
    return computeContinuousActiveMinutes(snapshot?.allTurns || [], nowMs);
  }
  const lookbackStart = nowMs - 4 * 3600_000;
  const maxGapMs = 10 * 60_000;
  const recentTimes = [];
  for (const c of snapshot.conversations.values()) {
    if (!c.maxTurnMs || c.maxTurnMs <= lookbackStart) continue;
    const turns = c.turns;
    if (!Array.isArray(turns)) continue;
    for (let i = 0; i < turns.length; i++) {
      const ts = turns[i].createdAtMs;
      if (ts > lookbackStart && ts <= nowMs) {
        recentTimes.push(ts);
      }
    }
  }
  if (recentTimes.length === 0) return 0;
  recentTimes.sort((a, b) => b - a);
  const newestMs = recentTimes[0];
  if (nowMs - newestMs > maxGapMs) return 0;
  let streakStartMs = newestMs;
  for (let i = 1; i < recentTimes.length; i++) {
    const ms = recentTimes[i];
    if (streakStartMs - ms <= maxGapMs) {
      streakStartMs = ms;
    } else {
      break;
    }
  }
  return Number(((nowMs - streakStartMs) / 60_000).toFixed(1));
}

function computeContinuousActiveMinutes(allTurns, nowMs) {
  const lookbackStart = nowMs - 4 * 3600_000;
  const maxGapMs = 10 * 60_000;
  const recentTimes = [];

  for (const t of allTurns) {
    if (t.createdAtMs > lookbackStart && t.createdAtMs <= nowMs) {
      recentTimes.push(t.createdAtMs);
    }
  }
  if (recentTimes.length === 0) return 0;
  recentTimes.sort((a, b) => b - a);

  const newestMs = recentTimes[0];
  if (nowMs - newestMs > maxGapMs) return 0;

  let streakStartMs = newestMs;
  for (let i = 1; i < recentTimes.length; i++) {
    const ms = recentTimes[i];
    if (streakStartMs - ms <= maxGapMs) {
      streakStartMs = ms;
    } else {
      break;
    }
  }

  return Number(((nowMs - streakStartMs) / 60_000).toFixed(1));
}

function classifySubagentNodeStyle(modelId, modelInfo) {
  const lower = String(modelId || "").toLowerCase();
  if (modelInfo?.poolId === "claudeGpt" || lower.includes("claude") || lower.includes("opus") || lower.includes("sonnet")) {
    return { tier: "claude", color: "#f59e0b" };
  }
  if (lower.includes("flash") || lower.includes("lite") || lower.includes("hydrogen")) {
    return { tier: "flash", color: "#38bdf8" };
  }
  if (lower.includes("carbon") || lower.includes("neon") || lower.includes("argon") || lower.includes("pro") || lower.includes("xhigh")) {
    return { tier: "heavy", color: "#a855f7" };
  }
  return { tier: "other", color: "#34d399" };
}

function detectConversationHitl(conv, nowMs) {
  if (!conv || conv.killed) return null;
  const lastStep = conv.lastStep || null;
  const stepMs = conv.lastStepMs || conv.lastModifiedMs || 0;
  const ageMs = stepMs > 0 ? Math.max(0, nowMs - stepMs) : Number.POSITIVE_INFINITY;
  if (ageMs > 15 * 60_000) return null;

  const isRunning = conv.status === "CASCADE_RUN_STATUS_RUNNING";
  const lastUserMs = conv.lastUserInputMs || 0;
  const tools = Array.isArray(lastStep?.tools) ? lastStep.tools : [];
  const workspaceName = conv.workspace || "default-workspace";

  // 1. Blocking ask_question waiting for user selection (P1-1: ANY subsequent step clears it, including GENERIC answer)
  const askMs = conv.lastAskQuestionMs || (lastStep?.hasAskQuestion || tools.includes("ask_question") ? stepMs : 0);
  if (askMs > 0 && askMs >= lastUserMs && nowMs - askMs <= 15 * 60_000) {
    const isAnswered =
      (conv.lastStepMs || 0) > askMs ||
      (lastStep?.type && lastStep.type !== "PLANNER_RESPONSE");
    if (!isAnswered) {
      return {
        active: true,
        isSoft: false,
        reason: "question",
        label: "待拍板",
        conversationId: conv.conversationId,
        title: conv.rootTitle || conv.title || "Antigravity",
        workspaceName,
        waitSec: Math.max(0, Math.round((nowMs - askMs) / 1000)),
      };
    }
  }

  // 2. Pending Plan/Artifact Review (RequestFeedback: true) awaiting Proceed (P1-1 + P2-3: must still be final step)
  const reviewMs = conv.lastRequestFeedbackMs || (lastStep?.hasRequestFeedback ? stepMs : 0);
  if (
    reviewMs > 0 &&
    reviewMs >= lastUserMs &&
    !isRunning &&
    (conv.lastStepMs || 0) <= reviewMs &&
    Boolean(lastStep?.hasRequestFeedback) &&
    nowMs - reviewMs <= 12 * 60_000
  ) {
    return {
      active: true,
      isSoft: false,
      reason: "plan_review",
      label: "待批阅",
      conversationId: conv.conversationId,
      title: conv.rootTitle || conv.title || "Antigravity",
      workspaceName,
      waitSec: Math.max(0, Math.round((nowMs - reviewMs) / 1000)),
    };
  }

  return null;
}

function computeModelP90TtftSec(allTurns, activeModel) {
  const samples = [];
  const familyPrefix = String(activeModel || "").toLowerCase().split("-").slice(0, 3).join("-");
  for (let i = allTurns.length - 1; i >= 0 && samples.length < 120; i--) {
    const t = allTurns[i];
    const v = Number(t?.ttftSec);
    if (!Number.isFinite(v) || v <= 0.1 || v >= 180) continue;
    if (t.model === activeModel || (familyPrefix && String(t.model || "").toLowerCase().startsWith(familyPrefix))) {
      samples.push(v);
    }
  }
  if (samples.length < 5) return 12;
  samples.sort((a, b) => a - b);
  const idx = Math.min(samples.length - 1, Math.floor(samples.length * 0.9));
  return samples[idx];
}

/**
 * Compute live pet mood, active model/context/throughput, subagent/tool-burst hooks, and quota pill summary.
 */
/**
 * Dedicated lightweight Steps & LOESS endpoint payload (lazy-loaded by Steps tab).
 */
export function computeStepsAnalytics(query = {}, options = {}) {
  const snapshot = options.snapshot || loadTelemetrySnapshot(options);
  const timeZone = options.timeZone || snapshot.timeZone || getDefaultTimeZone();
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const antigravityDir = snapshot.antigravityDir || options.antigravityDir || DEFAULT_ANTIGRAVITY_DIR;
  const allTurns =
    timeZone !== snapshot.timeZone
      ? reprojectTurnsToTimeZone(snapshot.allTurns, timeZone)
      : snapshot.allTurns;

  const dayFilter = isValidYmd(query.day) ? query.day : null;
  const dateRange = dayFilter
    ? { range: "custom", start: dayFilter, end: dayFilter }
    : resolveDateRange(query.range || "today", {
        from: query.from,
        to: query.to,
        nowMs,
        timeZone,
        allTurns,
      });

  const workspaceFilter = typeof query.workspace === "string" && query.workspace.trim() ? query.workspace.trim() : null;
  const rawClientSource = typeof query.clientSource === "string" ? query.clientSource.trim().toLowerCase() : "";
  const clientSourceFilter = ["app", "ide", "cli", "unknown"].includes(rawClientSource) ? rawClientSource : null;
  const rawPool = typeof query.pool === "string" ? query.pool.trim() : "";
  const poolFilter = ["gemini", "claudeGpt"].includes(rawPool) ? rawPool : null;
  const skillFilter = typeof query.skill === "string" && query.skill.trim() ? query.skill.trim() : null;
  const toolFilter = typeof query.tool === "string" && query.tool.trim() ? query.tool.trim() : null;
  const commandFilter = typeof query.command === "string" && query.command.trim() ? query.command.trim() : null;
  const stepModelFilter = typeof query.stepModel === "string" && query.stepModel.trim() ? query.stepModel.trim() : null;
  const includeMode = ["steps", "loess", "all"].includes(String(query.include || "")) ? String(query.include) : "steps";

  let scoped =
    dateRange.range === "all" && !dayFilter
      ? allTurns
      : allTurns.filter((t) => t.localDate >= dateRange.start && t.localDate <= dateRange.end);

  if (workspaceFilter) scoped = scoped.filter((t) => (t.workspace || "default-workspace") === workspaceFilter);
  if (clientSourceFilter) scoped = scoped.filter((t) => (t.clientSource || "unknown") === clientSourceFilter);
  if (poolFilter) scoped = scoped.filter((t) => resolveModelInfo(t.model).poolId === poolFilter);
  if (skillFilter) {
    const matchedRoots = new Set(scoped.filter((t) => t.skills.includes(skillFilter)).map((t) => t.rootConversationId));
    scoped = scoped.filter((t) => matchedRoots.has(t.rootConversationId));
  }
  if (toolFilter) scoped = scoped.filter((t) => t.tools.includes(toolFilter));
  if (commandFilter) scoped = scoped.filter((t) => t.commands.includes(commandFilter));

  const stepTurns = stepModelFilter ? scoped.filter((t) => t.model === stepModelFilter) : scoped;
  const filterKey = `${antigravityDir}|${timeZone}|${dateRange.range}|${dateRange.start}|${dateRange.end}|${workspaceFilter || ""}|${clientSourceFilter || ""}|${poolFilter || ""}|${skillFilter || ""}|${toolFilter || ""}|${commandFilter || ""}`;
  const scopedFp = fingerprintTurns(scoped);
  const stepFp = fingerprintTurns(stepTurns);

  let stepDetails = null;
  if (includeMode === "steps" || includeMode === "all") {
    const sKey = `ep:steps:${filterKey}|${stepModelFilter || ""}`;
    const hit = persistentStepsCache.get(sKey);
    if (hit && hit.fp === stepFp) {
      stepDetails = hit.value;
    } else {
      stepDetails = buildStepDetails(stepTurns, 500, snapshot);
      putBoundedCache(persistentStepsCache, sKey, { fp: stepFp, value: stepDetails });
    }
  }

  let loess = null;
  if (includeMode === "loess" || includeMode === "all") {
    const loessMetric = ["ttftVsContext", "tpsVsContext", "costVsContext", "cacheHitVsContext"].includes(String(query.loessMetric || ""))
      ? String(query.loessMetric)
      : null;
    const lKey = `ep:loess:${filterKey}|${loessMetric || "all"}`;
    const hit = persistentStepsCache.get(lKey);
    if (hit && hit.fp === scopedFp) {
      loess = hit.value;
    } else {
      loess = computeMultiModelLoess(scoped, loessMetric ? { metric: loessMetric } : {});
      putBoundedCache(persistentStepsCache, lKey, { fp: scopedFp, value: loess });
    }
  }

  const byModel = new Map();
  for (const t of scoped) {
    byModel.set(t.model, (byModel.get(t.model) || 0) + 1);
  }
  const models = [...byModel.entries()]
    .map(([modelId, totalTurns]) => {
      const info = resolveModelInfo(modelId);
      return { model: info.id, modelDisplay: info.displayName, poolId: info.poolId, totalTurns };
    })
    .sort((a, b) => b.totalTurns - a.totalTurns);

  return {
    ok: true,
    range: dateRange.range,
    dateRange: { start: dateRange.start, end: dateRange.end },
    include: includeMode,
    stepDetails,
    stepDetailsTotal: stepTurns.length,
    loess,
    perfSummary: computePerfSummaryFromTurns(stepTurns),
    models,
  };
}

export function computePetState(snapshot, rawPools = [], options = {}) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const configDir = snapshot?.configDir || options.configDir || DEFAULT_CONFIG_DIR;
  const passiveForwardOpts = {
    ...(options.appStoragePath !== undefined ? { appStoragePath: options.appStoragePath } : {}),
    ...(options.accountKey !== undefined ? { accountKey: options.accountKey } : {}),
    ...(options.detectAccount !== undefined ? { detectAccount: options.detectAccount } : {}),
    ...(options.mgyCalibrationPath !== undefined ? { mgyCalibrationPath: options.mgyCalibrationPath } : {}),
    ...(options.mgySync !== undefined ? { mgySync: options.mgySync } : {}),
  };
  maybeRefreshDynamicPricingAsync(configDir, { noNetwork: Boolean(options.noNetwork) });
  const pools = resolveEffectivePoolsWithPassiveSync(rawPools, snapshot, configDir, nowMs, passiveForwardOpts);
  const petSettings = options.petSettings || loadPetSettings(configDir);
  const convList = [...snapshot.conversations.values()].filter((c) => !c.isArchived);

  const runningConvs = convList
    .filter((c) => c.status === "CASCADE_RUN_STATUS_RUNNING" && !c.killed)
    .sort((a, b) => b.lastModifiedMs - a.lastModifiedMs);

  const recentConvs = [...convList]
    .filter((c) => c.turns.length > 0 || c.lastStepMs > 0)
    .sort((a, b) => b.lastStepMs - a.lastStepMs || b.lastModifiedMs - a.lastModifiedMs);

  const activeConv =
    runningConvs.find((c) => c.turns.length > 0 || c.lastStepMs > 0) ||
    runningConvs[0] ||
    recentConvs[0] ||
    null;

  // Count concurrently active child/subagent conversations within the last 90s + collect colored nodes (F03)
  let activeSubagents = 0;
  const activeSubagentNodes = [];
  for (const c of convList) {
    if (!c.isSubagent || c.killed) continue;
    const cTime = Math.max(c.lastStepMs || 0, c.lastModifiedMs || 0);
    if (cTime <= 0) continue;
    const age = nowMs - cTime;
    if (age < 0 || age > 90_000) continue;
    const isExplicitIdle =
      c.status === "CASCADE_RUN_STATUS_IDLE" ||
      c.status === "CASCADE_RUN_STATUS_DONE" ||
      c.status === "CASCADE_RUN_STATUS_COMPLETED";
    if (!isExplicitIdle && (c.status === "CASCADE_RUN_STATUS_RUNNING" || c.status === "")) {
      activeSubagents += 1;
      if (activeSubagentNodes.length < 6) {
        let subModel = "unknown";
        for (let i = (c.turns?.length || 0) - 1; i >= 0; i--) {
          if (c.turns[i]?.model && c.turns[i].model !== "unknown") {
            subModel = c.turns[i].model;
            break;
          }
        }
        const subModelInfo = resolveModelInfo(subModel);
        const style = classifySubagentNodeStyle(subModel, subModelInfo);
        const firstMs = c.turns?.[0]?.createdAtMs || cTime;
        activeSubagentNodes.push({
          id: c.conversationId,
          title: c.title || c.agentName || "Subagent",
          model: subModel,
          modelDisplay: subModelInfo.displayName,
          poolId: subModelInfo.poolId,
          tier: style.tier,
          color: style.color,
          elapsedSec: Math.max(0, Math.round((nowMs - firstMs) / 1000)),
          activeTool: c.lastStep?.tools?.length ? c.lastStep.tools[c.lastStep.tools.length - 1] : null,
        });
      }
    }
  }

  // Detect tool burst (>= 3 tool calls within last 30s)
  let recentToolCalls30s = 0;
  if (snapshot._hasMaxTurnMsIndex) {
    const burstCutoff = nowMs - 30_000;
    for (const c of convList) {
      if (!c.maxTurnMs || c.maxTurnMs < burstCutoff) continue;
      const turns = c.turns;
      if (!Array.isArray(turns)) continue;
      for (let i = 0; i < turns.length; i++) {
        const t = turns[i];
        if (t.createdAtMs > 0 && nowMs - t.createdAtMs >= 0 && nowMs - t.createdAtMs <= 30_000) {
          recentToolCalls30s += Array.isArray(t.tools) ? t.tools.length : 0;
        }
      }
    }
  } else {
    for (const t of snapshot.allTurns) {
      if (t.isArchived) continue;
      if (t.createdAtMs > 0 && nowMs - t.createdAtMs >= 0 && nowMs - t.createdAtMs <= 30_000) {
        recentToolCalls30s += Array.isArray(t.tools) ? t.tools.length : 0;
      }
    }
  }
  if (activeConv?.lastStep?.tools?.length) {
    const lsMs = activeConv.lastStep.createdAtMs || activeConv.lastStepMs || 0;
    if (lsMs > 0 && nowMs - lsMs >= 0 && nowMs - lsMs <= 30_000) {
      recentToolCalls30s = Math.max(recentToolCalls30s, activeConv.lastStep.tools.length);
    }
  }
  const isToolBurst = recentToolCalls30s >= 3;

  const continuousActiveMinutes = computeContinuousActiveMinutesFromSnapshot(snapshot, nowMs);

  // Find latest turn with a concrete model
  let latestModelTurn = null;
  if (activeConv && activeConv.turns.length > 0) {
    for (let i = activeConv.turns.length - 1; i >= 0; i--) {
      if (activeConv.turns[i].model !== "unknown") {
        latestModelTurn = activeConv.turns[i];
        break;
      }
    }
    if (!latestModelTurn) {
      latestModelTurn = activeConv.turns[activeConv.turns.length - 1];
    }
  }
  if (!latestModelTurn && snapshot.allTurns.length > 0) {
    let bestTurn = null;
    for (const t of snapshot.allTurns) {
      if (t.model === "unknown") continue;
      if (!bestTurn || t.createdAtMs > bestTurn.createdAtMs) {
        bestTurn = t;
      }
    }
    latestModelTurn = bestTurn || snapshot.allTurns[snapshot.allTurns.length - 1];
  }

  const activeModel =
    latestModelTurn && latestModelTurn.model !== "unknown"
      ? latestModelTurn.model
      : "gemini-4-neon-xhigh";
  const modelInfo = resolveModelInfo(activeModel);
  const runningInfo = buildRunningSessions(
    snapshot,
    nowMs,
    snapshot.antigravityDir || options.antigravityDir || DEFAULT_ANTIGRAVITY_DIR
  );
  const fallbackPoolId = modelInfo.poolId === "claudeGpt" ? "claudeGpt" : "gemini";
  const activePoolId = resolveStableActivePoolId(runningInfo.poolActiveCounts, fallbackPoolId);

  const tightestPoolChoice = petSettings.pillAutoTightest ? resolveTightestQuotaPool(pools) : null;
  const pillPool =
    tightestPoolChoice?.pool ||
    pools.find((p) => p.id === activePoolId) ||
    pools[0] || {
      id: activePoolId,
      name: modelInfo.poolName,
      sourceMode: "usage",
      fiveHour: { remainingPct: null, estimatedRemainingPct: 100, usedTokens: 0, usedCostUsd: 0 },
      weekly: { remainingPct: null, estimatedRemainingPct: 100, usedTokens: 0, usedCostUsd: 0 },
    };

  const eff5hRem =
    pillPool.sourceMode === "calibrated" || pillPool.sourceMode === "snapshot"
      ? pillPool.fiveHour?.remainingPct
      : pillPool.fiveHour?.estimatedRemainingPct;
  const poolBurnRate = Number(pillPool.burnRateUsdPerHour || 0);
  const baseHighBurn =
    (eff5hRem !== null && eff5hRem !== undefined && eff5hRem < 20 && poolBurnRate > 0.05) ||
    (Boolean(pillPool.willExhaustBeforeReset) &&
      Number.isFinite(pillPool.estExhaustHours) &&
      pillPool.estExhaustHours <= 1.0);

  const alertPools = {};
  const alertItems = [];
  let anyAlertActive = false;
  let anyAlertTriggered = false;
  if (petSettings.alertEnabled !== false) {
    for (const p of pools) {
      if (!p?.id) continue;
      const stateKey = `${configDir}:${p.id}`;
      const prevState = poolAlertStateMap.get(stateKey) || {};
      const res = evaluatePoolAlert(p, prevState, {
        thresholdUsedPct: petSettings.alertUsedThresholdPct,
        hysteresisPct: 5,
        cooldownMs: (petSettings.alertCooldownMin || 30) * 60_000,
        nowMs,
      });
      poolAlertStateMap.set(stateKey, res.nextState);
      alertPools[p.id] = {
        poolId: p.id,
        poolName: p.name || p.id,
        active: res.active,
        triggered: res.triggered,
        usedPct: res.usedPct,
        remainingPct: res.remainingPct,
      };
      if (res.active) {
        anyAlertActive = true;
        alertItems.push(alertPools[p.id]);
      }
      if (res.triggered) {
        anyAlertTriggered = true;
      }
    }
  }
  const anomStateKey = `${configDir}:anomalies`;
  const anomEval = evaluateQuotaDropAnomaly(pools, poolAnomalyStateMap.get(anomStateKey) || {}, { nowMs });
  poolAnomalyStateMap.set(anomStateKey, anomEval.nextState);
  const alerts = {
    enabled: petSettings.alertEnabled !== false,
    thresholdUsedPct: petSettings.alertUsedThresholdPct ?? 80,
    active: anyAlertActive || anomEval.anomalies.length > 0,
    triggered: anyAlertTriggered || anomEval.triggeredAnomalies.length > 0 || anomEval.triggeredBonusResets.length > 0,
    pools: alertPools,
    items: alertItems,
    anomalies: anomEval.anomalies,
    triggeredAnomalies: anomEval.triggeredAnomalies,
    bonusResets: anomEval.bonusResets,
    triggeredBonusResets: anomEval.triggeredBonusResets,
  };
  const isHighBurn = baseHighBurn || anyAlertActive;

  let mood = "idle";
  let activeTool = null;
  let statusText = "待命中";
  let isRunningActive = false;

  // F01: Scan root conversations for hard blocking HITL (ask_question / plan_review)
  const rootConvsSorted = convList
    .filter((c) => !c.isSubagent)
    .sort((a, b) => Math.max(b.lastStepMs || 0, b.lastModifiedMs || 0) - Math.max(a.lastStepMs || 0, a.lastModifiedMs || 0));
  let hitl = {
    active: false,
    isSoft: false,
    reason: null,
    label: "",
    conversationId: null,
    title: "",
    workspaceName: "",
    waitSec: 0,
  };
  for (const rc of rootConvsSorted) {
    const rcSortMs = Math.max(rc.lastStepMs || 0, rc.lastModifiedMs || 0);
    if (rcSortMs <= 0 || nowMs - rcSortMs > 15 * 60_000) break;
    const found = detectConversationHitl(rc, nowMs);
    if (found) {
      hitl = found;
      break;
    }
  }

  let activeStepEndAgeMs = Number.POSITIVE_INFINITY;
  let errorHaltedCompletion = null;
  if (activeConv) {
    const lastStep = activeConv.lastStep;
    const stepTime = activeConv.lastStepMs || activeConv.lastModifiedMs || 0;
    const stepEndTime = Math.max(
      stepTime,
      activeConv.lastStepEndMs || 0,
      activeConv.transcriptMtimeMs > 0 && activeConv.transcriptMtimeMs <= nowMs ? activeConv.transcriptMtimeMs : 0
    );
    const ageMs = stepTime > 0 ? Math.max(0, nowMs - stepTime) : Number.POSITIVE_INFINITY;
    activeStepEndAgeMs = stepEndTime > 0 ? Math.max(0, nowMs - stepEndTime) : Number.POSITIVE_INFINITY;
    const isRunning = activeConv.status === "CASCADE_RUN_STATUS_RUNNING" && !activeConv.killed;
    isRunningActive = isRunning && ageMs < 300_000;
    const isRecentErrorHalted =
      !isRunning &&
      ageMs < 30_000 &&
      (Boolean(activeConv.killed) || Boolean(lastStep?.isErrorStatus));

    if (activeSubagents >= 2) {
      mood = "swarm";
      if (isRunning && lastStep?.tools?.length > 0) {
        activeTool = lastStep.tools[lastStep.tools.length - 1];
      }
      statusText = `星群协同中 (${activeSubagents} 子代理)`;
    } else if (hitl.active && (!isRunningActive || hitl.reason === "question")) {
      mood = "waiting_user";
      activeTool = hitl.tool || null;
      statusText = `等待人工确认 (${hitl.label})`;
    } else if (isRecentErrorHalted) {
      mood = "error_halted";
      statusText = "后台任务异常中断";
    } else if (isRunning && ageMs < 300_000) {
      if (lastStep?.type === "PLANNER_RESPONSE" && lastStep.tools.length > 0) {
        mood = "tool";
        activeTool = lastStep.tools[lastStep.tools.length - 1];
        statusText = isToolBurst ? `高频工具连发: ${activeTool}` : `调用工具: ${activeTool}`;
      } else if (isHighBurn) {
        mood = "high_burn";
        statusText = anyAlertActive ? "额度告警阈值已触发，注意消耗节奏" : "额度高速消耗中...";
      } else {
        mood = "thinking";
        statusText = "正在思考中...";
      }
    } else if (
      ageMs < 45_000 ||
      (lastStep?.type === "PLANNER_RESPONSE" && lastStep.hasContent && ageMs < 90_000)
    ) {
      mood = "done";
      statusText = "本次任务已完成";
    } else if (anyAlertActive || (isHighBurn && ageMs < 900_000)) {
      mood = "high_burn";
      statusText = anyAlertActive ? "额度余量低于告警线，注意消耗节奏" : "5h 余量偏紧，注意消耗节奏";
    } else if (continuousActiveMinutes >= 45) {
      mood = "rest";
      statusText = `连续专注 ${Math.floor(continuousActiveMinutes)} 分钟，休息一下吧~`;
    } else if (stepTime > 0 && ageMs >= 20 * 60_000) {
      mood = "sleep";
      statusText = "小憩休眠中 Zzz";
    }

    if (mood === "error_halted" && !activeConv.isSubagent) {
      const runBaseMs = activeConv.lastUserInputMs || activeConv.turns?.[0]?.createdAtMs || 0;
      const rawDurSec =
        runBaseMs > 0 && stepTime >= runBaseMs
          ? Math.min(3600, Math.round((stepTime - runBaseMs) / 1000))
          : 0;
      errorHaltedCompletion = {
        active: false,
        eventId: `${activeConv.conversationId}:${stepTime}:error_halted`,
        completionKey: `${activeConv.conversationId}:${stepTime}`,
        outcome: "error_halted",
        durationSec: rawDurSec,
        isLongTask: true,
        conversationId: activeConv.conversationId,
        title: activeConv.rootTitle || activeConv.title || "Antigravity",
        workspaceName: activeConv.workspace || "default-workspace",
        label: "",
        completedAtMs: stepTime,
        ageSec: Math.max(0, Math.round(ageMs / 1000)),
      };
    }
  } else if (anyAlertActive) {
    mood = "high_burn";
    statusText = "额度余量低于告警线，注意消耗节奏";
  }

  // F02 + Session Completion Header Hint: scan all recent root conversations (not subagents)
  let bestCompletedRoot = null;
  for (const rc of rootConvsSorted) {
    const rcSortMs = Math.max(rc.lastStepMs || 0, rc.lastModifiedMs || 0);
    if (rcSortMs <= 0 || nowMs - rcSortMs > 10 * 60_000) break;
    if (rc.killed || rc.lastStep?.isErrorStatus) continue;
    if (/CANCEL/i.test(rc.lastStep?.status || "")) continue;
    const isExplicitIdleOrDone =
      rc.status === "CASCADE_RUN_STATUS_IDLE" ||
      rc.status === "CASCADE_RUN_STATUS_DONE" ||
      rc.status === "CASCADE_RUN_STATUS_COMPLETED";
    if (!isExplicitIdleOrDone) continue;
    if (hitl.active && hitl.conversationId === rc.conversationId) continue;
    if (detectConversationHitl(rc, nowMs)?.active) continue;

    const hasRealWork = rc.lastStep
      ? rc.lastStep.type !== "USER_INPUT" &&
        rc.lastStep.type !== "SYSTEM_MESSAGE" &&
        ((rc.turns?.length || 0) > 0 ||
          Boolean(rc.lastStep.hasContent) ||
          (rc.lastStep.tools?.length || 0) > 0 ||
          rc.stepCount > 0)
      : (rc.turns?.length || 0) > 0;
    if (!hasRealWork) continue;

    const completedAtMs = rc.lastStepEndMs || rc.lastStepMs || rc.lastModifiedMs || 0;
    if (completedAtMs <= 0 || completedAtMs > nowMs + 5_000) continue;
    const rcAgeMs = Math.max(0, nowMs - completedAtMs);
    const isExplicitDoneStatus =
      rc.status === "CASCADE_RUN_STATUS_DONE" || rc.status === "CASCADE_RUN_STATUS_COMPLETED";
    const isFreshCompletion =
      rcAgeMs < 45_000 ||
      (rcAgeMs <= 90_000 && (Boolean(rc.lastStep?.hasContent) || isExplicitDoneStatus));
    if (!isFreshCompletion) continue;

    if (!bestCompletedRoot || completedAtMs > bestCompletedRoot.completedAtMs) {
      bestCompletedRoot = { conv: rc, completedAtMs, ageMs: rcAgeMs };
    }
  }

  let completion = {
    active: false,
    eventId: null,
    completionKey: "",
    outcome: null,
    durationSec: 0,
    isLongTask: false,
    conversationId: null,
    title: "",
    workspaceName: "",
    label: "",
    completedAtMs: 0,
    ageSec: 0,
  };
  if (
    bestCompletedRoot &&
    (!errorHaltedCompletion || bestCompletedRoot.completedAtMs >= errorHaltedCompletion.completedAtMs)
  ) {
    const rc = bestCompletedRoot.conv;
    const runBaseMs = rc.lastUserInputMs || rc.turns?.[0]?.createdAtMs || 0;
    const rawDurSec =
      runBaseMs > 0 && bestCompletedRoot.completedAtMs >= runBaseMs
        ? Math.min(3600, Math.round((bestCompletedRoot.completedAtMs - runBaseMs) / 1000))
        : 0;
    const stableKeyMs = rc.lastStepMs || bestCompletedRoot.completedAtMs;
    completion = {
      active: true,
      eventId: `${rc.conversationId}:${stableKeyMs}:done_success`,
      completionKey: `${rc.conversationId}:${stableKeyMs}`,
      outcome: "done_success",
      durationSec: rawDurSec,
      isLongTask: rawDurSec >= 30,
      conversationId: rc.conversationId,
      title: rc.rootTitle || rc.title || "Antigravity",
      workspaceName: rc.workspace || "default-workspace",
      label: "已完成",
      completedAtMs: bestCompletedRoot.completedAtMs,
      ageSec: Math.max(0, Math.round(bestCompletedRoot.ageMs / 1000)),
    };
  } else if (errorHaltedCompletion) {
    completion = errorHaltedCompletion;
  }

  // F07: TTFT stall detection vs model historical P90 TTFT (P1-3: uses completedAtMs/mtime so long tools aren't counted as TTFT wait)
  const p90MemoKey = `p90Ttft:${activeModel}`;
  let p90TtftSec = snapshot._memo?.get(p90MemoKey);
  if (p90TtftSec === undefined) {
    p90TtftSec = computeModelP90TtftSec(snapshot.allTurns, activeModel);
    snapshot._memo?.set(p90MemoKey, p90TtftSec);
  }
  const ttftThresholdSec = Math.max(15, Math.min(45, Math.round(p90TtftSec * 1.4)));
  const thinkingWaitSec =
    isRunningActive && mood === "thinking" && Number.isFinite(activeStepEndAgeMs)
      ? Math.round(activeStepEndAgeMs / 1000)
      : 0;
  const ttftStall = {
    stalled: Boolean(isRunningActive && mood === "thinking" && thinkingWaitSec >= ttftThresholdSec && thinkingWaitSec <= 300),
    waitSec: thinkingWaitSec,
    p90Sec: Number(p90TtftSec.toFixed(1)),
    thresholdSec: ttftThresholdSec,
    conversationId: activeConv ? activeConv.rootConversationId || activeConv.conversationId : null,
    title: activeConv?.rootTitle || activeConv?.title || "",
    workspaceName: activeConv?.workspace || "",
  };

  // F12: Smart deferred rest (45m stretch) + 20-20-20 eye-care rhythm (20m look-away)
  const restDeferred = Boolean(
    petSettings.restReminderEnabled !== false && continuousActiveMinutes >= 45 && isRunningActive
  );
  const eyeCareDue = Boolean(
    petSettings.restReminderEnabled !== false && continuousActiveMinutes >= 20
  );
  const eyeCareDeferred = Boolean(eyeCareDue && isRunningActive);

  const activeDbMetrics = activeConv
    ? readConversationDbMetrics(activeConv.conversationId, {
        antigravityDir: snapshot.antigravityDir || options.antigravityDir || DEFAULT_ANTIGRAVITY_DIR,
      })
    : null;

  const effectiveLimit = resolveEffectiveContextWindow(activeDbMetrics, modelInfo);
  const contextTokens =
    activeDbMetrics?.usedTokens ||
    (latestModelTurn ? latestModelTurn.inputTokens + latestModelTurn.cacheReadTokens : 0);
  const contextPct =
    effectiveLimit > 0 && contextTokens > 0
      ? Number(Math.min(100, (contextTokens / effectiveLimit) * 100).toFixed(1))
      : activeDbMetrics?.contextPct || 0;

  let tokPerSec = 0;
  if (activeConv?.turns?.length) {
    for (let i = activeConv.turns.length - 1; i >= 0; i--) {
      const v = computeValidDecodeTps(activeConv.turns[i]);
      if (v !== null) {
        tokPerSec = v;
        break;
      }
    }
    if (!tokPerSec) {
      for (let i = activeConv.turns.length - 1; i >= 0; i--) {
        const v = computeValidDecodeTps(activeConv.turns[i], { allowFallback: true });
        if (v !== null) {
          tokPerSec = v;
          break;
        }
      }
    }
  }
  if (!tokPerSec) {
    const dbTps = Number(activeDbMetrics?.decodeTps || 0);
    if (dbTps >= DECODE_TPS_MIN && dbTps <= DECODE_TPS_MAX) tokPerSec = dbTps;
  }
  if (!tokPerSec) {
    for (let i = snapshot.allTurns.length - 1; i >= 0; i--) {
      const v = computeValidDecodeTps(snapshot.allTurns[i]);
      if (v !== null) {
        tokPerSec = v;
        break;
      }
    }
  }
  if (!tokPerSec) {
    for (let i = snapshot.allTurns.length - 1; i >= 0; i--) {
      const v = computeValidDecodeTps(snapshot.allTurns[i], { allowFallback: true });
      if (v !== null) {
        tokPerSec = v;
        break;
      }
    }
  }
  if (!tokPerSec) {
    const ownTps = Number(activeConv?.lastTokPerSec || 0);
    if (ownTps > 0 && ownTps <= DECODE_TPS_MAX) {
      tokPerSec = ownTps;
    } else {
      for (const c of recentConvs) {
        if (c.lastTokPerSec > 0 && c.lastTokPerSec <= DECODE_TPS_MAX) {
          tokPerSec = c.lastTokPerSec;
          break;
        }
      }
    }
  }

  const pillPoolMeta = getPoolById(pillPool.id) || modelInfo;
  const pillSourceMode = pillPool.sourceMode || "usage";
  const fiveHourRemainingPct =
    pillSourceMode === "usage" || pillPool.fiveHour?.remainingPct == null
      ? null
      : pillPool.fiveHour.remainingPct;
  const weeklyRemainingPct =
    pillSourceMode === "usage" || pillPool.weekly?.remainingPct == null
      ? null
      : pillPool.weekly.remainingPct;
  const estimatedFiveHourRemainingPct =
    pillPool.fiveHour?.estimatedRemainingPct ?? pillPool.fiveHour?.remainingPct ?? 100;
  const estimatedWeeklyRemainingPct =
    pillPool.weekly?.estimatedRemainingPct ?? pillPool.weekly?.remainingPct ?? 100;

  const timeZone = options.timeZone || snapshot.timeZone || getDefaultTimeZone();
  const todayStr = formatLocalDate(nowMs, timeZone);
  const dateAggMemoKey = `petDateAgg:${timeZone}:${todayStr}`;
  let cachedDateAgg = snapshot._memo?.get(dateAggMemoKey);
  if (!cachedDateAgg) {
    const turnsForDates =
      timeZone !== snapshot.timeZone
        ? reprojectTurnsToTimeZone(snapshot.allTurns, timeZone)
        : snapshot.allTurns;
    const start30d = addCalendarDays(todayStr, -29);
    const thisMonthPrefix = todayStr.slice(0, 7);
    const todayAgg = { totalTokens: 0, turns: 0, sessionsCount: 0, costUsd: 0, cacheSavedUsd: 0 };
    const last30dAgg = { totalTokens: 0, turns: 0, costUsd: 0 };
    const todaySessionIds = new Set();
    let monthCostUsd = 0;
    let tInput = 0;
    let tCacheRead = 0;
    let aInput = 0;
    let aCacheRead = 0;

    for (let i = 0; i < turnsForDates.length; i++) {
      const t = turnsForDates[i];
      aInput += t.inputTokens || 0;
      aCacheRead += t.cacheReadTokens || 0;
      const ld = t.localDate;
      if (ld === todayStr) {
        todayAgg.totalTokens += t.totalTokens || 0;
        todayAgg.turns += 1;
        todayAgg.costUsd += t.costUsd || 0;
        todayAgg.cacheSavedUsd += t.cacheSavedUsd || 0;
        tInput += t.inputTokens || 0;
        tCacheRead += t.cacheReadTokens || 0;
        if (t.rootConversationId) todaySessionIds.add(t.rootConversationId);
      }
      if (ld >= start30d && ld <= todayStr) {
        last30dAgg.totalTokens += t.totalTokens || 0;
        last30dAgg.turns += 1;
        last30dAgg.costUsd += t.costUsd || 0;
      }
      if (typeof ld === "string" && ld.startsWith(thisMonthPrefix)) {
        monthCostUsd += t.costUsd || 0;
      }
    }
    todayAgg.sessionsCount = todaySessionIds.size;
    todayAgg.cacheSavedUsd = Number(todayAgg.cacheSavedUsd.toFixed(4));
    const tDenom = tInput + tCacheRead;
    todayAgg.inputTokens = tInput;
    todayAgg.cacheReadTokens = tCacheRead;
    todayAgg.cacheHitRate = tDenom > 0 ? tCacheRead / tDenom : null;

    cachedDateAgg = {
      todayStats: todayAgg,
      last30dStats: last30dAgg,
      petThisMonthCostUsd: monthCostUsd,
      todayInput: tInput,
      todayCacheRead: tCacheRead,
      allInput: aInput,
      allCacheRead: aCacheRead,
    };
    snapshot._memo?.set(dateAggMemoKey, cachedDateAgg);
  }
  const todayStats = { ...cachedDateAgg.todayStats };
  const last30dStats = { ...cachedDateAgg.last30dStats };
  const petThisMonthCostUsd = cachedDateAgg.petThisMonthCostUsd;
  const todayDenom = cachedDateAgg.todayInput + cachedDateAgg.todayCacheRead;
  const allDenom = cachedDateAgg.allInput + cachedDateAgg.allCacheRead;

  const cacheHitRate =
    todayDenom > 0
      ? cachedDateAgg.todayCacheRead / todayDenom
      : allDenom > 0
        ? cachedDateAgg.allCacheRead / allDenom
        : 0;

  const activeRootId = activeConv ? activeConv.rootConversationId || activeConv.conversationId : null;
  let lastTurnCacheHitRate = null;
  let sessInput = 0;
  let sessCacheRead = 0;
  let sessCacheSavedUsd = 0;
  let sessCostUsd = 0;
  let sessTurns = 0;
  let sessLastStepMs = 0;
  if (activeRootId) {
    const rootTurns = [];
    if (snapshot._hasMaxTurnMsIndex) {
      for (const c of snapshot.conversations.values()) {
        if (c.rootConversationId === activeRootId || c.conversationId === activeRootId) {
          const turns = c.turns;
          if (Array.isArray(turns)) {
            for (let i = 0; i < turns.length; i++) rootTurns.push(turns[i]);
          }
        }
      }
    } else {
      for (let i = 0; i < snapshot.allTurns.length; i++) {
        const t = snapshot.allTurns[i];
        if (t.rootConversationId === activeRootId || t.conversationId === activeRootId) {
          rootTurns.push(t);
        }
      }
    }
    if (rootTurns.length > 1) {
      rootTurns.sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
    }
    for (let i = 0; i < rootTurns.length; i++) {
      const t = rootTurns[i];
      const pTok = (t.inputTokens || 0) + (t.cacheReadTokens || 0);
      sessInput += t.inputTokens || 0;
      sessCacheRead += t.cacheReadTokens || 0;
      sessCacheSavedUsd += t.cacheSavedUsd || 0;
      sessCostUsd += t.costUsd || 0;
      sessTurns += 1;
      if ((t.createdAtMs || 0) > sessLastStepMs) sessLastStepMs = t.createdAtMs || 0;
      if (pTok > 0) {
        lastTurnCacheHitRate = (t.cacheReadTokens || 0) / pTok;
      }
    }
  }
  const sessDenom = sessInput + sessCacheRead;
  const sessionCacheHitRate = sessDenom > 0 ? sessCacheRead / sessDenom : null;

  let lastTtftSec = 0;
  if (latestModelTurn && (latestModelTurn.ttftSec || 0) > 0) {
    lastTtftSec = Number(latestModelTurn.ttftSec.toFixed(2));
  } else if (activeDbMetrics?.ttftCalls > 0 && activeDbMetrics?.ttftSec > 0) {
    lastTtftSec = Number((activeDbMetrics.ttftSec / activeDbMetrics.ttftCalls).toFixed(2));
  }

  // F18: Top 3 parallel root sessions radar (running/waiting prioritized, then most recent)
  const parallelCandidates = rootConvsSorted
    .filter((c) => {
      const tMs = Math.max(c.lastStepMs || 0, c.lastModifiedMs || 0);
      return tMs > 0 && nowMs - tMs <= 24 * 60 * 60_000;
    })
    .map((c) => {
      const cHitl = detectConversationHitl(c, nowMs);
      const tMs = Math.max(c.lastStepMs || 0, c.lastModifiedMs || 0);
      const cAgeMs = Math.max(0, nowMs - tMs);
      const cRunning = c.status === "CASCADE_RUN_STATUS_RUNNING" && !c.killed && cAgeMs < 300_000;
      const runStatus = cHitl?.active
        ? "waiting"
        : cRunning
          ? "running"
          : c.killed || c.lastStep?.isErrorStatus
            ? "error"
            : "idle";
      const lastTurn = c.turns?.length ? c.turns[c.turns.length - 1] : null;
      const cTokens = lastTurn ? (lastTurn.inputTokens || 0) + (lastTurn.cacheReadTokens || 0) : 0;
      const cModelInfo = resolveModelInfo(lastTurn?.model || activeModel);
      const cLimit = cModelInfo?.contextWindow || 512_000;
      const cCtxPct =
        c.conversationId === activeConv?.conversationId
          ? contextPct
          : cTokens > 0 && cLimit > 0
            ? Number(Math.min(100, (cTokens / cLimit) * 100).toFixed(1))
            : 0;
      return {
        conversationId: c.conversationId,
        title: c.rootTitle || c.title || "Antigravity",
        workspaceName: c.workspace || "default-workspace",
        status: runStatus,
        hitlLabel: cHitl?.label || "",
        contextPct: cCtxPct,
        updatedAgoMin: Math.floor(cAgeMs / 60_000),
        lastModifiedMs: tMs,
        _priority: runStatus === "waiting" ? 3 : runStatus === "running" ? 2 : 1,
        _lastMs: tMs,
      };
    })
    .sort((a, b) => b._priority - a._priority || b._lastMs - a._lastMs)
    .slice(0, 3)
    .map(({ _priority, _lastMs, ...rest }) => rest);

  // F15: Strictly monotonic XP & achievements (P1-9 fast formatter + cached per snapshot + P2-8 high-water mark)
  if (!snapshot._achievementsCache || snapshot._achievementsCache.tz !== timeZone || snapshot._achievementsCache.configDir !== configDir) {
    snapshot._achievementsCache = {
      tz: timeZone,
      configDir,
      value: computeAchievements(snapshot, { timeZone, configDir }),
    };
  }
  const achievements = snapshot._achievementsCache.value;

  // F16: Opt-in weather state (zero network when weatherSyncEnabled is false)
  const weather = getCachedWeatherState({
    enabled: Boolean(petSettings.weatherSyncEnabled),
    configDir,
    nowMs,
    noNetwork: Boolean(options.noNetwork),
  });

  const quota = buildQuotaSummaryObject(pools, {
    passiveGemini5hAnchor: snapshot?.latestSwarmGemini5hQuota || null,
    passiveClaude5hAnchor: snapshot?.latestSwarmClaude5hQuota || null,
    configDir,
    allTurns: snapshot?.allTurns,
    nowMs,
    anomalies: anomEval.anomalies,
    bonusResets: anomEval.bonusResets,
    ...passiveForwardOpts,
  });
  const planRoi = computeMonthlyPlanRoi({
    thisMonthCostUsd: petThisMonthCostUsd,
    planTier: quota.planTier,
    carpoolEnabled: Boolean(quota.carpool?.enabled),
    carpoolSeats: quota.carpool?.seats || 1,
  });

  return {
    updatedAt: new Date(nowMs).toISOString(),
    activePoolId,
    possibleAccountSwitchOrReset: pools.some((p) => Boolean(p?.possibleAccountSwitchOrReset)),
    costBasis: quota.costBasis,
    account: quota.account,
    opacity: petSettings.opacity,
    privacyBlur: petSettings.privacyBlur,
    uiScale: petSettings.uiScale,
    live: {
      tokPerSec,
      lastTtftSec,
      lastTurnCacheHitRate,
      sessionCacheHitRate,
      sessionCacheSavedUsd: Number(sessCacheSavedUsd.toFixed(4)),
      sessionCostUsd: Number(sessCostUsd.toFixed(4)),
      sessionTurns: sessTurns,
      contextPct,
      lastStepMs: sessLastStepMs || activeConv?.lastStepMs || activeConv?.lastModifiedMs || 0,
      currentModel: activeModel,
      currentModelDisplay: modelInfo.displayName,
      isActive: isRunningActive,
      runningSessions: runningInfo.runningSessions,
      runningCount: runningInfo.runningCount,
      poolActiveCounts: runningInfo.poolActiveCounts,
    },
    alerts,
    pet: {
      mood,
      statusText,
      activeTool,
      activeModel,
      activeModelDisplay: modelInfo.displayName,
      activePoolId,
      conversationTitle: activeConv?.rootTitle || activeConv?.title || "Antigravity",
      contextPct,
      contextTokens,
      contextLimit: effectiveLimit,
      tokPerSec,
      activeSubagents,
      activeSubagentNodes,
      isToolBurst,
      continuousActiveMinutes,
      restDeferred,
      eyeCareDue,
      eyeCareDeferred,
      hitl,
      completion,
      ttftStall,
    },
    parallelRoots: parallelCandidates,
    achievements,
    weather,
    pill: {
      poolId: pillPool.id || activePoolId,
      poolLabel: pillPoolMeta.pillLabel || "Gemini",
      autoTightest: Boolean(petSettings.pillAutoTightest),
      tightestWindow: tightestPoolChoice?.window || null,
      sourceMode: pillSourceMode,
      fiveHourRemainingPct,
      weeklyRemainingPct,
      estimatedFiveHourRemainingPct,
      estimatedWeeklyRemainingPct,
      fiveHourUsedTokens: pillPool.fiveHour?.usedTokens ?? 0,
      fiveHourCostUsd: pillPool.fiveHour?.usedCostUsd ?? 0,
      weeklyUsedTokens: pillPool.weekly?.usedTokens ?? 0,
      weeklyCostUsd: pillPool.weekly?.usedCostUsd ?? 0,
      needsSync:
        Boolean(pillPool.account?.needsCalibration || quota.account?.needsCalibration) ||
        Boolean(quota.driftSync?.syncRecommended) ||
        (pillSourceMode === "calibrated" &&
          Boolean(pillPool.fiveHour?.needsSync || pillPool.weekly?.needsSync)),
      syncHintReason:
        pillPool.account?.needsCalibration || quota.account?.needsCalibration
          ? "account_switch"
          : pillSourceMode === "calibrated" &&
              Boolean(pillPool.fiveHour?.needsSync || pillPool.weekly?.needsSync)
            ? pillPool.fiveHour?.syncHintReason || pillPool.weekly?.syncHintReason || "age"
            : quota.driftSync?.syncRecommended
              ? quota.driftSync.reason || "age"
              : null,
      hoursSinceAnchor: Number.isFinite(pillPool.fiveHour?.hoursSinceAnchor)
        ? pillPool.fiveHour.hoursSinceAnchor
        : Number.isFinite(pillPool.weekly?.hoursSinceAnchor)
          ? pillPool.weekly.hoursSinceAnchor
          : null,
      costSinceAnchorUsd: Number.isFinite(pillPool.fiveHour?.costSinceAnchorUsd)
        ? pillPool.fiveHour.costSinceAnchorUsd
        : Number.isFinite(pillPool.weekly?.costSinceAnchorUsd)
          ? pillPool.weekly.costSinceAnchorUsd
          : 0,
    },
    today: todayStats,
    last30d: last30dStats,
    planRoi,
    activeModel: {
      id: activeModel,
      displayName: modelInfo.displayName,
    },
    cacheHitRate,
    contextPct,
    pools,
    quota,
  };
}

/**
 * Build a Markdown, CSV, or 5-sheet XLSX export payload from analytics output.
 */
export function buildExportReportPayload(analytics = {}, rawFormat = "md", options = {}) {
  const format = String(rawFormat || "md").trim().toLowerCase();
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const timeZone = options.timeZone || getDefaultTimeZone();
  const dateStamp = analytics?.dateRange?.end || formatLocalDate(nowMs, timeZone);

  if (format === "md" || format === "markdown") {
    const anomalies = [];
    for (const s of analytics?.stepDetails || []) {
      if (Array.isArray(s.anomalies) && s.anomalies.length > 0) {
        anomalies.push({
          severity: s.anomalies.includes("high_cost") || s.anomalies.includes("slow_ttft") ? "warn" : "info",
          type: s.anomalies.join(","),
          message: `${s.timeStr || s.timestamp} · ${s.modelDisplay || s.model} (${s.convTitle || s.convId})`,
        });
      }
    }
    const text = buildMarkdownReport(
      {
        ...analytics,
        projects: analytics?.projectRankings || analytics?.projects,
        anomalies,
      },
      { generatedAt: new Date(nowMs).toISOString() }
    );
    return {
      ok: true,
      format: "md",
      filename: `gemipulse-report-${dateStamp}.md`,
      mimeType: "text/markdown; charset=utf-8",
      text,
      base64: Buffer.from(text, "utf8").toString("base64"),
      buffer: Buffer.from(text, "utf8"),
    };
  }

  const steps = Array.isArray(analytics?.stepDetails) ? analytics.stepDetails : [];
  if (format === "csv") {
    const columns = [
      { key: "id", label: "Step ID" },
      { key: "timestamp", label: "Timestamp" },
      { key: "convTitle", label: "Session" },
      { key: "workspace", label: "Workspace" },
      { key: "clientSource", label: "Client Source" },
      { key: "modelDisplay", label: "Model" },
      { key: "pool", label: "Pool" },
      { key: "inputTokens", label: "Input Tokens" },
      { key: "cacheReadTokens", label: "Cache Read Tokens" },
      { key: "thinkingTokens", label: "Thinking Tokens" },
      { key: "textOutputTokens", label: "Text Output Tokens" },
      { key: "outputTokens", label: "Output Tokens" },
      { key: "totalTokens", label: "Total Tokens" },
      { key: "usedTokens", label: "Context Used" },
      { key: "limitTokens", label: "Context Limit" },
      { key: "cacheHitPct", label: "Cache Hit %" },
      { key: "costUsd", label: "Cost USD" },
      { key: "ttftSec", label: "TTFT (s)" },
      { key: "streamingSec", label: "Streaming (s)" },
      { key: "toolTimeSec", label: "Tool Time (s)" },
      { key: "activeTimeSec", label: "Active Time (s)" },
      { key: "decodeTps", label: "Decode TPS" },
      { key: "anomaliesText", label: "Anomalies" },
      { key: "toolsText", label: "Tools" },
    ];
    const rows = steps.map((s) => ({
      ...s,
      anomaliesText: Array.isArray(s.anomalies) ? s.anomalies.join(";") : "",
      toolsText: Array.isArray(s.tools) ? s.tools.join(";") : "",
    }));
    const text = buildSafeCsv(rows, columns);
    return {
      ok: true,
      format: "csv",
      filename: `gemipulse-steps-${dateStamp}.csv`,
      mimeType: "text/csv; charset=utf-8",
      text,
      base64: Buffer.from(text, "utf8").toString("base64"),
      buffer: Buffer.from(text, "utf8"),
    };
  }

  if (format === "xlsx") {
    const kpi = analytics?.kpi || {};
    const roi = analytics?.cacheRoi || {};
    const pools = Array.isArray(analytics?.pools) ? analytics.pools : [];
    const overviewRows = [
      ["Range", `${analytics?.dateRange?.start || ""} ~ ${analytics?.dateRange?.end || ""}`],
      ["Total Tokens", kpi.totalTokens || 0],
      ["Input Tokens", kpi.inputTokens || 0],
      ["Cache Read Tokens", kpi.cacheReadTokens || 0],
      ["Output Tokens", kpi.outputTokens || 0],
      ["Total Turns", kpi.totalTurns || 0],
      ["Sessions", kpi.sessionCount || 0],
      ["Actual Cost USD", Number((roi.actualCostUsd ?? kpi.estimatedCostUsd ?? 0).toFixed(4))],
      ["Cost Without Cache USD", Number((roi.costWithoutCacheUsd ?? 0).toFixed(4))],
      ["Cache Dollars Saved USD", Number((roi.dollarsSavedUsd ?? kpi.cacheSavedUsd ?? 0).toFixed(4))],
      ["Cache Savings %", roi.savingsPct ?? 0],
      ["Cache Hit Ratio %", roi.cacheHitRatioPct ?? Number(((kpi.cacheHitRate || 0) * 100).toFixed(1))],
    ];
    for (const p of pools) {
      for (const [winLabel, win] of [["5h", p?.fiveHour], ["7d", p?.weekly]]) {
        if (!win) continue;
        overviewRows.push([
          `${p.name || p.id} (${winLabel}) Remaining %`,
          win.remainingPct ?? win.estimatedRemainingPct ?? "",
        ]);
      }
    }

    const models = (analytics?.models || []).map((m) => ({
      modelDisplay: m.modelDisplay || m.model,
      model: m.model,
      poolName: m.poolName || m.poolId || "",
      turns: m.turns || 0,
      totalTokens: m.totalTokens || 0,
      inputTokens: m.inputTokens || 0,
      cacheReadTokens: m.cacheReadTokens || 0,
      outputTokens: m.outputTokens || 0,
      cacheHitPct: Number(((m.cacheHitRate || 0) * 100).toFixed(1)),
      sharePct: m.sharePct ?? 0,
      costSharePct: m.costSharePct ?? 0,
      estimatedCostUsd: Number((m.estimatedCostUsd || 0).toFixed(4)),
      cacheSavedUsd: Number((m.cacheSavedUsd || 0).toFixed(4)),
    }));

    const projects = (analytics?.projectRankings || []).map((p) => ({
      workspace: p.workspace,
      label: p.label,
      sessions: p.sessions || 0,
      calls: p.calls || 0,
      tokens: p.tokens || 0,
      cacheHitPct: p.cacheHitPct ?? 0,
      costUsd: Number((p.costUsd || 0).toFixed(4)),
      lastActiveAt: p.lastActiveAt || "",
    }));

    const sessionsSource = analytics?.insights?.sessionCards || analytics?.sessions?.items || [];
    const sessions = sessionsSource.map((s) => ({
      conversationId: s.conversationId,
      title: s.title || "",
      workspace: s.workspace || "",
      primaryModelDisplay: s.primaryModelDisplay || "",
      turns: s.turns || 0,
      mainTurns: s.mainTurns || 0,
      subagentTurns: s.subagentTurns || 0,
      totalTokens: s.totalTokens || 0,
      cacheHitPct: Number(((s.cacheRate || 0) * 100).toFixed(1)),
      contextUsed: s.contextUsed || 0,
      contextLimit: s.contextLimit || 0,
      contextPct: s.contextPct || 0,
      estimatedCostUsd: Number((s.estimatedCostUsd || 0).toFixed(4)),
      lastActiveTime: s.lastActiveTime || "",
    }));

    const stepRows = steps.map((s) => ({
      id: s.id,
      timestamp: s.timestamp,
      convTitle: s.convTitle,
      workspace: s.workspace,
      clientSource: s.clientSource,
      modelDisplay: s.modelDisplay || s.model,
      pool: s.pool,
      inputTokens: s.inputTokens,
      cacheReadTokens: s.cacheReadTokens,
      thinkingTokens: s.thinkingTokens,
      textOutputTokens: s.textOutputTokens,
      totalTokens: s.totalTokens,
      usedTokens: s.usedTokens,
      limitTokens: s.limitTokens,
      cacheHitPct: s.cacheHitPct,
      costUsd: s.costUsd,
      ttftSec: s.ttftSec,
      streamingSec: s.streamingSec,
      toolTimeSec: s.toolTimeSec,
      activeTimeSec: s.activeTimeSec,
      decodeTps: s.decodeTps,
      anomalies: Array.isArray(s.anomalies) ? s.anomalies.join(";") : "",
      tools: Array.isArray(s.tools) ? s.tools.join(";") : "",
    }));

    const sheets = [
      {
        name: "Overview",
        columns: [
          { key: 0, label: "Metric" },
          { key: 1, label: "Value" },
        ],
        rows: overviewRows,
      },
      {
        name: "Models",
        columns: [
          { key: "modelDisplay", label: "Model" },
          { key: "model", label: "Model ID" },
          { key: "poolName", label: "Pool" },
          { key: "turns", label: "Turns" },
          { key: "totalTokens", label: "Total Tokens" },
          { key: "inputTokens", label: "Input Tokens" },
          { key: "cacheReadTokens", label: "Cache Read Tokens" },
          { key: "outputTokens", label: "Output Tokens" },
          { key: "cacheHitPct", label: "Cache Hit %" },
          { key: "sharePct", label: "Token Share %" },
          { key: "costSharePct", label: "Cost Share %" },
          { key: "estimatedCostUsd", label: "Est. Cost USD" },
          { key: "cacheSavedUsd", label: "Cache Saved USD" },
        ],
        rows: models,
      },
      {
        name: "Projects",
        columns: [
          { key: "workspace", label: "Workspace" },
          { key: "label", label: "Label" },
          { key: "sessions", label: "Sessions" },
          { key: "calls", label: "Calls" },
          { key: "tokens", label: "Tokens" },
          { key: "cacheHitPct", label: "Cache Hit %" },
          { key: "costUsd", label: "Est. Cost USD" },
          { key: "lastActiveAt", label: "Last Active" },
        ],
        rows: projects,
      },
      {
        name: "Sessions",
        columns: [
          { key: "conversationId", label: "Session ID" },
          { key: "title", label: "Title" },
          { key: "workspace", label: "Workspace" },
          { key: "primaryModelDisplay", label: "Primary Model" },
          { key: "turns", label: "Turns" },
          { key: "mainTurns", label: "Main Turns" },
          { key: "subagentTurns", label: "Subagent Turns" },
          { key: "totalTokens", label: "Total Tokens" },
          { key: "cacheHitPct", label: "Cache Hit %" },
          { key: "contextUsed", label: "Context Used" },
          { key: "contextLimit", label: "Context Limit" },
          { key: "contextPct", label: "Context %" },
          { key: "estimatedCostUsd", label: "Est. Cost USD" },
          { key: "lastActiveTime", label: "Last Active" },
        ],
        rows: sessions,
      },
      {
        name: "Steps",
        columns: [
          { key: "id", label: "Step ID" },
          { key: "timestamp", label: "Timestamp" },
          { key: "convTitle", label: "Session" },
          { key: "workspace", label: "Workspace" },
          { key: "clientSource", label: "Client Source" },
          { key: "modelDisplay", label: "Model" },
          { key: "pool", label: "Pool" },
          { key: "inputTokens", label: "Input" },
          { key: "cacheReadTokens", label: "Cache Read" },
          { key: "thinkingTokens", label: "Thinking" },
          { key: "textOutputTokens", label: "Text Output" },
          { key: "totalTokens", label: "Total Tokens" },
          { key: "usedTokens", label: "Context Used" },
          { key: "limitTokens", label: "Context Limit" },
          { key: "cacheHitPct", label: "Cache Hit %" },
          { key: "costUsd", label: "Cost USD" },
          { key: "ttftSec", label: "TTFT (s)" },
          { key: "streamingSec", label: "Stream (s)" },
          { key: "toolTimeSec", label: "Tool (s)" },
          { key: "activeTimeSec", label: "Active (s)" },
          { key: "decodeTps", label: "Decode TPS" },
          { key: "anomalies", label: "Anomalies" },
          { key: "tools", label: "Tools" },
        ],
        rows: stepRows,
      },
    ];
    const buffer = buildSafeXlsxBuffer(sheets);
    return {
      ok: true,
      format: "xlsx",
      filename: `gemipulse-report-${dateStamp}.xlsx`,
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      base64: buffer.toString("base64"),
      buffer,
    };
  }

  const err = new Error(`Unsupported export format: ${rawFormat}`);
  err.statusCode = 400;
  throw err;
}

/**
 * Validate and restore quotaConfig and/or petSettings from a backup payload.
 */
export function importSettingsBackup(payload = {}, options = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    const err = new Error("Invalid backup payload");
    err.statusCode = 400;
    throw err;
  }
  const configDir = options.configDir || DEFAULT_CONFIG_DIR;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  ensureMigratedConfigDir(configDir);

  const hasQuota = payload.quotaConfig && typeof payload.quotaConfig === "object" && !Array.isArray(payload.quotaConfig);
  const hasPet = payload.petSettings && typeof payload.petSettings === "object" && !Array.isArray(payload.petSettings);
  if (!hasQuota && !hasPet) {
    const err = new Error("Backup payload must contain quotaConfig or petSettings");
    err.statusCode = 400;
    throw err;
  }

  let petSettings = null;
  if (hasPet) {
    petSettings = savePetSettings(payload.petSettings, configDir);
  }

  let quotaConfig = null;
  if (hasQuota) {
    const qc = payload.quotaConfig;
    if (qc.pools !== undefined && (typeof qc.pools !== "object" || Array.isArray(qc.pools) || qc.pools === null)) {
      const err = new Error("Invalid quotaConfig.pools");
      err.statusCode = 400;
      throw err;
    }
    const candidate = {
      version: 1,
      ...(typeof qc.costBasis === "string" ? { costBasis: qc.costBasis } : {}),
      planTier: normalizePlanTier(qc.planTier),
      ...(qc.activeAccountKey !== undefined ? { activeAccountKey: qc.activeAccountKey } : {}),
      ...(qc.activeAccountLabel !== undefined ? { activeAccountLabel: qc.activeAccountLabel } : {}),
      ...(qc.accountSwitchedAt !== undefined ? { accountSwitchedAt: qc.accountSwitchedAt } : {}),
      ...(qc.needsCalibration !== undefined ? { needsCalibration: qc.needsCalibration } : {}),
      ...(qc.accounts && typeof qc.accounts === "object" && !Array.isArray(qc.accounts)
        ? { accounts: qc.accounts }
        : {}),
      updatedAt: new Date(nowMs).toISOString(),
      pools: qc.pools || {},
    };
    fs.mkdirSync(configDir, { recursive: true });
    const quotaPath = path.join(configDir, "quota_config.json");
    writeFileAtomicSync(quotaPath, `${JSON.stringify(candidate, null, 2)}\n`, { encoding: "utf8" });
    quotaConfig = loadQuotaConfig(configDir);
    writeFileAtomicSync(quotaPath, `${JSON.stringify(quotaConfig, null, 2)}\n`, { encoding: "utf8" });
  }

  return {
    quotaConfig: quotaConfig || loadQuotaConfig(configDir),
    petSettings: petSettings || loadPetSettings(configDir),
  };
}
