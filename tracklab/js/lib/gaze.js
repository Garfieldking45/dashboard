// Where someone is looking, from the 478 face points (which include the irises).
//
// Each eye is treated as a ball sitting behind the eyelids. The head's own axes say where the middle of
// that ball is, and the iris offset from it gives the direction of sight, so a turned head with the eyes
// still on the camera reads as "at the camera". The four eye constants below were checked with the real
// MediaPipe model on photos and video of people looking at the lens (see docs/gaze.md).
//
// Directions are unit vectors {x, y, z}: x right and y down in the unmirrored picture, z away from the camera.
import { clamp } from "./stats.js";

const EYE_SPAN = 90;      // mm between the outer eye corners of a typical adult
const BALL_BACK = 6.3;    // mm from the eye-corner line back to the eyeball's center
const IRIS_R = 10;        // mm from the eyeball's center to the iris
const REST_X = 1.25;      // mm the resting iris sits outward from the middle of the eye corners
const REST_Y = -1.2;      // mm it sits above them
// The model's iris points move less than the real iris on a sideways glance (about 40% on edited test eyes,
// near 100% on natural photos of turned heads), so readings are stretched by a middle value. Zero stays zero.
export const STRETCH = 1.4;
const EYES = [{ a:33, b:133, iris:468, up:159, low:145, side:-1 }, { a:362, b:263, iris:473, up:386, low:374, side:1 }];

const sub = (a, b) => ({ x:a.x - b.x, y:a.y - b.y, z:a.z - b.z });
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const len = a => Math.hypot(a.x, a.y, a.z);
export const unit = a => { const l = len(a) || 1; return { x:a.x / l, y:a.y / l, z:a.z / l }; };
const cross = (a, b) => ({ x:a.y * b.z - a.z * b.y, y:a.z * b.x - a.x * b.z, z:a.x * b.y - a.y * b.x });
export const angleBetween = (a, b) => Math.acos(clamp(dot(unit(a), unit(b)), -1, 1)) * 180 / Math.PI;

/**
 * Raw eye direction for one face, relative to the line from the camera to that face.
 * Returns { gx, gy, open, eye:{x,y}, span, headX } or null when the points are unusable.
 * gx, gy: sideways and vertical parts of the direction (0, 0 = straight at the camera).
 */
export function readEyes(lm, W, H){
  if (!lm || lm.length < 478) return null;
  const P = i => ({ x:lm[i].x * W, y:lm[i].y * H, z:lm[i].z * W });
  const right = unit(sub(P(454), P(234)));
  const back = unit(cross(right, sub(P(152), P(10))));    // out of the back of the head
  const down = cross(back, right);
  const span = len(sub(P(263), P(33))), mm = span / EYE_SPAN;
  if (!(mm > 0)) return null;
  let gx = 0, gy = 0, wSum = 0, open = 0;
  for (const e of EYES){
    const a = P(e.a), b = P(e.b), iris = P(e.iris);
    // The far eye is foreshortened when the head turns, so the near eye counts for more.
    const w = clamp(0.5 + e.side * back.x * 0.9, 0.05, 0.95);
    const c = k => (a[k] + b[k]) / 2 + mm * (back[k] * BALL_BACK + right[k] * REST_X * e.side + down[k] * REST_Y);
    gx += w * (iris.x - c("x")) / (mm * IRIS_R);
    gy += w * (iris.y - c("y")) / (mm * IRIS_R);
    open += w * len(sub(P(e.low), P(e.up))) / (len(sub(a, b)) || 1);
    wSum += w;
  }
  gx *= STRETCH / wSum; gy *= STRETCH / wSum; open /= wSum;
  // Nearly side-on, the irises are guesswork; ease over to the direction the head points.
  const side = clamp((Math.abs(back.x) - 0.6) / 0.2, 0, 1);
  gx += (-back.x - gx) * side; gy += (-back.y - gy) * side;
  const l = Math.hypot(gx, gy);
  if (l > 0.98){ gx *= 0.98 / l; gy *= 0.98 / l; }
  const r = P(33), q = P(263);
  return { gx, gy, open, eye:{ x:(r.x + q.x) / 2, y:(r.y + q.y) / 2 }, span, headX:-back.x };
}

/** Rough 3D position (meters) of the point between the eyes. F is the focal length in pixels. */
export function locate(eye, span, W, H, F){
  const z = F * EYE_SPAN / 1000 / span;
  return { x:(eye.x - W / 2) / F * z, y:(eye.y - H / 2) / F * z, z };
}

/** Turn a direction measured along the camera-to-face line into camera axes. */
export function toCamera(gx, gy, pos){
  const z = unit(pos), x = unit({ x:z.z, y:0, z:-z.x }), y = cross(z, x), gz = -Math.sqrt(Math.max(0, 1 - gx * gx - gy * gy));
  return { x:gx * x.x + gy * y.x + gz * z.x, y:gx * x.y + gy * y.y + gz * z.y, z:gx * x.z + gy * y.z + gz * z.z };
}

/** Degrees between the line of sight and the camera itself. */
export const offCamera = (gx, gy) => Math.asin(Math.min(1, Math.hypot(gx, gy))) * 180 / Math.PI;

/** The line of sight as picture points, from the eyes out to `reach` meters or the edge of the picture. */
export function sightLine(pos, dir, W, H, F, reach = 4){
  const pts = [];
  for (let i = 0; i <= 40; i++){
    const s = reach * (i / 40) ** 2, z = pos.z + dir.z * s;
    if (z < 0.08) break;
    const p = { x:W / 2 + F * (pos.x + dir.x * s) / z, y:H / 2 + F * (pos.y + dir.y * s) / z };
    pts.push(p);
    if (p.x < 0 || p.y < 0 || p.x > W || p.y > H) break;
  }
  return pts;
}

/** Which other person (if any) `me` is looking at. People are { id, pos, dir }. */
export function lookedAtPerson(me, others, maxDeg = 15){
  let best = null, bd = Infinity;
  for (const o of others){
    if (o.id === me.id) continue;
    const to = sub(o.pos, me.pos), halfHead = Math.atan2(0.1, len(to)) * 180 / Math.PI;
    const d = angleBetween(me.dir, to) - halfHead;
    if (d < maxDeg && d < bd){ bd = d; best = o; }
  }
  return best;
}

/** First box the line of sight crosses in the picture, skipping boxes that contain the eyes. */
export function boxOnLine(pts, boxes){
  if (pts.length < 2) return null;
  const inside = (p, b) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
  const list = boxes.filter(b => !inside(pts[0], b));
  for (let i = 1; i < pts.length; i++){
    const a = pts[i - 1], c = pts[i], n = Math.max(1, Math.ceil(Math.hypot(c.x - a.x, c.y - a.y) / 6));
    for (let k = 1; k <= n; k++){
      const p = { x:a.x + (c.x - a.x) * k / n, y:a.y + (c.y - a.y) * k / n };
      const hit = list.find(b => inside(p, b));
      if (hit) return { box:hit, at:p, seg:i };
    }
  }
  return null;
}

/** Steadies one person's gaze: slow for jitter, quick for a real glance. */
export function createSteady(){
  let x = 0, y = 0, t = 0;
  return {
    add(gx, gy, now){
      const dt = t ? now - t : Infinity, jump = Math.hypot(gx - x, gy - y);
      const a = dt > 500 ? 1 : 1 - Math.exp(-dt / (jump > 0.2 ? 45 : 170));
      x += (gx - x) * a; y += (gy - y) * a; t = now;
      return { gx:x, gy:y };
    },
  };
}
