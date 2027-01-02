// Icons and fonts ship with the game, so nothing goes missing offline or in the app.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const { iconsUsed, files, ROOT } = require('../scripts/icons_used.js');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('every icon used is in the built-in set (if not, run scripts/build_icons.py)', () => {
  const css = read('assets/fonts/tabler-icons.css'), used = iconsUsed();
  assert.ok(used.length > 50 && used.includes('bolt') && used.includes('lock') && used.includes('player-pause-filled'));
  assert.deepEqual(used.filter((n) => !css.includes(`.ti-${n}:before{`)), []);
});

test('no page loads fonts or icons from another site', () => {
  const pages = [...fs.readdirSync(ROOT).filter((f) => f.endsWith('.html')), ...files('shared'), ...files('games')];
  assert.deepEqual(pages.filter((f) => /jsdelivr|googleapis|gstatic/.test(read(f))), []);
});

test('every built-in font exists and is kept for offline', () => {
  const sw = read('sw.js');
  for (const css of ['fonts.css', 'tabler-icons.css']) {
    for (const [, url] of read('assets/fonts/' + css).matchAll(/url\(["']([^"']+)["']\)/g)) {
      assert.ok(fs.existsSync(path.join(ROOT, url)), url);
      assert.ok(sw.includes(`'${url}'`), url + ' is not in SHELL');
    }
  }
});
