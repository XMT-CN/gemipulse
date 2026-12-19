import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const RETRYABLE_WIN_FS_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const ATOMIC_RENAME_DELAYS_MS = [5, 15, 35, 80, 150];
const SLEEP_SAB = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return;
  try {
    Atomics.wait(SLEEP_SAB, 0, 0, Math.min(1000, Math.round(ms)));
  } catch {
    const end = Date.now() + Math.min(1000, Math.round(ms));
    while (Date.now() < end) {
      // fallback busy wait only when Atomics.wait is unavailable
    }
  }
}

/**
 * Normalize a filesystem path into a canonical comparison key.
 * On Windows, resolves and lowercases so c:\ vs C:\ drive-letter casing never mismatches.
 */
export function normalizePathKey(targetPath, platform = process.platform) {
  if (typeof targetPath !== "string" || !targetPath.trim()) return "";
  const resolved = path.resolve(targetPath);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Compare two filesystem paths after resolving, accounting for Windows case-insensitivity.
 */
export function isSameResolvedPath(pathA, pathB, platform = process.platform) {
  if (typeof pathA !== "string" || typeof pathB !== "string" || !pathA.trim() || !pathB.trim()) {
    return false;
  }
  return normalizePathKey(pathA, platform) === normalizePathKey(pathB, platform);
}

/**
 * Verify whether targetPath is contained inside baseDir (accounting for Windows drive-letter casing).
 */
export function isPathInsideDir(targetPath, baseDir, { strict = true, platform = process.platform } = {}) {
  if (typeof targetPath !== "string" || typeof baseDir !== "string" || !targetPath.trim() || !baseDir.trim()) {
    return false;
  }
  const pathImpl = platform === "win32" ? path.win32 : path;
  const resolvedBase = pathImpl.resolve(baseDir);
  const resolvedTarget = pathImpl.resolve(targetPath);
  const normBase = platform === "win32" ? resolvedBase.toLowerCase() : resolvedBase;
  const normTarget = platform === "win32" ? resolvedTarget.toLowerCase() : resolvedTarget;

  if (normTarget === normBase) {
    return !strict;
  }
  const rel = pathImpl.relative(normBase, normTarget);
  if (!rel || rel === ".") return !strict;
  if (rel === ".." || rel.startsWith(`..${pathImpl.sep}`) || pathImpl.isAbsolute(rel)) {
    return false;
  }
  return true;
}

/**
 * Cross-platform atomic file write with Windows EPERM/EBUSY backoff retry + safe fallback.
 */
export function writeFileAtomicSync(targetPath, data, options = {}) {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const fsImpl = options.fsImpl || fs;
  const platform = options.platform || process.platform;
  const delays = Array.isArray(options.retryDelaysMs) ? options.retryDelaysMs : ATOMIC_RENAME_DELAYS_MS;

  fsImpl.mkdirSync(dir, { recursive: true });
  const rand = crypto.randomBytes(4).toString("hex");
  const tmpPath = path.join(dir, `.${base}.tmp.${process.pid}.${Date.now()}.${rand}`);

  const writeOpts = options.encoding !== undefined
    ? { encoding: options.encoding, ...(options.mode !== undefined ? { mode: options.mode } : {}) }
    : (options.mode !== undefined ? { mode: options.mode } : undefined);

  let tmpWritten = false;
  try {
    if (writeOpts !== undefined) {
      fsImpl.writeFileSync(tmpPath, data, writeOpts);
    } else {
      fsImpl.writeFileSync(tmpPath, data);
    }
    tmpWritten = true;

    let lastErr = null;
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        fsImpl.renameSync(tmpPath, targetPath);
        tmpWritten = false;
        return;
      } catch (err) {
        lastErr = err;
        const code = String(err?.code || "");
        const canRetry = RETRYABLE_WIN_FS_CODES.has(code) && attempt < delays.length;
        if (!canRetry) break;
        sleepSync(delays[attempt]);
      }
    }

    // On Windows, a concurrent reader (e.g. Sidecar / MCP Worker / Defender) may transiently block rename
    // while allowing copy-over; fall back cleanly and remove temp file.
    if (platform === "win32" && lastErr && RETRYABLE_WIN_FS_CODES.has(String(lastErr.code || ""))) {
      fsImpl.copyFileSync(tmpPath, targetPath);
      try {
        fsImpl.unlinkSync(tmpPath);
      } catch {
        // best-effort temp cleanup
      }
      tmpWritten = false;
      return;
    }

    throw lastErr;
  } finally {
    if (tmpWritten) {
      try {
        fsImpl.unlinkSync(tmpPath);
      } catch {
        // ignore temp cleanup failure
      }
    }
  }
}

export function isRetryableSqliteOpenOrLockError(err) {
  if (!err) return false;
  const hay = `${err.code || ""} ${err.errstr || ""} ${err.message || ""}`;
  return /SQLITE_BUSY|SQLITE_LOCKED|SQLITE_CANTOPEN|SQLITE_READONLY|SQLITE_IOERR|database is locked|database is busy|unable to open|readonly database|disk I\/O error/i.test(
    hay
  );
}

/**
 * Open a SQLite database read-only with URI mode=ro + busy_timeout, falling back to immutable=1 on lock errors.
 */
export function openReadOnlySqlite(dbPath, { busyTimeoutMs = 3000 } = {}) {
  const fileUriBase = pathToFileURL(path.resolve(dbPath)).href;
  let db = null;
  try {
    db = new DatabaseSync(`${fileUriBase}?mode=ro`, { readOnly: true });
    if (busyTimeoutMs > 0) {
      db.exec(`PRAGMA busy_timeout = ${Math.round(busyTimeoutMs)};`);
    }
    return { db, openMode: "normal" };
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
      return { db, openMode: "immutable" };
    }
    throw err;
  }
}

/**
 * Candidate paths for Antigravity's read-only app_storage.json across macOS, Windows 11, and Linux.
 */
export function resolveAntigravityAppStoragePaths({
  platform = process.platform,
  env = process.env,
  homedir = os.homedir(),
} = {}) {
  const paths = [];
  if (platform === "win32") {
    const appData = (env?.APPDATA && String(env.APPDATA).trim()) || path.win32.join(homedir, "AppData", "Roaming");
    const localAppData = (env?.LOCALAPPDATA && String(env.LOCALAPPDATA).trim()) || path.win32.join(homedir, "AppData", "Local");
    paths.push(path.win32.join(appData, "Antigravity", "app_storage.json"));
    const localCandidate = path.win32.join(localAppData, "Antigravity", "app_storage.json");
    if (localCandidate.toLowerCase() !== paths[0].toLowerCase()) {
      paths.push(localCandidate);
    }
  } else if (platform === "darwin") {
    paths.push(path.join(homedir, "Library", "Application Support", "Antigravity", "app_storage.json"));
  } else {
    const xdgConfig = (env?.XDG_CONFIG_HOME && String(env.XDG_CONFIG_HOME).trim()) || path.join(homedir, ".config");
    paths.push(path.join(xdgConfig, "Antigravity", "app_storage.json"));
  }
  return paths;
}

/**
 * Reveal a validated local file or directory in the OS native file manager.
 */
export function revealPathInFileManager(resolvedPath, { platform = process.platform, execFileFn = execFile } = {}) {
  return new Promise((resolve, reject) => {
    if (platform === "darwin") {
      execFileFn("open", ["-R", resolvedPath], (err) => {
        if (err) reject(err);
        else resolve({ ok: true, fileManager: "Finder" });
      });
      return;
    }
    if (platform === "win32") {
      const winTarget = path.win32.normalize(resolvedPath);
      execFileFn("explorer.exe", [`/select,${winTarget}`], (err) => {
        // Windows explorer.exe frequently exits with status code 1 even when the folder window opens cleanly.
        if (err && (err.code === "ENOENT" || err.code === "EACCES" || (typeof err.code === "string" && !/^\d+$/.test(err.code)))) {
          reject(err);
        } else {
          resolve({ ok: true, fileManager: "Explorer" });
        }
      });
      return;
    }
    const dirTarget = fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isDirectory()
      ? resolvedPath
      : path.dirname(resolvedPath);
    execFileFn("xdg-open", [dirTarget], (err) => {
      if (err) reject(err);
      else resolve({ ok: true, fileManager: "File Manager" });
    });
  });
}

export function getFileManagerLabel(platform = process.platform) {
  if (platform === "darwin") return "Finder";
  if (platform === "win32") return "文件资源管理器";
  return "文件管理器";
}

export function resolveOverlayBinaryPath(binDir, platform = process.platform) {
  if (!binDir) return null;
  if (platform === "darwin") return path.join(binDir, "gemipulse-pet");
  if (platform === "win32") return path.join(binDir, "gemipulse-pet.exe");
  return null;
}

export function getPlatformCapabilities(binDir = null, platform = process.platform) {
  const overlayBin = resolveOverlayBinaryPath(binDir, platform);
  const desktopPetBinaryPresent = Boolean(overlayBin && fs.existsSync(overlayBin));
  const desktopPetSupported = platform === "darwin" || (platform === "win32" && desktopPetBinaryPresent);
  return {
    platform,
    isMac: platform === "darwin",
    isWindows: platform === "win32",
    isLinux: platform === "linux",
    fileManagerLabel: getFileManagerLabel(platform),
    shortcutMod: platform === "darwin" ? "⌘" : "Ctrl+",
    desktopPetSupported,
    desktopPetBinaryPresent,
    desktopPetPlanned: platform === "win32" && !desktopPetBinaryPresent,
  };
}
