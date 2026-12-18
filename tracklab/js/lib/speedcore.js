// SpeedScope's engine: cancels camera shake and panning, tracks objects and measures their speed.
// Moved here unchanged from the tested single-page version, wrapped so a mode can create one.
import { iou, median, fit } from "./stats.js";

// Typical heights in meters. Height is used because it barely changes with viewing angle,
// and a car driving in from the side is cut off in width, not height.
export const REF_H = { person:1.7, car:1.55, truck:2.3, bus:3.1, motorcycle:1.2, bicycle:1.05, train:4.0 };
const MIN_H = 20;   // px; boxes shorter than this are too small to size reliably
const EDGE = 3;     // px; a box this close to the frame edge is cut off by it

export function createSpeedEngine(){
  let scaleMode = "auto", cal = null, camFacing = "";
  const pxPerMeter = () => cal ? cal.pixelDist / cal.meters : 0;
  const metric = () => scaleMode === "auto" || !!cal;
  const tracks = new Map();
  let nextId = 1;

  /* ---------- camera motion ----------
     Each frame is shrunk to 320 px wide and lined up against the previous one, ignoring every
     detected object, to find how far the whole scene slid. That slide is the camera shaking or
     panning, so it gets subtracted from every object's movement. */
  const AW = 320;     // analysis width in px
  const SEARCH = 8;   // coarse search radius at quarter size (about ±96 px of a 960 px frame, per frame)
  const cam = { prev:null, prevM:null, x:0, y:0, epoch:0, steadyAt:0 };

  function half(img){
    const w = img.w >> 1, h = img.h >> 1, W = img.w, s = img.px, out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){
      const i = 2 * y * W + 2 * x;
      out[y * w + x] = (s[i] + s[i + 1] + s[i + W] + s[i + W + 1]) * 0.25;
    }
    return { w, h, px:out };
  }
  function halfMask(m){
    const w = m.w >> 1, h = m.h >> 1, W = m.w, s = m.px, out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){
      const i = 2 * y * W + 2 * x;
      out[y * w + x] = s[i] | s[i + 1] | s[i + W] | s[i + W + 1];
    }
    return { w, h, px:out };
  }
  function boxMask(boxes, w, h, kx, ky){
    const m = new Uint8Array(w * h);
    for (const b of boxes){
      const px = b.w * 0.15, py = b.h * 0.15;
      const x0 = Math.max(0, Math.floor((b.x - px) * kx)), x1 = Math.min(w, Math.ceil((b.x + b.w + px) * kx));
      const y0 = Math.max(0, Math.floor((b.y - py) * ky)), y1 = Math.min(h, Math.ceil((b.y + b.h + py) * ky));
      if (x1 > x0) for (let y = y0; y < y1; y++) m.fill(1, y * w + x0, y * w + x1);
    }
    return { w, h, px:m };
  }
  // Average brightness difference between frame A and frame B slid by (dx, dy), over the pixels of
  // region [rx0, rx1) x [ry0, ry1) of A that no object covers. Infinity when too few pixels are usable.
  function sad(A, B, MA, MB, dx, dy, step, rx0, ry0, rx1, ry1){
    const w = A.w, h = A.h, a = A.px, b = B.px, ma = MA.px, mb = MB.px;
    const x0 = Math.max(rx0, -dx), x1 = Math.min(rx1, w - dx), y0 = Math.max(ry0, -dy), y1 = Math.min(ry1, h - dy);
    let s = 0, n = 0;
    for (let y = y0; y < y1; y += step){
      const ra = y * w, rb = (y + dy) * w + dx;
      for (let x = x0; x < x1; x += step){
        if (ma[ra + x] | mb[rb + x]) continue;
        s += Math.abs(b[rb + x] - a[ra + x]); n++;
      }
    }
    return n > 0.3 * (rx1 - rx0) * (ry1 - ry0) / (step * step) ? s / n : Infinity;
  }
  const vertex = (m, c, p) => { const d = m - 2 * c + p; return d > 0 && Number.isFinite(d) ? Math.max(-0.5, Math.min(0.5, (m - p) / (2 * d))) : 0; };

  // Line up one tile of a 3x3 grid. "ok" with its shift, "flat" (nothing to line up),
  // "far" (slid further than the search reaches) or "none" (covered by objects).
  function tileShift(P, C, PM, CM, i, j){
    const R = L => { const w = P[L].w, h = P[L].h; return [Math.floor(i * w / 3), Math.floor(j * h / 3), Math.floor((i + 1) * w / 3), Math.floor((j + 1) * h / 3)]; };
    let r = R(0), best = Infinity, bx = 0, by = 0;
    const N = 2 * SEARCH + 1, grid = new Float64Array(N * N), scores = [];
    for (let dy = -SEARCH; dy <= SEARCH; dy++) for (let dx = -SEARCH; dx <= SEARCH; dx++){
      const v = sad(P[0], C[0], PM[0], CM[0], dx, dy, 1, ...r);
      grid[(dy + SEARCH) * N + dx + SEARCH] = v;
      if (Number.isFinite(v)) scores.push(v);
      if (v < best){ best = v; bx = dx; by = dy; }
    }
    if (!Number.isFinite(best) || scores.length < 50) return { kind:"none" };
    scores.sort((x, y) => x - y);
    // Blank tiles (sky, a blown-out or black area) look the same at every position: skip them.
    const typical = scores[scores.length >> 1];
    if (typical < 3 || best > typical * 0.7) return { kind:"flat" };
    const at = (dx, dy) => grid[(dy + SEARCH) * N + dx + SEARCH];
    if (Math.abs(bx) === SEARCH || Math.abs(by) === SEARCH){
      // Best match at the edge of the search. A real jump leaves "no movement" looking clearly worse;
      // a tile showing one long edge still lines up fine near zero, so it is just ambiguous.
      let near0 = Infinity;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) near0 = Math.min(near0, at(dx, dy));
      return { kind: near0 > best * 1.5 + 1 ? "far" : "flat" };
    }
    // A tile showing only one edge (a horizon, a lane line) matches equally well anywhere along that edge.
    // Only trust a match that clearly beats every position more than a step away.
    let second = Infinity;
    for (let dy = -SEARCH; dy <= SEARCH; dy++) for (let dx = -SEARCH; dx <= SEARCH; dx++)
      if (Math.max(Math.abs(dx - bx), Math.abs(dy - by)) >= 2) second = Math.min(second, at(dx, dy));
    if (second < best * 1.25 + 1) return { kind:"flat" };
    for (const L of [1, 2]){
      bx *= 2; by *= 2; r = R(L);
      let lb = Infinity, nx = bx, ny = by;
      for (let ey = -1; ey <= 1; ey++) for (let ex = -1; ex <= 1; ex++){
        const v = sad(P[L], C[L], PM[L], CM[L], bx + ex, by + ey, L, ...r);
        if (v < lb){ lb = v; nx = bx + ex; ny = by + ey; }
      }
      bx = nx; by = ny;
    }
    const S = (dx, dy) => sad(P[2], C[2], PM[2], CM[2], dx, dy, 2, ...r), c = S(bx, by);
    return { kind:"ok", dx: bx + vertex(S(bx - 1, by), c, S(bx + 1, by)), dy: by + vertex(S(bx, by - 1), c, S(bx, by + 1)) };
  }

  // How far the scene slid from frame P to frame C, in analysis px, or null after a jump too big to follow.
  // Each tile is lined up separately and the median wins, so one moving thing (a tree, a screen,
  // an object the detector missed) can't pass for camera motion.
  function sceneShift(P, C, PM, CM){
    const tiles = [];
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) tiles.push(tileShift(P, C, PM, CM, i, j));
    const ok = tiles.filter(t => t.kind === "ok"), far = tiles.filter(t => t.kind === "far").length;
    if (far >= 3 && far > ok.length) return null;   // most of the scene jumped: a real camera jerk
    if (ok.length < 3) return { dx:0, dy:0 };          // too little texture to tell: assume it held still
    return { dx: median(ok.map(t => t.dx)), dy: median(ok.map(t => t.dy)) };
  }

  function updateCamera(img, boxes, W, H, now){
    const kx = img.w / W, ky = img.h / H;
    const P = [null, half(img), img]; P[0] = half(P[1]);
    const m = boxMask(boxes, img.w, img.h, kx, ky), M = [null, halfMask(m), m]; M[0] = halfMask(M[1]);
    if (cam.prev && cam.prev[2].w === img.w && cam.prev[2].h === img.h){
      const d = sceneShift(cam.prev, P, cam.prevM, M);
      if (d){ cam.x += d.dx / kx; cam.y += d.dy / ky; }
      else breakCamera(now);
    }
    cam.prev = P; cam.prevM = M;
  }
  // The camera jumped further than can be followed. Positions and identities from before the jump
  // can't be trusted, so every object starts over instead of getting a speed made up from the jump.
  function breakCamera(now){
    cam.epoch++; cam.steadyAt = now + 600;
    tracks.clear();
  }
  function resetCamera(){ cam.prev = cam.prevM = null; cam.epoch++; }

  /* ---------- tracking ---------- */
  const WIN = 500;    // ms of positions used for sideways speed
  const ZWIN = 1200;  // ms of box sizes used for toward/away speed
  // Focal length in px, from typical phone fields of view (about 67° for back cameras, 74° for front).
  const focal = W => W * (camFacing === "user" ? 0.66 : camFacing === "environment" ? 0.755 : 0.72);

  function updateTracks(dets, now, W, H){
    // Score every detection against every object: overlap with where the object should be now,
    // given the camera's movement and the object's own speed. Then pair them best match first,
    // so two objects passing each other keep their own identities.
    const pairs = [];
    dets.forEach((d, i) => {
      const dcx = d.x + d.w / 2, dcy = d.y + d.h / 2;
      for (const t of tracks.values()){
        const dt = (now - t.lastSeen) / 1000;
        const ox = cam.x - t.camX + t.vx * dt, oy = cam.y - t.camY + t.vy * dt;
        let score = iou(d, { x:t.box.x + ox, y:t.box.y + oy, w:t.box.w, h:t.box.h });
        if (score < 0.2 && t.cls === d.cls && d.h / t.box.h > 0.7 && d.h / t.box.h < 1.43){
          // Fast movers can jump past their old box between frames; match them by nearby center instead.
          const dist = Math.hypot(dcx - t.cx - ox, dcy - t.cy - oy), lim = Math.max(d.w, d.h) * 1.2;
          if (dist < lim) score = 0.2 * (1 - dist / lim);
        }
        if (score > 0.02) pairs.push({ i, t, score });
      }
    });
    pairs.sort((a, b) => b.score - a.score);
    const usedDet = new Set(), usedTrack = new Set();
    for (const { i, t } of pairs){
      if (usedDet.has(i) || usedTrack.has(t)) continue;
      usedDet.add(i); usedTrack.add(t);
      addSnap(t, dets[i], now, W, H);
    }
    dets.forEach((d, i) => {
      if (usedDet.has(i)) return;
      const t = { id:nextId++, hist:[], vx:0, vy:0, speed:NaN, slow:NaN, maxSpeed:0, moving:false, far:false, born:now };
      tracks.set(t.id, t);
      addSnap(t, d, now, W, H);
    });
    for (const [id, t] of tracks) if (now - t.lastSeen > 500) tracks.delete(id);

    const F = focal(W);
    for (const t of tracks.values()){
      t.hist = t.hist.filter(p => now - p.t <= ZWIN);
      if (t.lastSeen === now) measure(t, now, F);
    }
  }

  function addSnap(t, d, now, W, H){
    const dcx = d.x + d.w / 2, dcy = d.y + d.h / 2;
    Object.assign(t, { box:d, cx:dcx, cy:dcy, camX:cam.x, camY:cam.y, cls:d.cls, lastSeen:now });
    // Positions are stored with the camera's movement taken out, so only real motion is left.
    t.hist.push({ t:now, ep:cam.epoch, cx:dcx - cam.x, l:d.x - cam.x, r:d.x + d.w - cam.x, cy:dcy - cam.y,
      u:dcx - W / 2, v:dcy - H / 2, cl:d.x <= EDGE, cr:d.x + d.w >= W - EDGE, h:d.h, full:d.y > EDGE && d.y + d.h < H - EDGE });
  }

  function measure(t, now, F){
    let scale, ref = 0;                           // scale: pixels per meter at this object's distance
    if (scaleMode === "manual"){ scale = cal ? pxPerMeter() : 1; t.far = false; }
    else {
      ref = REF_H[t.cls] || 0;
      const h = median(t.hist.filter(p => p.full && now - p.t <= WIN).map(p => p.h));
      t.far = !!ref && h > 0 && h < MIN_H;
      scale = ref && h >= MIN_H ? h / ref : 0;
    }
    const cur = t.hist.filter(p => p.ep === cam.epoch);
    const pts = cur.filter(p => now - p.t <= WIN);
    if (!scale || pts.length < 3 || pts[pts.length - 1].t - pts[0].t < 150) return;

    // Sideways. A box cut off by the left or right edge has a center that moves at half speed,
    // so follow whichever edge stays fully visible.
    const cutL = pts.some(p => p.cl), cutR = pts.some(p => p.cr);
    const key = !cutL && !cutR ? "cx" : !cutL ? "l" : !cutR ? "r" : null;
    const fx = key && fit(pts, key), fy = fit(pts, "cy");
    if (!fx || !fy) return;
    t.vx = fx.v; t.vy = fy.v;                     // px/s, used to predict where it'll be next frame

    // Toward or away: the box grows or shrinks. A known real height turns that into distance,
    // so this only works in auto scale. "wait" = not enough data yet, "noisy" = too far to read reliably.
    let vz = 0, zse = 0, depth = "none";
    if (ref){
      const zp = cur.filter(p => p.full).map(p => ({ t:p.t, z:F * ref / p.h }));
      const fz = zp.length >= 8 && zp[zp.length - 1].t - zp[0].t >= 400 ? fit(zp, "z") : null;
      depth = !fz ? "wait" : fz.se < 3 ? "ok" : "noisy";
      // Only use it when it's clearly real; a noisy guess would also bend the sideways reading below.
      // Far objects have noisy sizes, so they need a clearer signal (3x the noise for near ones, up to 4x).
      if (depth === "ok" && Math.abs(fz.v) > (3 + Math.min(1, Math.max(0, fz.se - 0.5))) * fz.se){ vz = fz.v; zse = fz.se; }
    }

    // Coming toward the camera also pushes a box out from the middle of the frame; take that back out.
    const last = pts[pts.length - 1];
    const sx = fx.v / scale + last.u / F * vz, sy = fy.v / scale + last.v / F * vz;
    // The 6 px/s allows for what's left over after cancelling camera shake.
    const side = Math.hypot(sx, sy), speed = Math.hypot(side, vz), noise = Math.hypot(fx.se, fy.se, 6) / scale;
    const sideMove = side > 3 * noise, zMove = vz !== 0;

    if (!sideMove && (depth === "wait" || depth === "noisy")){
      // Not moving sideways, and the size data can't say yet whether it's coming closer.
      t.moving = false; t.speed = NaN;
      if (depth === "noisy") t.far = true;
      return;
    }
    t.moving = speed > (metric() ? 0.5 : 8) && (sideMove || zMove);
    t.speed = Number.isFinite(t.speed) ? t.speed * 0.5 + speed * 0.5 : speed;
    // Top speed comes from a slower-smoothed reading, and only once its uncertainty is under about 10%,
    // so a noisy moment can't set a record.
    t.slow = t.moving && Number.isFinite(t.slow) ? t.slow * 0.8 + speed * 0.2 : speed;
    const se = speed > 0 ? Math.hypot(side * noise, vz * zse) / speed : Infinity;
    if (t.moving && metric() && now - t.born > 400 && pts.length >= 5 && se < 0.1 * speed + 0.1 && t.slow > t.maxSpeed) t.maxSpeed = t.slow;
  }


  return {
    cam, tracks, metric, AW,
    updateCamera, breakCamera, resetCamera, updateTracks,
    configure(o){
      if ("scaleMode" in o) scaleMode = o.scaleMode;
      if ("cal" in o) cal = o.cal;
      if ("facing" in o) camFacing = o.facing;
    },
  };
}

// Grayscale copy of the current video frame at analysis size, for the camera-motion check.
export function frameLuma(video, cv, AW){
  const W = video.videoWidth, H = video.videoHeight, w = AW, h = Math.round(AW * H / W / 4) * 4;
  if (cv.width !== w || cv.height !== h || !cv._ctx){ cv.width = w; cv.height = h; cv._ctx = cv.getContext("2d", { willReadFrequently:true }); }
  cv._ctx.drawImage(video, 0, 0, w, h);
  const d = cv._ctx.getImageData(0, 0, w, h).data, px = new Float32Array(w * h);
  let sum = 0;
  for (let i = 0, j = 0; i < px.length; i++, j += 4){ const v = d[j] * 0.299 + d[j + 1] * 0.587 + d[j + 2] * 0.114; px[i] = v; sum += v; }
  const mean = sum / px.length;
  for (let i = 0; i < px.length; i++) px[i] -= mean;     // ignore overall brightness changes from auto-exposure
  return { w, h, px };
}
