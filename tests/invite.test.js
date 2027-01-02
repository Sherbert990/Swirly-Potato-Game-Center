/* Friend invites on the hub (shared/invite.js). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const tick = () => new Promise((r) => setTimeout(r, 5));

function boot({ url = 'http://localhost/', answers = {}, guest = false, seed } = {}) {
  const dom = new JSDOM('<div id="invited" class="hidden"></div><div id="inviteModal" class="hidden"><b id="inviteTitle"></b><button id="inviteClose"></button><div id="inviteBody"></div></div>',
    { url, runScripts: 'dangerously' });
  const { window } = dom, toasts = [], state = { joins: 0 };
  if (seed) window.localStorage.setItem('gc:invite', JSON.stringify(seed));
  window.GameCenter = { site: () => window.location.origin, guest: { active: () => guest }, _request: async (p) => answers[p] || { ok: false, status: 404, data: {} } };
  window.eval(read('shared/invite.js'));
  const invite = window.HubInvite({ toast: (m) => toasts.push(m), signUp: () => state.joins++ });
  return { window, invite, toasts, state, $: (id) => window.document.getElementById(id) };
}
const ok = (data) => ({ ok: true, status: 200, data });

test('a link is remembered, taken out of the address, and names the friend as plain text', async () => {
  const { window, invite, $ } = boot({ url: 'http://localhost/?invite=ABCD2345&x=1#signup', answers: { '/api/invite/abcd2345': ok({ from: '<img src=x>' }) } });
  assert.equal(invite.pending(), 'abcd2345'); assert.ok(invite.arrived());
  assert.equal(window.location.href, 'http://localhost/?x=1#signup');
  assert.equal(JSON.parse(window.localStorage.getItem('gc:invite')).code, 'abcd2345');
  invite.note(true); await tick();
  assert.match($('invited').textContent, /<img src=x> invited you/); assert.equal($('invited').querySelector('img'), null);
  assert.ok(window.document.body.classList.contains('invitedHere'));   // hides the guest button
  invite.note(false); assert.ok($('invited').classList.contains('hidden'));
  invite.forget(); assert.ok(!window.document.body.classList.contains('invitedHere'));
});
test('a code waits 30 days, and junk is ignored', () => {
  assert.equal(boot({ seed: { code: 'abcd2345', at: Date.now() - 86400000 } }).invite.pending(), 'abcd2345');
  assert.equal(boot({ seed: { code: 'abcd2345', at: Date.now() - 31 * 86400000 } }).invite.pending(), null);
  assert.equal(boot({ url: 'http://localhost/?invite=../../x' }).invite.pending(), null);
});
test('a link that no longer works is dropped quietly', async () => {
  const { invite, $ } = boot({ url: 'http://localhost/?invite=gone2345' });
  invite.note(true); await tick();
  assert.equal(invite.pending(), null); assert.ok($('invited').classList.contains('hidden'));
});
test('someone who already has an account is told the link is for new players', () => {
  const a = boot({ url: 'http://localhost/?invite=abcd2345' }); a.invite.alreadyIn();
  assert.equal(a.invite.pending(), null); assert.match(a.toasts[0], /new players/);
  const b = boot(); b.invite.alreadyIn(); assert.equal(b.toasts.length, 0);
});
test('the pop-up has the link; a guest is asked to make an account', async () => {
  const a = boot({ answers: { '/api/invite': ok({ code: 'abcd2345', reward: 500, games: 3, confirm: true, friends: 2, waiting: 1, earned: 500 }) } });
  await a.invite.open();
  assert.equal(a.$('inviteLink').value, 'http://localhost/?invite=abcd2345'); assert.match(a.$('inviteBody').textContent, /500 coins once they confirm their email.*2 friends have joined.*1 still to confirm.*under 13/s);
  const g = boot({ guest: true }); await g.invite.open(); g.$('inviteBody').querySelector('button').click();
  assert.equal(g.state.joins, 1); assert.ok(g.$('inviteModal').classList.contains('hidden'));
});
test('news and the starter pack are shown, then the game they came for opens', async () => {
  const { invite, $ } = boot({ answers: { '/api/invite/news': ok({ friends: ['Finn'], coins: 500 }) } });
  await invite.news();
  assert.match($('inviteTitle').textContent, /\+500 coins/); assert.match($('inviteBody').textContent, /Finn joined/);
  let left = 0;
  invite.welcome({ from: 'Ivy', coins: 100, avatars: [{ name: 'Nova', game: "Don't Look Down" }], items: [{ name: 'Revive', game: "Don't Look Down", quantity: 3, mode: 'Classic', play: '/games/x.html#mode=Classic' }] }, () => left++);
  assert.equal($('inviteBody').querySelector('a.go').getAttribute('href'), '/games/x.html#mode=Classic');
  assert.match($('inviteBody').textContent, /Ivy.*100 coins.*Nova avatar.*3 × Revive/s);
  $('inviteClose').click(); assert.equal(left, 1);
});
test('the hub sends the code with sign-up, and invite.js works offline', () => {
  assert.match(read('index.html'), /GameCenter\.register\(\{[^}]*invite: invite\.pending\(\)/);
  assert.ok(read('sw.js').includes("'/shared/invite.js'"));
});
