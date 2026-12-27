// Photo composition: scores ways to frame what the camera sees, using the usual rules (thirds, headroom,
// room to look into, nothing cut off, quiet edges). No browser APIs here, so it can be tested on its own.
// Boxes are { x, y, w, h } in picture pixels.
import { clamp } from "./stats.js";

export const GW = 48, GH = 36;           // size of the small picture used for "what stands out" and matching
const bell = (d, s) => Math.exp(-(d * d) / (2 * s * s));
const right = b => b.x + b.w, bottom = b => b.y + b.h;

export function toGray(rgba){
  const g = new Float32Array(rgba.length / 4);
  for (let i = 0; i < g.length; i++) g[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  return g;
}

/** What stands out: how different each spot's color is from its surroundings, 0 to 1. */
export function standout(rgba, w = GW, h = GH){
  const n = w * h, out = new Float32Array(n), ch = [0, 1, 2].map(() => new Float64Array((w + 1) * (h + 1)));
  const get = (i, c) => { const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2]; return c === 0 ? (r + g + b) / 3 : c === 1 ? r - g : (r + g) / 2 - b; };
  for (let c = 0; c < 3; c++) for (let y = 0; y < h; y++){
    let row = 0;
    for (let x = 0; x < w; x++){ row += get(y * w + x, c); ch[c][(y + 1) * (w + 1) + x + 1] = ch[c][y * (w + 1) + x + 1] + row; }
  }
  const mean = (c, x, y, r) => {
    const x0 = Math.max(0, x - r), y0 = Math.max(0, y - r), x1 = Math.min(w, x + r + 1), y1 = Math.min(h, y + r + 1), S = ch[c], k = w + 1;
    return (S[y1 * k + x1] - S[y0 * k + x1] - S[y1 * k + x0] + S[y0 * k + x0]) / ((x1 - x0) * (y1 - y0));
  };
  let max = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){
    let v = 0;
    for (const r of [6, 14]){ let d = 0; for (let c = 0; c < 3; c++) d += (mean(c, x, y, 1) - mean(c, x, y, r)) ** 2; v += Math.sqrt(d); }
    out[y * w + x] = v; if (v > max) max = v;
  }
  if (max > 12) for (let i = 0; i < n; i++) out[i] /= max; else out.fill(0);     // a flat scene has nothing that stands out
  return out;
}

/** Running totals so any box's sum (and centroid) is quick to read. */
export function integrate(map, w = GW, h = GH){
  const k = w + 1, S = new Float64Array(k * (h + 1)), X = new Float64Array(k * (h + 1)), Y = new Float64Array(k * (h + 1));
  for (let y = 0; y < h; y++){
    let s = 0, sx = 0, sy = 0;
    for (let x = 0; x < w; x++){
      const v = map[y * w + x]; s += v; sx += v * (x + 0.5); sy += v * (y + 0.5);
      const i = (y + 1) * k + x + 1; S[i] = S[i - k] + s; X[i] = X[i - k] + sx; Y[i] = Y[i - k] + sy;
    }
  }
  const box = (A, x0, y0, x1, y1) => A[y1 * k + x1] - A[y0 * k + x1] - A[y1 * k + x0] + A[y0 * k + x0];
  return {
    total:S[S.length - 1],
    // box in 0..1 picture units
    read(x, y, bw, bh){
      const x0 = clamp(Math.round(x * w), 0, w), y0 = clamp(Math.round(y * h), 0, h), x1 = clamp(Math.round((x + bw) * w), x0, w), y1 = clamp(Math.round((y + bh) * h), y0, h);
      const sum = box(S, x0, y0, x1, y1);
      return { sum, cx:sum ? box(X, x0, y0, x1, y1) / sum / w : x + bw / 2, cy:sum ? box(Y, x0, y0, x1, y1) / sum / h : y + bh / 2 };
    },
  };
}

/**
 * Score one framing. scene = { W, H, subject, map } where subject is null or
 * { x, y, w, h, fx, fy, face, count, look } (fx, fy: the point to place, usually the eyes;
 * look: -1..1, which way they face; count: how many people).
 * Returns { score 0..1, rule, cut } .
 */
export function scoreFrame(f, scene){
  const { W, H, subject:s, map } = scene, area = clamp(f.w * f.h / (W * H), 0, 1);
  const inMap = map.read(f.x / W, f.y / H, f.w / W, f.h / H);
  // Busy edges: things that stand out right along the border pull the eye out of the picture.
  const m = 0.06, inner = map.read((f.x + f.w * m) / W, (f.y + f.h * m) / H, f.w * (1 - 2 * m) / W, f.h * (1 - 2 * m) / H);
  const edge = inMap.sum ? clamp((inMap.sum - inner.sum) / inMap.sum / 0.45, 0, 1) : 0;
  if (!s){
    if (!map.total) return { score:0.25 + 0.15 * area, rule:"nothing stands out", cut:"" };
    const u = (inMap.cx * W - f.x) / f.w, v = (inMap.cy * H - f.y) / f.h;
    const third = bell(Math.min(Math.abs(u - 1 / 3), Math.abs(u - 2 / 3)), 0.09) * (0.6 + 0.4 * bell(Math.min(Math.abs(v - 1 / 3), Math.abs(v - 2 / 3)), 0.12));
    const mid = 0.8 * bell(Math.hypot(u - 0.5, v - 0.5), 0.08), keep = clamp(inMap.sum / map.total, 0, 1);
    return { score:0.36 * Math.max(third, mid) + 0.3 * keep + 0.14 * (1 - edge) + 0.12 * Math.sqrt(area), rule:third >= mid ? "main detail on a third" : "centered", cut:"" };
  }
  const u = (s.fx - f.x) / f.w, v = (s.fy - f.y) / f.h;
  const group = s.count > 1, vGoal = s.face ? 0.36 : 0.5;
  const vert = s.face ? bell(v - vGoal, 0.1) : Math.max(bell(Math.min(Math.abs(v - 1 / 3), Math.abs(v - 2 / 3)), 0.1), 0.9 * bell(v - 0.5, 0.1));
  const thirdAt = goal => bell(u - goal, 0.07);
  const left = thirdAt(1 / 3) * (s.look < -0.25 ? 0.55 : 1), rite = thirdAt(2 / 3) * (s.look > 0.25 ? 0.55 : 1);
  const facing = Math.abs(s.look || 0) <= 0.25;
  const mid = bell(u - 0.5, 0.06) * (group ? 1.05 : facing ? 0.88 : 0.6);
  const place = Math.min(1, Math.max(left, rite, mid)) * (0.45 + 0.55 * vert);
  const big = Math.max(s.w / f.w, s.h / f.h), size = big < 0.4 ? bell(0.4 - big, 0.16) : big > 0.82 ? bell(big - 0.82, 0.12) : 1;
  // Cut off by the framing? The bottom doesn't count for people (half-length portraits are fine).
  const gap = 0.035, cuts = [];
  if (s.x < f.x + f.w * gap) cuts.push("left");
  if (right(s) > right(f) - f.w * gap) cuts.push("right");
  if (s.y < f.y + f.h * gap) cuts.push("top");
  if (!s.face && bottom(s) > bottom(f) - f.h * gap) cuts.push("bottom");
  const whole = Math.max(0, 1 - 0.6 * cuts.length);
  const rule = mid >= left && mid >= rite ? (group ? "group centered" : "centered") : s.look && !facing ? "on a third, with room to look into" : "on a third";
  return { score:0.38 * place + 0.18 * size + 0.24 * whole + 0.08 * (1 - edge) + 0.12 * Math.sqrt(area), rule, cut:cuts[0] || "" };
}

/** The largest frame of this shape that fits the picture. */
export function fullFrame(W, H, aspect){
  const w = Math.min(W, H * aspect), h = w / aspect;
  return { x:(W - w) / 2, y:(H - h) / 2, w, h };
}

/** Try many framings of this shape and return the best, plus how the view scores as it is. */
export function bestFrame(scene, aspect, prev = null){
  const full = fullFrame(scene.W, scene.H, aspect);
  let best = null;
  const consider = f => { const r = scoreFrame(f, scene); if (!best || r.score > best.score) best = { ...f, ...r }; };
  const sweep = (k, x0, x1, y0, y1, n) => {
    const w = full.w * k, h = full.h * k, mx = scene.W - w, my = scene.H - h;
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++)
      consider({ x:clamp(x0 + (x1 - x0) * i / n, 0, mx), y:clamp(y0 + (y1 - y0) * j / n, 0, my), w, h });
  };
  for (let k = 1; k > 0.42; k -= 0.07) sweep(k, 0, scene.W - full.w * k, 0, scene.H - full.h * k, 10);
  for (const r of [0.05, 0.02]) for (const dk of [-r, 0, r]){                    // fine pass around the winner
    const b = best, k = clamp(b.w / full.w + dk, 0.42, 1), cx = b.x + b.w / 2 - full.w * k / 2, cy = b.y + b.h / 2 - full.h * k / 2;
    sweep(k, cx - full.w * r, cx + full.w * r, cy - full.h * r, cy + full.h * r, 4);
  }
  const now = scoreFrame(full, scene);
  // Stick with the last answer unless the new one is clearly better, so the box doesn't hop around.
  if (prev && Math.abs(prev.w / prev.h - aspect) < 0.01 && right(prev) <= scene.W + 1 && bottom(prev) <= scene.H + 1){
    const p = scoreFrame(prev, scene);
    if (p.score > best.score - 0.035) best = { x:prev.x, y:prev.y, w:prev.w, h:prev.h, ...p };
  }
  return { best, full, now };
}

/** One plain instruction that moves the camera toward the best framing. `flip` for mirrored (selfie) views. */
export function advise({ best, full, scene }, flip = false){
  const s = scene.subject, e = 0.012, W = scene.W, H = scene.H;
  const cut = { left:!!s && s.x < W * e, right:!!s && right(s) > W * (1 - e), top:!!s && s.y < H * e };
  const wide = s && Math.max(s.w / full.w, s.h / full.h) > 0.95 && (!s.face || cut.top || (cut.left && cut.right));
  if (wide || (cut.left && cut.right)) return { key:"back", text:"Step back, it doesn't fit" };
  const turn = d => ({ key:d, text:`Turn ${flip ? (d === "left" ? "right" : "left") : d}` });
  if (cut.left) return turn("left");
  if (cut.right) return turn("right");
  if (cut.top) return { key:"up", text:"Tilt up" };
  const dx = (best.x + best.w / 2 - W / 2) / full.w, dy = (best.y + best.h / 2 - H / 2) / full.h, k = best.w / full.w;
  if (Math.abs(dx) > 0.06 && Math.abs(dx) >= Math.abs(dy)) return turn(dx < 0 ? "left" : "right");
  if (Math.abs(dy) > 0.06) return dy < 0 ? { key:"up", text:"Tilt up" } : { key:"down", text:"Tilt down" };
  if (k < 0.84) return { key:"closer", text:"Step closer" };
  return { key:"hold", text:"Hold it there" };
}

/** Light and sharpness problems worth fixing before the shot. gray is the small GW x GH picture. */
export function lightTips(gray, subject, W, H, sharp){
  const tips = [], n = gray.length;
  let sum = 0, hot = 0;
  for (const v of gray){ sum += v; if (v > 250) hot++; }
  const mean = sum / n;
  if (mean < 50) tips.push("It's dark here. Find more light.");
  else if (hot / n > 0.2) tips.push("Large areas are blown out. Turn away from the bright light.");
  if (subject && mean >= 50){
    let a = 0, c = 0;
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++){
      const px = (x + 0.5) / GW * W, py = (y + 0.5) / GH * H;
      if (px > subject.x && px < right(subject) && py > subject.y && py < bottom(subject)){ a += gray[y * GW + x]; c++; }
    }
    if (c > 4 && c < n * 0.7 && a / c < 0.5 * (sum - a) / (n - c)) tips.push("Backlit: the light is behind your subject. Move around so it lands on them.");
  }
  if (sharp != null && sharp < 2.2 && mean >= 50) tips.push("Looks blurry. Hold still or tap to focus with your camera.");
  return tips;
}

/** Average difference between neighboring pixels: low means blurry (or a blank wall). */
export function sharpness(gray, w, h){
  let s = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++){
    const i = y * w + x; s += Math.abs(4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w]);
  }
  return s / ((w - 2) * (h - 2));
}

/**
 * Where a remembered view sits relative to the current one. Slides one small picture over the other and
 * returns { corr, dx, dy } with dx, dy as fractions of the picture: positive dx means the remembered view
 * is further right, so the camera has to turn right.
 */
export function matchView(cur, ref, w = GW, h = GH){
  let best = { corr:-1, dx:0, dy:0 };
  const mx = Math.round(w * 0.5), my = Math.round(h * 0.4);
  const test = (sx, sy) => {
    let n = 0, a = 0, b = 0, aa = 0, bb = 0, ab = 0;
    for (let y = Math.max(0, -sy); y < Math.min(h, h - sy); y++) for (let x = Math.max(0, -sx); x < Math.min(w, w - sx); x++){
      const p = ref[y * w + x], q = cur[(y + sy) * w + x + sx];
      n++; a += p; b += q; aa += p * p; bb += q * q; ab += p * q;
    }
    const va = aa - a * a / n, vb = bb - b * b / n;
    if (va < n * 9 || vb < n * 9) return;                           // too flat to compare
    const corr = (ab - a * b / n) / Math.sqrt(va * vb) - 0.12 * (1 - n / (w * h));      // small overlaps match by luck
    if (corr > best.corr) best = { corr, dx:sx / w, dy:sy / h, sx, sy };
  };
  for (let sy = -my; sy <= my; sy += 2) for (let sx = -mx; sx <= mx; sx += 2) test(sx, sy);
  const { sx:bx = 0, sy:by = 0 } = best;
  for (let sy = by - 1; sy <= by + 1; sy++) for (let sx = bx - 1; sx <= bx + 1; sx++) test(sx, sy);
  return { corr:best.corr, dx:best.dx, dy:best.dy };
}
