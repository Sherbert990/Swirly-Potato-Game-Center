"""The iPhone and iPad app signs in with a token; the website keeps its cookie."""
import pytest

from backend import config

APP = {"X-Client": "app"}
ME = {"username": "Appy", "password": "hunter2"}


@pytest.fixture
def token(client):
    r = client.post("/api/register", json=ME, headers=APP)
    assert r.status_code == 200 and not client.cookies and "set-cookie" not in r.headers
    return {"Authorization": "Bearer " + r.json()["token"]}


def test_token_works_everywhere_a_cookie_does(client, token):
    assert client.get("/api/me").status_code == 401
    me = client.get("/api/me", headers=token)
    assert me.json()["username"] == "Appy" and "token" not in me.json()
    assert client.post("/api/score", json={"game": "echo", "score": 5, "coins": 2}, headers=token).status_code == 200
    again = client.post("/api/login", json=ME, headers=APP).json()["token"]
    assert client.get("/api/me", headers={"Authorization": f"Bearer {again}"}).status_code == 200


def test_logout_ends_the_token(client, token):
    client.post("/api/logout", headers=token)
    assert client.get("/api/me", headers=token).status_code == 401


def test_the_website_never_sees_a_token(client):
    r = client.post("/api/register", json=ME)
    assert "token" not in r.json() and "httponly" in r.headers["set-cookie"].lower()
    assert "token" not in client.post("/api/login", json=ME).json()


@pytest.mark.parametrize("bad", ["Bearer", "Bearer ", "Bearer nope", "Basic abc"])
def test_bad_headers(client, bad):
    assert client.get("/api/me", headers={"Authorization": bad}).status_code == 401


def test_a_bad_token_is_not_rescued_by_a_cookie(client):
    client.post("/api/register", json=ME)
    assert client.get("/api/me").status_code == 200
    assert client.get("/api/me", headers={"Authorization": "Bearer nope"}).status_code == 401


def test_only_the_app_may_call_from_another_origin(client):
    ask = {"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type,x-client"}
    ok = client.options("/api/score", headers={"Origin": "capacitor://localhost", **ask})
    assert ok.status_code == 200 and ok.headers["access-control-allow-origin"] == "capacitor://localhost"
    assert "access-control-allow-credentials" not in ok.headers
    no = client.options("/api/score", headers={"Origin": "https://evil.example", **ask})
    assert no.status_code == 400 and "access-control-allow-origin" not in no.headers


def test_app_info(client, monkeypatch):
    assert client.get("/api/app").json() == {"minVersion": "0", "storeUrl": None}
    monkeypatch.setattr(config, "APP_MIN_VERSION", "1.2")
    assert client.get("/api/app").json()["minVersion"] == "1.2"
