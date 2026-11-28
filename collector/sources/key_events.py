"""Key events timeline: Fed rate decisions, U.S. policy decisions and events, or a country's key events.

Sources
  fed:       FOMC statements (federalreserve.gov): every rate decision with the new target range,
             the vote and dissents. Statement links come from the FOMC calendar page.
  wikipedia: the "<year> in <country>" article's Events section (editor-curated, dated, cited),
             e.g. "2026 in the United States", "2026 in Malaysia". Each item can be sorted into
             categories by regex rules; items matching no rule are dropped unless a category has
             no rules (then it takes everything left over).
  events:    your own dated events from the config.

options:
  days: 365                    # look back this far (the chart uses up to 1 year)
  ahead_days: 60               # and show scheduled items this far ahead
  fed: true
  wikipedia: {page: "{year} in the United States"}   # or "{year} in Malaysia"
  categories:                  # in priority order; an item goes to the first match
    - {id: policy, label: Policy, match: ['tariff', 'executive order']}
    - {id: event, label: Event, match: ['war', 'election']}
  exclude: ['\\bdies\\b']      # drop items matching any of these
  events:                      # your own
    - {date: 2026-12-01, title: Something, category: event, url: https://...}
  chart: true                  # offer these events (fed + categories with chart: true) to the candle chart

Each event: {date, end, title, category, url, detail, source, chart}. Kept from the last good run when a
source fails.
"""
from __future__ import annotations

import html as htmlmod
import re
import time
from datetime import date, datetime, timedelta

from bs4 import BeautifulSoup

from ..core import CollectError, Context, clean_text, http_get
from . import source

FOMC_CAL = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"
FED_BASE = "https://www.federalreserve.gov"
STATEMENT_RE = re.compile(r"/newsevents/pressreleases/monetary(\d{8})a\.htm")
WIKI_API = "https://en.wikipedia.org/w/api.php"
WIKI_PAGE = "https://en.wikipedia.org/wiki/{}"

MONTHS = {m: i for i, m in enumerate(
    ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october",
     "november", "december"], 1)}
_FRAC = {"1/4": 0.25, "1/2": 0.5, "3/4": 0.75}


# ---------------------------------------------------------------- Fed

def _num(text: str) -> float:
    """'3-3/4' -> 3.75, '4' -> 4.0, '1/4' -> 0.25"""
    text = text.strip()
    if text in _FRAC:
        return _FRAC[text]
    m = re.fullmatch(r"(\d+)(?:-(\d/\d))?", text)
    if not m:
        raise ValueError(text)
    return int(m.group(1)) + (_FRAC[m.group(2)] if m.group(2) else 0)


_NAME = r"[A-Z][a-zA-Z'-]+(?: [A-Z]\.)?(?: [A-Z][a-zA-Z'-]+)+"


def _preference(text: str) -> str | None:
    """'to lower the target range ... by 1/2 percentage point' -> 'a 50 bp cut'; 'no change ...' -> 'no change'."""
    if re.match(r"no change", text):
        return "no change"
    m = re.match(r"to (raise|lower|increase|reduce) .*?by ([\d/-]+) percentage point", text)
    if m:
        bp = round(_num(m.group(2)) * 100)
        return f"a {bp} bp {'hike' if m.group(1) in ('raise', 'increase') else 'cut'}"
    return None


def parse_votes(text: str) -> dict:
    """Vote count and dissents from statement text (both the 'by a 9 - 3 vote' and the older 'Voting for ...'
    wording). dissents: [([names], preference)]"""
    dissents = []
    m = re.search(r"Voting against (?:the|this) (?:monetary policy )?action (?:were|was) (.+?)"
                  r"(?:\s+For media inquiries|\s+Implementation Note|$)", text)
    if m:
        for group in re.split(r";\s*(?:and\s+)?", m.group(1).strip().rstrip(".")):
            names_part, _, pref = group.partition(", who preferred ")
            if not pref:
                names_part, _, pref = group.partition(" who preferred ")
            names = re.findall(_NAME, names_part)
            if names:
                dissents.append((names, _preference(pref) if pref else None))
    against = sum(len(n) for n, _ in dissents)
    v = re.search(r"by a (\d+)\s*-\s*(\d+) vote", text)
    if v:
        n_for, n_against = int(v.group(1)), int(v.group(2))
    else:
        f = re.search(r"Voting for (?:the|this) (?:monetary policy )?action (?:were|was) (.+?)\.\s+(?:Voting against|For media|"
                      r"Implementation|$)", text)
        n_for = len([x for x in re.split(r";\s*(?:and\s+)?", f.group(1)) if x.strip()]) if f else None
        n_against = against
    return {"for": n_for, "against": n_against, "dissents": dissents}


def statement_links(html: str) -> list[str]:
    """FOMC statement dates (YYYYMMDD), oldest first."""
    return sorted(set(STATEMENT_RE.findall(html)))


def parse_statement(html: str, ymd: str) -> dict:
    """The decision in an FOMC statement: action, new target range, vote, dissents."""
    text = clean_text(BeautifulSoup(html, "html.parser").get_text(" ", strip=True))
    text = re.sub("[‐‑‒–—−]", "-", text)   # hyphen look-alikes (3‑3/4)
    m = re.search(r"decided to (maintain|raise|lower|reduce|increase)\s+the target range for the federal funds rate"
                  r"(?:\s+by\s+([\d/-]+)\s+percentage points?)?\s+(?:at|to)\s+([\d/-]+)\s+to\s+([\d/-]+)\s+percent", text)
    if not m:
        raise CollectError(f"FOMC statement {ymd}: decision sentence not found")
    verb, by, lo, hi = m.groups()
    action = {"maintain": "hold", "raise": "hike", "increase": "hike", "lower": "cut", "reduce": "cut"}[verb]
    lo_v, hi_v = _num(lo), _num(hi)
    bp = round(_num(by) * 100) if by else 0
    votes = parse_votes(text)
    d = datetime.strptime(ymd, "%Y%m%d").date()
    rng = f"{lo_v:g}–{hi_v:g}%"
    title = {"hold": f"Fed holds rates at {rng}",
             "hike": f"Fed raises rates {bp} bp to {rng}",
             "cut": f"Fed cuts rates {bp} bp to {rng}"}[action]
    detail = []
    if votes["for"] is not None:
        detail.append(f"vote {votes['for']}–{votes['against']}")
    for names, pref in votes["dissents"]:
        detail.append(f"dissent: {', '.join(names)}" + (f" (preferred {pref})" if pref else ""))
    return {"date": d.isoformat(), "end": None, "title": title, "category": "fed", "action": action,
            "range": [lo_v, hi_v], "change_bp": {"hold": 0, "hike": bp, "cut": -bp}[action],
            "detail": "; ".join(detail) or None, "url": f"{FED_BASE}/newsevents/pressreleases/monetary{ymd}a.htm",
            "source": "Federal Reserve"}


def fed_decisions(since: date, previous: dict[str, dict], warn=lambda m: None, sleep=time.sleep) -> list[dict]:
    """Decisions since a date. Statements already parsed last time are reused (they never change);
    one statement that can't be read is skipped with a warning."""
    links = statement_links(http_get(FOMC_CAL, browser=True).text)
    if not links:
        raise CollectError("FOMC calendar: no statement links found")
    out = []
    for ymd in links:
        day = datetime.strptime(ymd, "%Y%m%d").date()
        if day < since:
            continue
        if ymd in previous:
            out.append(previous[ymd])
            continue
        if out:
            sleep(0.3)
        try:
            r = http_get(f"{FED_BASE}/newsevents/pressreleases/monetary{ymd}a.htm", browser=True)
            out.append(parse_statement(r.content.decode("utf-8", "replace"), ymd))
        except CollectError as e:
            warn(str(e))
    if not out and any(datetime.strptime(x, "%Y%m%d").date() >= since for x in links):
        raise CollectError("no FOMC statement could be read")
    return out


# ---------------------------------------------------------------- Wikipedia "<year> in <country>"

_CITE_RE = re.compile(r"\s*\[\s*(?:\d+|[a-z]|note \d+|citation needed)\s*\]")
_US_DAY = re.compile(r"^(January|February|March|April|May|June|July|August|September|October|November|December)"
                     r"\s+(\d{1,2})(?:\s*[–-]\s*(?:(January|February|March|April|May|June|July|August|September|"
                     r"October|November|December)\s+)?(\d{1,2}))?\b\s*[–:-]?\s*", re.I)
_INTL_DAY = re.compile(r"^(\d{1,2})(?:\s*[–-]\s*(\d{1,2}))?\s+(January|February|March|April|May|June|July|August|"
                       r"September|October|November|December)(?:\s*[–-]\s*(\d{1,2})\s+(January|February|March|April|"
                       r"May|June|July|August|September|October|November|December))?\s*[–:-]?\s*", re.I)


def _clean(text: str) -> str:
    return re.sub(r"\s+([,.;:!?)])", r"\1", _CITE_RE.sub("", clean_text(text))).strip(" –-")


def _date_prefix(text: str, month_hint: int | None):
    """Leading date of an item: 'November 3 ...', '3 November – ...', '12–19 December – ...'. Returns
    (start_month, start_day, end_month, end_day, rest) or None."""
    m = _US_DAY.match(text)
    if m:
        mo = MONTHS[m.group(1).lower()]
        d2 = int(m.group(4)) if m.group(4) else None
        mo2 = MONTHS[m.group(3).lower()] if m.group(3) else mo
        return mo, int(m.group(2)), (mo2 if d2 else None), d2, text[m.end():]
    m = _INTL_DAY.match(text)
    if m:
        mo = MONTHS[m.group(3).lower()]
        if m.group(4):
            return mo, int(m.group(1)), MONTHS[m.group(5).lower()], int(m.group(4)), text[m.end():]
        if m.group(2):
            return mo, int(m.group(1)), mo, int(m.group(2)), text[m.end():]
        return mo, int(m.group(1)), None, None, text[m.end():]
    return None


def _own_text(li) -> str:
    """Text of a list item without its nested lists."""
    parts = []
    for c in li.children:
        if getattr(c, "name", None) in ("ul", "ol"):
            continue
        parts.append(c.get_text() if hasattr(c, "get_text") else str(c))
    return "".join(parts)            # HTML text carries its own spaces ("U.S." split across a link stays "U.S.")


def _first_link(li) -> str | None:
    """The first Wikipedia article linked in the item's own text (not in nested lists)."""
    for c in li.children:
        if getattr(c, "name", None) in ("ul", "ol") or not hasattr(c, "find_all"):
            continue
        for a in ([c] if c.name == "a" else []) + c.find_all("a", href=True):
            href = a.get("href") or ""
            if href.startswith("/wiki/") and ":" not in href[6:]:
                return "https://en.wikipedia.org" + href.split("#")[0]
    return None


def parse_year_page(html: str, year: int, page_title: str) -> list[dict]:
    """Dated items from the Events section of a '<year> in <country>' article."""
    soup = BeautifulSoup(html, "html.parser")
    anchor = soup.find(id="Events")
    if not anchor:
        raise CollectError(f"{page_title}: no Events section")
    start = anchor.find_parent("div", class_="mw-heading") or anchor.find_parent(["h2"]) or anchor
    out = []
    month_hint = None
    for node in start.find_next_siblings():
        cls = node.get("class") or []
        if node.name == "h2" or "mw-heading2" in cls:
            break                                        # end of Events
        if node.name == "h3" or "mw-heading3" in cls:
            h = node.find(["h3"]) or node            # 'November [ edit | edit source ]' -> 'november'
            month_hint = MONTHS.get(re.split(r"\s*\[", h.get_text(" ", strip=True))[0].strip().lower())
            continue
        if node.name not in ("ul", "ol"):
            continue
        for li in node.find_all("li", recursive=False):
            own = _clean(_own_text(li))
            pre = _date_prefix(own, month_hint)
            nested = li.find(["ul", "ol"])
            if pre is None:
                if month_hint is None:
                    continue
                continue                                 # undated item (e.g. "Unknown date")
            mo, dd, mo2, dd2, rest = pre
            items = [(c, _clean(_own_text(c))) for c in nested.find_all("li", recursive=False)] if nested else []
            if rest.strip():
                items.insert(0, (li, rest))
            for el, text in items:
                if len(text) < 8:
                    continue
                try:
                    d = date(year, mo, dd)
                    end = date(year if mo2 >= mo else year + 1, mo2, dd2).isoformat() if dd2 else None
                except ValueError:
                    continue
                out.append({"date": d.isoformat(), "end": end, "title": text,
                            "url": _first_link(el) or WIKI_PAGE.format(page_title.replace(" ", "_")),
                            "source": "Wikipedia"})
    if not out:
        raise CollectError(f"{page_title}: no dated events found")
    return out


def fetch_year_page(page_tpl: str, year: int) -> list[dict]:
    title = page_tpl.format(year=year)
    r = http_get(WIKI_API, params={"action": "parse", "page": title, "prop": "text", "format": "json",
                                   "formatversion": 2, "redirects": 1})
    j = r.json()
    if "error" in j:
        raise CollectError(f"Wikipedia {title}: {j['error'].get('info', 'error')}")
    return parse_year_page(j["parse"]["text"], year, title)


def categorize(items: list[dict], categories: list[dict], exclude: list[str]) -> list[dict]:
    rules = [(c, [re.compile(p, re.I) for p in c.get("match") or []]) for c in categories]
    excl = [re.compile(p, re.I) for p in exclude or []]
    out = []
    for it in items:
        if any(x.search(it["title"]) for x in excl):
            continue
        for c, pats in rules:
            if not pats or any(p.search(it["title"]) for p in pats):
                out.append({**it, "category": c["id"]})
                break
    return out


# ---------------------------------------------------------------- collect

def _custom(events, since: date, until: date) -> list[dict]:
    out = []
    for e in events or []:
        try:
            d = date.fromisoformat(str(e["date"]))
        except (KeyError, ValueError):
            raise CollectError(f"events: every event needs date: YYYY-MM-DD (got {e!r})")
        if not e.get("title"):
            raise CollectError(f"events: event on {d} needs a title")
        if since <= d <= until:
            out.append({"date": d.isoformat(), "end": str(e["end"]) if e.get("end") else None, "title": str(e["title"]),
                        "category": str(e.get("category") or "event"), "url": e.get("url"), "detail": e.get("note"),
                        "source": "config"})
    return out


@source("key_events", view="events")
def collect(ctx: Context) -> dict:
    o = ctx.options
    today = ctx.today()
    days, ahead = int(o.get("days", 365)), int(o.get("ahead_days", 60))
    since, until = today - timedelta(days=days), today + timedelta(days=ahead)
    cats = [dict(c) for c in o.get("categories") or []]
    if o.get("fed"):
        cats = [c for c in cats if c.get("id") != "fed"]
    ids = [c.get("id") for c in cats]
    if not all(isinstance(i, str) and i for i in ids) or len(set(ids)) != len(ids):
        raise CollectError("every category needs a unique id")
    for c in cats:
        for p in c.get("match") or []:
            try:
                re.compile(p)
            except re.error as e:
                raise CollectError(f"category {c['id']}: bad pattern {p!r}: {e}")
    prev = ctx.previous or {}
    prev_by_src: dict[str, list] = {}
    for e in prev.get("events", []):
        prev_by_src.setdefault(e.get("source"), []).append(e)

    events, ok = [], 0
    legend = []
    if o.get("fed"):
        legend.append({"id": "fed", "label": o.get("fed_label", "Fed"), "chart": True})
        try:
            old = {re.sub(r"\D", "", e["url"].rsplit("monetary", 1)[-1])[:8]: e for e in prev_by_src.get("Federal Reserve", [])}
            events += fed_decisions(since, old, ctx.warn)
            ok += 1
        except Exception as e:  # noqa: BLE001
            ctx.warn(f"Fed decisions: {e}")
            events += [{**x, "stale": True} for x in prev_by_src.get("Federal Reserve", [])]
    for c in cats:
        legend.append({"id": c["id"], "label": c.get("label") or c["id"], "chart": bool(c.get("chart", True))})

    wiki = o.get("wikipedia")
    if wiki:
        page = str(wiki.get("page") if isinstance(wiki, dict) else wiki)
        if "{year}" not in page:
            raise CollectError("wikipedia.page needs {year}, e.g. '{year} in Malaysia'")
        try:
            items = []
            for y in sorted({since.year, today.year, until.year}):
                try:
                    items += fetch_year_page(page, y)
                except CollectError as e:
                    if y == today.year:
                        raise
                    if y < today.year:
                        ctx.warn(str(e))           # last year's page missing is worth knowing; next year's isn't
            items = [i for i in items if since.isoformat() <= i["date"] <= until.isoformat()]
            events += categorize(items, cats, o.get("exclude") or [])
            ok += 1
        except Exception as e:  # noqa: BLE001
            ctx.warn(f"Wikipedia: {e}")
            events += [{**x, "stale": True} for x in prev_by_src.get("Wikipedia", [])]

    custom = _custom(o.get("events"), since, until)
    events += custom
    if not ok and not custom:
        raise CollectError("; ".join(ctx.warnings) or "no sources configured")

    chart_cats = {c["id"] for c in legend if c["chart"]} if o.get("chart", True) else set()
    seen, out = set(), []
    for e in sorted(events, key=lambda e: (e["date"], e.get("category") != "fed")):
        key = (e["date"], e["title"][:60].lower())
        if key in seen:
            continue
        seen.add(key)
        e["chart"] = e.get("category") in chart_cats
        out.append(e)
    return {"as_of": today.isoformat(), "days": days, "categories": legend, "events": out}
