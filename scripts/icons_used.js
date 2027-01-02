// Every Tabler icon named in the pages, games and shared code, as a JSON list.
// It reads the text, so an icon name kept in a variable has to appear as `ti-name`,
// `icon: 'name'` or `icon('name')` somewhere to be found.
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');

function files(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((f) => {
    const p = path.join(dir, f.name);
    return f.isDirectory() ? files(p) : /\.(html|js|json)$/.test(f.name) ? [p] : [];
  });
}
function iconsUsed() {
  const list = [...fs.readdirSync(ROOT).filter((f) => f.endsWith('.html')), ...files('shared'), ...files('games')], found = new Set();
  for (const f of list) {
    const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const m of s.matchAll(/\bti-([a-z][a-z0-9-]*)/g)) found.add(m[1]);
    for (const m of s.matchAll(/\bti-\$\{[^}]*\}/g)) for (const q of m[0].matchAll(/'([a-z0-9-]+)'/g)) found.add(q[1]);   // ti-${on ? 'sun' : 'moon'}
    for (const m of s.matchAll(/["']?\bicon["']?\s*[:(]\s*["']([a-z][a-z0-9-]*)["']/g)) found.add(m[1].replace(/^ti-/, ''));   // catalog "icon": "bolt", icon('copy')
    for (const m of s.matchAll(/\bicon\([^()'"]*\?[^()]*\)/g)) for (const q of m[0].matchAll(/'([a-z0-9-]+)'/g)) found.add(q[1]);   // icon(on ? 'a' : 'b')
  }
  return [...found].sort();
}
module.exports = { iconsUsed, files, ROOT };
if (require.main === module) console.log(JSON.stringify(iconsUsed()));
