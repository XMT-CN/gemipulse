import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { DEFAULT_CONFIG_DIR, ensureMigratedConfigDir } from "./config-dir.mjs";

const execFileAsync = promisify(execFile);

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".tiff", ".tif", ".bmp", ".heic", ".gif"]);
const TEXT_EXTS = new Set([
  ".txt", ".log", ".json", ".jsonl", ".md", ".csv", ".tsv", ".xml", ".yaml", ".yml",
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".swift", ".go", ".rs", ".java",
  ".sql", ".sh", ".css", ".html", ".toml", ".ini", ".env", ".conf",
]);

const MAX_SINGLE_FILE_BYTES = 100 * 1024 * 1024;
const LARGE_IMAGE_BYTES = 500 * 1024;
const TARGET_IMAGE_BYTES = 280 * 1024;
const TARGET_MAX_EDGE = 1600;
const LARGE_TEXT_BYTES = 20 * 1024;
const MAX_ROTATED_FILES = 30;

const SECRET_PATTERNS = Object.freeze([
  { name: "Google API Key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: "OpenAI / Anthropic Key", re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g },
  { name: "GitHub Token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g },
  { name: "AWS Access Key", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: "Bearer JWT", re: /\bBearer\s+eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { name: "Private Key Block", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g },
]);

function makeHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export function formatBytesShort(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)}MB`;
  if (n >= 1024) return `${Math.round(n / 1024)}KB`;
  return `${Math.round(n)}B`;
}

/**
 * Estimate LLM tokens for mixed CJK + ASCII text cleanly without heavy tokenizers.
 */
export function estimateTextTokens(text) {
  if (typeof text !== "string" || !text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.max(1, Math.ceil(cjk * 0.72 + other / 3.8));
}

/**
 * Detect and optionally redact common plaintext secrets in dropped/copied text.
 */
export function scanAndRedactSecrets(text) {
  if (typeof text !== "string" || !text) {
    return { count: 0, kinds: [], redacted: "" };
  }
  const kinds = new Set();
  let count = 0;
  let redacted = text;
  for (const pat of SECRET_PATTERNS) {
    pat.re.lastIndex = 0;
    redacted = redacted.replace(pat.re, () => {
      count += 1;
      kinds.add(pat.name);
      return "<REDACTED_SECRET>";
    });
  }
  return { count, kinds: [...kinds], redacted };
}

function sanitizeBaseName(name) {
  const stem = path
    .basename(name, path.extname(name))
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return stem || "drop";
}

function ensureDropzoneDir(configDir) {
  ensureMigratedConfigDir(configDir);
  const dir = path.join(configDir, "dropzone");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function rotateDropzoneDir(dropDir, keep = MAX_ROTATED_FILES) {
  try {
    const entries = fs
      .readdirSync(dropDir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const full = path.join(dropDir, e.name);
        return { full, mtimeMs: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of entries.slice(keep)) {
      try {
        fs.unlinkSync(stale.full);
      } catch {
        // ignore best-effort cleanup
      }
    }
  } catch {
    // ignore
  }
}

function detectImageExtensionFromBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return ".png";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return ".png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return ".jpg";
  if ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) ||
      (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a)) return ".tiff";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return ".webp";
  if (buf.toString("ascii", 0, 4) === "GIF8") return ".gif";
  return ".png";
}

function getBlockedPathPrefixes(platform = process.platform, env = process.env, homedir = os.homedir()) {
  const sep = platform === "win32" ? path.win32.sep : path.sep;
  const joinPath = platform === "win32" ? path.win32.join : path.join;
  const list = [
    "/System/",
    "/etc/",
    "/private/etc/",
    "/var/db/",
    "/private/var/db/",
    "/dev/",
    joinPath(homedir, ".ssh") + sep,
    joinPath(homedir, ".gnupg") + sep,
    joinPath(homedir, ".aws") + sep,
    joinPath(homedir, "Library", "Keychains") + sep,
  ];
  const systemRoot = (env?.SystemRoot && String(env.SystemRoot).trim()) || (env?.WINDIR && String(env.WINDIR).trim()) || "C:\\Windows";
  const programData = (env?.ProgramData && String(env.ProgramData).trim()) || "C:\\ProgramData";
  const appData = (env?.APPDATA && String(env.APPDATA).trim()) || path.win32.join(homedir, "AppData", "Roaming");
  const localAppData = (env?.LOCALAPPDATA && String(env.LOCALAPPDATA).trim()) || path.win32.join(homedir, "AppData", "Local");
  list.push(
    systemRoot.replace(/[\\/]+$/, "") + "\\",
    path.win32.join(programData, "Microsoft", "Crypto") + "\\",
    path.win32.join(appData, "Microsoft", "Protect") + "\\",
    path.win32.join(appData, "Microsoft", "Credentials") + "\\",
    path.win32.join(localAppData, "Microsoft", "Credentials") + "\\",
    path.win32.join(homedir, "NTUSER.DAT") + "\\",
  );
  return list;
}

export function isBlockedDropPath(absPath, opts = {}) {
  const normalized = String(absPath || "").trim().toLowerCase();
  if (!normalized) return false;
  const prefixes = getBlockedPathPrefixes(opts.platform, opts.env, opts.homedir).map((p) => p.toLowerCase());
  const normalizedFwd = normalized.replace(/\\/g, "/");
  return prefixes.some((p) => {
    const pFwd = p.replace(/\\/g, "/");
    return normalizedFwd === pFwd.slice(0, -1) || normalizedFwd.startsWith(pFwd);
  });
}

function isBlockedPath(absPath) {
  return isBlockedDropPath(absPath);
}

function assertSafeDropFilePath(rawPath) {
  if (typeof rawPath !== "string" || !rawPath.trim() || rawPath.includes("\0")) {
    throw makeHttpError(400, "Invalid file path");
  }
  const resolved = path.resolve(rawPath.trim());
  if (isBlockedPath(resolved)) {
    throw makeHttpError(403, "Protected system or credential path rejected");
  }
  let real;
  let stat;
  try {
    real = fs.realpathSync(resolved);
    if (isBlockedPath(real)) {
      throw makeHttpError(403, "Protected system or credential path rejected");
    }
    stat = fs.statSync(real);
  } catch (err) {
    if (err?.statusCode) throw err;
    throw makeHttpError(404, `File not found: ${path.basename(resolved)}`);
  }
  if (stat.isDirectory()) return null; // P3-5: skip directories gracefully
  if (!stat.isFile()) {
    throw makeHttpError(400, "Only regular files are supported");
  }
  if (stat.size > MAX_SINGLE_FILE_BYTES) {
    throw makeHttpError(413, "File exceeds 100MB limit");
  }
  return { resolved: real, stat };
}

async function readImageDimensionsWithSips(filePath) {
  if (process.platform !== "darwin") return null;
  try {
    const { stdout } = await execFileAsync("/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", filePath], {
      timeout: 5000,
    });
    const wMatch = stdout.match(/pixelWidth:\s*(\d+)/);
    const hMatch = stdout.match(/pixelHeight:\s*(\d+)/);
    if (!wMatch || !hMatch) return null;
    return { width: Number(wMatch[1]), height: Number(hMatch[1]) };
  } catch {
    return null;
  }
}

async function compressSingleImage(filePath, origSize, dropDir, opts = {}) {
  const maxEdge = Math.max(320, Math.min(2400, Number(opts.maxEdge) || TARGET_MAX_EDGE));
  const targetBytes = Math.max(64 * 1024, Number(opts.targetBytes) || TARGET_IMAGE_BYTES);
  const dims = await readImageDimensionsWithSips(filePath);
  const maxDim = dims ? Math.max(dims.width, dims.height) : 0;
  const ext = path.extname(filePath).toLowerCase();
  const isTiff = ext === ".tiff" || ext === ".tif";
  const needsCompress = origSize > LARGE_IMAGE_BYTES || maxDim > maxEdge || isTiff;

  if (!needsCompress || process.platform !== "darwin") {
    return {
      compressed: false,
      outputPath: filePath,
      originalBytes: origSize,
      outputBytes: origSize,
      dims,
    };
  }

  // Convert small TIFFs losslessly to PNG; compress large/oversized images to <=280KB JPEG (P2-5)
  if (isTiff && origSize <= LARGE_IMAGE_BYTES && maxDim <= maxEdge) {
    const outPng = path.join(dropDir, `${Date.now()}-${sanitizeBaseName(filePath)}.png`);
    await execFileAsync("/usr/bin/sips", ["-s", "format", "png", filePath, "--out", outPng], { timeout: 10000 });
    const pngSize = fs.statSync(outPng).size;
    rotateDropzoneDir(dropDir);
    return {
      compressed: true,
      outputPath: outPng,
      originalBytes: origSize,
      outputBytes: pngSize,
      dims,
    };
  }

  const outName = `${Date.now()}-${sanitizeBaseName(filePath)}.jpg`;
  const outPath = path.join(dropDir, outName);

  const qualities = [78, 66, 54];
  let currentMax = maxEdge;
  let finalBytes = origSize;

  for (let i = 0; i < qualities.length; i++) {
    const q = qualities[i];
    await execFileAsync(
      "/usr/bin/sips",
      ["-Z", String(currentMax), "-s", "format", "jpeg", "-s", "formatOptions", String(q), filePath, "--out", outPath],
      { timeout: 12000 }
    );
    finalBytes = fs.statSync(outPath).size;
    if (finalBytes <= targetBytes) break;
    currentMax = Math.max(960, Math.round(currentMax * 0.82));
  }

  rotateDropzoneDir(dropDir);
  return {
    compressed: true,
    outputPath: outPath,
    originalBytes: origSize,
    outputBytes: finalBytes,
    dims,
  };
}

function resolveFfmpegBin() {
  if (process.platform === "win32") return "ffmpeg";
  for (const cand of ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "ffmpeg"]) {
    if (cand === "ffmpeg" || fs.existsSync(cand)) return cand;
  }
  return "ffmpeg";
}

async function buildContactSheetIfPossible(imagePaths, dropDir, opts = {}) {
  const maxEdge = Math.max(640, Math.min(2000, Number(opts.maxEdge) || TARGET_MAX_EDGE));
  const count = Math.min(16, imagePaths.length);
  const cols = count <= 4 ? 2 : count <= 9 ? 3 : 4;
  const rows = Math.ceil(count / cols);
  const cellW = Math.max(160, Math.floor(maxEdge / cols));
  const outPath = path.join(dropDir, `${Date.now()}-contact-sheet-${count}x.jpg`);

  // Try ffmpeg tile filter with setsar=1 so mixed aspect-ratio inputs never fail concat (P1-6)
  try {
    const ffmpegBin = resolveFfmpegBin();
    const inputs = [];
    const filters = [];
    for (let i = 0; i < count; i++) {
      inputs.push("-i", imagePaths[i]);
      filters.push(
        `[${i}:v]trim=end_frame=1,scale=${cellW}:${cellW}:force_original_aspect_ratio=decrease,pad=${cellW}:${cellW}:(ow-iw)/2:(oh-ih)/2:color=0x111827,setsar=1[v${i}]`
      );
    }
    const stackInputs = Array.from({ length: count }, (_, i) => `[v${i}]`).join("");
    const filterComplex = `${filters.join(";")};${stackInputs}concat=n=${count}:v=1:a=0,tile=${cols}x${rows}:padding=6:margin=6:color=0x0f172a[out]`;
    await execFileAsync(
      ffmpegBin,
      ["-y", ...inputs, "-filter_complex", filterComplex, "-map", "[out]", "-frames:v", "1", "-q:v", "5", outPath],
      { timeout: 20000 }
    );
    if (fs.existsSync(outPath)) {
      const size = fs.statSync(outPath).size;
      if (size > TARGET_IMAGE_BYTES && process.platform === "darwin") {
        await execFileAsync(
          "/usr/bin/sips",
          ["-Z", String(maxEdge), "-s", "format", "jpeg", "-s", "formatOptions", "62", outPath, "--out", outPath],
          { timeout: 8000 }
        );
      }
      rotateDropzoneDir(dropDir);
      return { outputPath: outPath, outputBytes: fs.statSync(outPath).size, count };
    }
  } catch {
    // Fallback below if ffmpeg is unavailable
  }
  return null;
}

/**
 * Ingest dropped files or raw text onto the desktop pet (F06).
 * Returns structured summary + clipboardText ready for instant paste into Antigravity.
 */
export async function ingestDroppedItems(payload = {}, options = {}) {
  const configDir = options.configDir || DEFAULT_CONFIG_DIR;
  const dropDir = ensureDropzoneDir(configDir);
  const startedAtMs = Date.now();
  const timeBudgetMs = Math.max(5000, Number(options.timeBudgetMs) || 45_000);

  // 1. Raw image data URI / base64 drop (detect real magic bytes so TIFF is never mislabeled .png — P2-5)
  if (typeof payload.imageBase64 === "string" && payload.imageBase64.trim()) {
    const raw = payload.imageBase64.trim().replace(/^data:image\/[a-z0-9+.-]+;base64,/i, "");
    const buf = Buffer.from(raw, "base64");
    if (buf.length === 0) throw makeHttpError(400, "Empty image payload");
    if (buf.length > MAX_SINGLE_FILE_BYTES) throw makeHttpError(413, "Image too large");
    const detectedExt = detectImageExtensionFromBuffer(buf);
    const tmpName = `${Date.now()}-${sanitizeBaseName(payload.imageName || "dropped")}${detectedExt}`;
    const tmpPath = path.join(dropDir, tmpName);
    fs.writeFileSync(tmpPath, buf);
    const res = await compressSingleImage(tmpPath, buf.length, dropDir, options);
    if (res.compressed && res.outputPath !== tmpPath) {
      try { fs.unlinkSync(tmpPath); } catch {}
    }
    rotateDropzoneDir(dropDir);
    const summary = res.compressed
      ? `已瘦身 ${formatBytesShort(res.originalBytes)} → ${formatBytesShort(res.outputBytes)} · 路径已复制`
      : `图片已收录 (${formatBytesShort(res.outputBytes)}) · 路径已复制`;
    return {
      ok: true,
      kind: "image",
      count: 1,
      originalBytes: res.originalBytes,
      outputBytes: res.outputBytes,
      outputPaths: [res.outputPath],
      clipboardText: res.outputPath,
      summary,
    };
  }

  // 2. File path list drop
  const rawFiles = Array.isArray(payload.files) ? payload.files.filter((f) => typeof f === "string" && f.trim()) : [];
  if (rawFiles.length > 0) {
    const truncatedCount = Math.max(0, rawFiles.length - 16);
    const checked = rawFiles.slice(0, 16).map((f) => assertSafeDropFilePath(f)).filter(Boolean);
    if (checked.length === 0) {
      throw makeHttpError(400, "No regular files found in drop selection");
    }
    const truncNote = truncatedCount > 0 ? `（仅取前 16 个）` : "";
    const imageItems = checked.filter((c) => IMAGE_EXTS.has(path.extname(c.resolved).toLowerCase()));

    // Multi-image contact sheet (>3 images)
    if (imageItems.length > 3 && imageItems.length === checked.length) {
      const origTotal = imageItems.reduce((sum, item) => sum + item.stat.size, 0);
      const sheet = await buildContactSheetIfPossible(
        imageItems.map((i) => i.resolved),
        dropDir,
        options
      );
      if (sheet) {
        return {
          ok: true,
          kind: "contact_sheet",
          count: sheet.count,
          originalBytes: origTotal,
          outputBytes: sheet.outputBytes,
          outputPaths: [sheet.outputPath],
          clipboardText: sheet.outputPath,
          summary: `${sheet.count} 张图已拼合 (${formatBytesShort(origTotal)} → ${formatBytesShort(sheet.outputBytes)})${truncNote} · 路径已复制`,
        };
      }
    }

    // 1..3 images (or fallback if ffmpeg missing, bounded by timeBudgetMs — P1-5)
    if (imageItems.length > 0 && imageItems.length === checked.length) {
      const outPaths = [];
      let origTotal = 0;
      let outTotal = 0;
      let anyCompressed = false;
      for (const item of imageItems) {
        if (outPaths.length > 0 && Date.now() - startedAtMs > timeBudgetMs) break;
        const res = await compressSingleImage(item.resolved, item.stat.size, dropDir, options);
        if (
          res.compressed &&
          res.outputPath !== item.resolved &&
          path.dirname(item.resolved) === dropDir &&
          path.basename(item.resolved).startsWith("staged-")
        ) {
          try { fs.unlinkSync(item.resolved); } catch {}
        }
        outPaths.push(res.outputPath);
        origTotal += res.originalBytes;
        outTotal += res.outputBytes;
        if (res.compressed) anyCompressed = true;
      }
      const summary = anyCompressed
        ? `${outPaths.length > 1 ? `${outPaths.length} 图` : ""}已瘦身 ${formatBytesShort(origTotal)} → ${formatBytesShort(outTotal)}${truncNote} · 路径已复制`
        : `${outPaths.length > 1 ? `${outPaths.length} 张图片` : "图片"}已就绪 (${formatBytesShort(outTotal)})${truncNote} · 路径已复制`;
      return {
        ok: true,
        kind: "image",
        count: outPaths.length,
        originalBytes: origTotal,
        outputBytes: outTotal,
        outputPaths: outPaths,
        clipboardText: outPaths.join("\n"),
        summary,
      };
    }

    // Single text/log/code file analysis
    if (checked.length === 1) {
      const { resolved, stat } = checked[0];
      const ext = path.extname(resolved).toLowerCase();
      if (TEXT_EXTS.has(ext) || stat.size <= 2 * 1024 * 1024) {
        const sampleBytes = Math.min(stat.size, 256 * 1024);
        const fd = fs.openSync(resolved, "r");
        let buf;
        try {
          buf = Buffer.alloc(sampleBytes);
          fs.readSync(fd, buf, 0, sampleBytes, 0);
        } finally {
          fs.closeSync(fd);
        }
        const looksBinary = buf.includes(0);
        if (!looksBinary) {
          const sampleText = buf.toString("utf8");
          const scaleFactor = sampleBytes > 0 ? stat.size / sampleBytes : 1;
          const estTokens = Math.round(estimateTextTokens(sampleText) * scaleFactor);
          const secrets = scanAndRedactSecrets(sampleText);
          const isLarge = stat.size > LARGE_TEXT_BYTES;
          const tokStr = estTokens >= 1000 ? `${(estTokens / 1000).toFixed(1)}K` : String(estTokens);
          const clipboardText = isLarge
            ? `请委派 research 子代理（Model: "flash"）只读分析 ${resolved}（约 ${formatBytesShort(stat.size)} / ~${tokStr} tok），仅回传高密度结构化结论与关键行号索引。`
            : resolved;
          const secSuffix = secrets.count > 0 ? ` · ⚠含${secrets.count}处疑似密钥` : "";
          const summary = isLarge
            ? `大文件 ${formatBytesShort(stat.size)} (~${tokStr} tok)${secSuffix} · 已复制 flash 摘要指令`
            : `文本 ${formatBytesShort(stat.size)} (~${tokStr} tok)${secSuffix} · 路径已复制`;
          return {
            ok: true,
            kind: "text_file",
            count: 1,
            originalBytes: stat.size,
            outputBytes: stat.size,
            estimatedTokens: estTokens,
            isLargeFile: isLarge,
            secretCount: secrets.count,
            outputPaths: [resolved],
            clipboardText,
            summary,
          };
        }
      }
    }

    // Generic file(s) path copy
    const paths = checked.map((c) => c.resolved);
    return {
      ok: true,
      kind: "files",
      count: paths.length,
      outputPaths: paths,
      clipboardText: paths.join("\n"),
      summary: `已收录 ${paths.length} 个文件路径到剪贴板`,
    };
  }

  // 3. Raw dragged text
  if (typeof payload.text === "string" && payload.text.trim()) {
    const rawText = payload.text;
    const estTokens = estimateTextTokens(rawText);
    const secrets = scanAndRedactSecrets(rawText);
    const tokStr = estTokens >= 1000 ? `${(estTokens / 1000).toFixed(1)}K` : String(estTokens);
    const clipboardText = secrets.count > 0 ? secrets.redacted : rawText;
    const summary = secrets.count > 0
      ? `已脱敏 ${secrets.count} 处密钥 (~${tokStr} tok) · 已写入剪贴板`
      : `约 ${tokStr} tok · 已整理至剪贴板`;
    return {
      ok: true,
      kind: "text",
      count: 1,
      estimatedTokens: estTokens,
      secretCount: secrets.count,
      clipboardText,
      summary,
    };
  }

  throw makeHttpError(400, "No droppable files or text provided");
}
