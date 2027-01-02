"""Gameplay/economy routes: score, leaderboards, store, item use."""
import datetime

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import case, func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session as OrmSession

from ..db import get_db
from ..models import (PlayerStatus, User, Game, Score, Avatar, StoreItem, UserAvatar, UserItem,
                      Achievement, UserAchievement, GamePlay)
from .. import auth, config, invites, moderation
from ..seed import SCORE_CAPS
from ._common import public_user, get_game_or_404, level_for


def _game_matches(achievement_game: str, slug: str) -> bool:
    """An achievement applies when it's global ('') or its game is the submitted
    slug or a sub-mode of it (e.g. 'lavender-leap' covers 'lavender-leap-time')."""
    if not achievement_game:
        return True
    return slug == achievement_game or slug.startswith(achievement_game + "-")


def evaluate_achievements(db: OrmSession, user: User, game_slug: str, score: int) -> list[dict]:
    """Auto-unlock any newly earned achievements. Server-side, so every game gets
    achievements for free just by submitting scores."""
    have = {ua.achievement_key for ua in db.query(UserAchievement).filter_by(user_id=user.id).all()}
    newly = []
    for a in db.query(Achievement).all():
        if a.key in have:
            continue
        if not _game_matches(a.game, game_slug):
            continue
        met = (a.metric == "score" and score >= a.threshold) or \
              (a.metric == "coins" and user.coins >= a.threshold)
        if met:
            db.add(UserAchievement(user_id=user.id, achievement_key=a.key))
            newly.append({"key": a.key, "name": a.name})
    if newly:
        db.commit()
    return newly

router = APIRouter(prefix="/api")

# Items that grant more than one charge per purchase (e.g. the Double Jump Pack
# gives 10 mid-air jumps). Used as a charge counter consumed via /api/use.
ITEM_GRANT = {"double_jump": 10}

# Per-process rate limiter for score posts (Phase 1). A multi-instance deploy
# would move this to the DB/Redis; fine for one server + friends.
_last_score_at: dict[int, datetime.datetime] = {}


class ScoreBody(BaseModel):
    game: str
    score: int
    coins: int = 0


class BuyBody(BaseModel):
    kind: str   # "avatar" | "item"
    key: str


class UseBody(BaseModel):
    item: str


def _personal_rows(db: OrmSession, user_id: int, game_id: int) -> list[dict]:
    rows = (db.query(Score).filter_by(user_id=user_id, game_id=game_id)
            .order_by(Score.score.desc()).limit(20).all())
    return [{"id": r.id, "score": r.score, "coins": r.coins_earned,
             "date": r.created_at.isoformat()} for r in rows]


def _record_play(db: OrmSession, user_id: int, game_id: int, now: datetime.datetime, runs: int = 1) -> None:
    """Count a run (or several, the latest at `now`). Call once its Score row is committed and before pruning: the first
    count starts from the runs already saved (this one included), so players from before
    this table keep their progress. Commits on its own, so it can never cost a score."""
    def bump() -> int:
        return (db.query(GamePlay).filter_by(user_id=user_id, game_id=game_id)
                .update({GamePlay.plays: GamePlay.plays + runs,
                         GamePlay.last_played_at: case((GamePlay.last_played_at > now, GamePlay.last_played_at), else_=now)},
                        synchronize_session=False))
    if not bump():
        saved = db.query(func.count(Score.id)).filter_by(user_id=user_id, game_id=game_id).scalar()
        db.add(GamePlay(user_id=user_id, game_id=game_id, plays=saved, last_played_at=now))
    try:
        db.commit()
    except IntegrityError:   # a second tab added the row first
        db.rollback()
        bump()
        db.commit()


def _prune_scores(db: OrmSession, user_id: int, game_id: int) -> None:
    """Bound the scores table: keep only this user's best N runs for this game."""
    keep = [r.id for r in db.query(Score.id)
            .filter_by(user_id=user_id, game_id=game_id)
            .order_by(Score.score.desc(), Score.id.asc())
            .limit(config.SCORES_KEEP_PER_GAME).all()]
    (db.query(Score)
       .filter(Score.user_id == user_id, Score.game_id == game_id, ~Score.id.in_(keep))
       .delete(synchronize_session=False))
    db.commit()


@router.post("/score")
def submit_score(body: ScoreBody, user: User = Depends(auth.current_user), db: OrmSession = Depends(get_db)):
    game = get_game_or_404(db, body.game)

    # --- anti-cheat sanity caps (D3) ---
    # Per-board cap from the catalog (bounded games reject absurd scores), falling
    # back to the global MAX_SCORE for open-ended boards.
    cap = SCORE_CAPS.get(body.game, config.MAX_SCORE)
    if body.score < 0 or body.score > cap:
        raise HTTPException(status_code=422, detail="Score out of range")
    now = datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)  # naive UTC (matches DB)
    last = _last_score_at.get(user.id)
    if last and (now - last).total_seconds() < config.SCORE_MIN_INTERVAL_SEC:
        raise HTTPException(status_code=429, detail="Slow down a moment")
    _last_score_at[user.id] = now
    coins = max(0, min(int(body.coins), config.MAX_COINS_PER_SUBMIT))

    row = Score(user_id=user.id, game_id=game.id, score=int(body.score), coins_earned=coins)
    db.add(row)
    user.coins += coins  # wallet credited server-side, never trusted from the client
    db.commit()
    _record_play(db, user.id, game.id, now)
    invites.friend_played(db, user.id)
    db.refresh(user)
    row_id = row.id   # read now: the prune below may delete this very row

    _prune_scores(db, user.id, game.id)

    newly = evaluate_achievements(db, user, game.slug, int(body.score))
    # Returns the refreshed wallet + this game's personal board for the game-over screen.
    return {"wallet": public_user(db, user),
            "scores": _personal_rows(db, user.id, game.id),
            "currentId": row_id,
            "unlocked": newly}


_last_claim_at: dict[int, datetime.datetime] = {}


class ClaimRun(BaseModel):
    game: str
    score: int
    at: int   # when it was played, ms since 1970


class ClaimBody(BaseModel):
    runs: list[ClaimRun]


@router.post("/claim")
def claim_guest_runs(body: ClaimBody, user: User = Depends(auth.current_user), db: OrmSession = Depends(get_db)):
    """Move scores played as a guest into this account. The device reports them, so they
    get the same caps as any score, never any coins, and a limit on how many and how old.
    A run that doesn't fit is skipped, so one bad entry can't cost the player the rest."""
    now = datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
    last = _last_claim_at.get(user.id)
    if last and (now - last).total_seconds() < config.CLAIM_MIN_INTERVAL_SEC:
        raise HTTPException(status_code=429, detail="Try again in a minute")
    if len(body.runs) > config.CLAIM_MAX_RUNS:
        raise HTTPException(status_code=422, detail="Too many scores")
    _last_claim_at[user.id] = now

    games = {g.slug: g for g in db.query(Game).filter(Game.slug.in_({r.game for r in body.runs})).all()}
    now_ts = now.replace(tzinfo=datetime.timezone.utc).timestamp()
    oldest = now_ts - config.CLAIM_MAX_AGE_DAYS * 86400
    added: dict[str, list[tuple[int, datetime.datetime]]] = {}
    for r in body.runs:
        cap = SCORE_CAPS.get(r.game, config.MAX_SCORE)
        if r.game not in games or not 0 <= r.score <= cap:
            continue
        at = min(r.at / 1000, now_ts)
        if at < oldest:
            continue
        # Whole seconds, like the column: a repeat of a claim whose answer got lost must match.
        when = datetime.datetime.fromtimestamp(int(at), datetime.timezone.utc).replace(tzinfo=None)
        if db.query(Score.id).filter_by(user_id=user.id, game_id=games[r.game].id, score=r.score, created_at=when).first():
            continue
        db.add(Score(user_id=user.id, game_id=games[r.game].id, score=r.score, coins_earned=0, created_at=when))
        added.setdefault(r.game, []).append((r.score, when))
    db.commit()

    unlocked = []
    for slug, runs in added.items():
        _record_play(db, user.id, games[slug].id, max(w for _, w in runs), len(runs))
        _prune_scores(db, user.id, games[slug].id)
        unlocked += evaluate_achievements(db, user, slug, max(s for s, _ in runs))
    return {"added": sum(len(r) for r in added.values()), "unlocked": unlocked}


@router.get("/home")
def home(user: User = Depends(auth.current_user), db: OrmSession = Depends(get_db)):
    """What the home screen shows about this player: each board they have played (most
    recent first) and their level."""
    boards = {}
    for slug, best, runs, last in (
            db.query(Game.slug, func.max(Score.score), func.count(Score.id), func.max(Score.created_at))
            .join(Score, Score.game_id == Game.id)
            .filter(Score.user_id == user.id).group_by(Game.slug).all()):
        boards[slug] = {"board": slug, "best": best, "plays": runs, "last": last}
    for slug, plays, last in (
            db.query(Game.slug, GamePlay.plays, GamePlay.last_played_at)
            .join(GamePlay, GamePlay.game_id == Game.id)
            .filter(GamePlay.user_id == user.id).all()):
        if slug in boards:
            boards[slug].update(plays=plays, last=last)
    rows = sorted(boards.values(), key=lambda b: b["last"], reverse=True)
    medals = db.query(func.count()).select_from(UserAchievement).filter_by(user_id=user.id).scalar()
    return {
        "boards": [{"board": b["board"], "best": b["best"], "plays": b["plays"],
                    "lastPlayed": b["last"].isoformat() + "Z"} for b in rows],   # stored as naive UTC
        "level": level_for(sum(b["plays"] for b in rows), medals),
    }


@router.get("/leaderboard/personal")
def leaderboard_personal(game: str = Query(...), user: User = Depends(auth.current_user),
                         db: OrmSession = Depends(get_db)):
    g = get_game_or_404(db, game)
    return _personal_rows(db, user.id, g.id)


@router.get("/leaderboard/global")
def leaderboard_global(game: str = Query(...), db: OrmSession = Depends(get_db)):
    g = get_game_or_404(db, game)
    # One row per player — their best run (tie-break by earliest). Window function.
    rn = func.row_number().over(
        partition_by=Score.user_id,
        order_by=(Score.score.desc(), Score.id.asc()),
    ).label("rn")
    best = (db.query(Score.user_id.label("uid"), Score.score.label("score"),
                     Score.coins_earned.label("coins"), rn)
            .filter(Score.game_id == g.id).subquery())
    rows = (db.query(User.username, best.c.score, best.c.coins, PlayerStatus.name_hidden)
            .join(User, User.id == best.c.uid)
            .outerjoin(PlayerStatus, PlayerStatus.user_id == User.id)
            .filter(best.c.rn == 1, User.show_on_leaderboard.is_(True))
            .order_by(best.c.score.desc()).limit(20).all())
    return [{"username": moderation.shown_name(un, hid), "score": sc, "coins": co} for un, sc, co, hid in rows]  # [] when empty (T7)


@router.post("/store/buy")
def store_buy(body: BuyBody, user: User = Depends(auth.current_user), db: OrmSession = Depends(get_db)):
    if body.kind == "avatar":
        av = db.get(Avatar, body.key)
        if not av:
            raise HTTPException(status_code=422, detail="Unknown avatar")
        if db.query(UserAvatar).filter_by(user_id=user.id, avatar_key=av.key).first() or av.price == 0:
            raise HTTPException(status_code=409, detail="Already owned")
        if user.coins < av.price:
            raise HTTPException(status_code=402, detail="Not enough coins")
        user.coins -= av.price
        db.add(UserAvatar(user_id=user.id, avatar_key=av.key))
    elif body.kind == "item":
        it = db.get(StoreItem, body.key)
        if not it:
            raise HTTPException(status_code=422, detail="Unknown item")
        if user.coins < it.price:
            raise HTTPException(status_code=402, detail="Not enough coins")
        user.coins -= it.price
        grant = ITEM_GRANT.get(it.key, 1)  # one purchase can grant a pack of charges
        row = db.query(UserItem).filter_by(user_id=user.id, item_key=it.key).first()
        if row:
            row.quantity += grant
        else:
            db.add(UserItem(user_id=user.id, item_key=it.key, quantity=grant))
    else:
        raise HTTPException(status_code=422, detail="kind must be 'avatar' or 'item'")
    db.commit()
    db.refresh(user)
    return public_user(db, user)


@router.post("/use")
def use_item(body: UseBody, user: User = Depends(auth.current_user), db: OrmSession = Depends(get_db)):
    row = db.query(UserItem).filter_by(user_id=user.id, item_key=body.item).first()
    if not row or row.quantity <= 0:
        raise HTTPException(status_code=409, detail="You don't have that item")
    row.quantity -= 1
    db.commit()
    db.refresh(user)
    return public_user(db, user)


@router.get("/achievements")
def list_achievements(game: str = Query(None), user: User = Depends(auth.current_user),
                      db: OrmSession = Depends(get_db)):
    have = {ua.achievement_key for ua in db.query(UserAchievement).filter_by(user_id=user.id).all()}
    out = []
    for a in db.query(Achievement).order_by(Achievement.game, Achievement.threshold).all():
        if game and a.game and a.game != game:
            continue
        out.append({"key": a.key, "name": a.name, "description": a.description,
                    "game": a.game, "unlocked": a.key in have})
    return out
