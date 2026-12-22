import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanBrainStorage, validateBrainRevealPath } from "./brain-stats.mjs";
import { computeAchievements } from "./achievements.mjs";
import { buildQuotaBrief, formatQuotaBriefText } from "./brief.mjs";
import { ingestDroppedItems } from "./dropzone.mjs";
import {
  getPlatformCapabilities,
  isSameResolvedPath,
  revealPathInFileManager,
} from "./platform.mjs";
import {
  DEFAULT_CONFIG_DIR,
  calibrateQuota,
  computeQuotaPools,
  loadQuotaConfig,
  parseOfficialUsageText,
} from "./quota.mjs";
import {
  DEFAULT_PETS_DIR,
  deleteUserPetPack,
  getPetAsset,
  listPets,
  loadPetSettings,
  savePetSettings,
  uploadPetPack,
} from "./pet-store.mjs";
import {
  DEFAULT_ANTIGRAVITY_DIR,
  buildDoctorInfo,
  buildExportReportPayload,
  computeAnalytics,
  computePetState,
  computeStepsAnalytics,
  importSettingsBackup,
  loadTelemetrySnapshot,
  refreshTelemetryCache,
} from "./telemetry.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_UI_DIR = path.resolve(__dirname, "..", "ui");

const STATIC_MIME_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
});

const CUSTOM_PET_CANDIDATES = Object.freeze([
  { filename: "custom-pet.png", mime: "image/png" },
  { filename: "custom-pet.gif", mime: "image/gif" },
  { filename: "custom-pet.webp", mime: "image/webp" },
  { filename: "custom-pet.svg", mime: "image/svg+xml" },
]);

const LOOPBACK_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
const LOOPBACK_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

export function isLoopbackOrigin(origin) {
  if (!origin || typeof origin !== "string") return false;
  return LOOPBACK_ORIGIN_RE.test(origin.trim());
}

function isAllowedHostHeader(hostHeader) {
  if (!hostHeader || typeof hostHeader !== "string") return true;
  return LOOPBACK_HOST_RE.test(hostHeader.trim());
}

function buildCorsHeaders(req) {
  const origin = req?.headers?.origin;
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Sidecar-Token",
    Vary: "Origin",
  };
  if (origin && isLoopbackOrigin(origin)) {
    headers["Access-Control-Allow-Origin"] = origin.trim();
  }
  return headers;
}

function sendJson(req, res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...buildCorsHeaders(req),
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function normalizeStateForSignature(state) {
  const pet = state.pet
    ? {
        ...state.pet,
        continuousActiveMinutes: Math.floor(Number(state.pet.continuousActiveMinutes) || 0),
        hitl: state.pet.hitl ? { ...state.pet.hitl, waitSec: 0 } : state.pet.hitl,
        completion: state.pet.completion ? { ...state.pet.completion, ageSec: 0 } : state.pet.completion,
        ttftStall: state.pet.ttftStall
          ? {
              ...state.pet.ttftStall,
              waitSec: state.pet.ttftStall.stalled
                ? Math.floor((Number(state.pet.ttftStall.waitSec) || 0) / 15) * 15
                : 0,
            }
          : state.pet.ttftStall,
        activeSubagentNodes: Array.isArray(state.pet.activeSubagentNodes)
          ? state.pet.activeSubagentNodes.map(({ elapsedSec, ...rest }) => rest)
          : state.pet.activeSubagentNodes,
      }
    : state.pet;
  const parallelRoots = Array.isArray(state.parallelRoots)
    ? state.parallelRoots.map(({ updatedAgoSec, updatedAgoMin, ...r }) => r)
    : [];
  return {
    pet,
    pill: state.pill,
    pools: state.pools,
    account: state.account,
    costBasis: state.costBasis,
    today: state.today,
    last30d: state.last30d,
    petSettings: state.petSettings,
    opacity: state.opacity,
    privacyBlur: state.privacyBlur,
    uiScale: state.uiScale,
    alerts: state.alerts,
    live: state.live,
    cacheHitRate: state.cacheHitRate,
    parallelRoots,
    weather: state.weather,
    achievementsLevel: state.achievements?.level,
    achievementsXp: state.achievements?.xp,
    possibleAccountSwitchOrReset: state.possibleAccountSwitchOrReset,
  };
}

export function stateSignature(state) {
  return JSON.stringify(normalizeStateForSignature(state));
}

function formatStateSseFrames(state) {
  return `event: state\ndata: ${JSON.stringify(state)}\n\n`;
}

function parseCliArgs(argv) {
  let port = 19527;
  let host = "127.0.0.1";
  let configDir;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--port=")) {
      const parsed = Number.parseInt(arg.slice(7), 10);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) {
        port = parsed;
      }
    } else if (arg === "--port" && i + 1 < argv.length) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) {
        port = parsed;
      }
    } else if (arg.startsWith("--host=")) {
      const val = arg.slice(7).trim();
      if (val) host = val;
    } else if (arg === "--host" && i + 1 < argv.length) {
      const val = argv[++i].trim();
      if (val) host = val;
    } else if (arg.startsWith("--config-dir=")) {
      const val = arg.slice(13).trim();
      if (val) configDir = val;
    } else if (arg === "--config-dir" && i + 1 < argv.length) {
      const val = argv[++i].trim();
      if (val) configDir = val;
    }
  }
  return { port, host, configDir };
}

/**
 * Create the local HTTP + SSE telemetry server without immediately binding a port.
 */
export function createAppServer(options = {}) {
  const antigravityDir = options.antigravityDir || DEFAULT_ANTIGRAVITY_DIR;
  const dbPath = options.dbPath;
  const brainDir = options.brainDir;
  const configDir = options.configDir || process.env.GEMIPULSE_CONFIG_DIR || DEFAULT_CONFIG_DIR;
  const appStoragePath = options.appStoragePath;
  const uiDir = options.uiDir || DEFAULT_UI_DIR;
  const petsDir = options.petsDir || DEFAULT_PETS_DIR;
  const timeZone = options.timeZone;
  const getNowMs = typeof options.getNowMs === "function" ? options.getNowMs : () => Date.now();
  const ssePollMs = Number.isFinite(options.ssePollMs) ? options.ssePollMs : 2500;
  const sseIdlePollMs = Number.isFinite(options.sseIdlePollMs)
    ? options.sseIdlePollMs
    : Number.isFinite(options.ssePollMs)
      ? options.ssePollMs
      : 15000;
  const sseHeartbeatMs = Number.isFinite(options.sseHeartbeatMs) ? options.sseHeartbeatMs : 15000;

  const startedAtMs = Date.now();
  const sseClients = new Set();
  let focusSeq = 0;
  let lastFocusEvent = null;
  let lastFocusListenerSeenAtMs = 0;
  const focusWaiters = new Set();

  function resolveAllFocusWaiters(payload) {
    const waiters = [...focusWaiters];
    focusWaiters.clear();
    for (const w of waiters) {
      clearTimeout(w.timer);
      try {
        w.resolve(payload);
      } catch {
        // ignore
      }
    }
    return waiters.length;
  }
  let sharedPollTimer = null;
  let sharedHeartbeatTimer = null;
  let boundPort = 0;
  let snapshotMemo = null;
  let poolsMemo = null;

  function getSnapshot(nowMs, force = false) {
    const wallNow = Date.now();
    const snapTtl = lastSsePollMeta && !lastSsePollMeta.isActive ? 5000 : 2500;
    if (
      !force &&
      snapshotMemo &&
      Math.abs(nowMs - snapshotMemo.nowMs) < snapTtl &&
      wallNow - snapshotMemo.wallMs < snapTtl
    ) {
      return snapshotMemo.snapshot;
    }
    const snapshot = loadTelemetrySnapshot({
      antigravityDir,
      dbPath,
      brainDir,
      configDir,
      timeZone,
      nowMs,
    });
    snapshotMemo = { wallMs: Date.now(), nowMs, snapshot };
    return snapshot;
  }

  function getFileSig(fname) {
    try {
      const st = fs.statSync(path.join(configDir, fname));
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return "0";
    }
  }

  function getPools(snapshot, nowMs, force = false) {
    const wallNow = Date.now();
    const quotaCfgSig = getFileSig("quota_config.json");
    // Throttle full computeQuotaPools recompute >= 15s across live turn/history ticks;
    // explicit quota_config.json edits (calibration / account switch / carpool edit) bust immediately.
    if (
      !force &&
      poolsMemo &&
      poolsMemo.quotaCfgSig === quotaCfgSig &&
      Math.abs(nowMs - poolsMemo.nowMs) < 15_000 &&
      wallNow - poolsMemo.wallMs < 15_000
    ) {
      return poolsMemo.pools;
    }
    const pools = computeQuotaPools(snapshot.allTurns, {
      configDir,
      nowMs,
      ...(snapshot.latestSwarmGemini5hQuota
        ? { passiveGemini5hAnchor: snapshot.latestSwarmGemini5hQuota }
        : {}),
      ...(appStoragePath ? { appStoragePath } : {}),
    });
    poolsMemo = { snapshotRev: snapshot._rev, quotaCfgSig, wallMs: Date.now(), nowMs, pools };
    return pools;
  }

  let lastSsePollMeta = null;

  function invalidateMemo() {
    snapshotMemo = null;
    poolsMemo = null;
    lastSsePollMeta = null;
  }

  function buildState(force = false) {
    const nowMs = getNowMs();
    const snapshot = getSnapshot(nowMs, force);
    const pools = getPools(snapshot, nowMs, force);
    const petSettings = loadPetSettings(configDir);
    const petState = computePetState(snapshot, pools, {
      nowMs,
      timeZone,
      configDir,
      petSettings,
    });
    return {
      ...petState,
      petSettings,
    };
  }

  function buildAnalytics(searchParams) {
    const nowMs = getNowMs();
    const snapshot = getSnapshot(nowMs, false);
    const pools = getPools(snapshot, nowMs, false);
    const view = searchParams.get("view") || "overview";
    const explicitTabScope = searchParams.get("tabScope") || undefined;
    const includeSteps = searchParams.get("includeSteps") === "1";
    const effectiveTabScope =
      explicitTabScope || (view === "overview" && !includeSteps ? "analytics" : undefined);

    return computeAnalytics(
      {
        view,
        model: searchParams.get("model") || undefined,
        session: searchParams.get("session") || undefined,
        range: searchParams.get("range") || "today",
        from: searchParams.get("from") || undefined,
        to: searchParams.get("to") || undefined,
        day: searchParams.get("day") || undefined,
        workspace: searchParams.get("workspace") || undefined,
        pool: searchParams.get("pool") || undefined,
        stepModel: searchParams.get("stepModel") || undefined,
        clientSource: searchParams.get("clientSource") || undefined,
        skill: searchParams.get("skill") || undefined,
        command: searchParams.get("command") || undefined,
        q: searchParams.get("q") || undefined,
        sort: searchParams.get("sort") || undefined,
        tab: searchParams.get("tab") || undefined,
        tabScope: effectiveTabScope,
        page: searchParams.get("page") || undefined,
        pageSize: searchParams.get("pageSize") || undefined,
        sessionLimit: searchParams.get("sessionLimit") || undefined,
        loessMetric: searchParams.get("loessMetric") || undefined,
        tool: searchParams.get("tool") || undefined,
      },
      {
        snapshot,
        pools,
        timeZone,
        nowMs,
        antigravityDir,
      }
    );
  }

  function buildStepsAnalytics(searchParams) {
    const nowMs = getNowMs();
    const snapshot = getSnapshot(nowMs, false);
    return computeStepsAnalytics(
      {
        range: searchParams.get("range") || "today",
        from: searchParams.get("from") || undefined,
        to: searchParams.get("to") || undefined,
        day: searchParams.get("day") || undefined,
        workspace: searchParams.get("workspace") || undefined,
        pool: searchParams.get("pool") || undefined,
        stepModel: searchParams.get("stepModel") || undefined,
        clientSource: searchParams.get("clientSource") || undefined,
        skill: searchParams.get("skill") || undefined,
        command: searchParams.get("command") || undefined,
        tool: searchParams.get("tool") || undefined,
        include: searchParams.get("include") || "steps",
        loessMetric: searchParams.get("loessMetric") || undefined,
      },
      {
        snapshot,
        timeZone,
        nowMs,
        antigravityDir,
      }
    );
  }

  function stopSharedSseTimersIfIdle() {
    if (sseClients.size > 0) return;
    if (sharedPollTimer) {
      clearTimeout(sharedPollTimer);
      sharedPollTimer = null;
    }
    if (sharedHeartbeatTimer) {
      clearInterval(sharedHeartbeatTimer);
      sharedHeartbeatTimer = null;
    }
  }

  function scheduleNextSsePollTick() {
    if (sseClients.size === 0) {
      stopSharedSseTimersIfIdle();
      return;
    }
    if (sharedPollTimer) return;
    const delayMs = lastSsePollMeta && !lastSsePollMeta.isActive ? sseIdlePollMs : ssePollMs;
    sharedPollTimer = setTimeout(() => {
      sharedPollTimer = null;
      if (sseClients.size === 0) {
        stopSharedSseTimersIfIdle();
        return;
      }
      try {
        const nowMs = getNowMs();
        const wallNow = Date.now();
        const snapshot = getSnapshot(nowMs, false);
        const cfgSig = `${getFileSig("quota_config.json")}|${getFileSig("pet_settings.json")}`;
        if (
          lastSsePollMeta &&
          lastSsePollMeta.snapshotRev === snapshot._rev &&
          lastSsePollMeta.cfgSig === cfgSig &&
          Math.abs(nowMs - lastSsePollMeta.nowMs) < sseIdlePollMs &&
          wallNow - lastSsePollMeta.wallMs < sseIdlePollMs
        ) {
          scheduleNextSsePollTick();
          return;
        }
        const pools = getPools(snapshot, nowMs, false);
        const petSettings = loadPetSettings(configDir);
        const nextState = {
          ...computePetState(snapshot, pools, { nowMs, timeZone, configDir, petSettings }),
          petSettings,
        };
        const isActive = Boolean(nextState?.live?.isActive || Number(nextState?.live?.runningCount || 0) > 0);
        lastSsePollMeta = { snapshotRev: snapshot._rev, cfgSig, isActive, nowMs, wallMs: Date.now() };
        const sig = stateSignature(nextState);
        let frames = null;
        for (const client of sseClients) {
          if (client.res.writableEnded) continue;
          if (client.lastSig !== sig) {
            client.lastSig = sig;
            if (!frames) frames = formatStateSseFrames(nextState);
            try {
              client.res.write(frames);
            } catch {
              // Closed connection cleaned up on close event
            }
          }
        }
      } catch {
        // Keep shared SSE loop resilient against transient FS reads
      }
      scheduleNextSsePollTick();
    }, delayMs);
    sharedPollTimer.unref?.();
  }

  function ensureSharedSseTimers() {
    if (sseClients.size === 0) return;
    scheduleNextSsePollTick();

    if (!sharedHeartbeatTimer) {
      sharedHeartbeatTimer = setInterval(() => {
        if (sseClients.size === 0) {
          stopSharedSseTimersIfIdle();
          return;
        }
        for (const client of sseClients) {
          if (client.res.writableEnded) continue;
          try {
            client.res.write(": heartbeat\n\n");
          } catch {
            // Ignore write error on closing socket
          }
        }
      }, sseHeartbeatMs);
      sharedHeartbeatTimer.unref?.();
    }
  }

  function broadcastState(state) {
    if (sseClients.size === 0) return;
    const sig = stateSignature(state);
    const frames = formatStateSseFrames(state);
    for (const client of sseClients) {
      if (client.res.writableEnded) continue;
      client.lastSig = sig;
      try {
        client.res.write(frames);
      } catch {
        // Closed connection will be cleaned up on close event
      }
    }
  }

  function broadcastPetSettings(settings) {
    if (sseClients.size === 0) return;
    const frame = `event: pet-settings\ndata: ${JSON.stringify({ settings })}\n\n`;
    for (const client of sseClients) {
      if (client.res.writableEnded) continue;
      try {
        client.res.write(frame);
      } catch {
        // Closed connection will be cleaned up on close event
      }
    }
  }

  function serveStatic(req, reqPath, res) {
    const targetRel = reqPath === "/" ? "pet.html" : reqPath.replace(/^\/+/, "");
    const resolvedUiDir = path.resolve(uiDir);
    const resolvedFile = path.resolve(resolvedUiDir, targetRel);
    if (
      resolvedFile !== resolvedUiDir &&
      !resolvedFile.startsWith(`${resolvedUiDir}${path.sep}`)
    ) {
      sendJson(req, res, 403, { ok: false, error: "Forbidden" });
      return;
    }

    if (!fs.existsSync(resolvedFile)) {
      sendJson(req, res, 404, { ok: false, error: "Not found" });
      return;
    }
    let stat;
    try {
      stat = fs.statSync(resolvedFile);
    } catch {
      sendJson(req, res, 404, { ok: false, error: "Not found" });
      return;
    }
    if (!stat.isFile()) {
      sendJson(req, res, 404, { ok: false, error: "Not found" });
      return;
    }

    const ext = path.extname(resolvedFile).toLowerCase();
    const contentType = STATIC_MIME_TYPES[ext] || "application/octet-stream";
    const data = fs.readFileSync(resolvedFile);
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-cache",
    });
    res.end(data);
  }

  function serveCustomPet(req, res) {
    for (const candidate of CUSTOM_PET_CANDIDATES) {
      const filePath = path.join(configDir, candidate.filename);
      if (fs.existsSync(filePath)) {
        try {
          const data = fs.readFileSync(filePath);
          res.writeHead(200, {
            "Content-Type": candidate.mime,
            "Cache-Control": "no-store",
            ...buildCorsHeaders(req),
          });
          res.end(data);
          return;
        } catch {
          // Try next candidate
        }
      }
    }
    sendJson(req, res, 404, { ok: false, error: "No custom pet image found" });
  }

  function handleSse(req, res) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      ...buildCorsHeaders(req),
    });
    if (typeof res.flushHeaders === "function") {
      res.flushHeaders();
    }

    const initialState = buildState(false);
    const client = {
      res,
      lastSig: stateSignature(initialState),
    };
    sseClients.add(client);
    res.write(formatStateSseFrames(initialState));
    ensureSharedSseTimers();

    client.cleanup = () => {
      sseClients.delete(client);
      stopSharedSseTimersIfIdle();
    };

    req.on("close", () => {
      client.cleanup();
    });
  }

  const server = http.createServer(async (req, res) => {
    if (!isAllowedHostHeader(req.headers.host)) {
      sendJson(req, res, 403, { ok: false, error: "Forbidden host" });
      return;
    }

    const origin = req.headers.origin;
    if (origin && !isLoopbackOrigin(origin)) {
      sendJson(req, res, 403, { ok: false, error: "Forbidden cross-origin request" });
      return;
    }

    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const pathname = url.pathname;
    const method = (req.method || "GET").toUpperCase();

    if (method === "OPTIONS") {
      res.writeHead(204, buildCorsHeaders(req));
      res.end();
      return;
    }

    try {
      if (method === "GET" && pathname === "/favicon.ico") {
        res.writeHead(204, {
          "Cache-Control": "public, max-age=86400",
        });
        res.end();
        return;
      }

      if (method === "GET" && pathname === "/api/health") {
        sendJson(req, res, 200, {
          ok: true,
          port: boundPort,
          uptimeMs: Math.max(0, Date.now() - startedAtMs),
        });
        return;
      }

      if (method === "GET" && pathname === "/api/custom-pet") {
        serveCustomPet(req, res);
        return;
      }

      if (method === "GET" && pathname === "/api/pets") {
        sendJson(req, res, 200, { ok: true, pets: listPets({ petsDir, configDir }) });
        return;
      }

      if (method === "GET" && pathname === "/api/pet-asset") {
        const packId = url.searchParams.get("id") || "";
        const fileName = url.searchParams.get("file") || "";
        try {
          const asset = getPetAsset(packId, fileName, { petsDir, configDir });
          if (!asset) {
            sendJson(req, res, 404, { ok: false, error: "Pet asset not found" });
            return;
          }
          res.writeHead(200, {
            "Content-Type": asset.mime,
            "Cache-Control": "no-cache",
            ...buildCorsHeaders(req),
          });
          res.end(asset.data);
        } catch (err) {
          sendJson(req, res, err?.statusCode || 400, { ok: false, error: err?.message || "Invalid asset request" });
        }
        return;
      }

      if (method === "GET" && pathname.startsWith("/api/pets/")) {
        const assetMatch = pathname.match(/^\/api\/pets\/([^/]+)\/assets\/(.+)$/);
        if (!assetMatch) {
          sendJson(req, res, 404, { ok: false, error: "Not found" });
          return;
        }
        let packId;
        let fileName;
        try {
          packId = decodeURIComponent(assetMatch[1]);
          fileName = decodeURIComponent(assetMatch[2]);
        } catch {
          sendJson(req, res, 400, { ok: false, error: "Invalid pet asset path" });
          return;
        }
        try {
          const asset = getPetAsset(packId, fileName, { petsDir, configDir });
          if (!asset) {
            sendJson(req, res, 404, { ok: false, error: "Pet asset not found" });
            return;
          }
          res.writeHead(200, {
            "Content-Type": asset.mime,
            "Cache-Control": "no-cache",
            ...buildCorsHeaders(req),
          });
          res.end(asset.data);
        } catch (err) {
          sendJson(req, res, err?.statusCode || 400, { ok: false, error: err?.message || "Invalid asset request" });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/pet-settings") {
        sendJson(req, res, 200, { ok: true, settings: loadPetSettings(configDir) });
        return;
      }

      if (method === "POST" && pathname === "/api/pet-settings") {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(req, res, 400, { ok: false, error: err.message });
          return;
        }
        try {
          const settings = savePetSettings(body, configDir);
          broadcastPetSettings(settings);
          broadcastState(buildState(false));
          sendJson(req, res, 200, { ok: true, settings });
        } catch (err) {
          sendJson(req, res, err?.statusCode || 400, { ok: false, error: err?.message || "Invalid pet settings" });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/pets/upload") {
        let body;
        try {
          body = await readJsonBody(req, 16 * 1024 * 1024);
        } catch (err) {
          const status = err?.message === "Request body too large" ? 413 : 400;
          sendJson(req, res, status, { ok: false, error: err.message });
          return;
        }
        try {
          const result = uploadPetPack(body, { petsDir, configDir });
          broadcastPetSettings(result.settings);
          broadcastState(buildState(false));
          sendJson(req, res, 200, { ok: true, pet: result.pet, settings: result.settings });
        } catch (err) {
          sendJson(req, res, err?.statusCode || 400, { ok: false, error: err?.message || "Failed to upload pet pack" });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/achievements") {
        const nowMs = getNowMs();
        const snapshot = getSnapshot(nowMs, false);
        if (!snapshot._achievementsCache || snapshot._achievementsCache.tz !== timeZone || snapshot._achievementsCache.configDir !== configDir) {
          snapshot._achievementsCache = {
            tz: timeZone,
            configDir,
            value: computeAchievements(snapshot, { timeZone, configDir }),
          };
        }
        sendJson(req, res, 200, { ok: true, achievements: snapshot._achievementsCache.value });
        return;
      }

      if (method === "POST" && pathname === "/api/dropzone/ingest") {
        // P2-7: Block cross-port browser origins from probing local filesystem via dropzone
        const origin = req.headers?.origin;
        if (origin) {
          const allowedSelfOrigins = new Set([
            `http://127.0.0.1:${boundPort}`,
            `http://localhost:${boundPort}`,
            `http://[::1]:${boundPort}`,
          ]);
          if (!allowedSelfOrigins.has(String(origin).trim())) {
            sendJson(req, res, 403, { ok: false, error: "Cross-origin dropzone ingest forbidden" });
            return;
          }
        }
        let body;
        try {
          body = await readJsonBody(req, 16 * 1024 * 1024);
        } catch (err) {
          const status = err?.message === "Request body too large" ? 413 : 400;
          sendJson(req, res, status, { ok: false, error: err.message });
          return;
        }
        try {
          const result = await ingestDroppedItems(body, { configDir });
          sendJson(req, res, 200, result);
        } catch (err) {
          sendJson(req, res, err?.statusCode || 400, { ok: false, error: err?.message || "Dropzone ingest failed" });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/pets/delete") {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(req, res, 400, { ok: false, error: err.message });
          return;
        }
        try {
          const settings = deleteUserPetPack(body?.id, { petsDir, configDir });
          broadcastPetSettings(settings);
          broadcastState(buildState(false));
          sendJson(req, res, 200, { ok: true, settings });
        } catch (err) {
          sendJson(req, res, err?.statusCode || 400, { ok: false, error: err?.message || "Failed to delete pet pack" });
        }
        return;
      }

      if (method === "DELETE" && pathname.startsWith("/api/pets/")) {
        const delMatch = pathname.match(/^\/api\/pets\/([^/]+)$/);
        if (!delMatch) {
          sendJson(req, res, 404, { ok: false, error: "Not found" });
          return;
        }
        let packId;
        try {
          packId = decodeURIComponent(delMatch[1]);
        } catch {
          sendJson(req, res, 400, { ok: false, error: "Invalid pet pack id" });
          return;
        }
        try {
          const settings = deleteUserPetPack(packId, { petsDir, configDir });
          broadcastPetSettings(settings);
          broadcastState(buildState(false));
          sendJson(req, res, 200, { ok: true, settings });
        } catch (err) {
          sendJson(req, res, err?.statusCode || 400, { ok: false, error: err?.message || "Failed to delete pet pack" });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/state") {
        sendJson(req, res, 200, buildState(false));
        return;
      }

      if (method === "GET" && pathname === "/api/brief") {
        const forceRefresh = url.searchParams.get("refresh") === "1";
        const state = buildState(forceRefresh);
        const brief = buildQuotaBrief(state, { nowMs: getNowMs() });
        if (url.searchParams.get("format") === "text") {
          const text = formatQuotaBriefText(brief);
          res.writeHead(200, {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
            "Access-Control-Allow-Origin": "*",
          });
          res.end(text);
          return;
        }
        sendJson(req, res, 200, brief);
        return;
      }

      if (method === "GET" && pathname === "/api/analytics") {
        sendJson(req, res, 200, buildAnalytics(url.searchParams));
        return;
      }

      if (method === "GET" && (pathname === "/api/analytics/steps" || pathname === "/api/steps")) {
        sendJson(req, res, 200, buildStepsAnalytics(url.searchParams));
        return;
      }

      if (method === "GET" && pathname === "/api/brain-stats") {
        const resolvedBrainDir = brainDir || path.join(antigravityDir, "brain");
        const stats = scanBrainStorage({
          brainDir: resolvedBrainDir,
          antigravityDir,
          force: url.searchParams.get("refresh") === "1",
          nowMs: getNowMs(),
        });
        sendJson(req, res, 200, stats);
        return;
      }

      if (method === "POST" && pathname === "/api/reveal-path") {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(req, res, 400, { ok: false, error: err.message });
          return;
        }
        const resolvedBrainDir = brainDir || path.join(antigravityDir, "brain");
        const check = validateBrainRevealPath(body?.path, resolvedBrainDir);
        if (!check.ok || !check.resolvedPath) {
          sendJson(req, res, 403, { ok: false, error: check.error || "Forbidden path" });
          return;
        }
        try {
          const revealRes = await revealPathInFileManager(check.resolvedPath);
          sendJson(req, res, 200, { ok: true, path: check.resolvedPath, fileManager: revealRes.fileManager });
        } catch (err) {
          sendJson(req, res, 500, { ok: false, error: err?.message || "Failed to reveal path" });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/doctor") {
        const nowMs = getNowMs();
        const snapshot = getSnapshot(nowMs, false);
        const pools = computeQuotaPools(snapshot.allTurns, {
          configDir,
          nowMs,
          ...(snapshot.latestSwarmGemini5hQuota
            ? { passiveGemini5hAnchor: snapshot.latestSwarmGemini5hQuota }
            : {}),
          ...(appStoragePath ? { appStoragePath } : {}),
        });
        const doctor = buildDoctorInfo(snapshot, pools, {
          nowMs,
          timeZone,
          antigravityDir,
          configDir,
        });
        const binDir = path.resolve(__dirname, "..", "plugin", "bin");
        const capabilities = getPlatformCapabilities(binDir);
        sendJson(req, res, 200, {
          ok: true,
          ...doctor,
          platform: capabilities.platform,
          capabilities,
          port: boundPort,
          uptimeMs: Math.max(0, Date.now() - startedAtMs),
        });
        return;
      }

      if (method === "POST" && pathname === "/api/quota/parse") {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(req, res, 400, { ok: false, error: err.message });
          return;
        }
        const parsed = parseOfficialUsageText(body?.rawText, getNowMs());
        sendJson(req, res, 200, parsed);
        return;
      }

      if (method === "POST" && pathname === "/api/quota/calibrate") {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(req, res, 400, { ok: false, error: err.message });
          return;
        }
        try {
          const nowMs = getNowMs();
          const snapshot = getSnapshot(nowMs, false);
          const calResult = calibrateQuota(body, {
            configDir,
            nowMs,
            allTurns: snapshot.allTurns,
            ...(appStoragePath ? { appStoragePath } : {}),
          });
          invalidateMemo();
          const nextState = buildState(true);
          broadcastState(nextState);
          sendJson(req, res, 200, {
            ok: true,
            deduplicated: Boolean(calResult?.deduplicated),
            account: nextState.account ?? calResult?.account ?? null,
            ...nextState,
          });
        } catch (err) {
          sendJson(req, res, err?.statusCode || 400, { ok: false, error: err?.message || "Calibration failed" });
        }
        return;
      }

      if ((method === "GET" || method === "POST") && pathname === "/api/export") {
        let params = {};
        if (method === "POST") {
          try {
            params = await readJsonBody(req);
          } catch (err) {
            sendJson(req, res, 400, { ok: false, error: err.message });
            return;
          }
        } else {
          for (const k of ["format", "range", "startDate", "endDate", "from", "to", "pool", "clientSource"]) {
            const v = url.searchParams.get(k);
            if (v) params[k] = v;
          }
        }
        try {
          const nowMs = getNowMs();
          const snapshot = getSnapshot(nowMs, false);
          const pools = getPools(snapshot, nowMs, false);
          const analytics = computeAnalytics(
            {
              view: "overview",
              range: params.range || "today",
              from: params.startDate || params.from || undefined,
              to: params.endDate || params.to || undefined,
              pool: params.pool || undefined,
              clientSource: params.clientSource || undefined,
              pageSize: 100,
            },
            { snapshot, pools, timeZone, nowMs }
          );
          const report = buildExportReportPayload(analytics, params.format || "md", { nowMs, timeZone });
          if (method === "GET" && url.searchParams.get("download") === "1") {
            res.writeHead(200, {
              "Content-Type": report.mimeType,
              "Content-Disposition": `attachment; filename="${report.filename}"`,
              "Cache-Control": "no-store",
              ...buildCorsHeaders(req),
            });
            res.end(report.buffer);
            return;
          }
          const { buffer: _buf, ...jsonPayload } = report;
          sendJson(req, res, 200, jsonPayload);
        } catch (err) {
          sendJson(req, res, err?.statusCode || 400, { ok: false, error: err?.message || "Export failed" });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/settings/backup") {
        sendJson(req, res, 200, {
          ok: true,
          version: "3.6.0",
          exportedAt: new Date(getNowMs()).toISOString(),
          quotaConfig: loadQuotaConfig(
            configDir,
            appStoragePath ? { appStoragePath } : undefined
          ),
          petSettings: loadPetSettings(configDir),
        });
        return;
      }

      if (method === "POST" && pathname === "/api/settings/import") {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(req, res, 400, { ok: false, error: err.message });
          return;
        }
        try {
          const nowMs = getNowMs();
          const restored = importSettingsBackup(body, { configDir, nowMs });
          refreshTelemetryCache();
          invalidateMemo();
          const nextState = buildState(true);
          if (restored.petSettings) broadcastPetSettings(restored.petSettings);
          broadcastState(nextState);
          sendJson(req, res, 200, { ok: true, ...restored, state: nextState });
        } catch (err) {
          sendJson(req, res, err?.statusCode || 400, { ok: false, error: err?.message || "Settings import failed" });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/focus-conversation") {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(req, res, 400, { ok: false, error: err.message });
          return;
        }
        const conversationId = String(body?.conversationId || "").trim();
        if (!conversationId) {
          sendJson(req, res, 400, { ok: false, error: "Missing conversationId" });
          return;
        }
        const nowMs = Date.now();
        focusSeq += 1;
        lastFocusEvent = {
          seq: focusSeq,
          conversationId,
          title: String(body?.title || "").trim(),
          workspaceName: String(body?.workspaceName || "").trim(),
          atMs: nowMs,
          delivered: false,
        };
        const wokenCount = resolveAllFocusWaiters({ ok: true, ...lastFocusEvent });
        if (wokenCount > 0) {
          lastFocusEvent.delivered = true;
          lastFocusListenerSeenAtMs = nowMs;
        }
        const listenerBetweenPolls =
          lastFocusListenerSeenAtMs > 0 && nowMs - lastFocusListenerSeenAtMs < 1500;
        sendJson(req, res, 200, {
          ok: true,
          seq: focusSeq,
          deliveredToSidecarUi: wokenCount > 0 || listenerBetweenPolls,
          activeListeners: wokenCount,
          deferredReplayWindowSec: 30,
        });
        return;
      }

      if (method === "GET" && pathname === "/api/focus-conversation/wait") {
        const nowMs = Date.now();
        const after = Math.max(0, Number(url.searchParams.get("after")) || 0);
        const canReplayDeferred =
          lastFocusEvent &&
          nowMs - lastFocusEvent.atMs < 30_000 &&
          lastFocusEvent.seq > after &&
          (after > 0 || !lastFocusEvent.delivered);
        if (canReplayDeferred) {
          lastFocusEvent.delivered = true;
          lastFocusListenerSeenAtMs = nowMs;
          sendJson(req, res, 200, { ok: true, ...lastFocusEvent });
          return;
        }
        const timeoutMs = Math.max(100, Math.min(20_000, Number(url.searchParams.get("timeoutMs")) || 12_000));
        const payload = await new Promise((resolve) => {
          const waiter = { resolve, timer: null };
          const onClose = () => {
            if (res.writableEnded) return;
            if (!focusWaiters.has(waiter)) return;
            focusWaiters.delete(waiter);
            clearTimeout(waiter.timer);
            if (focusWaiters.size === 0) {
              lastFocusListenerSeenAtMs = 0;
            }
            resolve(null);
          };
          res.once("close", onClose);
          waiter.timer = setTimeout(() => {
            res.off?.("close", onClose);
            focusWaiters.delete(waiter);
            lastFocusListenerSeenAtMs = Date.now();
            resolve({ ok: true, seq: focusSeq, timeout: true });
          }, timeoutMs);
          waiter.timer.unref?.();
          focusWaiters.add(waiter);
        });
        if (payload && !res.writableEnded) {
          sendJson(req, res, 200, payload);
        }
        return;
      }

      if (method === "POST" && pathname === "/api/refresh") {
        refreshTelemetryCache();
        invalidateMemo();
        const nextState = buildState(true);
        broadcastState(nextState);
        sendJson(req, res, 200, { ok: true });
        return;
      }

      if (method === "GET" && pathname === "/api/events") {
        handleSse(req, res);
        return;
      }

      if (method === "GET") {
        serveStatic(req, pathname, res);
        return;
      }

      sendJson(req, res, 404, { ok: false, error: "Not found" });
    } catch (err) {
      sendJson(req, res, 500, { ok: false, error: err?.message || "Internal server error" });
    }
  });

  function cleanupAllSse() {
    for (const client of [...sseClients]) {
      client.cleanup?.();
      if (!client.res.writableEnded) {
        try {
          client.res.end();
        } catch {
          // ignore
        }
      }
    }
    stopSharedSseTimersIfIdle();
    resolveAllFocusWaiters({ ok: true, seq: focusSeq, shutdown: true });
  }

  server.on("close", cleanupAllSse);

  return {
    server,
    getBoundPort: () => boundPort,
    setBoundPort: (p) => {
      boundPort = p;
    },
    closeAllSse: cleanupAllSse,
  };
}

function listenOnce(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve(server.address());
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

/**
 * Start the HTTP + SSE telemetry server, falling back to ephemeral port 0 if EADDRINUSE.
 */
export async function startServer(options = {}) {
  const host = options.host || "127.0.0.1";
  const requestedPort = Number.isInteger(options.port) ? options.port : 19527;
  const app = createAppServer(options);

  let address;
  try {
    address = await listenOnce(app.server, requestedPort, host);
  } catch (err) {
    if (err?.code === "EADDRINUSE" && requestedPort !== 0) {
      address = await listenOnce(app.server, 0, host);
    } else {
      throw err;
    }
  }

  const actualPort = typeof address === "object" && address ? address.port : requestedPort;
  app.setBoundPort(actualPort);

  return {
    server: app.server,
    host,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    close: async () => {
      app.closeAllSse();
      await new Promise((resolve) => app.server.close(() => resolve()));
    },
  };
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    const entryReal = fs.realpathSync(process.argv[1]);
    const selfReal = fs.realpathSync(fileURLToPath(import.meta.url));
    return isSameResolvedPath(selfReal, entryReal);
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  const { port, host, configDir } = parseCliArgs(process.argv.slice(2));
  const instance = await startServer({ port, host, configDir });
  process.stdout.write(`READY ${instance.url}\n`);

  const shutdown = async () => {
    await instance.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
