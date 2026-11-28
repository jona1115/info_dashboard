// Key events timeline (Fed decisions, policy, events).
// data: {as_of, days, categories: [{id, label, chart}], events: [{date, end, title, category, url, detail, source, stale}]}
import { el, safeUrl } from "../util.js";
import { buttonGroup, uiState } from "../tabs.js";

const PAGE = 25;
const dms = (d) => { const [y, m, dd] = d.split("-").map(Number); return Date.UTC(y, m - 1, dd); };
const fmt = (d, o) => new Date(dms(d)).toLocaleDateString(undefined, { timeZone: "UTC", ...o });

function dateLabel(e) {
  const start = fmt(e.date, { month: "short", day: "numeric" });
  if (!e.end || e.end === e.date) return start;
  return `${start}–${e.end.slice(0, 7) === e.date.slice(0, 7) ? fmt(e.end, { day: "numeric" }) : fmt(e.end, { month: "short", day: "numeric" })}`;
}

/** Today's date (YYYY-MM-DD) in the dashboard's time zone. */
export function todayIn(tz, now = new Date()) {
  return now.toLocaleDateString("en-CA", { timeZone: tz || undefined });
}

/**
 * Split into upcoming (soonest first) and past (newest first). Upcoming = starts after today, or a date
 * range still running; a one-day item dated today has happened (or is happening) and counts as past.
 */
export function splitEvents(events, today) {
  const isUp = (e) => e.date > today || (e.end != null && e.end >= today);
  const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  return {
    upcoming: events.filter(isUp).sort(byDate),
    past: events.filter((e) => !isUp(e)).sort((a, b) => byDate(b, a)),
  };
}

function row(e, label) {   // label null: one category only, so no tag
  const url = safeUrl(e.url);
  return el("li", { class: e.category === "fed" ? "ev-fed" : "" },
    el("span", { class: "ev-date num" }, dateLabel(e)),
    el("span", { class: "ev-what" },
      url ? el("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, e.title) : e.title,
      e.detail ? el("span", { class: "sub" }, e.detail) : null),
    el("span", { class: "ev-tag" }, label ? el("span", { class: "tag" }, label) : null,
      e.stale ? el("span", { class: "tag" }, "stale") : null));
}

export function render(body, data, widget, site) {
  const cats = data.categories || [];
  const many = new Set((data.events || []).map((e) => e.category)).size > 1;
  const label = (id) => (many ? (cats.find((c) => c.id === id) || {}).label || id : null);
  const all = data.events || [];
  if (!all.length) {
    body.append(el("p", { class: "muted" }, "No events in this period."));
    return;
  }
  const state = uiState((widget && widget.id) || "events");
  const present = cats.filter((c) => all.some((e) => e.category === c.id));
  let filter = state.get("filter", "all");
  if (filter !== "all" && !present.some((c) => c.id === filter)) filter = "all";
  let shown = PAGE;
  const list = el("div", { class: "ev-list" });

  const draw = () => {
    list.replaceChildren();
    const events = filter === "all" ? all : all.filter((e) => e.category === filter);
    const { upcoming, past } = splitEvents(events, todayIn(site && site.timezone));
    if (upcoming.length) {
      list.append(el("h3", { class: "ev-month" }, "Coming up"), el("ul", { class: "ev" }, upcoming.map((e) => row(e, label(e.category)))));
    }
    let month = null, ul = null;
    for (const e of past.slice(0, shown)) {
      const m = e.date.slice(0, 7);
      if (m !== month) {
        month = m;
        ul = el("ul", { class: "ev" });
        list.append(el("h3", { class: "ev-month" }, fmt(`${m}-01`, { month: "long", year: "numeric" })), ul);
      }
      ul.append(row(e, label(e.category)));
    }
    if (past.length > shown) {
      const more = el("button", { type: "button", class: "ev-more" }, `Show more (${past.length - shown} older)`);
      more.addEventListener("click", () => { shown += PAGE; draw(); });
      list.append(more);
    }
    if (!upcoming.length && !past.length) list.append(el("p", { class: "muted" }, "Nothing in this category."));
  };

  if (present.length > 1) {
    body.append(el("div", { class: "tab-controls" },
      buttonGroup([{ key: "all", label: "All" }, ...present.map((c) => ({ key: c.id, label: c.label || c.id }))], filter,
        (k) => { filter = k; shown = PAGE; state.set("filter", k); draw(); }, { kind: "seg", label: "Category" })));
  }
  body.append(list);
  draw();

  const srcs = new Set(all.map((e) => e.source));
  const notes = [];
  if (srcs.has("Federal Reserve")) notes.push("Fed decisions from the FOMC statements (federalreserve.gov)");
  if (srcs.has("Wikipedia")) notes.push("events from Wikipedia's year-in-review article (CC BY-SA), filtered by the rules in the config");
  if (srcs.has("config")) notes.push("plus dates added in the config");
  if (notes.length) body.append(el("p", { class: "muted small" }, `${notes.join("; ").replace(/^./, (c) => c.toUpperCase())}.`));
}
