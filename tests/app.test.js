// The SDK inside the iPhone and iPad app: another origin, a token, and the update check.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require('jsdom');
const SDK = fs.readFileSync(path.join(__dirname, '..', 'shared', 'gamecenter.js'), 'utf8');
const wait = () => new Promise((r) => setTimeout(r, 10));

async function boot({ app = { server: 'https://hub.test', version: '1.2.0' }, answers = {} } = {}) {
  const { window } = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true });
  const calls = [];
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.GC_APP = app || undefined;
  window.fetch = async (url, o = {}) => {
    calls.push({ url: String(url), ...o });
    const a = answers[String(url).replace('https://hub.test', '')];
    if (a === undefined) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: !a.status, status: a.status || 200, json: async () => JSON.parse(JSON.stringify(a.body || {})) };
  };
  const s = window.document.createElement('script'); s.textContent = SDK; window.document.body.appendChild(s);
  await wait();
  return { w: window, calls, last: (p) => calls.filter((c) => c.url.endsWith(p)).pop() };
}

test('calls go to the server with a token, which stays out of the answer and survives a new page', async () => {
  const { w, last } = await boot({ answers: { '/api/login': { body: { username: 'Zoe', token: 'T1' } }, '/api/me': { body: { username: 'Zoe' } }, '/api/logout': {} } });
  const r = await w.GameCenter.login({ username: 'Zoe', password: 'x' });
  assert.equal(r.data.token, undefined);
  assert.equal(last('/api/login').url, 'https://hub.test/api/login'); assert.equal(last('/api/login').headers['X-Client'], 'app');
  assert.equal(w.localStorage.getItem('gc:token'), 'T1');
  await w.GameCenter.me();
  assert.equal(last('/api/me').headers.Authorization, 'Bearer T1'); assert.equal(last('/api/me').credentials, 'omit');
  w.GameCenter.submitOnLeave('echo', 5, 2);
  assert.equal(last('/api/score').keepalive, true); assert.equal(last('/api/score').headers.Authorization, 'Bearer T1');
  assert.equal(w.GameCenter.site(), 'https://hub.test');
  await w.GameCenter.logout();
  assert.equal(w.localStorage.getItem('gc:token'), null);
});

test('a token that ran out is dropped; a lost connection keeps it', async () => {
  const answers = { '/api/me': { status: 401 } };
  const { w } = await boot({ answers });
  w.localStorage.setItem('gc:token', 'old'); await w.GameCenter.me();
  assert.equal(w.localStorage.getItem('gc:token'), null);
  w.localStorage.setItem('gc:token', 'good'); w.fetch = async () => { throw new Error('offline'); };
  await w.GameCenter.me();
  assert.equal(w.localStorage.getItem('gc:token'), 'good');
});

test('the website is unchanged: same origin, cookie, no token, no update check', async () => {
  const { w, calls, last } = await boot({ app: null, answers: { '/api/login': { body: { username: 'Zoe', token: 'T1' } } } });
  await w.GameCenter.login({ username: 'Zoe', password: 'x' });
  const c = last('/api/login');
  assert.equal(c.url, '/api/login'); assert.equal(c.credentials, 'same-origin'); assert.equal(c.headers['X-Client'], undefined);
  assert.equal(w.localStorage.getItem('gc:token'), null); assert.ok(!calls.some((x) => x.url.includes('/api/app')));
  assert.equal(w.GameCenter.site(), 'http://localhost');
});

test('only an app that is too old is asked to update', async () => {
  const store = 'https://apps.apple.com/app/id1';
  for (const [min, shown] of [['0', false], ['1.2', false], ['1.2.0', false], ['1.10', true], ['2', true]]) {
    const { w } = await boot({ answers: { '/api/app': { body: { minVersion: min, storeUrl: store } } } });
    assert.equal(!!w.document.getElementById('gc-update'), shown, min);
    if (shown) assert.equal(w.document.querySelector('#gc-update a').href, store);
  }
});
