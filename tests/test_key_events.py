import json
from datetime import date
from types import SimpleNamespace

import pytest

from collector.core import CollectError
from collector.sources import key_events as ke
from conftest import FakeResponse, fixture_bytes


def _text(name):
    return fixture_bytes(name).decode("utf-8")


# ------------------------------------------------------------------ Fed

def test_parse_statement_new_wording():
    e = ke.parse_statement(_text("fomc_20261028.html"), "20261028")
    assert e["date"] == "2026-10-28" and e["category"] == "fed" and e["action"] == "hold"
    assert e["title"] == "Fed holds rates at 3.75–4%" and e["range"] == [3.75, 4.0] and e["change_bp"] == 0
    assert e["detail"] == "vote 10–2; dissent: Lisa D. Cook, Beth M. Hammack (preferred a 25 bp hike)"
    assert e["url"].endswith("/monetary20261028a.htm")


def test_parse_statement_older_wording_and_unicode_hyphen():
    # "3-1/2 to 3‑3/4 percent" uses a non-breaking hyphen; votes are listed, not counted.
    e = ke.parse_statement(_text("fomc_20251210.html"), "20251210")
    assert e["title"] == "Fed cuts rates 25 bp to 3.5–3.75%" and e["change_bp"] == -25
    assert e["detail"] == ("vote 9–3; dissent: Stephen I. Miran (preferred a 50 bp cut); "
                           "dissent: Austan D. Goolsbee, Jeffrey R. Schmid (preferred no change)")


def test_parse_statement_hike_and_missing_sentence():
    html = ("<p>approved the following statement for release by a 12 - 0 vote: The Committee decided to raise "
            "the target range for the federal funds rate by 1/2 percentage point to 4-1/4 to 4-1/2 percent.</p>")
    e = ke.parse_statement(html, "20270317")
    assert e["title"] == "Fed raises rates 50 bp to 4.25–4.5%" and e["detail"] == "vote 12–0"
    with pytest.raises(CollectError, match="decision sentence"):
        ke.parse_statement("<p>Minutes of the meeting</p>", "20270101")


def test_fed_decisions_reuses_parsed_and_skips_one_bad(monkeypatch):
    calls, warnings = [], []

    def fake(url, **kw):
        calls.append(url)
        if "fomccalendars" in url:
            return SimpleNamespace(text=_text("fomc_calendar.html"))
        if "20260729" in url:
            return SimpleNamespace(content=b"<p>page moved</p>")
        name = "fomc_20261028.html" if "20261028" in url else "fomc_20251210.html"
        return SimpleNamespace(content=fixture_bytes(name))

    monkeypatch.setattr(ke, "http_get", fake)
    old = {"20260617": {"date": "2026-06-17", "title": "cached", "category": "fed", "source": "Federal Reserve"}}
    out = ke.fed_decisions(date(2026, 6, 1), old, warnings.append, sleep=lambda s: None)
    assert [e["date"] for e in out] == ["2026-06-17", "2026-09-16", "2026-10-28"]
    assert out[0]["title"] == "cached"                              # not fetched again
    assert not any("20260617" in u for u in calls)
    assert len(warnings) == 1 and "20260729" in warnings[0]          # one bad statement: skipped, not fatal


# ------------------------------------------------------------------ Wikipedia

def test_parse_year_page_us_and_my():
    us = ke.parse_year_page(_text("wiki_2026_in_the_United_States.html"), 2026, "2026 in the United States")
    assert len(us) > 50 and us[0]["date"] == "2026-10-01"
    assert all(e["date"].startswith(("2026-10", "2026-11")) for e in us)
    assert any(e["title"].startswith("The US imposes sanctions on Hamas' financing network") for e in us)
    assert not any("[" in e["title"] for e in us)                     # citation markers stripped
    my = ke.parse_year_page(_text("wiki_2026_in_Malaysia.html"), 2026, "2026 in Malaysia")
    assert [(e["date"], e["end"]) for e in my] == [
        ("2026-11-10", None), ("2026-11-14", None), ("2026-11-25", None),
        ("2026-12-12", None), ("2026-12-12", "2026-12-19"), ("2026-12-13", None)]
    assert my[1]["title"] == "2026 Malacca state election."
    assert my[1]["url"] == "https://en.wikipedia.org/wiki/2026_Malacca_state_election"
    with pytest.raises(CollectError, match="no Events section"):
        ke.parse_year_page("<div>nothing</div>", 2026, "x")


def test_date_prefix_forms():
    assert ke._date_prefix("November 3 – Midterms", None)[:4] == (11, 3, None, None)
    assert ke._date_prefix("14 November – Malacca", None)[:4] == (11, 14, None, None)
    assert ke._date_prefix("12–19 December – Games", None)[:4] == (12, 12, 12, 19)
    assert ke._date_prefix("30 November – 2 December – Summit", None)[:4] == (11, 30, 12, 2)
    assert ke._date_prefix("Unknown date – x", None) is None


def test_categorize_first_match_wins_and_exclude():
    items = [{"date": "2026-01-01", "title": t} for t in
             ["Trump imposes tariffs on steel", "US strikes on Iran resume", "Tariff war escalates",
              "Senator dies", "A parade is postponed"]]
    cats = [{"id": "policy", "match": [r"\btariffs?\b"]}, {"id": "event", "match": [r"\bwar\b", r"\bstrikes on\b"]}]
    got = ke.categorize(items, cats, [r"\bdies\b"])
    assert [(g["title"], g["category"]) for g in got] == [
        ("Trump imposes tariffs on steel", "policy"), ("US strikes on Iran resume", "event"),
        ("Tariff war escalates", "policy")]
    every = ke.categorize(items, [{"id": "my"}], [])                 # no rules: takes everything
    assert len(every) == 5


# ------------------------------------------------------------------ collect

def _wiki_response(title):
    name = "wiki_2026_in_Malaysia.html" if "Malaysia" in title else "wiki_2026_in_the_United_States.html"
    return FakeResponse(json.dumps({"parse": {"text": _text(name)}}).encode())


def test_collect_us(monkeypatch, ctx):
    def fake(url, params=None, **kw):
        if "wikipedia" in url:
            if params["page"].startswith("2026"):
                return _wiki_response(params["page"])
            return FakeResponse(json.dumps({"error": {"info": "missing title"}}).encode())
        if "fomccalendars" in url:
            return SimpleNamespace(text=_text("fomc_calendar.html"))
        return SimpleNamespace(content=fixture_bytes("fomc_20261028.html"))

    monkeypatch.setattr(ke, "http_get", fake)
    monkeypatch.setattr(ke.time, "sleep", lambda s: None)
    c = ctx({"days": 365, "ahead_days": 60, "fed": True, "wikipedia": {"page": "{year} in the United States"},
             "categories": [{"id": "policy", "label": "Policy", "match": [r"\bsanctions?\b"]},
                            {"id": "event", "label": "Event", "match": [r"\bmidterm"], "chart": False}],
             "events": [{"date": "2026-11-20", "title": "My own marker", "category": "event"}]})
    monkeypatch.setattr(c, "today", lambda: date(2026, 11, 28))
    d = ke.collect(c)
    assert [x["id"] for x in d["categories"]] == ["fed", "policy", "event"]
    cats = {e["category"] for e in d["events"]}
    assert cats == {"fed", "policy", "event"}
    dates = [e["date"] for e in d["events"]]
    assert dates == sorted(dates)
    assert all(e["chart"] == (e["category"] in ("fed", "policy")) for e in d["events"])
    assert any(e["title"] == "My own marker" and e["source"] == "config" for e in d["events"])
    assert any("2025 in the United States" in w for w in c.warnings)     # last year's page: warned, not fatal

    # Wikipedia down: keep last run's Wikipedia items (stale); Fed still fresh
    monkeypatch.setattr(ke, "fetch_year_page", lambda *a: (_ for _ in ()).throw(CollectError("HTTP 503")))
    c2 = ctx(c.options, previous=d)
    monkeypatch.setattr(c2, "today", lambda: date(2026, 11, 28))
    d2 = ke.collect(c2)
    wiki = [e for e in d2["events"] if e["source"] == "Wikipedia"]
    assert wiki and all(e.get("stale") for e in wiki)
    assert any("Wikipedia" in w for w in c2.warnings)


def test_collect_validation(ctx):
    with pytest.raises(CollectError, match="unique id"):
        ke.collect(ctx({"categories": [{"id": "a"}, {"id": "a"}]}))
    with pytest.raises(CollectError, match="bad pattern"):
        ke.collect(ctx({"categories": [{"id": "a", "match": ["("]}]}))
    with pytest.raises(CollectError, match=r"\{year\}"):
        ke.collect(ctx({"wikipedia": {"page": "2026 in Malaysia"}, "categories": [{"id": "a"}]}))
    with pytest.raises(CollectError, match="date"):
        ke.collect(ctx({"events": [{"title": "no date"}]}))
