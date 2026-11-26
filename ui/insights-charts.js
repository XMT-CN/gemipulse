(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  const DEFAULT_COLORS = [
    '#3b82f6',
    '#10b981',
    '#8b5cf6',
    '#f59e0b',
    '#ec4899',
    '#14b8a6',
    '#64748b',
  ];

  const CONTEXT_SLOTS = [
    { key: 'system', label: '系统提示词', color: '#6366f1' },
    { key: 'injected', label: '注入上下文', color: '#a855f7' },
    { key: 'tools', label: '工具与结果', color: '#f59e0b' },
    { key: 'model', label: '模型回复', color: '#3b82f6' },
    { key: 'user', label: '用户输入', color: '#10b981' },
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

  // =========================================================
  // SINGLE FIXED GLOBAL TOOLTIP (CLAMPED [10px, innerWidth-10px])
  // =========================================================
  let globalTipEl = null;

  function ensureGlobalTooltip() {
    if (globalTipEl && document.body.contains(globalTipEl)) return globalTipEl;
    globalTipEl = document.getElementById('globalTooltip');
    if (!globalTipEl) {
      globalTipEl = document.createElement('div');
      globalTipEl.id = 'globalTooltip';
      globalTipEl.className = 'global-tooltip hidden';
      globalTipEl.setAttribute('role', 'tooltip');
      globalTipEl.setAttribute('aria-hidden', 'true');
      document.body.appendChild(globalTipEl);
    }
    return globalTipEl;
  }

  function buildTipRow(color, label, value, sensitive = false) {
    const row = document.createElement('div');
    row.className = 'gtip-row';
    const left = document.createElement('span');
    left.className = 'gtip-key';
    if (color) {
      const dot = document.createElement('i');
      dot.className = 'gtip-dot';
      dot.style.background = color;
      left.appendChild(dot);
    }
    left.appendChild(document.createTextNode(label));
    const right = document.createElement('span');
    right.className = `gtip-val tabular${sensitive ? ' gp-sensitive' : ''}`;
    right.textContent = value;
    row.append(left, right);
    return row;
  }

  function positionGlobalTooltip(clientX, clientY) {
    const tip = ensureGlobalTooltip();
    const pad = 10;
    const vw = window.innerWidth || 360;
    const vh = window.innerHeight || 600;
    const rect = tip.getBoundingClientRect();
    const tw = Math.min(rect.width || 180, Math.max(120, vw - pad * 2));
    const th = rect.height || 64;

    let left = clientX - tw / 2;
    const maxLeft = Math.max(pad, vw - tw - pad);
    left = Math.max(pad, Math.min(maxLeft, left));

    let top = clientY - th - 14;
    if (top < pad) {
      top = Math.min(vh - th - pad, clientY + 14);
    }
    top = Math.max(pad, Math.min(Math.max(pad, vh - th - pad), top));

    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  }

  function showGlobalTooltip(title, badgeText, rows, evOrCoords) {
    const tip = ensureGlobalTooltip();
    clearEl(tip);

    const head = document.createElement('div');
    head.className = 'gtip-head';
    const tEl = document.createElement('span');
    tEl.className = 'gtip-title';
    tEl.textContent = title || '';
    head.appendChild(tEl);
    if (badgeText) {
      const bEl = document.createElement('span');
      bEl.className = 'gtip-badge tabular';
      bEl.textContent = badgeText;
      head.appendChild(bEl);
    }
    tip.appendChild(head);

    if (Array.isArray(rows) && rows.length) {
      const body = document.createElement('div');
      body.className = 'gtip-body';
      for (const r of rows) {
        body.appendChild(buildTipRow(r.color, r.label, r.value, Boolean(r.sensitive)));
      }
      tip.appendChild(body);
    }

    tip.classList.remove('hidden');
    tip.setAttribute('aria-hidden', 'false');

    const cx = Number(evOrCoords?.clientX ?? evOrCoords?.x ?? (window.innerWidth / 2));
    const cy = Number(evOrCoords?.clientY ?? evOrCoords?.y ?? 100);
    positionGlobalTooltip(cx, cy);
  }

  function hideGlobalTooltip() {
    if (!globalTipEl) return;
    globalTipEl.classList.add('hidden');
    globalTipEl.setAttribute('aria-hidden', 'true');
  }

  // =========================================================
  // 1. INLINE 100x26 SVG AREA SPARKLINE WITH PING DOT
  // =========================================================
  function renderSparkline(el, values = [], opts = {}) {
    clearEl(el);
    if (!el) return;

    const W = 100;
    const H = 26;
    const color = opts.color || '#6366f1';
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

    // Subtle ping halo + solid dot on latest point
    if (opts.ping !== false) {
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
    svg.appendChild(
      svgEl('circle', {
        cx: last[0].toFixed(1),
        cy: last[1].toFixed(1),
        r: 2.2,
        fill: color,
      })
    );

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
      el.append(track, legend);
    }

    const vals = CONTEXT_SLOTS.map((slot, idx) => ({
      ...slot,
      defaultOrder: idx,
      val: Math.max(0, Number(breakdown[slot.key] || 0)),
    }));
    const sum = vals.reduce((acc, s) => acc + s.val, 0);
    const hasBreakdown = sum > 0;

    // Update fixed 5 DOM nodes in-place (preserving CSS transitions!)
    for (const s of vals) {
      const seg = track.querySelector(`.ctx-fixed-seg[data-slot="${s.key}"]`);
      if (!seg) continue;
      let widthPct = 0;
      if (hasBreakdown) {
        widthPct = Math.min(100, (s.val / limit) * 100);
      } else if (used > 0 && s.key === 'model') {
        widthPct = Math.min(100, (used / limit) * 100);
      }
      seg.style.setProperty('--seg-w', `${widthPct.toFixed(2)}%`);
      seg.title = `${s.label}: ${formatTokensCompact(hasBreakdown ? s.val : (s.key === 'model' ? used : 0))}`;
    }

    // Update 2-column legend sorted descending via CSS order (never recreating nodes!)
    const sorted = [...vals].sort((a, b) => b.val - a.val || a.defaultOrder - b.defaultOrder);
    sorted.forEach((s, rankIdx) => {
      const item = legend.querySelector(`.ctx-legend-item[data-slot="${s.key}"]`);
      if (!item) return;
      item.style.order = String(rankIdx);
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
    const metric = opts.metric === 'cost' ? 'cost' : 'tokens';
    const isCost = metric === 'cost';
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
    const getVal = (b) => (isCost ? Number(b.costUsd || 0) : Number(b.totalTokens || 0));
    const maxVal = Math.max(0, ...buckets.map(getVal));

    if (maxVal <= 0) {
      const empty = document.createElement('div');
      empty.className = 'chart-empty-state';
      empty.textContent = '当前时段暂无消耗记录';
      el.appendChild(empty);
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = 'adaptive-chart-wrap';

    const W = 420;
    const H = 136;
    const padL = isCost ? 40 : 38;
    const padR = 10;
    const padT = 24;
    const padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const svg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      class: 'adaptive-svg',
    });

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
        x: padL - 5,
        y: (y + 3).toFixed(1),
        'text-anchor': 'end',
        fill: 'var(--text-dim)',
        'font-size': '8.5',
      });
      yLbl.textContent = frac === 0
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
    const dense = buckets.length > 14;
    const labelStep = dense ? Math.max(1, Math.ceil(buckets.length / 6)) : 1;

    buckets.forEach((b, idx) => {
      const cx = padL + colW * idx + colW / 2;
      const val = getVal(b);
      const hasData = b.hasData !== undefined ? Boolean(b.hasData) : (val > 0 || Number(b.turns || 0) > 0);
      const isSelected = !isHourly && Boolean(activeDay && b.date === activeDay);

      const g = svgEl('g', {
        class: `bar-col${isSelected ? ' is-selected' : ''}`,
        style: isHourly ? 'cursor:crosshair' : 'cursor:pointer',
      });

      const barW = Math.max(2.2, Math.min(20, colW * (dense ? 0.72 : 0.56)));

      if (val > 0) {
        const h = Math.max(3, (val / maxVal) * plotH);
        const y = padT + plotH - h;
        const fill = isSelected
          ? '#f59e0b'
          : idx === peakIdx
            ? (isCost ? '#f59e0b' : '#60a5fa')
            : (isCost ? '#10b981' : '#3b82f6');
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
        const xl = svgEl('text', {
          x: cx.toFixed(1),
          y: H - 6,
          'text-anchor': 'middle',
          fill: isSelected ? 'var(--text-primary)' : 'var(--text-dim)',
          'font-size': dense ? '8' : '8.5',
          'font-weight': isSelected ? '600' : '400',
        });
        xl.textContent = isHourly
          ? (b.label || `${String(b.hour ?? idx).padStart(2, '0')}h`)
          : (b.label || String(b.date || '').slice(5));
        g.appendChild(xl);
      }

      // Full-column hit target
      g.appendChild(
        svgEl('rect', {
          x: (padL + colW * idx).toFixed(1),
          y: '0',
          width: Math.max(2, colW).toFixed(1),
          height: String(H),
          fill: 'transparent',
        })
      );

      const showTip = (ev) => {
        svg.classList.add('has-hover');
        g.classList.add('is-hovered');
        const title = isHourly
          ? `${b.date ? `${b.date.slice(5)} ` : ''}${String(b.hour ?? b.label ?? idx).padStart(2, '0')}:00`
          : `${b.date || b.label || ''}${!hasData ? ' (无记录)' : ''}`;
        const rows = [
          { color: '#3b82f6', label: 'Token', value: formatTokensCompact(b.totalTokens), sensitive: true },
          { color: '#10b981', label: '参考费用', value: formatUsd(b.costUsd), sensitive: true },
          { color: '#a855f7', label: '调用轮次', value: `${Number(b.turns || b.calls || 0)} 轮` },
        ];
        if (b.sessions != null) rows.push({ color: '#f59e0b', label: '活跃会话', value: `${Number(b.sessions)} 个` });
        showGlobalTooltip(title, !isHourly && onSelectDay ? '点击筛选' : '', rows, ev);
      };

      g.addEventListener('mouseenter', showTip);
      g.addEventListener('mousemove', showTip);
      g.addEventListener('mouseleave', () => {
        g.classList.remove('is-hovered');
        svg.classList.remove('has-hover');
        hideGlobalTooltip();
      });

      if (!isHourly && onSelectDay && b.date) {
        g.addEventListener('click', () => onSelectDay(b.date));
      }

      svg.appendChild(g);
    });

    // Clamped Peak Pill for daily mode ([12%, 88%] horizontal clamp)
    if (!isHourly && peakIdx >= 0 && peakV > 0) {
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
        y: '13.2',
        'text-anchor': 'middle',
        fill: 'var(--chart-val-peak)',
        'font-size': '8',
        'font-weight': '600',
      });
      pt.textContent = peakLabel;
      svg.appendChild(pt);
    }

    wrap.appendChild(svg);
    el.appendChild(wrap);
  }

  // Emerald Calendar Heatmap (>90d)
  function renderEmeraldHeatmap(el, adaptiveTrend, { metric, activeDay, onSelectDay }) {
    const buckets = Array.isArray(adaptiveTrend?.buckets) ? adaptiveTrend.buckets : [];
    const isCost = metric === 'cost';
    const getVal = (b) => (isCost ? Number(b.costUsd || 0) : Number(b.totalTokens || 0));
    const maxVal = Math.max(1e-6, ...buckets.map(getVal));

    // Find peak bucket
    let peakBucket = null;
    for (const b of buckets) {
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
    const activeCount = Number(adaptiveTrend?.activeDaysCount || buckets.filter((b) => getVal(b) > 0).length);

    const streakBadge = document.createElement('span');
    streakBadge.className = 'em-streak-badge tabular';
    streakBadge.textContent = `🔥 ${streak}天连续`;

    const activeBadge = document.createElement('span');
    activeBadge.className = 'em-meta-pill tabular';
    activeBadge.textContent = `${activeCount} 活跃日`;
    leftSummary.append(streakBadge, activeBadge);

    const rightReadout = document.createElement('span');
    rightReadout.className = 'em-hm-readout tabular gp-sensitive';
    const defaultReadout = peakBucket && getVal(peakBucket) > 0
      ? `峰值 ${peakBucket.date}: ${isCost ? formatUsd(peakBucket.costUsd) : formatTokensCompact(peakBucket.totalTokens)}`
      : '暂无活跃日';
    rightReadout.textContent = activeDay ? `已筛选 ${activeDay} (再点取消)` : defaultReadout;
    summaryBar.append(leftSummary, rightReadout);
    wrap.appendChild(summaryBar);

    // Organize buckets into week columns (Mon=0..Sun=6)
    const weeks = [];
    let curWeek = new Array(7).fill(null);
    for (const b of buckets) {
      const d = b.date ? new Date(`${b.date}T00:00:00`) : null;
      const dow = d && !Number.isNaN(d.getTime()) ? (d.getDay() + 6) % 7 : 0;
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

    weeks.forEach((wk) => {
      const col = document.createElement('div');
      col.className = 'em-hm-col';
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
          let lvl = 0;
          if (val > 0) {
            const ratio = val / maxVal;
            lvl = ratio >= 0.75 ? 4 : ratio >= 0.5 ? 3 : ratio >= 0.25 ? 2 : 1;
          }
          cell.style.background = levels[lvl];
          if (b.date === todayStr) cell.classList.add('is-today');
          if (activeDay && b.date === activeDay) cell.classList.add('is-active');

          const onHover = (ev) => {
            rightReadout.textContent = `${b.date} · ${formatTokensCompact(b.totalTokens)} · ${formatUsd(b.costUsd)}`;
            showGlobalTooltip(b.date, `${Number(b.turns || b.calls || 0)} 轮`, [
              { color: '#10b981', label: 'Token', value: formatTokensCompact(b.totalTokens), sensitive: true },
              { color: '#f59e0b', label: '费用', value: formatUsd(b.costUsd), sensitive: true },
            ], ev);
          };
          cell.addEventListener('mouseenter', onHover);
          cell.addEventListener('mousemove', onHover);
          cell.addEventListener('mouseleave', () => {
            rightReadout.textContent = activeDay ? `已筛选 ${activeDay} (再点取消)` : defaultReadout;
            hideGlobalTooltip();
          });
          if (onSelectDay && b.date) {
            cell.addEventListener('click', () => onSelectDay(b.date));
          }
        }
        col.appendChild(cell);
      }
      colsWrap.appendChild(col);
    });

    matrix.appendChild(colsWrap);
    scrollArea.appendChild(matrix);
    wrap.appendChild(scrollArea);

    // Legend
    const foot = document.createElement('div');
    foot.className = 'em-hm-foot';
    const hint = document.createElement('span');
    hint.className = 'em-hm-hint';
    hint.textContent = '点击任意日期筛选';
    const scale = document.createElement('div');
    scale.className = 'heatmap-scale';
    scale.appendChild(document.createTextNode('少 '));
    for (const c of levels) {
      const sq = document.createElement('span');
      sq.className = 'scale-sq';
      sq.style.background = c;
      scale.appendChild(sq);
    }
    scale.appendChild(document.createTextNode(' 多'));
    foot.append(hint, scale);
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
    const onSelectMonth = typeof opts.onSelectMonth === 'function' ? opts.onSelectMonth : null;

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
    for (const m of list) {
      for (const seg of m.segments || []) {
        const key = seg.model || 'other';
        const val = isCost ? Number(seg.costUsd || 0) : Number(seg.tokens || 0);
        modelTotals.set(key, (modelTotals.get(key) || 0) + val);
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
    orderedKeys.forEach((k, i) => {
      colorMap.set(k, k === 'other' ? '#64748b' : DEFAULT_COLORS[i % (DEFAULT_COLORS.length - 1)]);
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

    const W = 420;
    const H = 136;
    const padL = isCost ? 40 : 38;
    const padR = 10;
    const padT = 14;
    const padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'monthly-svg' });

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
        x: padL - 5,
        y: (y + 3).toFixed(1),
        'text-anchor': 'end',
        fill: 'var(--text-dim)',
        'font-size': '8.5',
      });
      yLbl.textContent = frac === 0
        ? (isCost ? '$0' : '0')
        : (isCost ? formatUsdCompact(maxMonth * frac) : formatTokensCompact(maxMonth * frac));
      svg.appendChild(yLbl);
    }

    const colW = plotW / list.length;
    const barW = Math.max(8, Math.min(22, colW * 0.62));

    list.forEach((m, idx) => {
      const cx = padL + colW * idx + colW / 2;
      const isSelected = Boolean(activeMonth && m.month === activeMonth);
      const g = svgEl('g', {
        class: `month-col${isSelected ? ' is-selected' : ''}`,
        style: 'cursor:pointer',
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
        const segH = Math.max(1.5, (v / maxMonth) * plotH);
        yCursor -= segH;
        g.appendChild(
          svgEl('rect', {
            x: (cx - barW / 2).toFixed(1),
            y: Math.max(padT, yCursor).toFixed(1),
            width: barW.toFixed(1),
            height: segH.toFixed(1),
            rx: '1.5',
            fill: colorMap.get(key),
            'data-model-key': key,
            class: 'month-seg-rect',
          })
        );
      }

      // Month label (MM月 or YY-MM on Jan)
      const mm = String(m.month || '').slice(5, 7);
      const xl = svgEl('text', {
        x: cx.toFixed(1),
        y: H - 6,
        'text-anchor': 'middle',
        fill: isSelected ? 'var(--text-primary)' : 'var(--text-dim)',
        'font-size': '8.2',
        'font-weight': isSelected ? '600' : '400',
      });
      xl.textContent = mm === '01' ? String(m.month || '').slice(2) : `${Number(mm)}月`;
      g.appendChild(xl);

      // Hit target
      g.appendChild(
        svgEl('rect', {
          x: (padL + colW * idx).toFixed(1),
          y: '0',
          width: Math.max(4, colW).toFixed(1),
          height: String(H),
          fill: 'transparent',
        })
      );

      const onHover = (ev) => {
        svg.classList.add('has-hover');
        g.classList.add('is-hovered');
        const rows = [];
        for (const seg of (m.segments || [])) {
          const val = isCost ? Number(seg.costUsd || 0) : Number(seg.tokens || 0);
          if (val <= 0) continue;
          const k = seg.model || 'other';
          rows.push({
            color: colorMap.get(k),
            label: modelLabels.get(k) || k,
            value: isCost ? formatUsd(seg.costUsd) : formatTokensCompact(seg.tokens),
            sensitive: true,
          });
        }
        rows.unshift({
          color: null,
          label: '月度合计',
          value: `${formatTokensCompact(m.totalTokens)} · ${formatUsd(m.totalCostUsd)}`,
          sensitive: true,
        });
        showGlobalTooltip(m.month, `${Number(m.totalCalls || 0)} 轮 · 点击筛选`, rows.slice(0, 7), ev);
      };

      g.addEventListener('mouseenter', onHover);
      g.addEventListener('mousemove', onHover);
      g.addEventListener('mouseleave', () => {
        g.classList.remove('is-hovered');
        svg.classList.remove('has-hover');
        hideGlobalTooltip();
      });
      g.addEventListener('click', () => {
        if (onSelectMonth && m.month) onSelectMonth(m.month);
      });

      svg.appendChild(g);
    });

    wrap.appendChild(svg);

    // Interactive legend (hover highlights model across all 12 months)
    const legend = document.createElement('div');
    legend.className = 'monthly-legend';
    for (const key of orderedKeys) {
      const item = document.createElement('span');
      item.className = 'monthly-legend-item';
      const dot = document.createElement('i');
      dot.style.background = colorMap.get(key);
      const txt = document.createElement('span');
      txt.textContent = modelLabels.get(key) || key;
      item.append(dot, txt);

      item.addEventListener('mouseenter', () => {
        svg.querySelectorAll('.month-seg-rect').forEach((r) => {
          r.style.opacity = r.getAttribute('data-model-key') === key ? '1' : '0.22';
        });
      });
      item.addEventListener('mouseleave', () => {
        svg.querySelectorAll('.month-seg-rect').forEach((r) => {
          r.style.opacity = '';
        });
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
      lbl.textContent = `${m.modelDisplay || m.label || key} (${pts.length})`;
      pill.append(dot, lbl);
      pill.addEventListener('click', () => {
        if (onToggleModel) onToggleModel(key);
      });
      toggleRow.appendChild(pill);
    });
    wrap.appendChild(toggleRow);

    const visibleModels = models
      .map((m, i) => ({
        key: m.model || m.id || `m-${i}`,
        label: m.modelDisplay || m.label || m.model || `Model ${i + 1}`,
        color: m.color || DEFAULT_COLORS[i % DEFAULT_COLORS.length],
        points: Array.isArray(m.points) ? m.points : (Array.isArray(m.scatter) ? m.scatter : []),
        curve: Array.isArray(m.curve) ? m.curve : [],
      }))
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
    let maxY = 0;
    for (const m of visibleModels) {
      for (const p of m.points) {
        const px = Number(p.x ?? 0);
        const py = Number(p.y ?? 0);
        if (Number.isFinite(px)) { minX = Math.min(minX, px); maxX = Math.max(maxX, px); }
        if (Number.isFinite(py)) maxY = Math.max(maxY, py);
      }
      for (const c of m.curve) {
        const cx = Number(c.x ?? 0);
        const hi = Number(c.ciHigh ?? c.y ?? 0);
        if (Number.isFinite(cx)) { minX = Math.min(minX, cx); maxX = Math.max(maxX, cx); }
        if (Number.isFinite(hi)) maxY = Math.max(maxY, hi);
      }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(maxX)) { minX = 0; maxX = 100000; }
    if (maxX <= minX) maxX = minX + 10000;
    if (maxY <= 0) maxY = 1;
    maxY *= 1.08;

    const W = 440;
    const H = 200;
    const padL = 44;
    const padR = 14;
    const padT = 14;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const xScale = (x) => padL + ((x - minX) / (maxX - minX)) * plotW;
    const yScale = (y) => padT + plotH - (Math.max(0, y) / maxY) * plotH;

    const formatY = (val) => {
      if (metricKey === 'costVsContext') return formatUsdCompact(val);
      if (metricKey === 'tpsVsContext') return `${val.toFixed(0)}`;
      return `${val.toFixed(1)}s`;
    };
    const formatYFull = (val) => {
      if (metricKey === 'costVsContext') return formatUsd(val);
      if (metricKey === 'tpsVsContext') return `${val.toFixed(1)} tok/s`;
      return `${val.toFixed(2)}s`;
    };

    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'loess-svg' });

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
          y: (y + 3).toFixed(1),
          'text-anchor': 'end',
          fill: 'var(--text-dim)',
          'font-size': '8.5',
        });
        yLbl.textContent = formatY(maxY * frac);
        svg.appendChild(yLbl);
      }
    }

    // X ticks (Context tokens)
    for (const frac of [0, 0.5, 1]) {
      const xv = minX + (maxX - minX) * frac;
      const x = xScale(xv);
      const xl = svgEl('text', {
        x: x.toFixed(1),
        y: H - 7,
        'text-anchor': frac === 0 ? 'start' : frac === 1 ? 'end' : 'middle',
        fill: 'var(--text-dim)',
        'font-size': '8.5',
      });
      xl.textContent = formatTokensCompact(xv);
      svg.appendChild(xl);
    }

    // Draw 95% CI bands, scatter dots, and LOESS curves
    for (const m of visibleModels) {
      if (m.curve.length >= 2) {
        const upper = m.curve.map((c) => `${xScale(c.x).toFixed(1)},${yScale(c.ciHigh ?? c.y).toFixed(1)}`);
        const lower = [...m.curve].reverse().map((c) => `${xScale(c.x).toFixed(1)},${yScale(Math.max(0, c.ciLow ?? c.y)).toFixed(1)}`);
        svg.appendChild(
          svgEl('polygon', {
            points: [...upper, ...lower].join(' '),
            fill: m.color,
            'fill-opacity': '0.14',
          })
        );
      }

      // Scatter points (cap at 180 for silky 60fps DOM)
      const stride = Math.max(1, Math.ceil(m.points.length / 180));
      for (let i = 0; i < m.points.length; i += stride) {
        const p = m.points[i];
        svg.appendChild(
          svgEl('circle', {
            cx: xScale(p.x).toFixed(1),
            cy: yScale(p.y).toFixed(1),
            r: '2.1',
            fill: m.color,
            'fill-opacity': '0.38',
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

    // Hover crosshair + interactive readout overlay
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

    overlay.addEventListener('mousemove', (ev) => {
      const rect = svg.getBoundingClientRect();
      if (!rect.width) return;
      const relX = ((ev.clientX - rect.left) / rect.width) * W;
      const clampedX = Math.max(padL, Math.min(W - padR, relX));
      const dataX = minX + ((clampedX - padL) / plotW) * (maxX - minX);

      crosshair.setAttribute('x1', clampedX.toFixed(1));
      crosshair.setAttribute('x2', clampedX.toFixed(1));
      crosshair.classList.add('visible');

      const rows = [];
      for (const m of visibleModels) {
        if (!m.curve.length) continue;
        let nearest = m.curve[0];
        let bestDist = Math.abs(nearest.x - dataX);
        for (const c of m.curve) {
          const d = Math.abs(c.x - dataX);
          if (d < bestDist) { bestDist = d; nearest = c; }
        }
        const ciStr = (nearest.ciLow != null && nearest.ciHigh != null)
          ? ` [${formatY(Math.max(0, nearest.ciLow))}~${formatY(nearest.ciHigh)}]`
          : '';
        rows.push({
          color: m.color,
          label: m.label,
          value: `${formatYFull(nearest.y)}${ciStr}`,
        });
      }
      showGlobalTooltip(`上下文 ≈ ${formatTokensCompact(dataX)}`, '95% CI', rows, ev);
    });

    overlay.addEventListener('mouseleave', () => {
      crosshair.classList.remove('visible');
      hideGlobalTooltip();
    });

    svg.appendChild(overlay);
    wrap.appendChild(svg);
    el.appendChild(wrap);
  }

  // =========================================================
  // LEGACY COMPATIBILITY CHARTS (Session Detail View, etc.)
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

    if (total > 0) {
      let offset = 0;
      const gap = segments.filter((s) => Number(s.value || s.tokens || 0) > 0).length > 1 ? 1.5 : 0;
      for (const seg of segments) {
        const val = Math.max(0, Number(seg.value || seg.tokens || 0));
        if (val <= 0) continue;
        const arc = (val / total) * circumference;
        const drawLen = Math.max(1.5, arc - gap);
        svg.appendChild(svgEl('circle', {
          cx: size / 2, cy: size / 2, r: radius, fill: 'none', stroke: seg.color || '#3b82f6',
          'stroke-width': stroke, 'stroke-linecap': 'butt',
          'stroke-dasharray': `${drawLen.toFixed(2)} ${(circumference - drawLen).toFixed(2)}`,
          'stroke-dashoffset': (-offset).toFixed(2),
          transform: `rotate(-90 ${size / 2} ${size / 2})`,
        }));
        offset += arc;
      }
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
    el.appendChild(wrap);
  }

  function renderContextBar(el, composition, usedTokens, limitTokens) {
    updateContextBarInPlace(el, {
      usedTokens,
      limitTokens,
      breakdown: composition,
    });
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
    const W = 520;
    const H = 132;
    const padL = 40;
    const padR = 10;
    const padT = 16;
    const padB = 20;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxVal = Math.max(1, ...steps.map((s) => Number(s.totalTokens || 0)));

    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'timeline-svg' });

    for (const frac of [0, 0.5, 1]) {
      const y = padT + plotH * (1 - frac);
      svg.appendChild(svgEl('line', {
        x1: padL, y1: y.toFixed(1), x2: W - padR, y2: y.toFixed(1),
        stroke: 'var(--chart-grid)', 'stroke-dasharray': frac === 0 ? undefined : '2 3',
      }));
      const lbl = svgEl('text', { x: padL - 5, y: (y + 3).toFixed(1), 'text-anchor': 'end', fill: 'var(--text-dim)', 'font-size': '8.5' });
      lbl.textContent = frac === 0 ? '0' : formatTokensCompact(maxVal * frac);
      svg.appendChild(lbl);
    }

    const stepW = plotW / steps.length;
    const barW = Math.min(16, Math.max(2.5, stepW * 0.72));

    steps.forEach((s, i) => {
      const x = padL + i * stepW + (stepW - barW) / 2;
      const g = svgEl('g', { style: 'cursor:pointer' });
      let yCursor = padT + plotH;
      const parts = [
        [Number(s.cacheReadTokens || 0), '#14b8a6'],
        [Number(s.inputTokens || 0), '#3b82f6'],
        [Number(s.outputTokens || 0), '#a855f7'],
      ];
      for (const [val, color] of parts) {
        if (val <= 0) continue;
        const h = Math.max(1, (val / maxVal) * plotH);
        yCursor -= h;
        g.appendChild(svgEl('rect', { x: x.toFixed(1), y: yCursor.toFixed(1), width: barW.toFixed(1), height: h.toFixed(1), fill: color }));
      }
      if (s.compacted) {
        const cx = x + barW / 2;
        g.appendChild(svgEl('line', { x1: cx.toFixed(1), y1: padT - 4, x2: cx.toFixed(1), y2: padT + plotH, stroke: 'var(--rose)', 'stroke-dasharray': '2 2' }));
      }
      g.appendChild(svgEl('rect', { x: (padL + i * stepW).toFixed(1), y: '0', width: Math.max(2, stepW).toFixed(1), height: String(H), fill: 'transparent' }));
      const onHover = (ev) => {
        showGlobalTooltip(`第 ${s.idx} 步 (${s.time || ''})`, s.modelDisplay || '', [
          { color: '#3b82f6', label: '上下文', value: formatTokensCompact(s.contextTokens), sensitive: true },
          { color: '#14b8a6', label: '缓存命中', value: `${((s.cacheRate || 0) * 100).toFixed(1)}%` },
          { color: '#a855f7', label: '输出', value: formatTokensCompact(s.outputTokens), sensitive: true },
        ], ev);
      };
      g.addEventListener('mouseenter', onHover);
      g.addEventListener('mousemove', onHover);
      g.addEventListener('mouseleave', hideGlobalTooltip);
      svg.appendChild(g);
    });

    wrap.appendChild(svg);
    el.appendChild(wrap);
  }

  window.AgyCharts = {
    formatTokensCompact,
    formatDurationCompact,
    formatUsd,
    formatUsdCompact,
    formatMonthDayZh,
    showGlobalTooltip,
    hideGlobalTooltip,
    renderSparkline,
    updateContextBarInPlace,
    renderAdaptiveTrend,
    renderMonthlyStackedBars,
    renderLoessChart,
    renderDonut,
    renderContextBar,
    renderSessionTimeline,
    // Legacy aliases
    renderDaily7d: (el, buckets, activeDay, onSelectDay, options) =>
      renderAdaptiveTrend(el, { mode: options?.granularity === 'hour' ? 'hourly' : 'daily', buckets }, { metric: options?.metric, activeDay, onSelectDay }),
    renderHeatmap8w: (el, cells, activeDay, onSelectDay) =>
      renderAdaptiveTrend(el, { mode: 'heatmap', buckets: cells }, { activeDay, onSelectDay }),
  };
})();
