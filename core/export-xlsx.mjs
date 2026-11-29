/**
 * Zero-dependency export utilities: safe CSV, Markdown standup/summary report, and pure-JS OOXML (.xlsx).
 */

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const INVALID_XML_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/g;
const MAX_XLSX_CELL_CHARS = 32_767;

/**
 * Neutralize spreadsheet formula-injection prefixes on string cells.
 */
export function sanitizeFormulaCell(val) {
  if (val === null || val === undefined) return "";
  if (typeof val !== "string") return val;
  if (val.length > 0 && FORMULA_PREFIX_RE.test(val)) {
    return `'${val}`;
  }
  return val;
}

function formatNum(n, digits = 0) {
  const num = Number(n);
  if (!Number.isFinite(num)) return "0";
  return num.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function formatTokensCompact(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(Math.round(num));
}

function formatPct(val, alreadyPercent = false) {
  const num = Number(val);
  if (!Number.isFinite(num)) return "—";
  const pct = alreadyPercent ? num : num * 100;
  return `${pct.toFixed(1)}%`;
}

function formatUsd(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return "$0.00";
  return `$${num.toFixed(num >= 10 ? 2 : 4)}`;
}

function pickQuotaRows(analytics) {
  const poolsObj = analytics?.quota?.pools;
  const poolsArr = Array.isArray(analytics?.pools) ? analytics.pools : [];
  const gemini = poolsObj?.gemini || poolsArr.find((p) => p?.id === "gemini") || null;
  const claude =
    poolsObj?.claudeGpt ||
    poolsObj?.claude ||
    poolsArr.find((p) => p?.id === "claudeGpt") ||
    null;

  const describeWindow = (poolName, windowLabel, win) => {
    if (!win) {
      return {
        pool: poolName,
        window: windowLabel,
        remaining: "—",
        used: "—",
        resetIn: "—",
        runway: "—",
      };
    }
    const rem = win.remainingPct ?? win.estimatedRemainingPct;
    const used = win.usedPct ?? win.estimatedUsedPct;
    const resetIn = win.resetInText || "—";
    let runway = "Stable";
    if (win.runway?.reliable && Number.isFinite(win.runway.etaHours)) {
      runway = `~${win.runway.etaHours.toFixed(1)}h (${win.runway.burnRatePpPerHour.toFixed(1)}%/h)`;
    } else if (win.runway?.label) {
      runway = win.runway.label;
    }
    return {
      pool: poolName,
      window: windowLabel,
      remaining: rem !== null && rem !== undefined ? formatPct(rem, true) : "—",
      used: used !== null && used !== undefined ? formatPct(used, true) : "—",
      resetIn,
      runway,
    };
  };

  return [
    describeWindow("Gemini Models", "5h", gemini?.fiveHour),
    describeWindow("Gemini Models", "7d", gemini?.weekly),
    describeWindow("Claude / GPT", "5h", claude?.fiveHour),
    describeWindow("Claude / GPT", "7d", claude?.weekly),
  ];
}

/**
 * Build a Markdown standup / telemetry summary report from computeAnalytics() output.
 */
export function buildMarkdownReport(analytics = {}, options = {}) {
  const kpi = analytics?.kpi || {};
  const rangeLabel = analytics?.dateRange
    ? `${analytics.dateRange.start || "?"} ~ ${analytics.dateRange.end || "?"}`
    : analytics?.range || "today";
  const generatedAt = options.generatedAt || new Date().toISOString();
  const title = options.title || "GemiPulse Telemetry Summary";

  const lines = [];
  lines.push(`# ${title}`);
  lines.push("");
  lines.push(`- **Range**: \`${rangeLabel}\` (${analytics?.range || "custom"})`);
  lines.push(`- **Generated**: ${generatedAt}`);
  lines.push("");

  // KPIs
  lines.push("## 1. Key Performance Indicators");
  lines.push("");
  lines.push("| Metric | Value |");
  lines.push("| --- | ---: |");
  lines.push(`| Total Tokens | ${formatNum(kpi.totalTokens || 0)} (${formatTokensCompact(kpi.totalTokens || 0)}) |`);
  lines.push(`| Input / Output / Cache Read | ${formatTokensCompact(kpi.inputTokens || 0)} / ${formatTokensCompact(kpi.outputTokens || 0)} / ${formatTokensCompact(kpi.cacheReadTokens || 0)} |`);
  lines.push(`| Estimated API Ref Cost | ${formatUsd(kpi.estimatedCostUsd || 0)} |`);
  lines.push(`| Turns (Main / Subagent) | ${formatNum(kpi.totalTurns || 0)} (${formatNum(kpi.mainTurns || 0)} / ${formatNum(kpi.subagentTurns || 0)}) |`);
  lines.push(`| Sessions | ${formatNum(kpi.sessionCount || 0)} |`);
  lines.push(`| Avg Tokens / Turn | ${formatTokensCompact(kpi.avgPerTurn || 0)} |`);
  lines.push("");

  // Cache ROI
  const cacheHitRate = Number(kpi.cacheHitRate) || 0;
  const cacheSavedUsd = Number(kpi.cacheSavedUsd) || 0;
  const estCost = Number(kpi.estimatedCostUsd) || 0;
  const uncachedBaseline = estCost + cacheSavedUsd;
  const savingsPct = uncachedBaseline > 0 ? (cacheSavedUsd / uncachedBaseline) * 100 : 0;

  lines.push("## 2. Cache ROI");
  lines.push("");
  lines.push(`- **Cache Hit Rate**: ${formatPct(cacheHitRate, false)}`);
  lines.push(`- **Cache Read Tokens**: ${formatNum(kpi.cacheReadTokens || 0)} (${formatTokensCompact(kpi.cacheReadTokens || 0)})`);
  lines.push(`- **Estimated Cache Savings**: ${formatUsd(cacheSavedUsd)} (${savingsPct.toFixed(1)}% vs uncached ${formatUsd(uncachedBaseline)})`);
  lines.push("");

  // 4-pool quota table
  lines.push("## 3. 4-Pool Quota Status");
  lines.push("");
  lines.push("| Pool | Window | Remaining | Used | Reset In | Runway |");
  lines.push("| --- | --- | ---: | ---: | --- | --- |");
  for (const row of pickQuotaRows(analytics)) {
    lines.push(`| ${row.pool} | ${row.window} | ${row.remaining} | ${row.used} | ${row.resetIn} | ${row.runway} |`);
  }
  lines.push("");

  // Top Models
  const models = Array.isArray(analytics?.models) ? analytics.models.slice(0, 8) : [];
  lines.push("## 4. Top Models");
  lines.push("");
  if (models.length === 0) {
    lines.push("_No model usage recorded in this window._");
  } else {
    lines.push("| Model | Pool | Turns | Total Tokens | Share | Cache Hit | Est. Cost |");
    lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: |");
    for (const m of models) {
      lines.push(
        `| ${m.modelDisplay || m.model || "unknown"} | ${m.poolName || m.poolId || "—"} | ${formatNum(m.turns || 0)} | ${formatTokensCompact(m.totalTokens || 0)} | ${formatPct(m.sharePct ?? 0, true)} | ${formatPct(m.cacheHitRate ?? 0, false)} | ${formatUsd(m.estimatedCostUsd || 0)} |`
      );
    }
  }
  lines.push("");

  // Top Projects / Workspaces
  const rawProjects = Array.isArray(analytics?.projectRankings)
    ? analytics.projectRankings
    : Array.isArray(analytics?.projects)
      ? analytics.projects
      : Array.isArray(analytics?.insights?.workspaces)
        ? analytics.insights.workspaces
        : [];
  const topProjects = rawProjects.slice(0, 8);
  lines.push("## 5. Top Projects / Workspaces");
  lines.push("");
  if (topProjects.length === 0) {
    lines.push("_No workspace activity recorded._");
  } else {
    lines.push("| Workspace | Sessions / Count | Tokens | Cache Hit | Est. Cost |");
    lines.push("| --- | ---: | ---: | ---: | ---: |");
    for (const p of topProjects) {
      const name = (p.name || p.workspace || "default-workspace").replace(/\|/g, "\\|");
      const count = p.count ?? p.sessions ?? p.turns ?? 0;
      const rawTok = p.totalTokens ?? p.tokens;
      const rawCost = p.estimatedCostUsd ?? p.costUsd;
      const tok = rawTok !== undefined && rawTok !== null ? formatTokensCompact(rawTok) : "—";
      const hit =
        p.cacheHitPct !== undefined && p.cacheHitPct !== null
          ? formatPct(p.cacheHitPct, true)
          : p.cacheHitRate !== undefined && p.cacheHitRate !== null
            ? formatPct(p.cacheHitRate, false)
            : p.cacheRate !== undefined && p.cacheRate !== null
              ? formatPct(p.cacheRate, false)
              : rawTok !== undefined && rawTok !== null
                ? formatPct(0, false)
                : "—";
      const cost = rawCost !== undefined && rawCost !== null ? formatUsd(rawCost) : "—";
      lines.push(`| ${name} | ${formatNum(count)} | ${tok} | ${hit} | ${cost} |`);
    }
  }
  lines.push("");

  // Top Sessions
  const rawSessions = Array.isArray(analytics?.sessions?.items)
    ? analytics.sessions.items
    : Array.isArray(analytics?.insights?.sessionCards)
      ? analytics.insights.sessionCards
      : [];
  const topSessions = rawSessions.slice(0, 8);
  lines.push("## 6. Top Sessions");
  lines.push("");
  if (topSessions.length === 0) {
    lines.push("_No sessions recorded in this window._");
  } else {
    lines.push("| Session | Turns | Total Tokens | Cache Hit | Est. Cost |");
    lines.push("| --- | ---: | ---: | ---: | ---: |");
    for (const s of topSessions) {
      const label = (s.title || s.conversationId || "untitled").replace(/\|/g, "\\|");
      lines.push(
        `| ${label} | ${formatNum(s.turns || 0)} | ${formatTokensCompact(s.totalTokens || 0)} | ${formatPct(s.cacheRate ?? 0, false)} | ${formatUsd(s.estimatedCostUsd || 0)} |`
      );
    }
  }
  lines.push("");

  // Anomalies
  const anomalies = Array.isArray(analytics?.anomalies)
    ? analytics.anomalies
    : Array.isArray(analytics?.insights?.anomalies)
      ? analytics.insights.anomalies
      : [];
  lines.push("## 7. Anomalies");
  lines.push("");
  if (anomalies.length === 0) {
    lines.push("No anomalies detected in this period.");
  } else {
    for (const a of anomalies.slice(0, 15)) {
      if (typeof a === "string") {
        lines.push(`- ${a}`);
      } else {
        const sev = a.severity || a.level || "warn";
        const type = a.type || a.code || "anomaly";
        const msg = a.message || a.summary || JSON.stringify(a);
        lines.push(`- **[${sev}] ${type}**: ${msg}`);
      }
    }
  }
  lines.push("");

  return lines.join("\n");
}

function normalizeColumns(columns, rows) {
  if (Array.isArray(columns) && columns.length > 0) {
    return columns.map((col, idx) => {
      if (typeof col === "string") {
        return { key: col, label: col, index: idx };
      }
      const key = col.key ?? col.field ?? String(idx);
      const label = col.label ?? col.header ?? col.title ?? key;
      return { key, label: String(label), index: idx, type: col.type || null };
    });
  }
  if (Array.isArray(rows) && rows.length > 0) {
    const first = rows[0];
    if (Array.isArray(first)) {
      return first.map((_, idx) => ({ key: idx, label: `Column ${idx + 1}`, index: idx }));
    }
    if (first && typeof first === "object") {
      return Object.keys(first).map((key, idx) => ({ key, label: key, index: idx }));
    }
  }
  return [];
}

function escapeCsvCell(val) {
  if (val === null || val === undefined) return "";
  const safe = typeof val === "string" ? sanitizeFormulaCell(val) : val;
  const str = String(safe);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Build a UTF-8 BOM + RFC-4180 + formula-safe CSV string.
 */
export function buildSafeCsv(rows = [], columns = null) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const cols = normalizeColumns(columns, safeRows);
  const lines = [];

  if (cols.length > 0) {
    lines.push(cols.map((c) => escapeCsvCell(String(c.label))).join(","));
  }

  for (const row of safeRows) {
    if (Array.isArray(row)) {
      lines.push(row.map((cell) => escapeCsvCell(cell)).join(","));
    } else if (row && typeof row === "object") {
      lines.push(cols.map((c) => escapeCsvCell(row[c.key])).join(","));
    }
  }

  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

// ---------------- Pure JS OOXML (.xlsx) Builder ----------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function sanitizeXmlText(raw) {
  let str = String(raw ?? "").replace(INVALID_XML_CHARS_RE, "");
  if (str.length > MAX_XLSX_CELL_CHARS) {
    str = str.slice(0, MAX_XLSX_CELL_CHARS);
  }
  return str;
}

function escapeXml(raw) {
  return sanitizeXmlText(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function colIndexToLetters(idx) {
  let n = idx + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function sanitizeSheetName(rawName, usedNames, fallbackIdx) {
  let clean = sanitizeXmlText(rawName || `Sheet${fallbackIdx}`)
    .replace(/[\\/?*\[\]:]/g, "_")
    .trim();
  if (!clean) clean = `Sheet${fallbackIdx}`;
  if (clean.length > 31) clean = clean.slice(0, 31).trim();
  let candidate = clean;
  let suffix = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const tag = ` (${suffix++})`;
    candidate = `${clean.slice(0, 31 - tag.length)}${tag}`;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function estimateDisplayWidth(val) {
  const s = String(val ?? "");
  let w = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    w += code > 0xff ? 2.05 : 1.05;
  }
  return w;
}

function buildWorksheetXml(sheet) {
  const rawRows = Array.isArray(sheet?.rows) ? sheet.rows : [];
  const hasExplicitHeaders = Array.isArray(sheet?.headers) && sheet.headers.length > 0;
  const cols = hasExplicitHeaders
    ? sheet.headers.map((h, i) => ({ key: i, label: String(h), index: i }))
    : normalizeColumns(sheet?.columns, rawRows);

  const matrix = [];
  if (cols.length > 0) {
    matrix.push({
      isHeader: true,
      cells: cols.map((c) => c.label),
    });
  }

  for (const r of rawRows) {
    if (Array.isArray(r)) {
      matrix.push({ isHeader: false, cells: r });
    } else if (r && typeof r === "object") {
      matrix.push({
        isHeader: false,
        cells: cols.map((c) => r[c.key]),
      });
    }
  }

  const colCount = Math.max(
    cols.length,
    ...matrix.map((row) => row.cells.length),
    1
  );
  const colWidths = new Array(colCount).fill(10);
  for (const row of matrix) {
    for (let c = 0; c < row.cells.length; c++) {
      const est = Math.min(54, Math.max(8, estimateDisplayWidth(row.cells[c]) + 3));
      if (est > colWidths[c]) colWidths[c] = est;
    }
  }

  const colsXml = colWidths
    .map(
      (w, idx) =>
        `<col min="${idx + 1}" max="${idx + 1}" width="${w.toFixed(1)}" customWidth="1"/>`
    )
    .join("");

  const sheetViewsXml =
    cols.length > 0
      ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
      : `<sheetViews><sheetView workbookViewId="0"/></sheetViews>`;

  const rowXmlParts = [];
  for (let rIdx = 0; rIdx < matrix.length; rIdx++) {
    const rowObj = matrix[rIdx];
    const rowNum = rIdx + 1;
    const cellsXml = [];
    for (let cIdx = 0; cIdx < rowObj.cells.length; cIdx++) {
      const ref = `${colIndexToLetters(cIdx)}${rowNum}`;
      const rawVal = rowObj.cells[cIdx];
      if (rawVal === null || rawVal === undefined || rawVal === "") {
        continue;
      }
      if (!rowObj.isHeader && typeof rawVal === "number" && Number.isFinite(rawVal)) {
        const styleId = Number.isInteger(rawVal) ? 2 : 3;
        cellsXml.push(`<c r="${ref}" s="${styleId}" t="n"><v>${rawVal}</v></c>`);
      } else {
        const safeStr = sanitizeFormulaCell(String(rawVal));
        const escaped = escapeXml(safeStr);
        const preserveAttr = /^\s|\s$/.test(safeStr) ? ' xml:space="preserve"' : "";
        const styleId = rowObj.isHeader ? 1 : 0;
        cellsXml.push(
          `<c r="${ref}" s="${styleId}" t="inlineStr"><is><t${preserveAttr}>${escaped}</t></is></c>`
        );
      }
    }
    rowXmlParts.push(`<row r="${rowNum}">${cellsXml.join("")}</row>`);
  }

  const lastCol = colIndexToLetters(colCount - 1);
  const lastRow = Math.max(1, matrix.length);
  const autoFilterXml =
    cols.length > 0 && matrix.length > 1
      ? `<autoFilter ref="A1:${lastCol}${lastRow}"/>`
      : "";

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<dimension ref="A1:${lastCol}${lastRow}"/>` +
    sheetViewsXml +
    `<cols>${colsXml}</cols>` +
    `<sheetData>${rowXmlParts.join("")}</sheetData>` +
    autoFilterXml +
    `</worksheet>`
  );
}

function buildStylesXml() {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<numFmts count="2">` +
    `<numFmt numFmtId="164" formatCode="#,##0"/>` +
    `<numFmt numFmtId="165" formatCode="#,##0.####"/>` +
    `</numFmts>` +
    `<fonts count="2">` +
    `<font><sz val="11"/><name val="Calibri"/></font>` +
    `<font><b/><sz val="11"/><color rgb="FF1F2937"/><name val="Calibri"/></font>` +
    `</fonts>` +
    `<fills count="3">` +
    `<fill><patternFill patternType="none"/></fill>` +
    `<fill><patternFill patternType="gray125"/></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FFF3F4F6"/></patternFill></fill>` +
    `</fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="4">` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
    `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>` +
    `<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
    `<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
    `</cellXfs>` +
    `</styleSheet>`
  );
}

function buildZipStore(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  // DOS time/date: 2026-01-01 00:00:00
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf8");
    const dataBuf = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, "utf8");
    const crc = crc32(dataBuf);
    const size = dataBuf.length;

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(0, 8); // compression method 0 = STORE
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBuf.copy(localHeader, 30);

    localParts.push(localHeader, dataBuf);

    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8
    centralHeader.writeUInt16LE(0, 10); // STORE
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    nameBuf.copy(centralHeader, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + size;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

/**
 * Build a valid OOXML (.xlsx) Buffer from an array of sheets: [{ name, columns?, headers?, rows }].
 */
export function buildSafeXlsxBuffer(sheets = []) {
  const inputSheets =
    Array.isArray(sheets) && sheets.length > 0
      ? sheets
      : [{ name: "Sheet1", columns: [], rows: [] }];

  const usedNames = new Set();
  const normalizedSheets = inputSheets.map((s, idx) => ({
    ...s,
    safeName: sanitizeSheetName(s?.name, usedNames, idx + 1),
    sheetNum: idx + 1,
  }));

  const contentTypesOverrides = normalizedSheets
    .map(
      (s) =>
        `<Override PartName="/xl/worksheets/sheet${s.sheetNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join("");

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    contentTypesOverrides +
    `</Types>`;

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const workbookSheetsXml = normalizedSheets
    .map(
      (s) =>
        `<sheet name="${escapeXml(s.safeName)}" sheetId="${s.sheetNum}" r:id="rId${s.sheetNum}"/>`
    )
    .join("");

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets>${workbookSheetsXml}</sheets>` +
    `</workbook>`;

  const wbRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    normalizedSheets
      .map(
        (s) =>
          `<Relationship Id="rId${s.sheetNum}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${s.sheetNum}.xml"/>`
      )
      .join("") +
    `<Relationship Id="rId${normalizedSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;

  const zipFiles = [
    { name: "[Content_Types].xml", data: contentTypesXml },
    { name: "_rels/.rels", data: rootRelsXml },
    { name: "xl/workbook.xml", data: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", data: wbRelsXml },
    { name: "xl/styles.xml", data: buildStylesXml() },
    ...normalizedSheets.map((s) => ({
      name: `xl/worksheets/sheet${s.sheetNum}.xml`,
      data: buildWorksheetXml(s),
    })),
  ];

  return buildZipStore(zipFiles);
}
