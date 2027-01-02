// The pages packed into the iPhone and iPad app (app/build.js).
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { build } = require('../app/build.js');

test('the app has every page and file it uses, with the server set and no Google tag', () => {
  const out = build(), all = [];
  (function walk(d) { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); f.isDirectory() ? walk(p) : all.push(p); } })(out);
  const pages = all.filter((f) => f.endsWith('.html'));
  const catalog = JSON.parse(fs.readFileSync(path.join(out, 'shared/catalog.json'), 'utf8'));
  for (const g of catalog.games) assert.ok(fs.existsSync(path.join(out, g.play.split(/[?#]/)[0])), g.play);
  for (const f of pages) {
    const s = fs.readFileSync(f, 'utf8');
    assert.match(s, /<head><script>window\.GC_APP=\{"server":"https:\/\//, f);
    assert.doesNotMatch(s, /googletagmanager|gtag|tour\.js|href="\/(privacy|support)"/, f);
    for (const [, u] of s.matchAll(/(?:src|href)="(\/[^"#?]+\.\w+)/g)) if (u !== '/sw.js') assert.ok(fs.existsSync(path.join(out, u)), `${f} needs ${u}`);
  }
});
