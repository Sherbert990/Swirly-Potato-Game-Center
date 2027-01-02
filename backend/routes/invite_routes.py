"""Friend invite routes. The rewards themselves are given by backend/invites.py."""
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func
from sqlalchemy.orm import Session as OrmSession

from .. import auth, config, invites, moderation
from ..db import get_db
from ..models import Invite, User

router = APIRouter(prefix="/api/invite")


@router.get("")
def my_invite(user: User = Depends(auth.current_user), db: OrmSession = Depends(get_db)):
    """The player's own link code, and how it has done."""
    code = invites.code_for(db, user)
    friends, paid, earned = (db.query(func.count(), func.count(Invite.paid_at), func.coalesce(func.sum(Invite.coins), 0))
                       .select_from(Invite).filter(Invite.inviter_id == user.id).one())
    return {"code": code, "reward": config.INVITE_COINS, "games": config.INVITE_GAMES, "confirm": config.email_on(),
            "friends": friends, "waiting": friends - paid, "earned": int(earned)}


@router.post("/news")
def invite_news(user: User = Depends(auth.current_user), db: OrmSession = Depends(get_db)):
    """Friends who earned this player coins since the last call. Each one is reported once."""
    rows = (db.query(Invite, User).join(User, User.id == Invite.friend_id)
            .filter(Invite.inviter_id == user.id, Invite.paid_at.is_not(None), Invite.seen.is_(False))
            .order_by(Invite.paid_at, Invite.friend_id).all())
    for inv, _ in rows:
        inv.seen = True
    news = {"friends": [moderation.name_for(db, friend) for _, friend in rows], "coins": sum(inv.coins for inv, _ in rows)}
    db.commit()
    return news


@router.get("/{code}")
def look_up(code: str, db: OrmSession = Depends(get_db)):
    """Who sent this link, for the sign-up page. No account needed."""
    inviter = invites.inviter_for(db, code)
    if not inviter:
        raise HTTPException(status_code=404, detail="That invite link doesn't work")
    return {"from": moderation.name_for(db, inviter)}
