/* The home screen (shared/home.js + index.html): featured rules, what each row shows, error states. */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const catalog = JSON.parse(read('shared/catalog.json'));
const NOW = Date.now(), DAY = 864e5;
const ago = (ms) => new Date(NOW - ms).toISOString();
const LEVEL = { level: 3, xp: 240, need: 400 };

async function boot(home, { games = catalog.games, last } = {}) {
  const dom = new JSDOM('<section id="featured"></section><b id="count"></b><ul id="shelf"></ul><div id="recent"></div><div id="level"></div><div id="thumb" hidden></div>',
    { url: 'http://localhost/', runScripts: 'dangerously' });
  const { window } = dom, $ = (id) => window.document.getElementById(id);
  let answer = home;
  window.GameCenter = { catalog: async () => ({ games }), home: async () => answer };
  if (last) window.localStorage.setItem('hubFeatured', last);
  window.eval(read('shared/home.js'));
  const hub = window.HubHome({ featured: $('featured'), shelf: $('shelf'), count: $('count'), recent: $('recent'), level: $('level'), thumbBar: $('thumb') });
  await hub.load({ streak: 2 });
  return { window, $, hub, setAnswer: (a) => { answer = a; } };
}
const ok = (boards) => ({ ok: true, data: { boards, level: LEVEL } });

describe('which game is featured', () => {
  const { pickFeatured } = (() => {
    const { window } = new JSDOM('', { runScripts: 'dangerously' });
    window.eval(read('shared/home.js'));
    return window.HubHome;
  })();
  const G = ['a', 'b', 'c'].map((slug) => ({ slug }));
  const at = (days) => ({ last: NOW - days * DAY });

  test('an untried game comes first, and says so', () => {
    const p = pickFeatured(G, { a: at(1), b: at(30) }, 'a', NOW);
    assert.equal(p.game.slug, 'c'); assert.match(p.why, /haven't tried/);
  });
  test('then one not played for a week', () => {
    const p = pickFeatured(G, { a: at(1), b: at(8), c: at(2) }, 'a', NOW);
    assert.equal(p.game.slug, 'b'); assert.match(p.why, /been a while/);
  });
  test('it changes on every visit, and every game gets a turn', () => {
    for (const stats of [{}, { a: at(1), b: at(1), c: at(1) }]) {
      let last = null; const seen = [];
      for (let i = 0; i < 6; i++) { const p = pickFeatured(G, stats, last, NOW); assert.equal(p.why, 'Featured today'); last = p.game.slug; seen.push(last); }
      assert.deepEqual(seen, ['a', 'b', 'c', 'a', 'b', 'c']);
    }
    assert.notEqual(pickFeatured(G, { a: at(1), b: at(1) }, 'c', NOW).game.slug, 'c');   // the only untried game was just shown
  });
  test('one game, or none, is fine', () => {
    assert.equal(pickFeatured([G[0]], {}, 'a', NOW).game.slug, 'a');
    assert.equal(pickFeatured([], {}, null, NOW), null);
  });
});

describe('home screen', () => {
  test('a new player sees every game and How it works', async () => {
    const { $ } = await boot(ok([]));
    assert.equal($('shelf').children.length, catalog.games.length);
    assert.equal($('count').textContent, String(catalog.games.length));
    assert.match($('recent').textContent, /How it works/);
    assert.match($('featured').textContent, /No score yet/);
    assert.match($('level').textContent, /Lv 3.*240 \/ 400 XP to Level 4.*2-day streak/s);
    assert.equal($('thumb').hidden, false);
  });
  test('mode buttons start that mode; a game without modes has plain labels', async () => {
    const lav = await boot(ok([]), { last: 'orbit-dodge' });
    assert.deepEqual([...lav.$('featured').querySelectorAll('a.chip')].map((a) => a.getAttribute('href')),
      ['Time%20Trial', 'Freeplay', 'Hard%20Mode'].map((m) => '/games/lavender-leap/index.html#mode=' + m));
    const gen = await boot(ok([]), { last: 'fencing-riposte' });
    assert.match(gen.$('featured').textContent, /Genesis/);
    assert.equal(gen.$('featured').querySelectorAll('a.chip').length, 0);
    assert.doesNotMatch(gen.$('featured').textContent, /mode/);
  });
  test('recently played: newest three, one entry per game, best score and Resume', async () => {
    const { $ } = await boot(ok([
      { board: 'orbit-dodge', best: 1240, plays: 1, lastPlayed: ago(2 * 36e5) },
      { board: 'echo-coins', best: 1, plays: 1, lastPlayed: ago(DAY) },
      { board: 'echo', best: 12, plays: 1, lastPlayed: ago(2 * DAY) },
      { board: 'archery-range', best: 7, plays: 1, lastPlayed: ago(3 * DAY) },
      { board: 'genesis', best: 2, plays: 1, lastPlayed: ago(4 * DAY) },
      { board: 'a-retired-board', best: 2, plays: 1, lastPlayed: ago(1) },
    ]));
    const items = [...$('recent').querySelectorAll('.rp')];
    assert.deepEqual(items.map((i) => i.querySelector('b').textContent), ['Orbit Dodge', 'Echo', 'Archery Range']);
    assert.match(items[0].textContent, /Best 1,240 pts · 2h ago/);
    assert.match(items[1].textContent, /Best 1 coin · yesterday/);
    assert.equal(items[0].getAttribute('href'), '/games/orbit-dodge/index.html#mode=last');
  });
  test('progress fails to load: games still work, and Try again recovers', async () => {
    const { $, setAnswer } = await boot({ ok: false, status: 503, data: {} });
    assert.equal($('shelf').children.length, catalog.games.length);
    assert.match($('recent').textContent, /didn't load/);
    assert.equal($('level').hidden, true);
    assert.doesNotMatch($('featured').textContent, /No score yet/);   // we don't know that
    setAnswer(ok([]));
    $('recent').querySelector('.again').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.match($('recent').textContent, /How it works/);
    assert.equal($('level').hidden, false);
  });
  test('no games loaded: says so instead of an empty page', async () => {
    const { $ } = await boot(ok([]), { games: [] });
    assert.match($('featured').textContent, /games didn't load/);
    assert.equal($('thumb').hidden, true);
  });
  test('catalog text is escaped', async () => {
    const g = { ...catalog.games[0], name: '<img src=x onerror=1>' };
    const { $ } = await boot(ok([]), { games: [g] });
    assert.equal($('shelf').querySelectorAll('[onerror]').length, 0);
  });
});

describe('dark mode demo clip', () => {
  async function dark({ theme = 'dark', reduced = false, playable = true, game = catalog.games[0] } = {}) {
    const dom = new JSDOM(`<body data-theme="${theme}"><section id="f"></section><b id="c"></b><ul id="s"></ul><div id="r"></div><div id="l"></div><div id="t"></div></body>`,
      { url: 'http://localhost/', runScripts: 'dangerously' });
    const { window } = dom, { document } = window, $ = (id) => document.getElementById(id), P = window.HTMLMediaElement.prototype;
    let paused = true;
    Object.defineProperty(P, 'paused', { get: () => paused });
    P.load = () => {};
    P.play = function () { if (!playable) return Promise.reject(new Error('blocked')); paused = false; this.dispatchEvent(new window.Event('playing')); return Promise.resolve(); };
    P.pause = function () { paused = true; this.dispatchEvent(new window.Event('pause')); };
    window.matchMedia = () => ({ matches: reduced });
    window.GameCenter = { catalog: async () => ({ games: [game] }), home: async () => ok([]) };
    window.eval(read('shared/home.js'));
    const hub = window.HubHome({ featured: $('f'), shelf: $('s'), count: $('c'), recent: $('r'), level: $('l'), thumbBar: $('t') });
    await hub.load({ streak: 0 });
    return { document, hub, clip: () => document.querySelector('.cov video'), pill: () => document.querySelector('.demo') };
  }
  const tick = () => new Promise((r) => setTimeout(r));

  test('plays silently over the picture, and the pill pauses it', async () => {
    const d = await dark();
    assert.equal(d.clip().getAttribute('src'), catalog.games[0].demo);
    assert.ok(d.clip().muted && d.clip().loop && d.clip().hasAttribute('playsinline') && d.clip().classList.contains('on'));
    assert.ok(d.document.querySelector('.cov img'));
    assert.match(d.pill().getAttribute('aria-label'), /^Pause/);
    d.pill().click(); assert.match(d.pill().getAttribute('aria-label'), /^Play/);
    d.pill().click(); assert.match(d.pill().getAttribute('aria-label'), /^Pause/);
    assert.equal(d.pill().closest('a'), null);
  });
  test('comes and goes with the theme, and stops on log out', async () => {
    const d = await dark({ theme: 'light' });
    assert.equal(d.clip(), null);
    d.document.body.setAttribute('data-theme', 'dark'); await tick(); assert.ok(d.clip());
    d.document.body.setAttribute('data-theme', 'light'); await tick(); assert.equal(d.clip(), null); assert.equal(d.pill(), null);
    d.document.body.setAttribute('data-theme', 'dark'); await tick(); d.hub.stop(); assert.equal(d.clip(), null);
    d.document.body.setAttribute('data-theme', 'light'); d.document.body.setAttribute('data-theme', 'dark'); await tick(); assert.equal(d.clip(), null);
  });
  test('the picture stays when a clip cannot or should not play', async () => {
    assert.equal((await dark({ reduced: true })).clip(), null);
    assert.equal((await dark({ game: { ...catalog.games[0], demo: undefined } })).clip(), null);
    const blocked = await dark({ playable: false });
    assert.ok(!blocked.clip().classList.contains('on')); assert.equal(blocked.pill().hidden, true);
    blocked.clip().dispatchEvent(new blocked.document.defaultView.Event('error')); assert.equal(blocked.clip(), null);
  });
  test('every game has a small clip, kept out of the offline cache', () => {
    for (const g of catalog.games) assert.ok(fs.statSync(path.join(ROOT, g.demo)).size < 1e6, g.slug);
    assert.match(read('sw.js'), /endsWith\('\.mp4'\)\) return/);
  });
});

describe('index.html and offline', () => {
  const html = read('index.html'), sw = read('sw.js');
  test('the top bar has five things and the rest is in the menu', () => {
    const { document } = new JSDOM(html).window;
    const menu = document.getElementById('menu');
    for (const id of ['profileBtn', 'achBtn', 'shareBtn', 'tgl', 'musicBtn', 'settingsBtn', 'logoutBtn']) assert.ok(menu.querySelector('#' + id), id);
    const bar = [...document.querySelector('.bar').children];
    assert.equal(bar.filter((e) => !e.hasAttribute('data-guest')).length, 5);
    assert.equal(bar.filter((e) => !e.hasAttribute('data-signed')).length, 5);   // a guest gets Sign up where the coins go
  });
  test('panels are solid (no live blur)', () => assert.doesNotMatch(html, /backdrop-filter/));
  test('home.js and every scene picture are in the offline shell', () => {
    for (const u of ['/shared/home.js', ...catalog.games.map((g) => g.scene)]) {
      assert.ok(sw.includes(`'${u}'`), u); assert.ok(fs.existsSync(path.join(ROOT, u)), u);
    }
  });
});
