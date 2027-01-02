"""Friend invites: the link's owner gets coins, the new player gets a starter pack."""
import pytest

from backend import config, emails
from backend.models import Avatar, StoreItem


def reg(client, username, **extra):
    r = client.post("/api/register", json={"username": username, "password": "hunter2", **extra})
    assert r.status_code == 200, r.text
    return r.json()


def login(client, username):
    r = client.post("/api/login", json={"username": username, "password": "hunter2"})
    assert r.status_code == 200, r.text
    return r.json()


@pytest.fixture
def code(client):
    reg(client, "Ivy")
    return client.get("/api/invite").json()["code"]


def test_both_sides_are_rewarded(client, code):
    friend = reg(client, "Finn", invite=code.upper())
    pack = config.STARTER_PACK
    assert friend["coins"] == pack["coins"]
    assert friend["items"] == pack["items"]
    assert set(pack["avatars"]) <= set(friend["ownedAvatars"])
    assert friend["starterPack"]["from"] == "Ivy"
    assert {i["key"]: i["quantity"] for i in friend["starterPack"]["items"]} == pack["items"]
    assert all(i["name"] and i["game"] for i in friend["starterPack"]["items"] + friend["starterPack"]["avatars"])

    plays = {i["key"]: i["play"] for i in friend["starterPack"]["items"]}
    assert plays["extra_life"] == "/games/lavender-leap/index.html#mode=Hard%20Mode"

    assert login(client, "Ivy")["coins"] == 500
    mine = client.get("/api/invite").json()
    assert (mine["code"], mine["friends"], mine["earned"], mine["reward"]) == (code, 1, 500, 500)


def test_the_inviter_is_told_once(client, code):
    reg(client, "Finn", invite=code)
    reg(client, "Gwen", invite=code)
    assert client.post("/api/invite/news").json() == {"friends": [], "coins": 0}   # signed in as Gwen
    login(client, "Ivy")
    assert client.post("/api/invite/news").json() == {"friends": ["Finn", "Gwen"], "coins": 1000}
    assert client.post("/api/invite/news").json() == {"friends": [], "coins": 0}


@pytest.mark.parametrize("bad", [None, "", "nosuchcd", "x" * 500])
def test_no_code_or_a_bad_one_is_a_normal_sign_up(client, code, bad):
    friend = reg(client, "Finn", invite=bad)
    assert (friend["coins"], friend["items"], friend["starterPack"]) == (0, {}, None)
    assert login(client, "Ivy")["coins"] == 0


def test_a_failed_sign_up_pays_nothing(client, code):
    r = client.post("/api/register", json={"username": "ivy", "password": "hunter2", "invite": code})
    assert r.status_code == 409
    assert login(client, "Ivy")["coins"] == 0


@pytest.fixture
def outbox(monkeypatch):
    """Emails switched on, with the codes kept here instead of sent."""
    sent = []
    monkeypatch.setattr(config, "RESEND_API_KEY", "test")
    monkeypatch.setattr(config, "EMAIL_FROM", "Hub <hub@example.com>")
    monkeypatch.setattr(config, "EMAIL_RESEND_SEC", 0)
    monkeypatch.setattr(emails, "send_code", lambda email, code: sent.append(code) or True)
    emails._sent.clear()
    return sent


def verify(client, outbox):
    assert client.post("/api/email/verify", json={"code": outbox[-1]}).status_code == 200


def test_coins_wait_until_the_friend_confirms(client, code, outbox):
    friend = reg(client, "Finn", invite=code, over13=True, email="finn@example.com")
    assert friend["items"] == config.STARTER_PACK["items"]          # the pack doesn't wait
    for _ in range(4):                                              # playing doesn't count for them
        assert client.post("/api/score", json={"game": "echo", "score": 3}).status_code == 200
    assert login(client, "Ivy")["coins"] == 0
    assert client.get("/api/invite").json()["waiting"] == 1
    assert client.post("/api/invite/news").json()["friends"] == []

    login(client, "Finn")
    verify(client, outbox)
    verify(client, outbox)                                          # again changes nothing
    assert login(client, "Ivy")["coins"] == 500
    assert client.get("/api/invite").json()["waiting"] == 0
    assert client.post("/api/invite/news").json() == {"friends": ["Finn"], "coins": 500}


def test_under_13_pays_after_three_games(client, code, outbox):
    reg(client, "Finn", invite=code, over13=False)
    for n, game in enumerate(["echo", "echo", "orbit-dodge", "echo"], 1):
        login(client, "Finn")
        assert client.post("/api/score", json={"game": game, "score": n}).status_code == 200
        assert login(client, "Ivy")["coins"] == (500 if n >= 3 else 0)


def test_one_address_counts_once(client, code, outbox):
    for name, email in [("Finn", "same@example.com"), ("Gwen", "SAME@example.com")]:
        reg(client, name, invite=code, over13=True, email=email)
        verify(client, outbox)
    assert login(client, "Ivy")["coins"] == 500


def test_no_daily_limit(client, code):
    for n in range(12):
        reg(client, f"Friend{n}", invite=code)
    assert login(client, "Ivy")["coins"] == 12 * 500


def test_looking_up_a_link(client, code):
    client.cookies.clear()
    assert client.get(f"/api/invite/{code}").json() == {"from": "Ivy"}
    assert client.get("/api/invite/nosuchcd").status_code == 404
    assert client.get("/api/invite").status_code == 401
    assert client.post("/api/invite/news").status_code == 401


def test_the_pack_only_holds_things_the_store_has(db_session):
    assert all(db_session.get(StoreItem, k) for k in config.STARTER_PACK["items"])
    assert all(db_session.get(Avatar, k) for k in config.STARTER_PACK["avatars"])
