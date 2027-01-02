// Copies the website's pages into www/, ready for the app:
//  - window.GC_APP tells the SDK which server to call (shared/gamecenter.js)
//  - the Google tag stays on the website
//  - /privacy and /support become files, since there is no server to answer those addresses
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), OUT = path.join(__dirname, 'www');
const SERVER = process.env.GC_SERVER || 'https://swirly-potato.charlottexue.com';
const { version } = require('./package.json');

function page(html, file) {
  html = html.replace(/[ \t]*<!-- Google tag \(gtag\.js\) -->\s*<script async[^>]*googletagmanager[^>]*><\/script>\s*<script>[\s\S]*?<\/script>\s*/, '');
  html = html.replace(/href="\/(privacy|support)"/g, 'href="/$1.html"');
  const extra = `<script>window.GC_APP=${JSON.stringify({ server: SERVER, version })}</script>` + (process.env.GC_TOUR ? '<script src="/tour.js" defer></script>' : '');
  if (!/<head>/.test(html)) throw new Error(`${file} has no <head>`);
  html = html.replace('<head>', '<head>' + extra);
  if (/googletagmanager|gtag\(/.test(html)) throw new Error(`${file} still has the Google tag`);
  return html;
}
function copy(rel) {
  const from = path.join(ROOT, rel), to = path.join(OUT, rel);
  if (fs.statSync(from).isDirectory()) { for (const f of fs.readdirSync(from)) if (!f.startsWith('_') && !f.startsWith('.')) copy(path.join(rel, f)); return; }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (rel.endsWith('.html')) fs.writeFileSync(to, page(fs.readFileSync(from, 'utf8'), rel));
  else fs.copyFileSync(from, to);
}

function build() {
  fs.rmSync(OUT, { recursive: true, force: true });
  ['index.html', 'privacy.html', 'support.html', 'version.json', 'manifest.webmanifest', 'shared', 'games', 'assets'].forEach(copy);
  // Only the pictures and clips something uses, from design/.
  const used = new Set();
  (function scan(dir) {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) scan(p);
      else if (/\.(html|js|json|css)$/.test(f.name)) for (const m of fs.readFileSync(p, 'utf8').matchAll(/\/(design\/[\w./-]+\.\w+)/g)) used.add(m[1]);
    }
  })(OUT);
  for (const f of used) if (fs.existsSync(path.join(ROOT, f))) copy(f);
  if (process.env.GC_TOUR) fs.copyFileSync(path.join(__dirname, 'ci/tour.js'), path.join(OUT, 'tour.js'));
  return OUT;
}
module.exports = { build };
if (require.main === module) { build(); console.log(`www/ is ready: version ${version}, server ${SERVER}`); }
