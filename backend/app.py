"""
The Stickmen Hub backend (FastAPI, sync). Serves the hub + games same-origin and
the /api contract the Don't Look Down frontend expects.

Route order matters (T10): /api routes are registered FIRST, static mounts LAST,
so the API is never shadowed by the static file server.
"""
import logging
import os
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, FileResponse, HTMLResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import OperationalError

from . import config
from .routes.auth_routes import router as auth_router
from .routes.game_routes import router as game_router
from .routes.moderation_routes import router as moderation_router
from .routes.invite_routes import router as invite_router

REPO = Path(__file__).resolve().parent.parent
log = logging.getLogger("stickmenhub")

app = FastAPI(title="The Stickmen Hub")
# For the app only. No credentials: a cookie is never accepted from another origin.
app.add_middleware(CORSMiddleware, allow_origins=config.APP_ORIGINS, allow_methods=["GET", "POST"],
                   allow_headers=["Authorization", "Content-Type", "X-Client"], max_age=600)


@app.middleware("http")
async def no_cache_for_code(request: Request, call_next):
    """Always revalidate code/markup so SDK/game updates reach users immediately
    (images still cache normally). Prevents stale-JS bugs."""
    resp = await call_next(request)
    p = request.url.path
    if p == "/" or p.endswith((".js", ".css", ".html", ".webmanifest")):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.middleware("http")
async def old_address(request: Request, call_next):
    p = request.url.path
    page = p in ("/", "/privacy", "/support", "/admin") or (p.startswith("/games/") and p.endswith((".html", "/")))
    if config.MOVED_TO and page and request.method == "GET" and request.url.hostname in config.OLD_HOSTS:
        html = (REPO / "moving.html").read_text(encoding="utf-8").replace("__TO__", config.MOVED_TO)
        return HTMLResponse(html, headers={"Cache-Control": "no-store"})
    return await call_next(request)


@app.on_event("startup")
def _init_db():
    """Ensure schema + reference data on boot. create_all only adds MISSING tables
    (never drops/alters), and seed is idempotent — so new-table features deploy
    automatically. Wrapped so a transient DB blip doesn't block startup.
    (Column changes still need a real migration — see TODOs/Alembic.)"""
    try:
        from .db import engine, SessionLocal, Base
        from . import models  # noqa: F401
        from .seed import seed
        Base.metadata.create_all(engine)
        db = SessionLocal()
        try:
            seed(db)
        finally:
            db.close()
        log.info("DB ready (tables ensured, reference data seeded)")
    except Exception as e:  # noqa: BLE001 — never let init crash the boot
        log.error("startup DB init skipped: %s", e)


# --- API first ---
app.include_router(auth_router)
app.include_router(game_router)
app.include_router(moderation_router)
app.include_router(invite_router)


# --- clean error contract (T8): named statuses, never a bare 500, never swallow ---
@app.exception_handler(OperationalError)
async def handle_db_down(request: Request, exc: OperationalError):
    log.error("DB unavailable on %s %s: %s", request.method, request.url.path, exc)
    return JSONResponse(status_code=503, content={"detail": "Service temporarily unavailable, try again"})


@app.exception_handler(Exception)
async def handle_unexpected(request: Request, exc: Exception):
    log.exception("Unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse(status_code=500, content={"detail": "Something went wrong"})


@app.get("/api/app")
def app_info():
    """What the app asks when it opens: whether it is too old to work with this server."""
    return {"minVersion": config.APP_MIN_VERSION, "storeUrl": config.APP_STORE_URL or None}


@app.get("/")
def hub():
    return FileResponse(REPO / "index.html")


@app.get("/privacy")
def privacy():
    return FileResponse(REPO / "privacy.html", headers={"Cache-Control": "no-cache"})


@app.get("/support")
def support():
    return FileResponse(REPO / "support.html", headers={"Cache-Control": "no-cache"})


@app.get("/admin")
def admin():
    return FileResponse(REPO / "admin.html", headers={"Cache-Control": "no-cache"})


@app.get("/moved")
def moved():
    return FileResponse(REPO / "moved.html", headers={"Cache-Control": "no-cache"})


@app.get("/version.json")
def version():
    # App version badge source. no-cache so the latest version always shows.
    return FileResponse(
        REPO / "version.json",
        media_type="application/json",
        headers={"Cache-Control": "no-cache"},
    )


@app.get("/sw.js")
def service_worker():
    # Served from root so its scope covers the whole origin.
    return FileResponse(REPO / "sw.js", media_type="application/javascript")


@app.get("/manifest.webmanifest")
def manifest():
    return FileResponse(REPO / "manifest.webmanifest", media_type="application/manifest+json")


# --- static LAST, specific prefixes ---
app.mount("/assets", StaticFiles(directory=str(REPO / "assets")), name="assets")
app.mount("/shared", StaticFiles(directory=str(REPO / "shared")), name="shared")
app.mount("/games", StaticFiles(directory=str(REPO / "games"), html=True), name="games")
if (REPO / "design").is_dir():
    app.mount("/design", StaticFiles(directory=str(REPO / "design")), name="design")
