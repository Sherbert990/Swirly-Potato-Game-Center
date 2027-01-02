"""Account routes: register, login, logout, me, profile."""
import re
import time
from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session as OrmSession

from ..db import SessionLocal, get_db
from ..models import User, Avatar, Session, UserAvatar, UserPfp
from .. import auth, config, emails, invites, moderation, names
from ._common import public_user, me_payload

router = APIRouter(prefix="/api")

# Login hardening: per-username failed-attempt timestamps (per-process; fine for one instance).
_login_fails: dict[str, list[float]] = {}


def _check_login_rate(key: str) -> None:
    now = time.time()
    fails = [t for t in _login_fails.get(key, []) if now - t < config.LOGIN_WINDOW_SEC]
    _login_fails[key] = fails
    if len(fails) >= config.LOGIN_MAX_FAILS:
        raise HTTPException(status_code=429, detail="Too many attempts — wait a few minutes")


def _record_login_fail(key: str) -> None:
    _login_fails.setdefault(key, []).append(time.time())


class RegisterBody(BaseModel):
    username: str
    password: str
    avatar: Optional[str] = None  # avatarKey
    invite: Optional[str] = None  # code from a friend's invite link
    # Both only matter when config.email_on(): everyone says whether they are 13, and 13 and up give an email.
    over13: Optional[bool] = None  # never stored
    email: Optional[str] = None


class LoginBody(BaseModel):
    username: str
    password: str


class EmailBody(BaseModel):
    email: Optional[str] = None  # a corrected address; None sends to the one we have


class CodeBody(BaseModel):
    code: str


class ForgotBody(BaseModel):
    username: str


class ResetBody(BaseModel):
    username: str
    code: str
    password: str


class DeleteBody(BaseModel):
    password: str


class ProfileBody(BaseModel):
    username: Optional[str] = None
    avatar: Optional[str] = None  # avatarKey
    showName: Optional[bool] = None


def _validate_username(raw: str) -> str:
    name = (raw or "").strip()
    if not (1 <= len(name) <= 32):
        raise HTTPException(status_code=422, detail="Username must be 1-32 characters")
    why = names.problem(name)
    if why:
        raise HTTPException(status_code=422, detail=why)
    return name


def _validate_password(pw: str) -> None:
    # Requirement: passwords above 4 characters.
    if not pw or len(pw) <= 4:
        raise HTTPException(status_code=422, detail="Password must be more than 4 characters")


@router.post("/register")
def register(body: RegisterBody, request: Request, response: Response, tasks: BackgroundTasks, db: OrmSession = Depends(get_db)):
    name = _validate_username(body.username)
    _validate_password(body.password)
    # An email sent along by someone under 13 is dropped here, before anything keeps it.
    if config.email_on() and body.over13 is None:
        raise HTTPException(status_code=422, detail="Pick your age group")
    email = emails.clean(body.email) if config.email_on() and body.over13 else None
    key = name.lower()
    if db.query(User).filter_by(username_key=key).first():
        raise HTTPException(status_code=409, detail="Username taken")

    avatar_key = body.avatar
    if avatar_key:
        av = db.get(Avatar, avatar_key)
        if not av or av.is_premium or av.price > 0:
            raise HTTPException(status_code=422, detail="Pick a free starter avatar")
    else:
        first_free = db.query(Avatar).filter(Avatar.price == 0).order_by(Avatar.key).first()
        avatar_key = first_free.key if first_free else None

    password_hash = auth.hash_password(body.password)
    if email:
        emails.check_address_rate(email)   # last, so a taken name doesn't use up a code
    user = User(username=name, username_key=key, password_hash=password_hash,
                current_avatar_key=avatar_key)
    db.add(user)
    db.flush()
    pack = invites.redeem(db, user, body.invite)
    db.commit()
    db.refresh(user)
    if email:
        tasks.add_task(emails.send_code, email, emails.new_code(db, user.id, email))

    session = auth.sign_in(db, user, request, response)
    return {**me_payload(db, user), **session, "starterPack": pack}   # null unless they came from an invite


@router.post("/login")
def login(body: LoginBody, request: Request, response: Response, db: OrmSession = Depends(get_db)):
    key = (body.username or "").strip().lower()
    _check_login_rate(key)  # brute-force lockout
    user = db.query(User).filter_by(username_key=key).first()
    # Generic message either way — do not reveal whether the username exists.
    if not user or not auth.verify_password(body.password, user.password_hash):
        _record_login_fail(key)
        raise HTTPException(status_code=401, detail="Wrong username or password")
    _login_fails.pop(key, None)  # success clears the counter
    if moderation.is_blocked(db, user.id):
        raise HTTPException(status_code=403, detail="This account is blocked. The support page says how to reach us")
    session = auth.sign_in(db, user, request, response)
    return {**me_payload(db, user), **session}


@router.post("/logout")
def logout(request: Request, response: Response, db: OrmSession = Depends(get_db)):
    token = auth.session_token(request)
    if token:
        auth.destroy_session(db, token)
    auth.clear_session_cookie(response)
    return {"ok": True}


@router.post("/account/delete")
def delete_account(body: DeleteBody, response: Response, user: User = Depends(auth.session_user),
                   db: OrmSession = Depends(get_db)):
    """session_user, not current_user: someone who never verified their email can still leave."""
    name, key = user.username, user.username_key
    _check_login_rate(key)
    if not auth.verify_password(body.password, user.password_hash):
        _record_login_fail(key)
        raise HTTPException(status_code=403, detail="Wrong password")
    auth.delete_account(db, user)
    _login_fails.pop(key, None)
    auth.clear_session_cookie(response)
    return {"username": name}   # so the device can drop what it saved under this name


@router.get("/me")
def me(user: User = Depends(auth.session_user), db: OrmSession = Depends(get_db)):
    return me_payload(db, user)


@router.get("/support")
def support():
    return {"email": config.SUPPORT_EMAIL or None}


@router.get("/signup-options")
def signup_options():
    return {"email": config.email_on()}


@router.post("/email/send")
def email_send(body: EmailBody, user: User = Depends(auth.session_user), db: OrmSession = Depends(get_db)):
    todo = emails.status(db, user.id)
    if not todo:
        raise HTTPException(status_code=409, detail="There is no email to verify")
    email = emails.clean(body.email) if body.email else todo["address"]
    emails.check_rate(user.id, email)
    if not emails.send_code(email, emails.new_code(db, user.id, email)):
        raise HTTPException(status_code=502, detail="We couldn't send the email. Try again in a minute")
    return {"email": emails.status(db, user.id)}


@router.post("/email/verify")
def email_verify(body: CodeBody, user: User = Depends(auth.session_user), db: OrmSession = Depends(get_db)):
    emails.verify(db, user.id, body.code)
    return {"email": emails.status(db, user.id)}


def _send_reset(key: str) -> None:
    with SessionLocal() as db:
        found = emails.start_reset(db, key)
    if found:
        emails.send_reset(*found)


@router.post("/password/forgot")
def password_forgot(body: ForgotBody, tasks: BackgroundTasks):
    """Says the same, equally fast, whether or not that name has an account with an email."""
    if not config.email_on():
        raise HTTPException(status_code=409, detail="We can't send emails right now")
    key = body.username.strip().lower()[:32]
    emails.check_reset_rate(key)
    tasks.add_task(_send_reset, key)
    return {"ok": True}


@router.post("/password/reset")
def password_reset(body: ResetBody, request: Request, response: Response, db: OrmSession = Depends(get_db)):
    _validate_password(body.password)
    password_hash = auth.hash_password(body.password)
    key = body.username.strip().lower()
    user = emails.finish_reset(db, key, body.code)
    user.password_hash = password_hash
    db.query(Session).filter_by(user_id=user.id).delete(synchronize_session=False)   # signed out everywhere else
    db.commit()
    _login_fails.pop(key, None)
    if moderation.is_blocked(db, user.id):
        raise HTTPException(status_code=403, detail="This account is blocked. The support page says how to reach us")
    session = auth.sign_in(db, user, request, response)
    return {**me_payload(db, user), **session}


@router.post("/profile")
def profile(body: ProfileBody, user: User = Depends(auth.current_user), db: OrmSession = Depends(get_db)):
    if body.username is not None and body.username.strip() != user.username:   # an older name may stay as it is
        name = _validate_username(body.username)
        key = name.lower()
        clash = db.query(User).filter_by(username_key=key).first()
        if clash and clash.id != user.id:
            raise HTTPException(status_code=409, detail="Username taken")
        user.username, user.username_key = name, key
        moderation.renamed(db, user.id)
    if body.avatar is not None:
        owned = body.avatar
        av = db.get(Avatar, owned)
        if not av:
            raise HTTPException(status_code=422, detail="Unknown avatar")
        free = av.price == 0
        has = db.query(UserAvatar).filter_by(user_id=user.id, avatar_key=owned).first()
        if not free and not has:
            raise HTTPException(status_code=403, detail="You don't own that avatar")
        user.current_avatar_key = owned
    if body.showName is not None:
        user.show_on_leaderboard = bool(body.showName)
    db.commit()
    return public_user(db, user)


# ---- custom profile picture (small data-URL image, stored in user_pfp) ----
_PFP_MAX_CHARS = 60_000  # ~45KB of image — client downscales to 96x96 JPEG first
_PFP_RE = re.compile(r"^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$")


class PfpBody(BaseModel):
    data: Optional[str] = None  # data:image/...;base64,...  — empty/None removes the picture


@router.get("/profile/pfp")
def get_pfp(user: User = Depends(auth.current_user), db: OrmSession = Depends(get_db)):
    row = db.get(UserPfp, user.id)
    return {"data": row.data if row else None}


@router.post("/profile/pfp")
def set_pfp(body: PfpBody, user: User = Depends(auth.current_user), db: OrmSession = Depends(get_db)):
    row = db.get(UserPfp, user.id)
    d = (body.data or "").strip()
    if not d:  # remove
        if row:
            db.delete(row)
            db.commit()
        return {"ok": True, "data": None}
    if len(d) > _PFP_MAX_CHARS:
        raise HTTPException(status_code=422, detail="Image too large — try a smaller picture")
    if not _PFP_RE.match(d):
        raise HTTPException(status_code=422, detail="Not a valid image")
    if row:
        row.data = d
    else:
        db.add(UserPfp(user_id=user.id, data=d))
    db.commit()
    return {"ok": True, "data": d}
