// Pen tracking from a hand holding a pen. The camera can't see the pen itself, so a virtual pen is built
// from the grip: a pen held normally runs from the web between thumb and index finger, through the
// pinch of the thumb and index fingertips, and out to the tip. Pure math, testable on its own.
import { median } from "./stats.js";

const sub = (a, b) => ({ x:a.x - b.x, y:a.y - b.y, z:(a.z || 0) - (b.z || 0) });
const mid = (a, b) => ({ x:(a.x + b.x) / 2, y:(a.y + b.y) / 2, z:((a.z || 0) + (b.z || 0)) / 2 });
const len3 = v => Math.hypot(v.x, v.y, v.z);
const unit = v => { const l = len3(v) || 1; return { x:v.x / l, y:v.y / l, z:v.z / l }; };
const deg = r => r * 180 / Math.PI;

// Angle at b (degrees) between a-b-c, in 3D.
export function angle3(a, b, c){
  const u = sub(a, b), v = sub(c, b), d = len3(u) * len3(v);
  return d ? deg(Math.acos(Math.max(-1, Math.min(1, (u.x * v.x + u.y * v.y + u.z * v.z) / d)))) : 180;
}

// Long palm segments that don't bend (wrist to knuckles, across the knuckles), used to work out how far
// the hand is from the camera. Short ones are left out: a pixel of jitter is a bigger share of their length.
const RIGID = [[0,5],[0,9],[0,13],[0,17],[5,17],[5,13],[9,17]];

// Hand distance from the camera. Each palm bone has a fixed real length, so how long it looks in the
// picture says how far away it is (pinhole camera: px = f * length / distance). The tracker's 3D
// lengths jitter from frame to frame, so each bone's length is averaged over time and locked in;
// only its tilt toward the camera is taken from the current frame.
export function createDepth(){
  const L = RIGID.map(() => 0);
  let n = 0;
  return {
    measure(lm, wl, W, H, f){
      const a = Math.max(0.02, 1 / (n + 1)); n++;
      let sw = 0, swx = 0, used = 0;
      RIGID.forEach(([i, j], k) => {
        const wx = wl[i].x - wl[j].x, wy = wl[i].y - wl[j].y, wz = wl[i].z - wl[j].z;
        const full = Math.hypot(wx, wy, wz), flat = Math.hypot(wx, wy);
        if (full < 0.01) return;
        L[k] = L[k] ? L[k] + (full - L[k]) * a : full;
        const px = Math.hypot((lm[i].x - lm[j].x) * W, (lm[i].y - lm[j].y) * H);
        if (flat / full < 0.5) return;                    // skip bones pointing at the camera
        // Longer-looking bones are more precise, so they count more (weight = length squared).
        const w = px * px; sw += w; swx += w * px / (L[k] * flat / full); used++;
      });
      if (used < 4) return null;
      const s = swx / sw;
      return { s, Z:f / s };
    },
    reset(){ L.fill(0); n = 0; },
  };
}

// lm: 21 image landmarks (0..1), wl: 21 world landmarks (meters, camera-aligned), W/H: frame size,
// s: scale in px per meter at the hand (from createDepth). Returns the virtual pen and grip measurements.
export function penPose(lm, wl, W, H, s, { tipCm = 2.5, penCm = 14 } = {}){
  const P = i => ({ x:lm[i].x * W, y:lm[i].y * H });

  // Virtual pen in the picture: from the web (between landmarks 2 and 5) through the pinch (4 and 8).
  const web = mid(P(2), P(5)), grip = mid(P(4), P(8));
  let dx = grip.x - web.x, dy = grip.y - web.y; const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
  const toPx = cm => cm / 100 * s;
  const tip = { x:grip.x + dx * toPx(tipCm), y:grip.y + dy * toPx(tipCm) };
  const back = { x:grip.x - dx * toPx(penCm - tipCm), y:grip.y - dy * toPx(penCm - tipCm) };

  // Same pen in 3D. With the camera looking straight down, the paper is flat to the camera, so the
  // pen's angle from the paper is how much it points away from the camera.
  const g3 = mid(wl[4], wl[8]), d3 = unit(sub(g3, mid(wl[2], wl[5])));
  const angle = deg(Math.asin(Math.min(1, Math.abs(d3.z))));
  return {
    tip, back, grip, dir:{ x:dx, y:dy }, d3, g3,
    angle,
    index:180 - angle3(wl[5], wl[6], wl[7]),       // how bent the index finger is at its middle joint
    thumb:180 - angle3(wl[2], wl[3], wl[4]),       // how bent the thumb is at its last joint
    gripCm:len3(sub(wl[4], wl[8])) * 100,          // gap between thumb tip and index tip
    capCm:penCm * Math.sin(angle * Math.PI / 180),  // how high the back of the pen is above the paper
  };
}

// Which way the pen leans, as seen on the paper: 0° = the back of the pen points straight down the page
// toward the writer, positive = leaning right (typical for right-handers). tip/back are in page
// coordinates (after any rotation the user picked).
export const heading = (tip, back) => deg(Math.atan2(back.x - tip.x, back.y - tip.y));

// Where the paper is: a plane in front of the camera, tilted however the page happens to sit. The pen
// never goes below the paper, so the paper is the farthest the hand gets, and almost every reading is at
// or above it. The plane is fit to that: the 90th percentile surface of all readings (quantile regression),
// so hovers, which are always closer to the camera, barely move it, while a tilted page still fits
// exactly. Readings are kept per area of the picture, so hovering in one spot for a long time only
// replaces that spot's readings instead of drowning out the rest of the page. Picked over per-area
// floors by simulation: those mistook every spot the pen only hovered over for paper.
export function createPaper({ cols = 8, rows = 6, keep = 60, tau = 0.9, lambda = 0.0005, minN = 12 } = {}){
  const cells = Array.from({ length:cols * rows }, () => []);
  const cellOf = (x, y) => Math.min(rows - 1, Math.max(0, Math.floor(y * rows))) * cols + Math.min(cols - 1, Math.max(0, Math.floor(x * cols)));
  let plane = null, pending = 0, n = 0;

  // Iteratively reweighted least squares for z = a + b x + c y at quantile tau, with a small pull of the
  // slopes toward 0 so a short scribble doesn't invent a steep tilt. x, y are centered on the picture.
  function refit(iters){
    pending = 0;
    if (n < minN){ plane = null; return; }
    const pts = cells.flat();
    if (!plane){ const z = pts.map(p => p.z).sort((a, b) => a - b); plane = { a:z[Math.floor(tau * (z.length - 1))], b:0, c:0 }; }
    for (let it = 0; it < iters; it++){
      let sw = 0, sx = 0, sy = 0, sz = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0;
      for (const p of pts){
        const r = p.z - (plane.a + plane.b * p.x + plane.c * p.y);
        const w = (r > 0 ? tau : 1 - tau) / Math.max(Math.abs(r), 0.0005);
        sw += w; sx += w * p.x; sy += w * p.y; sz += w * p.z; sxx += w * p.x * p.x; syy += w * p.y * p.y; sxy += w * p.x * p.y; sxz += w * p.x * p.z; syz += w * p.y * p.z;
      }
      const L = lambda * sw, M = [[sw, sx, sy], [sx, sxx + L, sxy], [sy, sxy, syy + L]], v = [sz, sxz, syz];
      const det = m => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
      const D = det(M), col = k => M.map((r, i) => r.map((q, j) => j === k ? v[i] : q));
      plane = { a:det(col(0)) / D, b:det(col(1)) / D, c:det(col(2)) / D };
    }
  }

  return {
    // x, y: position in the picture (0..1); Z: hand distance from the camera (m).
    add(x, y, Z){ const c = cells[cellOf(x, y)]; c.push({ x:x - 0.5, y:y - 0.5, z:Z }); if (c.length > keep) c.shift(); else n++; pending++; },
    floorAt(x, y){
      if (!plane || pending >= 4) refit(plane ? 4 : 10);   // warm start: a few iterations every few frames
      return plane ? plane.a + plane.b * (x - 0.5) + plane.c * (y - 0.5) : null;
    },
    // "Set paper": the pen is touching here right now.
    touch(x, y, Z){
      for (const c of cells) c.length = 0; n = 0; plane = null;
      const c = cells[cellOf(x, y)]; for (let i = 0; i < minN; i++){ c.push({ x:x - 0.5, y:y - 0.5, z:Z }); n++; }
    },
    reset(){ for (const c of cells) c.length = 0; n = 0; plane = null; pending = 0; },
  };
}

// Pen down/up from the tip's height above the paper, with a gap between the two thresholds
// so a pen hovering right at the edge doesn't flicker.
// Defaults were picked by simulation: tracked hands jitter about 2 mm in distance at 40 cm, and the 5 Hz
// smoothing flattens short lifts, so lifts under about 1 cm can't be told apart reliably.
export function createPenState({ downMm = 5, upMm = 8 } = {}){
  let isDown = false;
  return {
    feed(heightM){ const h = heightM * 1000; isDown = isDown ? h < upMm : h < downMm; return isDown; },
    set(thresholds){ ({ downMm, upMm } = { downMm, upMm, ...thresholds }); },
    get down(){ return isDown; },
    reset(){ isDown = false; },
  };
}
