"""Reports about players, and what other players see of a name."""
import datetime

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.orm import Session as OrmSession

from . import auth, config, names
from .models import PlayerReport, PlayerStatus, Session, User

HIDDEN_NAME = "Player"


def _status(db: OrmSession, user_id: int) -> PlayerStatus:
    row = db.get(PlayerStatus, user_id)
    if row is None:
        row = PlayerStatus(user_id=user_id, name_hidden=False, name_ok=False, blocked=False)
        db.add(row)
    return row


def shown_name(name: str, hidden: bool | None) -> str:
    """What others see. Names from before the filter are checked here too."""
    return HIDDEN_NAME if hidden or names.problem(name) else name


def name_for(db: OrmSession, user: User) -> str:
    row = db.get(PlayerStatus, user.id)
    return shown_name(user.username, row and row.name_hidden)


def is_blocked(db: OrmSession, user_id: int) -> bool:
    row = db.get(PlayerStatus, user_id)
    return bool(row and row.blocked)


def report(db: OrmSession, reporter: User, username: str, reason: str) -> None:
    target = db.query(User).filter_by(username_key=(username or "").strip().lower()).first()
    if not target:
        raise HTTPException(status_code=404, detail="We couldn't find that player")
    if target.id == reporter.id:
        raise HTTPException(status_code=422, detail="You can't report yourself")
    if db.get(PlayerReport, (reporter.id, target.id)):
        return                                          # one report each, so one player can't hide a name alone
    now = auth._now()
    today = (db.query(func.count()).select_from(PlayerReport)
             .filter(PlayerReport.reporter_id == reporter.id,
                     PlayerReport.created_at > now - datetime.timedelta(days=1)).scalar())
    if today >= config.REPORTS_PER_DAY:
        raise HTTPException(status_code=429, detail="That's a lot of reports. Try again tomorrow")
    db.add(PlayerReport(reporter_id=reporter.id, target_id=target.id, reason=reason, created_at=now))
    db.flush()
    about_name = (db.query(func.count()).select_from(PlayerReport)
                  .filter_by(target_id=target.id, reason="name").scalar())
    if about_name >= config.REPORTS_TO_HIDE:
        row = _status(db, target.id)
        if not row.name_ok:
            row.name_hidden = True                      # until someone looks at it
    db.commit()


def renamed(db: OrmSession, user_id: int) -> None:
    """A new name starts clean. Caller commits."""
    row = db.get(PlayerStatus, user_id)
    if row:
        row.name_hidden = row.name_ok = False
    db.query(PlayerReport).filter_by(target_id=user_id, reason="name").delete(synchronize_session=False)


def listing(db: OrmSession) -> list[dict]:
    """Every player someone reported, or whose name is hidden or who is blocked."""
    counts: dict[int, dict[str, int]] = {}
    for uid, reason, n in (db.query(PlayerReport.target_id, PlayerReport.reason, func.count())
                           .group_by(PlayerReport.target_id, PlayerReport.reason).all()):
        counts.setdefault(uid, {})[reason] = n
    states = {s.user_id: s for s in db.query(PlayerStatus).all()}
    ids = set(counts) | {i for i, s in states.items() if s.name_hidden or s.blocked}
    people = db.query(User).filter(User.id.in_(ids)).all() if ids else []
    out = [{"id": u.id, "username": u.username, "reports": counts.get(u.id, {}),
            "hidden": bool(states.get(u.id) and states[u.id].name_hidden),
            "blocked": bool(states.get(u.id) and states[u.id].blocked)} for u in people]
    return sorted(out, key=lambda p: (-sum(p["reports"].values()), p["username"].lower()))


def act(db: OrmSession, user_id: int, action: str) -> None:
    if not db.get(User, user_id):
        raise HTTPException(status_code=404, detail="That player is gone")
    row = _status(db, user_id)
    if action == "keep":                                # nothing wrong: clear the reports, and more can't hide the name
        row.name_hidden, row.name_ok = False, True
        db.query(PlayerReport).filter_by(target_id=user_id).delete(synchronize_session=False)
    elif action == "hide":
        row.name_hidden, row.name_ok = True, False
    elif action == "block":
        row.blocked = row.name_hidden = True
        db.query(Session).filter_by(user_id=user_id).delete(synchronize_session=False)   # signed out everywhere
    elif action == "unblock":
        row.blocked = row.name_hidden = False
    else:
        raise HTTPException(status_code=422, detail="Unknown action")
    db.commit()
