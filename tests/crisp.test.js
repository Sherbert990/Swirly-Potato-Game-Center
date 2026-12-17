/*
 * Unit tests for shared/crisp.js: retina canvas sizing and the fixed-step game clock.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const Crisp = require(path.join(__dirname, '..', 'shared', 'crisp.js'));

function fakeCanvas(w, h) {
  const calls = [];
  const ctx = { setTransform: (...a) => calls.push(a) };
  return { width: w, height: h, style: {}, dataset: {}, isConnected: false, calls, getContext: () => ctx };
}

test.describe('Crisp.fit / fitFixed', () => {
  test.afterEach(() => { delete globalThis.devicePixelRatio; });

  test('fit backs the canvas with device pixels and scales drawing', () => {
    globalThis.devicePixelRatio = 2;
    const cv = fakeCanvas(0, 0);
    assert.equal(Crisp.fit(cv, 1180, 820), 2);
    assert.deepEqual([cv.width, cv.height], [2360, 1640]);
    assert.deepEqual([cv.style.width, cv.style.height], ['1180px', '820px']);
    assert.deepEqual(cv.calls.at(-1), [2, 0, 0, 2, 0, 0]);
  });

  test('pixel ratio is capped at 2 and never below 1', () => {
    globalThis.devicePixelRatio = 3;
    assert.equal(Crisp.ratio(), 2);
    globalThis.devicePixelRatio = 0.5;
    assert.equal(Crisp.ratio(), 1);
  });

  test('fitFixed keeps the attribute size as the logical size, and is repeatable', () => {
    globalThis.devicePixelRatio = 2;
    const cv = fakeCanvas(800, 520);
    Crisp.fitFixed(cv, { pin: false });
    Crisp.fitFixed(cv, { pin: false });
    assert.deepEqual([cv.width, cv.height], [1600, 1040]);
    assert.deepEqual(Crisp.size(cv), { w: 800, h: 520 });
    assert.equal(cv.style.width, undefined);   // page CSS keeps sizing it
  });

  test('fitFixed pins the on-screen size by default', () => {
    globalThis.devicePixelRatio = 2;
    const cv = fakeCanvas(46, 66);
    Crisp.fitFixed(cv);
    assert.deepEqual([cv.style.width, cv.style.height], ['46px', '66px']);
  });
});

test.describe('Crisp.fixedStep', () => {
  // Simulate `seconds` of rAF callbacks at `hz` and count fixed updates.
  function run(hz, seconds) {
    const clock = Crisp.fixedStep(60);
    let steps = 0;
    for (let t = 0; t <= seconds * 1000; t += 1000 / hz) steps += clock(t + 1000);
    return steps;
  }

  test('the game advances at the same speed on 60 Hz and 120 Hz screens', () => {
    assert.ok(Math.abs(run(60, 2) - 120) <= 1, String(run(60, 2)));
    assert.ok(Math.abs(run(120, 2) - 120) <= 1, String(run(120, 2)));
  });

  test('a 30 fps device still runs the game at full speed', () => {
    assert.ok(Math.abs(run(30, 2) - 120) <= 2, String(run(30, 2)));
  });

  test('a long pause does not fast-forward the game', () => {
    const clock = Crisp.fixedStep(60);
    clock(1000);
    assert.equal(clock(6000), 4);   // capped, not 300 steps
    clock.reset();
    assert.equal(clock(9000), 1);
  });
});
