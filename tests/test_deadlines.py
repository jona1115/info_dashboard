from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from collector.core import CollectError
from collector.sources import deadlines as dl
from conftest import fixture_bytes

UTC = timezone.utc


def _text(name):
    return fixture_bytes(name).decode("utf-8")


def test_tz():
    assert dl._tz("AoE")[0].utcoffset(None) == timedelta(hours=-12)
    assert dl._tz("UTC-7")[0].utcoffset(None) == timedelta(hours=-7)
    assert dl._tz("UTC+8")[0].utcoffset(None) == timedelta(hours=8)
    assert dl._tz("UTC")[0].utcoffset(None) == timedelta(0)
    assert dl._tz("PDT")[1] == "AoE"                       # unknown: AoE, the usual default


def test_parse_ccfddl_fpt():
    info = dl.parse_ccfddl(_text("ccfddl_fpt.yml"))
    assert info["title"] == "FPT" and "Field Programmable Technology" in info["description"]
    d26 = [d for d in info["deadlines"] if d["year"] == 2026]
    conf = next(d for d in d26 if d["comment"] == "Conference track")
    assert conf["deadline"] == datetime(2026, 6, 19, 23, 59, 59, tzinfo=dl.AOE)
    assert conf["abstract"] is None                          # same day as the paper: not shown twice
    assert conf["place"] == "Honolulu, Hawaii, USA" and conf["conf_date"] == "December 8-10, 2026"
    assert any(d["comment"] == "Journal track" for d in d26)


def test_next_deadlines_upcoming_tracks_and_estimate():
    info = dl.parse_ccfddl(_text("ccfddl_fpt.yml"))
    # before the 2026 journal-track deadline: both 2026 tracks, soonest first
    rows = dl.next_deadlines("FPT", info, datetime(2026, 4, 1, tzinfo=UTC), "ccf-deadlines")
    assert [(r["deadline_local"], r["comment"], r["estimated"]) for r in rows] == [
        ("2026-05-01", "Journal track", False), ("2026-06-19", "Conference track", False)]
    assert rows[1]["deadline"] == "2026-06-20T11:59:59Z"      # 23:59:59 AoE = 11:59:59 UTC next day
    # after all 2026 deadlines: one estimate from the last one, + 1 year
    est = dl.next_deadlines("FPT", info, datetime(2026, 11, 28, tzinfo=UTC), "ccf-deadlines")
    assert len(est) == 1 and est[0]["estimated"] and est[0]["deadline_local"] == "2027-06-19"
    assert est[0]["based_on"] == "2026-06-19" and est[0]["conf_date"] is None and est[0]["year"] == 2027
    # several missed years: keeps adding years until it's in the future
    est = dl.next_deadlines("FPT", info, datetime(2028, 8, 1, tzinfo=UTC), "x")
    assert est[0]["deadline_local"] == "2029-06-19"
    with pytest.raises(CollectError):
        dl.next_deadlines("X", {"deadlines": []}, datetime.now(UTC), "x")


def test_parse_easychair_fpl():
    cfp = dl.parse_easychair(_text("easychair_fpl2026.html"))
    assert cfp["title"] == "FPL2026"
    assert cfp["description"] == "International Conference on Field Programmable Logic and Applications"   # no "36th"
    assert cfp["deadline"] == datetime(2026, 4, 3, 23, 59, 59, tzinfo=dl.AOE)
    assert cfp["abstract"] == datetime(2026, 3, 27, 23, 59, 59, tzinfo=dl.AOE)
    assert cfp["link"] == "https://2026.fpl.org/"
    assert cfp["conf_date"] == "September 7-11, 2026" and cfp["place"].endswith("Ghent, Belgium")
    with pytest.raises(CollectError):
        dl.parse_easychair("<html><body><p>Not found</p></body></html>")


def test_collect(monkeypatch, ctx):
    def fake(url, **kw):
        if "ccf-deadlines" in url:
            if "broken" in url:
                raise CollectError("HTTP 404")
            return SimpleNamespace(text=_text("ccfddl_fpt.yml"))
        if url.endswith("fpl2026"):
            return SimpleNamespace(text=_text("easychair_fpl2026.html"))
        raise CollectError("HTTP 404")                       # fpl2025 / fpl2027 calls don't exist

    monkeypatch.setattr(dl, "http_get", fake)
    monkeypatch.setattr(dl.time, "sleep", lambda s: None)
    prev = {"items": [{"name": "BROKEN", "deadline": "2099-01-01T00:00:00Z", "deadline_local": "2099-01-01",
                       "estimated": False}]}
    c = ctx({"conferences": [{"name": "FPT", "ccfddl": "DS/fpt"}, {"name": "FPL", "easychair": "fpl{year}"},
                             {"name": "BROKEN", "ccfddl": "DS/broken"}]}, previous=prev)
    monkeypatch.setattr(c, "today", lambda: date(2026, 11, 28))
    d = dl.collect(c)
    names = [(r["name"], r["estimated"], r.get("stale", False)) for r in d["items"]]
    assert names == [("BROKEN", False, True), ("FPL", True, False), ("FPT", True, False)]   # real first, then estimates
    fpl = d["items"][1]
    assert fpl["deadline_local"] == "2027-04-03" and fpl["source"] == "EasyChair" and fpl["based_on"] == "2026-04-03"
    assert any("BROKEN" in w for w in c.warnings)
    for bad in ({"conferences": []}, {"conferences": [{"name": "X"}]},
                {"conferences": [{"name": "X", "easychair": "fpl2026"}]}):
        with pytest.raises(CollectError):
            dl.collect(ctx(bad))
    with pytest.raises(CollectError):                          # bad path is caught per conference -> all failed
        dl.collect(ctx({"conferences": [{"name": "X", "ccfddl": "../etc"}]}))
