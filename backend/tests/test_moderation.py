"""Usernames other players can see: the filter, reports, and /admin."""
import codecs

import pytest

from backend import config, models as m, names

rot = lambda s: codecs.decode(s, "rot13")   # noqa: E731
KEY = {"X-Admin-Key": "k" * 20}


def reg(client, u):
    return client.post("/api/register", json={"username": u, "password": "hunter2"})


def login(client, u):
    return client.post("/api/login", json={"username": u, "password": "hunter2"})


def board(client):
    return [r["username"] for r in client.get("/api/leaderboard/global?game=echo").json()]


@pytest.fixture
def admin(monkeypatch):
    monkeypatch.setattr(config, "ADMIN_KEY", "k" * 20)


@pytest.mark.parametrize("bad", ["shpx", "Kk_ShhPx_kK", "fu1gurnq", "s u v g".replace("s u", "f u"), "ovgpu99", "ovt qvpx", "NffUng", "anmv"])
def test_rude_names_refused(bad):
    assert names.problem(rot(bad)), rot(bad)


@pytest.mark.parametrize("bad", ["<b>x</b>", "a\u202eb", "tab\tname", "Admin", "The Stickmen Hub", "m0derator"])
def test_tricky_and_reserved_names_refused(bad):
    assert names.problem(bad)


@pytest.mark.parametrize("ok", ["Dickens", "Grape", "Cassie", "Peacock", "Scunthorpe"[:3] + "ooter", "Classic", "Bass Player 7", "Niger",
                                "Zoë", "小明", "🦊 Fox", "👩‍🚀", "x", "007", "455", "Essex", "Titan", "Raccoon", "Leo", "Assassin"])
def test_ordinary_names_allowed(ok):
    assert names.problem(ok) is None


def test_filter_on_sign_up_and_rename_but_old_names_still_work(client, db_session):
    assert reg(client, rot("shpxre")).status_code == 422
    assert reg(client, "Polite").status_code == 200
    assert client.post("/api/profile", json={"username": rot("shpxre")}).status_code == 422
    u = db_session.query(m.User).filter_by(username="Polite").one()       # a name from before the filter
    u.username, u.username_key = rot("shpxre"), rot("shpxre")
    db_session.commit()
    client.post("/api/score", json={"game": "echo", "score": 9, "coins": 0})
    assert client.post("/api/profile", json={"username": rot("shpxre"), "showName": True}).status_code == 200
    assert client.get("/api/me").json()["username"] == rot("shpxre")      # they see their own
    assert board(client) == ["Player"]                                     # others don't


def test_three_reports_hide_a_name_until_someone_looks(client, db_session, admin):
    reg(client, "Target")
    client.post("/api/score", json={"game": "echo", "score": 9, "coins": 0})
    assert client.post("/api/report", json={"username": "Target", "reason": "name"}).status_code == 422   # not yourself
    for i in range(3):
        assert board(client) == ["Target"]
        reg(client, f"Rep{i}")
        for _ in range(2):                                                 # a second report by the same player adds nothing
            assert client.post("/api/report", json={"username": "target", "reason": "name"}).status_code == 200
    assert board(client) == ["Player"]
    [row] = client.get("/api/admin/reports", headers=KEY).json()
    assert row["username"] == "Target" and row["reports"] == {"name": 3} and row["hidden"]
    assert client.post("/api/admin/player", headers=KEY, json={"id": row["id"], "action": "keep"}).json() == []
    assert board(client) == ["Target"]
    for i in range(3):
        login(client, f"Rep{i}")
        client.post("/api/report", json={"username": "Target", "reason": "name"})
    assert board(client) == ["Target"]                                     # looked at already: stays


def test_cheating_reports_never_hide_a_name(client):
    reg(client, "Fast")
    client.post("/api/score", json={"game": "echo", "score": 9, "coins": 0})
    for i in range(4):
        reg(client, f"Rep{i}")
        client.post("/api/report", json={"username": "Fast", "reason": "cheating"})
    assert board(client) == ["Fast"]


def test_block_signs_out_and_keeps_out(client, db_session, admin):
    reg(client, "Trouble")
    uid = db_session.query(m.User).filter_by(username="Trouble").one().id
    act = lambda a: client.post("/api/admin/player", headers=KEY, json={"id": uid, "action": a})   # noqa: E731
    assert act("block").json()[0]["blocked"]
    assert client.get("/api/me").status_code == 401
    assert login(client, "Trouble").status_code == 403
    assert client.post("/api/login", json={"username": "Trouble", "password": "nope!"}).status_code == 401
    act("unblock")
    assert login(client, "Trouble").status_code == 200


def test_reports_need_an_account_and_have_a_daily_limit(client, monkeypatch):
    assert client.post("/api/report", json={"username": "x", "reason": "name"}).status_code == 401
    monkeypatch.setattr(config, "REPORTS_PER_DAY", 1)
    for n in ("Aa", "Bb", "Cc"):
        reg(client, n)
    assert client.post("/api/report", json={"username": "Aa", "reason": "name"}).status_code == 200
    assert client.post("/api/report", json={"username": "Bb", "reason": "name"}).status_code == 429
    assert client.post("/api/report", json={"username": "Nobody9", "reason": "name"}).status_code == 404


def test_admin_is_off_without_a_long_key_and_needs_the_right_one(client, monkeypatch):
    monkeypatch.setattr(config, "ADMIN_KEY", "")
    assert client.get("/api/admin/reports", headers={"X-Admin-Key": ""}).status_code == 404
    monkeypatch.setattr(config, "ADMIN_KEY", "short")
    assert client.get("/api/admin/reports", headers={"X-Admin-Key": "short"}).status_code == 404
    monkeypatch.setattr(config, "ADMIN_KEY", "k" * 20)
    assert client.get("/api/admin/reports", headers={"X-Admin-Key": "wrong"}).status_code == 401
    assert client.get("/api/admin/reports", headers=KEY).status_code == 200


def test_a_new_name_starts_clean(client, db_session, admin):
    reg(client, "Before")
    uid = db_session.query(m.User).filter_by(username="Before").one().id
    client.post("/api/admin/player", headers=KEY, json={"id": uid, "action": "hide"})
    client.post("/api/score", json={"game": "echo", "score": 9, "coins": 0})
    assert board(client) == ["Player"]
    client.post("/api/profile", json={"username": "After"})
    assert board(client) == ["After"]
