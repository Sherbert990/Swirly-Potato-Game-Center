"""Deleting an account removes the player and everything stored about them."""
import datetime

from backend import models as m
from backend.db import Base


def reg(client, u, pw="hunter2"):
    return client.post("/api/register", json={"username": u, "password": pw})


def player_tables():
    return [(t, c) for t in Base.metadata.sorted_tables for c in t.columns
            if c.references(m.User.__table__.c.id)]


def rows(db, uid):
    return {f"{t.name}.{c.name}": len(db.execute(t.select().where(c == uid)).fetchall()) for t, c in player_tables()}


def fill(client, db, name):
    """A player with at least one row in every table that holds player data."""
    assert reg(client, name).status_code == 200
    u = db.query(m.User).filter_by(username=name).one()
    assert client.post("/api/score", json={"game": "echo", "score": 50, "coins": 900}).status_code == 200
    assert client.post("/api/store/buy", json={"kind": "avatar", "key": "dld-nova"}).status_code == 200
    item = db.query(m.StoreItem).filter(m.StoreItem.price <= 100).first().key
    assert client.post("/api/store/buy", json={"kind": "item", "key": item}).status_code == 200
    assert client.post("/api/profile/pfp", json={"data": "data:image/png;base64,AAAA"}).status_code == 200
    db.add(m.UserEmail(user_id=u.id, email=name + "@example.com",
                       due_at=datetime.datetime(2020, 1, 1), verified_at=datetime.datetime(2020, 1, 1)))
    if not db.query(m.UserAchievement).filter_by(user_id=u.id).first():
        db.add(m.UserAchievement(user_id=u.id, achievement_key=db.query(m.Achievement).first().key))
    friend = m.User(username=name + "Pal", username_key=name.lower() + "pal", password_hash="x")
    db.add(friend)
    db.flush()
    now = datetime.datetime(2020, 1, 1)
    db.add_all([m.InviteCode(user_id=u.id, code=name.lower()), m.Invite(friend_id=u.id, inviter_id=friend.id, created_at=now),
                m.Invite(friend_id=friend.id, inviter_id=u.id, created_at=now)])
    db.add_all([m.PlayerReport(reporter_id=u.id, target_id=friend.id, reason="name", created_at=now),
                m.PlayerReport(reporter_id=friend.id, target_id=u.id, reason="name", created_at=now),
                m.PlayerStatus(user_id=u.id),
                m.PasswordReset(user_id=u.id, code_hash="x", expires_at=now)])
    db.commit()
    got = rows(db, u.id)
    assert all(got.values()), f"a table with player data isn't covered by this test: {got}"
    return u.id


def test_everything_goes_and_nobody_else_is_touched(client, db_session):
    other = fill(client, db_session, "Stayer")
    before = rows(db_session, other)
    gone = fill(client, db_session, "Leaver")

    r = client.post("/api/account/delete", json={"password": "hunter2"})
    assert r.status_code == 200 and r.json() == {"username": "Leaver"}
    assert not any(rows(db_session, gone).values())
    assert db_session.query(m.User).filter_by(id=gone).count() == 0
    assert rows(db_session, other) == before

    assert client.get("/api/me").status_code == 401
    assert client.post("/api/login", json={"username": "Leaver", "password": "hunter2"}).status_code == 401
    assert "Leaver" not in [x["username"] for x in client.get("/api/leaderboard/global?game=echo").json()]
    assert reg(client, "Leaver").status_code == 200   # the name is free again


def test_wrong_password_deletes_nothing(client, db_session):
    reg(client, "Careful")
    assert client.post("/api/account/delete", json={"password": "nope!"}).status_code == 403
    assert client.get("/api/me").json()["username"] == "Careful"


def test_guessing_the_password_is_limited(client):
    from backend import config
    reg(client, "Guessed")
    for _ in range(config.LOGIN_MAX_FAILS):
        client.post("/api/account/delete", json={"password": "nope!"})
    assert client.post("/api/account/delete", json={"password": "hunter2"}).status_code == 429


def test_needs_a_signed_in_player(client):
    assert client.post("/api/account/delete", json={"password": "hunter2"}).status_code == 401


def test_works_when_the_email_was_never_verified(client, db_session, monkeypatch):
    from backend import config
    reg(client, "Locked")
    monkeypatch.setattr(config, "RESEND_API_KEY", "x")
    monkeypatch.setattr(config, "EMAIL_FROM", "x@example.com")   # the 7-day rule is on
    u = db_session.query(m.User).filter_by(username="Locked").one()
    db_session.add(m.UserEmail(user_id=u.id, email="l@example.com", due_at=datetime.datetime(2020, 1, 1)))
    db_session.commit()
    assert client.get("/api/home").status_code == 403
    assert client.post("/api/account/delete", json={"password": "hunter2"}).status_code == 200
