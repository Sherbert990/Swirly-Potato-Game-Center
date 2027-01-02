"""Six-digit codes by email: to verify the address given at sign-up, and to choose a new password."""
import datetime
import hashlib
import hmac
import json
import logging
import re
import secrets
import time
import urllib.error
import urllib.request
from typing import Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session as OrmSession

from . import config, invites
from .auth import _now
from .models import PasswordReset, User, UserEmail

log = logging.getLogger("stickmenhub")
_EMAIL_RE = re.compile(r"^[^\s@<>,;:\"()\[\]]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$")
_sent: dict[str, list[float]] = {}   # when codes went out (per-process; fine for one instance)


def clean(raw: Optional[str]) -> str:
    email = (raw or "").strip()
    if len(email) > 254 or not _EMAIL_RE.match(email):
        raise HTTPException(status_code=422, detail="Enter a real email address")
    return email


def _hash(user_id: int, code: str, use: str = "") -> str:
    """`use` keeps a code for one thing from working for another."""
    return hmac.new(config.SECRET_KEY.encode(), f"{use}{user_id}:{code}".encode(), hashlib.sha256).hexdigest()


def _check_rate(keys: list[str]) -> None:
    now = time.time()
    for stale in [k for k, times in _sent.items() if now - times[-1] >= 86400]:
        del _sent[stale]
    for key in keys:
        times = [t for t in _sent.get(key, []) if now - t < 86400]
        if times and now - times[-1] < config.EMAIL_RESEND_SEC:
            raise HTTPException(status_code=429, detail="Wait a minute before asking for another code")
        if len(times) >= config.EMAIL_MAX_PER_DAY:
            raise HTTPException(status_code=429, detail="Too many codes today. Try again tomorrow")
    for key in keys:
        _sent.setdefault(key, []).append(now)


def check_address_rate(email: str) -> None:
    """At sign-up there is no account yet, so only the address is limited."""
    _check_rate([email.lower()])


def check_rate(user_id: int, email: str) -> None:
    _check_rate([f"user:{user_id}", email.lower()])


def new_code(db: OrmSession, user_id: int, email: str) -> str:
    """Store a fresh code for this address and return it. Changing the address keeps the deadline."""
    code = f"{secrets.randbelow(1_000_000):06d}"
    row = db.get(UserEmail, user_id)
    if row is None:
        # Whole seconds: MySQL rounds fractions up, which would show an eighth day.
        due = _now().replace(microsecond=0) + datetime.timedelta(days=config.EMAIL_VERIFY_DAYS)
        row = UserEmail(user_id=user_id, due_at=due)
        db.add(row)
    row.email = email
    row.code_hash = _hash(user_id, code)
    row.code_expires_at = _now() + datetime.timedelta(minutes=config.EMAIL_CODE_MINUTES)
    row.code_tries = 0
    db.commit()
    return code


def verify(db: OrmSession, user_id: int, code: str) -> None:
    row = db.get(UserEmail, user_id, with_for_update=True)
    if row is None or row.verified_at:
        return
    if not row.code_hash or row.code_expires_at < _now() or row.code_tries >= config.EMAIL_CODE_TRIES:
        raise HTTPException(status_code=410, detail="That code has run out. Send a new one")
    if not hmac.compare_digest(row.code_hash, _hash(user_id, re.sub(r"\s", "", code))):
        row.code_tries += 1
        db.commit()
        raise HTTPException(status_code=422, detail="That code isn't right")
    row.verified_at = _now()
    row.code_hash = None
    invites.friend_verified(db, user_id, row.email)   # an invited friend: their inviter gets paid
    db.commit()


def status(db: OrmSession, user_id: int) -> Optional[dict]:
    """What the player still has to do, or None when there is nothing."""
    if not config.email_on():
        return None
    row = db.get(UserEmail, user_id)
    if row is None or row.verified_at:
        return None
    left = (row.due_at - _now()).total_seconds()
    return {"address": row.email, "locked": left <= 0, "daysLeft": max(0, -int(-left // 86400))}


def start_reset(db: OrmSession, username: str) -> Optional[tuple[str, str, str]]:
    """A code for a new password, as (address, username, code), or None when there is nowhere safe to
    send it. Only a verified address counts: an unverified one could be a typo, so someone else's inbox."""
    user = db.query(User).filter_by(username_key=username).first()
    row = db.get(UserEmail, user.id) if user else None
    if row is None or not row.verified_at:
        return None
    code = f"{secrets.randbelow(1_000_000):06d}"
    reset = db.get(PasswordReset, user.id)
    if reset is None:
        reset = PasswordReset(user_id=user.id)
        db.add(reset)
    reset.code_hash, reset.tries = _hash(user.id, code, "reset:"), 0
    reset.expires_at = _now() + datetime.timedelta(minutes=config.EMAIL_CODE_MINUTES)
    db.commit()
    return row.email, user.username, code


def check_reset_rate(username: str) -> None:
    """Counted by the name typed in, so the answer is the same whether or not it has an account."""
    _check_rate([f"reset:{username}"])


def finish_reset(db: OrmSession, username: str, code: str) -> User:
    """The player this code belongs to. Every way to fail gives the same answer. Caller commits."""
    wrong = HTTPException(status_code=422, detail="That code isn't right, or it has run out")
    user = db.query(User).filter_by(username_key=username).first()
    reset = db.get(PasswordReset, user.id, with_for_update=True) if user else None
    if reset is None or reset.expires_at < _now() or reset.tries >= config.EMAIL_CODE_TRIES:
        raise wrong
    if not hmac.compare_digest(reset.code_hash, _hash(user.id, re.sub(r"\s", "", code), "reset:")):
        reset.tries += 1
        db.commit()
        raise wrong
    db.delete(reset)
    return user


def send_reset(email: str, username: str, code: str) -> bool:
    return _send(email, f"{code} is your Stickmen Hub code",
                 f"Your code to choose a new password for {username} on The Stickmen Hub is {code}\n\n"
                 f"It works for {config.EMAIL_CODE_MINUTES} minutes. Don't share it with anyone.\n\n"
                 "If you didn't ask for this, you can ignore this email. Your password stays the same.")


def send_code(email: str, code: str) -> bool:
    return _send(email, f"{code} is your Stickmen Hub code",
            f"Your code for The Stickmen Hub is {code}\n\n"
            f"Type it in on the site to verify your email. It works for {config.EMAIL_CODE_MINUTES} minutes.\n\n"
            "If you didn't sign up, you can ignore this email.")


def _send(email: str, subject: str, text: str) -> bool:
    req = urllib.request.Request(
        "https://api.resend.com/emails", method="POST",
        data=json.dumps({"from": config.EMAIL_FROM, "to": [email],
                         "subject": subject, "text": text}).encode(),
        headers={"Authorization": f"Bearer {config.RESEND_API_KEY}", "Content-Type": "application/json",
                 "User-Agent": "stickmen-hub/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=10):
            return True
    except urllib.error.HTTPError as e:
        try:
            why = str(json.loads(e.read(2000)).get("message", ""))   # says e.g. that the domain isn't verified
        except (ValueError, AttributeError, OSError):
            why = ""
        log.error("email not sent: %s %s", e, why.replace(email, "<address>"))
        return False
    except Exception as e:  # noqa: BLE001 — signing up must work even when the email service doesn't
        log.error("email not sent: %s", e)
        return False
