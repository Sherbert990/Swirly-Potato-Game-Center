/* The Stickmen Hub service worker — installable + offline app shell.
 * Bump CACHE on any shell change so old caches purge. */
const CACHE = 'stickmen-v66';
const SHELL = [
  '/', '/manifest.webmanifest', '/privacy', '/support', '/moved', '/shared/pages.css',
  '/shared/gamecenter.js', '/shared/crisp.js', '/shared/startscreen.js', '/shared/home.js', '/shared/invite.js', '/shared/catalog.json',
  '/games/lavender-leap/index.html', '/games/lavender-leap/game.js?v=47', '/games/lavender-leap/styles.css',
  '/games/dont-look-down/dont_look_down.html',
  '/games/echo/index.html',
  '/games/archery-range/index.html',
  '/games/fencing-riposte/index.html',
  '/games/genesis/index.html',
  '/games/orbit-dodge/index.html',
  '/design/hub/background.png', '/design/hub/lavender-scene.jpg',
  '/design/hub/dontlookdown-scene.jpg', '/design/hub/echo-cover.png', '/design/hub/echo-scene.jpg',
  '/design/hub/archery-cover.svg', '/design/hub/archery-scene.svg', '/design/hub/riposte-cover.svg', '/design/hub/riposte-scene.svg', '/design/hub/genesis-cover.svg', '/design/hub/genesis-scene.svg',
  '/design/hub/orbit-dodge-scene.jpg',
  '/assets/icons/icon-192.png', '/assets/icons/icon-512.png', '/assets/icons/tab-64.png',
  '/assets/fonts/fonts.css', '/assets/fonts/fredoka-latin.woff2', '/assets/fonts/nunito-latin.woff2',
  '/assets/fonts/tabler-icons.css', '/assets/fonts/tabler-icons.woff2',
  '/assets/fonts/oswald-latin.woff2', '/assets/fonts/space-grotesk-latin.woff2', '/assets/fonts/inter-latin.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await Promise.allSettled(SHELL.map((u) => c.add(u)));  // resilient: one 404 won't abort
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/')) return;       // never cache auth/scores — always live
  if (url.pathname === '/version.json') return;      // version badge — always live, never cached

  if (url.pathname.endsWith('.mp4')) return;           // demo clips: the browser streams them in ranges, which can't be cached

  // Code/markup: NETWORK-FIRST so updates always show when online; cache is only
  // an offline fallback. (Prevents the stale-code problem during active dev.)
  const p = url.pathname;
  const codeLike = req.mode === 'navigate' || p.endsWith('.js') || p.endsWith('.css') || p.endsWith('.webmanifest');
  if (codeLike) {
    e.respondWith(
      fetch(req).then((r) => { const cp = r.clone(); caches.open(CACHE).then((c) => c.put(req, cp)); return r; })
                .catch(() => caches.match(req).then((m) => m || caches.match('/')))
    );
    return;
  }
  // images & other assets: cache-first (they rarely change), network fallback
  e.respondWith(
    caches.match(req).then((m) => m || fetch(req).then((r) => {
      if (r.ok) { const cp = r.clone(); caches.open(CACHE).then((c) => c.put(req, cp)); }
      return r;
    }))
  );
});
