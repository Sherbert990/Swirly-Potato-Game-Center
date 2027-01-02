/* Friend invites on the hub: the player's own link, the note a friend sees when they open
 * one, and what each of them gets. The server gives the rewards (backend/invites.py). */
(function (global) {
  const KEY = 'gc:invite', KEEP_MS = 30 * 86400000, CODE = /^[a-z0-9]{4,16}$/;
  const $ = (id) => document.getElementById(id);
  // Names come from other players, so everything goes in as text, never as HTML.
  function el(tag, props, ...kids) { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; }
  const icon = (name) => { const i = el('i', { className: 'ti ti-' + name }); i.setAttribute('aria-hidden', 'true'); return i; };
  const para = (...kids) => el('p', { className: 'invText' }, ...kids);

  global.HubInvite = function ({ toast, signUp }) {
    let held = null, came = false, onClose = null, opened = 0;

    // --- arriving from a link: keep the code, tidy the address bar ---
    try {
      const s = JSON.parse(localStorage.getItem(KEY));
      if (s && CODE.test(s.code) && Date.now() - s.at < KEEP_MS) held = s.code;
    } catch (e) {}
    const q = new URLSearchParams(location.search);
    if (q.has('invite')) {
      const code = q.get('invite').trim().toLowerCase();
      q.delete('invite');
      history.replaceState(null, '', location.pathname + (q.size ? '?' + q : '') + location.hash);
      if (CODE.test(code)) {
        held = code; came = true;
        try { localStorage.setItem(KEY, JSON.stringify({ code, at: Date.now() })); } catch (e) {}
      }
    }
    function forget() { held = null; document.body.classList.remove('invitedHere'); came = false; try { localStorage.removeItem(KEY); } catch (e) {} $('invited').classList.add('hidden'); }

    function note(on) {
      const box = $('invited');
      document.body.classList.toggle('invitedHere', !!held);   // someone sent by a friend signs up: no guest button
      box.classList.toggle('hidden', !(on && held));
      if (!on || !held) return;
      const code = held;
      if (!box.textContent) box.textContent = 'A friend invited you! Sign up to get a starter pack.';
      GameCenter._request('/api/invite/' + code).then((r) => {
        if (held !== code) return;
        if (r.ok) box.textContent = r.data.from + ' invited you! Sign up to get a starter pack.';
        else if (r.status === 404) forget();
      });
    }

    // --- the pop-up ---
    function show(title, kids, closed) {
      onClose = closed || null;
      $('inviteTitle').textContent = title;
      $('inviteBody').replaceChildren(...kids);
      $('inviteModal').classList.remove('hidden');
      return ++opened;
    }
    function close() {
      if ($('inviteModal').classList.contains('hidden')) return;
      $('inviteModal').classList.add('hidden');
      opened++;
      const f = onClose; onClose = null;
      if (f) f();
    }
    $('inviteClose').onclick = close;
    $('inviteModal').onclick = (e) => { if (e.target.id === 'inviteModal') close(); };
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    const button = (text, onclick, cls) => el('button', { type: 'button', className: cls || 'btn', textContent: text, onclick });

    async function copy(field) {
      try { await navigator.clipboard.writeText(field.value); toast('Link copied!'); }
      catch (e) { field.focus(); field.select(); toast('Press and hold the link to copy it'); }
    }
    async function open() {
      if (GameCenter.guest.active()) {
        show('Invite friends', [para('Create an account to get your own invite link. You earn coins for every friend who signs up with it.'),
          button('Create account', () => { close(); signUp(); })]);
        return;
      }
      const mine = show('Invite friends', [para('Loading…')]);
      const r = await GameCenter._request('/api/invite');
      if (mine !== opened) return;                 // closed, or something else opened, while we waited
      if (!r.ok) { $('inviteBody').replaceChildren(para(r.error || 'Could not load your link. Try again.')); return; }
      const d = r.data, url = GameCenter.site() + '/?invite=' + d.code;
      const field = el('input', { id: 'inviteLink', readOnly: true, value: url, onclick: () => field.select() });
      field.setAttribute('aria-label', 'Your invite link');
      const kids = [para('Send this link to a friend. They get a starter pack when they sign up, and you get ', el('b', { textContent: d.reward + ' coins' }), d.confirm ? ' once they confirm their email.' : '.'), field];
      if (navigator.share) {
        kids.push(button('Send to a friend', async () => {
          try { await navigator.share({ title: 'The Stickmen Hub', text: 'Come play stickman games with me! Sign up with my link and you get a starter pack.', url }); }
          catch (e) { if (e.name !== 'AbortError') copy(field); }
        }), button('Copy link', () => copy(field), 'linkbtn'));
      } else kids.push(button('Copy link', () => copy(field)));
      const tally = d.friends ? `${d.friends} ${d.friends === 1 ? 'friend has' : 'friends have'} joined. You've earned ${d.earned} coins.` + (d.waiting ? ` ${d.waiting} still to confirm.` : '') : 'No friends have joined yet.';
      const foot = para(tally + (d.confirm ? ` If a friend is under 13, you get the coins after they finish ${d.games} games.` : ''));
      foot.style.cssText = 'margin:14px 0 0;font-size:13px;text-align:center';
      $('inviteBody').replaceChildren(...kids, foot);
    }

    // --- rewards ---
    function welcome(pack, closed) {
      const row = (ic, text, sub, go) => el('li', {}, icon(ic), el('span', { className: 'grow' }, text, el('small', { textContent: sub || '' })), go);
      const act = (text, onclick) => button(text, onclick, 'go');
      const wear = (a) => { const b = act('Wear it', async () => {
        b.disabled = true;
        const r = await GameCenter.setProfile({ avatar: a.key });
        if (!r.ok) { b.disabled = false; toast(r.error || 'Could not wear that. Try again.'); return; }
        b.textContent = 'Wearing';
        global.dispatchEvent(new CustomEvent('gc:wallet', { detail: r.data }));   // the hub updates the picture in the bar
      }); return b; };
      const list = el('ul', { className: 'pack' });
      if (pack.coins) list.append(row('coin', pack.coins + ' coins', 'Spend them in the Store', act('Open Store', () => { onClose = null; close(); GameCenter.openStore(); })));
      pack.avatars.forEach((a) => list.append(row('user-circle', a.name + ' avatar', a.game, wear(a))));
      pack.items.forEach((i) => list.append(row('gift', i.quantity + ' × ' + i.name, i.game + (i.mode ? ' · ' + i.mode : ''), el('a', { className: 'go', href: i.play, textContent: 'Play' }))));
      show('Your starter pack', [para('A gift for joining from ', el('b', { textContent: pack.from }), '. Everything is saved to your account, so you can use it any time.'), list, button(closed && closed.label || 'Go to the home screen', close, 'linkbtn')], closed);
    }
    async function news() {
      const r = await GameCenter._request('/api/invite/news', 'POST', {});
      if (!r.ok || !r.data.friends || !r.data.friends.length) return;
      const f = r.data.friends, who = f.length === 1 ? f[0] : f.length === 2 ? f.join(' and ') : `${f[0]} and ${f.length - 1} more friends`;
      show(`+${r.data.coins} coins!`, [
        para(el('b', { textContent: who }), ' joined with your link. The coins are in your account.'),
        button('Nice!', close), button('Invite another friend', open, 'linkbtn')]);
    }
    // Opened a link while signed in: nothing to claim, so say why.
    function alreadyIn() { const say = came; forget(); if (say) toast('Invite links are for new players. Share your own!'); }

    return { pending: () => held, arrived: () => came, forget, note, open, welcome, news, alreadyIn };
  };
})(window);
