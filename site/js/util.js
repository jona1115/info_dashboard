// Shared helpers for renderers: DOM building, formatting, charts.

/** el("a", {href, class: "x"}, child, "text", ...) */
export function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(n.style, v);
    else if (k === "text") n.textContent = v;
    else n.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return n;
}

/** Only http(s) links are rendered as links. */
export function safeUrl(u) {
  try {
    const url = new URL(u, location.href);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch { return null; }
}

export function relTime(iso, now = Date.now()) {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.round((now - t) / 1000);
  if (s < 0) return "just now";
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 14) return `${d}d ago`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function absTime(iso, tz) {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  return new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: tz || undefined });
}

/** "2026-11-22" -> ms at UTC midnight (charts format in UTC so dates never shift). */
export function dayMs(d) {
  const [y, m, dd] = String(d).split("-").map(Number);
  return Date.UTC(y, (m || 1) - 1, dd || 1);
}

const DAY_FMT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const DAY_FMT_Y = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const MON_FMT = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });
export const fmtDay = (ms) => DAY_FMT.format(ms);
export const fmtDayY = (ms) => DAY_FMT_Y.format(ms);

export function money(v, digits = 2, currency = "USD") {
  if (v == null || Number.isNaN(v)) return "—";
  const sym = currency === "USD" ? "$" : "";
  return `${sym}${Number(v).toFixed(digits)}${sym ? "" : " " + currency}`;
}

/** Signed delta with an arrow so direction never relies on color alone. */
export function delta(v, digits = 2, unit = "") {
  if (v == null || Number.isNaN(v)) return "—";
  const r = Number(v.toFixed(digits));
  if (r === 0) return `0${unit}`;
  return `${r > 0 ? "▲ +" : "▼ −"}${Math.abs(r).toFixed(digits)}${unit}`;
}

export function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

// Categorical slots in fixed order (reference palette); a chart should not need more than four.
export const seriesColor = (i) => cssVar(`--series-${(i % 4) + 1}`);

// ---------------------------------------------------------------- charts

let chartSetupDone = false;
function setupChart() {
  if (chartSetupDone || !window.Chart) return;
  chartSetupDone = true;
  const { Chart } = window;
  // For each dataset, the point nearest the cursor on x (datasets have different dates).
  Chart.Interaction.modes.nearestEach = function (chart, e) {
    const pos = Chart.helpers.getRelativePosition(e, chart);
    const items = [];
    chart.getSortedVisibleDatasetMetas().forEach((meta) => {
      let best = null, bestD = Infinity;
      meta.data.forEach((elem, index) => {
        const d = Math.abs(elem.x - pos.x);
        if (d < bestD) { bestD = d; best = { element: elem, datasetIndex: meta.index, index }; }
      });
      if (best && bestD <= 28) items.push(best);
    });
    return items;
  };
  // Vertical crosshair at the hovered position.
  Chart.register({
    id: "crosshair",
    afterDatasetsDraw(chart) {
      const a = chart.tooltip && chart.tooltip.getActiveElements();
      if (!a || !a.length) return;
      const x = a[0].element.x, { top, bottom } = chart.chartArea, ctx = chart.ctx;
      ctx.save();
      ctx.strokeStyle = cssVar("--axis");
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
      ctx.restore();
    },
  });
}

function monthTicks(min, max) {
  const out = [];
  const d = new Date(min);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  while (t <= max) {
    out.push({ value: t });
    const n = new Date(t);
    t = Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 1);
  }
  return out;
}

/**
 * Line chart over dates.
 * series: [{label, color, dashed, points: [["YYYY-MM-DD", value], ...]}]
 * yMin / yMax fix the value axis; bands: [{from, to, color, label}] shade horizontal value ranges.
 */
export function lineChart(container, series,
  { minMs, maxMs, yFormat = (v) => money(v), short = false, yMin, yMax, bands = [] } = {}) {
  setupChart();
  const box = el("div", { class: short ? "chart short" : "chart" });
  const canvas = el("canvas", { role: "img", "aria-label": series.map((s) => s.label).join(", ") });
  box.append(canvas);
  container.append(box);
  if (!window.Chart) {
    box.replaceChildren(el("p", { class: "muted small" }, "Chart library failed to load."));
    return null;
  }
  const all = series.flatMap((s) => s.points.map((p) => dayMs(p[0])));
  const lo = minMs ?? Math.min(...all), hi = maxMs ?? Math.max(...all);
  const surface = cssVar("--surface");
  const datasets = series.map((s) => ({
    ...datasetStyle(s, surface),
    data: s.points.map(([d, v]) => ({ x: dayMs(d), y: v })).filter((p) => p.x >= lo && p.x <= hi),
  }));
  const opts = baseOptions(yFormat, (items) => (items.length ? fmtDayY(items[0].parsed.x) : ""),
    (item) => ` ${item.dataset.label}: ${yFormat(item.parsed.y)}  (${fmtDay(item.parsed.x)})`);
  opts.parsing = false;
  opts.scales.x = {
    type: "linear", min: lo, max: hi,
    // Month labels for long ranges; day labels ("Nov 23") when the range is under ~2 months.
    afterBuildTicks: (scale) => { const t = monthTicks(lo, hi); if (t.length >= 2) scale.ticks = t; },
    ticks: {
      color: cssVar("--muted"), font: { size: 11 }, maxRotation: 0, maxTicksLimit: 8,
      callback: (v) => (monthTicks(lo, hi).length >= 2 ? MON_FMT.format(v) : fmtDay(v)),
    },
    grid: { display: false }, border: { color: cssVar("--axis") },
  };
  if (yMin != null) opts.scales.y.min = yMin;
  if (yMax != null) opts.scales.y.max = yMax;
  const plugins = bands.length ? [bandsPlugin(bands)] : [];
  return new window.Chart(canvas, { type: "line", data: { datasets }, options: opts, plugins });
}

/** Shaded horizontal value ranges drawn behind the lines, with an optional label at the right edge. */
function bandsPlugin(bands) {
  return {
    id: "bands",
    beforeDatasetsDraw(chart) {
      const { ctx, chartArea: a, scales: { y } } = chart;
      ctx.save();
      for (const b of bands) {
        const top = Math.max(a.top, y.getPixelForValue(b.to)), bot = Math.min(a.bottom, y.getPixelForValue(b.from));
        if (bot <= top) continue;
        if (b.color) { ctx.fillStyle = b.color; ctx.fillRect(a.left, top, a.right - a.left, bot - top); }
        if (b.label && bot - top >= 12) {
          ctx.fillStyle = cssVar("--muted");
          ctx.font = "10px system-ui, sans-serif";
          ctx.textAlign = "right";
          ctx.textBaseline = "middle";
          ctx.fillText(b.label, a.right - 4, (top + bot) / 2);
        }
      }
      ctx.restore();
    },
  };
}

function datasetStyle(s, surface) {
  return {
    label: s.label,
    borderColor: s.color,
    backgroundColor: s.color,
    borderWidth: 2,
    borderDash: s.dashed ? [5, 4] : [],
    pointRadius: (ctx) => (ctx.dataset.data.length < 3 ? 4 : 0),
    pointHoverRadius: 4,
    pointBorderColor: surface,
    pointBorderWidth: 2,
    tension: 0,
    spanGaps: true,
  };
}

function baseOptions(yFormat, titleCb, labelCb) {
  const surface = cssVar("--surface");
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: "nearestEach", intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: surface, titleColor: cssVar("--ink"), bodyColor: cssVar("--ink-2"),
        borderColor: cssVar("--axis"), borderWidth: 1, padding: 8, boxPadding: 4, usePointStyle: true,
        callbacks: { title: titleCb, label: labelCb },
      },
    },
    scales: {
      y: {
        ticks: { color: cssVar("--muted"), font: { size: 11 }, callback: (v) => yFormat(v), maxTicksLimit: 6 },
        grid: { color: cssVar("--grid") }, border: { display: false },
      },
    },
  };
}

/** Line chart over category labels (e.g. bond maturities). series: [{label, color, dashed, values: [...]}] */
export function categoryChart(container, labels, series, { yFormat = (v) => v, short = false, xTitle = "" } = {}) {
  setupChart();
  const box = el("div", { class: short ? "chart short" : "chart" });
  const canvas = el("canvas", { role: "img", "aria-label": series.map((s) => s.label).join(", ") });
  box.append(canvas);
  container.append(box);
  if (!window.Chart) {
    box.replaceChildren(el("p", { class: "muted small" }, "Chart library failed to load."));
    return null;
  }
  const surface = cssVar("--surface");
  const datasets = series.map((s) => ({ ...datasetStyle(s, surface), data: s.values, pointRadius: 2 }));
  const opts = baseOptions(yFormat, (items) => (items.length ? `${items[0].label}${xTitle ? " " + xTitle : ""}` : ""),
    (item) => ` ${item.dataset.label}: ${yFormat(item.parsed.y)}`);
  opts.interaction = { mode: "index", intersect: false };
  opts.scales.x = {
    type: "category",
    ticks: { color: cssVar("--muted"), font: { size: 11 }, maxRotation: 0, autoSkip: false },
    grid: { display: false }, border: { color: cssVar("--axis") },
  };
  return new window.Chart(canvas, { type: "line", data: { labels, datasets }, options: opts });
}

/** Index of the first trading day on or after a date (news on a weekend shows on the next session); -1 if none. */
export function markerIndex(labels, date) {
  if (!labels.length || date < labels[0]) return -1;     // before the visible period
  return labels.findIndex((d) => d >= date);              // -1 when after the last session
}

/**
 * Daily candlestick chart with optional line overlays (e.g. moving averages) and a volume pane.
 * candles: [["YYYY-MM-DD", open, high, low, close, volume?], ...]
 * lines:   [{label, color, values: [number|null, ...]}]   (same length as candles)
 * markers: [{date, title, shape, symbol, row}]  event markers above the price pane, one row per `row`
 *          (0 = top row; shape: Chart.js point style; symbol: the same shape as text, for the tooltip)
 */
export function candleChart(container, candles, lines = [],
  { yFormat = (v) => v.toFixed(2), tall = true, markers = [] } = {}) {
  setupChart();
  const box = el("div", { class: tall ? "chart tall" : "chart" });
  const canvas = el("canvas", { role: "img", "aria-label": `Daily candlestick chart, ${candles.length} days` });
  box.append(canvas);
  container.append(box);
  if (!window.Chart) {
    box.replaceChildren(el("p", { class: "muted small" }, "Chart library failed to load."));
    return null;
  }
  const up = cssVar("--up"), down = cssVar("--down"), surface = cssVar("--surface");
  const colors = candles.map((c) => (c[4] >= c[1] ? up : down));
  const lo = Math.min(...candles.map((c) => c[3])), hi = Math.max(...candles.map((c) => c[2]));
  const eps = (hi - lo || 1) * 0.0015; // keep a doji (open == close) visible
  const labels = candles.map((c) => c[0]);
  const datasets = [
    ...lines.map((l) => ({
      type: "line", label: l.label, data: l.values, order: 0, yAxisID: "y",
      borderColor: l.color, backgroundColor: l.color, borderWidth: 1.5,
      pointRadius: 0, pointHoverRadius: 3, pointBorderColor: surface, spanGaps: false, tension: 0,
    })),
    {
      type: "bar", label: "body", order: 1, grouped: false, yAxisID: "y",
      data: candles.map((c) => (Math.abs(c[4] - c[1]) < eps ? [c[1] - eps, c[1] + eps] : [Math.min(c[1], c[4]), Math.max(c[1], c[4])])),
      backgroundColor: colors, borderColor: colors, borderWidth: 0,
      barPercentage: 0.75, categoryPercentage: 1, minBarLength: 1,
    },
    {
      type: "bar", label: "wick", order: 2, grouped: false, yAxisID: "y",
      data: candles.map((c) => [c[3], c[2]]),
      backgroundColor: colors, borderWidth: 0, maxBarThickness: 1.5, barPercentage: 0.12, categoryPercentage: 1,
    },
  ];
  // Event markers: rows above the highest price (one per category), one marker per trading day and row;
  // hovering lists that day's events. Markers shrink when days are narrow (long periods).
  const rows = new Map();   // row -> Map(index -> [markers])
  for (const m of markers) {
    const i = markerIndex(labels, m.date);
    if (i < 0) continue;
    const r = m.row || 0;
    if (!rows.has(r)) rows.set(r, new Map());
    const g = rows.get(r);
    if (!g.has(i)) g.set(i, []);
    g.get(i).push(m);
  }
  const rowIds = [...rows.keys()].sort((a, b) => a - b);
  const markerGroups = new Map();   // dataset label -> Map(index -> [markers])
  const perDay = (container.clientWidth || 600) / Math.max(1, candles.length);
  const radius = Math.max(2.5, Math.min(5, perDay * 0.45));
  rowIds.forEach((r) => {
    const g = rows.get(r), label = `events:${r}`;
    markerGroups.set(label, g);
    const shape = [...g.values()][0][0].shape || "circle";
    datasets.push({
      type: "line", label, yAxisID: "y", order: -1, showLine: false,
      data: labels.map((_, i) => (g.has(i) ? 0 : null)),   // y filled in once the axis range is known
      pointStyle: shape, pointRadius: radius, pointHoverRadius: radius + 2, pointBorderWidth: radius > 3 ? 1.5 : 1,
      backgroundColor: cssVar("--ink-2"), borderColor: surface,
      pointBackgroundColor: cssVar("--ink-2"), pointBorderColor: surface,
    });
  });
  const hasVolume = candles.some((c) => c[5] != null);
  if (hasVolume) {
    datasets.push({
      type: "bar", label: "volume", yAxisID: "volume", order: 3,
      data: candles.map((c) => c[5]),
      backgroundColor: colors.map((c) => withAlpha(c, 0.45)), borderWidth: 0,
      barPercentage: 0.75, categoryPercentage: 1,
    });
  }
  const opts = baseOptions(yFormat, (items) => (items.length ? fmtDayY(dayMs(labels[items[0].dataIndex])) : ""),
    (item) => {
      if (item.dataset.label === "body") {
        const [, o, h, l, c, v] = candles[item.dataIndex];
        const prev = item.dataIndex > 0 ? candles[item.dataIndex - 1][4] : null;
        const chg = prev ? ` (${c >= prev ? "▲ +" : "▼ −"}${Math.abs((c / prev - 1) * 100).toFixed(2)}%)` : "";
        const out = [` Open ${yFormat(o)}`, ` High ${yFormat(h)}`, ` Low ${yFormat(l)}`, ` Close ${yFormat(c)}${chg}`];
        if (v != null) out.push(` Volume ${compact(v)}`);
        return out;
      }
      if (markerGroups.has(item.dataset.label)) {
        const ms = markerGroups.get(item.dataset.label).get(item.dataIndex) || [];
        return ms.map((m) => ` ${m.symbol || "•"} ${m.date !== labels[item.dataIndex] ? `(${fmtDay(dayMs(m.date))}) ` : ""}` +
          `${m.title.length > 90 ? `${m.title.slice(0, 88)}…` : m.title}`);
      }
      return item.parsed.y == null ? "" : ` ${item.dataset.label}: ${yFormat(item.parsed.y)}`;
    });
  opts.interaction = { mode: "index", intersect: false };
  opts.plugins.tooltip.filter = (item) => !["wick", "volume"].includes(item.dataset.label) && item.parsed.y != null;
  const rank = (l) => (l === "body" ? 0 : l.startsWith("events:") ? 2 : 1);
  opts.plugins.tooltip.itemSort = (a, b) => rank(a.dataset.label) - rank(b.dataset.label);
  // Fit the axis to the visible prices + averages with a small margin (Chart.js' default "nice"
  // bounds can round a wide range down to 0, which squashes the candles).
  const vis = [...candles.flatMap((c) => [c[2], c[3]]), ...lines.flatMap((l) => l.values)].filter((v) => v != null);
  const yLo = Math.min(...vis), yHi = Math.max(...vis), pad = (yHi - yLo || yHi * 0.01 || 1) * 0.04;
  opts.scales.y.beginAtZero = false;
  opts.scales.y.min = yLo - pad;
  // Headroom for the marker rows: the top row is highest.
  opts.scales.y.max = yHi + pad * (rowIds.length ? 2.5 + rowIds.length * 1.6 : 1);
  rowIds.forEach((r, k) => {
    const y = yHi + pad * (2 + (rowIds.length - 1 - k) * 1.6);
    const ds = datasets.find((d) => d.label === `events:${r}`);
    ds.data = ds.data.map((v) => (v == null ? null : y));
  });
  opts.scales.y.ticks.includeBounds = false;   // label round values only, not the odd padded edges
  opts.scales.y.ticks.maxTicksLimit = 7;
  if (hasVolume) {
    // Separate pane under the price chart (stacked scales), not a second axis over the candles.
    opts.scales.y.stack = "panes";
    opts.scales.y.stackWeight = 4;
    // Chart.js stacks panes bottom-up in the order the scales are defined: volume first = bottom pane.
    opts.scales = {
      volume: {
        type: "linear", position: "left", stack: "panes", stackWeight: 1, offset: true, beginAtZero: true,
        ticks: { color: cssVar("--muted"), font: { size: 10 }, maxTicksLimit: 2, callback: (v) => compact(v) },
        grid: { color: cssVar("--grid") }, border: { display: false },
      },
      ...opts.scales,
    };
  }
  opts.scales.x = {
    type: "category",
    ticks: {
      color: cssVar("--muted"), font: { size: 11 }, maxRotation: 0, autoSkip: true, maxTicksLimit: 8,
      callback: (v, i) => fmtDay(dayMs(labels[i])),
    },
    grid: { display: false }, border: { color: cssVar("--axis") },
  };
  return new window.Chart(canvas, { data: { labels, datasets }, options: opts });
}

/** "#2a78d6" + 0.45 -> "rgba(42,120,214,0.45)" (other colour formats are returned unchanged). */
export function withAlpha(color, a) {
  const m = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return color;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

const COMPACT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
export const compact = (v) => (v == null ? "—" : COMPACT.format(v));

/** Tiny inline SVG trend line (no axes). */
export function sparkline(points, color, { width = 96, height = 26 } = {}) {
  const W = width, H = height, P = 2;
  const vals = (points || []).map((p) => p[1]).filter((v) => v != null);
  if (vals.length < 2) return el("span", { class: "muted" }, "—");
  const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
  const xy = vals.map((v, i) => `${(P + (i / (vals.length - 1)) * (W - 2 * P)).toFixed(1)},${(H - P - ((v - lo) / span) * (H - 2 * P)).toFixed(1)}`);
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("width", W);
  svg.setAttribute("height", H);
  svg.setAttribute("class", "spark");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `trend from ${vals[0]} to ${vals[vals.length - 1]}`);
  const line = document.createElementNS(ns, "polyline");
  line.setAttribute("points", xy.join(" "));
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", color);
  line.setAttribute("stroke-width", "1.5");
  line.setAttribute("stroke-linejoin", "round");
  const dot = document.createElementNS(ns, "circle");
  const [lx, ly] = xy[xy.length - 1].split(",");
  dot.setAttribute("cx", lx); dot.setAttribute("cy", ly); dot.setAttribute("r", "2"); dot.setAttribute("fill", color);
  svg.append(line, dot);
  return svg;
}

export function legend(series) {
  return el("div", { class: "legend" }, series.map((s) =>
    el("span", {}, el("span", { class: s.dashed ? "sw dash" : "sw", style: { borderTopColor: s.color } }), s.label)));
}
