"""Reporting a player, and the page where reports are looked at (/admin)."""
import hmac
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session as OrmSession

from .. import auth, config, moderation
from ..db import get_db
from ..models import User

router = APIRouter(prefix="/api")


class ReportBody(BaseModel):
    username: str
    reason: Literal["name", "cheating"]


class ActBody(BaseModel):
    id: int
    action: str


def admin(x_admin_key: str = Header("")) -> None:
    """Off until ADMIN_KEY is set, and a short key counts as not set."""
    if len(config.ADMIN_KEY) < 16:
        raise HTTPException(status_code=404, detail="Not found")
    if not hmac.compare_digest(x_admin_key.encode(), config.ADMIN_KEY.encode()):
        raise HTTPException(status_code=401, detail="Wrong key")


@router.post("/report")
def report(body: ReportBody, user: User = Depends(auth.current_user), db: OrmSession = Depends(get_db)):
    moderation.report(db, user, body.username, body.reason)
    return {"ok": True}


@router.get("/admin/reports", dependencies=[Depends(admin)])
def reports(db: OrmSession = Depends(get_db)):
    return moderation.listing(db)


@router.post("/admin/player", dependencies=[Depends(admin)])
def act(body: ActBody, db: OrmSession = Depends(get_db)):
    moderation.act(db, body.id, body.action)
    return moderation.listing(db)
