// A simple multi-object tracker: keeps each detected object's identity from frame to frame.
// Detections are matched to where each object should be now (given its own speed), best match first,
// so two objects passing each other keep their own IDs.
import { iou } from "./stats.js";

export function createTracker({ maxAge = 600, keep = 1500 } = {}){
  const tracks = new Map();
  let nextId = 1;

  function update(dets, now){
    const pairs = [];
    dets.forEach((d, i) => {
      const cx = d.x + d.w / 2, cy = d.y + d.h / 2;
      for (const t of tracks.values()){
        if (t.cls !== d.cls) continue;
        const dt = (now - t.lastSeen) / 1000, ox = t.vx * dt, oy = t.vy * dt;
        let score = iou(d, { x:t.box.x + ox, y:t.box.y + oy, w:t.box.w, h:t.box.h });
        const ratio = d.h / t.box.h;
        if (score < 0.2 && ratio > 0.6 && ratio < 1.67){
          const dist = Math.hypot(cx - t.cx - ox, cy - t.cy - oy), lim = Math.max(d.w, d.h) * 1.2;
          if (dist < lim) score = 0.2 * (1 - dist / lim);
        }
        if (score > 0.02) pairs.push({ i, t, score });
      }
    });
    pairs.sort((a, b) => b.score - a.score);
    const usedD = new Set(), usedT = new Set();
    for (const { i, t } of pairs){
      if (usedD.has(i) || usedT.has(t)) continue;
      usedD.add(i); usedT.add(t);
      move(t, dets[i], now);
    }
    dets.forEach((d, i) => {
      if (usedD.has(i)) return;
      const t = { id:nextId++, cls:d.cls, born:now, hits:0, vx:0, vy:0, hist:[], data:{} };
      tracks.set(t.id, t);
      move(t, d, now);
    });
    for (const [id, t] of tracks) if (now - t.lastSeen > maxAge) tracks.delete(id);
    return tracks;
  }

  function move(t, d, now){
    const cx = d.x + d.w / 2, cy = d.y + d.h / 2;
    if (t.hits){
      const dt = (now - t.lastSeen) / 1000;
      if (dt > 0){
        const a = Math.min(1, dt * 6);           // velocity smoothing, about a 170 ms time constant
        t.vx += ((cx - t.cx) / dt - t.vx) * a;
        t.vy += ((cy - t.cy) / dt - t.vy) * a;
      }
    }
    Object.assign(t, { box:d, cx, cy, score:d.score ?? 1, lastSeen:now });
    t.hits++;
    t.hist.push({ t:now, cx, cy, x:d.x, y:d.y, w:d.w, h:d.h });
    while (t.hist.length && now - t.hist[0].t > keep) t.hist.shift();
  }

  return { tracks, update, clear(){ tracks.clear(); } };
}
