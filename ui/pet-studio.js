(() => {
  'use strict';

  const TYPE_LABELS = { single: '单图', states: '多状态', spritesheet: '帧表', 'builtin-svg': '内置' };
  const STATE_KEYS = [
    ['idle', '待机 (idle)*'],
    ['thinking', '思考 (thinking)'],
    ['working', '工作 (working)'],
    ['happy', '开心 (happy)'],
    ['drag', '拖拽 (drag)'],
    ['sleep', '睡眠 (sleep)'],
    ['peek', '侧边探头 (peek)'],
    ['peek_bottom', '底部探头 (peek_bottom)'],
    ['peek_bottom_blink', '底部眨眼 (peek_bottom_blink)'],
    ['peek_top', '顶部探头 (peek_top)'],
    ['peek_top_blink', '顶部眨眼 (peek_top_blink)'],
    ['top_pull', '顶部拉出 (top_pull)'],
    ['hop', '跳跃 (hop)'],
    ['yawn', '打哈欠 (yawn)'],
    ['look', '张望 (look)'],
  ];
  const ROAM_SCOPE_OPTIONS = [
    ['fullscreen', '全屏自由漫步'],
    ['bottom', '仅底部巡逻'],
    ['notch', '刘海屏栖息'],
  ];
  const TOGGLE_GROUPS = [
    {
      title: '浮窗与胶囊显示',
      dependsOnDesktopPet: true,
      items: [
        ['showSpeechBubble', '气泡提示'],
        ['showPill', '状态胶囊'],
        ['compactPill', '紧凑胶囊'],
        ['pillAutoTightest', '胶囊自动显示最紧池'],
        ['alwaysOnTop', '窗口置顶'],
        ['ghostModeEnabled', '幽灵穿透锁'],
        ['circadianGlowEnabled', '昼夜护眼光晕'],
      ],
    },
    {
      title: '漫步与环境交互',
      dependsOnDesktopPet: true,
      items: [
        ['roamEnabled', '桌面漫步'],
        ['edgePeekEnabled', '空闲自动躲边框探头'],
        ['weatherSyncEnabled', '天气小伞同步 (2h · wttr.in)'],
      ],
    },
    {
      title: '提醒与安全守护',
      dependsOnDesktopPet: false,
      items: [
        ['restReminderEnabled', '久坐护眼智能顺延 (45m)'],
        ['completionChimeEnabled', '后台完成提示音'],
        ['clipboardGuardEnabled', '剪贴板密钥脱敏守卫'],
      ],
    },
  ];
  const DEPENDENT_PET_KEYS = new Set(
    TOGGLE_GROUPS.filter((g) => g.dependsOnDesktopPet).flatMap((g) => g.items.map(([k]) => k))
  );
  const DEFAULT_TRUE_TOGGLES = new Set([
    'desktopPetEnabled',
    'showSpeechBubble',
    'alwaysOnTop',
    'edgePeekEnabled',
    'restReminderEnabled',
    'alertEnabled',
    'circadianGlowEnabled',
  ]);
  const THEME_OPTIONS = [
    ['light', '浅色'],
    ['dark', '深色'],
    ['system', '系统'],
  ];
  const FALLBACK_PETS = [
    {
      id: 'gemini-neko-tan',
      name: '双子猫娘 · 胖次狐Q版',
      type: 'states',
      builtin: true,
      accentColor: '#8b5cf6',
      description: '胖次狐系蓝紫粉渐变异瞳双子猫娘 Q 版伴侣，配四芒星发饰、蓬松猫尾与 Nano Banana 香蕉画笔调色盘',
    },
    {
      id: 'gemini-ichimaru',
      name: '星瞳呆毛 · Ichimaru Q版',
      type: 'states',
      builtin: true,
      accentColor: '#38bdf8',
      description: '日推爆款 Ichimaru 系银白短发双呆毛星瞳 Q 版伴侣，左眼巨型四芒星随状态闪耀变色，配谷歌四色十字星项链、红黑条纹发卡与全 18 姿态零跳变动作包。',
    },
    {
      id: 'gemini-neko-pixel',
      name: '像素猫娘 · 胖次狐像素版',
      type: 'states',
      pixelated: true,
      builtin: true,
      accentColor: '#a855f7',
      description: '胖次狐系双子猫娘 32-bit 复古点阵像素风伴侣：蓝紫粉渐变异瞳猫娘化身锐利网格像素精灵，支持原生 nearest-neighbor 清晰渲染与全 18 姿态零跳变动作包。',
    },
    {
      id: 'gemini-ichimaru-pixel',
      name: '像素星瞳 · Ichimaru 像素版',
      type: 'states',
      pixelated: true,
      builtin: true,
      accentColor: '#0ea5e9',
      description: '致敬 Ichimaru (@iiiichimarU_03) 经典星瞳呆毛设定的 32-bit 复古像素版桌面伴侣：银白短发双悬浮呆毛、巨型四角星异瞳与四色星项链精确落格，原生锐利像素渲染。',
    },
  ];
  const DEFAULTS = {
    activePetId: 'gemini-neko-tan',
    desktopPetEnabled: true,
    scale: 1.0,
    opacity: 1.0,
    alertEnabled: true,
    alertUsedThresholdPct: 80,
    showSpeechBubble: true,
    showPill: false,
    compactPill: false,
    pillAutoTightest: false,
    roamEnabled: false,
    roamScope: 'fullscreen',
    edgePeekEnabled: true,
    edgePeekIdleSec: 35,
    restReminderEnabled: true,
    alwaysOnTop: true,
    themeMode: 'system',
    completionChimeEnabled: false,
    clipboardGuardEnabled: false,
    ghostModeEnabled: false,
    circadianGlowEnabled: true,
    weatherSyncEnabled: false,
    focusMinutes: 0,
    focusEndAtMs: 0,
    equippedProps: [],
    customPhrases: {},
  };

  let rootEl = null;
  let saveTimer = null;
  let statusClearTimer = null;
  let pendingPatch = {};
  let importTab = 'single';
  let state = { pets: [], settings: { ...DEFAULTS }, achievements: null, mcpSandbox: false, statusText: '', statusErr: false };
  let draft = { name: '', author: '', desc: '', single: '', states: {}, sheet: '', fw: 64, fh: 64, fps: 8, esheepXml: '' };
  let controlsRefs = null;

  const h = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  };

  function clamp(v, lo, hi, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, n));
  }

  function apiFetch(url, opts) {
    if (window.sidecar && typeof window.sidecar.fetch === 'function') {
      return window.sidecar.fetch(url, opts);
    }
    return window.fetch(url, opts);
  }

  function makeFallbackSvg(accent = '#3a3d44') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 64 64');
    svg.setAttribute('class', 'skin-svg-fallback');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M32 8 C35 23 41 29 56 32 C41 35 35 41 32 56 C29 41 23 35 8 32 C23 29 29 23 32 8 Z');
    path.setAttribute('fill', accent || '#3a3d44');
    svg.appendChild(path);
    return svg;
  }

  function renderPreviewInto(box, pet) {
    box.textContent = '';
    if (window.AgyPetSkins?.render) {
      try {
        window.AgyPetSkins.render(box, pet, { state: 'idle', preview: true });
        if (box.childElementCount > 0) return;
      } catch {}
    }
    if (pet.previewUrl) {
      const img = h('img', 'skin-preview-img');
      img.src = pet.previewUrl;
      img.alt = pet.name || pet.id;
      if (pet.pixelated) {
        img.classList.add('is-pixelated');
        img.style.imageRendering = 'pixelated';
      }
      img.onerror = () => {
        box.textContent = '';
        box.appendChild(makeFallbackSvg(pet.accentColor));
      };
      box.appendChild(img);
      return;
    }
    box.appendChild(makeFallbackSvg(pet.accentColor));
  }

  async function apiJson(url, opts) {
    try {
      const res = await apiFetch(url, opts);
      return { ok: res.ok, data: await res.json().catch(() => ({})) };
    } catch {
      return { ok: false, data: {} };
    }
  }

  function setStatus(msg, isErr = false) {
    state.statusText = msg || '';
    state.statusErr = Boolean(isErr);
    clearTimeout(statusClearTimer);
    if (!rootEl) return;
    for (const el of rootEl.querySelectorAll('.studio-status-msg')) {
      el.textContent = state.statusText;
      el.classList.toggle('error', state.statusErr);
    }
    if (state.statusText && !state.statusErr && state.statusText !== '保存设置中...' && state.statusText !== '上传图包中...') {
      statusClearTimer = setTimeout(() => {
        if (state.statusText === msg) setStatus('');
      }, 2200);
    }
  }

  function notifyPetUpdated() {
    try {
      window.dispatchEvent(new CustomEvent('gemipulse:pet-updated', {
        detail: { settings: state.settings, pets: state.pets },
      }));
    } catch {}
  }

  async function loadStudioData() {
    const [petsRes, setRes, achRes] = await Promise.all([
      apiJson('/api/pets', { cache: 'no-store' }),
      apiJson('/api/pet-settings', { cache: 'no-store' }),
      apiJson('/api/achievements', { cache: 'no-store' }),
    ]);
    state.mcpSandbox = Boolean(petsRes.data?.mcpSandbox || setRes.data?.mcpSandbox || (!petsRes.ok && !setRes.ok));
    state.pets = Array.isArray(petsRes.data?.pets) && petsRes.data.pets.length ? petsRes.data.pets : FALLBACK_PETS;
    state.achievements = achRes.data?.achievements || petsRes.data?.achievements || state.achievements || null;
    if (setRes.data?.settings) {
      state.settings = { ...DEFAULTS, ...setRes.data.settings };
      if (window.GemiPulseTheme?.syncFromSettings && state.settings.themeMode) {
        window.GemiPulseTheme.syncFromSettings(state.settings.themeMode);
      }
    }
    render();
    notifyPetUpdated();
  }

  function queueSaveSettings(patch, immediate = false) {
    state.settings = { ...state.settings, ...patch };
    pendingPatch = { ...pendingPatch, ...patch };
    notifyPetUpdated();
    if (state.mcpSandbox) return setStatus('MCP 沙盒模式仅支持只读预览', true);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      const toSend = { ...pendingPatch };
      pendingPatch = {};
      setStatus('保存设置中...');
      const res = await apiJson('/api/pet-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(toSend),
      });
      if (res.ok && res.data?.settings) {
        state.settings = { ...DEFAULTS, ...res.data.settings };
        setStatus('已同步到星灵伴侣');
        patchControlsInPlace();
        notifyPetUpdated();
      } else {
        setStatus(res.data?.error || '保存失败', true);
      }
    }, immediate ? 0 : 220);
  }

  function readDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ''));
      r.onerror = () => reject(new Error('读取图片失败'));
      r.readAsDataURL(file);
    });
  }

  function buildDropzone(label, currentUrl, onFile) {
    const zone = h('label', `dropzone${currentUrl ? ' has-file' : ''}`);
    const input = Object.assign(h('input', 'dropzone-input'), {
      type: 'file',
      accept: 'image/png,image/gif,image/webp,image/svg+xml',
    });
    if (currentUrl) {
      zone.appendChild(Object.assign(h('img', 'dropzone-thumb'), { src: currentUrl, alt: label }));
    }
    zone.append(h('span', 'dropzone-text', currentUrl ? `${label} · 已就绪 (点击替换)` : label), input);
    const acceptFile = async (file) => {
      if (!file) return;
      try {
        onFile(await readDataUrl(file));
        render();
      } catch (err) {
        setStatus(err.message, true);
      }
    };
    input.addEventListener('change', () => acceptFile(input.files?.[0]));
    zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('dragover'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('dragover');
      acceptFile(e.dataTransfer?.files?.[0]);
    });
    return zone;
  }

  function getActivePhrasesText() {
    const activeId = state.settings.activePetId || 'gemini-neko-tan';
    const rawPhrases = state.settings.customPhrases?.[activeId]?.idle ?? state.settings.customPhrases?.idle ?? [];
    return Array.isArray(rawPhrases) ? rawPhrases.join('\n') : String(rawPhrases || '');
  }

  // Patch live controls in-place without destroying focused inputs/sliders/textareas!
  function patchControlsInPlace() {
    if (!rootEl || !controlsRefs) return;
    const focused = document.activeElement;
    const s = state.settings;
    const activeId = s.activePetId || 'gemini-neko-tan';

    // 1. Update gallery active highlights
    for (const card of rootEl.querySelectorAll('.skin-card[data-pet-id]')) {
      const isAct = card.dataset.petId === activeId;
      card.classList.toggle('active', isAct);
      const btn = card.querySelector('.skin-use-btn');
      if (btn) {
        btn.classList.toggle('primary', isAct);
        btn.textContent = isAct ? '使用中' : '启用';
        btn.disabled = state.mcpSandbox || isAct;
      }
    }

    // 2. Theme switcher (scoped strictly to theme buttons so roam/focus segments keep their .active state!)
    const currentThemeMode = window.GemiPulseTheme?.getMode?.() || s.themeMode || 'system';
    for (const btn of rootEl.querySelectorAll('.theme-switch-btn[data-theme-mode]')) {
      btn.classList.toggle('active', btn.dataset.themeMode === currentThemeMode);
    }

    // 3. Scale slider (skip if user is currently dragging it)
    const pct = Math.round(clamp(s.scale, 0.6, 1.6, 1.0) * 100);
    if (controlsRefs.scaleSlider && focused !== controlsRefs.scaleSlider) {
      controlsRefs.scaleSlider.value = String(pct);
      if (controlsRefs.scaleLbl) controlsRefs.scaleLbl.textContent = `桌宠缩放: ${pct}%`;
    }

    // 4. Opacity slider
    const opPct = Math.round(clamp(s.opacity, 0.35, 1.0, 1.0) * 100);
    if (controlsRefs.opSlider && focused !== controlsRefs.opSlider) {
      controlsRefs.opSlider.value = String(opPct);
      if (controlsRefs.opLbl) controlsRefs.opLbl.textContent = `星灵透明度: ${opPct}%`;
    }

    // 5. Alert controls
    const alertOn = s.alertEnabled !== false;
    const alertThr = Math.round(clamp(s.alertUsedThresholdPct, 50, 98, 80));
    if (controlsRefs.alertChk && focused !== controlsRefs.alertChk) {
      controlsRefs.alertChk.checked = alertOn;
    }
    if (controlsRefs.alertSlider && focused !== controlsRefs.alertSlider) {
      controlsRefs.alertSlider.value = String(alertThr);
      controlsRefs.alertSlider.disabled = state.mcpSandbox || !alertOn;
      if (controlsRefs.alertValPill) {
        controlsRefs.alertValPill.textContent = `已用 ≥${alertThr}% (余 ≤${100 - alertThr}%)`;
      }
    }

    // 6. Toggle checkboxes & master-switch dependency dimming
    const desktopOn = s.desktopPetEnabled !== false;
    for (const [key, chk] of Object.entries(controlsRefs.toggleMap || {})) {
      if (focused !== chk) {
        chk.checked = DEFAULT_TRUE_TOGGLES.has(key) ? s[key] !== false : Boolean(s[key]);
      }
      if (DEPENDENT_PET_KEYS.has(key)) {
        chk.disabled = state.mcpSandbox || !desktopOn;
        chk.closest('.studio-toggle-chip')?.classList.toggle('is-disabled', !desktopOn);
      } else {
        chk.disabled = state.mcpSandbox;
      }
    }
    for (const grpEl of controlsRefs.dependentGroups || []) {
      grpEl.classList.toggle('is-disabled-group', !desktopOn);
    }
    if (controlsRefs.scaleSlider) controlsRefs.scaleSlider.disabled = state.mcpSandbox || !desktopOn;
    if (controlsRefs.opSlider) controlsRefs.opSlider.disabled = state.mcpSandbox || !desktopOn;

    // 6b. Roam scope segmented switcher
    const curRoamScope = ['fullscreen', 'bottom', 'notch'].includes(s.roamScope) ? s.roamScope : 'fullscreen';
    for (const btn of rootEl.querySelectorAll('.roam-scope-btn')) {
      btn.classList.toggle('active', btn.dataset.roamScope === curRoamScope);
      btn.disabled = state.mcpSandbox || !desktopOn;
    }

    // 6c. Focus timer segmented switcher
    const activeFocusMin = Number(s.focusEndAtMs || 0) > Date.now() ? Number(s.focusMinutes || 0) : 0;
    for (const btn of rootEl.querySelectorAll('.focus-timer-btn[data-focus-min]')) {
      const mins = Number(btn.dataset.focusMin || 0);
      btn.classList.toggle('active', mins > 0 && activeFocusMin === mins);
      btn.disabled = state.mcpSandbox || (mins === 0 && activeFocusMin === 0);
    }

    // 7. Custom phrases textarea (NEVER overwrite while user is typing!)
    if (controlsRefs.phraseLbl) {
      controlsRefs.phraseLbl.textContent = `自定义闲置台词 (${activeId} · 每行一条)`;
    }
    if (controlsRefs.phraseTa && focused !== controlsRefs.phraseTa) {
      const nextText = getActivePhrasesText();
      if (controlsRefs.phraseTa.value !== nextText) {
        controlsRefs.phraseTa.value = nextText;
      }
    }
  }

  function renderGallerySection() {
    const card = h('section', 'dsh-card');
    const head = h('div', 'dsh-card-head');
    head.append(h('span', 'dsh-card-title', '星灵皮肤库'), h('span', 'dsh-card-sub', `${state.pets.length} 款可用`));
    const grid = h('div', 'studio-grid');
    for (const pet of state.pets) {
      const isActive = state.settings.activePetId === pet.id;
      const item = h('article', `skin-card${isActive ? ' active' : ''}`);
      item.dataset.petId = pet.id;
      const preview = h('div', 'skin-preview');
      renderPreviewInto(preview, pet);
      const top = h('div', 'skin-card-top');
      const typeBadge = pet.pixelated
        ? '像素多状态'
        : (TYPE_LABELS[pet.type] || '自定义');
      top.append(h('span', 'skin-name', pet.name || pet.id), h('span', 'skin-type-badge', typeBadge));
      const desc = h('div', 'skin-desc', pet.description || (pet.author ? `作者: ${pet.author}` : '自定义星灵'));
      const actions = h('div', 'skin-actions');
      const useBtn = Object.assign(
        h('button', `btn-xs skin-use-btn${isActive ? ' primary' : ''}`, isActive ? '使用中' : '启用'),
        { type: 'button', disabled: state.mcpSandbox || isActive }
      );
      useBtn.addEventListener('click', () => {
        queueSaveSettings({ activePetId: pet.id }, true);
        patchControlsInPlace();
      });
      actions.appendChild(useBtn);
      if (!pet.builtin && !pet.readonly) {
        const delBtn = Object.assign(h('button', 'btn-xs danger', '删除'), {
          type: 'button',
          disabled: state.mcpSandbox,
        });
        let armTimer = null;
        delBtn.addEventListener('click', async () => {
          if (delBtn.dataset.armed !== '1') {
            delBtn.dataset.armed = '1';
            delBtn.textContent = '确认删除?';
            clearTimeout(armTimer);
            armTimer = setTimeout(() => {
              delBtn.dataset.armed = '0';
              delBtn.textContent = '删除';
            }, 3000);
            return;
          }
          clearTimeout(armTimer);
          delBtn.dataset.armed = '0';
          delBtn.disabled = true;
          const res = await apiJson('/api/pets/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: pet.id }),
          });
          if (res.ok) {
            setStatus(`已删除 ${pet.name || pet.id}`);
            await loadStudioData();
          } else {
            delBtn.disabled = state.mcpSandbox;
            delBtn.textContent = '删除';
            setStatus(res.data?.error || '删除失败', true);
          }
        });
        actions.appendChild(delBtn);
      }
      item.append(preview, top, desc, actions);
      grid.appendChild(item);
    }
    card.append(head, grid);
    return card;
  }

  function renderControlsSection() {
    const card = h('section', 'dsh-card');
    const head = h('div', 'dsh-card-head');
    head.append(h('span', 'dsh-card-title', '行为、透明度与低额度预警'), h('span', 'dsh-card-sub', '实时同步星灵与浮窗'));
    const body = h('div', 'studio-controls-grid');

    // Theme mode row
    const currentThemeMode = window.GemiPulseTheme?.getMode?.() || state.settings.themeMode || 'system';
    const themeRow = h('div', 'studio-theme-row');
    themeRow.appendChild(h('span', 'studio-field-lbl', '外观主题'));
    const themeSeg = h('div', 'theme-switcher');
    for (const [mode, label] of THEME_OPTIONS) {
      const btn = Object.assign(h('button', `theme-switch-btn${currentThemeMode === mode ? ' active' : ''}`, label), {
        type: 'button',
      });
      btn.dataset.themeMode = mode;
      btn.addEventListener('click', () => {
        if (window.GemiPulseTheme?.setMode) {
          window.GemiPulseTheme.setMode(mode, { persist: !state.mcpSandbox });
        } else {
          queueSaveSettings({ themeMode: mode }, true);
        }
        state.settings.themeMode = mode;
        for (const sibling of themeSeg.querySelectorAll('.theme-switch-btn[data-theme-mode]')) {
          sibling.classList.toggle('active', sibling.dataset.themeMode === mode);
        }
      });
      themeSeg.appendChild(btn);
    }
    themeRow.appendChild(themeSeg);

    // Scale slider
    const pct = Math.round(clamp(state.settings.scale, 0.6, 1.6, 1.0) * 100);
    const scaleLbl = h('span', 'studio-field-lbl', `桌宠缩放: ${pct}%`);
    const slider = Object.assign(h('input', 'studio-range'), {
      type: 'range',
      min: '60',
      max: '160',
      step: '5',
      value: String(pct),
      disabled: state.mcpSandbox,
    });
    slider.addEventListener('input', () => {
      scaleLbl.textContent = `桌宠缩放: ${slider.value}%`;
      queueSaveSettings({ scale: Number(slider.value) / 100 });
    });
    const scaleBox = h('div', 'studio-slider-row');
    scaleBox.append(scaleLbl, slider);

    // Opacity slider (35% - 100%)
    const opPct = Math.round(clamp(state.settings.opacity, 0.35, 1.0, 1.0) * 100);
    const opLbl = h('span', 'studio-field-lbl', `星灵透明度: ${opPct}%`);
    const opSlider = Object.assign(h('input', 'studio-range'), {
      type: 'range',
      min: '35',
      max: '100',
      step: '5',
      value: String(opPct),
      disabled: state.mcpSandbox,
    });
    opSlider.addEventListener('input', () => {
      opLbl.textContent = `星灵透明度: ${opSlider.value}%`;
      queueSaveSettings({ opacity: Math.round(Number(opSlider.value)) / 100 });
    });
    const opBox = h('div', 'studio-slider-row');
    opBox.append(opLbl, opSlider);

    // Low-Quota Alert block (toggle + threshold 50% - 98%)
    const alertOn = state.settings.alertEnabled !== false;
    const alertThr = Math.round(clamp(state.settings.alertUsedThresholdPct, 50, 98, 80));
    const alertBox = h('div', 'studio-alert-box');
    const alertHead = h('div', 'studio-alert-head');
    const alertToggleLbl = h('label', 'studio-alert-toggle');
    const alertChk = Object.assign(h('input'), {
      type: 'checkbox',
      checked: alertOn,
      disabled: state.mcpSandbox,
    });
    alertToggleLbl.append(alertChk, h('span', '', '低额度预警提醒（5pt 滞回 · 30m 冷却防抖）'));
    const alertValPill = h('span', 'studio-alert-pill tabular', `已用 ≥${alertThr}% (余 ≤${100 - alertThr}%)`);
    alertHead.append(alertToggleLbl, alertValPill);

    const alertSliderRow = h('div', 'studio-slider-row');
    const alertSliderLbl = h('span', 'studio-field-lbl', '预警触发阈值');
    const alertSlider = Object.assign(h('input', 'studio-range'), {
      type: 'range',
      min: '50',
      max: '98',
      step: '1',
      value: String(alertThr),
      disabled: state.mcpSandbox || !alertOn,
    });
    alertChk.addEventListener('change', () => {
      alertSlider.disabled = state.mcpSandbox || !alertChk.checked;
      queueSaveSettings({ alertEnabled: alertChk.checked }, true);
    });
    alertSlider.addEventListener('input', () => {
      const v = Math.round(clamp(alertSlider.value, 50, 98, 80));
      alertValPill.textContent = `已用 ≥${v}% (余 ≤${100 - v}%)`;
      queueSaveSettings({ alertUsedThresholdPct: v });
    });
    alertSliderRow.append(alertSliderLbl, alertSlider);
    alertBox.append(alertHead, alertSliderRow);

    // Master Switch: Desktop Floating Pet
    const isWindowsHost = /win/i.test(String(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || ''));
    const desktopOn = state.settings.desktopPetEnabled !== false;
    const toggleMap = {};
    const dependentGroups = [];

    const masterRow = h('label', 'studio-master-switch');
    const masterLeft = h('div', 'studio-master-text');
    masterLeft.append(
      h('span', 'studio-master-title', isWindowsHost ? '桌面悬浮星灵 (Win11 独立浮窗即将上线)' : '桌面悬浮星灵'),
      h('span', 'studio-master-sub', desktopOn ? '已开启 · 以下浮窗与漫步项实时生效' : '已关闭 · 依赖桌面浮窗的子项已自动置灰')
    );
    const masterChk = Object.assign(h('input'), {
      type: 'checkbox',
      checked: desktopOn,
      disabled: state.mcpSandbox,
    });
    toggleMap.desktopPetEnabled = masterChk;
    masterChk.addEventListener('change', () => {
      const nextOn = masterChk.checked;
      state.settings.desktopPetEnabled = nextOn;
      const subEl = masterLeft.querySelector('.studio-master-sub');
      if (subEl) {
        subEl.textContent = nextOn ? '已开启 · 以下浮窗与漫步项实时生效' : '已关闭 · 依赖桌面浮窗的子项已自动置灰';
      }
      patchControlsInPlace();
      queueSaveSettings({ desktopPetEnabled: nextOn }, true);
    });
    masterRow.append(masterChk, masterLeft);

    // Grouped Behavior toggles
    const groupsWrap = h('div', 'studio-toggle-groups');
    for (const grp of TOGGLE_GROUPS) {
      const grpBox = h('div', `studio-toggle-group${grp.dependsOnDesktopPet && !desktopOn ? ' is-disabled-group' : ''}`);
      if (grp.dependsOnDesktopPet) dependentGroups.push(grpBox);
      const grpHead = h('div', 'studio-group-head');
      grpHead.appendChild(h('span', 'studio-group-title', grp.title));
      if (grp.dependsOnDesktopPet) {
        grpHead.appendChild(h('span', 'studio-group-note', '需开启桌面悬浮星灵'));
      }
      const grpGrid = h('div', 'studio-toggles');
      for (const [key, label] of grp.items) {
        const isDep = grp.dependsOnDesktopPet;
        const wrap = h('label', `studio-toggle-chip${isDep && !desktopOn ? ' is-disabled' : ''}`);
        const isChecked = DEFAULT_TRUE_TOGGLES.has(key)
          ? state.settings[key] !== false
          : Boolean(state.settings[key]);
        const chk = Object.assign(h('input'), {
          type: 'checkbox',
          checked: isChecked,
          disabled: state.mcpSandbox || (isDep && !desktopOn),
        });
        chk.addEventListener('change', () => {
          queueSaveSettings({ [key]: chk.checked }, true);
        });
        toggleMap[key] = chk;
        wrap.append(chk, h('span', '', label));
        grpGrid.appendChild(wrap);
      }
      grpBox.append(grpHead, grpGrid);
      groupsWrap.appendChild(grpBox);
    }

    // Scale & Opacity dependent wrapper
    slider.disabled = state.mcpSandbox || !desktopOn;
    opSlider.disabled = state.mcpSandbox || !desktopOn;
    const slidersGroup = h('div', `studio-sliders-group${!desktopOn ? ' is-disabled-group' : ''}`);
    slidersGroup.append(scaleBox, opBox);
    dependentGroups.push(slidersGroup);

    // Roam / perch scope segmented control (F09: fullscreen / bottom / notch)
    const currentRoamScope = ['fullscreen', 'bottom', 'notch'].includes(state.settings.roamScope)
      ? state.settings.roamScope
      : 'fullscreen';
    const roamScopeRow = h('div', `studio-theme-row${!desktopOn ? ' is-disabled-group' : ''}`);
    dependentGroups.push(roamScopeRow);
    roamScopeRow.appendChild(h('span', 'studio-field-lbl', '停靠 / 漫步范围'));
    const roamScopeSeg = h('div', 'theme-switcher');
    for (const [scope, label] of ROAM_SCOPE_OPTIONS) {
      const btn = Object.assign(
        h('button', `theme-switch-btn roam-scope-btn${currentRoamScope === scope ? ' active' : ''}`, label),
        { type: 'button', disabled: state.mcpSandbox || !desktopOn }
      );
      btn.dataset.roamScope = scope;
      btn.addEventListener('click', () => {
        if (state.settings.desktopPetEnabled === false) return;
        state.settings.roamScope = scope;
        for (const sibling of roamScopeSeg.querySelectorAll('.roam-scope-btn')) {
          sibling.classList.toggle('active', sibling.dataset.roamScope === scope);
        }
        queueSaveSettings({ roamScope: scope }, true);
      });
      roamScopeSeg.appendChild(btn);
    }
    roamScopeRow.appendChild(roamScopeSeg);

    // F12: Quick focus timer controls (25m / 45m / Cancel) — zero emoji
    const focusRow = h('div', 'studio-theme-row studio-focus-row');
    focusRow.appendChild(h('span', 'studio-field-lbl', '心流专注计时'));
    const focusSeg = h('div', 'theme-switcher');
    const nowMs = Date.now();
    const activeFocusMin = Number(state.settings.focusEndAtMs || 0) > nowMs ? Number(state.settings.focusMinutes || 0) : 0;
    for (const [mins, label] of [[25, '25m 番茄'], [45, '45m 深度'], [0, '取消']]) {
      const btn = Object.assign(
        h('button', `theme-switch-btn focus-timer-btn${mins > 0 && activeFocusMin === mins ? ' active' : ''}`, label),
        { type: 'button', disabled: state.mcpSandbox || (mins === 0 && activeFocusMin === 0) }
      );
      btn.dataset.focusMin = String(mins);
      btn.addEventListener('click', () => {
        const patch = mins > 0
          ? { focusMinutes: mins, focusEndAtMs: Date.now() + mins * 60_000 }
          : { focusMinutes: 0, focusEndAtMs: 0 };
        queueSaveSettings(patch, true);
        render();
      });
      focusSeg.appendChild(btn);
    }
    focusRow.appendChild(focusSeg);

    // Custom phrases (reads current activePetId dynamically so switching skin updates smoothly!)
    const activeId = state.settings.activePetId || 'gemini-neko-tan';
    const phraseLbl = h('span', 'studio-field-lbl', `自定义闲置台词 (${activeId} · 每行一条)`);
    const ta = Object.assign(h('textarea', 'studio-textarea'), {
      rows: 3,
      disabled: state.mcpSandbox,
      placeholder: '例如:\n喝杯水继续写代码~\nCache 命中率真稳!',
      value: getActivePhrasesText(),
    });
    ta.addEventListener('input', () => {
      const curId = state.settings.activePetId || 'gemini-neko-tan';
      const lines = ta.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      queueSaveSettings({
        customPhrases: {
          ...(state.settings.customPhrases || {}),
          [curId]: { ...(state.settings.customPhrases?.[curId] || {}), idle: lines },
        },
      });
    });
    const phraseBox = h('div', 'studio-phrase-box');
    phraseBox.append(phraseLbl, ta);

    controlsRefs = {
      scaleLbl,
      scaleSlider: slider,
      opLbl,
      opSlider,
      alertChk,
      alertValPill,
      alertSlider,
      toggleMap,
      dependentGroups,
      phraseLbl,
      phraseTa: ta,
    };

    body.append(themeRow, masterRow, slidersGroup, groupsWrap, roamScopeRow, alertBox, focusRow, phraseBox);
    card.append(head, body);
    return card;
  }

  function setInstantTip(el, text) {
    if (!el || !text) return;
    if (window.AgyCharts?.setElementTooltip) {
      window.AgyCharts.setElementTooltip(el, text);
    } else {
      el.dataset.gtip = text;
    }
  }

  function renderAchievementsSection() {
    const ach = state.achievements;
    const details = h('details', 'dsh-card studio-ach-card');
    details.open = true;
    const summary = h('summary', 'dsh-card-head studio-ach-summary');
    const titleWrap = h('span', 'dsh-card-title', '算力结晶与成就挂件馆');
    summary.append(titleWrap, h('span', 'dsh-card-sub', '只读历史算力派生 · 零衰减'));
    details.appendChild(summary);

    const body = h('div', 'studio-ach-body');
    if (!ach) {
      body.appendChild(h('div', 'studio-hint', '正在从只读历史账本结算星灵等级与成就...'));
      details.appendChild(body);
      return details;
    }

    // XP progress bar (single source of truth — no duplicate Lv/XP in card header)
    const xpRow = h('div', 'studio-xp-wrap');
    const xpMeta = h('div', 'studio-xp-meta tabular');
    xpMeta.append(
      h('span', 'studio-xp-rank', `Lv.${ach.level} ${ach.rankTitle}`),
      h('span', 'studio-xp-num', `${Number(ach.xp || 0).toLocaleString('en-US')} / ${Number(ach.nextLevelXp || 0).toLocaleString('en-US')} XP (${ach.progressPct}%)`)
    );
    const barTrack = h('div', 'studio-xp-track');
    const barFill = h('div', 'studio-xp-fill');
    barFill.style.width = `${clamp(ach.progressPct, 2, 100, 2)}%`;
    barTrack.appendChild(barFill);
    xpRow.append(xpMeta, barTrack);
    body.appendChild(xpRow);

    // Wearable Props shelf (max 2 simultaneously)
    const equipped = new Set(Array.isArray(state.settings.equippedProps) ? state.settings.equippedProps : []);
    const propHead = h('div', 'studio-field-lbl', `可叠戴星灵挂件（已佩戴 ${equipped.size}/2）`);
    const propGrid = h('div', 'studio-props-grid');
    for (const prop of (ach.props || [])) {
      const isWorn = equipped.has(prop.id);
      const chip = Object.assign(
        h('button', `studio-prop-chip${prop.unlocked ? '' : ' is-locked'}${isWorn ? ' is-worn' : ''}`),
        { type: 'button', disabled: state.mcpSandbox || !prop.unlocked }
      );
      setInstantTip(chip, prop.unlocked ? `${prop.name} · 点击${isWorn ? '摘下' : '佩戴到桌面星灵'}` : prop.description);
      chip.append(
        h('span', 'studio-prop-dot'),
        h('span', 'studio-prop-name', prop.name),
        h('span', 'studio-prop-state', !prop.unlocked ? '未解锁' : (isWorn ? '已佩戴' : '佩戴'))
      );
      chip.addEventListener('click', () => {
        if (!prop.unlocked || state.mcpSandbox) return;
        const nextList = [...equipped];
        const idx = nextList.indexOf(prop.id);
        if (idx >= 0) {
          nextList.splice(idx, 1);
        } else {
          if (nextList.length >= 2) nextList.shift();
          nextList.push(prop.id);
        }
        state.settings.equippedProps = nextList;
        queueSaveSettings({ equippedProps: nextList }, true);
        render();
      });
      propGrid.appendChild(chip);
    }
    body.append(propHead, propGrid);

    // Compact badges showcase (clean monochrome without emoji noise)
    const badgeGrid = h('div', 'studio-badges-grid');
    for (const b of (ach.badges || [])) {
      const card = h('div', `studio-badge-item${b.unlocked ? ' is-unlocked' : ' is-locked'}`);
      setInstantTip(card, `${b.name} · ${b.detail}`);
      card.append(
        h('span', 'studio-badge-name', b.name),
        h('span', 'studio-badge-detail tabular', b.detail)
      );
      badgeGrid.appendChild(card);
    }
    body.appendChild(badgeGrid);
    details.appendChild(body);
    return details;
  }

  function readTextFile(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ''));
      r.onerror = () => reject(new Error('读取文件失败'));
      r.readAsText(file);
    });
  }

  function renderImporterSection() {
    const card = h('section', 'dsh-card');
    const head = h('div', 'dsh-card-head');
    head.append(h('span', 'dsh-card-title', '自定义星灵导入'));
    const seg = h('div', 'seg-mini');
    for (const [tab, label] of [
      ['single', '单图'],
      ['states', '多状态'],
      ['spritesheet', '帧表'],
      ['esheep', 'eSheep'],
    ]) {
      const btn = Object.assign(h('button', `seg-mini-btn${importTab === tab ? ' active' : ''}`, label), { type: 'button' });
      btn.addEventListener('click', () => { importTab = tab; render(); });
      seg.appendChild(btn);
    }
    head.appendChild(seg);

    const form = h('form', 'studio-import-form');
    const nameIn = Object.assign(h('input', 'cal-input'), { placeholder: importTab === 'esheep' ? '星灵名称 (可选，默认取 XML)' : '星灵名称 (必填)', required: importTab !== 'esheep', value: draft.name || '' });
    const authorIn = Object.assign(h('input', 'cal-input'), { placeholder: '作者 (可选)', value: draft.author || '' });
    const descIn = Object.assign(h('input', 'cal-input'), { placeholder: '简介 (可选)', value: draft.desc || '' });
    nameIn.addEventListener('input', () => { draft.name = nameIn.value; });
    authorIn.addEventListener('input', () => { draft.author = authorIn.value; });
    descIn.addEventListener('input', () => { draft.desc = descIn.value; });
    const metaRow = h('div', 'studio-meta-row');
    metaRow.append(nameIn, authorIn, descIn);
    form.appendChild(metaRow);

    if (importTab === 'single') {
      form.appendChild(buildDropzone('拖拽或点击上传 PNG / GIF / WebP / SVG', draft.single, (url) => { draft.single = url; }));
    } else if (importTab === 'states') {
      const sGrid = h('div', 'studio-states-grid');
      for (const [key, label] of STATE_KEYS) {
        sGrid.appendChild(buildDropzone(label, draft.states[key] || '', (url) => { draft.states[key] = url; }));
      }
      form.appendChild(sGrid);
    } else if (importTab === 'esheep') {
      const xmlZone = h('label', `dropzone${draft.esheepXml ? ' has-file' : ''}`);
      const xmlIn = Object.assign(h('input', 'dropzone-input'), { type: 'file', accept: '.xml,text/xml,application/xml' });
      xmlZone.append(h('span', 'dropzone-text', draft.esheepXml ? 'animations.xml · 已读取 (点击替换)' : '拖入或选择 eSheep animations.xml'), xmlIn);
      xmlIn.addEventListener('change', async () => {
        const f = xmlIn.files?.[0];
        if (!f) return;
        try {
          draft.esheepXml = await readTextFile(f);
          render();
        } catch (err) {
          setStatus(err.message, true);
        }
      });
      form.appendChild(xmlZone);
      form.appendChild(buildDropzone('可选：外部精灵图 PNG（若 XML 未内嵌 <png> 时上传）', draft.sheet, (url) => { draft.sheet = url; }));
    } else {
      form.appendChild(buildDropzone('拖拽或点击上传 Spritesheet 帧表图片', draft.sheet, (url) => { draft.sheet = url; }));
      const spRow = h('div', 'studio-meta-row');
      for (const [k, title, min, max] of [['fw', '单帧宽 (px)', '8', '512'], ['fh', '单帧高 (px)', '8', '512'], ['fps', '帧率 (FPS)', '1', '60']]) {
        const inp = Object.assign(h('input', 'cal-input tabular'), {
          type: 'number',
          min,
          max,
          value: String(draft[k]),
        });
        inp.setAttribute('aria-label', title);
        setInstantTip(inp, title);
        inp.addEventListener('input', () => { draft[k] = Number(inp.value) || (k === 'fps' ? 8 : 64); });
        spRow.appendChild(inp);
      }
      form.appendChild(spRow);
    }

    const submitBtn = Object.assign(h('button', 'btn-xs primary', '导入并启用'), {
      type: 'submit',
      disabled: state.mcpSandbox,
    });
    const foot = h('div', 'cal-actions');
    foot.appendChild(submitBtn);
    form.appendChild(foot);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (state.mcpSandbox) return setStatus('请在 Antigravity 的 GemiPulse 侧边栏面板中上传', true);
      const name = nameIn.value.trim();
      if (!name && importTab !== 'esheep') return setStatus('请填写星灵名称', true);
      const slug = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
      const id = slug ? `${slug}-${Date.now().toString(36).slice(-4)}` : `pet-${Date.now().toString(36)}`;
      const payload = {
        id: name ? id : '',
        name,
        type: importTab,
        author: authorIn.value.trim(),
        description: descIn.value.trim(),
        assets: {},
      };
      if (importTab === 'single') {
        if (!draft.single) return setStatus('请先上传图片', true);
        payload.assets = { idle: draft.single };
      } else if (importTab === 'states') {
        if (!draft.states.idle) return setStatus('请至少上传 idle 状态图', true);
        payload.assets = { ...draft.states };
      } else if (importTab === 'esheep') {
        if (!draft.esheepXml) return setStatus('请先选择 eSheep animations.xml', true);
        payload.animationsXml = draft.esheepXml;
        if (draft.sheet) payload.assets = { sheet: draft.sheet };
      } else {
        if (!draft.sheet) return setStatus('请先上传 Spritesheet 图片', true);
        payload.assets = { sheet: draft.sheet };
        payload.spritesheet = {
          frameWidth: draft.fw,
          frameHeight: draft.fh,
          fps: draft.fps,
          rows: { idle: 0, walk: 1, thinking: 2, working: 3, happy: 4, drag: 5, sleep: 6 },
        };
      }
      submitBtn.disabled = true;
      setStatus('上传图包中...');
      const res = await apiJson('/api/pets/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      submitBtn.disabled = false;
      if (res.ok) {
        draft = { name: '', author: '', desc: '', single: '', states: {}, sheet: '', fw: 64, fh: 64, fps: 8, esheepXml: '' };
        setStatus(`已导入并启用 ${res.data?.pet?.name || name || '自定义星灵'}`);
        await loadStudioData();
      } else {
        setStatus(res.data?.error || '导入失败', true);
      }
    });
    card.append(head, form);
    return card;
  }

  function render() {
    if (!rootEl) return;
    rootEl.textContent = '';
    controlsRefs = null;

    const bar = h('div', 'studio-topbar');
    const notice = state.mcpSandbox
      ? h('span', 'studio-sandbox-pill', 'MCP 沙盒预览模式（只读）· 保存配置请打开 GemiPulse 侧边栏面板')
      : h('span', 'studio-hint', '切换星灵皮肤、佩戴成就挂件、开启刘海栖息或导入 eSheep/自定义图包后会即时同步至桌面星灵');
    const topStatus = Object.assign(h('span', `cal-status studio-status-msg${state.statusErr ? ' error' : ''}`, state.statusText), {
      id: 'studioStatusMsg',
    });
    bar.append(notice, topStatus);

    const stickyBar = h('div', 'studio-sticky-status');
    const stickyMsg = h('span', `cal-status studio-status-msg${state.statusErr ? ' error' : ''}`, state.statusText);
    stickyBar.appendChild(stickyMsg);

    rootEl.append(bar, renderGallerySection(), renderAchievementsSection(), renderControlsSection(), renderImporterSection(), stickyBar);
    window.__agyInitLiquidGlassSegments?.(rootEl);
  }

  window.addEventListener('gemipulse:theme-changed', (ev) => {
    const mode = ev?.detail?.mode;
    if (mode && state.settings) state.settings.themeMode = mode;
    if (!rootEl) return;
    for (const btn of rootEl.querySelectorAll('.theme-switch-btn[data-theme-mode]')) {
      btn.classList.toggle('active', btn.dataset.themeMode === mode);
    }
  });

  // Patch controls in-place instead of full DOM rebuild so sliders/textareas never lose focus!
  window.addEventListener('gemipulse:settings-synced', (ev) => {
    const incoming = ev?.detail?.settings;
    if (!incoming || typeof incoming !== 'object') return;
    state.settings = { ...DEFAULTS, ...state.settings, ...incoming };
    if (!rootEl) return;
    if (controlsRefs) {
      patchControlsInPlace();
    } else {
      render();
    }
  });

  window.AgyPetStudio = {
    mount(el) {
      if (!el) return;
      const firstMount = rootEl !== el;
      rootEl = el;
      if (firstMount || !state.pets.length) {
        render();
        loadStudioData();
      } else if (!controlsRefs) {
        render();
      } else {
        patchControlsInPlace();
      }
    },
    reload: loadStudioData,
    getSettings: () => ({ ...state.settings }),
  };
})();
