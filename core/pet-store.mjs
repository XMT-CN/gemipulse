import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VALID_PROP_IDS } from "./achievements.mjs";
import { DEFAULT_CONFIG_DIR, ensureMigratedConfigDir } from "./config-dir.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export { DEFAULT_CONFIG_DIR };
export const DEFAULT_PETS_DIR = path.resolve(__dirname, "..", "pets");

export const PACK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const MAX_ASSET_BYTES = 12 * 1024 * 1024;

export const ALLOWED_MIME_TYPES = Object.freeze({
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
});

const EXT_TO_MIME = Object.freeze({
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
});

const LEGACY_CUSTOM_CANDIDATES = Object.freeze([
  { filename: "custom-pet.png", mime: "image/png" },
  { filename: "custom-pet.gif", mime: "image/gif" },
  { filename: "custom-pet.webp", mime: "image/webp" },
  { filename: "custom-pet.svg", mime: "image/svg+xml" },
]);

export const THEME_MODES = Object.freeze(["system", "light", "dark"]);
export const ROAM_SCOPES = Object.freeze(["fullscreen", "bottom", "notch"]);
export const LEGACY_REMOVED_BUILTIN_IDS = Object.freeze(
  new Set(["neko-maid", "pixel-cat", "orb-spirit", "gemini-star", "gemini-neko", "gemini-witch"])
);

export const DEFAULT_PET_SETTINGS = Object.freeze({
  activePetId: "gemini-neko-tan",
  scale: 1.0,
  opacity: 1.0,
  privacyBlur: false,
  uiScale: 1.0,
  alertUsedThresholdPct: 80,
  alertEnabled: true,
  alertCooldownMin: 30,
  desktopPetEnabled: true,
  showSpeechBubble: true,
  showPill: false,
  compactPill: false,
  roamEnabled: false,
  roamScope: "fullscreen",
  edgePeekEnabled: true,
  edgePeekIdleSec: 35,
  restReminderEnabled: true,
  alwaysOnTop: true,
  clickBehavior: "interact",
  themeMode: "system",
  completionChimeEnabled: false,
  clipboardGuardEnabled: false,
  ghostModeEnabled: false,
  circadianGlowEnabled: true,
  weatherSyncEnabled: false,
  focusMinutes: 0,
  focusEndAtMs: 0,
  equippedProps: Object.freeze([]),
  customPhrases: Object.freeze({}),
});

function makeHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function assertValidPackId(packId) {
  if (typeof packId !== "string" || !PACK_ID_RE.test(packId)) {
    throw makeHttpError(400, "Invalid pet pack id");
  }
}

function resolveInsideDir(baseDir, relPath, { allowNested = false } = {}) {
  if (typeof relPath !== "string" || !relPath || relPath.includes("\0")) {
    throw makeHttpError(400, "Invalid asset path");
  }
  const normalizedRel = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (path.isAbsolute(relPath) || normalizedRel.includes("..") || (!allowNested && normalizedRel.includes("/"))) {
    throw makeHttpError(403, "Path traversal rejected");
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, normalizedRel);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(`${resolvedBase}${path.sep}`)) {
    throw makeHttpError(403, "Path traversal rejected");
  }
  if (fs.existsSync(resolvedTarget) && fs.existsSync(resolvedBase)) {
    const realBase = fs.realpathSync(resolvedBase);
    const realTarget = fs.realpathSync(resolvedTarget);
    if (realTarget !== realBase && !realTarget.startsWith(`${realBase}${path.sep}`)) {
      throw makeHttpError(403, "Symlink traversal rejected");
    }
  }
  return resolvedTarget;
}

function normalizePhrases(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const [keyRaw, val] of Object.entries(raw)) {
    const key = String(keyRaw || "").trim();
    if (!key) continue;
    if (Array.isArray(val)) {
      const cleaned = val.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 24);
      if (cleaned.length > 0) out[key] = cleaned;
    } else if (typeof val === "string" && val.trim()) {
      out[key] = [val.trim()];
    } else if (val && typeof val === "object") {
      const nested = {};
      for (const [stateRaw, subVal] of Object.entries(val)) {
        const stateKey = String(stateRaw || "").trim();
        if (!stateKey) continue;
        if (Array.isArray(subVal)) {
          const cleaned = subVal.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 24);
          if (cleaned.length > 0) nested[stateKey] = cleaned;
        } else if (typeof subVal === "string" && subVal.trim()) {
          nested[stateKey] = [subVal.trim()];
        }
      }
      if (Object.keys(nested).length > 0) out[key] = nested;
    }
  }
  return out;
}

function clampBoundedInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function readPackDescriptor(packDir, packId, builtin, sourceMeta = {}) {
  const manifestPath = path.join(packDir, "pet.json");
  if (!fs.existsSync(manifestPath)) return null;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;

  const assetUrls = {};
  if (raw.assets && typeof raw.assets === "object" && !Array.isArray(raw.assets)) {
    for (const [stateKey, fileName] of Object.entries(raw.assets)) {
      if (typeof fileName !== "string" || !fileName.trim()) continue;
      const cleanName = fileName.trim();
      try {
        const target = resolveInsideDir(packDir, cleanName);
        if (fs.existsSync(target)) {
          assetUrls[stateKey] = `/api/pet-asset?id=${encodeURIComponent(packId)}&file=${encodeURIComponent(cleanName)}`;
        }
      } catch {
        // skip invalid manifest path
      }
    }
  }

  const resolvedType = typeof raw.type === "string" ? raw.type : builtin ? "states" : "single";
  const spritesheet = raw.spritesheet && typeof raw.spritesheet === "object" ? { ...raw.spritesheet } : undefined;

  if (resolvedType === "spritesheet" && spritesheet) {
    const sheetFile = spritesheet.image || spritesheet.src || raw.assets?.sheet || raw.assets?.spritesheet;
    if (typeof sheetFile === "string" && sheetFile && !assetUrls.sheet) {
      try {
        const target = resolveInsideDir(packDir, sheetFile);
        if (fs.existsSync(target)) {
          assetUrls.sheet = `/api/pet-asset?id=${encodeURIComponent(packId)}&file=${encodeURIComponent(sheetFile)}`;
        }
      } catch {
        // ignore
      }
    }
  }

  const displayName =
    (typeof raw.name === "string" && raw.name.trim()) ||
    (typeof raw.displayName === "string" && raw.displayName.trim()) ||
    packId;
  const scaleNum = Number(raw.scale);
  return {
    id: packId,
    builtinKey: typeof raw.builtinKey === "string" ? raw.builtinKey : undefined,
    name: displayName,
    nameEn:
      (typeof raw.nameEn === "string" && raw.nameEn.trim()) ||
      (typeof raw.displayName === "string" && raw.displayName.trim()) ||
      packId,
    type: resolvedType,
    source: sourceMeta.source || (builtin ? "builtin" : "user"),
    readonly: Boolean(builtin || sourceMeta.readonly),
    pixelated: Boolean(raw.pixelated),
    builtin: Boolean(builtin),
    author:
      typeof raw.author === "string" && raw.author.trim()
        ? raw.author.trim()
        : builtin
          ? "GemiPulse"
          : "custom",
    version: typeof raw.version === "string" ? raw.version : "1.0.0",
    description: typeof raw.description === "string" ? raw.description : "",
    accentColor:
      typeof raw.accentColor === "string" && raw.accentColor.trim()
        ? raw.accentColor.trim()
        : "#38bdf8",
    scale: Number.isFinite(scaleNum) && scaleNum >= 0.5 && scaleNum <= 2.0 ? scaleNum : 1.0,
    previewUrl:
      assetUrls.idle ||
      assetUrls.sheet ||
      assetUrls.spritesheet ||
      Object.values(assetUrls)[0] ||
      null,
    assetUrls,
    spritesheet,
    phrases: normalizePhrases(raw.phrases),
  };
}

function scanPacksDir(dirPath, builtin, sourceMeta = {}) {
  const out = [];
  if (!dirPath || !fs.existsSync(dirPath)) return out;
  let entries = [];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return out;
  }
  const idPrefix = sourceMeta.idPrefix || "";
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const rawFolder = entry.name.toLowerCase();
    const mappedId = `${idPrefix}${rawFolder}`;
    if (!PACK_ID_RE.test(mappedId)) continue;
    const desc = readPackDescriptor(path.join(dirPath, entry.name), mappedId, builtin, sourceMeta);
    if (desc) out.push(desc);
  }
  return out;
}

/**
 * List built-in packs, user-uploaded packs, and legacy custom-pet fallback.
 */
export function listPets(options = {}) {
  const petsDir = options.petsDir || DEFAULT_PETS_DIR;
  const configDir = options.configDir || DEFAULT_CONFIG_DIR;
  ensureMigratedConfigDir(configDir);
  const userPetsDir = path.join(configDir, "pets");

  const builtinPacks = scanPacksDir(petsDir, true, { source: "builtin" });
  const builtinIds = new Set(builtinPacks.map((p) => p.id));
  const userPacks = scanPacksDir(userPetsDir, false, { source: "user" }).filter(
    (p) => !builtinIds.has(p.id)
  );
  const seenIds = new Set([...builtinIds, ...userPacks.map((p) => p.id)]);

  if (!seenIds.has("custom-pet")) {
    for (const candidate of LEGACY_CUSTOM_CANDIDATES) {
      const legacyPath = path.join(configDir, candidate.filename);
      if (fs.existsSync(legacyPath)) {
        const assetUrl = `/api/pet-asset?id=${encodeURIComponent("custom-pet")}&file=${encodeURIComponent(candidate.filename)}`;
        userPacks.push({
          id: "custom-pet",
          name: "自定义桌宠 (Legacy)",
          nameEn: "Custom Pet",
          type: "single",
          source: "user",
          readonly: false,
          builtin: false,
          legacy: true,
          author: "user",
          version: "1.0.0",
          description: "Legacy custom-pet image",
          accentColor: "#38bdf8",
          scale: 1.0,
          previewUrl: assetUrl,
          assetUrls: { idle: assetUrl },
          phrases: {},
        });
        break;
      }
    }
  }

  return [...builtinPacks, ...userPacks];
}

/**
 * Load a validated pet asset file buffer + MIME type with traversal protection.
 */
export function getPetAsset(packId, filename, options = {}) {
  assertValidPackId(packId);
  if (typeof filename !== "string" || !filename) {
    throw makeHttpError(400, "Missing filename");
  }

  const petsDir = options.petsDir || DEFAULT_PETS_DIR;
  const configDir = options.configDir || DEFAULT_CONFIG_DIR;
  ensureMigratedConfigDir(configDir);
  const searchDirs = [
    path.join(petsDir, packId),
    path.join(configDir, "pets", packId),
  ];

  for (const baseDir of searchDirs) {
    const resolved = resolveInsideDir(baseDir, filename);
    if (fs.existsSync(resolved)) {
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) continue;
      const ext = path.extname(resolved).toLowerCase();
      const mime = EXT_TO_MIME[ext];
      if (!mime) throw makeHttpError(403, "Unsupported asset type");
      if (stat.size > MAX_ASSET_BYTES) throw makeHttpError(413, "Asset exceeds 12MB limit");
      return { data: fs.readFileSync(resolved), mime, filePath: resolved };
    }
  }

  if (packId === "custom-pet") {
    const resolved = resolveInsideDir(configDir, filename);
    const match = LEGACY_CUSTOM_CANDIDATES.find((c) => c.filename === filename);
    if (match && fs.existsSync(resolved)) {
      return { data: fs.readFileSync(resolved), mime: match.mime, filePath: resolved };
    }
  }

  return null;
}

function clampRounded(value, min, max, decimals, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.min(max, Math.max(min, num));
  return decimals === 0 ? Math.round(clamped) : Number(clamped.toFixed(decimals));
}

function normalizeSettings(raw, configDir = DEFAULT_CONFIG_DIR) {
  const s = raw && typeof raw !== "object" ? {} : (raw || {});
  const scaleNum = Number(s.scale);
  let activePetId =
    typeof s.activePetId === "string" && PACK_ID_RE.test(s.activePetId.trim())
      ? s.activePetId.trim()
      : DEFAULT_PET_SETTINGS.activePetId;
  if (
    (LEGACY_REMOVED_BUILTIN_IDS.has(activePetId) || activePetId.startsWith("codex-")) &&
    !fs.existsSync(path.join(configDir, "pets", activePetId, "pet.json"))
  ) {
    activePetId = DEFAULT_PET_SETTINGS.activePetId;
  }
  const rawTheme = typeof s.themeMode === "string" ? s.themeMode.trim().toLowerCase() : "";
  const themeMode = THEME_MODES.includes(rawTheme) ? rawTheme : DEFAULT_PET_SETTINGS.themeMode;
  const rawRoamScope = typeof s.roamScope === "string" ? s.roamScope.trim().toLowerCase() : "";
  const roamScope = ROAM_SCOPES.includes(rawRoamScope) ? rawRoamScope : DEFAULT_PET_SETTINGS.roamScope;
  const idleSecNum = Number(s.edgePeekIdleSec);
  const edgePeekIdleSec =
    Number.isFinite(idleSecNum) && idleSecNum > 0
      ? Math.min(600, Math.max(5, Math.round(idleSecNum)))
      : DEFAULT_PET_SETTINGS.edgePeekIdleSec;
  const equippedProps = Array.isArray(s.equippedProps)
    ? [...new Set(s.equippedProps.map((id) => String(id || "").trim()).filter((id) => VALID_PROP_IDS.has(id)))].slice(0, 2)
    : [...DEFAULT_PET_SETTINGS.equippedProps];
  const focusMinutes = clampRounded(s.focusMinutes, 0, 180, 0, DEFAULT_PET_SETTINGS.focusMinutes);
  const focusEndAtRaw = Number(s.focusEndAtMs);
  const focusEndAtMs = Number.isFinite(focusEndAtRaw) && focusEndAtRaw > 0 ? Math.round(focusEndAtRaw) : 0;

  return {
    activePetId,
    scale:
      Number.isFinite(scaleNum) && scaleNum >= 0.5 && scaleNum <= 2.0
        ? Number(scaleNum.toFixed(2))
        : DEFAULT_PET_SETTINGS.scale,
    opacity: clampRounded(s.opacity, 0.35, 1.0, 2, DEFAULT_PET_SETTINGS.opacity),
    privacyBlur:
      typeof s.privacyBlur === "boolean" ? s.privacyBlur : DEFAULT_PET_SETTINGS.privacyBlur,
    uiScale: clampRounded(s.uiScale, 0.85, 1.25, 2, DEFAULT_PET_SETTINGS.uiScale),
    alertUsedThresholdPct: clampRounded(
      s.alertUsedThresholdPct,
      50,
      98,
      0,
      DEFAULT_PET_SETTINGS.alertUsedThresholdPct
    ),
    alertEnabled:
      typeof s.alertEnabled === "boolean" ? s.alertEnabled : DEFAULT_PET_SETTINGS.alertEnabled,
    alertCooldownMin: clampRounded(
      s.alertCooldownMin,
      5,
      180,
      0,
      DEFAULT_PET_SETTINGS.alertCooldownMin
    ),
    desktopPetEnabled:
      typeof s.desktopPetEnabled === "boolean"
        ? s.desktopPetEnabled
        : DEFAULT_PET_SETTINGS.desktopPetEnabled,
    showSpeechBubble:
      typeof s.showSpeechBubble === "boolean"
        ? s.showSpeechBubble
        : DEFAULT_PET_SETTINGS.showSpeechBubble,
    showPill: typeof s.showPill === "boolean" ? s.showPill : DEFAULT_PET_SETTINGS.showPill,
    compactPill:
      typeof s.compactPill === "boolean" ? s.compactPill : DEFAULT_PET_SETTINGS.compactPill,
    roamEnabled:
      typeof s.roamEnabled === "boolean" ? s.roamEnabled : DEFAULT_PET_SETTINGS.roamEnabled,
    roamScope,
    edgePeekEnabled:
      typeof s.edgePeekEnabled === "boolean"
        ? s.edgePeekEnabled
        : DEFAULT_PET_SETTINGS.edgePeekEnabled,
    edgePeekIdleSec,
    restReminderEnabled:
      typeof s.restReminderEnabled === "boolean"
        ? s.restReminderEnabled
        : DEFAULT_PET_SETTINGS.restReminderEnabled,
    alwaysOnTop:
      typeof s.alwaysOnTop === "boolean" ? s.alwaysOnTop : DEFAULT_PET_SETTINGS.alwaysOnTop,
    clickBehavior:
      typeof s.clickBehavior === "string" && s.clickBehavior.trim()
        ? s.clickBehavior.trim()
        : DEFAULT_PET_SETTINGS.clickBehavior,
    themeMode,
    completionChimeEnabled:
      typeof s.completionChimeEnabled === "boolean"
        ? s.completionChimeEnabled
        : DEFAULT_PET_SETTINGS.completionChimeEnabled,
    clipboardGuardEnabled:
      typeof s.clipboardGuardEnabled === "boolean"
        ? s.clipboardGuardEnabled
        : DEFAULT_PET_SETTINGS.clipboardGuardEnabled,
    ghostModeEnabled:
      typeof s.ghostModeEnabled === "boolean"
        ? s.ghostModeEnabled
        : DEFAULT_PET_SETTINGS.ghostModeEnabled,
    circadianGlowEnabled:
      typeof s.circadianGlowEnabled === "boolean"
        ? s.circadianGlowEnabled
        : DEFAULT_PET_SETTINGS.circadianGlowEnabled,
    weatherSyncEnabled:
      typeof s.weatherSyncEnabled === "boolean"
        ? s.weatherSyncEnabled
        : DEFAULT_PET_SETTINGS.weatherSyncEnabled,
    focusMinutes,
    focusEndAtMs,
    equippedProps,
    customPhrases: normalizePhrases(s.customPhrases),
  };
}

/**
 * Load pet_settings.json from configDir merged with defaults.
 */
export function loadPetSettings(configDir = DEFAULT_CONFIG_DIR) {
  ensureMigratedConfigDir(configDir);
  const settingsPath = path.join(configDir, "pet_settings.json");
  if (!fs.existsSync(settingsPath)) {
    return { ...DEFAULT_PET_SETTINGS, customPhrases: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    return normalizeSettings(parsed, configDir);
  } catch {
    return { ...DEFAULT_PET_SETTINGS, customPhrases: {} };
  }
}

function writeTextFileAtomic(targetPath, content) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmpPath, content, "utf8");
  fs.renameSync(tmpPath, targetPath);
}

/**
 * Merge and persist pet_settings.json into configDir atomically.
 */
export function savePetSettings(patch = {}, configDir = DEFAULT_CONFIG_DIR) {
  ensureMigratedConfigDir(configDir);
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw makeHttpError(400, "Invalid pet settings payload");
  }
  if (patch.activePetId !== undefined) {
    assertValidPackId(String(patch.activePetId).trim());
  }
  const current = loadPetSettings(configDir);
  const merged = normalizeSettings(
    {
      ...current,
      ...patch,
      customPhrases:
        patch.customPhrases !== undefined ? patch.customPhrases : current.customPhrases,
    },
    configDir
  );
  writeTextFileAtomic(
    path.join(configDir, "pet_settings.json"),
    `${JSON.stringify(merged, null, 2)}\n`
  );
  return merged;
}

function decodeDataUri(dataUri) {
  if (typeof dataUri !== "string") {
    throw makeHttpError(400, "Asset must be a base64 data URI string");
  }
  const match = dataUri.match(/^data:([^;,\s]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) {
    throw makeHttpError(400, "Invalid base64 data URI");
  }
  const mime = match[1].toLowerCase();
  const ext = ALLOWED_MIME_TYPES[mime];
  if (!ext) {
    throw makeHttpError(400, `Unsupported asset MIME type: ${mime}`);
  }
  const buf = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
  if (buf.length === 0) {
    throw makeHttpError(400, "Empty asset payload");
  }
  if (buf.length > MAX_ASSET_BYTES) {
    throw makeHttpError(413, "Asset exceeds 12MB limit");
  }
  return { mime, ext, buf };
}

/**
 * Pure zero-dependency parser for classic eSheep `animations.xml` packs (F14).
 */
export function parseEsheepXml(xmlText) {
  if (typeof xmlText !== "string" || !xmlText.trim()) {
    throw makeHttpError(400, "Empty eSheep animations.xml");
  }
  const readTag = (src, tag) => {
    const m = src.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
    return m ? m[1].trim() : "";
  };
  const headerBlock = readTag(xmlText, "header") || xmlText;
  const imageBlock = readTag(xmlText, "image") || xmlText;
  const title = readTag(headerBlock, "title") || "eSheep Pet";
  const author = readTag(headerBlock, "author") || "eSheep";
  const info = readTag(headerBlock, "info") || "Imported from eSheep animations.xml";
  const tilesX = Math.max(1, Math.min(64, Number.parseInt(readTag(imageBlock, "tilesx"), 10) || 1));
  const tilesY = Math.max(1, Math.min(64, Number.parseInt(readTag(imageBlock, "tilesy"), 10) || 1));
  const embeddedPngBase64 = readTag(imageBlock, "png")
    .replace(/^<!\[CDATA\[/i, "")
    .replace(/\]\]>$/, "")
    .replace(/\s+/g, "");

  const animBlocks = [...xmlText.matchAll(/<animation\b([^>]*)>([\s\S]*?)<\/animation>/gi)];
  const parsedAnims = [];
  for (const m of animBlocks) {
    const attrs = m[1] || "";
    const body = m[2] || "";
    const nameMatch = attrs.match(/name\s*=\s*["']([^"']+)["']/i);
    const animName = (nameMatch ? nameMatch[1] : readTag(body, "name") || "").toLowerCase();
    const seqBlock = readTag(body, "sequence") || body;
    const frames = [...seqBlock.matchAll(/<frame[^>]*>\s*(\d+)\s*<\/frame>/gi)]
      .map((fm) => Number.parseInt(fm[1], 10))
      .filter((n) => Number.isInteger(n) && n >= 0 && n < tilesX * tilesY);
    if (frames.length > 0) {
      parsedAnims.push({ name: animName, frames });
    }
  }

  const pickSequence = (keywords, fallback) => {
    for (const kw of keywords) {
      const hit = parsedAnims.find((a) => a.name.includes(kw));
      if (hit && hit.frames.length > 0) return hit.frames;
    }
    return fallback;
  };
  const defaultFrames = parsedAnims[0]?.frames || [0];
  const frameSequences = {
    idle: pickSequence(["stand", "idle", "wait", "sit"], defaultFrames),
    walk: pickSequence(["walk", "run", "move"], defaultFrames),
    sleep: pickSequence(["sleep", "yawn", "lay", "rest"], defaultFrames),
    drag: pickSequence(["drag", "fall", "grab", "fly"], defaultFrames),
    happy: pickSequence(["happy", "jump", "dance", "eat", "love"], defaultFrames),
    thinking: pickSequence(["think", "look", "blink", "stand"], defaultFrames),
    working: pickSequence(["work", "walk", "run", "eat"], defaultFrames),
    dizzy: pickSequence(["dizzy", "fall", "hit", "shock"], defaultFrames),
  };

  return {
    title,
    author,
    description: info,
    cols: tilesX,
    totalRows: tilesY,
    embeddedPngDataUri: embeddedPngBase64 ? `data:image/png;base64,${embeddedPngBase64}` : "",
    frameSequences,
  };
}

/**
 * Validate and persist a custom Pet Pack upload under <configDir>/pets/<id>.
 * Supports single, states, spritesheet, and esheep (animations.xml).
 */
export function uploadPetPack(payload = {}, options = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw makeHttpError(400, "Invalid upload payload");
  }
  const petsDir = options.petsDir || DEFAULT_PETS_DIR;
  const configDir = options.configDir || DEFAULT_CONFIG_DIR;
  ensureMigratedConfigDir(configDir);

  const allowedTypes = new Set(["single", "states", "spritesheet", "esheep"]);
  const rawType = typeof payload.type === "string" ? payload.type.trim() : "single";
  if (!allowedTypes.has(rawType)) {
    throw makeHttpError(400, `Invalid pet pack type: ${rawType}`);
  }

  let esheepParsed = null;
  if (rawType === "esheep") {
    esheepParsed = parseEsheepXml(payload.animationsXml || payload.xml || "");
  }

  const effectiveName =
    (typeof payload.name === "string" && payload.name.trim()) ||
    esheepParsed?.title ||
    "";

  let rawId = typeof payload.id === "string" ? payload.id.trim().toLowerCase() : "";
  if (!rawId) {
    const slug = String(effectiveName)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^[^a-z0-9]+|[-_]+$/g, "")
      .slice(0, 32);
    rawId = slug ? `${slug}-${Date.now().toString(36)}` : `pet-${Date.now().toString(36)}`;
  }
  assertValidPackId(rawId);

  if (fs.existsSync(path.join(petsDir, rawId, "pet.json"))) {
    throw makeHttpError(403, "Cannot overwrite built-in pet pack");
  }

  const assetsInput =
    payload.assets && typeof payload.assets === "object" && !Array.isArray(payload.assets)
      ? { ...payload.assets }
      : {};
  if (rawType === "esheep" && !assetsInput.sheet && esheepParsed?.embeddedPngDataUri) {
    assetsInput.sheet = esheepParsed.embeddedPngDataUri;
  }

  const assetEntries = Object.entries(assetsInput).filter(([, v]) => typeof v === "string" && v.trim());
  if (assetEntries.length === 0) {
    throw makeHttpError(400, "At least one asset is required");
  }

  const decodedFiles = [];
  const manifestAssets = {};
  for (const [rawKey, dataUri] of assetEntries) {
    const key = String(rawKey).trim();
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(key)) {
      throw makeHttpError(400, `Invalid asset key: ${key}`);
    }
    const { ext, buf } = decodeDataUri(dataUri.trim());
    const fileName = `${key}${ext}`;
    manifestAssets[key] = fileName;
    decodedFiles.push({ fileName, buf });
  }

  const packDir = path.join(configDir, "pets", rawId);
  fs.mkdirSync(packDir, { recursive: true });
  for (const file of decodedFiles) {
    const targetPath = resolveInsideDir(packDir, file.fileName);
    fs.writeFileSync(targetPath, file.buf);
  }

  const persistedType = rawType === "esheep" ? "spritesheet" : rawType;
  const manifest = {
    id: rawId,
    name: effectiveName || rawId,
    nameEn: typeof payload.nameEn === "string" && payload.nameEn.trim() ? payload.nameEn.trim() : effectiveName || rawId,
    type: persistedType,
    pixelated: Boolean(payload.pixelated ?? rawType === "esheep"),
    author:
      (typeof payload.author === "string" && payload.author.trim()) ||
      esheepParsed?.author ||
      "custom",
    version:
      typeof payload.version === "string" && payload.version.trim()
        ? payload.version.trim()
        : "1.0.0",
    description:
      (typeof payload.description === "string" && payload.description.trim()) ||
      esheepParsed?.description ||
      "",
    accentColor:
      typeof payload.accentColor === "string" && payload.accentColor.trim()
        ? payload.accentColor.trim()
        : "#38bdf8",
    scale: Number.isFinite(Number(payload.scale)) ? Number(payload.scale) : 1.0,
    assets: manifestAssets,
    phrases: normalizePhrases(payload.phrases),
  };

  if (rawType === "esheep" && esheepParsed) {
    const sheetFile = manifestAssets.sheet || Object.values(manifestAssets)[0];
    manifest.spritesheet = {
      image: sheetFile,
      cols: esheepParsed.cols,
      framesPerRow: esheepParsed.cols,
      totalRows: esheepParsed.totalRows,
      frameWidth: clampBoundedInt(payload.spritesheet?.frameWidth, 16, 1024, 40),
      frameHeight: clampBoundedInt(payload.spritesheet?.frameHeight, 16, 1024, 40),
      fps: clampBoundedInt(payload.spritesheet?.fps, 1, 24, 6),
      pixelated: true,
      autoTileAspect: true,
      frameSequences: esheepParsed.frameSequences,
    };
  } else if (persistedType === "spritesheet" && payload.spritesheet && typeof payload.spritesheet === "object") {
    manifest.spritesheet = payload.spritesheet;
  }

  writeTextFileAtomic(path.join(packDir, "pet.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const settings = savePetSettings({ activePetId: rawId }, configDir);
  const pet = readPackDescriptor(packDir, rawId, false, { source: "user" });
  return { pet, settings };
}

/**
 * Delete a user-installed pet pack (rejecting built-in packs).
 */
export function deleteUserPetPack(packId, options = {}) {
  assertValidPackId(packId);
  const petsDir = options.petsDir || DEFAULT_PETS_DIR;
  const configDir = options.configDir || DEFAULT_CONFIG_DIR;
  ensureMigratedConfigDir(configDir);

  if (fs.existsSync(path.join(petsDir, packId, "pet.json"))) {
    throw makeHttpError(403, "Cannot delete built-in pet pack");
  }

  const userPackDir = path.join(configDir, "pets", packId);
  if (!fs.existsSync(userPackDir)) {
    throw makeHttpError(404, "User pet pack not found");
  }

  fs.rmSync(userPackDir, { recursive: true, force: true });
  const current = loadPetSettings(configDir);
  if (current.activePetId === packId) {
    return savePetSettings({ activePetId: DEFAULT_PET_SETTINGS.activePetId }, configDir);
  }
  return current;
}
