// Tabbed daily candlestick charts with moving averages.
// data: {periods: ["1W", ...], default_period, ma: [20, 50, 200],
//        tabs: [{symbol, label, name, currency, market_time, stale, candles: [[d, o, h, l, c, volume]], ma: {"20": [...]}}]}
import { absTime, candleChart, cssVar, el, seriesColor } from "../util.js";
import { buttonGroup, uiState } from "../tabs.js";
import { loadWidget } from "../widgetdata.js";

// Event line colors by category (palette slots the MA lines don't use); other ids cycle through them.
const EV_COLORS = { fed: "--ev-fed", policy: "--ev-policy", event: "--ev-event" };
const EV_CYCLE = ["--ev-fed", "--ev-policy", "--ev-event"];

export function eventColor(id, cats) {
  return cssVar(EV_COLORS[id] || EV_CYCLE[Math.max(0, cats.findIndex((c) => c.id === id)) % EV_CYCLE.length]);
}

/** Short tag for a Fed decision line: "Fed −25bp", "Fed hold", "Fed +50bp". */
export function fedLabel(e) {
  if (e.change_bp == null && !e.action) return "Fed";
  const bp = Number(e.change_bp) || 0;
  return bp === 0 ? "Fed hold" : `Fed ${bp > 0 ? "+" : "−"}${Math.abs(bp)}bp`;
}

/** Which categories are switched on: saved list, or the old on/off setting (true = all). */
export function enabledCategories(saved, cats) {
  if (saved === true) return cats.map((c) => c.id);
  return Array.isArray(saved) ? saved.filter((id) => cats.some((c) => c.id === id)) : [];
}

const NUM = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const PERIOD_TITLES = {
  "1W": "1 week", "1M": "1 month", "3M": "3 months", "6M": "6 months",
  MTD: "Month to date", YTD: "Year to date", "1Y": "1 year",
};

function addMonths(y, m, d, delta) {
  const t = new Date(Date.UTC(y, m - 1 + delta, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), Math.min(d, last)));
}

/** First date (YYYY-MM-DD) shown for a period, given the last candle's date. Exclusive bound for rolling periods. */
export function periodBounds(lastDate, period) {
  const [y, m, d] = lastDate.split("-").map(Number);
  const isoDay = (dt) => dt.toISOString().slice(0, 10);
  switch (period) {
    case "1W": return { after: isoDay(new Date(Date.UTC(y, m - 1, d - 7))) };
    case "1M": return { after: isoDay(addMonths(y, m, d, -1)) };
    case "3M": return { after: isoDay(addMonths(y, m, d, -3)) };
    case "6M": return { after: isoDay(addMonths(y, m, d, -6)) };
    case "1Y": return { after: isoDay(addMonths(y, m, d, -12)) };
    case "MTD": return { from: `${y}-${String(m).padStart(2, "0")}-01` };
    case "YTD": return { from: `${y}-01-01` };
    default: throw new Error(`unknown period ${period}`);
  }
}

/** Index of the first candle inside the period. */
export function periodStart(candles, period) {
  if (!candles.length) return 0;
  const b = periodBounds(candles[candles.length - 1][0], period);
  const i = candles.findIndex((c) => (b.from ? c[0] >= b.from : c[0] > b.after));
  return i < 0 ? candles.length - 1 : i;
}

function pct(v) {
  if (v == null || !Number.isFinite(v)) return el("span", { class: "muted" }, "—");
  const r = Number(v.toFixed(2));
  return el("span", { class: r > 0 ? "up" : r < 0 ? "down" : "" },
    r === 0 ? "0.00%" : `${r > 0 ? "▲ +" : "▼ −"}${Math.abs(r).toFixed(2)}%`);
}

function money(v, cur) {
  return v == null ? "—" : cur === "USD" || !cur ? `$${NUM.format(v)}` : `${NUM.format(v)} ${cur}`;
}

function drawTab(area, tab, period, data, site, ev, on) {
  if (window.Chart) area.querySelectorAll("canvas").forEach((c) => window.Chart.getChart(c)?.destroy());
  area.replaceChildren();
  const all = tab.candles || [];
  if (!all.length) {
    area.append(el("p", { class: "muted" }, "No price data."));
    return;
  }
  const start = periodStart(all, period);
  const shown = all.slice(start);
  const last = all[all.length - 1];
  const prevClose = all.length > 1 ? all[all.length - 2][4] : null;
  const base = start > 0 ? all[start - 1][4] : shown[0][1];
  const url = `https://finance.yahoo.com/quote/${encodeURIComponent(tab.symbol)}/`;
  const mas = (data.ma || []).map((n, i) => ({
    n, color: seriesColor(i), values: ((tab.ma || {})[String(n)] || []).slice(start),
  }));

  area.append(el("div", { class: "quote" },
    el("a", { href: url, target: "_blank", rel: "noopener noreferrer", class: "price num" }, money(last[4], tab.currency)),
    el("span", { class: "num", title: "vs previous close" }, "Day ", pct(prevClose ? (last[4] / prevClose - 1) * 100 : null)),
    el("span", { class: "num", title: `${PERIOD_TITLES[period]} change` }, `${period} `, pct((last[4] / base - 1) * 100)),
    tab.stale ? el("span", { class: "tag" }, "stale") : null));
  area.append(el("p", { class: "muted small" },
    el("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, tab.name || tab.symbol),
    ` · daily candles, ${PERIOD_TITLES[period].toLowerCase()} (${shown.length} trading days)` +
    (tab.market_time ? ` · last trade ${absTime(tab.market_time, site && site.timezone)}` : "")));

  const cats = ev && ev.ok ? ev.categories : [];
  const label = (id) => (cats.find((c) => c.id === id) || {}).label || id;
  const first = shown[0][0];
  const visible = (ev && ev.ok ? ev.events : [])
    .filter((e) => on.includes(e.category) && e.date >= first)
    .map((e) => ({ date: e.date, title: e.title, kind: label(e.category), category: e.category,
      color: eventColor(e.category, cats), strong: e.category === "fed",
      label: e.category === "fed" ? fedLabel(e) : null }));
  candleChart(area, shown, mas.map((m) => ({ label: `MA${m.n}`, color: m.color, values: m.values })),
    { yFormat: (v) => NUM.format(v), events: visible });

  area.append(el("div", { class: "legend" },
    el("span", {}, el("span", { class: "candle-key up-bg" }), el("span", { class: "candle-key down-bg" }),
      shown.some((c) => c[5] != null) ? "Daily candle and volume (up / down)" : "Daily candle (up / down)"),
    mas.map((m) => {
      const v = m.values[m.values.length - 1];
      const rel = v == null ? "" : last[4] >= v ? " (price above)" : " (price below)";
      return el("span", { title: `${m.n}-day simple moving average of the close` },
        el("span", { class: "sw", style: { borderTopColor: m.color } }),
        `MA${m.n} ${v == null ? "—" : NUM.format(v)}${rel}`);
    }),
    cats.filter((c) => visible.some((e) => e.category === c.id)).map((c) =>
      el("span", { class: "ev-key", title: "Hover near a line for the events" },
        el("span", { class: "sw ev-line", style: { borderTopColor: eventColor(c.id, cats) } }), c.label))));
  if (on.length && ev && ev.ok && !visible.length) {
    area.append(el("p", { class: "muted small" }, "No key events of the selected kinds in this period."));
  }
}

export function render(body, data, widget, site) {
  const tabs = data.tabs || [];
  if (!tabs.length) {
    body.append(el("p", { class: "muted" }, "No data."));
    return;
  }
  const state = uiState(widget.id);
  const periods = data.periods || ["3M"];
  let symbol = state.get("tab", tabs[0].symbol);
  if (!tabs.some((t) => t.symbol === symbol)) symbol = tabs[0].symbol;
  let period = state.get("period", data.default_period || periods[0]);
  if (!periods.includes(period)) period = data.default_period || periods[0];

  const area = el("div", { class: "tab-panel", role: "tabpanel" });
  let ev = null;   // {ok, categories, events} | {error}
  let on = [];     // categories shown on the chart
  const redraw = () => drawTab(area, tabs.find((t) => t.symbol === symbol), period, data, site, ev, on);

  const controls = el("div", { class: "tab-controls" },
    buttonGroup(tabs.map((t) => ({ key: t.symbol, label: t.label || t.symbol, title: t.name })), symbol,
      (k) => { symbol = k; state.set("tab", k); redraw(); }, { kind: "tabs", label: "Ticker" }),
    buttonGroup(periods.map((p) => ({ key: p, label: p, title: PERIOD_TITLES[p] })), period,
      (k) => { period = k; state.set("period", k); redraw(); }, { kind: "seg", label: "Period" }));
  body.append(controls);
  if (data.events_from) {
    // One colored checkbox per event category, filled in once the events widget's data is loaded.
    const bar = el("div", { class: "ev-checks small" }, el("span", { class: "muted" }, "Key U.S. events: loading…"));
    body.append(bar);
    loadWidget(data.events_from).then((w) => {
      const d = (w && w.data) || {};
      ev = { ok: true, categories: d.categories || [], events: (d.events || []).filter((e) => e.chart) };
      const cats = ev.categories.filter((c) => c.chart !== false && ev.events.some((e) => e.category === c.id));
      on = enabledCategories(state.get("events", []), cats);
      bar.replaceChildren(el("span", { class: "ev-title" }, "Key U.S. events:"), ...cats.map((c) => {
        const box = el("input", { type: "checkbox", class: "ev-toggle", "data-cat": c.id });
        box.checked = on.includes(c.id);
        box.addEventListener("change", () => {
          on = cats.map((x) => x.id).filter((id) => (id === c.id ? box.checked : on.includes(id)));
          state.set("events", on);
          redraw();
        });
        return el("label", { class: "ev-check" }, box,
          el("span", { class: "sw ev-line", style: { borderTopColor: eventColor(c.id, ev.categories) } }), c.label);
      }));
      if (!cats.length) bar.replaceChildren(el("span", { class: "muted" }, "No key U.S. events to show."));
      if (on.length) redraw();
    }, (err) => {
      bar.replaceChildren(el("span", { class: "muted" }, `Key U.S. events unavailable: ${err.message || err}`));
    });
  }
  body.append(area);
  redraw();
}
