import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { ensureMigratedConfigDir } from "./config-dir.mjs";

export const TELEMETRY_HISTORY_FILENAME = "telemetry_history.db";
export const TELEMETRY_HISTORY_SCHEMA_VERSION = 1;

const SQLITE_IN_CHUNK_SIZE = 400;

const historyReadCache = new Map();
const seededParseCacheSigByKey = new Map();
let historyStoreRevision = 1;

function isHistoryArchiveDisabled() {
  return process.env.GEMIPULSE_DISABLE_HISTORY_ARCHIVE === "1";
}

function statSafe(targetPath) {
  try {
    return fs.statSync(targetPath);
  } catch {
    return null;
  }
}

function isRetryableSqliteOpenOrLockError(err) {
  if (!err) return false;
  const hay = `${err.code || ""} ${err.errstr || ""} ${err.message || ""}`;
  return /SQLITE_BUSY|SQLITE_LOCKED|SQLITE_CANTOPEN|SQLITE_READONLY|SQLITE_IOERR|database is locked|database is busy|unable to open|readonly database|disk I\/O error/i.test(
    hay
  );
}

function openHistoryDbReadOnly(dbPath) {
  const fileUriBase = pathToFileURL(path.resolve(dbPath)).href;
  let db = null;
  try {
    db = new DatabaseSync(`${fileUriBase}?mode=ro`, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 3000;");
    return db;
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
      db = new DatabaseSync(`${fileUriBase}?mode=ro&immutable=1`, { readOnly: true });
      return db;
    }
    throw err;
  }
}

function openHistoryDbReadWrite(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS archived_conversations (
      antigravity_dir TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      source_sig TEXT NOT NULL,
      has_db INTEGER NOT NULL DEFAULT 0,
      has_transcript INTEGER NOT NULL DEFAULT 0,
      db_calls_count INTEGER NOT NULL DEFAULT 0,
      transcript_turns_count INTEGER NOT NULL DEFAULT 0,
      db_birthtime_ms INTEGER NOT NULL DEFAULT 0,
      last_active_ms INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      updated_at_ms INTEGER NOT NULL,
      payload_gz BLOB NOT NULL,
      PRIMARY KEY (antigravity_dir, conversation_id)
    );
    CREATE INDEX IF NOT EXISTS idx_archived_conv_dir_updated
      ON archived_conversations (antigravity_dir, updated_at_ms);
    CREATE TABLE IF NOT EXISTS history_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  db.prepare("INSERT OR IGNORE INTO history_meta (key, value) VALUES (?, ?)").run(
    "schema_version",
    String(TELEMETRY_HISTORY_SCHEMA_VERSION)
  );
  return db;
}

/**
 * Compute a deterministic source signature for one conversation's SQLite, transcript, and summary inputs.
 */
export function computeConversationSourceSig(dbEntry, transcript, summary = null, parentIdFromMap = "") {
  const calls = Array.isArray(dbEntry?.calls) ? dbEntry.calls : [];
  const dbCalls = calls.length;
  const dbMtime = Number(dbEntry?.mtimeMs) || 0;
  let dbTokSum = 0;
  let dbHashDigest = "";
  if (dbCalls > 0) {
    const hash = crypto.createHash("sha256");
    for (let i = 0; i < dbCalls; i++) {
      const c = calls[i];
      dbTokSum += Math.max(0, Number(c?.totalTokens) || 0);
      hash.update(String(c?.blobHash || ""));
      hash.update(",");
    }
    dbHashDigest = hash.digest("hex").slice(0, 16);
  }
  const trTurns = Array.isArray(transcript?.turns) ? transcript.turns.length : 0;
  const trMtime = Number(transcript?.mtimeMs) || 0;
  const sumSteps = Number(summary?.stepCount) || 0;
  const sumMod = Number(summary?.lastModifiedMs) || 0;
  const sumParent = String(summary?.parentConversationId || parentIdFromMap || "");
  const sumSource = String(summary?.source || "");
  const sumWs = String(summary?.workspace || "");
  const sumTitle = String(summary?.title || "");
  return `v2|${dbCalls}:${dbMtime}:${dbTokSum}:${dbHashDigest}|${trTurns}:${trMtime}|${sumSteps}:${sumMod}:${sumParent}:${sumSource}:${sumWs}:${sumTitle}`;
}

/**
 * Strip volatile live-only fields and normalize a conversation archive payload.
 */
export function sanitizeArchiveRecord({
  conversationId,
  dbEntry = null,
  transcript = null,
  summary = null,
  parentIdFromMap = "",
}) {
  const convId = String(conversationId || "").trim();
  const parentEdge = String(summary?.parentConversationId || parentIdFromMap || "").trim();

  let sanitizedSummary = null;
  if (summary && typeof summary === "object") {
    sanitizedSummary = {
      conversationId: String(summary.conversationId || convId),
      title: typeof summary.title === "string" ? summary.title : "",
      preview: typeof summary.preview === "string" ? summary.preview : "",
      workspace: typeof summary.workspace === "string" ? summary.workspace : "",
      stepCount: Number(summary.stepCount) || 0,
      lastModifiedMs: Number(summary.lastModifiedMs) || 0,
      source: typeof summary.source === "string" ? summary.source : "",
      agentName: typeof summary.agentName === "string" ? summary.agentName : "",
      parentConversationId: parentEdge,
      nestingDepth: Number(summary.nestingDepth) || (parentEdge ? 1 : 0),
    };
  } else if (parentEdge) {
    sanitizedSummary = {
      conversationId: convId,
      title: "",
      preview: "",
      workspace: "",
      stepCount: 0,
      lastModifiedMs: 0,
      source: "",
      agentName: "",
      parentConversationId: parentEdge,
      nestingDepth: 1,
    };
  }

  let sanitizedDbEntry = null;
  if (dbEntry && typeof dbEntry === "object" && Array.isArray(dbEntry.calls)) {
    sanitizedDbEntry = {
      conversationId: String(dbEntry.conversationId || convId),
      birthtimeMs: Number(dbEntry.birthtimeMs) || 0,
      mtimeMs: Number(dbEntry.mtimeMs) || 0,
      calls: dbEntry.calls,
      metrics: dbEntry.metrics || null,
      compactedCount: Number(dbEntry.compactedCount) || 0,
      step15Count: Number(dbEntry.step15Count) || 0,
    };
  }

  let sanitizedTranscript = null;
  if (transcript && typeof transcript === "object") {
    sanitizedTranscript = {
      mtimeMs: Number(transcript.mtimeMs) || 0,
      firstStepIsSystemMessage: Boolean(transcript.firstStepIsSystemMessage),
      firstUserPrompt: typeof transcript.firstUserPrompt === "string" ? transcript.firstUserPrompt : "",
      lastUserPrompt: typeof transcript.lastUserPrompt === "string" ? transcript.lastUserPrompt : "",
      senderHint: typeof transcript.senderHint === "string" ? transcript.senderHint : "",
      lastStepMs: Number(transcript.lastStepMs) || 0,
      lastStepEndMs: Number(transcript.lastStepEndMs) || 0,
      lastUserInputMs: Number(transcript.lastUserInputMs) || 0,
      lastTokPerSec: Number(transcript.lastTokPerSec) || 0,
      turns: Array.isArray(transcript.turns) ? transcript.turns : [],
    };
  }

  return {
    v: TELEMETRY_HISTORY_SCHEMA_VERSION,
    conversationId: convId,
    summary: sanitizedSummary,
    dbEntry: sanitizedDbEntry,
    transcript: sanitizedTranscript,
  };
}

function mergeSummaryMonotonic(existingSum, incomingSum) {
  if (!existingSum && !incomingSum) return null;
  if (!existingSum) return incomingSum;
  if (!incomingSum) return existingSum;

  const pickNonEmpty = (inc, ext) => {
    const a = typeof inc === "string" ? inc.trim() : "";
    const b = typeof ext === "string" ? ext.trim() : "";
    return a || b;
  };
  const pickWorkspace = (inc, ext) => {
    const a = typeof inc === "string" ? inc.trim() : "";
    const b = typeof ext === "string" ? ext.trim() : "";
    if (a && a !== "default-workspace") return a;
    if (b && b !== "default-workspace") return b;
    return a || b;
  };

  return {
    conversationId: incomingSum.conversationId || existingSum.conversationId || "",
    title: pickNonEmpty(incomingSum.title, existingSum.title),
    preview: pickNonEmpty(incomingSum.preview, existingSum.preview),
    workspace: pickWorkspace(incomingSum.workspace, existingSum.workspace),
    stepCount: Math.max(Number(existingSum.stepCount) || 0, Number(incomingSum.stepCount) || 0),
    lastModifiedMs: Math.max(
      Number(existingSum.lastModifiedMs) || 0,
      Number(incomingSum.lastModifiedMs) || 0
    ),
    source: pickNonEmpty(incomingSum.source, existingSum.source),
    agentName: pickNonEmpty(incomingSum.agentName, existingSum.agentName),
    parentConversationId: pickNonEmpty(
      incomingSum.parentConversationId,
      existingSum.parentConversationId
    ),
    nestingDepth: Math.max(
      Number(existingSum.nestingDepth) || 0,
      Number(incomingSum.nestingDepth) || 0
    ),
  };
}

/**
 * Strictly monotonic merge so mid-deletion races never overwrite richer DB/transcript/summary records.
 */
export function mergeArchivedPayloadsMonotonic(existing, incoming) {
  if (!existing) return incoming;
  if (!incoming) return existing;

  const exDb = existing.dbEntry || null;
  const inDb = incoming.dbEntry || null;
  const exCalls = Array.isArray(exDb?.calls) ? exDb.calls.length : 0;
  const inCalls = Array.isArray(inDb?.calls) ? inDb.calls.length : 0;
  let mergedDb = null;
  if (inCalls > exCalls) {
    mergedDb = inDb;
  } else if (exCalls > inCalls) {
    mergedDb = exDb;
  } else if (inCalls > 0) {
    mergedDb = (Number(inDb?.mtimeMs) || 0) >= (Number(exDb?.mtimeMs) || 0) ? inDb : exDb;
  } else {
    mergedDb = inDb || exDb || null;
  }

  const exTr = existing.transcript || null;
  const inTr = incoming.transcript || null;
  const exTurns = Array.isArray(exTr?.turns) ? exTr.turns.length : 0;
  const inTurns = Array.isArray(inTr?.turns) ? inTr.turns.length : 0;
  let mergedTranscript = null;
  if (inTurns > exTurns) {
    mergedTranscript = inTr;
  } else if (exTurns > inTurns) {
    mergedTranscript = exTr;
  } else if (inTurns > 0) {
    mergedTranscript = (Number(inTr?.mtimeMs) || 0) >= (Number(exTr?.mtimeMs) || 0) ? inTr : exTr;
  } else {
    mergedTranscript = inTr || exTr || null;
  }

  return {
    v: TELEMETRY_HISTORY_SCHEMA_VERSION,
    conversationId: incoming.conversationId || existing.conversationId || "",
    summary: mergeSummaryMonotonic(existing.summary || null, incoming.summary || null),
    dbEntry: mergedDb,
    transcript: mergedTranscript,
  };
}

function computePayloadIndexStats(payload) {
  const calls = Array.isArray(payload?.dbEntry?.calls) ? payload.dbEntry.calls : [];
  const turns = Array.isArray(payload?.transcript?.turns) ? payload.transcript.turns : [];
  const hasDb = calls.length > 0 ? 1 : 0;
  const hasTranscript = turns.length > 0 ? 1 : 0;
  let totalTokens = 0;
  let lastDbCallMs = 0;
  if (hasDb) {
    for (const c of calls) {
      totalTokens += Math.max(0, Number(c?.totalTokens) || 0);
      if ((Number(c?.createdAtMs) || 0) > lastDbCallMs) {
        lastDbCallMs = Number(c.createdAtMs);
      }
    }
  } else {
    for (const t of turns) {
      totalTokens += Math.max(0, Number(t?.totalTokens) || 0);
    }
  }
  const dbBirthtimeMs = Number(payload?.dbEntry?.birthtimeMs) || 0;
  const lastActiveMs = Math.max(
    Number(payload?.summary?.lastModifiedMs) || 0,
    Number(payload?.transcript?.lastStepMs) || 0,
    Number(payload?.dbEntry?.mtimeMs) || 0,
    lastDbCallMs
  );
  return {
    hasDb,
    hasTranscript,
    dbCallsCount: calls.length,
    transcriptTurnsCount: turns.length,
    dbBirthtimeMs,
    lastActiveMs,
    totalTokens,
  };
}

/**
 * Batch-upsert conversation snapshots into <configDir>/telemetry_history.db with monotonic anti-downgrade protection.
 */
export function upsertTelemetryHistoryBatch(configDir, antigravityDir, records, options = {}) {
  if (isHistoryArchiveDisabled() || !configDir || !antigravityDir || !Array.isArray(records) || records.length === 0) {
    return { written: 0, skipped: Array.isArray(records) ? records.length : 0, dbPath: null };
  }

  const resolvedConfigDir = path.resolve(configDir);
  const resolvedAntigravityDir = path.resolve(antigravityDir);
  const dbPath = path.join(resolvedConfigDir, TELEMETRY_HISTORY_FILENAME);

  ensureMigratedConfigDir(resolvedConfigDir);
  fs.mkdirSync(resolvedConfigDir, { recursive: true });

  let db = null;
  let written = 0;
  let skipped = 0;
  try {
    db = openHistoryDbReadWrite(dbPath);
    const selectStmt = db.prepare(
      "SELECT source_sig, payload_gz FROM archived_conversations WHERE antigravity_dir = ? AND conversation_id = ?"
    );
    const upsertStmt = db.prepare(`
      INSERT INTO archived_conversations (
        antigravity_dir, conversation_id, source_sig,
        has_db, has_transcript, db_calls_count, transcript_turns_count,
        db_birthtime_ms, last_active_ms, total_tokens, updated_at_ms, payload_gz
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(antigravity_dir, conversation_id) DO UPDATE SET
        source_sig = excluded.source_sig,
        has_db = excluded.has_db,
        has_transcript = excluded.has_transcript,
        db_calls_count = excluded.db_calls_count,
        transcript_turns_count = excluded.transcript_turns_count,
        db_birthtime_ms = excluded.db_birthtime_ms,
        last_active_ms = excluded.last_active_ms,
        total_tokens = excluded.total_tokens,
        updated_at_ms = excluded.updated_at_ms,
        payload_gz = excluded.payload_gz
    `);

    const nowMs = Date.now();
    db.exec("BEGIN IMMEDIATE;");
    try {
      for (const rec of records) {
        if (!rec || !rec.conversationId) {
          skipped += 1;
          continue;
        }
        const convId = String(rec.conversationId).trim();
        if (!convId) {
          skipped += 1;
          continue;
        }
        const incomingPayload = rec.payload
          ? rec.payload
          : sanitizeArchiveRecord({
              conversationId: convId,
              dbEntry: rec.dbEntry || null,
              transcript: rec.transcript || null,
              summary: rec.summary || null,
              parentIdFromMap: rec.parentIdFromMap || "",
            });
        const incomingSig =
          typeof rec.sourceSig === "string" && rec.sourceSig
            ? rec.sourceSig
            : computeConversationSourceSig(
                incomingPayload.dbEntry,
                incomingPayload.transcript,
                incomingPayload.summary
              );

        const existingRow = selectStmt.get(resolvedAntigravityDir, convId);
        if (existingRow && existingRow.source_sig === incomingSig && !options.force) {
          skipped += 1;
          continue;
        }

        let mergedPayload = incomingPayload;
        let finalSig = incomingSig;
        if (existingRow) {
          try {
            const existingPayload = JSON.parse(
              zlib.gunzipSync(existingRow.payload_gz).toString("utf8")
            );
            mergedPayload = mergeArchivedPayloadsMonotonic(existingPayload, incomingPayload);
            finalSig = computeConversationSourceSig(
              mergedPayload.dbEntry,
              mergedPayload.transcript,
              mergedPayload.summary
            );
            if (finalSig === existingRow.source_sig && !options.force) {
              skipped += 1;
              continue;
            }
          } catch {
            // Corrupt existing blob falls back to incomingPayload
          }
        }

        const idxStats = computePayloadIndexStats(mergedPayload);
        if (idxStats.hasDb === 0 && idxStats.hasTranscript === 0) {
          skipped += 1;
          continue;
        }

        const gz = zlib.gzipSync(Buffer.from(JSON.stringify(mergedPayload), "utf8"), { level: 1 });
        upsertStmt.run(
          resolvedAntigravityDir,
          convId,
          finalSig,
          idxStats.hasDb,
          idxStats.hasTranscript,
          idxStats.dbCallsCount,
          idxStats.transcriptTurnsCount,
          idxStats.dbBirthtimeMs,
          idxStats.lastActiveMs,
          idxStats.totalTokens,
          nowMs,
          gz
        );
        written += 1;
      }
      db.exec("COMMIT;");
    } catch (txErr) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // ignore
      }
      throw txErr;
    }

    if (written > 0) {
      historyStoreRevision += 1;
      const cacheKey = `${resolvedConfigDir}|${resolvedAntigravityDir}`;
      const cached = historyReadCache.get(cacheKey);
      if (cached) cached.dbSig = "";
    }
    const countRow = db
      .prepare("SELECT COUNT(*) AS cnt FROM archived_conversations WHERE antigravity_dir = ?")
      .get(resolvedAntigravityDir);
    return { written, skipped, dbPath, storedTotal: Number(countRow?.cnt) || 0 };
  } catch {
    return { written, skipped, dbPath, storedTotal: 0 };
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

/**
 * Load deleted (or mid-deletion partial) conversations from <configDir>/telemetry_history.db for snapshot assembly.
 * Never creates the DB file if it does not already exist.
 */
export function loadArchivedConversationsForSnapshot(
  configDir,
  antigravityDir,
  liveConvIdsSet,
  liveMissingDbIdsSet = null
) {
  const emptyResult = {
    enabled: !isHistoryArchiveDisabled(),
    exists: false,
    dbPath: configDir ? path.join(path.resolve(configDir), TELEMETRY_HISTORY_FILENAME) : null,
    rev: 0,
    storedTotal: 0,
    metaById: new Map(),
    archivedMap: new Map(),
  };

  if (isHistoryArchiveDisabled() || !configDir || !antigravityDir) {
    return emptyResult;
  }

  const resolvedConfigDir = path.resolve(configDir);
  const resolvedAntigravityDir = path.resolve(antigravityDir);
  const dbPath = path.join(resolvedConfigDir, TELEMETRY_HISTORY_FILENAME);
  const st = statSafe(dbPath);
  if (!st || !st.isFile()) {
    return { ...emptyResult, dbPath };
  }

  const walSt = statSafe(`${dbPath}-wal`);
  const dbSig = `${st.mtimeMs}:${st.size}:${walSt ? walSt.mtimeMs : 0}:${walSt ? walSt.size : 0}`;
  const cacheKey = `${resolvedConfigDir}|${resolvedAntigravityDir}`;
  let cache = historyReadCache.get(cacheKey);
  if (!cache) {
    cache = {
      dbSig: "",
      rev: 0,
      metaById: new Map(),
      decodedById: new Map(),
    };
    historyReadCache.set(cacheKey, cache);
  }

  let db = null;
  try {
    if (cache.dbSig !== dbSig) {
      db = openHistoryDbReadOnly(dbPath);
      const hasTable = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'archived_conversations'")
        .get();
      const nextMeta = new Map();
      if (hasTable) {
        const rows = db
          .prepare(
            `SELECT conversation_id, source_sig, has_db, has_transcript,
                    db_calls_count, transcript_turns_count, updated_at_ms
             FROM archived_conversations
             WHERE antigravity_dir = ?`
          )
          .all(resolvedAntigravityDir);
        for (const r of rows) {
          const cid = String(r.conversation_id || "");
          if (!cid) continue;
          nextMeta.set(cid, {
            sourceSig: String(r.source_sig || ""),
            hasDb: Number(r.has_db) || 0,
            hasTranscript: Number(r.has_transcript) || 0,
            dbCallsCount: Number(r.db_calls_count) || 0,
            transcriptTurnsCount: Number(r.transcript_turns_count) || 0,
            updatedAtMs: Number(r.updated_at_ms) || 0,
          });
        }
      }
      for (const [cid, dec] of cache.decodedById.entries()) {
        const m = nextMeta.get(cid);
        if (!m || m.updatedAtMs !== dec.updatedAtMs) {
          cache.decodedById.delete(cid);
        }
      }
      cache.metaById = nextMeta;
      cache.dbSig = dbSig;
      cache.rev += 1;
      historyStoreRevision += 1;
    }

    const neededIds = [];
    const toFetchIds = [];
    for (const [cid, meta] of cache.metaById.entries()) {
      const isDeletedFromDisk = !liveConvIdsSet || !liveConvIdsSet.has(cid);
      const isMissingDbWhileTranscriptLives =
        Boolean(liveMissingDbIdsSet?.has(cid)) && meta.hasDb === 1;
      if (!isDeletedFromDisk && !isMissingDbWhileTranscriptLives) continue;

      neededIds.push(cid);
      const dec = cache.decodedById.get(cid);
      if (!dec || dec.updatedAtMs !== meta.updatedAtMs) {
        toFetchIds.push(cid);
      }
    }

    if (toFetchIds.length > 0) {
      if (!db) db = openHistoryDbReadOnly(dbPath);
      for (let i = 0; i < toFetchIds.length; i += SQLITE_IN_CHUNK_SIZE) {
        const chunk = toFetchIds.slice(i, i + SQLITE_IN_CHUNK_SIZE);
        const placeholders = chunk.map(() => "?").join(", ");
        const rows = db
          .prepare(
            `SELECT conversation_id, updated_at_ms, payload_gz
             FROM archived_conversations
             WHERE antigravity_dir = ? AND conversation_id IN (${placeholders})`
          )
          .all(resolvedAntigravityDir, ...chunk);
        for (const r of rows) {
          try {
            const payload = JSON.parse(zlib.gunzipSync(r.payload_gz).toString("utf8"));
            cache.decodedById.set(String(r.conversation_id), {
              updatedAtMs: Number(r.updated_at_ms) || 0,
              payload,
            });
          } catch {
            // Skip corrupt payload
          }
        }
      }
    }

    const archivedMap = new Map();
    for (const cid of neededIds) {
      const dec = cache.decodedById.get(cid);
      if (dec?.payload) {
        archivedMap.set(cid, dec.payload);
      }
    }

    return {
      enabled: true,
      exists: true,
      dbPath,
      rev: cache.rev,
      storedTotal: cache.metaById.size,
      metaById: cache.metaById,
      archivedMap,
    };
  } catch {
    return {
      ...emptyResult,
      exists: true,
      dbPath,
      rev: cache.rev,
      storedTotal: cache.metaById.size,
      metaById: cache.metaById,
      archivedMap: new Map(),
    };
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

/**
 * One-time / sig-gated salvage of legacy deleted conversations from telemetry_parse_cache_v4.json.gz
 * into telemetry_history.db before any disk parse-cache flush prunes them.
 */
export function seedHistoryFromParseCache(configDir, antigravityDir, options = {}) {
  if (isHistoryArchiveDisabled() || !configDir || !antigravityDir) {
    return { imported: 0, skipped: true, totalCandidates: 0 };
  }

  const resolvedConfigDir = path.resolve(configDir);
  const resolvedAntigravityDir = path.resolve(antigravityDir);
  const v6Path = path.join(resolvedConfigDir, "telemetry_parse_cache_v6.json.gz");
  const v5Path = path.join(resolvedConfigDir, "telemetry_parse_cache_v5.json.gz");
  const v4Path = path.join(resolvedConfigDir, "telemetry_parse_cache_v4.json.gz");
  const parseCachePath = options.parseCachePath
    ? path.resolve(options.parseCachePath)
    : fs.existsSync(v6Path)
      ? v6Path
      : fs.existsSync(v5Path)
        ? v5Path
        : v4Path;

  const st = statSafe(parseCachePath);
  if (!st || !st.isFile()) {
    return { imported: 0, skipped: true, totalCandidates: 0 };
  }

  const cacheSig = `${path.basename(parseCachePath)}:${st.mtimeMs}:${st.size}`;
  const memKey = `${resolvedConfigDir}|${resolvedAntigravityDir}`;
  const metaKey = `seeded_parse_cache:${resolvedAntigravityDir}`;
  const dbPath = path.join(resolvedConfigDir, TELEMETRY_HISTORY_FILENAME);

  if (!options.force) {
    const cachedSeedSig = seededParseCacheSigByKey.get(memKey);
    if (cachedSeedSig === cacheSig || (cachedSeedSig && !options.parseCachePath)) {
      return { imported: 0, skipped: true, totalCandidates: 0 };
    }
    if (fs.existsSync(dbPath)) {
      let roDb = null;
      try {
        roDb = openHistoryDbReadOnly(dbPath);
        const row = roDb.prepare("SELECT value FROM history_meta WHERE key = ?").get(metaKey);
        if (row && (row.value === cacheSig || !options.parseCachePath)) {
          seededParseCacheSigByKey.set(memKey, cacheSig);
          return { imported: 0, skipped: true, totalCandidates: 0 };
        }
      } catch {
        // Proceed with seeding attempt
      } finally {
        if (roDb) {
          try {
            roDb.close();
          } catch {
            // ignore
          }
        }
      }
    }
  }

  let parsed;
  try {
    const rawGz = fs.readFileSync(parseCachePath);
    parsed = JSON.parse(zlib.gunzipSync(rawGz).toString("utf8"));
  } catch {
    return { imported: 0, skipped: true, totalCandidates: 0 };
  }

  if (!parsed || path.resolve(String(parsed.antigravityDir || "")) !== resolvedAntigravityDir) {
    return { imported: 0, skipped: true, totalCandidates: 0 };
  }

  const convPrefix = path.resolve(path.join(resolvedAntigravityDir, "conversations")) + path.sep;
  const brainPrefix = path.resolve(path.join(resolvedAntigravityDir, "brain")) + path.sep;
  const byId = new Map();

  if (parsed.convDbs && typeof parsed.convDbs === "object") {
    for (const [dbFilePath, rec] of Object.entries(parsed.convDbs)) {
      const resolved = path.resolve(dbFilePath);
      if (!resolved.startsWith(convPrefix)) continue;
      const base = path.basename(resolved);
      if (!base.endsWith(".db") || base.startsWith(".")) continue;
      const convId = base.slice(0, -3).trim();
      if (!convId || !rec?.data || !Array.isArray(rec.data.calls) || rec.data.calls.length === 0) {
        continue;
      }
      const prev = byId.get(convId) || { dbEntry: null, transcript: null };
      prev.dbEntry = rec.data;
      byId.set(convId, prev);
    }
  }

  if (parsed.transcripts && typeof parsed.transcripts === "object") {
    for (const [trFilePath, rec] of Object.entries(parsed.transcripts)) {
      const resolved = path.resolve(trFilePath);
      if (!resolved.startsWith(brainPrefix)) continue;
      const rel = resolved.slice(brainPrefix.length);
      const sepIdx = rel.indexOf(path.sep);
      const convId = (sepIdx >= 0 ? rel.slice(0, sepIdx) : rel).trim();
      if (!convId || convId === "." || convId === "..") continue;
      if (!rec?.data || !Array.isArray(rec.data.turns) || rec.data.turns.length === 0) {
        continue;
      }
      const prev = byId.get(convId) || { dbEntry: null, transcript: null };
      prev.transcript = rec.data;
      byId.set(convId, prev);
    }
  }

  const records = [];
  for (const [convId, parts] of byId.entries()) {
    const payload = sanitizeArchiveRecord({
      conversationId: convId,
      dbEntry: parts.dbEntry,
      transcript: parts.transcript,
      summary: null,
    });
    records.push({
      conversationId: convId,
      payload,
      sourceSig: computeConversationSourceSig(payload.dbEntry, payload.transcript, payload.summary),
    });
  }

  const res =
    records.length > 0
      ? upsertTelemetryHistoryBatch(resolvedConfigDir, resolvedAntigravityDir, records, {
          force: Boolean(options.force),
        })
      : { written: 0, skipped: 0 };

  let metaDb = null;
  try {
    ensureMigratedConfigDir(resolvedConfigDir);
    fs.mkdirSync(resolvedConfigDir, { recursive: true });
    metaDb = openHistoryDbReadWrite(dbPath);
    metaDb
      .prepare(
        "INSERT INTO history_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
      )
      .run(metaKey, cacheSig);
  } catch {
    // non-fatal
  } finally {
    if (metaDb) {
      try {
        metaDb.close();
      } catch {
        // ignore
      }
    }
  }

  seededParseCacheSigByKey.set(memKey, cacheSig);
  return { imported: res.written, skipped: false, totalCandidates: records.length };
}

/**
 * Clear in-memory read cache for telemetry_history.db (never deletes the durable SQLite archive on disk).
 */
export function clearHistoryStoreMemoryCache() {
  historyReadCache.clear();
  seededParseCacheSigByKey.clear();
  historyStoreRevision += 1;
}

export function getHistoryStoreRevision() {
  return historyStoreRevision;
}
