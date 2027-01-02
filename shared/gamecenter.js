/*
 * The Stickmen Hub — Game Center SDK (shared by all games).
 *
 * Speaks the normalized backend contract (DESIGN.md §4): avatar KEYS, and
 * {game, score, coins}. Loaded as a classic script that sets window.GameCenter,
 * so games can use it whether or not they're ES modules.
 *
 * Every method resolves to { ok, status, data, error }:
 *   - data  : the server's normalized JSON (user object, or leaderboard array)
 *   - error : a user-safe message string when ok === false, else null
 *
 * A new game needs only:
 *   const r = await GameCenter.submitScore('my-game', score, coins);
 *   if (r.ok) updateWallet(r.data.coins);
 * It never reimplements auth, the wallet, the store, or leaderboards.
 */
(function (global) {
  // ===== Shared design tokens — make all SDK chrome theme-aware =====
  // The hub is the north star; these mirror its light/dark palette so the Store,
  // Leaderboards & Settings follow the theme on every page (hub + games).
  const GC_TOKENS = `
  :root{
    --gc-plate-bg:#eef4fb; --gc-plate:url('/design/hub/background.png');
    --gc-panel:rgba(255,255,255,.94); --gc-ink:#243a5e; --gc-muted:#5a6b86;
    --gc-line:rgba(190,205,230,.9); --gc-accent:#7d2ae8; --gc-accent2:#1d9e75;
    --gc-coin:#c8920c; --gc-on-accent:#fff; --gc-accent-ink:#7d2ae8; --gc-accent-rgb:125,42,232; --gc-chip:#f4f7fc; --gc-chip-line:#dbe4f3;
    --gc-field:#f1ecfb; --gc-field-ink:#6a5d86; --gc-row-line:#eef1f6;
    --gc-scrim:rgba(40,60,110,.30); --gc-shadow:0 10px 40px rgba(40,60,110,.25);
  }
  body[data-theme="dark"]{
    --gc-plate-bg:#0e1226; --gc-plate:none;
    --gc-panel:rgba(22,28,48,.94); --gc-ink:#e7edfb; --gc-muted:#9aa8c6;
    --gc-line:rgba(80,60,135,.9); --gc-accent:#9b6bff; --gc-accent2:#2bbf95;
    --gc-coin:#ffd479; --gc-on-accent:#fff; --gc-accent-ink:#9b6bff; --gc-accent-rgb:155,107,255; --gc-chip:#231d44; --gc-chip-line:#34285c;
    --gc-field:#2a2150; --gc-field-ink:#a596d0; --gc-row-line:#2a2150;
    --gc-scrim:rgba(6,8,20,.66); --gc-shadow:0 10px 40px rgba(0,0,0,.55);
  }`;

  // ===== Inside the iPhone and iPad app =====
  // The app's pages come from the device and set window.GC_APP = {server, version} before this
  // script. Calls then go to that server with a token, because a cookie can't follow them there.
  // On the website GC_APP isn't set and the cookie does the job, out of reach of scripts.
  const APP = global.GC_APP || null, SERVER = APP ? APP.server : '', TOKEN_KEY = 'gc:token';
  const headers = (json) => {
    const h = json ? { 'Content-Type': 'application/json' } : {}, token = APP && stored(TOKEN_KEY);
    if (APP) h['X-Client'] = 'app';
    if (token) h.Authorization = 'Bearer ' + token;
    return h;
  };

  async function send(path, method, body) {
    const opts = { method: method || 'GET', credentials: APP ? 'omit' : 'same-origin', headers: headers(body !== undefined) };
    if (body !== undefined) opts.body = JSON.stringify(body);
    const r = await call(path, opts);
    if (APP) {
      if (r.ok && r.data && r.data.token) { store(TOKEN_KEY, r.data.token); delete r.data.token; }
      else if (path === '/api/logout' || (r.ok && path === '/api/account/delete') || (r.status === 401 && path === '/api/me')) store(TOKEN_KEY, null);
    }
    return r;
  }
  async function call(path, opts) {
    let res, data = {};
    try {
      res = await fetch(SERVER + path, opts);
      try { data = await res.json(); } catch (e) { data = {}; }
    } catch (e) {
      // Network failure (offline, server down) — surfaced, never silent.
      return { ok: false, status: 0, data: {}, error: "Can't reach the server" };
    }
    if (!res.ok) {
      return { ok: false, status: res.status, data,
               error: (data && (data.detail || data.error)) || 'Something went wrong' };
    }
    return { ok: true, status: res.status, data, error: null };
  }

  // ===== Guests: play first, sign in later =====
  // Without an account every game still works, unchanged: the SDK answers the same calls
  // from this device. /api/me gives a guest player ({guest: true, username: 'Guest'}, no
  // coins), scores go into localStorage, and signing up sends them to POST /api/claim.
  // A guest never earns coins, so the wallet stays something only the server hands out.
  const RUNS_KEY = 'gc:guest:runs', FLAG_KEY = 'gc:guest', AVATAR_KEY = 'gc:guest:avatar';
  const MAX_GUEST_RUNS = 50;                    // the server takes this many at sign-up
  let isGuest = false;                          // set by /api/me, or by a session that ran out
  const memory = {};                            // stands in when localStorage is blocked
  function stored(key) { try { const v = localStorage.getItem(key); if (v !== null) return v; } catch (e) {} return key in memory ? memory[key] : null; }
  function store(key, val) {
    memory[key] = val;
    try { if (val === null) localStorage.removeItem(key); else localStorage.setItem(key, val); } catch (e) {}
    if (val === null) delete memory[key];
  }
  function guestRuns() {                        // [{id, game, score, at: ms}], oldest first
    try { const r = JSON.parse(stored(RUNS_KEY)); return Array.isArray(r) ? r.filter((x) => x && x.game && x.score >= 0) : []; }
    catch (e) { return []; }
  }
  function addRun(runs, game, score) {
    const run = { id: runs.reduce((m, r) => Math.max(m, r.id || 0), 0) + 1, game: String(game), score: Math.max(0, Math.floor(+score || 0)), at: Date.now() };
    runs.push(run);
    while (runs.length > MAX_GUEST_RUNS) {      // drop the oldest run that is nobody's best
      const i = runs.findIndex((r) => runs.some((o) => o !== r && o.game === r.game && o.score >= r.score));
      runs.splice(Math.max(0, i), 1);
    }
    return run;
  }
  function recordGuestRun(game, score) {
    const runs = guestRuns(), run = addRun(runs, game, score);
    store(RUNS_KEY, JSON.stringify(runs));
    return run;
  }
  const personalRows = (game, runs) => (runs || guestRuns()).filter((r) => r.game === game).sort((a, b) => b.score - a.score || a.id - b.id).slice(0, 20)
    .map((r) => ({ id: r.id, score: r.score, coins: 0, date: new Date(r.at).toISOString() }));
  async function guestUser() {
    const m = await loadCatalog();
    const free = [].concat(...(m.games || []).map((g) => (g.avatars || []).filter((a) => !a.price).map((a) => a.key)));
    const worn = stored(AVATAR_KEY);
    return { guest: true, username: 'Guest', avatarKey: free.indexOf(worn) >= 0 ? worn : free[0] || null, coins: 0, showName: true,
             ownedAvatars: free, items: {}, streak: 0, dailyBonus: 0 };
  }
  function guestHome() {
    const by = {};
    guestRuns().forEach((r) => {
      const b = by[r.game] = by[r.game] || { board: r.game, best: 0, plays: 0, at: 0 };
      b.best = Math.max(b.best, r.score); b.plays++; b.at = Math.max(b.at, r.at);
    });
    const boards = Object.values(by).sort((a, b) => b.at - a.at);
    let xp = 10 * boards.reduce((n, b) => n + b.plays, 0), level = 1, need = 200;   // same sums as level_for() on the server
    while (xp >= need) { xp -= need; level++; need += 100; }
    return { boards: boards.map((b) => ({ board: b.board, best: b.best, plays: b.plays, lastPlayed: new Date(b.at).toISOString() })), level: { level, xp, need } };
  }
  // What a guest gets back for an account call. null: nothing special, ask the server.
  async function guestAnswer(path, body) {
    const ok = (data) => ({ ok: true, status: 200, data, error: null });
    const no = (error) => ({ ok: false, status: 401, data: {}, error });
    const p = path.split('?')[0];
    if (p === '/api/me') return ok(await guestUser());
    if (p === '/api/home') return ok(guestHome());
    if (p === '/api/leaderboard/personal') return ok(personalRows(new URLSearchParams(path.split('?')[1]).get('game')));
    if (p === '/api/score') {
      const run = recordGuestRun(body.game, body.score);
      if (!body.playing) askToSave(run.score);
      return ok({ wallet: await guestUser(), scores: personalRows(run.game), currentId: run.id, unlocked: [] });
    }
    if (p === '/api/profile' && body) {
      const u = await guestUser();
      if (body.username && body.username !== u.username) return no('Create an account to choose your name.');
      if (body.avatar) {
        if (u.ownedAvatars.indexOf(body.avatar) < 0) return no('Create an account to unlock that one.');
        store(AVATAR_KEY, body.avatar);
      }
      return ok(await guestUser());
    }
    if (p === '/api/store/buy' || p === '/api/use') return no('Create an account to earn and spend coins.');
    if (p === '/api/achievements') return no('Create an account to earn achievements.');
    return null;
  }

  // ===== Signed in, but without a connection =====
  // The last /api/me is kept on the device, so a player with an account can go on playing.
  // Scores wait here under their name and go to /api/claim once the server answers again.
  // Like a guest's scores they come from the device, so they never earn coins.
  const ME_KEY = 'gc:me', HOME_KEY = 'gc:home', AWAY_KEY = 'gc:away';
  function saved(key) { try { const v = JSON.parse(stored(key)); return v && typeof v === 'object' ? v : null; } catch (e) { return null; } }
  function remember(user) {                      // null: signed out
    const keep = user && user.username && !(user.email && user.email.locked);
    store(ME_KEY, keep ? JSON.stringify(Object.assign({}, user, { email: null, starterPack: undefined })) : null);
    if (!keep) store(HOME_KEY, null);
  }
  const awayRuns = (name) => { const all = saved(AWAY_KEY) || {}; return Object.prototype.hasOwnProperty.call(all, name) && Array.isArray(all[name]) ? all[name] : []; };
  function setAwayRuns(name, runs) {
    const all = Object.entries(saved(AWAY_KEY) || {}).filter(([n]) => n !== name);
    if (runs.length) all.push([name, runs]);
    store(AWAY_KEY, all.length ? JSON.stringify(Object.fromEntries(all)) : null);
  }
  function recordAwayRun(name, game, score) {
    const runs = awayRuns(name), run = addRun(runs, game, score);
    setAwayRuns(name, runs);
    return run;
  }
  function awayAnswer(path, body) {
    const me = saved(ME_KEY), ok = (data) => ({ ok: true, status: 200, data, error: null }), p = path.split('?')[0];
    if (!me) return null;
    if (p === '/api/me') return ok(Object.assign(me, { offline: true, dailyBonus: 0 }));
    if (p === '/api/home') return saved(HOME_KEY) && ok(saved(HOME_KEY));
    if (p === '/api/leaderboard/personal') return ok(personalRows(new URLSearchParams(path.split('?')[1]).get('game'), awayRuns(me.username)));
    if (p === '/api/score') {
      const run = recordAwayRun(me.username, body.game, body.score);
      awayNote();
      return ok({ wallet: me, scores: personalRows(run.game, awayRuns(me.username)), currentId: run.id, unlocked: [] });
    }
    return null;
  }
  let awayNoted = false;
  function awayNote() {                          // once per page
    if (awayNoted) return; awayNoted = true;
    const n = document.createElement('div');
    n.setAttribute('role', 'status'); n.id = 'gc-away';
    n.style.cssText = 'position:fixed;left:50%;top:max(12px,env(safe-area-inset-top));transform:translateX(-50%);z-index:99997;box-sizing:border-box;width:max-content;max-width:calc(100vw - 24px);padding:12px 18px;border-radius:14px;background:var(--gc-panel);color:var(--gc-ink);border:1px solid var(--gc-line);box-shadow:var(--gc-shadow);font:700 15px/1.4 Nunito,system-ui,sans-serif;text-align:center;pointer-events:none';
    n.textContent = 'You\u2019re offline. Your score is saved, but coins need the internet.';
    document.body.appendChild(n); setTimeout(() => n.remove(), 6000);
  }
  let sending = false;
  async function sendAwayRuns(name) {
    const runs = awayRuns(name);
    if (!runs.length || sending) return;
    sending = true;
    const r = await send('/api/claim', 'POST', { runs: runs.map((x) => ({ game: x.game, score: x.score, at: x.at })) });
    sending = false;
    if (!r.ok) return;                           // still here; the next page tries again
    const sent = runs.map((x) => x.id + ':' + x.at);
    setAwayRuns(name, awayRuns(name).filter((x) => sent.indexOf(x.id + ':' + x.at) < 0));
  }
  function seenMe(user) {
    const before = saved(ME_KEY);                // still the same session, so another name is a new name
    if (before && before.username !== user.username && awayRuns(before.username).length) {
      setAwayRuns(user.username, awayRuns(user.username).concat(awayRuns(before.username)).slice(-MAX_GUEST_RUNS)); setAwayRuns(before.username, []);
    }
    remember(user);
    if (!(user.email && user.email.locked)) sendAwayRuns(user.username);
  }

  const AUTH_CALLS = ['/api/login', '/api/register', '/api/logout', '/api/claim', '/api/account/delete', '/api/password/reset'];
  function setGuest(on) {
    isGuest = on;
    store(FLAG_KEY, on ? '1' : null);
    if (on) onReady(() => document.querySelectorAll('[data-gc-logout]').forEach((b) => { b.textContent = 'Sign in'; b.title = 'Sign in to your account'; }));
  }
  function onReady(fn) { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn); else fn(); }
  // Everyone without an account sees the sign-in page first, once per visit, and picks
  // "Play as a guest" there. A game opened from a link sends them by way of that page.
  const visit = { get(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
                  set(k, v) { try { if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch (e) {} } };
  const choseGuest = () => visit.get('gc:guest:chosen') === '1';
  function takeNext() {                          // the game they were on their way to, if any
    const n = visit.get('gc:next'); visit.set('gc:next', null);
    return n && n.indexOf('/games/') === 0 ? n : null;
  }
  async function request(path, method, body) {
    const p = path.split('?')[0];
    if (isGuest && p !== '/api/me' && AUTH_CALLS.indexOf(p) < 0) {
      const a = await guestAnswer(path, body);
      if (a) return a;
    }
    const r = await send(path, method, body);
    if (AUTH_CALLS.indexOf(p) >= 0 && p !== '/api/claim' && (r.ok || (APP && p === '/api/logout'))) remember(r.data.username && p !== '/api/account/delete' ? r.data : null);
    if (AUTH_CALLS.indexOf(p) >= 0) { if (r.ok && p !== '/api/claim') { visit.set('gc:guest:chosen', null); if (p !== '/api/logout' && p !== '/api/account/delete') setGuest(false); } return r; }
    if (r.ok) {
      if (p === '/api/me') { setGuest(false); seenMe(r.data); }
      if (p === '/api/home') store(HOME_KEY, JSON.stringify(r.data));
      if (p === '/api/score' && r.data.wallet && r.data.wallet.username && saved(ME_KEY)) remember(Object.assign(saved(ME_KEY), r.data.wallet));
      if (p === '/api/me' && r.data.email && r.data.email.locked && location.pathname.indexOf('/games/') === 0) {
        location.replace('/');                   // the hub asks for the code
        return new Promise(() => {});
      }
      return r;
    }
    // 401: no account, or its session ran out (then this run waits here for the next sign-in).
    // No connection: carry on as a guest only if that is what this device was already.
    if (r.status === 401 || (r.status === 0 && stored(FLAG_KEY))) {
      setGuest(true); remember(null);
      if (p === '/api/me' && !choseGuest() && location.pathname.indexOf('/games/') === 0) {
        visit.set('gc:next', location.pathname + location.hash);
        location.replace('/');
        return new Promise(() => {});            // the page is leaving; don't start the game
      }
      return (await guestAnswer(path, body)) || r;
    }
    if (r.status === 0) return awayAnswer(path, body) || r;
    return r;
  }
  // Signing up or in from anywhere happens on the hub's own form.
  function goAuth(mode) {
    closeStore(); closeLb();
    location.href = '/#' + (mode === 'signin' ? 'signin' : 'signup');
  }
  // Things a guest did that belong to the account they just made: worn colours and Genesis galaxies.
  function moveGuestSaves(name) {
    try {
      Object.keys(localStorage).forEach((k) => {
        const to = k.indexOf('gc:pref:_guest:') === 0 ? 'gc:pref:' + name + k.slice(14) : k === 'genesis_save__guest' ? 'genesis_save_' + name : null;
        if (!to || localStorage.getItem(to) !== null) return;
        localStorage.setItem(to, localStorage.getItem(k));
        localStorage.removeItem(k);
      });
    } catch (e) {}
  }
  // After an account is deleted: what this device saved under its name. Progress that
  // isn't kept per account (Echo, Archery Range, Orbit Dodge) belongs to the device and stays.
  function forgetSaves(name) {
    const mine = 'gc:pref:' + name + ':';
    setAwayRuns(name, []);
    try { Object.keys(localStorage).forEach((k) => { if (k.indexOf(mine) === 0 || k === 'genesis_save_' + name) localStorage.removeItem(k); }); } catch (e) {}
    try {
      const t = JSON.parse(localStorage.getItem('llod_timetrial'));   // Lavender Leap: {username: runs}
      if (t && Object.prototype.hasOwnProperty.call(t, name)) { delete t[name]; localStorage.setItem('llod_timetrial', JSON.stringify(t)); }
    } catch (e) {}
  }
  async function claimGuestRuns(name) {
    const runs = guestRuns();
    if (runs.length) {
      const r = await send('/api/claim', 'POST', { runs: runs.map((x) => ({ game: x.game, score: x.score, at: x.at })) });
      if (!r.ok) return r;                       // still on the device: the hub offers again next time
      store(RUNS_KEY, null);
      moveGuestSaves(name);
      return r;
    }
    moveGuestSaves(name);
    return { ok: true, status: 200, data: { added: 0 }, error: null };
  }

  // "Save this score?" in the middle of the screen after every run a guest finishes. It waits
  // for an answer, and swallows taps and keys so the game behind it can't react. A game whose
  // run carries on behind it can pause between gc:askopen and gc:askclose.
  let askEl = null, askReady = 0;
  const askEvent = (name) => { try { window.dispatchEvent(new CustomEvent(name)); } catch (e) {} };
  function hideAsk() { if (askEl) { askEl.remove(); askEl = null; askEvent('gc:askclose'); } }
  function askToSave(score) {
    if (askEl) askEl.remove();
    askEl = document.createElement('div');
    askEl.id = 'gc-save';
    askEl.style.cssText = 'position:fixed;inset:0;z-index:99998;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;background:rgba(8,10,24,.55);-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);touch-action:none';
    const btn = 'min-height:48px;padding:0 18px;border-radius:14px;font:600 16px/1 Fredoka,sans-serif;cursor:pointer;border:1px solid ';
    askEl.innerHTML = '<div role="dialog" aria-modal="true" aria-labelledby="gc-save-h" tabindex="-1" style="width:100%;max-width:360px;box-sizing:border-box;padding:22px;border-radius:22px;outline:none;' +
      'background:var(--gc-panel);color:var(--gc-ink);border:1px solid var(--gc-line);box-shadow:var(--gc-shadow);font:600 15px/1.45 Nunito,system-ui,sans-serif;text-align:center">' +
      '<b id="gc-save-h" style="display:block;margin-bottom:4px;font:700 22px/1.2 Fredoka,sans-serif">' + (score > 0 ? 'Save this score?' : 'Save your scores?') + '</b>Create an account to keep ' + (score > 0 ? 'it' : 'them') + ' and earn coins.' +
      '<div style="display:grid;gap:10px;margin-top:16px"><button type="button" data-gc-join style="' + btn + 'var(--gc-accent);background:var(--gc-accent);color:var(--gc-on-accent)">Create account</button>' +
      '<button type="button" data-later style="' + btn + 'var(--gc-line);background:var(--gc-chip);color:var(--gc-ink)">Not now</button></div></div>';
    askReady = Date.now() + 500;                // taps left over from the run itself don't answer it
    askEl.addEventListener('click', (e) => { if (e.target === askEl || e.target.closest('[data-later]')) hideAsk(); });
    ['pointerdown', 'mousedown', 'touchstart'].forEach((t) => askEl.addEventListener(t, (e) => e.stopPropagation()));
    document.body.appendChild(askEl);
    askEl.firstChild.focus({ preventScroll: true });
    askEvent('gc:askopen');
  }
  window.addEventListener('click', (e) => {
    if (askEl && askEl.contains(e.target) && Date.now() < askReady) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  window.addEventListener('keydown', (e) => {   // keyup still reaches the game, so no key stays held
    if (!askEl) return;
    e.stopPropagation();
    const btns = [...askEl.querySelectorAll('button')], at = btns.indexOf(document.activeElement);
    if (e.key === 'Tab') { e.preventDefault(); btns[(at + 1) % btns.length].focus(); }
    else if (Date.now() < askReady || at < 0) e.preventDefault();
    if (e.key === 'Escape' && Date.now() >= askReady) hideAsk();
  }, true);
  document.addEventListener('click', (e) => {
    const t = e.target.closest ? e.target : null; if (!t) return;
    if (t.closest('[data-gc-join]')) { e.preventDefault(); e.stopPropagation(); goAuth('signup'); }
    else if (isGuest && t.closest('[data-gc-logout]')) { e.preventDefault(); e.stopPropagation(); goAuth('signin'); }
  }, true);
  const joinNote = (text) => '<span style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;margin-bottom:6px;border-radius:12px;border:1px solid var(--gc-line);background:var(--gc-chip);color:var(--gc-ink);font-size:14px">' +
    text + ' <button type="button" data-gc-join style="min-height:44px;padding:0 14px;border-radius:12px;border:none;background:var(--gc-accent);color:var(--gc-on-accent);font:600 14px/1 Fredoka,sans-serif;cursor:pointer">Create account</button></span>';

  const lb = (game, scope) =>
    '/api/leaderboard/' + scope + '?game=' + encodeURIComponent(game);

  global.GameCenter = {
    // low-level escape hatch (used by games that keep their own translation)
    _request: request,

    // account
    register: (body) => request('/api/register', 'POST', body),          // {username,password,avatar,over13,email}
    login: (body) => request('/api/login', 'POST', body),                // {username,password}
    logout: () => request('/api/logout', 'POST', {}),
    deleteAccount: async (password) => {                                 // for good: the player and all their data
      const r = await request('/api/account/delete', 'POST', { password });
      if (r.ok) forgetSaves(r.data.username);
      return r;
    },
    me: () => request('/api/me', 'GET'),
    signupOptions: () => request('/api/signup-options', 'GET'),          // {email: sign-up asks under 13 or not, and an email from 13 up}
    sendEmailCode: (email) => request('/api/email/send', 'POST', { email }),   // email only to correct it
    verifyEmail: (code) => request('/api/email/verify', 'POST', { code }),
    forgotPassword: (username) => request('/api/password/forgot', 'POST', { username }),   // emails a code, if that account has a verified email
    resetPassword: (body) => request('/api/password/reset', 'POST', body),                 // {username,code,password}; signs in
    home: () => request('/api/home', 'GET'),                             // {boards:[{board,best,plays,lastPlayed}], level}
    setProfile: (body) => request('/api/profile', 'POST', body),         // {username?,avatar?,showName?}

    // gameplay / economy (game = slug string)
    submitScore: (game, score, coins) =>
      request('/api/score', 'POST', { game, score, coins }),
    // For pagehide: the page is going, so nobody hears the answer.
    submitOnLeave: (game, score, coins) => {
      const me = navigator.onLine === false && saved(ME_KEY);
      if (me) { recordAwayRun(me.username, game, score); return true; }
      const body = JSON.stringify({ game, score, coins });
      if (!APP) return navigator.sendBeacon('/api/score', new Blob([body], { type: 'application/json' }));
      fetch(SERVER + '/api/score', { method: 'POST', credentials: 'omit', keepalive: true, headers: headers(true), body }).catch(() => {});
      return true;
    },
    site: () => SERVER || location.origin,                               // for links to send to people
    leaderboard: (game, scope) => request(lb(game, scope), 'GET'),       // scope: 'personal' | 'global'
    buy: (kind, key) => request('/api/store/buy', 'POST', { kind, key }),// kind: 'avatar' | 'item'
    use: (item) => request('/api/use', 'POST', { item }),
    // guests: scores kept on this device until they sign up
    guest: {
      active: () => isGuest,
      chosen: choseGuest,
      choose: (on) => visit.set('gc:guest:chosen', on ? '1' : null),
      takeNext,
      runs: guestRuns,
      ask: (score) => { if (isGuest) askToSave(score || 0); },   // for a run that ends without banking a score
      record: recordGuestRun,                    // straight to the device, for pagehide where nothing async finishes
      claim: claimGuestRuns,                     // (username) after signing up or in
      forget: () => store(RUNS_KEY, null),
    },
    signUp: () => goAuth('signup'),
    achievements: (game) => request('/api/achievements' + (game ? '?game=' + encodeURIComponent(game) : ''), 'GET'),
  };

  // ===== Shared settings: theme + on-screen (iPad/touch) controls =====
  // Stored per-origin in localStorage so the choice follows the player across the
  // hub and every game. Games listen for the 'gc:settings' event to react live.
  function isTouchDevice() {
    try { return matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window; }
    catch (e) { return false; }
  }
  function emitSettings() {
    try {
      window.dispatchEvent(new CustomEvent('gc:settings', {
        detail: { theme: Settings.getTheme(), touchControls: Settings.touchControls() },
      }));
    } catch (e) {}
  }
  const Settings = {
    getTheme() { return localStorage.getItem('hubTheme') === 'dark' ? 'dark' : 'light'; },
    setTheme(t) {
      localStorage.setItem('hubTheme', t === 'dark' ? 'dark' : 'light');
      applyTheme();
      emitSettings();
    },
    // unset -> auto-detect by device; 'on'/'off' -> explicit override
    touchControls() {
      const v = localStorage.getItem('touchControls');
      if (v === 'on') return true;
      if (v === 'off') return false;
      return isTouchDevice();
    },
    setTouchControls(on) {
      localStorage.setItem('touchControls', on ? 'on' : 'off');
      emitSettings();
    },
  };
  function applyTheme() {
    if (document.body) document.body.setAttribute('data-theme', Settings.getTheme());
  }
  global.GameCenter.settings = Settings;
  global.GameCenter.openSettings = openSettings;

  // --- settings modal (built once, identical on every page) ---
  let settingsEl = null;
  function segStyle(btn, active) {
    btn.style.cssText = 'flex:1;padding:9px 8px;border-radius:11px;display:inline-flex;align-items:center;' +
      'justify-content:center;gap:6px;border:1px solid ' +
      (active ? 'var(--gc-accent)' : 'var(--gc-line)') + ';background:' + (active ? 'var(--gc-accent)' : 'var(--gc-chip)') +
      ';color:' + (active ? 'var(--gc-on-accent)' : 'var(--gc-muted)') + ';font-family:Fredoka,sans-serif;font-weight:600;font-size:13px;cursor:pointer';
  }
  function refreshSettings() {
    if (!settingsEl) return;
    const theme = Settings.getTheme(), touch = Settings.touchControls();
    settingsEl.querySelectorAll('button[data-theme]').forEach((b) => segStyle(b, b.getAttribute('data-theme') === theme));
    settingsEl.querySelectorAll('button[data-touch]').forEach((b) => segStyle(b, (b.getAttribute('data-touch') === 'on') === touch));
  }
  function buildSettings() {
    if (settingsEl) return settingsEl;
    const wrap = document.createElement('div');
    wrap.id = 'gc-settings';
    wrap.style.cssText = 'position:fixed;inset:0;z-index:100000;display:none;align-items:center;' +
      'justify-content:center;background:var(--gc-scrim);backdrop-filter:blur(2px);font:600 14px/1.4 Nunito,system-ui,sans-serif';
    wrap.innerHTML =
      '<div role="dialog" aria-label="Settings" style="background:var(--gc-panel);color:var(--gc-ink);width:320px;max-width:90vw;' +
      'border:1px solid var(--gc-line);border-radius:18px;padding:20px;backdrop-filter:blur(8px);box-shadow:var(--gc-shadow)">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;font-family:Fredoka,sans-serif;font-size:20px;font-weight:700;margin-bottom:16px">' +
          'Settings <button data-close aria-label="Close" style="border:none;background:var(--gc-field);color:var(--gc-field-ink);width:34px;height:34px;border-radius:11px;font-size:17px;cursor:pointer;display:flex;align-items:center;justify-content:center"><i class="ti ti-x"></i></button></div>' +
        '<div style="font-family:Fredoka,sans-serif;font-weight:600;font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:var(--gc-muted);margin-bottom:8px">Appearance</div>' +
        '<div style="display:flex;gap:8px;margin-bottom:18px">' +
          '<button data-theme="light" type="button"><i class="ti ti-sun"></i> Light</button>' +
          '<button data-theme="dark" type="button"><i class="ti ti-moon"></i> Dark</button></div>' +
        '<div style="font-family:Fredoka,sans-serif;font-weight:600;font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:var(--gc-muted);margin-bottom:8px">iPad / touch controls</div>' +
        '<div style="display:flex;gap:8px">' +
          '<button data-touch="on" type="button">On</button>' +
          '<button data-touch="off" type="button">Off</button></div>' +
        '<p style="color:var(--gc-muted);font-weight:600;font-size:12px;margin:10px 0 0">On shows an on-screen joystick and jump button in games. Off plays with keyboard only.</p>' +
      '</div>';
    wrap.addEventListener('click', (e) => {
      const t = e.target;
      if (t === wrap || (t.closest && t.closest('[data-close]'))) { wrap.style.display = 'none'; return; }
      const thEl = t.closest && t.closest('[data-theme]');
      if (thEl) { Settings.setTheme(thEl.getAttribute('data-theme')); refreshSettings(); return; }
      const tcEl = t.closest && t.closest('[data-touch]');
      if (tcEl) { Settings.setTouchControls(tcEl.getAttribute('data-touch') === 'on'); refreshSettings(); return; }
    });
    document.body.appendChild(wrap);
    settingsEl = wrap;
    return wrap;
  }
  function openSettings() { buildSettings(); refreshSettings(); settingsEl.style.display = 'flex'; }

  // Floating gear button on game pages (the hub adds its own "Settings" nav item).
  function injectSettingsButton() {
    if (!location.pathname.includes('/games/')) return;
    if (document.getElementById('gc-settings-btn')) return;
    const b = document.createElement('button');
    b.id = 'gc-settings-btn';
    b.type = 'button';
    b.innerHTML = '<i class="ti ti-settings"></i>';
    b.setAttribute('aria-label', 'Settings');
    b.style.cssText =
      'position:fixed;top:54px;left:10px;z-index:99999;border:none;cursor:pointer;' +
      'font-size:18px;line-height:1;color:var(--gc-on-accent);background:var(--gc-accent);display:flex;align-items:center;justify-content:center;' +
      'width:40px;height:36px;border-radius:20px;box-shadow:0 2px 8px rgba(40,60,110,.3)';
    b.addEventListener('click', openSettings);
    document.body.appendChild(b);
  }

  // Every game page gets a consistent "Home" link back to the hub (not on the hub itself).
  function injectHomeButton() {
    if (!location.pathname.includes('/games/')) return;       // skip the hub
    if (document.getElementById('gc-home')) return;
    const a = document.createElement('a');
    a.id = 'gc-home';
    a.href = '/';
    a.innerHTML = '<i class="ti ti-home"></i> Home';
    a.setAttribute('aria-label', 'Back to The Stickmen Hub');
    a.style.cssText =
      'position:fixed;top:10px;left:10px;z-index:99999;text-decoration:none;display:inline-flex;align-items:center;gap:6px;' +
      'font:600 13px/1 Nunito,system-ui,sans-serif;color:var(--gc-on-accent);' +
      'background:var(--gc-accent);padding:8px 12px;border-radius:20px;' +
      'box-shadow:0 2px 8px rgba(40,60,110,.3)';
    document.body.appendChild(a);
  }
  // ===== Avatar art for store skin previews =====
  // Self-contained renderers (ported from the games) so real skin art shows in the
  // store on every page — including the hub, which doesn't load the game code.
  const AV_DARK = '#1a1030';
  function pathRoundRect(c, x, y, w, h, r) {
    c.beginPath(); c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
  }
  function dldHat(ctx, cx, cy, a) {
    const c = a.hatColor || a.legs;
    if (a.hat === 'cap') { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(cx, cy - 4, 9, Math.PI, 0); ctx.fill(); ctx.fillRect(cx - 11, cy - 5, 22, 2.4); }
    else if (a.hat === 'antenna') { ctx.strokeStyle = c; ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(cx, cy - 10); ctx.lineTo(cx, cy - 16); ctx.stroke(); ctx.fillStyle = a.body; ctx.beginPath(); ctx.arc(cx, cy - 17, 2.6, 0, Math.PI * 2); ctx.fill(); }
    else if (a.hat === 'bow') { ctx.fillStyle = c; ctx.beginPath(); ctx.moveTo(cx, cy - 10); ctx.lineTo(cx - 7, cy - 14); ctx.lineTo(cx - 7, cy - 6); ctx.closePath(); ctx.fill(); ctx.beginPath(); ctx.moveTo(cx, cy - 10); ctx.lineTo(cx + 7, cy - 14); ctx.lineTo(cx + 7, cy - 6); ctx.closePath(); ctx.fill(); ctx.beginPath(); ctx.arc(cx, cy - 10, 2.2, 0, Math.PI * 2); ctx.fill(); }
    else if (a.hat === 'crown') { ctx.fillStyle = c; const cb = cy - 8, ct = cy - 16; ctx.beginPath(); ctx.moveTo(cx - 9, cb); ctx.lineTo(cx - 9, ct + 3); ctx.lineTo(cx - 4.5, cb - 2); ctx.lineTo(cx, ct); ctx.lineTo(cx + 4.5, cb - 2); ctx.lineTo(cx + 9, ct + 3); ctx.lineTo(cx + 9, cb); ctx.closePath(); ctx.fill(); }
    else if (a.hat === 'headphones') { ctx.strokeStyle = c; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(cx, cy - 1, 11, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke(); ctx.fillStyle = c; ctx.beginPath(); ctx.roundRect(cx - 13, cy - 3, 5, 8, 2); ctx.fill(); ctx.beginPath(); ctx.roundRect(cx + 8, cy - 3, 5, 8, 2); ctx.fill(); }
  }
  function dldAvatar(ctx, x, y, w, h, a) {
    const cx = x + w / 2, cy = y + 10;
    if (a.glow) { const g = ctx.createRadialGradient(cx, cy + 8, 2, cx, cy + 8, 26); g.addColorStop(0, a.glow); g.addColorStop(1, 'rgba(0,0,0,0)'); ctx.save(); ctx.globalAlpha = 0.55; ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy + 8, 26, 0, Math.PI * 2); ctx.fill(); ctx.restore(); }
    ctx.fillStyle = a.legs; ctx.fillRect(x + 3, y + 30, 10, 8); ctx.fillRect(x + w - 13, y + 30, 10, 8);
    ctx.fillStyle = a.body; ctx.beginPath(); ctx.roundRect(x + 3, y + 18, w - 6, 14, 3); ctx.fill();
    ctx.fillStyle = a.head; ctx.beginPath();
    if (a.shape === 'square') ctx.roundRect(cx - 10, cy - 10, 20, 20, 5); else ctx.arc(cx, cy, 10, 0, Math.PI * 2);
    ctx.fill();
    dldHat(ctx, cx, cy, a);
    const eyes = (oy) => { ctx.fillStyle = AV_DARK; ctx.beginPath(); ctx.arc(cx - 3.5, cy + oy, 1.8, 0, Math.PI * 2); ctx.fill(); ctx.beginPath(); ctx.arc(cx + 3.5, cy + oy, 1.8, 0, Math.PI * 2); ctx.fill(); };
    const smile = (oy) => { ctx.strokeStyle = AV_DARK; ctx.lineWidth = 1.6; ctx.lineCap = 'round'; ctx.beginPath(); ctx.arc(cx, cy + oy, 3.6, 0.18 * Math.PI, 0.82 * Math.PI); ctx.stroke(); };
    if (a.face === 'smile') { eyes(-1); smile(2); }
    else if (a.face === 'eyes') { eyes(0); }
    else if (a.face === 'visor') { ctx.fillStyle = 'rgba(20,12,40,0.85)'; ctx.beginPath(); ctx.roundRect(cx - 8, cy - 3, 16, 6, 3); ctx.fill(); ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.fillRect(cx - 6, cy - 2, 4, 2); }
  }
  const SKIN_ART = {
    'dld-nova': { type: 'dld', data: { head: '#fff7ad', body: '#ff8c00', legs: '#ff4d00', shape: 'round', face: 'smile', hat: 'crown', hatColor: '#fff700', glow: '#ffb700' } },
    'dld-phantom': { type: 'dld', data: { head: '#1a1030', body: '#2b0a4a', legs: '#10001f', shape: 'square', face: 'eyes', hat: 'antenna', glow: '#b14dff' } },
    'dld-aurora': { type: 'dld', data: { head: '#caffbf', body: '#2de2e6', legs: '#7d2ae8', shape: 'round', face: 'smile', hat: 'bow', hatColor: '#ff2e97', glow: '#2de2e6' } },
    'dld-cosmo': { type: 'dld', data: { head: '#e0c3fc', body: '#8e2de2', legs: '#4a00e0', shape: 'square', face: 'visor', hat: 'headphones', hatColor: '#00f5d4', glow: '#f72585' } },
    'll-star-cadet': { type: 'll', draw(c) {
      c.fillStyle = '#7c3aed'; pathRoundRect(c, -17, -6, 8, 20, 3); c.fill();
      const g = c.createLinearGradient(0, -4, 0, 22); g.addColorStop(0, '#f3ecff'); g.addColorStop(1, '#cdbcf2');
      c.fillStyle = g; pathRoundRect(c, -13, -6, 28, 28, 10); c.fill();
      c.strokeStyle = '#8b5cf6'; c.lineWidth = 2; pathRoundRect(c, -13, -6, 28, 28, 10); c.stroke();
      c.fillStyle = '#241a40'; pathRoundRect(c, -7, 2, 16, 9, 3); c.fill();
      c.fillStyle = '#48d6a3'; c.beginPath(); c.arc(-2, 6.5, 1.8, 0, 7); c.fill();
      c.fillStyle = '#ffd166'; c.beginPath(); c.arc(4, 6.5, 1.8, 0, 7); c.fill();
      c.fillStyle = '#b9a7e6'; c.beginPath(); c.arc(0, -14, 13, 0, 7); c.fill();
      c.fillStyle = '#241a40'; c.beginPath(); c.arc(0, -14, 10, 0, 7); c.fill();
      c.fillStyle = 'rgba(255,255,255,0.55)'; c.beginPath(); c.ellipse(-3, -17, 5, 7, -0.5, 0, 7); c.fill();
      c.strokeStyle = '#8b5cf6'; c.lineWidth = 2.5; c.beginPath(); c.arc(0, -14, 13, 0, 7); c.stroke();
    } },
    'll-phantom-knight': { type: 'll', draw(c) {
      c.fillStyle = '#5b21b6'; c.beginPath(); c.moveTo(-12, -14); c.lineTo(-26, 18); c.lineTo(-8, 14); c.fill();
      const g = c.createLinearGradient(0, -22, 0, 22); g.addColorStop(0, '#4b3b73'); g.addColorStop(1, '#2a2046');
      c.fillStyle = g; pathRoundRect(c, -16, -22, 32, 44, 10); c.fill();
      c.fillStyle = '#9f88d6'; c.beginPath(); c.arc(-10, -16, 7, 0, 7); c.fill();
      c.fillStyle = '#1a1430'; pathRoundRect(c, -12, -16, 24, 12, 4); c.fill();
      c.save(); c.shadowColor = '#ff4d6d'; c.shadowBlur = 10; c.fillStyle = '#ff4d6d'; pathRoundRect(c, -2, -12, 12, 4, 2); c.fill(); c.restore();
      c.fillStyle = '#ffd166'; c.beginPath(); c.moveTo(0, 2); c.lineTo(5, 8); c.lineTo(0, 14); c.lineTo(-5, 8); c.fill();
    } },
    'll-lava-golem': { type: 'll', draw(c) {
      const g = c.createLinearGradient(0, -22, 0, 22); g.addColorStop(0, '#5a4a6e'); g.addColorStop(1, '#332a45');
      c.fillStyle = g; c.beginPath(); c.moveTo(-17, -16); c.lineTo(-8, -22); c.lineTo(9, -20); c.lineTo(17, -10); c.lineTo(15, 16); c.lineTo(6, 22); c.lineTo(-9, 21); c.lineTo(-17, 12); c.closePath(); c.fill();
      c.save(); c.shadowColor = '#ff7a18'; c.shadowBlur = 8; c.strokeStyle = '#ff7a18'; c.lineWidth = 2.2;
      c.beginPath(); c.moveTo(-10, -10); c.lineTo(-3, 0); c.lineTo(-8, 8); c.stroke();
      c.beginPath(); c.moveTo(6, -6); c.lineTo(2, 4); c.lineTo(9, 12); c.stroke(); c.restore();
      c.save(); c.shadowColor = '#ffd166'; c.shadowBlur = 6; c.fillStyle = '#ffd166'; c.beginPath(); c.arc(2, -10, 2.4, 0, 7); c.arc(11, -10, 2.4, 0, 7); c.fill(); c.restore();
    } },
    'll-frost-sprite': { type: 'll', draw(c) {
      c.save(); c.shadowColor = '#7fe6ff'; c.shadowBlur = 14;
      const g = c.createLinearGradient(0, -22, 0, 22); g.addColorStop(0, '#dff7ff'); g.addColorStop(1, '#7fd4ff');
      c.fillStyle = g; c.beginPath(); c.moveTo(0, -24); c.lineTo(15, -4); c.lineTo(8, 22); c.lineTo(-8, 22); c.lineTo(-15, -4); c.closePath(); c.fill(); c.restore();
      c.strokeStyle = 'rgba(255,255,255,0.7)'; c.lineWidth = 1.4; c.beginPath(); c.moveTo(0, -24); c.lineTo(0, 22); c.moveTo(-15, -4); c.lineTo(15, -4); c.stroke();
      c.fillStyle = '#2a4a66'; c.beginPath(); c.arc(2, -2, 2, 0, 7); c.arc(9, -2, 2, 0, 7); c.fill();
      c.fillStyle = 'rgba(255,255,255,0.85)'; c.beginPath(); c.arc(-5, -8, 2.2, 0, 7); c.fill();
    } },
    'll-neon-bee': { type: 'll', draw(c) {
      c.save(); c.shadowColor = '#7fe6ff'; c.shadowBlur = 8; c.fillStyle = 'rgba(180,240,255,0.75)';
      c.beginPath(); c.ellipse(-6, -14, 9, 6, -0.5, 0, 7); c.fill(); c.beginPath(); c.ellipse(-14, -9, 7, 5, -0.3, 0, 7); c.fill(); c.restore();
      c.strokeStyle = '#241a40'; c.lineWidth = 1.6; c.beginPath(); c.moveTo(8, -16); c.quadraticCurveTo(14, -26, 18, -24); c.stroke();
      c.fillStyle = '#241a40'; c.beginPath(); c.arc(18, -24, 2, 0, 7); c.fill();
      c.save(); pathRoundRect(c, -14, -16, 30, 38, 13); c.clip();
      const g = c.createLinearGradient(0, -16, 0, 22); g.addColorStop(0, '#ffe06a'); g.addColorStop(1, '#ffc02e');
      c.fillStyle = g; c.fillRect(-14, -16, 30, 38); c.fillStyle = '#241a40'; c.fillRect(-7, -16, 6, 38); c.fillRect(7, -16, 6, 38); c.restore();
      c.save(); c.shadowColor = '#5ef2ff'; c.shadowBlur = 8; c.fillStyle = '#5ef2ff'; c.beginPath(); c.moveTo(-14, 16); c.lineTo(-22, 20); c.lineTo(-14, 22); c.fill(); c.restore();
      c.fillStyle = '#241a40'; c.beginPath(); c.arc(10, -6, 2.4, 0, 7); c.fill();
      c.fillStyle = '#fff'; c.beginPath(); c.arc(11, -7, 0.9, 0, 7); c.fill();
    } },
  };
  // zoom (optional) draws it that many times bigger; pad leaves room (in art pixels) for the glow.
  function renderSkin(key, cv, zoom, pad) {
    const c = cv.getContext('2d'), z = zoom || 1, m = pad || 0;
    c.clearRect(0, 0, cv.width, cv.height);
    const art = SKIN_ART[key];
    if (!art) return;
    const W = cv.width / z - 2 * m, H = cv.height / z - 2 * m;
    c.save();
    c.scale(z, z); c.translate(m, m);
    if (art.type === 'll') { c.translate(W / 2, H / 2 + 1); c.scale(0.78, 0.78); art.draw(c); }
    else { c.translate(W / 2 - 14, 4); dldAvatar(c, 0, 0, 28, 36, art.data); }
    c.restore();
  }
  global.GameCenter.renderSkin = renderSkin;   // used by the hub's Profile modal

  // ===== Shared store: one store, a tab per game (wallet is shared) =====
  // Opened from the hub or any game via GameCenter.openStore(gameSlug?). Buying
  // and equipping go through the same API every game already uses.
  // ===== Catalog: shared/catalog.json is the single source of truth =====
  // The backend seeds from it; here we derive the Store catalog, tab order and
  // leaderboard boards from it. Adding a game = one manifest entry, no SDK edits.
  let STORE_CATALOG = {};   // slug -> { name, pic, items, skins, locals, upgrades }
  let STORE_TABS = [];      // ordered slugs that sell something
  let CATALOG = null;       // raw manifest { games: [...] }
  let _catalogPromise = null;
  function makeUnit(tpl) {
    const t = String(tpl == null ? '{n}' : tpl);
    return (s) => t.replace('{n}', s).replace('{s}', s === 1 ? '' : 's');
  }
  function buildFromManifest(m) {
    STORE_CATALOG = {}; STORE_TABS = []; LB_BOARDS = [];
    ((m && m.games) || []).forEach((g) => {
      (g.leaderboards || []).forEach((b) => {
        // Mode name for the sub-tab: explicit `mode`, else the label after "Game · ", else Classic.
        const dot = String(b.label || '').indexOf(' · ');
        const mode = b.mode || (dot >= 0 ? b.label.slice(dot + 3) : 'Classic');
        LB_BOARDS.push({ game: b.board, label: b.label, unit: makeUnit(b.unit), slug: g.slug, gameName: g.name || g.slug, pic: g.scene || g.cover, mode: mode });
      });
      const skins = (g.avatars || []).filter((a) => a.price > 0).map((a) => ({ key: a.key, name: a.name, price: a.price }));
      const items = (g.items || []).filter((it) => !it.hidden);
      const locals = g.skinGroups || [];
      const upgrades = g.upgrades || [];
      if (items.length || skins.length || locals.length || upgrades.length) {
        STORE_CATALOG[g.slug] = { name: g.name, pic: g.scene || g.cover, items: items, skins: skins, locals: locals, upgrades: upgrades };
        STORE_TABS.push(g.slug);
      }
    });
  }
  function loadCatalog() {
    if (_catalogPromise) return _catalogPromise;
    _catalogPromise = fetch('/shared/catalog.json', { cache: 'no-cache' })
      .then((r) => r.json())
      .then((m) => { CATALOG = m; buildFromManifest(m); return m; })
      .catch(() => { CATALOG = { games: [] }; buildFromManifest(CATALOG); return CATALOG; });
    return _catalogPromise;
  }
  global.GameCenter.catalog = loadCatalog;              // -> Promise<manifest>
  global.GameCenter.catalogData = () => CATALOG;        // sync (may be null before first load)

  let storeEl = null, storeUser = null, storeTab = '', storePick = null;   // storePick: id of the item in the big preview

  function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  // ===== Full-screen "inside the game's world" page, shared by the Store and Leaderboards =====
  // The chosen game's picture fills the screen, dark glass panels sit on top of it, and every
  // game is a round picture in the dock along the bottom. Nothing scrolls sideways: past a
  // full row the dock wraps, and it gets a search box once there are more than 8 games.
  const PICKER_SEARCH_MIN = 9;
  const WORLD_CSS = `
  &{position:fixed;inset:0;z-index:100000;overflow:hidden;background:#0c1024;color:var(--gc-ink);font:600 15px/1.4 Nunito,system-ui,sans-serif;text-align:left;
    --gc-ink:#fff;--gc-muted:#cbd4ea;--gc-line:rgba(255,255,255,.26);--gc-chip:rgba(16,22,44,.7);--gc-accent:#ffd479;--gc-on-accent:#2f260c;--gc-accent-ink:#ffd479;--gc-accent2:#8ff0cb}
  & *{box-sizing:border-box}
  & button{margin:0;font-family:Fredoka,sans-serif;font-weight:600;cursor:pointer}
  & button:focus-visible,& input:focus-visible{outline:3px solid #fff;outline-offset:2px}
  & h2,& h3,& p{margin:0}
  & h2,& h3{font-family:Fredoka,sans-serif;color:var(--gc-ink);letter-spacing:normal;text-transform:none;text-align:left}
  & .w-bg{position:absolute;inset:0;background:center/cover no-repeat}
  & .w-bg::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(12,16,36,.72),rgba(12,16,36,.42) 45%,rgba(12,16,36,.84))}
  & .w{position:relative;display:flex;flex-direction:column;height:100%;padding:env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left)}
  & .w-top{flex:none;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 16px}
  & .w-title{flex:1;font:700 25px/1.2 Fredoka,sans-serif}
  & .w-coins{display:inline-flex;align-items:center;gap:6px;padding:9px 15px;border-radius:22px;background:rgba(16,22,44,.6);color:#ffd479;font:600 18px/1.3 Fredoka,sans-serif}
  & .w-close{flex:none;width:44px;height:44px;padding:0;border:1px solid var(--gc-line);border-radius:13px;background:rgba(16,22,44,.6);color:var(--gc-ink);font-size:22px;display:flex;align-items:center;justify-content:center}
  & .w-main{flex:1;min-height:0;display:flex;flex-direction:column;gap:10px;padding:0 12px 12px}
  & .w-card{min-width:0;background:rgba(16,22,44,.8);border:1px solid rgba(255,255,255,.18);border-radius:20px;padding:12px}
  & .w-scroll{overflow:hidden auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch}
  & .w-seg{flex:1 1 auto;min-height:44px;padding:8px 14px;border-radius:13px;border:1px solid var(--gc-line);background:var(--gc-chip);color:var(--gc-ink);font-size:15px;line-height:1.2}
  & .w-seg[aria-pressed="true"]{border-color:#ffd479;background:#ffd479;color:#2f260c}
  & .w-segs{display:flex;flex-wrap:wrap;gap:8px}
  & .w-msg{color:#ffd479;font-size:14px}
  & .w-msg:empty{display:none}
  & .w-dock{flex:none;padding:10px 12px calc(12px + env(safe-area-inset-bottom));background:rgba(12,16,36,.78)}
  & .w-games{display:flex;flex-wrap:wrap;justify-content:center;max-height:24vh}
  & .w-game{flex:0 0 14.28%;min-width:0;min-height:50px;padding:2px 0;border:none;background:none;color:var(--gc-ink);font-size:14px;line-height:1.15;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px}
  & .w-pic{flex:none;width:min(42px,88%);aspect-ratio:1;border-radius:50%;border:3px solid rgba(255,255,255,.5);background:#1a2140 center/cover no-repeat}
  & .w-game[aria-pressed="true"]{color:#ffd479}
  & .w-game[aria-pressed="true"] .w-pic{width:min(48px,100%);border-color:#ffd479}
  & .w-name{display:none}
  & .w-search{position:relative;max-width:340px;margin:0 auto 8px}
  & .w-search i{position:absolute;left:12px;top:50%;transform:translateY(-50%);color:#cbd4ea;pointer-events:none}
  & .w-search input{width:100%;min-height:44px;margin:0;padding:9px 12px 9px 34px;border-radius:13px;border:1px solid var(--gc-line);background:rgba(16,22,44,.8);color:var(--gc-ink);font:600 16px Nunito,system-ui,sans-serif}
  & .w-search input::placeholder{color:#cbd4ea;opacity:1}

  & .l-main{margin:0 12px 12px;padding:14px 12px;border-radius:20px;border:1px solid rgba(255,255,255,.18);background:rgba(16,22,44,.8)}
  & .l-now,& .l-modes,& .l-scope,& .l-main .w-msg,& .l-podium,& .l-rows{flex:none}
  & .l-win,& .l-list{display:contents}
  & .l-now{order:1;font-size:22px;line-height:1.2} & .l-modes{order:2} & .l-scope{order:3} & .l-main .w-msg{order:4} & .l-podium{order:5} & .l-rows{order:6}
  & .l-podium,& .l-rows{list-style:none;margin:0;padding:0}
  & .l-podium{display:flex;justify-content:center;gap:8px;height:210px}
  & .l-podium:empty{display:none}
  & .l-podium li{flex:0 1 33%;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:3px;text-align:center}
  & .l-podium li:nth-child(1){order:2} & .l-podium li:nth-child(2){order:1} & .l-podium li:nth-child(3){order:3}
  & .l-podium .l-who{max-width:100%;overflow-wrap:anywhere;font-weight:800;font-size:14px;line-height:1.2}
  & .l-podium .l-pts{font:700 16px/1.2 Fredoka,sans-serif;color:#ffd479}
  & .l-podium .me .l-who,& .l-podium .me .l-pts{color:#8ff0cb}
  & .l-bar{flex:0 1 55%;min-height:34px;width:100%;border-radius:14px 14px 0 0;background:#ffd479;color:#1d2540;font:700 30px/1 Fredoka,sans-serif;display:flex;align-items:center;justify-content:center}
  & li:nth-child(2) .l-bar{flex-basis:40%;background:#c9d3e6} & li:nth-child(3) .l-bar{flex-basis:28%;background:#e8a878}
  & .l-rows{display:flex;flex-direction:column;gap:6px}
  & .l-rows li{display:flex;align-items:center;gap:12px;padding:10px 14px;border-radius:13px;background:rgba(255,255,255,.08);border:1px solid transparent}
  & .l-rows .l-rank{width:26px;font:700 17px/1.3 Fredoka,sans-serif;color:#cbd4ea}
  & .l-rows .l-who{flex:1;min-width:0;overflow-wrap:anywhere;font-weight:800;font-size:16px}
  & .l-rows .l-pts{flex:none;font:700 17px/1.3 Fredoka,sans-serif;color:#ffd479}
  & .l-flag{flex:none;width:44px;height:44px;margin:-8px -8px -8px 0;padding:0;border:none;background:none;color:#aab6d6;font-size:18px} & .l-podium .l-flag{margin:-6px 0}
  & .l-report{padding:12px 14px;border-radius:13px;background:rgba(255,255,255,.12)} & .l-report[hidden]{display:none} & .l-report .w-seg{margin:8px 8px 0 0}
  & .l-rows .me{background:rgba(94,230,180,.2);border-color:#5ee6b4} & .l-rows .me .l-pts,& .l-you{color:#8ff0cb}
  & .l-you{font-size:13px;font-weight:700}

  & .s-look{flex:none;display:grid;grid-template-columns:112px minmax(0,1fr);grid-template-rows:1fr auto;gap:8px 14px;align-items:center}
  & .s-pic{grid-row:1/3;width:112px;height:120px;border-radius:14px;background:rgba(255,255,255,.88);display:flex;align-items:center;justify-content:center;overflow:hidden}
  & .s-pic canvas{width:100%;height:100%;object-fit:contain}
  & .s-pic .ti{font-size:62px;color:#5b2bb5}
  & .s-dot{display:block;width:62%;aspect-ratio:1;border-radius:50%;box-shadow:0 0 0 2px rgba(29,37,64,.4)}
  & .s-pic .s-dot{width:auto;height:66%}
  & .s-about h2{font-size:21px;line-height:1.2} & .s-about p{font-size:14px;line-height:1.35;color:#dbe3f5} & .s-about .w-msg{color:#ffd479}
  & .s-buy{width:100%;min-height:46px;padding:6px 12px;border:none;border-radius:13px;background:#ffd479;color:#2f260c;font-size:17px;display:flex;align-items:center;justify-content:center;gap:6px}
  & .s-buy:disabled{background:#39425f;color:#dbe3f5;cursor:not-allowed}
  & .s-done{color:#8ff0cb;background:rgba(94,230,180,.16)}
  & .s-body{flex:1;min-height:0}
  & .s-body h2{font-size:20px;line-height:1.2} & .s-body h3{font-size:16px;font-weight:600;line-height:1.3;margin:12px 0 8px}
  & .s-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px}
  & .s-tile{position:relative;min-width:0;padding:10px 5px;border:2px solid transparent;border-radius:16px;background:rgba(255,255,255,.1);color:var(--gc-ink);font-size:14px;line-height:1.2;display:flex;flex-direction:column;align-items:center;gap:6px}
  & .s-tile[aria-pressed="true"]{border-color:#ffd479}
  & .s-ico{flex:none;width:46px;height:46px;border-radius:13px;background:rgba(255,255,255,.14);color:#ffd479;font-size:25px;display:flex;align-items:center;justify-content:center;overflow:hidden}
  & .s-ico.light{background:rgba(255,255,255,.88)} & .s-ico canvas{width:100%;height:100%}
  & .s-cost{margin-top:auto;display:inline-flex;align-items:center;gap:4px;color:#ffd479} & .s-cost.far{color:#b4bfd9} & .s-cost.got{color:#8ff0cb}
  & .s-have{position:absolute;top:6px;right:6px;min-width:22px;height:22px;padding:0 6px;border-radius:11px;background:#ffd479;color:#2f260c;font-size:13px;line-height:22px}

  @media (min-width:700px){
    & .w-top{padding:14px 24px} & .w-title{font-size:30px}
    & .w-main{flex-direction:row;gap:18px;padding:0 24px 18px} & .w-card{padding:20px}
    & .w-dock{padding:10px 24px calc(12px + env(safe-area-inset-bottom))}
    & .w-game{flex:1 1 92px;max-width:170px;justify-content:flex-start;padding:2px 4px}
    & .w-pic{width:56px;margin-top:10px} & .w-game[aria-pressed="true"] .w-pic{width:66px;margin-top:0}
    & .w-name{display:block;text-align:center}
    & .l-main{margin:0;padding:0 24px 18px;border:none;border-radius:0;background:none;overflow:hidden}
    & .l-win,& .l-list{display:flex;flex-direction:column;gap:12px}
    & .l-win{flex:0 1 42%;padding-bottom:0} & .l-list{flex:1 1 0}
    & .l-now{font-size:28px}
    & .l-podium{flex:1;min-height:0;height:auto} & .l-podium .l-who{font-size:17px} & .l-podium .l-pts{font-size:20px} & .l-bar{font-size:46px}
    & .l-rows{gap:7px}
    & .s-look{flex:0 1 34%;display:flex;flex-direction:column;align-items:stretch;gap:14px}
    & .s-pic{flex:1;min-height:0;width:100%;height:auto} & .s-pic .ti{font-size:clamp(56px,16vh,150px)}
    & .s-about h2{font-size:27px} & .s-about p{font-size:16px} & .s-buy{min-height:54px;font-size:20px}
    & .s-body h2{font-size:27px} & .s-body h3{font-size:18px}
    & .s-tiles{grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:10px} & .s-tile{font-size:16px;padding:14px 6px}
    & .s-ico{width:58px;height:58px;font-size:30px}
  }
  @media (min-width:700px) and (orientation:portrait){
    & .s-pic{max-height:420px} & .l-bar{max-height:320px}
  }
  @media (min-width:700px) and (max-height:560px){
    & .w-top{padding:6px 16px} & .w-title{font-size:23px} & .w-main{gap:12px;padding:0 16px 8px} & .w-card{padding:12px} & .l-win{padding-bottom:0}
    & .w-dock{padding:4px 16px calc(4px + env(safe-area-inset-bottom))} & .w-name{display:none} & .w-pic,& .w-game[aria-pressed="true"] .w-pic{width:42px;margin:0}
    & .l-now{font-size:20px} & .l-podium .l-who{font-size:14px} & .l-podium .l-pts{font-size:15px} & .l-bar{font-size:24px;min-height:26px} & .l-win,& .l-list{gap:8px}
    & .s-look{gap:8px} & .s-about h2{font-size:19px} & .s-about p{font-size:13px} & .s-buy{min-height:44px;font-size:16px} & .s-pic .ti{font-size:40px}
  }`.replace(/&/g, ':is(#gc-lb,#gc-store)');

  // opts: id, label, main (HTML), games (data-* attribute of the dock), coins, onClick, onSearch
  function buildWorld(opts) {
    if (!document.getElementById('gc-world-css')) {
      const st = document.createElement('style'); st.id = 'gc-world-css'; st.textContent = WORLD_CSS; document.head.appendChild(st);
    }
    const wrap = document.createElement('div');
    wrap.id = opts.id;
    wrap.style.display = 'none';
    wrap.innerHTML = '<div class="w-bg"></div><div class="w" role="dialog" aria-label="' + opts.label + '">' +
      '<div class="w-top"><div class="w-title">' + opts.label + '</div>' + (opts.coins ? '<span data-coins class="w-coins"></span>' : '') +
        '<button data-close class="w-close" aria-label="Close"><i class="ti ti-x"></i></button></div>' +
      opts.main +
      '<div class="w-dock" ' + opts.games + '>' +
        '<div data-gsearch-wrap class="w-search" style="display:none"><i class="ti ti-search"></i>' +
          '<input data-gsearch type="search" placeholder="Search games" aria-label="Search games" autocomplete="off"></div>' +
        '<div data-grow class="w-games w-scroll"></div>' +
      '</div></div>';
    wrap.addEventListener('click', opts.onClick);
    wirePickerSearch(wrap.querySelector('[' + opts.games + ']'), opts.onSearch);
    document.body.appendChild(wrap);
    return wrap;
  }
  const picStyle = (url) => url ? ' style="background-image:url(\'' + escapeHtml(url) + '\')"' : '';
  // Show the chosen game's picture and its place in the dock. The dock is only rebuilt when
  // the set of games shown changes, so picking one doesn't lose the keyboard focus.
  // games: [{ key, name, pic }]; attrName: data-* attribute set to each game's key.
  function renderWorld(wrap, rootSel, games, attrName, activeKey) {
    const root = wrap.querySelector(rootSel), row = root.querySelector('[data-grow]');
    const { shown, query } = pickerFilter(root, games);
    const sig = shown.map((g) => g.key).join('|') + (shown.length ? '' : query);
    if (row.getAttribute('data-sig') !== sig) {
      row.setAttribute('data-sig', sig);
      row.innerHTML = shown.length
        ? shown.map((g) => '<button class="w-game" ' + attrName + '="' + escapeHtml(g.key) + '" aria-label="' + escapeHtml(g.name) + '"><span class="w-pic"' + picStyle(g.pic) + '></span><span class="w-name">' + escapeHtml(g.name) + '</span></button>').join('')
        : '<span style="padding:8px">No games match “' + escapeHtml(query) + '”</span>';
    }
    row.querySelectorAll('[' + attrName + ']').forEach((b) => b.setAttribute('aria-pressed', String(b.getAttribute(attrName) === activeKey)));
    const g = games.find((x) => x.key === activeKey);
    wrap.querySelector('.w-bg').style.backgroundImage = g && g.pic ? "url('" + g.pic + "')" : '';
  }
  function showWorld(wrap, scrollSel) {
    wrap.style.display = 'block';
    wrap.querySelectorAll(scrollSel).forEach((el) => { el.scrollTop = 0; });
    const on = wrap.querySelector('.w-game[aria-pressed="true"]');
    if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest' });
  }
  // Show the search box once there are enough games, and apply what's typed in it.
  function pickerFilter(root, games) {
    const searchable = games.length >= PICKER_SEARCH_MIN;
    root.querySelector('[data-gsearch-wrap]').style.display = searchable ? 'block' : 'none';
    const query = searchable ? root.querySelector('[data-gsearch]').value.trim() : '';
    return { query, shown: query ? games.filter((g) => g.name.toLowerCase().indexOf(query.toLowerCase()) >= 0) : games };
  }
  // Wire a picker's search box: re-render as you type; Enter picks the first match.
  function wirePickerSearch(root, rerender) {
    const input = root.querySelector('[data-gsearch]');
    input.addEventListener('input', rerender);
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const first = root.querySelector('[data-grow] button');
      if (first) { e.preventDefault(); first.click(); }
    });
  }

  function buildStore() {
    if (storeEl) return storeEl;
    storeEl = buildWorld({ id: 'gc-store', label: 'Store', coins: true, games: 'data-tabs', onClick: onStoreClick, onSearch: renderStoreTabs, main:
      '<div class="w-main">' +
        '<section class="w-card s-look">' +
          '<div data-look-pic class="s-pic"></div>' +
          '<div class="s-about"><h2 data-look-name></h2><p data-look-sub></p><p data-msg class="w-msg" role="status"></p></div>' +
          '<div data-look-act></div>' +
        '</section>' +
        '<section data-body class="w-card s-body w-scroll"></section>' +
      '</div>' });
    return storeEl;
  }

  function storeMsg(t) { const m = storeEl && storeEl.querySelector('[data-msg]'); if (m) m.textContent = t || ''; }


  // Everything the shown game sells, as [{ title, looks, list: [entry] }].
  // entry: { id, title, sub, art, price, have, state, attr }. `state` is '' while it can be
  // bought, 'Equip' once it's unlocked, or what it already is ('Owned', 'Equipped', 'Maxed').
  // `attr` is what the big button carries, for onStoreClick.
  function storeSections() {
    const cat = STORE_CATALOG[storeTab], items = storeUser.items || {}, owned = storeUser.ownedAvatars || [], out = [];
    const add = (title, looks, list) => { if (list.length) out.push({ title, looks, list }); };
    add('Power-ups', false, (cat.items || []).map((it) => {
      const have = items[it.key] || 0, kept = it.permanent && have > 0;
      return { id: 'i:' + it.key, title: it.name, sub: it.desc, art: { icon: it.icon }, price: it.price, have: it.permanent ? 0 : have,
               state: kept ? 'Owned' : '', attr: 'data-item="' + it.key + '"' };
    }));
    add('Skins', true, (cat.skins || []).map((sk) => {
      const has = owned.indexOf(sk.key) >= 0, on = storeUser.avatarKey === sk.key;
      return { id: 's:' + sk.key, title: sk.name, sub: 'A skin for ' + cat.name, art: { skin: sk.key }, price: sk.price,
               state: on ? 'Equipped' : has ? 'Equip' : '', attr: (has ? 'data-equip="' : 'data-avatar="') + sk.key + '"' };
    }));
    add('Upgrades', false, (cat.upgrades || []).map((up, i) => {
      const lv = up.levels.filter((l) => (items[l.key] || 0) > 0).length, next = up.levels[lv];
      return { id: 'u:' + i, title: up.name, sub: up.desc + ' · Level ' + lv + ' of ' + up.levels.length, art: { icon: up.icon }, price: next && next.price,
               state: next ? '' : 'Maxed', attr: next ? 'data-item="' + next.key + '"' : '' };
    }));
    // Local-equip groups (skins/colours): bought against the wallet, equipped client-side.
    (cat.locals || []).forEach((grp, gi) => {
      const pref = global.GameCenter.getPref(grp.prefKey, grp.default);
      add(grp.title, true, grp.choices.map((col) => {
        const has = !col.key || (items[col.key] || 0) > 0;
        return { id: 'l:' + gi + ':' + col.pref, title: col.name, sub: grp.title, art: { rings: col.rings, swatch: col.swatch }, price: col.price,
                 state: !has ? '' : pref === col.pref ? 'Equipped' : 'Equip', attr: has ? 'data-lequip="' + gi + '|' + col.pref + '"' : 'data-litem="' + col.key + '"' };
      }));
    });
    return out;
  }
  // A skin, a colour (or a target made of 5 rings, centre outwards), or an icon.
  function artHtml(art) {
    if (art.skin) return '<canvas data-skin="' + art.skin + '" width="480" height="480"></canvas>';
    const fill = art.rings && art.rings.length
      ? 'radial-gradient(circle closest-side,' + art.rings.map((c, i) => c + ' ' + (i * 20) + '% ' + ((i + 1) * 20) + '%').join(',') + ')' : art.swatch;
    return fill ? '<span class="s-dot" style="background:' + fill + '"></span>' : '<i class="ti ti-' + escapeHtml(art.icon || 'sparkles') + '"></i>';
  }
  function drawSkins(root) { root.querySelectorAll('canvas[data-skin]').forEach((cv) => renderSkin(cv.getAttribute('data-skin'), cv, 8, 8)); }
  function tileHtml(e) {
    const cost = e.state
      ? '<span class="s-cost got"><i class="ti ti-check"></i> ' + (e.state === 'Equip' ? 'Unlocked' : e.state) + '</span>'
      : '<span class="s-cost' + ((storeUser.coins || 0) < e.price ? ' far' : '') + '"><i class="ti ti-coin"></i> ' + e.price + '</span>';
    return '<button class="s-tile" data-pick="' + escapeHtml(e.id) + '"><span class="s-ico' + (e.art.skin ? ' light' : '') + '">' + artHtml(e.art) + '</span>' +
      escapeHtml(e.title) + cost + (e.have ? '<span class="s-have" aria-label="You own ' + e.have + '">' + e.have + '</span>' : '') + '</button>';
  }
  // The big preview of the picked item, with its one button.
  function renderLook(sections) {
    const all = sections.reduce((a, s) => a.concat(s.list), []);
    const looks = sections.filter((s) => s.looks).reduce((a, s) => a.concat(s.list), []);
    // Nothing picked yet: show something to wear that they don't have, else the first thing.
    const e = all.find((x) => x.id === storePick) || looks.find((x) => !x.state) || all[0];
    if (!e) return;
    storePick = e.id;
    const short = e.state ? 0 : e.price - (storeUser.coins || 0);
    const q = (sel) => storeEl.querySelector(sel);
    q('[data-look-pic]').innerHTML = artHtml(e.art);
    q('[data-look-name]').textContent = e.title;
    q('[data-look-sub]').textContent = e.sub + (e.have ? ' · You own ' + e.have : '');
    q('[data-look-act]').innerHTML = storeUser.guest && short > 0 ? ''   // guests get "Create account" there instead
      : e.state && e.state !== 'Equip'
      ? '<div class="s-buy s-done"><i class="ti ti-check"></i> ' + e.state + '</div>'
      : '<button class="s-buy" ' + e.attr + (short > 0 ? ' disabled' : '') + '>' +
        (e.state ? 'Equip' : short > 0 ? 'Need ' + short + ' more <i class="ti ti-coin"></i>' : 'Buy for <i class="ti ti-coin"></i> ' + e.price) + '</button>';
    drawSkins(q('[data-look-pic]'));
    storeEl.querySelectorAll('[data-pick]').forEach((b) => b.setAttribute('aria-pressed', String(b.getAttribute('data-pick') === e.id)));
  }

  function renderStoreTabs() {
    if (!storeEl) return;
    renderWorld(storeEl, '[data-tabs]', STORE_TABS.map((g) => ({ key: g, name: STORE_CATALOG[g].name, pic: STORE_CATALOG[g].pic })), 'data-tab', storeTab);
  }

  function renderStore() {
    if (!storeEl) return;
    storeEl.querySelector('[data-coins]').innerHTML = '<i class="ti ti-coin"></i> ' + ((storeUser && storeUser.coins) || 0);
    renderStoreTabs();
    const body = storeEl.querySelector('[data-body]');
    if (!storeUser || !STORE_CATALOG[storeTab]) {
      body.innerHTML = '';
      ['pic', 'name', 'sub', 'act'].forEach((k) => { storeEl.querySelector('[data-look-' + k + ']').innerHTML = ''; });
      return;
    }
    const sections = storeSections();
    // A redraw (after buying something) keeps the keyboard focus where it was.
    const at = document.activeElement, focus = at && storeEl.contains(at) && (at.closest('[data-pick]') ? '[data-pick="' + at.getAttribute('data-pick') + '"]' : at.closest('[data-look-act]') ? '[data-look-act] button' : '');
    body.innerHTML = '<h2>' + escapeHtml(STORE_CATALOG[storeTab].name) + '</h2>' +
      sections.map((s) => '<h3>' + escapeHtml(s.title) + '</h3><div class="s-tiles">' + s.list.map(tileHtml).join('') + '</div>').join('');
    drawSkins(body);
    renderLook(sections);
    const back = focus && storeEl.querySelector(focus); if (back) back.focus({ preventScroll: true });
  }

  function finishTxn(r, okMsg) {
    if (r.ok) { storeUser = r.data; renderStore(); storeMsg(okMsg); emitWallet(); }
    else { storeMsg(r.error || 'Could not complete that.'); }
  }
  function emitWallet() { try { window.dispatchEvent(new CustomEvent('gc:wallet', { detail: storeUser })); } catch (e) {} }

  function onStoreClick(e) {
    const t = e.target;
    // closest() so a click on an icon/label INSIDE a button still resolves to the
    // button's data-* (otherwise the X close + buy buttons "don't always work").
    const attr = (sel, name) => { const el = t.closest && t.closest(sel); return el ? el.getAttribute(name) : null; };
    if (t.closest && t.closest('[data-close]')) { closeStore(); return; }
    const tab = attr('[data-tab]', 'data-tab');
    if (tab) {
      storeTab = tab; storePick = null; try { localStorage.setItem('lastStoreTab', tab); } catch (x) {}
      renderStore(); storeGreet(); storeEl.querySelector('[data-body]').scrollTop = 0; return;
    }
    const pick = attr('[data-pick]', 'data-pick');
    if (pick) { storePick = pick; storeGreet(); renderLook(storeSections()); return; }
    const item = attr('[data-item]', 'data-item');
    if (item) { GameCenter.buy('item', item).then((r) => finishTxn(r, 'Bought!')); return; }
    const av = attr('[data-avatar]', 'data-avatar');
    if (av) { GameCenter.buy('avatar', av).then((r) => finishTxn(r, 'Unlocked! Tap Equip to wear it.')); return; }
    const eq = attr('[data-equip]', 'data-equip');
    if (eq) { GameCenter.setProfile({ avatar: eq }).then((r) => finishTxn(r, 'Equipped!')); return; }
    // Local-equip groups (Echo colours, Archery/Riposte skins): bought as items,
    // equipped client-side via localStorage + a per-group event the game listens for.
    const litem = attr('[data-litem]', 'data-litem');
    if (litem) { GameCenter.buy('item', litem).then((r) => finishTxn(r, 'Unlocked! Tap Equip to wear it.')); return; }
    const lequip = attr('[data-lequip]', 'data-lequip');
    if (lequip) {
      const sep = lequip.indexOf('|'), gi = +lequip.slice(0, sep), pref = lequip.slice(sep + 1);
      const grp = (STORE_CATALOG[storeTab].locals || [])[gi];
      if (grp) {
        global.GameCenter.setPref(grp.prefKey, pref);
        try { window.dispatchEvent(new CustomEvent(grp.event, { detail: pref })); } catch (e) {}
        storeMsg('Equipped!'); renderStore();
      }
      return;
    }
  }

  async function openStore(game) {
    await loadCatalog();
    buildStore();
    if (game && STORE_CATALOG[game]) storeTab = game;
    else { let last = null; try { last = localStorage.getItem('lastStoreTab'); } catch (x) {} storeTab = STORE_CATALOG[last] ? last : STORE_TABS[0]; }
    try { localStorage.setItem('lastStoreTab', storeTab); } catch (x) {}
    storePick = null; renderStore(); showWorld(storeEl, '[data-body]');
    storeMsg(storeUser ? '' : 'Loading…');
    try { window.dispatchEvent(new CustomEvent('gc:storeopen')); } catch (e) {}
    const r = await GameCenter.me();
    if (!r.ok) { storeUser = null; renderStore(); storeMsg('Sign in to shop.'); return; }
    storeUser = r.data; setAuthUser(storeUser); renderStore(); storeGreet();
  }
  // The line under the picked item: empty, or for a guest how to start earning coins.
  function storeGreet() {
    storeMsg('');
    if (storeUser && storeUser.guest) storeEl.querySelector('[data-msg]').innerHTML = joinNote('Coins need an account.');
  }
  function closeStore() {
    if (storeEl) storeEl.style.display = 'none';
    try { window.dispatchEvent(new CustomEvent('gc:storeclose')); } catch (e) {}
  }
  global.GameCenter.openStore = openStore;
  global.GameCenter.closeStore = closeStore;

  // If the wallet changes while the store is open (e.g. a game flushes coins it
  // collected mid-run as the store opens), refresh the displayed balance.
  window.addEventListener('gc:wallet', (e) => {
    if (e.detail && storeEl && storeEl.style.display !== 'none') { storeUser = e.detail; renderStore(); }
  });

  // ===== Shared leaderboards: full-screen, every game + mode in one place =====
  let LB_BOARDS = [];   // built from the manifest by buildFromManifest()

  let lbEl = null, lbIdx = 0, lbScope = 'global', lbMyName = null, lbLoad = 0;

  function buildLb() {
    if (lbEl) return lbEl;
    lbEl = buildWorld({ id: 'gc-lb', label: 'Leaderboards', games: 'data-lbgames', onClick: onLbClick, onSearch: renderLb, main:
      '<div class="w-main l-main w-scroll">' +
        '<section class="w-card l-win">' +
          '<h2 data-now class="l-now"></h2>' +
          '<div data-boards class="w-segs l-modes"></div>' +
          '<ol data-podium class="l-podium" aria-label="Top three"></ol>' +
        '</section>' +
        '<section class="w-card l-list w-scroll">' +
          '<div data-scopes class="w-segs l-scope"></div>' +
          '<div data-report-box class="l-report" role="group" hidden></div>' +
          '<div data-msg class="w-msg" role="status"></div>' +
          '<ol data-list class="l-rows" start="4"></ol>' +
        '</section>' +
      '</div>' });
    return lbEl;
  }
  function lbSeg(label, attr, active) {
    return '<button class="w-seg" ' + attr + ' aria-pressed="' + active + '">' + escapeHtml(label) + '</button>';
  }
  // Games that have boards, in manifest order: [{ key: slug, name, pic, boards: [LB_BOARDS idx] }].
  function lbGames() {
    const out = [], by = {};
    LB_BOARDS.forEach((b, i) => {
      if (!by[b.slug]) { by[b.slug] = { key: b.slug, name: b.gameName, pic: b.pic, boards: [] }; out.push(by[b.slug]); }
      by[b.slug].boards.push(i);
    });
    return out;
  }
  function selectLbBoard(i) {
    lbIdx = i;
    try { localStorage.setItem('lastLbBoard', LB_BOARDS[i].game); } catch (x) {}
  }
  function renderLb() {
    const games = lbGames();
    const cur = LB_BOARDS[lbIdx];
    renderWorld(lbEl, '[data-lbgames]', games, 'data-lbgame', cur && cur.slug);
    lbEl.querySelector('[data-now]').textContent = cur ? cur.gameName : '';
    // Mode sub-tabs for the selected game (hidden when it has a single board).
    const g = cur && games.find((x) => x.key === cur.slug);
    const boardsEl = lbEl.querySelector('[data-boards]');
    boardsEl.style.display = g && g.boards.length > 1 ? '' : 'none';
    boardsEl.innerHTML = g && g.boards.length > 1
      ? g.boards.map((i) => lbSeg(LB_BOARDS[i].mode, 'data-board="' + i + '"', i === lbIdx)).join('')
      : '';
    lbEl.querySelector('[data-scopes]').innerHTML =
      lbSeg('Global', 'data-scope="global"', lbScope === 'global') +
      lbSeg('My runs', 'data-scope="personal"', lbScope === 'personal');
  }
  function lbMsg(t) { const m = lbEl && lbEl.querySelector('[data-msg]'); if (m) m.textContent = t || ''; }
  async function loadLbList() {
    const board = LB_BOARDS[lbIdx];
    const list = lbEl.querySelector('[data-list]'), podium = lbEl.querySelector('[data-podium]');
    podium.innerHTML = list.innerHTML = ''; lbMsg('Loading…'); askReport(null);
    const load = ++lbLoad;
    const r = await GameCenter.leaderboard(board.game, lbScope);
    if (load !== lbLoad) return;   // another board was picked while this one loaded
    if (!r.ok) { lbMsg(lbScope === 'personal' ? 'Sign in to see your runs.' : (r.error || 'Could not load.')); return; }
    const rows = r.data || [];
    if (!rows.length) { lbMsg(lbScope === 'personal' ? 'No runs yet — go play!' : 'No scores yet. Be the first!'); return; }
    lbMsg(rows.length > 3 ? '' : lbScope === 'personal' ? 'Keep playing to fill up this list!' : 'There’s room here for more players!');
    if (isGuest) lbEl.querySelector('[data-msg]').innerHTML = joinNote(lbScope === 'personal' ? 'These runs are only on this device.' : 'Want your name up here?');
    // Top three on the podium, everyone else in the list. "My runs" shows dates for names.
    const html = rows.map((row, i) => {
      const mine = lbScope === 'global' && (row.isMe || (lbMyName && row.username && row.username.toLowerCase() === lbMyName.toLowerCase()));
      const who = '<span class="l-who">' + escapeHtml(lbScope === 'global' ? row.username || 'Player' : row.date ? new Date(row.date).toLocaleDateString() : '') +
        (mine ? ' <span class="l-you">that\'s you</span>' : '') + '</span>';
      const pts = '<span class="l-pts">' + escapeHtml(board.unit(row.score)) + '</span>';
      const flag = lbScope === 'global' && lbMyName && !mine && row.username && row.username !== 'Player'
        ? '<button type="button" class="l-flag" data-report="' + escapeHtml(row.username) + '" aria-label="Report ' + escapeHtml(row.username) + '"><i class="ti ti-flag" aria-hidden="true"></i></button>' : '';
      const li = mine ? '<li class="me">' : '<li>';
      return i < 3
        ? li + (i ? '' : '<i class="ti ti-crown" style="font-size:28px;color:#ffd479"></i>') + who + pts + flag + '<span class="l-bar">' + (i + 1) + '</span></li>'
        : li + '<span class="l-rank">' + (i + 1) + '</span>' + who + pts + flag + '</li>';
    });
    podium.innerHTML = html.slice(0, 3).join('');
    list.innerHTML = html.slice(3).join('');
  }
  // Reporting a player: pick what's wrong, and it goes to /admin.
  let reporting = null;
  function askReport(name) {
    const box = lbEl.querySelector('[data-report-box]');
    reporting = name; box.hidden = !name;
    if (!name) { box.innerHTML = ''; return; }
    box.innerHTML = '<div>What\u2019s wrong with <b>' + escapeHtml(name) + '</b>?</div>' +
      lbSeg('Rude name', 'data-why="name"', false) + lbSeg('Cheating', 'data-why="cheating"', false) + lbSeg('Cancel', 'data-why=""', false);
    box.scrollIntoView && box.scrollIntoView({ block: 'nearest' });
    box.querySelector('button').focus();
  }
  async function sendReport(why) {
    const name = reporting; askReport(null);
    if (!why || !name) return;
    const r = await request('/api/report', 'POST', { username: name, reason: why });
    lbMsg(r.ok ? 'Thanks for telling us. We\u2019ll take a look.' : r.error);
  }
  function closeLb() { if (lbEl) lbEl.style.display = 'none'; }
  function onLbClick(e) {
    const t = e.target;
    if (t.closest && t.closest('[data-close]')) { closeLb(); return; }
    const gameEl = t.closest && t.closest('[data-lbgame]');
    if (gameEl) {
      const g = lbGames().find((x) => x.key === gameEl.getAttribute('data-lbgame'));
      if (g && LB_BOARDS[lbIdx].slug !== g.key) { selectLbBoard(g.boards[0]); renderLb(); loadLbList(); }
      return;
    }
    const boardEl = t.closest && t.closest('[data-board]');
    const flagEl = t.closest && t.closest('[data-report]');
    if (flagEl) { askReport(flagEl.getAttribute('data-report')); return; }
    const whyEl = t.closest && t.closest('[data-why]');
    if (whyEl) { sendReport(whyEl.getAttribute('data-why')); return; }
    if (boardEl) { selectLbBoard(+boardEl.getAttribute('data-board')); renderLb(); loadLbList(); return; }
    const scopeEl = t.closest && t.closest('[data-scope]');
    if (scopeEl) { lbScope = scopeEl.getAttribute('data-scope'); renderLb(); loadLbList(); return; }
  }
  // game (optional): a game slug or board id to open on; else the last board viewed.
  async function openLeaderboards(game) {
    await loadCatalog();
    if (!LB_BOARDS.length) return;
    let last = null; try { last = localStorage.getItem('lastLbBoard'); } catch (x) {}
    let i = game ? LB_BOARDS.findIndex((b) => b.game === game) : -1;
    if (i < 0 && game) i = LB_BOARDS.findIndex((b) => b.slug === game);
    if (i < 0 && last) i = LB_BOARDS.findIndex((b) => b.game === last);
    selectLbBoard(i >= 0 ? i : Math.min(lbIdx, LB_BOARDS.length - 1));
    buildLb(); renderLb(); showWorld(lbEl, '.w-main,.l-list');
    GameCenter.me().then((r) => { lbMyName = (r.ok && !r.data.guest && r.data.username) || null; loadLbList(); });
  }
  global.GameCenter.openLeaderboards = openLeaderboards;

  // ===== Per-account local prefs (equipped skin/colour) =====
  // Cosmetics are OWNED server-side; the *equipped* choice is a local pref. Namespace
  // it by the signed-in user so two accounts on one device don't share equips.
  let _authUser = null;
  function setAuthUser(u) { if (u && u.username) _authUser = u.guest ? null : u.username; }
  function _prefKey(key) { return 'gc:pref:' + (_authUser || '_guest') + ':' + key; }
  global.GameCenter.getPref = function (key, dflt) {
    try {
      const v = localStorage.getItem(_prefKey(key));
      if (v !== null) return v;
      const legacy = localStorage.getItem(key);   // migrate pre-namespacing (device-global) prefs
      if (legacy !== null) return legacy;
    } catch (e) {}
    return dflt === undefined ? null : dflt;
  };
  global.GameCenter.setPref = function (key, val) {
    try { localStorage.setItem(_prefKey(key), val); } catch (e) {}
  };

  // ===== Shared sound: one AudioContext per page, unlocked by the first tap =====
  // Browsers only let Web Audio start inside a user gesture, and Safari on iPad/iPhone
  // only counts touchend/click/keydown (not pointerdown/touchstart). Each game used to
  // create its own context lazily, often from the game loop, so the opening sounds were
  // silent until a later tap happened to resume it. Now:
  //   const a = GameCenter.audio();   // the page's shared context, or null (no Web Audio)
  // and the first tap or key press anywhere on the page creates + unlocks it, before
  // the game's own handler runs. It is resumed again when the page comes back from the
  // background (iOS suspends or "interrupts" it there).
  let _actx = null, _primed = false;
  function audioCtx() {
    if (_actx) return _actx;
    const AC = global.AudioContext || global.webkitAudioContext;
    if (!AC) return null;
    try { _actx = new AC(); } catch (e) { _actx = null; }
    return _actx;
  }
  function wakeAudio() {
    if (!_actx || _actx.state === 'running' || _actx.state === 'closed') return;
    try { const p = _actx.resume(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
  }
  function unlockAudio() {
    const a = audioCtx(); if (!a) return;
    wakeAudio();
    if (!_primed) {
      // Older iOS only unlocks once a sound actually starts inside the gesture.
      try { const s = a.createBufferSource(); s.buffer = a.createBuffer(1, 1, 22050); s.connect(a.destination); s.start(0); _primed = true; } catch (e) {}
    }
  }
  // Capture phase, so a game handler that stops propagation can't swallow the unlock.
  ['touchend', 'pointerup', 'click', 'keydown'].forEach(function (t) {
    global.addEventListener(t, unlockAudio, { capture: true, passive: true });
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) wakeAudio(); });
  global.addEventListener('pageshow', wakeAudio);
  global.GameCenter.audio = function () { const a = audioCtx(); wakeAudio(); return a; };

  // ===== Per-game helper: removes the wallet/score/skin boilerplate for new games =====
  //   const gc = GameCenter.game('my-game');
  //   gc.onWallet((u) => updateHud(u));   // fires now + after every purchase/score
  //   gc.bank(score, coins);  gc.use(key);  gc.buy(key);  gc.skin('myPref');
  const _gameInstances = {};
  global.GameCenter.game = function (slug) {
    if (_gameInstances[slug]) return _gameInstances[slug];   // memoized: one instance + one listener per slug
    let user = null, inflight = null; const subs = [];
    const emit = (u) => { user = u; setAuthUser(u); subs.forEach((fn) => { try { fn(u); } catch (e) {} }); };
    const api = {
      slug: slug,
      get user() { return user; },
      coins: function () { return user ? (user.coins || 0) : 0; },
      items: function () { return (user && user.items) || {}; },
      qty: function (key) { return (user && user.items && user.items[key]) || 0; },
      owns: function (key) { return this.qty(key) > 0 || !!(user && user.ownedAvatars && user.ownedAvatars.indexOf(key) >= 0); },
      skin: function (prefKey, dflt) { return global.GameCenter.getPref(prefKey, dflt); },
      onWallet: function (cb) { subs.push(cb); if (user) { try { cb(user); } catch (e) {} } return api; },
      refresh: function () {
        if (inflight) return inflight;          // dedupe concurrent /api/me (constructor + a boot refresh)
        inflight = request('/api/me', 'GET').then((r) => { inflight = null; if (r.ok) emit(r.data); return r; });
        return inflight;
      },
      // board defaults to the game slug; pass one for per-mode boards (e.g. lavender-leap-time).
      // playing: the run carries on after this, so a guest isn't asked to save it yet.
      bank: function (score, coins, board, playing) { return request('/api/score', 'POST', Object.assign({ game: board || slug, score: score || 0, coins: coins || 0 }, isGuest && playing ? { playing: true } : {})).then((r) => { if (r.ok && r.data && r.data.wallet) emit(r.data.wallet); return r; }); },
      use: function (key) { return request('/api/use', 'POST', { item: key }).then((r) => { if (r.ok) emit(r.data); return r; }); },
      buy: function (key, kind) { return request('/api/store/buy', 'POST', { kind: kind || 'item', key: key }).then((r) => { if (r.ok) emit(r.data); return r; }); },
      openStore: function () { return openStore(slug); },
      openLeaderboards: function (board) { return openLeaderboards(board || slug); },
    };
    window.addEventListener('gc:wallet', (e) => { if (e && e.detail) emit(e.detail); });
    _gameInstances[slug] = api;
    api.refresh();
    return api;
  };

  // Ensure fonts, the icon set, and the theme tokens exist on any page that loads
  // the SDK (the hub already ships them; standalone game pages may not).
  function injectAssets() {
    if (document.getElementById('gc-css')) return;
    function link(href, test) { if (!document.querySelector(test)) { var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l); } }
    // Fredoka/Nunito are self-hosted so SDK chrome (store, buttons) never falls back to system fonts.
    link('/assets/fonts/fonts.css', 'link[href*="/assets/fonts/fonts.css"]');
    link('/assets/fonts/tabler-icons.css', 'link[href*="tabler-icons"]');
    var st = document.createElement('style'); st.id = 'gc-css'; st.textContent = GC_TOKENS; document.head.appendChild(st);
  }
  // ===== Per-game colours =====
  // On a game's page, the Store, Leaderboards, Settings and the Home/Settings buttons
  // keep the hub's layout but take that game's three catalog colours (`theme`):
  // accent (buttons, borders, highlights), onAccent (text on accent) and ink (accent
  // text on light panels). The hub, and any page whose game has no theme, keep the
  // hub purple. A new game gets this by adding `theme` to its catalog entry.
  function hexRgb(h) { return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(','); }
  function pageGame(m) {
    const dir = (p) => String(p || '').replace(/[^/]*$/, '');   // "/games/echo/index.html" -> "/games/echo/"
    const here = dir(location.pathname);
    if (here.indexOf('/games/') !== 0) return null;
    return ((m && m.games) || []).find((g) => g.play && dir(g.play) === here) || null;
  }
  function themeCss(t) {
    const rgb = hexRgb(t.accent);
    return 'body{--gc-accent:' + t.accent + ';--gc-on-accent:' + t.onAccent + ';--gc-accent-ink:' + t.ink + ';--gc-accent-rgb:' + rgb + '}\n' +
      // Dark panels: tinted edges and a soft glow in the game's colour; accent text is
      // lightened so it stays readable on the dark panel.
      'body[data-theme="dark"]{--gc-accent:' + t.accent + ';--gc-on-accent:' + t.onAccent + ';--gc-accent-rgb:' + rgb +
      ';--gc-accent-ink:color-mix(in srgb,' + t.accent + ' 70%,#fff);--gc-line:rgba(' + rgb + ',.42);--gc-chip-line:rgba(' + rgb + ',.3)' +
      ';--gc-chip:color-mix(in srgb,' + t.accent + ' 10%,#161c30);--gc-field:color-mix(in srgb,' + t.accent + ' 16%,#161c30)' +
      ';--gc-field-ink:color-mix(in srgb,' + t.accent + ' 55%,#fff);--gc-row-line:rgba(' + rgb + ',.14)' +
      ';--gc-shadow:0 0 0 1px rgba(' + rgb + ',.12),0 0 50px rgba(' + rgb + ',.22),0 10px 40px rgba(0,0,0,.55)}';
  }
  const HEX6 = /^#[0-9a-f]{6}$/i;
  function applyGameTheme(m) {
    const g = pageGame(m), t = g && g.theme;
    if (!t || !HEX6.test(t.accent) || !HEX6.test(t.onAccent) || !HEX6.test(t.ink)) return null;
    let st = document.getElementById('gc-game-theme');
    if (!st) { st = document.createElement('style'); st.id = 'gc-game-theme'; document.head.appendChild(st); }
    st.textContent = themeCss(t);
    return g.slug;
  }
  global.GameCenter.pageGame = () => { const g = pageGame(CATALOG); return g ? g.slug : null; };

  // ---- Scroll by holding the mouse down and dragging. Nothing shows a scroll bar, so this is the
  // mouse's way to move a list besides the wheel. Fingers already scroll on their own. ----
  const DRAG_START = 6;                        // px moved before a press becomes a drag, not a click
  function scrollerFor(el, axis) {             // nearest thing that can move that way, or null
    const over = axis === 'x' ? 'overflowX' : 'overflowY';
    const room = (e) => axis === 'x' ? e.scrollWidth - e.clientWidth > 1 : e.scrollHeight - e.clientHeight > 1;
    const root = document.scrollingElement || document.documentElement;
    for (; el && el !== document.body && el !== root; el = el.parentElement) {
      const st = getComputedStyle(el);
      if (/auto|scroll/.test(st[over]) && room(el)) return el;
      if (st.position === 'fixed') return null;              // a pop-up never moves the page behind it
    }
    const locked = [document.documentElement, document.body].some((e) => /hidden|clip/.test(getComputedStyle(e)[over]));
    return !locked && room(root) ? root : null;
  }
  function ownsDrag(el) {                      // sliders, typing and game areas use the drag themselves
    if (el.closest('input,textarea,select,[contenteditable]')) return true;
    for (; el && el !== document.body; el = el.parentElement) if (getComputedStyle(el).touchAction === 'none') return true;
    return false;
  }
  function initDragScroll() {
    let press = null, drag = null, eatClick = false;
    const stop = () => {
      if (drag) { drag.el.style.scrollSnapType = drag.snap; document.documentElement.style.userSelect = drag.select; }
      press = drag = null;
    };
    window.addEventListener('pointerdown', (e) => {
      stop(); eatClick = false;
      if (e.pointerType !== 'mouse' || e.button !== 0 || e.defaultPrevented || !(e.target instanceof Element) || ownsDrag(e.target)) return;
      press = { target: e.target, x: e.clientX, y: e.clientY };
    });
    window.addEventListener('pointermove', (e) => {
      if (!press) return;
      if (!(e.buttons & 1)) return stop();     // let go outside the window
      const dx = e.clientX - press.x, dy = e.clientY - press.y;
      if (!drag) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < DRAG_START) return;
        const axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y', el = scrollerFor(press.target, axis);
        if (!el) return stop();
        drag = { el, axis, from: axis === 'x' ? el.scrollLeft : el.scrollTop, snap: el.style.scrollSnapType, select: document.documentElement.style.userSelect };
        el.style.scrollSnapType = 'none'; document.documentElement.style.userSelect = 'none';
        const sel = window.getSelection && window.getSelection(); if (sel) sel.removeAllRanges();
        eatClick = true;
      }
      if (drag.axis === 'x') drag.el.scrollLeft = drag.from - dx; else drag.el.scrollTop = drag.from - dy;
    });
    window.addEventListener('pointerup', () => { stop(); setTimeout(() => { eatClick = false; }, 0); });
    window.addEventListener('pointercancel', stop);
    window.addEventListener('dragstart', (e) => { if (press) e.preventDefault(); });   // don't pick up a picture or link instead
    window.addEventListener('click', (e) => {  // letting go after a drag must not press the button underneath
      if (eatClick) { eatClick = false; e.preventDefault(); e.stopPropagation(); }
    }, true);
  }

  function initChrome() {
    loadCatalog().then(applyGameTheme);
    injectAssets();
    applyTheme();            // honor saved theme on every page (hub + games)
    injectHomeButton();
    injectSettingsButton();
    initDragScroll();
  }
  if (document.body) initChrome();
  else document.addEventListener('DOMContentLoaded', initChrome);

  // PWA: register the service worker once (loaded on the hub + every game).
  // An app from before a big change to the server can't be fixed from here: ask for the update.
  function older(a, b) {
    const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
    return false;
  }
  async function checkAppVersion() {
    const r = await call('/api/app', { credentials: 'omit' });
    if (!r.ok || !older(APP.version, r.data.minVersion)) return;     // offline: play on
    const box = document.createElement('div');
    box.id = 'gc-update'; box.setAttribute('role', 'alertdialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-labelledby', 'gc-update-t');
    box.style.cssText = 'position:fixed;inset:0;z-index:100000;display:grid;place-content:center;justify-items:center;gap:14px;padding:24px;text-align:center;background:var(--gc-plate-bg);color:var(--gc-ink);font:600 17px/1.5 Nunito,sans-serif';
    box.innerHTML = '<div id="gc-update-t" style="font:700 28px/1.2 Fredoka,sans-serif">Time to update</div><div>Get the newest version from the App Store to keep playing.</div>';
    if (/^https:\/\/apps\.apple\.com\//.test(r.data.storeUrl || '')) {
      const a = document.createElement('a'); a.href = r.data.storeUrl; a.textContent = 'Open the App Store';
      a.style.cssText = 'display:grid;place-items:center;min-height:48px;padding:0 22px;border-radius:14px;background:var(--gc-accent);color:var(--gc-on-accent);text-decoration:none;font:600 17px/1 Fredoka,sans-serif';
      box.appendChild(a);
    }
    document.body.appendChild(box);
  }
  if (APP) onReady(checkAppVersion);

  if (!APP && 'serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js').catch(function () {});
    });
  }
})(window);
