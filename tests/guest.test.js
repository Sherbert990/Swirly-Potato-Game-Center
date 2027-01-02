/* Playing without an account: the SDK answers account calls from the device (shared/gamecenter.js). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const catalog = JSON.parse(read('shared/catalog.json'));

async function boot({ url = 'http://localhost/', account = null, offline = false, seed = {}, chosen = true } = {}) {
  const dom = new JSDOM('<body><button data-gc-logout>Log out</button></body>', { url, runScripts: 'dangerously', pretendToBeVisual: true });
  const { window } = dom, calls = [], server = { account, offline, claim: () => ({ status: 200, body: { added: 1, unlocked: [] } }) };
  window.matchMedia = () => ({ matches: false });
  Object.entries(seed).forEach(([k, v]) => window.localStorage.setItem(k, v));
  if (chosen) window.sessionStorage.setItem('gc:guest:chosen', '1');
  window.fetch = async (u, o = {}) => {
    u = String(u);
    if (u.includes('catalog.json')) return { ok: true, json: async () => catalog };
    calls.push((o.method || 'GET') + ' ' + u);
    if (server.offline) throw new Error('offline');
    let status = 401, body = { detail: 'Not logged in' };
    if (u === '/api/claim' && server.account) ({ status, body } = server.claim(JSON.parse(o.body)));
    else if (u === '/api/register') { server.account = { username: 'Zoe', coins: 0, items: {} }; status = 200; body = server.account; }
    else if (server.account || u.includes('/global')) { status = 200; body = u.includes('/global') ? [{ username: 'Guest', score: 3 }] : server.account; }
    return { ok: status === 200, status, json: async () => body };
  };
  window.eval(read('shared/gamecenter.js'));
  await window.GameCenter.catalog();
  return { window, GC: window.GameCenter, calls, server, $: (s) => window.document.querySelector(s) };
}

test('a guest can play: no coins, scores and level kept on the device', async () => {
  const { GC, calls } = await boot();
  const me = await GC.me();
  assert.ok(me.ok && me.data.guest); assert.equal(me.data.coins, 0); assert.ok(me.data.ownedAvatars.includes('dld-aqua'));
  const r = await GC.submitScore('echo', 7, 500);
  await GC.submitScore('echo', 4, 0);
  assert.equal(r.data.wallet.coins, 0); assert.equal(r.data.currentId, r.data.scores[0].id);
  assert.equal((await GC.leaderboard('echo', 'personal')).data.map((x) => x.score).join(), '7,4');
  const home = (await GC.home()).data;
  assert.deepEqual([home.boards[0].board, home.boards[0].best, home.boards[0].plays, home.level.xp], ['echo', 7, 2, 20]);
  assert.match((await GC.buy('item', 'x')).error, /account/);
  assert.equal(calls.filter((c) => c.includes('/api/score')).length, 0);
});
test('every finished run asks to save, in a dialog that waits for an answer', async () => {
  const { GC, $, window } = await boot();
  await GC.me();
  const wait = () => new Promise((r) => setTimeout(r, 520)), keys = [], events = [];
  window.addEventListener('keydown', (e) => keys.push(e.key));
  ['gc:askopen', 'gc:askclose'].forEach((n) => window.addEventListener(n, () => events.push(n)));
  const press = (key) => window.document.body.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  for (const score of [5, 6]) {
    await GC.submitScore('echo', score, 0); assert.match($('#gc-save').textContent, /Save this score\?.*Create account/s);
    $('#gc-save [data-later]').click(); assert.ok($('#gc-save'), 'a tap left over from the run');
    await wait(); press('Enter'); assert.ok($('#gc-save'));
    $('#gc-save [data-later]').click(); assert.equal($('#gc-save'), null);
  }
  await GC.submitScore('echo', 0, 0); assert.match($('#gc-save').textContent, /Save your scores\?/);
  await wait(); press('Escape'); assert.equal($('#gc-save'), null);
  assert.deepEqual([keys.join(), events.join()], ['', 'gc:askopen,gc:askclose,gc:askopen,gc:askclose,gc:askopen,gc:askclose']);
  press('a'); assert.equal(keys.join(), 'a');
  await GC.game('echo').bank(3, 0, '', true); assert.equal($('#gc-save'), null, 'the run carries on');
  assert.equal(GC.guest.runs().length, 4);
  assert.equal($('[data-gc-logout]').textContent, 'Sign in');
});
test('a signed-in player is never asked', async () => {
  const { GC, $ } = await boot({ account: { username: 'Zoe', coins: 0, items: {} } });
  await GC.me(); await GC.submitScore('echo', 5, 0); GC.guest.ask();
  assert.equal($('#gc-save'), null);
});
test('signing up hands the scores, worn colours and Genesis galaxy to the account', async () => {
  const { GC, window, server } = await boot({ seed: { 'genesis_save__guest': '{"systems":[1]}', 'gc:pref:_guest:echoColor': 'cyan' } });
  await GC.me(); await GC.submitScore('echo', 9, 0);
  let sent; server.claim = (b) => { sent = b; return { status: 200, body: { added: 1 } }; };
  const r = await GC.register({ username: 'Zoe', password: 'hunter2' });
  assert.ok((await GC.guest.claim(r.data.username)).ok);
  assert.deepEqual(sent.runs.map((x) => [x.game, x.score]), [['echo', 9]]); assert.ok(Math.abs(sent.runs[0].at - Date.now()) < 5000);
  assert.equal(GC.guest.runs().length, 0); assert.equal(GC.guest.active(), false);
  assert.equal(window.localStorage.getItem('genesis_save_Zoe'), '{"systems":[1]}');
  assert.equal(window.localStorage.getItem('gc:pref:Zoe:echoColor'), 'cyan');
});
test('a failed hand-over keeps the scores for next time', async () => {
  const { GC, server } = await boot();
  await GC.me(); await GC.submitScore('echo', 9, 0);
  await GC.register({}); server.claim = () => ({ status: 500, body: {} });
  assert.equal((await GC.guest.claim('Zoe')).ok, false); assert.equal(GC.guest.runs().length, 1);
});
test('a session that runs out mid-game does not lose the run', async () => {
  const { GC, server } = await boot({ account: { username: 'Zoe', coins: 5, items: {} } });
  assert.equal((await GC.me()).data.guest, undefined);
  server.account = null;
  assert.ok((await GC.submitScore('echo', 8, 3)).ok); assert.equal(GC.guest.runs()[0].score, 8);
});
test('no connection: a known guest plays on, anyone else is told', async () => {
  assert.equal((await (await boot({ offline: true })).GC.me()).status, 0);
  assert.ok((await (await boot({ offline: true, seed: { 'gc:guest': '1' } })).GC.me()).data.guest);
});
test('at most 50 runs are kept, never dropping a best', async () => {
  const { GC } = await boot();
  await GC.me(); GC.guest.record('echo', 99); GC.guest.record('orbit-dodge', 1);
  for (let i = 0; i < 70; i++) GC.guest.record('echo', i % 20);
  const runs = GC.guest.runs();
  assert.equal(runs.length, 50); assert.ok(runs.some((r) => r.score === 99) && runs.some((r) => r.game === 'orbit-dodge'));
});
test('leaderboards never call a guest "you", and offer an account', async () => {
  const { GC, $ } = await boot();
  await GC.openLeaderboards('echo'); await new Promise((r) => setTimeout(r, 20));
  assert.doesNotMatch($('#gc-lb .w-main').textContent, /that's you/); assert.ok($('#gc-lb [data-gc-join]'));
});
test('the hub opens on the sign-in page, which has the guest button', () => {
  const html = read('index.html');
  assert.match(html, /id="authGuest"[^>]*>.*Play as a guest/); assert.match(html, /if \(!GameCenter\.guest\.chosen\(\)\) \{ showAuth\('login'\); return; \}/);
});
test('deleting an account clears only what this device saved under that name', async () => {
  const seed = { 'gc:pref:Zoe:echoColor': 'red', genesis_save_Zoe: '{}', llod_timetrial: '{"Zoe":[{"levels":2}],"Max":[{"levels":5}]}',
                 'gc:pref:Zoey:echoColor': 'blue', genesis_save_Max: '{}', 'echoProgress.v1': '{}' };
  const { GC, window, server } = await boot({ account: { username: 'Zoe', coins: 0, items: {} }, seed });
  const r = await GC.deleteAccount('secret1');
  assert.ok(r.ok);
  const left = Object.keys(window.localStorage);
  for (const k of ['gc:pref:Zoe:echoColor', 'genesis_save_Zoe']) assert.ok(!left.includes(k), k);
  for (const k of ['gc:pref:Zoey:echoColor', 'genesis_save_Max', 'echoProgress.v1']) assert.ok(left.includes(k), k);
  assert.deepEqual(JSON.parse(window.localStorage.getItem('llod_timetrial')), { Max: [{ levels: 5 }] });
  server.account = null;
  assert.ok((await GC.me()).data.guest);
});
test('a delete that fails keeps the saves and the account', async () => {
  const { GC, window } = await boot({ account: { username: 'Zoe' }, offline: true, seed: { genesis_save_Zoe: '{}' } });
  const r = await GC.deleteAccount('secret1');
  assert.equal(r.ok, false);
  assert.equal(window.localStorage.getItem('genesis_save_Zoe'), '{}');
});
