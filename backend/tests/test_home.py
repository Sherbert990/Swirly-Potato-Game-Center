"""/api/home: what the home screen shows about a player (boards played, level)."""
import datetime

from backend.models import GamePlay, Score, User, Game
from backend.routes._common import level_for


def reg(client, username="Homer"):
    return client.post("/api/register", json={"username": username, "password": "hunter2"})


def earn(client, game, score):
    r = client.post("/api/score", json={"game": game, "score": score, "coins": 0})
    assert r.status_code == 200, r.text


def test_home_needs_sign_in(client):
    assert client.get("/api/home").status_code == 401


def test_new_player_is_level_one_with_nothing_played(client):
    reg(client)
    assert client.get("/api/home").json() == {"boards": [], "level": {"level": 1, "xp": 0, "need": 200}}


def test_best_plays_and_most_recent_first(client):
    reg(client)
    for score in (5, 9, 2):
        earn(client, "echo", score)
    earn(client, "orbit-dodge", 40)
    boards = client.get("/api/home").json()["boards"]
    assert [b["board"] for b in boards] == ["orbit-dodge", "echo"]
    assert (boards[1]["best"], boards[1]["plays"]) == (9, 3)
    assert boards[0]["lastPlayed"].endswith("Z")


def test_a_pruned_low_score_still_counts_as_a_play(client, monkeypatch):
    from backend import config
    monkeypatch.setattr(config, "SCORES_KEEP_PER_GAME", 1)
    reg(client)
    earn(client, "echo", 9)
    earn(client, "echo", 1)   # pruned straight away
    assert client.get("/api/home").json()["boards"][0]["plays"] == 2


def test_runs_from_before_play_counts_are_kept(client, db_session):
    reg(client)
    uid = db_session.query(User.id).filter_by(username="Homer").scalar()
    gid = db_session.query(Game.id).filter_by(slug="echo").scalar()
    old = datetime.datetime(2026, 1, 2, 3, 4, 5)
    db_session.add_all([Score(user_id=uid, game_id=gid, score=s, coins_earned=0, created_at=old) for s in (3, 4)])
    db_session.commit()
    assert db_session.query(GamePlay).filter_by(user_id=uid).count() == 0
    b = client.get("/api/home").json()["boards"][0]
    assert (b["best"], b["plays"], b["lastPlayed"]) == (4, 2, "2026-01-02T03:04:05Z")
    earn(client, "echo", 1)
    assert client.get("/api/home").json()["boards"][0]["plays"] == 3


def test_players_do_not_see_each_other(client):
    reg(client, "One")
    earn(client, "echo", 5)
    reg(client, "Two")
    assert client.get("/api/home").json()["boards"] == []


def test_levels():
    assert level_for(19, 0) == {"level": 1, "xp": 190, "need": 200}
    assert level_for(20, 0) == {"level": 2, "xp": 0, "need": 300}
    assert level_for(24, 10) == {"level": 3, "xp": 240, "need": 400}
