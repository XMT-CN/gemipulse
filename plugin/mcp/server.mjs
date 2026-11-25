import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { loadOrBuildDashboardHtml } from "./app-bundle-builder.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CORE_REL = fs.existsSync(path.resolve(__dirname, "../core/telemetry.mjs")) ? "../core" : "../../core";
const PETS_DIR = fs.existsSync(path.resolve(__dirname, "../pets"))
  ? path.resolve(__dirname, "../pets")
  : path.resolve(__dirname, "../../pets");
const { clearTelemetryCache, computeAnalytics, loadTelemetrySnapshot } = await import(`${CORE_REL}/telemetry.mjs`);
const { DEFAULT_CONFIG_DIR, calibrateQuota, computeQuotaPools } = await import(`${CORE_REL}/quota.mjs`);
const {
  deleteUserPetPack,
  getPetAsset,
  listPets,
  loadPetSettings,
  savePetSettings,
  uploadPetPack,
} = await import(`${CORE_REL}/pet-store.mjs`);

const APP_URI = "ui://gemipulse/dashboard.html";
const MAX_BYTES = 900 * 1024;
const configDir = process.env.GEMIPULSE_CONFIG_DIR || process.env.AGY_PET_CONFIG_DIR || DEFAULT_CONFIG_DIR;
const antigravityDir = process.env.GEMIPULSE_ANTIGRAVITY_DIR || process.env.AGY_PET_ANTIGRAVITY_DIR || undefined;

const QUERY_PROPS = {
  view: { type: "string", enum: ["overview", "model", "session"], description: "视图模式：overview(总览)、model(单模型) 或 session(单会话上下文)" },
  model: { type: "string", description: "单模型视图的模型 ID，如 gemini-4-neon-xhigh" },
  session: { type: "string", description: "单会话视图的会话 ID" },
  range: { type: "string", enum: ["today", "7d", "30d", "all", "custom"], description: "时间范围，默认 today" },
  from: { type: "string", description: "自定义起始日期 YYYY-MM-DD" },
  to: { type: "string", description: "自定义结束日期 YYYY-MM-DD" },
  day: { type: "string", description: "按单日筛选 YYYY-MM-DD" },
  workspace: { type: "string", description: "按工作区名称筛选" },
  skill: { type: "string", description: "按技能名称筛选" },
  command: { type: "string", description: "按命令行程序筛选" },
  q: { type: "string", description: "会话关键字搜索" },
  sort: { type: "string", enum: ["recent", "tokens", "context"], description: "会话排序方式" },
  tab: { type: "string", enum: ["models", "sessions", "calls"], description: "明细标签页" },
  page: { type: "integer", minimum: 1, description: "页码，默认 1" },
  pageSize: { type: "integer", minimum: 1, maximum: 100, description: "每页条数，默认 10" },
  tool: { type: "string", description: "按工具名筛选调用明细" },
};

const TOOLS = [
  {
    name: "open_usage_dashboard",
    title: "GemiPulse",
    description: "打开 GemiPulse 本地用量与额度池监控面板（支持总览/单模型/单会话钻取、时间筛选与本地额度校准）。所有参数均可选。",
    inputSchema: { type: "object", properties: QUERY_PROPS },
    _meta: {
      ui: { resourceUri: APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "global", title: "GemiPulse" },
        ],
      },
    },
  },
  {
    name: "get_usage_analytics",
    title: "查询用量统计",
    description: "查询 Antigravity 本地会话与转录日志的 Token 消耗、参考费用($)、缓存节省费用、主/子代理分布、高频工具及 5h/周模型池燃尽预测。",
    inputSchema: {
      type: "object",
      properties: {
        ...QUERY_PROPS,
        refresh: { type: "boolean", description: "设为 true 强制清理缓存并重新扫描本地日志" },
      },
    },
    _meta: { ui: { resourceUri: APP_URI, visibility: ["model", "app"] } },
  },
  {
    name: "calibrate_quota",
    title: "校准本地额度",
    description: "切换实际用量模式（usage）、配置套餐档位（ultra/pro）或保存额度校准锚点（calibrated）到 quota_config.json。",
    inputSchema: {
      type: "object",
      properties: {
        planTier: { type: "string", enum: ["ultra", "pro"], description: "套餐档位：ultra 或 pro" },
        poolId: { type: "string", enum: ["gemini", "claudeGpt"] },
        mode: { type: "string", enum: ["usage", "calibrated", "budget"] },
        fiveHourRemainingPct: { type: "number" },
        fiveHourResetAt: { type: "string" },
        fiveHourResetInText: { type: "string" },
        fiveHourResetInMinutes: { type: "number" },
        fiveHourResetInHours: { type: "number" },
        weeklyRemainingPct: { type: "number" },
        weeklyResetAt: { type: "string" },
        weeklyResetInText: { type: "string" },
        weeklyResetInDays: { type: "number" },
        weeklyResetInHours: { type: "number" },
        fiveHourBudgetUsd: { type: "number" },
        weeklyBudgetUsd: { type: "number" },
        fiveHourBudgetTokens: { type: "number" },
        weeklyBudgetTokens: { type: "number" },
        pools: {
          type: "object",
          description: "批量校准 gemini 与 claudeGpt 额度池配置",
          properties: {
            gemini: { type: "object", additionalProperties: true },
            claudeGpt: { type: "object", additionalProperties: true },
          },
          additionalProperties: true,
        },
        resetToDefault: { type: "boolean" },
      },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "get_pet_studio",
    title: "读取星灵工坊配置",
    description: "读取星灵皮肤列表、预览资源与 pet_settings.json 配置。",
    inputSchema: { type: "object", properties: {} },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "save_pet_settings",
    title: "保存星灵设置",
    description: "更新并持久化 pet_settings.json（皮肤、缩放、开关与自定义台词）。",
    inputSchema: { type: "object", additionalProperties: true },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "upload_pet_pack",
    title: "上传自定义星灵图包",
    description: "上传并启用自定义星灵图包到配置目录。",
    inputSchema: { type: "object", additionalProperties: true },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "delete_pet_pack",
    title: "删除自定义星灵图包",
    description: "按 ID 删除用户自定义星灵图包。",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
    _meta: { ui: { visibility: ["app"] } },
  },
];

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
  const rawPets = listPets({ petsDir: PETS_DIR, configDir });
  const pets = rawPets.map((pet) => {
    if (pet.builtin) return pet;
    const idleFile =
      parseAssetFileFromUrl(pet.previewUrl) ||
      parseAssetFileFromUrl(pet.assetUrls?.idle) ||
      "idle.png";
    try {
      const asset = getPetAsset(pet.id, idleFile, { petsDir: PETS_DIR, configDir });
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
    const result = uploadPetPack(args, { petsDir: PETS_DIR, configDir });
    return {
      content: [{ type: "text", text: `已导入并启用 ${result.pet?.name || result.pet?.id}` }],
      structuredContent: { ok: true, pet: result.pet, settings: result.settings },
    };
  }
  if (name === "delete_pet_pack") {
    const settings = deleteUserPetPack(args?.id, { petsDir: PETS_DIR, configDir });
    return {
      content: [{ type: "text", text: "已删除自定义星灵图包" }],
      structuredContent: { ok: true, settings },
    };
  }
  return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
}

function handleRequest(req) {
  const { method, params = {} } = req;
  if (method === "initialize") {
    return {
      protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-03-26",
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: "gemipulse", version: "3.2.0" },
    };
  }
  if (method === "ping") return {};
  if (method === "resources/list") {
    return { resources: [{ uri: APP_URI, name: "GemiPulse", description: "GemiPulse 本地用量与额度校准交互面板", mimeType: "text/html;profile=mcp-app" }] };
  }
  if (method === "resources/read") {
    if (params.uri !== APP_URI) throw Object.assign(new Error(`Unknown resource: ${params.uri}`), { code: -32002 });
    return { contents: [{ uri: APP_URI, mimeType: "text/html;profile=mcp-app", text: loadOrBuildDashboardHtml(), _meta: { ui: { prefersBorder: false } } }] };
  }
  if (method === "tools/list") return { tools: TOOLS };
  if (method === "tools/call") return handleToolCall(params.name, params.arguments || {});
  throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
}

const send = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
let queue = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  queue = queue.then(async () => {
    let req;
    try { req = JSON.parse(trimmed); } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    if (req.id === undefined) return; // JSON-RPC notification
    try {
      send({ jsonrpc: "2.0", id: req.id, result: await handleRequest(req) });
    } catch (err) {
      process.stderr.write(`[gemipulse] ${req.method} error: ${err?.stack || err}\n`);
      send({ jsonrpc: "2.0", id: req.id, error: { code: err?.code || -32603, message: err?.message || "Internal error" } });
    }
  });
});

rl.on("close", () => {
  queue.catch((err) => process.stderr.write(`[gemipulse] fatal: ${err}\n`));
});
