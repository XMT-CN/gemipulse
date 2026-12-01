import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG_DIR, ensureMigratedConfigDir } from "./config-dir.mjs";

const WEATHER_TTL_MS = 2 * 60 * 60 * 1000; // 2h low-frequency cache
const FETCH_TIMEOUT_MS = 4000;

let memCache = {
  fetchedAtMs: 0,
  backoffUntilMs: 0,
  data: null,
  inFlight: false,
};

/**
 * Map WWO weather code (used by wttr.in) into a simple ambient condition.
 */
export function mapWeatherCodeToCondition(codeRaw, descRaw = "") {
  const code = Number(codeRaw);
  const desc = String(descRaw || "").toLowerCase();
  if ([200, 386, 389, 392, 395].includes(code) || desc.includes("thunder")) {
    return "storm";
  }
  if (
    [179, 182, 185, 227, 230, 317, 320, 323, 326, 329, 332, 335, 338, 350, 362, 365, 368, 371, 374, 377].includes(code) ||
    desc.includes("snow") ||
    desc.includes("sleet") ||
    desc.includes("blizzard")
  ) {
    return "snow";
  }
  if (
    [176, 263, 266, 281, 284, 293, 296, 299, 302, 305, 308, 311, 314, 353, 356, 359].includes(code) ||
    desc.includes("rain") ||
    desc.includes("drizzle") ||
    desc.includes("shower")
  ) {
    return "rain";
  }
  if ([116, 119, 122, 143, 248, 260].includes(code) || desc.includes("cloud") || desc.includes("overcast") || desc.includes("fog") || desc.includes("mist")) {
    return "cloudy";
  }
  return "clear";
}

function readDiskCache(configDir) {
  try {
    const file = path.join(configDir, "weather_cache.json");
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && Number.isFinite(parsed.fetchedAtMs) && parsed.data) {
      return parsed;
    }
  } catch {
    // ignore corrupt cache
  }
  return null;
}

function writeDiskCache(configDir, payload) {
  try {
    ensureMigratedConfigDir(configDir);
    const file = path.join(configDir, "weather_cache.json");
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, `${JSON.stringify(payload)}\n`, "utf8");
    fs.renameSync(tmp, file);
  } catch {
    // non-fatal
  }
}

async function fetchWeatherBackground(configDir, fetcher, refNowMs = Date.now()) {
  if (memCache.inFlight) return;
  memCache.inFlight = true;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  timer.unref?.();
  let ok = false;
  try {
    const doFetch = typeof fetcher === "function" ? fetcher : globalThis.fetch;
    if (typeof doFetch !== "function") return;
    const res = await doFetch("https://wttr.in/?format=j1", {
      signal: controller.signal,
      headers: { "User-Agent": "GemiPulse/3.4" },
    });
    if (!res?.ok) return;
    const json = await res.json();
    const cur = Array.isArray(json?.current_condition) ? json.current_condition[0] : null;
    if (!cur) return;
    const desc = cur?.weatherDesc?.[0]?.value || "";
    const condition = mapWeatherCodeToCondition(cur.weatherCode, desc);
    const area = json?.nearest_area?.[0]?.areaName?.[0]?.value || "";
    const nowMs = Date.now();
    const data = {
      condition,
      tempC: Number.isFinite(Number(cur.temp_C)) ? Number(cur.temp_C) : null,
      desc,
      area,
      updatedAt: new Date(nowMs).toISOString(),
    };
    memCache.fetchedAtMs = nowMs;
    memCache.backoffUntilMs = 0;
    memCache.data = data;
    writeDiskCache(configDir, { fetchedAtMs: nowMs, data });
    ok = true;
  } catch {
    // Handled in finally backoff
  } finally {
    if (!ok) {
      // Unified 10-minute backoff on non-2xx, bad JSON, or network error even when memCache.data is null (P1-8)
      const baseNow = Math.max(Date.now(), Number.isFinite(refNowMs) ? refNowMs : 0);
      memCache.backoffUntilMs = baseNow + 10 * 60 * 1000;
    }
    clearTimeout(timer);
    memCache.inFlight = false;
  }
}

/**
 * Non-blocking weather state getter (F16).
 * Strictly zero network requests when `enabled` is false (default).
 */
export function getCachedWeatherState(options = {}) {
  const enabled = Boolean(options.enabled);
  if (!enabled) {
    return { enabled: false, condition: "none", tempC: null, desc: "", area: "" };
  }
  const configDir = options.configDir || DEFAULT_CONFIG_DIR;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();

  if (!memCache.data) {
    const disk = readDiskCache(configDir);
    if (disk) {
      memCache.fetchedAtMs = disk.fetchedAtMs;
      memCache.data = disk.data;
    }
  }

  const stale = !memCache.data || nowMs - memCache.fetchedAtMs >= WEATHER_TTL_MS;
  if (stale && nowMs >= memCache.backoffUntilMs && options.noNetwork !== true) {
    fetchWeatherBackground(configDir, options.fetcher, nowMs);
  }

  if (!memCache.data) {
    return { enabled: true, condition: "none", tempC: null, desc: "", area: "" };
  }
  return {
    enabled: true,
    ...memCache.data,
  };
}

export function resetWeatherCacheForTests() {
  memCache = { fetchedAtMs: 0, backoffUntilMs: 0, data: null, inFlight: false };
}
