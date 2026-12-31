"""Email at sign-up: play right away, verify within 7 days with a code."""
import datetime

import pytest

from backend import config, emails
from backend.auth import _now
from backend.models import User, UserEmail


@pytest.fixture
def outbox(monkeypatch):
    sent = []
    monkeypatch.setattr(config, "RESEND_API_KEY", "test")
    monkeypatch.setattr(config, "EMAIL_FROM", "Hub <hub@example.com>")
    monkeypatch.setattr(emails, "send_code", lambda email, code: sent.append((email, code)) or True)
    emails._sent.clear()
    yield sent
    emails._sent.clear()


def reg(client, u="Mailer", birthday="2000-01-01", **extra):
    return client.post("/api/register", json={"username": u, "password": "hunter2", "birthday": birthday, **extra})


def row(db, name="Mailer"):
    return db.get(UserEmail, db.query(User).filter_by(username=name).one().id)


def expire(db):
    row(db).due_at = _now() - datetime.timedelta(minutes=1)
    db.commit()


def test_off_until_configured(client):
    assert client.get("/api/signup-options").json() == {"email": False}
    r = reg(client)
    assert r.status_code == 200 and r.json()["email"] is None


@pytest.mark.parametrize("bad", [None, "", "nope", "a@b", "a b@c.com", "x@y.com,z@y.com", "a" * 250 + "@b.com"])
def test_email_needed_when_on(client, outbox, bad):
    assert client.get("/api/signup-options").json() == {"email": True}
    assert reg(client, email=bad).status_code == 422 and not outbox


@pytest.mark.parametrize("bad", [None, "", "soon", "2030-01-01", "1850-01-01", "2010-02-30"])
def test_birthday_needed_when_on(client, outbox, bad):
    assert reg(client, birthday=bad, email="kid@example.com").status_code == 422 and not outbox


def test_under_13_signs_up_without_an_email(client, outbox, db_session, monkeypatch):
    monkeypatch.setattr(emails, "_now", lambda: datetime.datetime(2026, 12, 31, 12))
    r = reg(client, "Kid", birthday="2014-01-01", email="kid@example.com")   # 12, turns 13 tomorrow
    assert r.status_code == 200 and r.json()["email"] is None
    assert not outbox and db_session.query(UserEmail).count() == 0           # a sent-along email isn't kept
    assert client.post("/api/score", json={"game": "echo", "score": 3, "coins": 1}).status_code == 200
    assert reg(client, "Teen", birthday="2013-12-31").status_code == 422      # 13 today: email needed
    assert reg(client, "Teen", birthday="2013-12-31", email="teen@example.com").status_code == 200


def test_play_first_then_verify(client, outbox):
    me = reg(client, email=" kid@example.com ").json()
    assert me["email"] == {"address": "kid@example.com", "locked": False, "daysLeft": 7}
    assert client.post("/api/score", json={"game": "echo", "score": 3, "coins": 1}).status_code == 200
    email, code = outbox[0]
    assert email == "kid@example.com" and len(code) == 6
    wrong = "000000" if code != "000000" else "111111"
    assert client.post("/api/email/verify", json={"code": wrong}).status_code == 422
    assert client.post("/api/email/verify", json={"code": f" {code[:3]} {code[3:]}"}).json() == {"email": None}
    assert client.get("/api/me").json()["email"] is None
    assert client.post("/api/email/send", json={}).status_code == 409


def test_seven_days_even_late_in_a_second(client, outbox, db_session, monkeypatch):
    now = datetime.datetime(2026, 12, 31, 12, 0, 0, 900000)   # MySQL would round this up a second
    monkeypatch.setattr(emails, "_now", lambda: now)
    assert reg(client, email="kid@example.com").json()["email"]["daysLeft"] == 7
    assert row(db_session).due_at == datetime.datetime(2027, 1, 7, 12, 0, 0)


def test_locked_after_the_deadline_until_verified(client, outbox, db_session):
    reg(client, email="kid@example.com")
    expire(db_session)
    assert client.get("/api/me").json()["email"]["locked"] is True
    assert client.post("/api/score", json={"game": "echo", "score": 3, "coins": 1}).status_code == 403
    assert client.post("/api/login", json={"username": "Mailer", "password": "hunter2"}).json()["email"]["locked"]
    assert client.post("/api/email/verify", json={"code": outbox[0][1]}).status_code == 200
    assert client.post("/api/score", json={"game": "echo", "score": 3, "coins": 1}).status_code == 200


def test_changing_the_address_keeps_the_deadline_and_kills_the_old_code(client, outbox, db_session):
    reg(client, email="typo@example.com")
    due = row(db_session).due_at
    assert client.post("/api/email/send", json={"email": "right@example.com"}).json()["email"]["address"] == "right@example.com"
    assert row(db_session).due_at == due and outbox[1][0] == "right@example.com"
    if outbox[0][1] != outbox[1][1]:
        assert client.post("/api/email/verify", json={"code": outbox[0][1]}).status_code == 422
    assert client.post("/api/email/verify", json={"code": outbox[1][1]}).status_code == 200


def test_code_runs_out_after_wrong_guesses_or_time(client, outbox, db_session):
    reg(client, email="kid@example.com")
    code = outbox[0][1]
    wrong = "000000" if code != "000000" else "111111"
    for _ in range(config.EMAIL_CODE_TRIES):
        assert client.post("/api/email/verify", json={"code": wrong}).status_code == 422
    assert client.post("/api/email/verify", json={"code": code}).status_code == 410
    r = row(db_session)
    r.code_tries, r.code_expires_at = 0, _now() - datetime.timedelta(minutes=1)
    db_session.commit()
    assert client.post("/api/email/verify", json={"code": code}).status_code == 410


def test_an_inbox_cannot_be_flooded(client, outbox, monkeypatch):
    assert reg(client, "One", email="kid@example.com").status_code == 200
    assert reg(client, "Two", email="KID@example.com").status_code == 429
    monkeypatch.setattr(config, "EMAIL_RESEND_SEC", 0)
    codes = [reg(client, f"P{i}", email="kid@example.com").status_code for i in range(5)]
    assert codes == [200, 200, 200, 200, 429]


def test_older_accounts_are_not_asked(client, monkeypatch):
    reg(client)
    monkeypatch.setattr(config, "RESEND_API_KEY", "test")
    monkeypatch.setattr(config, "EMAIL_FROM", "Hub <hub@example.com>")
    assert client.get("/api/me").json()["email"] is None


def test_email_routes_need_an_account(client, outbox):
    assert client.post("/api/email/send", json={}).status_code == 401
    assert client.post("/api/email/verify", json={"code": "123456"}).status_code == 401


def test_email_failure_is_reported_on_resend(client, outbox, monkeypatch):
    reg(client, email="kid@example.com")
    monkeypatch.setattr(config, "EMAIL_RESEND_SEC", 0)
    monkeypatch.setattr(emails, "send_code", lambda *a: False)
    assert client.post("/api/email/send", json={}).status_code == 502
