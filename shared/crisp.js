/*
 * crisp.js — shared drawing helpers so every game is sharp on iPad / retina screens
 * and keeps a steady frame rate.
 *
 *   Crisp.fit(canvas, cssW, cssH)  size a canvas to its on-screen CSS size times the
 *                                  device pixel ratio (capped at 2) and scale the
 *                                  context, so game code keeps drawing in CSS pixels.
 *   Crisp.fitFixed(canvas)         same, for a canvas whose size comes from its
 *                                  width/height attributes (previews, thumbnails);
 *                                  Crisp.size(canvas) then gives that logical size.
 *   Crisp.glowStroke(ctx, color, blur)
 *   Crisp.glowFill(ctx, color, blur)
 *                                  cheap stand-ins for ctx.shadowBlur. shadowBlur runs a
 *                                  gaussian blur on every draw call, which is very slow
 *                                  on Safari/iPad; these just stroke the current path a
 *                                  few times, wider and fainter. Build the path, call
 *                                  one of these, then fill()/stroke() it as usual.
 *   Crisp.fixedStep(hz)            fixed-step game clock: same game speed on 60 Hz,
 *                                  120 Hz (ProMotion iPad) and slow screens. Call it
 *                                  with the rAF timestamp; run that many updates.
 *
 * Plain script, no modules: include with <script src="/shared/crisp.js"></script>.
 */
(function (root) {
  'use strict';

  const MAX_DPR = 2;   // 3x phones gain little visibly but cost 2.25x the pixels of 2x

  function ratio(max) {
    const r = root.devicePixelRatio || 1;
    return Math.max(1, Math.min(r, max || MAX_DPR));
  }

  // Resize canvas's backing store to cssW x cssH CSS pixels at device density, pin its
  // displayed size, and set the transform so 1 unit = 1 CSS pixel. Resizing clears the
  // canvas and resets context state (fonts, styles), same as assigning canvas.width.
  // Returns the pixel ratio used.
  function fit(canvas, cssW, cssH, opts) {
    const r = ratio(opts && opts.maxDpr);
    canvas.width = Math.max(1, Math.round(cssW * r));
    canvas.height = Math.max(1, Math.round(cssH * r));
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    canvas.getContext('2d').setTransform(r, 0, 0, r, 0, 0);
    return r;
  }

  // For canvases sized by their width/height attributes. The logical size is
  // remembered on first call, so calling it again just re-fits. By default the
  // displayed size is pinned inline to the attribute size (otherwise the canvas would
  // grow on screen with its backing store). Pass {pin:false} when page CSS already
  // sizes the canvas (width:100% etc.); the backing store then also follows the size
  // CSS stretches it to, when it is laid out (re-call on resize to keep that exact).
  function fitFixed(canvas, opts) {
    if (!canvas.dataset.crispW) {
      canvas.dataset.crispW = canvas.width;
      canvas.dataset.crispH = canvas.height;
    }
    const w = +canvas.dataset.crispW, h = +canvas.dataset.crispH;
    const pin = !opts || opts.pin !== false;
    let r = ratio(opts && opts.maxDpr);
    if (!pin && canvas.isConnected) {
      const shown = canvas.getBoundingClientRect().width;   // 0 while hidden
      if (shown > w) r = Math.min(r * shown / w, 3);
    }
    canvas.width = Math.round(w * r);
    canvas.height = Math.round(h * r);
    if (pin) {
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
    }
    canvas.getContext('2d').setTransform(r, 0, 0, r, 0, 0);
    return r;
  }

  // Logical size of a canvas fitted by fitFixed (its original attribute size); for
  // any other canvas, its plain width/height.
  function size(canvas) {
    const d = canvas.dataset || {};
    return d.crispW ? { w: +d.crispW, h: +d.crispH } : { w: canvas.width, h: canvas.height };
  }

  // Eight widening, faint strokes of the current path stack into a soft outer glow
  // that is strongest at the edge and thins out (layers spaced wider further out)
  // to ~0.65 * blur, about where a shadowBlur of the same value visibly fades. `base` is the width of
  // the line the caller is about to draw (0 for fills).
  const GLOW_LAYERS = 8, GLOW_REACH = 0.65, GLOW_ALPHA = 0.085;
  function glowLayers(ctx, color, blur, base) {
    if (!(blur > 0)) return;
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = color;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.globalAlpha *= GLOW_ALPHA;
    for (let i = GLOW_LAYERS; i >= 1; i--) {
      ctx.lineWidth = base + 2 * blur * GLOW_REACH * Math.pow(i / GLOW_LAYERS, 1.5);
      ctx.stroke();
    }
    ctx.restore();
  }
  function glowStroke(ctx, color, blur) { glowLayers(ctx, color, blur, ctx.lineWidth); }
  function glowFill(ctx, color, blur) { glowLayers(ctx, color, blur, 0); }

  // const clock = Crisp.fixedStep(60);
  // function loop(now) { const n = clock(now); for (let i = 0; i < n; i++) update(clock.dt);
  //                      if (n) draw(); requestAnimationFrame(loop); }
  // Returns how many fixed steps of clock.dt seconds have elapsed since the last call.
  // On a 120 Hz screen about every other frame returns 0 (skip the draw: nothing
  // moved). Long gaps (tab hidden, a hitch) are capped so the game never fast-forwards;
  // call clock.reset() when a run (re)starts.
  function fixedStep(hz, maxSteps) {
    const stepMs = 1000 / hz, cap = maxSteps || 4;
    let acc = 0, last = 0;
    function clock(now) {
      if (!last) { last = now; return 1; }
      acc += Math.min(Math.max(0, now - last), 250);
      last = now;
      let n = Math.floor(acc / stepMs);
      acc -= n * stepMs;
      if (n > cap) { n = cap; acc = 0; }
      return n;
    }
    clock.dt = 1 / hz;
    clock.reset = () => { acc = 0; last = 0; };
    return clock;
  }

  const Crisp = { ratio, fit, fitFixed, size, glowStroke, glowFill, fixedStep, MAX_DPR };
  root.Crisp = Crisp;
  if (typeof module !== 'undefined' && module.exports) module.exports = Crisp;
})(typeof window !== 'undefined' ? window : globalThis);
