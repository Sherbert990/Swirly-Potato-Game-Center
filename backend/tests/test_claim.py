"""POST /api/claim: scores played without an account move over at sign-up, with limits."""
import time

import pytest

from backend import config
from backend.routes import game_routes


@pytest.fixture(autouse=True)
def _fresh_limits(monkeypatch):
    monkeypatch.setattr(config, "CLAIM_MIN_INTERVAL_SEC", 0)
    game_routes._last_claim_at.clear()


def reg(client, username="Gus"):
    assert client.post("/api/register", json={"username": username, "password": "hunter2"}).status_code == 200


def run(game="echo", score=5, ago=60):
    return {"game": game, "score": score, "at": int((time.time() - ago) * 1000)}


def claim(client, *runs):
    return client.post("/api/claim", json={"runs": list(runs)})


def test_needs_an_account(client):
    assert claim(client, run()).status_code == 401


def test_scores_move_over_without_coins(client):
    reg(client)
    r = claim(client, run(score=5, ago=300), run(score=9, ago=200), run("orbit-dodge", 40, ago=100))
    assert r.status_code == 200, r.text
    assert r.json()["added"] == 3
    assert client.get("/api/me").json()["coins"] == 0
    home = client.get("/api/home").json()
    assert [(b["board"], b["best"], b["plays"]) for b in home["boards"]] == [("orbit-dodge", 40, 1), ("echo", 9, 2)]
    top = client.get("/api/leaderboard/global", params={"game": "echo"}).json()
    assert ("Gus", 9, 0) in [(x["username"], x["score"], x["coins"]) for x in top]


def test_bad_runs_are_skipped_not_fatal(client):
    reg(client)
    r = claim(client, run(score=7), run("no-such-game"), run(score=-1), run("dont-look-down", config.MAX_SCORE + 1),
              run(ago=(config.CLAIM_MAX_AGE_DAYS + 1) * 86400), {"game": "echo", "score": 3, "at": 10 ** 17})
    assert r.json()["added"] == 2                     # the good one, and the one from "the future" (counted as now)
    assert client.get("/api/home").json()["boards"][0]["plays"] == 2


def test_repeating_a_claim_adds_nothing(client):
    reg(client)
    runs = [run(score=7), run("orbit-dodge", 12)]
    assert claim(client, *runs).json()["added"] == 2
    assert claim(client, *runs).json()["added"] == 0


def test_limits_how_many_and_how_often(client, monkeypatch):
    reg(client)
    assert claim(client, *[run(score=i) for i in range(config.CLAIM_MAX_RUNS + 1)]).status_code == 422
    monkeypatch.setattr(config, "CLAIM_MIN_INTERVAL_SEC", 60)
    assert claim(client, run()).status_code == 200
    assert claim(client, run(score=6)).status_code == 429


def test_old_claimed_runs_do_not_hide_a_newer_play(client):
    reg(client)
    client.post("/api/score", json={"game": "echo", "score": 3, "coins": 0})
    before = client.get("/api/home").json()["boards"][0]["lastPlayed"]
    assert claim(client, run(score=8, ago=3600)).json()["added"] == 1
    b = client.get("/api/home").json()["boards"][0]
    assert (b["best"], b["plays"], b["lastPlayed"]) == (8, 2, before)
