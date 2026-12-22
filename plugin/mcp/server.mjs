import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { loadOrBuildDashboardHtml } from "./app-bundle-builder.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Move cwd out of the plugin directory so atomic directory swaps never leave uv_cwd pointing at an unlinked inode.
try {
  process.chdir(os.homedir());
} catch {
  // Ignore if homedir is unavailable
}
const CORE_DIR = fs.existsSync(path.resolve(__dirname, "../core/telemetry.mjs"))
  ? path.resolve(__dirname, "../core")
  : path.resolve(__dirname, "../../core");
const PETS_DIR = fs.existsSync(path.resolve(__dirname, "../pets"))
  ? path.resolve(__dirname, "../pets")
  : path.resolve(__dirname, "../../pets");
const WORKER_SCRIPT = path.resolve(__dirname, "mcp-worker.mjs");
const DEFAULT_CONFIG_DIR = path.join(os.homedir(), ".gemini", "config", "gemipulse");

const APP_URI = "ui://gemipulse/dashboard.html";
const configDir = process.env.GEMIPULSE_CONFIG_DIR || process.env.AGY_PET_CONFIG_DIR || DEFAULT_CONFIG_DIR;
const antigravityDir = process.env.GEMIPULSE_ANTIGRAVITY_DIR || process.env.AGY_PET_ANTIGRAVITY_DIR || undefined;

const QUERY_PROPS = {
  view: { type: "string", enum: ["overview", "model", "session"], description: "视图模式：overview(总览)、model(单模型) 或 session(单会话上下文)" },
  model: { type: "string", description: "单模型视图的模型 ID，如 gemini-4-neon-xhigh" },
  session: { type: "string", description: "单会话视图的会话 ID" },
  range: { type: "string", enum: ["today", "3d", "7d", "15d", "30d", "90d", "all", "custom"], description: "时间范围（today/3d/7d/15d/30d/90d/all/custom），默认 today" },
  from: { type: "string", description: "自定义起始日期 YYYY-MM-DD" },
  to: { type: "string", description: "自定义结束日期 YYYY-MM-DD" },
  day: { type: "string", description: "按单日筛选 YYYY-MM-DD" },
  workspace: { type: "string", description: "按工作区名称筛选" },
  skill: { type: "string", description: "按技能名称筛选" },
  command: { type: "string", description: "按命令行程序筛选" },
  q: { type: "string", description: "会话关键字搜索" },
  sort: { type: "string", enum: ["recent", "tokens", "context"], description: "会话排序方式" },
  tab: { type: "string", enum: ["models", "sessions", "calls"], description: "明细标签页" },
  tabScope: { type: "string", enum: ["live", "analytics", "steps", "loess", "settings"], description: "可选面板作用域，按需裁剪非当前标签页的重型载荷" },
  page: { type: "integer", minimum: 1, description: "页码，默认 1" },
  pageSize: { type: "integer", minimum: 1, maximum: 100, description: "每页条数，默认 10" },
  tool: { type: "string", description: "按工具名筛选调用明细" },
  pool: { type: "string", enum: ["all", "gemini", "claudeGpt"], description: "按额度池筛选：all、gemini 或 claudeGpt" },
  stepModel: { type: "string", description: "按模型 ID 筛选调用明细列表（overview 视图）" },
  clientSource: { type: "string", enum: ["all", "app", "ide", "cli", "unknown"], description: "按客户端来源筛选：all、app、ide、cli" },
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
    name: "get_quota_brief",
    title: "获取极简额度决策摘要",
    description: "返回 <100 Token 的 Agent 决策摘要：5h/7d 剩余额度与重置倒计时、拼车配额占比、当前上下文水位与缓存过期风险、以及单一确定性建议动作（ok/compact_soon/throttle_model/switch_pool/calibrate）。",
    inputSchema: {
      type: "object",
      properties: {
        format: { type: "string", enum: ["json", "text"], description: "返回格式：json（默认，约 75 tokens）或 text（单行纯文本，约 35 tokens）" },
        refresh: { type: "boolean", description: "设为 true 强制刷新本地缓存" },
      },
    },
    _meta: { ui: { visibility: ["model", "app"] } },
  },
  {
    name: "calibrate_quota",
    title: "校准本地额度",
    description: "切换实际用量模式（usage）、配置套餐档位（ultra/ultra5x/pro）或保存额度校准锚点（calibrated）到 quota_config.json。",
    inputSchema: {
      type: "object",
      properties: {
        rawText: { type: "string", description: "直接粘贴 View Usage 原始多行文本进行一次性解析与全池校准" },
        switchAccount: { type: "boolean", description: "设为 true 切换账号并将所有额度池锚点重置为 100%" },
        planTier: { type: "string", enum: ["ultra", "ultra5x", "pro"], description: "套餐档位：ultra (20x)、ultra5x (5x) 或 pro" },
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
        carpool: {
          type: "object",
          description: "拼车周占比模式配置（enabled/seats/warnThresholdPct/resetCycle/calibrateLocalShare/unlockBudgetPoolId）",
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
  {
    name: "parse_quota_text",
    title: "解析 View Usage 文本",
    description: "只读解析 Antigravity View Usage 粘贴文本并返回结构化额度预览。",
    inputSchema: {
      type: "object",
      properties: { rawText: { type: "string" } },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "get_brain_stats",
    title: "读取 Brain 存储诊断",
    description: "只读扫描 ~/.gemini/antigravity/brain 目录占用分布与会话体积排行。",
    inputSchema: {
      type: "object",
      properties: { refresh: { type: "boolean" } },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "reveal_brain_path",
    title: "在 Finder 中定位 Brain 目录",
    description: "校验路径严格位于 brain 目录内后，在 Finder 中选中显示该路径（只读，绝不删除）。",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "get_doctor",
    title: "读取 GemiPulse 自检诊断",
    description: "返回版本、定价表版本、SQLite 只读回退状态、额度锚点新鲜度与缓存状态。",
    inputSchema: { type: "object", properties: {} },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "export_report",
    title: "导出用量报告",
    description: "生成 Markdown、CSV 或 5-Sheet Excel (.xlsx) 用量报告并返回 Base64 / 文本内容。",
    inputSchema: {
      type: "object",
      properties: {
        format: { type: "string", enum: ["md", "csv", "xlsx"] },
        range: { type: "string" },
        startDate: { type: "string" },
        endDate: { type: "string" },
        from: { type: "string" },
        to: { type: "string" },
        pool: { type: "string" },
        clientSource: { type: "string" },
      },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "backup_settings",
    title: "导出配置备份",
    description: "导出当前 quota_config.json 与 pet_settings.json 备份 JSON。",
    inputSchema: { type: "object", properties: {} },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "import_settings",
    title: "恢复配置备份",
    description: "校验并恢复 quotaConfig 与 petSettings 配置。",
    inputSchema: { type: "object", additionalProperties: true },
    _meta: { ui: { visibility: ["app"] } },
  },
];

function getCoreSignature(coreDir, workerScriptPath) {
  const parts = [];
  const appendFileSig = (filePath) => {
    try {
      const st = fs.statSync(filePath);
      parts.push(`${path.basename(filePath)}:${st.ino}:${st.mtimeMs}:${st.size}`);
    } catch {
      parts.push(`${path.basename(filePath)}:missing`);
    }
  };
  appendFileSig(workerScriptPath);
  try {
    const entries = fs.readdirSync(coreDir)
      .filter((name) => name.endsWith(".mjs"))
      .sort();
    for (const name of entries) {
      appendFileSig(path.join(coreDir, name));
    }
  } catch {
    parts.push("core:missing");
  }
  return parts.join("|");
}

let activeWorker = null;
let activeWorkerSig = "";
let nextWorkerReqId = 1;
const pendingWorkerCalls = new Map();
let isClosing = false;

function rejectPendingWorkerCalls(reason) {
  for (const [id, entry] of pendingWorkerCalls.entries()) {
    pendingWorkerCalls.delete(id);
    entry.reject(reason);
  }
}

function disposeWorker(reason = new Error("MCP worker restarted")) {
  const old = activeWorker;
  activeWorker = null;
  activeWorkerSig = "";
  rejectPendingWorkerCalls(reason);
  if (old) {
    old.removeAllListeners();
    old.terminate().catch(() => {});
  }
}

function ensureWorker() {
  const sig = getCoreSignature(CORE_DIR, WORKER_SCRIPT);
  if (activeWorker && activeWorkerSig === sig) {
    return activeWorker;
  }
  if (activeWorker) {
    disposeWorker(new Error("MCP worker reloaded after core update"));
  }
  const worker = new Worker(WORKER_SCRIPT, {
    workerData: {
      coreDir: CORE_DIR,
      petsDir: PETS_DIR,
      configDir,
      antigravityDir,
    },
  });
  worker.unref();
  worker.on("message", (msg) => {
    const entry = pendingWorkerCalls.get(msg?.id);
    if (!entry) return;
    pendingWorkerCalls.delete(msg.id);
    if (pendingWorkerCalls.size === 0) worker.unref();
    if (msg.error) {
      const err = new Error(msg.error.message || "Worker execution error");
      if (msg.error.code !== undefined) err.code = msg.error.code;
      entry.reject(err);
    } else {
      entry.resolve(msg.result);
    }
  });
  worker.on("error", (err) => {
    if (activeWorker === worker) {
      disposeWorker(err);
    }
  });
  worker.on("exit", (code) => {
    if (activeWorker === worker) {
      activeWorker = null;
      activeWorkerSig = "";
      rejectPendingWorkerCalls(new Error(`MCP worker exited with code ${code}`));
    }
  });
  activeWorker = worker;
  activeWorkerSig = sig;
  return worker;
}

function callWorkerTool(name, args = {}) {
  return new Promise((resolve, reject) => {
    if (isClosing) {
      reject(new Error("MCP server is closing"));
      return;
    }
    const worker = ensureWorker();
    const id = nextWorkerReqId++;
    pendingWorkerCalls.set(id, { resolve, reject });
    worker.ref();
    worker.postMessage({ id, name, args });
  });
}

function handleToolCall(name, args = {}) {
  return callWorkerTool(name, args);
}

function handleRequest(req) {
  const { method, params = {} } = req;
  if (method === "initialize") {
    return {
      protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-03-26",
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: "gemipulse", version: "3.6.0" },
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
      const code = Number.isInteger(err?.code) ? err.code : -32603;
      send({ jsonrpc: "2.0", id: req.id, error: { code, message: err?.message || "Internal error" } });
    }
  });
});

rl.on("close", () => {
  isClosing = true;
  queue
    .catch((err) => process.stderr.write(`[gemipulse] fatal: ${err}\n`))
    .finally(() => {
      disposeWorker(new Error("MCP stdin closed"));
    });
});
