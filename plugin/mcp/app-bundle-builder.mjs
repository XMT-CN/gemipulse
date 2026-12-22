import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const UI_DIR = path.resolve(__dirname, "../../ui");
export const PETS_DIR = path.resolve(__dirname, "../../pets");
export const PREBUILT_HTML_PATH = path.resolve(__dirname, "dashboard.html");

const HOST_ADAPT_CSS = `
:root[data-theme-mode="system"] {
  --modal-bg: var(--color-background-primary, #0e0f12);
  --card-bg: var(--color-background-secondary, #15171c);
  --card-bg-hover: var(--color-background-tertiary, rgba(255, 255, 255, 0.055));
  --border-subtle: var(--color-border-primary, rgba(255, 255, 255, 0.08));
  --border-soft: var(--color-border-secondary, rgba(255, 255, 255, 0.06));
  --text-primary: var(--color-text-primary, #f4f5f7);
  --text-secondary: var(--color-text-secondary, #c4c9d4);
  --text-muted: var(--color-text-tertiary, #8b92a1);
  --text-dim: var(--color-text-disabled, #6f7685);
}
:root[data-theme-mode="system"][data-theme="light"] {
  --modal-bg: var(--color-background-primary, #f7f7f8);
  --card-bg: var(--color-background-secondary, #ffffff);
  --card-bg-hover: var(--color-background-tertiary, rgba(17, 19, 24, 0.035));
  --border-subtle: var(--color-border-primary, rgba(17, 19, 24, 0.09));
  --border-soft: var(--color-border-secondary, rgba(17, 19, 24, 0.07));
  --text-primary: var(--color-text-primary, #111318);
  --text-secondary: var(--color-text-secondary, #3f4552);
  --text-muted: var(--color-text-tertiary, #5a6070);
  --text-dim: var(--color-text-disabled, #8c93a3);
}
:root[data-theme-mode="system"][data-theme="light"] thead th { background: var(--color-background-secondary, #f1f5f9); }
html, body.modal-body { height: auto; min-height: 100%; overflow-x: hidden; overflow-y: visible; }
.modal-shell { min-height: 540px; height: auto; flex: 1; border-radius: 10px; border-color: var(--border-subtle); }
.top-deck { cursor: default; }
#closeBtn { display: none !important; }
`;

const FALLBACK_PACK_META = [
  { id: "gemini-neko-tan", name: "双子猫娘 · 胖次狐Q版", accentColor: "#8b5cf6", description: "胖次狐系蓝紫粉渐变异瞳双子猫娘 Q 版伴侣，配四芒星发饰、蓬松猫尾与 Nano Banana 香蕉画笔调色盘", builtin: true, pixelated: false },
  { id: "gemini-ichimaru", name: "星瞳呆毛 · Ichimaru Q版", accentColor: "#38bdf8", description: "日推爆款 Ichimaru 系银白短发双呆毛星瞳 Q 版伴侣，左眼巨型四芒星随状态闪耀变色，配谷歌四色十字星项链、红黑条纹发卡与全 18 姿态零跳变动作包。", builtin: true, pixelated: false },
  { id: "gemini-neko-pixel", name: "像素猫娘 · 胖次狐像素版", accentColor: "#a855f7", description: "胖次狐系双子猫娘 32-bit 复古点阵像素风伴侣：蓝紫粉渐变异瞳猫娘化身锐利网格像素精灵，支持原生 nearest-neighbor 清晰渲染与全 18 姿态零跳变动作包。", builtin: true, pixelated: true },
  { id: "gemini-ichimaru-pixel", name: "像素星瞳 · Ichimaru 像素版", accentColor: "#0ea5e9", description: "致敬 Ichimaru (@iiiichimarU_03) 经典星瞳呆毛设定的 32-bit 复古像素版桌面伴侣：银白短发双悬浮呆毛、巨型四角星异瞳与四色星项链精确落格，原生锐利像素渲染。", builtin: true, pixelated: true },
];

function buildEmbeddedPetsData(petsDir = PETS_DIR) {
  const pets = [];
  const assetDataUris = {};
  const userPetsDir = path.join(os.homedir(), ".gemini", "config", "gemipulse", "pets");
  for (const meta of FALLBACK_PACK_META) {
    const builtinPackDir = path.join(petsDir, meta.id);
    const userPackDir = path.join(userPetsDir, meta.id);
    const packDir = fs.existsSync(builtinPackDir) ? builtinPackDir : (fs.existsSync(userPackDir) ? userPackDir : builtinPackDir);
    const manifestPath = path.join(packDir, "pet.json");
    let manifest = null;
    if (fs.existsSync(manifestPath)) {
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      } catch {
        manifest = null;
      }
    }
    const idlePath = path.join(packDir, "idle.png");
    let idleDataUri = null;
    if (fs.existsSync(idlePath)) {
      try {
        const stat = fs.statSync(idlePath);
        if (stat.isFile() && stat.size <= 512 * 1024) {
          const b64 = fs.readFileSync(idlePath).toString("base64");
          idleDataUri = `data:image/png;base64,${b64}`;
          assetDataUris[`${meta.id}:idle.png`] = idleDataUri;
        }
      } catch {
        idleDataUri = null;
      }
    }
    pets.push({
      id: manifest?.id || meta.id,
      name: manifest?.name || meta.name,
      type: manifest?.type || "states",
      pixelated: Boolean(manifest?.pixelated ?? meta.pixelated),
      builtin: meta.builtin ?? fs.existsSync(builtinPackDir),
      accentColor: manifest?.accentColor || meta.accentColor,
      description: manifest?.description || meta.description,
      ...(idleDataUri ? { idleDataUri, states: { idle: idleDataUri } } : {}),
    });
  }
  return { pets, assetDataUris };
}

function createMcpBridgeShim(embeddedPetsData) {
  return `(() => {
  'use strict';
  const EMBEDDED_PETS = ${JSON.stringify(embeddedPetsData.pets)};
  const EMBEDDED_ASSETS = ${JSON.stringify(embeddedPetsData.assetDataUris)};
  let nextRpcId = 1, activeTools = 0, ready = false, initialConsumed = false, refreshNext = false;
  let cachedResult = null;
  const analyticsCache = new Map();
  const ANALYTICS_CACHE_TTL_MS = 8000;
  const ANALYTICS_CACHE_MAX = 16;
  let analyticsInFlight = false;
  let pendingAnalyticsSlot = null;
  const clearAnalyticsCache = () => { cachedResult = null; analyticsCache.clear(); };
  const putAnalyticsCache = (key, data) => {
    if (!key || !data || typeof data !== 'object') return;
    if (analyticsCache.has(key)) analyticsCache.delete(key);
    analyticsCache.set(key, { ts: Date.now(), data });
    if (analyticsCache.size > ANALYTICS_CACHE_MAX) {
      const oldest = analyticsCache.keys().next().value;
      analyticsCache.delete(oldest);
    }
  };
  const pendingRpc = new Map(), toolQueue = [], resultWaiters = [];
  let resolveReady;
  const readyPromise = new Promise((r) => { resolveReady = r; });

  const sendRpc = (msg) => {
    if (window.parent && window.parent !== window) window.parent.postMessage(msg, '*');
  };
  const callParent = (method, params) => new Promise((resolve, reject) => {
    const id = nextRpcId++;
    pendingRpc.set(id, { resolve, reject });
    sendRpc({ jsonrpc: '2.0', id, method, params });
  });
  const callTool = (name, args) => new Promise((resolve, reject) => {
    const run = () => {
      activeTools++;
      callParent('tools/call', { name, arguments: args || {} })
        .then((res) => {
          if (res?.isError) throw new Error(res.content?.[0]?.text || 'Tool call failed');
          resolve(res?.structuredContent ?? {});
        })
        .catch(reject)
        .finally(() => { activeTools--; if (toolQueue.length) toolQueue.shift()(); });
    };
    if (activeTools < 4) run(); else toolQueue.push(run);
  });
  // Coalesce rapid analytics switches: keep at most 1 in-flight + 1 latest queued call so stale clicks never pile up in MCP RPC.
  const callAnalyticsCoalesced = (args, cacheKey) => new Promise((resolve, reject) => {
    const execute = (slot) => {
      analyticsInFlight = true;
      callTool('get_usage_analytics', slot.args)
        .then((data) => {
          if (slot.cacheKey && !slot.args.refresh) putAnalyticsCache(slot.cacheKey, data);
          else if (slot.cacheKey) putAnalyticsCache(slot.cacheKey, data);
          slot.resolve(data);
        })
        .catch(slot.reject)
        .finally(() => {
          analyticsInFlight = false;
          if (pendingAnalyticsSlot) {
            const nextSlot = pendingAnalyticsSlot;
            pendingAnalyticsSlot = null;
            execute(nextSlot);
          }
        });
    };
    const slot = { args, cacheKey, resolve, reject };
    if (!analyticsInFlight) {
      execute(slot);
      return;
    }
    if (pendingAnalyticsSlot) {
      const superseded = pendingAnalyticsSlot;
      pendingAnalyticsSlot = slot;
      const abortErr = new Error('Superseded analytics request');
      abortErr.name = 'AbortError';
      superseded.reject(abortErr);
      return;
    }
    pendingAnalyticsSlot = slot;
  });

  function getStoredThemeMode() {
    try {
      return (
        localStorage.getItem('gemipulse.themeMode') ||
        localStorage.getItem('gemipulse-theme-mode') ||
        localStorage.getItem('agy-pet-theme-mode') ||
        'system'
      );
    } catch {
      return 'system';
    }
  }

  function syncThemeModeAttr() {
    const mode = window.GemiPulseTheme?.getMode?.() || window.__gemipulseThemeMode || getStoredThemeMode();
    document.documentElement.setAttribute('data-theme-mode', mode);
    return mode;
  }
  syncThemeModeAttr();
  if (typeof MutationObserver === 'function') {
    new MutationObserver(() => {
      syncThemeModeAttr();
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  function applyHostContext(ctx) {
    if (!ctx || typeof ctx !== 'object') return;
    if (ctx.theme === 'light' || ctx.theme === 'dark') {
      if (window.GemiPulseTheme && typeof window.GemiPulseTheme.setHostTheme === 'function') {
        window.GemiPulseTheme.setHostTheme(ctx.theme);
      }
      const mode = syncThemeModeAttr();
      if (mode === 'system') {
        document.documentElement.setAttribute('data-theme', ctx.theme);
        document.documentElement.style.colorScheme = ctx.theme;
      }
    }
    const vars = ctx.styles?.variables;
    if (vars && typeof vars === 'object') {
      for (const [k, v] of Object.entries(vars)) {
        if (k.startsWith('--') && v != null) document.documentElement.style.setProperty(k, String(v));
      }
    }
  }

  function handleToolResult(sc) {
    cachedResult = { data: sc, ts: Date.now() };
    const hadWaiter = resultWaiters.length > 0;
    while (resultWaiters.length) resultWaiters.shift()(sc);
    const activeRange = document.querySelector('.range-pill.active')?.dataset?.range || 'today';
    const isSpecificTarget =
      (sc.view === 'model' && sc.model) ||
      (sc.view === 'session' && sc.session?.conversationId);
    const activeTabBtn = document.querySelector('.main-tab-btn.active')?.dataset?.tab || 'live';
    const isSessionView = Boolean(
      document.getElementById('sessionView') &&
      !document.getElementById('sessionView').classList.contains('hidden')
    );
    const userInOtherTab = isSessionView || (activeTabBtn && activeTabBtn !== 'live');
    const needsSwitch =
      isSpecificTarget ||
      (sc.range && sc.range !== activeRange) ||
      (!hadWaiter && !userInOtherTab);
    if (!needsSwitch || typeof window.__agyModalSetView !== 'function') return;
    if (sc.range === 'custom' && sc.dateRange) {
      const f = document.getElementById('customFromInput'), t = document.getElementById('customToInput');
      if (f && sc.dateRange.start) f.value = sc.dateRange.start;
      if (t && sc.dateRange.end) t.value = sc.dateRange.end;
    }
    const pill = sc.range ? document.querySelector('.range-pill[data-range="' + sc.range + '"]') : null;
    if (pill && !pill.classList.contains('active')) pill.click();
    if (sc.view === 'model' && sc.model) window.__agyModalSetView('model', sc.model);
    else if (sc.view === 'session' && sc.session?.conversationId) window.__agyModalSetView('session', sc.session.conversationId);
    else if (!userInOtherTab) window.__agyModalSetView('overview', '');
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window.parent) return;
    const msg = ev.data;
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;
    if (msg.id !== undefined && (Object.hasOwn(msg, 'result') || Object.hasOwn(msg, 'error'))) {
      const p = pendingRpc.get(msg.id);
      if (!p) return;
      pendingRpc.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || 'JSON-RPC error')); else p.resolve(msg.result);
      return;
    }
    if (msg.method === 'ping' || msg.method === 'ui/resource-teardown') {
      if (msg.id !== undefined) sendRpc({ jsonrpc: '2.0', id: msg.id, result: {} });
    } else if (msg.method === 'ui/notifications/host-context-changed') {
      applyHostContext(msg.params);
    } else if (msg.method === 'ui/notifications/tool-result') {
      const sc = msg.params?.structuredContent;
      if (sc && typeof sc === 'object' && (sc.kpi || sc.view)) handleToolResult(sc);
    } else if (msg.id !== undefined) {
      sendRpc({ jsonrpc: '2.0', id: msg.id, result: {} });
    }
  });

  window.EventSource = class NoopEventSource {
    constructor() { this.readyState = 2; }
    addEventListener() {}
    removeEventListener() {}
    close() {}
  };

  const jsonRes = (data, status = 200) => new Response(JSON.stringify(data), {
    status, headers: { 'Content-Type': 'application/json' },
  });
  let studioCache = null;
  let studioReq = null;
  const clearStudioCache = () => { studioCache = null; studioReq = null; };
  const hydratePetForMcp = (pet) => {
    if (!pet || typeof pet !== 'object') return pet;
    const embeddedIdle = EMBEDDED_ASSETS[pet.id + ':idle.png'];
    const idleUri =
      (typeof pet.idleDataUri === 'string' && pet.idleDataUri.startsWith('data:')) ? pet.idleDataUri :
      (typeof pet.previewUrl === 'string' && pet.previewUrl.startsWith('data:')) ? pet.previewUrl :
      embeddedIdle;
    if (!idleUri) return pet;
    return {
      ...pet,
      previewUrl: idleUri,
      idleDataUri: idleUri,
      assetUrls: { ...(pet.assetUrls || {}), idle: idleUri },
      states: { ...(pet.states || {}), idle: idleUri },
    };
  };
  const fetchPetStudio = async () => {
    if (studioCache && (Date.now() - studioCache.ts) < 1000) return studioCache.data;
    if (!studioReq) {
      studioReq = callTool('get_pet_studio', {})
        .then((data) => {
          const hydrated = {
            ...data,
            pets: Array.isArray(data?.pets) ? data.pets.map(hydratePetForMcp) : EMBEDDED_PETS,
          };
          studioCache = { data: hydrated, ts: Date.now() };
          return hydrated;
        })
        .finally(() => { studioReq = null; });
    }
    return studioReq;
  };
  const origFetch = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://local');
    if (url.pathname === '/api/refresh') {
      clearAnalyticsCache();
      refreshNext = true;
      return jsonRes({ ok: true });
    }
    if (url.pathname === '/api/quota/parse' && init?.method?.toUpperCase() === 'POST') {
      try {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        return jsonRes(await callTool('parse_quota_text', body));
      } catch (err) {
        return jsonRes({ ok: false, error: err?.message || 'Quota parse failed' }, 400);
      }
    }
    if (url.pathname === '/api/quota/calibrate' && init?.method?.toUpperCase() === 'POST') {
      try {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        clearAnalyticsCache();
        return jsonRes(await callTool('calibrate_quota', body));
      } catch (err) {
        return jsonRes({ ok: false, error: err?.message || 'Calibration failed' }, 400);
      }
    }
    if (url.pathname === '/api/brain-stats') {
      try {
        const refresh = url.searchParams.get('refresh') === '1';
        return jsonRes(await callTool('get_brain_stats', { refresh }));
      } catch (err) {
        return jsonRes({ ok: false, error: err?.message || 'Brain stats failed' }, 500);
      }
    }
    if (url.pathname === '/api/reveal-path' && init?.method?.toUpperCase() === 'POST') {
      try {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        return jsonRes(await callTool('reveal_brain_path', body));
      } catch (err) {
        return jsonRes({ ok: false, error: err?.message || 'Reveal path rejected' }, 403);
      }
    }
    if (url.pathname === '/api/achievements') {
      try {
        const data = await fetchPetStudio();
        return jsonRes({ ok: true, achievements: data?.achievements || null });
      } catch (err) {
        return jsonRes({ ok: false, error: err?.message || 'Achievements failed' }, 500);
      }
    }
    if (url.pathname === '/api/doctor') {
      try {
        return jsonRes(await callTool('get_doctor', {}));
      } catch (err) {
        return jsonRes({ ok: false, error: err?.message || 'Doctor check failed' }, 500);
      }
    }
    if (url.pathname === '/api/export') {
      try {
        const method = init?.method?.toUpperCase() || 'GET';
        let args = {};
        if (method === 'POST') {
          args = init?.body ? JSON.parse(String(init.body)) : {};
        } else {
          for (const k of ['format', 'range', 'startDate', 'endDate', 'from', 'to', 'pool', 'clientSource']) {
            const v = url.searchParams.get(k);
            if (v) args[k] = v;
          }
        }
        return jsonRes(await callTool('export_report', args));
      } catch (err) {
        return jsonRes({ ok: false, error: err?.message || 'Export failed' }, 400);
      }
    }
    if (url.pathname === '/api/settings/backup') {
      try {
        return jsonRes(await callTool('backup_settings', {}));
      } catch (err) {
        return jsonRes({ ok: false, error: err?.message || 'Backup failed' }, 500);
      }
    }
    if (url.pathname === '/api/settings/import' && init?.method?.toUpperCase() === 'POST') {
      try {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        clearStudioCache();
        clearAnalyticsCache();
        return jsonRes(await callTool('import_settings', body));
      } catch (err) {
        return jsonRes({ ok: false, error: err?.message || 'Import failed' }, 400);
      }
    }
    if (url.pathname === '/api/analytics/steps' || url.pathname === '/api/steps') {
      await Promise.race([readyPromise, new Promise((r) => setTimeout(r, 1500))]);
      const p = url.searchParams;
      const include = p.get('include') || 'steps';
      const tabScope = include === 'loess' ? 'loess' : 'steps';
      const args = { view: 'overview', range: p.get('range') || 'today', tabScope };
      for (const k of ['from', 'to', 'day', 'workspace', 'skill', 'command', 'pool', 'stepModel', 'clientSource', 'tool', 'loessMetric']) {
        const v = p.get(k);
        if (v) args[k] = v;
      }
      if (refreshNext) { args.refresh = true; refreshNext = false; }
      const d = await callTool('get_usage_analytics', args);
      return jsonRes({
        ok: true,
        range: d.range,
        dateRange: d.dateRange,
        include,
        stepDetails: d.stepDetails ?? null,
        stepDetailsTotal: d.stepDetailsTotal ?? 0,
        loess: d.loess ?? null,
        perfSummary: d.perfSummary ?? null,
        models: d.models ?? [],
      });
    }
    if (url.pathname === '/api/analytics') {
      await Promise.race([readyPromise, new Promise((r) => setTimeout(r, 1500))]);
      const p = url.searchParams;
      const isBgSync = p.get('_bg') === '1';
      const reqView = p.get('view') || 'overview';
      const reqModel = p.get('model') || '';
      const reqRange = p.get('range') || 'today';
      const cacheParams = new URLSearchParams(p);
      cacheParams.delete('_bg');
      cacheParams.sort();
      const cacheKey = cacheParams.toString();
      if (!initialConsumed) {
        initialConsumed = true;
        if (!cachedResult) await new Promise((r) => {
          const timer = setTimeout(r, 400);
          resultWaiters.push(() => { clearTimeout(timer); r(); });
        });
      }
      if (!refreshNext && !isBgSync) {
        const hit = analyticsCache.get(cacheKey);
        if (hit && Date.now() - hit.ts < ANALYTICS_CACHE_TTL_MS) {
          return jsonRes(hit.data);
        }
      }
      if (!refreshNext && cachedResult && Date.now() - cachedResult.ts < 3000) {
        const d = cachedResult.data;
        const reqFrom = p.get('from') || '';
        const reqTo = p.get('to') || '';
        const reqSort = p.get('sort') || '';
        const reqTab = p.get('tab') || '';
        const reqPool = p.get('pool') || '';
        const reqClientSource = p.get('clientSource') || '';
        const reqDay = p.get('day') || '';
        const reqPageSize = Number(p.get('pageSize') || 10);
        const cachedSort = d.insights?.activeFilters?.sort || '';
        const cachedPool = d.insights?.activeFilters?.pool || 'all';
        const cachedClientSource = d.insights?.activeFilters?.clientSource || 'all';
        const cachedDay = d.insights?.activeFilters?.day || '';
        const match =
          d.view === reqView &&
          (!d.range || d.range === reqRange) &&
          (!reqFrom || d.dateRange?.start === reqFrom) &&
          (!reqTo || d.dateRange?.end === reqTo) &&
          (!reqSort || reqSort === cachedSort) &&
          (!reqTab || reqTab === 'models') &&
          (!reqPool || reqPool === cachedPool) &&
          (!reqClientSource || reqClientSource === cachedClientSource) &&
          (!reqDay || reqDay === cachedDay) &&
          reqPageSize === 10 &&
          (reqView !== 'model' || d.model === reqModel) &&
          (reqView !== 'session' || d.session?.conversationId === (p.get('session') || ''));
        if (match && !p.get('tool') && !p.get('workspace') && !p.get('skill') && !p.get('command') && !p.get('stepModel') && !p.get('q') && (Number(p.get('page') || 1) === 1)) {
          cachedResult = null;
          putAnalyticsCache(cacheKey, d);
          return jsonRes(d);
        }
      }
      const args = { view: reqView, range: reqRange };
      for (const k of ['model', 'session', 'from', 'to', 'day', 'workspace', 'skill', 'command', 'pool', 'stepModel', 'clientSource', 'q', 'sort', 'tab', 'tabScope', 'tool']) {
        const v = p.get(k);
        if (v) args[k] = v;
      }
      args.page = Number(p.get('page') || 1) || 1;
      args.pageSize = Number(p.get('pageSize') || 10) || 10;
      if (refreshNext) { args.refresh = true; refreshNext = false; }
      return jsonRes(await callAnalyticsCoalesced(args, cacheKey));
    }
    if (url.pathname === '/api/pets' && (!init?.method || init.method.toUpperCase() === 'GET')) {
      try {
        const studio = await fetchPetStudio();
        return jsonRes({ ok: true, pets: studio.pets });
      } catch {
        return jsonRes({ ok: true, mcpSandbox: true, pets: EMBEDDED_PETS });
      }
    }
    if (url.pathname === '/api/pet-asset' && (!init?.method || init.method.toUpperCase() === 'GET')) {
      const id = url.searchParams.get('id') || '';
      const file = url.searchParams.get('file') || 'idle.png';
      const dataUri = EMBEDDED_ASSETS[id + ':' + file] || EMBEDDED_ASSETS[id + ':idle.png'];
      if (dataUri) return origFetch ? origFetch(dataUri) : jsonRes({ ok: false }, 404);
      return jsonRes({ ok: false, error: 'Asset not embedded in MCP sandbox' }, 404);
    }
    if (url.pathname === '/api/pet-settings' && (!init?.method || init.method.toUpperCase() === 'GET')) {
      try {
        const studio = await fetchPetStudio();
        return jsonRes({ ok: true, settings: studio.settings });
      } catch {
        return jsonRes({
          ok: true,
          mcpSandbox: true,
          settings: {
            activePetId: 'gemini-neko-tan',
            desktopPetEnabled: true,
            scale: 1.0,
            opacity: 1.0,
            privacyBlur: false,
            uiScale: 1.0,
            alertUsedThresholdPct: 80,
            alertEnabled: true,
            alertCooldownMin: 30,
            showSpeechBubble: true,
            showPill: false,
            compactPill: false,
            roamEnabled: false,
            roamScope: 'fullscreen',
            alwaysOnTop: true,
            themeMode: 'system',
            customPhrases: {}
          }
        });
      }
    }
    if (url.pathname === '/api/pet-settings' && init?.method?.toUpperCase() === 'POST') {
      try {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        clearStudioCache();
        return jsonRes(await callTool('save_pet_settings', body));
      } catch (err) {
        return jsonRes({ ok: false, error: err?.message || 'Failed to save pet settings' }, 400);
      }
    }
    if (url.pathname === '/api/pets/upload' && init?.method?.toUpperCase() === 'POST') {
      try {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        clearStudioCache();
        return jsonRes(await callTool('upload_pet_pack', body));
      } catch (err) {
        return jsonRes({ ok: false, error: err?.message || 'Failed to upload pet pack' }, 400);
      }
    }
    if (url.pathname === '/api/pets/delete' && init?.method?.toUpperCase() === 'POST') {
      try {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        clearStudioCache();
        return jsonRes(await callTool('delete_pet_pack', { id: body?.id }));
      } catch (err) {
        return jsonRes({ ok: false, error: err?.message || 'Failed to delete pet pack' }, 400);
      }
    }
    if (init?.method?.toUpperCase() === 'DELETE' && url.pathname.startsWith('/api/pets/')) {
      try {
        const id = decodeURIComponent(url.pathname.slice('/api/pets/'.length));
        clearStudioCache();
        return jsonRes(await callTool('delete_pet_pack', { id }));
      } catch (err) {
        return jsonRes({ ok: false, error: err?.message || 'Failed to delete pet pack' }, 400);
      }
    }
    return origFetch ? origFetch(input, init) : jsonRes({ error: 'Network disabled' }, 503);
  };

  (async () => {
    const info = { name: 'gemipulse', version: '3.6.0' };
    try {
      let res;
      try {
        res = await callParent('ui/initialize', { appInfo: info, appCapabilities: {}, protocolVersion: '2026-01-26' });
      } catch {
        res = await callParent('ui/initialize', { appInfo: info, appCapabilities: {}, protocolVersion: '2025-06-18' });
      }
      applyHostContext(res?.hostContext);
      sendRpc({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} });
    } catch {} finally {
      if (!ready) { ready = true; resolveReady(); }
    }
    setInterval(() => {
      if (!ready || document.hidden || activeTools > 0 || analyticsInFlight) return;
      const el = document.activeElement;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      const activeTab = document.querySelector('.main-tab-btn.active')?.dataset?.tab || 'live';
      if (activeTab === 'settings') return;
      if (typeof window.__agySoftRefresh === 'function') {
        window.__agySoftRefresh();
      }
    }, 30000);
    let lastW = 0, lastH = 0, resizeRaf = 0;
    const target = document.querySelector('.modal-shell') || document.documentElement;
    if (typeof ResizeObserver === 'function' && target) {
      new ResizeObserver(() => {
        if (resizeRaf) return;
        const flush = () => {
          resizeRaf = 0;
          const r = target.getBoundingClientRect();
          const w = Math.ceil(r.width), h = Math.ceil(r.height);
          if (w > 0 && h > 0 && (w !== lastW || h !== lastH)) {
            lastW = w; lastH = h;
            sendRpc({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { width: w, height: h } });
          }
        };
        if (typeof requestAnimationFrame === 'function') resizeRaf = requestAnimationFrame(flush);
        else flush();
      }).observe(target);
    }
  })();
})();`;
}

export function buildDashboardHtml(uiDir = UI_DIR, petsDir = path.resolve(uiDir, "../pets")) {
  let html = fs.readFileSync(path.join(uiDir, "modal.html"), "utf8");
  const css = fs.readFileSync(path.join(uiDir, "styles.css"), "utf8");
  const petCssPath = path.join(uiDir, "pet.css");
  const petCss = fs.existsSync(petCssPath) ? fs.readFileSync(petCssPath, "utf8") : "";
  const chartsJs = fs.readFileSync(path.join(uiDir, "insights-charts.js"), "utf8");
  const petSkinsPath = path.join(uiDir, "pet-skins.js");
  const petSkinsJs = fs.existsSync(petSkinsPath) ? fs.readFileSync(petSkinsPath, "utf8") : "";
  const petStudioPath = path.join(uiDir, "pet-studio.js");
  const petStudioJs = fs.existsSync(petStudioPath) ? fs.readFileSync(petStudioPath, "utf8") : "";
  const appJs = fs.readFileSync(path.join(uiDir, "modal-app.js"), "utf8");
  const shim = createMcpBridgeShim(buildEmbeddedPetsData(petsDir));

  html = html.replace(/<link\s+rel="stylesheet"\s+href="\/styles\.css"\s*\/?>/i, () => `<style>\n${css}\n${petCss ? `${petCss}\n` : ""}${HOST_ADAPT_CSS}\n</style>`);
  if (/<link\s+rel="stylesheet"\s+href="\/pet\.css"\s*\/?>/i.test(html)) {
    html = html.replace(/<link\s+rel="stylesheet"\s+href="\/pet\.css"\s*\/?>/i, "");
  }
  html = html.replace(/<script\s+src="\/insights-charts\.js"[^>]*><\/script>/i, () => `<script>\n${chartsJs}\n</script>`);
  if (/<script\s+src="\/pet-skins\.js"[^>]*><\/script>/i.test(html)) {
    html = html.replace(/<script\s+src="\/pet-skins\.js"[^>]*><\/script>/i, () => petSkinsJs ? `<script>\n${petSkinsJs}\n</script>` : "");
  } else if (petSkinsJs) {
    html = html.replace(/<script\s+src="\/modal-app\.js"[^>]*><\/script>/i, (m) => `<script>\n${petSkinsJs}\n</script>\n${m}`);
  }
  html = html.replace(/<script\s+src="\/pet-studio\.js"[^>]*><\/script>/i, () => petStudioJs ? `<script>\n${petStudioJs}\n</script>` : "");
  html = html.replace(/<script\s+src="\/modal-app\.js"[^>]*><\/script>/i, () => `<script>\n${shim}\n</script>\n<script>\n${appJs}\n</script>`);
  return html;
}

export function loadOrBuildDashboardHtml() {
  const envHtml = process.env.GEMIPULSE_APP_HTML || process.env.AGY_PET_APP_HTML;
  if (envHtml && fs.existsSync(envHtml)) return fs.readFileSync(envHtml, "utf8");
  if (fs.existsSync(path.join(UI_DIR, "modal.html")) && fs.existsSync(path.join(UI_DIR, "styles.css")) && fs.existsSync(path.join(UI_DIR, "insights-charts.js")) && fs.existsSync(path.join(UI_DIR, "modal-app.js"))) {
    return buildDashboardHtml(UI_DIR, PETS_DIR);
  }
  if (fs.existsSync(PREBUILT_HTML_PATH)) return fs.readFileSync(PREBUILT_HTML_PATH, "utf8");
  throw new Error(`Dashboard HTML source not found under ${UI_DIR} or ${PREBUILT_HTML_PATH}`);
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli && process.argv.includes("--write")) {
  const out = buildDashboardHtml(UI_DIR, PETS_DIR);
  fs.writeFileSync(PREBUILT_HTML_PATH, out, "utf8");
  console.log(`Wrote ${PREBUILT_HTML_PATH} (${Buffer.byteLength(out, "utf8")} bytes)`);
}
