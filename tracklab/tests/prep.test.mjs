// Mouth-patch preprocessing (the OpenCV parity check lives in tools/vsr/parity_prep.*).
import { test } from "node:test";
import assert from "node:assert/strict";
import { similarity, applyM, smoothAt, interpolateMissing, cutPatch, toInput, createSampler, quality, warnings, REF, CROP, INPUT, MEAN, STD, gray8 } from "../js/lib/vsr/prep.js";

const close = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);

test("similarity recovers an exact rotation, scale and shift", () => {
  const s = 1.7, th = 0.3, tx = 12.5, ty = -40;
  const src = [[10, 20], [80, 25], [45, 70], [40, 110]];
  const dst = src.map(([x, y]) => [s * Math.cos(th) * x - s * Math.sin(th) * y + tx, s * Math.sin(th) * x + s * Math.cos(th) * y + ty]);
  const M = similarity(src, dst);
  src.forEach((p, i) => { const q = applyM(M, p); close(q[0], dst[i][0], 1e-9, "x"); close(q[1], dst[i][1], 1e-9, "y"); });
});

test("smoothing averages +/-6 frames, shrinks at the ends, and keeps the frame's own centroid", () => {
  const frames = Array.from({ length:20 }, (_, i) => [[i, 0], [i + 10, i % 2 ? 5 : -5]]);   // second point jitters
  const s = smoothAt(frames, 10);
  const cx = (s[0][0] + s[1][0]) / 2, cy = (s[0][1] + s[1][1]) / 2;
  close(cx, (10 + 20) / 2, 1e-12, "centroid x"); close(cy, (0 + -5) / 2, 1e-12, "centroid y");
  close(s[1][1] - s[0][1], (-5 * 7 + 5 * 6) / 13, 1e-12, "jitter averaged over 13 frames");
  assert.deepEqual(smoothAt(frames, 0), frames[0], "first frame: window of one");
  assert.deepEqual(smoothAt(frames, 19), frames[19], "last frame: window of one");
});

test("missing faces are interpolated linearly, ends copy the nearest face", () => {
  const A = [[0, 0]], B = [[30, 60]];
  const out = interpolateMissing([null, A, null, null, B, null]);
  assert.deepEqual(out[0], A); assert.deepEqual(out[2], [[10, 20]]); assert.deepEqual(out[3], [[20, 40]]); assert.deepEqual(out[5], B);
  assert.equal(interpolateMissing([null, null]), null);
});

test("the patch samples the frame where the transform says (bilinear, black outside)", () => {
  const W = 400, H = 300, rgba = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++){ const v = (x + 2 * y) % 256, k = (y * W + x) * 4; rgba[k] = rgba[k + 1] = rgba[k + 2] = v; rgba[k + 3] = 255; }
  const dx = 37, dy = 21;                                   // face = mean face shifted, so M is a pure shift
  const pts = REF.map(([x, y]) => [x + dx, y + dy]);
  const { patch, outside } = cutPatch(rgba, W, H, pts);
  const x0 = Math.round(REF[3][0] - CROP / 2), y0 = Math.round(REF[3][1] - CROP / 2);
  for (const [u, v] of [[0, 0], [10, 50], [95, 95]]){
    const sx = x0 + u + dx, sy = y0 + v + dy;
    assert.equal(patch[v * CROP + u], (sx + 2 * sy) % 256, `pixel ${u},${v}`);
  }
  assert.equal(outside, 0);
  const far = cutPatch(rgba, W, H, REF.map(([x, y]) => [x - 150, y - 150]));
  assert.ok(far.outside > 0.3, "a face near the corner samples outside the frame");
});

test("gray conversion matches OpenCV's fixed-point formula", () => {
  assert.equal(gray8(255, 255, 255), 255); assert.equal(gray8(0, 0, 0), 0);
  assert.equal(gray8(255, 0, 0), 76); assert.equal(gray8(0, 255, 0), 150); assert.equal(gray8(0, 0, 255), 29);
});

test("model input: center 88x88, scaled and normalized like training", () => {
  const p = new Uint8Array(CROP * CROP).fill(200); p[4 * CROP + 4] = 0;   // top-left of the center crop
  const x = toInput(p);
  assert.equal(x.length, INPUT * INPUT);
  close(x[0], (0 / 255 - MEAN) / STD, 1e-6, "first value"); close(x[1], (200 / 255 - MEAN) / STD, 1e-6, "second value");
});

test("the sampler keeps 25 frames a second from 30 or 60 fps cameras", () => {
  for (const fps of [25, 30, 60]){
    const s = createSampler(); let kept = 0;
    for (let i = 0; i < fps * 10; i++) if (s.accept(i / fps)) kept++;
    assert.ok(Math.abs(kept - 250) <= 1, `${fps} fps kept ${kept}`);
  }
});

test("picture warnings fire for dark, small and turned faces", () => {
  const pts = [[100, 100], [160, 100], [130, 135], [130, 160]];
  const ok = new Uint8Array(CROP * CROP).map((_, i) => 60 + (i % 97));
  assert.deepEqual(warnings(quality(ok, pts, 0)), []);
  assert.ok(warnings(quality(new Uint8Array(CROP * CROP).fill(20), pts, 0)).some(w => w.id === "dark"));
  assert.ok(warnings(quality(ok, pts.map(([x, y]) => [x / 3, y / 3]), 0)).some(w => w.id === "small"));
  assert.ok(warnings(quality(ok, [[100, 100], [160, 100], [150, 135], [130, 160]], 0)).some(w => w.id === "turn"));
});
