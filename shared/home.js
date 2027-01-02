/*
 * The Stickmen Hub — the home screen's games: the featured game, the shelf of all
 * games, and the bottom row (How it works / Recently played, and the player's level).
 *
 * Everything comes from shared/catalog.json plus GET /api/home, so a new game in the
 * catalog appears here by itself. index.html owns the markup's outer shell and styles.
 *
 *   const home = HubHome({ featured, shelf, count, recent, level, thumbBar });  // elements
 *   home.load(user);      // signed in: (re)draw for this player
 */
(function (global) {
  'use strict';
  const DAY = 864e5;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const icon = (n) => `<i class="ti ti-${n}" aria-hidden="true"></i>`;

  // {game slug: {last: ms, board, best, text}} — a game's most recently played board stands for it.
  function statsByGame(games, boards) {
    const out = {};
    games.forEach((g) => {
      const defs = g.leaderboards || [];
      boards.forEach((b) => {
        const def = defs.find((d) => d.board === b.board);
        const last = def ? Date.parse(b.lastPlayed) : NaN;
        if (!def || (out[g.slug] && out[g.slug].last >= last)) return;
        const mode = String(def.label).split(' · ')[1];
        const text = String(def.unit || '{n}').replace('{n}', Number(b.best).toLocaleString('en-US')).replace('{s}', b.best === 1 ? '' : 's');
        out[g.slug] = { last, board: b.board, text: text.charAt(0).toUpperCase() + text.slice(1), mode: mode || '' };
      });
    });
    return out;
  }

  // A different game each visit, and why: first ones never tried, then ones not played
  // for a week, then simply the next in line.
  function pickFeatured(games, stats, lastSlug, now) {
    if (!games.length) return null;
    const anyPlayed = games.some((g) => stats[g.slug]);
    const fresh = (list) => list.filter((g) => g.slug !== lastSlug);
    const next = (list) => {                       // catalog order, continuing after the last one shown
      const from = games.findIndex((g) => g.slug === lastSlug);
      return list.slice().sort((a, b) => ((games.indexOf(a) - from - 1 + games.length) % games.length) -
                                         ((games.indexOf(b) - from - 1 + games.length) % games.length))[0];
    };
    const never = anyPlayed ? fresh(games.filter((g) => !stats[g.slug])) : [];
    if (never.length) return { game: next(never), why: "You haven't tried this one" };
    const stale = fresh(games.filter((g) => stats[g.slug] && now - stats[g.slug].last > 7 * DAY));
    if (stale.length) return { game: next(stale), why: "It's been a while" };
    const rest = fresh(games);
    return { game: rest.length ? next(rest) : games[0], why: 'Featured today' };
  }

  function timeAgo(ms, now) {
    const min = Math.floor((now - ms) / 6e4);
    if (min < 2) return 'just now';
    if (min < 60) return min + 'm ago';
    if (min < 1440) return Math.floor(min / 60) + 'h ago';
    const d = Math.floor(min / 1440);
    return d === 1 ? 'yesterday' : d < 14 ? d + ' days ago' : d < 60 ? Math.floor(d / 7) + ' weeks ago' : 'months ago';
  }

  const modesOf = (g) => (g.chipsAreModes === false ? [] : g.chips || []);
  const playUrl = (g, mode) => g.play + (mode ? '#mode=' + encodeURIComponent(mode) : '');
  const colours = (g) => { const t = g.theme || {}; return `--c:${esc(t.accent || '#7d2ae8')};--on:${esc(t.onAccent || '#fff')};--cink:${esc(t.ink || '#7d2ae8')}`; };
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

  function featuredHtml(pick, stat) {
    const g = pick.game, modes = modesOf(g);
    const facts = [g.tag, modes.length && plural(modes.length, 'mode'), plural((g.leaderboards || []).length, 'leaderboard')].filter(Boolean).join(' · ');
    const chips = (g.chips || []).map((c) => modes.length
      ? `<a class="chip press" href="${esc(playUrl(g, c))}" aria-label="Play ${esc(c)}">${esc(c)}</a>`
      : `<span class="chip">${esc(c)}</span>`).join('');
    return `<div class="tag ff">${esc(pick.why)}</div>
      <div class="cov press"><a href="${esc(g.play)}" tabindex="-1" aria-hidden="true"><img src="${esc(g.scene || g.cover)}" alt="">
        <span class="seal ff"><svg viewBox="0 0 40 52"><use href="#man"/></svg>Stickmen<br>Hub</span></a></div>
      <div class="txt">
        <div class="eyebrow">${esc(facts)}</div>
        <h2 class="ff">${esc(g.name)}</h2>
        <p>${esc(g.blurb)}</p>
        <div class="chips">${chips}</div>
        <div class="cta"><a class="play ff press" href="${esc(g.play)}">${icon('player-play-filled')} Play<span class="sr"> ${esc(g.name)}</span></a>
          <span class="best">${stat ? 'Your best · ' + esc(stat.text + (stat.mode ? ' in ' + stat.mode : '')) : 'No score yet. Set your first one!'}</span></div>
      </div>`;
  }
  const tileHtml = (g) => `<li><a class="tile press" href="${esc(g.play)}" style="${colours(g)}">
      <span class="stk ff">${esc(g.tag)}</span><img src="${esc(g.scene || g.cover)}" alt="" loading="lazy">
      <b class="ff">${esc(g.name)}</b><small>${esc((g.chips || []).slice(0, 2).join(' · '))}</small></a></li>`;

  // Dark mode shows the featured game being played: a short silent clip that fades in over
  // the picture once it really plays, so the picture stays wherever a clip can't (offline,
  // Low Power Mode, reduced motion, data saver). The Demo pill pauses it.
  function demoFor(cov, g) {
    const doc = global.document, still = global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const net = global.navigator.connection;
    const wanted = () => g.demo && !still && !(net && net.saveData) && doc.body.getAttribute('data-theme') === 'dark';
    let video = null, pill = null;
    const remove = () => { if (video) { video.pause(); video.removeAttribute('src'); video.load(); video.remove(); pill.remove(); video = pill = null; } };
    const play = () => { const p = video.play(); if (p) p.catch(() => {}); };
    function sync() {
      if (!wanted()) return remove();
      if (video) return;
      video = doc.createElement('video');
      video.muted = video.loop = video.playsInline = true;
      video.setAttribute('muted', ''); video.setAttribute('playsinline', '');   // iPhone reads the attributes
      video.src = g.demo;
      pill = doc.createElement('button');
      pill.type = 'button'; pill.className = 'demo ff'; pill.hidden = true;
      const label = () => {
        const on = !video.paused;
        pill.innerHTML = icon(on ? 'player-pause-filled' : 'player-play-filled') + ' Demo';
        pill.setAttribute('aria-label', (on ? 'Pause' : 'Play') + ' the ' + g.name + ' demo');
      };
      video.addEventListener('playing', () => { video.classList.add('on'); pill.hidden = false; label(); });
      video.addEventListener('pause', () => { if (video) label(); });
      video.addEventListener('error', remove);
      pill.onclick = () => { if (video.paused) play(); else video.pause(); };
      cov.querySelector('img').after(video);
      cov.append(pill);
      play();
    }
    const watch = new global.MutationObserver(sync);
    watch.observe(doc.body, { attributes: true, attributeFilter: ['data-theme'] });
    sync();
    return () => { watch.disconnect(); remove(); };
  }

  const HOW = [['player-play-filled', 'Play games', '#8b5cf6'], ['coin', 'Earn coins', '#ecbe3c'], ['trophy', 'Climb leaderboards', '#38bdf8'], ['crown', 'Become a legend', '#ff9b3c']];
  const howHtml = () => `<h3 class="ff">How it works</h3><ol class="steps">${HOW.map(([i, t, c]) =>
    `<li style="--c:${c}"><span class="ic">${icon(i)}</span><small>${t}</small></li>`).join('')}</ol>`;
  const recentHtml = (list, now) => `<h3 class="ff">Recently played</h3><ul class="recent">${list.map(({ g, s }) =>
    `<li><a class="rp press" href="${esc(playUrl(g, 'last'))}" style="${colours(g)}" aria-label="Resume ${esc(g.name)}">
      <img src="${esc(g.scene || g.cover)}" alt=""><span class="meta"><b class="ff">${esc(g.name)}</b>
      <small>Best ${esc(s.text.charAt(0).toLowerCase() + s.text.slice(1))} · ${timeAgo(s.last, now)}</small><span class="res ff">Resume ${icon('player-play-filled')}</span></span></a></li>`).join('')}</ul>`;
  function levelHtml(l, streak, guest) {
    return `<div class="big ff">Lv ${l.level}</div><div class="grow">
      <div>${l.xp} / ${l.need} XP to Level ${l.level + 1}</div>
      <div class="meter" role="progressbar" aria-label="Progress to Level ${l.level + 1}" aria-valuemin="0" aria-valuemax="${l.need}" aria-valuenow="${l.xp}"><i style="width:${Math.round(100 * l.xp / l.need)}%"></i></div>
      <div class="sub">${guest ? 'Sign up to keep your level<button type="button" class="again ff press" data-gc-join>Create an account</button>' : icon('flame') + ' ' + (streak > 0 ? `${streak}-day streak<br>Come back tomorrow to keep it` : 'Play every day to start a streak')}</div></div>`;
  }
  const problemHtml = (title, text) => `<div class="problem"><h3 class="ff">${title}</h3><p>${text}</p><button type="button" class="again ff press">Try again</button></div>`;

  function HubHome(els) {
    let run = 0, stopDemo = () => {};
    async function load(user) {
      const mine = ++run;
      const [cat, res] = await Promise.all([GameCenter.catalog(), GameCenter.home()]);
      if (mine !== run) return;                     // signed out, or in as someone else, meanwhile
      const games = (cat && cat.games) || [], now = Date.now();
      const retry = (el, fn) => { el.querySelector('.again').onclick = fn; };

      stopDemo(); stopDemo = () => {};
      els.count.textContent = games.length || '';
      els.thumbBar.hidden = !games.length;
      if (!games.length) {
        els.shelf.innerHTML = '';
        els.featured.innerHTML = problemHtml("The games didn't load", 'Check your internet connection, then try again.');
        retry(els.featured, () => location.reload());
      }
      const stats = res.ok ? statsByGame(games, res.data.boards || []) : {};
      if (games.length) {
        let last = null;
        try { last = localStorage.getItem('hubFeatured'); } catch (e) {}
        const pick = res.ok ? pickFeatured(games, stats, last, now) : { ...pickFeatured(games, {}, last, now), why: 'Featured today' };
        try { localStorage.setItem('hubFeatured', pick.game.slug); } catch (e) {}
        els.featured.setAttribute('style', colours(pick.game));
        els.featured.innerHTML = featuredHtml(pick, stats[pick.game.slug]);
        stopDemo = demoFor(els.featured.querySelector('.cov'), pick.game);
        if (!res.ok) els.featured.querySelector('.best').textContent = '';
        els.thumbBar.setAttribute('style', colours(pick.game));
        els.thumbBar.innerHTML = `<a class="play ff press" href="${esc(pick.game.play)}">${icon('player-play-filled')} Play ${esc(pick.game.name)}</a>`;
        els.shelf.innerHTML = games.map(tileHtml).join('');
      }
      if (!res.ok) {
        els.recent.innerHTML = problemHtml("Your progress didn't load", 'Your scores and coins are safe. Try again in a moment.');
        retry(els.recent, () => load(user));
        els.level.hidden = true;
      } else {
        const recent = games.filter((g) => stats[g.slug]).map((g) => ({ g, s: stats[g.slug] })).sort((a, b) => b.s.last - a.s.last).slice(0, 3);
        els.recent.innerHTML = recent.length ? recentHtml(recent, now) : howHtml();
        els.level.hidden = false;
        els.level.innerHTML = levelHtml(res.data.level, user.streak || 0, user.guest);
      }
      [els.featured, els.shelf, els.recent, els.level].forEach((e) => e.removeAttribute('aria-busy'));
    }
    return { load, stop() { run++; stopDemo(); stopDemo = () => {}; } };
  }
  HubHome.pickFeatured = pickFeatured; HubHome.statsByGame = statsByGame; HubHome.timeAgo = timeAgo;
  global.HubHome = HubHome;
})(window);
