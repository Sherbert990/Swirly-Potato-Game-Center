"""Forgot your password: a code by email, only to an address that was verified."""
import contextlib
import datetime

import pytest

from backend import config, emails, models as m
from backend.auth import _now
from backend.routes import auth_routes


@pytest.fixture
def outbox(monkeypatch, db_session):
    sent = []
    # The code is made after the answer went out, in a session of its own; here it has to be the test's.
    monkeypatch.setattr(auth_routes, "SessionLocal", lambda: contextlib.nullcontext(db_session))
    monkeypatch.setattr(config, "RESEND_API_KEY", "test")
    monkeypatch.setattr(config, "EMAIL_FROM", "Hub <hub@example.com>")
    monkeypatch.setattr(emails, "_send", lambda email, subject, text: sent.append((email, subject[:6], text)) or True)
    emails._sent.clear()
    yield sent
    emails._sent.clear()


def reg(client, outbox, name="Forgetful", verify=True):
    client.post("/api/register", json={"username": name, "password": "hunter2", "over13": True, "email": f"{name}@example.com"})
    if verify:
        assert client.post("/api/email/verify", json={"code": outbox[-1][1]}).status_code == 200
    outbox.clear()


def forgot(client, name="Forgetful"):
    return client.post("/api/password/forgot", json={"username": name})


def reset(client, code, name="Forgetful", password="brandnew"):
    return client.post("/api/password/reset", json={"username": name, "code": code, "password": password})


def login(client, password):
    return client.post("/api/login", json={"username": "Forgetful", "password": password})


def test_new_password_signs_in_and_signs_out_everywhere_else(client, db_session, outbox):
    reg(client, outbox)
    old = client.cookies["sid"]
    assert forgot(client, " forgetful ").json() == {"ok": True}
    [(to, code, text)] = outbox
    assert to == "Forgetful@example.com" and "Forgetful" in text
    client.cookies.clear()
    assert reset(client, code[:3] + " " + code[3:]).json()["username"] == "Forgetful"
    assert client.get("/api/me").status_code == 200
    assert login(client, "hunter2").status_code == 401 and login(client, "brandnew").status_code == 200
    client.cookies.clear()
    client.cookies.set("sid", old)
    assert client.get("/api/me").status_code == 401
    assert reset(client, code).status_code == 422                       # works once


def test_same_answer_when_there_is_nobody_to_email(client, db_session, outbox):
    reg(client, outbox, "Unverified", verify=False)
    client.post("/api/register", json={"username": "Young", "password": "hunter2", "over13": False})
    reg(client, outbox)
    answers = [forgot(client, n) for n in ("Unverified", "Young", "Nobody", "Forgetful")]
    assert {(a.status_code, a.text) for a in answers} == {(200, '{"ok":true}')}
    assert [o[0] for o in outbox] == ["Forgetful@example.com"]
    assert forgot(client, "Nobody").status_code == forgot(client, "Forgetful").status_code == 429   # limited alike too
    wrong = [reset(client, "000000x", n) for n in ("Unverified", "Nobody", "Forgetful")]
    assert {(a.status_code, a.text) for a in wrong} == {(422, wrong[0].text)}


def test_guesses_run_out_and_codes_expire(client, db_session, outbox):
    reg(client, outbox)
    forgot(client)
    code = outbox[0][1]
    for _ in range(config.EMAIL_CODE_TRIES):
        assert reset(client, "nope").status_code == 422
    assert reset(client, code).status_code == 422                       # right, but too late
    emails._sent.clear()
    forgot(client)
    db_session.expire_all()
    db_session.query(m.PasswordReset).one().expires_at = _now() - datetime.timedelta(seconds=1)
    db_session.commit()
    assert reset(client, outbox[1][1]).status_code == 422
    assert login(client, "hunter2").status_code == 200


def test_a_bad_password_does_not_use_up_the_code(client, db_session, outbox):
    reg(client, outbox)
    forgot(client)
    assert reset(client, outbox[0][1], password="abc").status_code == 422
    assert reset(client, outbox[0][1]).status_code == 200


def test_a_verify_code_cannot_reset_a_password(client, db_session, outbox):
    reg(client, outbox)
    forgot(client)
    uid = db_session.query(m.User).filter_by(username="Forgetful").one().id
    code = outbox[0][1]
    assert emails._hash(uid, code) != emails._hash(uid, code, "reset:")


def test_blocked_player_stays_out(client, db_session, outbox):
    reg(client, outbox)
    uid = db_session.query(m.User).filter_by(username="Forgetful").one().id
    db_session.add(m.PlayerStatus(user_id=uid, name_hidden=True, name_ok=False, blocked=True))
    db_session.commit()
    client.cookies.clear()
    forgot(client)
    assert reset(client, outbox[0][1]).status_code == 403
    assert client.get("/api/me").status_code == 401


def test_off_without_email(client):
    assert forgot(client).status_code == 409
