/*
 * The Stickmen Hub — shared start screen ("one front door for every game").
 *
 * Owns what every game's front door has in common: cover, title, tagline, coins,
 * Store + Leaderboards, the mode buttons and Play. Everything after that (level
 * select, editors, the game itself) stays in the game, which gets the chosen mode
 * through ONE call:
 *
 *   <script src="/shared/gamecenter.js"></script>
 *   <script src="/shared/startscreen.js"></script>
 *
 *   const start = GameCenter.startScreen({
 *     slug: 'my-game',                       // catalog.json slug: gives name, cover, colours
 *     eyebrow: 'See with sound',
 *     tagline: 'One or two sentences.',
 *     modes: [{ id: 'easy', name: 'Easy', blurb: 'What it is', icon: 'ti-leaf' }],
 *     extras: document.getElementById('x'),  // optional: the game's own options, shown under the modes
 *     art: '/design/hub/my-scene.png',       // optional: used instead of the catalog cover (e.g. no baked-in title)
 *     prefKey: 'myMode',                     // optional: where the last mode is remembered (to keep an existing key)
 *     onPlay: (modeId) => startGame(modeId), // screen is already hidden when this runs
 *   });
 *   start.show();   start.hide();
 *   start.show({ resume: () => resumeGame() });   // a paused run: adds "Back to game" above the modes
 *
 * Tapping a mode button starts that mode. Play starts the mode played last (the first
 * * one for a new player). With no modes, or just one, only Play is shown.
 *
 * Links can skip this screen: <game page>#mode=Hard%20Mode starts that mode (an id, or the
 * start of a mode's name) and #mode=last does what Play does. The home screen uses both.
 */
(function (global) {
  'use strict';
  const GC = global.GameCenter;
  if (!GC) { console.error('startscreen.js needs /shared/gamecenter.js loaded first'); return; }

  // Always a dark stage, in light and dark theme alike: the cover art is the light
  // source, and white text on it reads the same for every game. Colour comes from the
  // game's catalog theme through the SDK's --gc-accent tokens.
  const CSS = `
  .gcs{--gcs-bg:#080b14;--gcs-ink:var(--gc-accent);position:fixed;inset:0;z-index:90;overflow:hidden auto;overscroll-behavior:contain;outline:none;-webkit-overflow-scrolling:touch;
    background:var(--gcs-bg);color:#f3f7ff;font-family:Nunito,system-ui,sans-serif;text-align:left}
  @supports (color:color-mix(in srgb,red,blue)){.gcs{--gcs-bg:color-mix(in srgb,var(--gc-accent) 7%,#070a12);
    --gcs-ink:color-mix(in srgb,var(--gc-accent) 65%,#fff)}}   /* accent-coloured text and icons, readable on the dark stage */
  .gcs[hidden]{display:none}
  .gcs *{box-sizing:border-box}
  .gcs p,.gcs h1{margin:0}
  .gcs button{font-family:Fredoka,"Trebuchet MS",sans-serif;cursor:pointer;
    min-width:0;margin:0;letter-spacing:normal;text-transform:none;   /* undo a game's own global button styles */
    -webkit-tap-highlight-color:transparent;
    touch-action:manipulation;transition:transform .12s,background .16s,border-color .16s,box-shadow .16s}
  .gcs button:active{transform:scale(.97)}
  .gcs button:focus-visible{outline:3px solid #fff;outline-offset:2px}
  .gcs-in{position:relative;min-height:100%;display:flex;flex-direction:column;max-width:560px;margin:0 auto}
  .gcs-top{position:absolute;z-index:2;top:max(10px,env(safe-area-inset-top));right:max(12px,env(safe-area-inset-right))}
  .gcs-coins{display:inline-flex;align-items:center;gap:6px;height:36px;padding:0 14px;border-radius:20px;
    background:rgba(8,11,20,.78);border:1px solid rgba(255,212,121,.45);color:#ffd479;font:600 15px Fredoka,sans-serif}
  .gcs-art{position:relative;flex:none;height:38vh;height:38svh;min-height:180px;margin:0 calc(50% - 50vw) -56px}
  .gcs-art img{width:100%;height:100%;display:block;object-fit:cover;object-position:50% 45%}
  .gcs-art::after{content:"";position:absolute;inset:40% 0 0;background:linear-gradient(to bottom,transparent,var(--gcs-bg) 78%)}
  .gcs-copy{position:relative;flex:1;display:flex;flex-direction:column;
    padding:0 max(20px,env(safe-area-inset-right)) 0 max(20px,env(safe-area-inset-left))}
  .gcs-eyebrow{color:var(--gcs-ink);font:600 13px Fredoka,sans-serif;letter-spacing:.14em;text-transform:uppercase}
  .gcs-title{color:#f3f7ff;background:none;letter-spacing:normal;font:700 clamp(38px,11vw,60px)/1.04 Fredoka,sans-serif;margin:4px 0 8px!important;text-wrap:balance}
  .gcs-tag{font-weight:600;font-size:16px;line-height:1.45;color:rgba(243,247,255,.82);max-width:46ch}
  .gcs-back{align-self:flex-start;display:inline-flex;align-items:center;gap:8px;height:48px;margin-top:14px!important;padding:0 18px;border-radius:14px;
    color:#10131c;background:#f3f7ff;border:none;font-weight:600;font-size:16px}
  .gcs-back[hidden]{display:none}
  .gcs-modes{display:grid;gap:10px;margin-top:18px}
  .gcs-mode{display:flex;align-items:center;gap:13px;width:100%;height:auto;min-height:60px;padding:11px 14px;border-radius:16px;text-align:left;
    color:#f3f7ff;background:rgba(var(--gc-accent-rgb),.09);border:1px solid rgba(var(--gc-accent-rgb),.32)}
  .gcs-mode>i{flex:none;font-size:24px;color:var(--gcs-ink)}
  .gcs-mode b{display:block;font-weight:600;font-size:17px;line-height:1.2}
  .gcs-mode small{display:block;margin-top:2px;font:600 13.5px/1.35 Nunito,sans-serif;color:rgba(243,247,255,.72)}
  @media(hover:hover){.gcs-mode:hover{background:rgba(var(--gc-accent-rgb),.18);border-color:var(--gc-accent)}
    .gcs-play:hover{box-shadow:0 0 34px rgba(var(--gc-accent-rgb),.6)}.gcs-alt:hover{background:rgba(255,255,255,.14)}}
  .gcs-extras{margin-top:14px}
  .gcs-extras:empty{display:none}
  /* Play stays under your thumb: the bar sticks to the bottom while the rest scrolls. */
  .gcs-bar{position:sticky;bottom:0;margin-top:auto;padding:16px 0 max(16px,env(safe-area-inset-bottom));display:flex;gap:10px;
    background:linear-gradient(to bottom,transparent,var(--gcs-bg) 16px)}
  .gcs-play{flex:1;min-width:0;height:60px;padding:0 18px;border:none;border-radius:16px;display:flex;align-items:center;justify-content:center;gap:10px;
    color:var(--gc-on-accent);background:var(--gc-accent);font-weight:700;font-size:21px;box-shadow:0 0 24px rgba(var(--gc-accent-rgb),.38)}
  .gcs-play span{min-width:0;text-align:left;line-height:1.1}
  .gcs-play small{display:block;font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .gcs-play small:empty{display:none}
  .gcs-alt{flex:none;width:60px;height:60px;padding:0;border-radius:16px;display:flex;flex-direction:column;align-items:center;justify-content:center;
    color:#f3f7ff;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.2);font-size:22px}
  .gcs-alt span{font-weight:600;font-size:11px;margin-top:2px}
  @media (min-width:600px) and (min-height:900px){.gcs-in{max-width:640px}.gcs-art{height:48vh;height:48svh}}
  /* Wide (iPad landscape, desktop) and phones on their side: framed cover beside the copy. */
  @media (min-width:900px),(orientation:landscape) and (max-height:520px){
    .gcs-in{max-width:1180px;flex-direction:row;align-items:center;gap:clamp(24px,5vw,72px);
      padding:64px max(24px,env(safe-area-inset-right)) 24px max(24px,env(safe-area-inset-left))}
    .gcs-top{position:fixed}
    .gcs-art{flex:0 1 46%;height:auto;min-height:0;margin:0;max-height:calc(100vh - 110px);border-radius:26px;overflow:hidden;
      border:1px solid rgba(var(--gc-accent-rgb),.45);box-shadow:0 0 60px rgba(var(--gc-accent-rgb),.2);transform:rotate(-1.2deg)}
    .gcs-art img{height:auto;max-height:calc(100vh - 110px)}
    .gcs-art::after{display:none}
    .gcs-copy{flex:1 1 50%;min-width:0;padding:0}
    .gcs-title{font-size:clamp(34px,5.4vw,72px)}
    .gcs-bar{margin-top:8px}
  }
  @media (orientation:landscape) and (max-height:520px){
    .gcs-in{align-items:flex-start;padding-top:54px;padding-left:max(64px,env(safe-area-inset-left))}
    .gcs-eyebrow,.gcs-tag{display:none}   /* short screen: the modes matter more */
    .gcs-title{margin-top:0!important}.gcs-modes{margin-top:8px}
    .gcs-art{position:sticky;top:54px;flex-basis:34%}
    .gcs-art,.gcs-art img{max-height:calc(100vh - 76px)}
  }
  @media(prefers-reduced-motion:reduce){.gcs button{transition:none}.gcs button:active{transform:none}}
  `;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    if (tag === 'button') n.type = 'button';
    return n;
  }
  function icon(name) { const i = el('i', 'ti ' + name); i.setAttribute('aria-hidden', 'true'); return i; }

  GC.startScreen = function (cfg) {
    const gc = GC.game(cfg.slug);
    const modes = cfg.modes || [];
    const prefKey = cfg.prefKey || 'startMode:' + cfg.slug;

    if (!document.getElementById('gcs-css')) {
      const st = el('style'); st.id = 'gcs-css'; st.textContent = CSS; document.head.appendChild(st);
    }

    const root = el('section', 'gcs');
    root.id = 'gc-start';
    root.hidden = true;
    root.tabIndex = -1;                            // focus lands here on show(), so Tab starts at the top
    const inner = el('div', 'gcs-in');
    const top = el('div', 'gcs-top');
    const coins = el('span', 'gcs-coins');
    const coinNum = el('span', '', '0');
    coins.setAttribute('role', 'img');
    coins.append(icon('ti-coin'), coinNum);
    top.append(coins);

    const art = el('div', 'gcs-art');
    const img = el('img'); img.alt = '';           // decorative: the title says the same thing
    art.append(img);

    const copy = el('div', 'gcs-copy');
    const title = el('h1', 'gcs-title');
    if (cfg.eyebrow) copy.append(el('p', 'gcs-eyebrow', cfg.eyebrow));
    copy.append(title);
    if (cfg.tagline) copy.append(el('p', 'gcs-tag', cfg.tagline));

    let resume = null;
    const back = el('button', 'gcs-back', 'Back to game');
    back.prepend(icon('ti-arrow-back-up'));
    back.addEventListener('click', () => { api.hide(); resume(); });
    copy.append(back);

    if (modes.length > 1) {
      const list = el('div', 'gcs-modes');
      list.setAttribute('role', 'group');
      list.setAttribute('aria-label', 'Modes');
      modes.forEach((m) => {
        const b = el('button', 'gcs-mode');
        b.dataset.mode = m.id;
        const words = el('span');
        words.append(el('b', '', m.name));
        if (m.blurb) words.append(el('small', '', m.blurb));
        if (m.icon) b.append(icon(m.icon));
        b.append(words);
        b.addEventListener('click', () => play(m.id));
        list.append(b);
      });
      copy.append(list);
    }

    const extras = el('div', 'gcs-extras');
    if (cfg.extras) { cfg.extras.hidden = false; extras.append(cfg.extras); }
    copy.append(extras);

    const bar = el('div', 'gcs-bar');
    const playBtn = el('button', 'gcs-play');
    const playWords = el('span', '', 'Play');
    const playMode = el('small');
    playWords.append(playMode);
    playBtn.append(icon('ti-player-play-filled'), playWords);
    playBtn.addEventListener('click', () => play(lastMode()));
    const alt = (ic, label, name, fn) => {
      const b = el('button', 'gcs-alt');
      b.setAttribute('aria-label', name);
      b.append(icon(ic), el('span', '', label));
      b.addEventListener('click', fn);
      return b;
    };
    bar.append(playBtn,
      alt('ti-shopping-bag', 'Store', 'Store', () => gc.openStore()),
      alt('ti-trophy', 'Scores', 'Leaderboards', () => gc.openLeaderboards()));
    copy.append(bar);

    inner.append(top, art, copy);
    root.append(inner);
    // Keys pressed here are for these buttons, not for the game listening on window
    // (many games preventDefault() Space, which would stop it pressing a button).
    ['keydown', 'keyup'].forEach((t) => root.addEventListener(t, (e) => { if (!root.hidden) e.stopPropagation(); }));
    document.body.append(root);

    function lastMode() {
      if (!modes.length) return null;
      const saved = GC.getPref(prefKey, null);
      return (modes.find((m) => m.id === saved) || modes[0]).id;
    }
    function play(id) {
      if (root.hidden) return;                     // a double tap must not start two games
      if (id != null) GC.setPref(prefKey, id);
      api.hide();
      cfg.onPlay(id);
    }
    // "#mode=" in the address: start that mode straight away, the first time we are shown.
    function linkedMode() {
      const m = /^#mode=(.+)$/.exec(location.hash);
      if (!m) return undefined;
      history.replaceState(null, '', location.pathname + location.search);   // so a reload shows this screen
      let want = m[1];
      try { want = decodeURIComponent(want); } catch (e) {}
      if (want === 'last') return lastMode();
      const hit = modes.find((x) => x.id === want) || modes.find((x) => x.name.startsWith(want));
      return hit && hit.id;
    }
    function paintMode() {
      const m = modes.length > 1 && modes.find((x) => x.id === lastMode());
      playMode.textContent = m ? m.name : '';
    }
    function setCoins(n) { coinNum.textContent = n || 0; coins.setAttribute('aria-label', (n || 0) + ' coins'); }

    setCoins(0);
    title.textContent = document.title;            // until (or unless) the catalog answers
    gc.onWallet((u) => { setCoins(u.coins); paintMode(); });
    GC.catalog().then((m) => {
      const g = ((m && m.games) || []).find((x) => x.slug === cfg.slug);
      if (!g) return;
      title.textContent = g.name;
      root.setAttribute('aria-label', g.name + ' start screen');
      img.src = cfg.art || g.cover;
    });

    const api = {
      el: root,
      show(opts) {
        resume = (opts && opts.resume) || null;
        back.hidden = !resume;
        paintMode(); root.hidden = false; root.scrollTop = 0; root.focus({ preventScroll: true });
        const jump = linkedMode();
        if (jump !== undefined) setTimeout(() => play(jump), 0);   // after the game has finished setting up
      },
      hide() { root.hidden = true; },
    };
    return api;
  };
})(window);
