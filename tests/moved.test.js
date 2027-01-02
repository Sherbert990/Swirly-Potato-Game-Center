// The move to a new address: moving.html (old) hands saved things to moved.html (new).
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const code = (f) => /<script>([\s\S]*?)<\/script>/.exec(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'))[1];
const OLD = 'https://swirly-potato.charlottexue.com', NEW = 'https://stickmenhub.charlottexue.com';
function storage(o) { Object.defineProperties(o, { getItem: { value: (k) => (k in o ? o[k] : null) }, setItem: { value: (k, v) => { o[k] = String(v); } } }); return o; }
function run(file, url, kept, referrer) {
  const u = new URL(url); let went = null;
  const location = { origin: u.origin, pathname: u.pathname, search: u.search, hash: u.hash, replace: (x) => { went = x; } };
  vm.runInNewContext(code(file).replaceAll('__TO__', NEW), { location, document: { referrer: referrer || '' }, localStorage: kept, URL, TextEncoder, TextDecoder, atob, btoa, Uint8Array });
  return went;
}
const move = (from, to, page = '/', referrer = OLD + '/') => run('moved.html', run('moving.html', OLD + page, from), to, referrer);
const at = Date.now(), runs = (...s) => JSON.stringify(s.map((score, i) => ({ id: i + 1, game: 'echo', score, at: at + i })));
const scores = (s) => JSON.parse(s['gc:guest:runs'] || '[]').map((r) => r.score);

test('scores, progress and the page come along; the session does not', () => {
  const from = storage({ 'gc:guest:runs': runs(4, 9), 'echoProgress.v1': '{"é":1}', 'genesis_save__guest': '{}', 'gc:pref:_guest:x': 'y', 'gc:me': '{"username":"Zoe"}', 'gc:token': 't', _gcl_ls: 'ads' });
  const to = storage({});
  assert.equal(move(from, to, '/games/echo/index.html?a=1#mode=hard'), '/games/echo/index.html?a=1#mode=hard');
  assert.deepEqual(scores(to), [4, 9]); assert.equal(to['echoProgress.v1'], '{"é":1}'); assert.equal(to['gc:pref:_guest:x'], 'y');
  for (const k of ['gc:me', 'gc:token', '_gcl_ls']) assert.ok(!(k in to), k);
  assert.deepEqual(scores(from), [4, 9]);
});

test('coming back brings only newer scores, and never over what is there', () => {
  const from = storage({ 'gc:guest:runs': runs(4, 9), hubTheme: 'dark' }), to = storage({ hubTheme: 'light' });
  move(from, to); assert.equal(to.hubTheme, 'light');
  delete to['gc:guest:runs'];                    // signed up: the scores went to the account
  move(from, to); assert.deepEqual(scores(to), []);
  from['gc:guest:runs'] = runs(4, 9, 11); move(from, to); assert.deepEqual(scores(to), [11]);
});

test('scores already on the new address are kept', () => {
  const to = storage({ 'gc:guest:runs': JSON.stringify([{ id: 1, game: 'echo', score: 2, at: at - 5 }]) });
  move(storage({ 'gc:guest:runs': runs(4) }), to); assert.deepEqual(scores(to), [2, 4]);
});

test('a link from anywhere else saves nothing and cannot lead away', () => {
  const to = storage({}), link = (o) => NEW + '/moved#' + encodeURIComponent(btoa(JSON.stringify(o)));
  for (const ref of ['', 'https://evil.example/', OLD + '.evil.example/']) move(storage({ 'gc:guest:runs': runs(4) }), to, '/', ref);
  assert.deepEqual(Object.keys(to), []);
  for (const t of ['https://evil.example/', '//evil.example/', '/\\evil.example', 'javascript:alert(1)', '/.//evil.example']) {
    const went = run('moved.html', link({ to: t, keep: {} }), to, OLD + '/');
    assert.equal(new URL(went, NEW).origin, NEW, t);
  }
  assert.equal(run('moved.html', NEW + '/moved#junk', to, OLD + '/'), '/');
});

test('every key the games save is known to the new address', () => {
  const known = new RegExp(/KNOWN = \/(.*)\/;/.exec(code('moved.html'))[1]), root = path.join(__dirname, '..');
  const files = ['index.html', 'shared/gamecenter.js', 'shared/home.js', 'shared/startscreen.js', 'shared/invite.js', 'games/lavender-leap/game.js', ...['archery-range', 'echo', 'fencing-riposte', 'genesis', 'orbit-dodge'].map((g) => `games/${g}/index.html`), 'games/dont-look-down/dont_look_down.html'];
  const missing = files.flatMap((f) => [...fs.readFileSync(path.join(root, f), 'utf8').matchAll(/localStorage\.setItem\(\s*(['"])([^'"]+)\1/g)].map((m) => m[2])).filter((k) => !known.test(k));
  assert.deepEqual(missing, []);
});
