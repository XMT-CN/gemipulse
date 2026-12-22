import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import {
  DEFAULT_CONFIG_DIR,
  LEGACY_CONFIG_DIR,
  ensureMigratedConfigDir,
} from "../core/config-dir.mjs";
import {
  buildQuotaBrief,
  formatQuotaBriefText,
} from "../core/brief.mjs";
import {
  scanBrainStorage,
  validateBrainRevealPath,
} from "../core/brain-stats.mjs";
import {
  clearConvDbCache,
  exportConvDbCacheEntries,
  getConvDbHealth,
  getLocalYmd,
  loadAllConvDbCalls,
  loadAllConvDbMetrics,
  readConversationDbCalls,
  readConversationDbMetrics,
} from "../core/conv-db.mjs";
import {
  buildMarkdownReport,
  buildSafeCsv,
  buildSafeXlsxBuffer,
  sanitizeFormulaCell,
} from "../core/export-xlsx.mjs";
import {
  TELEMETRY_HISTORY_FILENAME,
  clearHistoryStoreMemoryCache,
  computeConversationSourceSig,
  seedHistoryFromParseCache,
  upsertTelemetryHistoryBatch,
} from "../core/history-store.mjs";
import {
  computeLoessCurve,
  computeMultiModelLoess,
} from "../core/loess.mjs";
import {
  getPoolById,
  inferModelIdFromDisplayName,
  listPools,
  resolveModelInfo,
} from "../core/model-catalog.mjs";
import { computeAchievements } from "../core/achievements.mjs";
import {
  estimateTextTokens,
  ingestDroppedItems,
  isBlockedDropPath,
  scanAndRedactSecrets,
} from "../core/dropzone.mjs";
import {
  getFileManagerLabel,
  getPlatformCapabilities,
  isPathInsideDir,
  isSameResolvedPath,
  normalizePathKey,
  resolveAntigravityAppStoragePaths,
  resolveOverlayBinaryPath,
  revealPathInFileManager,
  writeFileAtomicSync,
} from "../core/platform.mjs";
import {
  getCachedWeatherState,
  mapWeatherCodeToCondition,
  resetWeatherCacheForTests,
} from "../core/weather.mjs";
import {
  DEFAULT_PET_SETTINGS,
  ROAM_SCOPES,
  deleteUserPetPack,
  getPetAsset,
  listPets,
  loadPetSettings,
  parseEsheepXml,
  savePetSettings,
  uploadPetPack,
} from "../core/pet-store.mjs";
import {
  DEFAULT_PRICING_TABLE,
  LONG_CONTEXT_THRESHOLD_TOKENS,
  PRICING_DISCLAIMER,
  PRICING_VERSION,
  computeMonthlyPlanRoi,
  estimateCallCost,
  estimateTurnCostUsd,
  loadDisplayPricingTable,
  loadPricingTable,
  parseModelsDevCatalog,
  syncDynamicPricingCatalog,
  writeDynamicPricingCache,
} from "../core/pricing.mjs";
import {
  CALIBRATION_HISTORY_FILENAME,
  DEFAULT_POOL_USD_BUDGETS,
  DRIFT_SYNC_FIVE_HOUR_DROP_PCT,
  DRIFT_SYNC_MAX_AGE_MS,
  DRIFT_SYNC_MAX_COST_USD,
  DRIFT_SYNC_WEEKLY_DROP_PCT,
  EWLS_MAX_IMPLIED_MULT,
  EWLS_MIN_CUM_DELTA_PCT,
  EWLS_MIN_IMPLIED_MULT,
  GEMINI_EFFORT_QUOTA_MULTIPLIERS,
  GEMINI_FAMILY_QUOTA_MULTIPLIERS,
  LEGACY_DEFAULT_USD_BUDGETS,
  PLAN_TIER_USD_PRESETS,
  QUOTA_CACHE_READ_WEIGHT,
  QUOTA_COST_BASIS,
  appendCalibrationHistory,
  applyDisplayHysteresis,
  calibrateQuota,
  computeDriftSyncMeta,
  computeEwlsBudgetUsd,
  computeQuotaPools,
  computeRunwayRegression,
  computeWindowPace,
  detectActiveAntigravityAccount,
  evaluatePoolAlert,
  evaluateQuotaDropAnomaly,
  evaluateWeeklyResetDebounce,
  fitCarpoolTeammateBurnModel,
  formatCarpoolReportText,
  formatResetIn,
  getGeminiQuotaFamilyMultiplier,
  getTurnQuotaCostUsd,
  loadCalibrationHistory,
  loadQuotaConfig,
  parseOfficialUsageText,
  parseResetDurationInput,
  readMgyCalibrationFile,
  refineWeeklyResetMsFromHistory,
  rollForwardFiveHourWindow,
  tryApplyMgyPassiveCalibration,
  tryApplyPassiveClaude5hAnchor,
  tryApplyPassiveGemini5hAnchor,
} from "../core/quota.mjs";
import { startServer, stateSignature } from "../core/server.mjs";
import {
  DECODE_TPS_FALLBACK_GATE,
  DECODE_TPS_PRIMARY_GATE,
  buildCacheMissDiagnostics,
  buildDoctorInfo,
  buildExportReportPayload,
  buildUsageChartSeries,
  resolveTightestQuotaPool,
  classifyHeatmapLevel,
  clearTelemetryCache,
  computeAnalytics,
  computeCleanAggregateDecodeTps,
  computeHeatmapScale,
  computePetState,
  computeValidDecodeTps,
  extractEffortTier,
  flushTelemetryParseCache,
  formatDisplayTime,
  formatLocalDate,
  importSettingsBackup,
  loadTelemetrySnapshot,
  normalizeClientSource,
  refreshTelemetryCache,
  resetAlertState,
  resolveDateRange,
} from "../core/telemetry.mjs";
import { buildDashboardHtml } from "../plugin/mcp/app-bundle-builder.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");

function createTempFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-pet-test-"));
  const antigravityDir = path.join(root, "antigravity");
  const brainDir = path.join(antigravityDir, "brain");
  const configDir = path.join(root, "config");
  const uiDir = path.join(root, "ui");
  fs.mkdirSync(brainDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(uiDir, { recursive: true });
  return {
    root,
    antigravityDir,
    dbPath: path.join(antigravityDir, "conversation_summaries.db"),
    brainDir,
    configDir,
    uiDir,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function writeTranscript(brainDir, convId, records) {
  const dir = path.join(brainDir, convId, ".system_generated", "logs");
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, "transcript.jsonl");
  const content = records.map((r) => JSON.stringify(r)).join("\n") + "\n";
  fs.writeFileSync(filePath, content, "utf8");
  return filePath;
}

function createSummariesDb(dbPath, summaries = [], parents = []) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT "",
      step_count INTEGER NOT NULL DEFAULT 0,
      last_modified_time DATETIME NOT NULL,
      status TEXT NOT NULL DEFAULT "",
      source TEXT NOT NULL DEFAULT "",
      agent_name TEXT NOT NULL DEFAULT "",
      parent_conversation_id TEXT NOT NULL DEFAULT "",
      nesting_depth INTEGER NOT NULL DEFAULT 0,
      not_fully_idle NUMERIC NOT NULL DEFAULT 0,
      killed NUMERIC NOT NULL DEFAULT 0,
      last_user_input_time DATETIME NOT NULL
    );
    CREATE TABLE conversation_parents (
      conversation_id TEXT PRIMARY KEY,
      parent_id TEXT NOT NULL
    ) WITHOUT ROWID;
  `);

  const insertSummary = db.prepare(`
    INSERT INTO conversation_summaries (
      conversation_id, title, step_count, last_modified_time, status,
      source, agent_name, parent_conversation_id, nesting_depth,
      not_fully_idle, killed, last_user_input_time
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const s of summaries) {
    insertSummary.run(
      s.conversation_id,
      s.title ?? "",
      s.step_count ?? 0,
      s.last_modified_time ?? "2026-11-24 12:00:00+00:00",
      s.status ?? "CASCADE_RUN_STATUS_IDLE",
      s.source ?? "",
      s.agent_name ?? "",
      s.parent_conversation_id ?? "",
      s.nesting_depth ?? 0,
      s.not_fully_idle ?? 0,
      s.killed ?? 0,
      s.last_user_input_time ?? "2026-11-24 12:00:00+00:00"
    );
  }

  const insertParent = db.prepare(
    "INSERT INTO conversation_parents (conversation_id, parent_id) VALUES (?, ?)"
  );
  for (const p of parents) {
    insertParent.run(p.conversation_id, p.parent_id);
  }

  db.close();
}

test("model catalog maps Gemini, Orchestrator, Claude, GPT, and legacy models accurately", () => {
  const pools = listPools();
  assert.equal(pools.length, 2);
  assert.equal(pools[0].id, "gemini");
  assert.equal(pools[1].id, "claudeGpt");
  assert.equal(getPoolById("gemini")?.name, "Gemini Models");
  assert.equal(getPoolById("claudeGpt")?.name, "Claude and GPT models");

  assert.deepEqual(resolveModelInfo("gemini-4-neon-xhigh"), {
    id: "gemini-4-neon-xhigh",
    displayName: "Gemini 4 Neon (XHigh)",
    poolId: "gemini",
    poolName: "Gemini Models",
    poolPillLabel: "Gemini",
    contextWindow: 1_000_000,
  });

  assert.equal(
    resolveModelInfo("gemini-4-hydrogen-tiered-high").displayName,
    "Gemini 4 Hydrogen (Tiered High)"
  );
  assert.equal(resolveModelInfo("gemini-4-carbon-high").displayName, "Gemini 4 Carbon (High)");
  assert.equal(resolveModelInfo("gemini-4-argon-medium").displayName, "Gemini 4 Argon (Medium)");
  assert.equal(resolveModelInfo("gemini-pro-orchestrator").displayName, "Orchestrator (Carbon)");
  assert.equal(resolveModelInfo("gemini-pro-orchestrator-argon").displayName, "Orchestrator (Argon)");
  assert.equal(resolveModelInfo("gemini-pro-orchestrator-neon").displayName, "Orchestrator (Neon)");
  assert.equal(resolveModelInfo("gemini-4-hydrogen").displayName, "Gemini 4 Hydrogen");
  assert.equal(resolveModelInfo("gemini-4-hydrogen").poolId, "gemini");
  assert.equal(resolveModelInfo("gemini-4-neon").displayName, "Gemini 4 Neon");
  assert.equal(resolveModelInfo("gemini-4-carbon").displayName, "Gemini 4 Carbon");
  assert.equal(resolveModelInfo("gemini-4-argon").displayName, "Gemini 4 Argon");
  assert.equal(resolveModelInfo("gemini-4-argon").contextWindow, 1_000_000);
  assert.equal(resolveModelInfo("gemini-3.8-flash-high").displayName, "Gemini 3.8 Flash (High)");
  assert.equal(resolveModelInfo("gemini-flash-worker-agy").poolId, "gemini");

  assert.equal(resolveModelInfo("claude-opus-5-5-high").poolId, "claudeGpt");
  assert.equal(resolveModelInfo("claude-opus-5-5-high").displayName, "Claude Opus 5.5 (High)");
  assert.equal(resolveModelInfo("claude-sonnet-5-5-medium").displayName, "Claude Sonnet 5.5 (Medium)");
  assert.equal(resolveModelInfo("gpt-oss-120b").displayName, "GPT-OSS 120B");
  assert.equal(resolveModelInfo("gpt-oss-120b-high").poolId, "claudeGpt");
  assert.equal(resolveModelInfo("").poolId, "other");
});

test("telemetry calculates exact formulas, Asia/Shanghai boundaries, subagent rollup, and cache reuse", () => {
  clearTelemetryCache();
  const fx = createTempFixture();
  try {
    const tz = "Asia/Shanghai";
    // 2026-11-24T12:00:00+08:00
    const nowMs = Date.parse("2026-11-24T04:00:00Z");

    const rootId = "11111111-1111-4111-8111-111111111111";
    const sub1Id = "22222222-2222-4222-8222-222222222222";
    const sub2Id = "33333333-3333-4333-8333-333333333333";
    const orphanSubId = "44444444-4444-4444-8444-444444444444";

    createSummariesDb(
      fx.dbPath,
      [
        {
          conversation_id: rootId,
          title: "Origami Platformer Game Plan",
          status: "CASCADE_RUN_STATUS_IDLE",
          nesting_depth: 0,
          last_modified_time: "2026-11-24 03:52:35+00:00",
        },
        {
          conversation_id: sub1Id,
          title: "",
          status: "CASCADE_RUN_STATUS_RUNNING",
          agent_name: "research",
          parent_conversation_id: rootId,
          nesting_depth: 1,
          last_modified_time: "2026-11-24 03:59:30+00:00",
        },
        {
          conversation_id: sub2Id,
          title: "",
          status: "CASCADE_RUN_STATUS_IDLE",
          agent_name: "qa",
          parent_conversation_id: "",
          nesting_depth: 0,
          last_modified_time: "2026-11-24 03:54:00+00:00",
        },
        {
          conversation_id: orphanSubId,
          title: "Standalone Subagent",
          status: "CASCADE_RUN_STATUS_IDLE",
          nesting_depth: 0,
          last_modified_time: "2026-11-24 03:50:00+00:00",
        },
      ],
      [{ conversation_id: sub2Id, parent_id: sub1Id }]
    );

    // Root conversation: 1 call yesterday (23:59:59+08:00), 1 call right at midnight (00:00:00+08:00), 1 call at 11:52:35+08:00
    writeTranscript(fx.brainDir, rootId, [
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: "2026-11-23T15:59:50Z",
        content: "<USER_REQUEST>Plan game</USER_REQUEST>",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-23T15:59:59Z", // 2026-11-23 23:59:59+08:00 (yesterday!)
        model: "gemini-4-neon-xhigh",
        input_tokens: 1000,
        cache_read_tokens: 0,
        output_tokens: 100,
        tool_calls: [{ name: "read_file", args: {} }],
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-23T16:00:00Z", // 2026-11-24 00:00:00+08:00 (today!)
        model: "gemini-4-neon-xhigh",
        input_tokens: 2000,
        cache_read_tokens: 8000,
        output_tokens: 500,
        tool_calls: [{ name: "read_file", args: {} }, { name: "edit_file", args: {} }],
      },
      {
        step_index: 3,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-24T03:52:35Z", // 2026-11-24 11:52:35+08:00
        model: "gemini-4-neon-xhigh",
        input_tokens: 1000,
        cache_read_tokens: 9000,
        output_tokens: 200,
        content: "Done planning",
        tool_calls: [],
      },
    ]);

    // sub1 (running, last step has tool_calls)
    writeTranscript(fx.brainDir, sub1Id, [
      {
        step_index: 0,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        created_at: "2026-11-24T03:59:20Z",
        content: "Subagent brief",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-24T03:59:30Z",
        model: "gemini-4-neon-xhigh",
        input_tokens: 500,
        cache_read_tokens: 1500,
        output_tokens: 120,
        tool_calls: [{ name: "read_file", args: {} }],
      },
    ]);

    // sub2 (linked via conversation_parents -> sub1 -> root1, plus system message first step)
    writeTranscript(fx.brainDir, sub2Id, [
      {
        step_index: 0,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        created_at: "2026-11-24T03:53:00Z",
        content: "Nested subagent",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-24T03:54:00Z",
        model: "claude-opus-5-5-high",
        input_tokens: 400,
        cache_read_tokens: 600,
        output_tokens: 50,
        tool_calls: [{ name: "run_command", args: {} }],
      },
    ]);

    // orphanSubId (no parent in DB, nesting_depth 0, but starts with SYSTEM_MESSAGE -> still subagent)
    writeTranscript(fx.brainDir, orphanSubId, [
      {
        step_index: 0,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        created_at: "2026-11-24T03:49:00Z",
        content: "Standalone system-triggered agent",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-24T03:50:00Z",
        model: "gemini-4-neon-xhigh",
        input_tokens: 300,
        cache_read_tokens: 700,
        output_tokens: 40,
        tool_calls: [],
      },
    ]);

    // Timezone boundary assertions
    assert.equal(formatLocalDate(Date.parse("2026-11-23T15:59:59Z"), tz), "2026-11-23");
    assert.equal(formatLocalDate(Date.parse("2026-11-23T16:00:00Z"), tz), "2026-11-24");
    assert.equal(formatDisplayTime(Date.parse("2026-11-24T03:52:35Z"), tz), "11-24 11:52:35");

    const snapshot = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      timeZone: tz,
      nowMs,
    });

    // Overview today: excludes yesterday's 15:59:59Z turn!
    const overviewToday = computeAnalytics(
      { view: "overview", range: "today" },
      { snapshot, timeZone: tz, nowMs, pools: [] }
    );

    assert.deepEqual(overviewToday.dateRange, { start: "2026-11-24", end: "2026-11-24" });
    // Today turns: root(2 main) + sub1(1 sub) + sub2(1 sub) + orphan(1 sub) = 5 turns across 2 root sessions!
    assert.equal(overviewToday.kpi.totalTurns, 5);
    assert.equal(overviewToday.kpi.mainTurns, 2);
    assert.equal(overviewToday.kpi.subagentTurns, 3);
    assert.equal(overviewToday.kpi.sessionCount, 2);
    assert.equal(overviewToday.kpi.toolCallCount, 4);

    // Exact sums for today:
    // input = 2000 + 1000 + 500 + 400 + 300 = 4200
    // cache = 8000 + 9000 + 1500 + 600 + 700 = 19800
    // output = 500 + 200 + 120 + 50 + 40 = 910
    // total = 24910
    assert.equal(overviewToday.kpi.inputTokens, 4200);
    assert.equal(overviewToday.kpi.cacheReadTokens, 19800);
    assert.equal(overviewToday.kpi.outputTokens, 910);
    assert.equal(overviewToday.kpi.totalTokens, 24910);
    assert.equal(overviewToday.kpi.avgPerTurn, 24910 / 5);
    assert.equal(overviewToday.kpi.cacheHitRate, 19800 / (4200 + 19800));

    // Model view for gemini-4-neon-xhigh today with tool filter read_file
    const modelFiltered = computeAnalytics(
      {
        view: "model",
        model: "gemini-4-neon-xhigh",
        range: "today",
        tool: "read_file",
        page: 1,
        pageSize: 10,
      },
      { snapshot, timeZone: tz, nowMs, pools: [] }
    );
    assert.equal(modelFiltered.activeToolFilter, "read_file");
    assert.equal(modelFiltered.calls.total, 2);
    assert.equal(modelFiltered.calls.items[0].conversationTitle, "Origami Platformer Game Plan");
    assert.equal(modelFiltered.calls.items[0].isSubagent, true);
    assert.equal(modelFiltered.calls.items[0].rootConversationId, rootId);
    // Unfiltered KPI for gemini-4-neon-xhigh today still sees all 4 turns
    assert.equal(modelFiltered.kpi.totalTurns, 4);
    assert.equal(modelFiltered.topTools[0].name, "read_file");
    assert.equal(modelFiltered.topTools[0].count, 2);

    // Custom swapped range covers yesterday too
    const customRange = resolveDateRange("custom", {
      from: "2026-11-24",
      to: "2026-11-23",
      timeZone: tz,
      nowMs,
    });
    assert.deepEqual(customRange, { range: "custom", start: "2026-11-23", end: "2026-11-24" });
    const overviewCustom = computeAnalytics(
      { view: "overview", range: "custom", from: "2026-11-23", to: "2026-11-24" },
      { snapshot, timeZone: tz, nowMs, pools: [] }
    );
    assert.equal(overviewCustom.kpi.totalTurns, 6);

    // Pet state detects running subagent calling read_file and rolls up root title
    const petState = computePetState(snapshot, [], { nowMs });
    assert.equal(petState.pet.mood, "tool");
    assert.equal(petState.pet.activeTool, "read_file");
    assert.equal(petState.pet.conversationTitle, "Origami Platformer Game Plan");
    assert.equal(petState.pet.activeModel, "gemini-4-neon-xhigh");
    assert.ok(petState.pet.tokPerSec > 0);
    assert.equal(petState.pill.sourceMode, "usage");
    assert.equal(petState.pill.fiveHourRemainingPct, null);
    assert.equal(petState.pill.weeklyRemainingPct, null);

    // Pet state pill exposes honest usage metrics in usage mode
    const poolsUsage = computeQuotaPools(snapshot.allTurns, { configDir: fx.configDir, nowMs });
    const petWithPools = computePetState(snapshot, poolsUsage, { nowMs });
    assert.equal(petWithPools.pill.sourceMode, "usage");
    assert.equal(petWithPools.pill.fiveHourRemainingPct, null);
    assert.equal(petWithPools.pill.weeklyRemainingPct, null);
    assert.ok(petWithPools.pill.fiveHourUsedTokens > 0);
    assert.ok(petWithPools.pill.fiveHourCostUsd > 0);
    assert.ok(petWithPools.pill.weeklyUsedTokens > 0);
    assert.ok(petWithPools.pill.weeklyCostUsd > 0);
  } finally {
    fx.cleanup();
    clearTelemetryCache();
  }
});

test("quota engine handles honest usage default, legacy budget upgrade, USD-weighted calibrated deduction, stale flag, and snapshot", () => {
  const fx = createTempFixture();
  try {
    const nowMs = Date.parse("2026-11-24T15:00:00.000Z");
    const turns = [
      {
        model: "gemini-4-neon-xhigh",
        createdAtMs: nowMs - 18 * 60_000, // 18m ago -> inside 5h & 7d
        inputTokens: 1_000_000,
        cacheReadTokens: 0,
        outputTokens: 100_000,
        totalTokens: 1_100_000, // cost: 1*2.5 + 0.1*15 = $4.00
      },
      {
        model: "claude-opus-5-5-high",
        createdAtMs: nowMs - 6 * 3600_000, // 6h ago -> outside 5h, inside 7d
        inputTokens: 500_000,
        cacheReadTokens: 0,
        outputTokens: 100_000,
        totalTokens: 600_000, // cost: 0.5*5 + 0.1*25 = $5.00
      },
    ];

    assert.equal(formatResetIn(4 * 3600_000 + 42 * 60_000), "4h 42m");
    assert.equal(formatResetIn(6 * 86400_000 + 18 * 3600_000), "6d 18h");

    // 1. Default honest usage mode (no fabricated percentages)
    const usagePools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs });
    const gUsage = usagePools.find((p) => p.id === "gemini");
    const cUsage = usagePools.find((p) => p.id === "claudeGpt");
    assert.equal(gUsage.sourceMode, "usage");
    assert.equal(gUsage.fiveHour.remainingPct, null);
    assert.equal(gUsage.fiveHour.usedPct, null);
    assert.equal(gUsage.fiveHour.resetAt, null);
    assert.equal(gUsage.fiveHour.resetInText, null);
    assert.equal(gUsage.fiveHour.windowLabel, "5h");
    assert.equal(gUsage.fiveHour.usedTokens, 1_100_000);
    assert.ok(Math.abs(gUsage.fiveHour.usedCostUsd - 4.0) < 1e-9);
    assert.equal(gUsage.fiveHour.turns, 1);

    assert.equal(cUsage.sourceMode, "usage");
    assert.equal(cUsage.fiveHour.remainingPct, null);
    assert.equal(cUsage.fiveHour.usedTokens, 0);
    assert.equal(cUsage.fiveHour.usedCostUsd, 0);
    assert.equal(cUsage.fiveHour.turns, 0);
    assert.equal(cUsage.weekly.windowLabel, "7d");
    assert.equal(cUsage.weekly.usedTokens, 600_000);
    assert.ok(Math.abs(cUsage.weekly.usedCostUsd - 5.0) < 1e-9);
    assert.equal(cUsage.weekly.turns, 1);

    // 2. Legacy untouched mode: "budget" config auto-upgrades to mode: "usage"
    fs.writeFileSync(
      path.join(fx.configDir, "quota_config.json"),
      JSON.stringify({
        version: 1,
        pools: {
          gemini: {
            mode: "budget",
            fiveHour: { budgetTokens: 250_000_000, anchorAt: null, remainingPct: null, resetAt: null },
            weekly: { budgetTokens: 2_000_000_000, anchorAt: null, remainingPct: null, resetAt: null },
          },
        },
      }),
      "utf8"
    );
    const upgradedCfg = loadQuotaConfig(fx.configDir);
    assert.equal(upgradedCfg.pools.gemini.mode, "usage");
    const upgradedPools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs });
    assert.equal(upgradedPools[0].sourceMode, "usage");
    assert.equal(upgradedPools[0].fiveHour.remainingPct, null);

    // 3. USD-weighted calibrated deduction + stale (>12h) + auto-reset + switch back to usage
    assert.equal(DEFAULT_POOL_USD_BUDGETS.gemini.fiveHourBudgetUsd, 455);
    assert.equal(DEFAULT_POOL_USD_BUDGETS.gemini.weeklyBudgetUsd, 1110);

    calibrateQuota(
      {
        poolId: "gemini",
        mode: "calibrated",
        fiveHourBudgetUsd: 50,
        weeklyBudgetUsd: 200,
        fiveHour: { remainingPct: 80, resetInMinutes: 120 },
        weekly: { remainingPct: 60, resetInDays: 3 },
      },
      { configDir: fx.configDir, nowMs }
    );
    const savedUsdCfg = loadQuotaConfig(fx.configDir);
    assert.equal(savedUsdCfg.pools.gemini.mode, "calibrated");
    assert.equal(savedUsdCfg.pools.gemini.fiveHour.budgetUsd, 50);
    assert.equal(savedUsdCfg.pools.gemini.weekly.budgetUsd, 200);

    // Burn $5.00 raw on flat neon ($2.50/M) AFTER anchorAt -> quota_v3 applies 1.40x neon family mult = $7.00 quota cost:
    // 14% of $50 5h budget (80 -> 66%), 3.5% of $200 weekly budget (60 -> 56.5%), while raw usedCostUsd remains $9.00
    const afterUsdAnchorTurns = [
      ...turns,
      {
        model: "gemini-4-neon-xhigh",
        createdAtMs: nowMs + 10 * 60_000,
        inputTokens: 2_000_000,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 2_000_000, // raw cost: 2 * $2.50 = $5.00, quota_v3 cost: $7.00
      },
    ];
    const calUsdPools = computeQuotaPools(afterUsdAnchorTurns, {
      configDir: fx.configDir,
      nowMs: nowMs + 15 * 60_000,
    });
    const gCalUsd = calUsdPools.find((p) => p.id === "gemini");
    assert.equal(gCalUsd.sourceMode, "calibrated");
    assert.equal(gCalUsd.fiveHour.remainingPct, 66); // 80 - (7.0 / 50 * 100)
    assert.equal(gCalUsd.fiveHour.usedPct, 34);
    assert.equal(gCalUsd.fiveHour.budgetUsd, 50);
    assert.equal(gCalUsd.fiveHour.calibratedAt, new Date(nowMs).toISOString());
    assert.equal(gCalUsd.fiveHour.stale, false);
    assert.equal(gCalUsd.fiveHour.usedTokens, 3_100_000);
    assert.ok(Math.abs(gCalUsd.fiveHour.usedCostUsd - 9.0) < 1e-9);
    assert.equal(gCalUsd.fiveHour.turns, 2);
    assert.equal(gCalUsd.fiveHour.resetInText, "1h 45m");
    assert.equal(gCalUsd.weekly.remainingPct, 56.5); // 60 - (7.0 / 200 * 100) = 56.5
    assert.equal(gCalUsd.weekly.stale, false);

    // Advance past 12h (weekly still not reset since 3d reset): stale === true; 5h auto-resets!
    const after13hPools = computeQuotaPools(afterUsdAnchorTurns, {
      configDir: fx.configDir,
      nowMs: nowMs + 13 * 3600_000,
    });
    const gAfter13h = after13hPools.find((p) => p.id === "gemini");
    assert.equal(gAfter13h.weekly.stale, true);
    assert.equal(gAfter13h.fiveHour.stale, false); // auto-rolled-over 5h cycle is only 1h old
    assert.equal(gAfter13h.fiveHour.remainingPct, 100); // auto-reset passed 2h boundary

    // Switch back to usage clears anchorAt / remainingPct / resetAt
    calibrateQuota({ poolId: "gemini", mode: "usage" }, { configDir: fx.configDir, nowMs });
    const clearedCfg = loadQuotaConfig(fx.configDir);
    assert.equal(clearedCfg.pools.gemini.mode, "usage");
    assert.equal(clearedCfg.pools.gemini.fiveHour.anchorAt, null);
    assert.equal(clearedCfg.pools.gemini.fiveHour.remainingPct, null);
    assert.equal(clearedCfg.pools.gemini.fiveHour.resetAt, null);

    // 4. Backward-compatible token-budget-only calibration
    calibrateQuota(
      {
        poolId: "gemini",
        mode: "calibrated",
        fiveHour: { remainingPct: 80, resetInMinutes: 120, budgetTokens: 100_000_000 },
        weekly: { remainingPct: 60, resetInDays: 3, budgetTokens: 1_000_000_000 },
      },
      { configDir: fx.configDir, nowMs }
    );
    const afterAnchorTurns = [
      ...turns,
      {
        model: "gemini-4-neon-xhigh",
        createdAtMs: nowMs + 10 * 60_000,
        totalTokens: 10_000_000,
      },
    ];
    const calPools = computeQuotaPools(afterAnchorTurns, {
      configDir: fx.configDir,
      nowMs: nowMs + 15 * 60_000,
    });
    const gCal = calPools.find((p) => p.id === "gemini");
    assert.equal(gCal.sourceMode, "calibrated");
    assert.equal(gCal.fiveHour.remainingPct, 70); // 80 - (10M / 100M * 100)
    assert.equal(gCal.fiveHour.usedPct, 30);
    assert.equal(gCal.fiveHour.resetInText, "1h 45m");
    assert.equal(gCal.weekly.remainingPct, 59); // 60 - (10M / 1000M * 100)

    // Advance past 5h resetAt (+130m): auto-resets 5h to 100% minus post-reset burn
    const postResetTurns = [
      ...afterAnchorTurns,
      {
        model: "gemini-4-neon-xhigh",
        createdAtMs: nowMs + 125 * 60_000,
        totalTokens: 5_000_000,
      },
    ];
    const resetPools = computeQuotaPools(postResetTurns, {
      configDir: fx.configDir,
      nowMs: nowMs + 130 * 60_000,
    });
    const gReset = resetPools.find((p) => p.id === "gemini");
    assert.equal(gReset.fiveHour.remainingPct, 95); // 100 - 5% (first turn at +125m included in [125m, 425m])
    assert.equal(gReset.fiveHour.resetInText, "4h 55m"); // 425m - 130m = 295m = 4h 55m

    // 5. Snapshot mode overrides when quota_snapshot.json is present & includes exact rolling cost/turns
    fs.writeFileSync(
      path.join(fx.configDir, "quota_snapshot.json"),
      JSON.stringify({
        pools: {
          gemini: {
            fiveHour: {
              remainingPct: 44.5,
              resetAt: new Date(nowMs + 90 * 60_000).toISOString(),
            },
            weekly: {
              remainingPct: 88.0,
              resetAt: new Date(nowMs + 48 * 3600_000).toISOString(),
            },
          },
        },
      }),
      "utf8"
    );
    const snapPools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs });
    const gSnap = snapPools.find((p) => p.id === "gemini");
    assert.equal(gSnap.sourceMode, "snapshot");
    assert.equal(gSnap.fiveHour.remainingPct, 44.5);
    assert.equal(gSnap.fiveHour.usedPct, 55.5);
    assert.equal(gSnap.fiveHour.resetInText, "1h 30m");
    assert.equal(gSnap.fiveHour.usedTokens, 1_100_000);
    assert.ok(Math.abs(gSnap.fiveHour.usedCostUsd - 4.0) < 1e-9);
    assert.equal(gSnap.fiveHour.turns, 1);
    assert.equal(gSnap.fiveHour.windowLabel, "5h");
  } finally {
    fx.cleanup();
  }
});

test("HTTP + SSE server endpoints, static UI, custom-pet, calibrate, refresh, and EADDRINUSE fallback", async () => {
  clearTelemetryCache();
  const fx = createTempFixture();
  const nowMs = Date.parse("2026-11-24T04:00:00Z");

  fs.writeFileSync(path.join(fx.uiDir, "pet.html"), "<html><body>Pet UI</body></html>", "utf8");
  fs.writeFileSync(
    path.join(fx.uiDir, "modal.html"),
    "<html><body>Modal UI</body></html>",
    "utf8"
  );

  const convId = "55555555-5555-4555-8555-555555555555";
  createSummariesDb(fx.dbPath, [
    {
      conversation_id: convId,
      title: "HTTP Endpoint Test",
      status: "CASCADE_RUN_STATUS_IDLE",
      last_modified_time: "2026-11-24 03:50:00+00:00",
    },
  ]);
  writeTranscript(fx.brainDir, convId, [
    {
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      created_at: "2026-11-24T03:49:00Z",
      content: "<USER_REQUEST>Test server</USER_REQUEST>",
    },
    {
      step_index: 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-11-24T03:50:00Z",
      model: "gemini-4-neon-xhigh",
      input_tokens: 1000,
      cache_read_tokens: 4000,
      output_tokens: 250,
      content: "Completed",
      tool_calls: [{ name: "grep_search", args: {} }],
    },
  ]);

  let server1 = null;
  let server2 = null;
  try {
    server1 = await startServer({
      port: 0,
      host: "127.0.0.1",
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      uiDir: fx.uiDir,
      timeZone: "Asia/Shanghai",
      getNowMs: () => nowMs,
      ssePollMs: 50,
      sseHeartbeatMs: 500,
    });

    // Verify EADDRINUSE fallback to ephemeral port
    server2 = await startServer({
      port: server1.port,
      host: "127.0.0.1",
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      uiDir: fx.uiDir,
      getNowMs: () => nowMs,
    });
    assert.notEqual(server2.port, server1.port);

    // Health & Favicon
    const health = await fetch(`${server1.url}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.port, server1.port);
    const faviconRes = await fetch(`${server1.url}/favicon.ico`);
    assert.equal(faviconRes.status, 204);

    // Static UI + traversal guard
    const petHtml = await fetch(`${server1.url}/`).then((r) => r.text());
    assert.match(petHtml, /Pet UI/);
    const traversal = await fetch(`${server1.url}/../package.json`);
    assert.ok(traversal.status === 403 || traversal.status === 404);

    // Custom pet 404 then 200
    const missingPet = await fetch(`${server1.url}/api/custom-pet`);
    assert.equal(missingPet.status, 404);
    fs.writeFileSync(path.join(fx.configDir, "custom-pet.svg"), "<svg></svg>", "utf8");
    const svgPet = await fetch(`${server1.url}/api/custom-pet`);
    assert.equal(svgPet.status, 200);
    assert.match(svgPet.headers.get("content-type") || "", /image\/svg\+xml/);

    // State & Analytics
    const state = await fetch(`${server1.url}/api/state`).then((r) => r.json());
    assert.equal(state.pet.activeModel, "gemini-4-neon-xhigh");
    assert.equal(state.pill.poolLabel, "Gemini");
    assert.equal(state.pools.length, 2);

    const overview = await fetch(
      `${server1.url}/api/analytics?view=overview&range=today`
    ).then((r) => r.json());
    assert.equal(overview.view, "overview");
    assert.equal(overview.kpi.totalTokens, 5250);
    assert.equal(overview.models[0].model, "gemini-4-neon-xhigh");

    const modelRes = await fetch(
      `${server1.url}/api/analytics?view=model&model=gemini-4-neon-xhigh&range=today&tab=calls&page=1&pageSize=10`
    ).then((r) => r.json());
    assert.equal(modelRes.view, "model");
    assert.equal(modelRes.calls.items.length, 1);
    assert.deepEqual(modelRes.calls.items[0].tools, ["grep_search"]);

    // Subscribe to SSE and trigger calibrate + refresh
    const sseEvents = [];
    const sseDone = new Promise((resolve, reject) => {
      const req = http.get(`${server1.url}/api/events`, (res) => {
        res.setEncoding("utf8");
        let buf = "";
        res.on("data", (chunk) => {
          buf += chunk;
          const frames = buf.split("\n\n");
          buf = frames.pop() || "";
          for (const frame of frames) {
            if (frame.includes("event: state")) {
              const dataLine = frame
                .split("\n")
                .find((l) => l.startsWith("data: "));
              if (dataLine) {
                sseEvents.push(JSON.parse(dataLine.slice(6)));
                if (sseEvents.length >= 2) {
                  req.destroy();
                  resolve();
                }
              }
            }
          }
        });
        res.on("error", () => resolve());
      });
      req.on("error", reject);
      setTimeout(() => {
        req.destroy();
        reject(new Error(`Timed out waiting for SSE events (got ${sseEvents.length})`));
      }, 3000);
    });

    // Wait briefly for initial SSE event then calibrate
    await new Promise((r) => setTimeout(r, 80));
    const calState = await fetch(`${server1.url}/api/quota/calibrate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        poolId: "gemini",
        mode: "calibrated",
        fiveHour: { remainingPct: 75.5, resetInMinutes: 180 },
      }),
    }).then((r) => r.json());
    assert.equal(calState.pools[0].sourceMode, "calibrated");
    assert.equal(calState.pools[0].fiveHour.remainingPct, 75.5);

    await sseDone;
    assert.ok(sseEvents.length >= 2);
    assert.equal(sseEvents[sseEvents.length - 1].pools[0].fiveHour.remainingPct, 75.5);

    const refreshRes = await fetch(`${server1.url}/api/refresh`, { method: "POST" }).then((r) =>
      r.json()
    );
    assert.deepEqual(refreshRes, { ok: true });
  } finally {
    if (server2) await server2.close();
    if (server1) await server1.close();
    fx.cleanup();
    clearTelemetryCache();
  }
});

test("cached transcript parsing handles 130 conversations under 150ms", () => {
  clearTelemetryCache();
  const fx = createTempFixture();
  try {
    for (let i = 0; i < 130; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      writeTranscript(fx.brainDir, id, [
        {
          step_index: 0,
          source: "USER_EXPLICIT",
          type: "USER_INPUT",
          created_at: "2026-11-24T01:00:00Z",
          content: `<USER_REQUEST>Task ${i}</USER_REQUEST>`,
        },
        {
          step_index: 1,
          source: "MODEL",
          type: "PLANNER_RESPONSE",
          status: "DONE",
          created_at: "2026-11-24T01:01:00Z",
          model: "gemini-4-neon-xhigh",
          input_tokens: 1200,
          cache_read_tokens: 8800,
          output_tokens: 300,
          tool_calls: [{ name: "read_file", args: {} }],
        },
      ]);
    }

    // Warm cache
    const first = loadTelemetrySnapshot({ antigravityDir: fx.antigravityDir, configDir: fx.configDir });
    assert.equal(first.allTurns.length, 130);

    const t0 = performance.now();
    const second = loadTelemetrySnapshot({ antigravityDir: fx.antigravityDir, configDir: fx.configDir });
    const elapsedMs = performance.now() - t0;

    assert.equal(second.allTurns.length, 130);
    assert.ok(elapsedMs < 150, `Expected warm cache scan < 150ms, got ${elapsedMs.toFixed(1)}ms`);
  } finally {
    fx.cleanup();
    clearTelemetryCache();
  }
});

test("CLI server prints READY http://127.0.0.1:<port> immediately on stdout", async () => {
  const child = spawn(
    process.execPath,
    ["--no-warnings", path.join(PROJECT_ROOT, "core", "server.mjs"), "--port=0", "--host=127.0.0.1"],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  try {
    const readyLine = await new Promise((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        reject(new Error(`CLI timed out. stdout=${stdout} stderr=${stderr}`));
      }, 5000);

      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString("utf8");
        const match = stdout.match(/^READY (http:\/\/127\.0\.0\.1:\d+)\n/m);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Exited early (${code}): stdout=${stdout} stderr=${stderr}`));
      });
    });

    const health = await fetch(`${readyLine}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => {
      child.once("exit", resolve);
      setTimeout(resolve, 1000);
    });
  }
});

test("insights extracts skills and commands, builds 7d/8w charts, and detects session compaction", () => {
  clearTelemetryCache();
  const fx = createTempFixture();
  const tz = "Asia/Shanghai";
  const nowMs = Date.parse("2026-11-24T12:00:00Z");

  try {
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: "sess-0001-aaaa-bbbb-cccc",
        title: "Insights Test Session",
        step_count: 5,
        last_modified_time: "2026-11-24 12:00:00+00:00",
      },
    ]);

    writeTranscript(fx.brainDir, "sess-0001-aaaa-bbbb-cccc", [
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-11-24T08:00:00Z",
        content: "<USER_REQUEST>Inspect dsh-context and run tests</USER_REQUEST>",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-24T08:01:00Z",
        model: "gemini-4-neon-xhigh",
        input_tokens: 30000,
        cache_read_tokens: 10000,
        output_tokens: 500,
        tool_calls: [
          { name: "read_file", args: { Path: "\"/tmp/.gemini/config/skills/agy-pet-monitor/SKILL.md\"" } },
          { name: "run_command", args: { CommandLine: "FOO=1 sudo git status && /opt/homebrew/bin/node --test" } },
        ],
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-24T08:05:00Z",
        model: "gemini-4-neon-xhigh",
        input_tokens: 2000,
        cache_read_tokens: 8000,
        output_tokens: 300,
        tool_calls: [
          { name: "run_command", args: { CommandLine: "env npm run lint | grep -n err" } },
        ],
      },
    ]);

    const snapshot = loadTelemetrySnapshot({ antigravityDir: fx.antigravityDir, timeZone: tz, nowMs });
    const overview = computeAnalytics({ view: "overview", range: "today" }, { snapshot, timeZone: tz, nowMs, pools: [] });

    assert.equal(overview.insights.daily7d.length, 7);
    assert.equal(overview.insights.heatmap8w.length, 56);
    assert.deepEqual(overview.insights.skills.map((s) => [s.name, s.count]), [["agy-pet-monitor", 1]]);
    assert.deepEqual(
      overview.insights.commands.map((c) => c.name),
      ["grep", "npm", "git", "node"]
    );

    const sessionView = computeAnalytics(
      { view: "session", session: "sess-0001-aaaa-bbbb-cccc" },
      { snapshot, timeZone: tz, nowMs, pools: [] }
    );
    assert.equal(sessionView.view, "session");
    assert.equal(sessionView.timeline.length, 2);
    assert.equal(sessionView.timeline[0].compacted, false);
    assert.equal(sessionView.timeline[1].compacted, true);
    assert.equal(sessionView.session.compactedCount, 1);
  } finally {
    fx.cleanup();
    clearTelemetryCache();
  }
});

test("conv-db returns null safely on missing DB and reads real local conversation DB when available", () => {
  clearConvDbCache();
  assert.equal(readConversationDbMetrics("not-a-uuid"), null);
  assert.equal(
    readConversationDbMetrics("00000000-0000-0000-0000-000000000000", {
      antigravityDir: os.tmpdir(),
    }),
    null
  );

  const realDbPath = path.join(
    os.homedir(),
    ".gemini",
    "antigravity",
    "conversations",
    "c0e4828f-9c8f-4dfa-a3f5-7b289b05ae8a.db"
  );
  if (fs.existsSync(realDbPath)) {
    const metrics = readConversationDbMetrics("c0e4828f-9c8f-4dfa-a3f5-7b289b05ae8a");
    assert.ok(metrics && metrics.usedTokens > 0);
    assert.ok(metrics.limitTokens >= 256000);
    assert.ok(metrics.activeTimeSec >= 0);
  }
});

// Minimal protobuf encoder helpers for SQLite-first tests
function pbVarint(n) {
  let v = BigInt(n);
  const out = [];
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
}

function pbFieldVarint(fieldNum, val) {
  return Buffer.concat([pbVarint((fieldNum << 3) | 0), pbVarint(val)]);
}

function pbFieldBytes(fieldNum, buf) {
  const b = typeof buf === "string" ? Buffer.from(buf, "utf8") : buf;
  return Buffer.concat([pbVarint((fieldNum << 3) | 2), pbVarint(b.length), b]);
}

function encodeGenMeta({
  uuid = "shared-uuid-0001",
  model = "gemini-4-hydrogen",
  displayName = "Gemini 4 Hydrogen",
  inputTokens = 0,
  outputTokens = 0,
  cacheReadTokens = 0,
  thinkingTokens = 0,
  textOutputTokens = 0,
  ctxUsed = 0,
  ctxLimit = 1_000_000,
  cpStart = 0,
}) {
  const usage = Buffer.concat([
    pbFieldVarint(2, inputTokens),
    pbFieldVarint(3, outputTokens),
    pbFieldVarint(5, cacheReadTokens),
    pbFieldVarint(9, thinkingTokens),
    pbFieldVarint(10, textOutputTokens),
  ]);
  const ctxInner = Buffer.concat([
    pbFieldVarint(1, ctxUsed),
    pbFieldVarint(4, ctxLimit),
  ]);
  const ctxParent = Buffer.concat([
    pbFieldVarint(1, cpStart),
    pbFieldBytes(10, ctxInner),
  ]);
  const meta = Buffer.concat([
    pbFieldBytes(4, usage),
    pbFieldBytes(9, ctxParent),
    pbFieldBytes(19, model),
    pbFieldBytes(21, displayName),
  ]);
  return Buffer.concat([
    pbFieldBytes(1, meta),
    pbFieldBytes(4, uuid),
  ]);
}

function encodeStep15Timestamp(fieldNum, epochSec) {
  const ts = pbFieldVarint(1, epochSec);
  return pbFieldBytes(fieldNum, ts);
}

test("SQLite-first conv-db & dual-source fusion preserves pre-compaction calls, avoids u[9] double-count and top[4] dedup", () => {
  clearTelemetryCache();
  const fx = createTempFixture();
  try {
    const convDir = path.join(fx.antigravityDir, "conversations");
    fs.mkdirSync(convDir, { recursive: true });
    const convId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const dbPath = path.join(convDir, `${convId}.db`);

    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
    `);

    const insGm = db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)");
    const insStep = db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)");

    // Three calls sharing the SAME top[4] UUID ("shared-uuid-1").
    // Call 0 & 1 were before compaction; Call 2 is after compaction.
    // Note: outputTokens (u[3]) = 500 ALREADY includes thinkingTokens (u[9]) = 400 + textOutputTokens (u[10]) = 100.
    insGm.run(
      0,
      encodeGenMeta({
        uuid: "shared-uuid-1",
        model: "gemini-4-hydrogen",
        inputTokens: 1000,
        outputTokens: 500,
        cacheReadTokens: 2000,
        thinkingTokens: 400,
        textOutputTokens: 100,
        cpStart: 0,
      })
    );
    insGm.run(
      1,
      encodeGenMeta({
        uuid: "shared-uuid-1",
        model: "gemini-4-neon",
        inputTokens: 2000,
        outputTokens: 800,
        cacheReadTokens: 4000,
        thinkingTokens: 600,
        textOutputTokens: 200,
        cpStart: 0,
      })
    );
    insGm.run(
      2,
      encodeGenMeta({
        uuid: "shared-uuid-1",
        model: "gemini-4-hydrogen",
        inputTokens: 1500,
        outputTokens: 600,
        cacheReadTokens: 3000,
        thinkingTokens: 450,
        textOutputTokens: 150,
        cpStart: 3,
      })
    );

    const t0Sec = Math.floor(Date.parse("2026-11-24T01:00:00Z") / 1000);
    const t1Sec = Math.floor(Date.parse("2026-11-24T01:05:00Z") / 1000);
    const t2Sec = Math.floor(Date.parse("2026-11-24T02:00:00Z") / 1000);

    insStep.run(0, 15, encodeStep15Timestamp(1, t0Sec));
    insStep.run(1, 15, encodeStep15Timestamp(8, t1Sec));
    insStep.run(2, 23, Buffer.alloc(0)); // checkpoint compaction
    insStep.run(3, 15, encodeStep15Timestamp(32, t2Sec));
    db.close();

    // Verify direct conv-db parsing
    const parsedDb = readConversationDbCalls(dbPath);
    assert.equal(parsedDb.calls.length, 3, "Must NOT deduplicate by top[4]");
    assert.equal(parsedDb.calls[0].outputTokens, 500, "u[3] must NOT add u[9]");
    assert.equal(parsedDb.calls[0].thinkingTokens, 400);
    assert.equal(parsedDb.calls[0].textOutputTokens, 100);
    assert.equal(parsedDb.calls[0].totalTokens, 1000 + 500 + 2000);
    assert.equal(parsedDb.calls[0].createdAtMs, t0Sec * 1000);
    assert.equal(parsedDb.calls[1].createdAtMs, t1Sec * 1000);
    assert.equal(parsedDb.calls[2].createdAtMs, t2Sec * 1000);
    assert.equal(parsedDb.compactedCount, 1);

    const allCallsMap = loadAllConvDbCalls(fx.antigravityDir);
    assert.equal(allCallsMap.get(convId)?.length, 3);
    const allMetricsMap = loadAllConvDbMetrics(fx.antigravityDir);
    assert.equal(allMetricsMap.get(convId)?.compactedCount, 1);

    // Post-compaction transcript.jsonl only retains the last 1 turn
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: convId,
        title: "Compacted SQLite Session",
        last_modified_time: "2026-11-24 02:00:00+00:00",
      },
    ]);
    writeTranscript(fx.brainDir, convId, [
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: "2026-11-24T01:59:00Z",
        content: "<USER_REQUEST>Continue after compaction</USER_REQUEST>",
      },
      {
        step_index: 3,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-24T02:00:00Z",
        model: "gemini-4-hydrogen",
        input_tokens: 1500,
        cache_read_tokens: 3000,
        output_tokens: 600,
        tool_calls: [
          { name: "read_file", args: { Path: "/tmp/skills/demo-skill/SKILL.md" } },
          { name: "run_command", args: { CommandLine: "git status" } },
        ],
      },
    ]);

    const nowMs = Date.parse("2026-11-24T04:00:00Z");
    const snap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      timeZone: "Asia/Shanghai",
      nowMs,
    });
    assert.equal(snap.allTurns.length, 3, "Fused snapshot keeps all 3 pre+post-compaction DB calls");
    assert.equal(snap.allTurns[0].totalTokens, 3500);
    assert.equal(snap.allTurns[1].totalTokens, 6800);
    assert.equal(snap.allTurns[2].totalTokens, 5100);
    assert.deepEqual(snap.allTurns[2].tools, ["read_file", "run_command"]);
    assert.deepEqual(snap.allTurns[2].skills, ["demo-skill"]);
    assert.deepEqual(snap.allTurns[2].commands, ["git"]);

    const overview = computeAnalytics(
      { view: "overview", range: "today" },
      { snapshot: snap, timeZone: "Asia/Shanghai", nowMs, pools: [] }
    );
    assert.equal(overview.kpi.totalTokens, 3500 + 6800 + 5100);
    assert.equal(overview.kpi.toolCallCount, 2);
    assert.ok(overview.kpi.estimatedCostUsd > 0);
    assert.equal(overview.kpi.costDisclaimer, PRICING_DISCLAIMER);
    assert.ok(Array.isArray(overview.insights.daily7d[6].byModel));
    assert.ok(overview.insights.daily7d[6].byModel.length >= 2);
  } finally {
    fx.cleanup();
    clearTelemetryCache();
  }
});

test("pricing.mjs estimates call costs by longest prefix and supports pricing.json overrides", () => {
  const fx = createTempFixture();
  try {
    // Base Hydrogen (flat rate in v3.3.0): 0.1M input @ $2.0 + 0.1M output @ $12.0 + 0.1M cacheRead @ $0.20 = $1.42
    // Large-context Hydrogen (flat rate in v3.3.0): 1M input @ $2.0 + 1M output @ $12.0 + 1M cacheRead @ $0.20 = $14.20
    // Tiered-High Hydrogen (v3.4.1 0.5x hydrogen): 1M input @ $1.0 + 1M output @ $6.0 + 1M cacheRead @ $0.10 = $7.10
    const hydro = estimateCallCost(
      {
        model: "gemini-4-hydrogen-high",
        inputTokens: 100_000,
        outputTokens: 100_000,
        cacheReadTokens: 100_000,
      },
      DEFAULT_PRICING_TABLE
    );
    assert.equal(hydro.priced, true);
    assert.ok(Math.abs(hydro.costUsd - 1.42) < 1e-9);

    const hydroLong = estimateCallCost(
      {
        model: "gemini-4-hydrogen-high",
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        cacheReadTokens: 1_000_000,
      },
      DEFAULT_PRICING_TABLE
    );
    assert.equal(hydroLong.priced, true);
    assert.ok(Math.abs(hydroLong.costUsd - 14.2) < 1e-9);

    const hydroTiered = estimateCallCost(
      {
        model: "gemini-4-hydrogen-tiered-high",
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        cacheReadTokens: 1_000_000,
      },
      DEFAULT_PRICING_TABLE
    );
    assert.equal(hydroTiered.priced, true);
    assert.ok(Math.abs(hydroTiered.costUsd - 7.1) < 1e-9);

    const opus = estimateCallCost(
      {
        model: "CLAUDE-OPUS-5-5-HIGH",
        inputTokens: 100_000,
        outputTokens: 10_000,
        cacheReadTokens: 1_000_000,
      },
      DEFAULT_PRICING_TABLE
    );
    // 0.1*5 + 0.01*25 + 1*0.50 = 0.5 + 0.25 + 0.5 = 1.25
    assert.equal(opus.priced, true);
    assert.ok(Math.abs(opus.costUsd - 1.25) < 1e-9);

    const unknown = estimateCallCost(
      { model: "mystery-model-x", inputTokens: 5000, outputTokens: 1000, cacheReadTokens: 0 },
      DEFAULT_PRICING_TABLE
    );
    assert.deepEqual(unknown, { costUsd: 0, priced: false });

    // pricing.json longest-prefix override
    fs.writeFileSync(
      path.join(fx.configDir, "pricing.json"),
      JSON.stringify({
        "gemini-4-hydrogen-tiered-high": { input: 4.0, output: 20.0, cacheRead: 0.4 },
        "custom-local": { input: 0.1, output: 0.2, cacheRead: 0.01 },
      }),
      "utf8"
    );
    const customTable = loadPricingTable(fx.configDir);
    const overridden = estimateCallCost(
      {
        model: "gemini-4-hydrogen-tiered-high",
        inputTokens: 1_000_000,
        outputTokens: 0,
        cacheReadTokens: 0,
      },
      customTable
    );
    assert.equal(overridden.priced, true);
    assert.ok(Math.abs(overridden.costUsd - 4.0) < 1e-9);
    const customModel = estimateCallCost(
      { model: "custom-local-v1", inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0 },
      customTable
    );
    assert.ok(Math.abs(customModel.costUsd - 0.1) < 1e-9);
  } finally {
    fx.cleanup();
  }
});

test("pet-store.mjs and HTTP routes manage packs, settings, themeMode, legacy fallback, query asset & delete routes", async () => {
  const fx = createTempFixture();
  const petsDir = path.join(fx.root, "pets");
  fs.mkdirSync(path.join(petsDir, "gemini-neko-tan"), { recursive: true });
  fs.writeFileSync(
    path.join(petsDir, "gemini-neko-tan", "idle.png"),
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")
  );
  fs.writeFileSync(
    path.join(petsDir, "gemini-neko-tan", "pet.json"),
    JSON.stringify({
      id: "gemini-neko-tan",
      name: "双子猫娘 · 胖次狐Q版",
      nameEn: "Gemini Neko-tan",
      accentColor: "#8b5cf6",
      assets: { idle: "idle.png" },
    }),
    "utf8"
  );
  fs.writeFileSync(path.join(fx.uiDir, "pet.html"), "<html></html>", "utf8");

  // Default settings & built-in pack listing
  const defSettings = loadPetSettings(fx.configDir);
  assert.deepEqual(defSettings, { ...DEFAULT_PET_SETTINGS, customPhrases: {} });
  assert.equal(defSettings.activePetId, "gemini-neko-tan");
  assert.equal(defSettings.showPill, false);
  assert.equal(defSettings.themeMode, "system");

  // Legacy removed built-ins map gracefully to gemini-neko-tan unless user pack exists
  for (const legacyId of ["neko-maid", "pixel-cat", "orb-spirit", "gemini-star", "gemini-neko", "gemini-witch"]) {
    fs.writeFileSync(
      path.join(fx.configDir, "pet_settings.json"),
      JSON.stringify({ activePetId: legacyId, themeMode: "light" }),
      "utf8"
    );
    const loaded = loadPetSettings(fx.configDir);
    assert.equal(loaded.activePetId, "gemini-neko-tan");
    assert.equal(loaded.themeMode, "light");
  }

  // Invalid themeMode falls back to "system"
  fs.writeFileSync(
    path.join(fx.configDir, "pet_settings.json"),
    JSON.stringify({ activePetId: "gemini-neko-tan", themeMode: "neon-invalid" }),
    "utf8"
  );
  assert.equal(loadPetSettings(fx.configDir).themeMode, "system");
  fs.rmSync(path.join(fx.configDir, "pet_settings.json"), { force: true });

  const initialList = listPets({ petsDir, configDir: fx.configDir });
  assert.equal(initialList.length, 1);
  assert.equal(initialList[0].id, "gemini-neko-tan");
  assert.equal(initialList[0].builtin, true);
  assert.equal(initialList[0].type, "states");
  assert.equal(initialList[0].assetUrls.idle, "/api/pet-asset?id=gemini-neko-tan&file=idle.png");

  // Built-in vs user duplicate pack ID deduplicates to the single built-in entry
  const dupUserDir = path.join(fx.configDir, "pets", "gemini-neko-tan");
  fs.mkdirSync(dupUserDir, { recursive: true });
  fs.writeFileSync(
    path.join(dupUserDir, "pet.json"),
    JSON.stringify({ id: "gemini-neko-tan", name: "Shadow Copy", assets: { idle: "idle.png" } }),
    "utf8"
  );
  const dedupList = listPets({ petsDir, configDir: fx.configDir });
  assert.equal(dedupList.length, 1);
  assert.equal(dedupList[0].id, "gemini-neko-tan");
  assert.equal(dedupList[0].builtin, true);
  fs.rmSync(dupUserDir, { recursive: true, force: true });

  // Path traversal & invalid ID rejections
  assert.throws(() => getPetAsset("gemini-neko-tan", "../package.json", { petsDir, configDir: fx.configDir }), /traversal/i);
  assert.throws(() => getPetAsset("../etc", "passwd", { petsDir, configDir: fx.configDir }), /Invalid pet pack id/i);
  assert.throws(() => deleteUserPetPack("gemini-neko-tan", { petsDir, configDir: fx.configDir }), /built-in/i);

  // Upload custom SVG pack & reject bad MIME
  const svgDataUri = `data:image/svg+xml;base64,${Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>").toString("base64")}`;
  assert.throws(
    () =>
      uploadPetPack(
        { id: "bad-mime", name: "Bad", type: "single", assets: { idle: "data:text/plain;base64,aGk=" } },
        { petsDir, configDir: fx.configDir }
      ),
    /Unsupported asset MIME/
  );

  const server = await startServer({
    port: 0,
    host: "127.0.0.1",
    antigravityDir: fx.antigravityDir,
    configDir: fx.configDir,
    uiDir: fx.uiDir,
    petsDir,
    ssePollMs: 500,
  });

  try {
    // Check CORS includes DELETE
    const optRes = await fetch(`${server.url}/api/pets/my-pet`, { method: "OPTIONS" });
    assert.equal(optRes.status, 204);
    assert.match(optRes.headers.get("access-control-allow-methods") || "", /DELETE/);

    // Upload via HTTP
    const uploadRes = await fetch(`${server.url}/api/pets/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "shiba-inu",
        name: "柴犬助手",
        type: "single",
        assets: { idle: svgDataUri },
      }),
    }).then((r) => r.json());
    assert.equal(uploadRes.ok, true);
    assert.equal(uploadRes.pet.id, "shiba-inu");
    assert.equal(uploadRes.settings.activePetId, "shiba-inu");
    assert.equal(uploadRes.pet.previewUrl, "/api/pet-asset?id=shiba-inu&file=idle.svg");

    // Fetch uploaded asset via query route AND legacy route
    const assetRes = await fetch(`${server.url}${uploadRes.pet.previewUrl}`);
    assert.equal(assetRes.status, 200);
    assert.match(assetRes.headers.get("content-type") || "", /image\/svg\+xml/);
    const legacyAssetRes = await fetch(`${server.url}/api/pets/shiba-inu/assets/idle.svg`);
    assert.equal(legacyAssetRes.status, 200);
    const badAssetTraversal = await fetch(`${server.url}/api/pet-asset?id=gemini-neko-tan&file=../pet.json`);
    assert.equal(badAssetTraversal.status, 403);

    // Update settings including themeMode
    const patchRes = await fetch(`${server.url}/api/pet-settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scale: 1.25, roamEnabled: true, themeMode: "dark" }),
    }).then((r) => r.json());
    assert.equal(patchRes.ok, true);
    assert.equal(patchRes.settings.scale, 1.25);
    assert.equal(patchRes.settings.roamEnabled, true);
    assert.equal(patchRes.settings.themeMode, "dark");

    // State includes petSettings & today/last30d
    const state = await fetch(`${server.url}/api/state`).then((r) => r.json());
    assert.equal(state.petSettings.activePetId, "shiba-inu");
    assert.equal(state.petSettings.themeMode, "dark");
    assert.ok(state.today && typeof state.today.costUsd === "number");
    assert.ok(state.last30d && typeof state.last30d.totalTokens === "number");

    // Cannot delete built-in pack via DELETE or POST /api/pets/delete
    const delBuiltin = await fetch(`${server.url}/api/pets/gemini-neko-tan`, { method: "DELETE" });
    assert.equal(delBuiltin.status, 403);
    const postDelBuiltin = await fetch(`${server.url}/api/pets/delete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "gemini-neko-tan" }),
    });
    assert.equal(postDelBuiltin.status, 403);

    // Delete user pack via POST /api/pets/delete resets activePetId back to gemini-neko-tan
    const delUser = await fetch(`${server.url}/api/pets/delete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "shiba-inu" }),
    }).then((r) => r.json());
    assert.equal(delUser.ok, true);
    assert.equal(delUser.settings.activePetId, "gemini-neko-tan");

    // Second delete returns 404
    const delMissing = await fetch(`${server.url}/api/pets/delete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "shiba-inu" }),
    });
    assert.equal(delMissing.status, 404);

    assert.equal(savePetSettings({ showPill: true }, fx.configDir).showPill, true);
  } finally {
    await server.close();
    fx.cleanup();
  }
});

test("ensureMigratedConfigDir copies legacy files & pets once non-destructively without touching unrelated dirs", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gemipulse-migrate-"));
  try {
    const legacyDir = path.join(root, "agy-pet-monitor");
    const targetDir = path.join(root, "gemipulse");
    fs.mkdirSync(path.join(legacyDir, "pets", "my-pet"), { recursive: true });
    fs.writeFileSync(path.join(legacyDir, "pet_settings.json"), '{"activePetId":"my-pet"}\n', "utf8");
    fs.writeFileSync(path.join(legacyDir, "quota_config.json"), '{"version":1}\n', "utf8");
    fs.writeFileSync(path.join(legacyDir, "quota_snapshot.json"), '{"pools":{}}\n', "utf8");
    fs.writeFileSync(path.join(legacyDir, "pricing.json"), '{"models":{}}\n', "utf8");
    fs.writeFileSync(path.join(legacyDir, "pets", "my-pet", "pet.json"), '{"id":"my-pet"}\n', "utf8");

    assert.equal(path.basename(DEFAULT_CONFIG_DIR), "gemipulse");
    assert.equal(path.basename(LEGACY_CONFIG_DIR), "agy-pet-monitor");

    // Non-default configDir is ignored
    assert.equal(
      ensureMigratedConfigDir(path.join(root, "other"), { targetDir, legacyDir }),
      false
    );
    assert.equal(fs.existsSync(targetDir), false);

    // Migrates once when configDir === targetDir and targetDir does not exist
    assert.equal(ensureMigratedConfigDir(targetDir, { targetDir, legacyDir }), true);
    assert.equal(
      fs.readFileSync(path.join(targetDir, "pet_settings.json"), "utf8"),
      '{"activePetId":"my-pet"}\n'
    );
    assert.equal(
      fs.readFileSync(path.join(targetDir, "quota_config.json"), "utf8"),
      '{"version":1}\n'
    );
    assert.equal(
      fs.readFileSync(path.join(targetDir, "quota_snapshot.json"), "utf8"),
      '{"pools":{}}\n'
    );
    assert.equal(
      fs.readFileSync(path.join(targetDir, "pricing.json"), "utf8"),
      '{"models":{}}\n'
    );
    assert.equal(
      fs.readFileSync(path.join(targetDir, "pets", "my-pet", "pet.json"), "utf8"),
      '{"id":"my-pet"}\n'
    );

    // Does not overwrite existing targetDir on second run
    fs.writeFileSync(path.join(targetDir, "pet_settings.json"), '{"activePetId":"gemini-neko-tan"}\n', "utf8");
    assert.equal(ensureMigratedConfigDir(targetDir, { targetDir, legacyDir }), false);
    assert.equal(
      fs.readFileSync(path.join(targetDir, "pet_settings.json"), "utf8"),
      '{"activePetId":"gemini-neko-tan"}\n'
    );

    // estimateTurnCostUsd works on synthetic turns too (flat neon @ $2.50/M in v3.3.0)
    const turnUsd = estimateTurnCostUsd({
      model: "gemini-4-neon-xhigh",
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 0,
    });
    assert.ok(Math.abs(turnUsd - 2.5) < 1e-9);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("cross-DB fork/btw clones deduplicate by gen_metadata SHA-256 and attribute calls to earliest birthtime DB without intra-session dedup", async () => {
  clearTelemetryCache();
  const fx = createTempFixture();
  try {
    const convDir = path.join(fx.antigravityDir, "conversations");
    fs.mkdirSync(convDir, { recursive: true });

    const parentId = "10000000-0000-4000-8000-000000000001";
    const forkId = "20000000-0000-4000-8000-000000000002";
    const btwId = "30000000-0000-4000-8000-000000000003";

    const blobA = encodeGenMeta({
      uuid: "gm-uuid-a",
      model: "gemini-4-hydrogen",
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: 2000,
    });
    const blobB = encodeGenMeta({
      uuid: "gm-uuid-b",
      model: "gemini-4-neon",
      inputTokens: 2000,
      outputTokens: 800,
      cacheReadTokens: 4000,
    });
    const blobC = encodeGenMeta({
      uuid: "gm-uuid-c",
      model: "gemini-4-hydrogen",
      inputTokens: 500,
      outputTokens: 200,
      cacheReadTokens: 1000,
    });

    const t0Sec = Math.floor(Date.parse("2026-11-23T08:00:00Z") / 1000);
    const t1Sec = Math.floor(Date.parse("2026-11-23T08:05:00Z") / 1000);
    const t2Sec = Math.floor(Date.parse("2026-11-23T08:10:00Z") / 1000);
    const tForkSec = Math.floor(Date.parse("2026-11-23T09:00:00Z") / 1000);

    const writeDb = (convId, blobs, stepSecs) => {
      const dbPath = path.join(convDir, `${convId}.db`);
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      `);
      const insGm = db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)");
      const insStep = db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)");
      blobs.forEach((b, i) => insGm.run(i, b));
      stepSecs.forEach((sec, i) => insStep.run(i, 15, encodeStep15Timestamp(1, sec)));
      db.close();
      return dbPath;
    };

    // 1. Original parent DB (oldest birthtime): blobA, blobB, PLUS intra-session byte-identical clone of blobA
    const parentDbPath = writeDb(parentId, [blobA, blobB, blobA], [t0Sec, t1Sec, t2Sec]);
    await new Promise((r) => setTimeout(r, 35));

    // 2. Forked branch DB (newer birthtime): byte-for-byte clones of blobA & blobB + brand new blobC
    const forkDbPath = writeDb(forkId, [blobA, blobB, blobC], [t0Sec, t1Sec, tForkSec]);
    await new Promise((r) => setTimeout(r, 35));

    // 3. /btw ephemeral clone DB (newest birthtime): ONLY byte-for-byte clones of blobA & blobB
    const btwDbPath = writeDb(btwId, [blobA, blobB], [t0Sec, t1Sec]);

    const stParent = fs.statSync(parentDbPath);
    const stFork = fs.statSync(forkDbPath);
    const stBtw = fs.statSync(btwDbPath);
    assert.ok(stParent.birthtimeMs < stFork.birthtimeMs, "parent birthtimeMs must precede fork");
    assert.ok(stFork.birthtimeMs < stBtw.birthtimeMs, "fork birthtimeMs must precede btw");

    const parsedParent = readConversationDbCalls(parentDbPath);
    assert.ok(parsedParent.birthtimeMs > 0);
    assert.match(parsedParent.calls[0].blobHash, /^[0-9a-f]{64}$/);
    assert.equal(parsedParent.calls[0].blobHash, parsedParent.calls[2].blobHash);

    createSummariesDb(fx.dbPath, [
      { conversation_id: parentId, title: "Parent Thread", last_modified_time: "2026-11-23 08:10:00+00:00" },
      { conversation_id: forkId, title: "Forked Thread", last_modified_time: "2026-11-23 09:00:00+00:00" },
      { conversation_id: btwId, title: "BTW Ephemeral", last_modified_time: "2026-11-23 09:05:00+00:00" },
    ]);

    const snapshot = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      timeZone: "Asia/Shanghai",
      nowMs: Date.parse("2026-11-23T12:00:00Z"),
    });

    const parentConv = snapshot.conversations.get(parentId);
    const forkConv = snapshot.conversations.get(forkId);
    const btwConv = snapshot.conversations.get(btwId);

    // Intra-session identical blobs in parentId are preserved (all 3 turns = 3500 + 6800 + 3500)
    assert.equal(parentConv.turns.length, 3, "Intra-session duplicates must NOT be deduplicated");
    assert.equal(
      parentConv.turns.reduce((acc, t) => acc + t.totalTokens, 0),
      13800
    );

    // Cloned rows in forkId are skipped; only genuinely new blobC (1700) remains
    assert.equal(forkConv.turns.length, 1, "Cross-DB cloned calls must be skipped in fork");
    assert.equal(forkConv.turns[0].totalTokens, 1700);

    // Pure-clone btwId contributes 0 turns
    assert.equal(btwConv.turns.length, 0, "Pure /btw clone DB must contribute 0 turns");

    // Global aggregate count and sum
    assert.equal(snapshot.allTurns.length, 4);
    assert.equal(
      snapshot.allTurns.reduce((acc, t) => acc + t.totalTokens, 0),
      15500
    );
  } finally {
    fx.cleanup();
    clearTelemetryCache();
  }
});

test("v3.1: desktopPetEnabled toggle, planTier estimatedRemainingPct, batch calibrateQuota, and dynamic dailySeries", () => {
  clearTelemetryCache();
  const fx = createTempFixture();
  try {
    // 1. desktopPetEnabled default true & boolean toggle persistence
    const initialPet = loadPetSettings(fx.configDir);
    assert.equal(initialPet.desktopPetEnabled, true);
    const disabledPet = savePetSettings({ desktopPetEnabled: false }, fx.configDir);
    assert.equal(disabledPet.desktopPetEnabled, false);
    assert.equal(loadPetSettings(fx.configDir).desktopPetEnabled, false);
    // Non-boolean coerces back to default true if corrupted
    fs.writeFileSync(
      path.join(fx.configDir, "pet_settings.json"),
      JSON.stringify({ desktopPetEnabled: "nope" }),
      "utf8"
    );
    assert.equal(loadPetSettings(fx.configDir).desktopPetEnabled, true);

    // 2. planTier ("ultra" vs "pro") + estimatedRemainingPct in usage mode (remainingPct stays null!)
    const nowMs = Date.parse("2026-11-24T10:00:00.000Z"); // 18:00:00 Asia/Shanghai
    const turns = [
      {
        model: "gemini-4-neon-xhigh",
        createdAtMs: nowMs - 20 * 60_000,
        inputTokens: 4_000_000, // 4 * $2.50 = $10.00
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 4_000_000,
        costUsd: 10.0,
      },
      {
        model: "claude-opus-5-5-high",
        createdAtMs: nowMs - 30 * 60_000,
        inputTokens: 1_000_000,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 1_000_000,
        costUsd: 5.0,
      },
    ];

    assert.equal(PLAN_TIER_USD_PRESETS.ultra.gemini.fiveHourBudgetUsd, 455);
    assert.equal(PLAN_TIER_USD_PRESETS.ultra.gemini.weeklyBudgetUsd, 1110);
    assert.equal(PLAN_TIER_USD_PRESETS.ultra.claudeGpt.fiveHourBudgetUsd, 30);
    assert.equal(PLAN_TIER_USD_PRESETS.ultra.claudeGpt.weeklyBudgetUsd, 55);
    assert.equal(PLAN_TIER_USD_PRESETS.ultra5x.gemini.fiveHourBudgetUsd, 147);
    assert.equal(PLAN_TIER_USD_PRESETS.ultra5x.gemini.weeklyBudgetUsd, 635);
    assert.equal(PLAN_TIER_USD_PRESETS.ultra5x.claudeGpt.fiveHourBudgetUsd, 10);
    assert.equal(PLAN_TIER_USD_PRESETS.ultra5x.claudeGpt.weeklyBudgetUsd, 19);
    assert.equal(PLAN_TIER_USD_PRESETS.pro.gemini.fiveHourBudgetUsd, 45);
    assert.equal(PLAN_TIER_USD_PRESETS.pro.gemini.weeklyBudgetUsd, 190);
    assert.equal(PLAN_TIER_USD_PRESETS.pro.claudeGpt.fiveHourBudgetUsd, 3);
    assert.equal(PLAN_TIER_USD_PRESETS.pro.claudeGpt.weeklyBudgetUsd, 5.5);

    // Default ultra (20x) tier (gemini turn has 4M input -> $10 base * 1.40 neon = $14 quota USD)
    const ultraPools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs });
    const gUltra = ultraPools.find((p) => p.id === "gemini");
    const cUltra = ultraPools.find((p) => p.id === "claudeGpt");
    assert.equal(gUltra.planTier, "ultra");
    assert.equal(gUltra.sourceMode, "usage");
    assert.equal(gUltra.fiveHour.remainingPct, null);
    assert.equal(gUltra.fiveHour.usedPct, null);
    assert.equal(gUltra.fiveHour.planTier, "ultra");
    assert.equal(gUltra.fiveHour.estimatedBudgetUsd, 455);
    // 100 - (14 / 455 * 100) = 96.923 -> 96.9
    assert.equal(gUltra.fiveHour.estimatedRemainingPct, 96.9);
    assert.equal(gUltra.fiveHour.estimatedUsedPct, 3.1);
    // 100 - (14 / 1110 * 100) = 98.738 -> 98.7
    assert.equal(gUltra.weekly.estimatedRemainingPct, 98.7);
    assert.equal(cUltra.fiveHour.estimatedBudgetUsd, 30);
    // 100 - (5 / 30 * 100) = 83.333 -> 83.3
    assert.equal(cUltra.fiveHour.estimatedRemainingPct, 83.3);
    assert.equal(cUltra.fiveHour.estimatedUsedPct, 16.7);

    // Switch planTier -> "ultra5x" (5x quota_v3 preset)
    calibrateQuota({ planTier: "ultra5x" }, { configDir: fx.configDir, nowMs });
    assert.equal(loadQuotaConfig(fx.configDir).planTier, "ultra5x");
    const u5Pools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs });
    const gU5 = u5Pools.find((p) => p.id === "gemini");
    const cU5 = u5Pools.find((p) => p.id === "claudeGpt");
    assert.equal(gU5.fiveHour.estimatedBudgetUsd, 147);
    // 100 - (14 / 147 * 100) = 90.476 -> 90.5
    assert.equal(gU5.fiveHour.estimatedRemainingPct, 90.5);
    assert.equal(cU5.fiveHour.estimatedBudgetUsd, 10);
    // 100 - (5 / 10 * 100) = 50
    assert.equal(cU5.fiveHour.estimatedRemainingPct, 50);

    // Switch planTier only -> "pro"
    calibrateQuota({ planTier: "pro" }, { configDir: fx.configDir, nowMs });
    assert.equal(loadQuotaConfig(fx.configDir).planTier, "pro");
    const proPools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs });
    const gPro = proPools.find((p) => p.id === "gemini");
    const cPro = proPools.find((p) => p.id === "claudeGpt");
    assert.equal(gPro.planTier, "pro");
    assert.equal(gPro.fiveHour.remainingPct, null);
    assert.equal(gPro.fiveHour.estimatedBudgetUsd, 45);
    // 100 - (14 / 45 * 100) = 68.888 -> 68.9
    assert.equal(gPro.fiveHour.estimatedRemainingPct, 68.9);
    assert.equal(gPro.fiveHour.estimatedUsedPct, 31.1);
    assert.equal(cPro.fiveHour.estimatedBudgetUsd, 3);
    // 100 - (5 / 3 * 100) = -66.66 -> clamped to 0
    assert.equal(cPro.fiveHour.estimatedRemainingPct, 0);

    // computePetState pill exposes estimatedFiveHourRemainingPct & estimatedWeeklyRemainingPct
    const emptySnapshot = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      timeZone: "Asia/Shanghai",
      nowMs,
    });
    const petStatePro = computePetState(emptySnapshot, proPools, { configDir: fx.configDir, nowMs });
    assert.equal(petStatePro.pill.sourceMode, "usage");
    assert.equal(petStatePro.pill.fiveHourRemainingPct, null);
    assert.equal(petStatePro.pill.weeklyRemainingPct, null);
    assert.equal(petStatePro.pill.estimatedFiveHourRemainingPct, 68.9);
    assert.equal(petStatePro.pill.estimatedWeeklyRemainingPct, 92.6); // 100 - 14/190*100 = 92.631 -> 92.6

    // 3. Batch calibrateQuota({ pools: { gemini, claudeGpt }, planTier }) calibrates both pools atomically
    calibrateQuota(
      {
        planTier: "ultra",
        pools: {
          gemini: {
            fiveHourRemainingPct: 82,
            fiveHourResetInText: "3h 15m",
            weeklyRemainingPct: 68,
            weeklyResetInText: "4d 12h",
          },
          claudeGpt: {
            fiveHourRemainingPct: 55,
            fiveHourResetInText: "1h 30m",
            weeklyRemainingPct: 90,
            weeklyResetInText: "6d 0h",
          },
        },
      },
      { configDir: fx.configDir, nowMs }
    );
    const batchCfg = loadQuotaConfig(fx.configDir);
    assert.equal(batchCfg.planTier, "ultra");
    assert.equal(batchCfg.pools.gemini.mode, "calibrated");
    assert.equal(batchCfg.pools.claudeGpt.mode, "calibrated");

    const batchPools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs });
    const gCal = batchPools.find((p) => p.id === "gemini");
    const cCal = batchPools.find((p) => p.id === "claudeGpt");
    assert.equal(gCal.sourceMode, "calibrated");
    assert.equal(gCal.fiveHour.remainingPct, 82);
    assert.equal(gCal.fiveHour.budgetUsd, 455);
    assert.equal(gCal.fiveHour.resetInText, "3h 15m");
    assert.equal(gCal.weekly.remainingPct, 68);
    assert.equal(gCal.weekly.budgetUsd, 1110);
    assert.equal(gCal.weekly.resetInText, "4d 12h");
    assert.equal(cCal.sourceMode, "calibrated");
    assert.equal(cCal.fiveHour.remainingPct, 55);
    assert.equal(cCal.fiveHour.budgetUsd, 30);
    assert.equal(cCal.fiveHour.resetInText, "1h 30m");
    assert.equal(cCal.weekly.remainingPct, 90);
    assert.equal(cCal.weekly.budgetUsd, 55);
    assert.equal(cCal.weekly.resetInText, "6d 0h");

    // Switching planTier refreshes non-custom calibrated budgetUsd automatically
    calibrateQuota({ planTier: "pro" }, { configDir: fx.configDir, nowMs });
    const calProPools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs });
    assert.equal(calProPools.find((p) => p.id === "gemini").fiveHour.budgetUsd, 45);
    assert.equal(calProPools.find((p) => p.id === "gemini").weekly.budgetUsd, 190);
    assert.equal(calProPools.find((p) => p.id === "claudeGpt").fiveHour.budgetUsd, 3);
    assert.equal(calProPools.find((p) => p.id === "claudeGpt").weekly.budgetUsd, 5.5);

    // Restore ultra5x + test Bayesian WLS self-learning and <1% / post-reset guards
    const learnFx = createTempFixture();
    try {
      calibrateQuota(
        {
          poolId: "gemini",
          planTier: "ultra5x",
          fiveHour: { remainingPct: 80, resetInMinutes: 240 },
          weekly: { remainingPct: 80, resetInDays: 5 },
        },
        { configDir: learnFx.configDir, nowMs }
      );
      const learnTurns = [
        {
          model: "gemini-4-hydrogen",
          createdAtMs: nowMs + 60 * 60_000,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          totalTokens: 1,
          costUsd: 30.0,
        },
      ];
      // Re-calibrate +2h later at 60% (deltaPct=20% >= 6%, deltaQuotaCostUsd=$30) -> Bayesian WLS on 147 preset gives 149.7
      const t2 = nowMs + 2 * 3600_000;
      calibrateQuota(
        {
          poolId: "gemini",
          fiveHour: { remainingPct: 60, resetInMinutes: 120 },
        },
        { configDir: learnFx.configDir, nowMs: t2, allTurns: learnTurns }
      );
      const learnedCfg = loadQuotaConfig(learnFx.configDir);
      assert.equal(learnedCfg.pools.gemini.fiveHour.budgetSource, "learned");
      assert.equal(learnedCfg.pools.gemini.fiveHour.customBudgetUsd, false);
      assert.equal(learnedCfg.pools.gemini.fiveHour.budgetUsd, 149.7);

      // Post-learn deduction uses $149.7: $14.0 burn -> 9.35% drop (60% -> 50.6%)
      const postLearnTurns = [
        ...learnTurns,
        {
          model: "gemini-4-hydrogen",
          createdAtMs: t2 + 15 * 60_000,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          totalTokens: 1,
          costUsd: 14.0,
        },
      ];
      const postLearnPools = computeQuotaPools(postLearnTurns, {
        configDir: learnFx.configDir,
        nowMs: t2 + 20 * 60_000,
      });
      assert.equal(postLearnPools.find((p) => p.id === "gemini").fiveHour.budgetUsd, 149.7);
      assert.equal(postLearnPools.find((p) => p.id === "gemini").fiveHour.remainingPct, 50.6);

      // Guard 1: <1% delta (60 -> 59.5) in the SAME cycle telescopes with (80 -> 60) into macro-span (20.5% on $44 -> 213)
      calibrateQuota(
        {
          poolId: "gemini",
          fiveHour: { remainingPct: 59.5, resetInMinutes: 90 },
        },
        { configDir: learnFx.configDir, nowMs: t2 + 30 * 60_000, allTurns: postLearnTurns }
      );
      assert.equal(loadQuotaConfig(learnFx.configDir).pools.gemini.fiveHour.budgetUsd, 213);

      // Guard 2: calibration after previous resetAt boundary (with no post-reset turns) does not alter budgetUsd
      calibrateQuota(
        {
          poolId: "gemini",
          fiveHour: { remainingPct: 30, resetInMinutes: 240 },
        },
        { configDir: learnFx.configDir, nowMs: t2 + 5 * 3600_000, allTurns: postLearnTurns }
      );
      assert.equal(loadQuotaConfig(learnFx.configDir).pools.gemini.fiveHour.budgetUsd, 213);
    } finally {
      learnFx.cleanup();
    }

    // Re-save batch calibration on main fixture so pill checks below stay consistent
    calibrateQuota(
      {
        planTier: "ultra",
        pools: {
          gemini: {
            fiveHourRemainingPct: 82,
            fiveHourResetInText: "3h 15m",
            weeklyRemainingPct: 68,
            weeklyResetInText: "4d 12h",
          },
          claudeGpt: {
            fiveHourRemainingPct: 55,
            fiveHourResetInText: "1h 30m",
            weeklyRemainingPct: 90,
            weeklyResetInText: "6d 0h",
          },
        },
      },
      { configDir: fx.configDir, nowMs }
    );

    // In calibrated mode, pill estimatedFiveHourRemainingPct falls back to calibrated remainingPct
    const petStateCal = computePetState(emptySnapshot, batchPools, { nowMs });
    assert.equal(petStateCal.pill.fiveHourRemainingPct, 82);
    assert.equal(petStateCal.pill.estimatedFiveHourRemainingPct, 82);
    assert.equal(petStateCal.pill.weeklyRemainingPct, 68);
    assert.equal(petStateCal.pill.estimatedWeeklyRemainingPct, 68);

    // 4. Dynamic Date-Range Usage Bar Series (today=24h, 7d=7d, 30d=30d, custom=N days, all<=90d)
    const tz = "Asia/Shanghai";
    const convId = "55555555-5555-4555-8555-555555555555";
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: convId,
        title: "Hourly & Multi-day Series",
        last_modified_time: "2026-11-24 10:00:00+00:00",
      },
    ]);
    writeTranscript(fx.brainDir, convId, [
      {
        step_index: 0,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-23T17:15:00Z", // 2026-11-24 01:15:00+08:00 (hour 01)
        model: "gemini-4-neon-xhigh",
        input_tokens: 1000,
        cache_read_tokens: 2000,
        output_tokens: 100,
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-24T06:30:00Z", // 2026-11-24 14:30:00+08:00 (hour 14)
        model: "gemini-4-neon-xhigh",
        input_tokens: 3000,
        cache_read_tokens: 5000,
        output_tokens: 400,
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-24T06:45:00Z", // 2026-11-24 14:45:00+08:00 (hour 14)
        model: "claude-opus-5-5-high",
        input_tokens: 500,
        cache_read_tokens: 500,
        output_tokens: 200,
      },
      {
        step_index: 3,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-20T04:00:00Z", // 2026-11-20 12:00:00+08:00
        model: "gemini-4-neon-xhigh",
        input_tokens: 2000,
        cache_read_tokens: 0,
        output_tokens: 500,
      },
    ]);

    clearTelemetryCache();
    const seriesSnap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      timeZone: tz,
      nowMs,
    });

    // today -> 24 hourly buckets
    const ovToday = computeAnalytics(
      { view: "overview", range: "today" },
      { snapshot: seriesSnap, timeZone: tz, nowMs, pools: batchPools }
    );
    assert.equal(ovToday.insights.dailyGranularity, "hour");
    assert.equal(ovToday.insights.dailySeries.length, 24);
    assert.equal(ovToday.insights.dailySeries[0].hour, 0);
    assert.equal(ovToday.insights.dailySeries[0].label, "00");
    assert.equal(ovToday.insights.dailySeries[23].hour, 23);
    assert.equal(ovToday.insights.dailySeries[23].label, "23");
    assert.equal(ovToday.insights.dailySeries[1].turns, 1);
    assert.equal(ovToday.insights.dailySeries[1].totalTokens, 3100);
    assert.equal(ovToday.insights.dailySeries[14].turns, 2);
    assert.equal(ovToday.insights.dailySeries[14].totalTokens, 8400 + 1200);
    assert.equal(ovToday.insights.dailySeries[14].activeTokens, 3000 + 400 + 500 + 200);
    assert.equal(ovToday.insights.dailySeries[14].byModel.length, 2);
    assert.equal(ovToday.insights.daily7d.length, 7);

    // 7d -> 7 daily buckets
    const ov7d = computeAnalytics(
      { view: "overview", range: "7d" },
      { snapshot: seriesSnap, timeZone: tz, nowMs, pools: batchPools }
    );
    assert.equal(ov7d.insights.dailyGranularity, "day");
    assert.equal(ov7d.insights.dailySeries.length, 7);
    assert.equal(ov7d.insights.dailySeries[0].date, "2026-11-18");
    assert.equal(ov7d.insights.dailySeries[0].label, "11-18");
    assert.equal(ov7d.insights.dailySeries[2].date, "2026-11-20");
    assert.equal(ov7d.insights.dailySeries[2].totalTokens, 2500);
    assert.equal(ov7d.insights.dailySeries[6].date, "2026-11-24");
    assert.equal(ov7d.insights.dailySeries[6].turns, 3);

    // 30d -> 30 daily buckets
    const ov30d = computeAnalytics(
      { view: "overview", range: "30d" },
      { snapshot: seriesSnap, timeZone: tz, nowMs, pools: batchPools }
    );
    assert.equal(ov30d.insights.dailyGranularity, "day");
    assert.equal(ov30d.insights.dailySeries.length, 30);
    assert.equal(ov30d.insights.dailySeries[0].date, "2026-10-26");
    assert.equal(ov30d.insights.dailySeries[29].date, "2026-11-24");

    // Multi-day custom range -> exact day span
    const ovCustom = computeAnalytics(
      { view: "overview", range: "custom", from: "2026-11-20", to: "2026-11-24" },
      { snapshot: seriesSnap, timeZone: tz, nowMs, pools: batchPools }
    );
    assert.equal(ovCustom.insights.dailyGranularity, "day");
    assert.equal(ovCustom.insights.dailySeries.length, 5);
    assert.equal(ovCustom.insights.dailySeries[0].date, "2026-11-20");
    assert.equal(ovCustom.insights.dailySeries[4].date, "2026-11-24");

    // Single-day custom range -> 24 hourly buckets
    const ovCustomSingle = computeAnalytics(
      { view: "overview", range: "custom", from: "2026-11-24", to: "2026-11-24" },
      { snapshot: seriesSnap, timeZone: tz, nowMs, pools: batchPools }
    );
    assert.equal(ovCustomSingle.insights.dailyGranularity, "hour");
    assert.equal(ovCustomSingle.insights.dailySeries.length, 24);

    // Span > 90 days caps to max 90 days ending at end
    const capped = buildUsageChartSeries([], { start: "2026-01-01", end: "2026-11-24" });
    assert.equal(capped.granularity, "day");
    assert.equal(capped.series.length, 90);
    assert.equal(capped.series[capped.series.length - 1].date, "2026-11-24");
  } finally {
    fx.cleanup();
    clearTelemetryCache();
  }
});

test("MCP server get_pet_studio and save_pet_settings support read-write desktopPetEnabled without mcpSandbox", async () => {
  const fx = createTempFixture();
  const mcpServerPath = path.join(PROJECT_ROOT, "plugin", "mcp", "server.mjs");
  const child = spawn(process.execPath, ["--no-warnings", mcpServerPath], {
    env: {
      ...process.env,
      GEMIPULSE_CONFIG_DIR: fx.configDir,
      GEMIPULSE_ANTIGRAVITY_DIR: fx.antigravityDir,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdoutBuf = "";
  const pending = new Map();
  child.stdout.on("data", (chunk) => {
    stdoutBuf += chunk.toString("utf8");
    let idx;
    while ((idx = stdoutBuf.indexOf("\n")) !== -1) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve } = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });

  const rpc = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`RPC timeout for ${method}`)), 5000);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  try {
    const listRes = await rpc(1, "tools/list");
    const toolNames = (listRes.result?.tools || []).map((t) => t.name);
    assert.ok(toolNames.includes("get_pet_studio"));
    assert.ok(toolNames.includes("save_pet_settings"));
    assert.ok(toolNames.includes("upload_pet_pack"));
    assert.ok(toolNames.includes("delete_pet_pack"));

    const studio1 = await rpc(2, "tools/call", { name: "get_pet_studio", arguments: {} });
    const sc1 = studio1.result?.structuredContent;
    assert.equal(sc1.ok, true);
    assert.equal(sc1.mcpSandbox, undefined);
    assert.ok(Array.isArray(sc1.pets) && sc1.pets.length === 4);
    const petIds = sc1.pets.map((p) => p.id).sort();
    assert.deepEqual(petIds, [
      "gemini-ichimaru",
      "gemini-ichimaru-pixel",
      "gemini-neko-pixel",
      "gemini-neko-tan",
    ]);
    assert.ok(sc1.pets.every((p) => p.builtin === true));
    assert.equal(sc1.pets.find((p) => p.id === "gemini-neko-pixel")?.pixelated, true);
    assert.equal(sc1.pets.find((p) => p.id === "gemini-ichimaru-pixel")?.pixelated, true);
    assert.equal(sc1.pets.find((p) => p.id === "gemini-neko-tan")?.pixelated, false);
    assert.equal(sc1.pets.find((p) => p.id === "gemini-ichimaru")?.pixelated, false);
    assert.equal(sc1.settings.desktopPetEnabled, true);

    const saveFalse = await rpc(3, "tools/call", {
      name: "save_pet_settings",
      arguments: { desktopPetEnabled: false },
    });
    assert.equal(saveFalse.result?.structuredContent?.ok, true);
    assert.equal(saveFalse.result?.structuredContent?.settings?.desktopPetEnabled, false);

    const studio2 = await rpc(4, "tools/call", { name: "get_pet_studio", arguments: {} });
    assert.equal(studio2.result?.structuredContent?.settings?.desktopPetEnabled, false);

    const saveTrue = await rpc(5, "tools/call", {
      name: "save_pet_settings",
      arguments: { desktopPetEnabled: true },
    });
    assert.equal(saveTrue.result?.structuredContent?.settings?.desktopPetEnabled, true);

    // v3.3 MCP schema & pure GemiPulse branding assertions
    const initRes = await rpc(6, "initialize", { protocolVersion: "2025-03-26" });
    assert.equal(initRes.result?.serverInfo?.version, "3.6.0");
    const openTool = (listRes.result?.tools || []).find((t) => t.name === "open_usage_dashboard");
    assert.equal(openTool?.title, "GemiPulse");
    assert.equal(openTool?._meta?.["com.google.antigravity/ui"]?.entrypoints?.[0]?.title, "GemiPulse");
    const calTool = (listRes.result?.tools || []).find((t) => t.name === "calibrate_quota");
    assert.ok(calTool?.inputSchema?.properties?.planTier);
    assert.ok(calTool?.inputSchema?.properties?.fiveHourBudgetUsd);
    assert.ok(calTool?.inputSchema?.properties?.weeklyBudgetUsd);
    assert.ok(calTool?.inputSchema?.properties?.pools);
    const resList = await rpc(7, "resources/list");
    assert.equal(resList.result?.resources?.[0]?.name, "GemiPulse");
  } finally {
    child.kill("SIGTERM");
    fx.cleanup();
  }
});

function encodeDurationProto(seconds) {
  const whole = Math.floor(seconds);
  const nanos = Math.round((seconds - whole) * 1e9);
  const parts = [pbFieldVarint(1, whole)];
  if (nanos > 0) parts.push(pbFieldVarint(2, nanos));
  return Buffer.concat(parts);
}

function encodeGenMetaWithTiming({
  uuid = "shared-uuid-v32",
  model = "gemini-4-neon-xhigh",
  displayName = "Gemini 4 Neon (XHigh)",
  inputTokens = 1000,
  outputTokens = 200,
  cacheReadTokens = 4000,
  ctxUsed = 5000,
  ctxLimit = 0,
  ttftSec = 0,
  streamingSec = 0,
}) {
  const usage = Buffer.concat([
    pbFieldVarint(2, inputTokens),
    pbFieldVarint(3, outputTokens),
    pbFieldVarint(5, cacheReadTokens),
  ]);
  const ctxInnerParts = [pbFieldVarint(1, ctxUsed)];
  if (ctxLimit > 0) ctxInnerParts.push(pbFieldVarint(4, ctxLimit));
  const ctxParent = pbFieldBytes(10, Buffer.concat(ctxInnerParts));

  const metaParts = [
    pbFieldBytes(4, usage),
    pbFieldBytes(9, ctxParent),
    pbFieldBytes(19, model),
    pbFieldBytes(21, displayName),
  ];
  if (ttftSec > 0) metaParts.push(pbFieldBytes(11, encodeDurationProto(ttftSec)));
  if (streamingSec > 0) metaParts.push(pbFieldBytes(12, encodeDurationProto(streamingSec)));
  return Buffer.concat([pbFieldBytes(1, Buffer.concat(metaParts)), pbFieldBytes(4, uuid)]);
}

function encodeToolStepRange(startSec, endSec) {
  return Buffer.concat([
    pbFieldBytes(1, pbFieldVarint(1, startSec)),
    pbFieldBytes(8, pbFieldVarint(1, endSec)),
  ]);
}

test("v3.2: zero legacy brand strings and version 3.2.0 across metadata, skills, and READMEs", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8"));
  const pluginJson = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "plugin", "plugin.json"), "utf8"));
  const sidecarJson = JSON.parse(
    fs.readFileSync(path.join(PROJECT_ROOT, "plugin", "sidecars", "gemipulse", "sidecar.json"), "utf8")
  );
  const starPet = JSON.parse(
    fs.readFileSync(path.join(PROJECT_ROOT, "pets", "gemini-neko-tan", "pet.json"), "utf8")
  );
  const ichimaruPet = JSON.parse(
    fs.readFileSync(path.join(PROJECT_ROOT, "pets", "gemini-ichimaru", "pet.json"), "utf8")
  );
  const nekoPixelPet = JSON.parse(
    fs.readFileSync(path.join(PROJECT_ROOT, "pets", "gemini-neko-pixel", "pet.json"), "utf8")
  );
  const ichimaruPixelPet = JSON.parse(
    fs.readFileSync(path.join(PROJECT_ROOT, "pets", "gemini-ichimaru-pixel", "pet.json"), "utf8")
  );

  assert.equal(pkg.version, "3.6.0");
  assert.equal(pluginJson.version, "3.6.0");
  assert.equal(pluginJson.displayName, "GemiPulse");
  assert.equal(sidecarJson.display_name, "GemiPulse");
  assert.equal(sidecarJson.ui_config.views[0].title, "GemiPulse");
  for (const [pet, expectPixel] of [
    [starPet, false],
    [ichimaruPet, false],
    [nekoPixelPet, true],
    [ichimaruPixelPet, true],
  ]) {
    assert.equal(pet.version, "3.4.0");
    assert.equal(Object.keys(pet.poses || {}).length, 26);
    assert.equal(Object.keys(pet.assets || {}).length, 27);
    assert.equal(pet.frameScaleNormalized, true);
    assert.equal(Boolean(pet.pixelated), expectPixel);
  }

  const tmpCfg = fs.mkdtempSync(path.join(os.tmpdir(), "gemipulse-builtin-del-"));
  try {
    assert.throws(() => deleteUserPetPack("gemini-ichimaru", { configDir: tmpCfg }), /built-in/i);
    assert.throws(() => deleteUserPetPack("gemini-neko-pixel", { configDir: tmpCfg }), /built-in/i);
    assert.throws(() => deleteUserPetPack("gemini-ichimaru-pixel", { configDir: tmpCfg }), /built-in/i);
  } finally {
    fs.rmSync(tmpCfg, { recursive: true, force: true });
  }

  const filesToCheck = [
    "package.json",
    "plugin/plugin.json",
    "plugin/sidecars/gemipulse/sidecar.json",
    "plugin/mcp/server.mjs",
    "plugin/skills/gemipulse/SKILL.md",
    "pets/gemini-neko-tan/pet.json",
    "pets/gemini-ichimaru/pet.json",
    "pets/gemini-neko-pixel/pet.json",
    "pets/gemini-ichimaru-pixel/pet.json",
    "README.md",
    "README.zh-CN.md",
  ];
  for (const rel of filesToCheck) {
    const content = fs.readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
    assert.doesNotMatch(content, /用量洞察|上下文洞察|用量统计面板|星灵脉动/, `${rel} must be clean`);
  }
});

test("v3.2: model catalog, pricing coverage, and kpi/model cacheSavedUsd accuracy", () => {
  // Display names & context windows
  assert.equal(resolveModelInfo("gemini-3.8-flash-n").displayName, "Gemini 3.8 Flash");
  assert.equal(resolveModelInfo("gemini-flash-worker-agy").displayName, "Gemini Flash Worker (AGY)");
  assert.equal(resolveModelInfo("claude-opus-4-6-thinking").displayName, "Claude Opus 4.6 (Thinking)");
  assert.equal(resolveModelInfo("claude-opus-4-6-thinking").contextWindow, 1_000_000);
  assert.equal(resolveModelInfo("claude-sonnet-4-6").displayName, "Claude Sonnet 4.6");
  assert.equal(resolveModelInfo("claude-sonnet-4-6").contextWindow, 1_000_000);
  assert.equal(resolveModelInfo("claude-opus-5-5-high").contextWindow, 1_000_000);
  assert.equal(resolveModelInfo("gemini-pro-orchestrator-neon").displayName, "Orchestrator (Neon)");
  assert.equal(resolveModelInfo("gemini-pro-orchestrator-argon").displayName, "Orchestrator (Argon)");
  assert.equal(resolveModelInfo("gpt-oss-120b-medium").displayName, "GPT-OSS 120B (Medium)");
  assert.equal(resolveModelInfo("gpt-oss-120b-medium").contextWindow, 128_000);

  // Pricing coverage & orchestrator-neon precedence (flat $2.50/$15/$0.25 in v3.3.0)
  const neonOrchBase = estimateCallCost({
    model: "gemini-pro-orchestrator-neon",
    inputTokens: 100_000,
    outputTokens: 100_000,
    cacheReadTokens: 100_000,
  });
  assert.equal(neonOrchBase.priced, true);
  assert.ok(Math.abs(neonOrchBase.costUsd - 1.775) < 1e-9);
  assert.ok(Math.abs(neonOrchBase.cacheSavedUsd - 0.225) < 1e-9);

  const neonOrch = estimateCallCost({
    model: "gemini-pro-orchestrator-neon",
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    cacheReadTokens: 1_000_000,
  });
  assert.equal(neonOrch.priced, true);
  assert.ok(Math.abs(neonOrch.costUsd - 17.75) < 1e-9);
  // cacheSavedUsd = 1M * (2.50 - 0.25) / 1M = 2.25
  assert.ok(Math.abs(neonOrch.cacheSavedUsd - 2.25) < 1e-9);

  const argonOrch = estimateCallCost({
    model: "gemini-pro-orchestrator-argon",
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    cacheReadTokens: 0,
  });
  assert.equal(argonOrch.priced, true);
  assert.ok(Math.abs(argonOrch.costUsd - 11.25) < 1e-9);

  for (const model of [
    "gemini-flash-worker-agy",
    "gemini-3.8-flash-n",
    "claude-opus-4-6-thinking",
    "claude-sonnet-4-6",
    "gpt-oss-120b-medium",
  ]) {
    const c = estimateCallCost({ model, inputTokens: 100_000, outputTokens: 20_000, cacheReadTokens: 50_000 });
    assert.equal(c.priced, true, `${model} should be priced`);
    assert.ok(c.costUsd > 0, `${model} costUsd > 0`);
    assert.ok(c.cacheSavedUsd > 0, `${model} cacheSavedUsd > 0`);
  }
});

test("v3.2: Interval Union activeDurationSec, date-scoped timing, contextWindow dead-code fix, incremental DB cache, and timezone reprojection", async () => {
  clearTelemetryCache();
  const fx = createTempFixture();
  try {
    const convDir = path.join(fx.antigravityDir, "conversations");
    fs.mkdirSync(convDir, { recursive: true });

    const rootClaudeId = "c1111111-1111-4111-8111-111111111111";
    const subAId = "c2222222-2222-4222-8222-222222222222";
    const subBId = "c3333333-3333-4333-8333-333333333333";

    // Yesterday timestamp: 2026-11-23T04:00:00Z (12:00 Asia/Shanghai)
    const yesterdaySec = Math.floor(Date.parse("2026-11-23T04:00:00Z") / 1000);
    // Today timestamp: 2026-11-24T18:30:00Z -> 2026-11-25 02:30:00 Asia/Shanghai, BUT 2026-11-24 18:30:00 UTC!
    const todaySec = Math.floor(Date.parse("2026-11-24T18:30:00Z") / 1000);
    const nowMs = Date.parse("2026-11-24T20:00:00Z"); // 2026-11-25 04:00:00 Asia/Shanghai

    // Root Claude DB: 1 huge turn yesterday (ttft=600s, stream=3000s, tool=1200s) + 1 turn today (ttft=4s, stream=16s, tool=[+20s,+30s])
    // ctxLimit=0 in protobuf so contextLimit must resolve from claude-opus-5-5-high (200_000), NOT 512_000!
    const rootDbPath = path.join(convDir, `${rootClaudeId}.db`);
    {
      const db = new DatabaseSync(rootDbPath);
      db.exec(`
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      `);
      const insGm = db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)");
      const insStep = db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)");

      insGm.run(
        0,
        encodeGenMetaWithTiming({
          uuid: "root-yest",
          model: "claude-opus-5-5-high",
          inputTokens: 10_000,
          cacheReadTokens: 40_000,
          outputTokens: 1_000,
          ctxUsed: 50_000,
          ctxLimit: 0,
          ttftSec: 600,
          streamingSec: 3000,
        })
      );
      insGm.run(
        1,
        encodeGenMetaWithTiming({
          uuid: "root-today",
          model: "claude-opus-5-5-high",
          inputTokens: 20_000,
          cacheReadTokens: 80_000,
          outputTokens: 1_600,
          ctxUsed: 100_000,
          ctxLimit: 0,
          ttftSec: 4,
          streamingSec: 16,
        })
      );

      insStep.run(0, 15, encodeStep15Timestamp(1, yesterdaySec));
      insStep.run(1, 132, encodeToolStepRange(yesterdaySec + 3600, yesterdaySec + 4800));
      insStep.run(2, 15, encodeStep15Timestamp(1, todaySec));
      insStep.run(3, 132, encodeToolStepRange(todaySec + 20, todaySec + 30));
      db.close();
    }

    // Two parallel subagents running over the EXACT SAME [todaySec, todaySec + 20s] + [todaySec + 20s, todaySec + 30s] window!
    for (const [subId, tag] of [
      [subAId, "sub-a"],
      [subBId, "sub-b"],
    ]) {
      const db = new DatabaseSync(path.join(convDir, `${subId}.db`));
      db.exec(`
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      `);
      db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(
        0,
        encodeGenMetaWithTiming({
          uuid: tag,
          model: "gemini-4-neon-xhigh",
          inputTokens: 5_000,
          cacheReadTokens: 50_000,
          outputTokens: 800,
          ctxUsed: 55_000,
          ctxLimit: 0,
          ttftSec: 4,
          streamingSec: 16,
        })
      );
      const insStep = db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)");
      insStep.run(0, 15, encodeStep15Timestamp(1, todaySec));
      insStep.run(1, 132, encodeToolStepRange(todaySec + 20, todaySec + 30));
      db.close();
    }

    createSummariesDb(fx.dbPath, [
      { conversation_id: rootClaudeId, title: "Claude Main", nesting_depth: 0 },
      {
        conversation_id: subAId,
        title: "Worker A",
        parent_conversation_id: rootClaudeId,
        nesting_depth: 1,
      },
      {
        conversation_id: subBId,
        title: "Worker B",
        parent_conversation_id: rootClaudeId,
        nesting_depth: 1,
      },
    ]);

    // Load snapshot in UTC first, then query analytics in Asia/Shanghai!
    const snapUtc = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      timeZone: "UTC",
      nowMs,
    });

    const ovShanghai = computeAnalytics(
      { view: "overview", range: "today" },
      { snapshot: snapUtc, timeZone: "Asia/Shanghai", nowMs, pools: [] }
    );
    // In Asia/Shanghai, nowMs is 2026-11-25, and todaySec (18:30Z on Nov 24) is 2026-11-25 02:30!
    assert.deepEqual(ovShanghai.dateRange, { start: "2026-11-25", end: "2026-11-25" });
    assert.equal(ovShanghai.kpi.totalTurns, 3, "Excludes Nov 23 turn, includes all 3 Nov 25 Shanghai turns");
    assert.equal(ovShanghai.insights.dailyGranularity, "hour");
    assert.equal(ovShanghai.insights.dailySeries[2].turns, 3, "Reprojected to hour 02 in Asia/Shanghai");

    // Interval union: 3 parallel agents each active [0, 20s] + tool [20s, 30s] = 30s wall-clock (NOT 90s and NOT 4890s!)
    assert.equal(ovShanghai.insights.timing.activeDurationSec, 30);
    assert.equal(ovShanghai.insights.timing.activeTimeSec, 30);
    assert.equal(ovShanghai.insights.timing.ttftCalls, 3);
    assert.equal(ovShanghai.insights.timing.streamBlocks, 3);
    assert.equal(ovShanghai.insights.timing.toolRuns, 3);

    // AgentSplit & cacheSavedUsd
    assert.deepEqual(ovShanghai.insights.agentSplit.mainTurns, 1);
    assert.deepEqual(ovShanghai.insights.agentSplit.subagentTurns, 2);
    assert.equal(ovShanghai.insights.agentSplit.mainTokens, 101_600);
    assert.equal(ovShanghai.insights.agentSplit.subagentTokens, 111_600);
    assert.ok(ovShanghai.insights.agentSplit.mainCostUsd > 0);
    assert.ok(ovShanghai.insights.agentSplit.subagentCostUsd > 0);
    assert.ok(ovShanghai.kpi.cacheSavedUsd > 0);

    // Context Window Dead-Code Fix: Claude Opus 5.5 session with ctxLimit=0 uses 1,000,000 (10.0% for 100K used), NOT 512,000!
    const sessClaude = computeAnalytics(
      { view: "session", session: rootClaudeId },
      { snapshot: snapUtc, timeZone: "Asia/Shanghai", nowMs, pools: [] }
    );
    assert.equal(sessClaude.session.contextLimit, 1_000_000);
    assert.equal(sessClaude.session.contextUsed, 100_000);
    assert.equal(sessClaude.session.contextPct, 10);

    // Incremental SQLite append without clearing cache + fast refreshTelemetryCache()
    await new Promise((r) => setTimeout(r, 20));
    {
      const db = new DatabaseSync(rootDbPath);
      db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(
        2,
        encodeGenMetaWithTiming({
          uuid: "root-today-2",
          model: "claude-opus-5-5-high",
          inputTokens: 5_000,
          cacheReadTokens: 10_000,
          outputTokens: 500,
          ctxUsed: 15_000,
          ctxLimit: 0,
          ttftSec: 2,
          streamingSec: 8,
        })
      );
      db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(
        4,
        15,
        encodeStep15Timestamp(1, todaySec + 60)
      );
      db.close();
    }
    refreshTelemetryCache();
    const snapIncremental = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      timeZone: "Asia/Shanghai",
      nowMs,
    });
    assert.equal(snapIncremental.allTurns.length, 5, "Incremental SQLite delta query picks up new turn");
  } finally {
    fx.cleanup();
    clearTelemetryCache();
  }
});

test("v3.2: quota burn-rate forecast, all 8 rich pet moods, atomic pet settings, and loopback CORS security", async () => {
  clearTelemetryCache();
  const fx = createTempFixture();
  fs.writeFileSync(path.join(fx.uiDir, "pet.html"), "<html><body>Pet</body></html>", "utf8");

  const nowMs = Date.parse("2026-11-25T10:00:00Z");

  // 1. Quota burn-rate forecast (pro 5h = $45, 25% = $11.25 remaining; neon $5 base * 1.40 = $7/h -> 1.6h < 4h)
  calibrateQuota(
    {
      planTier: "pro",
      pools: {
        gemini: {
          fiveHourRemainingPct: 25, // 25% of $45 = $11.25 remaining
          fiveHourResetInMinutes: 240, // 4h until reset
          weeklyRemainingPct: 80,
          weeklyResetInDays: 5,
        },
      },
    },
    { configDir: fx.configDir, nowMs }
  );

  // Spend $5 raw on neon ($7 quota USD) in last 1h -> burnRateUsdPerHour = $7/h -> estExhaustHours = $11.25 / $7 = 1.6h
  const burnTurns = [
    {
      model: "gemini-4-neon-xhigh",
      createdAtMs: nowMs - 20 * 60_000,
      inputTokens: 2_000_000,
      cacheReadTokens: 0,
      outputTokens: 0,
      totalTokens: 2_000_000,
      costUsd: 5.0,
    },
  ];
  const pools = computeQuotaPools(burnTurns, { configDir: fx.configDir, nowMs });
  const gPool = pools.find((p) => p.id === "gemini");
  const cPool = pools.find((p) => p.id === "claudeGpt");
  assert.equal(gPool.burnRateUsdPerHour, 7);
  assert.equal(gPool.estExhaustHours, 1.6);
  assert.equal(gPool.willExhaustBeforeReset, true);
  assert.equal(cPool.burnRateUsdPerHour, 0);
  assert.equal(cPool.estExhaustHours, null);
  assert.equal(cPool.willExhaustBeforeReset, false);

  // 2. Rich Pet State moods: swarm, tool + isToolBurst, rest (>=45m continuous), high_burn, sleep (>=20m idle)
  const rootId = "d0000000-0000-4000-8000-000000000000";
  const sub1 = "d1111111-1111-4111-8111-111111111111";
  const sub2 = "d2222222-2222-4222-8222-222222222222";
  createSummariesDb(fx.dbPath, [
    {
      conversation_id: rootId,
      title: "Swarm Root",
      status: "CASCADE_RUN_STATUS_RUNNING",
      last_modified_time: new Date(nowMs - 10_000).toISOString(),
    },
    {
      conversation_id: sub1,
      parent_conversation_id: rootId,
      nesting_depth: 1,
      status: "CASCADE_RUN_STATUS_RUNNING",
      last_modified_time: new Date(nowMs - 15_000).toISOString(),
    },
    {
      conversation_id: sub2,
      parent_conversation_id: rootId,
      nesting_depth: 1,
      status: "CASCADE_RUN_STATUS_RUNNING",
      last_modified_time: new Date(nowMs - 25_000).toISOString(),
    },
  ]);
  writeTranscript(fx.brainDir, rootId, [
    {
      step_index: 0,
      type: "PLANNER_RESPONSE",
      created_at: new Date(nowMs - 10_000).toISOString(),
      model: "gemini-4-neon-xhigh",
      input_tokens: 1000,
      output_tokens: 100,
      tool_calls: [{ name: "read_file" }, { name: "grep_search" }, { name: "edit_file" }],
    },
  ]);
  writeTranscript(fx.brainDir, sub1, [
    {
      step_index: 0,
      type: "SYSTEM_MESSAGE",
      created_at: new Date(nowMs - 20_000).toISOString(),
      content: "worker 1",
    },
    {
      step_index: 1,
      type: "PLANNER_RESPONSE",
      created_at: new Date(nowMs - 15_000).toISOString(),
      model: "gemini-3.8-flash-n",
      input_tokens: 500,
      output_tokens: 100,
    },
  ]);
  writeTranscript(fx.brainDir, sub2, [
    {
      step_index: 0,
      type: "SYSTEM_MESSAGE",
      created_at: new Date(nowMs - 30_000).toISOString(),
      content: "worker 2",
    },
    {
      step_index: 1,
      type: "PLANNER_RESPONSE",
      created_at: new Date(nowMs - 25_000).toISOString(),
      model: "gemini-3.8-flash-n",
      input_tokens: 500,
      output_tokens: 100,
    },
  ]);

  const swarmSnap = loadTelemetrySnapshot({ antigravityDir: fx.antigravityDir, configDir: fx.configDir, nowMs });
  const swarmState = computePetState(swarmSnap, [], { nowMs });
  assert.equal(swarmState.pet.mood, "swarm");
  assert.equal(swarmState.pet.activeSubagents, 2);
  assert.equal(swarmState.pet.isToolBurst, true);

  // Continuous 50-minute coding streak between turns -> 'rest'
  clearTelemetryCache();
  const fxRest = createTempFixture();
  try {
    const restId = "e0000000-0000-4000-8000-000000000000";
    createSummariesDb(fxRest.dbPath, [
      {
        conversation_id: restId,
        title: "Deep Focus",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date(nowMs - 3 * 60_000).toISOString(),
      },
    ]);
    const focusRecords = [];
    for (let m = 51; m >= 3; m -= 8) {
      focusRecords.push({
        step_index: focusRecords.length,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - m * 60_000).toISOString(),
        model: "gemini-4-neon-xhigh",
        input_tokens: 1000,
        output_tokens: 200,
      });
    }
    writeTranscript(fxRest.brainDir, restId, focusRecords);
    const restSnap = loadTelemetrySnapshot({ antigravityDir: fxRest.antigravityDir, configDir: fxRest.configDir, nowMs });
    const restState = computePetState(restSnap, [], { configDir: fxRest.configDir, nowMs });
    assert.ok(restState.pet.continuousActiveMinutes >= 45);
    assert.equal(restState.pet.mood, "rest");

    // 25m later with no new turns -> 'sleep'
    const sleepState = computePetState(restSnap, [], { configDir: fxRest.configDir, nowMs: nowMs + 25 * 60_000 });
    assert.equal(sleepState.pet.mood, "sleep");

    // High-burn state between turns (3m after turn, <20% 5h remaining + active burn)
    const highBurnPool = [
      {
        id: "gemini",
        name: "Gemini Models",
        sourceMode: "calibrated",
        burnRateUsdPerHour: 12,
        estExhaustHours: 0.5,
        willExhaustBeforeReset: true,
        fiveHour: { remainingPct: 12, usedTokens: 1000, usedCostUsd: 12 },
        weekly: { remainingPct: 70, usedTokens: 1000, usedCostUsd: 12 },
      },
    ];
    const hbState = computePetState(restSnap, highBurnPool, { nowMs });
    assert.equal(hbState.pet.mood, "high_burn");
    assert.equal(hbState.quota.pools.gemini.burnRateUsdPerHour, 12);
  } finally {
    fxRest.cleanup();
  }

  // 3. Atomic savePetSettings leaves zero .tmp-* files + Loopback CORS enforcement on standalone server
  savePetSettings({ scale: 1.15 }, fx.configDir);
  const leftoverTmp = fs.readdirSync(fx.configDir).filter((f) => f.includes(".tmp-"));
  assert.deepEqual(leftoverTmp, []);

  const server = await startServer({
    port: 0,
    host: "127.0.0.1",
    antigravityDir: fx.antigravityDir,
    configDir: fx.configDir,
    uiDir: fx.uiDir,
    getNowMs: () => nowMs,
  });
  try {
    // Allowed loopback Origin echoes exact origin (never '*')
    const okLoopback = await fetch(`${server.url}/api/health`, {
      headers: { Origin: "http://localhost:5173" },
    });
    assert.equal(okLoopback.status, 200);
    assert.equal(okLoopback.headers.get("access-control-allow-origin"), "http://localhost:5173");

    // Blocked non-loopback Origin (CSRF / data exfiltration protection)
    const blockedOrigin = await fetch(`${server.url}/api/state`, {
      headers: { Origin: "https://evil.example.com" },
    });
    assert.equal(blockedOrigin.status, 403);
    assert.equal(blockedOrigin.headers.get("access-control-allow-origin"), null);

    const blockedPost = await fetch(`${server.url}/api/pet-settings`, {
      method: "POST",
      headers: { Origin: "https://evil.example.com", "Content-Type": "application/json" },
      body: JSON.stringify({ scale: 2.0 }),
    });
    assert.equal(blockedPost.status, 403);
  } finally {
    await server.close();
    fx.cleanup();
    clearTelemetryCache();
  }
});

test("v3.2.1: first-turn-after-reset 5h rollover, parseResetDurationInput official strings, Carbon rate, and edgePeek/restReminder pet settings", () => {
  const fx = createTempFixture();
  try {
    // 1. Verbatim Official View Usage & localized duration string parser
    assert.equal(parseResetDurationInput("3h 6m"), (3 * 3600 + 6 * 60) * 1000);
    assert.equal(parseResetDurationInput("5d 12h"), (5 * 86400 + 12 * 3600) * 1000);
    assert.equal(parseResetDurationInput("2h45m"), (2 * 3600 + 45 * 60) * 1000);
    assert.equal(parseResetDurationInput("45m"), 45 * 60 * 1000);
    assert.equal(parseResetDurationInput("Resets in 5d 20h"), (5 * 86400 + 20 * 3600) * 1000);
    assert.equal(parseResetDurationInput("5天12小时"), (5 * 86400 + 12 * 3600) * 1000);
    assert.equal(parseResetDurationInput("3小时6分钟"), (3 * 3600 + 6 * 60) * 1000);
    assert.equal(parseResetDurationInput("45分钟"), 45 * 60 * 1000);
    assert.equal(parseResetDurationInput("2.5"), 2.5 * 3600 * 1000);
    assert.equal(parseResetDurationInput(1.5), 1.5 * 3600 * 1000);
    assert.equal(parseResetDurationInput("3:06"), (3 * 3600 + 6 * 60) * 1000);
    assert.equal(parseResetDurationInput(""), null);
    assert.equal(parseResetDurationInput("5months"), null);
    assert.equal(parseResetDurationInput(0), null);

    // 2. First-turn-after-reset 5h window rollover (16:47:16 reset -> 16:51:23 first turn -> 21:51:23 end -> 3h 6m at 18:45:00!)
    const calAnchorMs = Date.parse("2026-11-25T08:21:00.000Z"); // 16:21:00+08:00
    const expiredResetMs = Date.parse("2026-11-25T08:47:16.000Z"); // 16:47:16+08:00
    calibrateQuota(
      {
        planTier: "ultra",
        pools: {
          gemini: {
            fiveHourRemainingPct: 12,
            fiveHourResetAt: new Date(expiredResetMs).toISOString(),
            weeklyRemainingPct: 64,
            weeklyResetInText: "5d 16h",
          },
        },
      },
      { configDir: fx.configDir, nowMs: calAnchorMs }
    );

    // Case A: At 16:50:00+08:00 (after 16:47:16 reset, BEFORE any post-reset turn): 100% remaining & waitingForFirstTurn = true
    const preTurnNowMs = Date.parse("2026-11-25T08:50:00.000Z");
    const preTurnPools = computeQuotaPools([], { configDir: fx.configDir, nowMs: preTurnNowMs });
    const gPre = preTurnPools.find((p) => p.id === "gemini");
    assert.equal(gPre.fiveHour.waitingForFirstTurn, true);
    assert.equal(gPre.fiveHour.remainingPct, 100);
    assert.equal(gPre.fiveHour.usedPct, 0);
    assert.equal(gPre.fiveHour.resetInText, "5h 0m");
    assert.equal(gPre.fiveHour.stale, false);

    // Case B: First post-reset turn arrives at 16:51:23+08:00 ($20.00 + $74.00 raw on Carbon = $94 * 0.80 = $75.2 quota USD / $455 = 16.53% -> 83.5% left!)
    const firstTurnMs = Date.parse("2026-11-25T08:51:23.000Z"); // 16:51:23+08:00
    const checkAt1845Ms = Date.parse("2026-11-25T10:45:00.000Z"); // 18:45:00+08:00 -> 21:51:23 - 18:45:00 = 3h 6m 23s -> "3h 6m"
    const postResetTurns = [
      {
        model: "gemini-4-neon-xhigh",
        createdAtMs: Date.parse("2026-11-25T08:30:00.000Z"), // pre-reset turn (16:30+08) must NOT be deducted
        costUsd: 50,
        totalTokens: 1_000_000,
      },
      {
        model: "gemini-4-carbon-high",
        createdAtMs: firstTurnMs, // exact tFirst boundary turn MUST be deducted!
        costUsd: 20.0,
        totalTokens: 1_000_000,
      },
      {
        model: "gemini-4-carbon-high",
        createdAtMs: Date.parse("2026-11-25T09:30:00.000Z"),
        costUsd: 74.0,
        totalTokens: 2_000_000,
      },
    ];
    const activePools = computeQuotaPools(postResetTurns, {
      configDir: fx.configDir,
      nowMs: checkAt1845Ms,
    });
    const gActive = activePools.find((p) => p.id === "gemini");
    assert.equal(gActive.fiveHour.waitingForFirstTurn, false);
    assert.equal(gActive.fiveHour.remainingPct, 83.5); // 100 - (75.2 / 455 * 100) = 83.5%
    assert.equal(gActive.fiveHour.resetAt, new Date(firstTurnMs + 5 * 3600_000).toISOString());
    assert.equal(gActive.fiveHour.resetInText, "3h 6m");

    // Case C: Multi-cycle rollover across idle gap (expired 13:51:23Z, idle until 20:56:09Z -> resetAt = 2026-11-26T01:56:09.000Z, "2h 8m" at 23:48:00Z!)
    const cycle2FirstMs = Date.parse("2026-11-25T20:56:09.000Z"); // 04:56:09+08:00
    const multiCycleTurns = [
      ...postResetTurns,
      {
        model: "gemini-4-hydrogen",
        createdAtMs: cycle2FirstMs,
        costUsd: 10.0,
        totalTokens: 500_000,
      },
    ];
    const cycle2CheckMs = Date.parse("2026-11-25T23:48:00.000Z"); // 07:48:00+08:00 -> 01:56:09Z - 23:48:00Z = 2h 8m 9s -> "2h 8m"
    const gCycle2 = computeQuotaPools(multiCycleTurns, {
      configDir: fx.configDir,
      nowMs: cycle2CheckMs,
    }).find((p) => p.id === "gemini");
    assert.equal(gCycle2.fiveHour.waitingForFirstTurn, false);
    assert.equal(gCycle2.fiveHour.remainingPct, 97.8); // 100 - (10 / 455 * 100) = 97.8%
    assert.equal(gCycle2.fiveHour.resetAt, "2026-11-26T01:56:09.000Z");
    assert.equal(gCycle2.fiveHour.resetInText, "2h 8m");

    // After cycle 2 also expires (+6h later) with no newer turn -> back to waitingForFirstTurn: true, 100%
    const afterCycle2Expired = rollForwardFiveHourWindow(
      multiCycleTurns,
      expiredResetMs,
      cycle2FirstMs + 6 * 3600_000
    );
    assert.equal(afterCycle2Expired.waitingForFirstTurn, true);

    // 3. Gemini 4 Carbon empirical pricing ($6.25 / $50.0 / $0.625)
    const carbonCall = estimateCallCost({
      model: "gemini-4-carbon-high",
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      cacheReadTokens: 4_000_000,
    });
    assert.equal(carbonCall.priced, true);
    // 1 * 6.25 + 0.1 * 50.0 + 4 * 0.625 = 6.25 + 5.0 + 2.5 = $13.75
    assert.ok(Math.abs(carbonCall.costUsd - 13.75) < 1e-9);

    // 4. edgePeekEnabled, edgePeekIdleSec, and restReminderEnabled defaults & clamping in pet-store
    assert.equal(DEFAULT_PET_SETTINGS.edgePeekEnabled, true);
    assert.equal(DEFAULT_PET_SETTINGS.edgePeekIdleSec, 35);
    assert.equal(DEFAULT_PET_SETTINGS.restReminderEnabled, true);

    const savedPet = savePetSettings(
      { edgePeekEnabled: false, edgePeekIdleSec: 9999, restReminderEnabled: false },
      fx.configDir
    );
    assert.equal(savedPet.edgePeekEnabled, false);
    assert.equal(savedPet.edgePeekIdleSec, 600);
    assert.equal(savedPet.restReminderEnabled, false);

    const clampedMinPet = savePetSettings({ edgePeekIdleSec: 1 }, fx.configDir);
    assert.equal(clampedMinPet.edgePeekIdleSec, 5);
    assert.equal(loadPetSettings(fx.configDir).edgePeekEnabled, false);
  } finally {
    fx.cleanup();
  }
});

test("v3.2.3/v3.4.1: gemini-4-hydrogen-tiered-high 0.5x rates and MCP stdio worker_threads hot-reload + clean EOF exit", async () => {
  const tieredCall = estimateCallCost({
    model: "gemini-4-hydrogen-tiered-high",
    inputTokens: 1_000_000,
    outputTokens: 100_000,
    cacheReadTokens: 2_000_000,
  });
  assert.equal(tieredCall.priced, true);
  assert.equal(tieredCall.matchedPrefix, "gemini-4-hydrogen-tiered-high");
  // 1 * 1.0 + 0.1 * 6.0 + 2 * 0.1 = 1.0 + 0.6 + 0.2 = $1.80
  assert.ok(Math.abs(tieredCall.costUsd - 1.8) < 1e-9);

  const fx = createTempFixture();
  let child = null;
  try {
    // Copy plugin/mcp + core into temp fixture to verify worker_threads hot-reload without restarting stdio server
    const tmpCoreDir = path.join(fx.root, "core");
    const tmpMcpDir = path.join(fx.root, "mcp");
    fs.cpSync(path.join(PROJECT_ROOT, "core"), tmpCoreDir, { recursive: true });
    fs.cpSync(path.join(PROJECT_ROOT, "plugin", "mcp"), tmpMcpDir, { recursive: true });

    const rootId = "f1111111-1111-4111-8111-111111111111";
    const nowIso = new Date().toISOString();
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: rootId,
        title: "MCP Worker Test",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: nowIso,
      },
    ]);
    writeTranscript(fx.brainDir, rootId, [
      {
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: nowIso,
        model: "gemini-4-hydrogen-tiered-high",
        input_tokens: 1_000_000,
        cache_read_tokens: 0,
        output_tokens: 0,
      },
    ]);

    child = spawn(process.execPath, ["--no-warnings", path.join(tmpMcpDir, "server.mjs")], {
      env: {
        ...process.env,
        GEMIPULSE_CONFIG_DIR: fx.configDir,
        GEMIPULSE_ANTIGRAVITY_DIR: fx.antigravityDir,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const responses = new Map();
    const waiters = new Map();
    let buf = "";
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        responses.set(msg.id, msg);
        const w = waiters.get(msg.id);
        if (w) {
          waiters.delete(msg.id);
          w(msg);
        }
      }
    });

    const sendRpc = (id, method, params = {}) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`RPC ${method} (#${id}) timed out`)), 10_000);
        waiters.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });

    const initRes = await sendRpc(1, "initialize", { protocolVersion: "2025-03-26" });
    assert.equal(initRes.result.serverInfo.name, "gemipulse");
    assert.equal(initRes.result.serverInfo.version, "3.6.0");

    const call1 = await sendRpc(2, "tools/call", { name: "get_usage_analytics", arguments: { range: "all" } });
    assert.equal(call1.result.structuredContent.kpi.estimatedCostUsd, 1);

    // Mutate temp core/pricing.mjs on disk and ensure next tools/call picks it up via fresh Worker!
    const tmpPricingPath = path.join(tmpCoreDir, "pricing.mjs");
    const origPricing = fs.readFileSync(tmpPricingPath, "utf8");
    await new Promise((r) => setTimeout(r, 20));
    fs.writeFileSync(
      tmpPricingPath,
      origPricing.replace(
        '"gemini-4-hydrogen-tiered-high": Object.freeze({ input: 1.0, output: 6.0, cacheRead: 0.1 })',
        '"gemini-4-hydrogen-tiered-high": Object.freeze({ input: 8.0, output: 6.0, cacheRead: 0.1 })'
      ),
      "utf8"
    );

    const call2 = await sendRpc(3, "tools/call", { name: "get_usage_analytics", arguments: { range: "all", refresh: true } });
    assert.equal(call2.result.structuredContent.kpi.estimatedCostUsd, 8);

    // Closing stdin must let MCP server & worker exit cleanly without hanging
    const exitCode = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("MCP server failed to exit on stdin EOF")), 5_000);
      child.once("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
      child.stdin.end();
    });
    assert.equal(exitCode, 0);
  } finally {
    if (child && child.exitCode === null) {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
    fx.cleanup();
  }
});

test("v3.3.0/v3.4.1: pricing.mjs PRICING_VERSION, flat hydrogen/neon >200K, tiered hydrogen 0.5x calibrated, explicit longContext override", () => {
  assert.equal(PRICING_VERSION, "3.4.1");
  assert.equal(LONG_CONTEXT_THRESHOLD_TOKENS, 200_000);
  assert.equal(DEFAULT_PRICING_TABLE["gemini-4-hydrogen"].longContext, undefined);
  assert.equal(DEFAULT_PRICING_TABLE["gemini-4-neon"].longContext, undefined);
  assert.equal(DEFAULT_PRICING_TABLE["gemini-pro-orchestrator-neon"].longContext, undefined);
  assert.deepEqual(DEFAULT_PRICING_TABLE["gemini-4-hydrogen-tiered-high"], {
    input: 1.0,
    output: 6.0,
    cacheRead: 0.1,
  });
  assert.deepEqual(DEFAULT_PRICING_TABLE["gemini-4-hydrogen-tiered-medium"], {
    input: 0.75,
    output: 4.5,
    cacheRead: 0.075,
  });

  // Hydrogen stays flat at >200K (2.0 / 12.0 / 0.2)
  const hydroOver200k = estimateCallCost({
    model: "gemini-4-hydrogen",
    inputTokens: 50_001,
    cacheReadTokens: 150_000,
    outputTokens: 10_000,
  });
  const expectedHydroOver = (50_001 * 2.0 + 150_000 * 0.2 + 10_000 * 12.0) / 1_000_000;
  assert.ok(Math.abs(hydroOver200k.costUsd - expectedHydroOver) < 1e-9);

  // Neon stays flat at >200K (2.5 / 15.0 / 0.25)
  const neonOver = estimateCallCost({
    model: "gemini-4-neon-xhigh",
    inputTokens: 200_001,
    cacheReadTokens: 0,
    outputTokens: 10_000,
  });
  const expectedNeonOver = (200_001 * 2.5 + 10_000 * 15.0) / 1_000_000;
  assert.ok(Math.abs(neonOver.costUsd - expectedNeonOver) < 1e-9);

  // Explicit longContext in custom pricing table still triggers above 200K
  const customTable = {
    "custom-lc": {
      input: 1.0,
      output: 5.0,
      cacheRead: 0.1,
      longContext: { input: 2.0, output: 10.0, cacheRead: 0.2 },
    },
  };
  const lcUnder = estimateCallCost(
    { model: "custom-lc", inputTokens: 100_000, cacheReadTokens: 100_000, outputTokens: 10_000 },
    customTable
  );
  assert.ok(Math.abs(lcUnder.costUsd - (0.1 * 1 + 0.1 * 0.1 + 0.01 * 5)) < 1e-9);
  const lcOver = estimateCallCost(
    { model: "custom-lc", inputTokens: 100_001, cacheReadTokens: 100_000, outputTokens: 10_000 },
    customTable
  );
  assert.ok(Math.abs(lcOver.costUsd - ((100_001 * 2 + 100_000 * 0.2 + 10_000 * 10) / 1e6)) < 1e-9);
});

test("v3.3.0: quota.mjs Ultra $200/$800, legacy 204 auto-migration, parseOfficialUsageText, runway OLS, hysteresis, alerts & rawText calibration", () => {
  const fx = createTempFixture();
  try {
    const nowMs = Date.parse("2026-11-26T04:00:00.000Z");

    // 1. Ultra 20x Gemini preset $455/$1110 & legacy 204/200/800/400/1350 auto-migration
    assert.equal(PLAN_TIER_USD_PRESETS.ultra.gemini.fiveHourBudgetUsd, 455);
    assert.equal(PLAN_TIER_USD_PRESETS.ultra.gemini.weeklyBudgetUsd, 1110);
    assert.equal(PLAN_TIER_USD_PRESETS.ultra5x.gemini.fiveHourBudgetUsd, 147);
    assert.equal(PLAN_TIER_USD_PRESETS.ultra5x.gemini.weeklyBudgetUsd, 635);
    assert.equal(LEGACY_DEFAULT_USD_BUDGETS.has(204), true);
    assert.equal(LEGACY_DEFAULT_USD_BUDGETS.has(200), true);
    assert.equal(LEGACY_DEFAULT_USD_BUDGETS.has(800), true);
    assert.equal(LEGACY_DEFAULT_USD_BUDGETS.has(400), true);
    assert.equal(LEGACY_DEFAULT_USD_BUDGETS.has(1350), true);

    fs.writeFileSync(
      path.join(fx.configDir, "quota_config.json"),
      JSON.stringify({
        version: 1,
        planTier: "ultra",
        pools: {
          gemini: {
            mode: "calibrated",
            fiveHour: { budgetUsd: 204, remainingPct: 75, anchorAt: new Date(nowMs).toISOString(), resetAt: new Date(nowMs + 3600_000).toISOString() },
            weekly: { budgetUsd: 800, remainingPct: 80, anchorAt: new Date(nowMs).toISOString(), resetAt: new Date(nowMs + 86400_000).toISOString() },
          },
        },
      }),
      "utf8"
    );
    const migratedCfg = loadQuotaConfig(fx.configDir);
    assert.equal(migratedCfg.pools.gemini.fiveHour.budgetUsd, 455);
    assert.equal(migratedCfg.pools.gemini.weekly.budgetUsd, 1110);
    assert.equal(migratedCfg.pools.gemini.fiveHour.budgetSource, "preset");
    assert.equal(migratedCfg.pools.gemini.fiveHour.customBudgetUsd, false);

    // 2. parseOfficialUsageText: EN + ZH + 100% no-reset-line + multi-pool + % used
    const enMulti = parseOfficialUsageText(
      [
        "Gemini Models",
        "5h limit",
        "78% left",
        "Resets in 2h 45m",
        "Weekly limit",
        "100% remaining",
        "Claude and GPT models",
        "5h limit",
        "40% used",
        "Resets in 45m",
        "Weekly limit",
        "62.5% left",
        "Resets in 4d 12h",
      ].join("\n"),
      nowMs
    );
    assert.equal(enMulti.ok, true);
    assert.equal(enMulti.parsedCount, 4);
    assert.equal(enMulti.pools.gemini.fiveHour.remainingPct, 78);
    assert.equal(enMulti.pools.gemini.fiveHour.resetInText, "2h 45m");
    assert.equal(enMulti.pools.gemini.weekly.remainingPct, 100);
    assert.equal(enMulti.pools.gemini.weekly.resetAt, null);
    assert.equal(enMulti.pools.claude_gpt.fiveHour.remainingPct, 60);
    assert.equal(enMulti.pools.claude_gpt.fiveHour.resetInText, "45m");
    assert.equal(enMulti.pools.claude_gpt.weekly.remainingPct, 62.5);
    assert.equal(enMulti.pools.claude_gpt.weekly.resetInText, "4d 12h");

    const zhText = parseOfficialUsageText(
      [
        "Gemini 模型",
        "5小时限额",
        "剩余 85%",
        "3小时20分钟后重置",
        "每周限额",
        "已用 15%",
        "5天12小时后重置",
      ].join("\n"),
      nowMs
    );
    assert.equal(zhText.ok, true);
    assert.equal(zhText.parsedCount, 2);
    assert.equal(zhText.pools.gemini.fiveHour.remainingPct, 85);
    assert.equal(zhText.pools.gemini.fiveHour.resetInText, "3h 20m");
    assert.equal(zhText.pools.gemini.weekly.remainingPct, 85);
    assert.equal(zhText.pools.gemini.weekly.resetInText, "5d 12h");

    const ocrTwoCol = parseOfficialUsageText(
      [
        "Usage",
        "Gemini Models",
        "Weekly limit",
        "Resets in 4d 18h",
        "5h limit",
        "Resets in 4h 51m",
        "92% left",
        "98% left",
        "Claude and GPT models",
        "Weekly limitResets in ód 23h",
        "5h limit",
        "81% left",
        "62% left",
        "Resets in 4h 11m",
      ].join("\n"),
      nowMs
    );
    assert.equal(ocrTwoCol.ok, true);
    assert.equal(ocrTwoCol.parsedCount, 4);
    assert.equal(ocrTwoCol.warnings.length, 0);
    assert.equal(ocrTwoCol.pools.gemini.weekly.remainingPct, 92);
    assert.equal(ocrTwoCol.pools.gemini.weekly.resetInText, "4d 18h");
    assert.equal(ocrTwoCol.pools.gemini.fiveHour.remainingPct, 98);
    assert.equal(ocrTwoCol.pools.gemini.fiveHour.resetInText, "4h 51m");
    assert.equal(ocrTwoCol.pools.claude_gpt.weekly.remainingPct, 81);
    assert.equal(ocrTwoCol.pools.claude_gpt.weekly.resetInText, "6d 23h");
    assert.equal(ocrTwoCol.pools.claude_gpt.fiveHour.remainingPct, 62);
    assert.equal(ocrTwoCol.pools.claude_gpt.fiveHour.resetInText, "4h 11m");

    assert.equal(parseOfficialUsageText("", nowMs).ok, false);
    assert.equal(parseOfficialUsageText("random unrelated text", nowMs).ok, false);

    // 3. computeRunwayRegression: <3 pts / <0.5h / R² < 0.4 -> Stable; steady burn -> reliable ETA; cycle-cut
    assert.equal(
      computeRunwayRegression([
        { tMs: nowMs, pct: 90 },
        { tMs: nowMs + 3600_000, pct: 80 },
      ]).reliable,
      false
    );
    assert.equal(
      computeRunwayRegression([
        { tMs: nowMs, pct: 90 },
        { tMs: nowMs + 600_000, pct: 85 },
        { tMs: nowMs + 1200_000, pct: 80 },
      ]).label,
      "Stable"
    );
    assert.equal(
      computeRunwayRegression([
        { tMs: nowMs, pct: 80 },
        { tMs: nowMs + 1800_000, pct: 90 },
        { tMs: nowMs + 3600_000, pct: 75 },
        { tMs: nowMs + 5400_000, pct: 85 },
      ]).reliable,
      false
    );

    // Cycle-cut jumps from 10% -> 100%, then burns steadily at 20 pp/h from 100% -> 60% over 2h -> ETA = 3.0h
    const steady = computeRunwayRegression([
      { tMs: nowMs - 3 * 3600_000, pct: 40 },
      { tMs: nowMs - 2.5 * 3600_000, pct: 10 },
      { tMs: nowMs - 2 * 3600_000, pct: 100 }, // cycle-cut starts here!
      { tMs: nowMs - 1 * 3600_000, pct: 80 },
      { tMs: nowMs, pct: 60 },
    ]);
    assert.equal(steady.reliable, true);
    assert.equal(steady.sampleCount, 3);
    assert.equal(steady.burnRatePpPerHour, 20);
    assert.equal(steady.etaHours, 3);
    assert.ok(steady.rSquared >= 0.999);

    // 4. applyDisplayHysteresis: 1% deadband + exact 0/100 boundaries
    assert.equal(applyDisplayHysteresis(79.4, 80, 1), 80);
    assert.equal(applyDisplayHysteresis(78.5, 80, 1), 78.5);
    assert.equal(applyDisplayHysteresis(0, 0.5, 1), 0);
    assert.equal(applyDisplayHysteresis(100, 99.5, 1), 100);

    // 5. evaluatePoolAlert: 5pt hysteresis + 30m cooldown
    const a1 = evaluatePoolAlert({ usedPct: 82 }, {}, { thresholdUsedPct: 80, hysteresisPct: 5, cooldownMs: 30 * 60_000, nowMs });
    assert.equal(a1.active, true);
    assert.equal(a1.triggered, true);
    // Still inside hysteresis band (77% >= 75%) -> remains active, does not re-trigger
    const a2 = evaluatePoolAlert({ usedPct: 77 }, a1.nextState, { thresholdUsedPct: 80, hysteresisPct: 5, cooldownMs: 30 * 60_000, nowMs: nowMs + 5 * 60_000 });
    assert.equal(a2.active, true);
    assert.equal(a2.triggered, false);
    // Drops below re-arm threshold (74% < 75%) -> disarms
    const a3 = evaluatePoolAlert({ usedPct: 74 }, a2.nextState, { thresholdUsedPct: 80, hysteresisPct: 5, cooldownMs: 30 * 60_000, nowMs: nowMs + 10 * 60_000 });
    assert.equal(a3.active, false);
    assert.equal(a3.triggered, false);
    // Spikes back to 85% within 30m cooldown -> active=true, triggered=false
    const a4 = evaluatePoolAlert({ usedPct: 85 }, a3.nextState, { thresholdUsedPct: 80, hysteresisPct: 5, cooldownMs: 30 * 60_000, nowMs: nowMs + 20 * 60_000 });
    assert.equal(a4.active, true);
    assert.equal(a4.triggered, false);
    // Disarms again, then spikes after 30m cooldown -> triggered=true
    const a5 = evaluatePoolAlert({ usedPct: 70 }, a4.nextState, { thresholdUsedPct: 80, hysteresisPct: 5, cooldownMs: 30 * 60_000, nowMs: nowMs + 25 * 60_000 });
    const a6 = evaluatePoolAlert({ usedPct: 86 }, a5.nextState, { thresholdUsedPct: 80, hysteresisPct: 5, cooldownMs: 30 * 60_000, nowMs: nowMs + 35 * 60_000 });
    assert.equal(a6.active, true);
    assert.equal(a6.triggered, true);

    // 6. calibrateQuota({ rawText }) + computeQuotaPools trustMeta & runway
    const calRes = calibrateQuota(
      {
        rawText: "Gemini Models\n5h limit\n72% left\nResets in 3h 10m\nWeekly limit\n91% left\nResets in 5d 2h",
      },
      { configDir: fx.configDir, nowMs }
    );
    assert.equal(calRes.parsed.ok, true);
    const pools = computeQuotaPools([], { configDir: fx.configDir, nowMs });
    const gPool = pools.find((p) => p.id === "gemini");
    assert.equal(gPool.sourceMode, "calibrated");
    assert.equal(gPool.fiveHour.remainingPct, 72);
    assert.equal(gPool.weekly.remainingPct, 91);
    assert.equal(gPool.trustMeta.mode, "local_estimate");
    assert.equal(gPool.trustMeta.tolerancePp, 2);
    assert.ok(gPool.fiveHour.runway && typeof gPool.fiveHour.runway.reliable === "boolean");
  } finally {
    fx.cleanup();
  }
});

test("v3.3.0: conv-db.mjs getConvDbHealth(), midnight cache rollover invalidation, and immutable fallback resilience", () => {
  clearConvDbCache();
  const fx = createTempFixture();
  try {
    const convDir = path.join(fx.antigravityDir, "conversations");
    fs.mkdirSync(convDir, { recursive: true });
    const convId = "99999999-9999-4999-8999-999999999999";
    const dbPath = path.join(convDir, `${convId}.db`);

    const db = new DatabaseSync(dbPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
    `);
    db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(
      0,
      encodeGenMeta({ uuid: "conv-health-1", model: "gemini-4-hydrogen", inputTokens: 1000, outputTokens: 200 })
    );
    db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(
      0,
      15,
      encodeStep15Timestamp(1, Math.floor(Date.parse("2026-11-26T02:00:00Z") / 1000))
    );
    db.close();

    assert.match(getLocalYmd(Date.parse("2026-11-26T04:00:00Z")), /^\d{4}-\d{2}-\d{2}$/);
    const firstRead = readConversationDbCalls(dbPath);
    assert.equal(firstRead.calls.length, 1);

    const healthNormal = getConvDbHealth();
    assert.equal(healthNormal.totalDbs, 1);
    assert.equal(healthNormal.openedNormal, 1);
    assert.equal(healthNormal.failedDbs, 0);
    assert.equal(healthNormal.cacheDate, getLocalYmd());

    // Simulate midnight date rollover via Date.prototype.getDate override? Even cleaner: verify read on a WAL DB in a read-only dir triggers ?mode=ro&immutable=1 fallback!
    const roDir = path.join(fx.root, "ro_conv");
    fs.mkdirSync(roDir, { recursive: true });
    const roDbPath = path.join(roDir, "88888888-8888-4888-8888-888888888888.db");
    const roDb = new DatabaseSync(roDbPath);
    roDb.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
    `);
    roDb.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(
      0,
      encodeGenMeta({ uuid: "ro-imm-1", model: "gemini-4-neon", inputTokens: 500, outputTokens: 100 })
    );
    roDb.close();
    // Remove -shm/-wal if any and chmod dir read-only so WAL shm creation cannot write -> forces immutable=1 fallback
    fs.rmSync(`${roDbPath}-shm`, { force: true });
    fs.rmSync(`${roDbPath}-wal`, { force: true });
    fs.chmodSync(roDbPath, 0o444);
    fs.chmodSync(roDir, 0o555);
    try {
      const roEntry = readConversationDbCalls(roDbPath);
      assert.ok(roEntry && roEntry.calls.length === 1);
      const hAfter = getConvDbHealth();
      assert.equal(hAfter.totalDbs, 2);
      assert.ok(hAfter.openedNormal + hAfter.openedImmutableFallback === 2);
    } finally {
      fs.chmodSync(roDir, 0o755);
      fs.chmodSync(roDbPath, 0o644);
    }

    // Corrupt non-SQLite file increments failedDbs and records lastError without crashing
    const badPath = path.join(convDir, "bad-corrupt.db");
    fs.writeFileSync(badPath, "not a sqlite file", "utf8");
    const badEntry = readConversationDbCalls(badPath);
    assert.equal(badEntry, null);
    const hFail = getConvDbHealth();
    assert.equal(hFail.failedDbs, 1);
    assert.ok(hFail.lastError && hFail.lastError.dbPath === badPath);

    // Midnight rollover invalidation: mock Date.prototype.getDate temporarily to simulate next day
    const origGetDate = Date.prototype.getDate;
    try {
      Date.prototype.getDate = function () {
        const d = origGetDate.call(this);
        return d === 28 ? 1 : d + 1;
      };
      const rolledRead = readConversationDbCalls(dbPath);
      assert.equal(rolledRead.calls.length, 1);
      assert.equal(getConvDbHealth().cacheDate, getLocalYmd());
    } finally {
      Date.prototype.getDate = origGetDate;
    }
  } finally {
    fx.cleanup();
    clearConvDbCache();
  }
});

test("v3.3.0: export-xlsx.mjs formula sanitization, Markdown report, BOM CSV, and valid OOXML XLSX buffer", () => {
  assert.equal(sanitizeFormulaCell("=SUM(A1:A2)"), "'=SUM(A1:A2)");
  assert.equal(sanitizeFormulaCell("+cmd|' /C calc'!A0"), "'+cmd|' /C calc'!A0");
  assert.equal(sanitizeFormulaCell("-1+1"), "'-1+1");
  assert.equal(sanitizeFormulaCell("@SUM(1,2)"), "'@SUM(1,2)");
  assert.equal(sanitizeFormulaCell("\t=1"), "'\t=1");
  assert.equal(sanitizeFormulaCell("\r=1"), "'\r=1");
  assert.equal(sanitizeFormulaCell("safe text"), "safe text");
  assert.equal(sanitizeFormulaCell(42), 42);
  assert.equal(sanitizeFormulaCell(null), "");

  const md = buildMarkdownReport(
    {
      range: "today",
      dateRange: { start: "2026-11-26", end: "2026-11-26" },
      kpi: { totalTokens: 50000, inputTokens: 10000, cacheReadTokens: 35000, outputTokens: 5000, estimatedCostUsd: 0.25, cacheSavedUsd: 0.75, cacheHitRate: 0.777, totalTurns: 5, mainTurns: 3, subagentTurns: 2, sessionCount: 2, avgPerTurn: 10000 },
      models: [{ model: "gemini-4-neon", modelDisplay: "Gemini 4 Neon", poolName: "Gemini Models", turns: 5, totalTokens: 50000, sharePct: 100, cacheHitRate: 0.777, estimatedCostUsd: 0.25 }],
      pools: [],
    },
    { generatedAt: "2026-11-26T04:00:00.000Z" }
  );
  assert.match(md, /# GemiPulse Telemetry Summary/);
  assert.match(md, /## 2\. Cache ROI/);
  assert.match(md, /Gemini 4 Neon/);

  const csv = buildSafeCsv(
    [
      { name: '=HYPERLINK("http://evil")', note: 'hello, "world"', amount: 12.5 },
      { name: "+123", note: "ok", amount: 99 },
    ],
    [
      { key: "name", label: "Name" },
      { key: "note", label: "Note" },
      { key: "amount", label: "Amount" },
    ]
  );
  assert.equal(csv.charCodeAt(0), 0xfeff, "CSV starts with UTF-8 BOM");
  assert.match(csv, /"'=HYPERLINK\(""http:\/\/evil""\)"/);
  assert.match(csv, /"hello, ""world"""/);
  assert.match(csv, /\r\n'\+123,ok,99\r\n/);

  const xlsxBuf = buildSafeXlsxBuffer([
    {
      name: "Overview/Bad:Chars*LongSheetNameExceeding31Chars",
      columns: [
        { key: "label", label: "Label" },
        { key: "val", label: "Value" },
      ],
      rows: [
        { label: "=1+1", val: 12345 },
        { label: "@ALERT", val: 3.1415 },
      ],
    },
  ]);
  assert.ok(Buffer.isBuffer(xlsxBuf));
  // Valid ZIP PK\x03\x04 local header and PK\x05\x06 EOCD
  assert.equal(xlsxBuf.readUInt32LE(0), 0x04034b50);
  assert.ok(xlsxBuf.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06])));
  const xlsxAscii = xlsxBuf.toString("utf8");
  assert.match(xlsxAscii, /t="inlineStr"><is><t>&apos;=1\+1<\/t><\/is>/);
  assert.match(xlsxAscii, /t="inlineStr"><is><t>&apos;@ALERT<\/t><\/is>/);
  assert.match(xlsxAscii, /t="n"><v>12345<\/v>/);
  assert.match(xlsxAscii, /\[Content_Types\]\.xml/);
  assert.match(xlsxAscii, /xl\/worksheets\/sheet1\.xml/);
});

test("v3.3.0: loess.mjs computeLoessCurve (OLS fallback, tri-cube CI, n>200 grid) & computeMultiModelLoess", () => {
  assert.equal(computeLoessCurve([]).ok, false);
  assert.equal(computeLoessCurve([{ x: 100, y: 2 }]).method, "constant");

  // OLS fallback for n <= 5
  const ols = computeLoessCurve([
    { x: 1000, y: 1.0 },
    { x: 2000, y: 2.0 },
    { x: 3000, y: 3.1 },
    { x: 4000, y: 3.9 },
  ]);
  assert.equal(ols.ok, true);
  assert.equal(ols.method, "ols");
  assert.ok(ols.curve.length >= 8);
  assert.ok(ols.curve.every((p) => p.ciLow <= p.y && p.y <= p.ciHigh));

  // Standard LOESS for 6 <= n <= 200
  const pts20 = Array.from({ length: 20 }, (_, i) => ({
    x: (i + 1) * 5000,
    y: 0.5 + i * 0.15 + (i % 2 === 0 ? 0.1 : -0.1),
  }));
  const fit20 = computeLoessCurve(pts20, { span: 0.5, minVal: 0 });
  assert.equal(fit20.ok, true);
  assert.equal(fit20.method, "loess");
  assert.ok(fit20.curve.every((p) => p.ciLow >= 0 && p.ciLow <= p.y && p.y <= p.ciHigh));

  // Grid interpolation fast path for n > 200
  const pts250 = Array.from({ length: 250 }, (_, i) => ({
    x: (i + 1) * 1000,
    y: 1.0 + Math.sin(i / 25) * 0.4 + i * 0.01,
  }));
  const fit250 = computeLoessCurve(pts250, { span: 0.4, gridSize: 48, minVal: 0 });
  assert.equal(fit250.ok, true);
  assert.equal(fit250.method, "loess_grid");
  assert.equal(fit250.curve.length, 48);
  assert.equal(fit250.points.length, 250);

  // computeMultiModelLoess extracts ttftVsContext, tpsVsContext, costVsContext
  const turns = Array.from({ length: 10 }, (_, i) => ({
    model: "gemini-4-neon-xhigh",
    inputTokens: 10_000 * (i + 1),
    cacheReadTokens: 20_000 * (i + 1),
    outputTokens: 500,
    ttftSec: 1.0 + i * 0.2,
    streamingSec: 5.0 + i * 0.5,
    costUsd: 0.05 * (i + 1),
    priced: true,
  }));
  const multi = computeMultiModelLoess(turns);
  assert.equal(multi.totalValidTurns, 10);
  assert.equal(multi.metrics.ttftVsContext.models.length, 1);
  assert.equal(multi.metrics.tpsVsContext.models.length, 1);
  assert.equal(multi.metrics.costVsContext.models.length, 1);
  assert.equal(multi.metrics.ttftVsContext.models[0].model, "gemini-4-neon-xhigh");
});

test("v3.3.0: brain-stats.mjs strictly read-only scanBrainStorage & validateBrainRevealPath security", () => {
  const fx = createTempFixture();
  try {
    const s1 = path.join(fx.brainDir, "11111111-1111-4111-8111-111111111111");
    fs.mkdirSync(path.join(s1, ".system_generated", "logs"), { recursive: true });
    fs.mkdirSync(path.join(s1, "scratch"), { recursive: true });
    fs.mkdirSync(path.join(s1, ".user_uploaded"), { recursive: true });
    fs.writeFileSync(path.join(s1, "task.md"), "# Implement v3.3.0 Telemetry\n- item 1\n", "utf8");
    fs.writeFileSync(path.join(s1, ".system_generated", "logs", "transcript.jsonl"), "x".repeat(4096), "utf8");
    fs.writeFileSync(path.join(s1, "scratch", "tmp.txt"), "y".repeat(2048), "utf8");
    fs.writeFileSync(path.join(s1, ".user_uploaded", "img.bin"), "z".repeat(1024), "utf8");

    const scan = scanBrainStorage({ brainDir: fx.brainDir, thresholdBytes: 4000 });
    assert.equal(scan.ok, true);
    assert.equal(scan.dirCount, 1);
    assert.equal(scan.overThreshold, true);
    assert.equal(scan.breakdown.logsBytes, 4096);
    assert.equal(scan.breakdown.scratchBytes, 2048);
    assert.equal(scan.breakdown.uploadsBytes, 1024);
    assert.ok(scan.breakdown.artifactsBytes > 0);
    assert.equal(scan.topSessions[0].title, "Implement v3.3.0 Telemetry");

    // Path reveal validation
    const okReveal = validateBrainRevealPath(path.join(s1, "task.md"), fx.brainDir);
    assert.equal(okReveal.ok, true);
    assert.equal(validateBrainRevealPath(fx.brainDir, fx.brainDir).ok, false);
    assert.equal(validateBrainRevealPath(path.join(fx.brainDir, "..", "config"), fx.brainDir).ok, false);
    assert.equal(validateBrainRevealPath("/etc/hosts", fx.brainDir).ok, false);
    assert.equal(validateBrainRevealPath("", fx.brainDir).ok, false);

    // Symlink escaping brainDir is rejected by realpathSync containment
    const outsideFile = path.join(fx.root, "outside-secret.txt");
    fs.writeFileSync(outsideFile, "secret", "utf8");
    const escapeLink = path.join(s1, "escape.txt");
    fs.symlinkSync(outsideFile, escapeLink);
    assert.equal(validateBrainRevealPath(escapeLink, fx.brainDir).ok, false);
  } finally {
    fx.cleanup();
  }
});

test("v3.3.0: pet-store.mjs opacity, privacyBlur, uiScale, alert settings clamping & persistence", () => {
  const fx = createTempFixture();
  try {
    const def = loadPetSettings(fx.configDir);
    assert.equal(def.opacity, 1.0);
    assert.equal(def.privacyBlur, false);
    assert.equal(def.uiScale, 1.0);
    assert.equal(def.alertUsedThresholdPct, 80);
    assert.equal(def.alertEnabled, true);
    assert.equal(def.alertCooldownMin, 30);

    // Out-of-bounds values clamp cleanly
    const high = savePetSettings(
      {
        opacity: 5.0,
        privacyBlur: true,
        uiScale: 9.0,
        alertUsedThresholdPct: 120,
        alertEnabled: false,
        alertCooldownMin: 999,
      },
      fx.configDir
    );
    assert.equal(high.opacity, 1.0);
    assert.equal(high.privacyBlur, true);
    assert.equal(high.uiScale, 1.25);
    assert.equal(high.alertUsedThresholdPct, 98);
    assert.equal(high.alertEnabled, false);
    assert.equal(high.alertCooldownMin, 180);

    const low = savePetSettings(
      {
        opacity: 0.05,
        uiScale: 0.2,
        alertUsedThresholdPct: 10,
        alertCooldownMin: 1,
      },
      fx.configDir
    );
    assert.equal(low.opacity, 0.35);
    assert.equal(low.uiScale, 0.85);
    assert.equal(low.alertUsedThresholdPct, 50);
    assert.equal(low.alertCooldownMin, 5);

    const reloaded = loadPetSettings(fx.configDir);
    assert.equal(reloaded.opacity, 0.35);
    assert.equal(reloaded.privacyBlur, true);
    assert.equal(reloaded.uiScale, 0.85);
    assert.equal(reloaded.alertUsedThresholdPct, 50);
    assert.equal(reloaded.alertEnabled, false);
    assert.equal(reloaded.alertCooldownMin, 5);
  } finally {
    fx.cleanup();
  }
});

test("v3.3.0: telemetry, HTTP routes (/brain-stats, /reveal-path, /doctor, /quota/parse, /export, /settings/backup+import), MCP 3.3.0 & bundle integrity", async () => {
  clearTelemetryCache();
  resetAlertState();
  const fx = createTempFixture();
  const tz = "Asia/Shanghai";
  const nowMs = Date.parse("2026-11-26T04:00:00.000Z"); // 12:00+08:00
  fs.writeFileSync(path.join(fx.uiDir, "pet.html"), "<html><body>Pet</body></html>", "utf8");
  fs.writeFileSync(path.join(fx.uiDir, "modal.html"), "<html><body>Modal</body></html>", "utf8");

  let server = null;
  let mcpChild = null;
  try {
    const appConvId = "aa111111-1111-4111-8111-111111111111";
    const ideConvId = "bb222222-2222-4222-8222-222222222222";
    const convDir = path.join(fx.antigravityDir, "conversations");
    fs.mkdirSync(convDir, { recursive: true });

    createSummariesDb(fx.dbPath, [
      {
        conversation_id: appConvId,
        title: "App Client Session",
        source: "CONVERSATION_SOURCE_DESKTOP_APP",
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: "2026-11-26 03:59:30+00:00",
      },
      {
        conversation_id: ideConvId,
        title: "IDE Client Session",
        source: "CONVERSATION_SOURCE_IDE",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: "2026-11-26 03:50:00+00:00",
      },
    ]);

    assert.equal(normalizeClientSource("CONVERSATION_SOURCE_DESKTOP_APP"), "app");
    assert.equal(normalizeClientSource("CONVERSATION_SOURCE_IDE"), "ide");
    assert.equal(normalizeClientSource("CONVERSATION_SOURCE_CLI"), "cli");

    // Populate appConvId with slow_ttft (>15s), low_cache (<20%), high_cost (>=$0.50) turns
    const dbApp = new DatabaseSync(path.join(convDir, `${appConvId}.db`));
    dbApp.exec(`
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
    `);
    const insGm = dbApp.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)");
    const insStep = dbApp.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)");
    const baseSec = Math.floor(Date.parse("2026-11-26T03:30:00Z") / 1000);
    for (let i = 0; i < 6; i++) {
      insGm.run(
        i,
        encodeGenMetaWithTiming({
          uuid: `app-step-${i}`,
          model: "gemini-4-neon-xhigh",
          inputTokens: i === 0 ? 300_000 : 10_000 * (i + 1),
          cacheReadTokens: i === 0 ? 10_000 : 80_000,
          outputTokens: 500,
          ctxUsed: 90_000,
          ctxLimit: 1_000_000,
          ttftSec: i === 0 ? 18 : 2,
          streamingSec: 5,
        })
      );
      insStep.run(i, 15, encodeStep15Timestamp(1, baseSec + i * 180));
    }
    dbApp.close();

    // Also create a task.md inside brainDir for brain-stats
    fs.mkdirSync(path.join(fx.brainDir, appConvId), { recursive: true });
    fs.writeFileSync(path.join(fx.brainDir, appConvId, "task.md"), "# App Session Task\n", "utf8");

    writeTranscript(fx.brainDir, ideConvId, [
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: "2026-11-26T03:49:00Z",
        content: "<USER_REQUEST>IDE task in /Users/wulp/wulp-design/gemipulse</USER_REQUEST>",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-26T03:50:00Z",
        model: "claude-opus-5-5-high",
        input_tokens: 10_000,
        cache_read_tokens: 90_000,
        output_tokens: 1_000,
        tool_calls: [{ name: "read_file", args: { Path: "/Users/wulp/wulp-design/gemipulse/README.md" } }],
      },
    ]);

    const snapshot = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      timeZone: tz,
      nowMs,
    });
    const pools = computeQuotaPools(snapshot.allTurns, { configDir: fx.configDir, nowMs });

    const ovAll = computeAnalytics(
      { view: "overview", range: "today" },
      { snapshot, pools, timeZone: tz, nowMs }
    );
    assert.ok(ovAll.cacheRoi && ovAll.cacheRoi.dollarsSavedUsd > 0);
    assert.ok(ovAll.live && Array.isArray(ovAll.live.activeTree) && ovAll.live.activeTree.length >= 1);
    assert.ok(Array.isArray(ovAll.projectRankings) && ovAll.projectRankings.length >= 1);
    assert.ok(Array.isArray(ovAll.monthlyModelSeries) && ovAll.monthlyModelSeries.length === 12);
    assert.equal(ovAll.adaptiveTrend.mode, "hourly");
    assert.ok(Array.isArray(ovAll.stepDetails) && ovAll.stepDetails.length === 7);
    const anomalousStep = ovAll.stepDetails.find((s) => s.anomalies.includes("slow_ttft"));
    assert.ok(anomalousStep, "Detects slow_ttft anomaly");
    assert.ok(anomalousStep.anomalies.includes("low_cache"));
    assert.ok(anomalousStep.anomalies.includes("high_cost"));
    assert.ok(ovAll.loess && ovAll.loess.metrics.ttftVsContext.models.length >= 1);
    assert.equal(ovAll.doctor.version, "3.6.0");
    assert.equal(ovAll.doctor.pricingVersion, PRICING_VERSION);

    // clientSource filter isolates IDE vs App turns
    const ovIde = computeAnalytics(
      { view: "overview", range: "today", clientSource: "ide" },
      { snapshot, pools, timeZone: tz, nowMs }
    );
    assert.equal(ovIde.kpi.totalTurns, 1);
    assert.equal(ovIde.models[0].model, "claude-opus-5-5-high");

    // 90d range resolves to daily adaptiveTrend; >90d custom range resolves to heatmap
    const ov90d = computeAnalytics(
      { view: "overview", range: "90d" },
      { snapshot, pools, timeZone: tz, nowMs }
    );
    assert.equal(ov90d.adaptiveTrend.mode, "daily");
    assert.equal(ov90d.adaptiveTrend.buckets.length, 90);
    const ovLong = computeAnalytics(
      { view: "overview", range: "custom", from: "2026-06-01", to: "2026-11-26" },
      { snapshot, pools, timeZone: tz, nowMs }
    );
    assert.equal(ovLong.adaptiveTrend.mode, "heatmap");

    // HTTP routes integration
    server = await startServer({
      port: 0,
      host: "127.0.0.1",
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      uiDir: fx.uiDir,
      timeZone: tz,
      getNowMs: () => nowMs,
    });

    const brainStats = await fetch(`${server.url}/api/brain-stats`).then((r) => r.json());
    assert.equal(brainStats.ok, true);
    assert.ok(brainStats.dirCount >= 2);

    const revealOutside = await fetch(`${server.url}/api/reveal-path`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "/etc/hosts" }),
    });
    assert.equal(revealOutside.status, 403);

    const doctorRes = await fetch(`${server.url}/api/doctor`).then((r) => r.json());
    assert.equal(doctorRes.ok, true);
    assert.equal(doctorRes.version, "3.6.0");
    assert.equal(doctorRes.pricingVersion, PRICING_VERSION);

    const parseRes = await fetch(`${server.url}/api/quota/parse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rawText: "Gemini Models\n5h limit\n81% left\nResets in 2h 15m" }),
    }).then((r) => r.json());
    assert.equal(parseRes.ok, true);
    assert.equal(parseRes.pools.gemini.fiveHour.remainingPct, 81);

    const mdExp = await fetch(`${server.url}/api/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ format: "md", range: "today" }),
    }).then((r) => r.json());
    assert.equal(mdExp.ok, true);
    assert.equal(mdExp.format, "md");
    assert.match(mdExp.text, /GemiPulse Telemetry Summary/);

    const csvExp = await fetch(`${server.url}/api/export?format=csv&range=today`).then((r) => r.json());
    assert.equal(csvExp.ok, true);
    assert.equal(csvExp.text.charCodeAt(0), 0xfeff);

    const xlsxDownload = await fetch(`${server.url}/api/export?format=xlsx&range=today&download=1`);
    assert.equal(xlsxDownload.status, 200);
    const xlsxBuf = Buffer.from(await xlsxDownload.arrayBuffer());
    assert.equal(xlsxBuf.readUInt32LE(0), 0x04034b50);

    // Settings backup + import roundtrip
    await fetch(`${server.url}/api/pet-settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ opacity: 0.7, privacyBlur: true, uiScale: 1.1, alertUsedThresholdPct: 85 }),
    });
    const backup = await fetch(`${server.url}/api/settings/backup`).then((r) => r.json());
    assert.equal(backup.ok, true);
    assert.equal(backup.version, "3.6.0");
    assert.equal(backup.petSettings.opacity, 0.7);
    assert.equal(backup.petSettings.privacyBlur, true);

    await fetch(`${server.url}/api/pet-settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ opacity: 1.0, privacyBlur: false, uiScale: 1.0 }),
    });
    const importRes = await fetch(`${server.url}/api/settings/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(backup),
    }).then((r) => r.json());
    assert.equal(importRes.ok, true);
    assert.equal(importRes.petSettings.opacity, 0.7);
    assert.equal(importRes.petSettings.privacyBlur, true);
    assert.equal(importRes.petSettings.uiScale, 1.1);

    // MCP 3.3.0 new tools verification
    mcpChild = spawn(process.execPath, ["--no-warnings", path.join(PROJECT_ROOT, "plugin", "mcp", "server.mjs")], {
      env: {
        ...process.env,
        GEMIPULSE_CONFIG_DIR: fx.configDir,
        GEMIPULSE_ANTIGRAVITY_DIR: fx.antigravityDir,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let mcpBuf = "";
    const mcpWaiters = new Map();
    mcpChild.stdout.on("data", (chunk) => {
      mcpBuf += chunk.toString("utf8");
      const lines = mcpBuf.split("\n");
      mcpBuf = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        const w = mcpWaiters.get(msg.id);
        if (w) {
          mcpWaiters.delete(msg.id);
          w(msg);
        }
      }
    });
    const mcpRpc = (id, method, params = {}) =>
      new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`MCP RPC ${method} timeout`)), 5000);
        mcpWaiters.set(id, (msg) => {
          clearTimeout(t);
          resolve(msg);
        });
        mcpChild.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });

    const mcpInit = await mcpRpc(1, "initialize", { protocolVersion: "2025-03-26" });
    assert.equal(mcpInit.result.serverInfo.version, "3.6.0");
    const mcpList = await mcpRpc(2, "tools/list");
    const mcpNames = new Set((mcpList.result?.tools || []).map((t) => t.name));
    for (const expectedTool of [
      "parse_quota_text",
      "get_brain_stats",
      "reveal_brain_path",
      "get_doctor",
      "export_report",
      "backup_settings",
      "import_settings",
    ]) {
      assert.ok(mcpNames.has(expectedTool), `MCP missing tool ${expectedTool}`);
    }
    const mcpParse = await mcpRpc(3, "tools/call", {
      name: "parse_quota_text",
      arguments: { rawText: "Gemini Models\n5h limit\n70% left\nResets in 1h 20m" },
    });
    assert.equal(mcpParse.result.structuredContent.ok, true);
    const mcpDoctor = await mcpRpc(4, "tools/call", { name: "get_doctor", arguments: {} });
    assert.equal(mcpDoctor.result.structuredContent.version, "3.6.0");
    const mcpRevealBlocked = await mcpRpc(5, "tools/call", {
      name: "reveal_brain_path",
      arguments: { path: "/etc/hosts" },
    });
    assert.equal(mcpRevealBlocked.result.isError, true);
    const mcpXlsx = await mcpRpc(6, "tools/call", {
      name: "export_report",
      arguments: { format: "xlsx", range: "today" },
    });
    assert.equal(mcpXlsx.result.structuredContent.ok, true);
    assert.equal(Buffer.from(mcpXlsx.result.structuredContent.base64, "base64").readUInt32LE(0), 0x04034b50);

    // MCP dashboard bundle integrity check
    const bundledHtml = buildDashboardHtml();
    assert.ok(bundledHtml.length > 50_000);
    assert.match(bundledHtml, /\/api\/quota\/parse/);
    assert.match(bundledHtml, /\/api\/brain-stats/);
    assert.match(bundledHtml, /\/api\/export/);
    assert.match(bundledHtml, /\/api\/doctor/);
    assert.match(bundledHtml, /\/api\/settings\/backup/);
  } finally {
    if (mcpChild && mcpChild.exitCode === null) {
      try {
        mcpChild.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
    if (server) await server.close();
    fx.cleanup();
    clearTelemetryCache();
    resetAlertState();
  }
});

// ---------------------------------------------------------------------------
// v3.3.1 regression coverage (opus-auditor)
// ---------------------------------------------------------------------------

function v331WriteQuotaConfig(configDir, pools, planTier = "ultra") {
  fs.writeFileSync(
    path.join(configDir, "quota_config.json"),
    JSON.stringify({ version: 1, planTier, pools }),
    "utf8"
  );
}

function v331Turn(model, createdAtMs, costUsd, totalTokens = 10_000) {
  return { model, createdAtMs, costUsd, totalTokens, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
}

test("v3.3.1: calibrateQuota switchAccount resets both pools to 100%, ignores pre-switch turns, skips EMA & keeps resetAt > anchorAt", () => {
  const fx = createTempFixture();
  try {
    const T0 = Date.parse("2026-11-26T04:00:00.000Z");
    const iso = (ms) => new Date(ms).toISOString();
    const GEM = "gemini-4-neon-xhigh";

    // Pre-switch account: drained, custom-learned budget, stale anchors.
    v331WriteQuotaConfig(fx.configDir, {
      gemini: {
        mode: "calibrated",
        fiveHour: { budgetUsd: 150, customBudgetUsd: true, remainingPct: 1.2, anchorAt: iso(T0 - 3 * 3600_000), resetAt: iso(T0 + 3600_000) },
        weekly: { budgetUsd: 800, remainingPct: 26, anchorAt: iso(T0 - 3 * 3600_000), resetAt: iso(T0 + 3 * 86400_000) },
      },
      claudeGpt: {
        mode: "calibrated",
        fiveHour: { budgetUsd: 52, remainingPct: 0, anchorAt: iso(T0 - 3 * 3600_000), resetAt: iso(T0 - 3 * 3600_000) },
        weekly: { budgetUsd: 105, remainingPct: 0, anchorAt: iso(T0 - 3 * 3600_000), resetAt: iso(T0 + 86400_000) },
      },
    });
    const preTurns = Array.from({ length: 10 }, (_, i) => v331Turn(GEM, T0 - 2 * 3600_000 + i * 10 * 60_000, 20));

    calibrateQuota({ switchAccount: true, planTier: "ultra" }, { configDir: fx.configDir, nowMs: T0, allTurns: preTurns });
    const cfg = loadQuotaConfig(fx.configDir);
    assert.equal(cfg.planTier, "ultra");
    for (const poolId of ["gemini", "claudeGpt"]) {
      const p = cfg.pools[poolId];
      assert.equal(p.mode, "calibrated", `${poolId} mode`);
      for (const winKey of ["fiveHour", "weekly"]) {
        const w = p[winKey];
        assert.equal(w.remainingPct, 100, `${poolId}.${winKey} remainingPct`);
        assert.equal(w.anchorAt, iso(T0), `${poolId}.${winKey} anchorAt`);
        assert.ok(Date.parse(w.resetAt) > Date.parse(w.anchorAt), `${poolId}.${winKey} resetAt must be strictly after anchorAt`);
        assert.equal(w.customBudgetUsd, false, `${poolId}.${winKey} customBudgetUsd cleared`);
      }
      assert.equal(p.fiveHour.budgetUsd, PLAN_TIER_USD_PRESETS.ultra[poolId].fiveHourBudgetUsd);
      assert.equal(p.weekly.budgetUsd, PLAN_TIER_USD_PRESETS.ultra[poolId].weeklyBudgetUsd);
    }

    // Pre-switch turns (all <= T0) must not be deducted from the new account.
    const after = computeQuotaPools(preTurns, { configDir: fx.configDir, nowMs: T0 + 60_000 });
    for (const p of after) {
      assert.equal(p.fiveHour.remainingPct, 100, `${p.id} 5h ignores pre-switch turns`);
      assert.equal(p.weekly.remainingPct, 100, `${p.id} weekly ignores pre-switch turns`);
      assert.equal(p.possibleAccountSwitchOrReset, false);
    }

    // Post-switch turns are deducted from the fresh Ultra 20x preset ($60 * 1.40 neon = $84 / $455 = 18.46pp, $84 / $1110 = 7.57pp).
    const postTurn = v331Turn(GEM, T0 + 30 * 60_000, 60);
    const allTurns = [...preTurns, postTurn];
    const g1 = computeQuotaPools(allTurns, { configDir: fx.configDir, nowMs: T0 + 40 * 60_000 }).find((p) => p.id === "gemini");
    assert.ok(Math.abs(g1.fiveHour.remainingPct - 81.5) <= 0.11, `5h ~81.5%, got ${g1.fiveHour.remainingPct}`);
    assert.ok(Math.abs(g1.weekly.remainingPct - 92.4) <= 0.11, `weekly ~92.4%, got ${g1.weekly.remainingPct}`);

    // Control: a normal recalibration in the same cycle DOES learn via Bayesian WLS (observed $84/20% -> 424.2, budgetSource="learned").
    calibrateQuota(
      { pools: { gemini: { mode: "calibrated", fiveHour: { remainingPct: 80 } } } },
      { configDir: fx.configDir, nowMs: T0 + 60 * 60_000, allTurns }
    );
    const learned = loadQuotaConfig(fx.configDir).pools.gemini.fiveHour;
    assert.equal(learned.budgetSource, "learned");
    assert.equal(learned.customBudgetUsd, false);
    assert.equal(learned.budgetUsd, 424.2);

    // switchAccount + pasted View Usage: preset budget restored, overlay applied, no WLS learning.
    calibrateQuota(
      {
        switchAccount: true,
        planTier: "ultra",
        rawText: "Gemini Models\n5h limit\n80% left\nResets in 4h\nWeekly limit\n95% left\nResets in 6d",
      },
      { configDir: fx.configDir, nowMs: T0 + 90 * 60_000, allTurns }
    );
    const sw2 = loadQuotaConfig(fx.configDir).pools;
    assert.equal(sw2.gemini.fiveHour.remainingPct, 80);
    assert.equal(sw2.gemini.weekly.remainingPct, 95);
    assert.equal(sw2.gemini.fiveHour.budgetUsd, 455, "WLS-learned 424.2 must not survive an account switch");
    assert.equal(sw2.gemini.fiveHour.budgetSource, "preset");
    assert.equal(sw2.gemini.fiveHour.customBudgetUsd, false);
    assert.equal(sw2.claudeGpt.fiveHour.remainingPct, 100);
    assert.equal(sw2.claudeGpt.weekly.remainingPct, 100);
    assert.ok(Date.parse(sw2.gemini.fiveHour.resetAt) > Date.parse(sw2.gemini.fiveHour.anchorAt));

    // Future resetAt is preserved verbatim; a past/equal resetAt is rolled strictly past anchorAt.
    const tCal = T0 + 2 * 3600_000;
    calibrateQuota(
      { poolId: "gemini", mode: "calibrated", fiveHour: { remainingPct: 50, resetAt: iso(tCal + 2 * 3600_000) } },
      { configDir: fx.configDir, nowMs: tCal }
    );
    assert.equal(loadQuotaConfig(fx.configDir).pools.gemini.fiveHour.resetAt, iso(tCal + 2 * 3600_000));
    calibrateQuota(
      { poolId: "gemini", mode: "calibrated", fiveHour: { remainingPct: 40, resetAt: iso(tCal + 60_000 - 3600_000) } },
      { configDir: fx.configDir, nowMs: tCal + 60_000 }
    );
    const rolled = loadQuotaConfig(fx.configDir).pools.gemini.fiveHour;
    assert.ok(Date.parse(rolled.resetAt) > Date.parse(rolled.anchorAt), "past resetAt must be advanced past anchorAt");
    assert.ok(Date.parse(rolled.resetAt) - Date.parse(rolled.anchorAt) <= 5 * 3600_000);
  } finally {
    fx.cleanup();
  }
});

test("v3.3.1: possibleAccountSwitchOrReset detection & stale-zero alert suppression (quota + computePetState)", () => {
  resetAlertState();
  const fx = createTempFixture();
  try {
    const T0 = Date.parse("2026-11-26T04:00:00.000Z");
    const iso = (ms) => new Date(ms).toISOString();
    const GEM = "gemini-4-neon-xhigh";
    const anchor = iso(T0 - 30 * 60_000);
    v331WriteQuotaConfig(fx.configDir, {
      gemini: {
        mode: "calibrated",
        fiveHour: { budgetUsd: 200, remainingPct: 0.5, anchorAt: anchor, resetAt: iso(T0 + 2 * 3600_000) },
        weekly: { budgetUsd: 800, remainingPct: 50, anchorAt: anchor, resetAt: iso(T0 + 3 * 86400_000) },
      },
      claudeGpt: {
        mode: "calibrated",
        fiveHour: { budgetUsd: 52, remainingPct: 0, anchorAt: anchor, resetAt: iso(T0 + 2 * 3600_000) },
        weekly: { budgetUsd: 105, remainingPct: 0, anchorAt: anchor, resetAt: iso(T0 + 3 * 86400_000) },
      },
    });

    // Anchored at <=1% yet fresh turns keep arriving within 15 minutes -> flag.
    const pools = computeQuotaPools([v331Turn(GEM, T0 - 5 * 60_000, 1)], { configDir: fx.configDir, nowMs: T0 });
    const gem = pools.find((p) => p.id === "gemini");
    const cg = pools.find((p) => p.id === "claudeGpt");
    assert.equal(gem.possibleAccountSwitchOrReset, true);
    assert.equal(cg.possibleAccountSwitchOrReset, false, "idle pool must not be flagged");
    assert.equal(cg.fiveHour.turnsSinceAnchor, 0);
    assert.equal(cg.fiveHour.anchoredAtRemainingPct, 0);
    assert.equal(gem.fiveHour.turnsSinceAnchor, 1);

    // Only stale turns (>15m old) -> no flag.
    const stale = computeQuotaPools([v331Turn(GEM, T0 - 25 * 60_000, 1)], { configDir: fx.configDir, nowMs: T0 });
    assert.equal(stale.find((p) => p.id === "gemini").possibleAccountSwitchOrReset, false);

    // Burned down from 5% to 0% in-cycle ($35 / $600 = 5.8pp), then keeps working -> flag.
    v331WriteQuotaConfig(fx.configDir, {
      gemini: {
        mode: "calibrated",
        fiveHour: { budgetUsd: 600, remainingPct: 5, anchorAt: iso(T0 - 60 * 60_000), resetAt: iso(T0 + 2 * 3600_000) },
        weekly: { budgetUsd: 2000, remainingPct: 60, anchorAt: iso(T0 - 60 * 60_000), resetAt: iso(T0 + 3 * 86400_000) },
      },
    });
    const burned = computeQuotaPools(
      [v331Turn(GEM, T0 - 40 * 60_000, 35), v331Turn(GEM, T0 - 3 * 60_000, 1)],
      { configDir: fx.configDir, nowMs: T0 }
    );
    assert.equal(burned.find((p) => p.id === "gemini").possibleAccountSwitchOrReset, true);
    const notYet = computeQuotaPools([v331Turn(GEM, T0 - 3 * 60_000, 1)], { configDir: fx.configDir, nowMs: T0 });
    assert.equal(notYet.find((p) => p.id === "gemini").possibleAccountSwitchOrReset, false, "4% left is not a switch signal");

    // Stale-zero suppression: calibrated window anchored at 0% with zero turns since anchor never alerts.
    const alertOpts = { thresholdUsedPct: 80, hysteresisPct: 5, cooldownMs: 30 * 60_000, nowMs: T0 };
    assert.equal(evaluatePoolAlert(cg, {}, alertOpts).active, false);
    assert.equal(evaluatePoolAlert(gem, {}, alertOpts).active, true, "actively burning pool at 0% still alerts");

    // computePetState surfaces the flag and keeps the idle stale-zero pool silent.
    const snap = loadTelemetrySnapshot({ antigravityDir: fx.antigravityDir, timeZone: "Asia/Shanghai", nowMs: T0 });
    const pet = computePetState(snap, pools, { nowMs: T0, configDir: fx.configDir });
    assert.equal(pet.possibleAccountSwitchOrReset, true);
    assert.ok(["gemini", "claudeGpt"].includes(pet.activePoolId));
    assert.equal(pet.alerts.pools.claudeGpt.active, false);
    assert.ok(!pet.alerts.items.some((it) => it.poolId === "claudeGpt"));
  } finally {
    fx.cleanup();
    resetAlertState();
  }
});

test("v3.3.1: computeAnalytics session view non-zero KPIs + mirrored fields, range-scoped avgTtftSec/activePoolId/insights", () => {
  clearTelemetryCache();
  resetAlertState();
  const fx = createTempFixture();
  const tz = "Asia/Shanghai";
  const nowMs = Date.parse("2026-11-26T04:00:00.000Z");
  try {
    const appConvId = "cc333333-3333-4333-8333-333333333333";
    const ideConvId = "dd444444-4444-4444-8444-444444444444";
    const subConvId = "dd555555-5555-4555-8555-555555555555";
    const convDir = path.join(fx.antigravityDir, "conversations");
    fs.mkdirSync(convDir, { recursive: true });
    createSummariesDb(fx.dbPath, [
      { conversation_id: appConvId, title: "App Session v331", source: "CONVERSATION_SOURCE_DESKTOP_APP", status: "CASCADE_RUN_STATUS_RUNNING", last_modified_time: "2026-11-26 03:59:30+00:00" },
      { conversation_id: ideConvId, title: "IDE Session v331", source: "CONVERSATION_SOURCE_IDE", status: "CASCADE_RUN_STATUS_IDLE", last_modified_time: "2026-11-26 03:50:00+00:00" },
      { conversation_id: subConvId, title: "", source: "CONVERSATION_SOURCE_IDE", status: "CASCADE_RUN_STATUS_IDLE", agent_name: "helper-agent", parent_conversation_id: ideConvId, nesting_depth: 1, last_modified_time: "2026-11-26 03:52:00+00:00" },
    ], [{ conversation_id: subConvId, parent_id: ideConvId }]);
    writeTranscript(fx.brainDir, subConvId, [
      { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", created_at: "2026-11-26T03:51:00Z", content: "<USER_REQUEST>sub task</USER_REQUEST>" },
      { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-11-26T03:52:00Z", model: "gemini-4-neon-xhigh", input_tokens: 5_000, cache_read_tokens: 5_000, output_tokens: 200 },
    ]);
    const db = new DatabaseSync(path.join(convDir, `${appConvId}.db`));
    db.exec(`
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
    `);
    const insGm = db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)");
    const insStep = db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)");
    const baseSec = Math.floor(Date.parse("2026-11-26T03:30:00Z") / 1000);
    for (let i = 0; i < 6; i++) {
      insGm.run(
        i,
        encodeGenMetaWithTiming({
          uuid: `v331-step-${i}`,
          model: "gemini-4-neon-xhigh",
          inputTokens: 10_000 * (i + 1),
          cacheReadTokens: 80_000,
          outputTokens: 500,
          ctxUsed: 90_000,
          ctxLimit: 512_000,
          ttftSec: i === 0 ? 8 : 2,
          streamingSec: 5,
        })
      );
      insStep.run(i, 15, encodeStep15Timestamp(1, baseSec + i * 180));
    }
    db.close();
    writeTranscript(fx.brainDir, ideConvId, [
      { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", created_at: "2026-11-26T03:49:00Z", content: "<USER_REQUEST>IDE task in /Users/wulp/wulp-design/gemipulse</USER_REQUEST>" },
      {
        step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-11-26T03:50:00Z",
        model: "claude-opus-5-5-high", input_tokens: 10_000, cache_read_tokens: 90_000, output_tokens: 1_000,
        tool_calls: [{ name: "read_file", args: { Path: "/Users/wulp/wulp-design/gemipulse/README.md" } }],
      },
    ]);

    const snapshot = loadTelemetrySnapshot({ antigravityDir: fx.antigravityDir, configDir: fx.configDir, timeZone: tz, nowMs });
    const pools = computeQuotaPools(snapshot.allTurns, { configDir: fx.configDir, nowMs });
    const opts = { snapshot, pools, timeZone: tz, nowMs };

    // --- Session view: every KPI the drill-down renders must be non-zero, mirrored on data.session.
    const sv = computeAnalytics({ view: "session", session: appConvId }, opts);
    assert.equal(sv.view, "session");
    const s = sv.session;
    assert.equal(s.conversationId, appConvId);
    assert.ok(s.contextUsed > 0, "contextUsed");
    assert.equal(s.contextLimit, 512_000, "explicit gen_metadata limit wins over catalog window");
    assert.ok(sv.stepDetails.length === 6 && sv.stepDetails.every((st) => st.limitTokens === 512_000 && st.usedTokens > 0),
      "step drawer limit must match session limit (no 1.0M catalog fallback)");
    assert.ok(s.contextPct > 0, "contextPct");
    assert.ok(sv.kpi.totalTokens > 0 && sv.kpi.mainTurns === 6);
    assert.ok(sv.kpi.cacheHitRate > 0 && sv.kpi.cacheReadTokens === 480_000);
    assert.ok(sv.timing.activeTimeSec > 0 && sv.timing.decodeTps > 0);
    assert.equal(sv.kpi.avgTtftSec, 3, "(8 + 2*5) / 6 = 3.00s");
    assert.equal(s.totalTokens, sv.kpi.totalTokens);
    assert.equal(s.mainTurns, sv.kpi.mainTurns);
    assert.equal(s.subagentTurns, sv.kpi.subagentTurns);
    assert.equal(s.cacheHitRate, sv.kpi.cacheHitRate);
    assert.equal(s.cacheRate, sv.kpi.cacheHitRate);
    assert.equal(s.cacheReadTokens, sv.kpi.cacheReadTokens);
    assert.equal(s.activeTimeSec, sv.timing.activeTimeSec);
    assert.equal(s.activeSec, sv.timing.activeTimeSec);
    assert.equal(s.decodeTps, sv.timing.decodeTps);
    assert.deepEqual(s.contextComposition, s.composition);
    assert.ok(Array.isArray(sv.timeline) && sv.timeline.length === 6);
    assert.equal(sv.stepDetailsTotal, 6);
    assert.ok(["gemini", "claudeGpt"].includes(sv.activePoolId));
    assert.equal(typeof sv.possibleAccountSwitchOrReset, "boolean");

    // --- Overview: range-scoped avgTtftSec (not the single live session), activePoolId, stepDetailsTotal.
    const ov = computeAnalytics({ view: "overview", range: "today" }, opts);
    assert.equal(ov.kpi.avgTtftSec, 3);
    assert.equal(ov.insights.timing.avgTtftSec, 3);
    assert.equal(ov.stepDetailsTotal, ov.kpi.totalTurns);
    const expectedPool = resolveModelInfo(ov.live.currentModel || "gemini-4-neon-xhigh").poolId === "claudeGpt" ? "claudeGpt" : "gemini";
    assert.equal(ov.activePoolId, expectedPool);
    assert.ok(ov.pools.some((p) => p.id === ov.activePoolId), "activePoolId matches a pools[].id");
    assert.deepEqual(ov.insights.tokenBreakdown, ov.insights.tokenComposition);
    assert.equal(ov.insights.heatmap8w.length, 56);
    const split = ov.insights.agentSplit;
    assert.ok(split && typeof split === "object", "insights.agentSplit present");

    // IDE-only scope: TTFT 0 (transcript turn), tools/sessionCards/heatmap scoped to IDE.
    const ovIde = computeAnalytics({ view: "overview", range: "today", clientSource: "ide" }, opts);
    assert.equal(ovIde.kpi.avgTtftSec, 0);
    assert.ok(ovIde.insights.tools.some((t) => t.name === "read_file"));
    const subStep = ovIde.stepDetails.find((st) => st.convId === subConvId);
    const rootStep = ovIde.stepDetails.find((st) => st.convId === ideConvId);
    assert.ok(subStep && rootStep, "both root and subagent turns listed");
    assert.equal(subStep.isSubagent, true);
    assert.equal(subStep.rootConversationId, ideConvId);
    assert.equal(subStep.agentName, "helper-agent");
    assert.equal(rootStep.isSubagent, false);
    assert.equal(ovIde.insights.sessionCards[0].subagentTurns ?? 1, 1);
    assert.equal(ovIde.insights.sessionCards.length, 1);
    assert.equal(ovIde.insights.sessionCards[0].conversationId, ideConvId);
    assert.ok(ovIde.insights.sessionCards[0].workspace);
    assert.ok("primaryModelDisplay" in ovIde.insights.sessionCards[0]);
    const heatTok = (o) => o.insights.heatmap8w.reduce((acc, c) => acc + (c.totalTokens || 0), 0);
    assert.ok(heatTok(ovIde) > 0 && heatTok(ovIde) < heatTok(ov), "heatmap8w respects clientSource scope");

    const ovApp = computeAnalytics({ view: "overview", range: "today", clientSource: "app" }, opts);
    assert.equal(ovApp.kpi.avgTtftSec, 3);
    assert.ok(!ovApp.insights.tools.some((t) => t.name === "read_file"), "tools scoped away from IDE turns");
    assert.equal(ovApp.insights.sessionCards.length, 1);
    assert.equal(ovApp.insights.sessionCards[0].conversationId, appConvId);

    // Pool scope: claudeGpt-only excludes all Gemini sqlite TTFT samples.
    const ovClaude = computeAnalytics({ view: "overview", range: "today", pool: "claudeGpt" }, opts);
    assert.equal(ovClaude.kpi.totalTurns, 1);
    assert.equal(ovClaude.kpi.avgTtftSec, 0);

    // Model view also carries range-scoped avgTtftSec + timing.
    const mv = computeAnalytics({ view: "model", model: "gemini-4-neon-xhigh", range: "today" }, opts);
    assert.equal(mv.kpi.avgTtftSec, 3);
    assert.equal(mv.timing.avgTtftSec, 3);
    assert.equal(mv.stepDetailsTotal, 7, "6 app turns + 1 IDE subagent turn on gemini-4-neon-xhigh");
    assert.equal(mv.stepDetails.filter((st) => st.isSubagent).length, 1);
  } finally {
    fx.cleanup();
    clearTelemetryCache();
    resetAlertState();
  }
});

test("v3.3.1: pet-store nested customPhrases { [packId]: { [state]: string[] } } persistence + legacy flat support", () => {
  const fx = createTempFixture();
  try {
    const many = Array.from({ length: 30 }, (_, i) => `line-${i}`);
    const saved = savePetSettings(
      {
        customPhrases: {
          "gemini-neko-tan": { idle: ["  hi  ", "", "yo"], happy: "yay", junk: 5 },
          "gemini-ichimaru": { idle: many },
          idle: ["legacy flat"],
          empty: { idle: [] },
          bad: 42,
        },
      },
      fx.configDir
    );
    const expected = {
      "gemini-neko-tan": { idle: ["hi", "yo"], happy: ["yay"] },
      "gemini-ichimaru": { idle: many.slice(0, 24) },
      idle: ["legacy flat"],
    };
    assert.deepEqual(saved.customPhrases, expected);
    assert.deepEqual(loadPetSettings(fx.configDir).customPhrases, expected, "round-trips through disk");

    // Studio-style partial update for one pack keeps sibling packs intact.
    const cur = loadPetSettings(fx.configDir).customPhrases;
    savePetSettings(
      { customPhrases: { ...cur, "gemini-neko-tan": { ...cur["gemini-neko-tan"], idle: ["new idle"] } } },
      fx.configDir
    );
    const reloaded = loadPetSettings(fx.configDir).customPhrases;
    assert.deepEqual(reloaded["gemini-neko-tan"], { idle: ["new idle"], happy: ["yay"] });
    assert.deepEqual(reloaded["gemini-ichimaru"].idle.length, 24);
    assert.deepEqual(DEFAULT_PET_SETTINGS.customPhrases ?? {}, {});
  } finally {
    fx.cleanup();
  }
});

test("v3.3.1: MCP HOST_ADAPT_CSS light-mode cascade fix, Markdown project tokens/cost, Brain titles from summaries DB", () => {
  // 1. Host-adapt variables must be scoped to system mode so a user-forced light theme wins.
  const html = buildDashboardHtml();
  assert.ok(html.includes(':root[data-theme-mode="system"] {'), "host vars scoped to system mode");
  assert.ok(html.includes(':root[data-theme-mode="system"][data-theme="light"]'), "system+light host vars");
  assert.ok(!/(^|\n):root\s*\{\s*\n\s*--modal-bg:\s*var\(--color-background-primary/.test(html), "no unscoped :root host override");
  assert.ok(html.includes("setAttribute('data-theme-mode'"), "bridge syncs data-theme-mode");
  assert.ok(html.includes("attributeFilter: ['data-theme']"), "MutationObserver keeps data-theme-mode in sync");
  assert.ok(!html.includes(".modal-header { cursor: default; }"), "stale .modal-header selector removed");
  const css = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "styles.css"), "utf8");
  assert.ok(css.includes('html[data-theme="light"] {'), "light theme selector specificity (0,1,1)");
  assert.ok(!/(^|\n)\[data-theme="light"\]\s*\{/.test(css), "no bare (0,1,0) light root block left to lose against :root");
  const prebuilt = fs.readFileSync(path.join(PROJECT_ROOT, "plugin", "mcp", "dashboard.html"), "utf8");
  assert.ok(prebuilt.includes(':root[data-theme-mode="system"] {'), "prebuilt dashboard.html rebuilt with cascade fix");
  assert.ok(prebuilt.includes("version: '3.6.0'"), "prebuilt dashboard.html carries v3.6.0 appInfo");

  // 2. Markdown export reads projectRankings tokens/costUsd (was always em-dash).
  const md = buildMarkdownReport(
    { projectRankings: [{ name: "ws-alpha", count: 3, tokens: 1_234_567, costUsd: 1.5 }] },
    {}
  );
  const row = md.split("\n").find((l) => l.startsWith("| ws-alpha |"));
  assert.ok(row, "workspace row rendered");
  assert.ok(!row.includes("—"), `tokens/cost populated, got: ${row}`);

  // 3. Brain diagnostics resolve titles from conversation_summaries.db (read-only) when no task.md.
  const fx = createTempFixture();
  try {
    const sid = "ee555555-5555-4555-8555-555555555555";
    createSummariesDb(fx.dbPath, [{ conversation_id: sid, title: "【桌面宠物】形象制作", last_modified_time: "2026-11-26 03:59:30+00:00" }]);
    const logs = path.join(fx.brainDir, sid, ".system_generated", "logs");
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(path.join(logs, "transcript.jsonl"), "x".repeat(2048), "utf8");
    // Subagent with empty title -> "<agent_name> · <parent title>"
    const sub = "ff666666-6666-4666-8666-666666666666";
    const db2 = new DatabaseSync(fx.dbPath);
    db2.prepare("INSERT INTO conversation_summaries (conversation_id, title, last_modified_time, agent_name, parent_conversation_id, last_user_input_time) VALUES (?, '', ?, ?, ?, ?)")
      .run(sub, "2026-11-26 03:59:30+00:00", "opus-auditor", sid, "2026-11-26 03:59:30+00:00");
    db2.close();
    const subLogs = path.join(fx.brainDir, sub, ".system_generated", "logs");
    fs.mkdirSync(subLogs, { recursive: true });
    fs.writeFileSync(path.join(subLogs, "transcript.jsonl"), "y".repeat(1024), "utf8");
    const before = fs.readdirSync(fx.brainDir).length;
    const scan = scanBrainStorage({ brainDir: fx.brainDir, antigravityDir: fx.antigravityDir, thresholdBytes: 1 });
    assert.equal(scan.ok, true);
    assert.equal(scan.topSessions[0].title, "【桌面宠物】形象制作");
    assert.ok(scan.topSessions.some((t) => t.title === "opus-auditor · 【桌面宠物】形象制作"), JSON.stringify(scan.topSessions.map((t) => t.title)));
    assert.equal(fs.readdirSync(fx.brainDir).length, before, "scan is strictly read-only");
    assert.ok(fs.existsSync(path.join(logs, "transcript.jsonl")));
  } finally {
    fx.cleanup();
  }
});

test("v3.3.1: sidecar main.mjs registers all v3.3.1 routes, forwards pool/clientSource, and watches core modules", () => {
  const sidecarPath = new URL("../plugin/sidecars/gemipulse/main.mjs", import.meta.url);
  const src = fs.readFileSync(sidecarPath, "utf8");
  for (const route of [
    "'/api/brain-stats'",
    "'/api/reveal-path'",
    "'/api/doctor'",
    "'/api/quota/parse'",
    "'/api/export'",
    "'/api/settings/backup'",
    "'/api/settings/import'",
  ]) {
    assert.ok(src.includes(route), `sidecar main.mjs missing route ${route}`);
  }
  assert.ok(src.includes("pool: data.pool || undefined"), "sidecar /api/analytics must forward pool");
  assert.ok(src.includes("clientSource: data.clientSource || undefined"), "sidecar /api/analytics must forward clientSource");
  assert.ok(
    src.includes("ok: true,") &&
      src.includes("deduplicated: Boolean(calResult?.deduplicated)") &&
      src.includes("...nextState,"),
    "sidecar /api/quota/calibrate must return ok, deduplicated, account, and ...nextState"
  );
  assert.ok(src.includes("'brain-stats.mjs'"), "sidecar WATCHED_CODE_FILES must watch brain-stats.mjs");
});

test("v3.4.0: all 4 builtin pet packs have valid pet.json, pixelated flag, and 26 complete 384x384 RGBA PNG poses (27 assets)", () => {
  const EXPECTED_PACKS = [
    { id: "gemini-neko-tan", pixelated: false },
    { id: "gemini-ichimaru", pixelated: false },
    { id: "gemini-neko-pixel", pixelated: true },
    { id: "gemini-ichimaru-pixel", pixelated: true },
  ];
  const REQUIRED_POSES = [
    "idle",
    "idle2",
    "walk1",
    "walk_pass",
    "walk2",
    "happy",
    "wave",
    "thinking",
    "tool",
    "sit",
    "stretch",
    "cheer",
    "pat",
    "dizzy",
    "drag",
    "sleep",
    "peek",
    "peek_blink",
    "hop",
    "yawn",
    "look",
    "peek_bottom",
    "peek_bottom_blink",
    "peek_top",
    "peek_top_blink",
    "top_pull",
  ];
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const fx = createTempFixture();
  try {
    const listed = listPets({ configDir: fx.configDir });
    const listedById = new Map(listed.map((p) => [p.id, p]));

    for (const spec of EXPECTED_PACKS) {
      const packDir = path.join(PROJECT_ROOT, "pets", spec.id);
      const manifestPath = path.join(packDir, "pet.json");
      assert.ok(fs.existsSync(manifestPath), `${spec.id}/pet.json must exist`);
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      assert.equal(manifest.id, spec.id, `${spec.id} manifest id`);
      assert.equal(manifest.type, "states", `${spec.id} manifest type`);
      assert.equal(manifest.version, "3.4.0", `${spec.id} manifest version`);
      assert.equal(Boolean(manifest.pixelated), spec.pixelated, `${spec.id} manifest pixelated flag`);

      const listedPack = listedById.get(spec.id);
      assert.ok(listedPack, `listPets() must include ${spec.id}`);
      assert.equal(listedPack.builtin, true, `${spec.id} must be builtin`);
      assert.equal(listedPack.pixelated, spec.pixelated, `listPets() ${spec.id} pixelated flag`);
      assert.ok(manifest.assets?.working, `${spec.id} must map assets.working`);
      assert.equal(Object.keys(manifest.poses || {}).length, 26, `${spec.id} must have 26 poses`);
      assert.equal(Object.keys(manifest.assets || {}).length, 27, `${spec.id} must have 27 assets`);
      assert.equal(Object.keys(listedPack.assetUrls || {}).length, 27, `${spec.id} listPets() assetUrls count`);
      assert.ok(Array.isArray(manifest.phrases?.top_pull) && manifest.phrases.top_pull.length >= 2, `${spec.id} must have top_pull phrases`);
      assert.ok(Array.isArray(manifest.phrases?.peek_bottom) && manifest.phrases.peek_bottom.length >= 2, `${spec.id} must have peek_bottom phrases`);
      assert.ok(Array.isArray(manifest.phrases?.peek_top) && manifest.phrases.peek_top.length >= 2, `${spec.id} must have peek_top phrases`);

      for (const pose of REQUIRED_POSES) {
        const poseFile = manifest.poses?.[pose];
        assert.equal(typeof poseFile, "string", `${spec.id} poses.${pose} missing`);
        assert.equal(manifest.assets?.[pose], poseFile, `${spec.id} assets.${pose} must match poses.${pose}`);
        assert.ok(listedPack.assetUrls?.[pose], `${spec.id} listed assetUrls.${pose} missing`);

        const pngPath = path.join(packDir, poseFile);
        assert.ok(fs.existsSync(pngPath), `${spec.id}/${poseFile} missing on disk`);
        const buf = fs.readFileSync(pngPath);
        assert.ok(buf.length >= 29 && buf.subarray(0, 8).equals(PNG_SIG), `${spec.id}/${poseFile} valid PNG signature`);
        assert.equal(buf.subarray(12, 16).toString("ascii"), "IHDR", `${spec.id}/${poseFile} IHDR chunk`);
        assert.equal(buf.readUInt32BE(16), 384, `${spec.id}/${poseFile} width must be 384`);
        assert.equal(buf.readUInt32BE(20), 384, `${spec.id}/${poseFile} height must be 384`);
        assert.equal(buf.readUInt8(25), 6, `${spec.id}/${poseFile} colorType must be 6 (RGBA)`);
      }
    }

    assert.equal(DEFAULT_PET_SETTINGS.clickBehavior, "interact", "pet-store clickBehavior default unified to interact");
  } finally {
    fx.cleanup();
  }
});

test("v3.3.1: UI/CSS/JS skin switching, ultra5x calibration, 4-edge peek, and Swift roam regression guards", () => {
  const rigJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet-rig.js"), "utf8");
  const skinsJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet-skins.js"), "utf8");
  const petCss = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet.css"), "utf8");
  const stylesCss = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "styles.css"), "utf8");
  const swiftSrc = fs.readFileSync(path.join(PROJECT_ROOT, "macos", "GemiPulseOverlay.swift"), "utf8");

  // 1. ui/pet-rig.js guards
  assert.ok(
    rigJs.includes("['ultra', 'ultra5x', 'pro'].includes(tier) ? tier : 'ultra'"),
    "syncCalibrateInputsFromState must preserve ultra5x tier"
  );
  assert.ok(
    /function applyPetSkin[\s\S]*?if\s*\(walkDir === 0 && !edgePeekSide\)[\s\S]*?classList\.remove\('is-flipped'\)[\s\S]*?activeSkinCtrl\?\.setFlip\?\.\(false,\s*false\)/.test(rigJs),
    "applyPetSkin must clear residual is-flipped and reset flip controller when idle"
  );
  assert.ok(
    rigJs.includes("clickBehavior: 'interact'"),
    "pet-rig DEFAULT_SETTINGS.clickBehavior must match core/pet-store.mjs ('interact')"
  );
  assert.ok(
    /function collectInteractiveHitRects[\s\S]*?edgePeekSide === 'right'[\s\S]*?edgePeekSide === 'left'[\s\S]*?edgePeekSide === 'top'[\s\S]*?edgePeekSide === 'bottom'/.test(rigJs),
    "collectInteractiveHitRects must handle all 4 edge-peek sides explicitly"
  );
  assert.ok(
    rigJs.includes("document.body.style.setProperty('--pet-scale'"),
    "applyPetSkin must sync --pet-scale onto document.body so sibling #controlBar calc() resolves"
  );
  assert.ok(
    rigJs.includes("stageBottomOffset: Math.max(0, Math.round(vh - stageBox.bottom))"),
    "computeUnshiftedSpriteBounds must export stageBottomOffset for top-peek pill clearance"
  );
  assert.ok(
    /browserIdlePeekTimer = setTimeout\(\(\) => \{[\s\S]*?!petSettings\.roamEnabled/.test(rigJs),
    "resetIdlePeekTimer callback must guard !petSettings.roamEnabled"
  );

  // 2. ui/pet-skins.js guards
  assert.ok(
    skinsJs.includes("sheet.pixelated ?? pack?.pixelated"),
    "spritesheet renderer must fallback to pack?.pixelated"
  );
  assert.ok(
    skinsJs.includes("rig.classList.add('is-pixelated')"),
    "pixelated packs must stamp is-pixelated class on rig"
  );
  assert.ok(
    /if\s*\(img\.complete && img\.naturalWidth > 0\)\s*\{\s*clearImgLoading\(\);/.test(skinsJs),
    "renderHdPack must clear is-img-loading immediately on cached image hit"
  );
  assert.ok(
    skinsJs.includes("img.onload = null;\n      img.onerror = null;"),
    "renderHdPack stop() must detach img.onload/onerror handlers on rapid skin switching"
  );

  // 3. ui/styles.css & ui/pet.css guards
  assert.ok(
    /\.skin-preview\s+\.pet-custom-img\s*\{[^}]*max-width:\s*92px;[^}]*max-height:\s*92px;/s.test(stylesCss),
    "styles.css must constrain .skin-preview .pet-custom-img to 92x92 inside 108px preview"
  );
  assert.ok(
    stylesCss.includes('html[data-theme="light"] .skin-preview .pet-custom-img'),
    "styles.css must refine .skin-preview .pet-custom-img in light theme"
  );
  assert.ok(
    /\.pet-stage\[data-mood="walk"\]\s+\.pet-hd-halo/.test(petCss),
    "pet.css must hide .pet-hd-halo during walk mood (including concurrent is-tool-burst)"
  );
  assert.ok(
    petCss.includes('body.is-edge-peeking[data-peek-side="top"] .pet-stage') &&
      petCss.includes("order: 1;") &&
      petCss.includes('body.is-edge-peeking[data-peek-side="top"] .control-bar:not(.pill-hidden)') &&
      petCss.includes("order: 2;"),
    "pet.css must place top-peek control-bar below .pet-stage via flex order (WKWebView-safe, no calc() inside translate3d)"
  );
  assert.ok(
    petCss.includes(".pet-hd-rig.is-pixelated .pet-custom-img"),
    "pet.css must reinforce pixelated image-rendering on pixelated rigs"
  );

  // 4. macos/GemiPulseOverlay.swift roam & Command+W exit guards
  assert.ok(
    swiftSrc.includes("roamFloatOrigin") &&
      swiftSrc.includes("roamAccumulatedCommandDist >= 2.2") &&
      swiftSrc.includes("actualDist < 0.08") &&
      swiftSrc.includes("roamStallTicks >= 3"),
    "Swift stepRoam must use subpixel roamFloatOrigin accumulator and halt on real OS stalls (actualDist < 0.08, 3 ticks)"
  );
  assert.ok(
    swiftSrc.includes("roamIgnoreHoverUntil") && swiftSrc.includes("isCmdW") && swiftSrc.includes("__agyModalHandleExitShortcut"),
    "Swift must grant hover-grace on roam toggle and route Command+W to __agyModalHandleExitShortcut"
  );
  assert.ok(
    /private func scheduleEdgePeekIdleTimer\(\)[\s\S]*?!roamEnabled/.test(swiftSrc),
    "Swift scheduleEdgePeekIdleTimer must yield when roamEnabled is true"
  );
  assert.ok(
    /private func handleEdgePeekIdleTimeoutFired\(\)[\s\S]*?!roamEnabled/.test(swiftSrc),
    "Swift handleEdgePeekIdleTimeoutFired must yield when roamEnabled is true"
  );
  assert.ok(
    swiftSrc.includes("private func resumeRoamIfEligible("),
    "Swift must provide unified resumeRoamIfEligible helper for symmetric roam recovery"
  );
  assert.ok(
    /if pointerHoveringPet && roamCurrentSpeed < 1\.5[\s\S]*?savePetOrigin\(\)[\s\S]*?pauseRoamForSuspension\(\)/.test(swiftSrc),
    "Swift stepRoam must stop roamTimer via pauseRoamForSuspension() when hover-decelerated to stop"
  );
  assert.ok(
    /private func notifyStepStop\(\)[\s\S]*?isNativeWalkActiveInJS[\s\S]*?if needsReset && isPetLoaded/.test(swiftSrc),
    "Swift notifyStepStop must be idempotent and skip redundant evaluateJavaScript IPC"
  );
  assert.ok(
    swiftSrc.includes('sb["stageBottomOffset"]') &&
      swiftSrc.includes("let headBottomInPanel = jsStageBottomOffset + max(0.0, stageH - sp.maxY)"),
    "Swift top-peek must parse stageBottomOffset and compensate headBottomInPanel"
  );

  // 5. Modal planTier click persists immediately (prevents SSE snapback from 5x -> 20x) + MCP schema includes ultra5x
  const modalJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "modal-app.js"), "utf8");
  const mcpServerJs = fs.readFileSync(path.join(PROJECT_ROOT, "plugin", "mcp", "server.mjs"), "utf8");
  assert.ok(
    modalJs.includes("async function selectAndPersistPlanTier(") &&
      modalJs.includes("if (!isPersistingPlanTier)") &&
      modalJs.includes("selectAndPersistPlanTier(btn.dataset.tier, els.switchAccountStatus)") &&
      modalJs.includes("selectAndPersistPlanTier(btn.dataset.tier, els.mCalStatus)"),
    "modal-app.js must immediately persist clicked planTier and guard against SSE snapback"
  );
  assert.ok(
    mcpServerJs.includes('enum: ["ultra", "ultra5x", "pro"]'),
    "plugin/mcp/server.mjs calibrate_quota schema must include ultra5x in planTier enum"
  );
});

test("v3.3.1: CLI server isolates configDir via GEMIPULSE_CONFIG_DIR and --config-dir without touching default config", async () => {
  const fxEnv = createTempFixture();
  const fxCli = createTempFixture();
  const defaultSettingsPath = path.join(os.homedir(), ".gemini", "config", "gemipulse", "pet_settings.json");
  const beforeDefaultRaw = fs.existsSync(defaultSettingsPath) ? fs.readFileSync(defaultSettingsPath, "utf8") : null;
  const beforeDefaultMtime = fs.existsSync(defaultSettingsPath) ? fs.statSync(defaultSettingsPath).mtimeMs : null;

  async function spawnIsolatedServer(extraArgs, extraEnv) {
    const child = spawn(
      process.execPath,
      ["--no-warnings", path.join(PROJECT_ROOT, "core", "server.mjs"), "--port=0", "--host=127.0.0.1", ...extraArgs],
      {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ...extraEnv },
      }
    );
    const readyUrl = await new Promise((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => reject(new Error(`CLI timed out. stdout=${stdout} stderr=${stderr}`)), 5000);
      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString("utf8");
        const m = stdout.match(/^READY (http:\/\/127\.0\.0\.1:\d+)\n/m);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Exited early (${code}): stdout=${stdout} stderr=${stderr}`));
      });
    });
    const stop = async () => {
      child.kill("SIGTERM");
      await new Promise((resolve) => {
        child.once("exit", resolve);
        setTimeout(resolve, 1000);
      });
    };
    return { readyUrl, stop };
  }

  try {
    // 1. Env isolation via GEMIPULSE_CONFIG_DIR
    const s1 = await spawnIsolatedServer([], { GEMIPULSE_CONFIG_DIR: fxEnv.configDir });
    try {
      const res = await fetch(`${s1.readyUrl}/api/pet-settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ activePetId: "gemini-ichimaru-pixel", scale: 1.25 }),
      });
      assert.equal(res.status, 200);
      const writtenPath = path.join(fxEnv.configDir, "pet_settings.json");
      assert.ok(fs.existsSync(writtenPath), "GEMIPULSE_CONFIG_DIR pet_settings.json must be written");
      const written = JSON.parse(fs.readFileSync(writtenPath, "utf8"));
      assert.equal(written.activePetId, "gemini-ichimaru-pixel");
      assert.equal(written.scale, 1.25);
    } finally {
      await s1.stop();
    }

    // 2. CLI --config-dir flag overrides GEMIPULSE_CONFIG_DIR
    const s2 = await spawnIsolatedServer([`--config-dir=${fxCli.configDir}`], { GEMIPULSE_CONFIG_DIR: fxEnv.configDir });
    try {
      const res = await fetch(`${s2.readyUrl}/api/pet-settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ activePetId: "gemini-neko-pixel", scale: 0.9 }),
      });
      assert.equal(res.status, 200);
      const writtenCliPath = path.join(fxCli.configDir, "pet_settings.json");
      assert.ok(fs.existsSync(writtenCliPath), "--config-dir pet_settings.json must be written");
      const writtenCli = JSON.parse(fs.readFileSync(writtenCliPath, "utf8"));
      assert.equal(writtenCli.activePetId, "gemini-neko-pixel");
      assert.equal(writtenCli.scale, 0.9);
      // Env dir must remain at its previous value (not overwritten by s2)
      const envAfter = JSON.parse(fs.readFileSync(path.join(fxEnv.configDir, "pet_settings.json"), "utf8"));
      assert.equal(envAfter.activePetId, "gemini-ichimaru-pixel");
    } finally {
      await s2.stop();
    }

    // 3. Default user config untouched
    const afterDefaultRaw = fs.existsSync(defaultSettingsPath) ? fs.readFileSync(defaultSettingsPath, "utf8") : null;
    const afterDefaultMtime = fs.existsSync(defaultSettingsPath) ? fs.statSync(defaultSettingsPath).mtimeMs : null;
    assert.equal(afterDefaultRaw, beforeDefaultRaw, "default pet_settings.json contents must remain untouched");
    assert.equal(afterDefaultMtime, beforeDefaultMtime, "default pet_settings.json mtime must remain untouched");
  } finally {
    fxEnv.cleanup();
    fxCli.cleanup();
  }
});

test("v3.3.1+: Claude Opus 5.5 pricing/quota calibration, pool isolation, stepModel filtering, and subagent context attribution", () => {
  const fx = createTempFixture();
  try {
    // 1. Claude Opus 5.5 uses $5/$25/$0.50 pricing & family fallbacks are always priced
    const opus55 = estimateCallCost({
      model: "claude-opus-5-5-high",
      inputTokens: 423_762,
      cacheReadTokens: 28_380_086,
      outputTokens: 92_849,
    });
    assert.equal(opus55.priced, true);
    assert.ok(Math.abs(opus55.costUsd - 18.630078) < 1e-4, `Expected ~$18.63, got ${opus55.costUsd}`);
    assert.equal(estimateCallCost({ model: "claude-opus-4-7", inputTokens: 1_000_000 }).costUsd, 5.0);
    assert.equal(estimateCallCost({ model: "claude-haiku-4-5", inputTokens: 1_000_000 }).costUsd, 1.0);
    assert.equal(estimateCallCost({ model: "claude-opus-future-preview", inputTokens: 1_000_000 }).priced, true);

    // 2. Legacy Claude default budgets (150/300, 52/105) auto-migrate cleanly while custom budgets stick
    fs.writeFileSync(
      path.join(fx.configDir, "quota_config.json"),
      JSON.stringify({
        version: 1,
        planTier: "ultra",
        pools: {
          claudeGpt: {
            mode: "calibrated",
            fiveHour: { budgetUsd: 150, customBudgetUsd: false, remainingPct: 100, anchorAt: "2026-11-26T10:00:00.000Z", resetAt: "2026-11-26T15:00:00.000Z" },
            weekly: { budgetUsd: 300, customBudgetUsd: false, remainingPct: 0, anchorAt: "2026-11-26T10:00:00.000Z", resetAt: "2026-12-01T06:00:00.000Z" },
          },
        },
      }),
      "utf8"
    );
    const migrated = loadQuotaConfig(fx.configDir);
    assert.equal(migrated.pools.claudeGpt.fiveHour.budgetUsd, 30);
    assert.equal(migrated.pools.claudeGpt.weekly.budgetUsd, 55);

    // 3. Fresh 100% calibration (0 turns since anchor) does not inherit pre-anchor burn rate
    const nowMs = Date.parse("2026-11-26T11:30:00.000Z");
    const preAnchorClaudeTurns = [
      {
        model: "claude-opus-5-5-high",
        createdAtMs: Date.parse("2026-11-26T09:00:00.000Z"),
        inputTokens: 1_000_000,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 1_000_000,
        costUsd: 5.0,
      },
    ];
    const poolsAfterSwitch = computeQuotaPools(preAnchorClaudeTurns, { configDir: fx.configDir, nowMs });
    const cSwitch = poolsAfterSwitch.find((p) => p.id === "claudeGpt");
    assert.equal(cSwitch.burnRateUsdPerHour, 0);
    assert.equal(cSwitch.estExhaustHours, null);
    assert.equal(cSwitch.willExhaustBeforeReset, false);

    // 4. Pool=claudeGpt isolation + subagent DB context attribution + server-side stepModel past 500 recent Gemini turns
    const rootId = "a0000000-0000-4000-8000-000000000001";
    const claudeSubId = "a0000000-0000-4000-8000-000000000002";
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: rootId,
        title: "Mixed Swarm Root",
        step_count: 600,
        last_modified_time: "2026-11-26 11:25:00+00:00",
        status: "CASCADE_RUN_STATUS_IDLE",
        workspace_uris: '["file:///workspace/gemipulse"]',
      },
      {
        conversation_id: claudeSubId,
        title: "",
        step_count: 10,
        last_modified_time: "2026-11-26 06:30:00+00:00",
        status: "CASCADE_RUN_STATUS_IDLE",
        agent_name: "opus-auditor",
        parent_conversation_id: rootId,
        nesting_depth: 1,
        workspace_uris: '["file:///workspace/gemipulse"]',
      },
    ]);

    // Build SQLite helper with ctx[3] breakdown and optional u[9] thinking split
    function writeFixtureConvDb(dbFile, calls, ctxSections) {
      fs.mkdirSync(path.dirname(dbFile), { recursive: true });
      const db = new DatabaseSync(dbFile);
      db.exec("CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)");
      db.exec("CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB)");
      const ctx3Buf = Buffer.concat(
        ctxSections.map((sec) => {
          const parts = [
            pbFieldBytes(1, sec.name),
            pbFieldVarint(2, sec.typeId),
            pbFieldVarint(4, sec.tokens),
          ];
          for (const ch of sec.children || []) {
            parts.push(
              pbFieldBytes(
                5,
                Buffer.concat([pbFieldBytes(1, ch.label), pbFieldVarint(3, ch.tokens)])
              )
            );
          }
          return pbFieldBytes(1, Buffer.concat(parts));
        })
      );
      const insGm = db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)");
      const insStep = db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, 15, ?)");
      calls.forEach((c, idx) => {
        const usageParts = [
          pbFieldVarint(2, c.inputTokens),
          pbFieldVarint(3, c.outputTokens),
          pbFieldVarint(5, c.cacheReadTokens),
          pbFieldVarint(10, c.textOutputTokens),
        ];
        if (!c.omitThinkingField) {
          usageParts.push(pbFieldVarint(9, c.thinkingTokens || 0));
        }
        const ctxInner = Buffer.concat([
          pbFieldVarint(1, c.ctxUsed),
          pbFieldBytes(3, ctx3Buf),
          pbFieldVarint(4, c.ctxCap),
        ]);
        const meta = Buffer.concat([
          pbFieldBytes(4, Buffer.concat(usageParts)),
          pbFieldBytes(9, pbFieldBytes(10, ctxInner)),
          pbFieldBytes(19, c.model),
        ]);
        insGm.run(idx, Buffer.concat([pbFieldBytes(1, meta), pbFieldBytes(4, `${c.model}-${idx}`)]));
        insStep.run(idx, encodeStep15Timestamp(1, Math.floor(c.tsMs / 1000)));
      });
      db.close();
    }

    // Build 510 newer Gemini turns on rootId (so Claude subagent falls outside the latest-500 window)
    const gemCalls = [];
    for (let i = 0; i < 510; i++) {
      gemCalls.push({
        model: "gemini-4-hydrogen",
        inputTokens: 1000,
        outputTokens: 100,
        cacheReadTokens: 10000,
        thinkingTokens: 40,
        textOutputTokens: 60,
        ctxUsed: 50_000,
        ctxCap: 512_000,
        tsMs: Date.parse("2026-11-26T08:00:00.000Z") + i * 1000,
      });
    }
    writeFixtureConvDb(
      path.join(fx.antigravityDir, "conversations", `${rootId}.db`),
      gemCalls,
      [
        { name: "System Prompt", typeId: 1, tokens: 10_000 },
        { name: "Chat Messages", typeId: 7, tokens: 40_000, children: [{ label: "1: USER_INPUT", tokens: 40_000 }] },
      ]
    );

    // Build 3 older Claude turns on subagent (no u[9] thinking split, ctxCap=840_000, ctxUsed=260_000)
    const claudeCalls = [0, 1, 2].map((i) => ({
      model: "claude-opus-5-5-high",
      inputTokens: 10_000,
      outputTokens: 500,
      cacheReadTokens: 250_000,
      omitThinkingField: true,
      textOutputTokens: 500,
      ctxUsed: 260_000,
      ctxCap: 840_000,
      tsMs: Date.parse("2026-11-26T06:20:00.000Z") + i * 5000,
    }));
    writeFixtureConvDb(
      path.join(fx.antigravityDir, "conversations", `${claudeSubId}.db`),
      claudeCalls,
      [
        { name: "System Prompt", typeId: 1, tokens: 60_000 },
        { name: "Chat Messages", typeId: 7, tokens: 200_000, children: [{ label: "1: PLANNER_RESPONSE", tokens: 200_000 }] },
      ]
    );

    clearTelemetryCache();
    const snap = loadTelemetrySnapshot({ antigravityDir: fx.antigravityDir, dbPath: fx.dbPath, brainDir: fx.brainDir, configDir: fx.configDir, timeZone: "Asia/Shanghai", nowMs });
    const anAll = computeAnalytics({ view: "overview", range: "today" }, { snapshot: snap, timeZone: "Asia/Shanghai", nowMs, pools: [] });
    // Without stepModel, latest 500 are all Gemini (with hasThinkingSplit === true)
    assert.equal(anAll.stepDetails.length, 500);
    assert.equal(anAll.stepDetails.filter((s) => s.model === "claude-opus-5-5-high").length, 0);
    assert.equal(anAll.stepDetails[0].hasThinkingSplit, true);

    // With stepModel=claude-opus-5-5-high, backend filters BEFORE 500-row cap -> all 3 Claude turns appear with hasThinkingSplit === false!
    const anClaudeStep = computeAnalytics(
      { view: "overview", range: "today", stepModel: "claude-opus-5-5-high" },
      { snapshot: snap, timeZone: "Asia/Shanghai", nowMs, pools: [] }
    );
    assert.equal(anClaudeStep.stepDetails.length, 3);
    assert.equal(anClaudeStep.stepDetailsTotal, 3);
    assert.equal(anClaudeStep.stepDetails[0].model, "claude-opus-5-5-high");
    assert.equal(anClaudeStep.stepDetails[0].hasThinkingSplit, false);

    // With pool=claudeGpt, todayCostUsd / dailySeries / daily7d / tokenComposition / sessionCards all stay strictly Claude!
    const anClaudePool = computeAnalytics(
      { view: "overview", range: "today", pool: "claudeGpt" },
      { snapshot: snap, timeZone: "Asia/Shanghai", nowMs, pools: [] }
    );
    assert.equal(anClaudePool.kpi.totalTurns, 3);
    assert.ok(Math.abs(anClaudePool.kpi.todayCostUsd - anClaudePool.kpi.estimatedCostUsd) < 1e-6);
    assert.ok(Math.abs(anClaudePool.kpi.last30dCostUsd - anClaudePool.kpi.estimatedCostUsd) < 1e-6);
    const dailySeriesTokens = anClaudePool.insights.dailySeries.reduce((a, b) => a + b.totalTokens, 0);
    assert.equal(dailySeriesTokens, anClaudePool.kpi.totalTokens);
    const daily7dTokens = anClaudePool.insights.daily7d.reduce((a, b) => a + b.totalTokens, 0);
    assert.equal(daily7dTokens, anClaudePool.kpi.totalTokens);
    // Token composition & session card must read Claude subagent DB (260k/840k), NOT Gemini root DB (50k/512k)!
    assert.equal(anClaudePool.insights.tokenComposition.contextTotal, 260_000);
    assert.equal(anClaudePool.insights.sessionCards.length, 1);
    assert.equal(anClaudePool.insights.sessionCards[0].contextUsed, 260_000);
    assert.equal(anClaudePool.insights.sessionCards[0].contextLimit, 840_000);
    assert.equal(anClaudePool.insights.sessionCards[0].drillConversationId, claudeSubId);
  } finally {
    fx.cleanup();
  }
});

test("v3.4.0: roamScope defaults & normalization, dedicated bottom/top peek, top_pull, and 2D walk-in-place guards", () => {
  const fx = createTempFixture();
  try {
    // 1. pet-store.mjs roamScope default & normalization
    assert.equal(DEFAULT_PET_SETTINGS.roamScope, "fullscreen");
    const def = loadPetSettings(fx.configDir);
    assert.equal(def.roamScope, "fullscreen");

    const bottomSaved = savePetSettings({ roamScope: "bottom" }, fx.configDir);
    assert.equal(bottomSaved.roamScope, "bottom");
    assert.equal(loadPetSettings(fx.configDir).roamScope, "bottom");

    const upperSaved = savePetSettings({ roamScope: "  FULLSCREEN  " }, fx.configDir);
    assert.equal(upperSaved.roamScope, "fullscreen");
    assert.equal(loadPetSettings(fx.configDir).roamScope, "fullscreen");

    const invalidSaved = savePetSettings({ roamScope: "everywhere-invalid" }, fx.configDir);
    assert.equal(invalidSaved.roamScope, "fullscreen");
    assert.equal(loadPetSettings(fx.configDir).roamScope, "fullscreen");

    // 2. UI/Rig/Skin/CSS contract guards
    const studioJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet-studio.js"), "utf8");
    const skinsJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet-skins.js"), "utf8");
    const rigJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet-rig.js"), "utf8");
    const petCss = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet.css"), "utf8");

    assert.ok(studioJs.includes("roamScope") && studioJs.includes("全屏自由漫步") && studioJs.includes("仅底部巡逻"));
    for (const key of ["peek_bottom", "peek_bottom_blink", "peek_top", "peek_top_blink", "top_pull", "hop", "yawn", "look"]) {
      assert.ok(studioJs.includes(`'${key}'`), `pet-studio.js STATE_KEYS must include ${key}`);
      assert.ok(skinsJs.includes(`case '${key}':`), `pet-skins.js getFallbackChain must include ${key}`);
    }
    assert.ok(rigJs.includes("window.__agyNativeRoamAction ="), "pet-rig.js must expose __agyNativeRoamAction");
    assert.ok(rigJs.includes("Math.hypot(numDx, numDy)"), "pet-rig.js __agyNativeStep must compute 2D displacement");
    assert.ok(rigJs.includes("has-dedicated-bottom-peek") && rigJs.includes("has-dedicated-top-peek"));
    assert.ok(rigJs.includes("peekBottomBezelY") && rigJs.includes("peekTopBezelY"));
    assert.ok(rigJs.includes("computeStageCapsuleTrim") && rigJs.includes("--stage-top-trim") && rigJs.includes("--stage-bottom-trim"));
    assert.ok(rigJs.includes("is-top-pull") && rigJs.includes("1250") && rigJs.includes("240"));
    assert.ok(
      petCss.includes('body.is-edge-peeking[data-peek-side="bottom"]:not(.has-dedicated-bottom-peek)') &&
        petCss.includes('body.is-edge-peeking[data-peek-side="top"]:not(.has-dedicated-top-peek)') &&
        petCss.includes("--stage-top-trim") &&
        petCss.includes("--stage-bottom-trim") &&
        petCss.includes(".is-hop") &&
        petCss.includes(".is-top-pull")
    );
  } finally {
    fx.cleanup();
  }
});

test("v3.4.1: tiered-high 0.5x pricing, ultra5x 130/640 migration, weekly rollover inclusive start, same-tier cleanup & weekly EMA tolerance", () => {
  const fx = createTempFixture();
  try {
    const baseMs = Date.parse("2026-11-26T00:00:00.000Z");
    // 1. Legacy ultra5x 155/680 (v3.4.1) & 52/105 on disk auto-migrates to 130/640 + 17/35 at runtime and on same-tier save
    fs.writeFileSync(
      path.join(fx.configDir, "quota_config.json"),
      JSON.stringify({
        version: 1,
        planTier: "ultra5x",
        pools: {
          gemini: {
            mode: "calibrated",
            fiveHour: { budgetUsd: 155, customBudgetUsd: false, remainingPct: 80, anchorAt: new Date(baseMs).toISOString(), resetAt: new Date(baseMs + 5 * 3600_000).toISOString() },
            weekly: { budgetUsd: 680, customBudgetUsd: false, remainingPct: 91, anchorAt: new Date(baseMs).toISOString(), resetAt: new Date(baseMs + 7 * 86400_000).toISOString() },
          },
          claudeGpt: {
            mode: "calibrated",
            fiveHour: { budgetUsd: 52, customBudgetUsd: false, remainingPct: 100, anchorAt: new Date(baseMs).toISOString(), resetAt: new Date(baseMs + 5 * 3600_000).toISOString() },
            weekly: { budgetUsd: 105, customBudgetUsd: false, remainingPct: 0, anchorAt: new Date(baseMs).toISOString(), resetAt: new Date(baseMs + 7 * 86400_000).toISOString() },
          },
        },
      }),
      "utf8"
    );

    const pools = computeQuotaPools([], { configDir: fx.configDir, nowMs: baseMs + 60_000 });
    assert.equal(pools.find((p) => p.id === "gemini").fiveHour.budgetUsd, 147);
    assert.equal(pools.find((p) => p.id === "gemini").weekly.budgetUsd, 635);
    assert.equal(pools.find((p) => p.id === "claudeGpt").fiveHour.budgetUsd, 10);
    assert.equal(pools.find((p) => p.id === "claudeGpt").weekly.budgetUsd, 19);

    // Same-tier calibrateQuota refreshes stale non-custom on-disk budgetUsd
    calibrateQuota(
      { poolId: "gemini", planTier: "ultra5x", fiveHour: { remainingPct: 96, resetInMinutes: 279 } },
      { configDir: fx.configDir, nowMs: baseMs + 120_000 }
    );
    const savedOnDisk = JSON.parse(fs.readFileSync(path.join(fx.configDir, "quota_config.json"), "utf8"));
    assert.equal(savedOnDisk.pools.gemini.fiveHour.budgetUsd, 147);
    assert.equal(savedOnDisk.pools.gemini.weekly.budgetUsd, 635);
    assert.equal(savedOnDisk.pools.claudeGpt.fiveHour.budgetUsd, 10);
    assert.equal(savedOnDisk.pools.claudeGpt.weekly.budgetUsd, 19);

    // 2. Weekly rollover includes a turn landing at exact cycleStartMs (inclusive boundary)
    const weeklyResetMs = baseMs + 7 * 86400_000;
    const rolloverPools = computeQuotaPools(
      [
        {
          model: "gemini-4-hydrogen-tiered-high",
          createdAtMs: weeklyResetMs,
          inputTokens: 10_000_000, // $10.00 @ $1.00/M -> 10/635 = 1.5748% => 98.4% left
          outputTokens: 0,
          cacheReadTokens: 0,
          totalTokens: 10_000_000,
        },
      ],
      { configDir: fx.configDir, nowMs: weeklyResetMs + 1000 }
    );
    assert.equal(rolloverPools.find((p) => p.id === "gemini").weekly.turnsSinceAnchor, 1);
    assert.equal(rolloverPools.find((p) => p.id === "gemini").weekly.remainingPct, 98.4);

    // 3. Weekly Bayesian WLS tolerates ±60m hour-granularity View Usage strings ("6d 9h" -> "6d 6h" +3h27m => 27m resetAt drift)
    const wkFx = createTempFixture();
    try {
      const t0 = Date.parse("2026-11-26T23:00:18.000Z"); // 07:00:18 BJT
      const t1 = Date.parse("2026-11-27T02:27:54.000Z"); // 10:27:54 BJT (+3h 27m 36s)
      calibrateQuota(
        {
          poolId: "gemini",
          planTier: "ultra5x",
          weekly: { remainingPct: 82, resetInText: "6d 9h" },
        },
        { configDir: wkFx.configDir, nowMs: t0 }
      );
      const wkTurns = [
        {
          model: "gemini-4-hydrogen",
          createdAtMs: t0 + 3600_000,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          totalTokens: 1,
          costUsd: 60.0, // -10% (>= minCumDeltaPct=6) -> Bayesian WLS on 635 preset gives 612.1
        },
      ];
      calibrateQuota(
        {
          poolId: "gemini",
          planTier: "ultra5x",
          weekly: { remainingPct: 72, resetInText: "6d 6h" },
        },
        { configDir: wkFx.configDir, nowMs: t1, allTurns: wkTurns }
      );
      const wkCfg = loadQuotaConfig(wkFx.configDir);
      assert.equal(wkCfg.pools.gemini.weekly.budgetSource, "learned");
      assert.equal(wkCfg.pools.gemini.weekly.customBudgetUsd, false);
      assert.equal(wkCfg.pools.gemini.weekly.budgetUsd, 612.1);

      // Reject clearly misaligned weekly cycle (>90m drift, e.g. different account)
      calibrateQuota(
        {
          poolId: "gemini",
          planTier: "ultra5x",
          weekly: { remainingPct: 60, resetInText: "5d 12h" },
        },
        { configDir: wkFx.configDir, nowMs: t1 + 3600_000, allTurns: wkTurns }
      );
      assert.equal(loadQuotaConfig(wkFx.configDir).pools.gemini.weekly.budgetUsd, 612.1);
    } finally {
      wkFx.cleanup();
    }
  } finally {
    fx.cleanup();
  }
});

test("v3.4.1+: Tab 2 date range shortcuts (3d, 15d, 90d/3m), adaptiveTrend labels, modal segmented controls & MCP schema enum", () => {
  const nowMs = Date.parse("2026-11-27T02:30:00.000Z"); // 2026-11-27 10:30 Asia/Shanghai
  const tz = "Asia/Shanghai";

  const r3d = resolveDateRange("3d", { nowMs, timeZone: tz });
  assert.deepEqual(r3d, { range: "3d", start: "2026-11-25", end: "2026-11-27" });

  const r15d = resolveDateRange("15d", { nowMs, timeZone: tz });
  assert.deepEqual(r15d, { range: "15d", start: "2026-11-13", end: "2026-11-27" });

  const r90d = resolveDateRange("90d", { nowMs, timeZone: tz });
  assert.deepEqual(r90d, { range: "90d", start: "2026-08-30", end: "2026-11-27" });

  const r3mAlias = resolveDateRange("3m", { nowMs, timeZone: tz });
  assert.deepEqual(r3mAlias, r90d);

  const fx = createTempFixture();
  try {
    const snap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      timeZone: tz,
    });
    const ov3d = computeAnalytics({ view: "overview", range: "3d" }, { snapshot: snap, nowMs, configDir: fx.configDir });
    assert.equal(ov3d.adaptiveTrend.mode, "hourly");
    assert.equal(ov3d.adaptiveTrend.buckets.length, 72);
    assert.equal(ov3d.adaptiveTrend.granularityLabel, "3天分时");

    const ov15d = computeAnalytics({ view: "overview", range: "15d" }, { snapshot: snap, nowMs, configDir: fx.configDir });
    assert.equal(ov15d.adaptiveTrend.mode, "daily");
    assert.equal(ov15d.adaptiveTrend.buckets.length, 15);
    assert.equal(ov15d.adaptiveTrend.granularityLabel, "15天趋势");

    const ov90d = computeAnalytics({ view: "overview", range: "90d" }, { snapshot: snap, nowMs, configDir: fx.configDir });
    assert.equal(ov90d.adaptiveTrend.mode, "daily");
    assert.equal(ov90d.adaptiveTrend.buckets.length, 90);
    assert.equal(ov90d.adaptiveTrend.granularityLabel, "近 3 个月趋势");
  } finally {
    fx.cleanup();
  }

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const modalHtml = fs.readFileSync(path.join(repoRoot, "ui", "modal.html"), "utf8");
  for (const [val, lbl] of [
    ["today", "今日"],
    ["3d", "3天"],
    ["7d", "7天"],
    ["15d", "15天"],
    ["30d", "30天"],
    ["90d", "3个月"],
    ["all", "全部"],
    ["custom", "自定义"],
  ]) {
    assert.ok(
      modalHtml.includes(`data-range="${val}">${lbl}</button>`),
      `modal.html missing shortcut button ${val} (${lbl})`
    );
  }
  assert.ok(modalHtml.includes('id="rangeSpanBadge"'));

  const mcpServerSrc = fs.readFileSync(path.join(repoRoot, "plugin", "mcp", "server.mjs"), "utf8");
  assert.ok(mcpServerSrc.includes('["today", "3d", "7d", "15d", "30d", "90d", "all", "custom"]'));
});

test("v3.4.2 (L4 + L1): calibration_history.jsonl ledger, EWLS online learning, drift needsSync hint & Vision OCR guards", () => {
  const fx = createTempFixture();
  try {
    const t0 = Date.parse("2026-11-26T23:00:18.000Z"); // 07:00:18 BJT
    const t1 = Date.parse("2026-11-27T02:27:54.000Z"); // 10:27:54 BJT
    const t2 = Date.parse("2026-11-27T03:14:02.000Z"); // 11:14:02 BJT

    // 1. Seed initial anchor (07:00:18)
    calibrateQuota(
      {
        planTier: "ultra5x",
        source: "test_seed",
        pools: {
          gemini: {
            fiveHour: { remainingPct: 96, resetInText: "4h 39m" },
            weekly: { remainingPct: 82, resetInText: "6d 9h" },
          },
        },
      },
      { configDir: fx.configDir, nowMs: t0 }
    );

    // Check needsSync triggers on >= 8% 5h drop OR >= 2h age
    const spendTurns = [
      {
        model: "gemini-4-hydrogen",
        createdAtMs: t0 + 30 * 60_000,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 1,
        costUsd: Math.ceil(147 * (DRIFT_SYNC_FIVE_HOUR_DROP_PCT / 100)) + 1, // $13 / $147 = 8.84% >= 8%
      },
    ];
    const poolsAfterSpend = computeQuotaPools(spendTurns, {
      configDir: fx.configDir,
      nowMs: t0 + 45 * 60_000,
    });
    const gSpend = poolsAfterSpend.find((p) => p.id === "gemini");
    assert.equal(gSpend.fiveHour.needsSync, true);
    assert.equal(gSpend.fiveHour.syncHintReason, "spend");

    const poolsIdleAfterAge = computeQuotaPools([], {
      configDir: fx.configDir,
      nowMs: t0 + DRIFT_SYNC_MAX_AGE_MS + 60_000,
    });
    assert.equal(poolsIdleAfterAge.find((p) => p.id === "gemini").fiveHour.needsSync, false);

    const poolsAfterAge = computeQuotaPools(
      [
        {
          model: "gemini-4-hydrogen",
          createdAtMs: t0 + 30 * 60_000,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          totalTokens: 1,
          costUsd: 1.0, // < 8% drop, but turnsSinceAnchor > 0 + >= 2h age
        },
      ],
      {
        configDir: fx.configDir,
        nowMs: t0 + DRIFT_SYNC_MAX_AGE_MS + 60_000,
      }
    );
    const gAge = poolsAfterAge.find((p) => p.id === "gemini");
    assert.equal(gAge.fiveHour.needsSync, true);
    assert.equal(gAge.fiveHour.syncHintReason, "age");

    // 2. Second sync at 10:27:54 (-35% 5h, -8% 7d on $45.55) -> records span 1 & uses 2-point EMA (<2 spans)
    const turnsSpan1 = [
      {
        model: "gemini-4-hydrogen",
        createdAtMs: t0 + 3600_000,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 1,
        costUsd: 45.55,
      },
    ];
    const cal1 = calibrateQuota(
      {
        planTier: "ultra5x",
        source: "clipboard_ocr",
        pools: {
          gemini: {
            fiveHour: { remainingPct: 61, resetInText: "1h 12m" },
            weekly: { remainingPct: 74, resetInText: "6d 6h" },
          },
        },
      },
      { configDir: fx.configDir, nowMs: t1, allTurns: turnsSpan1 }
    );
    assert.equal(cal1.historyRecorded, true);
    assert.equal(cal1.recordedSpans.gemini.fiveHour.deltaPct, 35);
    assert.equal(cal1.recordedSpans.gemini.weekly.deltaPct, 8);

    // 3. Third sync at 11:14:02 (-19% 5h, -6% 7d on $19.87) -> >=2 spans triggers EWLS online budget!
    const turnsSpan2 = [
      ...turnsSpan1,
      {
        model: "gemini-4-hydrogen",
        createdAtMs: t1 + 20 * 60_000,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 1,
        costUsd: 19.87,
      },
    ];
    const cal2 = calibrateQuota(
      {
        planTier: "ultra5x",
        source: "clipboard_ocr",
        pools: {
          gemini: {
            fiveHour: { remainingPct: 42, resetInText: "26m" },
            weekly: { remainingPct: 68, resetInText: "6d 5h" },
          },
        },
      },
      { configDir: fx.configDir, nowMs: t2, allTurns: turnsSpan2 }
    );
    const hist = loadCalibrationHistory(fx.configDir);
    assert.equal(hist.length, 3);
    assert.ok(fs.existsSync(path.join(fx.configDir, CALIBRATION_HISTORY_FILENAME)));

    // Verify Bayesian WLS math directly matches what calibrateQuota persisted
    const ewls5 = computeEwlsBudgetUsd(hist, {
      planTier: "ultra5x",
      poolId: "gemini",
      windowKey: "fiveHour",
      nowMs: t2,
      tierBudgetUsd: 147,
    });
    assert.ok(ewls5 && ewls5.spanCount === 1); // same-cycle contiguous spans telescope into 1 macro-span!
    assert.ok(ewls5.budgetUsd >= 100 && ewls5.budgetUsd <= 160);
    assert.equal(cal2.config.pools.gemini.fiveHour.budgetUsd, ewls5.budgetUsd);
    assert.equal(cal2.config.pools.gemini.fiveHour.budgetSource, "learned");
    assert.equal(cal2.config.pools.gemini.fiveHour.customBudgetUsd, false);

    // Dedup guard: re-appending identical snapshot within 5s returns false
    const dup = appendCalibrationHistory(hist[hist.length - 1], fx.configDir);
    assert.equal(dup, false);
  } finally {
    fx.cleanup();
  }

  // 4. Static guards on Swift Vision OCR & Pet UI L1 wiring
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const swiftSrc = fs.readFileSync(path.join(repoRoot, "macos", "GemiPulseOverlay.swift"), "utf8");
  assert.ok(swiftSrc.includes("import Vision"));
  assert.ok(swiftSrc.includes("VNRecognizeTextRequest"));
  assert.ok(swiftSrc.includes("startClipboardQuotaWatcher"));
  assert.ok(swiftSrc.includes("handleToggleClipboardAutoSync"));

  const buildSh = fs.readFileSync(path.join(repoRoot, "macos", "build-helper.sh"), "utf8");
  assert.ok(buildSh.includes("-framework Vision"));

  const petHtml = fs.readFileSync(path.join(repoRoot, "ui", "pet.html"), "utf8");
  assert.ok(petHtml.includes('id="pillSyncHint"'));
});

test("v3.4.3: performance optimizations — LOESS scatter compaction, snapshot fingerprint cache, disk parse cache, tabScope & MCP guards", () => {
  // 1. computeMultiModelLoess downsamples large scatter arrays while preserving exact count & p98Y
  const turns = Array.from({ length: 1200 }, (_, i) => ({
    model: "gemini-4-hydrogen-high",
    inputTokens: 5_000 + i * 120,
    cacheReadTokens: 10_000 + i * 240,
    outputTokens: 600,
    ttftSec: i === 1199 ? 95.0 : 0.8 + (i % 40) * 0.05,
    streamingSec: 3.0 + (i % 20) * 0.2,
    costUsd: 0.01 + i * 0.0002,
    priced: true,
  }));
  const multi = computeMultiModelLoess(turns);
  const m = multi.metrics.ttftVsContext.models[0];
  assert.equal(m.count, 1200);
  assert.ok(m.points.length <= 180, `Expected <= 180 scatter points, got ${m.points.length}`);
  assert.equal(m.curve.length, 56);
  assert.ok(Number.isFinite(m.p98Y) && m.p98Y > 0 && m.p98Y < 10, `p98Y should ignore 95s outlier: ${m.p98Y}`);
  assert.equal(m.rawMaxY, 95);

  // 2. Snapshot fingerprint cache, tabScope payload pruning, and persistent disk parse cache hydration
  const fx = createTempFixture();
  try {
    clearTelemetryCache();
    const convId = "99999999-9999-4999-8999-999999999991";
    const logDir = path.join(fx.brainDir, convId, ".system_generated", "logs");
    fs.mkdirSync(logDir, { recursive: true });
    const logPath = path.join(logDir, "transcript.jsonl");
    const line1 = JSON.stringify({
      type: "PLANNER_RESPONSE",
      step_index: 1,
      created_at: "2026-11-28T04:00:00.000Z",
      model: "gemini-4-hydrogen-high",
      input_tokens: 1000,
      cache_read_tokens: 5000,
      output_tokens: 200,
      content: "hello",
    });
    fs.writeFileSync(logPath, `${line1}\n`, "utf8");

    const snap1 = loadTelemetrySnapshot({ antigravityDir: fx.antigravityDir, configDir: fx.configDir });
    const snap2 = loadTelemetrySnapshot({ antigravityDir: fx.antigravityDir, configDir: fx.configDir });
    assert.strictEqual(snap1, snap2, "Unchanged disk should return cached snapshot reference");
    assert.equal(snap1.allTurns.length, 1);

    // Compute overview twice for same range -> memoized LOESS, stepDetails & monthly series
    const an1 = computeAnalytics({ range: "all" }, { snapshot: snap1 });
    const an2 = computeAnalytics({ range: "all" }, { snapshot: snap1 });
    assert.strictEqual(an1.loess, an2.loess);
    assert.strictEqual(an1.stepDetails, an2.stepDetails);
    assert.strictEqual(an1.monthlyModelSeries, an2.monthlyModelSeries);

    // tabScope=analytics omits heavy Tab 3 fields while keeping stepDetailsTotal
    const anTab2 = computeAnalytics({ range: "all", tabScope: "analytics" }, { snapshot: snap1 });
    assert.equal(anTab2._tabScope, "analytics");
    assert.equal(anTab2.stepDetails, null);
    assert.equal(anTab2.loess, null);
    assert.equal(anTab2.stepDetailsTotal, 1);
    assert.equal(anTab2.kpi.totalTurns, 1);

    const anSteps = computeAnalytics({ range: "all", tabScope: "steps" }, { snapshot: snap1 });
    assert.ok(Array.isArray(anSteps.stepDetails) && anSteps.stepDetails.length === 1);
    assert.equal(anSteps.loess, null);

    const anLoess = computeAnalytics({ range: "all", tabScope: "loess" }, { snapshot: snap1 });
    assert.equal(anLoess.stepDetails, null);
    assert.ok(anLoess.loess && anLoess.loess.metrics);

    // Disk parse cache flush + cold RAM reset + hydrate + detect file append immediately
    const flushed = flushTelemetryParseCache(fx.configDir, fx.antigravityDir);
    assert.equal(flushed, true);
    clearTelemetryCache();
    const snapHydrated = loadTelemetrySnapshot({ antigravityDir: fx.antigravityDir, configDir: fx.configDir });
    assert.equal(snapHydrated.allTurns.length, 1);

    // Appending a turn invalidates disk/RAM snapshot fingerprint automatically
    const line2 = JSON.stringify({
      type: "PLANNER_RESPONSE",
      step_index: 2,
      created_at: "2026-11-28T04:05:00.000Z",
      model: "gemini-4-hydrogen-high",
      input_tokens: 1500,
      cache_read_tokens: 6000,
      output_tokens: 300,
      content: "world",
    });
    fs.appendFileSync(logPath, `${line2}\n`, "utf8");
    const snap3 = loadTelemetrySnapshot({ antigravityDir: fx.antigravityDir, configDir: fx.configDir });
    assert.notStrictEqual(snap3, snapHydrated, "Disk write must rebuild snapshot immediately");
    assert.equal(snap3.allTurns.length, 2);
  } finally {
    clearTelemetryCache();
    fx.cleanup();
  }

  // 3. Static guards: MCP worker never nukes all SQLite caches on normal refresh, and bridge uses soft-refresh + coalescing
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const workerSrc = fs.readFileSync(path.join(repoRoot, "plugin", "mcp", "mcp-worker.mjs"), "utf8");
  assert.ok(workerSrc.includes("refreshTelemetryCache()"), "mcp-worker should use incremental refreshTelemetryCache");
  assert.ok(!workerSrc.includes("if (args.refresh === true) clearTelemetryCache()"), "mcp-worker must not nuke all caches on refresh");

  const bundleSrc = fs.readFileSync(path.join(repoRoot, "plugin", "mcp", "app-bundle-builder.mjs"), "utf8");
  assert.ok(bundleSrc.includes("callAnalyticsCoalesced"), "MCP bridge should coalesce rapid analytics switches");
  assert.ok(bundleSrc.includes("__agySoftRefresh"), "MCP bridge 30s timer should soft-refresh without nuking caches");
  assert.ok(!bundleSrc.includes("refreshBtn.click()"), "MCP bridge must not click #refreshBtn every 30s");
});

test("heatmap quantile scaling resists extreme outlier spikes and preserves small-sample fallbacks + interactive legend", () => {
  // 1. Empty, 1-day, <4-day, and all-equal fallbacks
  const emptyScale = computeHeatmapScale([]);
  assert.equal(emptyScale.mode, "empty");
  assert.equal(classifyHeatmapLevel(0, emptyScale), 0);

  const singleScale = computeHeatmapScale([50_000]);
  assert.equal(singleScale.mode, "linear");
  assert.equal(classifyHeatmapLevel(50_000, singleScale), 4, "single active day should render at level 4");

  const equalScale = computeHeatmapScale([100, 100, 100, 100, 100]);
  assert.equal(equalScale.mode, "linear");
  assert.equal(classifyHeatmapLevel(100, equalScale), 4, "identical active days should not collapse to level 1");

  const threeScale = computeHeatmapScale([10, 60, 100]);
  assert.equal(threeScale.mode, "linear");
  assert.deepEqual(
    [10, 60, 100].map((v) => classifyHeatmapLevel(v, threeScale)),
    [1, 3, 4]
  );

  // 2. Heavy-tailed distribution with an extreme peak day (like 854.7M vs 0.01M..32.9M)
  const heavyTail = [
    10_000, 20_000, 30_000, 200_000, 840_000, 890_000,
    2_220_000, 2_870_000, 5_400_000, 6_070_000, 7_160_000, 8_570_000,
    12_820_000, 15_910_000, 19_990_000, 32_870_000,
    193_190_000, 213_170_000, 349_970_000, 356_520_000, 403_050_000, 459_240_000, 854_740_000,
  ];
  const qScale = computeHeatmapScale(heavyTail);
  assert.equal(qScale.mode, "quantile");
  const buckets = [0, 0, 0, 0, 0];
  for (const v of heavyTail) buckets[classifyHeatmapLevel(v, qScale)]++;
  assert.equal(buckets[0], 0);
  // Every non-zero level (1..4) must be meaningfully populated instead of collapsing into level 1
  for (const lvl of [1, 2, 3, 4]) {
    assert.ok(buckets[lvl] >= 4 && buckets[lvl] <= 8, `level ${lvl} should be balanced (got ${buckets[lvl]})`);
  }
  assert.equal(classifyHeatmapLevel(0, qScale), 0);
  assert.equal(classifyHeatmapLevel(32_870_000, qScale), 3);
  assert.equal(classifyHeatmapLevel(854_740_000, qScale), 4);

  // 3. End-to-end buildHeatmap8w integration with outlier day
  const fx = createTempFixture();
  try {
    const tz = "Asia/Shanghai";
    const nowMs = Date.parse("2026-11-28T10:00:00+08:00");
    const samples = [
      ["2026-11-10T10:00:00+08:00", 1_000],
      ["2026-11-12T10:00:00+08:00", 2_000],
      ["2026-11-14T10:00:00+08:00", 5_000],
      ["2026-11-16T10:00:00+08:00", 10_000],
      ["2026-11-18T10:00:00+08:00", 20_000],
      ["2026-11-20T10:00:00+08:00", 40_000],
      ["2026-11-22T10:00:00+08:00", 80_000],
      ["2026-11-26T10:00:00+08:00", 10_000_000],
    ];
    const logDir = path.join(fx.brainDir, "88888888-8888-4888-8888-888888888881", ".system_generated", "logs");
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(
      path.join(logDir, "transcript.jsonl"),
      samples
        .map(([ts, tok], idx) =>
          JSON.stringify({
            type: "PLANNER_RESPONSE",
            step_index: idx + 1,
            created_at: ts,
            model: "gemini-4-hydrogen-high",
            input_tokens: tok,
            output_tokens: 0,
          })
        )
        .join("\n") + "\n",
      "utf8"
    );
    clearTelemetryCache();
    const snap = loadTelemetrySnapshot({ antigravityDir: fx.antigravityDir, configDir: fx.configDir, timeZone: tz, nowMs });
    const an = computeAnalytics({ range: "30d", tabScope: "analytics" }, { snapshot: snap, timeZone: tz, nowMs, pools: [] });
    const activeCells = an.insights.heatmap8w.filter((c) => !c.isFuture && c.totalTokens > 0);
    assert.equal(activeCells.length, 8);
    const byDate = new Map(activeCells.map((c) => [c.date, c.level]));
    assert.equal(byDate.get("2026-11-10"), 1);
    assert.equal(byDate.get("2026-11-16"), 2);
    assert.equal(byDate.get("2026-11-20"), 3);
    assert.equal(byDate.get("2026-11-26"), 4);
  } finally {
    clearTelemetryCache();
    fx.cleanup();
  }

  // 4. UI legend hover tooltip + highlight wiring guard
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const chartsSrc = fs.readFileSync(path.join(repoRoot, "ui", "insights-charts.js"), "utf8");
  assert.ok(chartsSrc.includes("attachHeatmapScaleLegend"), "charts should wire interactive heatmap scale legend");
  assert.ok(chartsSrc.includes("buildHeatmapLegendMeta"), "charts should compute legend range tooltips");
  assert.ok(chartsSrc.includes("dataset.highlightLevel"), "legend hover should cross-highlight matching cells");
  const cssSrc = fs.readFileSync(path.join(repoRoot, "ui", "styles.css"), "utf8");
  assert.ok(cssSrc.includes('[data-highlight-level="4"]'), "styles should support legend hover cell highlighting");
});

test("v3.0 (quota_v3): extractEffortTier, getGeminiQuotaFamilyMultiplier, getTurnQuotaCostUsd, transcript fusion & raw costUsd preservation", () => {
  assert.equal(QUOTA_COST_BASIS, "quota_v3");
  assert.equal(QUOTA_CACHE_READ_WEIGHT, 0.50);
  assert.deepEqual(GEMINI_EFFORT_QUOTA_MULTIPLIERS, {
    low: 0.30,
    medium: 0.50,
    high: 1.00,
    xhigh: 1.40,
  });
  assert.deepEqual(GEMINI_FAMILY_QUOTA_MULTIPLIERS, {
    neon: 1.40,
    carbon: 0.80,
    default: 1.00,
  });

  // 1. extractEffortTier & getGeminiQuotaFamilyMultiplier
  assert.equal(extractEffortTier("Gemini 4 Neon (XHigh)", "gemini-4-neon-xhigh"), "xhigh");
  assert.equal(extractEffortTier("Gemini 4 Carbon (High)", "gemini-4-carbon-high"), "high");
  assert.equal(extractEffortTier("Gemini 4 Hydrogen (Medium)", "gemini-4-hydrogen-medium"), "medium");
  assert.equal(extractEffortTier("Gemini 4 Hydrogen (Low)", "gemini-4-hydrogen-low"), "low");
  assert.equal(extractEffortTier("Gemini 4 Hydrogen (Tiered High)", null), "high");
  assert.equal(extractEffortTier("Gemini 4 Hydrogen (Tiered Medium)", null), "medium");
  assert.equal(extractEffortTier(null, "gemini-4-neon-xhigh", null), "xhigh");
  assert.equal(extractEffortTier(null, null, "gemini-4-hydrogen-low"), "low");
  assert.equal(extractEffortTier(null, "claude-opus-5-5-high", null), "high");
  assert.equal(extractEffortTier("Gemini 4 Hydrogen", "gemini-4-hydrogen", "gemini-4-hydrogen"), null);
  assert.equal(extractEffortTier("Gemini Pro Orchestrator", "gemini-pro-orchestrator", null), null);
  assert.equal(extractEffortTier("Gemini Pro Orchestrator (High)", "gemini-pro-orchestrator-carbon-high", null), "high");
  assert.equal(extractEffortTier(null, null, null), null);

  assert.equal(getGeminiQuotaFamilyMultiplier("gemini-4-neon-xhigh"), 1.40);
  assert.equal(getGeminiQuotaFamilyMultiplier("gemini-pro-orchestrator-neon"), 1.40);
  assert.equal(getGeminiQuotaFamilyMultiplier("gemini-4-carbon-high"), 0.80);
  assert.equal(getGeminiQuotaFamilyMultiplier("gemini-pro-orchestrator"), 0.80);
  assert.equal(getGeminiQuotaFamilyMultiplier("gemini-pro-orchestrator-carbon"), 0.80);
  assert.equal(getGeminiQuotaFamilyMultiplier("gemini-4-hydrogen-high"), 1.00);
  assert.equal(getGeminiQuotaFamilyMultiplier("gemini-4-argon"), 1.00);
  assert.equal(getGeminiQuotaFamilyMultiplier("gemini-3.8-flash-n"), 1.00);

  // 2. getTurnQuotaCostUsd synthetic fallback (no token breakdown) on gemini vs claudeGpt
  assert.ok(Math.abs(getTurnQuotaCostUsd({ model: "gemini-4-hydrogen", effortTier: "low", costUsd: 10 }, "gemini") - 3.0) < 1e-9);
  assert.ok(Math.abs(getTurnQuotaCostUsd({ model: "gemini-4-hydrogen", effortTier: "medium", costUsd: 10 }, "gemini") - 5.0) < 1e-9);
  assert.ok(Math.abs(getTurnQuotaCostUsd({ model: "gemini-4-carbon", effortTier: "high", costUsd: 10 }, "gemini") - 8.0) < 1e-9);
  assert.ok(Math.abs(getTurnQuotaCostUsd({ model: "gemini-4-neon", effortTier: "xhigh", costUsd: 10 }, "gemini") - 19.6) < 1e-9);
  assert.ok(Math.abs(getTurnQuotaCostUsd({ model: "gemini-4-neon", effortTier: null, costUsd: 10 }, "gemini") - 14.0) < 1e-9);
  assert.ok(Math.abs(getTurnQuotaCostUsd({ model: "gemini-pro-orchestrator", effortTier: null, costUsd: 10 }, "gemini") - 8.0) < 1e-9);
  assert.ok(Math.abs(getTurnQuotaCostUsd({ model: "claude-opus-5-5-high", effortTier: "xhigh", costUsd: 10 }, "claudeGpt") - 10.0) < 1e-9);

  // 3. getTurnQuotaCostUsd with token breakdown: 0.50x cacheRead, NO >200k surcharge, and raw costUsd untouched
  // Claude Opus 5.5 ($5 input, $25 output, $0.50 cacheRead): 250k input + 1M cacheRead + 100k output (>200k ctx!)
  // quota_v3 base = (0.25*5 + 1.0*0.50*0.50 + 0.1*25) = 1.25 + 0.25 + 2.50 = $4.00 (no >200k 2x surcharge!)
  const claudeTokenTurn = {
    model: "claude-opus-5-5-high",
    effortTier: "xhigh",
    inputTokens: 250_000,
    cacheReadTokens: 1_000_000,
    outputTokens: 100_000,
    costUsd: 999.0, // ignored when token breakdown is present and rates exist
  };
  assert.ok(Math.abs(getTurnQuotaCostUsd(claudeTokenTurn, "claudeGpt") - 4.0) < 1e-9);
  assert.equal(claudeTokenTurn.costUsd, 999.0, "getTurnQuotaCostUsd must never mutate turn.costUsd");

  // Gemini 4 Carbon Medium ($6.25 input, $50 output, $0.625 cacheRead): 1M input + 2M cacheRead + 100k output (>200k ctx!)
  // base = 6.25 + (2 * 0.625 * 0.50) + 5.00 = 11.875; effortMult(medium)=0.50 * familyMult(carbon)=0.80 => 11.875 * 0.40 = 4.75
  const gemCarbonTurn = {
    model: "gemini-4-carbon-medium",
    effortTier: "medium",
    inputTokens: 1_000_000,
    cacheReadTokens: 2_000_000,
    outputTokens: 100_000,
    costUsd: 999.0,
  };
  assert.ok(Math.abs(getTurnQuotaCostUsd(gemCarbonTurn, "gemini") - 4.75) < 1e-9);

  // 4. End-to-end transcript loading attaches effortTier while leaving raw turn.costUsd untouched
  const fx = createTempFixture();
  try {
    clearTelemetryCache();
    const convId = "a1000000-0000-4000-8000-000000000001";
    const nowMs = Date.parse("2026-11-28T10:00:00.000Z");
    const logDir = path.join(fx.brainDir, convId, ".system_generated", "logs");
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(
      path.join(logDir, "transcript.jsonl"),
      [
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          step_index: 1,
          created_at: new Date(nowMs - 30 * 60_000).toISOString(),
          model: "gemini-4-neon-xhigh",
          input_tokens: 4_000_000, // raw costUsd = $10.00, quotaCostUsd = 10 * 1.40 * 1.40 = $19.60
          cache_read_tokens: 0,
          output_tokens: 0,
        }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          step_index: 2,
          created_at: new Date(nowMs - 20 * 60_000).toISOString(),
          model: "gemini-4-hydrogen-low",
          input_tokens: 5_000_000, // @ $2.00/M raw costUsd = $10.00, quotaCostUsd = 10 * 0.30 * 1.00 = $3.00
          cache_read_tokens: 0,
          output_tokens: 0,
        }),
      ].join("\n") + "\n",
      "utf8"
    );

    const snap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      timeZone: "Asia/Shanghai",
      nowMs,
    });
    assert.equal(snap.allTurns.length, 2);
    const tXhigh = snap.allTurns.find((t) => t.model === "gemini-4-neon-xhigh");
    const tLow = snap.allTurns.find((t) => t.model === "gemini-4-hydrogen-low");
    assert.equal(tXhigh.effortTier, "xhigh");
    assert.ok(Math.abs(tXhigh.costUsd - 10.0) < 1e-9, "raw turn.costUsd must stay untouched");
    assert.equal(tLow.effortTier, "low");
    assert.ok(Math.abs(tLow.costUsd - 10.0) < 1e-9, "raw turn.costUsd must stay untouched");

    const pools = computeQuotaPools(snap.allTurns, { configDir: fx.configDir, nowMs, detectAccount: false });
    const gPool = pools.find((p) => p.id === "gemini");
    assert.equal(pools.costBasis, "quota_v3");
    assert.ok(Math.abs(gPool.fiveHour.usedCostUsd - 20.0) < 1e-9);
    assert.ok(Math.abs(gPool.fiveHour.usedQuotaCostUsd - 22.6) < 1e-9);
    // 100 - (22.6 / 455 * 100) = 95.033 -> 95.0
    assert.equal(gPool.fiveHour.estimatedRemainingPct, 95);
  } finally {
    clearTelemetryCache();
    fx.cleanup();
  }
});

test("v3.0 (quota_v3): budgetSource lifecycle, tier-switch non-stickiness & effort_v2 -> quota_v3 config migration", () => {
  const fx = createTempFixture();
  try {
    const t0 = Date.parse("2026-11-27T02:00:00.000Z");

    // 1. Fresh config starts on "preset" with customBudgetUsd: false
    const freshCfg = loadQuotaConfig(fx.configDir, { detectAccount: false, nowMs: t0 });
    assert.equal(freshCfg.costBasis, "quota_v3");
    assert.equal(freshCfg.pools.gemini.fiveHour.budgetSource, "preset");
    assert.equal(freshCfg.pools.gemini.fiveHour.customBudgetUsd, false);
    assert.equal(freshCfg.pools.gemini.fiveHour.budgetUsd, 455);

    // 2. Learn on ultra5x -> switch to ultra resets to ultra preset (non-sticky!) -> manual override survives tier switch
    calibrateQuota(
      {
        planTier: "ultra5x",
        poolId: "gemini",
        fiveHour: { remainingPct: 80, resetInMinutes: 240 },
      },
      { configDir: fx.configDir, nowMs: t0, detectAccount: false }
    );
    const u5Turns = [
      { model: "gemini-4-carbon", effortTier: "high", createdAtMs: t0 + 30 * 60_000, costUsd: 30.0, totalTokens: 100_000 }, // quotaCost = 24.0
    ];
    calibrateQuota(
      {
        planTier: "ultra5x",
        poolId: "gemini",
        fiveHour: { remainingPct: 60, resetInMinutes: 180 },
      },
      { configDir: fx.configDir, nowMs: t0 + 60 * 60_000, allTurns: u5Turns, detectAccount: false }
    );
    const learnedU5 = loadQuotaConfig(fx.configDir, { detectAccount: false, nowMs: t0 + 60 * 60_000 });
    assert.equal(learnedU5.pools.gemini.fiveHour.budgetSource, "learned");
    assert.equal(learnedU5.pools.gemini.fiveHour.customBudgetUsd, false);
    assert.equal(learnedU5.pools.gemini.fiveHour.budgetUsd, 123.6);

    // Switch to ultra (no ultra WLS history) -> resets cleanly to 455 preset, not sticky 123.6
    calibrateQuota({ planTier: "ultra" }, { configDir: fx.configDir, nowMs: t0 + 65 * 60_000, detectAccount: false });
    const switchedUltra = loadQuotaConfig(fx.configDir, { detectAccount: false, nowMs: t0 + 65 * 60_000 });
    assert.equal(switchedUltra.pools.gemini.fiveHour.budgetSource, "preset");
    assert.equal(switchedUltra.pools.gemini.fiveHour.customBudgetUsd, false);
    assert.equal(switchedUltra.pools.gemini.fiveHour.budgetUsd, 455);

    // Switch back to ultra5x -> recomputes ultra5x's WLS learned budget from history
    calibrateQuota({ planTier: "ultra5x" }, { configDir: fx.configDir, nowMs: t0 + 70 * 60_000, detectAccount: false });
    const switchedBackU5 = loadQuotaConfig(fx.configDir, { detectAccount: false, nowMs: t0 + 70 * 60_000 });
    assert.equal(switchedBackU5.pools.gemini.fiveHour.budgetSource, "learned");
    assert.equal(switchedBackU5.pools.gemini.fiveHour.customBudgetUsd, false);
    assert.equal(switchedBackU5.pools.gemini.fiveHour.budgetUsd, 123.6);

    // Manual override sets budgetSource="manual", customBudgetUsd=true and stays sticky across tier switch
    calibrateQuota(
      { poolId: "gemini", fiveHourBudgetUsd: 555 },
      { configDir: fx.configDir, nowMs: t0 + 75 * 60_000, detectAccount: false }
    );
    const manualCfg = loadQuotaConfig(fx.configDir, { detectAccount: false, nowMs: t0 + 75 * 60_000 });
    assert.equal(manualCfg.pools.gemini.fiveHour.budgetSource, "manual");
    assert.equal(manualCfg.pools.gemini.fiveHour.customBudgetUsd, true);
    assert.equal(manualCfg.pools.gemini.fiveHour.budgetUsd, 555);

    calibrateQuota({ planTier: "pro" }, { configDir: fx.configDir, nowMs: t0 + 80 * 60_000, detectAccount: false });
    const proAfterManual = loadQuotaConfig(fx.configDir, { detectAccount: false, nowMs: t0 + 80 * 60_000 });
    assert.equal(proAfterManual.pools.gemini.fiveHour.budgetSource, "manual");
    assert.equal(proAfterManual.pools.gemini.fiveHour.budgetUsd, 555);
    assert.equal(proAfterManual.pools.gemini.weekly.budgetSource, "preset");
    assert.equal(proAfterManual.pools.gemini.weekly.budgetUsd, 190);

    // 3. effort_v2 -> quota_v3 migration resets preset/learned on BOTH gemini & claudeGpt while preserving manual & anchors
    const legFx = createTempFixture();
    try {
      const anchorIso = new Date(t0).toISOString();
      const reset5Iso = new Date(t0 + 4 * 3600_000).toISOString();
      const reset7Iso = new Date(t0 + 5 * 86400_000).toISOString();
      fs.writeFileSync(
        path.join(legFx.configDir, "quota_config.json"),
        JSON.stringify({
          version: 1,
          costBasis: "effort_v2",
          planTier: "ultra5x",
          activeAccountKey: "acct_alpha",
          needsCalibration: false,
          pools: {
            gemini: {
              mode: "calibrated",
              fiveHour: { budgetUsd: 158, budgetSource: "learned", customBudgetUsd: false, remainingPct: 72, anchorAt: anchorIso, resetAt: reset5Iso },
              weekly: { budgetUsd: 777, budgetSource: "manual", customBudgetUsd: true, remainingPct: 88, anchorAt: anchorIso, resetAt: reset7Iso },
            },
            claudeGpt: {
              mode: "calibrated",
              fiveHour: { budgetUsd: 24, budgetSource: "learned", customBudgetUsd: false, remainingPct: 65, anchorAt: anchorIso, resetAt: reset5Iso },
              weekly: { budgetUsd: 42, budgetSource: "manual", customBudgetUsd: true, remainingPct: 90, anchorAt: anchorIso, resetAt: reset7Iso },
            },
          },
          accounts: {
            acct_alpha: {
              planTier: "ultra",
              pools: {
                gemini: {
                  mode: "calibrated",
                  fiveHour: { budgetUsd: 400, budgetSource: "preset", remainingPct: 80, anchorAt: anchorIso, resetAt: reset5Iso },
                  weekly: { budgetUsd: 1200, budgetSource: "manual", customBudgetUsd: true, remainingPct: 92, anchorAt: anchorIso, resetAt: reset7Iso },
                },
                claudeGpt: {
                  mode: "calibrated",
                  fiveHour: { budgetUsd: 50, budgetSource: "learned", remainingPct: 70, anchorAt: anchorIso, resetAt: reset5Iso },
                  weekly: { budgetUsd: 100, budgetSource: "preset", remainingPct: 95, anchorAt: anchorIso, resetAt: reset7Iso },
                },
              },
            },
          },
        }),
        "utf8"
      );
      const migrated = loadQuotaConfig(legFx.configDir, { detectAccount: false, nowMs: t0 + 60_000 });
      assert.equal(migrated.costBasis, "quota_v3");
      assert.equal(migrated.pools.gemini.mode, "calibrated");
      assert.equal(migrated.pools.gemini.fiveHour.budgetUsd, 147);
      assert.equal(migrated.pools.gemini.fiveHour.budgetSource, "preset");
      assert.equal(migrated.pools.gemini.fiveHour.remainingPct, 72);
      assert.equal(migrated.pools.gemini.fiveHour.anchorAt, anchorIso);
      assert.equal(migrated.pools.gemini.fiveHour.resetAt, reset5Iso);
      assert.equal(migrated.pools.gemini.weekly.budgetUsd, 777);
      assert.equal(migrated.pools.gemini.weekly.budgetSource, "manual");
      assert.equal(migrated.pools.gemini.weekly.customBudgetUsd, true);
      assert.equal(migrated.pools.gemini.weekly.remainingPct, 88);
      assert.equal(migrated.pools.claudeGpt.fiveHour.budgetUsd, 10);
      assert.equal(migrated.pools.claudeGpt.fiveHour.budgetSource, "preset");
      assert.equal(migrated.pools.claudeGpt.fiveHour.remainingPct, 65);
      assert.equal(migrated.pools.claudeGpt.weekly.budgetUsd, 42);
      assert.equal(migrated.pools.claudeGpt.weekly.budgetSource, "manual");
      assert.equal(migrated.accounts.acct_alpha.pools.gemini.fiveHour.budgetUsd, 455);
      assert.equal(migrated.accounts.acct_alpha.pools.gemini.fiveHour.budgetSource, "preset");
      assert.equal(migrated.accounts.acct_alpha.pools.gemini.weekly.budgetUsd, 1200);
      assert.equal(migrated.accounts.acct_alpha.pools.gemini.weekly.budgetSource, "manual");
      assert.equal(migrated.accounts.acct_alpha.pools.claudeGpt.fiveHour.budgetUsd, 30);
      assert.equal(migrated.accounts.acct_alpha.pools.claudeGpt.fiveHour.budgetSource, "preset");
      assert.equal(migrated.accounts.acct_alpha.pools.claudeGpt.weekly.budgetUsd, 55);
      assert.equal(migrated.accounts.acct_alpha.pools.claudeGpt.weekly.budgetSource, "preset");
    } finally {
      legFx.cleanup();
    }
  } finally {
    fx.cleanup();
  }
});

test("v2.0 (multi-account): app_storage.json detection, profile save/restore, turn boundary isolation & ledger partitioning", () => {
  const fx = createTempFixture();
  try {
    const appStoragePath = path.join(fx.antigravityDir, "app_storage.json");
    const writeAccount = (email) => {
      fs.writeFileSync(
        appStoragePath,
        JSON.stringify({
          "agy.onboarding.lastLoginUsername": email,
          "agy.secretToken": "do-not-expose",
        }),
        "utf8"
      );
    };

    assert.equal(detectActiveAntigravityAccount({ appStoragePath }), null);

    // 1. Account A detection & masked label
    writeAccount("  Alice.Tester@Example.com  ");
    const detA = detectActiveAntigravityAccount({ appStoragePath });
    assert.ok(detA && /^[0-9a-f]{12}$/.test(detA.accountKey));
    assert.ok(detA.accountLabel.includes("***") && !detA.accountLabel.includes("Alice.Tester"));

    const t0 = Date.parse("2026-11-27T04:00:00.000Z");
    calibrateQuota(
      {
        planTier: "ultra5x",
        pools: {
          gemini: {
            fiveHour: { remainingPct: 75, resetInMinutes: 240 },
            weekly: { remainingPct: 88, resetInDays: 5 },
          },
        },
      },
      { configDir: fx.configDir, nowMs: t0, appStoragePath }
    );
    const cfgA = loadQuotaConfig(fx.configDir, { appStoragePath, nowMs: t0 + 10_000 });
    assert.equal(cfgA.activeAccountKey, detA.accountKey);
    assert.equal(cfgA.needsCalibration, false);

    // Account A's turns before switch
    const tSwitch = t0 + 30 * 60_000;
    const preSwitchTurns = [
      { model: "gemini-4-carbon", effortTier: "high", createdAtMs: t0 + 10 * 60_000, costUsd: 50, totalTokens: 500_000 },
      { model: "gemini-4-neon", effortTier: "xhigh", createdAtMs: t0 + 20 * 60_000, costUsd: 20, totalTokens: 200_000 }, // quota=$50
    ];

    // 2. Switch OS login to Account B -> auto-saves A, resets B to fresh usage mode, sets needsCalibration=true
    writeAccount("bob.dev@example.com");
    const detB = detectActiveAntigravityAccount({ appStoragePath });
    assert.notEqual(detB.accountKey, detA.accountKey);

    const poolsBPre = computeQuotaPools(preSwitchTurns, {
      configDir: fx.configDir,
      nowMs: tSwitch,
      appStoragePath,
    });
    assert.equal(poolsBPre.account.key, detB.accountKey);
    assert.equal(poolsBPre.account.autoSwitched, true);
    assert.equal(poolsBPre.account.needsCalibration, true);
    assert.equal(poolsBPre.driftSync.syncRecommended, true);
    assert.equal(poolsBPre.driftSync.reason, "account_switch");

    // Pre-switch turns from A MUST NOT bleed into B's usage mode, rollover, or burn forecast
    const gBPre = poolsBPre.find((p) => p.id === "gemini");
    assert.equal(gBPre.sourceMode, "usage");
    assert.equal(gBPre.fiveHour.turns, 0);
    assert.equal(gBPre.fiveHour.usedCostUsd, 0);
    assert.equal(gBPre.fiveHour.usedQuotaCostUsd, 0);
    assert.equal(gBPre.burnRateUsdPerHour, 0);
    assert.equal(gBPre.estExhaustHours, null);
    assert.equal(gBPre.willExhaustBeforeReset, false);

    // Post-switch turn for Account B IS counted, and pre-switch rollover ignores A's turns
    const postSwitchTurn = {
      model: "gemini-4-hydrogen",
      effortTier: "high",
      createdAtMs: tSwitch + 10 * 60_000,
      costUsd: 12.0,
      totalTokens: 100_000,
    };
    const rolledIgnorePre = rollForwardFiveHourWindow(
      [...preSwitchTurns],
      tSwitch - 60_000,
      tSwitch + 15 * 60_000,
      5 * 3600_000,
      tSwitch
    );
    assert.equal(rolledIgnorePre.waitingForFirstTurn, true);

    const poolsBPost = computeQuotaPools([...preSwitchTurns, postSwitchTurn], {
      configDir: fx.configDir,
      nowMs: tSwitch + 20 * 60_000,
      appStoragePath,
    });
    const gBPost = poolsBPost.find((p) => p.id === "gemini");
    assert.equal(gBPost.fiveHour.turns, 1);
    assert.ok(Math.abs(gBPost.fiveHour.usedCostUsd - 12.0) < 1e-9);
    assert.ok(Math.abs(gBPost.burnRateUsdPerHour - 12.0) < 1e-9);

    // Calibrate Account B on "pro"
    calibrateQuota(
      { planTier: "pro", poolId: "gemini", fiveHour: { remainingPct: 50, resetInMinutes: 180 } },
      { configDir: fx.configDir, nowMs: tSwitch + 25 * 60_000, appStoragePath }
    );
    assert.equal(loadQuotaConfig(fx.configDir, { appStoragePath, nowMs: tSwitch + 26 * 60_000 }).needsCalibration, false);

    // 3. Switch back to Account A -> restores A's saved ultra5x profile & 75%/88% state
    writeAccount("Alice.Tester@Example.com");
    const cfgRestoredA = loadQuotaConfig(fx.configDir, { appStoragePath, nowMs: tSwitch + 30 * 60_000 });
    assert.equal(cfgRestoredA.activeAccountKey, detA.accountKey);
    assert.equal(cfgRestoredA.planTier, "ultra5x");
    assert.equal(cfgRestoredA.pools.gemini.mode, "calibrated");
    assert.equal(cfgRestoredA.pools.gemini.fiveHour.remainingPct, 75);
    assert.equal(cfgRestoredA.pools.gemini.weekly.remainingPct, 88);

    // 4. accountKey partitioning in calibration_history.jsonl isolates WLS between A and B
    const histEntries = [
      {
        capturedAt: new Date(t0 + 3600_000).toISOString(),
        capturedAtMs: t0 + 3600_000,
        costBasis: QUOTA_COST_BASIS,
        planTier: "ultra",
        accountKey: detA.accountKey,
        spans: {
          gemini: {
            fiveHour: { deltaPct: 25, spanQuotaCostUsd: 50, resetAt: new Date(t0 + 5 * 3600_000).toISOString() },
          },
        },
      },
    ];
    const ewlsA = computeEwlsBudgetUsd(histEntries, {
      planTier: "ultra",
      accountKey: detA.accountKey,
      poolId: "gemini",
      windowKey: "fiveHour",
      nowMs: t0 + 2 * 3600_000,
      tierBudgetUsd: 455,
    });
    const ewlsB = computeEwlsBudgetUsd(histEntries, {
      planTier: "ultra",
      accountKey: detB.accountKey,
      poolId: "gemini",
      windowKey: "fiveHour",
      nowMs: t0 + 2 * 3600_000,
      tierBudgetUsd: 455,
    });
    assert.ok(ewlsA && ewlsA.budgetUsd < 455);
    assert.equal(ewlsB, null);
  } finally {
    fx.cleanup();
  }
});

test("v3.0 (Bayesian WLS): macro-span aggregation, minCumDeltaPct=6 gate, [0.15x, 3.5x] clamp & legacy ledger isolation", () => {
  const t0 = Date.parse("2026-11-27T06:00:00.000Z");
  const resetA = new Date(t0 + 5 * 3600_000).toISOString();
  const resetB = new Date(t0 + 10 * 3600_000).toISOString();

  // 1. minCumDeltaPct = 6 gate
  assert.equal(EWLS_MIN_CUM_DELTA_PCT, 6);
  const belowGate = [
    {
      capturedAt: new Date(t0 + 3600_000).toISOString(),
      capturedAtMs: t0 + 3600_000,
      costBasis: QUOTA_COST_BASIS,
      planTier: "ultra",
      accountKey: "acct1",
      spans: { gemini: { fiveHour: { deltaPct: 5.5, spanQuotaCostUsd: 25, resetAt: resetA } } },
    },
  ];
  assert.equal(
    computeEwlsBudgetUsd(belowGate, { planTier: "ultra", accountKey: "acct1", poolId: "gemini", windowKey: "fiveHour", nowMs: t0 + 2 * 3600_000, tierBudgetUsd: 455 }),
    null
  );

  // 2. Same-cycle macro-span aggregation (<2% and 0%-with-spend merge into >=2% macro-span)
  const macroHistory = [
    {
      capturedAt: new Date(t0 + 10 * 60_000).toISOString(),
      capturedAtMs: t0 + 10 * 60_000,
      costBasis: QUOTA_COST_BASIS,
      planTier: "ultra",
      accountKey: "acct1",
      spans: { gemini: { fiveHour: { deltaPct: 0, spanQuotaCostUsd: 8, fromRemainingPct: 100, toRemainingPct: 100, resetAt: resetA } } },
    },
    {
      capturedAt: new Date(t0 + 20 * 60_000).toISOString(),
      capturedAtMs: t0 + 20 * 60_000,
      costBasis: QUOTA_COST_BASIS,
      planTier: "ultra",
      accountKey: "acct1",
      spans: { gemini: { fiveHour: { deltaPct: 1, spanQuotaCostUsd: 6, fromRemainingPct: 100, toRemainingPct: 99, resetAt: resetA } } },
    },
    {
      capturedAt: new Date(t0 + 30 * 60_000).toISOString(),
      capturedAtMs: t0 + 30 * 60_000,
      costBasis: QUOTA_COST_BASIS,
      planTier: "ultra",
      accountKey: "acct1",
      spans: { gemini: { fiveHour: { deltaPct: 1.5, spanQuotaCostUsd: 10, fromRemainingPct: 99, toRemainingPct: 97.5, resetAt: resetA } } },
    },
    {
      capturedAt: new Date(t0 + 6 * 3600_000).toISOString(),
      capturedAtMs: t0 + 6 * 3600_000,
      costBasis: QUOTA_COST_BASIS,
      planTier: "ultra",
      accountKey: "acct1",
      spans: { gemini: { fiveHour: { deltaPct: 8, spanQuotaCostUsd: 76, fromRemainingPct: 100, toRemainingPct: 92, resetAt: resetB } } },
    },
    // Legacy flat-USD row (missing costBasis or costBasis !== "quota_v3") without poolTurns backfill MUST be ignored
    {
      capturedAt: new Date(t0 + 6.5 * 3600_000).toISOString(),
      capturedAtMs: t0 + 6.5 * 3600_000,
      planTier: "ultra",
      accountKey: "acct1",
      spans: { gemini: { fiveHour: { deltaPct: 50, spanQuotaCostUsd: 500, resetAt: resetB } } },
    },
    // Outlier implied (> 3.5x = > $1592.5) MUST be excluded
    {
      capturedAt: new Date(t0 + 7 * 3600_000).toISOString(),
      capturedAtMs: t0 + 7 * 3600_000,
      costBasis: QUOTA_COST_BASIS,
      planTier: "ultra",
      accountKey: "acct1",
      spans: { gemini: { fiveHour: { deltaPct: 2, spanQuotaCostUsd: 40, resetAt: resetB } } }, // implied = 2000 > 1592.5
    },
  ];
  const resMacro = computeEwlsBudgetUsd(macroHistory, {
    planTier: "ultra",
    accountKey: "acct1",
    poolId: "gemini",
    windowKey: "fiveHour",
    nowMs: t0 + 8 * 3600_000,
    tierBudgetUsd: 455,
  });
  assert.ok(resMacro);
  assert.equal(resMacro.sampleCount, 2);
  assert.equal(resMacro.totalDeltaPct, 10.5);
  assert.equal(resMacro.source, "bayesian_wls");
  assert.ok(resMacro.budgetUsd >= 455 * EWLS_MIN_IMPLIED_MULT && resMacro.budgetUsd <= 455 * EWLS_MAX_IMPLIED_MULT);

  // 3. [0.15x, 3.5x] clamp verification at lower bound
  const lowExtreme = computeEwlsBudgetUsd(
    [
      {
        capturedAt: new Date(t0 + 3600_000).toISOString(),
        capturedAtMs: t0 + 3600_000,
        costBasis: QUOTA_COST_BASIS,
        planTier: "pro",
        spans: { gemini: { fiveHour: { deltaPct: 50, spanQuotaCostUsd: 5, resetAt: resetA } } }, // implied = 10 (>= 6.75 = 0.15*45)
      },
    ],
    { planTier: "pro", poolId: "gemini", windowKey: "fiveHour", nowMs: t0 + 2 * 3600_000, tierBudgetUsd: 45 }
  );
  assert.ok(lowExtreme && lowExtreme.budgetUsd >= Number((45 * EWLS_MIN_IMPLIED_MULT).toFixed(1)));
});

test("v2.0 (dedup & driftSync): 60s smart dedup with resetAt jitter, adaptive 8%/3% driftSync & UI/Swift v2 guards", () => {
  const fx = createTempFixture();
  try {
    const t0 = Date.parse("2026-11-28T05:00:00.000Z");

    // 1. 60s smart dedup: clipboard_ocr followed by raw_text 30s later with slight resetAt jitter
    const first = calibrateQuota(
      {
        planTier: "ultra",
        source: "clipboard_ocr",
        rawText: "Gemini Models\n5h limit\n82% left\nResets in 3h 10m\nWeekly limit\n91% left\nResets in 5d 2h",
      },
      { configDir: fx.configDir, nowMs: t0, detectAccount: false }
    );
    assert.equal(first.deduplicated, false);
    assert.equal(first.historyRecorded, true);
    const anchorAfterFirst = first.config.pools.gemini.fiveHour.anchorAt;
    assert.equal(loadCalibrationHistory(fx.configDir).length, 1);

    const second = calibrateQuota(
      {
        planTier: "ultra",
        source: "raw_text",
        rawText: "Gemini Models\n5h limit\n82% left\nResets in 3h 09m\nWeekly limit\n91% left\nResets in 5d 2h",
      },
      { configDir: fx.configDir, nowMs: t0 + 30_000, detectAccount: false }
    );
    assert.equal(second.deduplicated, true);
    assert.equal(second.config.pools.gemini.fiveHour.anchorAt, anchorAfterFirst);
    assert.equal(loadCalibrationHistory(fx.configDir).length, 1);

    // Direct appendCalibrationHistory 60s dedup with resetAt jitter
    const histEntry = loadCalibrationHistory(fx.configDir)[0];
    assert.equal(
      appendCalibrationHistory(
        {
          ...histEntry,
          capturedAt: new Date(t0 + 45_000).toISOString(),
          pools: {
            gemini: {
              ...histEntry.pools.gemini,
              fiveHour: {
                ...histEntry.pools.gemini.fiveHour,
                resetAt: new Date(Date.parse(histEntry.pools.gemini.fiveHour.resetAt) + 42_000).toISOString(),
              },
            },
          },
        },
        fx.configDir
      ),
      false
    );

    // After 61s, same % is NOT deduplicated
    const third = calibrateQuota(
      {
        planTier: "ultra",
        source: "raw_text",
        rawText: "Gemini Models\n5h limit\n82% left\nResets in 3h 09m\nWeekly limit\n91% left\nResets in 5d 2h",
      },
      { configDir: fx.configDir, nowMs: t0 + 61_000, detectAccount: false }
    );
    assert.equal(third.deduplicated, false);

    // P2-5: 60s dedup does NOT suppress a calibration whose resetAt shifted beyond 20m (5h) / 90m (7d)
    const shiftedReset = calibrateQuota(
      {
        planTier: "ultra",
        source: "raw_text",
        rawText: "Gemini Models\n5h limit\n82% left\nResets in 4h 30m\nWeekly limit\n91% left\nResets in 5d 2h",
      },
      { configDir: fx.configDir, nowMs: t0 + 80_000, detectAccount: false }
    );
    assert.equal(shiftedReset.deduplicated, false);

    // P1-1: switchAccount sets needsCalibration=true with 100/100; calibrating 100/100 within 60s must NOT deduplicate
    const swFx = createTempFixture();
    try {
      calibrateQuota(
        { switchAccount: true, planTier: "ultra" },
        { configDir: swFx.configDir, nowMs: t0, detectAccount: false }
      );
      assert.equal(loadQuotaConfig(swFx.configDir, { detectAccount: false, nowMs: t0 }).needsCalibration, true);
      const postSwitchCal = calibrateQuota(
        {
          planTier: "ultra",
          source: "clipboard_ocr",
          rawText: "Gemini Models\n5h limit\n100% remaining\nWeekly limit\n100% remaining\nClaude and GPT models\n5h limit\n100% remaining\nWeekly limit\n100% remaining",
        },
        { configDir: swFx.configDir, nowMs: t0 + 15_000, detectAccount: false }
      );
      assert.equal(postSwitchCal.deduplicated, false);
      assert.equal(postSwitchCal.config.needsCalibration, false);
    } finally {
      swFx.cleanup();
    }

    // P1-2: explicit accountKey is honored by loadQuotaConfig & calibrateQuota when detectAccount: false
    const acctFx = createTempFixture();
    try {
      calibrateQuota(
        {
          accountKey: "acct_alpha",
          accountLabel: "al***@example.com",
          planTier: "ultra",
          poolId: "gemini",
          fiveHour: { remainingPct: 88, resetInMinutes: 200 },
        },
        { configDir: acctFx.configDir, nowMs: t0, detectAccount: false }
      );
      calibrateQuota(
        {
          accountKey: "acct_beta",
          accountLabel: "be***@example.com",
          planTier: "pro",
          poolId: "gemini",
          fiveHour: { remainingPct: 45, resetInMinutes: 120 },
        },
        { configDir: acctFx.configDir, nowMs: t0 + 5_000, detectAccount: false }
      );
      const loadedAlpha = loadQuotaConfig(acctFx.configDir, {
        accountKey: "acct_alpha",
        detectAccount: false,
        nowMs: t0 + 10_000,
      });
      assert.equal(loadedAlpha.activeAccountKey, "acct_alpha");
      assert.equal(loadedAlpha.activeAccountLabel, "al***@example.com");
      assert.equal(loadedAlpha.planTier, "ultra");
      assert.equal(loadedAlpha.pools.gemini.fiveHour.remainingPct, 88);
      assert.equal(loadedAlpha.accounts.acct_beta.pools.gemini.fiveHour.remainingPct, 45);
    } finally {
      acctFx.cleanup();
    }

    // 2. Adaptive percent-based driftSync: >= 8% 5h, >= 3% 7d, needsCalibration
    assert.equal(DRIFT_SYNC_FIVE_HOUR_DROP_PCT, 8);
    assert.equal(DRIFT_SYNC_WEEKLY_DROP_PCT, 3);

    // Below both 8% (5h) and 3% (7d)
    const dsBelow = computeDriftSyncMeta(
      [
        {
          sourceMode: "calibrated",
          fiveHour: { calibratedAt: new Date(t0).toISOString(), turnsSinceAnchor: 1, estimatedDropPct: 7.9, costSinceAnchorUsd: 31.6, quotaCostSinceAnchorUsd: 31.6 },
          weekly: { calibratedAt: new Date(t0).toISOString(), turnsSinceAnchor: 1, estimatedDropPct: 2.9, costSinceAnchorUsd: 39.1, quotaCostSinceAnchorUsd: 39.1 },
        },
      ],
      { needsCalibration: false },
      t0 + 30 * 60_000
    );
    assert.equal(dsBelow.syncRecommended, false);
    assert.equal(dsBelow.reason, null);

    // >= 8% 5h trigger
    const ds5h = computeDriftSyncMeta(
      [
        {
          sourceMode: "calibrated",
          fiveHour: { calibratedAt: new Date(t0).toISOString(), turnsSinceAnchor: 1, estimatedDropPct: 8.0, costSinceAnchorUsd: 32, quotaCostSinceAnchorUsd: 32 },
          weekly: { calibratedAt: new Date(t0).toISOString(), turnsSinceAnchor: 1, estimatedDropPct: 2.37, costSinceAnchorUsd: 32, quotaCostSinceAnchorUsd: 32 },
        },
      ],
      { needsCalibration: false },
      t0 + 30 * 60_000
    );
    assert.equal(ds5h.syncRecommended, true);
    assert.equal(ds5h.reason, "spend");
    assert.equal(ds5h.max5hDropPct, 8);

    // >= 3% 7d trigger (even while 5h is waitingForFirstTurn or < 8%)
    const ds7d = computeDriftSyncMeta(
      [
        {
          sourceMode: "calibrated",
          fiveHour: { waitingForFirstTurn: true, calibratedAt: new Date(t0).toISOString(), turnsSinceAnchor: 0, estimatedDropPct: 0 },
          weekly: { calibratedAt: new Date(t0).toISOString(), turnsSinceAnchor: 2, estimatedDropPct: 3.1, costSinceAnchorUsd: 42, quotaCostSinceAnchorUsd: 42 },
        },
      ],
      { needsCalibration: false },
      t0 + 30 * 60_000
    );
    assert.equal(ds7d.syncRecommended, true);
    assert.equal(ds7d.reason, "spend");
    assert.equal(ds7d.maxWeeklyDropPct, 3.1);

    // needsCalibration -> account_switch + computePetState pill.needsSync
    const dsAcct = computeDriftSyncMeta([], { needsCalibration: true }, t0);
    assert.equal(dsAcct.syncRecommended, true);
    assert.equal(dsAcct.reason, "account_switch");
    assert.equal(dsAcct.needsCalibration, true);

    const emptySnap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      timeZone: "Asia/Shanghai",
      nowMs: t0,
    });
    const petNeedsCal = computePetState(
      emptySnap,
      Object.assign(
        [
          {
            id: "gemini",
            sourceMode: "usage",
            fiveHour: { remainingPct: null, estimatedRemainingPct: 100 },
            weekly: { remainingPct: null, estimatedRemainingPct: 100 },
          },
        ],
        { costBasis: QUOTA_COST_BASIS, account: { key: "acct1", needsCalibration: true }, driftSync: dsAcct }
      ),
      { nowMs: t0 }
    );
    assert.equal(petNeedsCal.pill.needsSync, true);
    assert.equal(petNeedsCal.pill.syncHintReason, "account_switch");
  } finally {
    clearTelemetryCache();
    fx.cleanup();
  }

  // 3. Static UI & Swift v2 guards
  const petRigSrc = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet-rig.js"), "utf8");
  assert.ok(petRigSrc.includes("hysteresisPctCache.clear()"), "pet-rig.js must clear hysteresisPctCache");
  assert.ok(petRigSrc.includes("deadband = 0.4"), "pet-rig.js must use 0.4% hysteresis deadband");
  assert.ok(petRigSrc.includes("deduplicated"), "pet-rig.js must handle deduplicated response");
  assert.ok(petRigSrc.includes("popoverAccountBadge"), "pet-rig.js must wire popoverAccountBadge");
  assert.ok(petRigSrc.includes("accountSwitchBanner"), "pet-rig.js must wire accountSwitchBanner");

  const modalSrc = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "modal-app.js"), "utf8");
  assert.ok(modalSrc.includes("fiveHour: 455, weekly: 1110"), "modal-app.js must use ultra 455/1110 hints");
  assert.ok(modalSrc.includes("fiveHour: 147, weekly: 635"), "modal-app.js must use ultra5x 147/635 hints");
  assert.ok(modalSrc.includes("fiveHour: 45, weekly: 190"), "modal-app.js must use pro 45/190 hints");
  assert.ok(modalSrc.includes("deadband = 0.4"), "modal-app.js must use 0.4% hysteresis deadband");
  assert.ok(modalSrc.includes("mCalBudgetSourceBadge"), "modal-app.js must render budgetSource badge");

  const swiftSrc = fs.readFileSync(path.join(PROJECT_ROOT, "macos", "GemiPulseOverlay.swift"), "utf8");
  assert.ok(swiftSrc.includes("lastAutoSyncedChangeCount"), "Swift must track lastAutoSyncedChangeCount");
  assert.ok(swiftSrc.includes("alreadyAutoSynced"), "Swift must resolve alreadyAutoSynced on clipboard dedup");
});


test("v3.0 (quota_v3 Flaw 1-4): 100%-idle recovery, 5h cycle-origin synthesis, cross-costBasis backfill, telescoping, adaptive prior, dynamic WLS & partial calibration", () => {
  const iso = (ms) => new Date(ms).toISOString();

  // 1. Flaw 1 Fix: 100%-idle (resetAt = anchor + 5h) -> <100% active 5h calibration with shifted resetAt (+38m > 20m tol)
  const fx1 = createTempFixture();
  try {
    const t0 = Date.parse("2026-11-28T01:00:00.000Z");
    const t1 = t0 + 98 * 60_000; // +1h38m
    calibrateQuota(
      {
        planTier: "ultra",
        poolId: "claudeGpt",
        fiveHour: { remainingPct: 100, resetInMinutes: 300 }, // idle placeholder reset = t0 + 5h
      },
      { configDir: fx1.configDir, nowMs: t0, detectAccount: false }
    );
    const activeTurns = [
      { model: "claude-opus-5-5-high", createdAtMs: t0 + 40 * 60_000, costUsd: 3.3 },
    ];
    const cal1 = calibrateQuota(
      {
        planTier: "ultra",
        poolId: "claudeGpt",
        fiveHour: { remainingPct: 89, resetInMinutes: 240 }, // resetAt = t1 + 4h = t0 + 5h + 38m (+38m > 20m!)
      },
      { configDir: fx1.configDir, nowMs: t1, allTurns: activeTurns, detectAccount: false }
    );
    assert.ok(cal1.recordedSpans?.claudeGpt?.fiveHour, "Flaw 1 must recover 100% -> 89% span despite +38m resetAt shift");
    assert.equal(cal1.recordedSpans.claudeGpt.fiveHour.fromRemainingPct, 100);
    assert.equal(cal1.recordedSpans.claudeGpt.fiveHour.toRemainingPct, 89);
    assert.equal(cal1.recordedSpans.claudeGpt.fiveHour.deltaPct, 11);

    // Omitted-span ledger reconstruction in computeEwlsBudgetUsd also recovers 100%-idle -> 89% from rec.pools
    const omittedSpansHist = [
      {
        capturedAt: iso(t0),
        capturedAtMs: t0,
        costBasis: "effort_v2",
        planTier: "ultra",
        accountKey: "acct_f1",
        pools: { claudeGpt: { fiveHour: { remainingPct: 100, resetAt: iso(t0 + 5 * 3600_000) } } },
      },
      {
        capturedAt: iso(t1),
        capturedAtMs: t1,
        costBasis: "effort_v2",
        planTier: "ultra",
        accountKey: "acct_f1",
        pools: { claudeGpt: { fiveHour: { remainingPct: 89, resetAt: iso(t1 + 4 * 3600_000) } } },
      },
    ];
    const reconEwls = computeEwlsBudgetUsd(omittedSpansHist, {
      planTier: "ultra",
      accountKey: "acct_f1",
      poolId: "claudeGpt",
      windowKey: "fiveHour",
      nowMs: t1 + 5 * 60_000,
      tierBudgetUsd: 30,
      poolTurns: activeTurns,
      minTelemetryTurnMs: t0,
      includeDiagnostics: true,
    });
    assert.ok(reconEwls && reconEwls.budgetUsd > 0);
    assert.equal(reconEwls.spanCount, 1);
    assert.equal(reconEwls.totalDeltaPct, 11);
    assert.ok(Math.abs(reconEwls.spans[0].cost - 3.3) < 1e-9);
  } finally {
    fx1.cleanup();
  }

  // 2. Flaw 3 Fix: First mid-cycle 5h calibration ("90% left, Resets in 1h 32m") synthesizes [resetAt - 5h (100%) -> anchorAt (90%)]
  const fx3 = createTempFixture();
  try {
    const anchorMs = Date.parse("2026-11-28T08:00:00.000Z");
    const resetMs = anchorMs + (1 * 3600 + 32 * 60) * 1000; // Resets in 1h 32m
    const cycleStartMs = resetMs - 5 * 3600_000; // -3h 28m before anchorMs

    const coveringTurns = [
      { model: "gemini-4-hydrogen", createdAtMs: cycleStartMs - 15 * 60_000, costUsd: 5.0 }, // covers cycleStart!
      { model: "gemini-4-hydrogen", createdAtMs: cycleStartMs + 30 * 60_000, costUsd: 45.5 }, // in (cycleStart, anchorMs]
    ];
    const calOrigin = calibrateQuota(
      {
        planTier: "ultra",
        poolId: "gemini",
        fiveHour: { remainingPct: 90, resetInText: "1h 32m" },
      },
      { configDir: fx3.configDir, nowMs: anchorMs, allTurns: coveringTurns, detectAccount: false }
    );
    const originSpan = calOrigin.recordedSpans?.gemini?.fiveHour;
    assert.ok(originSpan, "Flaw 3 must synthesize origin span when turns cover cycleStart");
    assert.equal(originSpan.syntheticOrigin, true);
    assert.equal(originSpan.fromAt, iso(cycleStartMs));
    assert.equal(originSpan.toAt, iso(anchorMs));
    assert.equal(originSpan.fromRemainingPct, 100);
    assert.equal(originSpan.toRemainingPct, 90);
    assert.equal(originSpan.deltaPct, 10);
    assert.ok(Math.abs(originSpan.spanQuotaCostUsd - 45.5) < 1e-9);

    // Guard A: empty turns ([]) MUST NOT synthesize a $0 origin span
    const fxEmpty = createTempFixture();
    try {
      const calEmpty = calibrateQuota(
        {
          planTier: "ultra",
          poolId: "gemini",
          fiveHour: { remainingPct: 90, resetInText: "1h 32m" },
        },
        { configDir: fxEmpty.configDir, nowMs: anchorMs, allTurns: [], detectAccount: false }
      );
      assert.equal(calEmpty.recordedSpans?.gemini?.fiveHour, undefined, "empty turns must never synthesize $0 origin span");
    } finally {
      fxEmpty.cleanup();
    }

    // Guard B: turns starting AFTER cycleStart + 5m MUST NOT synthesize an incomplete origin span
    const fxLate = createTempFixture();
    try {
      const lateTurns = [
        { model: "gemini-4-hydrogen", createdAtMs: cycleStartMs + 20 * 60_000, costUsd: 45.5 },
      ];
      const calLate = calibrateQuota(
        {
          planTier: "ultra",
          poolId: "gemini",
          fiveHour: { remainingPct: 90, resetInText: "1h 32m" },
        },
        { configDir: fxLate.configDir, nowMs: anchorMs, allTurns: lateTurns, detectAccount: false }
      );
      assert.equal(calLate.recordedSpans?.gemini?.fiveHour, undefined, "partial telemetry starting after cycleStart+5m must not synthesize origin span");
    } finally {
      fxLate.cleanup();
    }
  } finally {
    fx3.cleanup();
  }

  // 3. Flaw 2 & 4 Fix: cross-costBasis backfill, full telescoping, minCumDeltaPct=6, qWeight=min(1, dp/8), adaptive prior 0.50->0.15
  const tBase = Date.parse("2026-11-28T02:00:00.000Z");
  const cycleReset = iso(tBase + 5 * 3600_000);
  const crossBasisTurns = [
    { model: "gemini-4-hydrogen", createdAtMs: tBase - 10 * 60_000, costUsd: 1 },
    { model: "gemini-4-neon-xhigh", createdAtMs: tBase + 20 * 60_000, effortTier: "xhigh", inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0 }, // 2.50 * 1.4 * 1.4 = 4.90
    { model: "gemini-4-carbon-high", createdAtMs: tBase + 40 * 60_000, effortTier: "high", inputTokens: 2_000_000, outputTokens: 0, cacheReadTokens: 0 }, // 12.50 * 1.0 * 0.8 = 10.00
    { model: "gemini-4-hydrogen", createdAtMs: tBase + 70 * 60_000, effortTier: "high", inputTokens: 5_000_000, outputTokens: 0, cacheReadTokens: 0 }, // 10.00
  ];
  // 3 contiguous same-cycle effort_v2 spans: 100->97, 97->93, 93->89 (total deltaPct = 11, total quotaCost = 24.90)
  const crossHist = [
    {
      capturedAt: iso(tBase + 30 * 60_000),
      capturedAtMs: tBase + 30 * 60_000,
      costBasis: "effort_v2",
      planTier: "ultra",
      accountKey: "acct_tele",
      spans: {
        gemini: {
          fiveHour: {
            fromAt: iso(tBase),
            toAt: iso(tBase + 30 * 60_000),
            resetAt: cycleReset,
            fromRemainingPct: 100,
            toRemainingPct: 97,
            deltaPct: 3,
            spanQuotaCostUsd: 999, // stale effort_v2 cost MUST be recomputed from crossBasisTurns!
          },
        },
      },
    },
    {
      capturedAt: iso(tBase + 50 * 60_000),
      capturedAtMs: tBase + 50 * 60_000,
      costBasis: "effort_v2",
      planTier: "ultra",
      accountKey: "acct_tele",
      spans: {
        gemini: {
          fiveHour: {
            fromAt: iso(tBase + 30 * 60_000),
            toAt: iso(tBase + 50 * 60_000),
            resetAt: cycleReset,
            fromRemainingPct: 97,
            toRemainingPct: 93,
            deltaPct: 4,
            spanQuotaCostUsd: 999,
          },
        },
      },
    },
    {
      capturedAt: iso(tBase + 80 * 60_000),
      capturedAtMs: tBase + 80 * 60_000,
      costBasis: "effort_v2",
      planTier: "ultra",
      accountKey: "acct_tele",
      spans: {
        gemini: {
          fiveHour: {
            fromAt: iso(tBase + 50 * 60_000),
            toAt: iso(tBase + 80 * 60_000),
            resetAt: cycleReset,
            fromRemainingPct: 93,
            toRemainingPct: 89,
            deltaPct: 4,
            spanQuotaCostUsd: 999,
          },
        },
      },
    },
  ];
  const teleRes = computeEwlsBudgetUsd(crossHist, {
    planTier: "ultra",
    accountKey: "acct_tele",
    poolId: "gemini",
    windowKey: "fiveHour",
    nowMs: tBase + 90 * 60_000,
    tierBudgetUsd: 455,
    poolTurns: crossBasisTurns,
    includeDiagnostics: true,
  });
  assert.ok(teleRes);
  assert.equal(teleRes.sampleCount, 1, "3 contiguous same-cycle spans must telescope into 1 macro-span");
  assert.equal(teleRes.totalDeltaPct, 11);
  assert.ok(Math.abs(teleRes.spans[0].cost - 24.9) < 1e-6, `Expected backfilled quotaCost=24.9, got ${teleRes.spans[0].cost}`);
  assert.equal(teleRes.spans[0].qWeight, 1); // min(1, 11/8) = 1
  // empBudget = 100 * 24.9 / 11 = 226.36 -> |226.36 - 455| / 455 = 50.2% > 35% & totalDeltaPct 11 >= 10 -> adaptive prior 0.15!
  assert.equal(teleRes.effectivePriorWeight, 0.15);

  // Without poolTurns, cross-costBasis effort_v2 spans cannot be backfilled -> null
  assert.equal(
    computeEwlsBudgetUsd(crossHist, {
      planTier: "ultra",
      accountKey: "acct_tele",
      poolId: "gemini",
      windowKey: "fiveHour",
      nowMs: tBase + 90 * 60_000,
      tierBudgetUsd: 455,
    }),
    null
  );

  // Quantization confidence min(1, dp/8) and minCumDeltaPct=6 gate + adaptive prior 0.50 when within 35% or <10%
  const qWeight4 = computeEwlsBudgetUsd(
    [
      {
        capturedAt: iso(tBase + 3600_000),
        capturedAtMs: tBase + 3600_000,
        costBasis: QUOTA_COST_BASIS,
        planTier: "ultra",
        accountKey: "acct_q",
        spans: { gemini: { fiveHour: { deltaPct: 6, spanQuotaCostUsd: 24, resetAt: cycleReset } } }, // emp=400 (within 35% of 455) & <10%
      },
    ],
    { planTier: "ultra", accountKey: "acct_q", poolId: "gemini", windowKey: "fiveHour", nowMs: tBase + 3600_000, tierBudgetUsd: 455, includeDiagnostics: true }
  );
  assert.ok(qWeight4);
  assert.equal(qWeight4.spans[0].qWeight, 0.75); // min(1, 6/8) = 0.75
  assert.equal(qWeight4.effectivePriorWeight, 0.50);

  // 4. Dynamic in-memory WLS hydration in computeQuotaPools + Non-destructive partial calibration
  const fxDyn = createTempFixture();
  try {
    const dynNow = Date.parse("2026-11-28T06:00:00.000Z");
    fs.writeFileSync(
      path.join(fxDyn.configDir, "quota_config.json"),
      JSON.stringify({
        version: 1,
        costBasis: "effort_v2",
        planTier: "ultra",
        needsCalibration: false,
        pools: {
          gemini: {
            mode: "calibrated",
            fiveHour: { budgetUsd: 400, budgetSource: "preset", remainingPct: 90, anchorAt: iso(dynNow - 10 * 60_000), resetAt: iso(dynNow + 4 * 3600_000) },
            weekly: { budgetUsd: 1350, budgetSource: "manual", customBudgetUsd: true, remainingPct: 80, anchorAt: iso(dynNow - 10 * 60_000), resetAt: iso(dynNow + 5 * 86400_000) },
          },
          claudeGpt: {
            mode: "calibrated",
            fiveHour: { budgetUsd: 50, budgetSource: "preset", remainingPct: 85, anchorAt: iso(dynNow - 10 * 60_000), resetAt: iso(dynNow + 4 * 3600_000) },
            weekly: { budgetUsd: 100, budgetSource: "preset", remainingPct: 92, anchorAt: iso(dynNow - 10 * 60_000), resetAt: iso(dynNow + 5 * 86400_000) },
          },
        },
      }),
      "utf8"
    );
    // Write a legacy effort_v2 ledger entry with 10% delta that backfills to $30 quota cost (emp=$300 vs prior $455)
    appendCalibrationHistory(
      {
        capturedAt: iso(dynNow - 30 * 60_000),
        costBasis: "effort_v2",
        planTier: "ultra",
        pools: { gemini: { fiveHour: { remainingPct: 80, resetAt: iso(dynNow + 4 * 3600_000) } } },
        spans: {
          gemini: {
            fiveHour: {
              fromAt: iso(dynNow - 90 * 60_000),
              toAt: iso(dynNow - 30 * 60_000),
              resetAt: iso(dynNow + 4 * 3600_000),
              fromRemainingPct: 90,
              toRemainingPct: 80,
              deltaPct: 10,
              spanQuotaCostUsd: 999,
            },
          },
        },
      },
      fxDyn.configDir
    );
    const dynTurns = [
      { model: "gemini-4-hydrogen", createdAtMs: dynNow - 120 * 60_000, costUsd: 1 }, // covers fromAt
      { model: "gemini-4-hydrogen", createdAtMs: dynNow - 60 * 60_000, costUsd: 30 }, // in (fromAt, toAt]
    ];
    const dynPools = computeQuotaPools(dynTurns, { configDir: fxDyn.configDir, nowMs: dynNow, detectAccount: false });
    const gDyn = dynPools.find((p) => p.id === "gemini");
    assert.equal(gDyn.fiveHour.budgetSource, "learned", "computeQuotaPools must dynamically hydrate learned budget via backfilled WLS");
    assert.ok(gDyn.fiveHour.budgetUsd < 455);
    assert.equal(gDyn.fiveHour.wlsSamples, 1);
    assert.equal(gDyn.weekly.budgetSource, "manual", "manual weekly budget must remain untouched by dynamic WLS");
    assert.equal(gDyn.weekly.budgetUsd, 1350);

    // Non-destructive partial calibration: updating only gemini.fiveHour must preserve gemini.weekly and claudeGpt.*
    const preWeeklyReset = gDyn.weekly.resetAt;
    const cPre5 = dynPools.find((p) => p.id === "claudeGpt").fiveHour.remainingPct;
    const cPre7 = dynPools.find((p) => p.id === "claudeGpt").weekly.remainingPct;
    calibrateQuota(
      { pools: { gemini: { mode: "calibrated", fiveHour: { remainingPct: 75, resetInMinutes: 180 } } } },
      { configDir: fxDyn.configDir, nowMs: dynNow + 5 * 60_000, detectAccount: false }
    );
    const afterPartial = loadQuotaConfig(fxDyn.configDir, { detectAccount: false, nowMs: dynNow + 5 * 60_000 });
    assert.equal(afterPartial.pools.gemini.fiveHour.remainingPct, 75);
    assert.equal(afterPartial.pools.gemini.weekly.remainingPct, 80);
    assert.equal(afterPartial.pools.gemini.weekly.resetAt, preWeeklyReset);
    assert.equal(afterPartial.pools.claudeGpt.fiveHour.remainingPct, cPre5);
    assert.equal(afterPartial.pools.claudeGpt.weekly.remainingPct, cPre7);
  } finally {
    fxDyn.cleanup();
  }
});

test("v3.0 (passive swarm models sync): extracts Gemini 5h from steps/<N>/output.txt, excludes Claude/GPT & >5h resets, and enforces guards", () => {
  const fx = createTempFixture();
  try {
    clearTelemetryCache();
    const convId = "b1000000-0000-4000-8000-000000000001";
    const convClaudeOnly = "b2000000-0000-4000-8000-000000000002";
    const t0 = Date.parse("2026-11-28T10:00:00.000Z");
    const tModels = t0 + 10 * 60_000;
    const gemResetIso = new Date(tModels + 3 * 3600_000).toISOString();

    // Write valid swarm(models) output.txt referenced by truncated GENERIC line in transcript.jsonl
    const convRoot = path.join(fx.brainDir, convId);
    const stepDir = path.join(convRoot, ".system_generated", "steps", "12");
    const logDir = path.join(convRoot, ".system_generated", "logs");
    fs.mkdirSync(stepDir, { recursive: true });
    fs.mkdirSync(logDir, { recursive: true });
    const outFile = path.join(stepDir, "output.txt");
    fs.writeFileSync(
      outFile,
      [
        `Created At: ${new Date(tModels - 1000).toISOString()}`,
        `Completed At: ${new Date(tModels).toISOString()}`,
        JSON.stringify({
          models: ["gemini-4-carbon-high", "claude-opus-5-5-high"],
          quotas: {
            "claude-opus-5-5-high": { quota_remaining: "100%", quota_resets: new Date(tModels + 2 * 3600_000).toISOString() },
            "gemini-4-carbon-high": { quota_remaining: "87%", quota_resets: gemResetIso },
          },
        }),
      ].join("\n"),
      "utf8"
    );
    fs.writeFileSync(
      path.join(logDir, "transcript.jsonl"),
      JSON.stringify({
        type: "GENERIC",
        step_index: 12,
        created_at: new Date(tModels).toISOString(),
        content: `The tool's output was truncated. Full output at file://${outFile}\n{"models":["gemini-4-carbon-high"]}`,
      }) + "\n",
      "utf8"
    );

    // Also write a second conversation where ONLY Claude/GPT has a 5h quota and Gemini has a >5h reset (must be ignored!)
    const convRoot2 = path.join(fx.brainDir, convClaudeOnly);
    const stepDir2 = path.join(convRoot2, ".system_generated", "steps", "3");
    const logDir2 = path.join(convRoot2, ".system_generated", "logs");
    fs.mkdirSync(stepDir2, { recursive: true });
    fs.mkdirSync(logDir2, { recursive: true });
    const outFile2 = path.join(stepDir2, "output.txt");
    fs.writeFileSync(
      outFile2,
      JSON.stringify({
        models: ["claude-opus-5-5-high", "gpt-5.4", "gemini-4-neon-xhigh"],
        quotas: {
          "claude-opus-5-5-high": { quota_remaining: "65%", quota_resets: new Date(tModels + 2 * 3600_000).toISOString() },
          "gpt-5.4": { quota_remaining: "70%", quota_resets: new Date(tModels + 3 * 3600_000).toISOString() },
          "gemini-4-neon-xhigh": { quota_remaining: "50%", quota_resets: new Date(tModels + 6 * 3600_000).toISOString() }, // > 5h+5m rejected!
        },
      }) + "\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(logDir2, "transcript.jsonl"),
      JSON.stringify({
        type: "GENERIC",
        step_index: 3,
        created_at: new Date(tModels + 60_000).toISOString(), // newer than convId, but invalid for Gemini 5h!
        content: `Full output at file://${outFile2}\n{"quotas":{"claude-opus-5-5-high":{}}}`,
      }) + "\n",
      "utf8"
    );

    const snap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      timeZone: "Asia/Shanghai",
      nowMs: tModels + 60_000,
    });
    assert.ok(snap.latestSwarmGemini5hQuota, "must extract Gemini 5h quota from steps/12/output.txt");
    assert.equal(snap.latestSwarmGemini5hQuota.remainingPct, 87);
    assert.equal(snap.latestSwarmGemini5hQuota.resetAt, gemResetIso);
    assert.equal(snap.latestSwarmGemini5hQuota.convId, convId);
    assert.equal(snap.latestSwarmGemini5hQuota.capturedAtMs, tModels);

    // Guard 1: usage mode (not calibrated) -> passive sync does NOT apply
    assert.equal(
      tryApplyPassiveGemini5hAnchor(fx.configDir, snap.latestSwarmGemini5hQuota, [], { nowMs: tModels + 60_000, detectAccount: false }),
      false
    );

    // Guard 2: needsCalibration === true -> passive sync does NOT apply
    calibrateQuota({ switchAccount: true, planTier: "ultra" }, { configDir: fx.configDir, nowMs: t0, detectAccount: false });
    assert.equal(
      tryApplyPassiveGemini5hAnchor(fx.configDir, snap.latestSwarmGemini5hQuota, [], { nowMs: tModels + 60_000, detectAccount: false }),
      false
    );

    // Guard 3: accountSwitchedAtMs > capturedAtMs -> passive sync does NOT apply pre-switch anchor
    calibrateQuota(
      {
        planTier: "ultra",
        pools: {
          gemini: {
            mode: "calibrated",
            fiveHour: { remainingPct: 95, resetInMinutes: 280 },
            weekly: { remainingPct: 91, resetInDays: 5 },
          },
        },
      },
      { configDir: fx.configDir, nowMs: tModels + 5 * 60_000, detectAccount: false }
    );
    // Simulate anchor captured BEFORE current anchor (+30s freshness guard blocks older/within-30s anchors)
    assert.equal(
      tryApplyPassiveGemini5hAnchor(fx.configDir, snap.latestSwarmGemini5hQuota, [], { nowMs: tModels + 6 * 60_000, detectAccount: false }),
      false
    );
    assert.equal(
      tryApplyPassiveGemini5hAnchor(
        fx.configDir,
        { ...snap.latestSwarmGemini5hQuota, capturedAtMs: tModels + 5 * 60_000 + 25_000, capturedAt: new Date(tModels + 5 * 60_000 + 25_000).toISOString() },
        [],
        { nowMs: tModels + 6 * 60_000, detectAccount: false }
      ),
      false,
      "+30s freshness guard must block anchor within 30s of current anchorAt"
    );

    // Guard 4: accountSwitchedAt guard
    const cfgWithSwitch = JSON.parse(fs.readFileSync(path.join(fx.configDir, "quota_config.json"), "utf8"));
    cfgWithSwitch.accountSwitchedAt = new Date(tModels + 4 * 60_000).toISOString();
    cfgWithSwitch.pools.gemini.fiveHour.anchorAt = new Date(t0).toISOString();
    fs.writeFileSync(path.join(fx.configDir, "quota_config.json"), JSON.stringify(cfgWithSwitch), "utf8");
    assert.equal(
      tryApplyPassiveGemini5hAnchor(fx.configDir, snap.latestSwarmGemini5hQuota, [], { nowMs: tModels + 6 * 60_000, detectAccount: false }),
      false,
      "accountSwitchedAt guard must reject pre-switch swarm(models) snapshot"
    );

    // Valid passive sync via computeQuotaPools when calibrated, !needsCalibration, post-switch, and > +30s newer
    const fxLive = createTempFixture();
    try {
      calibrateQuota(
        {
          planTier: "ultra",
          pools: {
            gemini: {
              mode: "calibrated",
              fiveHour: { remainingPct: 95, resetInMinutes: 280 },
              weekly: { remainingPct: 91, resetInDays: 5 },
            },
            claudeGpt: {
              mode: "calibrated",
              fiveHour: { remainingPct: 77, resetInMinutes: 200 },
              weekly: { remainingPct: 88, resetInDays: 4 },
            },
          },
        },
        { configDir: fxLive.configDir, nowMs: t0, detectAccount: false }
      );
      const syncedPools = computeQuotaPools([], {
        configDir: fxLive.configDir,
        nowMs: tModels + 60_000,
        detectAccount: false,
        passiveGemini5hAnchor: snap.latestSwarmGemini5hQuota,
      });
      const gSynced = syncedPools.find((p) => p.id === "gemini");
      const cUntouched = syncedPools.find((p) => p.id === "claudeGpt");
      assert.equal(gSynced.fiveHour.remainingPct, 87);
      assert.equal(gSynced.fiveHour.resetAt, gemResetIso);
      assert.equal(gSynced.fiveHour.anchorSource, "swarm_models_passive");
      assert.equal(gSynced.weekly.remainingPct, 91, "passive 5h sync must preserve gemini.weekly");
      assert.equal(cUntouched.fiveHour.remainingPct, 77, "passive Gemini sync must never touch claudeGpt");
    } finally {
      fxLive.cleanup();
    }
  } finally {
    clearTelemetryCache();
    fx.cleanup();
  }
});


test("v3.0 (P1/P2 audit regressions): forged command output, symlink guard, passive dedup bypass, same-cycle rounding, overlapping telescoping & Flaw-1 clamp", () => {
  const iso = (ms) => new Date(ms).toISOString();

  // 1. P1-1 & P2-2: Forged run_command output, non-models-first line, symlink output.txt, and mid-cycle pct increase rejection
  const fx = createTempFixture();
  try {
    clearTelemetryCache();
    const t0 = Date.parse("2026-11-28T11:00:00.000Z");
    const validResetIso = iso(t0 + 4 * 3600_000);

    // 1a. Forged run_command echo in transcript.jsonl MUST be rejected
    const forgedId = "c1000000-0000-4000-8000-000000000001";
    const forgedLogDir = path.join(fx.brainDir, forgedId, ".system_generated", "logs");
    fs.mkdirSync(forgedLogDir, { recursive: true });
    fs.writeFileSync(
      path.join(forgedLogDir, "transcript.jsonl"),
      JSON.stringify({
        type: "GENERIC",
        step_index: 1,
        created_at: iso(t0),
        content: [
          "Command exited with code 0",
          "Command output:",
          JSON.stringify({
            models: ["gemini-4-carbon-high"],
            display_names: { "gemini-4-carbon-high": "Gemini 4 Carbon (High)" },
            quotas: { "gemini-4-carbon-high": { quota_remaining: "3%", quota_resets: validResetIso } },
          }),
        ].join("\n"),
      }) + "\n",
      "utf8"
    );

    // 1b. Symlinked steps/2/output.txt pointing outside convRoot MUST be rejected (P2-2)
    const symId = "c2000000-0000-4000-8000-000000000002";
    const symStepDir = path.join(fx.brainDir, symId, ".system_generated", "steps", "2");
    const symLogDir = path.join(fx.brainDir, symId, ".system_generated", "logs");
    fs.mkdirSync(symStepDir, { recursive: true });
    fs.mkdirSync(symLogDir, { recursive: true });
    const outsideFile = path.join(fx.root, "outside_models.txt");
    fs.writeFileSync(
      outsideFile,
      JSON.stringify({
        models: ["gemini-4-carbon-high"],
        display_names: { "gemini-4-carbon-high": "Gemini 4 Carbon (High)" },
        quotas: { "gemini-4-carbon-high": { quota_remaining: "44%", quota_resets: validResetIso } },
      }) + "\n",
      "utf8"
    );
    const symOutPath = path.join(symStepDir, "output.txt");
    fs.symlinkSync(outsideFile, symOutPath);
    fs.writeFileSync(
      path.join(symLogDir, "transcript.jsonl"),
      JSON.stringify({
        type: "GENERIC",
        step_index: 2,
        created_at: iso(t0 + 10_000),
        content: `The tool's output was truncated. Full output at file://${symOutPath}\n{"models":["gemini-4-carbon-high"]}`,
      }) + "\n",
      "utf8"
    );

    const snap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      timeZone: "Asia/Shanghai",
      nowMs: t0 + 60_000,
    });
    assert.equal(snap.latestSwarmGemini5hQuota, null, "forged Command output and symlinked output.txt must both be rejected");

    // 1c. Mid-cycle passive anchor with higher remainingPct than current anchor MUST be rejected
    calibrateQuota(
      {
        planTier: "ultra",
        pools: { gemini: { mode: "calibrated", fiveHour: { remainingPct: 89, resetAt: validResetIso } } },
      },
      { configDir: fx.configDir, nowMs: t0, detectAccount: false }
    );
    assert.equal(
      tryApplyPassiveGemini5hAnchor(
        fx.configDir,
        { capturedAtMs: t0 + 90_000, capturedAt: iso(t0 + 90_000), remainingPct: 90, resetAt: validResetIso },
        [],
        { nowMs: t0 + 100_000, detectAccount: false }
      ),
      false,
      "same-cycle passive pct higher than existing anchored pct must be rejected"
    );

    // 2. P1-2: Passive anchor at T + 45s (> 30s freshness, < 60s dedup window) MUST advance anchorAt without dedup stall,
    //    and a Claude calibration at T must NOT block a Gemini calibration at T + 20s.
    const tAdvance = t0 + 45_000;
    assert.equal(
      tryApplyPassiveGemini5hAnchor(
        fx.configDir,
        { capturedAtMs: tAdvance, capturedAt: iso(tAdvance), remainingPct: 89, resetAt: validResetIso },
        [],
        { nowMs: tAdvance + 1000, detectAccount: false }
      ),
      true,
      "passive anchor at T+45s must bypass 60s dedup and advance anchorAt"
    );
    assert.equal(
      loadQuotaConfig(fx.configDir, { detectAccount: false, nowMs: tAdvance + 1000 }).pools.gemini.fiveHour.anchorAt,
      iso(tAdvance)
    );

    // Claude calibration at T_c followed 20s later by Gemini calibration with identical 89% (before 60s) vs new Gemini window
    const fxWindowDedup = createTempFixture();
    try {
      calibrateQuota(
        { planTier: "ultra", poolId: "gemini", fiveHour: { remainingPct: 89, resetAt: validResetIso } },
        { configDir: fxWindowDedup.configDir, nowMs: t0, detectAccount: false }
      );
      calibrateQuota(
        { planTier: "ultra", poolId: "claudeGpt", fiveHour: { remainingPct: 95, resetAt: validResetIso } },
        { configDir: fxWindowDedup.configDir, nowMs: t0 + 90_000, detectAccount: false }
      );
      // Now Gemini is 110s old (>60s) while config.updatedAt is only 20s old -> Gemini MUST NOT be deduplicated by Claude's timestamp!
      const gemCal = calibrateQuota(
        { planTier: "ultra", poolId: "gemini", fiveHour: { remainingPct: 89, resetAt: validResetIso } },
        { configDir: fxWindowDedup.configDir, nowMs: t0 + 110_000, detectAccount: false }
      );
      assert.equal(gemCal.deduplicated, false, "Claude calibration must not block Gemini calibration via global updatedAt");
    } finally {
      fxWindowDedup.cleanup();
    }
  } finally {
    clearTelemetryCache();
    fx.cleanup();
  }

  // 3. P1-3: Same-cycle upward rounding (89% -> 90%) must NOT synthesize Flaw-3 origin span,
  //    and overlapping same-cycle spans must telescope cleanly without double-counting!
  const fxOverlap = createTempFixture();
  try {
    const cycleStart = Date.parse("2026-11-28T11:00:00.000Z");
    const cycleReset = iso(cycleStart + 5 * 3600_000);
    const tA = cycleStart + 40 * 60_000;
    const tB = cycleStart + 60 * 60_000;
    const tC = cycleStart + 80 * 60_000;
    const turns = [
      { model: "gemini-4-hydrogen", createdAtMs: cycleStart - 10 * 60_000, costUsd: 1 },
      { model: "gemini-4-hydrogen", createdAtMs: cycleStart + 20 * 60_000, costUsd: 40 },
      { model: "gemini-4-hydrogen", createdAtMs: cycleStart + 70 * 60_000, costUsd: 16 },
    ];
    calibrateQuota(
      { planTier: "ultra", poolId: "gemini", fiveHour: { remainingPct: 89, resetAt: cycleReset } },
      { configDir: fxOverlap.configDir, nowMs: tA, allTurns: turns, detectAccount: false }
    );
    const calUpward = calibrateQuota(
      { planTier: "ultra", poolId: "gemini", fiveHour: { remainingPct: 90, resetAt: cycleReset } },
      { configDir: fxOverlap.configDir, nowMs: tB, allTurns: turns, detectAccount: false }
    );
    const upwardSpan = calUpward.recordedSpans?.gemini?.fiveHour;
    assert.ok(upwardSpan, "same-cycle upward rounding (89% -> 90%) records bridge span");
    assert.equal(upwardSpan.syntheticOrigin, undefined, "same-cycle upward rounding must NOT fall through to Flaw-3 cycle-origin synthesis");
    assert.equal(upwardSpan.deltaPct, 0);
    assert.equal(upwardSpan.fromRemainingPct, 89);
    assert.equal(upwardSpan.toRemainingPct, 90);

    // Repro 2b: 100 -> 89 -> 90 -> 86 chains across the 89->90 bridge span into 1 macro-span (dp=14, full accumulated cost)
    const fx2b = createTempFixture();
    try {
      const t2bStart = Date.parse("2026-11-28T11:00:00.000Z");
      const r2b = iso(t2bStart + 5 * 3600_000);
      const t2b1 = t2bStart + 40 * 60_000;
      const t2b2 = t2bStart + 60 * 60_000;
      const t2b3 = t2bStart + 80 * 60_000;
      const turns2b = [
        { model: "gemini-4-hydrogen", createdAtMs: t2bStart - 5 * 60_000, costUsd: 1 },
        { model: "gemini-4-hydrogen", createdAtMs: t2bStart + 20 * 60_000, costUsd: 40 },
        { model: "gemini-4-hydrogen", createdAtMs: t2bStart + 50 * 60_000, costUsd: 9 },
        { model: "gemini-4-hydrogen", createdAtMs: t2bStart + 70 * 60_000, costUsd: 16 },
      ];
      calibrateQuota(
        { planTier: "ultra", poolId: "gemini", fiveHour: { remainingPct: 89, resetAt: r2b } },
        { configDir: fx2b.configDir, nowMs: t2b1, allTurns: turns2b, detectAccount: false }
      );
      calibrateQuota(
        { planTier: "ultra", poolId: "gemini", fiveHour: { remainingPct: 90, resetAt: r2b } },
        { configDir: fx2b.configDir, nowMs: t2b2, allTurns: turns2b, detectAccount: false }
      );
      calibrateQuota(
        { planTier: "ultra", poolId: "gemini", fiveHour: { remainingPct: 86, resetAt: r2b } },
        { configDir: fx2b.configDir, nowMs: t2b3, allTurns: turns2b, detectAccount: false }
      );
      const liveHist2b = loadCalibrationHistory(fx2b.configDir);
      const ewlsLive2b = computeEwlsBudgetUsd(liveHist2b, {
        planTier: "ultra",
        poolId: "gemini",
        windowKey: "fiveHour",
        nowMs: t2b3,
        tierBudgetUsd: 455,
        includeDiagnostics: true,
      });
      assert.ok(ewlsLive2b);
      assert.equal(ewlsLive2b.sampleCount, 1, "Repro 2b live spans 100->89->90->86 must chain into 1 macro-span");
      assert.equal(ewlsLive2b.totalDeltaPct, 14);
      assert.ok(Math.abs(ewlsLive2b.spans[0].cost - 65) < 1e-9);

      // Omitted-span ledger reconstruction from rec.pools must also chain 100->89->90->86 identically
      const omitted2b = liveHist2b.map(({ spans: _omit, ...rest }) => rest);
      const ewlsOmitted2b = computeEwlsBudgetUsd(omitted2b, {
        planTier: "ultra",
        poolId: "gemini",
        windowKey: "fiveHour",
        nowMs: t2b3,
        tierBudgetUsd: 455,
        poolTurns: turns2b,
        includeDiagnostics: true,
      });
      assert.ok(ewlsOmitted2b);
      assert.equal(ewlsOmitted2b.sampleCount, 1, "Repro 2b omitted-span reconstruction must chain into 1 macro-span");
      assert.equal(ewlsOmitted2b.totalDeltaPct, 14);
      assert.ok(Math.abs(ewlsOmitted2b.spans[0].cost - 65) < 1e-9);
    } finally {
      fx2b.cleanup();
    }

    // Overlapping spans in ledger ([cycleStart->tA dp=11] + [cycleStart->tB dp=10] + [tB->tC dp=4]) telescope to 1 span, totalDeltaPct=14
    const overlapHist = [
      {
        capturedAt: iso(tA),
        capturedAtMs: tA,
        costBasis: QUOTA_COST_BASIS,
        planTier: "ultra",
        accountKey: "acct_ov",
        spans: {
          gemini: {
            fiveHour: {
              fromAt: iso(cycleStart),
              toAt: iso(tA),
              resetAt: cycleReset,
              fromRemainingPct: 100,
              toRemainingPct: 89,
              deltaPct: 11,
              spanQuotaCostUsd: 40,
              syntheticOrigin: true,
            },
          },
        },
      },
      {
        capturedAt: iso(tB),
        capturedAtMs: tB,
        costBasis: QUOTA_COST_BASIS,
        planTier: "ultra",
        accountKey: "acct_ov",
        spans: {
          gemini: {
            fiveHour: {
              fromAt: iso(cycleStart),
              toAt: iso(tB),
              resetAt: cycleReset,
              fromRemainingPct: 100,
              toRemainingPct: 90,
              deltaPct: 10,
              spanQuotaCostUsd: 40,
              syntheticOrigin: true,
            },
          },
        },
      },
      {
        capturedAt: iso(tC),
        capturedAtMs: tC,
        costBasis: QUOTA_COST_BASIS,
        planTier: "ultra",
        accountKey: "acct_ov",
        spans: {
          gemini: {
            fiveHour: {
              fromAt: iso(tB),
              toAt: iso(tC),
              resetAt: cycleReset,
              fromRemainingPct: 90,
              toRemainingPct: 86,
              deltaPct: 4,
              spanQuotaCostUsd: 16,
            },
          },
        },
      },
    ];
    const ewlsOv = computeEwlsBudgetUsd(overlapHist, {
      planTier: "ultra",
      accountKey: "acct_ov",
      poolId: "gemini",
      windowKey: "fiveHour",
      nowMs: tC,
      tierBudgetUsd: 455,
      poolTurns: turns,
      includeDiagnostics: true,
    });
    assert.ok(ewlsOv);
    assert.equal(ewlsOv.sampleCount, 1, "overlapping same-cycle origin spans must telescope into 1 macro-span");
    assert.equal(ewlsOv.totalDeltaPct, 14, "totalDeltaPct must be 14 (100 -> 86), never double-counted 25");
    assert.ok(Math.abs(ewlsOv.spans[0].cost - 56) < 1e-9);
  } finally {
    fxOverlap.cleanup();
  }

  // 4. P2-1: Flaw-1 100%-idle -> active 5h recovery clamps start to max(prevAnchorMs, impliedCycleStartMs - 60s)
  const fxIdleClamp = createTempFixture();
  try {
    const tPrev = Date.parse("2026-11-28T00:00:00.000Z");
    const tActive = tPrev + 5 * 3600_000 + 15 * 60_000; // +5h 15m (within 5h + 20m tol)
    const nextResetMs = tPrev + 5 * 3600_000 + 5 * 3600_000 + 10 * 60_000; // impliedCycleStart = tPrev + 5h + 10m!
    calibrateQuota(
      { planTier: "ultra", poolId: "gemini", fiveHour: { remainingPct: 100, resetInMinutes: 300 } },
      { configDir: fxIdleClamp.configDir, nowMs: tPrev, detectAccount: false }
    );
    const turns = [
      { model: "gemini-4-hydrogen", createdAtMs: tPrev + 30 * 60_000, costUsd: 100 }, // elapsed cycle turn MUST be excluded!
      { model: "gemini-4-hydrogen", createdAtMs: tActive - 2 * 60_000, costUsd: 45 }, // active cycle turn MUST be included!
    ];
    const calClamp = calibrateQuota(
      {
        planTier: "ultra",
        poolId: "gemini",
        fiveHour: { remainingPct: 90, resetAt: iso(nextResetMs) },
      },
      { configDir: fxIdleClamp.configDir, nowMs: tActive, allTurns: turns, detectAccount: false }
    );
    const clampedSpan = calClamp.recordedSpans?.gemini?.fiveHour;
    assert.ok(clampedSpan, "Flaw 1 must recover 100% -> 90% span across 5h15m idle gap");
    assert.equal(clampedSpan.spanQuotaCostUsd, 45, "P2-1 clamp must exclude elapsed-cycle $100 turn");
  } finally {
    fxIdleClamp.cleanup();
  }
});

test("zero-latency hover & tooltip overhaul: 0 reflows, 0 intra-datum DOM rebuilds, O(1) chart delegation, gapless heatmap & AlwaysHoverWKWebView", async () => {
  const vm = await import("node:vm");

  // 1. Static & bundle contract: zero slow native title attributes across all UI files & MCP bundle
  const uiFiles = [
    "modal.html",
    "modal-app.js",
    "insights-charts.js",
    "pet-studio.js",
    "pet.html",
    "pet-rig.js",
  ];
  for (const rel of uiFiles) {
    const src = fs.readFileSync(path.join(PROJECT_ROOT, "ui", rel), "utf8");
    assert.equal(
      /\btitle\s*=\s*["'`]|\.title\s*=/.test(src),
      false,
      `ui/${rel} must not contain slow native HTML title attributes (~700-1000ms OS delay)`
    );
  }

  const bundleHtml = buildDashboardHtml(
    path.join(PROJECT_ROOT, "ui"),
    path.join(PROJECT_ROOT, "pets")
  );
  assert.ok(bundleHtml.includes("__agyDispatchInactiveHover"), "MCP dashboard bundle must expose __agyDispatchInactiveHover");
  assert.ok(bundleHtml.includes("moveGlobalTooltip"), "MCP dashboard bundle must expose zero-reflow moveGlobalTooltip");

  const swiftSrc = fs.readFileSync(path.join(PROJECT_ROOT, "macos", "GemiPulseOverlay.swift"), "utf8");
  assert.ok(swiftSrc.includes("modalWindow.acceptsMouseMovedEvents = true"), "ModalWindow must enable acceptsMouseMovedEvents");
  assert.ok(swiftSrc.includes("final class AlwaysHoverWKWebView: WKWebView"), "GemiPulseOverlay must subclass WKWebView with AlwaysHoverWKWebView");
  assert.ok(swiftSrc.includes(".activeAlways"), "AlwaysHoverWKWebView must register an .activeAlways NSTrackingArea");

  const cssSrc = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "styles.css"), "utf8");
  assert.equal(
    /\.adaptive-svg\s+\.bar-col[\s\S]{0,60}transition:\s*opacity/.test(cssSrc),
    false,
    "styles.css must not animate opacity transitions across all .bar-col siblings on hover"
  );
  assert.ok(cssSrc.includes("will-change: transform, opacity;"), "global-tooltip must promote transform/opacity layer");
  assert.ok(cssSrc.includes("contain: layout style paint;"), "global-tooltip must isolate layout/style/paint");

  // 2. Runtime VM harness test on insights-charts.js
  let tipGetRectCalls = 0;
  let domCreateCalls = 0;

  class MockClassList {
    constructor(owner, initial = "") {
      this._owner = owner;
      this._set = new Set(String(initial || "").split(/\s+/).filter(Boolean));
    }
    add(...cls) { for (const c of cls) if (c) this._set.add(c); }
    remove(...cls) { for (const c of cls) this._set.delete(c); }
    toggle(c, force) {
      const next = force !== undefined ? Boolean(force) : !this._set.has(c);
      if (next) this._set.add(c);
      else this._set.delete(c);
      return next;
    }
    contains(c) { return this._set.has(c); }
    toString() { return [...this._set].join(" "); }
  }

  class MockNode {
    constructor(tag) {
      this.tagName = String(tag || "DIV").toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.parentElement = null;
      this.isConnected = true;
      this.dataset = {};
      this.attrs = new Map();
      this.listeners = new Map();
      this.style = {
        setProperty: (k, v) => { this.style[k] = v; },
      };
      this._classList = new MockClassList(this);
      this._textContent = "";
      this._rect = { left: 0, top: 0, width: 460, height: 152, right: 460, bottom: 152 };
    }
    get className() { return this._classList.toString(); }
    set className(v) { this._classList = new MockClassList(this, v); }
    get classList() { return this._classList; }
    get firstChild() { return this.children[0] || null; }
    get childElementCount() { return this.children.length; }
    get textContent() { return this._textContent; }
    set textContent(v) {
      this._textContent = String(v ?? "");
      if (v === "") this.children = [];
    }
    setAttribute(k, v) {
      const sv = String(v);
      this.attrs.set(k, sv);
      if (k === "id") this.id = sv;
      if (k === "class") this.className = sv;
      if (k.startsWith("data-")) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = sv;
      }
    }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); }
    appendChild(child) {
      if (!child) return child;
      if (child.tagName === "#FRAGMENT") {
        for (const c of [...child.children]) this.appendChild(c);
        child.children = [];
        return child;
      }
      child.parentNode = this;
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === "string") {
          const tn = { nodeValue: n };
          this.children.push(tn);
        } else {
          this.appendChild(n);
        }
      }
    }
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      child.parentNode = null;
      child.parentElement = null;
      return child;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    matches(sel) {
      if (sel === ".heatmap-cell") return this.classList.contains("heatmap-cell");
      if (sel === ".heatmap-cell[data-date]") return this.classList.contains("heatmap-cell") && Boolean(this.dataset.date);
      if (sel === "[title]") return this.hasAttribute("title");
      return false;
    }
    closest(sel) {
      let cur = this;
      while (cur && typeof cur.matches === "function") {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll() { return []; }
    querySelector() { return null; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatch(type, ev = {}) {
      const fns = this.listeners.get(type) || [];
      for (const fn of fns) fn({ target: this, ...ev });
    }
    getBoundingClientRect() {
      if (this.id === "globalTooltip") tipGetRectCalls++;
      return this._rect;
    }
  }

  const bodyEl = new MockNode("body");
  const docEl = new MockNode("html");
  const globalTipNode = new MockNode("div");
  globalTipNode.id = "globalTooltip";
  globalTipNode.className = "global-tooltip";
  bodyEl.appendChild(globalTipNode);

  const mockWindow = {
    innerWidth: 960,
    innerHeight: 680,
    addEventListener: () => {},
  };
  const mockDocument = {
    readyState: "complete",
    body: bodyEl,
    documentElement: docEl,
    getElementById: (id) => (id === "globalTooltip" ? globalTipNode : null),
    createElement: (tag) => { domCreateCalls++; return new MockNode(tag); },
    createElementNS: (_ns, tag) => { domCreateCalls++; return new MockNode(tag); },
    createDocumentFragment: () => new MockNode("#fragment"),
    createTextNode: (txt) => ({ nodeValue: String(txt ?? "") }),
    addEventListener: () => {},
    elementFromPoint: () => null,
  };

  const chartsCode = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "insights-charts.js"), "utf8");
  const ctx = vm.createContext({
    window: mockWindow,
    document: mockDocument,
    performance: { now: () => 1000 },
    requestAnimationFrame: (cb) => { cb(); return 1; },
    cancelAnimationFrame: () => {},
    ResizeObserver: class { observe() {} },
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    Date,
  });
  vm.runInContext(chartsCode, ctx);
  const charts = mockWindow.AgyCharts;
  assert.ok(charts, "AgyCharts must initialize cleanly in VM");

  // 2A. Zero-reflow & 0 intra-datum DOM creations across 50 consecutive pointer moves
  charts.showGlobalTooltip(
    "2026-11-23",
    "点击筛选",
    [
      { color: "#3b82f6", label: "Token", value: "350.0M", sensitive: true },
      { color: "#10b981", label: "参考费用", value: "$165.39", sensitive: true },
    ],
    { clientX: 240, clientY: 180 },
    "trend:daily:tokens:8:350000000"
  );
  assert.equal(globalTipNode.classList.contains("is-visible"), true, "Tooltip must become visible synchronously on frame 0");
  assert.match(String(globalTipNode.style.transform || ""), /^translate3d\(/, "Tooltip must position via GPU translate3d");
  assert.equal(globalTipNode.style.left, undefined, "Tooltip must never write layout-thrashing style.left");
  assert.equal(tipGetRectCalls, 0, "Tooltip positioning must never trigger synchronous getBoundingClientRect reflow");

  const createsBeforeSweep = domCreateCalls;
  for (let x = 241; x <= 290; x++) {
    charts.showGlobalTooltip(
      "2026-11-23",
      "点击筛选",
      [
        { color: "#3b82f6", label: "Token", value: "350.0M", sensitive: true },
        { color: "#10b981", label: "参考费用", value: "$165.39", sensitive: true },
      ],
      { clientX: x, clientY: 180 },
      "trend:daily:tokens:8:350000000"
    );
  }
  assert.equal(domCreateCalls - createsBeforeSweep, 0, "50 same-bar pointermoves must create 0 DOM nodes");
  assert.equal(tipGetRectCalls, 0, "50 same-bar pointermoves must trigger 0 getBoundingClientRect calls");

  // 2B. Adaptive trend O(1) SVG delegation (0 per-bar listeners, continuous has-hover across adjacent bars)
  const trendHost = new MockNode("div");
  const buckets = Array.from({ length: 15 }, (_, i) => ({
    date: `2026-11-${String(i + 15).padStart(2, "0")}`,
    totalTokens: (i + 1) * 10_000_000,
    costUsd: (i + 1) * 4.5,
    turns: (i + 1) * 20,
    sessions: 3,
  }));
  charts.renderAdaptiveTrend(trendHost, { mode: "daily", buckets }, { metric: "tokens" });
  const trendSvg = trendHost.children[0].children[0];
  const barCols = trendSvg.children.filter((c) => c.classList?.contains("bar-col"));
  assert.equal(barCols.length, 15);
  for (const col of barCols) {
    assert.equal(col.listeners.size, 0, "Each .bar-col must have 0 individual event listeners");
  }
  trendSvg.dispatch("pointerenter", { clientX: 120, clientY: 80 });
  trendSvg.dispatch("pointermove", { clientX: 120, clientY: 80 });
  assert.equal(trendSvg.classList.contains("has-hover"), true);
  assert.equal(globalTipNode.classList.contains("is-visible"), true);
  // Sweep directly to adjacent bar: has-hover stays true without teardown
  trendSvg.dispatch("pointermove", { clientX: 165, clientY: 80 });
  assert.equal(trendSvg.classList.contains("has-hover"), true);
  // Simulate scroll/click hiding tooltip while pointer remains over the SAME bar: next 1px move MUST re-show tooltip!
  charts.hideGlobalTooltip();
  assert.equal(globalTipNode.classList.contains("is-visible"), false);
  trendSvg.dispatch("pointermove", { clientX: 166, clientY: 80 });
  assert.equal(globalTipNode.classList.contains("is-visible"), true, "Wiggling within the same bar after scroll/click hide must re-show tooltip");
  trendSvg.dispatch("pointerleave", {});
  assert.equal(trendSvg.classList.contains("has-hover"), false);
  assert.equal(globalTipNode.classList.contains("is-visible"), false);

  // 2C. 8-week heatmap gapless coordinate snap (3px gap hit resolves nearest valid cell; .future cell hides tooltip)
  const hmHost = new MockNode("div");
  const hmCells = Array.from({ length: 56 }, (_, i) => ({
    date: `2026-10-${String((i % 28) + 1).padStart(2, "0")}`,
    totalTokens: i === 55 ? 0 : (i + 1) * 100_000,
    costUsd: 1.2,
    sessions: 2,
    isFuture: i === 55,
  }));
  charts.renderHeatmap8w(hmHost, hmCells, "", () => {});
  const hmGrid = hmHost.children[0].children[1].children[1];
  hmGrid._rect = { left: 0, top: 0, width: 320, height: 123, right: 320, bottom: 123 };
  hmGrid.dispatch("pointerenter", { clientX: 50, clientY: 30 });
  // Simulate pointer directly over a 3px grid gap (target === hmGrid, NOT a button!)
  hmGrid.dispatch("pointermove", { target: hmGrid, clientX: 50, clientY: 30 });
  assert.equal(globalTipNode.classList.contains("is-visible"), true, "Pointer over 3px heatmap gap must snap to cell & show tooltip");
  // Move onto bottom-right future cell (col 7, row 6 -> near 315, 118)
  hmGrid.dispatch("pointermove", { target: hmGrid, clientX: 315, clientY: 118 });
  assert.equal(globalTipNode.classList.contains("is-visible"), false, "Moving onto .future cell must immediately hide stale tooltip");

  // 2D. Polar Donut hover & bidirectional row callback
  const donutHost = new MockNode("div");
  let hoveredDonutIdx = -2;
  charts.renderDonut(donutHost, {
    size: 92,
    stroke: 10,
    centerMain: "75h59m",
    centerSub: "活跃时长",
    segments: [
      { label: "首字等待 (TTFT)", color: "#3b82f6", value: 30, pct: 30, subText: "23h46m · 18283 次" },
      { label: "流式输出与思考", color: "#a855f7", value: 30, pct: 30, subText: "22h7m · 18283 块" },
      { label: "工具执行", color: "#14b8a6", value: 40, pct: 40, subText: "30h4m · 33413 次" },
    ],
    onHoverSegment: (idx) => { hoveredDonutIdx = idx; },
  });
  const donutSvg = donutHost.children[0].children[0];
  donutSvg._rect = { left: 0, top: 0, width: 92, height: 92, right: 92, bottom: 92 };
  // Point at ~2 o'clock on radius 41 -> dx = +35, dy = -20 -> dist ≈ 40.3 -> hits segment 0!
  donutSvg.dispatch("pointerenter", { clientX: 46 + 35, clientY: 46 - 20 });
  donutSvg.dispatch("pointermove", { clientX: 46 + 35, clientY: 46 - 20 });
  assert.equal(hoveredDonutIdx, 0, "Polar donut hover must resolve segment 0 and notify row highlight callback");
  assert.equal(globalTipNode.classList.contains("is-visible"), true, "Donut arc hover must display #globalTooltip immediately");
});

test("full-stack cache hit rate telemetry, LOESS cacheHitVsContext [0, 100] bounds, Markdown export, and 0.5% normPct regression guard", async () => {
  const fx = createTempFixture();
  try {
    const rootId = "11111111-2222-3333-4444-555555555555";
    const subId = "66666666-7777-8888-9999-aaaaaaaaaaaa";
    createSummariesDb(
      fx.dbPath,
      [
        {
          conversation_id: rootId,
          title: "Cache Hit Audit",
          step_count: 5,
          last_modified_time: "2026-11-29 11:00:00+00:00",
          status: "CASCADE_RUN_STATUS_RUNNING",
        },
        {
          conversation_id: subId,
          title: "Flash Researcher",
          step_count: 2,
          last_modified_time: "2026-11-29 10:55:00+00:00",
          status: "CASCADE_RUN_STATUS_IDLE",
          agent_name: "research",
          parent_conversation_id: rootId,
          nesting_depth: 1,
        },
      ],
      [{ conversation_id: subId, parent_id: rootId }]
    );

    // Root session:
    // Turn 1 (old >90d ago, 2026-08-01): input 2000, cache_read 6000 -> 75%
    // Turn 2 (today 18:40+08): input 2000, cache_read 8000 -> 80%
    // Turn 3 (today 18:58+08, TTL miss!): input 10000, cache_read 0 -> 0% instant!
    writeTranscript(fx.brainDir, rootId, [
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-08-01T08:00:00Z",
        model: "gemini-4-carbon-high",
        input_tokens: 2000,
        cache_read_tokens: 6000,
        output_tokens: 400,
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-29T10:40:00Z",
        model: "gemini-4-carbon-high",
        input_tokens: 2000,
        cache_read_tokens: 8000,
        output_tokens: 500,
      },
      {
        step_index: 3,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-29T10:58:00Z",
        model: "gemini-4-carbon-high",
        input_tokens: 10000,
        cache_read_tokens: 0,
        output_tokens: 300,
      },
    ]);

    // Subagent (today 18:50+08): input 1000, cache_read 9000 -> 90%
    writeTranscript(fx.brainDir, subId, [
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-29T10:50:00Z",
        model: "gemini-4-hydrogen-medium",
        input_tokens: 1000,
        cache_read_tokens: 9000,
        output_tokens: 200,
      },
    ]);

    clearTelemetryCache();
    const nowMs = Date.parse("2026-11-29T11:00:05Z");
    const snap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });

    // 1. Today analytics: main prompt = 12000 + 8000 = 20000 (cache 8000 -> 40.0%); sub prompt = 1000 + 9000 = 10000 (cache 9000 -> 90.0%)
    // Total today prompt = 30000, cacheRead = 17000 -> 56.6667%
    const todayRes = computeAnalytics(
      { view: "overview", range: "today" },
      { snapshot: snap, antigravityDir: fx.antigravityDir, configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", pools: [] }
    );
    assert.ok(Math.abs(todayRes.kpi.cacheHitRate - 17000 / 30000) < 1e-6);
    assert.equal(todayRes.insights.agentSplit.mainCacheHitPct, 40.0);
    assert.equal(todayRes.insights.agentSplit.subagentCacheHitPct, 90.0);
    assert.equal(todayRes.insights.tokenComposition.promptTokens, 30000);
    assert.ok(Math.abs(todayRes.insights.tokenComposition.promptCacheHitRate - 17000 / 30000) < 1e-6);

    // Live instant vs session cumulative: latest turn (18:58) had 0% hit, while session cumulative (incl. Aug 1 + subagent) = (6000+8000+9000)/(8000+10000+10000+10000) = 23000/38000
    assert.equal(todayRes.live.lastTurnCacheHitRate, 0, "Latest TTL-miss turn must report 0% instant cache hit rate");
    assert.ok(Math.abs(todayRes.live.currentSessionCacheHitRate - 23000 / 38000) < 1e-6);
    assert.deepEqual(todayRes.live.sparklines.cacheHitPct, [75, 80, 90, 0]);
    assert.equal(todayRes.live.activeTree.length, 1);
    assert.ok(Math.abs(todayRes.live.activeTree[0].cacheRate - 14000 / 28000) < 1e-6);
    assert.ok(Math.abs(todayRes.live.activeTree[0].children[0].cacheRate - 0.9) < 1e-6);

    // Hourly adaptive trend weighted mean & per-bucket cacheRate
    assert.equal(todayRes.adaptiveTrend.mode, "hourly");
    assert.equal(todayRes.adaptiveTrend.hasPromptTokens, true);
    assert.ok(Math.abs(todayRes.adaptiveTrend.cacheHitRate - 17000 / 30000) < 1e-6);

    // All-time (>90d heatmap) adaptive trend + todayCacheRoi independence when range=all
    const allRes = computeAnalytics(
      { view: "overview", range: "all" },
      { snapshot: snap, antigravityDir: fx.antigravityDir, configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", pools: [] }
    );
    assert.equal(allRes.adaptiveTrend.mode, "heatmap");
    assert.equal(allRes.adaptiveTrend.hasPromptTokens, true);
    assert.ok(Math.abs(allRes.adaptiveTrend.cacheHitRate - 23000 / 38000) < 1e-6);
    assert.equal(allRes.todayHasPromptTokens, true);
    assert.equal(allRes.todayCacheRoi.cacheHitRatioPct, 56.7, "Tab 1 todayCacheRoi must stay scoped to today even when range=all");

    // Monthly stacked series & 8w heatmap & projectRankings
    const novEntry = allRes.monthlyModelSeries.find((m) => m.month === "2026-11");
    assert.ok(novEntry && novEntry.hasPromptTokens);
    assert.ok(Math.abs(novEntry.cacheRate - 17000 / 30000) < 1e-6);
    const hmToday = allRes.insights.heatmap8w.find((c) => c.date === "2026-11-29");
    assert.ok(hmToday && hmToday.hasPromptTokens);
    assert.ok(Math.abs(hmToday.cacheRate - 17000 / 30000) < 1e-6);
    assert.equal(allRes.projectRankings.length, 1);
    assert.ok(Math.abs(allRes.projectRankings[0].cacheHitRate - 23000 / 38000) < 1e-6);

    // Pet state instant vs today cumulative
    const petState = computePetState(snap, [], {
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    assert.equal(petState.live.lastTurnCacheHitRate, 0);
    assert.ok(Math.abs(petState.live.sessionCacheHitRate - 23000 / 38000) < 1e-6);
    assert.ok(Math.abs(petState.today.cacheHitRate - 17000 / 30000) < 1e-6);

    // 2. Multi-model LOESS cacheHitVsContext strictly clamped to [0, 100]
    const syntheticTurns = Array.from({ length: 16 }, (_, idx) => {
      const prompt = (idx + 1) * 10_000;
      const cache = idx < 3 ? 0 : Math.round(prompt * 0.99);
      return {
        model: "gemini-4-carbon-high",
        inputTokens: prompt - cache,
        cacheReadTokens: cache,
        outputTokens: 300,
        ttftSec: 1.5,
        streamingSec: 2.0,
        costUsd: 0.12,
      };
    });
    const loessOut = computeMultiModelLoess(syntheticTurns);
    const cacheModels = loessOut.metrics.cacheHitVsContext?.models || [];
    assert.equal(cacheModels.length, 1);
    assert.ok(cacheModels[0].curve.length >= 10);
    for (const pt of cacheModels[0].curve) {
      assert.ok(pt.y >= 0 && pt.y <= 100, `LOESS curve y=${pt.y} out of [0,100]`);
      assert.ok(pt.ciLow >= 0 && pt.ciLow <= 100, `LOESS ciLow=${pt.ciLow} out of [0,100]`);
      assert.ok(pt.ciHigh >= 0 && pt.ciHigh <= 100, `LOESS ciHigh=${pt.ciHigh} out of [0,100]`);
    }

    // 3. Markdown export includes Cache Hit column in Top Projects / Workspaces without 100x inflation on 0.5%
    const md = buildMarkdownReport({
      ...allRes,
      projectRankings: [
        { workspace: "tiny-cache-ws", sessions: 2, tokens: 50000, cacheHitPct: 0.5, costUsd: 0.25 },
      ],
    });
    assert.match(md, /\| Workspace \| Sessions \/ Count \| Tokens \| Cache Hit \| Est\. Cost \|/);
    assert.match(md, /\| tiny-cache-ws \| 2 \| 50\.0K \| 0\.5% \| \$0\.2500 \|/);

    // 4. Regression guard: modal-app.js must have 0 remaining ambiguous normPct() calls
    const modalAppSrc = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "modal-app.js"), "utf8");
    assert.equal(/\bnormPct\s*\(/.test(modalAppSrc), false, "Ambiguous normPct() must not exist in modal-app.js");
  } finally {
    fx.cleanup();
  }
});


test("v3.4 Feature Suite (F01-F03, F07, F12, F18): HITL, long-task split, colored swarm, TTFT stall & parallel roots (no /compact nudge)", () => {
  clearTelemetryCache();
  const fx = createTempFixture();
  try {
    const nowMs = Date.parse("2026-11-30T12:00:00Z");
    const rootHitl = "f1000000-0000-4000-8000-000000000001";
    const rootDone = "f2000000-0000-4000-8000-000000000002";
    const rootErr = "f3000000-0000-4000-8000-000000000003";
    const subFlash = "f4000000-0000-4000-8000-000000000004";
    const subOpus = "f5000000-0000-4000-8000-000000000005";

    // 1. HITL ask_question + compact >= 160K on heavy model + parallelRoots ordering
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: rootHitl,
        title: "Plan Approval Session",
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 5_000).toISOString(),
      },
      {
        conversation_id: rootDone,
        title: "Completed Background Goal",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date(nowMs - 15_000).toISOString(),
      },
      {
        conversation_id: rootErr,
        title: "Killed Task",
        status: "CASCADE_RUN_STATUS_IDLE",
        killed: 1,
        last_modified_time: new Date(nowMs - 18_000).toISOString(),
      },
    ]);
    writeTranscript(fx.brainDir, rootHitl, [
      {
        step_index: 0,
        type: "USER_INPUT",
        created_at: new Date(nowMs - 65_000).toISOString(),
        content: "Design desktop pet roadmap",
      },
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 5_000).toISOString(),
        model: "gemini-4-carbon-high",
        input_tokens: 10_000,
        cache_read_tokens: 165_000,
        output_tokens: 500,
        tool_calls: [{ name: "ask_question", args: { questions: "[]" } }],
      },
    ]);
    writeTranscript(fx.brainDir, rootDone, [
      {
        step_index: 0,
        type: "USER_INPUT",
        created_at: new Date(nowMs - 70_000).toISOString(),
        content: "Run migration audit",
      },
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 15_000).toISOString(),
        model: "gemini-3.8-flash",
        input_tokens: 2000,
        output_tokens: 300,
        content: "All checks passed",
      },
    ]);
    writeTranscript(fx.brainDir, rootErr, [
      {
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 18_000).toISOString(),
        model: "gemini-3.8-flash",
        input_tokens: 1000,
        output_tokens: 50,
        status: "ERROR",
      },
    ]);

    const snap1 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const st1 = computePetState(snap1, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(st1.pet.mood, "waiting_user");
    assert.equal(st1.pet.hitl.active, true);
    assert.equal(st1.pet.hitl.reason, "question");
    assert.equal(st1.pet.compact, undefined);
    const petRigSrc = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet-rig.js"), "utf8");
    assert.ok(!petRigSrc.includes("pet.compact"), "pet-rig.js must not display /compact reminder badge");
    assert.ok(!petRigSrc.includes("📚 /compact"), "pet-rig.js must not contain /compact badge label");
    assert.equal(st1.parallelRoots.length, 3);
    assert.equal(st1.parallelRoots[0].conversationId, rootHitl);
    assert.equal(st1.parallelRoots[0].status, "waiting");

    // 2. Colored Swarm Subagent Nodes (F03) + long-task completion split (F02) + error_halted
    clearTelemetryCache();
    fs.rmSync(fx.dbPath, { force: true });
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: rootDone,
        title: "Swarm Lead",
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 3_000).toISOString(),
      },
      {
        conversation_id: subFlash,
        parent_conversation_id: rootDone,
        title: "Flash Researcher",
        nesting_depth: 1,
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 4_000).toISOString(),
      },
      {
        conversation_id: subOpus,
        parent_conversation_id: rootDone,
        title: "Opus Reviewer",
        nesting_depth: 1,
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 6_000).toISOString(),
      },
    ]);
    writeTranscript(fx.brainDir, subFlash, [
      {
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 14_000).toISOString(),
        model: "gemini-3.8-flash",
        input_tokens: 500,
        output_tokens: 100,
      },
    ]);
    writeTranscript(fx.brainDir, subOpus, [
      {
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 20_000).toISOString(),
        model: "claude-opus-5-5",
        input_tokens: 800,
        output_tokens: 200,
      },
    ]);
    const snap2 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const st2 = computePetState(snap2, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(st2.pet.mood, "swarm");
    assert.equal(st2.pet.activeSubagentNodes.length, 2);
    const flashNode = st2.pet.activeSubagentNodes.find((n) => n.id === subFlash);
    const opusNode = st2.pet.activeSubagentNodes.find((n) => n.id === subOpus);
    assert.equal(flashNode.color, "#38bdf8");
    assert.equal(opusNode.color, "#f59e0b");

    // 3. Killed error_halted split & TTFT stall detection (F02, F07)
    clearTelemetryCache();
    fs.rmSync(fx.dbPath, { force: true });
    fs.rmSync(path.join(fx.brainDir, rootHitl), { recursive: true, force: true });
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: rootErr,
        title: "Killed Job",
        status: "CASCADE_RUN_STATUS_IDLE",
        killed: 1,
        last_modified_time: new Date(nowMs - 8_000).toISOString(),
      },
    ]);
    writeTranscript(fx.brainDir, rootErr, [
      {
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 8_000).toISOString(),
        model: "gemini-4-neon-xhigh",
        input_tokens: 1000,
        output_tokens: 20,
        status: "ERROR",
      },
    ]);
    const snap3 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const st3 = computePetState(snap3, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(st3.pet.mood, "error_halted");
    assert.equal(st3.pet.completion.outcome, "error_halted");
    assert.equal(st3.pet.completion.isLongTask, true);

    // TTFT stall: thinking for 26s (> default 17s threshold)
    clearTelemetryCache();
    fs.rmSync(fx.dbPath, { force: true });
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: rootDone,
        title: "Slow Gateway",
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 26_000).toISOString(),
      },
    ]);
    writeTranscript(fx.brainDir, rootDone, [
      {
        step_index: 0,
        type: "USER_INPUT",
        created_at: new Date(nowMs - 26_000).toISOString(),
        content: "Long prompt",
      },
    ]);
    const snap4 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const st4 = computePetState(snap4, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(st4.pet.mood, "thinking");
    assert.equal(st4.pet.ttftStall.stalled, true);
    assert.ok(st4.pet.ttftStall.waitSec >= 25);
  } finally {
    fx.cleanup();
    clearTelemetryCache();
  }
});

test("v3.4 Feature Suite (F06, F08): dropzone text/secret/path-safety & HTTP /api/dropzone/ingest + /api/achievements", async () => {
  const fx = createTempFixture();
  try {
    // 1. Token estimation & secret redaction
    assert.ok(estimateTextTokens("你好世界 Hello World") >= 4);
    const leaked = "API=AIzaSyDummyKey1234567890123456789012345 and sk-proj-abcdef1234567890abcdef123456";
    const scanned = scanAndRedactSecrets(leaked);
    assert.equal(scanned.count, 2);
    assert.ok(!scanned.redacted.includes("AIzaSy"));
    assert.ok(!scanned.redacted.includes("sk-proj-"));
    assert.ok(scanned.redacted.includes("<REDACTED_SECRET>"));

    // 2. Large text file drop generates flash delegation prompt
    const bigLog = path.join(fx.root, "server-trace.log");
    fs.writeFileSync(bigLog, "INFO line of log output for debugging\n".repeat(900), "utf8");
    const dropTextRes = await ingestDroppedItems({ files: [bigLog] }, { configDir: fx.configDir });
    assert.equal(dropTextRes.ok, true);
    assert.equal(dropTextRes.kind, "text_file");
    assert.equal(dropTextRes.isLargeFile, true);
    assert.match(dropTextRes.clipboardText, /flash/);

    // 3. Raw secret text drop auto-redacts
    const rawDrop = await ingestDroppedItems({ text: leaked }, { configDir: fx.configDir });
    assert.equal(rawDrop.ok, true);
    assert.equal(rawDrop.secretCount, 2);
    assert.ok(!rawDrop.clipboardText.includes("AIzaSy"));

    // 4. Rejects blocked system paths
    await assert.rejects(
      () => ingestDroppedItems({ files: ["/etc/hosts"] }, { configDir: fx.configDir }),
      (err) => err?.statusCode === 403
    );

    // 5. HTTP routes /api/dropzone/ingest & /api/achievements work end-to-end
    const srv = await startServer({
      port: 0,
      host: "127.0.0.1",
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      uiDir: path.join(PROJECT_ROOT, "ui"),
      petsDir: path.join(PROJECT_ROOT, "pets"),
    });
    try {
      const achRes = await fetch(`http://127.0.0.1:${srv.port}/api/achievements`);
      assert.equal(achRes.status, 200);
      const achJson = await achRes.json();
      assert.equal(achJson.ok, true);
      assert.ok(achJson.achievements.level >= 1);
      assert.equal(achJson.achievements.props.length, 4);

      const dzRes = await fetch(`http://127.0.0.1:${srv.port}/api/dropzone/ingest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "hello dropzone test" }),
      });
      assert.equal(dzRes.status, 200);
      const dzJson = await dzRes.json();
      assert.equal(dzJson.ok, true);
      assert.equal(dzJson.kind, "text");
    } finally {
      await srv.close();
    }
  } finally {
    fx.cleanup();
  }
});

test("v3.4 Feature Suite (F09, F14, F15, F16, F19): Notch, eSheep XML, Achievements XP, Weather offline guard & Edge-Peek Prop Adaptation", () => {
  const fx = createTempFixture();
  try {
    // 1. Settings defaults & normalization (F02 silent default, F09 notch, F15 equippedProps cap, F19 ghostMode)
    assert.ok(ROAM_SCOPES.includes("notch"));
    assert.equal(DEFAULT_PET_SETTINGS.completionChimeEnabled, false);
    assert.equal(DEFAULT_PET_SETTINGS.weatherSyncEnabled, false);
    const saved = savePetSettings(
      {
        roamScope: "notch",
        completionChimeEnabled: true,
        ghostModeEnabled: true,
        equippedProps: ["cache_halo", "swarm_crown", "night_coffee", "invalid_id"],
      },
      fx.configDir
    );
    assert.equal(saved.roamScope, "notch");
    assert.equal(saved.completionChimeEnabled, true);
    assert.equal(saved.ghostModeEnabled, true);
    assert.deepEqual(saved.equippedProps, ["cache_halo", "swarm_crown"]);

    // 2. Removed Codex pet compatibility: graceful fallback & upload rejection
    const fallbackSaved = savePetSettings({ activePetId: "codex-wing-zero" }, fx.configDir);
    assert.equal(fallbackSaved.activePetId, DEFAULT_PET_SETTINGS.activePetId);
    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64"
    );
    assert.throws(
      () =>
        uploadPetPack(
          { type: "codex-v2", name: "Legacy Codex", assets: { sheet: `data:image/png;base64,${tinyPng.toString("base64")}` } },
          { petsDir: path.join(PROJECT_ROOT, "pets"), configDir: fx.configDir }
        ),
      (err) => err?.statusCode === 400
    );
    const listedPets = listPets({
      petsDir: path.join(PROJECT_ROOT, "pets"),
      configDir: fx.configDir,
    });
    assert.equal(listedPets.some((p) => p.source === "codex" || p.id.startsWith("codex-")), false);

    // 3. eSheep animations.xml parser & upload conversion (F14)
    const sampleXml = `
      <animations>
        <header><title>Classic Sheep</title><author>eSheep</author><info>Retro sheep</info></header>
        <image><tilesx>4</tilesx><tilesy>2</tilesy><png>${tinyPng.toString("base64")}</png></image>
        <animation name="walk"><sequence><frame>0</frame><frame>1</frame><frame>2</frame></sequence></animation>
        <animation name="sleep"><sequence><frame>4</frame><frame>5</frame></sequence></animation>
      </animations>
    `;
    const parsedXml = parseEsheepXml(sampleXml);
    assert.equal(parsedXml.title, "Classic Sheep");
    assert.equal(parsedXml.cols, 4);
    assert.deepEqual(parsedXml.frameSequences.walk, [0, 1, 2]);
    const uploadedEsheep = uploadPetPack(
      { type: "esheep", animationsXml: sampleXml },
      { petsDir: path.join(PROJECT_ROOT, "pets"), configDir: fx.configDir }
    );
    assert.equal(uploadedEsheep.pet.type, "spritesheet");
    assert.equal(uploadedEsheep.pet.name, "Classic Sheep");
    assert.deepEqual(uploadedEsheep.pet.spritesheet.frameSequences.sleep, [4, 5]);

    // 4. Achievements monotonic XP & unlocks (F15)
    const ach = computeAchievements(
      {
        allTurns: Array.from({ length: 25 }, (_, i) => ({
          totalTokens: 2_500_000,
          outputTokens: 20_000,
          inputTokens: 200_000,
          cacheReadTokens: 2_280_000,
          cacheSavedUsd: 3.0,
          createdAtMs: Date.parse("2026-11-30T16:10:00Z") + i * 1000, // 00:10 Asia/Shanghai
          localDate: "2026-12-01",
        })),
        conversations: new Map(
          Array.from({ length: 6 }, (_, i) => [`sub-${i}`, { isSubagent: true }])
        ),
      },
      { timeZone: "Asia/Shanghai" }
    );
    assert.ok(ach.level >= 2);
    assert.ok(ach.unlockedPropIds.includes("cache_halo"));
    assert.ok(ach.unlockedPropIds.includes("swarm_crown"));
    assert.ok(ach.unlockedPropIds.includes("night_coffee"));
    assert.ok(ach.unlockedPropIds.includes("compact_star"));

    // 5. Weather strictly zero-network when disabled (F16)
    resetWeatherCacheForTests();
    let fetchCalls = 0;
    const wOff = getCachedWeatherState({
      enabled: false,
      configDir: fx.configDir,
      fetcher: () => { fetchCalls += 1; return Promise.resolve({ ok: false }); },
    });
    assert.equal(wOff.enabled, false);
    assert.equal(wOff.condition, "none");
    assert.equal(fetchCalls, 0);
    assert.equal(mapWeatherCodeToCondition(296, "Light rain"), "rain");
    assert.equal(mapWeatherCodeToCondition(338, "Heavy snow"), "snow");
    assert.equal(mapWeatherCodeToCondition(200, "Thundery outbreaks"), "storm");
    assert.equal(mapWeatherCodeToCondition(113, "Sunny"), "clear");

    // 6. Swift & UI integration guards
    const swiftSrc = fs.readFileSync(path.join(PROJECT_ROOT, "macos", "GemiPulseOverlay.swift"), "utf8");
    assert.ok(swiftSrc.includes("enablePetDropzone"));
    assert.ok(swiftSrc.includes("auxiliaryTopRightArea"));
    assert.ok(swiftSrc.includes("ghostModeEnabled"));
    assert.ok(swiftSrc.includes("completionChimeEnabled"));
    assert.ok(swiftSrc.includes("handleRedactClipboardSecrets"));
    assert.ok(swiftSrc.includes("activateAntigravityHostApp"));
    assert.ok(swiftSrc.includes("shouldGravityBounce"), "Drag release should trigger gravity bounce physics");
    assert.equal(swiftSrc.includes('if roamScope == "fullscreen" || roamScope == "notch"'), false, "Fullscreen drag release must not bypass gravity border bounce");
    const petHtmlSrc = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet.html"), "utf8");
    assert.equal(/\btitle\s*=/.test(petHtmlSrc), false, "pet.html must keep 0 native title attributes");
    const petCssSrc = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet.css"), "utf8");
    assert.ok(petCssSrc.includes('has-dedicated-bottom-peek[data-peek-side="bottom"] .prop-swarm-crown'));
    assert.ok(petCssSrc.includes('has-dedicated-top-peek[data-peek-side="top"] .prop-swarm-crown'));
    assert.ok(petCssSrc.includes('rotate(175deg)'));
    assert.ok(petCssSrc.includes('data-peek-side="right"] .pet-stage:not(.is-fallback-peek) .prop-swarm-crown'));
    assert.ok(petCssSrc.includes('data-peek-side="left"] .pet-stage:not(.is-fallback-peek) .prop-swarm-crown'));
    assert.ok(petCssSrc.includes('body.is-edge-peeking[data-peek-side="top"] .pet-speech-bubble'));
    assert.ok(petCssSrc.includes('body.is-top-pull .pet-speech-bubble'));
    assert.ok(petCssSrc.includes('body.is-edge-peeking[data-peek-side="top"] .pet-action-badge'));
  } finally {
    fx.cleanup();
    resetWeatherCacheForTests();
  }
});

test("v3.4 Opus 5.5 Review Regression Suite (P0-1, P1-1..P1-10, P2-1..P2-11)", async () => {
  clearTelemetryCache();
  resetWeatherCacheForTests();
  const fx = createTempFixture();
  try {
    const nowMs = Date.parse("2026-11-30T12:00:00Z");

    // 1. P0-1: stateSignature must be byte-identical across idle ticks (+3s) with parallelRoots, hitl & activeSubagentNodes
    const idleRoot = "a0000000-0000-4000-8000-000000000001";
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: idleRoot,
        title: "Idle Session",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date(nowMs - 45_000).toISOString(),
      },
    ]);
    writeTranscript(fx.brainDir, idleRoot, [
      {
        step_index: 0,
        type: "USER_INPUT",
        created_at: new Date(nowMs - 90_000).toISOString(),
        content: "hello",
      },
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 45_000).toISOString(),
        model: "gemini-3.8-flash",
        input_tokens: 1000,
        output_tokens: 200,
      },
    ]);
    const snapIdleA = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const stIdleA = computePetState(snapIdleA, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    const snapIdleB = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs: nowMs + 3000,
      timeZone: "Asia/Shanghai",
    });
    const stIdleB = computePetState(snapIdleB, [], { configDir: fx.configDir, nowMs: nowMs + 3000, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(
      stateSignature(stIdleA),
      stateSignature(stIdleB),
      "P0-1: stateSignature must not churn on idle ticks when updatedAgoSec/waitSec advance"
    );

    // 2. P1-1: Answered ask_question & historical RequestFeedback: true must NOT stick waiting_user or swallow done
    clearTelemetryCache();
    fs.rmSync(fx.dbPath, { force: true });
    const answeredId = "a1000000-0000-4000-8000-000000000001";
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: answeredId,
        title: "Answered Question & Approved Plan",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date(nowMs - 5_000).toISOString(),
      },
    ]);
    writeTranscript(fx.brainDir, answeredId, [
      {
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 60_000).toISOString(),
        model: "gemini-4-carbon-high",
        input_tokens: 2000,
        output_tokens: 200,
        tool_calls: [
          { name: "ask_question", args: { questions: "[]" } },
          { name: "write_file", args: { ArtifactMetadata: { RequestFeedback: true } } },
        ],
      },
      {
        step_index: 1,
        type: "GENERIC",
        created_at: new Date(nowMs - 40_000).toISOString(),
        content: "User approved plan and answered question",
      },
      {
        step_index: 2,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 5_000).toISOString(),
        model: "gemini-4-carbon-high",
        input_tokens: 2500,
        output_tokens: 300,
        content: "Implementation finished.",
      },
    ]);
    const snapAnswered = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const stAnswered = computePetState(snapAnswered, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(stAnswered.pet.hitl.active, false, "P1-1: answered ask_question/plan_review must clear HITL");
    assert.notEqual(stAnswered.pet.mood, "waiting_user", "P1-1: completed session must not remain stuck in waiting_user");

    // 3. P1-2: Auto-run run_command at 12s must stay mood=tool (not waiting_user); stalled >=20s emits soft hint without overriding mood
    clearTelemetryCache();
    fs.rmSync(fx.dbPath, { force: true });
    const toolRunId = "a2000000-0000-4000-8000-000000000001";
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: toolRunId,
        title: "Running Shell Command",
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 12_000).toISOString(),
      },
    ]);
    writeTranscript(fx.brainDir, toolRunId, [
      {
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 12_000).toISOString(),
        model: "gemini-4-carbon-high",
        input_tokens: 1500,
        output_tokens: 120,
        tool_calls: [{ name: "run_command", args: { CommandLine: "npm test" } }],
      },
    ]);
    // Ensure transcript mtime aligns with 12s ago so flush age is 12s
    const toolTranscriptPath = path.join(fx.brainDir, toolRunId, ".system_generated", "logs", "transcript.jsonl");
    const t12 = new Date(nowMs - 12_000);
    fs.utimesSync(toolTranscriptPath, t12, t12);
    const snapTool12 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const stTool12 = computePetState(snapTool12, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(stTool12.pet.mood, "tool", "P1-2: 12s running shell command must remain mood=tool");
    assert.equal(stTool12.pet.hitl.active, false, "P1-2: 12s running shell command must not false-trigger tool_approval");

    // Advance transcript mtime & created_at to 25s ago -> Plan A: still mood=tool, NO false-positive soft tool_approval HITL
    clearTelemetryCache();
    fs.rmSync(fx.dbPath, { force: true });
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: toolRunId,
        title: "Long Running Command",
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 25_000).toISOString(),
      },
    ]);
    writeTranscript(fx.brainDir, toolRunId, [
      {
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 25_000).toISOString(),
        model: "gemini-4-carbon-high",
        input_tokens: 1500,
        output_tokens: 120,
        tool_calls: [{ name: "run_command", args: { CommandLine: "npm test" } }],
      },
    ]);
    const t25 = new Date(nowMs - 25_000);
    fs.utimesSync(toolTranscriptPath, t25, t25);
    const snapTool25 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const stTool25 = computePetState(snapTool25, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(stTool25.pet.mood, "tool", "Plan A: 25s running shell command must stay mood=tool");
    assert.equal(stTool25.pet.hitl.active, false, "Plan A: 25s running shell command must not false-trigger HITL");
    assert.equal(stTool25.pet.hitl.reason, null);
    assert.equal(stTool25.parallelRoots[0].status, "running", "Plan A: parallelRoots must stay running, not waiting");
    assert.equal(stTool25.parallelRoots[0].hitlLabel, "");

    // 4. P1-3: GENERIC step started 40s ago with Completed At 3s ago must NOT false-trigger ttftStall
    clearTelemetryCache();
    fs.rmSync(fx.dbPath, { force: true });
    const genericDoneId = "a3000000-0000-4000-8000-000000000001";
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: genericDoneId,
        title: "Long Tool Just Completed",
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 3_000).toISOString(),
      },
    ]);
    const completedAtIso = new Date(nowMs - 3_000).toISOString();
    writeTranscript(fx.brainDir, genericDoneId, [
      {
        step_index: 0,
        type: "GENERIC",
        created_at: new Date(nowMs - 40_000).toISOString(),
        content: `Created At: ${new Date(nowMs - 40_000).toISOString()}\nCompleted At: ${completedAtIso}\nOK`,
      },
    ]);
    const snapGeneric = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const stGeneric = computePetState(snapGeneric, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(stGeneric.pet.ttftStall.stalled, false, "P1-3: step with Completed At 3s ago must not trigger ttftStall");

    // 5. P2-10: User-cancelled session (CANCEL status, not killed) must NOT be misclassified as error_halted
    clearTelemetryCache();
    fs.rmSync(fx.dbPath, { force: true });
    const cancelId = "a4000000-0000-4000-8000-000000000001";
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: cancelId,
        title: "User Cancelled Turn",
        status: "CASCADE_RUN_STATUS_IDLE",
        killed: 0,
        last_modified_time: new Date(nowMs - 8_000).toISOString(),
      },
    ]);
    writeTranscript(fx.brainDir, cancelId, [
      {
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 8_000).toISOString(),
        model: "gemini-3.8-flash",
        input_tokens: 1000,
        output_tokens: 20,
        status: "CANCELLED",
      },
    ]);
    const snapCancel = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const stCancel = computePetState(snapCancel, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.notEqual(stCancel.pet.mood, "error_halted", "P2-10: CANCELLED status should not trigger error_halted");

    // 6. P1-6 & P2-5 & P2-7: Dropzone mixed-aspect 4-image ffmpeg setsar=1 contact sheet, TIFF magic conversion, ~/.ssh block & Origin guard
    const tiffPath = path.join(fx.root, "sample.tiff");
    const pngPaths = [];
    // Generate 4 tiny PNGs with DIFFERENT aspect ratios via Python/Canvas-free minimal valid PNG or sips
    const tinyPng1x1 = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64"
    );
    const { execFileSync } = await import("node:child_process");
    const dims = [
      [120, 80],
      [80, 140],
      [160, 90],
      [100, 100],
    ];
    for (let i = 0; i < dims.length; i++) {
      const p = path.join(fx.root, `img_${i}.png`);
      fs.writeFileSync(p, tinyPng1x1);
      execFileSync("/usr/bin/sips", ["-z", String(dims[i][1]), String(dims[i][0]), p, "--out", p], { stdio: "ignore" });
      pngPaths.push(p);
    }
    // Create a real TIFF file from img_0.png using sips
    execFileSync("/usr/bin/sips", ["-s", "format", "tiff", pngPaths[0], "--out", tiffPath], { stdio: "ignore" });
    const tiffBuf = fs.readFileSync(tiffPath);
    const tiffDrop = await ingestDroppedItems({ imageBase64: tiffBuf.toString("base64") }, { configDir: fx.configDir });
    assert.equal(tiffDrop.ok, true);
    assert.equal(tiffDrop.kind, "image");
    const outMagic = fs.readFileSync(tiffDrop.outputPaths[0]).subarray(0, 4);
    assert.ok(
      (outMagic[0] === 0xff && outMagic[1] === 0xd8) ||
        (outMagic[0] === 0x89 && outMagic[1] === 0x50 && outMagic[2] === 0x4e && outMagic[3] === 0x47),
      "P2-5: TIFF imageBase64 drop must convert to real JPEG or PNG magic bytes"
    );

    const sheetDrop = await ingestDroppedItems({ files: pngPaths }, { configDir: fx.configDir });
    assert.equal(sheetDrop.ok, true);
    assert.equal(sheetDrop.kind, "contact_sheet", "P1-6: 4 mixed-aspect images must produce contact_sheet (setsar=1)");
    assert.ok(fs.existsSync(sheetDrop.outputPaths[0]));

    await assert.rejects(
      () => ingestDroppedItems({ files: [path.join(os.homedir(), ".ssh", "id_rsa")] }, { configDir: fx.configDir }),
      (err) => err?.statusCode === 403,
      "P2-7: ~/.ssh paths must be rejected with 403"
    );

    const srv = await startServer({
      port: 0,
      host: "127.0.0.1",
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      uiDir: path.join(PROJECT_ROOT, "ui"),
      petsDir: path.join(PROJECT_ROOT, "pets"),
    });
    try {
      const evilOriginRes = await fetch(`http://127.0.0.1:${srv.port}/api/dropzone/ingest`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://127.0.0.1:9999",
        },
        body: JSON.stringify({ text: "cross-port probe" }),
      });
      assert.equal(evilOriginRes.status, 403, "P2-7: cross-port loopback Origin on /api/dropzone/ingest must return 403");
    } finally {
      await srv.close();
    }

    // 7. P1-7: eSheep real-world CDATA <png><![CDATA[...]]></png> must parse cleanly
    const cdataXml = `
      <animations>
        <header><title>CDATA Sheep</title><author>Test</author></header>
        <image><tilesx>2</tilesx><tilesy>2</tilesy><png><![CDATA[${tinyPng1x1.toString("base64")}]]></png></image>
        <animation name="walk"><sequence><frame>0</frame><frame>1</frame></sequence></animation>
      </animations>
    `;
    const parsedCdata = parseEsheepXml(cdataXml);
    assert.equal(parsedCdata.title, "CDATA Sheep");
    assert.ok(parsedCdata.embeddedPngDataUri.startsWith("data:image/png;base64,"));
    assert.equal(Buffer.from(parsedCdata.embeddedPngDataUri.split(",")[1], "base64")[0], 0x89);
    const uploadedCdata = uploadPetPack(
      { type: "esheep", animationsXml: cdataXml },
      { petsDir: path.join(PROJECT_ROOT, "pets"), configDir: fx.configDir }
    );
    assert.equal(uploadedCdata.pet.spritesheet.autoTileAspect, true);

    // 8. P1-8: Weather non-2xx (HTTP 503) must apply 10-minute backoff so rapid calls only fetch once
    resetWeatherCacheForTests();
    let failFetchCalls = 0;
    const failingFetcher = async () => {
      failFetchCalls += 1;
      return { ok: false, status: 503 };
    };
    getCachedWeatherState({ enabled: true, configDir: fx.configDir, fetcher: failingFetcher });
    await new Promise((r) => setTimeout(r, 40));
    getCachedWeatherState({ enabled: true, configDir: fx.configDir, fetcher: failingFetcher });
    getCachedWeatherState({ enabled: true, configDir: fx.configDir, fetcher: failingFetcher });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(failFetchCalls, 1, "P1-8: HTTP 503 weather failure must trigger backoff and not retry on every poll");

    // 9. P1-9 & P2-8: Achievements high-water mark preserves XP/level after turns shrink & runs fast
    const bigTurns = Array.from({ length: 40 }, (_, i) => ({
      totalTokens: 1_500_000,
      outputTokens: 10_000,
      inputTokens: 100_000,
      cacheReadTokens: 1_390_000,
      cacheSavedUsd: 2.0,
      createdAtMs: Date.parse("2026-11-30T16:10:00Z") + i * 1000,
      localDate: "2026-12-01",
    }));
    const achHigh = computeAchievements(
      { allTurns: bigTurns, conversations: new Map([["s1", { isSubagent: true }]]) },
      { configDir: fx.configDir, timeZone: "Asia/Shanghai" }
    );
    const achShrunk = computeAchievements(
      { allTurns: bigTurns.slice(0, 2), conversations: new Map() },
      { configDir: fx.configDir, timeZone: "Asia/Shanghai" }
    );
    assert.ok(achShrunk.xp >= achHigh.xp, "P2-8: achievements XP must be strictly monotonic via high-water mark");
    assert.ok(achShrunk.level >= achHigh.level, "P2-8: achievements level must never regress when Brain trims logs");
    assert.ok(fs.existsSync(path.join(fx.configDir, "achievements_hwm.json")));

    // 10. P1-10, P1-4, P1-5, P2-3: Privacy default OFF for clipboard guard + Swift exact bundleId, ConcealedType & Notch roam guard
    assert.equal(DEFAULT_PET_SETTINGS.clipboardGuardEnabled, false, "P1-10: clipboardGuardEnabled must default OFF");
    const swiftSrc = fs.readFileSync(path.join(PROJECT_ROOT, "macos", "GemiPulseOverlay.swift"), "utf8");
    assert.ok(swiftSrc.includes('bundleIdentifier == "com.google.antigravity"'), "P1-4: must match exact Antigravity bundleId");
    assert.ok(swiftSrc.includes("org.nspasteboard.ConcealedType"), "P1-10: must skip concealed password manager pasteboard entries");
    assert.ok(swiftSrc.includes("timeoutInterval = 90.0"), "P1-5: dropzone HTTP timeout must be 90s");
    assert.ok(swiftSrc.includes('roamScope == "notch"'), "P2-3: notch perch must stay locked out of normal desktop roam");

    // 11. Round-2 polish N-1 & N-3: hard HITL prioritizes over newer soft tool_approval; case-insensitive ~/.SSH rejected
    clearTelemetryCache();
    fs.rmSync(fx.dbPath, { force: true });
    const softConv = "b1000000-0000-4000-8000-000000000001";
    const hardConv = "b2000000-0000-4000-8000-000000000002";
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: softConv,
        title: "Long Command",
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 22_000).toISOString(),
      },
      {
        conversation_id: hardConv,
        title: "Hard Question",
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 30_000).toISOString(),
      },
    ]);
    writeTranscript(fx.brainDir, softConv, [
      {
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 22_000).toISOString(),
        model: "gemini-4-carbon-high",
        input_tokens: 1000,
        output_tokens: 100,
        tool_calls: [{ name: "run_command", args: { CommandLine: "sleep 1" } }],
      },
    ]);
    const softTp = path.join(fx.brainDir, softConv, ".system_generated", "logs", "transcript.jsonl");
    const t22 = new Date(nowMs - 22_000);
    fs.utimesSync(softTp, t22, t22);
    writeTranscript(fx.brainDir, hardConv, [
      {
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 30_000).toISOString(),
        model: "gemini-4-carbon-high",
        input_tokens: 1000,
        output_tokens: 100,
        tool_calls: [{ name: "ask_question", args: { questions: "[]" } }],
      },
    ]);
    const snapN1 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const stN1 = computePetState(snapN1, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(stN1.pet.hitl.conversationId, hardConv, "N-1: hard HITL ask_question must be detected");
    assert.equal(stN1.pet.hitl.isSoft, false);
    assert.equal(stN1.pet.mood, "waiting_user");
    const softRootEntry = stN1.parallelRoots.find((r) => r.conversationId === softConv);
    assert.equal(softRootEntry?.status, "running", "Plan A: 22s running command must stay running in parallelRoots");
    assert.equal(softRootEntry?.hitlLabel, "");

    await assert.rejects(
      () => ingestDroppedItems({ files: [path.join(os.homedir(), ".SSH", "id_rsa")] }, { configDir: fx.configDir }),
      (err) => err?.statusCode === 403,
      "N-3: case-insensitive ~/.SSH path must be rejected with 403"
    );
  } finally {
    fx.cleanup();
    clearTelemetryCache();
    resetWeatherCacheForTests();
  }
});

test("Clean Decode TPS alignment: primary/fallback gates, activeTimeSec preservation, weighted scale-invariant LOESS, and session main/subagent split", () => {
  clearTelemetryCache();
  clearConvDbCache();
  const fx = createTempFixture();
  try {
    // 1. Shared contract constants & helper gating
    assert.deepEqual(DECODE_TPS_PRIMARY_GATE, {
      minStreamingSec: 0.8,
      minOutputTokens: 50,
      minTps: 5,
      maxTps: 1000,
    });
    assert.deepEqual(DECODE_TPS_FALLBACK_GATE, {
      minStreamingSec: 0.2,
      minOutputTokens: 10,
      minTps: 5,
      maxTps: 1000,
    });

    // <0.8s buffer dump (500 tok / 0.35s = 1428.6 tok/s > 1000) & <5 tok/s stalled block (60 tok / 50s = 1.2)
    assert.equal(computeValidDecodeTps({ outputTokens: 500, streamingSec: 0.35 }), null);
    assert.equal(computeValidDecodeTps({ outputTokens: 500, streamingSec: 0.35 }, { allowFallback: true }), null);
    assert.equal(computeValidDecodeTps({ outputTokens: 60, streamingSec: 50 }), null);
    assert.equal(computeValidDecodeTps({ outputTokens: 60, streamingSec: 50 }, { allowFallback: true }), null);
    // 0.5s / 400 tok (800 tok/s): filtered by primary, allowed in fallback
    assert.equal(computeValidDecodeTps({ outputTokens: 400, streamingSec: 0.5 }), null);
    assert.equal(computeValidDecodeTps({ outputTokens: 400, streamingSec: 0.5 }, { allowFallback: true }), 800);
    // Short session 30 tok / 0.4s -> 75.0 tok/s only in fallback
    assert.equal(computeValidDecodeTps({ outputTokens: 30, streamingSec: 0.4 }), null);
    assert.equal(computeValidDecodeTps({ outputTokens: 30, streamingSec: 0.4 }, { allowFallback: true }), 75);
    // Primary clean turn
    assert.equal(computeValidDecodeTps({ outputTokens: 500, streamingSec: 5.0 }), 100);
    assert.equal(
      computeCleanAggregateDecodeTps([
        { source: "sqlite", outputTokens: 500, streamingSec: 0.35 },
        { source: "sqlite", outputTokens: 60, streamingSec: 50.0 },
        { source: "sqlite", outputTokens: 1000, streamingSec: 10.0 },
      ]),
      100
    );
    assert.equal(
      computeCleanAggregateDecodeTps([{ source: "sqlite", outputTokens: 30, streamingSec: 0.4 }]),
      75
    );
    assert.equal(
      computeCleanAggregateDecodeTps([{ outputTokens: 240, turnDurationSec: 4.0 }]),
      60
    );

    // 2. SQLite conv-db + buildTimingSummary + computeAnalytics preserve activeTimeSec while filtering junk TPS
    const tz = "Asia/Shanghai";
    const nowMs = Date.parse("2026-12-01T04:00:00Z");
    const convDir = path.join(fx.antigravityDir, "conversations");
    fs.mkdirSync(convDir, { recursive: true });

    const cleanFilterConv = "c1000000-0000-4000-8000-000000000001";
    {
      const db = new DatabaseSync(path.join(convDir, `${cleanFilterConv}.db`));
      db.exec(`
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      `);
      const insGm = db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)");
      const insStep = db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)");
      const t0 = Math.floor(Date.parse("2026-12-01T01:00:00Z") / 1000);

      // Row 0: buffer dump 500 tok / 0.35s
      insGm.run(0, encodeGenMetaWithTiming({
        uuid: "clean-0", model: "gemini-4-carbon-high", displayName: "Gemini 4 Carbon (High)",
        inputTokens: 1000, cacheReadTokens: 4000, outputTokens: 500, ctxUsed: 5000, ttftSec: 1.0, streamingSec: 0.35,
      }));
      insStep.run(0, 15, encodeStep15Timestamp(1, t0));
      // Row 1: stalled block 60 tok / 50s
      insGm.run(1, encodeGenMetaWithTiming({
        uuid: "clean-1", model: "gemini-4-carbon-high", displayName: "Gemini 4 Carbon (High)",
        inputTokens: 1000, cacheReadTokens: 4500, outputTokens: 60, ctxUsed: 5500, ttftSec: 1.0, streamingSec: 50.0,
      }));
      insStep.run(1, 15, encodeStep15Timestamp(1, t0 + 120));
      // Row 2: clean turn 1000 tok / 10s -> 100.0 tok/s
      insGm.run(2, encodeGenMetaWithTiming({
        uuid: "clean-2", model: "gemini-4-carbon-high", displayName: "Gemini 4 Carbon (High)",
        inputTokens: 1000, cacheReadTokens: 5000, outputTokens: 1000, ctxUsed: 6000, ttftSec: 1.0, streamingSec: 10.0,
      }));
      insStep.run(2, 15, encodeStep15Timestamp(1, t0 + 240));
      db.close();
    }

    const dbMetricsClean = readConversationDbMetrics(cleanFilterConv, { antigravityDir: fx.antigravityDir });
    assert.equal(dbMetricsClean.decodeTps, 100.0, "conv-db must filter <0.8s burst and <5 tok/s stall");
    assert.ok(Math.abs(dbMetricsClean.streamingSec - 60.35) < 1e-6, "conv-db streamingSec must preserve full duration");
    assert.ok(Math.abs(dbMetricsClean.activeTimeSec - 63.35) < 1e-6, "conv-db activeTimeSec must not drop filtered turns");

    const snapClean = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir, dbPath: fx.dbPath, brainDir: fx.brainDir, configDir: fx.configDir, timeZone: tz, nowMs,
    });
    const ovClean = computeAnalytics({ view: "overview", range: "all" }, { snapshot: snapClean, timeZone: tz, nowMs, pools: [] });
    assert.equal(ovClean.insights.timing.decodeTps, 100.0);
    assert.ok(Math.abs(ovClean.insights.timing.streamingSec - 60.35) < 1e-2);
    assert.ok(Math.abs(ovClean.insights.timing.activeTimeSec - 63.35) < 1e-2);
    assert.equal(ovClean.live.tokPerSec, 100.0);
    assert.equal(ovClean.live.avgTokPerSec, 100.0);
    // stepDetails are sorted newest-first (idx 2, 1, 0)
    assert.equal(ovClean.stepDetails[0].decodeTps, 100.0);
    assert.equal(ovClean.stepDetails[1].decodeTps, null);
    assert.equal(ovClean.stepDetails[2].decodeTps, null);

    // 3. Short-session fallback: single 30 tok / 0.4s turn returns 75.0 tok/s across DB, live, overview, session & pet
    clearTelemetryCache();
    clearConvDbCache();
    fs.rmSync(path.join(convDir, `${cleanFilterConv}.db`), { force: true });
    const shortConv = "c2000000-0000-4000-8000-000000000002";
    {
      const db = new DatabaseSync(path.join(convDir, `${shortConv}.db`));
      db.exec(`
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      `);
      db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(0, encodeGenMetaWithTiming({
        uuid: "short-0", model: "gemini-4-neon-xhigh", displayName: "Gemini 4 Neon (XHigh)",
        inputTokens: 800, cacheReadTokens: 2000, outputTokens: 30, ctxUsed: 2800, ttftSec: 0.5, streamingSec: 0.4,
      }));
      db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(
        0, 15, encodeStep15Timestamp(1, Math.floor(Date.parse("2026-12-01T02:00:00Z") / 1000))
      );
      db.close();
    }
    const dbMetricsShort = readConversationDbMetrics(shortConv, { antigravityDir: fx.antigravityDir });
    assert.equal(dbMetricsShort.decodeTps, 75.0);
    const snapShort = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir, dbPath: fx.dbPath, brainDir: fx.brainDir, configDir: fx.configDir, timeZone: tz, nowMs,
    });
    const ovShort = computeAnalytics({ view: "overview", range: "all" }, { snapshot: snapShort, timeZone: tz, nowMs, pools: [] });
    const svShort = computeAnalytics({ view: "session", session: shortConv }, { snapshot: snapShort, timeZone: tz, nowMs, pools: [] });
    const petShort = computePetState(snapShort, [], { configDir: fx.configDir, nowMs, timeZone: tz, noNetwork: true });
    assert.equal(ovShort.live.tokPerSec, 75.0);
    assert.equal(ovShort.live.avgTokPerSec, 75.0);
    assert.equal(ovShort.insights.timing.decodeTps, 75.0);
    assert.equal(svShort.session.decodeTps, 75.0);
    assert.equal(svShort.timing.decodeTps, 75.0);
    assert.equal(petShort.live.tokPerSec, 75.0);
    assert.equal(petShort.pet.tokPerSec, 75.0);

    // 4. Weighted tpsVsContext LOESS converges to sum(out)/sum(stream) & strict scale invariance (w * 1000)
    const loessTurns = [];
    let sumOut = 0;
    let sumStream = 0;
    for (let i = 0; i < 12; i++) {
      const isShortBurst = i % 2 === 0;
      const streamingSec = isShortBurst ? 0.9 : 15.0;
      const outputTokens = isShortBurst ? 540 : 1500; // 600 tok/s vs 100 tok/s
      sumOut += outputTokens;
      sumStream += streamingSec;
      loessTurns.push({
        model: "gemini-4-hydrogen-high",
        inputTokens: 10_000,
        cacheReadTokens: 40_000, // constant x -> weighted mean = sum(out)/sum(stream)
        outputTokens,
        streamingSec,
      });
    }
    // Add invalid outlier turns that must be filtered out by >=0.8s & >=5 tok/s & <=1000 tok/s
    loessTurns.push(
      { model: "gemini-4-hydrogen-high", inputTokens: 10_000, cacheReadTokens: 40_000, outputTokens: 500, streamingSec: 0.35 },
      { model: "gemini-4-hydrogen-high", inputTokens: 10_000, cacheReadTokens: 40_000, outputTokens: 60, streamingSec: 50.0 }
    );
    const multiLoess = computeMultiModelLoess(loessTurns);
    const tpsModel = multiLoess.metrics.tpsVsContext.models[0];
    assert.equal(tpsModel.count, 12, "invalid <0.8s and <5 tok/s turns must be filtered from tpsVsContext");
    const expectedWeightedTps = sumOut / sumStream; // (6*540 + 6*1500) / (6*0.9 + 6*15) = 12240 / 95.4 ≈ 128.3019
    assert.ok(
      Math.abs(tpsModel.curve[0].y - expectedWeightedTps) < 1e-3,
      `Expected weighted TPS ${expectedWeightedTps.toFixed(4)}, got ${tpsModel.curve[0].y}`
    );

    // Scale invariance across OLS (n=4), standard LOESS (n=24), and grid LOESS (n=240)
    for (const count of [4, 24, 240]) {
      const basePts = Array.from({ length: count }, (_, i) => ({
        x: 5_000 + i * 2_000,
        y: 80 + Math.sin(i * 0.4) * 25 + i * 0.15,
        w: 0.85 + (i % 7) * 3.1,
      }));
      const scaledPts = basePts.map((pt) => ({ x: pt.x, y: pt.y, w: pt.w * 1000 }));
      const fitA = computeLoessCurve(basePts, { span: 0.5, gridSize: 40, minVal: 0 });
      const fitB = computeLoessCurve(scaledPts, { span: 0.5, gridSize: 40, minVal: 0 });
      assert.equal(fitA.method, fitB.method);
      assert.ok(Math.abs(fitA.dfRes - fitB.dfRes) < 1e-12, `dfRes must be scale-invariant for n=${count}`);
      assert.equal(fitA.curve.length, fitB.curve.length);
      for (let k = 0; k < fitA.curve.length; k++) {
        assert.ok(Math.abs(fitA.curve[k].y - fitB.curve[k].y) < 1e-11, `curve[${k}].y scale-invariant (n=${count})`);
        assert.ok(Math.abs(fitA.curve[k].ciLow - fitB.curve[k].ciLow) < 1e-11, `curve[${k}].ciLow scale-invariant (n=${count})`);
        assert.ok(Math.abs(fitA.curve[k].ciHigh - fitB.curve[k].ciHigh) < 1e-11, `curve[${k}].ciHigh scale-invariant (n=${count})`);
        assert.equal(Number(fitA.curve[k].y.toFixed(6)), Number(fitB.curve[k].y.toFixed(6)));
        assert.equal(Number(fitA.curve[k].ciLow.toFixed(6)), Number(fitB.curve[k].ciLow.toFixed(6)));
        assert.equal(Number(fitA.curve[k].ciHigh.toFixed(6)), Number(fitB.curve[k].ciHigh.toFixed(6)));
      }
      for (let i = 0; i < fitA.points.length; i++) {
        assert.ok(Math.abs(fitA.points[i].yHat - fitB.points[i].yHat) < 1e-11);
        assert.ok(Math.abs(fitA.points[i].ciLow - fitB.points[i].ciLow) < 1e-11);
        assert.ok(Math.abs(fitA.points[i].ciHigh - fitB.points[i].ciHigh) < 1e-11);
      }
    }

    // End-to-end computeMultiModelLoess bit-identical assertion when streamingSec & outputTokens both scale x1000 (w -> 1000*w)
    const turns24 = Array.from({ length: 24 }, (_, i) => {
      const streamingSec = 0.85 + (i % 7) * 2.5;
      const tps = 80 + Math.sin(i * 0.4) * 25 + i * 0.15;
      return {
        model: "gemini-4-hydrogen-high",
        inputTokens: 5_000 + i * 2_000,
        cacheReadTokens: 10_000 + i * 3_000,
        outputTokens: tps * streamingSec,
        streamingSec,
      };
    });
    const turns24Scaled = turns24.map((t) => ({
      ...t,
      outputTokens: t.outputTokens * 1000,
      streamingSec: t.streamingSec * 1000,
    }));
    const multiA = computeMultiModelLoess(turns24);
    const multiB = computeMultiModelLoess(turns24Scaled);
    assert.deepEqual(
      multiA.metrics.tpsVsContext.models[0].curve,
      multiB.metrics.tpsVsContext.models[0].curve,
      "computeMultiModelLoess tpsVsContext curve (y, ciLow, ciHigh) must be bit-identical after w*1000"
    );

    // 5. Session drill-down main/subagent TPS split & live avgTokPerSec isolation
    clearTelemetryCache();
    clearConvDbCache();
    fs.rmSync(path.join(convDir, `${shortConv}.db`), { force: true });

    const rootSess = "c3000000-0000-4000-8000-000000000003";
    const subSess = "c4000000-0000-4000-8000-000000000004";
    const baseSec = Math.floor(Date.parse("2026-12-01T03:00:00Z") / 1000);

    {
      const db = new DatabaseSync(path.join(convDir, `${rootSess}.db`));
      db.exec(`
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      `);
      // Older main turn on Neon (140 tok/s) + latest main turn on Carbon (80 tok/s) at baseSec + 60
      db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(0, encodeGenMetaWithTiming({
        uuid: "main-neon", model: "gemini-4-neon-xhigh", displayName: "Gemini 4 Neon (XHigh)",
        inputTokens: 2000, cacheReadTokens: 10_000, outputTokens: 1400, ctxUsed: 12_000, ttftSec: 1.5, streamingSec: 10.0,
      }));
      db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(0, 15, encodeStep15Timestamp(1, baseSec));
      db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(1, encodeGenMetaWithTiming({
        uuid: "main-carbon", model: "gemini-4-carbon-xhigh", displayName: "Gemini 4 Carbon (XHigh)",
        inputTokens: 2000, cacheReadTokens: 20_000, outputTokens: 800, ctxUsed: 22_000, ttftSec: 2.0, streamingSec: 10.0,
      }));
      db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(1, 15, encodeStep15Timestamp(1, baseSec + 60));
      db.close();
    }
    {
      const db = new DatabaseSync(path.join(convDir, `${subSess}.db`));
      db.exec(`
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      `);
      // Subagent on Hydrogen Tiered High (260 tok/s) at baseSec + 45
      db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(0, encodeGenMetaWithTiming({
        uuid: "sub-hydro", model: "gemini-4-hydrogen-tiered-high", displayName: "Gemini 4 Hydrogen (Tiered High)",
        inputTokens: 1000, cacheReadTokens: 5000, outputTokens: 2600, ctxUsed: 6000, ttftSec: 0.8, streamingSec: 10.0,
      }));
      db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(0, 15, encodeStep15Timestamp(1, baseSec + 45));
      db.close();
    }
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: rootSess,
        title: "Main Carbon Session",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date((baseSec + 60) * 1000).toISOString(),
        nesting_depth: 0,
      },
      {
        conversation_id: subSess,
        title: "Fast Hydrogen Helper",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date((baseSec + 45) * 1000).toISOString(),
        parent_conversation_id: rootSess,
        nesting_depth: 1,
      },
    ]);

    const snapSplit = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir, dbPath: fx.dbPath, brainDir: fx.brainDir, configDir: fx.configDir, timeZone: tz, nowMs,
    });
    const svSplit = computeAnalytics(
      { view: "session", session: rootSess },
      { snapshot: snapSplit, timeZone: tz, nowMs, pools: [] }
    );
    assert.equal(svSplit.session.primaryModelDisplay, "Gemini 4 Carbon (XHigh)");
    assert.equal(svSplit.session.mainDecodeTps, 80.0);
    assert.equal(svSplit.session.subagentDecodeTps, 260.0);
    assert.equal(svSplit.session.decodeTps, 80.0);
    assert.equal(svSplit.timing.decodeTps, 80.0);
    assert.equal(svSplit.timing.mainDecodeTps, 80.0);
    assert.equal(svSplit.timing.subagentDecodeTps, 260.0);
    // Live avgTokPerSec matches active main model Carbon (80.0), unpolluted by Neon (140) or subagent Hydrogen (260)
    assert.equal(svSplit.live.avgTokPerSec, 80.0);

    // 5b. When subagent turn is newest in sessionTurns, avgTokPerSec relaxes to all !isSubagent turns ((1400+800)/20 = 110.0), never subagent 260.0
    {
      const db = new DatabaseSync(path.join(convDir, `${subSess}.db`));
      db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(1, encodeGenMetaWithTiming({
        uuid: "sub-hydro-2", model: "gemini-4-hydrogen-tiered-high", displayName: "Gemini 4 Hydrogen (Tiered High)",
        inputTokens: 1000, cacheReadTokens: 5000, outputTokens: 2600, ctxUsed: 6000, ttftSec: 0.8, streamingSec: 10.0,
      }));
      db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(1, 15, encodeStep15Timestamp(1, baseSec + 90));
      db.close();
    }
    refreshTelemetryCache();
    const snapSplit2 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir, dbPath: fx.dbPath, brainDir: fx.brainDir, configDir: fx.configDir, timeZone: tz, nowMs,
    });
    const ovSplit2 = computeAnalytics(
      { view: "overview", range: "all" },
      { snapshot: snapSplit2, timeZone: tz, nowMs, pools: [] }
    );
    assert.equal(ovSplit2.live.avgTokPerSec, 110.0);

    const modalAppSrc = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "modal-app.js"), "utf8");
    assert.ok(modalAppSrc.includes("mainDecodeTps"), "ui/modal-app.js must read mainDecodeTps");
    assert.ok(modalAppSrc.includes("subagentDecodeTps"), "ui/modal-app.js must read subagentDecodeTps");
    assert.ok(modalAppSrc.includes("主 ${Math.round(mainTps)} · 子 ${Math.round(subTps)} tok/s"));

    const sidecarSrc = fs.readFileSync(path.join(PROJECT_ROOT, "plugin", "sidecars", "gemipulse", "main.mjs"), "utf8");
    assert.ok(sidecarSrc.includes("'decode-tps.mjs'"), "sidecar WATCHED_CODE_FILES must include decode-tps.mjs");
  } finally {
    fx.cleanup();
    clearTelemetryCache();
    clearConvDbCache();
  }
});

test("model catalog display-name fallback inference & conv-db empty m[19] recovery", () => {
  // 1. Direct display-name -> canonical model ID mapping
  assert.equal(inferModelIdFromDisplayName("Gemini 4 Hydrogen (Orchestrator)"), "gemini-flash-worker-agy");
  assert.equal(inferModelIdFromDisplayName("Gemini Flash Worker (AGY)"), "gemini-flash-worker-agy");
  assert.equal(inferModelIdFromDisplayName("Gemini 4 Hydrogen (High)"), "gemini-4-hydrogen");
  assert.equal(inferModelIdFromDisplayName("Gemini 4 Hydrogen (XHigh)"), "gemini-4-hydrogen");
  assert.equal(inferModelIdFromDisplayName("Gemini 4 Hydrogen (Medium)"), "gemini-4-hydrogen");
  assert.equal(inferModelIdFromDisplayName("Gemini 4 Hydrogen (Tiered High)"), "gemini-4-hydrogen-tiered-high");
  assert.equal(inferModelIdFromDisplayName("Gemini 4 Neon (XHigh)"), "gemini-4-neon");
  assert.equal(inferModelIdFromDisplayName("Gemini 4 Carbon (High)"), "gemini-4-carbon");
  assert.equal(inferModelIdFromDisplayName("Gemini 4 Argon (Medium)"), "gemini-4-argon");
  assert.equal(inferModelIdFromDisplayName("Gemini 3.8 Flash (High)"), "gemini-3.8-flash");
  assert.equal(inferModelIdFromDisplayName("Orchestrator (Carbon)"), "gemini-pro-orchestrator");
  assert.equal(inferModelIdFromDisplayName("Orchestrator (Neon)"), "gemini-pro-orchestrator-neon");
  assert.equal(inferModelIdFromDisplayName("Orchestrator (Argon)"), "gemini-pro-orchestrator-argon");
  assert.equal(inferModelIdFromDisplayName("Orchestrator (Hydrogen)"), "gemini-pro-orchestrator-hydrogen");
  assert.equal(inferModelIdFromDisplayName("Claude Opus 5.5 (High)"), "claude-opus-5-5-high");
  assert.equal(inferModelIdFromDisplayName("Claude Sonnet 5.5 (Medium)"), "claude-sonnet-5-5-medium");
  assert.equal(inferModelIdFromDisplayName("Claude Opus 4.6 (Thinking)"), "claude-opus-4-6-thinking");
  assert.equal(inferModelIdFromDisplayName("Claude Sonnet 4.6"), "claude-sonnet-4-6");
  assert.equal(inferModelIdFromDisplayName("GPT-OSS 120B"), "gpt-oss-120b");
  assert.equal(inferModelIdFromDisplayName("GPT-OSS 120B (Medium)"), "gpt-oss-120b-medium");
  assert.equal(inferModelIdFromDisplayName(""), null);
  assert.equal(inferModelIdFromDisplayName("   "), null);
  assert.equal(inferModelIdFromDisplayName(null), null);
  assert.equal(inferModelIdFromDisplayName("unknown"), null);
  assert.equal(inferModelIdFromDisplayName("Unknown (Legacy)"), null);
  assert.equal(inferModelIdFromDisplayName("Other Models"), null);
  assert.equal(inferModelIdFromDisplayName("Unrecognized Model Name"), null);

  // 2. End-to-end conv-db + telemetry recovery when m[19] is "" or "unknown" while m[21] is populated
  clearTelemetryCache();
  clearConvDbCache();
  const fx = createTempFixture();
  try {
    const tz = "Asia/Shanghai";
    const nowMs = Date.parse("2026-12-01T06:00:00Z");
    const baseSec = Math.floor(Date.parse("2026-12-01T05:00:00Z") / 1000);
    const convDir = path.join(fx.antigravityDir, "conversations");
    fs.mkdirSync(convDir, { recursive: true });

    // Conv A: row 0 has m[19]="gemini-4-neon", row 1 has m[19]="" with m[21]="Gemini 4 Neon (XHigh)"
    // Both turns must match active model displayName ("Gemini 4 Neon") -> (1000+2000)/20 = 150.0 tok/s
    const convMain = "d1000000-0000-4000-8000-000000000001";
    {
      const db = new DatabaseSync(path.join(convDir, `${convMain}.db`));
      db.exec(`
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      `);
      db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(0, encodeGenMetaWithTiming({
        uuid: "m19-present", model: "gemini-4-neon", displayName: "Gemini 4 Neon (XHigh)",
        inputTokens: 1000, cacheReadTokens: 4000, outputTokens: 1000, ctxUsed: 5000, ttftSec: 1.0, streamingSec: 10.0,
      }));
      db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(0, 15, encodeStep15Timestamp(1, baseSec));
      db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(1, encodeGenMetaWithTiming({
        uuid: "m19-empty-neon", model: "", displayName: "Gemini 4 Neon (XHigh)",
        inputTokens: 1000, cacheReadTokens: 5000, outputTokens: 2000, ctxUsed: 6000, ttftSec: 1.0, streamingSec: 10.0,
      }));
      db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(1, 15, encodeStep15Timestamp(1, baseSec + 60));
      db.close();
    }

    // Conv B: m[19]="unknown" / "" for Claude Opus 5.5 (High) & Gemini 4 Hydrogen (Orchestrator)
    const convMixed = "d2000000-0000-4000-8000-000000000002";
    {
      const db = new DatabaseSync(path.join(convDir, `${convMixed}.db`));
      db.exec(`
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      `);
      db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(0, encodeGenMetaWithTiming({
        uuid: "m19-unknown-claude", model: "unknown", displayName: "Claude Opus 5.5 (High)",
        inputTokens: 1000, cacheReadTokens: 2000, outputTokens: 500, ctxUsed: 3000, ttftSec: 0.8, streamingSec: 10.0,
      }));
      db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(0, 15, encodeStep15Timestamp(1, baseSec - 120));
      db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(1, encodeGenMetaWithTiming({
        uuid: "m19-empty-worker", model: "", displayName: "Gemini 4 Hydrogen (Orchestrator)",
        inputTokens: 500, cacheReadTokens: 1500, outputTokens: 400, ctxUsed: 2000, ttftSec: 0.5, streamingSec: 4.0,
      }));
      db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(1, 15, encodeStep15Timestamp(1, baseSec - 60));
      db.close();
    }

    // Conv C: zero-token gen_metadata row (like real cancelled/placeholder rows) still sets latestModel -> contextWindow
    const convZeroTok = "d3000000-0000-4000-8000-000000000003";
    {
      const db = new DatabaseSync(path.join(convDir, `${convZeroTok}.db`));
      db.exec(`
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      `);
      db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(0, encodeGenMetaWithTiming({
        uuid: "m19-empty-zero-tok", model: "", displayName: "Gemini 4 Hydrogen (High)",
        inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, ctxUsed: 12000, ttftSec: 0, streamingSec: 0,
      }));
      db.close();
    }

    createSummariesDb(fx.dbPath, [
      {
        conversation_id: convMain,
        title: "Neon Empty m19 Session",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date((baseSec + 60) * 1000).toISOString(),
        nesting_depth: 0,
      },
      {
        conversation_id: convMixed,
        title: "Claude & Worker Fallback",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date((baseSec - 60) * 1000).toISOString(),
        nesting_depth: 0,
      },
    ]);

    const zeroMetrics = readConversationDbMetrics(convZeroTok, { antigravityDir: fx.antigravityDir });
    assert.equal(zeroMetrics.limitTokens, 1_000_000, "zero-token row must infer latestModel contextWindow from m[21]");

    const mixedEntry = readConversationDbCalls(path.join(convDir, `${convMixed}.db`));
    assert.equal(mixedEntry?.calls?.[0]?.model, "claude-opus-5-5-high");
    assert.equal(mixedEntry?.calls?.[1]?.model, "gemini-flash-worker-agy");

    const snap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir, dbPath: fx.dbPath, brainDir: fx.brainDir, configDir: fx.configDir, timeZone: tz, nowMs,
    });
    const ov = computeAnalytics({ view: "overview", range: "all" }, { snapshot: snap, timeZone: tz, nowMs, pools: [] });
    const svMain = computeAnalytics({ view: "session", session: convMain }, { snapshot: snap, timeZone: tz, nowMs, pools: [] });

    assert.equal(ov.live.currentModel, "gemini-4-neon");
    assert.equal(ov.live.avgTokPerSec, 150.0, "live avgTokPerSec must include empty-m[19] turn inferred via m[21]");
    assert.equal(svMain.session.mainDecodeTps, 150.0, "session mainDecodeTps must include empty-m[19] turn inferred via m[21]");
    assert.ok(
      !ov.models.some((m) => m.model === "unknown"),
      "recovered m[21] models must not fall into Unknown (Legacy)"
    );
    const claudeTurn = snap.allTurns.find((t) => t.conversationId === convMixed && t.model === "claude-opus-5-5-high");
    assert.ok(claudeTurn, "Claude Opus 5.5 (High) turn should be present");
    assert.equal(claudeTurn.effortTier, "high");
    assert.equal(claudeTurn.priced, true);
  } finally {
    fx.cleanup();
    clearTelemetryCache();
    clearConvDbCache();
  }
});

test("disk parse cache v4 ignores stale v3 cache and unlinks v1/v2/v3 on flush", () => {
  clearTelemetryCache();
  clearConvDbCache();
  const fx = createTempFixture();
  try {
    const tz = "Asia/Shanghai";
    const nowMs = Date.parse("2026-12-01T07:00:00Z");
    const t0 = Math.floor(Date.parse("2026-12-01T06:30:00Z") / 1000);
    const convDir = path.join(fx.antigravityDir, "conversations");
    fs.mkdirSync(convDir, { recursive: true });

    const convId = "e1000000-0000-4000-8000-000000000001";
    const dbPath = path.join(convDir, `${convId}.db`);
    {
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      `);
      // Row 0: fast burst <0.8s (must be filtered by clean decode TPS)
      db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(0, encodeGenMetaWithTiming({
        uuid: "v4-burst", model: "gemini-4-carbon-high", displayName: "Gemini 4 Carbon (High)",
        inputTokens: 1000, cacheReadTokens: 3000, outputTokens: 500, ctxUsed: 4000, ttftSec: 0.6, streamingSec: 0.35,
      }));
      db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(0, 15, encodeStep15Timestamp(1, t0));
      // Row 1: clean turn -> 100.0 tok/s
      db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(1, encodeGenMetaWithTiming({
        uuid: "v4-clean", model: "gemini-4-carbon-high", displayName: "Gemini 4 Carbon (High)",
        inputTokens: 1000, cacheReadTokens: 4000, outputTokens: 1000, ctxUsed: 5000, ttftSec: 1.0, streamingSec: 10.0,
      }));
      db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(1, 15, encodeStep15Timestamp(1, t0 + 30));
      db.close();
    }
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: convId,
        title: "Disk Cache v4 Migration",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date((t0 + 30) * 1000).toISOString(),
        nesting_depth: 0,
      },
    ]);

    const st = fs.statSync(dbPath);
    const rawBirth = Number(st.birthtimeMs);
    const rawCtime = Number(st.ctimeMs);
    const birthMs =
      Number.isFinite(rawBirth) && rawBirth > 0
        ? Math.round(rawBirth)
        : Number.isFinite(rawCtime) && rawCtime > 0
          ? Math.round(rawCtime)
          : Math.round(st.mtimeMs);
    const sig = `${birthMs}:${st.mtimeMs}:${st.size}:0:0`;

    // Plant legacy v1, v2, v3, and poisoned v4 cache (with matching sig & stale decodeTps: 999.9)
    fs.mkdirSync(fx.configDir, { recursive: true });
    const v1Path = path.join(fx.configDir, "telemetry_parse_cache_v1.json.gz");
    const v2Path = path.join(fx.configDir, "telemetry_parse_cache_v2.json.gz");
    const v3Path = path.join(fx.configDir, "telemetry_parse_cache_v3.json.gz");
    const v4Path = path.join(fx.configDir, "telemetry_parse_cache_v4.json.gz");
    const v5Path = path.join(fx.configDir, "telemetry_parse_cache_v5.json.gz");
    const v6Path = path.join(fx.configDir, "telemetry_parse_cache_v6.json.gz");
    fs.writeFileSync(v1Path, zlib.gzipSync(Buffer.from("{}", "utf8")));
    fs.writeFileSync(v2Path, zlib.gzipSync(Buffer.from("{}", "utf8")));
    fs.writeFileSync(v3Path, zlib.gzipSync(Buffer.from("{}", "utf8")));
    fs.writeFileSync(v5Path, zlib.gzipSync(Buffer.from("{}", "utf8")));
    fs.writeFileSync(
      v4Path,
      zlib.gzipSync(
        Buffer.from(
          JSON.stringify({
            version: 4,
            antigravityDir: path.resolve(fx.antigravityDir),
            savedAt: Date.now(),
            convDbs: {
              [dbPath]: {
                sig,
                data: {
                  calls: [],
                  metrics: { usedTokens: 5000, decodeTps: 999.9 },
                  compactedCount: 0,
                  step15Count: 0,
                },
              },
            },
            transcripts: {},
          }),
          "utf8"
        )
      )
    );

    const snap1 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir, dbPath: fx.dbPath, brainDir: fx.brainDir, configDir: fx.configDir, timeZone: tz, nowMs,
    });
    assert.equal(snap1._dbMetricsById.get(convId)?.decodeTps, 100.0, "v4 disk cache must be ignored so stale decodeTps=999.9 is not hydrated");
    assert.equal(snap1.allTurns.length, 2);

    const flushed = flushTelemetryParseCache(fx.configDir, fx.antigravityDir);
    assert.equal(flushed, true);
    assert.equal(fs.existsSync(v6Path), true, "v6 cache file must be written");
    assert.equal(fs.existsSync(v1Path), false, "stale v1 cache file must be unlinked");
    assert.equal(fs.existsSync(v2Path), false, "stale v2 cache file must be unlinked");
    assert.equal(fs.existsSync(v3Path), false, "stale v3 cache file must be unlinked");
    assert.equal(fs.existsSync(v4Path), false, "stale v4 cache file must be unlinked");
    assert.equal(fs.existsSync(v5Path), false, "stale v5 cache file must be unlinked");

    const v6Parsed = JSON.parse(zlib.gunzipSync(fs.readFileSync(v6Path)).toString("utf8"));
    assert.equal(v6Parsed.version, 6);

    // Cold RAM clear & rehydrate from v6
    clearTelemetryCache();
    clearConvDbCache();
    const snap2 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir, dbPath: fx.dbPath, brainDir: fx.brainDir, configDir: fx.configDir, timeZone: tz, nowMs,
    });
    assert.equal(snap2.allTurns.length, 2);
    assert.equal(snap2._dbMetricsById.get(convId)?.decodeTps, 100.0);
  } finally {
    fx.cleanup();
    clearTelemetryCache();
    clearConvDbCache();
  }
});

test("durable telemetry_history.db preserves usage, charts, quota, and drill-down after conversation deletion", () => {
  clearTelemetryCache();
  clearConvDbCache();
  clearHistoryStoreMemoryCache();
  const fx = createTempFixture();
  try {
    const tz = "Asia/Shanghai";
    const nowMs = Date.parse("2026-12-03T06:00:00Z");
    const t0 = Math.floor(Date.parse("2026-12-02T03:00:00Z") / 1000);
    const t1 = Math.floor(Date.parse("2026-12-03T03:00:00Z") / 1000);
    const convDir = path.join(fx.antigravityDir, "conversations");
    fs.mkdirSync(convDir, { recursive: true });

    const rootConv = "f1000000-0000-4000-8000-000000000001";
    const subConv = "f2000000-0000-4000-8000-000000000002";

    const writeConvDb = (cid, calls) => {
      const db = new DatabaseSync(path.join(convDir, `${cid}.db`));
      db.exec(`
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      `);
      const insGm = db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)");
      const insStep = db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)");
      calls.forEach((c, idx) => {
        insGm.run(idx, encodeGenMetaWithTiming(c));
        insStep.run(idx, 15, encodeStep15Timestamp(1, c.tsSec));
      });
      db.close();
    };

    writeConvDb(rootConv, [
      {
        uuid: "hist-root-1",
        model: "gemini-4-neon-xhigh",
        displayName: "Gemini 4 Neon (XHigh)",
        inputTokens: 2000,
        cacheReadTokens: 18000,
        outputTokens: 600,
        ctxUsed: 20000,
        ttftSec: 1.2,
        streamingSec: 6.0,
        tsSec: t0,
      },
      {
        uuid: "hist-root-2",
        model: "gemini-4-neon-xhigh",
        displayName: "Gemini 4 Neon (XHigh)",
        inputTokens: 1500,
        cacheReadTokens: 21000,
        outputTokens: 800,
        ctxUsed: 22500,
        ttftSec: 1.1,
        streamingSec: 8.0,
        tsSec: t1,
      },
    ]);
    writeConvDb(subConv, [
      {
        uuid: "hist-sub-1",
        model: "gemini-4-hydrogen-medium",
        displayName: "Gemini 4 Hydrogen (Medium)",
        inputTokens: 1200,
        cacheReadTokens: 8800,
        outputTokens: 400,
        ctxUsed: 10000,
        ttftSec: 0.8,
        streamingSec: 4.0,
        tsSec: t1 + 30,
      },
    ]);

    writeTranscript(fx.brainDir, rootConv, [
      { step_index: 0, type: "USER_INPUT", created_at: new Date(t0 * 1000).toISOString(), content: "Build durable history" },
      { step_index: 1, type: "PLANNER_RESPONSE", created_at: new Date(t0 * 1000).toISOString(), model: "gemini-4-neon-xhigh", input_tokens: 2000, cache_read_tokens: 18000, output_tokens: 600, content: "Done 1" },
      { step_index: 2, type: "PLANNER_RESPONSE", created_at: new Date(t1 * 1000).toISOString(), model: "gemini-4-neon-xhigh", input_tokens: 1500, cache_read_tokens: 21000, output_tokens: 800, content: "Done 2" },
    ]);
    writeTranscript(fx.brainDir, subConv, [
      { step_index: 0, type: "SYSTEM_MESSAGE", created_at: new Date((t1 + 25) * 1000).toISOString(), content: "Subagent task" },
      { step_index: 1, type: "PLANNER_RESPONSE", created_at: new Date((t1 + 30) * 1000).toISOString(), model: "gemini-4-hydrogen-medium", input_tokens: 1200, cache_read_tokens: 8800, output_tokens: 400, content: "Sub done" },
    ]);

    createSummariesDb(fx.dbPath, [
      {
        conversation_id: rootConv,
        title: "Durable History Root",
        workspace_uris: JSON.stringify(["file:///Users/test/repo-alpha"]),
        step_count: 10,
        last_modified_time: new Date((t1 + 10) * 1000).toISOString(),
        status: "CASCADE_RUN_STATUS_IDLE",
        nesting_depth: 0,
      },
      {
        conversation_id: subConv,
        title: "Durable History Subagent",
        workspace_uris: JSON.stringify(["file:///Users/test/repo-alpha"]),
        step_count: 4,
        last_modified_time: new Date((t1 + 35) * 1000).toISOString(),
        status: "CASCADE_RUN_STATUS_IDLE",
        parent_conversation_id: rootConv,
        nesting_depth: 1,
        agent_name: "research",
      },
    ]);
    {
      const db = new DatabaseSync(fx.dbPath);
      db.exec('ALTER TABLE conversation_summaries ADD COLUMN workspace_uris TEXT NOT NULL DEFAULT ""');
      db.prepare("UPDATE conversation_summaries SET workspace_uris = ?").run(
        JSON.stringify(["file:///Users/test/repo-alpha"])
      );
      db.close();
    }

    const baseSnap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      timeZone: tz,
      nowMs,
      persistHistory: true,
    });
    assert.equal(fs.existsSync(path.join(fx.configDir, TELEMETRY_HISTORY_FILENAME)), true);
    const baseAn = computeAnalytics({ view: "overview", range: "all" }, { snapshot: baseSnap, timeZone: tz, nowMs });
    const basePools = computeQuotaPools(baseSnap.allTurns, { configDir: fx.configDir, nowMs });

    // Delete both conversations completely from disk (DB, brain dir, and summaries DB rows)
    fs.rmSync(path.join(convDir, `${rootConv}.db`), { force: true });
    fs.rmSync(path.join(convDir, `${subConv}.db`), { force: true });
    fs.rmSync(path.join(fx.brainDir, rootConv), { recursive: true, force: true });
    fs.rmSync(path.join(fx.brainDir, subConv), { recursive: true, force: true });
    fs.rmSync(fx.dbPath, { force: true });
    createSummariesDb(fx.dbPath, []);

    refreshTelemetryCache();
    clearTelemetryCache();
    clearConvDbCache();

    const afterSnap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      timeZone: tz,
      nowMs,
      persistHistory: true,
    });
    const afterAn = computeAnalytics({ view: "overview", range: "all" }, { snapshot: afterSnap, timeZone: tz, nowMs });
    const afterPools = computeQuotaPools(afterSnap.allTurns, { configDir: fx.configDir, nowMs });

    assert.equal(afterAn.kpi.totalTokens, baseAn.kpi.totalTokens);
    assert.equal(afterAn.kpi.totalTurns, baseAn.kpi.totalTurns);
    assert.equal(afterAn.kpi.estimatedCostUsd, baseAn.kpi.estimatedCostUsd);
    assert.equal(afterAn.kpi.cacheSavedUsd, baseAn.kpi.cacheSavedUsd);
    assert.equal(afterAn.kpi.sessionCount, baseAn.kpi.sessionCount);
    assert.deepEqual(afterAn.usageChart, baseAn.usageChart);
    assert.equal(afterAn.stepDetails.length, baseAn.stepDetails.length);
    assert.equal(afterPools[0].weekly.usedTokens, basePools[0].weekly.usedTokens);
    assert.equal(afterPools[0].fiveHour.usedTokens, basePools[0].fiveHour.usedTokens);

    assert.equal(afterAn.insights.sessionCards.length, 1);
    assert.equal(afterAn.insights.sessionCards[0].archived, true);
    assert.equal(afterAn.insights.sessionCards[0].title, "Durable History Root");
    assert.equal(afterAn.insights.sessionCards[0].workspace, "repo-alpha");

    const sessView = computeAnalytics(
      { view: "session", session: rootConv },
      { snapshot: afterSnap, timeZone: tz, nowMs }
    );
    assert.equal(sessView.session.archived, true);
    assert.equal(sessView.kpi.totalTurns, 3);
    assert.equal(sessView.session.contextUsed, 22500);

    const doc = buildDoctorInfo(afterSnap, afterPools, { nowMs, timeZone: tz, antigravityDir: fx.antigravityDir });
    assert.equal(doc.archivedConversations, 2);
    assert.equal(doc.liveConversations, 0);
    assert.equal(doc.historyArchive.archivedCount, 2);
  } finally {
    fx.cleanup();
    clearTelemetryCache();
    clearConvDbCache();
    clearHistoryStoreMemoryCache();
  }
});

test("archived deleted conversations never trigger live status, activeTree, HITL, or subagent states", () => {
  clearTelemetryCache();
  clearConvDbCache();
  clearHistoryStoreMemoryCache();
  const fx = createTempFixture();
  try {
    const tz = "Asia/Shanghai";
    const nowMs = Date.parse("2026-12-03T06:00:00Z");
    const rootLiveRunning = "f3000000-0000-4000-8000-000000000003";
    const subLiveRunning = "f4000000-0000-4000-8000-000000000004";

    writeTranscript(fx.brainDir, rootLiveRunning, [
      { step_index: 0, type: "USER_INPUT", created_at: new Date(nowMs - 20_000).toISOString(), content: "Ask me something" },
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 5_000).toISOString(),
        model: "gemini-4-neon-xhigh",
        input_tokens: 1500,
        cache_read_tokens: 4500,
        output_tokens: 120,
        tool_calls: [{ name: "ask_question", args: { questions: [{ question: "Proceed?" }] } }],
      },
    ]);
    writeTranscript(fx.brainDir, subLiveRunning, [
      { step_index: 0, type: "SYSTEM_MESSAGE", created_at: new Date(nowMs - 15_000).toISOString(), content: "Subagent active" },
      { step_index: 1, type: "PLANNER_RESPONSE", created_at: new Date(nowMs - 4_000).toISOString(), model: "gemini-4-hydrogen-medium", input_tokens: 500, output_tokens: 80 },
    ]);
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: rootLiveRunning,
        title: "Running HITL Session",
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 5_000).toISOString(),
        nesting_depth: 0,
      },
      {
        conversation_id: subLiveRunning,
        title: "Running Subagent",
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 4_000).toISOString(),
        parent_conversation_id: rootLiveRunning,
        nesting_depth: 1,
      },
    ]);

    const snap1 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      timeZone: tz,
      nowMs,
      persistHistory: true,
    });
    const petBefore = computePetState(snap1, [], { configDir: fx.configDir, nowMs, timeZone: tz, noNetwork: true });
    assert.equal(petBefore.live.isActive, true);
    assert.equal(petBefore.pet.hitl.active, true);
    assert.equal(petBefore.pet.activeSubagents, 1);

    // Delete both running conversations from disk
    fs.rmSync(path.join(fx.brainDir, rootLiveRunning), { recursive: true, force: true });
    fs.rmSync(path.join(fx.brainDir, subLiveRunning), { recursive: true, force: true });
    fs.rmSync(fx.dbPath, { force: true });
    createSummariesDb(fx.dbPath, []);
    refreshTelemetryCache();
    clearTelemetryCache();

    const snap2 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      timeZone: tz,
      nowMs,
      persistHistory: true,
    });
    const petAfter = computePetState(snap2, [], { configDir: fx.configDir, nowMs, timeZone: tz, noNetwork: true });
    const anAfter = computeAnalytics({ view: "overview", range: "all" }, { snapshot: snap2, timeZone: tz, nowMs });
    assert.equal(petAfter.live.isActive, false);
    assert.equal(anAfter.live.isActive, false);
    assert.equal(anAfter.live.activeTree.length, 0);
    assert.equal(petAfter.pet.hitl.active, false);
    assert.equal(petAfter.pet.activeSubagents, 0);
    assert.equal(petAfter.parallelRoots.length, 0);
    assert.notEqual(petAfter.pet.mood, "waiting_user");
    assert.equal(petAfter.today.totalTokens, petBefore.today.totalTokens);
  } finally {
    fx.cleanup();
    clearTelemetryCache();
    clearConvDbCache();
    clearHistoryStoreMemoryCache();
  }
});

test("telemetry_history.db monotonic anti-downgrade protects partial deletion and Fork blobHash dedup", () => {
  clearTelemetryCache();
  clearConvDbCache();
  clearHistoryStoreMemoryCache();
  const fx = createTempFixture();
  try {
    const tz = "Asia/Shanghai";
    const nowMs = Date.parse("2026-12-03T06:00:00Z");
    const t0 = Math.floor(Date.parse("2026-12-03T02:00:00Z") / 1000);
    const convDir = path.join(fx.antigravityDir, "conversations");
    fs.mkdirSync(convDir, { recursive: true });

    const origConv = "f5000000-0000-4000-8000-000000000005";
    const forkConv = "f6000000-0000-4000-8000-000000000006";

    const sharedBlob = encodeGenMetaWithTiming({
      uuid: "shared-prefix-uuid",
      model: "gemini-4-neon-xhigh",
      displayName: "Gemini 4 Neon (XHigh)",
      inputTokens: 1000,
      cacheReadTokens: 9000,
      outputTokens: 300,
      ctxUsed: 10000,
      ttftSec: 1.0,
      streamingSec: 3.0,
    });
    const origUniqueBlob = encodeGenMetaWithTiming({
      uuid: "orig-unique-uuid",
      model: "gemini-4-neon-xhigh",
      displayName: "Gemini 4 Neon (XHigh)",
      inputTokens: 1100,
      cacheReadTokens: 9900,
      outputTokens: 400,
      ctxUsed: 11000,
      ttftSec: 1.0,
      streamingSec: 4.0,
    });
    const forkUniqueBlob = encodeGenMetaWithTiming({
      uuid: "fork-unique-uuid",
      model: "gemini-4-neon-xhigh",
      displayName: "Gemini 4 Neon (XHigh)",
      inputTokens: 1200,
      cacheReadTokens: 10800,
      outputTokens: 500,
      ctxUsed: 12000,
      ttftSec: 1.0,
      streamingSec: 5.0,
    });

    {
      const db1 = new DatabaseSync(path.join(convDir, `${origConv}.db`));
      db1.exec("CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);");
      db1.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(0, sharedBlob);
      db1.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(0, 15, encodeStep15Timestamp(1, t0));
      db1.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(1, origUniqueBlob);
      db1.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(1, 15, encodeStep15Timestamp(1, t0 + 10));
      db1.close();
    }
    {
      const db2 = new DatabaseSync(path.join(convDir, `${forkConv}.db`));
      db2.exec("CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);");
      db2.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(0, sharedBlob);
      db2.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(0, 15, encodeStep15Timestamp(1, t0));
      db2.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(1, forkUniqueBlob);
      db2.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(1, 15, encodeStep15Timestamp(1, t0 + 20));
      db2.close();
    }

    writeTranscript(fx.brainDir, origConv, [
      { step_index: 0, type: "PLANNER_RESPONSE", created_at: new Date((t0 + 10) * 1000).toISOString(), model: "gemini-4-neon-xhigh", input_tokens: 1100, output_tokens: 400 },
    ]);
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: origConv,
        title: "Original Root Title",
        workspace_uris: JSON.stringify(["file:///Users/test/monorepo"]),
        step_count: 2,
        last_modified_time: new Date((t0 + 10) * 1000).toISOString(),
        nesting_depth: 0,
      },
      {
        conversation_id: forkConv,
        title: "Forked Branch",
        workspace_uris: JSON.stringify(["file:///Users/test/monorepo"]),
        step_count: 2,
        last_modified_time: new Date((t0 + 20) * 1000).toISOString(),
        nesting_depth: 0,
      },
    ]);
    {
      const db = new DatabaseSync(fx.dbPath);
      db.exec('ALTER TABLE conversation_summaries ADD COLUMN workspace_uris TEXT NOT NULL DEFAULT ""');
      db.prepare("UPDATE conversation_summaries SET workspace_uris = ?").run(
        JSON.stringify(["file:///Users/test/monorepo"])
      );
      db.close();
    }

    const baseSnap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      timeZone: tz,
      nowMs,
      persistHistory: true,
    });
    // 2 turns in orig + 1 unique turn in fork = 3 turns (shared prefix deduplicated once)
    assert.equal(baseSnap.allTurns.length, 3);

    // Mid-deletion simulation: delete origConv.db & summaries row while partial transcript.jsonl still remains
    fs.rmSync(path.join(convDir, `${origConv}.db`), { force: true });
    fs.rmSync(fx.dbPath, { force: true });
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: forkConv,
        title: "Forked Branch",
        workspace_uris: JSON.stringify(["file:///Users/test/monorepo"]),
        step_count: 2,
        last_modified_time: new Date((t0 + 20) * 1000).toISOString(),
        nesting_depth: 0,
      },
    ]);
    {
      const db = new DatabaseSync(fx.dbPath);
      db.exec('ALTER TABLE conversation_summaries ADD COLUMN workspace_uris TEXT NOT NULL DEFAULT ""');
      db.prepare("UPDATE conversation_summaries SET workspace_uris = ?").run(
        JSON.stringify(["file:///Users/test/monorepo"])
      );
      db.close();
    }
    refreshTelemetryCache();
    clearTelemetryCache();
    clearConvDbCache();

    const partialSnap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      timeZone: tz,
      nowMs,
      persistHistory: true,
    });
    // Monotonic restore keeps origConv's 2 SQLite calls + title/workspace and preserves blobHash dedup!
    assert.equal(partialSnap.allTurns.length, 3);
    assert.equal(partialSnap.conversations.get(origConv)?.turns.length, 2);
    assert.equal(partialSnap.conversations.get(origConv)?.rootTitle, "Original Root Title");
    assert.equal(partialSnap.conversations.get(origConv)?.workspace, "monorepo");
    assert.equal(partialSnap.conversations.get(forkConv)?.turns.length, 1);
  } finally {
    fx.cleanup();
    clearTelemetryCache();
    clearConvDbCache();
    clearHistoryStoreMemoryCache();
  }
});

test("seedHistoryFromParseCache salvages deleted conversations from telemetry_parse_cache_v4.json.gz", () => {
  clearTelemetryCache();
  clearConvDbCache();
  clearHistoryStoreMemoryCache();
  const fx = createTempFixture();
  try {
    const tz = "Asia/Shanghai";
    const nowMs = Date.parse("2026-12-03T06:00:00Z");
    const deletedRootId = "f7000000-0000-4000-8000-000000000007";
    const deletedSubId = "f8000000-0000-4000-8000-000000000008";
    const deletedDbId = "f9000000-0000-4000-8000-000000000009";
    const rootTrPath = path.join(fx.brainDir, deletedRootId, ".system_generated", "logs", "transcript.jsonl");
    const subTrPath = path.join(fx.brainDir, deletedSubId, ".system_generated", "logs", "transcript.jsonl");
    const deletedDbPath = path.join(fx.antigravityDir, "conversations", `${deletedDbId}.db`);

    const cachePayload = {
      version: 4,
      antigravityDir: path.resolve(fx.antigravityDir),
      savedAt: nowMs - 60_000,
      convDbs: {
        [deletedDbPath]: {
          sig: "1:2:3:0:0",
          data: {
            conversationId: deletedDbId,
            dbPath: deletedDbPath,
            birthtimeMs: nowMs - 200_000,
            mtimeMs: nowMs - 150_000,
            compactedCount: 0,
            step15Count: 1,
            metrics: { usedTokens: 5000, limitTokens: 512000, contextPct: 1.0, decodeTps: 90 },
            calls: [
              {
                idx: 0,
                blobHash: "salvaged-db-blob-hash",
                model: "gemini-4-neon-xhigh",
                modelDisplayName: "Gemini 4 Neon (XHigh)",
                inputTokens: 1000,
                cacheReadTokens: 4000,
                outputTokens: 200,
                thinkingTokens: 50,
                textOutputTokens: 150,
                hasThinkingSplit: true,
                totalTokens: 5200,
                contextUsed: 5000,
                contextLimit: 512000,
                ttftSec: 1.0,
                streamingSec: 2.0,
                createdAtMs: nowMs - 150_000,
                timestampSource: "step15_exact",
                toolRuns: 0,
                toolIntervalsMs: [],
              },
            ],
          },
        },
      },
      transcripts: {
        [rootTrPath]: {
          mtimeMs: nowMs - 120_000,
          size: 500,
          timeZone: tz,
          data: {
            mtimeMs: nowMs - 120_000,
            firstStepIsSystemMessage: false,
            firstUserPrompt: "Salvaged Root Prompt",
            lastUserPrompt: "Salvaged Root Prompt",
            senderHint: "",
            lastStepMs: nowMs - 120_000,
            lastStepEndMs: nowMs - 120_000,
            lastUserInputMs: nowMs - 130_000,
            lastAskQuestionMs: 0,
            lastRequestFeedbackMs: 0,
            lastStep: null,
            lastTokPerSec: 85,
            latestSwarmGemini5hQuota: null,
            turns: [
              {
                stepIndex: 1,
                createdAtMs: nowMs - 120_000,
                localDate: "2026-12-03",
                timeStr: "12-03 13:58:00",
                _tz: tz,
                model: "gemini-4-neon-xhigh",
                inputTokens: 2000,
                cacheReadTokens: 18000,
                outputTokens: 500,
                totalTokens: 20500,
                cacheRate: 0.9,
                tools: [],
                skills: [],
                commands: [],
                turnDurationSec: 5,
                hasContent: true,
                status: "DONE",
              },
            ],
          },
        },
        [subTrPath]: {
          mtimeMs: nowMs - 100_000,
          size: 400,
          timeZone: tz,
          data: {
            mtimeMs: nowMs - 100_000,
            firstStepIsSystemMessage: true,
            firstUserPrompt: "",
            lastUserPrompt: "",
            senderHint: deletedRootId,
            lastStepMs: nowMs - 100_000,
            lastStepEndMs: nowMs - 100_000,
            lastUserInputMs: 0,
            lastAskQuestionMs: 0,
            lastRequestFeedbackMs: 0,
            lastStep: null,
            lastTokPerSec: 120,
            latestSwarmGemini5hQuota: null,
            turns: [
              {
                stepIndex: 1,
                createdAtMs: nowMs - 100_000,
                localDate: "2026-12-03",
                timeStr: "12-03 13:58:20",
                _tz: tz,
                model: "gemini-4-hydrogen-medium",
                inputTokens: 1000,
                cacheReadTokens: 9000,
                outputTokens: 300,
                totalTokens: 10300,
                cacheRate: 0.9,
                tools: [],
                skills: [],
                commands: [],
                turnDurationSec: 2,
                hasContent: true,
                status: "DONE",
              },
            ],
          },
        },
      },
    };
    fs.mkdirSync(fx.configDir, { recursive: true });
    fs.writeFileSync(
      path.join(fx.configDir, "telemetry_parse_cache_v4.json.gz"),
      zlib.gzipSync(Buffer.from(JSON.stringify(cachePayload), "utf8"))
    );

    const snap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      timeZone: tz,
      nowMs,
      persistHistory: true,
    });
    assert.equal(snap.archivedConversationsCount, 3);
    assert.equal(snap.allTurns.length, 3);
    const totalTok = snap.allTurns.reduce((a, t) => a + t.totalTokens, 0);
    assert.equal(totalTok, 36000);
    assert.equal(snap.conversations.get(deletedSubId)?.rootConversationId, deletedRootId);
    assert.equal(snap.conversations.get(deletedSubId)?.rootTitle, "Salvaged Root Prompt");
    assert.equal(snap.conversations.get(deletedDbId)?.turns.length, 1);

    // Flush parse cache (which now has 0 live entries) & cold reset; archived data still survives!
    flushTelemetryParseCache(fx.configDir, fx.antigravityDir);
    clearTelemetryCache();
    clearConvDbCache();

    const snapAfter = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      timeZone: tz,
      nowMs,
      persistHistory: true,
    });
    assert.equal(snapAfter.allTurns.length, 3);
    assert.equal(snapAfter.archivedConversationsCount, 3);
  } finally {
    fx.cleanup();
    clearTelemetryCache();
    clearConvDbCache();
    clearHistoryStoreMemoryCache();
  }
});

test("Liquid Glass micro-polish: CSS sliding lens, reduced-motion, pet specular rims & macOS 26 NSGlassEffectView guards", () => {
  const stylesCss = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "styles.css"), "utf8");
  const petCss = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet.css"), "utf8");
  const modalJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "modal-app.js"), "utf8");
  const swiftSrc = fs.readFileSync(path.join(PROJECT_ROOT, "macos", "GemiPulseOverlay.swift"), "utf8");

  assert.ok(stylesCss.includes(".lg-lens"), "styles.css must define .lg-lens sliding glass indicator");
  assert.ok(stylesCss.includes("prefers-reduced-motion"), "styles.css must respect prefers-reduced-motion");
  assert.ok(stylesCss.includes('html[data-native-modal="1"] .modal-shell'), "native macOS glass translucency hook present");
  assert.ok(petCss.includes("saturate(185%)"), "pet.css pill/popover must include Apple Liquid Glass saturation");
  assert.ok(modalJs.includes("initLiquidGlassSegments"), "modal-app.js must wire initLiquidGlassSegments");
  assert.ok(modalJs.includes("r.target !== lens"), "MutationObserver must ignore .lg-lens self-mutations to avoid microtask deadlock");
  assert.ok(modalJs.includes("takeRecords()"), "syncContainer must drain observer records after mutating .lg-lens");
  assert.ok(!modalJs.includes("webgl2"), "GemiPulse must remain zero-WebGL2 lightweight");
  assert.ok(swiftSrc.includes("NSGlassEffectView"), "GemiPulseOverlay.swift must use macOS 26 NSGlassEffectView");
  assert.ok(swiftSrc.includes("NSVisualEffectView"), "GemiPulseOverlay.swift must retain macOS <26 NSVisualEffectView fallback");
  assert.ok(!swiftSrc.includes("glassView.contentView = modalWebView"), "NSGlassEffectView must stay background sibling (never wrap modalWebView under _NSCoreHostingView)");
});

test("Chart hover without click & audit regression guards (unified pointer+mouse hover, macOS modal hover routing, Pet Studio active preservation, URL routing)", () => {
  const chartsJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "insights-charts.js"), "utf8");
  const petRigJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet-rig.js"), "utf8");
  const petStudioJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet-studio.js"), "utf8");
  const modalJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "modal-app.js"), "utf8");
  const stylesCss = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "styles.css"), "utf8");
  const petCss = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet.css"), "utf8");
  const swiftSrc = fs.readFileSync(path.join(PROJECT_ROOT, "macos", "GemiPulseOverlay.swift"), "utf8");

  assert.ok(chartsJs.includes("function bindUnifiedHover("), "insights-charts.js must define bindUnifiedHover");
  assert.ok(chartsJs.includes("addEventListener('mousemove'"), "insights-charts.js must bind mousemove fallback for click-free hover");
  assert.ok(chartsJs.includes("addEventListener('mouseover'"), "bindInstantTooltips must bind mouseover fallback");
  const showTipIdx = chartsJs.indexOf("function showGlobalTooltip(");
  const showTipSlice = chartsJs.slice(showTipIdx, showTipIdx + 1200);
  assert.ok(showTipSlice.includes("syncViewportDims()"), "showGlobalTooltip must refresh viewport dims to avoid stale clamping");

  assert.ok(petRigJs.includes("addEventListener('mousemove'"), "pet-rig.js must bind mousemove fallback");
  assert.ok(petRigJs.includes("addEventListener('mouseover'"), "pet-rig.js must bind mouseover fallback");

  assert.ok(swiftSrc.includes("modalWindow.makeFirstResponder(modalWebView)"), "GemiPulseOverlay.swift must assign firstResponder to modalWebView on open/load");
  assert.ok(swiftSrc.includes("updateModalHoverFromGlobalCursor"), "GemiPulseOverlay.swift must forward desktop mouse hover to modalWindow");
  const mouseMovedIdx = swiftSrc.indexOf("override func mouseMoved(with event: NSEvent)");
  const mouseMovedBody = swiftSrc.slice(mouseMovedIdx, mouseMovedIdx + 240);
  assert.ok(!mouseMovedBody.includes("guard needsInactiveSyntheticHover"), "AlwaysHoverWKWebView.mouseMoved must not skip synthetic hover fallback when native hover drops");

  assert.ok(!petStudioJs.includes("querySelectorAll('.theme-switch-btn')"), "pet-studio.js must scope theme button queries to [data-theme-mode] so roam/focus active states are not wiped");
  assert.ok(petStudioJs.includes("querySelectorAll('.theme-switch-btn[data-theme-mode]')"), "pet-studio.js must use scoped [data-theme-mode] selector");
  assert.ok(petStudioJs.includes("__agyInitLiquidGlassSegments"), "pet-studio.js must sync Liquid Glass lenses for dynamically rendered controls");

  assert.ok(modalJs.includes("initialViewParam === 'analytics'"), "modal-app.js must honor ?view=analytics on cold load");
  assert.ok(modalJs.includes("pruneDisconnectedLiquidGlassSegments"), "modal-app.js must prune disconnected Liquid Glass segment observers");
  assert.ok(stylesCss.includes('html[data-native-modal="1"] body.modal-body'), "native modal body must be transparent for NSGlassEffectView");
  assert.ok(chartsJs.includes("addEventListener('mouseenter'"), "bindUnifiedHover must trigger hover on mouseenter fallback");
  assert.ok(petCss.includes("saturate(185%)"), "pet.css glass styling intact");
});

test("In-place gen_metadata UPDATE + Fork subagent blobHash dedup parity between warm Sidecar and cold MCP", () => {
  clearTelemetryCache();
  clearConvDbCache();
  clearHistoryStoreMemoryCache();
  const fx = createTempFixture();
  try {
    const tz = "Asia/Shanghai";
    const nowMs = Date.parse("2026-12-09T12:00:00Z");
    const ts0 = Math.floor(Date.parse("2026-12-09T03:00:00Z") / 1000);
    const ts1 = Math.floor(Date.parse("2026-12-09T03:05:00Z") / 1000);
    const ts2 = Math.floor(Date.parse("2026-12-09T03:10:00Z") / 1000);

    const convDir = path.join(fx.antigravityDir, "conversations");
    fs.mkdirSync(convDir, { recursive: true });
    const parentId = "aaaaaaaa-1111-4111-8111-111111111111";
    const childId = "bbbbbbbb-2222-4222-8222-222222222222";
    const parentDbPath = path.join(convDir, `${parentId}.db`);
    const childDbPath = path.join(convDir, `${childId}.db`);

    const parentRow0Initial = encodeGenMeta({
      uuid: "parent-row-0-v1",
      model: "gemini-4-neon",
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadTokens: 8000,
    });
    const parentRow0Updated = encodeGenMeta({
      uuid: "parent-row-0-v2-reserialized",
      model: "gemini-4-neon",
      inputTokens: 1200,
      outputTokens: 350,
      cacheReadTokens: 8000,
    });
    const parentRow1 = encodeGenMeta({
      uuid: "parent-row-1",
      model: "gemini-4-neon",
      inputTokens: 1500,
      outputTokens: 400,
      cacheReadTokens: 9000,
    });
    const childRow2 = encodeGenMeta({
      uuid: "child-row-2-unique",
      model: "gemini-4-neon",
      inputTokens: 500,
      outputTokens: 150,
      cacheReadTokens: 10000,
    });

    // 1. Create parent DB with initial row 0 and warm convDbCache (simulating Sidecar 1.5s poll)
    const pDb = new DatabaseSync(parentDbPath);
    pDb.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
    `);
    pDb.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(0, parentRow0Initial);
    pDb.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(0, 15, encodeStep15Timestamp(1, ts0));
    pDb.close();

    const warmSnap0 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      timeZone: tz,
      nowMs,
      useDiskCache: false,
      useHistoryArchive: false,
    });
    assert.equal(warmSnap0.allTurns.length, 1);
    assert.equal(warmSnap0.allTurns[0].totalTokens, 9200);

    // 2. In-place UPDATE on existing row 0 (mutates bytes + tokens) + append row 1
    const pDb2 = new DatabaseSync(parentDbPath);
    pDb2.prepare("UPDATE gen_metadata SET data = ? WHERE idx = 0").run(parentRow0Updated);
    pDb2.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(1, parentRow1);
    pDb2.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(1, 15, encodeStep15Timestamp(1, ts1));
    pDb2.close();
    // Ensure mtime advances so file sig changes deterministically
    const futureSec = (Date.now() + 2000) / 1000;
    fs.utimesSync(parentDbPath, futureSec, futureSec);

    // 3. Fork child DB cloning parent's updated rows 0..1 + adding 1 unique child row
    const cDb = new DatabaseSync(childDbPath);
    cDb.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
    `);
    cDb.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(0, parentRow0Updated);
    cDb.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(1, parentRow1);
    cDb.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(2, childRow2);
    cDb.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(0, 15, encodeStep15Timestamp(1, ts0));
    cDb.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(1, 15, encodeStep15Timestamp(1, ts1));
    cDb.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(2, 15, encodeStep15Timestamp(1, ts2));
    cDb.close();
    const childFutureSec = (Date.now() + 4000) / 1000;
    fs.utimesSync(childDbPath, childFutureSec, childFutureSec);

    // Warm process (Sidecar) reads without clearing cache
    const warmSnap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      timeZone: tz,
      nowMs,
      useDiskCache: false,
      useHistoryArchive: false,
    });
    const warmAnalytics = computeAnalytics({ view: "overview", range: "today" }, { snapshot: warmSnap, pools: [], timeZone: tz, nowMs });

    // Cold process (MCP) reads from scratch
    clearTelemetryCache();
    clearConvDbCache();
    const coldSnap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      timeZone: tz,
      nowMs,
      useDiskCache: false,
      useHistoryArchive: false,
    });
    const coldAnalytics = computeAnalytics({ view: "overview", range: "today" }, { snapshot: coldSnap, pools: [], timeZone: tz, nowMs });

    // Both must see exactly 3 deduplicated turns (2 parent + 1 unique child) and identical tokens (9550 + 10900 + 10650 = 31100)
    assert.equal(warmAnalytics.kpi.totalTurns, 3, "warm Sidecar must deduplicate cloned rows after in-place parent UPDATE");
    assert.equal(coldAnalytics.kpi.totalTurns, 3, "cold MCP must see 3 deduplicated turns");
    assert.equal(warmAnalytics.kpi.totalTokens, 31100, "warm Sidecar must pick up updated parent row tokens");
    assert.equal(coldAnalytics.kpi.totalTokens, warmAnalytics.kpi.totalTokens, "warm Sidecar and cold MCP totalTokens must match 100%");
    assert.equal(warmSnap.conversations.get(childId).turns.length, 1, "child must only keep its 1 unique turn");
    assert.equal(coldSnap.conversations.get(childId).turns.length, 1, "cold child must only keep its 1 unique turn");
  } finally {
    fx.cleanup();
    clearTelemetryCache();
    clearConvDbCache();
    clearHistoryStoreMemoryCache();
  }
});

test("telemetry_history.db auto-heals poisoned live conversation records via content-aware sourceSig", () => {
  clearTelemetryCache();
  clearConvDbCache();
  clearHistoryStoreMemoryCache();
  const fx = createTempFixture();
  try {
    const tz = "Asia/Shanghai";
    const nowMs = Date.parse("2026-12-09T12:00:00Z");
    const ts0 = Math.floor(Date.parse("2026-12-09T04:00:00Z") / 1000);
    const convDir = path.join(fx.antigravityDir, "conversations");
    fs.mkdirSync(convDir, { recursive: true });
    const convId = "cccccccc-3333-4333-8333-333333333333";
    const dbPath = path.join(convDir, `${convId}.db`);

    const db = new DatabaseSync(dbPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
    `);
    db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(
      0,
      encodeGenMeta({ uuid: "clean-live-row", model: "gemini-4-neon", inputTokens: 2000, outputTokens: 500, cacheReadTokens: 10000 })
    );
    db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(0, 15, encodeStep15Timestamp(1, ts0));
    db.close();

    const freshEntry = readConversationDbCalls(dbPath);
    assert.equal(freshEntry.calls.length, 1);

    // Seed telemetry_history.db with a poisoned same-length / same-mtime record (stale blobHash & stale tokens)
    const poisonedDbEntry = {
      ...freshEntry,
      calls: [{ ...freshEntry.calls[0], blobHash: "stale-poisoned-blob-hash", totalTokens: 1234, inputTokens: 1000 }],
    };
    const oldSig = `${poisonedDbEntry.calls.length}:${poisonedDbEntry.mtimeMs}|0:0|0:0::::`;
    upsertTelemetryHistoryBatch(fx.configDir, fx.antigravityDir, [
      { conversationId: convId, dbEntry: poisonedDbEntry, sourceSig: oldSig },
    ]);

    const newSig = computeConversationSourceSig(freshEntry, null, null, "");
    assert.ok(newSig.startsWith("v2|"), "new sourceSig must use v2 content-aware prefix");
    assert.notEqual(newSig, computeConversationSourceSig(poisonedDbEntry, null, null, ""), "content-aware sourceSig must differ when blobHash/tokens differ");

    // Load snapshot with persistHistory: true -> should auto-heal the poisoned row in telemetry_history.db
    clearTelemetryCache();
    clearConvDbCache();
    clearHistoryStoreMemoryCache();
    loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      timeZone: tz,
      nowMs,
      useDiskCache: false,
      persistHistory: true,
    });

    const histDbPath = path.join(fx.configDir, TELEMETRY_HISTORY_FILENAME);
    const hdb = new DatabaseSync(histDbPath, { readOnly: true });
    const row = hdb.prepare("SELECT source_sig, payload_gz FROM archived_conversations WHERE conversation_id = ?").get(convId);
    hdb.close();
    assert.ok(row, "healed record must exist in telemetry_history.db");
    assert.ok(row.source_sig.startsWith("v2|"), "healed record must have v2 source_sig");
    const healedPayload = JSON.parse(zlib.gunzipSync(row.payload_gz).toString("utf8"));
    assert.equal(healedPayload.dbEntry.calls[0].blobHash, freshEntry.calls[0].blobHash, "poisoned blobHash must be healed");
    assert.equal(healedPayload.dbEntry.calls[0].totalTokens, freshEntry.calls[0].totalTokens, "poisoned totalTokens must be healed");
  } finally {
    fx.cleanup();
    clearTelemetryCache();
    clearConvDbCache();
    clearHistoryStoreMemoryCache();
  }
});

test("immutable=1 fallback with non-empty -wal is not persisted into convDbCache or exportConvDbCacheEntries", () => {
  clearConvDbCache();
  const fx = createTempFixture();
  try {
    const convDir = path.join(fx.antigravityDir, "conversations");
    fs.mkdirSync(convDir, { recursive: true });
    const convId = "dddddddd-4444-4444-8444-444444444444";
    const dbPath = path.join(convDir, `${convId}.db`);

    const db = new DatabaseSync(dbPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
    `);
    db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(
      0,
      encodeGenMeta({ uuid: "imm-wal-row", model: "gemini-4-neon", inputTokens: 500, outputTokens: 100 })
    );
    db.close();

    // Plant a non-empty -wal sidecar file, remove -shm, and chmod dir read-only to force immutable=1 fallback with walSize > 0
    fs.rmSync(`${dbPath}-shm`, { force: true });
    fs.writeFileSync(`${dbPath}-wal`, Buffer.alloc(4096, 1));
    fs.chmodSync(dbPath, 0o444);
    fs.chmodSync(`${dbPath}-wal`, 0o444);
    fs.chmodSync(convDir, 0o555);
    try {
      const entry = readConversationDbCalls(dbPath);
      assert.ok(entry && entry.calls.length === 1, "immutable fallback should still return readable base rows");
      const exported = exportConvDbCacheEntries(fx.antigravityDir);
      assert.equal(exported[dbPath], undefined, "immutable=1 entry with non-empty -wal must not be exported to disk cache");
    } finally {
      fs.chmodSync(convDir, 0o755);
      fs.chmodSync(dbPath, 0o644);
      fs.chmodSync(`${dbPath}-wal`, 0o644);
    }
  } finally {
    fx.cleanup();
    clearConvDbCache();
  }
});

test("Carpool Mode (Ultra 20x · 3-seat): weekly local share, teammates estimate, personal remaining & alert tiers", () => {
  const fx = createTempFixture();
  try {
    const nowMs = Date.parse("2026-12-09T12:00:00Z");
    const weeklyResetIso = new Date(nowMs + 3 * 86400_000).toISOString();

    // Enable 3-seat carpool on Ultra 20x + calibrate Gemini weekly 55% remaining (45% account used)
    const cal = calibrateQuota(
      {
        planTier: "ultra",
        carpool: { enabled: true, seats: 3 },
        pools: {
          gemini: {
            mode: "calibrated",
            weekly: { remainingPct: 55, resetAt: weeklyResetIso, budgetUsd: 1000, customBudgetUsd: true },
          },
          claudeGpt: {
            mode: "calibrated",
            weekly: { remainingPct: 60, resetAt: weeklyResetIso, budgetUsd: 100, customBudgetUsd: true },
          },
        },
      },
      { configDir: fx.configDir, nowMs, detectAccount: false }
    );
    assert.equal(cal.config.carpool.enabled, true);
    assert.equal(cal.config.carpool.seats, 3);
    assert.equal(cal.config.carpool.warnThresholdPct, 33.3);

    // Local turns in current weekly cycle (~$150 quotaCost on Gemini -> 15.0% local share; ~$28 on Claude -> 28.0% warn!)
    // Use gemini-4-hydrogen-high (1.0x family, 1.0x effort): input=1M ($1.25), output=1M ($10) -> $11.25/turn
    const mkTurn = (model, createdAtMs, inputTokens, outputTokens) => ({
      model,
      createdAtMs,
      inputTokens,
      outputTokens,
      cacheReadTokens: 0,
      totalTokens: inputTokens + outputTokens,
    });
    const turns = [
      // Inside cycle (2 days ago): 15M output on gemini-4-hydrogen-high ($12/M -> $180 quotaCost = 18.0% of $1000)
      mkTurn("gemini-4-hydrogen-high", nowMs - 2 * 86400_000, 0, 15_000_000),
      // Outside cycle (9 days ago): must be excluded
      mkTurn("gemini-4-hydrogen-high", nowMs - 9 * 86400_000, 0, 50_000_000),
      // Inside cycle: claude-opus-5-5 -> $28 quotaCost (28.0% of $100 -> >= 80% of 33.3% => warn)
      mkTurn("claude-opus-5-5", nowMs - 1 * 86400_000, 0, 1_120_000),
    ];

    const pools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs, detectAccount: false });
    const gem = pools.find((p) => p.id === "gemini");
    const cla = pools.find((p) => p.id === "claudeGpt");

    assert.equal(gem.carpool.enabled, true);
    assert.equal(gem.carpool.seats, 3);
    assert.equal(gem.carpool.warnThresholdPct, 33.3);
    assert.equal(gem.carpool.localSharePct, 18);
    assert.equal(gem.carpool.accountUsedPct, 45);
    assert.equal(gem.carpool.teammatesSharePct, 27);
    assert.equal(gem.carpool.personalRemainingPct, 15.3);
    assert.equal(gem.carpool.alertLevel, "normal");

    assert.equal(cla.carpool.localSharePct, 28);
    assert.equal(cla.carpool.accountUsedPct, 40);
    assert.equal(cla.carpool.teammatesSharePct, 12);
    assert.equal(cla.carpool.alertLevel, "warn");

    // Push Gemini local share over 33.3% (+20M output = +$240 -> 42.0% danger)
    turns.push(mkTurn("gemini-4-hydrogen-high", nowMs - 3600_000, 0, 20_000_000));
    const poolsDanger = computeQuotaPools(turns, { configDir: fx.configDir, nowMs, detectAccount: false });
    const gemDanger = poolsDanger.find((p) => p.id === "gemini");
    assert.equal(gemDanger.carpool.localSharePct, 42);
    assert.equal(gemDanger.carpool.personalRemainingPct, 0);
    assert.equal(gemDanger.carpool.alertLevel, "danger");

    const report = formatCarpoolReportText(poolsDanger, poolsDanger.carpool, { planTier: "ultra" });
    assert.ok(report.includes("3人拼车周账单"), "report must include 3-seat header");
    assert.ok(report.includes("Ultra 20x"), "report must include plan tier");
    assert.ok(report.includes("本机 42.0%"), "report must include local share");
  } finally {
    fx.cleanup();
  }
});

test("Carpool Mode WLS anti-contamination skips teammate-polluted spans (Q70 + 1.25x guard)", () => {
  const nowMs = Date.parse("2026-12-09T12:00:00Z");
  const mkSpanRec = (idx, hoursAgo, deltaPct, quotaCostUsd, resetOffsetDays) => {
    const toMs = nowMs - hoursAgo * 3600_000;
    const fromMs = toMs - 4 * 3600_000;
    const resetAt = new Date(nowMs + resetOffsetDays * 86400_000).toISOString();
    return {
      capturedAt: new Date(toMs).toISOString(),
      capturedAtMs: toMs,
      costBasis: QUOTA_COST_BASIS,
      planTier: "ultra",
      pools: { gemini: { weekly: { remainingPct: 100 - deltaPct, resetAt } } },
      spans: {
        gemini: {
          weekly: {
            fromAt: new Date(fromMs).toISOString(),
            toAt: new Date(toMs).toISOString(),
            resetAt,
            fromRemainingPct: 100,
            toRemainingPct: 100 - deltaPct,
            deltaPct,
            spanCostUsd: quotaCostUsd,
            spanQuotaCostUsd: quotaCostUsd,
          },
        },
      },
    };
  };

  // 3 clean solo spans implying ~$2000 weekly budget (e.g. $200 -> 10% drop)
  // + 2 teammate-contaminated spans implying ~$500 weekly budget ($50 local -> 10% total drop because teammates used 7.5%!)
  const history = [
    mkSpanRec(1, 120, 10, 200, 1),
    mkSpanRec(2, 96, 10, 205, 2),
    mkSpanRec(3, 72, 10, 195, 3),
    mkSpanRec(4, 48, 12, 60, 4), // contaminated: implied=$500
    mkSpanRec(5, 24, 15, 75, 5), // contaminated: implied=$500
  ];

  const soloWls = computeEwlsBudgetUsd(history, {
    planTier: "ultra",
    poolId: "gemini",
    windowKey: "weekly",
    nowMs,
    tierBudgetUsd: 1110,
    carpoolEnabled: false,
    includeDiagnostics: true,
  });
  const carpoolWls = computeEwlsBudgetUsd(history, {
    planTier: "ultra",
    poolId: "gemini",
    windowKey: "weekly",
    nowMs,
    tierBudgetUsd: 1110,
    carpoolEnabled: true,
    includeDiagnostics: true,
  });

  assert.equal(soloWls.contaminatedSpansSkipped, 0);
  assert.equal(carpoolWls.contaminatedSpansSkipped, 2, "carpool WLS must skip both teammate-contaminated spans");
  assert.ok(
    carpoolWls.budgetUsd > soloWls.budgetUsd + 300,
    `carpool WLS budget (${carpoolWls.budgetUsd}) must stay near ~$2000 instead of being dragged down (${soloWls.budgetUsd})`
  );
});

test("Carpool cycle auto-reset (reset_time_shifted & fraction_rebounded), calibrateLocalShare back-calc & manual resetCycle", () => {
  const fx = createTempFixture();
  try {
    const t0 = Date.parse("2026-12-09T08:00:00Z");
    const reset1 = new Date(t0 + 4 * 86400_000).toISOString();
    const turns = [
      {
        model: "gemini-4-hydrogen-high",
        createdAtMs: t0 - 3600_000,
        inputTokens: 0,
        outputTokens: 20_000_000, // $200 quotaCost
        cacheReadTokens: 0,
        totalTokens: 20_000_000,
      },
    ];

    calibrateQuota(
      {
        planTier: "ultra",
        carpool: { enabled: true, seats: 3 },
        pools: { gemini: { mode: "calibrated", weekly: { remainingPct: 60, resetAt: reset1 } } },
      },
      { configDir: fx.configDir, nowMs: t0, allTurns: turns, detectAccount: false }
    );

    // 1. Direct local share calibration: user knows they used 10% -> $240 ($12/M * 20M) / 0.10 = $2400 weekly budget locked
    const calShare = calibrateQuota(
      { carpool: { calibrateLocalShare: { poolId: "gemini", targetLocalPct: 10 } } },
      { configDir: fx.configDir, nowMs: t0 + 1000, allTurns: turns, detectAccount: false }
    );
    assert.equal(calShare.config.pools.gemini.weekly.budgetUsd, 2400);
    assert.equal(calShare.config.pools.gemini.weekly.budgetSource, "manual");

    // 1b. Minor OCR hour-rounding resetAt jitter (25 min) while quota drops (60% -> 52%) must NOT reset local share!
    const jitterReset = new Date(Date.parse(reset1) - 25 * 60_000).toISOString();
    const jittered = calibrateQuota(
      { pools: { gemini: { mode: "calibrated", weekly: { remainingPct: 52, resetAt: jitterReset } } } },
      { configDir: fx.configDir, nowMs: t0 + 1800_000, allTurns: turns, detectAccount: false }
    );
    assert.equal(jittered.config.carpool.pools.gemini.cycleResetReason, "auto");
    assert.equal(jittered.config.carpool.pools.gemini.cycleStartAt, null);
    assert.equal(jittered.config.carpool.pools.gemini.previousCycles.length, 0);
    const afterJitterPools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs: t0 + 1800_000, detectAccount: false });
    assert.equal(afterJitterPools.find((p) => p.id === "gemini").carpool.localSharePct, 10);

    // 2. Sudden quota rebound (52% -> 100%) triggers fraction_rebounded archive & cycle reset
    const rebound = calibrateQuota(
      { pools: { gemini: { mode: "calibrated", weekly: { remainingPct: 100, resetAt: jitterReset } } } },
      { configDir: fx.configDir, nowMs: t0 + 3600_000, allTurns: turns, detectAccount: false }
    );
    assert.equal(rebound.config.carpool.pools.gemini.cycleResetReason, "fraction_rebounded");
    assert.equal(rebound.config.carpool.pools.gemini.previousCycles.length, 1);

    // 3. Significant resetAt shift (>3h) with high/rebounded remaining triggers reset_time_shifted archive
    const resetShifted = new Date(Date.parse(jitterReset) + 6 * 3600_000).toISOString();
    const shifted = calibrateQuota(
      { pools: { gemini: { mode: "calibrated", weekly: { remainingPct: 98, resetAt: resetShifted } } } },
      { configDir: fx.configDir, nowMs: t0 + 7200_000, allTurns: turns, detectAccount: false }
    );
    assert.equal(shifted.config.carpool.pools.gemini.cycleResetReason, "reset_time_shifted");
    assert.equal(shifted.config.carpool.pools.gemini.previousCycles.length, 2);

    // 4. Manual resetCycle archives & zeroes local spend before now
    const manual = calibrateQuota(
      { carpool: { resetCycle: "gemini" } },
      { configDir: fx.configDir, nowMs: t0 + 10800_000, allTurns: turns, detectAccount: false }
    );
    assert.equal(manual.config.carpool.pools.gemini.cycleResetReason, "manual_reset");
    assert.equal(manual.config.carpool.pools.gemini.previousCycles.length, 3);
    const afterPools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs: t0 + 10800_000, detectAccount: false });
    assert.equal(afterPools.find((p) => p.id === "gemini").carpool.localSharePct, 0);
  } finally {
    fx.cleanup();
  }
});

test("Carpool Mode UI & MCP regression guards (dual-layer bar, threshold mark, settings card, MCP schema)", () => {
  const modalHtml = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "modal.html"), "utf8");
  const modalJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "modal-app.js"), "utf8");
  const stylesCss = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "styles.css"), "utf8");
  const mcpServer = fs.readFileSync(path.join(PROJECT_ROOT, "plugin", "mcp", "server.mjs"), "utf8");

  assert.ok(modalHtml.includes('id="carpoolSettingsCard"'), "modal.html must include carpool settings card");
  assert.ok(modalHtml.includes('id="carpoolSeatsSeg"'), "modal.html must include seats quick selector");
  assert.ok(modalHtml.includes('id="copyCarpoolReportBtn"'), "modal.html must include copy carpool report button");
  assert.ok(modalJs.includes("qcarpool-fill-account"), "modal-app.js must render account total bar");
  assert.ok(modalJs.includes("qcarpool-fill-local"), "modal-app.js must render local share bar");
  assert.ok(modalJs.includes("qcarpool-threshold-mark"), "modal-app.js must render personal quota threshold marker");
  assert.ok(modalJs.includes("syncCarpoolSettingsUi"), "modal-app.js must wire syncCarpoolSettingsUi");
  assert.ok(stylesCss.includes(".qcarpool-threshold-mark"), "styles.css must style threshold marker");
  assert.ok(mcpServer.includes("carpool:"), "MCP calibrate_quota schema must declare carpool property");
});

test("Carpool Mode WLS keeps same-cycle atomic spans (no macro telescoping of teammate contamination)", () => {
  const nowMs = Date.parse("2026-12-10T10:00:00Z");
  const resetAt = "2026-12-12T10:00:00.000Z";
  const t1 = Date.parse("2026-12-07T10:00:00Z");
  const t2 = Date.parse("2026-12-08T10:00:00Z");
  const t3 = Date.parse("2026-12-09T10:00:00Z");
  const t4 = Date.parse("2026-12-10T02:00:00Z");
  const t5 = Date.parse("2026-12-10T09:00:00Z");

  const mkAtomicRec = (fromMs, toMs, fromRem, toRem, quotaCostUsd) => ({
    capturedAt: new Date(toMs).toISOString(),
    capturedAtMs: toMs,
    planTier: "ultra",
    costBasis: QUOTA_COST_BASIS,
    pools: { gemini: { weekly: { remainingPct: toRem, resetAt } } },
    spans: {
      gemini: {
        weekly: {
          fromAt: new Date(fromMs).toISOString(),
          toAt: new Date(toMs).toISOString(),
          resetAt,
          fromRemainingPct: fromRem,
          toRemainingPct: toRem,
          deltaPct: fromRem - toRem,
          spanCostUsd: quotaCostUsd,
          spanQuotaCostUsd: quotaCostUsd,
        },
      },
    },
  });

  // Contiguous same-cycle spans mixing solo ($2700 implied) with pure-teammate ($0 cost) and concurrent-teammate ($1448 implied)
  const history = [
    mkAtomicRec(t1, t2, 100, 86, 378), // implied = $2700 (solo)
    mkAtomicRec(t2, t3, 86, 76, 0), // pure teammate drop!
    mkAtomicRec(t3, t4, 76, 67, 130.3), // implied = $1448 (teammate concurrent!)
    mkAtomicRec(t4, t5, 67, 57, 270), // implied = $2700 (solo)
  ];

  const soloWls = computeEwlsBudgetUsd(history, {
    planTier: "ultra",
    poolId: "gemini",
    winKey: "weekly",
    nowMs,
    tierBudgetUsd: 2400,
    carpoolEnabled: false,
    includeDiagnostics: true,
  });
  const carpoolWls = computeEwlsBudgetUsd(history, {
    planTier: "ultra",
    poolId: "gemini",
    winKey: "weekly",
    nowMs,
    tierBudgetUsd: 2400,
    carpoolEnabled: true,
    includeDiagnostics: true,
  });

  // Solo mode preserves full-cycle telescoping into 1 macro-span
  assert.equal(soloWls.sampleCount, 1);
  // Carpool mode keeps atomic spans, rejects pure-teammate ($0) + concurrent-teammate ($1448), keeps 2 clean solo spans ($2700)
  assert.equal(carpoolWls.sampleCount, 2);
  assert.equal(carpoolWls.contaminatedSpansSkipped, 2);
  assert.ok(
    carpoolWls.budgetUsd > soloWls.budgetUsd + 400,
    `carpool budget (${carpoolWls.budgetUsd}) must stay near $2700 instead of being dragged down to solo macro (${soloWls.budgetUsd})`
  );
});

test("Carpool Mode per-span capped attribution prevents overcount in one interval from hiding teammate usage in another", () => {
  const fx = createTempFixture();
  try {
    const cycleStartMs = Date.parse("2026-12-05T10:00:00Z");
    const resetAt = new Date(cycleStartMs + 7 * 86400_000).toISOString();
    const snap1Ms = Date.parse("2026-12-09T09:00:00Z"); // official 100% -> 86% (d=14%)
    const snap2Ms = Date.parse("2026-12-10T09:00:00Z"); // official 86% -> 77% (d=9%)
    const nowMs = Date.parse("2026-12-10T09:05:00Z");

    const mkTurn = (model, tsMs, outputTokens) => ({
      model,
      createdAtMs: tsMs,
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens,
      thinkingTokens: 0,
    });

    // Manual weekly budget = $2278 so C/B math is exact:
    // Segment A (cycleStart..snap1): $378 local (31.5M output @ $12/M) -> C/B = 16.6% > d=14.0% => MUST cap at 14.0%
    // Segment B (snap1..snap2):      $130 local (10.833M output @ $12/M) -> C/B = 5.7% < d=9.0% => teammates = 3.3%
    const turns = [
      mkTurn("gemini-4-hydrogen-high", Date.parse("2026-12-08T12:00:00Z"), 31_500_000),
      mkTurn("gemini-4-hydrogen-high", Date.parse("2026-12-09T18:00:00Z"), 10_833_333),
    ];

    calibrateQuota(
      {
        planTier: "ultra",
        carpool: { enabled: true, seats: 3, warnThresholdPct: 33.3 },
        pools: {
          gemini: {
            mode: "calibrated",
            weekly: { remainingPct: 86, resetAt, budgetUsd: 2278, customBudgetUsd: true },
          },
        },
      },
      { configDir: fx.configDir, nowMs: snap1Ms, allTurns: turns, detectAccount: false }
    );
    calibrateQuota(
      {
        pools: {
          gemini: {
            mode: "calibrated",
            weekly: { remainingPct: 77, resetAt, budgetUsd: 2278, customBudgetUsd: true },
          },
        },
      },
      { configDir: fx.configDir, nowMs: snap2Ms, allTurns: turns, detectAccount: false }
    );

    const pools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs, detectAccount: false });
    const gem = pools.find((p) => p.id === "gemini");

    assert.equal(gem.carpool.attributionMode, "per_span");
    assert.equal(gem.carpool.observedIntervals, 2);
    assert.equal(gem.carpool.teammateActiveIntervals, 1);
    assert.equal(gem.carpool.accountUsedPct, 23);
    // Without per-span capping, global C/B would be (378+130)/2278 = 22.3% (hiding teammates as 0.7%).
    // With per-span capping: min(14, 16.6) + min(9, 5.7) = 19.7%, teammates = 3.3%!
    assert.ok(gem.carpool.localSharePct <= 19.8, `expected capped localSharePct <= 19.8, got ${gem.carpool.localSharePct}`);
    assert.ok(gem.carpool.localSharePct <= gem.carpool.accountUsedPct, "localSharePct must never exceed accountUsedPct");
    assert.ok(gem.carpool.teammatesSharePct >= 3.2, `expected teammatesSharePct >= 3.2, got ${gem.carpool.teammatesSharePct}`);
  } finally {
    fx.cleanup();
  }
});

test("WLS deduplicates overlapping 5h duplicate spans even with 34m OCR resetAt jitter (>20m alignToleranceMs)", () => {
  const nowMs = Date.parse("2026-12-10T03:00:00Z");
  const mk5hRec = (fromIso, toIso, resetIso, dp, quotaCostUsd) => ({
    capturedAt: toIso,
    capturedAtMs: Date.parse(toIso),
    planTier: "ultra",
    costBasis: QUOTA_COST_BASIS,
    pools: { claudeGpt: { fiveHour: { remainingPct: 100 - dp, resetAt: resetIso } } },
    spans: {
      claudeGpt: {
        fiveHour: {
          fromAt: fromIso,
          toAt: toIso,
          resetAt: resetIso,
          fromRemainingPct: 100,
          toRemainingPct: 100 - dp,
          deltaPct: dp,
          syntheticOrigin: true,
          spanCostUsd: quotaCostUsd,
          spanQuotaCostUsd: quotaCostUsd,
        },
      },
    },
  });

  // Two overlapping 12-03 5h spans covering the same 60 turns ($5.02, 20% drop) with resetAt differing by 34 minutes
  // + one clean 12-10 5h span ($14.06, 47% drop -> implied $29.9)
  const history = [
    mk5hRec("2026-12-03T04:32:16Z", "2026-12-03T07:33:16Z", "2026-12-03T09:32:16Z", 20, 5.02),
    mk5hRec("2026-12-03T03:58:46Z", "2026-12-03T07:58:46Z", "2026-12-03T08:58:46Z", 20, 5.02),
    mk5hRec("2026-12-10T02:15:00Z", "2026-12-10T02:38:20Z", "2026-12-10T07:16:20Z", 47, 14.06),
  ];

  const diag = computeEwlsBudgetUsd(history, {
    planTier: "ultra",
    poolId: "claudeGpt",
    winKey: "fiveHour",
    nowMs,
    tierBudgetUsd: 30,
    carpoolEnabled: true,
    includeDiagnostics: true,
  });

  assert.equal(diag.sampleCount, 2, "overlapping 12-03 5h spans with 34m resetAt jitter must dedup to 1 span");
  assert.ok(diag.budgetUsd > 28, `expected 5h budget > 28 without duplicate 12-03 weight, got ${diag.budgetUsd}`);
});

test("Carpool Mode per-span attribution absorbs <0.8pp integer OCR rounding noise on 100% solo cycles", () => {
  const fx = createTempFixture();
  try {
    const cycleStartMs = Date.parse("2026-12-03T11:10:00Z");
    const resetAt = new Date(cycleStartMs + 7 * 86400_000).toISOString();
    const snap1Ms = Date.parse("2026-12-07T02:53:00Z"); // official 100% -> 80% (d=20%)
    const snap2Ms = Date.parse("2026-12-09T06:06:00Z"); // official 80% -> 53% (d=27%)
    const snap3Ms = Date.parse("2026-12-10T02:38:00Z"); // official 53% -> 30% (d=23%)
    const nowMs = Date.parse("2026-12-10T02:40:00Z");

    // claude-opus-5-5-high output is $25/M (1.0x quota_v3):
    // With manual budgetUsd = 58.0:
    // Interval 1: $11.79 (471,600 out) -> 20.33% vs d=20% (capped to 20%)
    // Interval 2: $15.41 (616,400 out) -> 26.57% vs d=27% (gap 0.43pp < 0.8pp OCR noise -> full 27%)
    // Interval 3: $14.06 (562,400 out) -> 24.24% vs d=23% (capped to 23%)
    const mkTurn = (tsMs, outputTokens) => ({
      model: "claude-opus-5-5-high",
      createdAtMs: tsMs,
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens,
      thinkingTokens: 0,
    });
    const turns = [
      mkTurn(Date.parse("2026-12-06T10:00:00Z"), 471_600),
      mkTurn(Date.parse("2026-12-08T10:00:00Z"), 616_400),
      mkTurn(Date.parse("2026-12-10T02:20:00Z"), 562_400),
    ];

    calibrateQuota(
      {
        planTier: "ultra",
        carpool: { enabled: true, seats: 3, warnThresholdPct: 33.3 },
        pools: {
          claudeGpt: {
            mode: "calibrated",
            weekly: { remainingPct: 80, resetAt, budgetUsd: 58, customBudgetUsd: true },
          },
        },
      },
      { configDir: fx.configDir, nowMs: snap1Ms, allTurns: turns, detectAccount: false }
    );
    calibrateQuota(
      {
        pools: {
          claudeGpt: {
            mode: "calibrated",
            weekly: { remainingPct: 53, resetAt, budgetUsd: 58, customBudgetUsd: true },
          },
        },
      },
      { configDir: fx.configDir, nowMs: snap2Ms, allTurns: turns, detectAccount: false }
    );
    calibrateQuota(
      {
        pools: {
          claudeGpt: {
            mode: "calibrated",
            weekly: { remainingPct: 30, resetAt, budgetUsd: 58, customBudgetUsd: true },
          },
        },
      },
      { configDir: fx.configDir, nowMs: snap3Ms, allTurns: turns, detectAccount: false }
    );

    const pools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs, detectAccount: false });
    const cla = pools.find((p) => p.id === "claudeGpt");

    assert.equal(cla.carpool.attributionMode, "per_span");
    assert.equal(cla.carpool.observedIntervals, 3);
    assert.equal(cla.carpool.teammateActiveIntervals, 0);
    assert.equal(cla.carpool.accountUsedPct, 70);
    assert.equal(cla.carpool.localSharePct, 70, "pure solo cycle within 0.8pp OCR quantization must credit full 70%");
    assert.equal(cla.carpool.teammatesSharePct, 0, "must not leak phantom 0.4% teammate share on pure solo cycle");
  } finally {
    fx.cleanup();
  }
});

test("Carpool Mode exposes estimatedRawWeeklyBudgetUsd & clear dual-basis UI labels (raw list-price vs quota_v3 weighted)", () => {
  const fx = createTempFixture();
  try {
    const cycleStartMs = Date.parse("2026-12-03T11:10:00Z");
    const resetAt = new Date(cycleStartMs + 7 * 86400_000).toISOString();
    const nowMs = Date.parse("2026-12-10T02:40:00Z");

    // High cache-read Claude turn: 1M input ($5) + 40M cacheRead ($20 raw, $10 quota_v3) + 0.1M output ($2.5)
    // raw = $27.50, quota_v3 = $17.50 -> rawToQuotaRatio = 1.5714x -> weeklyBudgetUsd $58 => estimatedRawWeeklyBudgetUsd ~$91.1
    const turns = [
      {
        model: "claude-opus-5-5-high",
        createdAtMs: Date.parse("2026-12-08T10:00:00Z"),
        inputTokens: 1_000_000,
        cacheReadTokens: 40_000_000,
        outputTokens: 100_000,
        thinkingTokens: 0,
      },
    ];

    calibrateQuota(
      {
        planTier: "ultra",
        carpool: { enabled: true, seats: 3, warnThresholdPct: 33.3 },
        pools: {
          claudeGpt: {
            mode: "calibrated",
            weekly: { remainingPct: 70, resetAt, budgetUsd: 58, customBudgetUsd: true },
          },
        },
      },
      { configDir: fx.configDir, nowMs, allTurns: turns, detectAccount: false }
    );

    const pools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs, detectAccount: false });
    const cla = pools.find((p) => p.id === "claudeGpt");
    assert.equal(cla.carpool.weeklyBudgetUsd, 58);
    assert.ok(
      cla.carpool.estimatedRawWeeklyBudgetUsd > 90 && cla.carpool.estimatedRawWeeklyBudgetUsd < 93,
      `expected estimatedRawWeeklyBudgetUsd ≈ 91.1, got ${cla.carpool.estimatedRawWeeklyBudgetUsd}`
    );

    const modalJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "modal-app.js"), "utf8");
    const stylesCss = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "styles.css"), "utf8");
    assert.ok(modalJs.includes("estimatedRawWeeklyBudgetUsd"), "modal-app.js must display estimatedRawWeeklyBudgetUsd");
    assert.ok(modalJs.includes("本周期花费"), "modal-app.js carpool tooltip must use plain-Chinese spend label");
    assert.ok(modalJs.includes("统计时段"), "modal-app.js carpool tooltip must show cycle window label");
    assert.ok(modalJs.includes("本机用量"), "modal-app.js carpool tooltip must show token/turn usage");
    assert.ok(!modalJs.includes("口径说明"), "modal-app.js carpool tooltip must not overwhelm users with technical jargon");
    assert.ok(stylesCss.includes("min(340px, calc(100vw - 20px))"), "global-tooltip must be wide enough (340px) to avoid clipping");
    assert.ok(stylesCss.includes("white-space: normal;"), "gtip-val must wrap instead of overflowing/clipping");
  } finally {
    fx.cleanup();
  }
});

test("Carpool Mode WLS upper-envelope anchor resists Q80 collapse when >70% of spans are teammate-contaminated", () => {
  const nowMs = Date.parse("2026-12-10T10:36:00Z");
  const mkSpan = (daysAgo, dp, implied, resetOffsetDays) => {
    const toMs = nowMs - daysAgo * 86400_000;
    const fromMs = toMs - 3600_000;
    const resetAt = new Date(nowMs + resetOffsetDays * 86400_000).toISOString();
    const qUsd = (implied * dp) / 100;
    return {
      capturedAt: new Date(toMs).toISOString(),
      capturedAtMs: toMs,
      planTier: "ultra",
      costBasis: QUOTA_COST_BASIS,
      pools: { gemini: { weekly: { remainingPct: 100 - dp, resetAt } } },
      spans: {
        gemini: {
          weekly: {
            fromAt: new Date(fromMs).toISOString(),
            toAt: new Date(toMs).toISOString(),
            resetAt,
            fromRemainingPct: 100,
            toRemainingPct: 100 - dp,
            deltaPct: dp,
            spanCostUsd: qUsd,
            spanQuotaCostUsd: qUsd,
          },
        },
      },
    };
  };

  // 1 strong solo span ($2,706, dp=14%) + 6 teammate-contaminated spans (>70% contaminated weight)
  const history = [
    mkSpan(8, 24, 1893, -3),
    mkSpan(7, 11, 1852, -3),
    mkSpan(2, 7, 1999, 2),
    mkSpan(1, 14, 2706, 2), // true solo upper envelope!
    mkSpan(0.4, 9, 1448, 2),
    mkSpan(0.15, 3, 411, 2),
    mkSpan(0.05, 3, 1076, 2),
  ];

  const diag = computeEwlsBudgetUsd(history, {
    planTier: "ultra",
    poolId: "gemini",
    winKey: "weekly",
    nowMs,
    tierBudgetUsd: 1110,
    carpoolEnabled: true,
    includeDiagnostics: true,
  });

  assert.equal(diag.sampleCount, 1, "must keep only the 1 clean solo span ($2,706)");
  assert.equal(diag.contaminatedSpansSkipped, 6, "must skip all 6 teammate-contaminated spans even when >70% weight is contaminated");
  assert.ok(diag.budgetUsd > 2500, `budget must stay near $2,650 instead of collapsing to ~$2,250, got ${diag.budgetUsd}`);
});

test("Plan A & Session Completion Header Hint: no soft HITL, hard HITL metadata, background root completion, and subagent exclusion", () => {
  clearTelemetryCache();
  clearConvDbCache();
  resetWeatherCacheForTests();
  const fx = createTempFixture();
  const setWorkspaces = (dbPath, entries) => {
    const db = new DatabaseSync(dbPath);
    db.exec('ALTER TABLE conversation_summaries ADD COLUMN workspace_uris TEXT NOT NULL DEFAULT ""');
    const stmt = db.prepare("UPDATE conversation_summaries SET workspace_uris = ? WHERE conversation_id = ?");
    for (const [id, uri] of entries) {
      stmt.run(JSON.stringify([uri]), id);
    }
    db.close();
  };
  const resetFixtureState = () => {
    clearTelemetryCache();
    fs.rmSync(fx.dbPath, { force: true });
    for (const entry of fs.readdirSync(fx.brainDir)) {
      fs.rmSync(path.join(fx.brainDir, entry), { recursive: true, force: true });
    }
  };
  try {
    const nowMs = Date.parse("2026-12-11T04:00:00Z");

    // (a) Long-running tools (>20s run_command and >45s non-approval tool) never trigger HITL or parallelRoots waiting
    const longCmdId = "c1000000-0000-4000-8000-000000000001";
    const longToolId = "c2000000-0000-4000-8000-000000000002";
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: longCmdId,
        title: "Long Build Command",
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 25_000).toISOString(),
      },
      {
        conversation_id: longToolId,
        title: "Long Subagent Research",
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 55_000).toISOString(),
      },
    ]);
    setWorkspaces(fx.dbPath, [
      [longCmdId, "file:///Users/wulp/wulp-design/gemipulse"],
      [longToolId, "file:///Users/wulp/wulp-design/other-repo"],
    ]);
    writeTranscript(fx.brainDir, longCmdId, [
      {
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 25_000).toISOString(),
        model: "gemini-4-neon-high",
        input_tokens: 1000,
        output_tokens: 100,
        tool_calls: [{ name: "run_command", args: { CommandLine: "npm run build" } }],
      },
    ]);
    writeTranscript(fx.brainDir, longToolId, [
      {
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 55_000).toISOString(),
        model: "gemini-4-neon-high",
        input_tokens: 1000,
        output_tokens: 100,
        tool_calls: [{ name: "read_file", args: { Path: "/tmp/big.log" } }],
      },
    ]);
    for (const [id, age] of [[longCmdId, 25_000], [longToolId, 55_000]]) {
      const tp = path.join(fx.brainDir, id, ".system_generated", "logs", "transcript.jsonl");
      const t = new Date(nowMs - age);
      fs.utimesSync(tp, t, t);
    }
    const snapA = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const stA = computePetState(snapA, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(stA.pet.hitl.active, false);
    assert.equal(stA.pet.mood, "tool");
    assert.equal(stA.pet.completion.active, false);
    assert.equal(stA.pet.ttftStall.conversationId, longCmdId);
    assert.equal(stA.pet.ttftStall.title, "Long Build Command");
    assert.equal(stA.pet.ttftStall.workspaceName, "gemipulse");
    assert.equal(stA.parallelRoots.length, 2);
    for (const pr of stA.parallelRoots) {
      assert.equal(pr.status, "running");
      assert.equal(pr.hitlLabel, "");
      assert.ok(pr.workspaceName === "gemipulse" || pr.workspaceName === "other-repo");
    }

    // (b) Hard HITL ask_question and RequestFeedback: true preserve workspaceName, conversationId, title
    resetFixtureState();
    const askId = "c3000000-0000-4000-8000-000000000003";
    const reviewId = "c4000000-0000-4000-8000-000000000004";
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: askId,
        title: "Need Decision",
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 10_000).toISOString(),
      },
    ]);
    setWorkspaces(fx.dbPath, [[askId, "file:///Users/wulp/wulp-design/gemipulse"]]);
    writeTranscript(fx.brainDir, askId, [
      {
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 10_000).toISOString(),
        model: "gemini-4-carbon-high",
        input_tokens: 1200,
        output_tokens: 150,
        tool_calls: [{ name: "ask_question", args: { questions: "[]" } }],
      },
    ]);
    const snapB1 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const stB1 = computePetState(snapB1, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(stB1.pet.hitl.active, true);
    assert.equal(stB1.pet.hitl.isSoft, false);
    assert.equal(stB1.pet.hitl.reason, "question");
    assert.equal(stB1.pet.hitl.label, "待拍板");
    assert.equal(stB1.pet.hitl.conversationId, askId);
    assert.equal(stB1.pet.hitl.title, "Need Decision");
    assert.equal(stB1.pet.hitl.workspaceName, "gemipulse");

    resetFixtureState();
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: reviewId,
        title: "Implementation Plan Review",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date(nowMs - 12_000).toISOString(),
      },
    ]);
    setWorkspaces(fx.dbPath, [[reviewId, "file:///Users/wulp/wulp-design/plan-repo"]]);
    writeTranscript(fx.brainDir, reviewId, [
      {
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 12_000).toISOString(),
        model: "gemini-4-carbon-high",
        input_tokens: 1200,
        output_tokens: 150,
        tool_calls: [{ name: "write_file", args: { ArtifactMetadata: { RequestFeedback: true } } }],
      },
    ]);
    const snapB2 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const stB2 = computePetState(snapB2, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(stB2.pet.hitl.active, true);
    assert.equal(stB2.pet.hitl.isSoft, false);
    assert.equal(stB2.pet.hitl.reason, "plan_review");
    assert.equal(stB2.pet.hitl.label, "待批阅");
    assert.equal(stB2.pet.hitl.conversationId, reviewId);
    assert.equal(stB2.pet.hitl.title, "Implementation Plan Review");
    assert.equal(stB2.pet.hitl.workspaceName, "plan-repo");
    assert.equal(stB2.pet.completion.active, false, "RequestFeedback waiting for review must not also emit completion");

    // (c) Background root completion surfaced while working in another root session; subagent completion excluded
    resetFixtureState();
    const bgDoneRoot = "c5000000-0000-4000-8000-000000000005";
    const activeRunRoot = "c6000000-0000-4000-8000-000000000006";
    const subDone = "c7000000-0000-4000-8000-000000000007";
    const completedAtMs = nowMs - 20_000;
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: activeRunRoot,
        title: "Active Session B",
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 2_000).toISOString(),
      },
      {
        conversation_id: bgDoneRoot,
        title: "Background Session A",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date(completedAtMs).toISOString(),
      },
      {
        conversation_id: subDone,
        parent_conversation_id: activeRunRoot,
        nesting_depth: 1,
        title: "Finished Subagent",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date(nowMs - 3_000).toISOString(),
      },
    ]);
    setWorkspaces(fx.dbPath, [
      [activeRunRoot, "file:///Users/wulp/wulp-design/active-ws"],
      [bgDoneRoot, "file:///Users/wulp/wulp-design/gemipulse"],
    ]);
    writeTranscript(fx.brainDir, activeRunRoot, [
      {
        step_index: 0,
        type: "USER_INPUT",
        created_at: new Date(nowMs - 2_000).toISOString(),
        content: "Continue working on B",
      },
    ]);
    writeTranscript(fx.brainDir, bgDoneRoot, [
      {
        step_index: 0,
        type: "USER_INPUT",
        created_at: new Date(nowMs - 70_000).toISOString(),
        content: "Finish task A",
      },
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: new Date(completedAtMs).toISOString(),
        model: "gemini-4-neon-high",
        input_tokens: 1500,
        output_tokens: 300,
        content: "Task A completed cleanly.",
      },
    ]);
    writeTranscript(fx.brainDir, subDone, [
      {
        step_index: 0,
        type: "SYSTEM_MESSAGE",
        created_at: new Date(nowMs - 10_000).toISOString(),
        content: "Subagent prompt",
      },
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 3_000).toISOString(),
        model: "gemini-4-hydrogen-medium",
        input_tokens: 500,
        output_tokens: 100,
        content: "Subagent finished.",
      },
    ]);

    const snapC = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const stC = computePetState(snapC, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(stC.pet.mood, "thinking", "active Session B should still drive pet mood");
    assert.equal(stC.pet.completion.active, true, "background root Session A completion must surface");
    assert.equal(stC.pet.completion.conversationId, bgDoneRoot);
    assert.equal(stC.pet.completion.title, "Background Session A");
    assert.equal(stC.pet.completion.workspaceName, "gemipulse");
    assert.equal(stC.pet.completion.label, "已完成");
    assert.equal(stC.pet.completion.completedAtMs, completedAtMs);
    assert.equal(stC.pet.completion.ageSec, 20);
    assert.equal(stC.pet.completion.completionKey, `${bgDoneRoot}:${completedAtMs}`);

    // Subagent-only completion must NEVER trigger pet.completion.active
    clearTelemetryCache();
    fs.rmSync(fx.dbPath, { force: true });
    fs.rmSync(path.join(fx.brainDir, bgDoneRoot), { recursive: true, force: true });
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: activeRunRoot,
        title: "Active Session B",
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(nowMs - 2_000).toISOString(),
      },
      {
        conversation_id: subDone,
        parent_conversation_id: activeRunRoot,
        nesting_depth: 1,
        title: "Finished Subagent",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date(nowMs - 3_000).toISOString(),
      },
    ]);
    const snapSubOnly = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const stSubOnly = computePetState(snapSubOnly, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(stSubOnly.pet.completion.active, false, "subagent completion must not trigger pet.completion");

    // (d) Stability across lastModifiedMs bumps (+20s) and stale step (10min) with fresh last_modified_time
    resetFixtureState();
    const stableId = "c8000000-0000-4000-8000-000000000008";
    const stepTimeMs = nowMs - 30_000;
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: stableId,
        title: "Stable Completed Session",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date(stepTimeMs + 1_000).toISOString(),
      },
    ]);
    writeTranscript(fx.brainDir, stableId, [
      {
        step_index: 0,
        type: "USER_INPUT",
        created_at: new Date(stepTimeMs - 40_000).toISOString(),
        content: "Run task",
      },
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: new Date(stepTimeMs).toISOString(),
        model: "gemini-4-neon-high",
        input_tokens: 1000,
        output_tokens: 200,
        content: "Done.",
      },
    ]);
    const snapStab1 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const stStab1 = computePetState(snapStab1, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(stStab1.pet.completion.active, true);

    // Bump summary last_modified_time by +20s without changing transcript steps
    clearTelemetryCache();
    fs.rmSync(fx.dbPath, { force: true });
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: stableId,
        title: "Stable Completed Session",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date(stepTimeMs + 21_000).toISOString(),
      },
    ]);
    const snapStab2 = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const stStab2 = computePetState(snapStab2, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(stStab2.pet.completion.active, true);
    assert.equal(stStab2.pet.completion.completionKey, stStab1.pet.completion.completionKey, "lastModifiedMs bump must not mutate completionKey");
    assert.equal(stStab2.pet.completion.eventId, stStab1.pet.completion.eventId, "lastModifiedMs bump must not mutate eventId");

    // Conversation with 10min-old step + fresh last_modified_time (5s ago) must NOT trigger completion
    resetFixtureState();
    const renamedOldId = "c9000000-0000-4000-8000-000000000009";
    createSummariesDb(fx.dbPath, [
      {
        conversation_id: renamedOldId,
        title: "Renamed 10m Old Session",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date(nowMs - 5_000).toISOString(),
      },
    ]);
    writeTranscript(fx.brainDir, renamedOldId, [
      {
        step_index: 0,
        type: "USER_INPUT",
        created_at: new Date(nowMs - 11 * 60_000).toISOString(),
        content: "Old task",
      },
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 10 * 60_000).toISOString(),
        model: "gemini-4-neon-high",
        input_tokens: 1000,
        output_tokens: 200,
        content: "Old completion.",
      },
    ]);
    const snapOldMod = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const stOldMod = computePetState(snapOldMod, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(stOldMod.pet.completion.active, false, "10m-old step with fresh last_modified_time must not trigger completion");
  } finally {
    fx.cleanup();
    clearTelemetryCache();
    clearConvDbCache();
    resetWeatherCacheForTests();
  }
});

test("Focus conversation bridge: POST /api/focus-conversation wakes long-poll /wait & reports deliveredToSidecarUi", async () => {
  const fx = createTempFixture();
  let srv = null;
  try {
    srv = await startServer({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      port: 0,
      host: "127.0.0.1",
      timeZone: "Asia/Shanghai",
    });
    const base = `http://127.0.0.1:${srv.port}`;

    // 1. No active Sidecar UI listener yet -> deliveredToSidecarUi === false
    const r0 = await fetch(`${base}/api/focus-conversation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId: "conv-no-listener", title: "Alpha", workspaceName: "wulp-design" }),
    });
    assert.equal(r0.status, 200);
    const d0 = await r0.json();
    assert.equal(d0.ok, true);
    assert.equal(d0.deliveredToSidecarUi, false);
    assert.equal(d0.seq, 1);

    // 2. Start long-poll waiter after seq=1, then POST seq=2 -> wakes immediately with deliveredToSidecarUi === true
    const waitPromise = fetch(`${base}/api/focus-conversation/wait?after=1&timeoutMs=5000`).then((r) => r.json());
    await new Promise((r) => setTimeout(r, 40));
    const r1 = await fetch(`${base}/api/focus-conversation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId: "conv-target-2", title: "Voca 每日趋势分析与对比", workspaceName: "wulp-work" }),
    });
    assert.equal(r1.status, 200);
    const d1 = await r1.json();
    assert.equal(d1.ok, true);
    assert.equal(d1.deliveredToSidecarUi, true);
    assert.equal(d1.activeListeners, 1);
    assert.equal(d1.seq, 2);

    const woken = await waitPromise;
    assert.equal(woken.ok, true);
    assert.equal(woken.seq, 2);
    assert.equal(woken.conversationId, "conv-target-2");
    assert.equal(woken.title, "Voca 每日趋势分析与对比");

    // 3. Aborting /wait (e.g., Sidecar iframe unmounted) immediately clears listener state so next POST reports deliveredToSidecarUi === false
    const ac = new AbortController();
    const abortedWait = fetch(`${base}/api/focus-conversation/wait?after=2&timeoutMs=5000`, { signal: ac.signal }).catch(() => null);
    await new Promise((r) => setTimeout(r, 40));
    ac.abort();
    await abortedWait;
    await new Promise((r) => setTimeout(r, 40));

    const r2 = await fetch(`${base}/api/focus-conversation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId: "conv-after-unmount", title: "Beta", workspaceName: "wulp-design" }),
    });
    assert.equal(r2.status, 200);
    const d2 = await r2.json();
    assert.equal(d2.ok, true);
    assert.equal(d2.deliveredToSidecarUi, false, "closed/unmounted Sidecar waiter must not report deliveredToSidecarUi=true");
    assert.equal(d2.activeListeners, 0);
    assert.equal(d2.seq, 3);

    // 4. Deferred replay: Sidecar UI mounting after click receives pending seq=3 immediately
    const replayRes = await fetch(`${base}/api/focus-conversation/wait?after=0&timeoutMs=2000`).then((r) => r.json());
    assert.equal(replayRes.ok, true);
    assert.equal(replayRes.seq, 3);
    assert.equal(replayRes.conversationId, "conv-after-unmount");

    // 5. Static regression guard: modal-app.js uses window.sidecar.ui.toggleConversation, resets seq on restart,
    //    and NEVER runs focus listener in standalone macOS modalWindow (must be embedded inside Antigravity iframe).
    const modalJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "modal-app.js"), "utf8");
    assert.match(modalJs, /window\.sidecar\?\.ui\?\.toggleConversation/);
    assert.match(modalJs, /\/api\/focus-conversation\/wait/);
    assert.match(modalJs, /seq > lastSeq \|\| seq < lastSeq/);
    assert.match(modalJs, /!isEmbeddedFrame \|\|\s*isStandaloneModalPopup/);

    // 6. Static regression guard: pet-rig.js prioritizes native Pure-AX jump first (avoiding forced Sidecar Aux Pane expansion),
    //    clamps petActionBadge horizontally during edge-peek, directs fallback hints to 右侧栏 (Sidecar AUX_PANE),
    //    and dismisses completion badge when native AX jump or Sidecar fallback succeeds.
    const petRigJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet-rig.js"), "utf8");
    assert.match(petRigJs, /function hasNativePetBridge\(\)/);
    assert.match(petRigJs, /function requestSidecarFocusFallback\(/);
    assert.match(petRigJs, /--badge-shift-x/);
    assert.match(petRigJs, /点右侧栏 Plugins→GemiPulse/);
    assert.doesNotMatch(petRigJs, /点左侧 Plugins→GemiPulse/);
    assert.match(petRigJs, /payload\.matched === true/);
    assert.match(petRigJs, /completionKey/);

    const petCss = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet.css"), "utf8");
    assert.match(petCss, /var\(--badge-shift-x,\s*0px\)/);

    // 7. Static regression guard: macOS overlay uses Pure-AX direct conversation navigation (AXManualAccessibility +
    //    AXWebArea exact UUID match + Sidebar AXLink /c/<id> AXPress + Search Conversations kAXValueAttribute),
    //    relinquishes DraggablePetPanel key window focus (never hijacking global HID Cmd+K / Cmd+V into gemipulse-pet),
    //    and survives Antigravity restarts without requiring Sidecar UI to be mounted.
    const swiftSrc = fs.readFileSync(path.join(PROJECT_ROOT, "macos", "GemiPulseOverlay.swift"), "utf8");
    assert.match(swiftSrc, /petPanel\?\.resignKey\(\)/);
    assert.match(swiftSrc, /NSApp\.deactivate\(\)/);
    assert.match(swiftSrc, /func navigateConversationViaAX\(/);
    assert.match(swiftSrc, /"AXManualAccessibility"/);
    assert.match(swiftSrc, /func extractConversationIdFromUrl\(/);
    assert.match(swiftSrc, /func findConversationLink\(/);
    assert.match(swiftSrc, /func findConversationSearchInput\(/);
    assert.match(swiftSrc, /focusNavigationGeneration/);
    assert.doesNotMatch(swiftSrc, /down\.post\(tap: \.cghidEventTap\)/);
  } finally {
    if (srv) await srv.close();
    fx.cleanup();
    clearTelemetryCache();
    clearConvDbCache();
    resetWeatherCacheForTests();
  }
});

test("HITL head badge stays in parity with parallelRoots even when >5 newer conversations updated recently", () => {
  const fx = createTempFixture();
  const nowMs = Date.parse("2026-12-15T03:00:00Z");
  try {
    const waitingId = "d0000000-0000-4000-8000-000000000000";
    const summaryRows = [
      {
        conversation_id: waitingId,
        title: "Waiting HITL Session",
        status: "CASCADE_RUN_STATUS_IDLE",
        last_modified_time: new Date(nowMs - 8 * 60_000).toISOString(),
      },
    ];
    writeTranscript(fx.brainDir, waitingId, [
      {
        step_index: 0,
        type: "USER_INPUT",
        created_at: new Date(nowMs - 9 * 60_000).toISOString(),
        content: "Need architecture choice",
      },
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 8 * 60_000).toISOString(),
        model: "gemini-4-neon-high",
        input_tokens: 1200,
        output_tokens: 180,
        tool_calls: [{ name: "ask_question", args: { questions: [{ question: "Which mode?", options: ["A", "B"] }] } }],
      },
    ]);

    // Add 6 newer non-HITL conversations modified 1..6 minutes ago so waitingId is at rank 7 (index 6)
    for (let i = 1; i <= 6; i++) {
      const cid = `d0000000-0000-4000-8000-00000000000${i}`;
      const ts = nowMs - i * 60_000;
      summaryRows.push({
        conversation_id: cid,
        title: `Recent Busy Session ${i}`,
        status: "CASCADE_RUN_STATUS_RUNNING",
        last_modified_time: new Date(ts).toISOString(),
      });
      writeTranscript(fx.brainDir, cid, [
        {
          step_index: 0,
          type: "USER_INPUT",
          created_at: new Date(ts - 15_000).toISOString(),
          content: `Task ${i}`,
        },
        {
          step_index: 1,
          type: "PLANNER_RESPONSE",
          created_at: new Date(ts).toISOString(),
          model: "gemini-4-neon-high",
          input_tokens: 800,
          output_tokens: 120,
          content: "Working...",
        },
      ]);
    }

    createSummariesDb(fx.dbPath, summaryRows);
    const snap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      nowMs,
      timeZone: "Asia/Shanghai",
    });
    const st = computePetState(snap, [], { configDir: fx.configDir, nowMs, timeZone: "Asia/Shanghai", noNetwork: true });
    assert.equal(st.pet.hitl.active, true, "pet.hitl must not drop waiting sessions ranked beyond top 5");
    assert.equal(st.pet.hitl.conversationId, waitingId);
    assert.equal(st.parallelRoots[0]?.conversationId, waitingId);
    assert.equal(st.parallelRoots[0]?.status, "waiting");
  } finally {
    fx.cleanup();
    clearTelemetryCache();
    clearConvDbCache();
    resetWeatherCacheForTests();
  }
});

test("Weekly OCR missing-days reset healing prevents 5-day backward jump, preserves per_span & WLS chain", () => {
  const fx = createTempFixture();
  try {
    // 1. parseOfficialUsageText heals lowercase "sd 15h" -> "5d 15h"
    const parsedOcr = parseOfficialUsageText(
      "Gemini Models\nWeekly limit\nResets in sd 15h\n90% left\n5h limit\nResets in 25m\n85% left",
      Date.parse("2026-12-14T06:15:00Z")
    );
    assert.equal(parsedOcr.ok, true);
    assert.equal(parsedOcr.pools.gemini.weekly.remainingPct, 90);
    assert.equal(parsedOcr.pools.gemini.weekly.resetInText, "5d 15h");

    // 2. Same-cycle calibration with truncated "15h" (missing "5d") while quota drops 92% -> 90% must auto-heal to Dec 19
    const t0 = Date.parse("2026-12-14T04:19:00Z");
    const t1 = Date.parse("2026-12-14T06:15:00Z");
    const t2 = Date.parse("2026-12-14T09:18:00Z");
    const trueResetAt = "2026-12-19T21:19:00.000Z";
    const truncatedResetAt1 = "2026-12-14T21:15:00.000Z"; // missing 5d!
    const turns = [
      { model: "gemini-4-hydrogen-high", createdAtMs: Date.parse("2026-12-14T03:00:00Z"), inputTokens: 0, outputTokens: 2_000_000, cacheReadTokens: 0, totalTokens: 2_000_000 },
      { model: "gemini-4-hydrogen-high", createdAtMs: Date.parse("2026-12-14T07:30:00Z"), inputTokens: 0, outputTokens: 2_000_000, cacheReadTokens: 0, totalTokens: 2_000_000 },
    ];
    calibrateQuota(
      {
        planTier: "ultra",
        carpool: { enabled: true, seats: 3 },
        pools: { gemini: { mode: "calibrated", weekly: { remainingPct: 92, resetAt: trueResetAt, budgetUsd: 2600, customBudgetUsd: true } } },
      },
      { configDir: fx.configDir, nowMs: t0, allTurns: turns, detectAccount: false }
    );
    const calTrunc = calibrateQuota(
      {
        source: "clipboard_ocr",
        pools: { gemini: { mode: "calibrated", weekly: { remainingPct: 90, resetAt: truncatedResetAt1 } } },
      },
      { configDir: fx.configDir, nowMs: t1, allTurns: turns, detectAccount: false }
    );
    assert.equal(
      calTrunc.config.pools.gemini.weekly.resetAt.slice(0, 10),
      "2026-12-19",
      `truncated OCR weekly resetAt must heal to 2026-12-19, got ${calTrunc.config.pools.gemini.weekly.resetAt}`
    );

    // 3. Historical ledger entries already corrupted with missing-days resetAt are still healed in per_span!
    const histPath = path.join(fx.configDir, "calibration_history.jsonl");
    fs.appendFileSync(
      histPath,
      `${JSON.stringify({
        costBasis: QUOTA_COST_BASIS,
        capturedAt: new Date(t2).toISOString(),
        planTier: "ultra",
        source: "clipboard_ocr",
        pools: { gemini: { weekly: { remainingPct: 87, resetAt: "2026-12-14T21:18:00.000Z" } } },
      })}\n`,
      "utf8"
    );
    const pools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs: t2 + 60_000, detectAccount: false });
    const gem = pools.find((p) => p.id === "gemini");
    assert.equal(gem.carpool.observedIntervals, 3, "missing-days historical OCR snapshot must be healed and counted in per_span");
  } finally {
    fx.cleanup();
  }
});

test("Carpool passive 5h teammate excess drop propagates into weekly remainingPct & teammatesSharePct", () => {
  const fx = createTempFixture();
  try {
    const tWeekly = Date.parse("2026-12-14T14:00:00Z");
    const t5hPassive = Date.parse("2026-12-15T02:30:00Z");
    const nowMs = Date.parse("2026-12-15T03:00:00Z");
    const weeklyResetAt = "2026-12-19T21:30:00.000Z";
    const fiveHourResetAt = "2026-12-15T05:00:00.000Z"; // cycle started 2026-12-15T00:00Z (strictly after tWeekly)

    // Local spent $5 in 5h (1% of $500 5h budget), but official 5h dropped 11% (100% -> 89%) => 10% excess 5h teammate burn!
    // Ratio weekly/5h = 2500 / 500 = 5.0 => inferred weekly teammate drop = 10% / 5.0 = 2.0%!
    const turns = [
      {
        model: "gemini-4-hydrogen-high",
        createdAtMs: Date.parse("2026-12-15T01:00:00Z"),
        inputTokens: 0,
        outputTokens: 416_667, // $5.00
        cacheReadTokens: 0,
        totalTokens: 416_667,
      },
    ];

    calibrateQuota(
      {
        planTier: "ultra",
        carpool: { enabled: true, seats: 3 },
        pools: {
          gemini: {
            mode: "calibrated",
            fiveHour: { remainingPct: 100, resetAt: "2026-12-14T19:00:00.000Z", budgetUsd: 500, customBudgetUsd: true },
            weekly: { remainingPct: 85, resetAt: weeklyResetAt, budgetUsd: 2500, customBudgetUsd: true },
          },
        },
      },
      { configDir: fx.configDir, nowMs: tWeekly, allTurns: turns, detectAccount: false }
    );
    calibrateQuota(
      {
        source: "swarm_models_passive",
        pools: {
          gemini: {
            mode: "calibrated",
            fiveHour: { remainingPct: 89, resetAt: fiveHourResetAt, anchorAt: new Date(t5hPassive).toISOString() },
          },
        },
      },
      { configDir: fx.configDir, nowMs: t5hPassive, allTurns: turns, detectAccount: false }
    );

    const pools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs, detectAccount: false });
    const gem = pools.find((p) => p.id === "gemini");
    // Local weekly drop = $5 / $2500 = 0.2%; inferred teammate weekly drop = 10% / 5 = 2.0% => 85 - 0.2 - 2.0 = 82.8%
    assert.equal(gem.weekly.inferredTeammateDropPct, 2, `expected inferredTeammateDropPct=2, got ${gem.weekly.inferredTeammateDropPct}`);
    assert.ok(gem.weekly.remainingPct <= 83.0 && gem.weekly.remainingPct >= 82.6, `expected weekly remainingPct ~82.8, got ${gem.weekly.remainingPct}`);
    assert.ok(gem.carpool.teammatesSharePct >= 16.5, `teammatesSharePct must include inferred 5h burn, got ${gem.carpool.teammatesSharePct}`);

    // Control: when carpool is disabled, passive 5h never mutates weekly remainingPct
    calibrateQuota({ carpool: { enabled: false } }, { configDir: fx.configDir, nowMs: nowMs + 1000, allTurns: turns, detectAccount: false });
    const soloPools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs: nowMs + 2000, detectAccount: false });
    const soloGem = soloPools.find((p) => p.id === "gemini");
    assert.equal(soloGem.weekly.inferredTeammateDropPct, undefined);
    assert.equal(soloGem.weekly.remainingPct, 84.8);
  } finally {
    fx.cleanup();
  }
});

test("Carpool per_span small-interval guard, active anchorAt fallback, natural_reset archive truncation & OCR cycleStart stability", () => {
  const fx = createTempFixture();
  try {
    const cycleStartMs = Date.parse("2026-12-05T10:00:00Z");
    const resetAt = new Date(cycleStartMs + 7 * 86400_000).toISOString();
    const s1 = Date.parse("2026-12-07T10:00:00Z");
    const s2 = Date.parse("2026-12-08T10:00:00Z");
    const s3 = Date.parse("2026-12-09T10:00:00Z");

    // 3 small 1% drops where local only spent $10 each (0.4% of $2500 budget < 70% share threshold)
    // Old bug: 1.0 - 0.4 = 0.6 < 0.8 => falsely credited 1.0% x 3 = 3.0% local instead of 1.2%!
    const mkTurn = (tsMs, usd) => ({
      model: "gemini-4-hydrogen-high",
      createdAtMs: tsMs,
      inputTokens: 0,
      outputTokens: Math.round((usd / 12) * 1_000_000),
      cacheReadTokens: 0,
      totalTokens: Math.round((usd / 12) * 1_000_000),
    });
    const turns = [
      mkTurn(Date.parse("2026-12-06T12:00:00Z"), 10),
      mkTurn(Date.parse("2026-12-07T18:00:00Z"), 10),
      mkTurn(Date.parse("2026-12-08T18:00:00Z"), 10),
      // Post-reset new cycle turn ($500 = 20%) AFTER 2026-12-12T10:00Z
      mkTurn(Date.parse("2026-12-12T18:00:00Z"), 500),
    ];

    calibrateQuota(
      {
        planTier: "ultra",
        carpool: { enabled: true, seats: 3 },
        pools: { gemini: { mode: "calibrated", weekly: { remainingPct: 99, resetAt, budgetUsd: 2500, customBudgetUsd: true } } },
      },
      { configDir: fx.configDir, nowMs: s1, allTurns: turns, detectAccount: false }
    );
    calibrateQuota(
      { pools: { gemini: { mode: "calibrated", weekly: { remainingPct: 98, resetAt } } } },
      { configDir: fx.configDir, nowMs: s2, allTurns: turns, detectAccount: false }
    );
    // Test active anchorAt fallback: skipHistory=true for s3 (still must be included via poolConfig.weekly.anchorAt!)
    calibrateQuota(
      { pools: { gemini: { mode: "calibrated", weekly: { remainingPct: 97, resetAt } } } },
      { configDir: fx.configDir, nowMs: s3, allTurns: turns, detectAccount: false, skipHistory: true }
    );

    const pools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs: s3 + 60_000, detectAccount: false });
    const gem = pools.find((p) => p.id === "gemini");
    assert.equal(gem.carpool.observedIntervals, 3, "active anchorAt must be included in per_span even when skipHistory=true");
    assert.ok(
      gem.carpool.localSharePct <= 1.3 && gem.carpool.localSharePct >= 1.1,
      `small 1% intervals with 0.4% local spend must NOT inflate to 3.0%, got ${gem.carpool.localSharePct}`
    );
    assert.ok(gem.carpool.teammatesSharePct >= 1.7, `teammatesSharePct should reflect ~1.8%, got ${gem.carpool.teammatesSharePct}`);

    // Natural reset calibrated 12h AFTER resetAt must truncate archived cycle spend at resetAt (NOT include post-reset $500!)
    const postResetCalMs = Date.parse("2026-12-12T22:00:00Z");
    const nextResetAt = "2026-12-19T10:00:00.000Z";
    const postReset = calibrateQuota(
      { pools: { gemini: { mode: "calibrated", weekly: { remainingPct: 80, resetAt: nextResetAt } } } },
      { configDir: fx.configDir, nowMs: postResetCalMs, allTurns: turns, detectAccount: false }
    );
    const archived = postReset.config.carpool.pools.gemini.previousCycles[0];
    assert.equal(archived.reason, "natural_reset");
    assert.equal(archived.endedAt, resetAt, "archived natural_reset cycle must end at prevWeekly.resetAt, not nowMs");
    assert.ok(
      archived.localQuotaCostUsd <= 31,
      `archived cycle must NOT include post-reset $500 turn, got $${archived.localQuotaCostUsd}`
    );
    assert.ok(
      archived.localSharePct <= archived.accountUsedPct,
      `archived localSharePct (${archived.localSharePct}) must never exceed accountUsedPct (${archived.accountUsedPct})`
    );

    // OCR minute-truncation jitter (+35m on resetAt) must NOT slide natural_reset cycleStartAt forward
    const jitterResetAt = "2026-12-19T10:35:00.000Z";
    calibrateQuota(
      { pools: { gemini: { mode: "calibrated", weekly: { remainingPct: 79, resetAt: jitterResetAt } } } },
      { configDir: fx.configDir, nowMs: postResetCalMs + 3600_000, allTurns: turns, detectAccount: false }
    );
    const afterJitter = computeQuotaPools(turns, { configDir: fx.configDir, nowMs: postResetCalMs + 3660_000, detectAccount: false });
    assert.equal(
      afterJitter.find((p) => p.id === "gemini").carpool.cycleStartAt,
      "2026-12-12T10:00:00.000Z",
      "OCR +35m resetAt jitter must not push natural_reset cycleStartAt forward"
    );
  } finally {
    fx.cleanup();
  }
});

test("Carpool WLS 28-day weekly fallback, tiny-span upper spike filter, and UI split-freshness guards", () => {
  const fx = createTempFixture();
  try {
    const nowMs = Date.parse("2026-12-25T10:00:00Z");
    const mkWeeklySpan = (daysAgo, dp, implied) => {
      const toMs = nowMs - daysAgo * 86400_000;
      const fromMs = toMs - 3600_000;
      const resetAt = new Date(toMs + 2 * 86400_000).toISOString();
      const qUsd = (implied * dp) / 100;
      return {
        capturedAt: new Date(toMs).toISOString(),
        capturedAtMs: toMs,
        planTier: "ultra",
        costBasis: QUOTA_COST_BASIS,
        pools: { gemini: { weekly: { remainingPct: 100 - dp, resetAt } } },
        spans: {
          gemini: {
            weekly: {
              fromAt: new Date(fromMs).toISOString(),
              toAt: new Date(toMs).toISOString(),
              resetAt,
              fromRemainingPct: 100,
              toRemainingPct: 100 - dp,
              deltaPct: dp,
              spanCostUsd: qUsd,
              spanQuotaCostUsd: qUsd,
            },
          },
        },
      };
    };

    // 1. Tiny-span (dp=1%) upper quantization spike ($1123 vs ~$560 peers) is skipped in carpool WLS
    const hist5h = [
      { ...mkWeeklySpan(1, 5, 560), pools: { gemini: { fiveHour: { remainingPct: 95, resetAt: new Date(nowMs - 86400_000 + 3600_000).toISOString() } } }, spans: { gemini: { fiveHour: { fromAt: new Date(nowMs - 86400_000 - 3600_000).toISOString(), toAt: new Date(nowMs - 86400_000).toISOString(), resetAt: new Date(nowMs - 86400_000 + 3600_000).toISOString(), fromRemainingPct: 100, toRemainingPct: 95, deltaPct: 5, spanCostUsd: 28, spanQuotaCostUsd: 28 } } } },
      { ...mkWeeklySpan(2, 5, 580), pools: { gemini: { fiveHour: { remainingPct: 95, resetAt: new Date(nowMs - 2 * 86400_000 + 3600_000).toISOString() } } }, spans: { gemini: { fiveHour: { fromAt: new Date(nowMs - 2 * 86400_000 - 3600_000).toISOString(), toAt: new Date(nowMs - 2 * 86400_000).toISOString(), resetAt: new Date(nowMs - 2 * 86400_000 + 3600_000).toISOString(), fromRemainingPct: 100, toRemainingPct: 95, deltaPct: 5, spanCostUsd: 29, spanQuotaCostUsd: 29 } } } },
      { ...mkWeeklySpan(0.5, 1, 1123), pools: { gemini: { fiveHour: { remainingPct: 99, resetAt: new Date(nowMs - 43200_000 + 3600_000).toISOString() } } }, spans: { gemini: { fiveHour: { fromAt: new Date(nowMs - 43200_000 - 3600_000).toISOString(), toAt: new Date(nowMs - 43200_000).toISOString(), resetAt: new Date(nowMs - 43200_000 + 3600_000).toISOString(), fromRemainingPct: 100, toRemainingPct: 99, deltaPct: 1, spanCostUsd: 11.23, spanQuotaCostUsd: 11.23 } } } },
    ];
    const wls5h = computeEwlsBudgetUsd(hist5h, {
      planTier: "ultra",
      poolId: "gemini",
      winKey: "fiveHour",
      nowMs,
      tierBudgetUsd: 455,
      carpoolEnabled: true,
      includeDiagnostics: true,
    });
    assert.equal(wls5h.sampleCount, 2, "tiny 1% $1123 quantization spike must be excluded from carpool 5h WLS");
    assert.ok(wls5h.budgetUsd < 580, `excluding 1% $1123 spike must keep 5h budget < $580, got ${wls5h.budgetUsd}`);
    assert.ok(wls5h.rmsePct < 0.9, `RMSE must stay tight without 1% spike, got ${wls5h.rmsePct}`);

    // 2. 28-day weekly fallback prevents cliff collapse when 14d window only has <6% clean spans
    const histPath = path.join(fx.configDir, "calibration_history.jsonl");
    const recs = [
      mkWeeklySpan(17, 14, 2650), // 17d ago (outside 14d, inside 28d)
      mkWeeklySpan(2, 3, 2600),   // 2d ago (only 3% < 6% alone!)
      mkWeeklySpan(1, 4, 800),    // teammate-contaminated
    ];
    fs.writeFileSync(histPath, `${recs.map((r) => JSON.stringify(r)).join("\n")}\n`, "utf8");
    calibrateQuota(
      {
        planTier: "ultra",
        carpool: { enabled: true, seats: 3 },
        pools: { gemini: { mode: "calibrated", weekly: { remainingPct: 90, resetAt: new Date(nowMs + 4 * 86400_000).toISOString() } } },
      },
      { configDir: fx.configDir, nowMs, allTurns: [{ model: "gemini-4-hydrogen-high", createdAtMs: nowMs - 1000, inputTokens: 100, outputTokens: 100, cacheReadTokens: 0, totalTokens: 200 }], detectAccount: false, skipHistory: true }
    );
    const pools = computeQuotaPools(
      [{ model: "gemini-4-hydrogen-high", createdAtMs: nowMs - 1000, inputTokens: 100, outputTokens: 100, cacheReadTokens: 0, totalTokens: 200 }],
      { configDir: fx.configDir, nowMs: nowMs + 5000, detectAccount: false }
    );
    const gem = pools.find((p) => p.id === "gemini");
    assert.equal(gem.weekly.budgetSource, "learned");
    assert.ok(gem.weekly.budgetUsd > 2200, `28d carpool weekly fallback must prevent collapse to $1110 preset, got ${gem.weekly.budgetUsd}`);

    // 3. UI split-freshness & 5h->weekly inferred teammate drop tooltip regression guards
    const modalJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "modal-app.js"), "utf8");
    const petJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet-rig.js"), "utf8");
    const dashHtml = fs.readFileSync(path.join(PROJECT_ROOT, "plugin", "mcp", "dashboard.html"), "utf8");
    assert.ok(modalJs.includes("showSplitFreshness"), "modal-app.js must show split 5h vs weekly freshness");
    assert.ok(modalJs.includes("inferredTeammateDropPct"), "modal-app.js must display 5h-inferred teammate drop in tooltip");
    assert.ok(petJs.includes("showSplitFreshness"), "pet-rig.js must show split 5h vs weekly freshness");
    assert.ok(dashHtml.includes("showSplitFreshness"), "rebuilt dashboard.html must include split freshness");
  } finally {
    fx.cleanup();
  }
});

test("Carpool circadian teammate burn model projects both 5h & 7d progress, handles 5h rollover & avoids overnight/passive double-counting", () => {
  const fx = createTempFixture();
  try {
    // Use fixed UTC+8 (tzOffsetMin = 480) for deterministic weekday/weekend/overnight verification.
    // 2026-12-14 is Monday, 2026-12-15 is Tuesday, 2026-12-16 is Wednesday.
    const mkSpan = (winKey, fromIso, toIso, fromRem, toRem, localUsd, resetIso) => ({
      capturedAt: toIso,
      capturedAtMs: Date.parse(toIso),
      costBasis: QUOTA_COST_BASIS,
      planTier: "ultra",
      pools: { gemini: { [winKey]: { remainingPct: toRem, resetAt: resetIso } } },
      spans: {
        gemini: {
          [winKey]: {
            fromAt: fromIso,
            toAt: toIso,
            resetAt: resetIso,
            fromRemainingPct: fromRem,
            toRemainingPct: toRem,
            deltaPct: Number((fromRem - toRem).toFixed(1)),
            spanCostUsd: localUsd,
            spanQuotaCostUsd: localUsd,
          },
        },
      },
    });

    // Historical ledger: teammates active weekday afternoons (13:00-17:00 BJT = 05:00-09:00Z, ~2.5 pp5h/h)
    // and completely asleep overnight (00:00-08:00 BJT = 16:00-00:00Z, 0% drop).
    const weeklyReset = "2026-12-19T22:00:00.000Z";
    const history = [
      // Mon 12-14 13:00-16:00 BJT (3h): 5h dropped 10% (local $10 = 2% of $500 => teammate 8% = 2.67 pp5h/h)
      mkSpan("fiveHour", "2026-12-14T05:00:00.000Z", "2026-12-14T08:00:00.000Z", 100, 90, 10, "2026-12-14T10:00:00.000Z"),
      // Mon->Tue overnight 23:00-08:00 BJT (9h): weekly dropped 0% (local $0 => teammate 0 pp5h/h)
      mkSpan("weekly", "2026-12-14T15:00:00.000Z", "2026-12-15T00:00:00.000Z", 90, 90, 0, weeklyReset),
      // Tue 12-15 13:00-17:00 BJT (4h): 5h dropped 12% (local $10 = 2% => teammate 10% = 2.50 pp5h/h)
      mkSpan("fiveHour", "2026-12-15T05:00:00.000Z", "2026-12-15T09:00:00.000Z", 100, 88, 10, "2026-12-15T10:00:00.000Z"),
      // Tue->Wed overnight 22:00-08:00 BJT (10h): weekly dropped 0%
      mkSpan("weekly", "2026-12-15T14:00:00.000Z", "2026-12-16T00:00:00.000Z", 85, 85, 0, weeklyReset),
    ];

    const evalNow = Date.parse("2026-12-16T09:00:00.000Z"); // Wed 17:00 BJT
    const model = fitCarpoolTeammateBurnModel(history, {
      poolId: "gemini",
      planTier: "ultra",
      nowMs: evalNow,
      fiveHourBudgetUsd: 500,
      weeklyBudgetUsd: 2500,
      tzOffsetMin: 480,
    });
    assert.equal(model.active, true, "model must activate with >=2 confirmed weekday teammate spans");
    assert.ok(model.rates[2] >= 1.5, `weekday 12-18 rate should be >=1.5 pp5h/h, got ${model.rates[2]}`);
    assert.equal(model.rates[0], 0, `weekday 00-08 overnight rate must stay 0.00 pp5h/h, got ${model.rates[0]}`);

    // Sparse / single-burst pool gate (<2 spans with >=1.5 pp5h) must remain inactive
    const sparseModel = fitCarpoolTeammateBurnModel([history[0], history[1]], {
      poolId: "gemini",
      planTier: "ultra",
      nowMs: evalNow,
      fiveHourBudgetUsd: 500,
      weeklyBudgetUsd: 2500,
      tzOffsetMin: 480,
    });
    assert.equal(sparseModel.active, false, "single positive span must NOT activate teammate projection");

    // Write history & calibrate at Wed 13:00 BJT (05:00Z): 5h=95% (resets 08:00Z), 7d=80%
    const histPath = path.join(fx.configDir, "calibration_history.jsonl");
    fs.writeFileSync(histPath, `${history.map((r) => JSON.stringify(r)).join("\n")}\n`, "utf8");
    const anchorMs = Date.parse("2026-12-16T05:00:00.000Z"); // Wed 13:00 BJT
    calibrateQuota(
      {
        planTier: "ultra",
        carpool: { enabled: true, seats: 3 },
        pools: {
          gemini: {
            mode: "calibrated",
            fiveHour: { remainingPct: 95, resetAt: "2026-12-16T08:00:00.000Z", budgetUsd: 500, customBudgetUsd: true },
            weekly: { remainingPct: 80, resetAt: weeklyReset, budgetUsd: 2500, customBudgetUsd: true },
          },
        },
      },
      { configDir: fx.configDir, nowMs: anchorMs, detectAccount: false, skipHistory: true }
    );

    // Local spend: $25 at 14:30 BJT (06:30Z) => local 5h drop = 5.0%, local 7d drop = 1.0%
    const turns = [
      {
        model: "gemini-4-hydrogen-high",
        createdAtMs: Date.parse("2026-12-16T06:30:00.000Z"),
        inputTokens: 0,
        outputTokens: Math.round((25 / 12) * 1_000_000),
        cacheReadTokens: 0,
        totalTokens: Math.round((25 / 12) * 1_000_000),
      },
    ];

    // 1. Mid-afternoon (15:30 BJT = 07:30Z, 2.5h after anchor): BOTH 5h and 7d advance with teammate projection,
    // while localSharePct stays pure local (1.0%)!
    const midAfternoonMs = Date.parse("2026-12-16T07:30:00.000Z");
    const poolsMid = computeQuotaPools(turns, {
      configDir: fx.configDir,
      nowMs: midAfternoonMs,
      detectAccount: false,
      tzOffsetMin: 480,
    });
    const gemMid = poolsMid.find((p) => p.id === "gemini");
    assert.ok(gemMid.fiveHour.projectedTeammateDropPct >= 3.5, `5h must project teammate drop over 2.5h afternoon, got ${gemMid.fiveHour.projectedTeammateDropPct}`);
    assert.ok(gemMid.fiveHour.remainingPct < 87, `5h remaining must drop below local-only 90%, got ${gemMid.fiveHour.remainingPct}`);
    assert.ok(gemMid.weekly.projectedTeammateDropPct >= 0.7, `7d must project teammate drop over 2.5h afternoon, got ${gemMid.weekly.projectedTeammateDropPct}`);
    assert.ok(gemMid.weekly.remainingPct < 78.5, `7d remaining must drop below local-only 79.0%, got ${gemMid.weekly.remainingPct}`);
    assert.equal(gemMid.carpool.localSharePct, 1, `localSharePct must stay pure local 1.0%, got ${gemMid.carpool.localSharePct}`);
    assert.ok(gemMid.carpool.teammatesSharePct > 20.5, `teammatesSharePct must advance with projected teammate burn, got ${gemMid.carpool.teammatesSharePct}`);

    // 2. Carpool 5h auto-reset rollover during active afternoon (17:30 BJT = 09:30Z, 1.5h AFTER 08:00Z reset, 0 local turns since reset):
    // Must NOT freeze at 100% waitingForFirstTurn while teammates are burning afternoon quota!
    const postResetAfternoonMs = Date.parse("2026-12-16T09:30:00.000Z");
    const poolsRoll = computeQuotaPools(turns, {
      configDir: fx.configDir,
      nowMs: postResetAfternoonMs,
      detectAccount: false,
      tzOffsetMin: 480,
    });
    const gemRoll = poolsRoll.find((p) => p.id === "gemini");
    assert.equal(gemRoll.fiveHour.waitingForFirstTurn, false, "active afternoon carpool 5h rollover must not freeze in waitingForFirstTurn");
    assert.ok(gemRoll.fiveHour.projectedTeammateDropPct >= 2.0, `rolled-over 5h must project afternoon teammate burn, got ${gemRoll.fiveHour.projectedTeammateDropPct}`);
    assert.ok(gemRoll.fiveHour.remainingPct <= 98, `rolled-over 5h remaining must drop below 100%, got ${gemRoll.fiveHour.remainingPct}`);

    // 3. Passive 5h observation at 07:00Z (15:00 BJT) showing 0% teammate excess must prevent retroactive projection over [05:00Z, 07:00Z]!
    fs.appendFileSync(
      histPath,
      `${JSON.stringify({
        costBasis: QUOTA_COST_BASIS,
        capturedAt: "2026-12-16T07:00:00.000Z",
        capturedAtMs: Date.parse("2026-12-16T07:00:00.000Z"),
        planTier: "ultra",
        source: "swarm_models_passive",
        pools: { gemini: { fiveHour: { remainingPct: 90, resetAt: "2026-12-16T08:00:00.000Z" } } },
      })}\n`,
      "utf8"
    );
    const poolsWithObs = computeQuotaPools(turns, {
      configDir: fx.configDir,
      nowMs: midAfternoonMs, // 07:30Z => only 0.5h unobserved tail [07:00Z, 07:30Z] instead of 2.5h!
      detectAccount: false,
      tzOffsetMin: 480,
    });
    const gemWithObs = poolsWithObs.find((p) => p.id === "gemini");
    assert.ok(
      (gemWithObs.weekly.projectedTeammateDropPct || 0) < gemMid.weekly.projectedTeammateDropPct,
      `passive 5h observation at 07:00Z must limit weekly projection to [07:00Z..07:30Z] tail (${gemWithObs.weekly.projectedTeammateDropPct} < ${gemMid.weekly.projectedTeammateDropPct})`
    );

    // 4. Solo mode control: disabling carpool must completely disable teammate projection on both 5h and 7d
    calibrateQuota({ carpool: { enabled: false } }, { configDir: fx.configDir, nowMs: anchorMs + 1000, detectAccount: false, skipHistory: true });
    const soloPools = computeQuotaPools(turns, {
      configDir: fx.configDir,
      nowMs: midAfternoonMs,
      detectAccount: false,
      tzOffsetMin: 480,
    });
    const soloGem = soloPools.find((p) => p.id === "gemini");
    assert.equal(soloGem.fiveHour.projectedTeammateDropPct, undefined);
    assert.equal(soloGem.weekly.projectedTeammateDropPct, undefined);
    assert.equal(soloGem.fiveHour.remainingPct, 90);
    assert.equal(soloGem.weekly.remainingPct, 79);

    // 5. UI regression guards for projectedTeammateDropPct transparency
    const modalJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "modal-app.js"), "utf8");
    const petJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet-rig.js"), "utf8");
    const dashHtml = fs.readFileSync(path.join(PROJECT_ROOT, "plugin", "mcp", "dashboard.html"), "utf8");
    assert.ok(modalJs.includes("projectedTeammateDropPct"), "modal-app.js must surface projectedTeammateDropPct");
    assert.ok(petJs.includes("projectedTeammateDropPct"), "pet-rig.js must surface projectedTeammateDropPct");
    assert.ok(dashHtml.includes("projectedTeammateDropPct"), "rebuilt dashboard.html must surface projectedTeammateDropPct");
  } finally {
    fx.cleanup();
  }
});

test("Countdown & quota alignment: carpool phase-locked 5h rollover, 7d interval intersection, idle 100% placeholder, uncovered 7d gap complement, passive Claude 5h & actualCalibratedAt UI", async () => {
  const fx = createTempFixture();
  try {
    const histPath = path.join(fx.configDir, "calibration_history.jsonl");
    const weeklyTrueResetIso = "2026-12-19T22:13:22.000Z";
    const prevWeekResetIso = "2026-12-12T22:13:22.000Z";
    const history = [];

    // 1. Seed previous week minute-precision (<24h) weekly observation + current week floor-hour observations
    history.push({
      costBasis: QUOTA_COST_BASIS,
      capturedAt: "2026-12-12T13:29:22.000Z",
      capturedAtMs: Date.parse("2026-12-12T13:29:22.000Z"),
      planTier: "ultra",
      source: "clipboard_ocr",
      pools: { gemini: { weekly: { remainingPct: 33, resetAt: prevWeekResetIso } } },
    });
    // Floor-hour observations during current week (View Usage truncated 1d 17h 47m -> 1d 17h -> 21:25:59Z)
    const floorObs = [
      ["2026-12-15T11:00:02.000Z", "2026-12-19T22:00:02.000Z", 76],
      ["2026-12-16T00:04:29.000Z", "2026-12-19T22:04:29.000Z", 76],
      ["2026-12-17T10:42:21.000Z", "2026-12-19T21:42:21.000Z", 45],
      ["2026-12-18T04:25:59.000Z", "2026-12-19T21:25:59.000Z", 40],
    ];
    for (const [cap, resAt, rem] of floorObs) {
      history.push({
        costBasis: QUOTA_COST_BASIS,
        capturedAt: cap,
        capturedAtMs: Date.parse(cap),
        planTier: "ultra",
        source: "clipboard_ocr",
        pools: { gemini: { weekly: { remainingPct: rem, resetAt: resAt } } },
      });
    }
    // Seed 3 days of weekday afternoon teammate burn (~2.0 pp5h/h) + overnight 0% spans
    for (const day of ["2026-12-15", "2026-12-16", "2026-12-17"]) {
      const fromNight = `${day}T16:00:00.000Z`; // 00:00 BJT
      const toNight = `${day}T23:50:00.000Z`;   // 07:50 BJT
      history.push({
        costBasis: QUOTA_COST_BASIS,
        capturedAt: toNight,
        capturedAtMs: Date.parse(toNight),
        planTier: "ultra",
        source: "clipboard_ocr",
        pools: { gemini: { fiveHour: { remainingPct: 100, resetAt: new Date(Date.parse(toNight) + 5 * 3600_000).toISOString() } } },
        spans: { gemini: { fiveHour: { fromAt: fromNight, toAt: toNight, deltaPct: 0, spanQuotaCostUsd: 0 } } },
      });
      const fromAft = `${day}T04:00:00.000Z`;   // 12:00 BJT
      const toAft = `${day}T08:00:00.000Z`;     // 16:00 BJT
      history.push({
        costBasis: QUOTA_COST_BASIS,
        capturedAt: toAft,
        capturedAtMs: Date.parse(toAft),
        planTier: "ultra",
        source: "clipboard_ocr",
        pools: { gemini: { fiveHour: { remainingPct: 92, resetAt: `${day}T09:00:00.000Z` } } },
        spans: { gemini: { fiveHour: { fromAt: fromAft, toAt: toAft, deltaPct: 8, spanQuotaCostUsd: 0 } } },
      });
    }
    fs.writeFileSync(histPath, `${history.map((r) => JSON.stringify(r)).join("\n")}\n`, "utf8");

    // A. Pure unit check on refineWeeklyResetMsFromHistory:
    // A1: With previous cycle <24h carry -> snaps to exact 22:13:22Z (0m error vs -47.4m raw OCR!)
    const refinedWithCarry = refineWeeklyResetMsFromHistory({
      rawResetMs: Date.parse("2026-12-19T21:25:59.000Z"),
      rawAnchorMs: Date.parse("2026-12-18T04:25:59.000Z"),
      remainingPct: 40,
      historyEntries: history,
      poolId: "gemini",
      planTier: "ultra",
    });
    assert.equal(refinedWithCarry, Date.parse(weeklyTrueResetIso), "must snap to exact previous cycle + 7d when inside floor-hour intersection");

    // A2: Without previous cycle carry -> interval intersection [22:04:29Z, 22:25:59Z] midpoint (~22:15Z, <=2m err vs -47.4m raw!)
    const refinedNoCarry = refineWeeklyResetMsFromHistory({
      rawResetMs: Date.parse("2026-12-19T21:25:59.000Z"),
      rawAnchorMs: Date.parse("2026-12-18T04:25:59.000Z"),
      remainingPct: 40,
      historyEntries: history.slice(1),
      poolId: "gemini",
      planTier: "ultra",
    });
    assert.ok(
      Math.abs(refinedNoCarry - Date.parse(weeklyTrueResetIso)) <= 3 * 60_000,
      `interval intersection without prior carry must narrow to <=3m, got ${((refinedNoCarry - Date.parse(weeklyTrueResetIso)) / 60000).toFixed(1)}m`
    );

    // B. Calibrate Gemini active + Claude 100% idle placeholder at 12-18 04:25:59Z (12:25:59 BJT)
    const calMs = Date.parse("2026-12-18T04:25:59.000Z");
    calibrateQuota(
      {
        planTier: "ultra",
        carpool: { enabled: true, seats: 3, warnThresholdPct: 33.3 },
        source: "clipboard_ocr",
        pools: {
          gemini: {
            mode: "calibrated",
            fiveHour: { remainingPct: 87, resetAt: "2026-12-18T05:09:59.000Z", budgetUsd: 500, customBudgetUsd: true },
            weekly: { remainingPct: 40, resetAt: "2026-12-19T21:25:59.000Z", budgetUsd: 2500, customBudgetUsd: true },
          },
          claudeGpt: {
            mode: "calibrated",
            fiveHour: { remainingPct: 100, resetAt: "2026-12-18T09:25:59.000Z", budgetUsd: 30, customBudgetUsd: true },
            weekly: { remainingPct: 100, resetAt: "2026-12-25T04:25:59.000Z", budgetUsd: 60, customBudgetUsd: true },
          },
        },
      },
      { configDir: fx.configDir, nowMs: calMs, detectAccount: false, skipHistory: true }
    );

    // Local Gemini turn arrives 31m AFTER 05:09:59Z expiry (05:41:22Z) — previously shifted resetAt +31m late to 10:41:22Z!
    const localTurns = [
      {
        model: "gemini-4-hydrogen-high",
        createdAtMs: Date.parse("2026-12-18T05:41:22.000Z"),
        inputTokens: 0,
        outputTokens: Math.round((25 / 12) * 1_000_000),
        cacheReadTokens: 0,
        totalTokens: Math.round((25 / 12) * 1_000_000),
      },
    ];
    const checkNowMs = Date.parse("2026-12-18T08:00:00.000Z"); // 16:00 BJT
    const pools = computeQuotaPools(localTurns, {
      configDir: fx.configDir,
      nowMs: checkNowMs,
      detectAccount: false,
      tzOffsetMin: 480,
    });
    const gem = pools.find((p) => p.id === "gemini");
    const claude = pools.find((p) => p.id === "claudeGpt");

    // B1: Gemini 5h stays phase-locked to 05:09:59Z + 5h = 10:09:59Z ("2h 9m"), NOT 10:41:22Z ("2h 41m")!
    assert.equal(gem.fiveHour.resetAt, "2026-12-18T10:09:59.000Z", "active carpool 5h rollover must preserve server +5h phase even after late first local turn");
    assert.equal(gem.fiveHour.resetInText, "2h 9m");
    assert.equal(gem.fiveHour.actualCalibratedAt, "2026-12-18T04:25:59.000Z", "actualCalibratedAt must preserve real OCR timestamp for truthful UI freshness");
    assert.equal(gem.fiveHour.calibratedAt, "2026-12-18T05:09:59.000Z", "cycle calibratedAt must start at exact rollover boundary");

    // B2: Gemini 7d snaps to refined 22:13:22Z ("1d 14h" at 08:00Z) instead of truncated 21:25:59Z ("1d 13h")!
    assert.equal(gem.weekly.resetAt, weeklyTrueResetIso);
    assert.equal(gem.weekly.resetInText, "1d 14h");

    // B3: Claude+GPT idle 100% placeholders must NOT count down phantom timers ("1h 25m" / "6d 20h")!
    assert.equal(claude.fiveHour.waitingForFirstTurn, true);
    assert.equal(claude.fiveHour.resetInText, "5h 0m");
    assert.equal(claude.weekly.waitingForFirstTurn, true);
    assert.equal(claude.weekly.resetInText, "7d 0h");

    // B4: First Claude turn after idle wakes both 5h and 7d cleanly anchored to tFirst!
    const claudeTurnMs = Date.parse("2026-12-18T06:30:00.000Z");
    const poolsAfterClaude = computeQuotaPools(
      [
        ...localTurns,
        {
          model: "claude-opus-5-5-high",
          createdAtMs: claudeTurnMs,
          inputTokens: 0,
          outputTokens: 60_000,
          cacheReadTokens: 0,
          totalTokens: 60_000,
          costUsd: 1.5,
        },
      ],
      { configDir: fx.configDir, nowMs: checkNowMs, detectAccount: false, tzOffsetMin: 480 }
    );
    const claudeActive = poolsAfterClaude.find((p) => p.id === "claudeGpt");
    assert.equal(claudeActive.fiveHour.waitingForFirstTurn, false);
    assert.equal(claudeActive.fiveHour.resetAt, new Date(claudeTurnMs + 5 * 3600_000).toISOString());
    assert.equal(claudeActive.weekly.waitingForFirstTurn, false);
    assert.equal(claudeActive.weekly.resetAt, new Date(claudeTurnMs + 7 * 86400_000).toISOString());

    // C. Uncovered-gap complement for 7d carpool projection:
    // Add a passive 5h observation at 08:00Z covering ONLY [05:10Z, 08:00Z] (new 5h cycle, 0% excess) ->
    // earlier uncovered gap [04:26Z, 05:10Z] must STILL be projected (not wiped out by latestObservedMs = 08:00Z)!
    const poolsBeforeObs = computeQuotaPools(localTurns, {
      configDir: fx.configDir,
      nowMs: Date.parse("2026-12-18T09:00:00.000Z"), // 17:00 BJT
      detectAccount: false,
      tzOffsetMin: 480,
    });
    fs.appendFileSync(
      histPath,
      `${JSON.stringify({
        costBasis: QUOTA_COST_BASIS,
        capturedAt: "2026-12-18T08:00:00.000Z",
        capturedAtMs: Date.parse("2026-12-18T08:00:00.000Z"),
        planTier: "ultra",
        source: "swarm_models_passive",
        pools: { gemini: { fiveHour: { remainingPct: 95, resetAt: "2026-12-18T10:10:00.000Z" } } },
      })}\n`,
      "utf8"
    );
    const poolsWithPartialObs = computeQuotaPools(localTurns, {
      configDir: fx.configDir,
      nowMs: Date.parse("2026-12-18T09:00:00.000Z"),
      detectAccount: false,
      tzOffsetMin: 480,
    });
    const gemFull = poolsBeforeObs.find((p) => p.id === "gemini");
    const gemPartial = poolsWithPartialObs.find((p) => p.id === "gemini");
    assert.ok(
      gemPartial.weekly.projectedTeammateDropPct > 0 &&
        gemPartial.weekly.projectedTeammateDropPct < gemFull.weekly.projectedTeammateDropPct,
      `uncovered gaps [04:26..05:10] + [08:00..09:00] must still project (>0 and < full): got partial=${gemPartial.weekly.projectedTeammateDropPct}, full=${gemFull.weekly.projectedTeammateDropPct}`
    );

    // D. Passive Claude+GPT 5h extraction from swarm(models) & idle 100% spam suppression
    const tSwarm = Date.parse("2026-12-18T06:00:00.000Z");
    const convId = "conv-swarm-claude-5h";
    const convDir = path.join(fx.antigravityDir, "brain", convId, ".system_generated", "logs");
    fs.mkdirSync(convDir, { recursive: true });
    const swarmPayload = JSON.stringify({
      models: ["gemini-4-carbon-high", "claude-opus-5-5-high"],
      quotas: {
        "gemini-4-carbon-high": { quota_remaining: "92%", quota_resets: "2026-12-18T10:10:00Z" },
        "claude-opus-5-5-high": { quota_remaining: "74%", quota_resets: "2026-12-18T09:40:00Z" },
      },
    });
    fs.writeFileSync(
      path.join(convDir, "transcript.jsonl"),
      `${JSON.stringify({
        type: "GENERIC",
        created_at: new Date(tSwarm).toISOString(),
        content: `Completed At: ${new Date(tSwarm).toISOString()}\n${swarmPayload}`,
      })}\n`,
      "utf8"
    );
    clearTelemetryCache();
    const snapSwarm = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      forceRefresh: true,
    });
    assert.equal(snapSwarm.latestSwarmClaude5hQuota?.remainingPct, 74);
    assert.equal(snapSwarm.latestSwarmClaude5hQuota?.resetAt, "2026-12-18T09:40:00.000Z");
    // Idle 100% -> 100% must be skipped to prevent history spam
    assert.equal(
      tryApplyPassiveClaude5hAnchor(
        fx.configDir,
        { capturedAtMs: tSwarm, remainingPct: 100, resetAt: "2026-12-18T10:55:00.000Z" },
        [],
        { nowMs: tSwarm + 10_000, detectAccount: false }
      ),
      false
    );
    // Active drop (74%) must apply cleanly
    assert.equal(
      tryApplyPassiveClaude5hAnchor(fx.configDir, snapSwarm.latestSwarmClaude5hQuota, [], {
        nowMs: tSwarm + 10_000,
        detectAccount: false,
      }),
      true
    );

    // E. UI & MCP bundle regression guards for truthful actualCalibratedAt freshness
    const modalJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "modal-app.js"), "utf8");
    const petJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet-rig.js"), "utf8");
    const dashHtml = fs.readFileSync(path.join(PROJECT_ROOT, "plugin", "mcp", "dashboard.html"), "utf8");
    assert.ok(modalJs.includes("actualCalibratedAt"), "modal-app.js must use actualCalibratedAt for freshness");
    assert.ok(petJs.includes("actualCalibratedAt"), "pet-rig.js must use actualCalibratedAt for freshness");
    assert.ok(dashHtml.includes("actualCalibratedAt"), "rebuilt dashboard.html must include actualCalibratedAt");
  } finally {
    fx.cleanup();
  }
});

test("P0 mgy read-only calibration sync: 8-decimal precision, account matching & 6-minute weekly reset debounce", () => {
  const fx = createTempFixture();
  try {
    const email = "pilot@example.com";
    const storagePath = path.join(fx.configDir, "app_storage.json");
    fs.writeFileSync(storagePath, JSON.stringify({ "agy.onboarding.lastLoginUsername": email }), "utf8");
    const acct = detectActiveAntigravityAccount({ appStoragePath: storagePath });
    assert.ok(acct?.accountKey, "must derive sha256 accountKey from app_storage.json");

    const t0 = Date.parse("2026-12-19T04:45:00.000Z");
    const g5Reset = Date.parse("2026-12-19T06:41:19.000Z");
    const g7Reset = Date.parse("2026-12-19T22:13:47.000Z");
    const mgyPath = path.join(fx.configDir, "mgy_quota_calibration.json");
    fs.writeFileSync(
      mgyPath,
      JSON.stringify({
        version: 1,
        entries: {
          [`${email}|gemini_5h`]: { last_reset_ms: g5Reset, last_fraction: 0.7999191 },
          [`${email}|gemini_weekly`]: { last_reset_ms: g7Reset, last_fraction: 0.3190515 },
          [`${email}|claude_5h`]: { last_fraction: 1 },
          [`${email}|claude_weekly`]: { last_fraction: 1 },
          ["other@example.com|gemini_5h"]: { last_reset_ms: g5Reset, last_fraction: 0.05 },
        },
      }),
      "utf8"
    );
    fs.utimesSync(mgyPath, t0 / 1000, t0 / 1000);

    // 1. Account mismatch must return null (strict isolation)
    assert.equal(readMgyCalibrationFile(mgyPath, { nowMs: t0 + 10_000, accountKey: "deadbeef1234" }), null);

    // 2. Account match returns 4 pools with 0.1% precision and idle ready Claude
    const parsed = readMgyCalibrationFile(mgyPath, { nowMs: t0 + 10_000, accountKey: acct.accountKey });
    assert.equal(parsed.pools.gemini.fiveHour.remainingPct, 80);
    assert.equal(parsed.pools.gemini.weekly.remainingPct, 31.9);
    assert.equal(parsed.pools.gemini.weekly.resetAt, new Date(g7Reset).toISOString());
    assert.equal(parsed.pools.claudeGpt.fiveHour.idleReady, true);

    // 3. computeQuotaPools auto-applies mgy_passive with exact resetAt and trustMeta.mode === "mgy_live_sync"
    const pools1 = computeQuotaPools([], {
      configDir: fx.configDir,
      nowMs: t0 + 20_000,
      appStoragePath: storagePath,
      mgyCalibrationPath: mgyPath,
    });
    const gem1 = pools1.find((p) => p.id === "gemini");
    assert.equal(gem1.sourceMode, "calibrated");
    assert.equal(gem1.fiveHour.remainingPct, 80);
    assert.equal(gem1.weekly.remainingPct, 31.9);
    assert.equal(gem1.weekly.resetAt, new Date(g7Reset).toISOString());
    assert.equal(gem1.trustMeta.mode, "mgy_live_sync");

    // 4a. Upgrading hour-floored OCR (-48m) to exact-second mgy resetAt must NOT be falsely held back
    const dOcrUpgrade = evaluateWeeklyResetDebounce("gemini", g7Reset, g7Reset - 48 * 60_000, t0 + 30_000, {});
    assert.equal(dOcrUpgrade.allow, true);
    assert.equal(dOcrUpgrade.pending, false);

    // 4b. 6-minute early weekly reset debounce: shard flap (+7d while 17h early) must be held at t+1m and rollback cleanly
    const earlyResetMs = g7Reset + 7 * 86400_000;
    const pendMap = {};
    const d1 = evaluateWeeklyResetDebounce("gemini", earlyResetMs, g7Reset, t0 + 60_000, pendMap);
    assert.equal(d1.allow, false);
    assert.equal(d1.pending, true);
    const d2 = evaluateWeeklyResetDebounce("gemini", earlyResetMs, g7Reset, t0 + 4 * 60_000, pendMap);
    assert.equal(d2.allow, false);
    assert.equal(d2.pending, true);
    // Rollback to original cycle clears pending cleanly
    const dRollback = evaluateWeeklyResetDebounce("gemini", g7Reset, g7Reset, t0 + 5 * 60_000, pendMap);
    assert.equal(dRollback.allow, true);
    assert.equal(dRollback.rolledBack, true);
    assert.equal(pendMap.gemini, undefined);
    // Persistent early reset >=6m confirms bonusReset
    evaluateWeeklyResetDebounce("gemini", earlyResetMs, g7Reset, t0 + 10 * 60_000, pendMap);
    const dConfirm = evaluateWeeklyResetDebounce("gemini", earlyResetMs, g7Reset, t0 + 17 * 60_000, pendMap);
    assert.equal(dConfirm.allow, true);
    assert.equal(dConfirm.bonusResetConfirmed, true);
  } finally {
    fx.cleanup();
  }
});

test("P1 pace cursor, 15m sudden drop / carpool teammate spike anomaly & pet auto-tightest mode", () => {
  const fx = createTempFixture();
  try {
    const nowMs = Date.parse("2026-12-19T06:00:00.000Z");
    // 1. Pace cursor calculation
    const paceAhead = computeWindowPace(
      { remainingPct: 80, resetAt: new Date(nowMs + 2 * 3600_000).toISOString() },
      5 * 3600_000,
      nowMs,
      "5小时"
    );
    assert.equal(paceAhead.expectedRemainingPct, 40);
    assert.equal(paceAhead.deltaPct, 40);
    assert.equal(paceAhead.status, "ahead");

    const paceFast = computeWindowPace(
      { remainingPct: 20, resetAt: new Date(nowMs + 4 * 3600_000).toISOString() },
      5 * 3600_000,
      nowMs,
      "5小时"
    );
    assert.equal(paceFast.expectedRemainingPct, 80);
    assert.equal(paceFast.deltaPct, -60);
    assert.equal(paceFast.status, "fast");

    assert.equal(computeWindowPace({ remainingPct: 100, waitingForFirstTurn: true, resetAt: new Date(nowMs + 3600_000).toISOString() }, 5 * 3600_000, nowMs), null);

    // 2. 15-minute sudden drop & carpool teammate spike anomaly detection
    const reset5h = new Date(nowMs + 3 * 3600_000).toISOString();
    const reset7d = new Date(nowMs + 24 * 3600_000).toISOString();
    const basePool = {
      id: "gemini",
      name: "Gemini Models",
      sourceMode: "calibrated",
      carpool: { enabled: true, seats: 3 },
      fiveHour: { remainingPct: 85, resetAt: reset5h, usedCostUsd: 10, budgetUsd: 500 },
      weekly: { remainingPct: 50, resetAt: reset7d, usedCostUsd: 100, budgetUsd: 2500 },
    };
    const ev1 = evaluateQuotaDropAnomaly([basePool], {}, { nowMs });
    assert.equal(ev1.anomalies.length, 0);

    // 5 minutes later: 5h drops 15pp (85->70) while local spent $5 (1pp) => 14pp teammate spike!
    // Weekly drops 16pp (50->34) while local spent $5 (0.2pp) => sudden drop + teammate spike!
    const spikedPool = {
      ...basePool,
      fiveHour: { remainingPct: 70, resetAt: reset5h, usedCostUsd: 15, budgetUsd: 500 },
      weekly: { remainingPct: 34, resetAt: reset7d, usedCostUsd: 105, budgetUsd: 2500 },
      bonusReset: {
        confirmedAt: new Date(nowMs + 5 * 60_000).toISOString(),
        prevResetAt: reset7d,
        newResetAt: new Date(nowMs + 7 * 86400_000).toISOString(),
      },
    };
    const ev2 = evaluateQuotaDropAnomaly([spikedPool], ev1.nextState, { nowMs: nowMs + 5 * 60_000 });
    assert.equal(ev2.triggeredAnomalies.length, 2);
    assert.equal(ev2.triggeredAnomalies[0].cause, "teammate_spike");
    assert.ok(ev2.triggeredAnomalies[0].message.includes("车友"));
    assert.equal(ev2.triggeredBonusResets.length, 1);

    // Cooldown prevents duplicate firing 2m later
    const ev3 = evaluateQuotaDropAnomaly([spikedPool], ev2.nextState, { nowMs: nowMs + 7 * 60_000 });
    assert.equal(ev3.triggeredAnomalies.length, 0);
    assert.equal(ev3.triggeredBonusResets.length, 0);

    // 3. Auto-tightest pool resolution + petSettings persistence
    const savedSettings = savePetSettings({ pillAutoTightest: true }, fx.configDir);
    assert.equal(savedSettings.pillAutoTightest, true);
    assert.equal(loadPetSettings(fx.configDir).pillAutoTightest, true);
    const tight = resolveTightestQuotaPool([
      { id: "gemini", sourceMode: "calibrated", fiveHour: { remainingPct: 60 }, weekly: { remainingPct: 40 } },
      { id: "claudeGpt", sourceMode: "calibrated", fiveHour: { remainingPct: 12 }, weekly: { remainingPct: 55 } },
    ]);
    assert.equal(tight.poolId, "claudeGpt");
    assert.equal(tight.window, "5h");
    assert.equal(tight.remainingPct, 12);
  } finally {
    fx.cleanup();
  }
});

test("P2 monthly plan ROI, models.dev dynamic pricing 3-layer merge & session cache miss streak diagnostics", async () => {
  const fx = createTempFixture();
  try {
    // 1. Monthly Plan ROI (Ultra 20x = $200/mo, whole account + carpool per-seat)
    const roi = computeMonthlyPlanRoi({
      thisMonthCostUsd: 1200,
      planTier: "ultra",
      carpoolEnabled: true,
      carpoolSeats: 3,
    });
    assert.equal(roi.planLabel, "Ultra 20x");
    assert.equal(roi.planMonthlyUsd, 200);
    assert.equal(roi.seatMonthlyUsd, 66.67);
    assert.equal(roi.roiMultiple, 6);
    assert.equal(roi.seatRoiMultiple, 18);

    // 2. models.dev dynamic pricing catalog parsing & 3-layer precedence
    const mockCatalog = {
      google: {
        models: {
          "gemini-2.5-pro-preview": { cost: { input: 1.25, output: 10.0, cache_read: 0.31 } },
          "gemini-4-neon": { cost: { input: 99.0, output: 99.0, cache_read: 9.9 } }, // must NOT override calibrated DEFAULT_PRICING_TABLE
        },
      },
      anthropic: {
        models: {
          "claude-sonnet-4-8": { cost: { input: 3.5, output: 17.5, cache_read: 0.35 } },
        },
      },
    };
    const parsedCat = parseModelsDevCatalog(mockCatalog);
    assert.equal(parsedCat["gemini-2.5-pro-preview"].input, 1.25);
    assert.equal(parsedCat["claude-sonnet-4-8"].output, 17.5);

    const syncRes = await syncDynamicPricingCatalog(fx.configDir, {
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => mockCatalog }),
    });
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.count, 3);

    const mergedTable = loadPricingTable(fx.configDir);
    assert.equal(mergedTable["gemini-2.5-pro-preview"].input, 1.25, "new upstream model must be priced from dynamic cache");
    assert.equal(mergedTable["gemini-4-neon"].input, DEFAULT_PRICING_TABLE["gemini-4-neon"].input, "built-in calibrated Antigravity rates must win over dynamic cache");

    // Layer 3: user pricing.json wins over both
    fs.writeFileSync(path.join(fx.configDir, "pricing.json"), JSON.stringify({ "gemini-2.5-pro-preview": { input: 2.0, output: 12.0, cacheRead: 0.2 } }), "utf8");
    const userTable = loadPricingTable(fx.configDir);
    assert.equal(userTable["gemini-2.5-pro-preview"].input, 2.0);

    // 3. Session-level Prompt Cache Miss Streak diagnostics
    const tBase = Date.parse("2026-12-19T02:00:00.000Z");
    const diagTurns = [
      // Session A: warm turn -> 3 consecutive cold misses -> self-recovered on turn 5
      { rootConversationId: "sess-a", rootTitle: "Build pipeline", model: "gemini-4-neon-high", createdAtMs: tBase, inputTokens: 30_000, cacheReadTokens: 0, outputTokens: 500, costUsd: 0.08 },
      { rootConversationId: "sess-a", rootTitle: "Build pipeline", model: "gemini-4-neon-high", createdAtMs: tBase + 10_000, inputTokens: 35_000, cacheReadTokens: 2_000, outputTokens: 500, costUsd: 0.10 },
      { rootConversationId: "sess-a", rootTitle: "Build pipeline", model: "gemini-4-neon-high", createdAtMs: tBase + 20_000, inputTokens: 40_000, cacheReadTokens: 3_000, outputTokens: 500, costUsd: 0.11 },
      { rootConversationId: "sess-a", rootTitle: "Build pipeline", model: "gemini-4-neon-high", createdAtMs: tBase + 30_000, inputTokens: 45_000, cacheReadTokens: 1_000, outputTokens: 500, costUsd: 0.12 },
      { rootConversationId: "sess-a", rootTitle: "Build pipeline", model: "gemini-4-neon-high", createdAtMs: tBase + 40_000, inputTokens: 2_000, cacheReadTokens: 45_000, outputTokens: 500, costUsd: 0.02 },
      // Session B: warm turn -> 2 consecutive misses -> still ongoing
      { rootConversationId: "sess-b", rootTitle: "Cache buster", model: "claude-opus-5-5-high", createdAtMs: tBase + 50_000, inputTokens: 25_000, cacheReadTokens: 0, outputTokens: 500, costUsd: 0.14 },
      { rootConversationId: "sess-b", rootTitle: "Cache buster", model: "claude-opus-5-5-high", createdAtMs: tBase + 60_000, inputTokens: 30_000, cacheReadTokens: 0, outputTokens: 500, costUsd: 0.16 },
      { rootConversationId: "sess-b", rootTitle: "Cache buster", model: "claude-opus-5-5-high", createdAtMs: tBase + 70_000, inputTokens: 35_000, cacheReadTokens: 1_000, outputTokens: 500, costUsd: 0.19 },
    ];
    const diag = buildCacheMissDiagnostics(diagTurns, { pricingTable: DEFAULT_PRICING_TABLE });
    assert.equal(diag.totalEpisodes, 2);
    assert.equal(diag.ongoingCount, 1);
    assert.equal(diag.selfRecoveredCount, 1);
    assert.ok(diag.totalWastedUsd > 0.4, `expected meaningful wastedUsd, got ${diag.totalWastedUsd}`);
    assert.equal(diag.worstSessions[0].conversationId, "sess-b", "ongoing episode must sort first");
    assert.equal(diag.worstSessions[0].ongoing, true);
    assert.equal(diag.worstSessions[1].conversationId, "sess-a");
    assert.equal(diag.worstSessions[1].selfRecovered, true);
    assert.equal(diag.worstSessions[1].streakLen, 3);
  } finally {
    fx.cleanup();
  }
});

test("mgy comparison improvements: CHECKPOINT step_type=23 usage, cacheCreationTokens u[4], gemini-4-helium & tiered-xhigh catalog/pricing, and display vs quota_v3 pricing decoupling", async () => {
  const fx = createTempFixture();
  try {
    clearTelemetryCache();
    clearConvDbCache();

    // 1. Model catalog & display-name inference for gemini-4-helium and shorthand display names
    assert.equal(resolveModelInfo("gemini-4-helium").displayName, "Gemini 4 Helium");
    assert.equal(resolveModelInfo("gemini-4-helium").poolId, "gemini");
    assert.equal(resolveModelInfo("gemini-4-helium-high").displayName, "Gemini 4 Helium (High)");
    assert.equal(resolveModelInfo("gemini-4-hydrogen-tiered-xhigh").displayName, "Gemini 4 Hydrogen (Tiered XHigh)");
    assert.equal(inferModelIdFromDisplayName("Gemini Helium (Medium)"), "gemini-4-helium");
    assert.equal(inferModelIdFromDisplayName("Gemini 4 Helium (High)"), "gemini-4-helium");
    assert.equal(inferModelIdFromDisplayName("Gemini Hydrogen (High)"), "gemini-4-hydrogen");

    // 2. Built-in DEFAULT_PRICING_TABLE covers gemini-4-helium and gemini-4-hydrogen-tiered-xhigh
    const heliumEst = estimateCallCost(
      { model: "gemini-4-helium-high", inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 500_000 },
      DEFAULT_PRICING_TABLE
    );
    assert.equal(heliumEst.priced, true);
    assert.equal(heliumEst.matchedPrefix, "gemini-4-helium");
    assert.ok(Math.abs(heliumEst.costUsd - (2.0 + 1.2 + 0.1)) < 1e-6);

    const tieredXhighEst = estimateCallCost(
      { model: "gemini-4-hydrogen-tiered-xhigh", inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 1_000_000 },
      DEFAULT_PRICING_TABLE
    );
    assert.equal(tieredXhighEst.priced, true);
    assert.equal(tieredXhighEst.matchedPrefix, "gemini-4-hydrogen-tiered-xhigh");
    assert.ok(Math.abs(tieredXhighEst.costUsd - (1.0 + 0.6 + 0.1)) < 1e-6);

    // 3. Display pricing (models.dev wins + orchestrator/tiered alias sync) vs quota_v3 pricing (DEFAULT wins)
    writeDynamicPricingCache(fx.configDir, {
      "gemini-4-neon": { input: 3.0, output: 15.0, cacheRead: 0.15 },
      "gemini-4-carbon": { input: 4.0, output: 20.0, cacheRead: 0.2 },
      "gemini-4-hydrogen": { input: 1.5, output: 7.5, cacheRead: 0.075 },
      "claude-opus-5.5": { input: 4.0, output: 20.0, cacheRead: 0.2, cacheCreation: 5.0 },
    });

    const quotaTable = loadPricingTable(fx.configDir);
    const displayTable = loadDisplayPricingTable(fx.configDir);

    // quota_v3 table MUST keep empirically calibrated DEFAULT_PRICING_TABLE rates
    assert.equal(quotaTable["gemini-4-neon"].input, DEFAULT_PRICING_TABLE["gemini-4-neon"].input);
    assert.equal(quotaTable["gemini-4-carbon"].input, DEFAULT_PRICING_TABLE["gemini-4-carbon"].input);

    // display table MUST adopt models.dev live API rates + keep aliases synced
    assert.equal(displayTable["gemini-4-neon"].input, 3.0);
    assert.equal(displayTable["gemini-4-neon"].cacheRead, 0.15);
    assert.equal(displayTable["gemini-pro-orchestrator-neon"].input, 3.0);
    assert.equal(displayTable["gemini-pro-orchestrator-carbon"].input, 4.0);
    assert.equal(displayTable["gemini-pro-orchestrator"].input, 4.0);
    assert.equal(displayTable["gemini-4-hydrogen-tiered-xhigh"].input, 0.75);
    assert.equal(displayTable["gemini-4-hydrogen-tiered-high"].cacheRead, 0.0375);
    assert.equal(displayTable["gemini-4-hydrogen-tiered-medium"].input, 0.5625);

    // dot/dash version normalization + cacheCreation billing
    const opusDotNorm = estimateCallCost(
      { model: "claude-opus-5-5-high", inputTokens: 100_000, cacheCreationTokens: 200_000, outputTokens: 50_000, cacheReadTokens: 500_000 },
      { "claude-opus-5.5": { input: 4.0, output: 20.0, cacheRead: 0.2, cacheCreation: 5.0 } }
    );
    assert.equal(opusDotNorm.priced, true);
    assert.ok(Math.abs(opusDotNorm.costUsd - (0.4 + 1.0 + 1.0 + 0.1)) < 1e-6);

    // quota_v3 cost remains independent of display table
    const qTurn = {
      model: "gemini-4-carbon-high",
      effortTier: "high",
      inputTokens: 100_000,
      cacheCreationTokens: 50_000,
      cacheReadTokens: 1_000_000,
      outputTokens: 10_000,
    };
    const qCost = getTurnQuotaCostUsd(qTurn, "gemini", quotaTable);
    const expectedQBase = (100_000 * 6.25 + 50_000 * 6.25 + 1_000_000 * 0.625 * 0.5 + 10_000 * 50.0) / 1_000_000;
    assert.ok(Math.abs(qCost - expectedQBase * 0.8) < 1e-6);

    // 4. STEP_CHECKPOINT (step_type = 23) metadata.f9 parsing, responseId dedup, u[4] cacheCreationTokens, & fork dedup
    const convA = "11111111-2222-3333-4444-555555555555";
    const convB = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const t0Sec = Math.floor(Date.parse("2026-12-19T03:00:00.000Z") / 1000);

    const buildUsageProto = ({ inp, cc = 0, out, cr, think = 0, textOut = out, respId = "" }) => {
      const parts = [];
      if (inp > 0) parts.push(pbFieldVarint(2, inp));
      if (out > 0) parts.push(pbFieldVarint(3, out));
      if (cc > 0) parts.push(pbFieldVarint(4, cc));
      if (cr > 0) parts.push(pbFieldVarint(5, cr));
      if (think > 0) parts.push(pbFieldVarint(9, think));
      if (textOut > 0) parts.push(pbFieldVarint(10, textOut));
      if (respId) parts.push(pbFieldBytes(11, Buffer.from(respId, "utf8")));
      return Buffer.concat(parts);
    };
    const buildGmWithUsage = ({ model, displayName, usageBuf }) => {
      const inner = Buffer.concat([
        pbFieldBytes(4, usageBuf),
        pbFieldBytes(19, Buffer.from(model, "utf8")),
        pbFieldBytes(21, Buffer.from(displayName, "utf8")),
      ]);
      return pbFieldBytes(1, inner);
    };
    const buildCpMeta = (epochSec, usageBuf) =>
      Buffer.concat([encodeStep15Timestamp(1, epochSec), pbFieldBytes(9, usageBuf)]);

    const gm1Buf = buildGmWithUsage({
      model: "gemini-4-neon",
      displayName: "Gemini 4 Neon (Medium)",
      usageBuf: buildUsageProto({ inp: 1000, cc: 200, out: 300, cr: 4000, think: 100, textOut: 200, respId: "resp-gm-1" }),
    });
    const gm2Buf = buildGmWithUsage({
      model: "gemini-4-helium",
      displayName: "Gemini Helium (High)",
      usageBuf: buildUsageProto({ inp: 2000, out: 500, cr: 8000, think: 200, textOut: 300, respId: "resp-gm-2" }),
    });
    const cpUniqueMeta = buildCpMeta(
      t0Sec + 30,
      buildUsageProto({ inp: 5000, out: 1500, cr: 100_000, think: 500, textOut: 1000, respId: "resp-cp-1" })
    );
    // Duplicate responseId matching gm1 must be skipped
    const cpDupMeta = buildCpMeta(
      t0Sec + 40,
      buildUsageProto({ inp: 1000, out: 300, cr: 4000, respId: "resp-gm-1" })
    );

    const writeDb = (convId, includeGm2) => {
      const dbPath = path.join(fx.antigravityDir, "conversations", `${convId}.db`);
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      `);
      db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(0, gm1Buf);
      if (includeGm2) {
        db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(1, gm2Buf);
      }
      db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(1, 15, encodeStep15Timestamp(1, t0Sec));
      db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(2, 23, cpUniqueMeta);
      db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(3, 23, cpDupMeta);
      if (includeGm2) {
        db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(4, 15, encodeStep15Timestamp(1, t0Sec + 60));
      }
      db.close();
      return dbPath;
    };

    const dbPathA = writeDb(convA, true);
    // Transcript for convA has 2 PLANNER_RESPONSE turns with distinct tools — checkpoint in middle must NOT shift alignment
    const trDirA = path.join(fx.brainDir, convA, ".system_generated", "logs");
    fs.mkdirSync(trDirA, { recursive: true });
    fs.writeFileSync(
      path.join(trDirA, "transcript.jsonl"),
      [
        JSON.stringify({ type: "PLANNER_RESPONSE", created_at: new Date(t0Sec * 1000).toISOString(), step_index: 1, model: "gemini-4-neon", tool_calls: [{ name: "tool_first" }] }),
        JSON.stringify({ type: "PLANNER_RESPONSE", created_at: new Date((t0Sec + 60) * 1000).toISOString(), step_index: 4, model: "gemini-4-helium", tool_calls: [{ name: "tool_second" }] }),
      ].join("\n") + "\n",
      "utf8"
    );

    // Forked convB shares gm1 and cpUniqueMeta (earlier birthtime vs later birthtime)
    const dbPathB = writeDb(convB, false);
    const oldTime = new Date(t0Sec * 1000);
    const newTime = new Date((t0Sec + 120) * 1000);
    fs.utimesSync(dbPathA, oldTime, oldTime);
    fs.utimesSync(dbPathB, newTime, newTime);

    const parsedA = readConversationDbCalls(dbPathA);
    assert.equal(parsedA.calls.length, 3, "should include 2 gen_metadata + 1 unique checkpoint (dup skipped)");
    assert.equal(parsedA.calls[0].cacheCreationTokens, 200);
    assert.equal(parsedA.calls[0].totalTokens, 1000 + 200 + 300 + 4000);
    assert.equal(parsedA.calls[1].isCheckpoint, true);
    assert.equal(parsedA.calls[1].model, "gemini-4-neon", "checkpoint inherits preceding call model");
    assert.equal(parsedA.calls[1].totalTokens, 5000 + 1500 + 100_000);
    assert.equal(parsedA.calls[2].model, "gemini-4-helium");

    const snap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      timeZone: "UTC",
      nowMs: (t0Sec + 300) * 1000,
    });
    // convB cloned gm1 + cpUniqueMeta -> both deduped by blobHash, leaving exactly 3 turns total
    assert.equal(snap.allTurns.length, 3, "forked checkpoint & gen_metadata must both dedup across DBs");
    const nonCpTurns = snap.allTurns.filter((t) => !t.isCheckpoint);
    const cpTurns = snap.allTurns.filter((t) => t.isCheckpoint);
    assert.equal(cpTurns.length, 1);
    assert.deepEqual(nonCpTurns[0].tools, ["tool_first"]);
    assert.deepEqual(nonCpTurns[1].tools, ["tool_second"]);
    assert.equal(nonCpTurns[0].cacheCreationTokens, 200);
    // Display cost on snap uses dynamic display pricing (gemini-4-neon: $3/$15/$0.15)
    const expectedCpDisplayCost = (5000 * 3.0 + 1500 * 15.0 + 100_000 * 0.15) / 1_000_000;
    assert.ok(Math.abs(cpTurns[0].costUsd - expectedCpDisplayCost) < 1e-6);
  } finally {
    fx.cleanup();
    clearTelemetryCache();
    clearConvDbCache();
  }
});

test("v3.5.0: Windows 11 compatibility — platform helpers, atomic EPERM retry, Win paths/skills/commands, dropzone guard & cross-platform installer", async () => {
  // 1. Case-insensitive path normalization & containment on win32
  assert.equal(
    normalizePathKey("C:\\Users\\Wulp\\Proj", "win32"),
    normalizePathKey("c:\\users\\wulp\\proj", "win32")
  );
  assert.equal(isSameResolvedPath("C:\\Work\\App", "c:\\work\\app", "win32"), true);
  assert.equal(isPathInsideDir("c:\\Users\\Wulp\\brain\\sess-1", "C:\\Users\\Wulp\\brain", { platform: "win32" }), true);
  assert.equal(isPathInsideDir("C:\\Users\\Wulp\\brain", "C:\\Users\\Wulp\\brain", { strict: true, platform: "win32" }), false);
  assert.equal(isPathInsideDir("C:\\Users\\Wulp\\brain", "C:\\Users\\Wulp\\brain", { strict: false, platform: "win32" }), true);
  assert.equal(isPathInsideDir("C:\\Users\\Wulp\\other\\sess-1", "C:\\Users\\Wulp\\brain", { platform: "win32" }), false);
  assert.equal(isPathInsideDir("D:\\Users\\Wulp\\brain\\sess-1", "C:\\Users\\Wulp\\brain", { platform: "win32" }), false);

  // 2. writeFileAtomicSync EPERM/EBUSY retry + Windows copy fallback
  const tmpAtomicDir = fs.mkdtempSync(path.join(os.tmpdir(), "gemipulse-win-atomic-"));
  try {
    const destA = path.join(tmpAtomicDir, "retry.json");
    let renameAttempts = 0;
    const mockFsRetry = {
      mkdirSync: fs.mkdirSync,
      writeFileSync: fs.writeFileSync,
      copyFileSync: fs.copyFileSync,
      unlinkSync: fs.unlinkSync,
      renameSync(src, dst) {
        renameAttempts += 1;
        if (renameAttempts <= 2) {
          const e = new Error("busy");
          e.code = renameAttempts === 1 ? "EPERM" : "EBUSY";
          throw e;
        }
        fs.renameSync(src, dst);
      },
    };
    writeFileAtomicSync(destA, '{"ok":true}\n', {
      encoding: "utf8",
      platform: "win32",
      retryDelaysMs: [1, 1, 1],
      fsImpl: mockFsRetry,
    });
    assert.equal(renameAttempts, 3);
    assert.equal(fs.readFileSync(destA, "utf8"), '{"ok":true}\n');

    const destB = path.join(tmpAtomicDir, "fallback.json");
    const mockFsAlwaysBusy = {
      mkdirSync: fs.mkdirSync,
      writeFileSync: fs.writeFileSync,
      copyFileSync: fs.copyFileSync,
      unlinkSync: fs.unlinkSync,
      renameSync() {
        const e = new Error("locked");
        e.code = "EPERM";
        throw e;
      },
    };
    writeFileAtomicSync(destB, '{"fallback":1}\n', {
      encoding: "utf8",
      platform: "win32",
      retryDelaysMs: [1],
      fsImpl: mockFsAlwaysBusy,
    });
    assert.equal(fs.readFileSync(destB, "utf8"), '{"fallback":1}\n');
    const leftovers = fs.readdirSync(tmpAtomicDir).filter((n) => n.includes(".tmp."));
    assert.equal(leftovers.length, 0, "temp file cleaned up after Windows fallback");
  } finally {
    fs.rmSync(tmpAtomicDir, { recursive: true, force: true });
  }

  // 3. Multi-platform app_storage.json path resolution & Windows account detection
  const winStoragePaths = resolveAntigravityAppStoragePaths({
    platform: "win32",
    env: { APPDATA: "C:\\Users\\wulp\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\wulp\\AppData\\Local" },
    homedir: "C:\\Users\\wulp",
  });
  assert.deepEqual(winStoragePaths, [
    "C:\\Users\\wulp\\AppData\\Roaming\\Antigravity\\app_storage.json",
    "C:\\Users\\wulp\\AppData\\Local\\Antigravity\\app_storage.json",
  ]);
  const macStoragePaths = resolveAntigravityAppStoragePaths({ platform: "darwin", homedir: "/Users/wulp" });
  assert.equal(macStoragePaths[0], "/Users/wulp/Library/Application Support/Antigravity/app_storage.json");

  const tmpAppDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gemipulse-win-appdata-"));
  try {
    const agyDir = path.join(tmpAppDataRoot, "Antigravity");
    fs.mkdirSync(agyDir, { recursive: true });
    fs.writeFileSync(
      path.join(agyDir, "app_storage.json"),
      JSON.stringify({ "agy.onboarding.lastLoginUsername": "winuser@example.com" }),
      "utf8"
    );
    const detected = detectActiveAntigravityAccount({
      platform: "win32",
      env: { APPDATA: tmpAppDataRoot, LOCALAPPDATA: tmpAppDataRoot },
      homedir: tmpAppDataRoot,
    });
    // On POSIX host path.win32.join mixes separators; test direct explicit path fallback as well
    if (process.platform === "win32") {
      assert.equal(detected?.accountLabel, "win***er@example.com");
    } else {
      const explicitDetected = detectActiveAntigravityAccount({
        appStoragePath: path.join(agyDir, "app_storage.json"),
      });
      assert.equal(explicitDetected?.accountLabel, "win***er@example.com");
    }
  } finally {
    fs.rmSync(tmpAppDataRoot, { recursive: true, force: true });
  }

  // 4. revealPathInFileManager Windows explorer.exe exit-1 tolerance vs ENOENT error
  const revealCalls = [];
  const winRevealOk = await revealPathInFileManager("C:\\Users\\wulp\\brain\\s1", {
    platform: "win32",
    execFileFn(cmd, args, cb) {
      revealCalls.push({ cmd, args });
      const err = new Error("Command failed");
      err.code = 1; // explorer.exe frequently exits 1 even when opening succeeds
      cb(err);
    },
  });
  assert.equal(winRevealOk.ok, true);
  assert.equal(winRevealOk.fileManager, "Explorer");
  assert.equal(revealCalls[0].cmd, "explorer.exe");
  assert.equal(revealCalls[0].args[0], "/select,C:\\Users\\wulp\\brain\\s1");
  await assert.rejects(
    revealPathInFileManager("C:\\Users\\wulp\\brain\\s1", {
      platform: "win32",
      execFileFn(_cmd, _args, cb) {
        const err = new Error("spawn ENOENT");
        err.code = "ENOENT";
        cb(err);
      },
    }),
    /ENOENT/
  );
  assert.equal(getFileManagerLabel("win32"), "文件资源管理器");
  assert.equal(getFileManagerLabel("darwin"), "Finder");
  assert.ok(resolveOverlayBinaryPath("/tmp/bin", "win32").endsWith("gemipulse-pet.exe"));
  const winCaps = getPlatformCapabilities(path.join(os.tmpdir(), "nonexistent-bin-dir"), "win32");
  assert.equal(winCaps.isWindows, true);
  assert.equal(winCaps.shortcutMod, "Ctrl+");
  assert.equal(winCaps.desktopPetPlanned, true);

  // 5. Dropzone Windows protected system & credential paths blocked
  assert.equal(isBlockedDropPath("C:\\Windows\\System32\\config\\SAM", { platform: "win32", homedir: "C:\\Users\\wulp" }), true);
  assert.equal(
    isBlockedDropPath("C:\\Users\\wulp\\AppData\\Roaming\\Microsoft\\Protect\\S-1-5", {
      platform: "win32",
      env: { APPDATA: "C:\\Users\\wulp\\AppData\\Roaming" },
      homedir: "C:\\Users\\wulp",
    }),
    true
  );
  assert.equal(isBlockedDropPath("C:\\Users\\wulp\\Documents\\screenshot.png", { platform: "win32", homedir: "C:\\Users\\wulp" }), false);

  // 6. Windows workspace URIs, backslash SKILL.md paths & Windows command paths in telemetry
  clearTelemetryCache();
  clearConvDbCache();
  const fx = createTempFixture();
  try {
    const tNow = Date.UTC(2026, 11, 19, 10, 0, 0);
    const db = new DatabaseSync(fx.dbPath);
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT "",
        step_count INTEGER NOT NULL DEFAULT 0,
        workspace_uris TEXT NOT NULL DEFAULT "",
        last_modified_time DATETIME NOT NULL,
        status TEXT NOT NULL DEFAULT "",
        source TEXT NOT NULL DEFAULT "",
        agent_name TEXT NOT NULL DEFAULT "",
        parent_conversation_id TEXT NOT NULL DEFAULT "",
        nesting_depth INTEGER NOT NULL DEFAULT 0,
        not_fully_idle NUMERIC NOT NULL DEFAULT 0,
        killed NUMERIC NOT NULL DEFAULT 0,
        last_user_input_time DATETIME NOT NULL DEFAULT ""
      );
      INSERT INTO conversation_summaries (conversation_id, title, workspace_uris, last_modified_time, source)
      VALUES
        ('conv-win-uri', 'Win URI Session', '["file:///C%3A/Users/wulp/win-project-alpha"]', '2026-12-19T10:00:00Z', 'antigravity-app'),
        ('conv-win-raw', 'Win Raw Path Session', '["C:\\\\Users\\\\wulp\\\\win-project-beta"]', '2026-12-19T10:01:00Z', 'antigravity-ide');
    `);
    db.close();

    const makeTranscript = (convId, lines) => {
      const logDir = path.join(fx.brainDir, convId, ".system_generated", "logs");
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(path.join(logDir, "transcript.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf8");
    };

    makeTranscript("conv-win-uri", [
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: new Date(tNow).toISOString(),
        model: "gemini-4-neon-xhigh",
        usage: { input_tokens: 1000, output_tokens: 200, cache_read_tokens: 3000 },
        tool_calls: [
          { name: "read_file", args: { Path: "C:\\Users\\wulp\\.gemini\\config\\skills\\win-deploy-skill\\SKILL.md" } },
          { name: "run_command", args: { CommandLine: "\"C:\\Program Files\\nodejs\\node.exe\" -v && .\\scripts\\install.ps1" } },
        ],
      },
    ]);
    makeTranscript("conv-win-raw", [
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: new Date(tNow + 60_000).toISOString(),
        model: "gemini-4-carbon-high",
        usage: { input_tokens: 800, output_tokens: 150, cache_read_tokens: 1000 },
        tool_calls: [],
      },
    ]);

    const snap = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      timeZone: "UTC",
      nowMs: tNow + 120_000,
    });
    const turnUri = snap.allTurns.find((t) => t.conversationId === "conv-win-uri");
    const turnRaw = snap.allTurns.find((t) => t.conversationId === "conv-win-raw");
    assert.equal(turnUri?.workspace, "win-project-alpha");
    assert.equal(turnRaw?.workspace, "win-project-beta");
    assert.ok(turnUri?.skills?.includes("win-deploy-skill"), "extracts skill from Windows backslash path");
    assert.ok(turnUri?.commands?.includes("node.exe"), "extracts Windows node.exe from full backslash path");
    assert.ok(turnUri?.commands?.includes("install.ps1"), "extracts relative Windows .ps1 command");
  } finally {
    fx.cleanup();
    clearTelemetryCache();
    clearConvDbCache();
  }

  // 7. Source plugin/mcp_config.json uses cross-platform node launcher (zero bash dependency)
  const srcMcpCfg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "plugin", "mcp_config.json"), "utf8"));
  assert.equal(srcMcpCfg.mcpServers.gemipulse.command, "node");
  assert.ok(srcMcpCfg.mcpServers.gemipulse.args.includes("${PLUGIN_ROOT}/mcp/server.mjs"));

  // 8. Sandbox end-to-end test of scripts/install.mjs & scripts/uninstall.mjs preserving user pets
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "gemipulse-install-sandbox-"));
  try {
    const customPetFile = path.join(fakeHome, ".gemini", "config", "gemipulse", "pets", "my-custom", "pet.json");
    fs.mkdirSync(path.dirname(customPetFile), { recursive: true });
    fs.writeFileSync(customPetFile, '{"id":"my-custom"}\n', "utf8");

    const instRes = spawnSync(
      process.execPath,
      ["--no-warnings", path.join(PROJECT_ROOT, "scripts", "install.mjs"), "--skip-tests", "--skip-build-helper"],
      {
        cwd: PROJECT_ROOT,
        env: { ...process.env, GEMIPULSE_HOME: fakeHome, GEMIPULSE_NO_OVERLAY: "1" },
        encoding: "utf8",
      }
    );
    assert.equal(instRes.status, 0, `install.mjs failed: ${instRes.stderr || instRes.stdout}`);

    const installedDir = path.join(fakeHome, ".gemini", "config", "plugins", "gemipulse");
    assert.equal(fs.existsSync(path.join(installedDir, "core", "platform.mjs")), true);
    assert.equal(fs.existsSync(path.join(installedDir, "mcp", "dashboard.html")), true);
    const installedMcpCfg = JSON.parse(fs.readFileSync(path.join(installedDir, "mcp_config.json"), "utf8"));
    assert.equal(installedMcpCfg.mcpServers.gemipulse.command, process.execPath);
    assert.equal(fs.existsSync(customPetFile), true, "install.mjs preserves custom pets");

    const uninstRes = spawnSync(
      process.execPath,
      ["--no-warnings", path.join(PROJECT_ROOT, "scripts", "uninstall.mjs")],
      {
        cwd: PROJECT_ROOT,
        env: { ...process.env, GEMIPULSE_HOME: fakeHome },
        encoding: "utf8",
      }
    );
    assert.equal(uninstRes.status, 0, `uninstall.mjs failed: ${uninstRes.stderr || uninstRes.stdout}`);
    assert.equal(fs.existsSync(installedDir), false, "uninstall.mjs removes plugin dir");
    assert.equal(fs.existsSync(customPetFile), true, "uninstall.mjs preserves custom pets by default");
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("Agent-readable <100-token brief (buildQuotaBrief, formatQuotaBriefText, GET /api/brief) & Quiet Precision UI guard", async () => {
  const nowMs = Date.parse("2026-12-21T12:10:00Z");
  const baseState = {
    activePoolId: "gemini",
    possibleAccountSwitchOrReset: false,
    contextPct: 8.0,
    cacheHitRate: 0.937,
    live: {
      contextPct: 8.0,
      lastTurnCacheHitRate: 0.937,
      sessionCostUsd: 0.27,
      sessionTurns: 11,
      lastStepMs: nowMs - 30_000,
    },
    today: { costUsd: 95.67, turns: 1316 },
    pools: [
      {
        id: "gemini",
        sourceMode: "calibrated",
        fiveHour: { remainingPct: 97.5, resetInSec: 14400, paceDeltaPct: 17.2 },
        weekly: { remainingPct: 83.4, resetInSec: 468000 },
        carpool: { enabled: true, localSharePct: 8.2, warnThresholdPct: 33.3 },
      },
      {
        id: "claudeGpt",
        sourceMode: "calibrated",
        fiveHour: { remainingPct: 100, resetInSec: 18000 },
        weekly: { remainingPct: 100, resetInSec: 604800 },
      },
    ],
  };

  // 1. Normal healthy state -> ok, <320 bytes (<100 tokens)
  const bOk = buildQuotaBrief(baseState, { nowMs, cacheMissCount: 3 });
  assert.equal(bOk.pool, "gemini");
  assert.equal(bOk.p5h.rem, 97.5);
  assert.equal(bOk.p5h.rst, "4h00m");
  assert.equal(bOk.p5h.pace, "+17%");
  assert.equal(bOk.p7d.me, 8.2);
  assert.equal(bOk.p7d.cap, 33.3);
  assert.equal(bOk.alt.claudeGpt.rem5h, 100);
  assert.equal(bOk.cur.cacheRisk, "low");
  assert.equal(bOk.action, "ok");
  assert.deepEqual(bOk.hints, []);
  const jsonBytes = Buffer.byteLength(JSON.stringify(bOk), "utf8");
  assert.ok(jsonBytes < 320, `brief JSON too large: ${jsonBytes} bytes`);
  const txt = formatQuotaBriefText(bOk);
  assert.ok(txt.includes("gemini 5h:97.5%(4h00m,+17%)"));
  assert.ok(txt.includes("act:ok"));
  assert.ok(txt.length < 160, `brief text too long: ${txt.length} chars`);

  // 2. High context -> compact_soon + expiring cache TTL hint
  const bCompact = buildQuotaBrief(
    {
      ...baseState,
      contextPct: 86.2,
      live: { ...baseState.live, contextPct: 86.2, lastStepMs: nowMs - 280_000 },
    },
    { nowMs }
  );
  assert.equal(bCompact.action, "compact_soon");
  assert.equal(bCompact.cur.cacheRisk, "expiring");
  assert.deepEqual(bCompact.hints, ["ctx_86pct", "cache_ttl"]);

  // 3. Tight active pool + healthy alt pool -> switch_pool
  const bSwitch = buildQuotaBrief(
    {
      ...baseState,
      pools: [
        {
          ...baseState.pools[0],
          fiveHour: { remainingPct: 12.0, resetInSec: 3600 },
        },
        baseState.pools[1],
      ],
    },
    { nowMs }
  );
  assert.equal(bSwitch.action, "switch_pool");

  // 4. Both pools tight -> throttle_model
  const bThrottle = buildQuotaBrief(
    {
      ...baseState,
      pools: [
        { ...baseState.pools[0], fiveHour: { remainingPct: 10.0, resetInSec: 3600 } },
        { ...baseState.pools[1], fiveHour: { remainingPct: 15.0, resetInSec: 3600 } },
      ],
    },
    { nowMs }
  );
  assert.equal(bThrottle.action, "throttle_model");

  // 5. Account switch / stale -> calibrate
  const bCal = buildQuotaBrief({ ...baseState, possibleAccountSwitchOrReset: true }, { nowMs });
  assert.equal(bCal.action, "calibrate");
  assert.deepEqual(bCal.hints, ["recalibrate"]);

  // 6. HTTP /api/brief (JSON + text) end-to-end
  const fx = createTempFixture();
  try {
    const srv = await startServer({
      port: 0,
      host: "127.0.0.1",
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      uiDir: path.join(PROJECT_ROOT, "ui"),
      petsDir: path.join(PROJECT_ROOT, "pets"),
    });
    try {
      const rJson = await fetch(`http://127.0.0.1:${srv.port}/api/brief`);
      assert.equal(rJson.status, 200);
      const j = await rJson.json();
      assert.ok(typeof j.action === "string");
      assert.ok(Buffer.byteLength(JSON.stringify(j), "utf8") < 360);

      const rTxt = await fetch(`http://127.0.0.1:${srv.port}/api/brief?format=text`);
      assert.equal(rTxt.status, 200);
      const t = await rTxt.text();
      assert.match(t, /act:(ok|compact_soon|throttle_model|switch_pool|calibrate)/);
    } finally {
      await srv.close();
    }
  } finally {
    fx.cleanup();
  }

  // 7. Quiet Precision UI regression guard: no WLS/RMSE user-facing subtitle & longTermTrendsDrawer collapsed by default
  const modalHtml = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "modal.html"), "utf8");
  assert.ok(modalHtml.includes('id="longTermTrendsDrawer"'), "longTermTrendsDrawer must exist");
  assert.equal(modalHtml.includes('id="longTermTrendsDrawer" class="analytics-drawer" open'), false, "longTermTrendsDrawer must be collapsed by default");
  assert.ok(modalHtml.indexOf('id="liveQuotaCard"') < modalHtml.indexOf('id="liveBentoGrid"'), "Hero Quota card must precede KPI strip in live tab");
});

test("Taste review redesign: carpool forecast, split /api/analytics/steps, stable pool/todo brief & UI/CSS guards", async () => {
  const { buildRunningSessions, computeStepsAnalytics, clearTelemetryCache } = await import("../core/telemetry.mjs");

  // 1. carpool.forecast: tight / exceeded / ok calculations
  const fx = createTempFixture();
  try {
    const nowMs = Date.UTC(2026, 11, 22, 6, 0, 0);
    const resetAt = new Date(nowMs + 4 * 86_400_000).toISOString(); // 4d remaining -> 3d elapsed
    const fiveResetAt = new Date(nowMs + 4 * 3600_000).toISOString();
    calibrateQuota(
      {
        poolId: "gemini",
        mode: "calibrated",
        planTier: "ultra",
        fiveHour: { remainingPct: 90, resetAt: fiveResetAt },
        weekly: { remainingPct: 50, resetAt },
      },
      { configDir: fx.configDir, nowMs: nowMs - 60_000, detectAccount: false }
    );
    calibrateQuota(
      {
        poolId: "claudeGpt",
        mode: "calibrated",
        planTier: "ultra",
        fiveHour: { remainingPct: 100, resetAt: fiveResetAt },
        weekly: { remainingPct: 100, resetAt },
      },
      { configDir: fx.configDir, nowMs: nowMs - 60_000, detectAccount: false }
    );
    const cfgPath = path.join(fx.configDir, "quota_config.json");
    const cfgObj = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    cfgObj.carpool = { enabled: true, seats: 3, warnThresholdPct: 33.3 };
    fs.writeFileSync(cfgPath, JSON.stringify(cfgObj));

    // 1a. Tight: ~25% used in 3d -> rate ~8.3%/d -> remaining ~8.3% takes ~1d < 4d reset -> early > 24h
    const tightTurns = [
      { model: "gemini-4-neon-high", createdAtMs: nowMs - 3600_000, inputTokens: 8_000_000, outputTokens: 12_000_000, cacheReadTokens: 0, totalTokens: 20_000_000 },
    ];
    const poolsTight = computeQuotaPools(tightTurns, { configDir: fx.configDir, nowMs, detectAccount: false });
    const gemTight = poolsTight.find((p) => p.id === "gemini");
    assert.equal(gemTight.carpool.forecast.status, "tight");
    assert.ok(gemTight.carpool.forecast.earlyHours > 24, `expected earlyHours > 24, got ${gemTight.carpool.forecast.earlyHours}`);
    assert.ok(gemTight.carpool.forecast.earlyCompact, "tight forecast must expose earlyCompact");

    // 1b. Exceeded: >33.3% cap
    const overTurns = [
      { model: "gemini-4-neon-high", createdAtMs: nowMs - 3600_000, inputTokens: 20_000_000, outputTokens: 30_000_000, cacheReadTokens: 0, totalTokens: 50_000_000 },
    ];
    const poolsOver = computeQuotaPools(overTurns, { configDir: fx.configDir, nowMs, detectAccount: false });
    const gemOver = poolsOver.find((p) => p.id === "gemini");
    assert.equal(gemOver.carpool.forecast.status, "exceeded");
    assert.ok(gemOver.carpool.forecast.overPct > 5);

    // 1c. OK: ~5% used in 3d -> rate ~1.7%/d -> remaining ~28% takes >16d > 4d reset
    const okTurns = [
      { model: "gemini-4-neon-high", createdAtMs: nowMs - 3600_000, inputTokens: 1_500_000, outputTokens: 2_500_000, cacheReadTokens: 0, totalTokens: 4_000_000 },
    ];
    const poolsOk = computeQuotaPools(okTurns, { configDir: fx.configDir, nowMs, detectAccount: false });
    const gemOk = poolsOk.find((p) => p.id === "gemini");
    assert.equal(gemOk.carpool.forecast.status, "ok");
    assert.equal(gemOk.carpool.forecast.earlyHours, 0);

    // 2. buildRunningSessions: priority sorting (compact > 200k > cold_cache > normal)
    const snapMock = {
      conversations: new Map([
        ["conv-normal", { conversationId: "conv-normal", title: "Normal Session", status: "CASCADE_RUN_STATUS_RUNNING", lastModifiedMs: nowMs - 20_000, lastStepMs: nowMs - 20_000 }],
        ["conv-compact", { conversationId: "conv-compact", title: "NX06 Big Prompt", status: "CASCADE_RUN_STATUS_RUNNING", lastModifiedMs: nowMs - 60_000, lastStepMs: nowMs - 60_000 }],
        ["conv-200k", { conversationId: "conv-200k", title: "Long Ctx Task", status: "CASCADE_RUN_STATUS_RUNNING", lastModifiedMs: nowMs - 10_000, lastStepMs: nowMs - 10_000 }],
      ]),
      allTurns: [
        { conversationId: "conv-normal", rootConversationId: "conv-normal", model: "gemini-4-neon-medium", createdAtMs: nowMs - 20_000, inputTokens: 40_000, outputTokens: 1000, cacheReadTokens: 35_000, totalTokens: 76_000, costUsd: 0.12 },
        { conversationId: "conv-compact", rootConversationId: "conv-compact", model: "gemini-4-neon-high", createdAtMs: nowMs - 60_000, inputTokens: 20_000, outputTokens: 2000, cacheReadTokens: 820_000, totalTokens: 842_000, costUsd: 1.5 },
        { conversationId: "conv-200k", rootConversationId: "conv-200k", model: "gemini-4-neon-high", createdAtMs: nowMs - 10_000, inputTokens: 30_000, outputTokens: 1500, cacheReadTokens: 230_000, totalTokens: 261_500, costUsd: 0.8 },
      ],
    };
    const { runningSessions: running, poolActiveCounts } = buildRunningSessions(snapMock, nowMs, fx.antigravityDir);
    assert.equal(running.length, 3);
    assert.equal(poolActiveCounts.gemini, 3);
    assert.equal(running[0].conversationId, "conv-compact");
    assert.equal(running[0].advice.code, "compact");
    assert.equal(running[1].conversationId, "conv-200k");
    assert.equal(running[1].advice.code, "long_ctx");
    assert.equal(running[2].conversationId, "conv-normal");
    assert.equal(running[2].advice, null);

    // 3. /api/brief: stable pool by running counts, non-zero cur.usd, share & todo within <340 bytes
    const brief = buildQuotaBrief(
      {
        activePoolId: "claudeGpt",
        live: {
          contextPct: 62,
          lastTurnCacheHitRate: 0.96,
          sessionCostUsd: 2.74,
          sessionTurns: 18,
          lastStepMs: nowMs - 15_000,
          poolActiveCounts: { gemini: 3, claudeGpt: 1 },
          runningSessions: running,
        },
        today: { costUsd: 48.2, turns: 420 },
        pools: [gemTight, poolsTight.find((p) => p.id === "claudeGpt")],
      },
      { nowMs }
    );
    assert.equal(brief.pool, "gemini", "stable pool must pick gemini when gemini has more running sessions");
    assert.equal(brief.cur.usd, 2.74, "cur.usd must reflect real session cost");
    assert.ok(brief.share && brief.share.early, "share must expose early exhaustion");
    assert.ok(Array.isArray(brief.todo) && brief.todo[0][0] === "NX06" && brief.todo[0][1] === "compact");
    const briefBytes = Buffer.byteLength(JSON.stringify(brief), "utf8");
    assert.ok(briefBytes < 400, `enriched brief JSON must stay <400 bytes (<100 tokens), got ${briefBytes}`);

    // 4. HTTP split endpoints: /api/analytics omits stepDetails/loess; /api/analytics/steps returns them + perfSummary
    clearTelemetryCache();
    const srv = await startServer({
      port: 0,
      host: "127.0.0.1",
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      uiDir: path.join(PROJECT_ROOT, "ui"),
      petsDir: path.join(PROJECT_ROOT, "pets"),
    });
    try {
      const rOverview = await fetch(`http://127.0.0.1:${srv.port}/api/analytics?range=7d`);
      assert.equal(rOverview.status, 200);
      const overview = await rOverview.json();
      assert.equal(overview.stepDetails, null, "overview /api/analytics must omit stepDetails by default");
      assert.equal(overview.loess, null, "overview /api/analytics must omit loess by default");

      const rSteps = await fetch(`http://127.0.0.1:${srv.port}/api/analytics/steps?range=7d&include=all`);
      assert.equal(rSteps.status, 200);
      const stepsPayload = await rSteps.json();
      assert.ok(Array.isArray(stepsPayload.stepDetails), "/api/analytics/steps must return stepDetails array");
      assert.ok(stepsPayload.loess && typeof stepsPayload.loess === "object", "/api/analytics/steps?include=all must return loess");
      assert.ok(stepsPayload.perfSummary && typeof stepsPayload.perfSummary === "object", "/api/analytics/steps must return perfSummary");

      // Direct computeStepsAnalytics incremental cache hit check
      const s1 = computeStepsAnalytics({ range: "7d", include: "steps" }, { antigravityDir: fx.antigravityDir, dbPath: fx.dbPath, brainDir: fx.brainDir, configDir: fx.configDir });
      const s2 = computeStepsAnalytics({ range: "7d", include: "steps" }, { antigravityDir: fx.antigravityDir, dbPath: fx.dbPath, brainDir: fx.brainDir, configDir: fx.configDir });
      assert.equal(s1.stepDetailsTotal, s2.stepDetailsTotal);
    } finally {
      await srv.close();
    }

    // 5. UI / CSS / Pet Studio taste-review regression guards
    const stylesCss = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "styles.css"), "utf8");
    const modalHtml = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "modal.html"), "utf8");
    const petStudioJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet-studio.js"), "utf8");
    const petCss = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "pet.css"), "utf8");

    assert.ok(/\.tab-pane\s*>\s*\*\s*\{\s*flex-shrink:\s*0;/.test(stylesCss), "styles.css must set .tab-pane > * { flex-shrink: 0; } to prevent 420px sidebar clipping");
    for (const [name, txt] of [["styles.css", stylesCss], ["pet.css", petCss], ["pet-studio.js", petStudioJs], ["modal.html", modalHtml]]) {
      assert.equal(/#(6366f1|818cf8|4f46e5)\b/i.test(txt), false, `${name} must contain ZERO indigo hex (#6366f1/#818cf8/#4f46e5)`);
    }
    assert.equal(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u.test(modalHtml), false, "modal.html must contain zero emoji");
    assert.ok(modalHtml.includes('id="liveVerdict"'), "Live tab must render decision verdict bar");
    assert.ok(modalHtml.includes('id="stepGroupBySessionBtn"'), "Steps tab must include group-by-session toggle");
    assert.ok(modalHtml.includes('id="stepsPerfStrip"'), "Steps tab must host TTFT/TPS diagnostic strip");
    assert.ok(
      modalHtml.indexOf('id="adaptiveTrendChart"') < modalHtml.indexOf('id="longTermTrendsDrawer"') &&
        modalHtml.indexOf('id="longTermTrendsDrawer"') < modalHtml.indexOf('id="rankingListHost"') &&
        modalHtml.indexOf('id="rankingListHost"') < modalHtml.indexOf('id="sessionsSection"') &&
        modalHtml.indexOf('id="behaviorRankList"') < modalHtml.indexOf('id="sessionsSection"'),
      "Analytics order must place longTermTrendsDrawer directly below adaptiveTrendChart, followed by Models/Skills above sessionsSection"
    );
    assert.ok(
      /\.heatmap-grid\s*\{[^}]*grid-template-rows:\s*repeat\(7,\s*15px\);/s.test(stylesCss) &&
        stylesCss.includes(".heatmap-cell {") &&
        stylesCss.includes(".monthly-legend-item i {") &&
        stylesCss.includes(".em-hm-cols {") &&
        stylesCss.includes(".global-tooltip.is-visible"),
      "styles.css must define complete 8-week heatmap, 12-month legend dot, emerald calendar heatmap, and .global-tooltip.is-visible CSS"
    );
    assert.ok(petStudioJs.includes("is-disabled-group"), "pet-studio.js must dim/disable dependent groups when desktopPetEnabled is off");
  } finally {
    fx.cleanup();
  }
});

test("Perf R1–R5: O(logN) prefix-sum Golden parity, async parse-cache flush, single-metric LOESS, sessionLimit slimming & UI throttle guards", async () => {
  const { measureSpanQuotaCostUsd, measureSpanQuotaCostUsdLinearForTest } = await import("../core/quota.mjs");
  const { computeMultiModelLoess } = await import("../core/loess.mjs");
  const { computeStepsAnalytics, flushTelemetryParseCacheAsync } = await import("../core/telemetry.mjs");

  // 1. R1 Golden parity across unsorted turns, boundary equality, inclusiveFrom=false/true & minTurnMs
  const syntheticTurns = [
    { model: "gemini-4-neon-high", createdAtMs: 3000, inputTokens: 100_000, outputTokens: 20_000, cacheReadTokens: 0 },
    { model: "gemini-4-neon-high", createdAtMs: 1000, inputTokens: 50_000, outputTokens: 10_000, cacheReadTokens: 0 },
    { model: "gemini-4-neon-high", createdAtMs: 2000, inputTokens: 80_000, outputTokens: 15_000, cacheReadTokens: 50_000 },
    { model: "gemini-4-neon-high", createdAtMs: 2000, inputTokens: 40_000, outputTokens: 5_000, cacheReadTokens: 0 },
    { model: "gemini-4-carbon-high", createdAtMs: 5000, inputTokens: 200_000, outputTokens: 40_000, cacheReadTokens: 100_000 },
    { model: "gemini-4-neon-medium", createdAtMs: 4000, inputTokens: 60_000, outputTokens: 12_000, cacheReadTokens: 0 },
  ];
  const pt = loadPricingTable();
  const bounds = [0, 1000, 1500, 2000, 3000, 4000, 5000, 6000];
  for (const fromMs of bounds) {
    for (const toMs of bounds) {
      for (const inclusiveFrom of [false, true]) {
        for (const minTurnMs of [0, 1000, 2000, 3500]) {
          const fast = measureSpanQuotaCostUsd(syntheticTurns, fromMs, toMs, pt, inclusiveFrom, "gemini", minTurnMs);
          const slow = measureSpanQuotaCostUsdLinearForTest(syntheticTurns, fromMs, toMs, pt, inclusiveFrom, "gemini", minTurnMs);
          assert.ok(
            Math.abs(fast - slow) <= 0.00011,
            `prefix-sum mismatch from=${fromMs} to=${toMs} incl=${inclusiveFrom} min=${minTurnMs}: fast=${fast} slow=${slow}`
          );
        }
      }
    }
  }

  // 2. R4 single-metric LOESS computes only requested metric & cuts payload
  const loessTurns = Array.from({ length: 24 }, (_, i) => ({
    model: "gemini-4-neon-medium",
    inputTokens: 10_000 + i * 5000,
    cacheReadTokens: 80_000,
    outputTokens: 600,
    ttftSec: 2 + i * 0.2,
    streamingSec: 3.5,
    costUsd: 0.05 + i * 0.01,
    priced: true,
  }));
  const singleLoess = computeMultiModelLoess(loessTurns, { metric: "ttftVsContext" });
  assert.deepEqual(Object.keys(singleLoess.metrics), ["ttftVsContext"], "single-metric LOESS must only return requested metric");
  assert.ok(singleLoess.metrics.ttftVsContext.models.length >= 1);

  // 3. R5 sessionLimit slices sessionCards while preserving sessionCardsTotal & sessionCardsTruncated
  const fx = createTempFixture();
  try {
    const nowMs = Date.now();
    const multiSnap = {
      antigravityDir: fx.antigravityDir,
      timeZone: "Asia/Shanghai",
      conversations: new Map([
        ["c1", { conversationId: "c1", title: "Session 1", workspace: "ws-a", lastModifiedMs: nowMs - 1000, turns: [] }],
        ["c2", { conversationId: "c2", title: "Session 2", workspace: "ws-b", lastModifiedMs: nowMs - 2000, turns: [] }],
        ["c3", { conversationId: "c3", title: "Session 3", workspace: "ws-a", lastModifiedMs: nowMs - 3000, turns: [] }],
      ]),
      allTurns: [
        { conversationId: "c1", rootConversationId: "c1", conversationTitle: "Session 1", workspace: "ws-a", model: "gemini-4-neon-medium", createdAtMs: nowMs - 1000, localDate: "2026-12-22", inputTokens: 1000, outputTokens: 200, cacheReadTokens: 5000, totalTokens: 6200, costUsd: 0.5, tools: [], skills: [], commands: [] },
        { conversationId: "c2", rootConversationId: "c2", conversationTitle: "Session 2", workspace: "ws-b", model: "gemini-4-neon-medium", createdAtMs: nowMs - 2000, localDate: "2026-12-22", inputTokens: 1000, outputTokens: 200, cacheReadTokens: 5000, totalTokens: 6200, costUsd: 1.5, tools: [], skills: [], commands: [] },
        { conversationId: "c3", rootConversationId: "c3", conversationTitle: "Session 3", workspace: "ws-a", model: "gemini-4-neon-medium", createdAtMs: nowMs - 3000, localDate: "2026-12-22", inputTokens: 1000, outputTokens: 200, cacheReadTokens: 5000, totalTokens: 6200, costUsd: 0.9, tools: [], skills: [], commands: [] },
      ],
      _rev: 999999,
      _memo: new Map(),
    };
    const slimDirect = computeAnalytics(
      { view: "overview", range: "all", tabScope: "analytics", sort: "cost", sessionLimit: 1 },
      { snapshot: multiSnap, pools: [], nowMs, configDir: fx.configDir, antigravityDir: fx.antigravityDir }
    );
    assert.equal(slimDirect.insights.sessionCards.length, 1, "sessionLimit=1 must slice 3 sessions down to 1");
    assert.equal(slimDirect.insights.sessionCardsTotal, 3, "sessionCardsTotal must preserve total count (3)");
    assert.equal(slimDirect.insights.sessionCardsTruncated, true, "sessionCardsTruncated must be true");
    assert.equal(slimDirect.insights.sessionCards[0].conversationId, "c2", "sort=cost must return highest-cost session first");

    const srv = await startServer({
      port: 0,
      host: "127.0.0.1",
      antigravityDir: fx.antigravityDir,
      dbPath: fx.dbPath,
      brainDir: fx.brainDir,
      configDir: fx.configDir,
      uiDir: path.join(PROJECT_ROOT, "ui"),
      petsDir: path.join(PROJECT_ROOT, "pets"),
    });
    try {
      const rLoess = await fetch(`http://127.0.0.1:${srv.port}/api/analytics/steps?range=30d&include=loess&loessMetric=tpsVsContext`);
      assert.equal(rLoess.status, 200);
      const loessRes = await rLoess.json();
      assert.deepEqual(Object.keys(loessRes.loess?.metrics || {}), ["tpsVsContext"]);
    } finally {
      await srv.close();
    }

    // 4. R2/R3/R4 regression source guards
    const telemetrySrc = fs.readFileSync(path.join(PROJECT_ROOT, "core", "telemetry.mjs"), "utf8");
    const modalJs = fs.readFileSync(path.join(PROJECT_ROOT, "ui", "modal-app.js"), "utf8");
    const sidecarSrc = fs.readFileSync(path.join(PROJECT_ROOT, "plugin", "sidecars", "gemipulse", "main.mjs"), "utf8");
    assert.ok(typeof flushTelemetryParseCacheAsync === "function", "flushTelemetryParseCacheAsync must be exported");
    assert.ok(telemetrySrc.includes("DISK_PARSE_CACHE_FLUSH_MS = 600_000"), "disk parse cache cooldown must be >= 10m");
    assert.ok(telemetrySrc.includes("diskFlushSerialChain"), "disk parse cache async flush must serialize via promise chain");
    assert.ok(telemetrySrc.includes("zlib.gzip("), "disk parse cache async flush must use non-blocking zlib.gzip");
    assert.ok(modalJs.includes("BG_ANALYTICS_THROTTLE_MS = 30_000"), "frontend silent analytics refresh must be throttled >= 30s");
    assert.ok(modalJs.includes("isPanelVisiblyMounted"), "frontend must stop polling when hidden/collapsed");
    assert.ok(modalJs.includes("isCurrentRangeIncludingToday"), "frontend must skip silent refresh for ranges excluding today");
    assert.ok(sidecarSrc.includes("lastSsePollMeta") && sidecarSrc.includes("SSE_POLL_IDLE_MS = 15000"), "sidecar SSE poll must short-circuit & back off to 15s when idle");
  } finally {
    fx.cleanup();
  }
});

test("Perf P2: convFusedTurnsCache preserves Fork blobHash dedup & reuses unchanged conv turns across snapshot rebuilds", async () => {
  const fx = createTempFixture();
  try {
    const convDir = path.join(fx.antigravityDir, "conversations");
    fs.mkdirSync(convDir, { recursive: true });

    const parentId = "p2-parent-conv-0001";
    const forkId = "p2-fork-conv-0002";
    const siblingId = "p2-sibling-conv-0003";

    const blobA = encodeGenMeta({
      uuid: "p2-gm-a",
      model: "gemini-4-neon",
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadTokens: 2000,
    });
    const blobB = encodeGenMeta({
      uuid: "p2-gm-b",
      model: "gemini-4-neon",
      inputTokens: 1500,
      outputTokens: 300,
      cacheReadTokens: 4000,
    });
    const blobC = encodeGenMeta({
      uuid: "p2-gm-c",
      model: "gemini-4-hydrogen",
      inputTokens: 800,
      outputTokens: 100,
      cacheReadTokens: 500,
    });
    const blobD = encodeGenMeta({
      uuid: "p2-gm-d",
      model: "gemini-4-carbon",
      inputTokens: 900,
      outputTokens: 150,
      cacheReadTokens: 600,
    });

    const t0Sec = Math.floor(Date.parse("2026-11-23T08:00:00Z") / 1000);
    const t1Sec = Math.floor(Date.parse("2026-11-23T08:05:00Z") / 1000);
    const t2Sec = Math.floor(Date.parse("2026-11-23T08:10:00Z") / 1000);
    const t3Sec = Math.floor(Date.parse("2026-11-23T08:15:00Z") / 1000);

    const writeDb = (convId, blobs, stepSecs) => {
      const dbPath = path.join(convDir, `${convId}.db`);
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      `);
      const insGm = db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)");
      const insStep = db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)");
      blobs.forEach((b, i) => insGm.run(i, b));
      stepSecs.forEach((sec, i) => insStep.run(i, 15, encodeStep15Timestamp(1, sec)));
      db.close();
      return dbPath;
    };

    writeDb(parentId, [blobA, blobB], [t0Sec, t1Sec]);
    await new Promise((r) => setTimeout(r, 25));
    writeDb(forkId, [blobA, blobB, blobC], [t0Sec, t1Sec, t2Sec]);
    await new Promise((r) => setTimeout(r, 25));
    writeDb(siblingId, [blobD], [t3Sec]);

    createSummariesDb(fx.dbPath, [
      { conversation_id: parentId, title: "Parent", last_modified_time: "2026-11-23 08:05:00+00:00" },
      { conversation_id: forkId, title: "Fork", last_modified_time: "2026-11-23 08:10:00+00:00" },
      { conversation_id: siblingId, title: "Sibling", last_modified_time: "2026-11-23 08:15:00+00:00" },
    ]);

    const opts = {
      antigravityDir: fx.antigravityDir,
      configDir: fx.configDir,
      timeZone: "Asia/Shanghai",
      nowMs: Date.parse("2026-11-23T12:00:00Z"),
    };

    // Cold pass populates convFusedTurnsCache for parent & sibling (fork bypasses cache)
    clearTelemetryCache();
    const snap1 = loadTelemetrySnapshot(opts);
    assert.equal(snap1.conversations.get(parentId).turns.length, 2);
    assert.equal(snap1.conversations.get(forkId).turns.length, 1, "cold pass must dedup fork's cloned blobs");
    assert.equal(snap1.conversations.get(siblingId).turns.length, 1);
    assert.equal(snap1.allTurns.length, 4);

    // Warm rebuild with snapshotMemoCache cleared (simulating 1 sibling DB change):
    // parent hits convFusedTurnsCache, MUST still populate seenBlobHashes so fork STILL dedups!
    refreshTelemetryCache();
    const snap2 = loadTelemetrySnapshot(opts);
    assert.equal(snap2.conversations.get(parentId).turns, snap1.conversations.get(parentId).turns, "unchanged parent turns array must be reused by reference");
    assert.equal(snap2.conversations.get(siblingId).turns, snap1.conversations.get(siblingId).turns, "unchanged sibling turns array must be reused by reference");
    assert.equal(snap2.conversations.get(forkId).turns.length, 1, "warm cached pass MUST still dedup fork's cloned blobs");
    assert.equal(snap2.allTurns.length, 4);

    // Source guards for core/server.mjs adaptive idle SSE & conv-db immutable rev guard
    const serverSrc = fs.readFileSync(path.join(PROJECT_ROOT, "core", "server.mjs"), "utf8");
    const convDbSrc = fs.readFileSync(path.join(PROJECT_ROOT, "core", "conv-db.mjs"), "utf8");
    assert.ok(serverSrc.includes("sseIdlePollMs") && serverSrc.includes("scheduleNextSsePollTick"), "core/server.mjs must use adaptive idle SSE backoff");
    assert.ok(convDbSrc.includes("lastImmutableSigByPath"), "core/conv-db.mjs must guard immutable WAL rev bumps");
  } finally {
    fx.cleanup();
  }
});







