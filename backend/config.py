"""Runtime configuration, driven by environment variables (DESIGN.md T11).

Local/dev reads `backend/.env` (gitignored). In production (Railway) the platform
injects these as real environment variables — there is no .env file in prod.
"""
import os
from pathlib import Path
from dotenv import load_dotenv

# Load the repo-root .env explicitly so it works regardless of the working
# directory. (In prod the platform injects real env vars and there is no file.)
load_dotenv(Path(__file__).resolve().parent.parent / ".env")

ENV = os.getenv("ENV", "dev")  # "dev" | "prod"

# Never hardcode secrets. In prod this MUST be set in the environment.
SECRET_KEY = os.getenv("SECRET_KEY", "dev-insecure-change-me")

# MySQL by design (D2). utf8mb4 so emoji usernames behave.
def _normalize_db_url(url: str) -> str:
    """Be forgiving about the DB URL form. Railway/hosts hand out `mysql://…`,
    which SQLAlchemy maps to the (uninstalled) MySQLdb driver. Force PyMySQL and
    ensure utf8mb4 so a pasted Railway URL just works."""
    if url.startswith("mysql://"):
        url = "mysql+pymysql://" + url[len("mysql://"):]
    if url.startswith("mysql+pymysql://") and "charset=" not in url:
        url += ("&" if "?" in url else "?") + "charset=utf8mb4"
    return url


DATABASE_URL = _normalize_db_url(os.getenv(
    "DATABASE_URL",
    "mysql+pymysql://root@127.0.0.1:3306/gamecenter?charset=utf8mb4",
))

# Cookie flags from config (T11): Secure only in prod so http:// dev still works.
COOKIE_SECURE = ENV == "prod"
COOKIE_SAMESITE = "lax"

# The iPhone and iPad app. Its pages come from the device, so a cookie for this site never
# reaches us from there: it signs in with a token instead (auth.sign_in). These are the
# only other origins that may call /api.
APP_ORIGINS = [o.strip() for o in os.getenv("APP_ORIGINS", "capacitor://localhost").split(",") if o.strip()]
APP_MIN_VERSION = os.getenv("APP_MIN_VERSION", "").strip() or "0"   # older apps ask the player to update
APP_STORE_URL = os.getenv("APP_STORE_URL", "").strip()
SESSION_DAYS = 30

# A new address for the website. While MOVED_TO is set (https://new.example.com), pages asked
# for on the OLD_HOSTS send players there with what they saved (moving.html). /api and files
# still answer on the old address, for pages that were already open. Empty: nothing moves.
MOVED_TO = os.getenv("MOVED_TO", "").strip().rstrip("/")
OLD_HOSTS = ("swirly-potato.charlottexue.com", "swirly-potato.up.railway.app")

# Anti-cheat sanity caps (D3 / T5). Server is the source of truth for the wallet.
MAX_COINS_PER_SUBMIT = 1000   # clamp coins credited per score submission
MAX_SCORE = 1_000_000         # fallback cap; per-board caps come from the catalog (SCORE_CAPS)
SCORE_MIN_INTERVAL_SEC = 2    # basic rate limit between score posts per user
SCORES_KEEP_PER_GAME = 50     # bound the scores table: keep each user's best N per game (>= personal board size 20)

# Scores played without an account, handed over at sign-up (POST /api/claim). They come
# from the player's own device, so: no coins, normal score caps, few, and recent.
CLAIM_MAX_RUNS = 50
CLAIM_MAX_AGE_DAYS = 30
CLAIM_MIN_INTERVAL_SEC = 60

# Login hardening (Phase 7): lock out brute-force after too many fails in a window.
LOGIN_MAX_FAILS = 5
LOGIN_WINDOW_SEC = 300

# Email at sign-up. Off until both are set, so the site never asks for an address it
# can't send a code to. Codes go out through Resend's HTTPS API (https://resend.com).
RESEND_API_KEY = os.getenv("RESEND_API_KEY", "")
EMAIL_FROM = os.getenv("EMAIL_FROM", "")   # e.g. The Stickmen Hub <hello@example.com>, on a domain verified at Resend
EMAIL_VERIFY_DAYS = 7          # play right away, verify within this long
EMAIL_CODE_MINUTES = 60
EMAIL_CODE_TRIES = 5           # wrong guesses before a new code is needed
EMAIL_RESEND_SEC = 60
EMAIL_MAX_PER_DAY = 5          # codes per address and per account, so nobody's inbox can be flooded


# Shown on /support once set. Leave empty until someone reads that inbox.
SUPPORT_EMAIL = os.getenv("SUPPORT_EMAIL", "").strip()


# Reports about players. /admin stays off until ADMIN_KEY (16 characters or more) is set.
ADMIN_KEY = os.getenv("ADMIN_KEY", "").strip()
REPORTS_TO_HIDE = 3           # this many players reporting a name hides it until someone looks
REPORTS_PER_DAY = 20          # per player


def email_on() -> bool:
    return bool(RESEND_API_KEY and EMAIL_FROM)


# Friend invites (backend/invites.py). Change the reward or the pack here; the screens read
# both from the server. Pack keys are store keys from shared/catalog.json.
INVITE_COINS = 500            # to the player whose link was used, for each friend who confirms their email
INVITE_GAMES = 3              # friends under 13 give no email: paid once they finish this many games
STARTER_PACK = {              # to the new player who came in on a link
    "coins": 100,
    "items": {"extra_life": 3, "revive": 3, "arch_golden_arrow": 3, "orbit_revive": 3},
    "avatars": ["dld-nova"],
}
STARTER_PACK_MODES = {        # where each item works: its Play button starts this mode
    "extra_life": "Hard Mode", "revive": "Classic", "arch_golden_arrow": "Levels", "orbit_revive": "Infinity",
}
