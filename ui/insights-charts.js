(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  const DEFAULT_COLORS = [
    '#f59e0b',
    '#3b82f6',
    '#22c55e',
    '#a855f7',
    '#14b8a6',
    '#ec4899',
    '#6366f1',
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

    const svg = svgEl('svg', {
      viewBox: `0 0 ${size} ${size}`,
      width: size,
      height: size,
      class: 'donut-svg',
    });

    svg.appendChild(
      svgEl('circle', {
        cx: size / 2,
        cy: size / 2,
        r: radius,
        fill: 'none',
        stroke: 'var(--chart-track, rgba(255,255,255,0.07))',
        'stroke-width': stroke,
      })
    );

    if (total > 0) {
      let offset = 0;
      const gap = segments.filter((s) => Number(s.value || s.tokens || 0) > 0).length > 1 ? 1.5 : 0;
      for (const seg of segments) {
        const val = Math.max(0, Number(seg.value || seg.tokens || 0));
        if (val <= 0) continue;
        const arc = (val / total) * circumference;
        const drawLen = Math.max(1.5, arc - gap);
        const circle = svgEl('circle', {
          cx: size / 2,
          cy: size / 2,
          r: radius,
          fill: 'none',
          stroke: seg.color || '#3b82f6',
          'stroke-width': stroke,
          'stroke-linecap': 'butt',
          'stroke-dasharray': `${drawLen.toFixed(2)} ${(circumference - drawLen).toFixed(2)}`,
          'stroke-dashoffset': (-offset).toFixed(2),
          transform: `rotate(-90 ${size / 2} ${size / 2})`,
        });
        svg.appendChild(circle);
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

  function computeBucketCachePct(d) {
    const cacheRead = Number(d?.cacheReadTokens || 0);
    const inp = Number(d?.inputTokens || 0);
    const denom = cacheRead + inp;
    if (denom > 0) return ((cacheRead / denom) * 100).toFixed(1);
    const tot = Number(d?.totalTokens || 0);
    const act = Number(d?.activeTokens);
    if (tot > 0 && Number.isFinite(act) && act >= 0 && act <= tot) {
      return (((tot - act) / tot) * 100).toFixed(1);
    }
    return '0.0';
  }

  function buildFloatingTooltipRow(dotColor, labelText, valText) {
    const row = document.createElement('div');
    row.className = 'chart-ft-row';
    const left = document.createElement('span');
    left.className = 'chart-ft-key';
    if (dotColor) {
      const dot = document.createElement('i');
      dot.className = 'chart-ft-dot';
      dot.style.background = dotColor;
      left.appendChild(dot);
    }
    left.appendChild(document.createTextNode(labelText));
    const right = document.createElement('span');
    right.className = 'chart-ft-val tabular';
    right.textContent = valText;
    row.append(left, right);
    return row;
  }

  function renderDaily7d(el, daily7d = [], activeDay = null, onSelectDay = null, options = {}) {
    clearEl(el);
    if (!el) return;

    const metric = options?.metric === 'cost' ? 'cost' : 'tokens';
    const isCost = metric === 'cost';
    const granularity = options?.granularity === 'hour' ? 'hour' : 'day';
    const isHour = granularity === 'hour';
    const list = Array.isArray(daily7d) ? daily7d : [];
    const dense = list.length > 10;

    const rawMaxCost = Math.max(0, ...list.map((d) => Number(d.costUsd || 0)));
    const rawMaxTokens = Math.max(0, ...list.map((d) => Number(d.totalTokens || 0)));
    const hasAnyActivity = list.some((d) => Number(d.totalTokens || 0) > 0 || Number(d.costUsd || 0) > 0 || Number(d.turns || 0) > 0);
    const primaryMax = isCost ? rawMaxCost : rawMaxTokens;

    const wrap = document.createElement('div');
    wrap.className = 'chart-7d-wrap';

    if (!list.length || (!hasAnyActivity && primaryMax <= 0) || primaryMax <= 0) {
      const emptyBox = document.createElement('div');
      emptyBox.className = 'chart-empty-state';
      emptyBox.textContent = '当前时段暂无消耗记录';
      wrap.appendChild(emptyBox);
      el.appendChild(wrap);
      return;
    }

    const maxTotal = isCost ? Math.max(0.001, rawMaxCost) : Math.max(1, rawMaxTokens);

    const tip = document.createElement('div');
    tip.className = 'chart-hover-tip';
    const defaultTip = isHour
      ? (isCost ? '悬停查看分时费用明细' : '悬停查看分时 Token 明细')
      : activeDay
        ? `已筛选日期: ${activeDay} (再次点击取消)`
        : isCost
          ? '悬停查看费用明细 · 点击柱状图按日筛选'
          : '悬停查看详情 · 点击柱状图按日筛选';
    tip.textContent = defaultTip;

    const stage = document.createElement('div');
    stage.className = 'chart-7d-stage';

    const floatTip = document.createElement('div');
    floatTip.className = 'chart-floating-tooltip hidden';
    floatTip.setAttribute('aria-hidden', 'true');

    const W = 380;
    const H = 122;
    const padL = isCost ? 40 : 36;
    const padR = 10;
    const padT = 18;
    const padB = 20;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const svg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      class: 'chart-7d-svg',
    });

    const ticks = [0, 0.5, 1];
    for (const frac of ticks) {
      const y = padT + plotH * (1 - frac);
      svg.appendChild(
        svgEl('line', {
          x1: padL,
          y1: y.toFixed(1),
          x2: W - padR,
          y2: y.toFixed(1),
          stroke: 'var(--chart-grid, rgba(255,255,255,0.07))',
          'stroke-dasharray': frac === 0 ? undefined : '2 3',
        })
      );
      const lbl = svgEl('text', {
        x: padL - 5,
        y: (y + 3).toFixed(1),
        'text-anchor': 'end',
        fill: 'var(--text-dim, #64748b)',
        'font-size': '8.5',
      });
      lbl.textContent = frac === 0
        ? (isCost ? '$0' : '0')
        : (isCost ? formatUsdCompact(maxTotal * frac) : formatTokensCompact(maxTotal * frac));
      svg.appendChild(lbl);
    }

    const crosshairLine = svgEl('line', {
      x1: padL,
      y1: padT - 6,
      x2: padL,
      y2: padT + plotH,
      class: 'chart-crosshair-line',
    });
    svg.appendChild(crosshairLine);

    const colW = plotW / list.length;
    const maxCostVal = rawMaxCost;
    const maxTokVal = rawMaxTokens;

    let peakIdx = -1;
    let peakVal = 0;
    list.forEach((d, i) => {
      const v = isCost ? Number(d.costUsd || 0) : Number(d.totalTokens || 0);
      if (v > peakVal) {
        peakVal = v;
        peakIdx = i;
      }
    });

    const labelStep = dense ? Math.ceil(list.length / 7) : 1;
    let activeHoverCol = null;

    function showTooltipForBucket(d, idx, cx, barTopY, gNode) {
      if (activeHoverCol && activeHoverCol !== gNode) {
        activeHoverCol.classList.remove('is-hovered');
      }
      activeHoverCol = gNode;
      gNode.classList.add('is-hovered');

      crosshairLine.setAttribute('x1', cx.toFixed(1));
      crosshairLine.setAttribute('x2', cx.toFixed(1));
      crosshairLine.classList.add('visible');

      const turnsCount = Number(d.turns || 0);
      const cachePct = computeBucketCachePct(d);
      const timeTitle = isHour
        ? `${d.date ? `${formatMonthDayZh(d.date)} ` : ''}${String(d.hour ?? d.label ?? idx).padStart(2, '0')}:00–${String(d.hour ?? d.label ?? idx).padStart(2, '0')}:59`
        : `${formatMonthDayZh(d.date)} (${d.date || ''})`;

      clearEl(floatTip);
      const head = document.createElement('div');
      head.className = 'chart-ft-head';
      const titleSpan = document.createElement('span');
      titleSpan.className = 'chart-ft-title';
      titleSpan.textContent = isHour
        ? `${d.date ? `${d.date.slice(5)} ` : ''}${String(d.hour ?? d.label ?? idx).padStart(2, '0')}:00`
        : (d.date || formatMonthDayZh(d.date));
      const turnsBadge = document.createElement('span');
      turnsBadge.className = 'chart-ft-turns tabular';
      turnsBadge.textContent = `${turnsCount} 轮`;
      head.append(titleSpan, turnsBadge);
      floatTip.appendChild(head);

      const body = document.createElement('div');
      body.className = 'chart-ft-body';
      body.appendChild(buildFloatingTooltipRow('#3b82f6', 'Token', formatTokensCompact(d.totalTokens)));
      body.appendChild(buildFloatingTooltipRow('#10b981', '费用', formatUsd(d.costUsd)));
      body.appendChild(buildFloatingTooltipRow('#14b8a6', '缓存命中', `${cachePct}%`));
      if (!isHour && d.sessions != null) {
        body.appendChild(buildFloatingTooltipRow('#a855f7', '活跃会话', `${Number(d.sessions || 0)} 个`));
      }
      floatTip.appendChild(body);
      floatTip.classList.remove('hidden');

      const stageW = stage.clientWidth || W;
      const stageH = stage.clientHeight || H;
      const tipW = floatTip.offsetWidth || 148;
      const tipH = floatTip.offsetHeight || 76;
      const pxX = (cx / W) * stageW;
      const pxBarTop = (barTopY / H) * stageH;

      let left = pxX - tipW / 2;
      let top = pxBarTop - tipH - 8;

      if (top < 4) {
        top = Math.max(4, Math.min(stageH - tipH - 4, 6));
        const preferRight = pxX < stageW * 0.52;
        left = preferRight ? pxX + 12 : pxX - tipW - 12;
      }

      const maxLeft = Math.max(4, stageW - tipW - 4);
      left = Math.max(4, Math.min(maxLeft, left));
      top = Math.max(2, Math.min(Math.max(2, stageH - tipH - 2), top));

      floatTip.style.left = `${Math.round(left)}px`;
      floatTip.style.top = `${Math.round(top)}px`;

      tip.textContent = `${timeTitle} · ${formatTokensCompact(d.totalTokens)} · ${formatUsd(d.costUsd)} · 缓存 ${cachePct}% · ${turnsCount} 轮`;
    }

    function clearHoverState() {
      if (activeHoverCol) {
        activeHoverCol.classList.remove('is-hovered');
        activeHoverCol = null;
      }
      crosshairLine.classList.remove('visible');
      floatTip.classList.add('hidden');
      tip.textContent = defaultTip;
    }

    list.forEach((d, idx) => {
      const cx = padL + colW * idx + colW / 2;
      const g = svgEl('g', {
        class: 'chart-7d-col',
        style: isHour ? 'cursor:crosshair' : 'cursor:pointer',
      });

      const isSelected = !isHour && Boolean(activeDay && d.date === activeDay);
      const showValueLabel = !dense || idx === peakIdx || isSelected;
      const showXLabel = !dense
        || idx === 0
        || idx === list.length - 1
        || (idx % labelStep === 0 && (list.length - 1 - idx) >= Math.max(2, Math.floor(labelStep / 2)));

      g.appendChild(
        svgEl('rect', {
          x: (padL + colW * idx + (dense ? 0.5 : 1.5)).toFixed(1),
          y: padT - 4,
          width: Math.max(2, colW - (dense ? 1 : 3)).toFixed(1),
          height: plotH + 6,
          rx: dense ? 2 : 5,
          class: `chart-col-bg${isSelected ? ' is-selected' : ''}${isCost ? ' is-cost' : ''}`,
          fill: isSelected ? (isCost ? 'rgba(16, 185, 129, 0.16)' : 'rgba(99, 102, 241, 0.16)') : 'transparent',
          stroke: isSelected ? (isCost ? 'rgba(16, 185, 129, 0.55)' : 'rgba(99, 102, 241, 0.5)') : 'none',
        })
      );

      let barTopY = padT + plotH;

      if (isCost) {
        const barW = dense
          ? Math.max(2.5, Math.min(18, colW * 0.68))
          : Math.min(22, Math.max(10, colW * 0.44));
        const costVal = Number(d.costUsd || 0);
        const costH = costVal > 0 ? Math.max(3, (costVal / maxTotal) * plotH) : 0;
        const isPeakOrLast = isSelected || (maxCostVal > 0 && costVal >= maxCostVal * 0.999) || idx === list.length - 1;
        const barColor = isSelected ? '#f59e0b' : (isPeakOrLast ? '#f59e0b' : '#10b981');

        if (costH > 0) {
          barTopY = padT + plotH - costH;
          g.appendChild(
            svgEl('rect', {
              x: (cx - barW / 2).toFixed(1),
              y: barTopY.toFixed(1),
              width: barW.toFixed(1),
              height: costH.toFixed(1),
              rx: dense ? Math.min(2.5, barW / 3) : 3,
              fill: barColor,
              class: 'chart-bar-rect',
            })
          );
          if (showValueLabel) {
            const valText = svgEl('text', {
              x: cx.toFixed(1),
              y: Math.max(10, barTopY - 4).toFixed(1),
              'text-anchor': 'middle',
              fill: isPeakOrLast ? 'var(--chart-val-peak, #fde68a)' : 'var(--chart-val-cost, #a7f3d0)',
              'font-size': '8',
              'font-weight': '600',
            });
            valText.textContent = formatUsdCompact(costVal);
            g.appendChild(valText);
          }
        }
      } else {
        const totalTok = Number(d.totalTokens || 0);
        const activeTok = Number(d.activeTokens ?? d.mainTokens ?? 0);
        const totH = totalTok > 0 ? Math.max(3, (totalTok / maxTotal) * plotH) : 0;
        const actH = activeTok > 0 ? Math.max(3, (activeTok / maxTotal) * plotH) : 0;

        if (dense) {
          const totBarW = Math.max(2.6, Math.min(18, colW * 0.74));
          const actBarW = Math.max(1.8, totBarW * 0.62);
          const rxTot = Math.min(2.5, totBarW / 3);
          const rxAct = Math.min(2, actBarW / 3);

          if (totH > 0) {
            barTopY = padT + plotH - totH;
            g.appendChild(
              svgEl('rect', {
                x: (cx - totBarW / 2).toFixed(1),
                y: barTopY.toFixed(1),
                width: totBarW.toFixed(1),
                height: totH.toFixed(1),
                rx: rxTot.toFixed(1),
                fill: idx === peakIdx && maxTokVal > 0 ? '#60a5fa' : '#3b82f6',
                class: 'chart-bar-rect',
              })
            );
            if (showValueLabel) {
              const valText = svgEl('text', {
                x: cx.toFixed(1),
                y: Math.max(10, barTopY - 4).toFixed(1),
                'text-anchor': 'middle',
                fill: 'var(--text-secondary, #cbd5e1)',
                'font-size': '8',
                'font-weight': '600',
              });
              valText.textContent = formatTokensCompact(totalTok);
              g.appendChild(valText);
            }
          }

          if (actH > 0) {
            g.appendChild(
              svgEl('rect', {
                x: (cx - actBarW / 2).toFixed(1),
                y: (padT + plotH - actH).toFixed(1),
                width: actBarW.toFixed(1),
                height: actH.toFixed(1),
                rx: rxAct.toFixed(1),
                fill: '#22c55e',
                class: 'chart-bar-rect',
              })
            );
          }
        } else {
          const barW = Math.min(13, Math.max(7, colW * 0.26));
          if (totH > 0) {
            barTopY = padT + plotH - totH;
            g.appendChild(
              svgEl('rect', {
                x: (cx - barW - 1.5).toFixed(1),
                y: barTopY.toFixed(1),
                width: barW,
                height: totH.toFixed(1),
                rx: 2.5,
                fill: '#3b82f6',
                class: 'chart-bar-rect',
              })
            );
            const valText = svgEl('text', {
              x: cx.toFixed(1),
              y: Math.max(10, barTopY - 4).toFixed(1),
              'text-anchor': 'middle',
              fill: 'var(--text-secondary, #cbd5e1)',
              'font-size': '8',
              'font-weight': '600',
            });
            valText.textContent = formatTokensCompact(totalTok);
            g.appendChild(valText);
          }

          if (actH > 0) {
            g.appendChild(
              svgEl('rect', {
                x: (cx + 1.5).toFixed(1),
                y: (padT + plotH - actH).toFixed(1),
                width: barW,
                height: actH.toFixed(1),
                rx: 2.5,
                fill: '#22c55e',
                class: 'chart-bar-rect',
              })
            );
          }
        }
      }

      if (showXLabel) {
        const xLbl = svgEl('text', {
          x: cx.toFixed(1),
          y: H - 5,
          'text-anchor': 'middle',
          fill: isSelected ? 'var(--text-primary, #e0e7ff)' : 'var(--text-muted, #94a3b8)',
          'font-size': dense ? '8.5' : '9',
          'font-weight': isSelected ? '600' : '400',
        });
        xLbl.textContent = isHour
          ? `${String(d.hour ?? d.label ?? idx).padStart(2, '0')}:00`
          : (d.label || String(d.date || '').slice(5));
        g.appendChild(xLbl);
      }

      // Full-column contiguous invisible hover hit target
      const hitRect = svgEl('rect', {
        x: (padL + colW * idx).toFixed(1),
        y: '0',
        width: Math.max(2, colW).toFixed(1),
        height: String(H),
        fill: 'transparent',
        class: 'chart-hit-target',
      });
      g.appendChild(hitRect);

      g.addEventListener('mouseenter', () => showTooltipForBucket(d, idx, cx, barTopY, g));
      if (!isHour) {
        g.addEventListener('click', () => {
          if (typeof onSelectDay === 'function') onSelectDay(d.date);
        });
      } else {
        g.addEventListener('click', () => showTooltipForBucket(d, idx, cx, barTopY, g));
      }

      svg.appendChild(g);
    });

    stage.addEventListener('mouseleave', clearHoverState);
    stage.append(svg, floatTip);
    wrap.appendChild(stage);

    const footer = document.createElement('div');
    footer.className = 'chart-7d-footer';
    footer.appendChild(tip);

    const legend = document.createElement('div');
    legend.className = 'chart-7d-legend';
    const items = isCost
      ? [
          { color: '#10b981', label: isHour ? '分时估算费用' : '日估算费用' },
          { color: '#f59e0b', label: isHour ? '当前 / 峰值' : '今日 / 峰值' },
        ]
      : [
          { color: '#3b82f6', label: '总 Token' },
          { color: '#22c55e', label: '非缓存+输出' },
        ];
    for (const item of items) {
      const span = document.createElement('span');
      span.className = 'legend-item';
      const dot = document.createElement('i');
      dot.style.background = item.color;
      span.appendChild(dot);
      span.appendChild(document.createTextNode(item.label));
      legend.appendChild(span);
    }
    footer.appendChild(legend);
    wrap.appendChild(footer);
    el.appendChild(wrap);
  }

  function renderHeatmap8w(el, heatmap8w = [], activeDay = null, onSelectDay = null) {
    clearEl(el);
    if (!el) return;

    const cells = Array.isArray(heatmap8w) ? heatmap8w : [];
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
    const dayLabels = ['星期一', '', '星期三', '', '星期五', '', ''];
    for (const dl of dayLabels) {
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

    for (const c of cells) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'heatmap-cell';
      if (c.isFuture) btn.classList.add('future');
      if (activeDay && c.date === activeDay) btn.classList.add('active');
      btn.style.background = c.isFuture ? 'var(--hm-future, rgba(255,255,255,0.025))' : levelColors[c.level] || levelColors[0];
      const costPart = Number(c.costUsd || 0) > 0 ? ` · ${formatUsd(c.costUsd)}` : '';
      btn.title = c.isFuture
        ? c.date
        : `${c.date} · ${formatTokensCompact(c.totalTokens)} tok${costPart} · ${c.sessions} 会话`;
      if (!c.isFuture) {
        btn.addEventListener('click', () => {
          if (typeof onSelectDay === 'function') onSelectDay(c.date);
        });
      }
      grid.appendChild(btn);
    }
    gridWrap.appendChild(grid);
    wrap.appendChild(gridWrap);

    const foot = document.createElement('div');
    foot.className = 'heatmap-foot';
    const tipSpan = document.createElement('span');
    tipSpan.className = 'heatmap-hint';
    tipSpan.textContent = activeDay ? `筛选: ${activeDay}` : '近 8 周';
    foot.appendChild(tipSpan);

    const scale = document.createElement('div');
    scale.className = 'heatmap-scale';
    scale.appendChild(document.createTextNode('少 '));
    for (const col of levelColors) {
      const sq = document.createElement('span');
      sq.className = 'scale-sq';
      sq.style.background = col;
      scale.appendChild(sq);
    }
    scale.appendChild(document.createTextNode(' 多'));
    foot.appendChild(scale);
    wrap.appendChild(foot);
    el.appendChild(wrap);
  }

  function renderRankList(el, items = [], opts = {}) {
    clearEl(el);
    if (!el) return;

    const colors = opts.colorList || DEFAULT_COLORS;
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

    list.forEach((item, idx) => {
      const color = colors[idx % colors.length];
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
      const dot = document.createElement('span');
      dot.className = 'rank-dot';
      dot.style.background = color;
      const name = document.createElement('span');
      name.className = 'rank-name';
      name.textContent = item.name;
      name.title = item.name;
      left.appendChild(dot);
      left.appendChild(name);

      const right = document.createElement('div');
      right.className = 'rank-item-right tabular';
      const cnt = document.createElement('span');
      cnt.className = 'rank-count';
      cnt.textContent = `×${item.count}`;
      const rel = document.createElement('span');
      rel.className = 'rank-rel';
      rel.textContent = item.lastUsedRel || '—';
      right.appendChild(cnt);
      right.appendChild(rel);

      top.appendChild(left);
      top.appendChild(right);
      row.appendChild(top);

      const barTrack = document.createElement('div');
      barTrack.className = 'rank-bar-track';
      const barFill = document.createElement('div');
      barFill.className = 'rank-bar-fill';
      barFill.style.background = color;
      barFill.style.width = `${Math.max(4, Math.min(100, (item.count / maxCount) * 100)).toFixed(1)}%`;
      barTrack.appendChild(barFill);
      row.appendChild(barTrack);

      row.addEventListener('click', () => {
        if (typeof opts.onSelect === 'function') opts.onSelect(item.name);
      });
      el.appendChild(row);
    });
  }

  function renderContextBar(el, composition, usedTokens, limitTokens) {
    clearEl(el);
    if (!el) return;

    const limit = Math.max(1, Number(limitTokens || 512000));
    const used = Math.max(0, Number(usedTokens || 0));
    const defs = [
      { key: 'system', label: '系统提示词', color: '#6366f1' },
      { key: 'tools', label: '工具与结果', color: '#f59e0b' },
      { key: 'injected', label: '注入上下文', color: '#a855f7' },
      { key: 'model', label: '模型回复', color: '#3b82f6' },
      { key: 'user', label: '用户输入', color: '#22c55e' },
    ];

    const track = document.createElement('div');
    track.className = 'ctx-stacked-track';

    const comp = composition || {};
    const compSum = defs.reduce((acc, d) => acc + Math.max(0, Number(comp[d.key] || 0)), 0);

    if (compSum > 0) {
      for (const d of defs) {
        const val = Math.max(0, Number(comp[d.key] || 0));
        if (val <= 0) continue;
        const seg = document.createElement('div');
        seg.className = 'ctx-stacked-seg';
        seg.style.background = d.color;
        seg.style.width = `${Math.min(100, (val / limit) * 100).toFixed(2)}%`;
        seg.title = `${d.label}: ${formatTokensCompact(val)}`;
        track.appendChild(seg);
      }
    } else if (used > 0) {
      const seg = document.createElement('div');
      seg.className = 'ctx-stacked-seg';
      seg.style.background = '#3b82f6';
      seg.style.width = `${Math.min(100, (used / limit) * 100).toFixed(2)}%`;
      track.appendChild(seg);
    }

    el.appendChild(track);

    if (compSum > 0) {
      const legend = document.createElement('div');
      legend.className = 'ctx-legend-grid';
      for (const d of defs) {
        const val = Math.max(0, Number(comp[d.key] || 0));
        const pct = compSum > 0 ? ((val / compSum) * 100).toFixed(1) : '0.0';
        const item = document.createElement('div');
        item.className = 'ctx-legend-item';
        const dot = document.createElement('i');
        dot.style.background = d.color;
        const txt = document.createElement('span');
        txt.textContent = `${d.label} ≈${formatTokensCompact(val)} (${pct}%)`;
        item.appendChild(dot);
        item.appendChild(txt);
        legend.appendChild(item);
      }
      el.appendChild(legend);
    }
  }

  function renderSessionTimeline(el, timeline = []) {
    clearEl(el);
    if (!el) return;

    const steps = Array.isArray(timeline) ? timeline : [];
    if (steps.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = '暂无请求时间线数据';
      el.appendChild(empty);
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = 'timeline-wrap';

    const W = 720;
    const H = 148;
    const padL = 42;
    const padR = 12;
    const padT = 18;
    const padB = 20;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxVal = Math.max(1, ...steps.map((s) => Number(s.totalTokens || 0)));

    const svg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      class: 'timeline-svg',
    });

    for (const frac of [0, 0.5, 1]) {
      const y = padT + plotH * (1 - frac);
      svg.appendChild(
        svgEl('line', {
          x1: padL,
          y1: y.toFixed(1),
          x2: W - padR,
          y2: y.toFixed(1),
          stroke: 'var(--chart-grid, rgba(255,255,255,0.07))',
          'stroke-dasharray': frac === 0 ? undefined : '2 3',
        })
      );
      const lbl = svgEl('text', {
        x: padL - 5,
        y: (y + 3).toFixed(1),
        'text-anchor': 'end',
        fill: 'var(--text-dim, #64748b)',
        'font-size': '9',
      });
      lbl.textContent = frac === 0 ? '0' : formatTokensCompact(maxVal * frac);
      svg.appendChild(lbl);
    }

    const tlCrosshair = svgEl('line', {
      x1: padL,
      y1: padT - 4,
      x2: padL,
      y2: padT + plotH,
      class: 'chart-crosshair-line',
    });
    svg.appendChild(tlCrosshair);

    const briefEl = document.createElement('div');
    briefEl.className = 'timeline-brief tabular';

    function showBrief(s, cx) {
      if (Number.isFinite(cx)) {
        tlCrosshair.setAttribute('x1', cx.toFixed(1));
        tlCrosshair.setAttribute('x2', cx.toFixed(1));
        tlCrosshair.classList.add('visible');
      }
      const deltaSign = s.deltaTokens >= 0 ? '+' : '';
      const toolsStr = s.tools?.length ? ` · 工具: ${s.tools.join(', ')}` : '';
      const subTag = s.isSubagent ? ' [子代理]' : '';
      const compTag = s.compacted ? ' · [触发压缩]' : '';
      briefEl.textContent = `第 ${s.idx} 步 (${s.time}) · ${s.modelDisplay}${subTag} · 上下文 ${formatTokensCompact(s.contextTokens)} (Δ ${deltaSign}${formatTokensCompact(s.deltaTokens)}) · 输出 ${formatTokensCompact(s.outputTokens)} · 缓存 ${(s.cacheRate * 100).toFixed(1)}%${compTag}${toolsStr}`;
    }

    const stepW = plotW / steps.length;
    const barW = Math.min(18, Math.max(2.5, stepW * 0.72));

    steps.forEach((s, i) => {
      const x = padL + i * stepW + (stepW - barW) / 2;
      const colCenter = padL + i * stepW + stepW / 2;
      const g = svgEl('g', { class: 'chart-7d-col', style: 'cursor:pointer' });

      const cacheH = (s.cacheReadTokens / maxVal) * plotH;
      const inH = (s.inputTokens / maxVal) * plotH;
      const outH = (s.outputTokens / maxVal) * plotH;

      let yCursor = padT + plotH;
      if (cacheH > 0) {
        yCursor -= cacheH;
        g.appendChild(
          svgEl('rect', {
            x: x.toFixed(1),
            y: yCursor.toFixed(1),
            width: barW.toFixed(1),
            height: Math.max(1, cacheH).toFixed(1),
            fill: '#14b8a6',
          })
        );
      }
      if (inH > 0) {
        yCursor -= inH;
        g.appendChild(
          svgEl('rect', {
            x: x.toFixed(1),
            y: yCursor.toFixed(1),
            width: barW.toFixed(1),
            height: Math.max(1, inH).toFixed(1),
            fill: '#3b82f6',
          })
        );
      }
      if (outH > 0) {
        yCursor -= outH;
        g.appendChild(
          svgEl('rect', {
            x: x.toFixed(1),
            y: yCursor.toFixed(1),
            width: barW.toFixed(1),
            height: Math.max(1, outH).toFixed(1),
            fill: '#a855f7',
          })
        );
      }

      if (s.compacted) {
        const cx = x + barW / 2;
        g.appendChild(
          svgEl('line', {
            x1: cx.toFixed(1),
            y1: padT - 4,
            x2: cx.toFixed(1),
            y2: padT + plotH,
            stroke: 'var(--rose, #f43f5e)',
            'stroke-dasharray': '2 2',
          })
        );
        const flag = svgEl('text', {
          x: cx.toFixed(1),
          y: padT - 6,
          'text-anchor': 'middle',
          fill: 'var(--rose, #fb7185)',
          'font-size': '9',
          'font-weight': '700',
        });
        flag.textContent = '✂';
        g.appendChild(flag);
      }

      if (steps.length <= 20 || i === 0 || i === steps.length - 1 || (i + 1) % Math.ceil(steps.length / 8) === 0) {
        const xl = svgEl('text', {
          x: (x + barW / 2).toFixed(1),
          y: H - 5,
          'text-anchor': 'middle',
          fill: 'var(--text-dim, #64748b)',
          'font-size': '8.5',
        });
        xl.textContent = String(s.idx);
        g.appendChild(xl);
      }

      g.appendChild(
        svgEl('rect', {
          x: (padL + i * stepW).toFixed(1),
          y: '0',
          width: Math.max(2, stepW).toFixed(1),
          height: String(H),
          fill: 'transparent',
          class: 'chart-hit-target',
        })
      );

      g.addEventListener('mouseenter', () => showBrief(s, colCenter));
      g.addEventListener('click', () => showBrief(s, colCenter));
      svg.appendChild(g);
    });

    svg.addEventListener('mouseleave', () => tlCrosshair.classList.remove('visible'));
    showBrief(steps[steps.length - 1]);
    wrap.appendChild(svg);
    wrap.appendChild(briefEl);
    el.appendChild(wrap);
  }

  window.AgyCharts = {
    formatTokensCompact,
    formatDurationCompact,
    formatUsd,
    renderDonut,
    renderDaily7d,
    renderHeatmap8w,
    renderRankList,
    renderContextBar,
    renderSessionTimeline,
  };
})();
