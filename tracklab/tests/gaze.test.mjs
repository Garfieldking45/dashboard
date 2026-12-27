import test from "node:test";
import assert from "node:assert/strict";
import { readEyes, locate, toCamera, sightLine, lookedAtPerson, boxOnLine, offCamera, unit, angleBetween, STRETCH } from "../js/lib/gaze.js";

// A synthetic face: head turned by yaw (degrees, + = toward the right of the picture), eyes aimed at `look`.
function face(yaw, look, { cx = 480, cy = 360, mm = 1, W = 960, H = 720 } = {}){
  const a = yaw * Math.PI / 180, R = { x:Math.cos(a), y:0, z:Math.sin(a) }, B = { x:-Math.sin(a), y:0, z:Math.cos(a) };
  const at = (r, d, b) => ({ x:cx + mm * (r * R.x + b * B.x), y:cy + mm * d, z:mm * (r * R.z + b * B.z) });
  const pts = Array.from({ length:478 }, () => at(0, 0, 0)), g = unit(look);
  pts[234] = at(-70, 20, 60); pts[454] = at(70, 20, 60); pts[10] = at(0, -70, 0); pts[152] = at(0, 110, 0);
  pts[33] = at(-45, 0, 0); pts[133] = at(-16, 0, 0); pts[362] = at(16, 0, 0); pts[263] = at(45, 0, 0);
  pts[159] = at(-30, -5, 0); pts[145] = at(-30, 5, 0); pts[386] = at(30, -5, 0); pts[374] = at(30, 5, 0);
  for (const [i, s] of [[468, -1], [473, 1]]){
    const c = at(s * (30.5 + 1.25), -1.2, 6.3);
    pts[i] = { x:c.x + mm * 10 * g.x, y:c.y + mm * 10 * g.y, z:c.z + mm * 10 * g.z };
  }
  return pts.map(p => ({ x:p.x / W, y:p.y / H, z:p.z / W }));
}

test("eyes on the camera read as the camera, whichever way the head is turned", () => {
  for (const yaw of [-30, 0, 30]){ const r = readEyes(face(yaw, { x:0, y:0, z:-1 }), 960, 720); assert.ok(offCamera(r.gx, r.gy) < 1, `yaw ${yaw}`); }
});
test("sideways and vertical glances keep their direction", () => {
  const r = readEyes(face(0, { x:0.5, y:0, z:-0.866 }), 960, 720); assert.ok(Math.abs(r.gx - 0.5 * STRETCH) < 0.02 && Math.abs(r.gy) < 0.02);
  assert.ok(readEyes(face(0, { x:0, y:-0.4, z:-0.9 }), 960, 720).gy < -0.35);
});
test("toCamera: zero offset points back at the camera from anywhere", () => {
  const pos = { x:0.8, y:-0.3, z:1.5 }, d = toCamera(0, 0, pos);
  assert.ok(angleBetween(d, { x:-pos.x, y:-pos.y, z:-pos.z }) < 0.01);
});
test("two people facing each other are matched, a bystander is not", () => {
  const F = 700, A = locate({ x:200, y:360 }, 63, 960, 720, F), B = locate({ x:760, y:360 }, 63, 960, 720, F), C = locate({ x:480, y:100 }, 63, 960, 720, F);
  const me = { id:1, pos:A, dir:unit({ x:1, y:0, z:0 }) }, all = [me, { id:2, pos:B }, { id:3, pos:C }];
  assert.equal(lookedAtPerson(me, all)?.id, 2);
  assert.equal(lookedAtPerson({ ...me, dir:unit({ x:-1, y:0, z:0 }) }, all), null);
});
test("the sight line starts at the eyes and stops at a box", () => {
  const pos = locate({ x:200, y:360 }, 63, 960, 720, 700), line = sightLine(pos, unit({ x:1, y:0.2, z:0 }), 960, 720, 700);
  assert.ok(Math.abs(line[0].x - 200) < 1e-6);
  const hit = boxOnLine(line, [{ x:150, y:300, w:100, h:120, cls:"own" }, { x:600, y:380, w:120, h:120, cls:"cup" }]);
  assert.equal(hit.box.cls, "cup"); assert.ok(Math.abs(hit.at.x - 600) < 8);
});
test("missing iris points are refused", () => assert.equal(readEyes(Array(468).fill({ x:0, y:0, z:0 }), 960, 720), null));
