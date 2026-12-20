/*
 * Difficulty-curve guards for the level-based games. Pulls the pure level
 * functions straight out of the game source (no browser) and checks that the
 * curve keeps climbing well past the early levels, and that every Lavender Leap
 * jump stays physically clearable. Run: node --test tests/
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// Return the full text of `function name(...) { ... }` from src (brace-matched).
function grab(src, name) {
  const i = src.indexOf(`function ${name}(`);
  assert.ok(i >= 0, `function ${name} not found`);
  let depth = 0;
  for (let k = src.indexOf('{', i); k < src.length; k++) {
    if (src[k] === '{') depth++;
    else if (src[k] === '}' && --depth === 0) return src.slice(i, k + 1);
  }
  throw new Error(`unbalanced braces in ${name}`);
}

describe('Lavender Leap difficulty curve', () => {
  const src = read('games/lavender-leap/game.js');
  const { gen, jumpReach } = new Function(
    `${grab(src, 'makeGeneratedLevel')}\n${grab(src, 'makePurplePalette')}\n${grab(src, 'jumpReach')}\n` +
    'return { gen: makeGeneratedLevel, jumpReach };',
  )();
  const levelAt = (n) => gen(n - 1);
  const pads = (L) => L.platforms.filter((p) => p.kind === 'soft');
  const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const gapShares = (L) => L.platforms.slice(0, -1).map((a, i) => {
    const b = L.platforms[i + 1];
    return (b.x - (a.x + a.w)) / jumpReach(a.y - b.y);
  });

  test('every gap on levels 4-100 is within a full-speed jump', () => {
    for (let n = 4; n <= 100; n++) {
      const worst = Math.max(...gapShares(levelAt(n)));
      assert.ok(worst <= 0.93, `level ${n} has a gap at ${Math.round(worst * 100)}% of max reach`);
    }
  });

  test('no pad (or its rider) ever touches a hazard', () => {
    for (let n = 4; n <= 100; n++) {
      const L = levelAt(n);
      for (const h of L.hazards) for (const p of L.platforms) {
        for (let ph = 0; ph < 6.3; ph += 0.05) {
          const x = p.moveX ? p.baseX + Math.sin(ph) * p.moveX : p.x;
          const y = (p.moveY ? p.baseY + Math.sin(ph) * p.moveY : p.y) - 44;  // 44 = player height
          const hit = h.x < x + p.w && h.x + h.w > x && h.y < y + 44 + p.h && h.y + h.h > y;
          assert.ok(!hit, `level ${n}: ${h.kind} at x=${h.x} overlaps a pad's path`);
        }
      }
    }
  });

  test('levels keep getting harder well past level 13', () => {
    const at = [4, 13, 25];
    const gaps = at.map((n) => avg(gapShares(levelAt(n))));
    const widths = at.map((n) => avg(pads(levelAt(n)).map((p) => p.w)));
    const speeds = at.map((n) => Math.max(...pads(levelAt(n)).map((p) => p.speed || 0)));
    for (let i = 1; i < at.length; i++) {
      assert.ok(gaps[i] > gaps[i - 1] + 0.1, `gaps should widen clearly from level ${at[i - 1]} to ${at[i]}`);
      assert.ok(widths[i] < widths[i - 1] - 20, `pads should shrink clearly from level ${at[i - 1]} to ${at[i]}`);
      assert.ok(speeds[i] > speeds[i - 1] + 0.3, `movers should speed up clearly from level ${at[i - 1]} to ${at[i]}`);
    }
    assert.ok(!pads(levelAt(11)).some((p) => p.crumble), 'no crumbling pads before level 12');
    assert.ok(pads(levelAt(12)).some((p) => p.crumble), 'crumbling pads appear at level 12');
  });
});

describe('Orbit Dodge difficulty curve', () => {
  const src = read('games/orbit-dodge/index.html');
  const make = (level) => new Function('mode', 'runTime', 'hasUpgrade', 'level',
    `${grab(src, 'ringSpeed')}\n${grab(src, 'spawnInterval')}\n${grab(src, 'gapHalfWidth')}\n` +
    `${grab(src, 'gapSpin')}\n${grab(src, 'playerSpeed')}\n` +
    'return { speed: ringSpeed(), interval: spawnInterval(), gap: gapHalfWidth(), spin: gapSpin(), orbit: playerSpeed() };',
  )('classic', 0, () => false, level);

  test('rings keep tightening from level 13 to level 30 (no early plateau)', () => {
    for (let L = 14; L <= 30; L++) {
      const a = make(L - 1); const b = make(L);
      assert.ok(b.speed > a.speed, `ring speed should rise at level ${L}`);
      assert.ok(b.interval < a.interval, `rings should come faster at level ${L}`);
      assert.ok(b.gap < a.gap, `gaps should narrow at level ${L}`);
    }
  });

  test('spinning gaps start at level 6 and speed up', () => {
    assert.equal(make(5).spin, 0);
    assert.ok(make(6).spin > 0);
    assert.ok(make(25).spin > make(10).spin * 2);
  });
});
