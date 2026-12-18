// Small math helpers shared by several modes. No browser APIs here, so they can be tested on their own.

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const median = a => {
  if (!a.length) return 0;
  const b = a.slice().sort((x, y) => x - y);
  return b[b.length >> 1];
};

// Least-squares line through points {t (ms), [key]}. Returns the rate per second, its uncertainty,
// and the fitted line, or null with fewer than 3 points.
export function lsq(pts, key){
  const n = pts.length;
  if (n < 3) return null;
  let mt = 0, mv = 0;
  for (const p of pts){ mt += p.t; mv += p[key]; }
  mt /= n; mv /= n;
  let stt = 0, stv = 0;
  for (const p of pts){ const d = p.t - mt; stt += d * d; stv += d * (p[key] - mv); }
  if (stt <= 0) return null;
  const k = stv / stt;
  let rss = 0;
  for (const p of pts){ const e = p[key] - mv - k * (p.t - mt); rss += e * e; }
  return { v: k * 1000, se: Math.sqrt(rss / (n - 2) / stt) * 1000, at: t => mv + k * (t - mt), rms: Math.sqrt(rss / n) };
}

// Same, but wild points (bad detections) are dropped and the line refit.
export function fit(pts, key){
  const f = lsq(pts, key);
  if (!f || pts.length < 6) return f;
  const keep = pts.filter(p => Math.abs(p[key] - f.at(p.t)) <= 3 * f.rms);
  return keep.length >= 3 && keep.length < pts.length ? lsq(keep, key) || f : f;
}

export function iou(a, b){
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const uni = a.w * a.h + b.w * b.h - inter;
  return uni > 0 ? inter / uni : 0;
}

// Angle at point b, in degrees, formed by a-b-c (points with x, y).
export function angle(a, b, c){
  const v1x = a.x - b.x, v1y = a.y - b.y, v2x = c.x - b.x, v2y = c.y - b.y;
  const d = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
  if (!d) return 180;
  return Math.acos(clamp((v1x * v2x + v1y * v2y) / d, -1, 1)) * 180 / Math.PI;
}

// Distance in meters between two latitude/longitude points.
export function haversine(lat1, lon1, lat2, lon2){
  const R = 6371000, r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

// Unit conversion and formatting.
export const MPH = 2.23694, KMH = 3.6;
export const fmtSpeed = (mps, units) => units === "kmh" ? `${Math.round(mps * KMH)} km/h` : `${Math.round(mps * MPH)} mph`;
export const fmtDist = (m, units) => {
  if (units === "kmh") return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`;
  const ft = m * 3.28084;
  return ft < 1000 ? `${Math.round(ft)} ft` : `${(m / 1609.344).toFixed(2)} mi`;
};
export const fmtTime = s => {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};
