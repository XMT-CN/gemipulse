(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  const DEFAULT_COLORS = [
    '#3d7be0',
    '#d4912a',
    '#525763',
    '#7d8089',
    '#9b9fa7',
    '#c5c7cd',
    '#64748b',
  ];

  const CONTEXT_SLOTS = [
    { key: 'system', label: '系统提示词', color: '#25272d' },
    { key: 'injected', label: '注入上下文', color: '#555964' },
    { key: 'tools', label: '工具与结果', color: '#7d8089' },
    { key: 'model', label: '模型回复', color: '#a5a8b0' },
    { key: 'user', label: '用户输入', color: '#cfd1d6' },
  ];

  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
    return node;
  }

  function clearEl(el) {
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  // Compute CSS-pixel-aligned SVG width so text stays ~10-11px at both 320px and 980px!
  function resolveChartWidth(el, fallbackW = 460) {
    let cw = 0;
    try {
      cw = Math.round(el?.getBoundingClientRect?.().width || el?.clientWidth || el?.parentElement?.clientWidth || 0);
    } catch {}
    if (!Number.isFinite(cw) || cw < 180) return fallbackW;
    return Math.min(960, cw);
  }

  function formatTokensCompact(val) {
    const num = Number(val || 0);
    if (!Number.isFinite(num) || num <= 0) return '0';
    if (num >= 1e9) return `${(num / 1e9).toFixed(2)}B`;
    if (num >= 1e6) return `${(num / 1e6).toFixed(1)}M`;
    if (num >= 1e3) return `${(num / 1e3).toFixed(1)}K`;
    return `${Math.round(num)}`;
  }

  function formatUsd(val) {
    const num = Number(val || 0);
    if (!Number.isFinite(num) || num <= 0) return '$0.00';
    if (num < 0.01) return `$${num.toFixed(3)}`;
    return `$${num.toFixed(2)}`;
  }

  function formatUsdCompact(val) {
    const num = Number(val || 0);
    if (!Number.isFinite(num) || num <= 0) return '$0';
    if (num >= 100) return `$${Math.round(num)}`;
    if (num >= 10) return `$${num.toFixed(1)}`;
    if (num >= 0.1) return `$${num.toFixed(2)}`;
    return `$${num.toFixed(3)}`;
  }

  function formatMonthDayZh(dateStr) {
    const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return String(dateStr || '');
    return `${Number(m[2])}月${Number(m[3])}日`;
  }

  function formatDurationCompact(sec) {
    const s = Number(sec || 0);
    if (!Number.isFinite(s) || s <= 0) return '0s';
    if (s < 1) return `${Math.round(s * 1000)}ms`;
    if (s < 60) return `${s.toFixed(1)}s`;
    const mins = Math.floor(s / 60);
    const remSec = Math.round(s % 60);
    if (mins < 60) return remSec > 0 ? `${mins}m${remSec}s` : `${mins}m`;
    const hrs = Math.floor(mins / 60);
    const remMin = mins % 60;
    return remMin > 0 ? `${hrs}h${remMin}m` : `${hrs}h`;
  }

  function hasPromptData(obj) {
    if (!obj || typeof obj !== 'object') return false;
    if (obj.hasPromptTokens !== undefined) return Boolean(obj.hasPromptTokens);
    const pTok = Number(obj.inputTokens || 0) + Number(obj.cacheReadTokens || 0);
    if (pTok > 0) return true;
    return Number(obj.contextTokens || 0) > 0;
  }

  function toPctFromBucket(obj) {
    if (!obj || typeof obj !== 'object') return 0;
    if (obj.cacheHitPct !== undefined && obj.cacheHitPct !== null) {
      const p = Number(obj.cacheHitPct);
      return Number.isFinite(p) ? Math.max(0, Math.min(100, p)) : 0;
    }
    const raw = obj.cacheRate ?? obj.cacheHitRate;
    const n = Number(raw);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(100, n * 100));
  }

  // =========================================================
  // ZERO-REFLOW COMPOSITED GLOBAL TOOLTIP + DELEGATED [data-gtip]
  // =========================================================
  let globalTipEl = null;
  let tipHeadEl = null;
  let tipTitleEl = null;
  let tipBadgeEl = null;
  let tipBodyEl = null;
  const tipRowPool = [];
  let activeTipKey = '';
  let tipVisible = false;
  let cachedTipW = 188;
  let cachedTipH = 72;
  let viewportW = typeof window !== 'undefined' ? (window.innerWidth || 360) : 360;
  let viewportH = typeof window !== 'undefined' ? (window.innerHeight || 600) : 600;
  let lastTipClientX = 180;
  let lastTipClientY = 120;
  let tipMoveRaf = 0;
  let tipResizeObserverBound = false;
  let activeHoverAnchorEl = null;
  let activeDelegatedTarget = null;
  let delegatedTipsBound = false;
  let lastNativePointerMs = 0;
  let lastSynthTarget = null;

  function syncViewportDims() {
    if (typeof window === 'undefined') return;
    viewportW = window.innerWidth || 360;
    viewportH = window.innerHeight || 600;
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('resize', syncViewportDims, { passive: true });
  }

  function ensureTipRowSlot(idx) {
    while (tipRowPool.length <= idx) {
      const row = document.createElement('div');
      row.className = 'gtip-row';
      const left = document.createElement('span');
      left.className = 'gtip-key';
      const dot = document.createElement('i');
      dot.className = 'gtip-dot';
      const labelNode = document.createTextNode('');
      left.append(dot, labelNode);
      const right = document.createElement('span');
      right.className = 'gtip-val tabular';
      row.append(left, right);
      tipBodyEl.appendChild(row);
      tipRowPool.push({ row, dot, labelNode, right });
    }
    return tipRowPool[idx];
  }

  function ensureGlobalTooltip() {
    if (globalTipEl && tipTitleEl && document.body.contains(globalTipEl)) return globalTipEl;
    globalTipEl = document.getElementById('globalTooltip');
    if (!globalTipEl) {
      globalTipEl = document.createElement('div');
      globalTipEl.id = 'globalTooltip';
      globalTipEl.className = 'global-tooltip';
      globalTipEl.setAttribute('role', 'tooltip');
      globalTipEl.setAttribute('aria-hidden', 'true');
      document.body.appendChild(globalTipEl);
    } else {
      globalTipEl.classList.remove('hidden');
    }

    clearEl(globalTipEl);
    tipRowPool.length = 0;

    tipHeadEl = document.createElement('div');
    tipHeadEl.className = 'gtip-head';
    tipTitleEl = document.createElement('span');
    tipTitleEl.className = 'gtip-title';
    tipBadgeEl = document.createElement('span');
    tipBadgeEl.className = 'gtip-badge tabular hidden';
    tipHeadEl.append(tipTitleEl, tipBadgeEl);

    tipBodyEl = document.createElement('div');
    tipBodyEl.className = 'gtip-body hidden';

    globalTipEl.append(tipHeadEl, tipBodyEl);

    if (!tipResizeObserverBound && typeof ResizeObserver === 'function') {
      tipResizeObserverBound = true;
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          let w = 0;
          let h = 0;
          if (entry.borderBoxSize && entry.borderBoxSize[0]) {
            w = entry.borderBoxSize[0].inlineSize;
            h = entry.borderBoxSize[0].blockSize;
          } else if (entry.contentRect) {
            w = entry.contentRect.width + 20;
            h = entry.contentRect.height + 16;
          }
          if (w > 20 && h > 12) {
            const changed = Math.abs(w - cachedTipW) > 1.5 || Math.abs(h - cachedTipH) > 1.5;
            cachedTipW = w;
            cachedTipH = h;
            if (changed && tipVisible) {
              applyTooltipTransform(lastTipClientX, lastTipClientY);
            }
          }
        }
      });
      ro.observe(globalTipEl);
    }

    return globalTipEl;
  }

  function applyTooltipTransform(clientX, clientY) {
    if (!globalTipEl) return;
    const pad = 10;
    const vw = viewportW || 360;
    const vh = viewportH || 600;
    const tw = Math.min(cachedTipW || 188, Math.max(96, vw - pad * 2));
    const th = cachedTipH || 48;

    let left = clientX - tw / 2;
    const maxLeft = Math.max(pad, vw - tw - pad);
    left = Math.max(pad, Math.min(maxLeft, left));

    let top = clientY - th - 14;
    if (top < pad) {
      top = Math.min(vh - th - pad, clientY + 16);
    }
    top = Math.max(pad, Math.min(Math.max(pad, vh - th - pad), top));

    globalTipEl.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }

  function buildAutoTipKey(title, badgeText, rows) {
    let k = `${title || ''}\x1f${badgeText || ''}`;
    if (Array.isArray(rows)) {
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        k += `\x1f${r.label || ''}:${r.value ?? ''}:${r.sensitive ? 1 : 0}`;
      }
    }
    return k;
  }

  function estimateTooltipDims(title, badgeText, rows, compactMode) {
    const rowCount = Array.isArray(rows) ? rows.length : 0;
    const titleChars = String(title || '').length + (badgeText ? String(badgeText).length + 2 : 0);
    let maxRowChars = titleChars;
    if (rowCount > 0) {
      for (let i = 0; i < rowCount; i++) {
        const r = rows[i];
        const len = String(r.label || '').length + String(r.value ?? '').length + 4;
        if (len > maxRowChars) maxRowChars = len;
      }
    }
    const estW = compactMode
      ? Math.max(84, Math.min(260, Math.round(titleChars * 7.8 + 22)))
      : Math.max(150, Math.min(268, Math.round(maxRowChars * 7.4 + 28)));
    const estH = compactMode
      ? (titleChars > 30 ? 44 : 28)
      : (30 + rowCount * 18.5);
    cachedTipW = estW;
    cachedTipH = estH;
  }

  function moveGlobalTooltip(evOrCoords, immediate = false) {
    if (!tipVisible || !globalTipEl) return;
    if (evOrCoords) {
      if (Number.isFinite(evOrCoords.clientX)) lastTipClientX = evOrCoords.clientX;
      else if (Number.isFinite(evOrCoords.x)) lastTipClientX = evOrCoords.x;
      if (Number.isFinite(evOrCoords.clientY)) lastTipClientY = evOrCoords.clientY;
      else if (Number.isFinite(evOrCoords.y)) lastTipClientY = evOrCoords.y;
    }
    if (immediate || typeof requestAnimationFrame !== 'function') {
      if (tipMoveRaf) {
        cancelAnimationFrame(tipMoveRaf);
        tipMoveRaf = 0;
      }
      applyTooltipTransform(lastTipClientX, lastTipClientY);
      return;
    }
    if (tipMoveRaf) return;
    tipMoveRaf = requestAnimationFrame(() => {
      tipMoveRaf = 0;
      if (tipVisible) applyTooltipTransform(lastTipClientX, lastTipClientY);
    });
  }

  function showGlobalTooltip(title, badgeText, rows, evOrCoords, cacheKey = '', opts = {}) {
    const tip = ensureGlobalTooltip();
    if (opts.anchorEl !== undefined) {
      activeHoverAnchorEl = opts.anchorEl || null;
    }
    if (!opts.fromDelegated) {
      activeDelegatedTarget = null;
    }

    if (evOrCoords) {
      if (Number.isFinite(evOrCoords.clientX)) lastTipClientX = evOrCoords.clientX;
      else if (Number.isFinite(evOrCoords.x)) lastTipClientX = evOrCoords.x;
      if (Number.isFinite(evOrCoords.clientY)) lastTipClientY = evOrCoords.clientY;
      else if (Number.isFinite(evOrCoords.y)) lastTipClientY = evOrCoords.y;
    }

    const rowList = Array.isArray(rows) ? rows : [];
    const compactMode = Boolean(opts.compact) || (!rowList.length && !badgeText);
    const nextKey = cacheKey || buildAutoTipKey(title, badgeText, rowList);

    if (tipVisible && nextKey === activeTipKey) {
      moveGlobalTooltip(null, false);
      return;
    }

    syncViewportDims();
    const wasVisible = tipVisible;
    activeTipKey = nextKey;

    tip.classList.toggle('is-compact', compactMode);
    tipHeadEl.classList.toggle('no-body', rowList.length === 0);
    tipTitleEl.classList.toggle('wrap-text', compactMode);
    tipTitleEl.textContent = title || '';

    if (badgeText) {
      tipBadgeEl.textContent = badgeText;
      tipBadgeEl.classList.remove('hidden');
    } else {
      tipBadgeEl.textContent = '';
      tipBadgeEl.classList.add('hidden');
    }

    if (rowList.length > 0) {
      tipBodyEl.classList.remove('hidden');
      for (let i = 0; i < rowList.length; i++) {
        const r = rowList[i];
        const slot = ensureTipRowSlot(i);
        slot.row.classList.remove('hidden');
        if (r.color) {
          slot.dot.style.display = '';
          slot.dot.style.background = r.color;
        } else {
          slot.dot.style.display = 'none';
        }
        const hasVal = r.value !== undefined && r.value !== null && r.value !== '';
        slot.labelNode.nodeValue = r.label || '';
        slot.right.textContent = hasVal ? String(r.value) : '';
        slot.right.classList.toggle('hidden', !hasVal);
        slot.right.classList.toggle('gp-sensitive', Boolean(r.sensitive));
      }
      for (let j = rowList.length; j < tipRowPool.length; j++) {
        tipRowPool[j].row.classList.add('hidden');
      }
    } else {
      tipBodyEl.classList.add('hidden');
      for (let j = 0; j < tipRowPool.length; j++) {
        tipRowPool[j].row.classList.add('hidden');
      }
    }

    estimateTooltipDims(title, badgeText, rowList, compactMode);
    tipVisible = true;
    tip.classList.add('is-visible');
    tip.setAttribute('aria-hidden', 'false');
    // Immediate synchronous transform on initial appear / datum change for 0ms visual latency!
    moveGlobalTooltip(null, !wasVisible || true);
  }

  function hideGlobalTooltip() {
    activeTipKey = '';
    activeHoverAnchorEl = null;
    activeDelegatedTarget = null;
    if (tipMoveRaf) {
      cancelAnimationFrame(tipMoveRaf);
      tipMoveRaf = 0;
    }
    if (!globalTipEl || !tipVisible) return;
    tipVisible = false;
    globalTipEl.classList.remove('is-visible');
    globalTipEl.setAttribute('aria-hidden', 'true');
  }

  function reconcileGlobalTooltipAnchor() {
    if (!tipVisible) return;
    if (activeDelegatedTarget && !activeDelegatedTarget.isConnected) {
      hideGlobalTooltip();
      return;
    }
    if (activeHoverAnchorEl && !activeHoverAnchorEl.isConnected) {
      hideGlobalTooltip();
    }
  }

  function parsePlainTextGtip(rawText) {
    const cleaned = String(rawText || '').trim();
    if (!cleaned) return null;
    const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return null;
    if (lines.length === 1) {
      return {
        title: lines[0],
        badge: '',
        rows: [],
        compact: true,
        key: `txt:${lines[0]}`,
      };
    }
    const rows = lines.slice(1).map((line) => {
      const sepIdx = line.indexOf(': ');
      const zhSepIdx = line.indexOf('：');
      if (sepIdx > 0 && sepIdx <= 18) {
        return { color: null, label: line.slice(0, sepIdx).trim(), value: line.slice(sepIdx + 2).trim() };
      }
      if (zhSepIdx > 0 && zhSepIdx <= 14) {
        return { color: null, label: line.slice(0, zhSepIdx).trim(), value: line.slice(zhSepIdx + 1).trim() };
      }
      return { color: '#64748b', label: line, value: '' };
    });
    return {
      title: lines[0],
      badge: '',
      rows,
      compact: false,
      key: `mtxt:${cleaned}`,
    };
  }

  function setElementTooltip(el, spec) {
    if (!el) return;
    if (el.hasAttribute && el.hasAttribute('title')) {
      const oldTitle = el.getAttribute('title');
      if (oldTitle && !el.hasAttribute('aria-label')) {
        el.setAttribute('aria-label', oldTitle.split(/\r?\n/)[0]);
      }
      el.removeAttribute('title');
    }
    if (!spec) {
      delete el.__gtip;
      if (el.dataset) delete el.dataset.gtip;
      if (activeDelegatedTarget === el) hideGlobalTooltip();
      return;
    }
    if (typeof spec === 'string') {
      delete el.__gtip;
      el.dataset.gtip = spec;
      if (!el.hasAttribute('aria-label')) {
        el.setAttribute('aria-label', spec.split(/\r?\n/)[0]);
      }
    } else if (typeof spec === 'function' || typeof spec === 'object') {
      el.__gtip = spec;
      el.dataset.gtipRich = '1';
      if (typeof spec === 'object' && spec.title && !el.hasAttribute('aria-label')) {
        el.setAttribute('aria-label', String(spec.title));
      }
    }
    // Live in-place refresh if user is currently hovering this element during an SSE poll!
    if (tipVisible && activeDelegatedTarget === el) {
      showTooltipForDelegatedTarget(el, null);
    }
  }

  function resolveDelegatedTarget(startNode) {
    if (!startNode || typeof startNode.closest !== 'function') return null;
    // Upgrade any residual native [title] attribute on first contact so OS 1000ms tooltip never fires!
    const titled = startNode.closest('[title]');
    if (titled && titled.getAttribute('title')) {
      const raw = titled.getAttribute('title');
      if (!titled.hasAttribute('aria-label')) {
        titled.setAttribute('aria-label', raw.split(/\r?\n/)[0]);
      }
      titled.removeAttribute('title');
      if (!titled.__gtip && !titled.dataset.gtip) {
        titled.dataset.gtip = raw;
      }
    }
    let cur = startNode;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (cur.__gtip || (cur.dataset && cur.dataset.gtip)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function showTooltipForDelegatedTarget(targetEl, ev) {
    if (!targetEl) return;
    let spec = typeof targetEl.__gtip === 'function' ? targetEl.__gtip() : targetEl.__gtip;
    if (!spec && targetEl.dataset?.gtip) {
      spec = parsePlainTextGtip(targetEl.dataset.gtip);
    }
    if (typeof spec === 'string') {
      spec = parsePlainTextGtip(spec);
    }
    if (!spec || (!spec.title && !(spec.rows && spec.rows.length))) {
      if (activeDelegatedTarget === targetEl) hideGlobalTooltip();
      return;
    }
    activeDelegatedTarget = targetEl;
    showGlobalTooltip(
      spec.title || '',
      spec.badge || '',
      spec.rows || [],
      ev,
      spec.key || '',
      {
        compact: Boolean(spec.compact),
        anchorEl: targetEl,
        fromDelegated: true,
      }
    );
  }

  function bindInstantTooltips() {
    if (delegatedTipsBound || typeof document === 'undefined') return;
    delegatedTipsBound = true;

    const migrateStaticTitles = (root = document) => {
      if (!root?.querySelectorAll) return;
      const nodes = root.querySelectorAll('[title]');
      for (const node of nodes) {
        const raw = node.getAttribute('title');
        if (raw) {
          if (!node.hasAttribute('aria-label')) {
            node.setAttribute('aria-label', raw.split(/\r?\n/)[0]);
          }
          if (!node.__gtip && !node.dataset.gtip) {
            node.dataset.gtip = raw;
          }
        }
        node.removeAttribute('title');
      }
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => migrateStaticTitles(document), { once: true });
    } else {
      migrateStaticTitles(document);
    }

    let lastDocPtrMs = 0;

    const handleDocOver = (ev, fromMouse = false) => {
      const now = performance.now();
      if (ev.isTrusted) lastNativePointerMs = now;
      if (fromMouse) {
        if (now - lastDocPtrMs < 20) return;
      } else {
        lastDocPtrMs = now;
      }
      const target = resolveDelegatedTarget(ev.target);
      if (!target) return;
      showTooltipForDelegatedTarget(target, ev);
    };

    const handleDocMove = (ev, fromMouse = false) => {
      const now = performance.now();
      if (ev.isTrusted) lastNativePointerMs = now;
      if (fromMouse) {
        if (now - lastDocPtrMs < 20) return;
      } else {
        lastDocPtrMs = now;
      }
      if (!activeDelegatedTarget) {
        if (!tipVisible) {
          const recovered = resolveDelegatedTarget(ev.target);
          if (recovered) showTooltipForDelegatedTarget(recovered, ev);
        }
        return;
      }
      if (!activeDelegatedTarget.isConnected) {
        hideGlobalTooltip();
        return;
      }
      moveGlobalTooltip(ev, false);
    };

    const handleDocOut = (ev) => {
      if (!activeDelegatedTarget) return;
      const rel = ev.relatedTarget;
      if (rel && activeDelegatedTarget.contains(rel)) return;
      const nextTarget = rel ? resolveDelegatedTarget(rel) : null;
      if (nextTarget === activeDelegatedTarget) return;
      if (!nextTarget) hideGlobalTooltip();
    };

    document.addEventListener('pointerover', (ev) => handleDocOver(ev, false), { passive: true });
    document.addEventListener('mouseover', (ev) => handleDocOver(ev, true), { passive: true });
    document.addEventListener('pointermove', (ev) => handleDocMove(ev, false), { passive: true });
    document.addEventListener('mousemove', (ev) => handleDocMove(ev, true), { passive: true });
    document.addEventListener('pointerout', handleDocOut, { passive: true });
    document.addEventListener('mouseout', handleDocOut, { passive: true });

    document.addEventListener('pointerdown', () => {
      if (tipVisible) hideGlobalTooltip();
    }, { passive: true });

    document.addEventListener('scroll', () => {
      if (tipVisible) hideGlobalTooltip();
    }, { capture: true, passive: true });

    window.addEventListener('blur', () => {
      if (tipVisible && !lastSynthTarget) hideGlobalTooltip();
    }, { passive: true });
  }

  function collectAncestorChain(el) {
    const chain = [];
    let cur = el;
    while (cur && cur !== document && cur !== window) {
      chain.push(cur);
      cur = cur.parentElement || cur.parentNode;
    }
    return chain;
  }

  function dispatchHoverEventPair(el, pointerType, mouseType, clientX, clientY, bubbles, relatedTarget = null) {
    if (!el || typeof el.dispatchEvent !== 'function') return;
    const init = {
      bubbles,
      cancelable: false,
      clientX,
      clientY,
      relatedTarget,
      view: window,
    };
    if (typeof PointerEvent === 'function') {
      el.dispatchEvent(new PointerEvent(pointerType, { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    }
    el.dispatchEvent(new MouseEvent(mouseType, init));
  }

  if (typeof window !== 'undefined') {
    bindInstantTooltips();

    // Invoked by AlwaysHoverWKWebView in GemiPulseOverlay.swift when NSApp is inactive so
    // hovering the floating GemiPulse window responds in <16ms without stealing Antigravity focus!
    window.__agyDispatchInactiveHover = (nx, ny, phase) => {
      const now = performance.now();
      if (phase === 'leave') {
        if (lastSynthTarget) {
          const prev = lastSynthTarget;
          const chain = collectAncestorChain(prev);
          lastSynthTarget = null;
          dispatchHoverEventPair(prev, 'pointerout', 'mouseout', lastTipClientX, lastTipClientY, true, null);
          for (const node of chain) {
            dispatchHoverEventPair(node, 'pointerleave', 'mouseleave', lastTipClientX, lastTipClientY, false, null);
          }
        }
        hideGlobalTooltip();
        return;
      }

      if (now - lastNativePointerMs < 28) return;
      syncViewportDims();
      const clientX = Math.max(1, Math.min(viewportW - 1, Number(nx || 0) * viewportW));
      const clientY = Math.max(1, Math.min(viewportH - 1, Number(ny || 0) * viewportH));
      const nextTarget = document.elementFromPoint(clientX, clientY);
      if (!nextTarget) return;

      if (nextTarget !== lastSynthTarget) {
        const prevTarget = lastSynthTarget;
        lastSynthTarget = nextTarget;
        const prevChain = collectAncestorChain(prevTarget);
        const nextChain = collectAncestorChain(nextTarget);
        const nextSet = new Set(nextChain);
        const prevSet = new Set(prevChain);

        if (prevTarget) {
          dispatchHoverEventPair(prevTarget, 'pointerout', 'mouseout', clientX, clientY, true, nextTarget);
          for (const node of prevChain) {
            if (!nextSet.has(node)) {
              dispatchHoverEventPair(node, 'pointerleave', 'mouseleave', clientX, clientY, false, nextTarget);
            }
          }
        }
        dispatchHoverEventPair(nextTarget, 'pointerover', 'mouseover', clientX, clientY, true, prevTarget);
        for (let i = nextChain.length - 1; i >= 0; i--) {
          const node = nextChain[i];
          if (!prevSet.has(node)) {
            dispatchHoverEventPair(node, 'pointerenter', 'mouseenter', clientX, clientY, false, prevTarget);
          }
        }
      }

      dispatchHoverEventPair(nextTarget, 'pointermove', 'mousemove', clientX, clientY, true, null);
    };
  }

  function bindUnifiedHover(el, { onEnter, onMove, onLeave } = {}) {
    if (!el || typeof el.addEventListener !== 'function') return;
    let lastPtrMoveMs = 0;
    let lastPtrLeaveMs = 0;

    const handleEnter = (ev, fromMouse = false) => {
      const now = performance.now();
      if (fromMouse && now - lastPtrMoveMs < 24) return;
      if (!fromMouse) lastPtrMoveMs = now;
      if (typeof onEnter === 'function') onEnter(ev);
      if (typeof onMove === 'function' && Number.isFinite(ev?.clientX)) onMove(ev);
    };

    const handleMove = (ev, fromMouse = false) => {
      const now = performance.now();
      if (fromMouse) {
        if (now - lastPtrMoveMs < 24) return;
      } else {
        lastPtrMoveMs = now;
      }
      if (typeof onMove === 'function') onMove(ev);
    };

    const handleLeave = (ev, fromMouse = false) => {
      const now = performance.now();
      if (fromMouse) {
        if (now - lastPtrLeaveMs < 24) return;
      } else {
        lastPtrLeaveMs = now;
      }
      if (typeof onLeave === 'function') onLeave(ev);
    };

    el.addEventListener('pointerenter', (ev) => handleEnter(ev, false), { passive: true });
    el.addEventListener('pointermove', (ev) => handleMove(ev, false), { passive: true });
    el.addEventListener('pointerleave', (ev) => handleLeave(ev, false), { passive: true });
    el.addEventListener('mouseenter', (ev) => handleEnter(ev, true), { passive: true });
    el.addEventListener('mousemove', (ev) => handleMove(ev, true), { passive: true });
    el.addEventListener('mouseleave', (ev) => handleLeave(ev, true), { passive: true });
  }

  // =========================================================
  // 1. INLINE 100x26 SVG AREA SPARKLINE WITH PING DOT
  // =========================================================
  function renderSparkline(el, values = [], opts = {}) {
    clearEl(el);
    if (!el) return;

    const W = 100;
    const H = 26;
    const color = opts.color || '#3d7be0';
    const raw = (Array.isArray(values) ? values : [])
      .map((v) => (typeof v === 'object' && v !== null ? Number(v.value ?? v.y ?? 0) : Number(v)))
      .filter((n) => Number.isFinite(n));

    const svg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      class: 'sparkline-svg',
      'aria-hidden': 'true',
    });

    if (raw.length === 0) {
      svg.appendChild(
        svgEl('line', {
          x1: 2,
          y1: H - 4,
          x2: W - 2,
          y2: H - 4,
          stroke: 'var(--border-subtle)',
          'stroke-dasharray': '2 2',
          'stroke-width': 1,
        })
      );
      el.appendChild(svg);
      return;
    }

    const pts = raw.length === 1 ? [raw[0], raw[0]] : raw;
    const minVal = Math.min(...pts);
    const maxVal = Math.max(...pts);
    const span = maxVal - minVal;
    const padX = 4;
    const padY = 4;
    const plotW = W - padX * 2;
    const plotH = H - padY * 2;

    const coords = pts.map((v, idx) => {
      const x = padX + (idx / Math.max(1, pts.length - 1)) * plotW;
      const norm = span > 1e-9 ? (v - minVal) / span : 0.5;
      const y = padY + (1 - norm) * plotH;
      return [x, y];
    });

    const gradId = `spg_${Math.random().toString(36).slice(2, 9)}`;
    const defs = svgEl('defs');
    const grad = svgEl('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '0', y2: '1' });
    grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': color, 'stop-opacity': '0.32' }));
    grad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': color, 'stop-opacity': '0.02' }));
    defs.appendChild(grad);
    svg.appendChild(defs);

    const linePts = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const first = coords[0];
    const last = coords[coords.length - 1];
    const areaD = `M ${first[0].toFixed(1)} ${H - 1} L ${coords.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L ')} L ${last[0].toFixed(1)} ${H - 1} Z`;

    svg.appendChild(svgEl('path', { d: areaD, fill: `url(#${gradId})` }));
    svg.appendChild(
      svgEl('polyline', {
        points: linePts,
        fill: 'none',
        stroke: color,
        'stroke-width': 1.5,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      })
    );

    // Subtle ping halo (ONLY when explicitly active!) + solid dot on latest point
    if (opts.ping === true) {
      svg.appendChild(
        svgEl('circle', {
          cx: last[0].toFixed(1),
          cy: last[1].toFixed(1),
          r: 4.5,
          fill: color,
          class: 'spark-ping-ring',
        })
      );
    }
    const activeDot = svgEl('circle', {
      cx: last[0].toFixed(1),
      cy: last[1].toFixed(1),
      r: 2.2,
      fill: color,
    });
    svg.appendChild(activeDot);

    if (raw.length > 0 && opts.tooltip !== false) {
      let spRect = null;
      let spIdx = -1;
      const fmtVal = typeof opts.formatValue === 'function'
        ? opts.formatValue
        : (v) => (v >= 1000 ? formatTokensCompact(v) : (Number.isInteger(v) ? String(v) : v.toFixed(1)));
      svg.style.cursor = 'crosshair';
      bindUnifiedHover(svg, {
        onEnter: () => {
          spRect = svg.getBoundingClientRect();
        },
        onMove: (ev) => {
          if (!spRect || !spRect.width) spRect = svg.getBoundingClientRect();
          if (!spRect.width) return;
          const frac = Math.max(0, Math.min(1, (ev.clientX - spRect.left) / spRect.width));
          const idx = Math.min(raw.length - 1, Math.max(0, Math.round(frac * (raw.length - 1))));
          if (idx !== spIdx || !tipVisible || activeHoverAnchorEl !== svg) {
            spIdx = idx;
            const srcItem = Array.isArray(values) ? values[idx] : null;
            const ptLabel = (srcItem && typeof srcItem === 'object' && (srcItem.label || srcItem.time))
              ? String(srcItem.label || srcItem.time)
              : `样本 #${idx + 1}/${raw.length}`;
            showGlobalTooltip(
              opts.label || '趋势采样',
              ptLabel,
              [{ color, label: '数值', value: fmtVal(raw[idx]), sensitive: Boolean(opts.sensitive) }],
              ev,
              `spark:${opts.label || ''}:${idx}:${raw[idx]}`,
              { anchorEl: svg }
            );
          } else {
            moveGlobalTooltip(ev, false);
          }
        },
        onLeave: () => {
          spIdx = -1;
          spRect = null;
          hideGlobalTooltip();
        },
      });
    }

    el.appendChild(svg);
  }

  // =========================================================
  // 2. FIXED 5-SLOT IN-PLACE CONTEXT WINDOW BAR (NO INNERHTML REBUILD)
  // =========================================================
  function updateContextBarInPlace(el, contextObj = {}) {
    if (!el) return;
    const limit = Math.max(1, Number(contextObj.limitTokens || 256000));
    const used = Math.max(0, Number(contextObj.usedTokens || 0));
    const breakdown = contextObj.breakdown || contextObj.composition || {};

    let track = el.querySelector('.ctx-fixed-track');
    let legend = el.querySelector('.ctx-legend-grid');
    let fallbackNote = el.querySelector('.ctx-fallback-note');

    if (!track) {
      clearEl(el);
      track = document.createElement('div');
      track.className = 'ctx-fixed-track';
      for (const slot of CONTEXT_SLOTS) {
        const seg = document.createElement('div');
        seg.className = `ctx-fixed-seg ctx-slot-${slot.key}`;
        seg.dataset.slot = slot.key;
        seg.style.setProperty('--seg-w', '0%');
        seg.style.setProperty('--seg-color', slot.color);
        track.appendChild(seg);
      }
      const totalSeg = document.createElement('div');
      totalSeg.className = 'ctx-fixed-seg ctx-slot-total';
      totalSeg.dataset.slot = 'total';
      totalSeg.style.setProperty('--seg-w', '0%');
      totalSeg.style.setProperty('--seg-color', 'var(--fill, #25272d)');
      track.appendChild(totalSeg);

      fallbackNote = document.createElement('div');
      fallbackNote.className = 'ctx-fallback-note hidden';
      fallbackNote.textContent = '总占用 (无细分明细)';

      legend = document.createElement('div');
      legend.className = 'ctx-legend-grid';
      for (const slot of CONTEXT_SLOTS) {
        const item = document.createElement('div');
        item.className = 'ctx-legend-item';
        item.dataset.slot = slot.key;
        const dot = document.createElement('i');
        dot.style.background = slot.color;
        const name = document.createElement('span');
        name.className = 'ctx-legend-name';
        name.textContent = slot.label;
        const val = document.createElement('span');
        val.className = 'ctx-legend-val tabular gp-sensitive';
        val.textContent = '0';
        item.append(dot, name, val);
        legend.appendChild(item);
      }
      el.append(track, fallbackNote, legend);
    }

    const vals = CONTEXT_SLOTS.map((slot, idx) => ({
      ...slot,
      defaultOrder: idx,
      val: Math.max(0, Number(breakdown[slot.key] || 0)),
    }));
    const sum = vals.reduce((acc, s) => acc + s.val, 0);
    const hasBreakdown = sum > 0;
    const totalOnlyMode = !hasBreakdown && used > 0;

    // Update fixed 5 category slots + neutral total fallback slot in-place with instant 0ms tooltips
    for (const s of vals) {
      const seg = track.querySelector(`.ctx-fixed-seg[data-slot="${s.key}"]`);
      const widthPct = hasBreakdown ? Math.min(100, (s.val / limit) * 100) : 0;
      const usedPct = hasBreakdown && sum > 0 ? (s.val / sum) * 100 : 0;
      const tipSpec = {
        key: `ctx:${s.key}:${s.val}:${limit}`,
        title: s.label,
        badge: `${widthPct.toFixed(1)}% 窗口`,
        rows: [
          { color: s.color, label: 'Token 占用', value: formatTokensCompact(hasBreakdown ? s.val : 0), sensitive: true },
          { color: '#64748b', label: '占已用上下文', value: `${usedPct.toFixed(1)}%` },
          { color: '#475569', label: '窗口上限', value: formatTokensCompact(limit) },
        ],
      };
      if (seg) {
        seg.style.setProperty('--seg-w', `${widthPct.toFixed(2)}%`);
        setElementTooltip(seg, tipSpec);
      }
      const legItem = legend?.querySelector(`.ctx-legend-item[data-slot="${s.key}"]`);
      if (legItem) {
        setElementTooltip(legItem, tipSpec);
      }
    }
    const totalSeg = track.querySelector('.ctx-fixed-seg[data-slot="total"]');
    if (totalSeg) {
      const totalW = totalOnlyMode ? Math.min(100, (used / limit) * 100) : 0;
      totalSeg.style.setProperty('--seg-w', `${totalW.toFixed(2)}%`);
      setElementTooltip(totalSeg, totalOnlyMode ? {
        key: `ctx:total:${used}:${limit}`,
        title: '上下文总占用',
        badge: `${totalW.toFixed(1)}% 窗口`,
        rows: [
          { color: '#25272d', label: '已用 Token', value: formatTokensCompact(used), sensitive: true },
          { color: '#475569', label: '窗口上限', value: formatTokensCompact(limit) },
        ],
      } : null);
    }

    if (fallbackNote) {
      fallbackNote.classList.toggle('hidden', !totalOnlyMode);
      if (totalOnlyMode) {
        fallbackNote.textContent = `总占用 ${formatTokensCompact(used)} (无细分明细)`;
      }
    }
    if (legend) {
      legend.classList.toggle('hidden', totalOnlyMode);
    }

    // Keep legend in exact bar order (system -> injected -> tools -> model -> user)
    vals.forEach((s) => {
      const item = legend.querySelector(`.ctx-legend-item[data-slot="${s.key}"]`);
      if (!item) return;
      item.style.order = String(s.defaultOrder);
      item.classList.toggle('is-zero', hasBreakdown ? s.val <= 0 : true);
      const valEl = item.querySelector('.ctx-legend-val');
      if (valEl) {
        if (hasBreakdown && s.val > 0) {
          const share = ((s.val / sum) * 100).toFixed(0);
          valEl.textContent = `${formatTokensCompact(s.val)} (${share}%)`;
        } else {
          valEl.textContent = '—';
        }
      }
    });
  }

  // =========================================================
  // 3. ADAPTIVE TREND / HEATMAP CHART (hourly | daily | heatmap)
  // =========================================================
  function renderAdaptiveTrend(el, adaptiveTrend, opts = {}) {
    clearEl(el);
    if (!el) return;

    const mode = adaptiveTrend?.mode || 'daily';
    const buckets = Array.isArray(adaptiveTrend?.buckets) ? adaptiveTrend.buckets : [];
    const metric = opts.metric === 'cost' ? 'cost' : opts.metric === 'cache' ? 'cache' : 'tokens';
    const isCost = metric === 'cost';
    const isCache = metric === 'cache';
    const activeDay = opts.activeDay || '';
    const onSelectDay = typeof opts.onSelectDay === 'function' ? opts.onSelectDay : null;

    if (!buckets.length) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.textContent = '当前时间范围暂无消耗数据';
      el.appendChild(empty);
      return;
    }

    if (mode === 'heatmap') {
      renderEmeraldHeatmap(el, adaptiveTrend, { metric, activeDay, onSelectDay });
      return;
    }

    const isHourly = mode === 'hourly';
    const getVal = (b) =>
      isCache
        ? (hasPromptData(b) ? toPctFromBucket(b) : 0)
        : (isCost ? Number(b.costUsd || 0) : Number(b.totalTokens || 0));
    const rawMaxVal = Math.max(0, ...buckets.map(getVal));
    const anyPromptInCache = isCache && buckets.some((b) => hasPromptData(b));
    const maxVal = isCache ? 100 : rawMaxVal;

    if ((!isCache && maxVal <= 0) || (isCache && !anyPromptInCache)) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.textContent = isCache ? '当前时段暂无有效缓存命中记录' : '当前时段暂无消耗记录';
      el.appendChild(empty);
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = 'adaptive-chart-wrap';

    const W = resolveChartWidth(el, 460);
    const H = 152;
    const padL = isCost ? 46 : (isCache ? 42 : 44);
    const padR = 10;
    const padT = 24;
    const padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const svg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      class: 'adaptive-svg',
    });
    svg.style.height = `${H}px`;

    // Horizontal grid lines
    for (const frac of [0, 0.5, 1]) {
      const y = padT + plotH * (1 - frac);
      svg.appendChild(
        svgEl('line', {
          x1: padL,
          y1: y.toFixed(1),
          x2: W - padR,
          y2: y.toFixed(1),
          stroke: 'var(--chart-grid)',
          'stroke-dasharray': frac === 0 ? undefined : '2 3',
        })
      );
      const yLbl = svgEl('text', {
        x: padL - 6,
        y: (y + 3.5).toFixed(1),
        'text-anchor': 'end',
        fill: 'var(--text-muted)',
        'font-size': '10.5',
      });
      yLbl.textContent = isCache
        ? `${Math.round(100 * frac)}%`
        : frac === 0
          ? (isCost ? '$0' : '0')
          : (isCost ? formatUsdCompact(maxVal * frac) : formatTokensCompact(maxVal * frac));
      svg.appendChild(yLbl);
    }

    let peakIdx = -1;
    let peakV = 0;
    buckets.forEach((b, i) => {
      const v = getVal(b);
      if (v > peakV) {
        peakV = v;
        peakIdx = i;
      }
    });

    const colW = plotW / buckets.length;
    const isMultiDayHourly = isHourly && buckets.length > 24;
    const minLabelWidth = isMultiDayHourly ? 62 : 44;
    const maxLabels = Math.max(4, Math.floor(plotW / minLabelWidth));
    const dense = buckets.length > maxLabels;
    const rawStep = dense ? Math.max(1, Math.ceil(buckets.length / maxLabels)) : 1;
    const labelStep = isMultiDayHourly
      ? (rawStep <= 12 ? 12 : 24)
      : rawStep;

    const hoverBand = svgEl('rect', {
      x: padL.toFixed(1),
      y: (padT - 2).toFixed(1),
      width: Math.max(2, colW).toFixed(1),
      height: (plotH + 4).toFixed(1),
      rx: '3',
      class: 'chart-hover-band',
    });
    svg.appendChild(hoverBand);

    const barEls = [];
    buckets.forEach((b, idx) => {
      const cx = padL + colW * idx + colW / 2;
      const val = getVal(b);
      const bHasPrompt = hasPromptData(b);
      const hasData = isCache
        ? bHasPrompt
        : (b.hasData !== undefined ? Boolean(b.hasData) : (val > 0 || Number(b.turns || 0) > 0));
      const isSelected = !isHourly && Boolean(activeDay && b.date === activeDay);

      const g = svgEl('g', {
        class: `bar-col${isSelected ? ' is-selected' : ''}`,
      });

      const barW = Math.max(2.2, Math.min(20, colW * (dense ? 0.72 : 0.56)));

      if (val > 0) {
        const h = Math.max(3, (val / maxVal) * plotH);
        const y = padT + plotH - h;
        const fill = isSelected
          ? 'var(--gem, #3d7be0)'
          : idx === peakIdx
            ? 'var(--fill, #25272d)'
            : 'var(--bar-muted, #dcdde1)';
        g.appendChild(
          svgEl('rect', {
            x: (cx - barW / 2).toFixed(1),
            y: y.toFixed(1),
            width: barW.toFixed(1),
            height: h.toFixed(1),
            rx: Math.min(3, barW / 3).toFixed(1),
            fill,
            class: 'bar-rect',
          })
        );
      } else if (isCache && bHasPrompt) {
        // Active prompt turn/day with 0.0% cache hit rate (TTL miss / cold start)
        g.appendChild(
          svgEl('rect', {
            x: (cx - barW / 2).toFixed(1),
            y: (padT + plotH - 3).toFixed(1),
            width: barW.toFixed(1),
            height: '3',
            rx: '1',
            fill: isSelected ? '#f59e0b' : 'rgba(245, 158, 11, 0.65)',
            class: 'bar-rect',
          })
        );
      } else if (!isHourly && !hasData) {
        // Visually distinguish hasData=false (subtle dashed baseline gap)
        g.appendChild(
          svgEl('line', {
            x1: (cx - barW / 2).toFixed(1),
            y1: (padT + plotH - 1).toFixed(1),
            x2: (cx + barW / 2).toFixed(1),
            y2: (padT + plotH - 1).toFixed(1),
            stroke: 'var(--text-dim)',
            'stroke-opacity': '0.35',
            'stroke-dasharray': '1.5 1.5',
            'stroke-width': '1.5',
          })
        );
      } else {
        // Zero-value hairline tick (2px)
        g.appendChild(
          svgEl('rect', {
            x: (cx - barW / 2).toFixed(1),
            y: (padT + plotH - 2).toFixed(1),
            width: barW.toFixed(1),
            height: '2',
            rx: '1',
            fill: 'var(--border-subtle)',
          })
        );
      }

      const showX = !dense || idx === 0 || idx === buckets.length - 1 || (idx % labelStep === 0 && (buckets.length - 1 - idx) >= Math.max(2, Math.floor(labelStep / 2)));
      if (showX) {
        const anchor = dense && idx === 0
          ? 'start'
          : dense && idx === buckets.length - 1
            ? 'end'
            : 'middle';
        const labelX = anchor === 'start'
          ? padL
          : anchor === 'end'
            ? (W - padR)
            : cx;
        const xl = svgEl('text', {
          x: labelX.toFixed(1),
          y: H - 5,
          'text-anchor': anchor,
          fill: isSelected ? 'var(--text-primary)' : 'var(--text-muted)',
          'font-size': '10',
          'font-weight': isSelected ? '600' : '400',
        });
        xl.textContent = isHourly
          ? (b.label || `${String(b.hour ?? idx).padStart(2, '0')}h`)
          : (b.label || String(b.date || '').slice(5));
        g.appendChild(xl);
      }

      barEls.push(g);
      svg.appendChild(g);
    });

    // O(1) single-SVG delegated hover & click (0 per-bar closures, 0 gap flicker, 0 intra-bar DOM rebuilds)
    svg.style.cursor = isHourly ? 'crosshair' : (onSelectDay ? 'pointer' : 'default');
    let cachedSvgRect = null;
    let cachedRectAt = 0;
    let hoveredIdx = -1;

    const clearTrendHover = () => {
      if (hoveredIdx >= 0 && barEls[hoveredIdx]) {
        barEls[hoveredIdx].classList.remove('is-hovered');
      }
      hoveredIdx = -1;
      svg.classList.remove('has-hover');
      hoverBand.classList.remove('is-visible');
      hideGlobalTooltip();
    };

    const resolveTrendIdx = (ev) => {
      const now = performance.now();
      if (!cachedSvgRect || !cachedSvgRect.width || now - cachedRectAt > 400) {
        cachedSvgRect = svg.getBoundingClientRect();
        cachedRectAt = now;
      }
      if (!cachedSvgRect.width) return -1;
      const svgX = ((ev.clientX - cachedSvgRect.left) / cachedSvgRect.width) * W;
      if (svgX < padL - 2 || svgX > W - padR + 2) return -1;
      return Math.min(buckets.length - 1, Math.max(0, Math.floor((svgX - padL) / colW)));
    };

    bindUnifiedHover(svg, {
      onEnter: () => {
        cachedSvgRect = svg.getBoundingClientRect();
        cachedRectAt = performance.now();
      },
      onMove: (ev) => {
        const idx = resolveTrendIdx(ev);
        if (idx < 0) {
          if (hoveredIdx >= 0) clearTrendHover();
          return;
        }
        if (idx === hoveredIdx && tipVisible && activeHoverAnchorEl === svg) {
          moveGlobalTooltip(ev, false);
          return;
        }
        if (hoveredIdx >= 0 && barEls[hoveredIdx]) {
          barEls[hoveredIdx].classList.remove('is-hovered');
        }
        hoveredIdx = idx;
        svg.classList.add('has-hover');
        barEls[idx]?.classList.add('is-hovered');
        hoverBand.setAttribute('x', (padL + colW * idx).toFixed(1));
        hoverBand.classList.add('is-visible');

        const b = buckets[idx];
        const val = getVal(b);
        const bPrompt = hasPromptData(b);
        const hasData = b.hasData !== undefined ? Boolean(b.hasData) : (val > 0 || Number(b.turns || 0) > 0);
        const title = isHourly
          ? `${b.date ? `${b.date.slice(5)} ` : ''}${String(b.hour ?? b.label ?? idx).padStart(2, '0')}:00`
          : `${b.date || b.label || ''}${!hasData ? ' (无记录)' : ''}`;
        const hitVal = bPrompt ? `${toPctFromBucket(b).toFixed(1)}%` : '—';
        const savedVal = Number(b.cacheSavedUsd || 0);
        const cacheReadRow = {
          color: '#2dd4bf',
          label: '缓存读取',
          value: bPrompt
            ? `${formatTokensCompact(b.cacheReadTokens || 0)}${savedVal > 0 ? ` (省 ${formatUsd(savedVal)})` : ''}`
            : '—',
          sensitive: true,
        };
        const rows = isCache
          ? [
              { color: '#14b8a6', label: '缓存命中', value: hitVal },
              cacheReadRow,
              { color: '#3b82f6', label: 'Token', value: formatTokensCompact(b.totalTokens), sensitive: true },
              { color: '#10b981', label: '参考费用', value: formatUsd(b.costUsd), sensitive: true },
              { color: '#a855f7', label: '调用轮次', value: `${Number(b.turns || b.calls || 0)} 轮` },
            ]
          : [
              { color: '#3b82f6', label: 'Token', value: formatTokensCompact(b.totalTokens), sensitive: true },
              { color: '#10b981', label: '参考费用', value: formatUsd(b.costUsd), sensitive: true },
              { color: '#14b8a6', label: '缓存命中', value: hitVal },
              cacheReadRow,
              { color: '#a855f7', label: '调用轮次', value: `${Number(b.turns || b.calls || 0)} 轮` },
            ];
        if (b.sessions != null) rows.push({ color: '#f59e0b', label: '活跃会话', value: `${Number(b.sessions)} 个` });
        showGlobalTooltip(
          title,
          !isHourly && onSelectDay ? '点击筛选' : '',
          rows,
          ev,
          `trend:${mode}:${metric}:${idx}:${b.totalTokens || 0}:${hitVal}`,
          { anchorEl: svg }
        );
      },
      onLeave: () => {
        cachedSvgRect = null;
        clearTrendHover();
      },
    });

    if (!isHourly && onSelectDay) {
      svg.addEventListener('click', (ev) => {
        const idx = resolveTrendIdx(ev);
        const b = idx >= 0 ? buckets[idx] : null;
        if (b?.date) onSelectDay(b.date);
      });
    }

    if (isCache) {
      let weightedMeanPct = null;
      if (adaptiveTrend?.hasPromptTokens) {
        weightedMeanPct = Math.max(0, Math.min(100, Number(adaptiveTrend.cacheHitRate || 0) * 100));
      } else {
        let sIn = 0;
        let sCr = 0;
        for (const b of buckets) {
          sIn += Number(b.inputTokens || 0);
          sCr += Number(b.cacheReadTokens || 0);
        }
        if (sIn + sCr > 0) weightedMeanPct = Math.max(0, Math.min(100, (sCr / (sIn + sCr)) * 100));
      }
      if (weightedMeanPct !== null) {
        const meanY = padT + plotH * (1 - weightedMeanPct / 100);
        svg.appendChild(
          svgEl('line', {
            x1: padL,
            y1: meanY.toFixed(1),
            x2: W - padR,
            y2: meanY.toFixed(1),
            stroke: '#14b8a6',
            'stroke-opacity': '0.72',
            'stroke-dasharray': '3.5 3',
            'stroke-width': '1.2',
            'pointer-events': 'none',
          })
        );
        const meanLabel = `均值 ${weightedMeanPct.toFixed(1)}%`;
        const pillW = Math.max(62, meanLabel.length * 6.4 + 14);
        const pillX = Math.max(padL, W - padR - pillW);
        svg.appendChild(
          svgEl('rect', {
            x: pillX.toFixed(1),
            y: '3',
            width: pillW.toFixed(1),
            height: '15',
            rx: '7.5',
            fill: 'rgba(20, 184, 166, 0.16)',
            stroke: 'rgba(20, 184, 166, 0.45)',
            'stroke-width': '0.8',
            'pointer-events': 'none',
          })
        );
        const mt = svgEl('text', {
          x: (pillX + pillW / 2).toFixed(1),
          y: '13.8',
          'text-anchor': 'middle',
          fill: '#14b8a6',
          'font-size': '9.5',
          'font-weight': '600',
          'pointer-events': 'none',
        });
        mt.textContent = meanLabel;
        svg.appendChild(mt);
      }
    } else if (!isHourly && peakIdx >= 0 && peakV > 0) {
      // Clamped Peak Pill for daily mode ([12%, 88%] horizontal clamp)
      const rawCx = padL + colW * peakIdx + colW / 2;
      const clampedX = Math.max(W * 0.12, Math.min(W * 0.88, rawCx));
      const peakLabel = `峰值 ${isCost ? formatUsdCompact(peakV) : formatTokensCompact(peakV)}`;
      const pillW = Math.max(54, peakLabel.length * 6.4 + 14);
      const pillX = Math.max(padL, Math.min(W - padR - pillW, clampedX - pillW / 2));

      svg.appendChild(
        svgEl('rect', {
          x: pillX.toFixed(1),
          y: '3',
          width: pillW.toFixed(1),
          height: '15',
          rx: '7.5',
          fill: 'var(--peak-pill-bg, rgba(245, 158, 11, 0.18))',
          stroke: 'var(--peak-pill-border, rgba(245, 158, 11, 0.45))',
          'stroke-width': '0.8',
        })
      );
      const pt = svgEl('text', {
        x: (pillX + pillW / 2).toFixed(1),
        y: '13.8',
        'text-anchor': 'middle',
        fill: 'var(--chart-val-peak)',
        'font-size': '9.5',
        'font-weight': '600',
      });
      pt.textContent = peakLabel;
      svg.appendChild(pt);
    }

    wrap.appendChild(svg);
    el.appendChild(wrap);
  }

  // Shared quantile-first heatmap scaling (matches core/telemetry.mjs computeHeatmapScale)
  function computeHeatmapScale(positiveValues = []) {
    const sorted = [];
    for (const raw of positiveValues) {
      const v = Number(raw);
      if (Number.isFinite(v) && v > 0) sorted.push(v);
    }
    const activeDays = sorted.length;
    if (activeDays === 0) {
      return { mode: 'empty', thresholds: [0, 0, 0], min: 0, max: 0, activeDays: 0 };
    }
    sorted.sort((a, b) => a - b);
    const min = sorted[0];
    const max = sorted[activeDays - 1];

    if (activeDays >= 4 && min < max) {
      const quantile = (p) => {
        const pos = (activeDays - 1) * p;
        const lo = Math.floor(pos);
        const hi = Math.ceil(pos);
        return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
      };
      const t1 = quantile(0.25);
      const t2 = quantile(0.5);
      const t3 = quantile(0.75);
      if (t3 > t1) {
        return { mode: 'quantile', thresholds: [t1, t2, t3], min, max, activeDays };
      }
    }
    return {
      mode: 'linear',
      thresholds: [max * 0.25, max * 0.5, max * 0.75],
      min,
      max,
      activeDays,
    };
  }

  function classifyHeatmapLevel(value, scale) {
    const v = Number(value || 0);
    if (!Number.isFinite(v) || v <= 0 || !scale || !(scale.max > 0)) return 0;
    if (scale.mode === 'quantile' && Array.isArray(scale.thresholds) && scale.thresholds.length === 3) {
      const [t1, t2, t3] = scale.thresholds;
      if (v <= t1) return 1;
      if (v <= t2) return 2;
      if (v <= t3) return 3;
      return 4;
    }
    return Math.min(4, Math.max(1, Math.ceil((v / scale.max) * 4)));
  }

  function buildHeatmapLegendMeta(scale, countsByLevel, { isCost = false, isCache = false } = {}) {
    if (isCache) {
      return [
        { level: 0, title: '档位 0 · 无输入', badge: '固定分档', rangeText: '无记录', sensitive: false },
        { level: 1, title: '档位 1 · 低命中', badge: '< 25%', rangeText: '0% ~ 25%', sensitive: false },
        { level: 2, title: '档位 2 · 中低命中', badge: '25% ~ 50%', rangeText: '25% ~ 50%', sensitive: false },
        { level: 3, title: '档位 3 · 中高命中', badge: '50% ~ 75%', rangeText: '50% ~ 75%', sensitive: false },
        { level: 4, title: '档位 4 · 高命中', badge: '≥ 75%', rangeText: '75% ~ 100%', sensitive: false },
      ].map((item) => ({
        ...item,
        metricLabel: '命中率区间',
        days: Number(countsByLevel?.[item.level] || 0),
      }));
    }
    const fmt = (v) => (isCost ? formatUsd(v) : formatTokensCompact(v));
    const metricLabel = isCost ? '费用区间' : 'Token 区间';
    const isQuantile = scale?.mode === 'quantile';
    const hasData = (scale?.activeDays || 0) > 0 && (scale?.max || 0) > 0;
    const [t1, t2, t3] = Array.isArray(scale?.thresholds) ? scale.thresholds : [0, 0, 0];
    const maxVal = Number(scale?.max || 0);
    const minVal = Number(scale?.min || 0);
    const zeroFloor = isCost ? '> $0' : '1';
    const scaleTag = isQuantile ? '非零日分位数' : (hasData ? '峰值线性分档' : '暂无记录');

    const levels = [
      {
        level: 0,
        title: '档位 0 · 无活跃',
        badge: scaleTag,
        rangeText: isCost ? '$0.00' : '0',
      },
      {
        level: 1,
        title: '档位 1 · 轻度',
        badge: isQuantile ? '≤ P25' : '≤ 25% 峰值',
        rangeText: hasData ? `${zeroFloor} ~ ${fmt(t1)}` : '—',
      },
      {
        level: 2,
        title: '档位 2 · 中低',
        badge: isQuantile ? 'P25 ~ P50' : '25% ~ 50% 峰值',
        rangeText: hasData ? `${fmt(t1)} ~ ${fmt(t2)}` : '—',
      },
      {
        level: 3,
        title: '档位 3 · 中高',
        badge: isQuantile ? 'P50 ~ P75' : '50% ~ 75% 峰值',
        rangeText: hasData ? `${fmt(t2)} ~ ${fmt(t3)}` : '—',
      },
      {
        level: 4,
        title: '档位 4 · 高峰',
        badge: isQuantile ? '> P75 (Top 25%)' : '> 75% 峰值',
        rangeText: !hasData
          ? '—'
          : (minVal === maxVal ? `${fmt(maxVal)} (峰值)` : `${fmt(t3)} ~ ${fmt(maxVal)}`),
      },
    ];

    return levels.map((item) => ({
      ...item,
      metricLabel,
      sensitive: item.level > 0,
      days: Number(countsByLevel?.[item.level] || 0),
    }));
  }

  function attachHeatmapScaleLegend(scaleEl, levelColors, legendMeta, highlightTargetEl) {
    const sqEls = [];
    scaleEl.appendChild(document.createTextNode('少 '));
    levelColors.forEach((col, lvl) => {
      const sq = document.createElement('span');
      sq.className = 'scale-sq';
      sq.style.background = col;
      sq.dataset.scaleLevel = String(lvl);
      const meta = legendMeta[lvl];
      if (meta) {
        sq.setAttribute('aria-label', `${meta.title} ${meta.rangeText}`);
      }
      sqEls.push(sq);
      scaleEl.appendChild(sq);
    });
    scaleEl.appendChild(document.createTextNode(' 多'));

    let activeLvl = -1;
    let scaleRect = null;
    const clearLegendHover = () => {
      activeLvl = -1;
      if (highlightTargetEl) {
        delete highlightTargetEl.dataset.highlightLevel;
      }
      hideGlobalTooltip();
    };

    const resolveScaleSq = (ev) => {
      const direct = ev.target?.closest?.('.scale-sq[data-scale-level]');
      if (direct) return direct;
      if (!scaleRect || !scaleRect.width) scaleRect = scaleEl.getBoundingClientRect();
      if (!sqEls.length) return null;
      const firstRect = sqEls[0].getBoundingClientRect();
      const lastRect = sqEls[sqEls.length - 1].getBoundingClientRect();
      if (ev.clientX < firstRect.left - 2 || ev.clientX > lastRect.right + 2) return null;
      const idx = Math.min(
        sqEls.length - 1,
        Math.max(0, Math.floor(((ev.clientX - firstRect.left) / Math.max(1, lastRect.right - firstRect.left)) * sqEls.length))
      );
      return sqEls[idx] || null;
    };

    const handleLegendHover = (ev) => {
      const sq = resolveScaleSq(ev);
      if (!sq) {
        if (activeLvl >= 0) clearLegendHover();
        return;
      }
      const lvl = Number(sq.dataset.scaleLevel);
      if (lvl === activeLvl && tipVisible && activeHoverAnchorEl === scaleEl) {
        moveGlobalTooltip(ev, false);
        return;
      }
      const meta = legendMeta[lvl];
      if (!meta) return;
      activeLvl = lvl;
      if (highlightTargetEl) {
        highlightTargetEl.dataset.highlightLevel = String(lvl);
      }
      const rows = [
        { color: levelColors[lvl], label: meta.metricLabel, value: meta.rangeText, sensitive: meta.sensitive !== false && lvl > 0 },
        { color: '#64748b', label: '命中天数', value: `${meta.days} 天` },
      ];
      showGlobalTooltip(meta.title, meta.badge, rows, ev, `hmscale:${lvl}:${meta.rangeText}:${meta.days}`, { anchorEl: scaleEl });
    };
    bindUnifiedHover(scaleEl, {
      onEnter: () => {
        scaleRect = scaleEl.getBoundingClientRect();
      },
      onMove: handleLegendHover,
      onLeave: () => {
        scaleRect = null;
        clearLegendHover();
      },
    });
  }

  // Emerald Calendar Heatmap (>90d)
  function renderEmeraldHeatmap(el, adaptiveTrend, { metric, activeDay, onSelectDay }) {
    const buckets = Array.isArray(adaptiveTrend?.buckets) ? adaptiveTrend.buckets : [];
    const isCost = metric === 'cost';
    const isCache = metric === 'cache';
    const getVal = (b) =>
      isCache
        ? (hasPromptData(b) ? toPctFromBucket(b) : 0)
        : (isCost ? Number(b.costUsd || 0) : Number(b.totalTokens || 0));
    const scale = isCache ? { mode: 'cache_bands' } : computeHeatmapScale(buckets.map(getVal));

    // Find peak bucket
    let peakBucket = null;
    for (const b of buckets) {
      if (isCache && !hasPromptData(b)) continue;
      if (!peakBucket || getVal(b) > getVal(peakBucket)) peakBucket = b;
    }

    const todayStr = (() => {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    })();

    const wrap = document.createElement('div');
    wrap.className = 'em-heatmap-wrap';

    // Top summary bar (hover swaps default Peak Day readout)
    const summaryBar = document.createElement('div');
    summaryBar.className = 'em-hm-summary';

    const leftSummary = document.createElement('div');
    leftSummary.className = 'em-hm-summary-left';
    const streak = Number(adaptiveTrend?.streakDays || 0);
    const activeCount = Number(
      adaptiveTrend?.activeDaysCount ||
      buckets.filter((b) => (isCache ? hasPromptData(b) : getVal(b) > 0)).length
    );

    const streakBadge = document.createElement('span');
    streakBadge.className = 'em-streak-badge tabular';
    streakBadge.textContent = `${streak} 天连续`;

    const activeBadge = document.createElement('span');
    activeBadge.className = 'em-meta-pill tabular';
    activeBadge.textContent = `${activeCount} 活跃日`;
    leftSummary.append(streakBadge, activeBadge);

    const rightReadout = document.createElement('span');
    rightReadout.className = `em-hm-readout tabular${isCache ? '' : ' gp-sensitive'}`;
    const defaultReadout = isCache
      ? (adaptiveTrend?.hasPromptTokens
          ? `加权均值 ${(Number(adaptiveTrend.cacheHitRate || 0) * 100).toFixed(1)}%${peakBucket ? ` · 最高 ${peakBucket.date} (${toPctFromBucket(peakBucket).toFixed(1)}%)` : ''}`
          : '暂无缓存命中记录')
      : (peakBucket && getVal(peakBucket) > 0
          ? `峰值 ${peakBucket.date}: ${isCost ? formatUsd(peakBucket.costUsd) : formatTokensCompact(peakBucket.totalTokens)}`
          : '暂无活跃日');
    rightReadout.textContent = activeDay ? `已筛选 ${activeDay} (再点取消)` : defaultReadout;
    summaryBar.append(leftSummary, rightReadout);
    wrap.appendChild(summaryBar);

    // Organize buckets into week columns (Mon=0..Sun=6)
    const weeks = [];
    let curWeek = new Array(7).fill(null);
    for (const b of buckets) {
      let dow = 0;
      if (Number.isInteger(b.weekday) && b.weekday >= 0 && b.weekday <= 6) {
        dow = b.weekday;
      } else {
        const d = b.date ? new Date(`${b.date}T00:00:00`) : null;
        dow = d && !Number.isNaN(d.getTime()) ? (d.getDay() + 6) % 7 : 0;
      }
      if (dow === 0 && curWeek.some(Boolean)) {
        weeks.push(curWeek);
        curWeek = new Array(7).fill(null);
      }
      curWeek[dow] = b;
    }
    if (curWeek.some(Boolean)) weeks.push(curWeek);

    const scrollArea = document.createElement('div');
    scrollArea.className = 'em-hm-scroll';

    const matrix = document.createElement('div');
    matrix.className = 'em-hm-matrix';

    const weekdaysCol = document.createElement('div');
    weekdaysCol.className = 'em-hm-weekdays';
    for (const lbl of ['一', '', '三', '', '五', '', '']) {
      const sp = document.createElement('span');
      sp.textContent = lbl;
      weekdaysCol.appendChild(sp);
    }
    matrix.appendChild(weekdaysCol);

    const colsWrap = document.createElement('div');
    colsWrap.className = 'em-hm-cols';

    const levels = ['var(--em-hm-0)', 'var(--em-hm-1)', 'var(--em-hm-2)', 'var(--em-hm-3)', 'var(--em-hm-4)'];
    const bucketByDate = new Map();
    const countsByLevel = [0, 0, 0, 0, 0];
    const emGridCells = [];
    const frag = document.createDocumentFragment();

    const classifyCacheBand = (b) => {
      if (!hasPromptData(b)) return 0;
      const pct = toPctFromBucket(b);
      if (pct < 25) return 1;
      if (pct < 50) return 2;
      if (pct < 75) return 3;
      return 4;
    };

    weeks.forEach((wk) => {
      const col = document.createElement('div');
      col.className = 'em-hm-col';
      const colCells = [];
      for (let d = 0; d < 7; d++) {
        const b = wk[d];
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'em-hm-cell';
        if (!b) {
          cell.classList.add('is-pad');
          cell.disabled = true;
        } else {
          const val = getVal(b);
          const lvl = isCache ? classifyCacheBand(b) : classifyHeatmapLevel(val, scale);
          countsByLevel[lvl] = (countsByLevel[lvl] || 0) + 1;
          cell.style.background = levels[lvl];
          cell.dataset.level = String(lvl);
          if (b.date) {
            cell.dataset.date = b.date;
            bucketByDate.set(b.date, b);
          }
          if (b.date === todayStr) cell.classList.add('is-today');
          if (activeDay && b.date === activeDay) cell.classList.add('is-active');
        }
        colCells.push(cell);
        col.appendChild(cell);
      }
      emGridCells.push(colCells);
      frag.appendChild(col);
    });
    colsWrap.appendChild(frag);

    // Gapless O(1) coordinate + delegated hover (eliminates 2px dead gaps & per-pixel DOM writes)
    let emColsRect = null;
    let emRectAt = 0;
    let hoveredEmCell = null;
    let hoveredEmDate = '';

    const clearEmHover = () => {
      if (hoveredEmCell) hoveredEmCell.classList.remove('is-hovered');
      hoveredEmCell = null;
      hoveredEmDate = '';
      rightReadout.textContent = activeDay ? `已筛选 ${activeDay} (再点取消)` : defaultReadout;
      hideGlobalTooltip();
    };

    const resolveEmCell = (ev) => {
      const direct = ev.target?.closest?.('.em-hm-cell');
      if (direct) return direct;
      if (!emGridCells.length) return null;
      const now = performance.now();
      if (!emColsRect || !emColsRect.width || now - emRectAt > 300) {
        emColsRect = colsWrap.getBoundingClientRect();
        emRectAt = now;
      }
      if (!emColsRect.width || !emColsRect.height) return null;
      const rx = ev.clientX - emColsRect.left;
      const ry = ev.clientY - emColsRect.top;
      if (rx < -2 || ry < -2 || rx > emColsRect.width + 2 || ry > emColsRect.height + 2) return null;
      const cIdx = Math.min(emGridCells.length - 1, Math.max(0, Math.floor((rx / emColsRect.width) * emGridCells.length)));
      const rIdx = Math.min(6, Math.max(0, Math.floor((ry / emColsRect.height) * 7)));
      return emGridCells[cIdx]?.[rIdx] || null;
    };

    const handleCellHover = (ev) => {
      const cell = resolveEmCell(ev);
      if (!cell || cell.classList.contains('is-pad') || !cell.dataset.date) {
        if (hoveredEmDate) clearEmHover();
        return;
      }
      const dateStr = cell.dataset.date;
      if (dateStr === hoveredEmDate && tipVisible && activeHoverAnchorEl === colsWrap) {
        moveGlobalTooltip(ev, false);
        return;
      }
      const b = bucketByDate.get(dateStr);
      if (!b) return;
      if (hoveredEmCell) hoveredEmCell.classList.remove('is-hovered');
      hoveredEmCell = cell;
      hoveredEmDate = dateStr;
      cell.classList.add('is-hovered');
      const bPrompt = hasPromptData(b);
      const hitVal = bPrompt ? `${toPctFromBucket(b).toFixed(1)}%` : '—';
      const savedVal = Number(b.cacheSavedUsd || 0);
      rightReadout.textContent = isCache
        ? `${b.date} · 命中 ${hitVal} · ${formatTokensCompact(b.totalTokens)}`
        : `${b.date} · ${formatTokensCompact(b.totalTokens)} · ${formatUsd(b.costUsd)} · 缓 ${hitVal}`;
      showGlobalTooltip(b.date, `${Number(b.turns || b.calls || 0)} 轮`, [
        { color: '#14b8a6', label: '缓存命中', value: hitVal },
        {
          color: '#2dd4bf',
          label: '缓存读取',
          value: bPrompt
            ? `${formatTokensCompact(b.cacheReadTokens || 0)}${savedVal > 0 ? ` (省 ${formatUsd(savedVal)})` : ''}`
            : '—',
          sensitive: true,
        },
        { color: '#10b981', label: 'Token', value: formatTokensCompact(b.totalTokens), sensitive: true },
        { color: '#f59e0b', label: '费用', value: formatUsd(b.costUsd), sensitive: true },
      ], ev, `emhm:${metric}:${b.date}:${b.totalTokens}:${hitVal}`, { anchorEl: colsWrap });
    };

    bindUnifiedHover(colsWrap, {
      onEnter: () => {
        emColsRect = colsWrap.getBoundingClientRect();
        emRectAt = performance.now();
      },
      onMove: handleCellHover,
      onLeave: () => {
        emColsRect = null;
        clearEmHover();
      },
    });
    scrollArea.addEventListener('scroll', () => {
      emColsRect = null;
    }, { passive: true });
    if (onSelectDay) {
      colsWrap.addEventListener('click', (ev) => {
        const cell = resolveEmCell(ev);
        if (cell?.dataset?.date) onSelectDay(cell.dataset.date);
      });
    }

    matrix.appendChild(colsWrap);
    scrollArea.appendChild(matrix);
    wrap.appendChild(scrollArea);

    // Legend (interactive hover shows exact range & highlights matching cells)
    const foot = document.createElement('div');
    foot.className = 'em-hm-foot';
    const hint = document.createElement('span');
    hint.className = 'em-hm-hint';
    hint.textContent = isCache
      ? '点击日期筛选 · 命中率四分档'
      : (scale.mode === 'quantile' ? '点击日期筛选 · 分位数着色' : '点击任意日期筛选');
    const scaleEl = document.createElement('div');
    scaleEl.className = 'heatmap-scale';
    const legendMeta = buildHeatmapLegendMeta(scale, countsByLevel, { isCost, isCache });
    attachHeatmapScaleLegend(scaleEl, levels, legendMeta, colsWrap);
    foot.append(hint, scaleEl);
    wrap.appendChild(foot);
    el.appendChild(wrap);

    // Auto-scroll right to latest week/today
    requestAnimationFrame(() => {
      scrollArea.scrollLeft = scrollArea.scrollWidth;
    });
  }

  // =========================================================
  // 4. P1-A 12-MONTH MODEL-STACKED BAR CHART
  // =========================================================
  function renderMonthlyStackedBars(el, monthlySeries = [], opts = {}) {
    clearEl(el);
    if (!el) return;

    const list = Array.isArray(monthlySeries) ? monthlySeries : [];
    const metric = opts.metric === 'cost' ? 'cost' : 'tokens';
    const isCost = metric === 'cost';
    const activeMonth = opts.activeMonth || '';
    const activeModel = opts.activeModel || '';
    const onSelectMonth = typeof opts.onSelectMonth === 'function' ? opts.onSelectMonth : null;
    const onSelectModel = typeof opts.onSelectModel === 'function' ? opts.onSelectModel : null;

    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.textContent = '暂无近 12 个月历史记录';
      el.appendChild(empty);
      return;
    }

    // Collect ordered top models + other across all 12 months
    const modelTotals = new Map();
    const modelLabels = new Map();
    const modelInputSums = new Map();
    const modelCacheSums = new Map();
    for (const m of list) {
      for (const seg of m.segments || []) {
        const key = seg.model || 'other';
        const val = isCost ? Number(seg.costUsd || 0) : Number(seg.tokens || 0);
        modelTotals.set(key, (modelTotals.get(key) || 0) + val);
        modelInputSums.set(key, (modelInputSums.get(key) || 0) + Number(seg.inputTokens || 0));
        modelCacheSums.set(key, (modelCacheSums.get(key) || 0) + Number(seg.cacheReadTokens || 0));
        if (!modelLabels.has(key)) modelLabels.set(key, seg.label || (key === 'other' ? '其他模型' : key));
      }
    }

    const orderedKeys = [...modelTotals.entries()]
      .sort((a, b) => {
        if (a[0] === 'other') return 1;
        if (b[0] === 'other') return -1;
        return b[1] - a[1];
      })
      .map(([k]) => k);

    const colorMap = new Map();
    const isClaudeKey = (k) => /claude|opus|sonnet|haiku|gpt|o1|o3|o4/i.test(String(k || ''));
    const gemShades = ['#3d7be0', '#6096ea', '#8ab3f0', '#b1ccf6'];
    const claShades = ['#d4912a', '#e0ab58', '#ecc487'];
    let gIdx = 0;
    let cIdx = 0;
    orderedKeys.forEach((k) => {
      if (k === 'other') {
        colorMap.set(k, '#9b9fa7');
      } else if (isClaudeKey(k)) {
        colorMap.set(k, claShades[cIdx++ % claShades.length]);
      } else {
        colorMap.set(k, gemShades[gIdx++ % gemShades.length]);
      }
    });

    const maxMonth = Math.max(
      0,
      ...list.map((m) => (isCost ? Number(m.totalCostUsd || 0) : Number(m.totalTokens || 0)))
    );

    if (maxMonth <= 0) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.textContent = '近 12 个月暂无消耗数据';
      el.appendChild(empty);
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = 'monthly-stacked-wrap';

    const W = resolveChartWidth(el, 460);
    const H = 150;
    const padL = isCost ? 46 : 44;
    const padR = 10;
    const padT = 14;
    const padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'monthly-svg' });
    svg.style.height = `${H}px`;

    for (const frac of [0, 0.5, 1]) {
      const y = padT + plotH * (1 - frac);
      svg.appendChild(
        svgEl('line', {
          x1: padL,
          y1: y.toFixed(1),
          x2: W - padR,
          y2: y.toFixed(1),
          stroke: 'var(--chart-grid)',
          'stroke-dasharray': frac === 0 ? undefined : '2 3',
        })
      );
      const yLbl = svgEl('text', {
        x: padL - 6,
        y: (y + 3.5).toFixed(1),
        'text-anchor': 'end',
        fill: 'var(--text-muted)',
        'font-size': '10.5',
      });
      yLbl.textContent = frac === 0
        ? (isCost ? '$0' : '0')
        : (isCost ? formatUsdCompact(maxMonth * frac) : formatTokensCompact(maxMonth * frac));
      svg.appendChild(yLbl);
    }

    const colW = plotW / list.length;
    const barW = Math.max(8, Math.min(24, colW * 0.62));
    const maxMonthLabels = Math.max(4, Math.floor(plotW / 34));
    const monthLabelStep = list.length > maxMonthLabels ? Math.ceil(list.length / maxMonthLabels) : 1;

    if (activeModel) svg.dataset.activeModel = activeModel;

    const monthHoverBand = svgEl('rect', {
      x: padL.toFixed(1),
      y: (padT - 2).toFixed(1),
      width: Math.max(4, colW).toFixed(1),
      height: (plotH + 4).toFixed(1),
      rx: '3',
      class: 'chart-hover-band',
    });
    svg.appendChild(monthHoverBand);

    const monthColEls = [];
    list.forEach((m, idx) => {
      const cx = padL + colW * idx + colW / 2;
      const isSelected = Boolean(activeMonth && m.month === activeMonth);
      const g = svgEl('g', {
        class: `month-col${isSelected ? ' is-selected' : ''}`,
      });

      if (isSelected) {
        g.appendChild(
          svgEl('rect', {
            x: (padL + colW * idx + 1.5).toFixed(1),
            y: (padT - 4).toFixed(1),
            width: Math.max(6, colW - 3).toFixed(1),
            height: (plotH + 8).toFixed(1),
            rx: '4',
            fill: 'rgba(99, 102, 241, 0.14)',
            stroke: 'rgba(99, 102, 241, 0.55)',
            'stroke-width': '1',
          })
        );
      }

      const segMap = new Map((m.segments || []).map((s) => [s.model || 'other', s]));
      let yCursor = padT + plotH;

      for (const key of orderedKeys) {
        const seg = segMap.get(key);
        if (!seg) continue;
        const v = isCost ? Number(seg.costUsd || 0) : Number(seg.tokens || 0);
        if (v <= 0) continue;
        const rawH = Math.max(1.5, (v / maxMonth) * plotH);
        const topY = Math.max(padT, yCursor - rawH);
        const segH = Math.max(0, yCursor - topY);
        yCursor = topY;
        if (segH <= 0.1) continue;
        const rect = svgEl('rect', {
          x: (cx - barW / 2).toFixed(1),
          y: topY.toFixed(1),
          width: barW.toFixed(1),
          height: segH.toFixed(1),
          rx: '1.5',
          fill: colorMap.get(key),
          'data-model-key': key,
          class: 'month-seg-rect',
        });
        if (activeModel && activeModel !== key) rect.classList.add('is-model-dimmed');
        g.appendChild(rect);
      }

      // Month label (thinned at narrow 320px so labels never collide!)
      const showMonthLbl = monthLabelStep === 1 || idx === 0 || idx === list.length - 1 || (idx % monthLabelStep === 0 && (list.length - 1 - idx) >= monthLabelStep);
      if (showMonthLbl) {
        const mm = String(m.month || '').slice(5, 7);
        const xl = svgEl('text', {
          x: cx.toFixed(1),
          y: H - 5,
          'text-anchor': 'middle',
          fill: isSelected ? 'var(--text-primary)' : 'var(--text-muted)',
          'font-size': '10',
          'font-weight': isSelected ? '600' : '400',
        });
        xl.textContent = mm === '01' ? String(m.month || '').slice(2) : `${Number(mm)}月`;
        g.appendChild(xl);
      }

      monthColEls.push(g);
      svg.appendChild(g);
    });

    svg.style.cursor = onSelectMonth ? 'pointer' : 'default';
    let mSvgRect = null;
    let mRectAt = 0;
    let hoveredMonthIdx = -1;

    const clearMonthHover = () => {
      if (hoveredMonthIdx >= 0 && monthColEls[hoveredMonthIdx]) {
        monthColEls[hoveredMonthIdx].classList.remove('is-hovered');
      }
      hoveredMonthIdx = -1;
      svg.classList.remove('has-hover');
      monthHoverBand.classList.remove('is-visible');
      hideGlobalTooltip();
    };

    const resolveMonthIdx = (ev) => {
      const now = performance.now();
      if (!mSvgRect || !mSvgRect.width || now - mRectAt > 400) {
        mSvgRect = svg.getBoundingClientRect();
        mRectAt = now;
      }
      if (!mSvgRect.width) return -1;
      const svgX = ((ev.clientX - mSvgRect.left) / mSvgRect.width) * W;
      if (svgX < padL - 2 || svgX > W - padR + 2) return -1;
      return Math.min(list.length - 1, Math.max(0, Math.floor((svgX - padL) / colW)));
    };

    bindUnifiedHover(svg, {
      onEnter: () => {
        mSvgRect = svg.getBoundingClientRect();
        mRectAt = performance.now();
      },
      onMove: (ev) => {
        const idx = resolveMonthIdx(ev);
        if (idx < 0) {
          if (hoveredMonthIdx >= 0) clearMonthHover();
          return;
        }
        if (idx === hoveredMonthIdx && tipVisible && activeHoverAnchorEl === svg) {
          moveGlobalTooltip(ev, false);
          return;
        }
        if (hoveredMonthIdx >= 0 && monthColEls[hoveredMonthIdx]) {
          monthColEls[hoveredMonthIdx].classList.remove('is-hovered');
        }
        hoveredMonthIdx = idx;
        svg.classList.add('has-hover');
        monthColEls[idx]?.classList.add('is-hovered');
        monthHoverBand.setAttribute('x', (padL + colW * idx).toFixed(1));
        monthHoverBand.classList.add('is-visible');

        const m = list[idx];
        const mPrompt = hasPromptData(m);
        const mHitStr = mPrompt ? `${toPctFromBucket(m).toFixed(1)}%` : '—';
        const mSaved = Number(m.cacheSavedUsd || 0);
        const rows = [
          {
            color: null,
            label: '月度合计',
            value: `${formatTokensCompact(m.totalTokens)} · ${formatUsd(m.totalCostUsd)}`,
            sensitive: true,
          },
          {
            color: '#14b8a6',
            label: '月度缓存命中',
            value: mPrompt ? `${mHitStr}${mSaved > 0 ? ` · 省 ${formatUsd(mSaved)}` : ''}` : '—',
            sensitive: mSaved > 0,
          },
        ];
        for (const seg of (m.segments || [])) {
          const val = isCost ? Number(seg.costUsd || 0) : Number(seg.tokens || 0);
          if (val <= 0) continue;
          const k = seg.model || 'other';
          const segHit = hasPromptData(seg) ? ` (缓 ${toPctFromBucket(seg).toFixed(1)}%)` : '';
          rows.push({
            color: colorMap.get(k),
            label: modelLabels.get(k) || k,
            value: `${isCost ? formatUsd(seg.costUsd) : formatTokensCompact(seg.tokens)}${segHit}`,
            sensitive: true,
          });
        }
        showGlobalTooltip(
          m.month,
          `${Number(m.totalCalls || 0)} 轮 · 点击筛选`,
          rows.slice(0, 8),
          ev,
          `monthly:${metric}:${m.month}:${m.totalTokens || 0}:${mHitStr}`,
          { anchorEl: svg }
        );
      },
      onLeave: () => {
        mSvgRect = null;
        clearMonthHover();
      },
    });

    if (onSelectMonth) {
      svg.addEventListener('click', (ev) => {
        const idx = resolveMonthIdx(ev);
        const m = idx >= 0 ? list[idx] : null;
        if (m?.month) onSelectMonth(m.month);
      });
    }

    wrap.appendChild(svg);

    // Interactive legend (click highlights/filters model across all 12 months; hover previews + instant tooltip)
    const grandTotal = [...modelTotals.values()].reduce((a, b) => a + b, 0);
    const legend = document.createElement('div');
    legend.className = 'monthly-legend';
    for (const key of orderedKeys) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = `monthly-legend-item${activeModel === key ? ' is-selected' : (activeModel ? ' is-dimmed' : '')}`;
      const col = colorMap.get(key);
      const labelTxt = modelLabels.get(key) || key;
      const totVal = modelTotals.get(key) || 0;
      const sharePct = grandTotal > 0 ? (totVal / grandTotal) * 100 : 0;
      const mIn = modelInputSums.get(key) || 0;
      const mCr = modelCacheSums.get(key) || 0;
      const mDenom = mIn + mCr;
      const mHitTxt = mDenom > 0 ? `${((mCr / mDenom) * 100).toFixed(1)}%` : '—';
      const dot = document.createElement('i');
      dot.style.background = col;
      const txt = document.createElement('span');
      txt.textContent = labelTxt;
      item.append(dot, txt);

      setElementTooltip(item, {
        key: `mleg:${metric}:${key}:${totVal.toFixed(2)}:${mHitTxt}`,
        title: labelTxt,
        badge: activeModel === key ? '点击取消高亮' : '点击跨月筛选',
        rows: [
          { color: col, label: isCost ? '12个月费用' : '12个月 Token', value: isCost ? formatUsd(totVal) : formatTokensCompact(totVal), sensitive: true },
          { color: '#14b8a6', label: '12个月命中率', value: mHitTxt },
          { color: '#64748b', label: '年度占比', value: `${sharePct.toFixed(1)}%` },
        ],
      });

      const applyModelPreview = (hoverKey) => {
        svg.querySelectorAll('.month-seg-rect').forEach((r) => {
          const rk = r.getAttribute('data-model-key');
          const dimmed = hoverKey ? rk !== hoverKey : (activeModel ? rk !== activeModel : false);
          r.classList.toggle('is-model-dimmed', dimmed);
        });
      };

      bindUnifiedHover(item, {
        onEnter: () => applyModelPreview(key),
        onLeave: () => applyModelPreview(''),
      });
      item.addEventListener('click', () => {
        if (onSelectModel) {
          onSelectModel(activeModel === key ? '' : key, labelTxt);
        }
      });
      legend.appendChild(item);
    }
    wrap.appendChild(legend);
    el.appendChild(wrap);
  }

  // =========================================================
  // 5. P1-C MULTI-MODEL LOESS SCATTER + CURVE + 95% CI BAND
  // =========================================================
  function renderLoessChart(el, metricBlock, opts = {}) {
    clearEl(el);
    if (!el) return;

    const metricKey = opts.metricKey || 'ttftVsContext';
    const hiddenModels = opts.hiddenModels instanceof Set ? opts.hiddenModels : new Set();
    const onToggleModel = typeof opts.onToggleModel === 'function' ? opts.onToggleModel : null;

    const models = Array.isArray(metricBlock?.models) ? metricBlock.models : [];
    if (!models.length) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.textContent = '样本不足（单模型需至少 6 次有效调用方可拟合 LOESS 曲线）';
      el.appendChild(empty);
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = 'loess-wrap';

    // Model visibility toggles
    const toggleRow = document.createElement('div');
    toggleRow.className = 'loess-legend';
    models.forEach((m, i) => {
      const key = m.model || m.id || `m-${i}`;
      const color = m.color || DEFAULT_COLORS[i % DEFAULT_COLORS.length];
      const isHidden = hiddenModels.has(key);
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = `loess-model-pill${isHidden ? ' is-muted' : ''}`;
      const dot = document.createElement('i');
      dot.style.background = color;
      const lbl = document.createElement('span');
      const pts = m.points || m.scatter || [];
      const totalCount = Number.isFinite(Number(m.count)) ? Number(m.count) : pts.length;
      lbl.textContent = `${m.modelDisplay || m.label || key} (${totalCount})`;
      pill.append(dot, lbl);
      pill.addEventListener('click', () => {
        if (onToggleModel) onToggleModel(key);
      });
      toggleRow.appendChild(pill);
    });
    wrap.appendChild(toggleRow);

    const visibleModels = models
      .map((m, i) => {
        const pts = Array.isArray(m.points) ? m.points : (Array.isArray(m.scatter) ? m.scatter : []);
        return {
          key: m.model || m.id || `m-${i}`,
          label: m.modelDisplay || m.label || m.model || `Model ${i + 1}`,
          color: m.color || DEFAULT_COLORS[i % DEFAULT_COLORS.length],
          count: Number.isFinite(Number(m.count)) ? Number(m.count) : pts.length,
          p98Y: Number.isFinite(Number(m.p98Y)) ? Number(m.p98Y) : null,
          rawMaxY: Number.isFinite(Number(m.rawMaxY)) ? Number(m.rawMaxY) : null,
          points: pts,
          curve: Array.isArray(m.curve) ? m.curve : [],
        };
      })
      .filter((m) => !hiddenModels.has(m.key));

    if (!visibleModels.length) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.textContent = '请至少启用一个模型以查看拟合曲线';
      wrap.appendChild(empty);
      el.appendChild(wrap);
      return;
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let rawMaxY = 0;
    let maxCurveY = 0;
    let precomputedMaxP98 = 0;
    let allHaveP98 = visibleModels.length > 0;
    const allPointYs = [];
    for (const m of visibleModels) {
      if (m.rawMaxY != null && m.rawMaxY > rawMaxY) rawMaxY = m.rawMaxY;
      if (m.p98Y != null && m.p98Y > 0) {
        if (m.p98Y > precomputedMaxP98) precomputedMaxP98 = m.p98Y;
      } else {
        allHaveP98 = false;
      }
      for (const p of m.points) {
        const px = Number(p.x ?? 0);
        const py = Number(p.y ?? 0);
        if (Number.isFinite(px)) { minX = Math.min(minX, px); maxX = Math.max(maxX, px); }
        if (Number.isFinite(py) && py >= 0) {
          rawMaxY = Math.max(rawMaxY, py);
          allPointYs.push(py);
        }
      }
      for (const c of m.curve) {
        const cx = Number(c.x ?? 0);
        const hi = Number(c.ciHigh ?? c.y ?? 0);
        const cy = Number(c.y ?? 0);
        if (Number.isFinite(cx)) { minX = Math.min(minX, cx); maxX = Math.max(maxX, cx); }
        if (Number.isFinite(hi)) rawMaxY = Math.max(rawMaxY, hi);
        if (Number.isFinite(cy)) maxCurveY = Math.max(maxCurveY, cy);
      }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(maxX)) { minX = 0; maxX = 100000; }
    if (maxX <= minX) maxX = minX + 10000;

    // Robust p98 Y-cap so a single outlier (e.g. 160s TTFT spike) doesn't squash 98% of curves into bottom 10%!
    const isCacheMetric = metricKey === 'cacheHitVsContext';
    let maxY = rawMaxY;
    let clippedOutliers = 0;
    if (isCacheMetric) {
      maxY = 100;
      clippedOutliers = 0;
    } else {
      if ((allPointYs.length >= 10 || allHaveP98) && rawMaxY > 0) {
        let p98 = precomputedMaxP98;
        if (!allHaveP98 || p98 <= 0) {
          const sortedYs = [...allPointYs].sort((a, b) => a - b);
          p98 = sortedYs[Math.min(sortedYs.length - 1, Math.floor(sortedYs.length * 0.98))];
        }
        const robustCap = Math.max(p98 * 1.15, maxCurveY * 1.12);
        if (robustCap > 0 && rawMaxY > robustCap * 1.35) {
          maxY = robustCap;
          clippedOutliers = allPointYs.filter((v) => v > maxY).length;
        }
      }
      if (maxY <= 0) maxY = 1;
      maxY *= 1.08;
    }

    const W = resolveChartWidth(el, 450);
    const H = 224;
    const padL = 52;
    const padR = 14;
    const padT = 24;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const xScale = (x) => padL + ((x - minX) / (maxX - minX)) * plotW;
    const yScale = (y) => padT + plotH - (Math.max(0, Math.min(maxY, y)) / maxY) * plotH;

    const yUnitLabel =
      metricKey === 'cacheHitVsContext'
        ? '缓存命中率 (%)'
        : metricKey === 'costVsContext'
          ? 'USD ($)'
          : metricKey === 'tpsVsContext'
            ? 'tok/s'
            : '延迟 (s)';
    const formatY = (val) => {
      if (metricKey === 'cacheHitVsContext') return `${Math.max(0, Math.min(100, val)).toFixed(0)}%`;
      if (metricKey === 'costVsContext') return formatUsdCompact(val);
      if (metricKey === 'tpsVsContext') return `${val.toFixed(0)}`;
      return `${val.toFixed(1)}s`;
    };
    const formatYFull = (val) => {
      if (metricKey === 'cacheHitVsContext') return `${Math.max(0, Math.min(100, val)).toFixed(1)}%`;
      if (metricKey === 'costVsContext') return formatUsd(val);
      if (metricKey === 'tpsVsContext') return `${val.toFixed(1)} tok/s`;
      return `${val.toFixed(2)}s`;
    };

    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'loess-svg' });
    svg.style.height = `${H}px`;

    // Y-axis unit caption positioned cleanly above plot area (zero overlap with top Y tick!)
    const yCap = svgEl('text', {
      x: padL,
      y: 12,
      'text-anchor': 'start',
      fill: 'var(--text-muted)',
      'font-size': '10.5',
      'font-weight': '600',
    });
    yCap.textContent = clippedOutliers > 0 ? `${yUnitLabel} · 已按 P98 缩放（${clippedOutliers} 离群点置顶）` : yUnitLabel;
    svg.appendChild(yCap);

    // Y grid lines
    for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
      const y = padT + plotH * (1 - frac);
      svg.appendChild(
        svgEl('line', {
          x1: padL,
          y1: y.toFixed(1),
          x2: W - padR,
          y2: y.toFixed(1),
          stroke: 'var(--chart-grid)',
          'stroke-dasharray': frac === 0 ? undefined : '2 3',
        })
      );
      if (frac === 0 || frac === 0.5 || frac === 1) {
        const yLbl = svgEl('text', {
          x: padL - 6,
          y: (y + 3.5).toFixed(1),
          'text-anchor': 'end',
          fill: 'var(--text-muted)',
          'font-size': '10.5',
        });
        yLbl.textContent = formatY(maxY * frac);
        svg.appendChild(yLbl);
      }
    }

    // X ticks (Context tokens) + "上下文" caption
    for (const frac of [0, 0.5, 1]) {
      const xv = minX + (maxX - minX) * frac;
      const x = xScale(xv);
      const xl = svgEl('text', {
        x: x.toFixed(1),
        y: H - 16,
        'text-anchor': frac === 0 ? 'start' : frac === 1 ? 'end' : 'middle',
        fill: 'var(--text-muted)',
        'font-size': '10.5',
      });
      xl.textContent = formatTokensCompact(xv);
      svg.appendChild(xl);
    }
    const xCap = svgEl('text', {
      x: (padL + plotW / 2).toFixed(1),
      y: H - 3,
      'text-anchor': 'middle',
      fill: 'var(--text-muted)',
      'font-size': '10',
    });
    xCap.textContent = '上下文 (Tokens)';
    svg.appendChild(xCap);

    // Draw 95% CI bands (skip wild small-sample bands when n < 20), scatter dots (pinning outliers), and LOESS curves
    for (const m of visibleModels) {
      if (m.curve.length >= 2 && m.count >= 20) {
        const upper = m.curve.map((c) => `${xScale(c.x).toFixed(1)},${yScale(c.ciHigh ?? c.y).toFixed(1)}`);
        const lower = [...m.curve].reverse().map((c) => `${xScale(c.x).toFixed(1)},${yScale(Math.max(0, c.ciLow ?? c.y)).toFixed(1)}`);
        svg.appendChild(
          svgEl('polygon', {
            points: [...upper, ...lower].join(' '),
            fill: m.color,
            'fill-opacity': '0.10',
          })
        );
      }

      // Scatter points (cap at 180 for silky 60fps DOM)
      const stride = Math.max(1, Math.ceil(m.points.length / 180));
      for (let i = 0; i < m.points.length; i += stride) {
        const p = m.points[i];
        const isOutlier = Number(p.y ?? 0) > maxY;
        svg.appendChild(
          svgEl('circle', isOutlier
            ? {
                cx: xScale(p.x).toFixed(1),
                cy: (padT + 2).toFixed(1),
                r: '2.6',
                fill: 'var(--card-bg)',
                stroke: m.color,
                'stroke-width': '1.3',
                'stroke-opacity': '0.85',
              }
            : {
                cx: xScale(p.x).toFixed(1),
                cy: yScale(p.y).toFixed(1),
                r: '2.2',
                fill: m.color,
                'fill-opacity': '0.42',
              })
        );
      }

      if (m.curve.length >= 2) {
        const pts = m.curve.map((c) => `${xScale(c.x).toFixed(1)},${yScale(c.y).toFixed(1)}`).join(' ');
        svg.appendChild(
          svgEl('polyline', {
            points: pts,
            fill: 'none',
            stroke: m.color,
            'stroke-width': '2',
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
          })
        );
      }
    }

    // Precompute sorted curve bounds once at render time (eliminates 280-point double scan per mousemove)
    const preparedCurves = visibleModels
      .filter((m) => Array.isArray(m.curve) && m.curve.length > 0)
      .map((m) => {
        const sorted = [...m.curve].sort((a, b) => Number(a.x || 0) - Number(b.x || 0));
        return {
          model: m,
          sorted,
          mMin: Number(sorted[0].x || 0),
          mMax: Number(sorted[sorted.length - 1].x || 0),
        };
      });

    const findNearestCurvePt = (sorted, targetX) => {
      let lo = 0;
      let hi = sorted.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (Number(sorted[mid].x || 0) < targetX) lo = mid + 1;
        else hi = mid;
      }
      if (lo > 0 && Math.abs(Number(sorted[lo - 1].x || 0) - targetX) < Math.abs(Number(sorted[lo].x || 0) - targetX)) {
        return sorted[lo - 1];
      }
      return sorted[lo];
    };

    // Hover crosshair + interactive readout overlay (cached svgRect + quantized bucket key)
    const crosshair = svgEl('line', {
      x1: padL,
      y1: padT,
      x2: padL,
      y2: padT + plotH,
      class: 'chart-crosshair-line',
    });
    svg.appendChild(crosshair);

    const overlay = svgEl('rect', {
      x: padL,
      y: padT,
      width: plotW,
      height: plotH,
      fill: 'transparent',
      style: 'cursor:crosshair',
    });

    let loessRect = null;
    let loessRectAt = 0;
    let lastQuantSlot = -1;

    bindUnifiedHover(overlay, {
      onEnter: () => {
        loessRect = svg.getBoundingClientRect();
        loessRectAt = performance.now();
      },
      onMove: (ev) => {
        const now = performance.now();
        if (!loessRect || !loessRect.width || now - loessRectAt > 400) {
          loessRect = svg.getBoundingClientRect();
          loessRectAt = now;
        }
        if (!loessRect.width) return;
        const relX = ((ev.clientX - loessRect.left) / loessRect.width) * W;
        const clampedX = Math.max(padL, Math.min(W - padR, relX));
        crosshair.setAttribute('x1', clampedX.toFixed(1));
        crosshair.setAttribute('x2', clampedX.toFixed(1));
        crosshair.classList.add('visible');

        const quantSlot = Math.round(((clampedX - padL) / Math.max(1, plotW)) * 84);
        if (quantSlot === lastQuantSlot && tipVisible && activeHoverAnchorEl === svg) {
          moveGlobalTooltip(ev, false);
          return;
        }
        lastQuantSlot = quantSlot;

        const dataX = minX + ((clampedX - padL) / plotW) * (maxX - minX);
        const rows = [];
        const xTol = (maxX - minX) * 0.05;
        for (const entry of preparedCurves) {
          if (dataX < entry.mMin - xTol || dataX > entry.mMax + xTol) continue;
          const nearest = findNearestCurvePt(entry.sorted, dataX);
          const ciStr = (nearest.ciLow != null && nearest.ciHigh != null)
            ? (isCacheMetric
                ? ` [${Math.max(0, nearest.ciLow).toFixed(1)}%~${Math.min(100, nearest.ciHigh).toFixed(1)}%]`
                : ` [${formatY(Math.max(0, nearest.ciLow))}~${formatY(nearest.ciHigh)}]`)
            : '';
          rows.push({
            color: entry.model.color,
            label: entry.model.label,
            value: `${formatYFull(nearest.y)}${ciStr}`,
          });
        }
        if (!rows.length) {
          hideGlobalTooltip();
          return;
        }
        showGlobalTooltip(`上下文 ≈ ${formatTokensCompact(dataX)}`, '95% CI', rows, ev, `loess:${metricKey}:${quantSlot}`, { anchorEl: svg });
      },
      onLeave: () => {
        loessRect = null;
        lastQuantSlot = -1;
        crosshair.classList.remove('visible');
        hideGlobalTooltip();
      },
    });

    svg.appendChild(overlay);
    wrap.appendChild(svg);
    el.appendChild(wrap);
  }

  // =========================================================
  // INTERACTIVE POLAR DONUT CHART (Bidirectional Arc <-> Row Hover)
  // =========================================================
  function renderDonut(el, opts = {}) {
    clearEl(el);
    if (!el) return;
    const size = opts.size || 96;
    const stroke = opts.stroke || 11;
    const radius = (size - stroke) / 2;
    const circumference = 2 * Math.PI * radius;
    const segments = Array.isArray(opts.segments) ? opts.segments : [];
    const total = segments.reduce((acc, s) => acc + Math.max(0, Number(s.value || s.tokens || 0)), 0);

    const wrap = document.createElement('div');
    wrap.className = 'donut-wrap';
    wrap.style.width = `${size}px`;
    wrap.style.height = `${size}px`;

    const svg = svgEl('svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size, class: 'donut-svg' });
    svg.appendChild(svgEl('circle', {
      cx: size / 2, cy: size / 2, r: radius, fill: 'none', stroke: 'var(--chart-track)', 'stroke-width': stroke,
    }));

    const arcEntries = [];
    if (total > 0) {
      let offset = 0;
      const nonZeroCount = segments.filter((s) => Number(s.value || s.tokens || 0) > 0).length;
      const gap = nonZeroCount > 1 ? 1.5 : 0;
      segments.forEach((seg, segIdx) => {
        const val = Math.max(0, Number(seg.value || seg.tokens || 0));
        if (val <= 0) return;
        const fracSpan = val / total;
        const arc = fracSpan * circumference;
        const drawLen = Math.max(1.5, arc - gap);
        const startFrac = offset / circumference;
        const endFrac = (offset + arc) / circumference;
        const circle = svgEl('circle', {
          cx: size / 2, cy: size / 2, r: radius, fill: 'none', stroke: seg.color || '#3b82f6',
          'stroke-width': stroke, 'stroke-linecap': 'butt',
          'stroke-dasharray': `${drawLen.toFixed(2)} ${(circumference - drawLen).toFixed(2)}`,
          'stroke-dashoffset': (-offset).toFixed(2),
          transform: `rotate(-90 ${size / 2} ${size / 2})`,
          class: 'donut-arc',
        });
        svg.appendChild(circle);
        arcEntries.push({ segIdx, seg, circle, startFrac, endFrac });
        offset += arc;
      });
    }
    wrap.appendChild(svg);

    const center = document.createElement('div');
    center.className = 'donut-center';
    const main = document.createElement('div');
    main.className = 'donut-center-main tabular';
    main.textContent = opts.centerMain || '0';
    center.appendChild(main);
    if (opts.centerSub) {
      const sub = document.createElement('div');
      sub.className = 'donut-center-sub';
      sub.textContent = opts.centerSub;
      center.appendChild(sub);
    }
    wrap.appendChild(center);

    const setActiveArc = (activeSegIdx) => {
      const hasActive = activeSegIdx >= 0;
      svg.classList.toggle('has-hover', hasActive);
      for (const entry of arcEntries) {
        const isHit = entry.segIdx === activeSegIdx;
        entry.circle.classList.toggle('is-hovered', isHit);
        entry.circle.setAttribute('stroke-width', String(isHit ? stroke + 1.8 : stroke));
      }
    };
    el.__setDonutHoverIdx = setActiveArc;

    if (arcEntries.length > 0) {
      let dRect = null;
      let dRectAt = 0;
      let hoveredEntry = null;

      const resolveArcAtPointer = (ev) => {
        const now = performance.now();
        if (!dRect || !dRect.width || now - dRectAt > 400) {
          dRect = svg.getBoundingClientRect();
          dRectAt = now;
        }
        if (!dRect.width) return null;
        const sx = ((ev.clientX - dRect.left) / dRect.width) * size - size / 2;
        const sy = ((ev.clientY - dRect.top) / dRect.height) * size - size / 2;
        const dist = Math.hypot(sx, sy);
        if (dist < Math.max(6, radius - stroke * 1.45) || dist > radius + stroke * 1.35) return null;
        const angle = (Math.atan2(sy, sx) + Math.PI / 2 + Math.PI * 2) % (Math.PI * 2);
        const frac = angle / (Math.PI * 2);
        return arcEntries.find((e) => frac >= e.startFrac && frac <= e.endFrac + 1e-6) || arcEntries[arcEntries.length - 1];
      };

      const clearDonutHover = () => {
        if (!hoveredEntry) return;
        hoveredEntry = null;
        svg.style.cursor = '';
        setActiveArc(-1);
        opts.onHoverSegment?.(-1, null);
        hideGlobalTooltip();
      };

      bindUnifiedHover(svg, {
        onEnter: () => {
          dRect = svg.getBoundingClientRect();
          dRectAt = performance.now();
        },
        onMove: (ev) => {
          const hit = resolveArcAtPointer(ev);
          if (!hit) {
            if (hoveredEntry) clearDonutHover();
            return;
          }
          if (hit === hoveredEntry && tipVisible && activeHoverAnchorEl === svg) {
            moveGlobalTooltip(ev, false);
            return;
          }
          hoveredEntry = hit;
          const { seg, segIdx } = hit;
          svg.style.cursor = (seg.model || opts.onSegmentClick) ? 'pointer' : 'default';
          setActiveArc(segIdx);
          opts.onHoverSegment?.(segIdx, seg);
          const rows = [
            { color: seg.color || '#3b82f6', label: opts.valueLabel || '数值明细', value: seg.subText || formatTokensCompact(seg.value), sensitive: Boolean(seg.sensitive) },
            { color: '#64748b', label: '区间占比', value: `${Number(seg.pct || 0).toFixed(1)}%` },
          ];
          showGlobalTooltip(
            seg.label,
            (seg.model || opts.onSegmentClick) ? '点击筛选明细' : (opts.centerSub || ''),
            rows,
            ev,
            `donut:${opts.centerSub || ''}:${segIdx}:${seg.value}`,
            { anchorEl: svg }
          );
        },
        onLeave: () => {
          dRect = null;
          clearDonutHover();
        },
      });

      svg.addEventListener('click', (ev) => {
        const hit = resolveArcAtPointer(ev);
        if (!hit) return;
        if (typeof opts.onSegmentClick === 'function') {
          opts.onSegmentClick(hit.seg, hit.segIdx);
        }
      });
    }

    el.appendChild(wrap);
  }

  function renderContextBar(el, composition, usedTokens, limitTokens) {
    updateContextBarInPlace(el, {
      usedTokens,
      limitTokens,
      breakdown: composition,
    });
  }

  // =========================================================
  // 6. M4 8-WEEK ACTIVITY HEATMAP & M5-7 RANK LIST (PLAN B)
  // =========================================================
  function renderHeatmap8w(el, heatmap8w = [], activeDay = null, onSelectDay = null) {
    clearEl(el);
    if (!el) return;

    const cells = Array.isArray(heatmap8w) ? heatmap8w : [];
    if (!cells.length) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.textContent = '暂无 8 周活跃记录';
      el.appendChild(empty);
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = 'heatmap-wrap';

    const monthsRow = document.createElement('div');
    monthsRow.className = 'heatmap-months';
    const spacer = document.createElement('span');
    spacer.className = 'heatmap-axis-spacer';
    monthsRow.appendChild(spacer);

    for (let w = 0; w < 8; w++) {
      const weekCells = cells.filter((c) => c.weekIdx === w);
      const monthCell = weekCells.find((c) => c.monthLabel);
      const lbl = document.createElement('span');
      lbl.className = 'heatmap-month-lbl';
      lbl.textContent = monthCell ? monthCell.monthLabel : '';
      monthsRow.appendChild(lbl);
    }
    wrap.appendChild(monthsRow);

    const gridWrap = document.createElement('div');
    gridWrap.className = 'heatmap-body';

    const yCol = document.createElement('div');
    yCol.className = 'heatmap-weekdays';
    for (const dl of ['一', '', '三', '', '五', '', '']) {
      const s = document.createElement('span');
      s.textContent = dl;
      yCol.appendChild(s);
    }
    gridWrap.appendChild(yCol);

    const grid = document.createElement('div');
    grid.className = 'heatmap-grid';
    const levelColors = [
      'var(--hm-0, #1b2130)',
      'var(--hm-1, #1d3a68)',
      'var(--hm-2, #1e509d)',
      'var(--hm-3, #2563eb)',
      'var(--hm-4, #3b82f6)',
    ];

    const hmScale = computeHeatmapScale(cells.filter((c) => !c.isFuture).map((c) => c.totalTokens));
    const countsByLevel = [0, 0, 0, 0, 0];
    const cellByDate = new Map();
    const hmCellEls = [];
    const frag = document.createDocumentFragment();
    for (const c of cells) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'heatmap-cell';
      if (c.isFuture) btn.classList.add('future');
      if (activeDay && c.date === activeDay) btn.classList.add('active');
      const lvl = c.isFuture ? 0 : classifyHeatmapLevel(c.totalTokens, hmScale);
      btn.style.background = c.isFuture ? 'var(--hm-future, rgba(255,255,255,0.025))' : (levelColors[lvl] || levelColors[0]);
      if (!c.isFuture && c.date) {
        countsByLevel[lvl] = (countsByLevel[lvl] || 0) + 1;
        btn.dataset.date = c.date;
        btn.dataset.level = String(lvl);
        cellByDate.set(c.date, c);
      }
      hmCellEls.push(btn);
      frag.appendChild(btn);
    }
    grid.appendChild(frag);

    // Gapless O(1) coordinate + delegated hover (eliminates 3px gap dead zones, .future stale tooltips & per-pixel reflows)
    const numCols = Math.max(1, Math.ceil(hmCellEls.length / 7));
    let hmGridRect = null;
    let hmRectAt = 0;
    let hoveredHmBtn = null;
    let hoveredHmDate = '';

    const clearHmHover = () => {
      if (hoveredHmBtn) hoveredHmBtn.classList.remove('is-hovered');
      hoveredHmBtn = null;
      hoveredHmDate = '';
      hideGlobalTooltip();
    };

    const resolveHmCell = (ev) => {
      const direct = ev.target?.closest?.('.heatmap-cell');
      if (direct) return direct;
      if (!hmCellEls.length) return null;
      const now = performance.now();
      if (!hmGridRect || !hmGridRect.width || now - hmRectAt > 350) {
        hmGridRect = grid.getBoundingClientRect();
        hmRectAt = now;
      }
      if (!hmGridRect.width || !hmGridRect.height) return null;
      const rx = ev.clientX - hmGridRect.left;
      const ry = ev.clientY - hmGridRect.top;
      if (rx < -2 || ry < -2 || rx > hmGridRect.width + 2 || ry > hmGridRect.height + 2) return null;
      const cIdx = Math.min(numCols - 1, Math.max(0, Math.floor((rx / hmGridRect.width) * numCols)));
      const rIdx = Math.min(6, Math.max(0, Math.floor((ry / hmGridRect.height) * 7)));
      return hmCellEls[cIdx * 7 + rIdx] || null;
    };

    const handleHmHover = (ev) => {
      const btn = resolveHmCell(ev);
      if (!btn || btn.classList.contains('future') || !btn.dataset.date) {
        if (hoveredHmDate) clearHmHover();
        return;
      }
      const dateStr = btn.dataset.date;
      if (dateStr === hoveredHmDate && tipVisible && activeHoverAnchorEl === grid) {
        moveGlobalTooltip(ev, false);
        return;
      }
      const c = cellByDate.get(dateStr);
      if (!c) return;
      if (hoveredHmBtn) hoveredHmBtn.classList.remove('is-hovered');
      hoveredHmBtn = btn;
      hoveredHmDate = dateStr;
      btn.classList.add('is-hovered');
      const cPrompt = hasPromptData(c);
      const cHitStr = cPrompt ? `${toPctFromBucket(c).toFixed(1)}%` : '—';
      const cSaved = Number(c.cacheSavedUsd || 0);
      const rows = [
        { color: '#3b82f6', label: 'Token', value: formatTokensCompact(c.totalTokens), sensitive: true },
        { color: '#10b981', label: '费用', value: formatUsd(c.costUsd), sensitive: true },
        { color: '#14b8a6', label: '缓存命中', value: cHitStr },
        {
          color: '#2dd4bf',
          label: '缓存读取',
          value: cPrompt
            ? `${formatTokensCompact(c.cacheReadTokens || 0)}${cSaved > 0 ? ` (省 ${formatUsd(cSaved)})` : ''}`
            : '—',
          sensitive: true,
        },
        { color: '#f59e0b', label: '会话', value: `${Number(c.sessions || 0)} 个` },
      ];
      showGlobalTooltip(c.date, '点击按日筛选', rows, ev, `hm8w:${c.date}:${c.totalTokens}:${cHitStr}`, { anchorEl: grid });
    };

    bindUnifiedHover(grid, {
      onEnter: () => {
        hmGridRect = grid.getBoundingClientRect();
        hmRectAt = performance.now();
      },
      onMove: handleHmHover,
      onLeave: () => {
        hmGridRect = null;
        clearHmHover();
      },
    });
    if (typeof onSelectDay === 'function') {
      grid.addEventListener('click', (ev) => {
        const btn = resolveHmCell(ev);
        if (btn?.dataset?.date) onSelectDay(btn.dataset.date);
      });
    }
    gridWrap.appendChild(grid);
    wrap.appendChild(gridWrap);

    const foot = document.createElement('div');
    foot.className = 'heatmap-foot';
    const tipSpan = document.createElement('span');
    tipSpan.className = 'heatmap-hint';
    tipSpan.textContent = activeDay
      ? `已筛选: ${activeDay} (再点取消)`
      : (hmScale.mode === 'quantile' ? '近 8 周 · 分位数' : '近 8 周');
    foot.appendChild(tipSpan);

    const scaleEl = document.createElement('div');
    scaleEl.className = 'heatmap-scale';
    const legendMeta = buildHeatmapLegendMeta(hmScale, countsByLevel, { isCost: false });
    attachHeatmapScaleLegend(scaleEl, levelColors, legendMeta, grid);
    foot.appendChild(scaleEl);
    wrap.appendChild(foot);
    el.appendChild(wrap);
  }

  function renderRankList(el, items = [], opts = {}) {
    clearEl(el);
    if (!el) return;

    const query = (opts.searchQuery || '').trim().toLowerCase();
    const sortBy = opts.sortBy === 'recent' ? 'recent' : 'count';

    let list = Array.isArray(items) ? [...items] : [];
    if (query) {
      list = list.filter((it) => String(it.name || '').toLowerCase().includes(query));
    }
    if (sortBy === 'recent') {
      list.sort((a, b) => (b.lastUsedMs || 0) - (a.lastUsedMs || 0) || b.count - a.count);
    } else {
      list.sort((a, b) => b.count - a.count || (b.lastUsedMs || 0) - (a.lastUsedMs || 0));
    }

    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'rank-empty';
      empty.textContent = opts.emptyText || '暂无记录';
      el.appendChild(empty);
      return;
    }

    const maxCount = Math.max(1, ...list.map((it) => Number(it.count || 0)));
    const totalCount = Math.max(1, list.reduce((acc, it) => acc + Number(it.count || 0), 0));
    const defaultCap = Number.isFinite(opts.limit) ? opts.limit : 8;
    const isExpanded = Boolean(el.dataset.rankExpanded === '1') || Boolean(query);
    const shown = isExpanded ? list : list.slice(0, defaultCap);

    shown.forEach((item) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'rank-item';
      if (opts.activeKey && opts.activeKey === item.name) {
        row.classList.add('active');
      }

      const top = document.createElement('div');
      top.className = 'rank-item-top';

      const left = document.createElement('div');
      left.className = 'rank-item-left';
      const name = document.createElement('span');
      name.className = 'rank-name';
      name.textContent = item.name;
      left.append(name);

      const right = document.createElement('div');
      right.className = 'rank-item-right tabular';
      const cnt = document.createElement('span');
      cnt.className = 'rank-count';
      cnt.textContent = `×${item.count}`;
      const rel = document.createElement('span');
      rel.className = 'rank-rel';
      rel.textContent = item.lastUsedRel || '—';
      right.append(cnt, rel);

      top.append(left, right);
      row.appendChild(top);

      const barTrack = document.createElement('div');
      barTrack.className = 'rank-bar-track';
      const barFill = document.createElement('div');
      barFill.className = 'rank-bar-fill';
      barFill.style.width = `${Math.max(4, Math.min(100, (Number(item.count || 0) / maxCount) * 100)).toFixed(1)}%`;
      barTrack.appendChild(barFill);
      row.appendChild(barTrack);

      const sharePct = (Number(item.count || 0) / totalCount) * 100;
      setElementTooltip(row, {
        key: `rank:${item.name}:${item.count}:${opts.activeKey === item.name ? 1 : 0}`,
        title: item.name,
        badge: opts.activeKey === item.name ? '点击取消筛选' : (typeof opts.onSelect === 'function' ? '点击筛选' : ''),
        rows: [
          { color: 'var(--fill, #25272d)', label: '触发次数', value: `${Number(item.count || 0)} 次 (${sharePct.toFixed(1)}%)` },
          ...(item.lastUsedRel ? [{ color: '#64748b', label: '最近触发', value: item.lastUsedRel }] : []),
        ],
      });

      row.addEventListener('click', () => {
        if (typeof opts.onSelect === 'function') opts.onSelect(item.name);
      });
      el.appendChild(row);
    });

    if (!query && list.length > defaultCap) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'sessions-expand-btn';
      moreBtn.textContent = isExpanded ? '收起列表' : `展开全部 ${list.length} 项`;
      moreBtn.addEventListener('click', () => {
        el.dataset.rankExpanded = isExpanded ? '0' : '1';
        renderRankList(el, items, opts);
      });
      el.appendChild(moreBtn);
    }
  }

  function renderSessionTimeline(el, timeline = []) {
    clearEl(el);
    if (!el) return;

    const steps = Array.isArray(timeline) ? timeline : [];
    if (!steps.length) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.textContent = '暂无请求时间线数据';
      el.appendChild(empty);
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = 'timeline-wrap';
    const W = resolveChartWidth(el, 520);
    const H = 148;
    const padL = 46;
    const padR = 10;
    const padT = 16;
    const padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxVal = Math.max(
      1,
      ...steps.map((s) => Math.max(
        Number(s.totalTokens || 0),
        Number(s.cacheReadTokens || 0) + Number(s.inputTokens || 0) + Number(s.outputTokens || 0)
      ))
    );

    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'timeline-svg' });
    svg.style.height = `${H}px`;

    for (const frac of [0, 0.5, 1]) {
      const y = padT + plotH * (1 - frac);
      svg.appendChild(svgEl('line', {
        x1: padL, y1: y.toFixed(1), x2: W - padR, y2: y.toFixed(1),
        stroke: 'var(--chart-grid)', 'stroke-dasharray': frac === 0 ? undefined : '2 3',
      }));
      const lbl = svgEl('text', { x: padL - 6, y: (y + 3.5).toFixed(1), 'text-anchor': 'end', fill: 'var(--text-muted)', 'font-size': '10.5' });
      lbl.textContent = frac === 0 ? '0' : formatTokensCompact(maxVal * frac);
      svg.appendChild(lbl);
    }

    const stepW = plotW / steps.length;
    const barW = Math.min(16, Math.max(2.5, stepW * 0.72));
    const maxStepLabels = Math.max(3, Math.floor(plotW / 54));
    const labelStep = steps.length > maxStepLabels ? Math.max(1, Math.ceil(steps.length / maxStepLabels)) : 1;

    const tlHoverBand = svgEl('rect', {
      x: padL.toFixed(1),
      y: (padT - 2).toFixed(1),
      width: Math.max(2, stepW).toFixed(1),
      height: (plotH + 4).toFixed(1),
      rx: '2',
      class: 'chart-hover-band',
    });
    svg.appendChild(tlHoverBand);

    steps.forEach((s, i) => {
      const x = padL + i * stepW + (stepW - barW) / 2;
      const g = svgEl('g');
      let yCursor = padT + plotH;
      const parts = [
        [Number(s.cacheReadTokens || 0), '#14b8a6'],
        [Number(s.inputTokens || 0), '#3b82f6'],
        [Number(s.outputTokens || 0), '#a855f7'],
      ];
      for (const [val, color] of parts) {
        if (val <= 0) continue;
        const rawH = Math.max(1, (val / maxVal) * plotH);
        const topY = Math.max(padT, yCursor - rawH);
        const drawH = Math.max(0, yCursor - topY);
        yCursor = topY;
        if (drawH <= 0.1) continue;
        g.appendChild(svgEl('rect', { x: x.toFixed(1), y: topY.toFixed(1), width: barW.toFixed(1), height: drawH.toFixed(1), fill: color }));
      }
      if (s.compacted) {
        const cx = x + barW / 2;
        g.appendChild(svgEl('line', { x1: cx.toFixed(1), y1: padT - 4, x2: cx.toFixed(1), y2: padT + plotH, stroke: 'var(--rose)', 'stroke-width': '1.2', 'stroke-dasharray': '2 2' }));
      }

      // Compact X-axis step indices (#1, mid, #N)
      const showIdx = i === 0 || i === steps.length - 1 || (i % labelStep === 0 && (steps.length - 1 - i) >= Math.max(2, Math.floor(labelStep / 2)));
      if (showIdx) {
        const xl = svgEl('text', {
          x: (x + barW / 2).toFixed(1),
          y: H - 5,
          'text-anchor': 'middle',
          fill: 'var(--text-dim)',
          'font-size': '10',
        });
        xl.textContent = `#${s.idx ?? (i + 1)}`;
        g.appendChild(xl);
      }

      svg.appendChild(g);
    });

    svg.style.cursor = 'crosshair';
    let tlRect = null;
    let tlRectAt = 0;
    let hoveredStepIdx = -1;

    bindUnifiedHover(svg, {
      onEnter: () => {
        tlRect = svg.getBoundingClientRect();
        tlRectAt = performance.now();
      },
      onMove: (ev) => {
        const now = performance.now();
        if (!tlRect || !tlRect.width || now - tlRectAt > 400) {
          tlRect = svg.getBoundingClientRect();
          tlRectAt = now;
        }
        if (!tlRect.width) return;
        const svgX = ((ev.clientX - tlRect.left) / tlRect.width) * W;
        if (svgX < padL - 2 || svgX > W - padR + 2) {
          if (hoveredStepIdx >= 0) {
            hoveredStepIdx = -1;
            tlHoverBand.classList.remove('is-visible');
            hideGlobalTooltip();
          }
          return;
        }
        const idx = Math.min(steps.length - 1, Math.max(0, Math.floor((svgX - padL) / stepW)));
        if (idx === hoveredStepIdx && tipVisible && activeHoverAnchorEl === svg) {
          moveGlobalTooltip(ev, false);
          return;
        }
        hoveredStepIdx = idx;
        tlHoverBand.setAttribute('x', (padL + idx * stepW).toFixed(1));
        tlHoverBand.classList.add('is-visible');
        const s = steps[idx];
        const cachePct = toPctFromBucket(s);
        showGlobalTooltip(
          `第 ${s.idx ?? (idx + 1)} 步 (${s.time || ''})`,
          s.modelDisplay || '',
          [
            { color: '#3b82f6', label: '上下文', value: formatTokensCompact(s.contextTokens), sensitive: true },
            { color: '#14b8a6', label: '缓存命中', value: `${Math.max(0, Math.min(100, cachePct)).toFixed(1)}%` },
            { color: '#a855f7', label: '输出', value: formatTokensCompact(s.outputTokens), sensitive: true },
          ],
          ev,
          `tl:${idx}:${s.contextTokens || 0}`,
          { anchorEl: svg }
        );
      },
      onLeave: () => {
        tlRect = null;
        hoveredStepIdx = -1;
        tlHoverBand.classList.remove('is-visible');
        hideGlobalTooltip();
      },
    });

    wrap.appendChild(svg);

    // Compact 3-color + compaction legend
    const leg = document.createElement('div');
    leg.className = 'timeline-legend';
    const items = [
      { label: '缓存命中', color: '#14b8a6' },
      { label: '新输入', color: '#3b82f6' },
      { label: '输出', color: '#a855f7' },
      { label: '触发压缩', isLine: true },
    ];
    for (const it of items) {
      const sp = document.createElement('span');
      sp.className = 'timeline-legend-item';
      const icon = document.createElement('i');
      if (it.isLine) icon.className = 'is-line';
      else icon.style.background = it.color;
      sp.append(icon, document.createTextNode(it.label));
      leg.appendChild(sp);
    }
    wrap.appendChild(leg);
    el.appendChild(wrap);
  }

  window.AgyCharts = {
    formatTokensCompact,
    formatDurationCompact,
    formatUsd,
    formatUsdCompact,
    formatMonthDayZh,
    showGlobalTooltip,
    moveGlobalTooltip,
    hideGlobalTooltip,
    reconcileGlobalTooltipAnchor,
    setElementTooltip,
    bindInstantTooltips,
    renderSparkline,
    updateContextBarInPlace,
    renderAdaptiveTrend,
    renderMonthlyStackedBars,
    renderLoessChart,
    renderDonut,
    renderContextBar,
    renderSessionTimeline,
    renderHeatmap8w,
    renderRankList,
    // Legacy alias
    renderDaily7d: (el, buckets, activeDay, onSelectDay, options) =>
      renderAdaptiveTrend(el, { mode: options?.granularity === 'hour' ? 'hourly' : 'daily', buckets }, { metric: options?.metric, activeDay, onSelectDay }),
  };
})();
