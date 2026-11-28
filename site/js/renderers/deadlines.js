// Conference paper deadlines, soonest first.
// data: {items: [{name, description, rank, year, deadline (UTC ISO), deadline_local, abstract, abstract_local, comment,
//                 tz, link, conf_date, place, estimated, based_on, source, stale}]}
import { el, safeUrl } from "../util.js";

const DAY = 86400000;
const dms = (d) => { const [y, m, dd] = d.split("-").map(Number); return Date.UTC(y, m - 1, dd); };
const fmt = (d, o) => new Date(dms(d)).toLocaleDateString(undefined, { timeZone: "UTC", ...o });

/** "in 12 days" / "tomorrow" / "in 9 h" / "closed", from a UTC deadline. */
export function timeLeft(isoUtc, now = Date.now()) {
  const ms = Date.parse(isoUtc) - now;
  if (Number.isNaN(ms)) return "";
  if (ms <= 0) return "closed";
  if (ms < DAY) return `in ${Math.max(1, Math.round(ms / 3600e3))} h`;
  const d = Math.floor(ms / DAY);
  if (d === 1) return "tomorrow";
  if (d < 60) return `in ${d} days`;
  return `in ${Math.round(d / 30.4)} months`;
}

export function render(body, data) {
  const items = data.items || [];
  if (!items.length) {
    body.append(el("p", { class: "muted" }, "No deadlines."));
    return;
  }
  const now = Date.now();
  const rows = items.map((r) => {
    const url = safeUrl(r.link);
    const days = (Date.parse(r.deadline) - now) / DAY;
    const name = url ? el("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, r.name) : r.name;
    const rank = r.rank && (r.rank.core || r.rank.ccf)
      ? el("span", { class: "tag", title: "CORE / CCF ranking" }, [r.rank.core && `CORE ${r.rank.core}`, r.rank.ccf && `CCF ${r.rank.ccf}`].filter(Boolean).join(" · "))
      : null;
    const when = r.estimated
      ? el("span", {}, `~${fmt(r.deadline_local, { month: "short", year: "numeric" })}`, el("span", { class: "tag" }, "est."))
      : el("strong", {}, fmt(r.deadline_local, { month: "short", day: "numeric", year: "numeric" }));
    const sub = r.estimated
      ? `call not out yet · last year ${fmt(r.based_on || r.deadline_local, { month: "short", day: "numeric", year: "numeric" })}`
      : [r.abstract_local ? `abstract ${fmt(r.abstract_local, { month: "short", day: "numeric" })}` : null, r.tz,
         r.comment].filter(Boolean).join(" · ");
    return el("tr", { class: !r.estimated && days <= 14 ? "dl-soon" : r.estimated ? "dl-est" : "" },
      el("td", {}, name, rank, r.stale ? el("span", { class: "tag" }, "stale") : null,
        r.description ? el("span", { class: "sub" }, r.description) : null),
      el("td", {}, when, el("span", { class: "sub" }, sub)),
      el("td", { class: "dl-left" }, r.estimated ? "" : timeLeft(r.deadline, now)),
      el("td", { class: "dl-conf" }, [r.conf_date, r.place].filter(Boolean).join(" · ") || "—"));
  });
  body.append(el("div", { class: "table-wrap" }, el("table", { class: "quotes dl" },
    el("thead", {}, el("tr", {}, el("th", {}, "Conference"), el("th", {}, "Paper deadline"), el("th", {}, ""),
      el("th", {}, "When · where"))),
    el("tbody", {}, rows))));
  body.append(el("p", { class: "muted small" },
    "Deadlines from ccf-deadlines (github.com/ccfddl) and EasyChair calls for papers; AoE = anywhere on Earth (UTC−12). " +
    "est. = next call not published yet, so last year's deadline + 1 year. Always check the conference site."));
}
