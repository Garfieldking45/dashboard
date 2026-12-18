// Hand helpers: skeleton drawing, a hand-shape description for letter matching, and smoothing.

export const HAND_LINKS = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],
  [9,13],[13,14],[14,15],[15,16],[13,17],[0,17],[17,18],[18,19],[19,20]];

export function drawHand(app, lm, color = "rgba(255,255,255,.85)"){
  const { ctx, canvas } = app, W = canvas.width, H = canvas.height;
  ctx.strokeStyle = color; ctx.lineWidth = Math.max(2, W / 260); ctx.lineCap = "round";
  for (const [a, b] of HAND_LINKS){ ctx.beginPath(); ctx.moveTo(app.vx(lm[a].x * W), lm[a].y * H); ctx.lineTo(app.vx(lm[b].x * W), lm[b].y * H); ctx.stroke(); }
}

// Describes a hand shape so the same letter matches wherever the hand is, however big it looks,
// however it's turned in the picture, and whichever hand makes it (left hands are mirrored).
// Result: 63 numbers (x, y, z of each of the 21 points, wrist at 0, wrist-to-middle-knuckle = 1, pointing up).
export function handFeatures(lm, handLabel, W, H){
  const o = lm[0], m = lm[9];
  let ux = (m.x - o.x) * W, uy = (m.y - o.y) * H;
  const s = Math.hypot(ux, uy) || 1; ux /= s; uy /= s;
  const flip = handLabel === "Left" ? -1 : 1, out = new Array(63);
  lm.forEach((q, i) => {
    const dx = (q.x - o.x) * W / s, dy = (q.y - o.y) * H / s, dz = (q.z - o.z) * W / s;
    out[i * 3] = (dx * -uy + dy * ux) * flip;   // across the hand
    out[i * 3 + 1] = -(dx * ux + dy * uy);      // along the hand, up = positive
    out[i * 3 + 2] = dz;
  });
  return out;
}

const dist = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++){ const t = a[i] - b[i]; d += t * t; } return Math.sqrt(d); };

// Nearest-neighbor vote over saved examples: { label: [features, ...] }.
export function classify(feat, samples, k = 7){
  const all = [];
  for (const [label, list] of Object.entries(samples)) for (const s of list) all.push({ label, d:dist(feat, s) });
  if (!all.length) return null;
  all.sort((a, b) => a.d - b.d);
  const votes = {};
  for (const n of all.slice(0, k)) votes[n.label] = (votes[n.label] || 0) + 1 / (n.d + 0.05);
  const total = Object.values(votes).reduce((a, b) => a + b, 0);
  const [label, w] = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
  return { label, conf:w / total, nearest:all[0].d };
}

// Typical distance between examples of the same letter, used to reject hand shapes unlike any of them.
export function spread(samples){
  const ds = [];
  for (const list of Object.values(samples)){
    for (let i = 0; i < list.length; i += 3){
      let best = Infinity;
      for (let j = 0; j < list.length; j++) if (Math.abs(i - j) > 2) best = Math.min(best, dist(list[i], list[j]));
      if (best < Infinity) ds.push(best);
    }
  }
  ds.sort((a, b) => a - b);
  return ds.length ? ds[ds.length >> 1] : 0.3;
}

// One Euro filter: smooths a jittery value without lagging when it moves fast (for the air-draw pen).
export function oneEuro(minCutoff = 1.2, beta = 0.015, dCutoff = 1){
  let x = null, dx = 0, t = 0;
  const alpha = (c, dt) => 1 / (1 + 1 / (2 * Math.PI * c * dt));
  return {
    filter(v, now){
      if (x === null){ x = v; t = now; return v; }
      const dt = Math.max(0.001, (now - t) / 1000); t = now;
      dx += alpha(dCutoff, dt) * ((v - x) / dt - dx);
      x += alpha(minCutoff + beta * Math.abs(dx), dt) * (v - x);
      return x;
    },
    reset(){ x = null; dx = 0; },
  };
}
