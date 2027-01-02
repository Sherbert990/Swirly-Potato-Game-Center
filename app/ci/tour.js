// Test builds only (GC_TOUR): walks through the app on its own, so the simulator can take
// pictures. Signs up, sends a score, then opens each page for a few seconds.
(async () => {
  const wait = (s) => new Promise((r) => setTimeout(r, s * 1000)), step = +(sessionStorage.getItem('tour') || 0);
  const go = (n, url) => { sessionStorage.setItem('tour', n); location.href = url; };
  const GAMES = ['echo/index.html', 'lavender-leap/index.html', 'dont-look-down/dont_look_down.html', 'archery-range/index.html', 'fencing-riposte/index.html', 'genesis/index.html', 'orbit-dodge/index.html'];
  await wait(step ? 7 : 12);
  const play = document.querySelector('.gcs-play');
  if (play) { play.click(); await wait(8); }     // and a look at the game itself
  if (step === 0) {
    const r = await GameCenter.register({ username: 'Tour', password: 'tour-pass' });
    const s = await GameCenter.submitScore('echo', 7, 3);
    console.log('tour', r.status, r.error, s.status, s.error);
    return go(1, '/');
  }
  if (step === 1) { await GameCenter.openLeaderboards('echo'); await wait(8); return go(2, '/games/' + GAMES[0]); }
  if (step - 1 < GAMES.length) return go(step + 1, '/games/' + GAMES[step - 1]);
  if (step - 1 === GAMES.length) return go(step + 1, '/privacy.html');
})();
