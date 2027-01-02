"""The old address sends players to the new one, but only once MOVED_TO is set."""
import pytest
from backend import config

OLD = {"host": "swirly-potato.charlottexue.com"}
NEW = "https://stickmenhub.charlottexue.com"


def test_off_by_default(client):
    assert config.MOVED_TO == ""
    assert "has moved" not in client.get("/", headers=OLD).text


@pytest.mark.parametrize("path", ["/", "/privacy", "/games/echo/index.html", "/?invite=abc"])
def test_old_pages_hand_over(client, monkeypatch, path):
    monkeypatch.setattr(config, "MOVED_TO", NEW)
    r = client.get(path, headers=OLD)
    assert r.status_code == 200 and "has moved" in r.text and NEW in r.text and "__TO__" not in r.text
    assert r.headers["cache-control"] == "no-store"


def test_everything_else_stays(client, monkeypatch):
    monkeypatch.setattr(config, "MOVED_TO", NEW)
    assert client.get("/api/app", headers=OLD).json()["minVersion"]
    assert "GameCenter" in client.get("/shared/gamecenter.js", headers=OLD).text
    assert "has moved" not in client.get("/", headers={"host": "stickmenhub.charlottexue.com"}).text
    assert client.get("/moved", headers={"host": "stickmenhub.charlottexue.com"}).status_code == 200
