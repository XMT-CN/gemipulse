import path from "node:path";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";

const { coreDir, petsDir, configDir, antigravityDir } = workerData;

const importCore = (file) => import(pathToFileURL(path.join(coreDir, file)).href);
const [
  { clearTelemetryCache, computeAnalytics, loadTelemetrySnapshot },
  { calibrateQuota, computeQuotaPools },
  {
    deleteUserPetPack,
    getPetAsset,
    listPets,
    loadPetSettings,
    savePetSettings,
    uploadPetPack,
  },
] = await Promise.all([
  importCore("telemetry.mjs"),
  importCore("quota.mjs"),
  importCore("pet-store.mjs"),
]);

const MAX_BYTES = 900 * 1024;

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

function trimPayloadIfNeeded(data) {
  if (Buffer.byteLength(JSON.stringify(data), "utf8") <= MAX_BYTES) return data;
  const clone = structuredClone(data);
  if (Array.isArray(clone.calls?.items)) clone.calls.items = clone.calls.items.slice(0, 10);
  if (Array.isArray(clone.sessions?.items)) clone.sessions.items = clone.sessions.items.slice(0, 10);
  if (Array.isArray(clone.insights?.sessionCards)) clone.insights.sessionCards = clone.insights.sessionCards.slice(0, 30);
  if (Buffer.byteLength(JSON.stringify(clone), "utf8") > MAX_BYTES) {
    if (clone.calls) clone.calls.items = [];
    if (clone.sessions) clone.sessions.items = [];
    if (clone.insights?.sessionCards) clone.insights.sessionCards = clone.insights.sessionCards.slice(0, 12);
    if (Array.isArray(clone.timeline) && clone.timeline.length > 80) clone.timeline = clone.timeline.slice(-80);
  }
  return clone;
}

function runAnalytics(args = {}) {
  if (args.refresh === true) clearTelemetryCache();
  const nowMs = Date.now();
  const snapshot = loadTelemetrySnapshot({ antigravityDir, nowMs });
  const pools = computeQuotaPools(snapshot.allTurns, { configDir, nowMs });
  const query = {
    view: args.view === "model" ? "model" : args.view === "session" ? "session" : "overview",
    model: args.model || undefined,
    session: args.session || undefined,
    range: args.range || "today",
    from: args.from || undefined,
    to: args.to || undefined,
    day: args.day || undefined,
    workspace: args.workspace || undefined,
    skill: args.skill || undefined,
    command: args.command || undefined,
    q: args.q || undefined,
    sort: args.sort || undefined,
    tab: args.tab || undefined,
    page: args.page || 1,
    pageSize: args.pageSize || 10,
    tool: args.tool || undefined,
  };
  return computeAnalytics(query, { snapshot, pools, nowMs });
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
  return [
    `[${title}] ${d.dateRange?.start || ""} ~ ${d.dateRange?.end || ""}`,
    `总消耗 ${fmtTok(k.totalTokens)} | 缓存命中 ${cacheHitPct}%${savedStr} | 新输入 ${fmtTok(k.inputTokens)} / 输出 ${fmtTok(k.outputTokens)}${costStr}`,
    `会话 ${k.sessionCount || 0} | 轮次 ${k.totalTurns || 0} (主 ${k.mainTurns || 0} / 子 ${k.subagentTurns || 0}) | 工具 ${k.toolCallCount || 0} 次`,
    poolStr ? `模型池: ${poolStr}` : "",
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
  return { ok: true, pets, settings };
}

function handleToolCall(name, args = {}) {
  if (name === "open_usage_dashboard" || name === "get_usage_analytics") {
    const data = runAnalytics(args);
    return { content: [{ type: "text", text: summarizeAnalytics(data) }], structuredContent: trimPayloadIfNeeded(data) };
  }
  if (name === "calibrate_quota") {
    const nowMs = Date.now();
    const snapshot = loadTelemetrySnapshot({ antigravityDir, nowMs });
    calibrateQuota(args, { configDir, nowMs, allTurns: snapshot.allTurns });
    const pools = computeQuotaPools(snapshot.allTurns, { configDir, nowMs });
    const summary = pools.map(formatPoolSummary).join(" | ");
    return { content: [{ type: "text", text: `已更新本地额度配置: ${summary}` }], structuredContent: { ok: true, pools } };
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

parentPort.on("message", (msg) => {
  const { id, name, args } = msg || {};
  try {
    const result = handleToolCall(name, args || {});
    parentPort.postMessage({ id, result });
  } catch (err) {
    parentPort.postMessage({
      id,
      error: {
        code: err?.code || -32603,
        message: err?.message || "Worker tool error",
        stack: err?.stack || "",
      },
    });
  }
});
