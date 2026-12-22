import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const startedAtMs = Date.now();

function resolveResourceDir(name) {
  const candidates = [
    path.join(os.homedir(), '.gemini', 'config', 'plugins', 'gemipulse', name),
    path.resolve(__dirname, '..', '..', name),
    path.resolve(__dirname, '..', '..', '..', name),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[candidates.length - 1];
}

const CORE_DIR = resolveResourceDir('core');
const UI_DIR = resolveResourceDir('ui');
const PETS_DIR = resolveResourceDir('pets');
const BIN_DIR = resolveResourceDir('bin');

const importCore = (file) => import(pathToFileURL(path.join(CORE_DIR, file)).href);
const [
  {
    DEFAULT_ANTIGRAVITY_DIR,
    buildDoctorInfo,
    buildExportReportPayload,
    computeAnalytics,
    computePetState,
    computeStepsAnalytics,
    flushPendingTelemetryParseCachesSync,
    getDefaultTimeZone,
    importSettingsBackup,
    loadTelemetrySnapshot,
    refreshTelemetryCache,
  },
  {
    DEFAULT_CONFIG_DIR: QUOTA_DEFAULT_CONFIG_DIR,
    calibrateQuota,
    computeQuotaPools,
    loadQuotaConfig,
    parseOfficialUsageText,
  },
  { deleteUserPetPack, getPetAsset, listPets, loadPetSettings, savePetSettings, uploadPetPack },
  { scanBrainStorage, validateBrainRevealPath },
  { computeAchievements },
  { buildQuotaBrief, formatQuotaBriefText },
  { ingestDroppedItems },
  { getPlatformCapabilities, resolveOverlayBinaryPath, revealPathInFileManager },
] = await Promise.all([
  importCore('telemetry.mjs'),
  importCore('quota.mjs'),
  importCore('pet-store.mjs'),
  importCore('brain-stats.mjs'),
  importCore('achievements.mjs'),
  importCore('brief.mjs'),
  importCore('dropzone.mjs'),
  importCore('platform.mjs'),
]);

const OVERLAY_BIN = resolveOverlayBinaryPath(BIN_DIR);

const configDir = process.env.GEMIPULSE_CONFIG_DIR || process.env.AGY_PET_CONFIG_DIR || QUOTA_DEFAULT_CONFIG_DIR;
const antigravityDir = process.env.GEMIPULSE_ANTIGRAVITY_DIR || process.env.AGY_PET_ANTIGRAVITY_DIR || DEFAULT_ANTIGRAVITY_DIR;
const brainDir = process.env.GEMIPULSE_BRAIN_DIR || path.join(antigravityDir, 'brain');
const timeZone = getDefaultTimeZone();

const LOOPBACK_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
const SSE_POLL_ACTIVE_MS = 2500;
const SSE_POLL_IDLE_MS = 15000;
const SSE_HEARTBEAT_MS = 15000;
const SETTINGS_WATCH_MS = 10000;

let snapshotMemo = null;
let poolsMemo = null;
let lastSsePollMeta = null;

function getSnapshot(nowMs = Date.now(), force = false) {
  const wallNow = Date.now();
  const snapTtl = lastSsePollMeta?.isActive === false ? 5000 : 2500;
  if (
    !force &&
    snapshotMemo &&
    Math.abs(nowMs - snapshotMemo.nowMs) < snapTtl &&
    wallNow - snapshotMemo.wallMs < snapTtl
  ) {
    return snapshotMemo.snapshot;
  }
  const snapshot = loadTelemetrySnapshot({ antigravityDir, configDir, timeZone, nowMs });
  snapshotMemo = { wallMs: Date.now(), nowMs, snapshot };
  return snapshot;
}

function getFileSig(fname) {
  try {
    const st = fs.statSync(path.join(configDir, fname));
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return '0';
  }
}

function getPools(snapshot, nowMs = Date.now(), force = false) {
  const wallNow = Date.now();
  const quotaCfgSig = getFileSig('quota_config.json');
  // Throttle full computeQuotaPools recompute >= 15s across live turn/history ticks;
  // explicit quota_config.json edits bust immediately.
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
  });
  poolsMemo = { snapshotRev: snapshot._rev, quotaCfgSig, wallMs: Date.now(), nowMs, pools };
  return pools;
}

function invalidateMemo() {
  snapshotMemo = null;
  poolsMemo = null;
  lastSsePollMeta = null;
}

function jsonError(err, defaultStatus = 400) {
  return new Response(
    JSON.stringify({ ok: false, error: err?.message || 'Request failed' }),
    { contentType: 'application/json', status: err?.statusCode || defaultStatus },
  );
}

function buildState(force = false) {
  const nowMs = Date.now();
  const snapshot = getSnapshot(nowMs, force);
  const pools = getPools(snapshot, nowMs, force);
  const petState = computePetState(snapshot, pools, { nowMs, timeZone, configDir });
  return {
    ...petState,
    petSettings: loadPetSettings(configDir),
  };
}

function stateSignature(state) {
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
  return JSON.stringify({
    pet,
    pill: state.pill,
    pools: state.pools,
    account: state.account,
    costBasis: state.costBasis,
    today: state.today,
    last30d: state.last30d,
    live: state.live,
    alerts: state.alerts,
    activePoolId: state.activePoolId,
    parallelRoots,
    weather: state.weather,
    achievementsLevel: state.achievements?.level,
    achievementsXp: state.achievements?.xp,
    possibleAccountSwitchOrReset: state.possibleAccountSwitchOrReset,
    petSettings: state.petSettings,
  });
}

function formatStateSseFrames(state) {
  return `event: state\ndata: ${JSON.stringify(state)}\n\n`;
}

// --- Shared lightweight SSE broadcaster for /api/events ---
const sseClients = new Set();
let sharedSsePollTimer = null;
let sharedSseHeartbeatTimer = null;

function stopSharedSseTimersIfIdle() {
  if (sseClients.size > 0) return;
  if (sharedSsePollTimer) {
    clearTimeout(sharedSsePollTimer);
    sharedSsePollTimer = null;
  }
  if (sharedSseHeartbeatTimer) {
    clearInterval(sharedSseHeartbeatTimer);
    sharedSseHeartbeatTimer = null;
  }
}

function scheduleNextSsePollTick() {
  if (sseClients.size === 0 || shuttingDown) {
    stopSharedSseTimersIfIdle();
    return;
  }
  if (sharedSsePollTimer) return;
  const delayMs = lastSsePollMeta && !lastSsePollMeta.isActive ? SSE_POLL_IDLE_MS : SSE_POLL_ACTIVE_MS;
  sharedSsePollTimer = setTimeout(() => {
    sharedSsePollTimer = null;
    if (sseClients.size === 0 || shuttingDown) {
      stopSharedSseTimersIfIdle();
      return;
    }
    try {
      const nowMs = Date.now();
      const snapshot = getSnapshot(nowMs, false);
      const cfgSig = `${getFileSig('quota_config.json')}|${getFileSig('pet_settings.json')}`;
      if (
        lastSsePollMeta &&
        lastSsePollMeta.snapshotRev === snapshot._rev &&
        lastSsePollMeta.cfgSig === cfgSig &&
        nowMs - lastSsePollMeta.wallMs < SSE_POLL_IDLE_MS
      ) {
        scheduleNextSsePollTick();
        return;
      }
      const pools = getPools(snapshot, nowMs, false);
      const nextState = {
        ...computePetState(snapshot, pools, { nowMs, timeZone, configDir }),
        petSettings: loadPetSettings(configDir),
      };
      const isActive = Boolean(nextState?.live?.isActive || Number(nextState?.live?.runningCount || 0) > 0);
      lastSsePollMeta = { snapshotRev: snapshot._rev, cfgSig, isActive, wallMs: Date.now() };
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
            // Cleaned up on socket close
          }
        }
      }
    } catch {
      // Keep SSE poll loop resilient
    }
    scheduleNextSsePollTick();
  }, delayMs);
  sharedSsePollTimer.unref?.();
}

function ensureSharedSseTimers() {
  if (sseClients.size === 0 || shuttingDown) return;
  scheduleNextSsePollTick();

  if (!sharedSseHeartbeatTimer) {
    sharedSseHeartbeatTimer = setInterval(() => {
      if (sseClients.size === 0 || shuttingDown) {
        stopSharedSseTimersIfIdle();
        return;
      }
      for (const client of sseClients) {
        if (client.res.writableEnded) continue;
        try {
          client.res.write(': heartbeat\n\n');
        } catch {
          // Ignore closing socket
        }
      }
    }, SSE_HEARTBEAT_MS);
    sharedSseHeartbeatTimer.unref?.();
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
      // Cleaned up on socket close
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
      // Cleaned up on socket close
    }
  }
}

function handleSidecarSse(req, res) {
  const origin = req.headers.origin;
  if (origin && !LOOPBACK_ORIGIN_RE.test(origin.trim())) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Forbidden cross-origin request' }));
    return;
  }

  const headers = {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    Vary: 'Origin',
  };
  if (origin && LOOPBACK_ORIGIN_RE.test(origin.trim())) {
    headers['Access-Control-Allow-Origin'] = origin.trim();
  }

  res.writeHead(200, headers);
  res.flushHeaders?.();

  const initialState = buildState(false);
  const client = {
    res,
    lastSig: stateSignature(initialState),
    cleanup: () => {
      sseClients.delete(client);
      stopSharedSseTimersIfIdle();
    },
  };
  sseClients.add(client);
  res.write(formatStateSseFrames(initialState));
  ensureSharedSseTimers();

  req.on('close', () => {
    client.cleanup();
  });
}

function renderIndexHtml() {
  let html = fs.readFileSync(path.join(UI_DIR, 'modal.html'), 'utf8');
  html = html.replace(/<html([^>]*)>/i, (full, attrs) =>
    /data-host=/i.test(attrs) ? full : `<html${attrs} data-host="sidecar">`,
  );
  if (!/href=["']\/pet\.css["']/i.test(html)) {
    html = html.replace(/<\/head>/i, '  <link rel="stylesheet" href="/pet.css" />\n</head>');
  }
  if (!/src=["']\/pet-skins\.js["']/i.test(html)) {
    html = html.replace(/<\/head>/i, '  <script src="/pet-skins.js" defer></script>\n</head>');
  }
  if (!/src=["']\/preload\.js["']/i.test(html)) {
    html = html.replace(/<\/head>/i, '  <script src="/preload.js"></script>\n</head>');
  }
  return new Response(html, {
    contentType: 'text/html; charset=utf-8',
    headers: { 'Cache-Control': 'no-cache' },
  });
}

function renderPetHtml() {
  let html = fs.readFileSync(path.join(UI_DIR, 'pet.html'), 'utf8');
  html = html.replace(/<html([^>]*)>/i, (full, attrs) =>
    /data-host=/i.test(attrs) ? full : `<html${attrs} data-host="sidecar">`,
  );
  // Do NOT inject /preload.js into pet.html: preload.js paints body background (#fafafa),
  // which breaks WKWebView transparency. pet-rig.js handles ?token= auth directly.
  return new Response(html, {
    contentType: 'text/html; charset=utf-8',
    headers: { 'Cache-Control': 'no-cache' },
  });
}

function serveUiAsset(filename, contentType) {
  const filePath = path.join(UI_DIR, filename);
  if (!fs.existsSync(filePath)) {
    return new Response(`/* missing ${filename} */`, { contentType, status: 404 });
  }
  return new Response(fs.readFileSync(filePath), {
    contentType,
    headers: { 'Cache-Control': 'no-cache' },
  });
}

const app = new SidecarApp({ name: 'gemipulse' });

app.page('/', () => {
  indexHits += 1;
  return renderIndexHtml();
});
app.page('/pet.html', () => renderPetHtml());
app.page('/styles.css', () => serveUiAsset('styles.css', 'text/css; charset=utf-8'));
app.page('/pet.css', () => serveUiAsset('pet.css', 'text/css; charset=utf-8'));
app.page('/insights-charts.js', () => serveUiAsset('insights-charts.js', 'application/javascript; charset=utf-8'));
app.page('/pet-skins.js', () => serveUiAsset('pet-skins.js', 'application/javascript; charset=utf-8'));
app.page('/pet-studio.js', () => serveUiAsset('pet-studio.js', 'application/javascript; charset=utf-8'));
app.page('/pet-rig.js', () => serveUiAsset('pet-rig.js', 'application/javascript; charset=utf-8'));
app.page('/modal-app.js', () => serveUiAsset('modal-app.js', 'application/javascript; charset=utf-8'));
app.page('/favicon.ico', () => new Response('', { contentType: 'image/x-icon', status: 204 }));

app.api('/api/health', () => ({
  ok: true,
  service: 'gemipulse-sidecar',
  uptimeMs: Math.max(0, Date.now() - startedAtMs),
  focusBridge: {
    indexHits,
    focusWaitRequests,
    activeListeners: focusWaiters.size,
    focusSeq,
    lastListenerEndAgoMs:
      lastFocusListenerNormalEndAtMs > 0 ? Math.max(0, Date.now() - lastFocusListenerNormalEndAtMs) : null,
    pendingUndelivered: Boolean(
      lastFocusEvent && !lastFocusEvent.delivered && Date.now() - lastFocusEvent.atMs < FOCUS_DEFERRED_REPLAY_TTL_MS,
    ),
  },
}), 'GET');

app.api('/api/state', () => buildState(false), 'GET');

app.api('/api/brief', (data = {}) => {
  const forceRefresh = data.refresh === '1' || data.refresh === true;
  const state = buildState(forceRefresh);
  const brief = buildQuotaBrief(state, { nowMs: Date.now() });
  if (data.format === 'text') {
    return new Response(formatQuotaBriefText(brief), {
      contentType: 'text/plain; charset=utf-8',
      headers: { 'Cache-Control': 'no-store' },
    });
  }
  return brief;
}, 'GET');

app.api('/api/analytics', (data = {}) => {
  const nowMs = Date.now();
  const snapshot = getSnapshot(nowMs, false);
  const pools = getPools(snapshot, nowMs, false);
  const view = data.view || 'overview';
  const includeSteps = data.includeSteps === '1' || data.includeSteps === true;
  const effectiveTabScope =
    data.tabScope || (view === 'overview' && !includeSteps ? 'analytics' : undefined);
  return computeAnalytics(
    {
      view,
      model: data.model || undefined,
      session: data.session || undefined,
      range: data.range || 'today',
      from: data.from || data.startDate || undefined,
      to: data.to || data.endDate || undefined,
      day: data.day || undefined,
      pool: data.pool || undefined,
      stepModel: data.stepModel || undefined,
      clientSource: data.clientSource || undefined,
      workspace: data.workspace || undefined,
      skill: data.skill || undefined,
      command: data.command || undefined,
      q: data.q || undefined,
      sort: data.sort || undefined,
      tab: data.tab || undefined,
      tabScope: effectiveTabScope,
      page: data.page || undefined,
      pageSize: data.pageSize || undefined,
      sessionLimit: data.sessionLimit || undefined,
      loessMetric: data.loessMetric || undefined,
      tool: data.tool || undefined,
    },
    { snapshot, pools, timeZone, nowMs, antigravityDir },
  );
}, 'GET');

const handleStepsRoute = (data = {}) => {
  const nowMs = Date.now();
  const snapshot = getSnapshot(nowMs, false);
  return computeStepsAnalytics(
    {
      range: data.range || 'today',
      from: data.from || data.startDate || undefined,
      to: data.to || data.endDate || undefined,
      day: data.day || undefined,
      pool: data.pool || undefined,
      stepModel: data.stepModel || undefined,
      clientSource: data.clientSource || undefined,
      workspace: data.workspace || undefined,
      skill: data.skill || undefined,
      command: data.command || undefined,
      tool: data.tool || undefined,
      include: data.include || 'steps',
      loessMetric: data.loessMetric || undefined,
    },
    { snapshot, timeZone, nowMs, antigravityDir },
  );
};
app.api('/api/analytics/steps', handleStepsRoute, 'GET');
app.api('/api/steps', handleStepsRoute, 'GET');

app.api('/api/brain-stats', (data = {}) => {
  try {
    return scanBrainStorage({
      brainDir,
      antigravityDir,
      force: data?.refresh === '1' || data?.refresh === true,
      nowMs: Date.now(),
    });
  } catch (err) {
    return jsonError(err, 500);
  }
}, 'GET');

app.api('/api/reveal-path', async (data = {}) => {
  const check = validateBrainRevealPath(data?.path, brainDir);
  if (!check.ok || !check.resolvedPath) {
    return new Response(
      JSON.stringify({ ok: false, error: check.error || 'Forbidden path' }),
      { contentType: 'application/json', status: 403 },
    );
  }
  try {
    const revealRes = await revealPathInFileManager(check.resolvedPath);
    return { ok: true, path: check.resolvedPath, fileManager: revealRes.fileManager };
  } catch (err) {
    return jsonError(err, 500);
  }
}, 'POST');

app.api('/api/doctor', () => {
  const nowMs = Date.now();
  const snapshot = getSnapshot(nowMs, false);
  const pools = computeQuotaPools(snapshot.allTurns, {
    configDir,
    nowMs,
    ...(snapshot.latestSwarmGemini5hQuota
      ? { passiveGemini5hAnchor: snapshot.latestSwarmGemini5hQuota }
      : {}),
  });
  const doctor = buildDoctorInfo(snapshot, pools, {
    nowMs,
    timeZone,
    antigravityDir,
    configDir,
  });
  const capabilities = getPlatformCapabilities(BIN_DIR);
  return {
    ok: true,
    ...doctor,
    platform: capabilities.platform,
    capabilities,
    port: boundPort,
    uptimeMs: Math.max(0, Date.now() - startedAtMs),
  };
}, 'GET');

app.api('/api/quota/parse', (data = {}) => {
  try {
    return parseOfficialUsageText(data?.rawText, Date.now());
  } catch (err) {
    return jsonError(err, 400);
  }
}, 'POST');

function handleExportRequest(data = {}, isGet = false) {
  try {
    const nowMs = Date.now();
    const snapshot = getSnapshot(nowMs, false);
    const pools = computeQuotaPools(snapshot.allTurns, {
    configDir,
    nowMs,
    ...(snapshot.latestSwarmGemini5hQuota
      ? { passiveGemini5hAnchor: snapshot.latestSwarmGemini5hQuota }
      : {}),
  });
    const analytics = computeAnalytics(
      {
        view: 'overview',
        range: data.range || 'today',
        from: data.from || data.startDate || undefined,
        to: data.to || data.endDate || undefined,
        pool: data.pool || undefined,
        clientSource: data.clientSource || undefined,
      },
      { snapshot, pools, timeZone, nowMs, antigravityDir },
    );
    const format = String(data.format || 'md').toLowerCase();
    const payload = buildExportReportPayload(analytics, { format });
    if (isGet && (data.download === '1' || data.download === true)) {
      const buf = Buffer.from(payload.base64, 'base64');
      return new Response(buf, {
        contentType: payload.mimeType,
        headers: {
          'Content-Disposition': `attachment; filename="${payload.filename}"`,
          'Cache-Control': 'no-store',
        },
      });
    }
    return payload;
  } catch (err) {
    return jsonError(err, 400);
  }
}

app.api('/api/export', (data = {}) => handleExportRequest(data, true), 'GET');
app.api('/api/export', (data = {}) => handleExportRequest(data, false), 'POST');

app.api('/api/settings/backup', () => {
  try {
    return {
      ok: true,
      version: '3.6.0',
      exportedAt: new Date().toISOString(),
      quotaConfig: loadQuotaConfig(configDir),
      petSettings: loadPetSettings(configDir),
    };
  } catch (err) {
    return jsonError(err, 500);
  }
}, 'GET');

app.api('/api/settings/import', (data = {}) => {
  try {
    const nowMs = Date.now();
    const result = importSettingsBackup(data, { configDir, nowMs });
    refreshTelemetryCache();
    invalidateMemo();
    const settings = loadPetSettings(configDir);
    lastPetSettingsMtimeMs = getPetSettingsMtimeMs();
    syncOverlayProcess(settings.desktopPetEnabled);
    broadcastPetSettings(settings);
    const nextState = buildState(true);
    broadcastState(nextState);
    return { ok: true, ...result, state: nextState };
  } catch (err) {
    return jsonError(err, 400);
  }
}, 'POST');

app.api('/api/pets', () => ({
  ok: true,
  pets: listPets({ petsDir: PETS_DIR, configDir }),
}), 'GET');

app.api('/api/pet-asset', (data = {}) => {
  const packId = typeof data.id === 'string' ? data.id : '';
  const fileName = typeof data.file === 'string' ? data.file : '';
  if (!packId || !fileName) {
    return new Response(JSON.stringify({ ok: false, error: 'Missing id or file parameter' }), {
      contentType: 'application/json',
      status: 400,
    });
  }
  try {
    const asset = getPetAsset(packId, fileName, { petsDir: PETS_DIR, configDir });
    if (!asset) {
      return new Response(JSON.stringify({ ok: false, error: 'Pet asset not found' }), {
        contentType: 'application/json',
        status: 404,
      });
    }
    return new Response(asset.data, {
      contentType: asset.mime,
      headers: { 'Cache-Control': 'no-cache' },
    });
  } catch (err) {
    return jsonError(err, 400);
  }
}, 'GET');

let boundPort = 0;
let overlayChild = null;
let shuttingDown = false;
let stoppingOverlayIntentionally = false;
let respawnTimer = null;
let respawnAttempts = 0;

function clearOverlayRespawnTimer() {
  if (respawnTimer) {
    clearTimeout(respawnTimer);
    respawnTimer = null;
  }
}

function isExternalOverlayAlive() {
  try {
    const pidFile = path.join(configDir, 'overlay.pid');
    if (!fs.existsSync(pidFile)) return false;
    const pid = Number.parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function stopOverlayProcess() {
  stoppingOverlayIntentionally = true;
  clearOverlayRespawnTimer();
  if (!overlayChild) return;
  const child = overlayChild;
  overlayChild = null;
  if (child.exitCode === null && !child.killed) {
    if (process.platform === 'win32') {
      try {
        child.kill();
      } catch {
        // ignore
      }
      if (Number.isInteger(child.pid) && child.pid > 0) {
        try {
          execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {});
        } catch {
          // ignore
        }
      }
      return;
    }
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
    const timer = setTimeout(() => {
      if (child.exitCode === null && !child.killed) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }, 1000);
    timer.unref?.();
  }
}

function scheduleOverlayRespawn(childSpawnedAtMs) {
  if (shuttingDown || stoppingOverlayIntentionally) return;
  clearOverlayRespawnTimer();

  // Reset attempt counter if helper ran healthily for > 15s (e.g. killed by install.sh pkill).
  if (Date.now() - childSpawnedAtMs > 15_000) {
    respawnAttempts = 0;
  }
  if (respawnAttempts >= 8) {
    console.error('[gemipulse-pet] max rapid respawn attempts reached; waiting for settings toggle');
    return;
  }

  const baseDelay = Math.min(30_000, 1200 * Math.pow(2, Math.min(respawnAttempts, 5)));
  const jitter = Math.floor(Math.random() * 350);
  respawnAttempts += 1;

  respawnTimer = setTimeout(() => {
    respawnTimer = null;
    if (shuttingDown || stoppingOverlayIntentionally) return;
    const settings = loadPetSettings(configDir);
    if (settings.desktopPetEnabled === false) return;
    if (isExternalOverlayAlive()) return;
    syncOverlayProcess(true);
  }, baseDelay + jitter);
  respawnTimer.unref?.();
}

function syncOverlayProcess(enabled) {
  if (shuttingDown) return;
  const shouldRun = (
    (process.platform === 'darwin' || process.platform === 'win32') &&
    enabled !== false &&
    process.env.GEMIPULSE_NO_OVERLAY !== '1' &&
    boundPort > 0 &&
    Boolean(OVERLAY_BIN) &&
    fs.existsSync(OVERLAY_BIN)
  );
  if (!shouldRun) {
    stopOverlayProcess();
    return;
  }
  stoppingOverlayIntentionally = false;
  clearOverlayRespawnTimer();

  if (overlayChild && overlayChild.exitCode === null && !overlayChild.killed) {
    return;
  }
  const spawnedAtMs = Date.now();
  const child = spawn(OVERLAY_BIN, [], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,
      GEMIPULSE_SERVER_URL: `http://127.0.0.1:${boundPort}`,
      GEMIPULSE_SIDECAR_TOKEN: process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '',
      GEMIPULSE_PARENT_PID: String(process.pid),
      GEMIPULSE_CONFIG_DIR: configDir,
    },
  });
  overlayChild = child;
  child.stderr?.on('data', (chunk) => {
    const msg = chunk.toString('utf8').trim();
    if (msg) console.error(`[gemipulse-pet] ${msg}`);
  });
  child.on('error', (err) => {
    if (overlayChild === child) overlayChild = null;
    console.error(`[gemipulse-pet] spawn error: ${err.message}`);
    scheduleOverlayRespawn(spawnedAtMs);
  });
  child.on('exit', () => {
    if (overlayChild === child) overlayChild = null;
    if (!shuttingDown && !stoppingOverlayIntentionally) {
      const settings = loadPetSettings(configDir);
      if (settings.desktopPetEnabled !== false) {
        scheduleOverlayRespawn(spawnedAtMs);
      }
    }
  });
}

app.api('/api/pet-settings', () => ({
  ok: true,
  settings: loadPetSettings(configDir),
}), 'GET');

app.api('/api/pet-settings', (data = {}) => {
  try {
    respawnAttempts = 0;
    const settings = savePetSettings(data, configDir);
    lastPetSettingsMtimeMs = getPetSettingsMtimeMs();
    syncOverlayProcess(settings.desktopPetEnabled);
    broadcastPetSettings(settings);
    broadcastState(buildState(false));
    return { ok: true, settings };
  } catch (err) {
    return jsonError(err, 400);
  }
}, 'POST');

app.api('/api/pets/upload', (data = {}) => {
  try {
    const result = uploadPetPack(data, { petsDir: PETS_DIR, configDir });
    lastPetSettingsMtimeMs = getPetSettingsMtimeMs();
    broadcastPetSettings(result.settings);
    broadcastState(buildState(false));
    return { ok: true, pet: result.pet, settings: result.settings };
  } catch (err) {
    return jsonError(err, 400);
  }
}, 'POST');

app.api('/api/pets/delete', (data = {}) => {
  try {
    const settings = deleteUserPetPack(data?.id, { petsDir: PETS_DIR, configDir });
    lastPetSettingsMtimeMs = getPetSettingsMtimeMs();
    broadcastPetSettings(settings);
    broadcastState(buildState(false));
    return { ok: true, settings };
  } catch (err) {
    return jsonError(err, 400);
  }
}, 'POST');

app.api('/api/achievements', () => {
  try {
    const snapshot = getSnapshot(Date.now(), false);
    if (!snapshot._achievementsCache || snapshot._achievementsCache.tz !== timeZone || snapshot._achievementsCache.configDir !== configDir) {
      snapshot._achievementsCache = {
        tz: timeZone,
        configDir,
        value: computeAchievements(snapshot, { timeZone, configDir }),
      };
    }
    return { ok: true, achievements: snapshot._achievementsCache.value };
  } catch (err) {
    return jsonError(err, 500);
  }
}, 'GET');

app.api('/api/dropzone/ingest', async (data = {}) => {
  try {
    return await ingestDroppedItems(data, { configDir });
  } catch (err) {
    return jsonError(err, 400);
  }
}, 'POST');

app.api('/api/quota/calibrate', (data = {}) => {
  try {
    const nowMs = Date.now();
    const snapshot = getSnapshot(nowMs, false);
    const calResult = calibrateQuota(data, { configDir, nowMs, allTurns: snapshot.allTurns });
    invalidateMemo();
    const nextState = buildState(true);
    broadcastState(nextState);
    return {
      ok: true,
      deduplicated: Boolean(calResult?.deduplicated),
      account: nextState.account ?? calResult?.account ?? null,
      ...nextState,
    };
  } catch (err) {
    return jsonError(err, 400);
  }
}, 'POST');

let indexHits = 0;
let focusWaitRequests = 0;
let focusSeq = 0;
let lastFocusEvent = null;
let lastFocusListenerNormalEndAtMs = 0;
const focusWaiters = new Set();

const FOCUS_INTER_POLL_GRACE_MS = 1500;
const FOCUS_DEFERRED_REPLAY_TTL_MS = 30_000;

function resolveAllFocusWaiters(payload) {
  const waiters = [...focusWaiters];
  focusWaiters.clear();
  let delivered = 0;
  for (const w of waiters) {
    clearTimeout(w.timer);
    w.cleanup?.();
    if (w.res && (w.res.writableEnded || w.res.destroyed)) {
      continue;
    }
    try {
      w.resolve(payload);
      delivered += 1;
    } catch {
      // ignore
    }
  }
  return delivered;
}

app.api('/api/focus-conversation', (data = {}) => {
  const conversationId = String(data?.conversationId || '').trim();
  if (!conversationId) {
    return jsonError(new Error('Missing conversationId'), 400);
  }
  const title = String(data?.title || '').trim();
  const workspaceName = String(data?.workspaceName || '').trim();
  const nowMs = Date.now();
  focusSeq += 1;
  lastFocusEvent = {
    seq: focusSeq,
    conversationId,
    title,
    workspaceName,
    atMs: nowMs,
    delivered: false,
  };
  const wokenCount = resolveAllFocusWaiters({ ok: true, ...lastFocusEvent });
  if (wokenCount > 0) {
    lastFocusEvent.delivered = true;
    lastFocusListenerNormalEndAtMs = nowMs;
  }
  const listenerBetweenPolls =
    lastFocusListenerNormalEndAtMs > 0 && nowMs - lastFocusListenerNormalEndAtMs < FOCUS_INTER_POLL_GRACE_MS;
  return {
    ok: true,
    seq: focusSeq,
    deliveredToSidecarUi: wokenCount > 0 || listenerBetweenPolls,
    activeListeners: wokenCount,
    deferredReplayWindowSec: Math.round(FOCUS_DEFERRED_REPLAY_TTL_MS / 1000),
  };
}, 'POST');

function handleSidecarFocusWait(req, res, reqUrl) {
  focusWaitRequests += 1;
  const origin = req.headers.origin;
  const sendJsonResp = (payload) => {
    if (res.writableEnded || res.destroyed) return;
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    };
    if (origin && LOOPBACK_ORIGIN_RE.test(origin.trim())) {
      headers['Access-Control-Allow-Origin'] = origin.trim();
    }
    res.writeHead(200, headers);
    res.end(JSON.stringify(payload));
  };

  const nowMs = Date.now();
  const after = Math.max(0, Number(reqUrl.searchParams.get('after')) || 0);
  const canReplayDeferred =
    lastFocusEvent &&
    nowMs - lastFocusEvent.atMs < FOCUS_DEFERRED_REPLAY_TTL_MS &&
    lastFocusEvent.seq > after &&
    (after > 0 || !lastFocusEvent.delivered);
  if (canReplayDeferred) {
    lastFocusEvent.delivered = true;
    lastFocusListenerNormalEndAtMs = nowMs;
    sendJsonResp({ ok: true, ...lastFocusEvent });
    return;
  }

  const timeoutMs = Math.max(1000, Math.min(20_000, Number(reqUrl.searchParams.get('timeoutMs')) || 12_000));
  const waiter = {
    res,
    timer: null,
    cleanup: null,
    resolve: (payload) => {
      if (payload && !payload.shutdown) {
        lastFocusListenerNormalEndAtMs = Date.now();
      }
      sendJsonResp(payload);
    },
  };
  const onClose = () => {
    if (res.writableEnded) return;
    if (!focusWaiters.has(waiter)) return;
    focusWaiters.delete(waiter);
    clearTimeout(waiter.timer);
    if (focusWaiters.size === 0) {
      lastFocusListenerNormalEndAtMs = 0;
    }
  };
  waiter.cleanup = () => {
    res.off?.('close', onClose);
  };
  res.once('close', onClose);
  waiter.timer = setTimeout(() => {
    if (!focusWaiters.has(waiter)) return;
    focusWaiters.delete(waiter);
    waiter.cleanup?.();
    lastFocusListenerNormalEndAtMs = Date.now();
    sendJsonResp({ ok: true, seq: focusSeq, timeout: true });
  }, timeoutMs);
  waiter.timer.unref?.();
  focusWaiters.add(waiter);
}

app.api('/api/refresh', () => {
  refreshTelemetryCache();
  invalidateMemo();
  const nextState = buildState(true);
  broadcastState(nextState);
  return { ok: true };
}, 'POST');

const WATCHED_CODE_FILES = [
  (() => {
    const installedMain = path.join(
      os.homedir(),
      '.gemini',
      'config',
      'plugins',
      'gemipulse',
      'sidecars',
      'gemipulse',
      'main.mjs',
    );
    return fs.existsSync(installedMain) ? installedMain : fileURLToPath(import.meta.url);
  })(),
  path.join(CORE_DIR, 'quota.mjs'),
  path.join(CORE_DIR, 'pricing.mjs'),
  path.join(CORE_DIR, 'pet-store.mjs'),
  path.join(CORE_DIR, 'telemetry.mjs'),
  path.join(CORE_DIR, 'brain-stats.mjs'),
  path.join(CORE_DIR, 'export-xlsx.mjs'),
  path.join(CORE_DIR, 'loess.mjs'),
  path.join(CORE_DIR, 'conv-db.mjs'),
  path.join(CORE_DIR, 'history-store.mjs'),
  path.join(CORE_DIR, 'decode-tps.mjs'),
  path.join(CORE_DIR, 'achievements.mjs'),
  path.join(CORE_DIR, 'dropzone.mjs'),
  path.join(CORE_DIR, 'weather.mjs'),
  path.join(CORE_DIR, 'platform.mjs'),
];

function getMaxCodeMtimeMs() {
  let maxMtime = 0;
  for (const filePath of WATCHED_CODE_FILES) {
    try {
      if (fs.existsSync(filePath)) {
        const m = fs.statSync(filePath).mtimeMs;
        if (m > maxMtime) maxMtime = m;
      }
    } catch {
      // Ignore transient ENOENT during atomic swap
    }
  }
  return maxMtime;
}

const startupCodeMtimeMs = getMaxCodeMtimeMs();

function getPetSettingsMtimeMs() {
  try {
    const filePath = path.join(configDir, 'pet_settings.json');
    return fs.existsSync(filePath) ? fs.statSync(filePath).mtimeMs : 0;
  } catch {
    return 0;
  }
}

let lastPetSettingsMtimeMs = getPetSettingsMtimeMs();
let settingsWatchTimer = null;

function closeAllSseClients() {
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
}

function handleShutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearOverlayRespawnTimer();
  if (settingsWatchTimer) {
    clearInterval(settingsWatchTimer);
    settingsWatchTimer = null;
  }
  closeAllSseClients();
  resolveAllFocusWaiters({ ok: true, seq: focusSeq, shutdown: true });
  try { flushPendingTelemetryParseCachesSync(); } catch {}
  stopOverlayProcess();
  const forceExitTimer = setTimeout(() => {
    process.exit(exitCode);
  }, 800);
  forceExitTimer.unref?.();
  Promise.resolve(app.close?.()).finally(() => {
    process.exit(exitCode);
  });
}

process.on('SIGINT', () => handleShutdown(0));
process.on('SIGTERM', () => handleShutdown(0));
process.on('exit', () => {
  shuttingDown = true;
  clearOverlayRespawnTimer();
  stopOverlayProcess();
});

const server = await app.run();
boundPort = server?.address()?.port || Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT) || 0;

if (server && typeof server.listeners === 'function') {
  const sdkListeners = server.listeners('request');
  server.removeAllListeners('request');
  server.on('request', (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${boundPort || 80}`);
    if ((req.method || 'GET').toUpperCase() === 'GET' && reqUrl.pathname === '/api/events') {
      handleSidecarSse(req, res);
      return;
    }
    if ((req.method || 'GET').toUpperCase() === 'GET' && reqUrl.pathname === '/api/focus-conversation/wait') {
      handleSidecarFocusWait(req, res, reqUrl);
      return;
    }
    for (const listener of sdkListeners) {
      listener.call(server, req, res);
    }
  });
}

lastPetSettingsMtimeMs = getPetSettingsMtimeMs();
syncOverlayProcess(loadPetSettings(configDir).desktopPetEnabled);
settingsWatchTimer = setInterval(() => {
  if (shuttingDown) return;
  if (startupCodeMtimeMs > 0 && getMaxCodeMtimeMs() > startupCodeMtimeMs + 50) {
    console.error(
      '[gemipulse-sidecar] detected updated sidecar/core ESM files on disk; exiting (code 1) for restart_policy respawn',
    );
    handleShutdown(1);
    return;
  }
  const mtime = getPetSettingsMtimeMs();
  if (mtime !== lastPetSettingsMtimeMs) {
    lastPetSettingsMtimeMs = mtime;
    respawnAttempts = 0;
    const settings = loadPetSettings(configDir);
    syncOverlayProcess(settings.desktopPetEnabled);
    broadcastPetSettings(settings);
    broadcastState(buildState(false));
  }
}, SETTINGS_WATCH_MS);
settingsWatchTimer.unref?.();
