# Deploy — Railway (Phase 3)

The whole app (hub + games + API) is one FastAPI service, served same-origin, so
session cookies "just work" on the Railway domain over HTTPS.

## One-time setup (Railway dashboard)

1. **New Project → Deploy from GitHub repo** → pick `Swirly-Potato-Game-Center`.
2. **Add a MySQL database** to the project (this is your **production** DB — separate
   from the staging DB you develop against).
3. In the **web service → Variables**, set:
   - `DATABASE_URL` = the prod MySQL string in SQLAlchemy form:
     `mysql+pymysql://USER:PASS@HOST:PORT/DBNAME?charset=utf8mb4`
     (convert Railway's `mysql://…` → `mysql+pymysql://…` and add `?charset=utf8mb4`)
   - `SECRET_KEY` = `openssl rand -hex 32`
   - `ENV` = `prod`   (turns on Secure cookies)
   - `AUTO_INIT_DB` = `1`   (first deploy only — creates tables + seeds; can remove after)
4. Deploy. Railway uses `Procfile` (`uvicorn backend.app:app --host 0.0.0.0 --port $PORT`)
   and root `requirements.txt`.

## Verify
- Open the Railway URL → the hub loads.
- `…/games/dont-look-down/dont_look_down.html` → sign up, climb, score saves,
  appears on the leaderboard.

## Email at sign-up
Off until both variables below are set. Then new players pick Under 13 or 13 or older
(never stored). From 13 up they also give an email, can play right away, and have 7 days to type in
the code we send. Under 13 it's just a username and password. Older accounts aren't asked.
1. Make a [Resend](https://resend.com) account, add a domain and put its DNS records in place.
2. In Railway → Variables set `RESEND_API_KEY` and `EMAIL_FROM`
   (`The Stickmen Hub <hello@your-domain>`).

## Contact address
`/support` shows a contact address once `SUPPORT_EMAIL` is set in Railway → Variables. Set it
only when the inbox works and someone reads it. Until then the page says it's being set up.

## Player reports
Set `ADMIN_KEY` in Railway → Variables to a long random key (16 characters or more), then open
`/admin` and type it in. There you can clear a report, hide a name or block a player. Until it's
set the page is off, but a name that 3 players report is still hidden.

## The iPhone and iPad app
`app/` packs the same pages with Capacitor 9 (Node 24, Xcode 27). `app/build.js` copies them, sets
the server address and leaves out the Google tag. The app's version is in `app/package.json`.
```
cd app && npm ci && npm run build     # then open app/ios/App/App.xcodeproj on a Mac
```
The `ios` workflow builds it on GitHub's Macs, walks through the games in an iPhone and an iPad
simulator against a throwaway server, and keeps the pictures ("shots") for 7 days. Pages are
packed into the app, so a website change reaches it only with a new app version.

To send a build to TestFlight, run the `testflight` workflow by hand from master. The secrets it
needs are listed at the top of `.github/workflows/testflight.yml`. What the app collects is in
`app/ios/App/App/PrivacyInfo.xcprivacy`; keep it in step with `privacy.html`.

## Notes
- After the first successful deploy you can unset `AUTO_INIT_DB` (tables exist).
  Once Alembic migrations land, drop it entirely and run migrations on release.
- The website signs in with a same-origin cookie. The iPhone and iPad app loads from
  `capacitor://localhost`, so it uses a token instead (`auth.sign_in`, `APP_ORIGINS`).
  Raise `APP_MIN_VERSION` to make older apps ask for an update (`APP_STORE_URL` is the link).
- Keep prod creds ONLY in Railway Variables — never in the repo.

## Changing the website's address

1. Add the new domain in Railway and its DNS records, and check that the new address opens the game.
2. Set `MOVED_TO` in Railway to the new address (`https://...`, no slash at the end). Pages on the
   old addresses (`OLD_HOSTS` in `backend/config.py`) then send players over, with guest scores and
   progress (`moving.html` to `moved.html`). Players with accounts sign in again.
3. Keep the old domain in Railway and in DNS for as long as players may still come by it. Removing
   `MOVED_TO` undoes the move.
