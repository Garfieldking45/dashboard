// Face helpers built on the face landmarker's points and expression scores.

// Expression scores (0 to 1) for face i, by name: eyeBlinkLeft, mouthSmileRight, ...
export function blend(res, i = 0){
  const m = {};
  for (const c of res?.faceBlendshapes?.[i]?.categories || []) m[c.categoryName] = c.score;
  return m;
}

// Head direction from landmarks, as ratios that are about 0 when facing the camera.
// yaw: nose offset from the middle of the face, relative to face width (about ±0.3 when clearly turned).
// pitch: how far down the nose sits between the eyes and the chin (grows when looking down).
export function headPose(lm){
  const nose = lm[1], a = lm[234], b = lm[454], chin = lm[152];
  const eyeY = (lm[33].y + lm[263].y) / 2;
  const width = Math.abs(b.x - a.x) || 1e-6;
  return { yaw:(nose.x - (a.x + b.x) / 2) / width, pitch:(nose.y - eyeY) / ((chin.y - eyeY) || 1e-6) };
}

// Box around a face, in video pixels.
export function faceBox(lm, W, H){
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const p of lm){ if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
  return { x:x0 * W, y:y0 * H, w:(x1 - x0) * W, h:(y1 - y0) * H };
}

// Learns what "normal" looks like over the first moments (median of samples), then reports offsets from it.
export function createBaseline(n = 30){
  const xs = [];
  let base = null;
  return {
    add(v){ if (base) return; xs.push(v); if (xs.length >= n){ const s = xs.slice().sort((a, b) => a - b); base = s[s.length >> 1]; } },
    get ready(){ return base !== null; },
    get value(){ return base; },
    reset(){ xs.length = 0; base = null; },
  };
}
