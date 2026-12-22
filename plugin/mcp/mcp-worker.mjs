import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";

const { coreDir, petsDir, configDir, antigravityDir } = workerData;

const importCore = (file) => import(pathToFileURL(path.join(coreDir, file)).href);
const [
  {
    buildDoctorInfo,
    buildExportReportPayload,
    clearTelemetryCache,
    computeAnalytics,
    computePetState,
    computeStepsAnalytics,
    DEFAULT_ANTIGRAVITY_DIR,
    getDefaultTimeZone,
    importSettingsBackup,
    loadTelemetrySnapshot,
    refreshTelemetryCache,
  },
  { calibrateQuota, computeQuotaPools, loadQuotaConfig, parseOfficialUsageText },
  {
    deleteUserPetPack,
    getPetAsset,
    listPets,
    loadPetSettings,
    savePetSettings,
    uploadPetPack,
  },
  { scanBrainStorage, validateBrainRevealPath },
  { computeAchievements },
  { buildQuotaBrief, formatQuotaBriefText },
  { getFileManagerLabel, getPlatformCapabilities, revealPathInFileManager },
] = await Promise.all([
  importCore("telemetry.mjs"),
  importCore("quota.mjs"),
  importCore("pet-store.mjs"),
  importCore("brain-stats.mjs"),
  importCore("achievements.mjs"),
  importCore("brief.mjs"),
  importCore("platform.mjs"),
]);

const PLUGIN_BIN_DIR = (() => {
  const siblingBin = path.resolve(coreDir, "../bin");
  if (fs.existsSync(siblingBin)) return siblingBin;
  const repoPluginBin = path.resolve(coreDir, "../plugin/bin");
  return fs.existsSync(repoPluginBin) ? repoPluginBin : siblingBin;
})();

const MAX_BYTES = 900 * 1024;
const timeZone = getDefaultTimeZone();
const resolvedAntigravityDir = antigravityDir || DEFAULT_ANTIGRAVITY_DIR;

const fmtTok = (n) => {
  const v = Number(n || 0);
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return `${Math.round(v)}`;
};

function formatPoolSummary(p) {
  const fhPct = p.fiveHour?.remainingPct;
  const wkPct = p.weekly?.remainingPct;
  if (fhPct == null && wkPct == null) {
    const fhTok = fmtTok(p.fiveHour?.usedTokens);
    const wkTok = fmtTok(p.weekly?.usedTokens);
    const cost = p.weekly?.usedCostUsd ?? p.weekly?.estimatedCostUsd;
    const wkCost = cost != null ? ` (~$${Number(cost).toFixed(2)})` : "";
    return `${p.name}(usage): 5h实耗 ${fhTok} / 周实耗 ${wkTok}${wkCost}`;
  }
  return `${p.name}(${p.sourceMode || "calibrated"}): 5h余${fhPct ?? "--"}% / 周余${wkPct ?? "--"}%`;
}

let workerSnapshotMemo = null;
let workerPoolsMemo = null;

function invalidateWorkerMemo() {
  workerSnapshotMemo = null;
  workerPoolsMemo = null;
}

function getWorkerSnapshot(nowMs, force = false) {
  const wallNow = Date.now();
  if (
    !force &&
    workerSnapshotMemo &&
    Math.abs(nowMs - workerSnapshotMemo.nowMs) < 1200 &&
    wallNow - workerSnapshotMemo.wallMs < 1200
  ) {
    return workerSnapshotMemo.snapshot;
  }
  const snapshot = loadTelemetrySnapshot({
    antigravityDir: resolvedAntigravityDir,
    configDir,
    timeZone,
    nowMs,
  });
  workerSnapshotMemo = { wallMs: wallNow, nowMs, snapshot };
  return snapshot;
}

function getWorkerPools(snapshot, nowMs, force = false) {
  const wallNow = Date.now();
  if (
    !force &&
    workerPoolsMemo &&
    workerPoolsMemo.snapshotRev === snapshot._rev &&
    Math.abs(nowMs - workerPoolsMemo.nowMs) < 15_000 &&
    wallNow - workerPoolsMemo.wallMs < 15_000
  ) {
    return workerPoolsMemo.pools;
  }
  const pools = computeQuotaPools(snapshot.allTurns, {
    configDir,
    nowMs,
    ...(snapshot.latestSwarmGemini5hQuota
      ? { passiveGemini5hAnchor: snapshot.latestSwarmGemini5hQuota }
      : {}),
  });
  workerPoolsMemo = { snapshotRev: snapshot._rev, wallMs: wallNow, nowMs, pools };
  return pools;
}

function trimPayloadIfNeeded(data) {
  if (Buffer.byteLength(JSON.stringify(data), "utf8") <= MAX_BYTES) return data;
  const clone = structuredClone(data);
  if (clone.loess?.metrics && typeof clone.loess.metrics === "object") {
    for (const block of Object.values(clone.loess.metrics)) {
      if (!Array.isArray(block?.models)) continue;
      for (const m of block.models) {
        if (Array.isArray(m?.points) && m.points.length > 120) {
          const stride = Math.max(1, Math.ceil(m.points.length / 120));
          m.points = m.points.filter((_, idx) => idx % stride === 0).slice(0, 120);
        }
      }
    }
  }
  if (Buffer.byteLength(JSON.stringify(clone), "utf8") <= MAX_BYTES) return clone;
  if (Array.isArray(clone.insights?.sessionCards)) {
    clone.insights.sessionCards = clone.insights.sessionCards.slice(0, 60).map((c) => {
      if (!c || typeof c !== "object") return c;
      const copy = { ...c };
      if (typeof copy.lastMessage === "string" && copy.lastMessage.length > 80) {
        copy.lastMessage = copy.lastMessage.slice(0, 80);
      }
      return copy;
    });
  }
  if (Array.isArray(clone.stepDetails)) clone.stepDetails = clone.stepDetails.slice(0, 250);
  if (Array.isArray(clone.calls?.items)) clone.calls.items = clone.calls.items.slice(0, 10);
  if (Array.isArray(clone.sessions?.items)) clone.sessions.items = clone.sessions.items.slice(0, 10);
  if (Buffer.byteLength(JSON.stringify(clone), "utf8") > MAX_BYTES) {
    if (Array.isArray(clone.insights?.sessionCards)) {
      clone.insights.sessionCards = clone.insights.sessionCards.slice(0, 40).map((c) => {
        if (!c || typeof c !== "object") return c;
        const { composition: _comp, lastMessage: _msg, ...rest } = c;
        return rest;
      });
    }
    if (Array.isArray(clone.stepDetails)) clone.stepDetails = clone.stepDetails.slice(0, 120);
    if (Array.isArray(clone.timeline) && clone.timeline.length > 120) clone.timeline = clone.timeline.slice(-120);
  }
  if (Buffer.byteLength(JSON.stringify(clone), "utf8") > MAX_BYTES) {
    if (Array.isArray(clone.stepDetails)) clone.stepDetails = clone.stepDetails.slice(0, 60);
    if (clone.calls) clone.calls.items = [];
    if (clone.sessions) clone.sessions.items = [];
    if (clone.insights?.sessionCards) clone.insights.sessionCards = clone.insights.sessionCards.slice(0, 20);
    if (Array.isArray(clone.timeline) && clone.timeline.length > 80) clone.timeline = clone.timeline.slice(-80);
  }
  return clone;
}

function runAnalytics(args = {}) {
  const isRefresh = args.refresh === true;
  if (isRefresh) {
    refreshTelemetryCache();
    invalidateWorkerMemo();
  }
  const nowMs = Date.now();
  const snapshot = getWorkerSnapshot(nowMs, isRefresh);
  const pools = getWorkerPools(snapshot, nowMs, isRefresh);
  const query = {
    view: args.view === "model" ? "model" : args.view === "session" ? "session" : "overview",
    model: args.model || undefined,
    session: args.session || undefined,
    range: args.range || "today",
    from: args.from || undefined,
    to: args.to || undefined,
    day: args.day || undefined,
    workspace: args.workspace || undefined,
    pool: args.pool || undefined,
    stepModel: args.stepModel || undefined,
    clientSource: args.clientSource || undefined,
    skill: args.skill || undefined,
    command: args.command || undefined,
    q: args.q || undefined,
    sort: args.sort || undefined,
    tab: args.tab || undefined,
    tabScope: args.tabScope || undefined,
    page: args.page || 1,
    pageSize: args.pageSize || 10,
    sessionLimit: args.sessionLimit,
    loessMetric: args.loessMetric || undefined,
    tool: args.tool || undefined,
  };
  return computeAnalytics(query, {
    snapshot,
    pools,
    timeZone,
    nowMs,
    antigravityDir: resolvedAntigravityDir,
  });
}

function summarizeAnalytics(d) {
  const k = d.kpi || {};
  const poolList = d.view === "model" && d.pool ? [d.pool] : (d.pools || []);
  const poolStr = poolList.map(formatPoolSummary).join(" | ");
  const title =
    d.view === "model"
      ? `GemiPulse · ${d.modelDisplay || d.model}`
      : d.view === "session"
        ? `GemiPulse · ${d.session?.title || d.session?.conversationId}`
        : "GemiPulse";
  const rawHit = Number(k.cacheHitRate || 0);
  const cacheHitPct = (rawHit <= 1 ? rawHit * 100 : rawHit).toFixed(1);
  const savedUsd = Number(k.cacheSavedUsd || 0);
  const savedStr = savedUsd > 0 ? ` (已省 ~$${savedUsd.toFixed(2)})` : "";
  const costUsd = k.estimatedCostUsd != null ? Number(k.estimatedCostUsd) : null;
  const costStr = costUsd != null && Number.isFinite(costUsd) ? ` | 参考费用 ~$${costUsd.toFixed(2)}` : "";
  const carpoolPools = poolList.filter((p) => p?.carpool?.enabled);
  const carpoolStr = carpoolPools.length
    ? `拼车(${carpoolPools[0].carpool.seats}人·上限${carpoolPools[0].carpool.warnThresholdPct}%): ` +
      carpoolPools
        .map((p) => {
          const c = p.carpool;
          const shortName = p.id === "claudeGpt" ? "Claude+GPT" : "Gemini";
          const mate = c.teammatesSharePct != null ? ` / 车友~${c.teammatesSharePct}%` : "";
          const tot = c.accountUsedPct != null ? ` / 总${c.accountUsedPct}%` : "";
          return `${shortName} 本机${c.localSharePct}%${mate}${tot}`;
        })
        .join(" | ")
    : "";
  return [
    `[${title}] ${d.dateRange?.start || ""} ~ ${d.dateRange?.end || ""}`,
    `总消耗 ${fmtTok(k.totalTokens)} | 缓存命中 ${cacheHitPct}%${savedStr} | 新输入 ${fmtTok(k.inputTokens)} / 输出 ${fmtTok(k.outputTokens)}${costStr}`,
    `会话 ${k.sessionCount || 0} | 轮次 ${k.totalTurns || 0} (主 ${k.mainTurns || 0} / 子 ${k.subagentTurns || 0}) | 工具 ${k.toolCallCount || 0} 次`,
    poolStr ? `模型池: ${poolStr}` : "",
    carpoolStr,
  ].filter(Boolean).join("\n");
}

function parseAssetFileFromUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl) return null;
  try {
    return new URL(rawUrl, "http://local").searchParams.get("file");
  } catch {
    return null;
  }
}

function buildPetStudioPayload() {
  const settings = loadPetSettings(configDir);
  const rawPets = listPets({ petsDir, configDir });
  const pets = rawPets.map((pet) => {
    if (pet.builtin) return pet;
    const idleFile =
      parseAssetFileFromUrl(pet.previewUrl) ||
      parseAssetFileFromUrl(pet.assetUrls?.idle) ||
      "idle.png";
    try {
      const asset = getPetAsset(pet.id, idleFile, { petsDir, configDir });
      if (asset?.data && asset.data.length <= 400 * 1024) {
        const dataUri = `data:${asset.mime};base64,${asset.data.toString("base64")}`;
        return {
          ...pet,
          previewUrl: dataUri,
          idleDataUri: dataUri,
          assetUrls: { ...(pet.assetUrls || {}), idle: dataUri },
          states: { ...(pet.states || {}), idle: dataUri },
        };
      }
    } catch {
      // Keep original descriptor if asset cannot be read
    }
    return pet;
  });
  const nowMs = Date.now();
  let achievements = null;
  try {
    const snapshot = getWorkerSnapshot(nowMs, false);
    if (!snapshot._achievementsCache || snapshot._achievementsCache.configDir !== configDir) {
      snapshot._achievementsCache = {
        configDir,
        value: computeAchievements(snapshot, { configDir }),
      };
    }
    achievements = snapshot._achievementsCache.value;
  } catch {
    achievements = null;
  }
  return { ok: true, pets, settings, achievements };
}

async function handleToolCall(name, args = {}) {
  const resolvedBrainDir = path.join(resolvedAntigravityDir, "brain");

  if (name === "open_usage_dashboard" || name === "get_usage_analytics") {
    const data = runAnalytics(args);
    return { content: [{ type: "text", text: summarizeAnalytics(data) }], structuredContent: trimPayloadIfNeeded(data) };
  }
  if (name === "get_steps_analytics") {
    const isRefresh = args?.refresh === true;
    if (isRefresh) {
      refreshTelemetryCache();
      invalidateWorkerMemo();
    }
    const nowMs = Date.now();
    const snapshot = getWorkerSnapshot(nowMs, isRefresh);
    const data = computeStepsAnalytics(args || {}, {
      snapshot,
      timeZone,
      nowMs,
      antigravityDir: resolvedAntigravityDir,
    });
    return {
      content: [{ type: "text", text: `Steps: ${data.stepDetailsTotal || 0}` }],
      structuredContent: trimPayloadIfNeeded(data),
    };
  }
  if (name === "get_quota_brief") {
    const isRefresh = args?.refresh === true;
    if (isRefresh) {
      refreshTelemetryCache();
      invalidateWorkerMemo();
    }
    const nowMs = Date.now();
    const snapshot = getWorkerSnapshot(nowMs, isRefresh);
    const pools = getWorkerPools(snapshot, nowMs, isRefresh);
    const state = computePetState(snapshot, pools, { configDir, nowMs });
    const brief = buildQuotaBrief(state, { nowMs });
    const text = args?.format === "text" ? formatQuotaBriefText(brief) : JSON.stringify(brief);
    return {
      content: [{ type: "text", text }],
      structuredContent: brief,
    };
  }
  if (name === "parse_quota_text") {
    const parsed = parseOfficialUsageText(args?.rawText, Date.now());
    return {
      content: [{ type: "text", text: `解析完成：识别 ${parsed.parsedCount || 0} 个额度窗口` }],
      structuredContent: parsed,
    };
  }
  if (name === "calibrate_quota") {
    const nowMs = Date.now();
    const snapshot = getWorkerSnapshot(nowMs, false);
    const calResult = calibrateQuota(args, { configDir, nowMs, allTurns: snapshot.allTurns });
    workerPoolsMemo = null;
    const pools = getWorkerPools(snapshot, nowMs, true);
    const state = computePetState(snapshot, pools, { configDir, nowMs });
    const summary = pools.map(formatPoolSummary).join(" | ");
    const dedupTag = calResult?.deduplicated ? " (60s 内相同快照已去重)" : "";
    return {
      content: [{ type: "text", text: `已更新本地额度配置${dedupTag}: ${summary}` }],
      structuredContent: {
        ok: true,
        deduplicated: Boolean(calResult?.deduplicated),
        ...state,
        pools,
      },
    };
  }
  if (name === "get_brain_stats") {
    const stats = scanBrainStorage({
      brainDir: resolvedBrainDir,
      antigravityDir: resolvedAntigravityDir,
      force: args?.refresh === true,
      nowMs: Date.now(),
    });
    return {
      content: [{ type: "text", text: `Brain 占用 ${stats.totalMB || 0} MB (${stats.dirCount || 0} 会话)` }],
      structuredContent: stats,
    };
  }
  if (name === "reveal_brain_path") {
    const check = validateBrainRevealPath(args?.path, resolvedBrainDir);
    if (!check.ok || !check.resolvedPath) {
      return {
        isError: true,
        content: [{ type: "text", text: check.error || "Forbidden path" }],
        structuredContent: { ok: false, error: check.error || "Forbidden path" },
      };
    }
    const revealRes = await revealPathInFileManager(check.resolvedPath);
    const fmLabel = getFileManagerLabel();
    return {
      content: [{ type: "text", text: `已在${fmLabel}中显示: ${check.resolvedPath}` }],
      structuredContent: { ok: true, path: check.resolvedPath, fileManager: revealRes.fileManager },
    };
  }
  if (name === "get_doctor") {
    const nowMs = Date.now();
    const snapshot = loadTelemetrySnapshot({
      antigravityDir: resolvedAntigravityDir,
      configDir,
      timeZone,
      nowMs,
    });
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
      antigravityDir: resolvedAntigravityDir,
      configDir,
    });
    const capabilities = getPlatformCapabilities(PLUGIN_BIN_DIR);
    return {
      content: [{ type: "text", text: `GemiPulse v${doctor.version} (pricing ${doctor.pricingVersion})` }],
      structuredContent: { ok: true, ...doctor, platform: capabilities.platform, capabilities },
    };
  }
  if (name === "export_report") {
    const nowMs = Date.now();
    const analytics = runAnalytics({
      view: "overview",
      range: args.range || "today",
      from: args.startDate || args.from,
      to: args.endDate || args.to,
      pool: args.pool,
      clientSource: args.clientSource,
      pageSize: 100,
    });
    const report = buildExportReportPayload(analytics, args.format || "md", { nowMs });
    const { buffer: _buf, ...jsonPayload } = report;
    return {
      content: [{ type: "text", text: `已生成导出文件 ${report.filename}` }],
      structuredContent: jsonPayload,
    };
  }
  if (name === "backup_settings") {
    const backup = {
      ok: true,
      version: "3.6.0",
      exportedAt: new Date().toISOString(),
      quotaConfig: loadQuotaConfig(configDir),
      petSettings: loadPetSettings(configDir),
    };
    return {
      content: [{ type: "text", text: "已生成配置备份 JSON" }],
      structuredContent: backup,
    };
  }
  if (name === "import_settings") {
    const restored = importSettingsBackup(args, { configDir, nowMs: Date.now() });
    clearTelemetryCache();
    invalidateWorkerMemo();
    return {
      content: [{ type: "text", text: "已导入并恢复配置" }],
      structuredContent: { ok: true, ...restored },
    };
  }
  if (name === "get_pet_studio") {
    const payload = buildPetStudioPayload();
    return {
      content: [{ type: "text", text: `已加载 ${payload.pets.length} 款星灵` }],
      structuredContent: payload,
    };
  }
  if (name === "save_pet_settings") {
    const settings = savePetSettings(args, configDir);
    return {
      content: [{ type: "text", text: "已保存星灵设置" }],
      structuredContent: { ok: true, settings },
    };
  }
  if (name === "upload_pet_pack") {
    const result = uploadPetPack(args, { petsDir, configDir });
    return {
      content: [{ type: "text", text: `已导入并启用 ${result.pet?.name || result.pet?.id}` }],
      structuredContent: { ok: true, pet: result.pet, settings: result.settings },
    };
  }
  if (name === "delete_pet_pack") {
    const settings = deleteUserPetPack(args?.id, { petsDir, configDir });
    return {
      content: [{ type: "text", text: "已删除自定义星灵图包" }],
      structuredContent: { ok: true, settings },
    };
  }
  return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
}

parentPort.on("message", async (msg) => {
  const { id, name, args } = msg || {};
  try {
    const result = await handleToolCall(name, args || {});
    parentPort.postMessage({ id, result });
  } catch (err) {
    const code = Number.isInteger(err?.code) ? err.code : -32603;
    parentPort.postMessage({
      id,
      error: {
        code,
        message: err?.message || "Worker tool error",
        stack: err?.stack || "",
      },
    });
  }
});
