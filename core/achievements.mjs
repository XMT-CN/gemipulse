import fs from "node:fs";
import path from "node:path";
import { ensureMigratedConfigDir } from "./config-dir.mjs";

/**
 * Pure, read-only, strictly monotonic XP & engineering achievement derivation (F15).
 * Uses reusable Intl.DateTimeFormat + hour-bucket memoization (<15ms for 20k+ turns)
 * and a lightweight high-water-mark JSON so Brain cleanup never decreases user XP/level.
 */

export const WEARABLE_PROPS = Object.freeze([
  Object.freeze({
    id: "cache_halo",
    name: "缓存护盾光环",
    icon: "🛡️",
    description: "累计缓存省费 ≥ $50 或单日命中率 ≥ 90% 解锁",
    slot: "aura",
  }),
  Object.freeze({
    id: "swarm_crown",
    name: "星群指挥皇冠",
    icon: "👑",
    description: "累计调度子代理会话 ≥ 5 次解锁",
    slot: "head",
  }),
  Object.freeze({
    id: "night_coffee",
    name: "深夜热咖啡杯",
    icon: "☕",
    description: "深夜时段 (23:00–05:00) 累计编码 ≥ 20 轮解锁",
    slot: "side",
  }),
  Object.freeze({
    id: "compact_star",
    name: "算力结晶徽星",
    icon: "✦",
    description: "累计调度 Token ≥ 50M 解锁",
    slot: "side",
  }),
]);

export const VALID_PROP_IDS = Object.freeze(new Set(WEARABLE_PROPS.map((p) => p.id)));

const XP_LEVEL_STEP = 450;

const RANK_LADDER = Object.freeze([
  { minLevel: 1, title: "星尘见习生" },
  { minLevel: 4, title: "脉冲调音师" },
  { minLevel: 8, title: "缓存架构师" },
  { minLevel: 14, title: "星群指挥官" },
  { minLevel: 22, title: "碳硅共生大师" },
  { minLevel: 35, title: "奇点领航员" },
]);

const formatterCache = new Map();

function getHourFormatter(timeZone) {
  const key = timeZone || "__local__";
  let fmt = formatterCache.get(key);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat("en-US", {
        hour: "2-digit",
        hour12: false,
        timeZone: timeZone || undefined,
      });
    } catch {
      fmt = new Intl.DateTimeFormat("en-US", { hour: "2-digit", hour12: false });
    }
    formatterCache.set(key, fmt);
  }
  return fmt;
}

function resolveRankTitle(level) {
  let title = RANK_LADDER[0].title;
  for (const step of RANK_LADDER) {
    if (level >= step.minLevel) title = step.title;
  }
  return title;
}

function readHighWaterMark(configDir) {
  if (!configDir) return { maxXp: 0, unlocked: {} };
  try {
    const file = path.join(configDir, "achievements_hwm.json");
    if (!fs.existsSync(file)) return { maxXp: 0, unlocked: {} };
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      maxXp: Math.max(0, Number(parsed?.maxXp) || 0),
      unlocked: parsed?.unlocked && typeof parsed.unlocked === "object" ? parsed.unlocked : {},
    };
  } catch {
    return { maxXp: 0, unlocked: {} };
  }
}

function persistHighWaterMark(configDir, hwm) {
  if (!configDir) return;
  try {
    ensureMigratedConfigDir(configDir);
    const file = path.join(configDir, "achievements_hwm.json");
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, `${JSON.stringify(hwm, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, file);
  } catch {
    // non-fatal
  }
}

/**
 * Derive strictly monotonic XP, level, badges, and unlocked wearable props from a telemetry snapshot.
 */
export function computeAchievements(snapshot, options = {}) {
  const allTurns = Array.isArray(snapshot?.allTurns) ? snapshot.allTurns : [];
  const convMap = snapshot?.conversations instanceof Map ? snapshot.conversations : new Map();
  const timeZone = options.timeZone || snapshot?.timeZone;
  const configDir = options.configDir || snapshot?.configDir || null;
  const persistHwm = options.persistHighWaterMark !== false && Boolean(configDir);

  const hourFmt = getHourFormatter(timeZone);
  const hourBucketCache = new Map();

  function getCachedLocalHour(tsMs) {
    if (!Number.isFinite(tsMs) || tsMs <= 0) return -1;
    const bucket = Math.floor(tsMs / 3_600_000);
    const cached = hourBucketCache.get(bucket);
    if (cached !== undefined) return cached;
    let h = -1;
    try {
      const parts = hourFmt.formatToParts(new Date(tsMs));
      const num = Number(parts.find((p) => p.type === "hour")?.value);
      if (Number.isFinite(num)) h = num === 24 ? 0 : num;
    } catch {
      h = new Date(tsMs).getHours();
    }
    hourBucketCache.set(bucket, h);
    return h;
  }

  let totalTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheSavedUsd = 0;
  let totalInput = 0;
  let totalCacheRead = 0;
  let lateNightTurns = 0;
  const dailyCache = new Map();

  for (const t of allTurns) {
    if (!t || typeof t !== "object") continue;
    totalTokens += Math.max(0, Number(t.totalTokens) || 0);
    totalOutputTokens += Math.max(0, Number(t.outputTokens) || 0);
    totalCacheSavedUsd += Math.max(0, Number(t.cacheSavedUsd) || 0);
    const inp = Math.max(0, Number(t.inputTokens) || 0);
    const cr = Math.max(0, Number(t.cacheReadTokens) || 0);
    totalInput += inp;
    totalCacheRead += cr;

    const hour = getCachedLocalHour(t.createdAtMs);
    if (hour >= 23 || (hour >= 0 && hour < 5)) {
      lateNightTurns += 1;
    }

    if (t.localDate && t.localDate !== "1970-01-01" && inp + cr > 0) {
      let bucket = dailyCache.get(t.localDate);
      if (!bucket) {
        bucket = { input: 0, cacheRead: 0, turns: 0 };
        dailyCache.set(t.localDate, bucket);
      }
      bucket.input += inp;
      bucket.cacheRead += cr;
      bucket.turns += 1;
    }
  }

  let highCacheDays90 = 0;
  let bestDailyCachePct = 0;
  for (const b of dailyCache.values()) {
    const denom = b.input + b.cacheRead;
    if (denom <= 0 || b.turns < 5) continue;
    const pct = (b.cacheRead / denom) * 100;
    if (pct > bestDailyCachePct) bestDailyCachePct = pct;
    if (pct >= 90) highCacheDays90 += 1;
  }

  let subagentSessions = 0;
  let rootSessions = 0;
  for (const c of convMap.values()) {
    if (!c || typeof c !== "object") continue;
    if (c.isSubagent) subagentSessions += 1;
    else rootSessions += 1;
  }

  const totalTurns = allTurns.length;
  const overallCacheHitPct =
    totalInput + totalCacheRead > 0
      ? Number(((totalCacheRead / (totalInput + totalCacheRead)) * 100).toFixed(1))
      : 0;

  const derivedXp = Math.max(
    0,
    Math.floor(totalTokens / 250_000) +
      Math.floor(totalCacheSavedUsd * 4) +
      totalTurns * 2 +
      subagentSessions * 25 +
      highCacheDays90 * 40
  );

  const prevHwm = persistHwm ? readHighWaterMark(configDir) : { maxXp: 0, unlocked: {} };
  const xp = Math.max(derivedXp, prevHwm.maxXp);

  const unlockedMap = {
    cache_halo: Boolean(prevHwm.unlocked.cache_halo) || totalCacheSavedUsd >= 50 || highCacheDays90 >= 1,
    swarm_crown: Boolean(prevHwm.unlocked.swarm_crown) || subagentSessions >= 5,
    night_coffee: Boolean(prevHwm.unlocked.night_coffee) || lateNightTurns >= 20,
    compact_star: Boolean(prevHwm.unlocked.compact_star) || totalTokens >= 50_000_000,
  };

  if (persistHwm) {
    const hwmChanged =
      xp > prevHwm.maxXp ||
      Object.keys(unlockedMap).some((k) => unlockedMap[k] && !prevHwm.unlocked[k]);
    if (hwmChanged) {
      persistHighWaterMark(configDir, { maxXp: xp, unlocked: unlockedMap });
    }
  }

  // Balanced quadratic level curve: level L requires 450 * (L - 1)^2 XP
  const level = Math.max(1, Math.floor(Math.sqrt(xp / XP_LEVEL_STEP)) + 1);
  const currentLevelFloorXp = XP_LEVEL_STEP * (level - 1) * (level - 1);
  const nextLevelXp = XP_LEVEL_STEP * level * level;
  const span = Math.max(1, nextLevelXp - currentLevelFloorXp);
  const progressPct = Number(
    Math.min(100, Math.max(0, ((xp - currentLevelFloorXp) / span) * 100)).toFixed(1)
  );

  const unlockedProps = WEARABLE_PROPS.map((prop) => ({
    ...prop,
    unlocked: Boolean(unlockedMap[prop.id]),
  }));

  const badges = [
    {
      id: "first_spark",
      name: "初次脉冲",
      icon: "✨",
      unlocked: totalTurns >= 1 || xp > 0,
      detail: `${totalTurns} 次调用`,
    },
    {
      id: "cache_master",
      name: "省流宗师",
      icon: "🛡️",
      unlocked: unlockedMap.cache_halo,
      detail: `已省 $${totalCacheSavedUsd.toFixed(1)} · 峰值 ${bestDailyCachePct.toFixed(0)}%`,
    },
    {
      id: "swarm_commander",
      name: "星群指挥官",
      icon: "👑",
      unlocked: unlockedMap.swarm_crown,
      detail: `${subagentSessions} 次子代理协同`,
    },
    {
      id: "night_owl",
      name: "深夜守望者",
      icon: "☕",
      unlocked: unlockedMap.night_coffee,
      detail: `${lateNightTurns} 轮深夜协作`,
    },
    {
      id: "token_50m",
      name: "算力洪流",
      icon: "✦",
      unlocked: unlockedMap.compact_star,
      detail: `${(totalTokens / 1e6).toFixed(1)}M Tokens`,
    },
    {
      id: "veteran_500",
      name: "百炼搭档",
      icon: "🏆",
      unlocked: totalTurns >= 500,
      detail: `${totalTurns} 次调用 · ${rootSessions} 场会话`,
    },
  ];

  return {
    xp,
    level,
    rankTitle: resolveRankTitle(level),
    currentLevelFloorXp,
    nextLevelXp,
    progressPct,
    stats: {
      totalTokens,
      totalOutputTokens,
      totalTurns,
      totalCacheSavedUsd: Number(totalCacheSavedUsd.toFixed(2)),
      overallCacheHitPct,
      subagentSessions,
      lateNightTurns,
      highCacheDays90,
    },
    props: unlockedProps,
    unlockedPropIds: unlockedProps.filter((p) => p.unlocked).map((p) => p.id),
    badges,
  };
}
