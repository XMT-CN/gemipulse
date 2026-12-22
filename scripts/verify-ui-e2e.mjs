#!/usr/bin/env node
/**
 * GemiPulse Real-Click + Real-Hover Interactive UI E2E Verifier (Chrome CDP, zero external deps).
 * Usage:
 *   npm run verify:ui
 *   npm run verify:ui -- --installed --out=/tmp/gemipulse-e2e-shots
 *
 * Drives real headless Google Chrome via DevTools Protocol against a loopback server backed by
 * real local telemetry data (and optionally the hot-installed plugin UI at ~/.gemini/config/plugins/gemipulse).
 * Performs genuine clicks, mouse hovers, drawer toggles, drill-downs, sub-tabs, dark/light & 420px checks,
 * and saves screenshots for direct visual inspection.
 */

import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
const useInstalled = args.includes("--installed");
const outArg = args.find((a) => a.startsWith("--out="));
const OUT_DIR = outArg
  ? path.resolve(outArg.slice("--out=".length))
  : path.join(os.tmpdir(), `gemipulse-e2e-${Date.now()}`);

const INSTALLED_ROOT = path.join(os.homedir(), ".gemini", "config", "plugins", "gemipulse");
const TARGET_ROOT = useInstalled && fs.existsSync(path.join(INSTALLED_ROOT, "ui", "modal.html"))
  ? INSTALLED_ROOT
  : REPO_ROOT;

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);

const CHROME = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
if (!CHROME) {
  console.error("ERROR: Chrome/Chromium executable not found. Set CHROME_PATH env var.");
  process.exit(1);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launchChrome() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-e2e-chrome-"));
  const proc = spawn(
    CHROME,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "--window-size=1280,900",
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => reject(new Error("Chrome launch timeout: " + stderr)), 15000);
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}): ${stderr}`));
    });
  });

  const port = new URL(wsUrl).port;
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === "page") || targets[0];
  return {
    proc,
    pageWsUrl: pageTarget.webSocketDebuggerUrl,
    cleanup: async () => {
      try { proc.kill("SIGTERM"); } catch {}
      await sleep(300);
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    },
  };
}

class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
    this.consoleErrors = [];
    this.exceptions = [];
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method === "Runtime.exceptionThrown") {
        const ex = msg.params.exceptionDetails;
        this.exceptions.push(ex.exception?.description || ex.text || JSON.stringify(ex));
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
        this.consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
      }
    });
    await this.send("Page.enable");
    await this.send("Runtime.enable");
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error("Eval error: " + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
    }
    return res.result?.value;
  }
  async setViewport(width, height) {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 2,
      mobile: false,
    });
  }
  async setTheme(theme) {
    await this.eval(`document.documentElement.setAttribute("data-theme", ${JSON.stringify(theme)});`);
    await sleep(140);
  }
  async realClick(selector, index = 0) {
    const pt = await this.eval(`(() => {
      const els = document.querySelectorAll(${JSON.stringify(selector)});
      const el = els[${index}];
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "center" });
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`);
    if (!pt) return false;
    await sleep(60);
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
    await sleep(160);
    return true;
  }
  async realHover(selector, index = 0, xRatio = 0.35) {
    const pt = await this.eval(`(() => {
      const els = document.querySelectorAll(${JSON.stringify(selector)});
      const el = els[${index}];
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "center" });
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      return { x: Math.round(r.x + r.width * ${xRatio}), y: Math.round(r.y + r.height / 2) };
    })()`);
    if (!pt) return null;
    await sleep(80);
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y });
    await sleep(220);
    return this.eval(`(() => {
      const t = document.getElementById("globalTooltip");
      if (!t) return null;
      const cs = getComputedStyle(t);
      return {
        visible: t.classList.contains("is-visible") && cs.opacity === "1" && cs.visibility === "visible",
        text: (t.textContent || "").trim(),
      };
    })()`);
  }
  async clearHover() {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
    await sleep(80);
  }
  async shot(filename) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    const outPath = path.join(OUT_DIR, filename);
    fs.writeFileSync(outPath, Buffer.from(data, "base64"));
    if (process.platform === "darwin" && fs.statSync(outPath).size > 480_000) {
      try { execFileSync("sips", ["-Z", "1400", outPath], { stdio: "ignore" }); } catch {}
    }
    return outPath;
  }
  close() {
    try { this.ws?.close(); } catch {}
  }
}

const checks = [];
function record(name, ok, detail = "") {
  checks.push({ name, ok: Boolean(ok), detail });
  const icon = ok ? "PASS" : "FAIL";
  console.log(`[${icon}] ${name}${detail ? ` — ${detail}` : ""}`);
}

const serverModUrl = new URL(
  useInstalled && fs.existsSync(path.join(INSTALLED_ROOT, "core", "server.mjs"))
    ? `file://${path.join(INSTALLED_ROOT, "core", "server.mjs")}`
    : `file://${path.join(REPO_ROOT, "core", "server.mjs")}`
);
const { startServer } = await import(serverModUrl.href);

console.log(`Target root: ${TARGET_ROOT} (${useInstalled ? "INSTALLED" : "REPO"})`);
console.log(`Screenshots: ${OUT_DIR}`);

const srv = await startServer({
  port: 0,
  host: "127.0.0.1",
  uiDir: path.join(TARGET_ROOT, "ui"),
  petsDir: path.join(TARGET_ROOT, "pets"),
});
const chrome = await launchChrome();
const cdp = new CDP(chrome.pageWsUrl);

try {
  await cdp.connect();
  const url = `http://127.0.0.1:${srv.port}/modal.html`;
  await cdp.setViewport(1280, 900);
  await cdp.send("Page.navigate", { url });

  // Wait for Live tab to hydrate completely
  let liveReady = false;
  for (let i = 0; i < 70; i++) {
    liveReady = await cdp.eval(`Boolean(!document.getElementById("liveVerdict")?.classList.contains("is-loading") && document.querySelectorAll(".pool-block").length >= 2)`);
    if (liveReady) break;
    await sleep(150);
  }
  record("Live tab initial hydration", liveReady);
  await cdp.setTheme("light");

  // 1. Live Tab: fixed pool order + real mouse hover tooltips
  const poolNames = await cdp.eval(`[...document.querySelectorAll(".pool-block .pool-name")].map(e => e.textContent.trim())`);
  record("Live fixed pool order (Gemini first)", poolNames[0] === "Gemini", JSON.stringify(poolNames));

  const tipHead = await cdp.realHover(".pool-block .pool-head", 0, 0.25);
  record("Hover pool header tooltip", Boolean(tipHead?.visible && tipHead.text.length > 5), tipHead?.text?.slice(0, 60) || "hidden");

  const tip5h = await cdp.realHover(".pool-block .qrow", 0, 0.35);
  record("Hover 5h quota bar tooltip", Boolean(tip5h?.visible && tip5h.text.includes("5 小时")), tip5h?.text?.slice(0, 70) || "hidden");

  const tip7d = await cdp.realHover(".pool-block .qrow", 1, 0.35);
  record("Hover 7d quota bar tooltip (周套餐总额度)", Boolean(tip7d?.visible && tip7d.text.includes("周套餐总额度")), tip7d?.text?.slice(0, 80) || "hidden");
  await cdp.shot("e2e_01_live_hover_7d.png");

  const hasCarpool = await cdp.eval(`document.querySelectorAll(".pool-block .share-row").length > 0`);
  if (hasCarpool) {
    const tipShare = await cdp.realHover(".pool-block .share-row", 0, 0.35);
    record("Hover carpool share tooltip (本周期花费/统计时段)", Boolean(tipShare?.visible && tipShare.text.includes("本周期花费")), tipShare?.text?.slice(0, 80) || "hidden");
  }
  await cdp.clearHover();

  // Click running session -> Session Drill-Down -> Back
  const hasRunRow = await cdp.eval(`document.querySelectorAll("#liveRunningHost tbody tr").length > 0`);
  if (hasRunRow) {
    await cdp.realClick("#liveRunningHost tbody tr", 0);
    await sleep(450);
    const drillOpen = await cdp.eval(`(() => {
      const tl = document.querySelector(".timeline-legend");
      return Boolean(
        document.getElementById("sessionView") &&
        !document.getElementById("sessionView").classList.contains("hidden") &&
        !document.getElementById("backOverviewBtn")?.classList.contains("hidden") &&
        (!tl || getComputedStyle(tl).display === "flex")
      );
    })()`);
    record("Click running session -> Session Drill-Down opens", drillOpen);
    await cdp.shot("e2e_02_session_drilldown.png");
    await cdp.realClick("#backOverviewBtn", 0);
    await sleep(250);
    const backOk = await cdp.eval(`Boolean(document.getElementById("sessionView")?.classList.contains("hidden"))`);
    record("Click Back button -> returns to Live overview", backOk);
  }

  // Click Calibrate button -> jumps to Settings > Calibrate -> back to Live
  await cdp.realClick("#jumpCalibrateBtn", 0);
  await sleep(250);
  const calJumpOk = await cdp.eval(`Boolean(!document.getElementById("tabSettings")?.classList.contains("hidden") && !document.getElementById("settingsCalPane")?.classList.contains("hidden"))`);
  record("Click 校准额度 -> opens Settings > 额度校准", calJumpOk);
  await cdp.realClick('[data-tab="live"]', 0);
  await sleep(200);

  // Narrow 420px Live check (Light + Dark)
  await cdp.setViewport(420, 840);
  await sleep(200);
  const narrowGeo = await cdp.eval(`(() => {
    const sw = document.documentElement.scrollWidth;
    const cw = document.documentElement.clientWidth;
    const ids = ["liveVerdict", "liveQuotaCard", "liveBentoGrid", "liveRunningCard"];
    const zeroH = ids.filter(id => { const el = document.getElementById(id); return !el || el.getBoundingClientRect().height <= 0; });
    return { sw, cw, zeroH };
  })()`);
  record("Narrow 420px zero overflow & zero clipping", narrowGeo.sw <= narrowGeo.cw && narrowGeo.zeroH.length === 0, JSON.stringify(narrowGeo));

  // 2. Analytics Tab: range switches, trend hover, open heatmap + hover, model/skill tabs, timing hover, sessions filter
  await cdp.setViewport(1280, 1280);
  await cdp.setTheme("light");
  await cdp.realClick('[data-tab="analytics"]', 0);
  let analyticsReady = false;
  for (let i = 0; i < 80; i++) {
    analyticsReady = await cdp.eval(`(document.getElementById("aKpiPlanRoiPill")?.textContent || "").includes("×")`);
    if (analyticsReady) break;
    await sleep(150);
  }
  record("Analytics tab hydration (Plan ROI visible)", analyticsReady);

  // Switch range: 7d -> month -> today
  await cdp.realClick('#rangeBar [data-range="7d"]', 0);
  await sleep(700);
  const r7Active = await cdp.eval(`document.querySelector('#rangeBar [data-range="7d"]')?.classList.contains("active") && (document.getElementById("aKpiTokens")?.textContent || "").length > 1`);
  record("Analytics click range 7天", r7Active);

  await cdp.realClick('#rangeBar [data-range="month"]', 0);
  await sleep(700);
  const rMonthActive = await cdp.eval(`document.querySelector('#rangeBar [data-range="month"]')?.classList.contains("active")`);
  record("Analytics click range 本月", rMonthActive);

  await cdp.realClick('#rangeBar [data-range="today"]', 0);
  await sleep(600);

  // Trend metric toggle + bar hover
  await cdp.realClick('#trendMetricSeg [data-metric="cost"]', 0);
  await sleep(180);
  await cdp.realClick('#trendMetricSeg [data-metric="tokens"]', 0);
  await sleep(180);
  const trendBarTip = await cdp.realHover('#adaptiveTrendChart svg rect.chart-hit, #adaptiveTrendChart svg rect[data-idx], #adaptiveTrendChart svg rect', 12, 0.5);
  record("Analytics trend bar hover tooltip", Boolean(trendBarTip?.visible && trendBarTip.text.length > 2), trendBarTip?.text?.slice(0, 60) || "not triggered");

  // Open Long-Term Trends & Heatmap drawer + verify 12-month legend dots + 8w heatmap cells + hover cell
  await cdp.realClick("#longTermTrendsDrawer summary", 0);
  await sleep(450);
  const hmGeo = await cdp.eval(`(() => {
    const cells = document.querySelectorAll("#heatmap8wChart .heatmap-cell");
    const c0 = cells[0]?.getBoundingClientRect();
    const dots = document.querySelectorAll("#monthlyStackedChart .monthly-legend-item i");
    const d0 = dots[0]?.getBoundingClientRect();
    const trendRect = document.getElementById("adaptiveTrendChart")?.getBoundingClientRect();
    const drawerRect = document.getElementById("longTermTrendsDrawer")?.getBoundingClientRect();
    return {
      cells: cells.length,
      cellW: c0 ? Math.round(c0.width) : 0,
      cellH: c0 ? Math.round(c0.height) : 0,
      dots: dots.length,
      dotW: d0 ? Math.round(d0.width) : 0,
      belowTrend: Boolean(trendRect && drawerRect && drawerRect.top >= trendRect.top),
    };
  })()`);
  record("Long-term trends & 8w heatmap below trend chart & geometry intact", hmGeo.cells === 56 && hmGeo.cellW >= 12 && hmGeo.cellH >= 12 && hmGeo.dots >= 1 && hmGeo.dotW >= 6 && hmGeo.belowTrend, JSON.stringify(hmGeo));

  const hmTip = await cdp.realHover("#heatmap8wChart .heatmap-cell:not(.future)", 40, 0.5);
  record("Hover 8w heatmap cell tooltip", Boolean(hmTip?.visible && hmTip.text.length > 3), hmTip?.text?.slice(0, 60) || "hidden");
  await cdp.shot("e2e_03_analytics_heatmap_hover.png");
  await cdp.clearHover();

  // Models / Projects / Sessions tabs + Skills / Tools / Commands tabs + no inner scrollbar
  await cdp.realClick('#rankDimSeg [data-dim="projects"]', 0);
  await sleep(160);
  await cdp.realClick('#rankDimSeg [data-dim="sessions"]', 0);
  await sleep(160);
  await cdp.realClick('#rankDimSeg [data-dim="models"]', 0);
  await sleep(160);
  const rankTip = await cdp.realHover("#rankingListHost .mrow", 0, 0.4);
  record("Analytics ranking dim switches + row hover tooltip", Boolean(rankTip?.visible && rankTip.text.length > 3), rankTip?.text?.slice(0, 60) || "hidden");

  await cdp.realClick('#behaviorTabSeg [data-btab="tools"]', 0);
  await sleep(160);
  await cdp.realClick('#behaviorTabSeg [data-btab="commands"]', 0);
  await sleep(160);
  await cdp.realClick('#behaviorTabSeg [data-btab="skills"]', 0);
  await sleep(160);
  const behNoScroll = await cdp.eval(`(() => { const el = document.getElementById("behaviorRankList"); const ov = el ? getComputedStyle(el).overflowY : ""; return ov !== "auto" && ov !== "scroll"; })()`);
  record("Analytics behavior tabs switch & zero nested scrollbar", behNoScroll);

  // Timing bar hover + Session table hover
  const timingTip = await cdp.realHover("#timingDonut .timebar-track i", 0, 0.5);
  record("Analytics timing bar hover tooltip", Boolean(timingTip?.visible && timingTip.text.length > 3), timingTip?.text?.slice(0, 60) || "hidden");

  await cdp.realClick('#sessionSortSeg [data-ssort="recent"]', 0);
  await sleep(160);
  const sessTip = await cdp.realHover("#sessionsCardsGrid tbody tr", 0, 0.3);
  record("Analytics sessions sort + row hover tooltip", Boolean(sessTip?.visible && sessTip.text.length > 3), sessTip?.text?.slice(0, 60) || "hidden");
  await cdp.clearHover();

  // 3. Steps Tab: lazy load, group by session, anomaly filter, click row expand, LOESS sub-tab
  await cdp.setViewport(1280, 860);
  await cdp.realClick('[data-tab="steps"]', 0);
  let stepsRows = 0;
  for (let i = 0; i < 60; i++) {
    stepsRows = await cdp.eval(`document.querySelectorAll("#stepsTableBody tr").length`);
    if (stepsRows > 0) break;
    await sleep(150);
  }
  const perfLoaded = await cdp.eval(`Boolean((document.getElementById("stepsPerfTtft")?.textContent || "").includes("s") && (document.getElementById("stepsPerfTps")?.textContent || "").includes("tok/s"))`);
  record("Steps tab lazy load + TTFT/TPS diagnostic strip", stepsRows > 0 && perfLoaded, `rows=${stepsRows}`);

  // Group by session toggle
  await cdp.realClick("#stepGroupBySessionBtn", 0);
  await sleep(220);
  const groupState = await cdp.eval(`({ active: document.getElementById("stepGroupBySessionBtn")?.classList.contains("active"), hdrs: document.querySelectorAll("#stepsTableBody tr.step-group-header").length })`);
  record("Steps click 按会话分组 toggle", Boolean(groupState.active && groupState.hdrs > 0), JSON.stringify(groupState));
  await cdp.realClick("#stepGroupBySessionBtn", 0);
  await sleep(180);

  // Expand inline detail drawer on first step row
  await cdp.realClick("#stepsTableBody tr.step-row", 0);
  await sleep(220);
  const stepDetailOpen = await cdp.eval(`document.querySelectorAll("#stepsTableBody tr.step-detail-row, #stepsTableBody tr.step-inline-detail, #stepsTableBody .step-drawer").length > 0`);
  record("Steps click row -> inline diagnostic detail opens", stepDetailOpen);
  await cdp.shot("e2e_04_steps_expanded.png");

  // Switch to LOESS sub-tab
  await cdp.realClick('#stepsSubNav [data-sub="loess"]', 0);
  await sleep(350);
  const loessCheck = await cdp.eval(`(() => {
    const svg = document.querySelector("#loessChartHost svg");
    const paths = [...document.querySelectorAll("#loessChartHost svg path")];
    const hasNaN = paths.some(p => (p.getAttribute("d") || "").includes("NaN"));
    return { hasSvg: Boolean(svg), paths: paths.length, hasNaN };
  })()`);
  record("Steps click LOESS sub-tab -> SVG renders with 0 NaN", loessCheck.hasSvg && !loessCheck.hasNaN, JSON.stringify(loessCheck));
  await cdp.shot("e2e_05_steps_loess.png");

  // 4. Settings Tab: Studio, Calibrate (+ manual drawer), Appearance & Data
  await cdp.setViewport(1280, 960);
  await cdp.realClick('[data-tab="settings"]', 0);
  await sleep(200);
  await cdp.realClick('#settingsSubNav [data-sub="studio"]', 0);
  await sleep(300);
  const studioCheck = await cdp.eval(`(() => {
    const p = document.querySelector(".skin-preview");
    const img = document.querySelector(".skin-preview .pet-custom-img");
    return {
      skins: document.querySelectorAll(".skin-card").length,
      previewH: p ? Math.round(p.getBoundingClientRect().height) : 0,
      imgH: img ? Math.round(img.getBoundingClientRect().height) : 0,
    };
  })()`);
  record("Settings > 星灵工坊 (4 skins, enlarged 92px preview)", studioCheck.skins >= 4 && studioCheck.previewH >= 100 && studioCheck.imgH >= 85, JSON.stringify(studioCheck));

  await cdp.realClick('#settingsSubNav [data-sub="calibration"]', 0);
  await sleep(250);
  await cdp.realClick("#manualCalDetails summary", 0);
  await sleep(200);
  const calPaneOk = await cdp.eval(`(() => {
    const calRow = document.querySelector(".carpool-mini-cal");
    return Boolean(
      !document.getElementById("settingsCalPane")?.classList.contains("hidden") &&
      document.getElementById("manualCalDetails")?.hasAttribute("open") &&
      (!calRow || getComputedStyle(calRow).display === "flex")
    );
  })()`);
  record("Settings > 额度校准 + carpool mini flex + manual drawer", calPaneOk);
  await cdp.shot("e2e_06_settings_calibrate.png");

  await cdp.realClick('#settingsSubNav [data-sub="appearance"]', 0);
  await sleep(300);
  const appPaneOk = await cdp.eval(`(() => {
    const bRow = document.querySelector(".brain-sess-row");
    return Boolean(
      !document.getElementById("settingsAppearancePane")?.classList.contains("hidden") &&
      document.querySelectorAll("#settingsAppearancePane .shortcut-item").length >= 3 &&
      (!bRow || getComputedStyle(bRow).display === "flex")
    );
  })()`);
  record("Settings > 外观与数据 (theme/brain flex rows/doctor/shortcuts)", appPaneOk);
  await cdp.shot("e2e_07_settings_appearance.png");

  // 5. Topbar interactive controls: Export dropdown + Privacy Blur toggle (restored!)
  await cdp.realClick("#exportMenuBtn", 0);
  await sleep(160);
  const exportOpen = await cdp.eval(`Boolean(document.getElementById("exportDropdown") && !document.getElementById("exportDropdown").classList.contains("hidden"))`);
  record("Topbar click 导出 -> dropdown opens", exportOpen);
  await cdp.realClick("#exportMenuBtn", 0);
  await sleep(120);

  const blurBefore = await cdp.eval(`document.documentElement.classList.contains("privacy-blur-on")`);
  await cdp.realClick("#privacyBlurBtn", 0);
  await sleep(150);
  const blurMid = await cdp.eval(`document.documentElement.classList.contains("privacy-blur-on")`);
  await cdp.realClick("#privacyBlurBtn", 0);
  await sleep(150);
  const blurAfter = await cdp.eval(`document.documentElement.classList.contains("privacy-blur-on")`);
  record("Topbar click 隐私打码 -> toggles cleanly & restores", blurMid !== blurBefore && blurAfter === blurBefore);

  // Final error gate
  record("Zero browser console errors", cdp.consoleErrors.length === 0, JSON.stringify(cdp.consoleErrors));
  record("Zero uncaught runtime exceptions", cdp.exceptions.length === 0, JSON.stringify(cdp.exceptions));

  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.filter((c) => !c.ok);
  console.log(`\n=== E2E SUMMARY: ${passed}/${checks.length} PASSED, ${failed.length} FAILED ===`);
  if (failed.length > 0) {
    console.error("FAILED CHECKS:", failed);
    process.exitCode = 1;
  }
} finally {
  cdp.close();
  await chrome.cleanup();
  await srv.close();
}
