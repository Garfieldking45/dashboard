import test from "node:test";
import assert from "node:assert/strict";
import { GW, GH, standout, integrate, bestFrame, advise, matchView, toGray, lightTips, sharpness } from "../js/lib/compose.js";

const W = 960, H = 720, blank = integrate(new Float32Array(GW * GH));
const person = (x, y, w, h, more = {}) => ({ x, y, w, h, fx:x + w / 2, fy:y + h * 0.12, face:true, count:1, look:0, ...more });
const plan = (subject, map = blank, aspect = 4 / 3, prev) => { const scene = { W, H, subject, map }; return { ...bestFrame(scene, aspect, prev), scene }; };

test("a frame always has the asked shape and stays inside the picture", () => {
  for (const a of [4 / 3, 3 / 4, 1, 16 / 9, 9 / 16]){
    const { best:b } = plan(person(600, 200, 120, 400), blank, a);
    assert.ok(Math.abs(b.w / b.h - a) < 1e-6); assert.ok(b.x >= -1e-6 && b.y >= -1e-6 && b.x + b.w <= W + 1e-6 && b.y + b.h <= H + 1e-6);
  }
});
test("the subject is never cut when it can fit", () => {
  const s = person(500, 150, 160, 450), { best:b } = plan(s);
  assert.ok(b.x < s.x && b.x + b.w > s.x + s.w && b.y < s.y);
});
test("someone looking right is placed left of center", () => {
  const { best:b } = plan(person(430, 200, 120, 360, { look:0.9 })), u = (490 - b.x) / b.w;
  assert.ok(u < 0.45, `u=${u}`);
});
test("a group is centered", () => {
  const { best:b } = plan(person(280, 220, 400, 380, { count:3 })), u = (480 - b.x) / b.w;
  assert.ok(Math.abs(u - 0.5) < 0.08, `u=${u}`);
});
test("advice follows what's cut off, and flips for a mirrored view", () => {
  const p = plan(person(0, 200, 150, 400));
  assert.equal(advise(p).text, "Turn left"); assert.equal(advise(p, true).text, "Turn right");
  assert.equal(advise(plan(person(0, 0, 960, 720))).key, "back");
});
test("a small far subject asks you to come closer, a well placed one to hold", () => {
  assert.equal(advise(plan(person(450, 300, 50, 110))).key !== "hold", true);
  assert.equal(advise(plan(person(235, 190, 170, 528, { fy:255 }))).key, "hold");
});
test("following the advice converges", () => {
  // Simulated camera: pan and step in on a person 1.7 m tall, 7 m away and off to one side.
  let pan = 0.35, dist = 7, key = "", F = 720, n = 0;
  for (; n < 80 && key !== "hold"; n++){
    const h = F * 1.7 / dist, w = h * 0.32, cx = 480 + F * Math.tan(pan), top = 330 - h * 0.35 + tilt();
    const x0 = Math.max(0, cx - w / 2), x1 = Math.min(W, cx + w / 2);
    const p = plan(person(x0, Math.max(0, top), x1 - x0, Math.min(H, top + h) - Math.max(0, top), { fx:cx, fy:top + h * 0.08 }));
    key = advise(p).key;
    if (key === "left") pan += 0.025; if (key === "right") pan -= 0.025;
    if (key === "up") tiltPx += 18; if (key === "down") tiltPx -= 18;
    if (key === "closer") dist -= 0.25; if (key === "back") dist += 0.2;
  }
  assert.equal(key, "hold", `stuck on ${key} after ${n}: pan ${pan.toFixed(2)} dist ${dist.toFixed(1)}`);
});
let tiltPx = 0; const tilt = () => tiltPx;

const scenePic = (sx, sy) => { const a = new Uint8ClampedArray(GW * GH * 4); for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++){ const X = x + sx, Y = y + sy, v = 120 + 60 * Math.sin(X * 0.31) * Math.cos(Y * 0.23) + 40 * Math.sin(X * 0.11 + Y * 0.17); const i = (y * GW + x) * 4; a[i] = a[i + 1] = a[i + 2] = v; a[i + 3] = 255; } return a; };
test("matchView finds which way the remembered view is", () => {
  const cur = toGray(scenePic(0, 0)), ref = toGray(scenePic(10, 0)), m = matchView(cur, ref);     // ref looks 10 cells further right
  assert.ok(m.corr > 0.8); assert.ok(Math.abs(m.dx - 10 / GW) < 0.03, `dx ${m.dx}`); assert.ok(Math.abs(m.dy) < 0.03);
  const same = matchView(cur, cur); assert.ok(same.corr > 0.98 && same.dx === 0 && same.dy === 0);
});
test("a bright patch stands out, a flat wall doesn't", () => {
  const a = new Uint8ClampedArray(GW * GH * 4).fill(90); assert.equal(integrate(standout(a)).total, 0);
  for (let y = 10; y < 15; y++) for (let x = 30; x < 35; x++) a[(y * GW + x) * 4] = 255;
  const r = integrate(standout(a)).read(0, 0, 1, 1); assert.ok(Math.abs(r.cx * GW - 32.5) < 3 && Math.abs(r.cy * GH - 12.5) < 3);
});
test("light tips", () => {
  const g = new Float32Array(GW * GH).fill(200), s = { x:400, y:200, w:200, h:400 };
  assert.equal(lightTips(g, s, W, H, 10).length, 0);
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) if (x >= 20 && x < 30 && y >= 10 && y < 30) g[y * GW + x] = 40;
  assert.match(lightTips(g, s, W, H, 10)[0], /Backlit/); assert.match(lightTips(new Float32Array(GW * GH).fill(20), null, W, H, 10)[0], /dark/);
  assert.equal(sharpness(new Float32Array(100).fill(5), 10, 10), 0);
});
