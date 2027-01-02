"""
Data model (DESIGN.md §5). Sync SQLAlchemy 2.0, explicit String lengths and
utf8mb4 so MySQL behaves (eng review). Avatars/items use stable string keys.

  users 1───* scores *───1 games
  users 1───* sessions
  users *───* avatars      (user_avatars)
  users *───* store_items  (user_items, with quantity)
"""
import datetime
from typing import Optional

from sqlalchemy import String, Integer, Boolean, DateTime, Date, ForeignKey, Index, Text, func
from sqlalchemy.dialects import mysql
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base

UTF8 = {"mysql_charset": "utf8mb4"}


class User(Base):
    __tablename__ = "users"
    __table_args__ = (UTF8,)
    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    username: Mapped[str] = mapped_column(String(32), nullable=False)            # display
    username_key: Mapped[str] = mapped_column(String(32), unique=True, nullable=False)  # case-folded unique
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    coins: Mapped[int] = mapped_column(Integer, nullable=False, default=0)       # the shared wallet
    current_avatar_key: Mapped[Optional[str]] = mapped_column(String(40))
    show_on_leaderboard: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime.datetime] = mapped_column(DateTime, server_default=func.now())


class Session(Base):
    """DB-backed sessions (D1) — survive restarts, support server-side logout."""
    __tablename__ = "sessions"
    __table_args__ = (UTF8,)
    token: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    expires_at: Mapped[datetime.datetime] = mapped_column(DateTime, nullable=False)


class Game(Base):
    __tablename__ = "games"
    __table_args__ = (UTF8,)
    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    slug: Mapped[str] = mapped_column(String(40), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(80), nullable=False)


class Avatar(Base):
    __tablename__ = "avatars"
    __table_args__ = (UTF8,)
    key: Mapped[str] = mapped_column(String(40), primary_key=True)
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    source_game: Mapped[Optional[str]] = mapped_column(String(40))
    price: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    is_premium: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class StoreItem(Base):
    __tablename__ = "store_items"
    __table_args__ = (UTF8,)
    key: Mapped[str] = mapped_column(String(40), primary_key=True)
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    type: Mapped[str] = mapped_column(String(20), nullable=False)  # boost | extra_life | doubler | revive | headstart
    price: Mapped[int] = mapped_column(Integer, nullable=False)


class Score(Base):
    __tablename__ = "scores"
    # Index powers the global leaderboard (T7).
    __table_args__ = (Index("ix_scores_game_score", "game_id", "score"), UTF8)
    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    game_id: Mapped[int] = mapped_column(ForeignKey("games.id"), nullable=False)
    score: Mapped[int] = mapped_column(Integer, nullable=False)
    coins_earned: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime.datetime] = mapped_column(DateTime, server_default=func.now())


class UserAvatar(Base):
    __tablename__ = "user_avatars"
    __table_args__ = (UTF8,)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    avatar_key: Mapped[str] = mapped_column(ForeignKey("avatars.key"), primary_key=True)


class UserItem(Base):
    __tablename__ = "user_items"
    __table_args__ = (UTF8,)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    item_key: Mapped[str] = mapped_column(ForeignKey("store_items.key"), primary_key=True)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class Achievement(Base):
    """Achievement definitions (seeded). game='' means any game."""
    __tablename__ = "achievements"
    __table_args__ = (UTF8,)
    key: Mapped[str] = mapped_column(String(40), primary_key=True)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    description: Mapped[str] = mapped_column(String(160), nullable=False)
    game: Mapped[str] = mapped_column(String(40), nullable=False, default="")
    metric: Mapped[str] = mapped_column(String(16), nullable=False)  # 'score' | 'coins'
    threshold: Mapped[int] = mapped_column(Integer, nullable=False)


class UserAchievement(Base):
    __tablename__ = "user_achievements"
    __table_args__ = (UTF8,)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    achievement_key: Mapped[str] = mapped_column(ForeignKey("achievements.key"), primary_key=True)
    unlocked_at: Mapped[datetime.datetime] = mapped_column(DateTime, server_default=func.now())


class UserPfp(Base):
    """Custom profile picture: a small data-URL image the player uploads.
    Own table (not a users column) so create_all can add it on deploy without
    an ALTER; base64 is ASCII so 60k chars fit MySQL TEXT (64KB)."""
    __tablename__ = "user_pfp"
    __table_args__ = (UTF8,)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    data: Mapped[str] = mapped_column(Text, nullable=False)  # data:image/...;base64,...
    updated_at: Mapped[datetime.datetime] = mapped_column(DateTime, server_default=func.now())


class UserDaily(Base):
    """Daily streak (Phase 7). One row per user; bonus awarded on the first visit
    of each new day (day 1 gives a streak but no bonus)."""
    __tablename__ = "user_daily"
    __table_args__ = (UTF8,)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    last_date: Mapped[datetime.date] = mapped_column(Date, nullable=False)
    streak: Mapped[int] = mapped_column(Integer, nullable=False, default=1)


class UserEmail(Base):
    """The address a player signed up with, and the code that proves it is theirs.
    Only accounts made since emails were switched on have a row; older accounts don't
    need one. Never sent to other players. A new table (not users columns), so
    create_all adds it on deploy without an ALTER."""
    __tablename__ = "user_emails"
    __table_args__ = (UTF8,)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    email: Mapped[str] = mapped_column(String(254), nullable=False)
    due_at: Mapped[datetime.datetime] = mapped_column(DateTime, nullable=False)   # verify by then, or the account waits
    verified_at: Mapped[Optional[datetime.datetime]] = mapped_column(DateTime)
    code_hash: Mapped[Optional[str]] = mapped_column(String(64))
    code_expires_at: Mapped[Optional[datetime.datetime]] = mapped_column(DateTime)
    code_tries: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class GamePlay(Base):
    """How often, and when, a player last finished a run on a board. Scores are pruned
    to each player's best runs, so they can't answer either. A new table (not columns),
    so create_all adds it on deploy without an ALTER."""
    __tablename__ = "game_plays"
    __table_args__ = (UTF8,)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    game_id: Mapped[int] = mapped_column(ForeignKey("games.id"), primary_key=True)
    plays: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # MySQL's plain DATETIME keeps whole seconds; keep fractions so quick plays stay in order.
    last_played_at: Mapped[datetime.datetime] = mapped_column(
        DateTime().with_variant(mysql.DATETIME(fsp=6), "mysql"), nullable=False)


class InviteCode(Base):
    """The code in a player's invite link. Made the first time they open Invite."""
    __tablename__ = "invite_codes"
    __table_args__ = (UTF8,)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    code: Mapped[str] = mapped_column(String(16), unique=True, nullable=False)


class Invite(Base):
    """A new player who signed up from a friend's link. Keyed by the new player, so an
    account can only ever count once."""
    __tablename__ = "invites"
    __table_args__ = (UTF8,)
    friend_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    inviter_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False)
    coins: Mapped[int] = mapped_column(Integer, nullable=False, default=0)   # paid to the inviter
    paid_at: Mapped[Optional[datetime.datetime]] = mapped_column(DateTime)     # None while the friend still has to confirm
    seen: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)  # has the inviter been told
    created_at: Mapped[datetime.datetime] = mapped_column(DateTime, nullable=False)


class PlayerReport(Base):
    """One player telling us about another. One report per pair."""
    __tablename__ = "player_reports"
    __table_args__ = (UTF8,)
    reporter_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    target_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    reason: Mapped[str] = mapped_column(String(16), nullable=False)   # 'name' | 'cheating'
    created_at: Mapped[datetime.datetime] = mapped_column(DateTime, nullable=False)


class PlayerStatus(Base):
    """Set by reports or from /admin. No row means nothing is wrong."""
    __tablename__ = "player_status"
    __table_args__ = (UTF8,)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    name_hidden: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    name_ok: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)   # looked at and fine: reports don't hide it
    blocked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)   # can't sign in


class PasswordReset(Base):
    """The latest code for choosing a new password. Gone once it is used."""
    __tablename__ = "password_resets"
    __table_args__ = (UTF8,)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    code_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    expires_at: Mapped[datetime.datetime] = mapped_column(DateTime, nullable=False)
    tries: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
