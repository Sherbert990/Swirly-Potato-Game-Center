/*
 * Functional tests for shared/gamecenter.js in a real DOM (jsdom): the manifest
 * actually drives the Store overlay, and per-account prefs + game() memoization
 * behave. Requires jsdom (npm ci). Run: node --test tests/
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const SDK = fs.readFileSync(path.join(__dirname, '..', 'shared', 'gamecenter.js'), 'utf8');

// A tiny manifest exercising each catalog shape: items, a local-equip skin group,
// leveled upgrades, and a hidden item (seeded but not shown in the overlay).
const MANIFEST = { games: [
  { slug: 'game-a', name: 'Game A', leaderboards: [{ board: 'game-a', label: 'A', unit: '{n} pts' }],
    items: [{ key: 'a_item', name: 'Item A', desc: 'd', price: 10 }],
    skinGroups: [{ title: 'Colours', prefKey: 'aColor', event: 'gc:acolor', default: 'red',
      choices: [{ name: 'Red', pref: 'red', swatch: '#f00' },                         // free, equipped by default
                { key: 'a-blue', name: 'Blue', pref: 'blue', swatch: '#00f', price: 20 },   // owned -> Equip
                { key: 'a-green', name: 'Green', pref: 'green', swatch: '#0f0', price: 25 }] }] },  // unowned -> Buy
  { slug: 'game-b', name: 'Game B', leaderboards: [{ board: 'game-b', label: 'B', unit: '{n} m' }],
    items: [{ key: 'b_hidden', name: 'Hidden', price: 5, hidden: true }],
    upgrades: [{ name: 'Boost', desc: 'faster', levels: [{ key: 'b_up1', price: 2 }, { key: 'b_up2', price: 4 }] }] },
]};

// Boot the SDK inside a fresh jsdom window with stubbed fetch (catalog + /api/me).
async function boot(user, setup) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>',
    { url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true });
  const { window } = dom;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/shared/catalog.json')) return { ok: true, json: async () => MANIFEST };
    if (u.includes('/api/me')) return { ok: !!user, status: user ? 200 : 401, json: async () => (user || {}) };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  if (setup) setup(window);
  const s = window.document.createElement('script');
  s.textContent = SDK;
  window.document.body.appendChild(s);       // runs the IIFE in the window context
  await window.GameCenter.catalog();          // ensure the manifest is loaded + derived
  return window;
}

const USER = { username: 'Zoe', coins: 100, items: { 'a-blue': 1 }, ownedAvatars: [] };  // owns Blue

describe('Store overlay is built from the manifest', () => {
  test('tabs cover every game that sells something', async () => {
    const w = await boot(USER);
    await w.GameCenter.openStore('game-a');
    const tabs = [...w.document.querySelectorAll('#gc-store [data-tab]')].map((b) => b.getAttribute('data-tab'));
    assert.deepEqual(tabs, ['game-a', 'game-b']);
  });

  test('game-a renders items + local skin choices with buy/equip controls', async () => {
    const w = await boot(USER);
    await w.GameCenter.openStore('game-a');
    const body = w.document.querySelector('#gc-store [data-body]');
    assert.ok(body.querySelector('[data-item="a_item"]'), 'item buy button');
    assert.ok(body.querySelector('[data-litem="a-green"]'), 'unowned skin buy button');
    assert.ok(body.querySelector('[data-lequip]'), 'owned skin equip button');
  });

  test('game-b shows upgrades, hides hidden items, and omits the empty Power-ups header', async () => {
    const w = await boot(USER);
    await w.GameCenter.openStore('game-b');
    const body = w.document.querySelector('#gc-store [data-body]');
    assert.ok(body.querySelector('[data-item="b_up1"]'), 'first upgrade level buyable');
    assert.equal(body.querySelector('[data-item="b_hidden"]'), null, 'hidden item not shown');
    assert.doesNotMatch(body.innerHTML, /Power-ups/, 'no empty Power-ups header when no visible items');
  });
});

describe('per-account prefs (getPref/setPref)', () => {
  test('namespace by the signed-in user and stay isolated', async () => {
    const w = await boot(USER);
    await w.GameCenter.openStore('game-a');          // sets the auth user (Zoe) from /api/me
    w.GameCenter.setPref('aColor', 'blue');
    assert.equal(w.GameCenter.getPref('aColor', 'red'), 'blue');
    assert.equal(w.localStorage.getItem('gc:pref:Zoe:aColor'), 'blue');

    // A different signed-in user does not inherit Zoe's equip.
    const w2 = await boot({ username: 'Max', coins: 0, items: {}, ownedAvatars: [] });
    await w2.GameCenter.openStore('game-a');
    assert.equal(w2.GameCenter.getPref('aColor', 'red'), 'red');
  });
});

describe('GameCenter.game(slug)', () => {
  test('is memoized (same handle per slug)', async () => {
    const w = await boot(USER);
    assert.equal(w.GameCenter.game('game-a'), w.GameCenter.game('game-a'));
  });
});

// Many games (well past the old ~8 limit): the store's picker must scroll + search, and
// leaderboards group boards under a game picker with per-game mode sub-tabs.
function bigManifest(n) {
  const games = [];
  for (let i = 1; i <= n; i++) {
    const slug = 'g' + i;
    const boards = [{ board: slug, label: 'Game ' + i, unit: '{n} pts' }];
    if (i % 3 === 0) boards.push({ board: slug + '-hard', label: 'Game ' + i + ' · Hard', unit: '{n} pts' });
    games.push({ slug, name: 'Game ' + i, leaderboards: boards, items: [{ key: slug + '_it', name: 'It', desc: 'd', price: 1 }] });
  }
  return { games };
}
async function bootWith(manifest, user) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>',
    { url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true });
  const { window } = dom;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/shared/catalog.json')) return { ok: true, json: async () => manifest };
    if (u.includes('/api/me')) return { ok: !!user, status: user ? 200 : 401, json: async () => (user || {}) };
    if (u.includes('/api/leaderboard/')) return { ok: true, status: 200, json: async () => [] };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const s = window.document.createElement('script');
  s.textContent = SDK;
  window.document.body.appendChild(s);
  await window.GameCenter.catalog();
  return window;
}
const typeSearch = (w, root, q) => {
  const input = root.querySelector('[data-gsearch]');
  input.value = q;
  input.dispatchEvent(new w.Event('input'));
};

describe('pickers scale past ~8 games', () => {
  test('store: few games -> no search box; tabs never squeeze (flex:none, scrollable row)', async () => {
    const w = await boot(USER);
    await w.GameCenter.openStore('game-a');
    const root = w.document.querySelector('#gc-store [data-tabs]');
    assert.equal(root.querySelector('[data-gsearch-wrap]').style.display, 'none');
    assert.equal(root.querySelector('[data-grow]').style.overflowX, 'auto');
    root.querySelectorAll('[data-tab]').forEach((b) => assert.equal(b.style.flex, '0 0 auto'));
  });

  test('store: 20 games -> search filters tabs, Enter picks the first match', async () => {
    const w = await bootWith(bigManifest(20), USER);
    await w.GameCenter.openStore('g1');
    const root = w.document.querySelector('#gc-store [data-tabs]');
    assert.equal(root.querySelectorAll('[data-tab]').length, 20);
    assert.equal(root.querySelector('[data-gsearch-wrap]').style.display, 'block');
    typeSearch(w, root, 'game 1');   // Game 1, 10..19
    assert.equal(root.querySelectorAll('[data-tab]').length, 11);
    typeSearch(w, root, '17');
    root.querySelector('[data-gsearch]').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter' }));
    assert.equal(w.localStorage.getItem('lastStoreTab'), 'g17');
    assert.equal(w.document.querySelector('#gc-store [data-tab][aria-pressed="true"]').getAttribute('data-tab'), 'g17');
    typeSearch(w, root, 'zzz');
    assert.match(root.querySelector('[data-grow]').textContent, /No games match/);
  });

  test('leaderboards: full screen, no sideways scrolling, and search still filters', async () => {
    const w = await bootWith(bigManifest(20), USER);
    await w.GameCenter.openLeaderboards();
    const lb = w.document.getElementById('gc-lb'), games = lb.querySelector('[data-lbgames]');
    const css = lb.querySelector('style').textContent;
    assert.doesNotMatch(lb.innerHTML, /max-width:\d+px;margin|overflow-x:\s*auto|white-space:\s*nowrap/);
    assert.match(css, /#gc-lb\{position:fixed;inset:0/);
    lb.querySelector('.lb-main').click();                      // empty space is part of the page now
    assert.equal(lb.style.display, 'block');
    typeSearch(w, games, '17');
    assert.equal(games.querySelectorAll('[data-lbgame]').length, 1);
    lb.querySelector('[data-close]').click();
    assert.equal(lb.style.display, 'none');
  });

  test('leaderboards: a slow board never replaces the one picked after it', async () => {
    const w = await bootWith(bigManifest(3), USER);
    const waiting = {};
    w.GameCenter.leaderboard = (game) => new Promise((done) => { waiting[game] = (name) => done({ ok: true, data: [{ username: name, score: 1 }] }); });
    await w.GameCenter.openLeaderboards('g1');
    await new Promise((r) => setTimeout(r, 5));
    w.document.querySelector('[data-lbgame="g2"]').click();
    waiting.g2('Second'); waiting.g1('First');
    await new Promise((r) => setTimeout(r, 5));
    assert.match(w.document.querySelector('#gc-lb [data-list]').textContent, /Second/);
  });

  test('leaderboards: one chip per game, mode sub-tabs only for multi-board games', async () => {
    const w = await bootWith(bigManifest(20), USER);
    await w.GameCenter.openLeaderboards();
    const lb = w.document.getElementById('gc-lb');
    assert.equal(lb.querySelectorAll('[data-lbgame]').length, 20);
    assert.equal(lb.querySelector('[data-boards]').style.display, 'none');   // g1 has one board
    lb.querySelector('[data-lbgame="g3"]').click();
    const modes = [...lb.querySelectorAll('[data-boards] [data-board]')].map((b) => b.textContent);
    assert.deepEqual(modes, ['Classic', 'Hard']);
    lb.querySelectorAll('[data-boards] [data-board]')[1].click();
    assert.equal(w.localStorage.getItem('lastLbBoard'), 'g3-hard');
  });

  test('leaderboards: a game handle opens on its own board; global open remembers the last one', async () => {
    const w = await bootWith(bigManifest(20), USER);
    await w.GameCenter.game('g9').openLeaderboards();
    const lb = w.document.getElementById('gc-lb');
    assert.equal(lb.querySelector('[data-lbgame][aria-pressed="true"]').getAttribute('data-lbgame'), 'g9');
    lb.style.display = 'none';
    await w.GameCenter.openLeaderboards();
    assert.equal(lb.querySelector('[data-lbgame][aria-pressed="true"]').getAttribute('data-lbgame'), 'g9');
  });
});

// A stand-in AudioContext that records what the SDK does with it. Like Safari, it
// starts suspended and only runs once resume() is called.
function fakeAudio(window) {
  const log = { made: 0, resumes: 0, started: 0 };
  window.AudioContext = class {
    constructor() { log.made++; this.state = 'suspended'; this.destination = {}; }
    resume() { log.resumes++; this.state = 'running'; return Promise.resolve(); }
    createBuffer() { return {}; }
    createBufferSource() { return { connect() {}, start() { log.started++; } }; }
  };
  return log;
}

describe('Shared sound unlock', () => {
  test('audio() hands every caller the same context', async () => {
    let log; const w = await boot(USER, (win) => { log = fakeAudio(win); });
    const a = w.GameCenter.audio();
    assert.ok(a);
    assert.equal(w.GameCenter.audio(), a);
    assert.equal(log.made, 1);
  });

  test('the first tap creates, resumes and primes the context', async () => {
    let log; const w = await boot(USER, (win) => { log = fakeAudio(win); });
    assert.equal(log.made, 0);                          // nothing until the player touches the page
    w.dispatchEvent(new w.Event('touchend'));
    assert.equal(log.made, 1);
    assert.equal(log.resumes, 1);
    assert.equal(log.started, 1);                       // silent one-sample buffer for older iOS
    assert.equal(w.GameCenter.audio().state, 'running');
    w.dispatchEvent(new w.Event('click'));
    assert.equal(log.made, 1);
    assert.equal(log.started, 1);                       // primed once only
  });

  test('a game handler that stops propagation cannot block the unlock', async () => {
    let log; const w = await boot(USER, (win) => { log = fakeAudio(win); });
    const btn = w.document.createElement('button');
    w.document.body.appendChild(btn);
    btn.addEventListener('click', (e) => e.stopPropagation());
    btn.click();
    assert.equal(log.resumes, 1);
  });

  test('coming back from the background resumes a suspended context', async () => {
    let log; const w = await boot(USER, (win) => { log = fakeAudio(win); });
    const a = w.GameCenter.audio();
    a.state = 'interrupted';                            // what iOS does after a call or app switch
    w.document.dispatchEvent(new w.Event('visibilitychange'));
    assert.equal(a.state, 'running');
  });

  test('audio() is null without Web Audio, and taps do not throw', async () => {
    const w = await boot(USER);
    assert.equal(w.GameCenter.audio(), null);
    w.dispatchEvent(new w.Event('touchend'));
  });
});

describe('Per-game colours', () => {
  const THEMED = { games: [
    { slug: 'echo', name: 'Echo', play: '/games/echo/index.html',
      theme: { accent: '#5fe6ff', onAccent: '#132e33', ink: '#347e8c' },
      leaderboards: [{ board: 'echo', label: 'Echo', unit: '{n}' }] },
    { slug: 'plain', name: 'Plain', play: '/games/plain/index.html',
      leaderboards: [{ board: 'plain', label: 'Plain', unit: '{n}' }] },
  ]};
  async function bootAt(url) {
    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>',
      { url, runScripts: 'dangerously', pretendToBeVisual: true });
    const { window } = dom;
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    window.fetch = async (u) => String(u).includes('/shared/catalog.json')
      ? { ok: true, json: async () => THEMED }
      : { ok: false, status: 401, json: async () => ({}) };
    const s = window.document.createElement('script');
    s.textContent = SDK;
    window.document.body.appendChild(s);
    await window.GameCenter.catalog();
    await new Promise((r) => setTimeout(r, 0));   // let the theme apply after the catalog resolves
    return window;
  }

  test("a game's page takes its catalog colours", async () => {
    const w = await bootAt('http://localhost/games/echo/');
    assert.equal(w.GameCenter.pageGame(), 'echo');
    const css = w.document.getElementById('gc-game-theme').textContent;
    assert.match(css, /--gc-accent:#5fe6ff/);
    assert.match(css, /--gc-on-accent:#132e33/);
    assert.match(css, /--gc-accent-ink:#347e8c/);
    assert.match(css, /body\[data-theme="dark"\]\{[^}]*--gc-line:rgba\(95,230,255,/);
  });

  test('the hub and a game without a theme keep the hub colours', async () => {
    const hub = await bootAt('http://localhost/');
    assert.equal(hub.GameCenter.pageGame(), null);
    assert.equal(hub.document.getElementById('gc-game-theme'), null);
    const plain = await bootAt('http://localhost/games/plain/index.html');
    assert.equal(plain.GameCenter.pageGame(), 'plain');
    assert.equal(plain.document.getElementById('gc-game-theme'), null);
  });

  test('text on accent buttons uses the onAccent colour, never hard-coded white', () => {
    assert.doesNotMatch(SDK, /color:#fff[;'"]/);
    assert.doesNotMatch(SDK, /\? '#fff'/);
  });
});
