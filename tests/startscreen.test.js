/*
 * The shared start screen (shared/startscreen.js) in a real DOM, plus a guard that
 * every game already moved onto it registers properly. When a game moves over, add
 * its slug to MOVED. Run: node --test tests/
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const SDK = read('shared/gamecenter.js');
const START = read('shared/startscreen.js');
const catalog = JSON.parse(read('shared/catalog.json'));

const MOVED = ['echo', 'dont-look-down', 'lavender-leap', 'archery-range', 'fencing-riposte', 'orbit-dodge', 'genesis'];

const MODES = [{ id: 'a', name: 'Mode <A>', blurb: 'first' }, { id: 'b', name: 'Mode B' }];

async function boot(cfg) {
  const dom = new JSDOM('<!doctype html><title>Fallback</title><body></body>',
    { url: 'http://localhost/games/echo/index.html', runScripts: 'dangerously', pretendToBeVisual: true });
  const { window } = dom;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.fetch = async (url) => ({ ok: true, status: 200,
    json: async () => (String(url).includes('catalog.json') ? catalog : { username: 'Leo', coins: 128, items: {} }) });
  window.eval(SDK);
  window.eval(START);
  const played = [];
  const start = window.GameCenter.startScreen({ slug: 'echo', modes: MODES, onPlay: (id) => played.push([id, start.el.hidden]), ...cfg });
  await new Promise((r) => setTimeout(r, 0));
  const $ = (sel) => start.el.querySelector(sel);
  return { window, start, played, $ };
}

describe('shared start screen', () => {
  test('name and cover come from the catalog, coins from the wallet; hidden until show()', async () => {
    const { start, $ } = await boot();
    assert.equal(start.el.hidden, true);
    start.show();
    assert.equal(start.el.hidden, false);
    assert.equal($('.gcs-title').textContent, 'Echo');
    assert.equal($('img').getAttribute('src'), '/design/hub/echo-cover.png');
    assert.equal($('.gcs-coins').getAttribute('aria-label'), '128 coins');
    assert.equal($('.gcs-mode b').textContent, 'Mode <A>');   // text, never markup
  });

  test('a mode button starts that mode once, with the screen already hidden', async () => {
    const { start, played, $ } = await boot();
    start.show();
    $('[data-mode="b"]').click();
    $('[data-mode="b"]').click();
    assert.deepEqual(played, [['b', true]]);
  });

  test('#mode= links start a mode straight away, once', async () => {
    const at = async (hash, cfg) => {
      const b = await boot(cfg);
      b.window.location.hash = hash;
      if (cfg && cfg.last) b.window.GameCenter.setPref('startMode:echo', cfg.last);
      b.start.show();
      await new Promise((r) => setTimeout(r, 5));
      return b;
    };
    const b = await at('#mode=Mode%20B');
    assert.deepEqual(b.played, [['b', true]]);
    assert.equal(b.window.location.hash, '');                       // a reload shows the start screen again
    b.start.show();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(b.played.length, 1);
    assert.deepEqual((await at('#mode=last', { last: 'b' })).played, [['b', true]]);
    assert.deepEqual((await at('#mode=last', { modes: [] })).played, [[null, true]]);   // Genesis: just Play
    const bad = await at('#mode=%E0%A4%A');                         // unknown or broken: just show the screen
    assert.deepEqual(bad.played, []);
    assert.equal(bad.start.el.hidden, false);
  });

  test('Play starts the first mode for a new player, then the last one played', async () => {
    const { start, played, $ } = await boot();
    start.show();
    assert.equal($('.gcs-play small').textContent, 'Mode <A>');
    $('.gcs-play').click();
    start.show(); $('[data-mode="b"]').click();
    start.show();
    assert.equal($('.gcs-play small').textContent, 'Mode B');
    $('.gcs-play').click();
    assert.deepEqual(played.map((p) => p[0]), ['a', 'b', 'b']);
  });

  test('a game with no modes gets just Play', async () => {
    const { start, played, $ } = await boot({ modes: undefined });
    start.show();
    assert.equal($('.gcs-modes'), null);
    $('.gcs-play').click();
    assert.deepEqual(played, [[null, true]]);
  });

  test('Back to game shows only for a paused run, and resumes it', async () => {
    const { start, played, $ } = await boot();
    start.show();
    assert.equal($('.gcs-back').hidden, true);
    let resumed = 0;
    start.show({ resume: () => resumed++ });
    assert.equal($('.gcs-back').hidden, false);
    $('.gcs-back').click();
    assert.equal(resumed, 1);
    assert.equal(start.el.hidden, true);
    assert.deepEqual(played, []);
  });

  test('Store and Scores open the shared overlays on this game', async () => {
    const { window, start, $ } = await boot();
    start.show();
    $('[aria-label="Store"]').click();
    $('[aria-label="Leaderboards"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(window.document.getElementById('gc-store').style.display, 'block');
    assert.equal(window.document.getElementById('gc-lb').style.display, 'block');
    assert.equal(window.document.querySelector('#gc-lb [data-lbgame][aria-pressed="true"]').getAttribute('data-lbgame'), 'echo');
  });

  test("the game's own options are shown, and keys pressed here don't reach the game", async () => {
    const { window, start, $ } = await boot();
    const x = window.document.createElement('div'); x.hidden = true; x.id = 'mine';
    const second = window.GameCenter.startScreen({ slug: 'echo', extras: x, onPlay() {} });
    assert.equal(second.el.querySelector('#mine').hidden, false);
    let leaked = 0;
    window.addEventListener('keydown', () => leaked++);
    start.show();
    $('.gcs-play').dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    assert.equal(leaked, 0);
  });
});

describe('games on the shared start screen', () => {
  for (const slug of MOVED) {
    test(slug, () => {
      const g = catalog.games.find((x) => x.slug === slug);
      const rel = g.play.replace(/^\//, '');
      const gameJs = path.join(path.dirname(rel), 'game.js');   // Lavender keeps its script in its own file
      const html = read(rel) + (fs.existsSync(path.join(ROOT, gameJs)) ? read(gameJs) : '');
      assert.match(html, /<script src="\/shared\/gamecenter\.js"><\/script>\s*<script src="\/shared\/startscreen\.js"><\/script>/);
      assert.match(html, new RegExp(`GameCenter\\.startScreen\\(\\{\\s*slug: ['"]${slug}['"]`));
      assert.doesNotMatch(html, /id="(intro|cover-intro|introPlay|startScreen)"/, 'old start screen left behind');
      const art = (html.match(/\bart: ['"]([^'"]+)['"]/) || [])[1];
      if (art) {
        assert.ok(fs.existsSync(path.join(ROOT, art)), `missing ${art}`);
        assert.ok(read('sw.js').includes(art), `${art} is not available offline`);
      }
      // The hub card's chips and the start screen's mode buttons name the same modes.
      // (`chipsAreModes: false` in the catalog: the game has no modes, its chips just describe it.)
      assert.equal(/\bmodes ?:/.test(html), g.chipsAreModes !== false, 'chipsAreModes does not match the game');
      if (g.chipsAreModes !== false) for (const chip of g.chips) assert.match(html, new RegExp(`name: ?['"]${chip}\\b`), `no mode button for "${chip}"`);
    });
  }
  test('works offline: startscreen.js is in the service worker shell', () => {
    assert.match(read('sw.js'), /'\/shared\/startscreen\.js'/);
  });
});
