/**
 * Strictly read-only scanner for ~/.gemini/antigravity/brain storage telemetry and path reveal validation.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readConversationSummaries } from "./telemetry.mjs";

export const DEFAULT_BRAIN_DIR = path.join(os.homedir(), ".gemini", "antigravity", "brain");
export const BRAIN_THRESHOLD_MB = 500;
export const BRAIN_THRESHOLD_BYTES = BRAIN_THRESHOLD_MB * 1024 * 1024;

const sessionDirCache = new Map();

function statSafe(targetPath) {
  try {
    return fs.statSync(targetPath);
  } catch {
    return null;
  }
}

function lstatSafe(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch {
    return null;
  }
}

function extractFirstHeading(filePath) {
  try {
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(2048);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
      if (bytesRead <= 0) return "";
      const text = buf.subarray(0, bytesRead).toString("utf8");
      const lines = text.split(/\r?\n/);
      for (const line of lines) {
        const m = line.match(/^\s*#\s+(.+?)\s*$/);
        if (m && m[1]) return m[1].trim();
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // ignore unreadable file
  }
  return "";
}

function extractDocTitle(sessionDir) {
  const taskTitle = extractFirstHeading(path.join(sessionDir, "task.md"));
  if (taskTitle) return taskTitle;
  const planTitle = extractFirstHeading(path.join(sessionDir, "implementation_plan.md"));
  if (planTitle) return planTitle;
  return "";
}

function resolveParentSummaryTitle(sessionId, summaryById, parentMap) {
  if (!(summaryById instanceof Map)) return "";
  const visited = new Set([sessionId]);
  let curId = sessionId;
  while (true) {
    const cur = summaryById.get(curId);
    const nextParent =
      cur?.parentConversationId ||
      (parentMap instanceof Map ? parentMap.get(curId) : "") ||
      "";
    if (!nextParent || visited.has(nextParent)) break;
    visited.add(nextParent);
    const parentSummary = summaryById.get(nextParent);
    if (typeof parentSummary?.title === "string" && parentSummary.title.trim()) {
      return parentSummary.title.trim();
    }
    curId = nextParent;
  }
  return "";
}

function resolveSessionTitle(docTitle, sessionId, summaryById = null, parentMap = null, titleMap = null) {
  if (docTitle) return docTitle;
  if (titleMap instanceof Map) {
    const mapped = titleMap.get(sessionId);
    if (typeof mapped === "string" && mapped.trim()) return mapped.trim();
  } else if (titleMap && typeof titleMap === "object") {
    const mapped = titleMap[sessionId];
    if (typeof mapped === "string" && mapped.trim()) return mapped.trim();
  }
  const ownSummary = summaryById instanceof Map ? summaryById.get(sessionId) : null;
  if (typeof ownSummary?.title === "string" && ownSummary.title.trim()) {
    return ownSummary.title.trim();
  }
  const parentTitle = resolveParentSummaryTitle(sessionId, summaryById, parentMap);
  if (parentTitle) {
    const agentName = typeof ownSummary?.agentName === "string" ? ownSummary.agentName.trim() : "";
    return agentName ? `${agentName} · ${parentTitle}` : parentTitle;
  }
  return sessionId.slice(0, 8);
}

function computeSessionMtimeSig(sessionDir, rootMtimeMs) {
  const subMtimes = [
    rootMtimeMs,
    statSafe(path.join(sessionDir, ".system_generated"))?.mtimeMs ?? 0,
    statSafe(path.join(sessionDir, ".system_generated", "logs"))?.mtimeMs ?? 0,
    statSafe(path.join(sessionDir, "scratch"))?.mtimeMs ?? 0,
    statSafe(path.join(sessionDir, ".user_uploaded"))?.mtimeMs ?? 0,
    statSafe(path.join(sessionDir, "task.md"))?.mtimeMs ?? 0,
    statSafe(path.join(sessionDir, "implementation_plan.md"))?.mtimeMs ?? 0,
  ];
  return subMtimes.join(":");
}

function classifyRelativePath(relParts) {
  if (relParts.length >= 2 && relParts[0] === ".system_generated" && relParts[1] === "logs") {
    return "logsBytes";
  }
  if (relParts.length >= 1 && relParts[0] === "scratch") {
    return "scratchBytes";
  }
  if (relParts.length >= 1 && relParts[0] === ".user_uploaded") {
    return "uploadsBytes";
  }
  return "artifactsBytes";
}

function scanDirectoryRecursive(dirPath, relParts, totals) {
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(dirPath, entry.name);
    const nextParts = [...relParts, entry.name];
    if (entry.isDirectory()) {
      scanDirectoryRecursive(fullPath, nextParts, totals);
    } else if (entry.isFile()) {
      const st = lstatSafe(fullPath);
      if (!st || !st.isFile()) continue;
      const size = Math.max(0, Number(st.size) || 0);
      const bucket = classifyRelativePath(nextParts);
      totals[bucket] += size;
      totals.totalBytes += size;
    }
  }
}

function scanSingleSession(sessionDir, sessionId, dirMtimeMs) {
  const sig = computeSessionMtimeSig(sessionDir, dirMtimeMs);
  const cached = sessionDirCache.get(sessionDir);
  if (cached && cached.sig === sig) {
    return cached.summary;
  }

  const totals = {
    totalBytes: 0,
    logsBytes: 0,
    scratchBytes: 0,
    uploadsBytes: 0,
    artifactsBytes: 0,
  };
  scanDirectoryRecursive(sessionDir, [], totals);

  const docTitle = extractDocTitle(sessionDir);
  const summary = {
    id: sessionId,
    docTitle,
    totalBytes: totals.totalBytes,
    totalMB: Number((totals.totalBytes / (1024 * 1024)).toFixed(2)),
    logsBytes: totals.logsBytes,
    scratchBytes: totals.scratchBytes,
    uploadsBytes: totals.uploadsBytes,
    artifactsBytes: totals.artifactsBytes,
    mtimeMs: Math.round(dirMtimeMs),
  };

  sessionDirCache.set(sessionDir, { sig, summary });
  return summary;
}

/**
 * Scan brain storage directory (strictly read-only) with mtime-keyed per-session caching.
 */
export function scanBrainStorage(options = {}) {
  const brainDir =
    typeof options.brainDir === "string" && options.brainDir.trim()
      ? options.brainDir.trim()
      : DEFAULT_BRAIN_DIR;
  const antigravityDir =
    typeof options.antigravityDir === "string" && options.antigravityDir.trim()
      ? options.antigravityDir.trim()
      : path.dirname(brainDir);
  const { summaryById, parentMap } = readConversationSummaries(
    path.join(antigravityDir, "conversation_summaries.db")
  );
  const titleMap = options.titleMap || null;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const thresholdBytes =
    Number.isFinite(Number(options.thresholdBytes)) && Number(options.thresholdBytes) > 0
      ? Number(options.thresholdBytes)
      : BRAIN_THRESHOLD_BYTES;
  const thresholdMB = Math.round(thresholdBytes / (1024 * 1024));
  const topLimit = Math.max(1, Math.min(200, Math.round(Number(options.topLimit) || 20)));

  const rootStat = statSafe(brainDir);
  if (!rootStat || !rootStat.isDirectory()) {
    return {
      ok: false,
      brainDir,
      totalBytes: 0,
      totalMB: 0,
      dirCount: 0,
      overThreshold: false,
      thresholdMB,
      breakdown: {
        logsBytes: 0,
        scratchBytes: 0,
        uploadsBytes: 0,
        artifactsBytes: 0,
      },
      topSessions: [],
      scannedAt: new Date(nowMs).toISOString(),
    };
  }

  let entries = [];
  try {
    entries = fs.readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return {
      ok: false,
      brainDir,
      totalBytes: 0,
      totalMB: 0,
      dirCount: 0,
      overThreshold: false,
      thresholdMB,
      breakdown: {
        logsBytes: 0,
        scratchBytes: 0,
        uploadsBytes: 0,
        artifactsBytes: 0,
      },
      topSessions: [],
      scannedAt: new Date(nowMs).toISOString(),
    };
  }

  let totalBytes = 0;
  let logsBytes = 0;
  let scratchBytes = 0;
  let uploadsBytes = 0;
  let artifactsBytes = 0;
  let dirCount = 0;
  const sessions = [];
  const activeDirs = new Set();

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(brainDir, entry.name);
    if (entry.isDirectory()) {
      const st = lstatSafe(fullPath);
      if (!st || !st.isDirectory()) continue;
      dirCount += 1;
      activeDirs.add(fullPath);
      const summary = scanSingleSession(fullPath, entry.name, st.mtimeMs);
      totalBytes += summary.totalBytes;
      logsBytes += summary.logsBytes;
      scratchBytes += summary.scratchBytes;
      uploadsBytes += summary.uploadsBytes;
      artifactsBytes += summary.artifactsBytes;
      const { docTitle, ...rest } = summary;
      sessions.push({
        ...rest,
        title: resolveSessionTitle(docTitle, entry.name, summaryById, parentMap, titleMap),
      });
    } else if (entry.isFile()) {
      const st = lstatSafe(fullPath);
      if (st && st.isFile()) {
        const size = Math.max(0, Number(st.size) || 0);
        totalBytes += size;
        artifactsBytes += size;
      }
    }
  }

  for (const cachedDir of [...sessionDirCache.keys()]) {
    if (!activeDirs.has(cachedDir) && cachedDir.startsWith(brainDir)) {
      sessionDirCache.delete(cachedDir);
    }
  }

  sessions.sort((a, b) => b.totalBytes - a.totalBytes || b.mtimeMs - a.mtimeMs);

  return {
    ok: true,
    brainDir,
    totalBytes,
    totalMB: Number((totalBytes / (1024 * 1024)).toFixed(2)),
    dirCount,
    overThreshold: totalBytes > thresholdBytes,
    thresholdMB,
    breakdown: {
      logsBytes,
      scratchBytes,
      uploadsBytes,
      artifactsBytes,
    },
    topSessions: sessions.slice(0, topLimit),
    scannedAt: new Date(nowMs).toISOString(),
  };
}

/**
 * Resolve realpaths and verify strict containment of targetPath inside brainDir.
 */
export function validateBrainRevealPath(targetPath, brainDir = DEFAULT_BRAIN_DIR) {
  if (typeof targetPath !== "string" || !targetPath.trim()) {
    return { ok: false, resolvedPath: null, error: "Empty target path" };
  }
  if (typeof brainDir !== "string" || !brainDir.trim()) {
    return { ok: false, resolvedPath: null, error: "Empty brainDir" };
  }

  let realRoot;
  let realTarget;
  try {
    realRoot = fs.realpathSync(brainDir);
    realTarget = fs.realpathSync(targetPath);
  } catch (err) {
    return {
      ok: false,
      resolvedPath: null,
      error: err?.message || "Path does not exist",
    };
  }

  const rel = path.relative(realRoot, realTarget);
  const strictlyInside = rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  if (!strictlyInside) {
    return {
      ok: false,
      resolvedPath: null,
      error: "Target path is outside brainDir",
    };
  }

  return {
    ok: true,
    resolvedPath: realTarget,
    brainDir: realRoot,
  };
}
