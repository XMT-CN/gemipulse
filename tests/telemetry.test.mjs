import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_CONFIG_DIR,
  LEGACY_CONFIG_DIR,
  ensureMigratedConfigDir,
} from "../core/config-dir.mjs";
import {
  clearConvDbCache,
  loadAllConvDbCalls,
  loadAllConvDbMetrics,
  readConversationDbCalls,
  readConversationDbMetrics,
} from "../core/conv-db.mjs";
import { getPoolById, listPools, resolveModelInfo } from "../core/model-catalog.mjs";
import {
  DEFAULT_PET_SETTINGS,
  deleteUserPetPack,
  getPetAsset,
  listPets,
  loadPetSettings,
  savePetSettings,
  uploadPetPack,
} from "../core/pet-store.mjs";
import {
  DEFAULT_PRICING_TABLE,
  PRICING_DISCLAIMER,
  estimateCallCost,
  estimateTurnCostUsd,
  loadPricingTable,
} from "../core/pricing.mjs";
import {
  DEFAULT_POOL_USD_BUDGETS,
  PLAN_TIER_USD_PRESETS,
  calibrateQuota,
  computeQuotaPools,
  formatResetIn,
  loadQuotaConfig,
  parseResetDurationInput,
  rollForwardFiveHourWindow,
} from "../core/quota.mjs";
import { startServer } from "../core/server.mjs";
import {
  buildUsageChartSeries,
  clearTelemetryCache,
  computeAnalytics,
  computePetState,
  formatDisplayTime,
  formatLocalDate,
  loadTelemetrySnapshot,
  refreshTelemetryCache,
  resolveDateRange,
} from "../core/telemetry.mjs";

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
        totalTokens: 600_000, // cost: 0.5*15 + 0.1*75 = $15.00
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
    assert.ok(Math.abs(gUsage.fiveHour.usedCostUsd - 5.625) < 1e-9);
    assert.equal(gUsage.fiveHour.turns, 1);

    assert.equal(cUsage.sourceMode, "usage");
    assert.equal(cUsage.fiveHour.remainingPct, null);
    assert.equal(cUsage.fiveHour.usedTokens, 0);
    assert.equal(cUsage.fiveHour.usedCostUsd, 0);
    assert.equal(cUsage.fiveHour.turns, 0);
    assert.equal(cUsage.weekly.windowLabel, "7d");
    assert.equal(cUsage.weekly.usedTokens, 600_000);
    assert.ok(Math.abs(cUsage.weekly.usedCostUsd - 15.0) < 1e-9);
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
    assert.equal(DEFAULT_POOL_USD_BUDGETS.gemini.fiveHourBudgetUsd, 204);
    assert.equal(DEFAULT_POOL_USD_BUDGETS.gemini.weeklyBudgetUsd, 800);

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

    // Burn $7.50 of Gemini AFTER anchorAt (+10m, >200K long-context neon): 15% of $50 5h budget, 3.75% of $200 weekly budget
    const afterUsdAnchorTurns = [
      ...turns,
      {
        model: "gemini-4-neon-xhigh",
        createdAtMs: nowMs + 10 * 60_000,
        inputTokens: 2_000_000,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 2_000_000, // cost: 2 * $3.75 (>200K) = $7.50
      },
    ];
    const calUsdPools = computeQuotaPools(afterUsdAnchorTurns, {
      configDir: fx.configDir,
      nowMs: nowMs + 15 * 60_000,
    });
    const gCalUsd = calUsdPools.find((p) => p.id === "gemini");
    assert.equal(gCalUsd.sourceMode, "calibrated");
    assert.equal(gCalUsd.fiveHour.remainingPct, 65); // 80 - (7.5 / 50 * 100)
    assert.equal(gCalUsd.fiveHour.usedPct, 35);
    assert.equal(gCalUsd.fiveHour.budgetUsd, 50);
    assert.equal(gCalUsd.fiveHour.calibratedAt, new Date(nowMs).toISOString());
    assert.equal(gCalUsd.fiveHour.stale, false);
    assert.equal(gCalUsd.fiveHour.usedTokens, 3_100_000);
    assert.ok(Math.abs(gCalUsd.fiveHour.usedCostUsd - 13.125) < 1e-9);
    assert.equal(gCalUsd.fiveHour.turns, 2);
    assert.equal(gCalUsd.fiveHour.resetInText, "1h 45m");
    assert.equal(gCalUsd.weekly.remainingPct, 56.3); // 60 - (7.5 / 200 * 100) = 56.25 -> 56.3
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
    assert.ok(Math.abs(gSnap.fiveHour.usedCostUsd - 5.625) < 1e-9);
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
    const first = loadTelemetrySnapshot({ antigravityDir: fx.antigravityDir });
    assert.equal(first.allTurns.length, 130);

    const t0 = performance.now();
    const second = loadTelemetrySnapshot({ antigravityDir: fx.antigravityDir });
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
    // Base Hydrogen <=200K: 0.1M input @ $2.0 + 0.1M output @ $12.0 + 0.1M cacheRead @ $0.20 = $1.42
    // Long-Context Hydrogen >200K: 1M input @ $3.0 + 1M output @ $15.0 + 1M cacheRead @ $0.30 = $18.30
    // Tiered-High Hydrogen: 1M input @ $4.0 + 1M output @ $24.0 + 1M cacheRead @ $0.40 = $28.40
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
    assert.ok(Math.abs(hydroLong.costUsd - 18.3) < 1e-9);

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
    assert.ok(Math.abs(hydroTiered.costUsd - 28.4) < 1e-9);

    const opus = estimateCallCost(
      {
        model: "CLAUDE-OPUS-5-5-HIGH",
        inputTokens: 100_000,
        outputTokens: 10_000,
        cacheReadTokens: 1_000_000,
      },
      DEFAULT_PRICING_TABLE
    );
    // 0.1*15 + 0.01*75 + 1*1.50 = 1.5 + 0.75 + 1.5 = 3.75
    assert.equal(opus.priced, true);
    assert.ok(Math.abs(opus.costUsd - 3.75) < 1e-9);

    const unknown = estimateCallCost(
      { model: "mystery-model-x", inputTokens: 5000, outputTokens: 1000, cacheReadTokens: 0 },
      DEFAULT_PRICING_TABLE
    );
    assert.deepEqual(unknown, { costUsd: 0, priced: false });

    // pricing.json longest-prefix override
    fs.writeFileSync(
      path.join(fx.configDir, "pricing.json"),
      JSON.stringify({
        "gemini-4-hydrogen-tiered": { input: 4.0, output: 20.0, cacheRead: 0.4 },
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

    // estimateTurnCostUsd works on synthetic turns too (>200K neon @ $3.75/M)
    const turnUsd = estimateTurnCostUsd({
      model: "gemini-4-neon-xhigh",
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 0,
    });
    assert.ok(Math.abs(turnUsd - 3.75) < 1e-9);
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
        costUsd: 15.0,
      },
    ];

    assert.equal(PLAN_TIER_USD_PRESETS.ultra.gemini.fiveHourBudgetUsd, 204);
    assert.equal(PLAN_TIER_USD_PRESETS.ultra.gemini.weeklyBudgetUsd, 800);
    assert.equal(PLAN_TIER_USD_PRESETS.ultra.claudeGpt.fiveHourBudgetUsd, 52);
    assert.equal(PLAN_TIER_USD_PRESETS.ultra.claudeGpt.weeklyBudgetUsd, 105);
    assert.equal(PLAN_TIER_USD_PRESETS.pro.gemini.fiveHourBudgetUsd, 40);
    assert.equal(PLAN_TIER_USD_PRESETS.pro.gemini.weeklyBudgetUsd, 160);
    assert.equal(PLAN_TIER_USD_PRESETS.pro.claudeGpt.fiveHourBudgetUsd, 12);
    assert.equal(PLAN_TIER_USD_PRESETS.pro.claudeGpt.weeklyBudgetUsd, 25);

    // Default ultra tier
    const ultraPools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs });
    const gUltra = ultraPools.find((p) => p.id === "gemini");
    const cUltra = ultraPools.find((p) => p.id === "claudeGpt");
    assert.equal(gUltra.planTier, "ultra");
    assert.equal(gUltra.sourceMode, "usage");
    assert.equal(gUltra.fiveHour.remainingPct, null);
    assert.equal(gUltra.fiveHour.usedPct, null);
    assert.equal(gUltra.fiveHour.planTier, "ultra");
    assert.equal(gUltra.fiveHour.estimatedBudgetUsd, 204);
    // 100 - (10 / 204 * 100) = 95.098 -> 95.1
    assert.equal(gUltra.fiveHour.estimatedRemainingPct, 95.1);
    assert.equal(gUltra.fiveHour.estimatedUsedPct, 4.9);
    // 100 - (10 / 800 * 100) = 98.75 -> 98.8
    assert.equal(gUltra.weekly.estimatedRemainingPct, 98.8);
    assert.equal(cUltra.fiveHour.estimatedBudgetUsd, 52);
    // 100 - (15 / 52 * 100) = 71.1538 -> 71.2
    assert.equal(cUltra.fiveHour.estimatedRemainingPct, 71.2);
    assert.equal(cUltra.fiveHour.estimatedUsedPct, 28.8);

    // Switch planTier only -> "pro"
    calibrateQuota({ planTier: "pro" }, { configDir: fx.configDir, nowMs });
    assert.equal(loadQuotaConfig(fx.configDir).planTier, "pro");
    const proPools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs });
    const gPro = proPools.find((p) => p.id === "gemini");
    const cPro = proPools.find((p) => p.id === "claudeGpt");
    assert.equal(gPro.planTier, "pro");
    assert.equal(gPro.fiveHour.remainingPct, null);
    assert.equal(gPro.fiveHour.estimatedBudgetUsd, 40);
    // 100 - (10 / 40 * 100) = 75.0
    assert.equal(gPro.fiveHour.estimatedRemainingPct, 75);
    assert.equal(gPro.fiveHour.estimatedUsedPct, 25);
    assert.equal(cPro.fiveHour.estimatedBudgetUsd, 12);
    // 100 - (15 / 12 * 100) = -25 -> clamped to 0
    assert.equal(cPro.fiveHour.estimatedRemainingPct, 0);

    // computePetState pill exposes estimatedFiveHourRemainingPct & estimatedWeeklyRemainingPct
    const emptySnapshot = loadTelemetrySnapshot({
      antigravityDir: fx.antigravityDir,
      timeZone: "Asia/Shanghai",
      nowMs,
    });
    const petStatePro = computePetState(emptySnapshot, proPools, { nowMs });
    assert.equal(petStatePro.pill.sourceMode, "usage");
    assert.equal(petStatePro.pill.fiveHourRemainingPct, null);
    assert.equal(petStatePro.pill.weeklyRemainingPct, null);
    assert.equal(petStatePro.pill.estimatedFiveHourRemainingPct, 75);
    assert.equal(petStatePro.pill.estimatedWeeklyRemainingPct, 93.8); // 100 - 10/160*100 = 93.75 -> 93.8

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
    assert.equal(gCal.fiveHour.budgetUsd, 204);
    assert.equal(gCal.fiveHour.resetInText, "3h 15m");
    assert.equal(gCal.weekly.remainingPct, 68);
    assert.equal(gCal.weekly.budgetUsd, 800);
    assert.equal(gCal.weekly.resetInText, "4d 12h");
    assert.equal(cCal.sourceMode, "calibrated");
    assert.equal(cCal.fiveHour.remainingPct, 55);
    assert.equal(cCal.fiveHour.budgetUsd, 52);
    assert.equal(cCal.fiveHour.resetInText, "1h 30m");
    assert.equal(cCal.weekly.remainingPct, 90);
    assert.equal(cCal.weekly.budgetUsd, 105);
    assert.equal(cCal.weekly.resetInText, "6d 0h");

    // Switching planTier refreshes non-custom calibrated budgetUsd automatically
    calibrateQuota({ planTier: "pro" }, { configDir: fx.configDir, nowMs });
    const calProPools = computeQuotaPools(turns, { configDir: fx.configDir, nowMs });
    assert.equal(calProPools.find((p) => p.id === "gemini").fiveHour.budgetUsd, 40);
    assert.equal(calProPools.find((p) => p.id === "gemini").weekly.budgetUsd, 160);
    assert.equal(calProPools.find((p) => p.id === "claudeGpt").fiveHour.budgetUsd, 12);
    assert.equal(calProPools.find((p) => p.id === "claudeGpt").weekly.budgetUsd, 25);

    // Restore ultra + test two-point self-learning and <3% / post-reset guards
    const learnFx = createTempFixture();
    try {
      calibrateQuota(
        {
          poolId: "gemini",
          planTier: "ultra",
          fiveHour: { remainingPct: 80, resetInMinutes: 240 },
          weekly: { remainingPct: 80, resetInDays: 5 },
        },
        { configDir: learnFx.configDir, nowMs }
      );
      const learnTurns = [
        {
          model: "gemini-4-neon-xhigh",
          createdAtMs: nowMs + 60 * 60_000,
          inputTokens: 1,
          cacheReadTokens: 0,
          outputTokens: 0,
          totalTokens: 1,
          costUsd: 30.0,
        },
      ];
      // Re-calibrate +2h later at 60% (deltaPct=20%, deltaCostUsd=$30 -> observed=$150, EMA(204,150)=177)
      const t2 = nowMs + 2 * 3600_000;
      calibrateQuota(
        {
          poolId: "gemini",
          fiveHour: { remainingPct: 60, resetInMinutes: 120 },
        },
        { configDir: learnFx.configDir, nowMs: t2, allTurns: learnTurns }
      );
      const learnedCfg = loadQuotaConfig(learnFx.configDir);
      assert.equal(learnedCfg.pools.gemini.fiveHour.customBudgetUsd, true);
      assert.equal(learnedCfg.pools.gemini.fiveHour.budgetUsd, 177);

      // Post-learn deduction uses $177: $17.70 burn -> 10.0% drop (60% -> 50%)
      const postLearnTurns = [
        ...learnTurns,
        {
          model: "gemini-4-neon-xhigh",
          createdAtMs: t2 + 15 * 60_000,
          inputTokens: 1,
          cacheReadTokens: 0,
          outputTokens: 0,
          totalTokens: 1,
          costUsd: 17.7,
        },
      ];
      const postLearnPools = computeQuotaPools(postLearnTurns, {
        configDir: learnFx.configDir,
        nowMs: t2 + 20 * 60_000,
      });
      assert.equal(postLearnPools.find((p) => p.id === "gemini").fiveHour.budgetUsd, 177);
      assert.equal(postLearnPools.find((p) => p.id === "gemini").fiveHour.remainingPct, 50);

      // Guard 1: <3% delta (60 -> 58, delta=2%) does not alter budgetUsd
      calibrateQuota(
        {
          poolId: "gemini",
          fiveHour: { remainingPct: 58, resetInMinutes: 90 },
        },
        { configDir: learnFx.configDir, nowMs: t2 + 30 * 60_000, allTurns: postLearnTurns }
      );
      assert.equal(loadQuotaConfig(learnFx.configDir).pools.gemini.fiveHour.budgetUsd, 177);

      // Guard 2: calibration after previous resetAt boundary does not alter budgetUsd
      calibrateQuota(
        {
          poolId: "gemini",
          fiveHour: { remainingPct: 30, resetInMinutes: 240 },
        },
        { configDir: learnFx.configDir, nowMs: t2 + 5 * 3600_000, allTurns: postLearnTurns }
      );
      assert.equal(loadQuotaConfig(learnFx.configDir).pools.gemini.fiveHour.budgetUsd, 177);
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
    assert.ok(Array.isArray(sc1.pets) && sc1.pets.length === 2);
    const petIds = sc1.pets.map((p) => p.id).sort();
    assert.deepEqual(petIds, ["gemini-ichimaru", "gemini-neko-tan"]);
    assert.ok(sc1.pets.every((p) => p.builtin === true));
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

    // v3.2 MCP schema & pure GemiPulse branding assertions
    const initRes = await rpc(6, "initialize", { protocolVersion: "2025-03-26" });
    assert.equal(initRes.result?.serverInfo?.version, "3.2.4");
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

  assert.equal(pkg.version, "3.2.4");
  assert.equal(pluginJson.version, "3.2.4");
  assert.equal(pluginJson.displayName, "GemiPulse");
  assert.equal(sidecarJson.display_name, "GemiPulse");
  assert.equal(sidecarJson.ui_config.views[0].title, "GemiPulse");
  assert.equal(starPet.version, "3.2.0");
  assert.equal(Object.keys(starPet.poses || {}).length, 18);
  assert.equal(starPet.frameScaleNormalized, true);
  assert.equal(ichimaruPet.version, "3.2.0");
  assert.equal(Object.keys(ichimaruPet.poses || {}).length, 18);
  assert.equal(ichimaruPet.frameScaleNormalized, true);

  const tmpCfg = fs.mkdtempSync(path.join(os.tmpdir(), "gemipulse-builtin-del-"));
  try {
    assert.throws(() => deleteUserPetPack("gemini-ichimaru", { configDir: tmpCfg }), /built-in/i);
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
  assert.equal(resolveModelInfo("claude-opus-4-6-thinking").contextWindow, 200_000);
  assert.equal(resolveModelInfo("claude-sonnet-4-6").displayName, "Claude Sonnet 4.6");
  assert.equal(resolveModelInfo("claude-sonnet-4-6").contextWindow, 200_000);
  assert.equal(resolveModelInfo("gemini-pro-orchestrator-neon").displayName, "Orchestrator (Neon)");
  assert.equal(resolveModelInfo("gemini-pro-orchestrator-argon").displayName, "Orchestrator (Argon)");
  assert.equal(resolveModelInfo("gpt-oss-120b-medium").displayName, "GPT-OSS 120B (Medium)");
  assert.equal(resolveModelInfo("gpt-oss-120b-medium").contextWindow, 128_000);

  // Pricing coverage & orchestrator-neon precedence (<=200K: $2.50/$15/$0.25 vs >200K: $3.75/$18.75/$0.375)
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
  assert.ok(Math.abs(neonOrch.costUsd - 22.875) < 1e-9);
  // cacheSavedUsd = 1M * (3.75 - 0.375) / 1M = 3.375
  assert.ok(Math.abs(neonOrch.cacheSavedUsd - 3.375) < 1e-9);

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

    // Context Window Dead-Code Fix: Claude session with ctxLimit=0 uses 200,000 (50.0% for 100K used), NOT 512,000!
    const sessClaude = computeAnalytics(
      { view: "session", session: rootClaudeId },
      { snapshot: snapUtc, timeZone: "Asia/Shanghai", nowMs, pools: [] }
    );
    assert.equal(sessClaude.session.contextLimit, 200_000);
    assert.equal(sessClaude.session.contextUsed, 100_000);
    assert.equal(sessClaude.session.contextPct, 50);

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

  // 1. Quota burn-rate forecast
  calibrateQuota(
    {
      planTier: "pro",
      pools: {
        gemini: {
          fiveHourRemainingPct: 25, // 25% of $40 = $10 remaining
          fiveHourResetInMinutes: 240, // 4h until reset
          weeklyRemainingPct: 80,
          weeklyResetInDays: 5,
        },
      },
    },
    { configDir: fx.configDir, nowMs }
  );

  // Spend $5 in last 1h -> burnRateUsdPerHour = $5/h -> estExhaustHours = $10 / $5 = 2.0h (< 4h reset -> willExhaustBeforeReset = true!)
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
  assert.equal(gPool.burnRateUsdPerHour, 5);
  assert.equal(gPool.estExhaustHours, 2);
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
    const restSnap = loadTelemetrySnapshot({ antigravityDir: fxRest.antigravityDir, nowMs });
    const restState = computePetState(restSnap, [], { nowMs });
    assert.ok(restState.pet.continuousActiveMinutes >= 45);
    assert.equal(restState.pet.mood, "rest");

    // 25m later with no new turns -> 'sleep'
    const sleepState = computePetState(restSnap, [], { nowMs: nowMs + 25 * 60_000 });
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

    // Case B: First post-reset turn arrives at 16:51:23+08:00 ($20.40 on tFirst + $75.48 at 17:30 -> $95.88 / $204 = 47% used -> 53% left!)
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
        costUsd: 20.4,
        totalTokens: 1_000_000,
      },
      {
        model: "gemini-4-carbon-high",
        createdAtMs: Date.parse("2026-11-25T09:30:00.000Z"),
        costUsd: 75.48,
        totalTokens: 2_000_000,
      },
    ];
    const activePools = computeQuotaPools(postResetTurns, {
      configDir: fx.configDir,
      nowMs: checkAt1845Ms,
    });
    const gActive = activePools.find((p) => p.id === "gemini");
    assert.equal(gActive.fiveHour.waitingForFirstTurn, false);
    assert.equal(gActive.fiveHour.remainingPct, 53); // 100 - (95.88 / 204 * 100) = 53%
    assert.equal(gActive.fiveHour.resetAt, new Date(firstTurnMs + 5 * 3600_000).toISOString());
    assert.equal(gActive.fiveHour.resetInText, "3h 6m");

    // Case C: Multi-cycle rollover across idle gap (expired 13:51:23Z, idle until 20:56:09Z -> resetAt = 2026-11-26T01:56:09.000Z, "2h 8m" at 23:48:00Z!)
    const cycle2FirstMs = Date.parse("2026-11-25T20:56:09.000Z"); // 04:56:09+08:00
    const multiCycleTurns = [
      ...postResetTurns,
      {
        model: "gemini-4-hydrogen",
        createdAtMs: cycle2FirstMs,
        costUsd: 10.2,
        totalTokens: 500_000,
      },
    ];
    const cycle2CheckMs = Date.parse("2026-11-25T23:48:00.000Z"); // 07:48:00+08:00 -> 01:56:09Z - 23:48:00Z = 2h 8m 9s -> "2h 8m"
    const gCycle2 = computeQuotaPools(multiCycleTurns, {
      configDir: fx.configDir,
      nowMs: cycle2CheckMs,
    }).find((p) => p.id === "gemini");
    assert.equal(gCycle2.fiveHour.waitingForFirstTurn, false);
    assert.equal(gCycle2.fiveHour.remainingPct, 95); // 100 - (10.2 / 204 * 100) = 95%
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

test("v3.2.3: gemini-4-hydrogen-tiered-high 2x rates and MCP stdio worker_threads hot-reload + clean EOF exit", async () => {
  const tieredCall = estimateCallCost({
    model: "gemini-4-hydrogen-tiered-high",
    inputTokens: 1_000_000,
    outputTokens: 100_000,
    cacheReadTokens: 2_000_000,
  });
  assert.equal(tieredCall.priced, true);
  assert.equal(tieredCall.matchedPrefix, "gemini-4-hydrogen-tiered-high");
  // 1 * 4.0 + 0.1 * 24.0 + 2 * 0.4 = 4.0 + 2.4 + 0.8 = $7.20
  assert.ok(Math.abs(tieredCall.costUsd - 7.2) < 1e-9);

  const fx = createTempFixture();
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

    const child = spawn(process.execPath, ["--no-warnings", path.join(tmpMcpDir, "server.mjs")], {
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
    assert.equal(initRes.result.serverInfo.version, "3.2.4");

    const call1 = await sendRpc(2, "tools/call", { name: "get_usage_analytics", arguments: { range: "all" } });
    assert.equal(call1.result.structuredContent.kpi.estimatedCostUsd, 4);

    // Mutate temp core/pricing.mjs on disk and ensure next tools/call picks it up via fresh Worker!
    const tmpPricingPath = path.join(tmpCoreDir, "pricing.mjs");
    const origPricing = fs.readFileSync(tmpPricingPath, "utf8");
    await new Promise((r) => setTimeout(r, 20));
    fs.writeFileSync(
      tmpPricingPath,
      origPricing.replace(
        '"gemini-4-hydrogen-tiered-high": Object.freeze({ input: 4.0, output: 24.0, cacheRead: 0.4 })',
        '"gemini-4-hydrogen-tiered-high": Object.freeze({ input: 8.0, output: 24.0, cacheRead: 0.4 })'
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
    fx.cleanup();
  }
});

test("v3.2.4: >200K long-context tiered pricing for gemini-4-hydrogen and gemini-4-neon", () => {
  // Exact boundary: promptTokens = inputTokens + cacheReadTokens === 200_000 stays on base rate
  const hydroAt200k = estimateCallCost({
    model: "gemini-4-hydrogen",
    inputTokens: 50_000,
    cacheReadTokens: 150_000,
    outputTokens: 10_000,
  });
  // 0.05*2.0 + 0.15*0.2 + 0.01*12.0 = 0.10 + 0.03 + 0.12 = $0.25
  assert.ok(Math.abs(hydroAt200k.costUsd - 0.25) < 1e-9);

  // Just above 200K (200_001) switches to longContext rate (3.0 / 15.0 / 0.3)
  const hydroOver200k = estimateCallCost({
    model: "gemini-4-hydrogen",
    inputTokens: 50_001,
    cacheReadTokens: 150_000,
    outputTokens: 10_000,
  });
  const expectedHydroOver = (50_001 * 3.0 + 150_000 * 0.3 + 10_000 * 15.0) / 1_000_000;
  assert.ok(Math.abs(hydroOver200k.costUsd - expectedHydroOver) < 1e-9);

  // Neon <=200K vs >200K
  const neonBase = estimateCallCost({
    model: "gemini-4-neon-xhigh",
    inputTokens: 100_000,
    cacheReadTokens: 100_000,
    outputTokens: 10_000,
  });
  // 0.1*2.5 + 0.1*0.25 + 0.01*15.0 = 0.25 + 0.025 + 0.15 = $0.425
  assert.ok(Math.abs(neonBase.costUsd - 0.425) < 1e-9);

  const neonOver = estimateCallCost({
    model: "gemini-4-neon-xhigh",
    inputTokens: 200_001,
    cacheReadTokens: 0,
    outputTokens: 10_000,
  });
  const expectedNeonOver = (200_001 * 3.75 + 10_000 * 18.75) / 1_000_000;
  assert.ok(Math.abs(neonOver.costUsd - expectedNeonOver) < 1e-9);
});
