"""Friend invites: a player shares a link and a friend signs up from it. The friend gets a
starter pack straight away; the player gets coins once the friend confirms their email. Amounts are in config.py."""
import secrets
from typing import Optional
from urllib.parse import quote

from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session as OrmSession

from . import auth, config, moderation
from .models import Avatar, GamePlay, Invite, InviteCode, StoreItem, User, UserAvatar, UserEmail, UserItem
from .seed import CATALOG, ITEM_GAME

_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"   # nothing that reads like something else
_GAME_NAMES = {g["slug"]: g["name"] for g in CATALOG["games"]}
_GAME_PAGES = {g["slug"]: g["play"] for g in CATALOG["games"]}


def code_for(db: OrmSession, user: User) -> str:
    """This player's code, made on first use."""
    user_id = user.id
    for _ in range(5):
        row = db.get(InviteCode, user_id)
        if row:
            return row.code
        db.add(InviteCode(user_id=user_id, code="".join(secrets.choice(_ALPHABET) for _ in range(8))))
        try:
            db.commit()
        except IntegrityError:   # a second tab made it first, or (very rarely) the code is taken
            db.rollback()
    raise RuntimeError("could not make an invite code")


def inviter_for(db: OrmSession, code: Optional[str]) -> Optional[User]:
    code = (code or "").strip().lower()
    if not code or len(code) > 16:
        return None
    return (db.query(User).join(InviteCode, InviteCode.user_id == User.id)
            .filter(InviteCode.code == code).first())


def _game_name(slug: Optional[str]) -> str:
    return _GAME_NAMES.get(slug or "", "")


def _play_link(item_key: str) -> str:
    """The page where this item can be used, opened in the right mode."""
    page, mode = _GAME_PAGES.get(ITEM_GAME.get(item_key), "/"), config.STARTER_PACK_MODES.get(item_key)
    return page + ("#mode=" + quote(mode) if mode else "")


def starter_pack(db: OrmSession) -> dict:
    """What the pack holds right now, with names for the screens. A key the store doesn't
    know is left out, so a typo in config can never stop someone signing up."""
    pack = config.STARTER_PACK
    items = [(db.get(StoreItem, k), n) for k, n in pack["items"].items()]
    avatars = [db.get(Avatar, k) for k in pack["avatars"]]
    return {
        "coins": pack["coins"],
        "items": [{"key": i.key, "name": i.name, "game": _game_name(ITEM_GAME.get(i.key)), "quantity": n,
                   "mode": config.STARTER_PACK_MODES.get(i.key), "play": _play_link(i.key)}
                  for i, n in items if i],
        "avatars": [{"key": a.key, "name": a.name, "game": _game_name(a.source_game)} for a in avatars if a],
    }


def redeem(db: OrmSession, friend: User, code: Optional[str]) -> Optional[dict]:
    """Link a new account to the player who invited them, and hand over the starter pack.
    `friend` must be brand new and flushed; the caller commits, so the account and its pack
    are saved together or not at all. The inviter's coins wait for friend_verified or
    friend_played, unless emails are switched off and there is nothing to wait for.
    Returns None for a missing or unknown code: a bad link never blocks a sign-up."""
    inviter = inviter_for(db, code)
    if not inviter or inviter.id == friend.id:
        return None
    db.add(Invite(friend_id=friend.id, inviter_id=inviter.id, created_at=auth._now()))
    db.flush()
    if not config.email_on():
        _pay(db, friend.id)

    pack = starter_pack(db)
    friend.coins += pack["coins"]
    for i in pack["items"]:
        db.add(UserItem(user_id=friend.id, item_key=i["key"], quantity=i["quantity"]))
    for a in pack["avatars"]:
        db.add(UserAvatar(user_id=friend.id, avatar_key=a["key"]))
    return {"from": moderation.name_for(db, inviter), **pack}


def _pay(db: OrmSession, friend_id: int) -> None:
    """Give the inviter their coins, once. Both steps happen in the database, so two requests
    at the same moment can't pay twice or undo coins being earned elsewhere. Caller commits."""
    first = (db.query(Invite).filter(Invite.friend_id == friend_id, Invite.paid_at.is_(None))
             .update({Invite.paid_at: auth._now(), Invite.coins: config.INVITE_COINS}, synchronize_session=False))
    if first:
        inviter_id = db.query(Invite.inviter_id).filter_by(friend_id=friend_id).scalar()
        db.query(User).filter_by(id=inviter_id).update(
            {User.coins: User.coins + config.INVITE_COINS}, synchronize_session=False)


def friend_verified(db: OrmSession, user_id: int, email: str) -> None:
    """Called as this player confirms their email. An address counts once, so one inbox
    can't stand in for a crowd of friends. Caller commits."""
    used = (db.query(UserEmail.user_id)
            .filter(UserEmail.user_id != user_id, UserEmail.verified_at.is_not(None),
                    func.lower(UserEmail.email) == email.lower()).first())
    if not used:
        _pay(db, user_id)


def friend_played(db: OrmSession, user_id: int) -> None:
    """Called after a finished game. Only matters for invited friends with no email to confirm."""
    invite = db.get(Invite, user_id)
    if not invite or invite.paid_at or db.get(UserEmail, user_id):
        return
    games = db.query(func.sum(GamePlay.plays)).filter_by(user_id=user_id).scalar() or 0
    if games >= config.INVITE_GAMES:
        _pay(db, user_id)
        db.commit()
