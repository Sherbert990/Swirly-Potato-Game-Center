// A player with an account who loses the connection: keep playing, and send the scores later.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require('jsdom');
const SDK = fs.readFileSync(path.join(__dirname, '..', 'shared', 'gamecenter.js'), 'utf8');
const wait = () => new Promise((r) => setTimeout(r, 10));
const ZOE = { username: 'Zoe', coins: 50, items: {}, ownedAvatars: [], email: { address: 'z@example.com', locked: false, daysLeft: 3 } };

// `net` is the connection: {up, me, claims}. localStorage carries over between pages when passed in.
async function page(net, kept) {
  const { window: w } = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true });
  Object.entries(kept || {}).forEach(([k, v]) => w.localStorage.setItem(k, v));
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.fetch = async (url, o = {}) => {
    const u = String(url), reply = (status, body) => ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(body)) });
    if (u.includes('catalog.json')) return reply(200, { games: [] });
    if (!net.up) throw new Error('offline');
    if (u === '/api/me') return net.me ? reply(200, net.me) : reply(401, {});
    if (u === '/api/claim') { net.claims.push(JSON.parse(o.body).runs); return reply(net.claimStatus || 200, { added: 1 }); }
    if (u === '/api/login') { net.me = { ...ZOE, username: JSON.parse(o.body).username }; return reply(200, net.me); }
    if (u === '/api/logout') net.me = null;
    return reply(200, {});
  };
  const s = w.document.createElement('script'); s.textContent = SDK; w.document.body.appendChild(s);
  return w;
}
const keep = (w) => Object.fromEntries(Object.entries(w.localStorage));
const net = () => ({ up: true, me: ZOE, claims: [] });

test('offline: still signed in, scores are kept, and they go out once when back', async () => {
  const n = net(); let w = await page(n); await w.GameCenter.me();
  assert.ok(!JSON.stringify(keep(w)).includes('example.com'));          // the address isn't kept
  n.up = false; w = await page(n, keep(w));
  const me = await w.GameCenter.me();
  assert.equal(me.data.username, 'Zoe'); assert.equal(me.data.offline, true); assert.ok(!w.GameCenter.guest.active());
  const r = await w.GameCenter.submitScore('echo', 7, 30);
  assert.equal(r.data.wallet.coins, 50); assert.equal(r.data.scores[0].score, 7); assert.ok(w.document.getElementById('gc-away'));
  assert.equal((await w.GameCenter.buy('item', 'x')).ok, false);
  n.up = true; w = await page(n, keep(w)); await w.GameCenter.me(); await wait();
  assert.deepEqual(n.claims.map((c) => c.map((x) => [x.game, x.score])), [[['echo', 7]]]);
  await w.GameCenter.me(); await wait();
  assert.equal(n.claims.length, 1);
});

test('a refused send keeps the scores', async () => {
  const n = net(); let w = await page(n); await w.GameCenter.me();
  n.up = false; await w.GameCenter.submitScore('echo', 7, 0);
  n.up = true; n.claimStatus = 429; await w.GameCenter.me(); await wait();
  n.claimStatus = 200; await w.GameCenter.me(); await wait();
  assert.equal(n.claims.length, 2); assert.equal(w.localStorage.getItem('gc:away'), null);
});

test("one player's offline scores never go to another", async () => {
  const n = net(), w = await page(n); await w.GameCenter.me();
  n.up = false; await w.GameCenter.submitScore('echo', 7, 0); n.up = true;
  await w.GameCenter.logout(); assert.equal(w.localStorage.getItem('gc:me'), null);
  await w.GameCenter.login({ username: 'Ana' }); await w.GameCenter.me(); await wait(); assert.equal(n.claims.length, 0);
  await w.GameCenter.logout(); await w.GameCenter.login({ username: 'Zoe' }); await w.GameCenter.me(); await wait(); assert.equal(n.claims.length, 1);
});

test('a new name takes the waiting scores along', async () => {
  const n = net(), w = await page(n); await w.GameCenter.me();
  n.up = false; await w.GameCenter.submitScore('echo', 7, 0); n.up = true; n.me = { ...ZOE, username: 'Zed' };
  await w.GameCenter.me(); await wait(); assert.equal(n.claims.length, 1); assert.equal(w.localStorage.getItem('gc:away'), null);
});

test('signed out, or waiting to verify an email: nothing to go on offline', async () => {
  for (const me of [null, { ...ZOE, email: { address: 'z@example.com', locked: true, daysLeft: 0 } }]) {
    const n = { ...net(), me }, w = await page(n); await w.GameCenter.me();
    n.up = false; const r = await w.GameCenter.me();
    assert.ok(!r.data.offline && r.data.username !== 'Zoe');
  }
});
