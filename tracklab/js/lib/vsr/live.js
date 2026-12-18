// Live Lip Reader 2.0 pipeline: camera frames -> 25 fps samples -> mouth patches -> utterances -> model.
// Each utterance is prepared exactly like one clip in the model repo (points interpolated and smoothed
// within the utterance, windows shrinking at its ends), but patches are cut as soon as a frame's
// smoothing window is complete, so the final read doesn't wait on a burst of work.
import { stablePoints, interpolateMissing, smoothAt, cutPatch, createSampler, quality, warnings, similarity, applyM, REF, CROP, HALF_WINDOW, LIMITS } from "./prep.js";
import { createSegmenter, lipShape } from "./segment.js";

const PATCH = CROP * CROP;
const REF_EYE = Math.hypot(REF[1][0] - REF[0][0], REF[1][1] - REF[0][1]);

export function createLiveReader({ app, engine, onUpdate = () => {}, onResult = () => {} }){
  const sampler = createSampler();
  const roiCanvas = new OffscreenCanvas(8, 8), roiCtx = roiCanvas.getContext("2d", { willReadFrequently:true });
  let seg = createSegmenter();
  let running = false, idle = [], cur = null, lastBox = null, partialBusy = false, readSeq = 0;
  const lines = [];                                  // { text, frames, ms, rtf, poorView, empty }
  let partial = "", lastWarn = [], live = null;      // live = { patch, pts, q, M } for preview and overlay
  const stats = { camFps:0, inFps:0, last:null };
  let camCount = 0, inCount = 0, statT = performance.now();

  // A box around the mouth big enough for the patch's footprint even after smoothing and rotation.
  function roiBox(pts, W, H){
    const eye = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
    const side = Math.ceil(CROP * eye / REF_EYE * Math.SQRT2 * 1.3);
    const x = Math.max(0, Math.round(pts[3][0] - side / 2)), y = Math.max(0, Math.round(pts[3][1] - side / 2));
    return { x, y, w:Math.min(side, W - x), h:Math.min(side, H - y) };
  }
  function grab(box){
    if (box.w < 2 || box.h < 2) return null;
    if (roiCanvas.width !== box.w || roiCanvas.height !== box.h){ roiCanvas.width = box.w; roiCanvas.height = box.h; }
    roiCtx.drawImage(app.video, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
    return { rgba:roiCtx.getImageData(0, 0, box.w, box.h).data, ...box };
  }
  const shift = (pts, s) => pts.map(([x, y]) => [x - s.x, y - s.y]);

  /* ---------- an utterance in progress ---------- */
  const newUtt = (raw = []) => ({ raw, filled:null, patches:new Uint8Array(PATCH * 64), done:0, poor:0, id:++readSeq, sentAt:0 });
  function ensureCap(u, n){ if (u.patches.length < n * PATCH){ const b = new Uint8Array(Math.max(n, u.patches.length / PATCH * 2) * PATCH); b.set(u.patches); u.patches = b; } }

  // Cut patches for frames whose smoothing window is complete (or all of them when the utterance ended).
  function advance(u, ended){
    const n = u.raw.length;
    if (!n) return;
    // A frame's smoothed points are final once every frame in its window is final: interpolated frames
    // need a detected frame after them, so the whole window must end at or before the last detection.
    const lastValid = u.raw.map(r => !!r.pts).lastIndexOf(true);
    if (lastValid < 0) return;
    u.filled = interpolateMissing(u.raw.map(r => r.pts));
    const limit = ended ? n : Math.min(n - HALF_WINDOW, lastValid - HALF_WINDOW + 1);
    ensureCap(u, n);
    for (let i = u.done; i < limit; i++){
      const r = u.raw[i], pts = smoothAt(u.filled, i);
      if (!r.roi){ u.patches.fill(0, i * PATCH, (i + 1) * PATCH); u.poor++; continue; }
      const { patch, outside } = cutPatch(r.roi.rgba, r.roi.w, r.roi.h, shift(pts, r.roi));
      u.patches.set(patch, i * PATCH);
      if (warnings(quality(patch, pts, outside)).length) u.poor++;
      r.roi = null;                                   // pixels no longer needed
    }
    u.done = Math.max(u.done, limit);
  }

  async function read(u, final){
    const n = u.done;
    if (!n) return;
    if (!final){ if (partialBusy) return; partialBusy = true; }
    u.sentAt = n;
    try{
      const r = await engine.recognize(u.patches, n, { final });
      if (!r) return;                                 // skipped: a newer read replaced it
      const secs = n / 25, ms = r.encMs + r.decMs;
      stats.last = { ms, rtf:ms / 1000 / secs, frames:n, ep:engine.info?.ep };
      if (final){
        const line = { text:r.text, frames:n, ms, rtf:ms / 1000 / secs, poorView:u.poor > n * 0.5, empty:!r.text || r.notSpeech,
          unsure:r.unsure && !r.notSpeech, disagreement:r.disagreement };
        lines.push(line); partial = ""; onResult(line);
      } else if (cur === u) partial = r.notSpeech ? "" : r.text;
      onUpdate();
    }catch(e){
      lines.push({ text:"", error:String(e.message || e), frames:n }); onUpdate();
    }finally{ if (!final) partialBusy = false; }
  }

  function endUtt(drop){
    const u = cur; cur = null;
    if (drop){ u.raw.length = Math.max(0, u.raw.length - drop); u.done = Math.min(u.done, u.raw.length); }
    advance(u, true);
    partial = "";
    read(u, true);
  }

  /* ---------- per camera frame ---------- */
  function frame(res){
    const W = app.canvas.width, H = app.canvas.height, now = performance.now();
    camCount++;
    if (now - statT >= 1000){ stats.camFps = camCount * 1000 / (now - statT); stats.inFps = inCount * 1000 / (now - statT); camCount = inCount = 0; statT = now; }
    const lm = res?.faceLandmarks?.[0];
    const pts = lm ? stablePoints(lm, W, H) : null;
    // Live preview and picture checks use this frame's own points (no smoothing).
    if (pts && sampler.accept(app.video.currentTime)){
      inCount++;
      lastBox = roiBox(pts, W, H);
      const roi = grab(lastBox);
      if (!roi) return;
      const { patch, outside, M } = cutPatch(roi.rgba, roi.w, roi.h, shift(pts, roi));
      const q = quality(patch, pts, outside);
      live = { patch, pts, q, M, off:roi };
      lastWarn = warnings(q);
      if (running) step({ pts, roi, shape:lipShape(lm, W, H), q });
    } else if (!pts){
      live = null; lastWarn = [];
      if (running && sampler.accept(app.video.currentTime)){ inCount++; step({ pts:null, roi:lastBox ? grab(lastBox) : null, shape:null }); }
    }
  }

  function step(sample){
    // Too small to read: don't start an utterance, and treat the frame as faceless.
    if (sample.pts && sample.q.eye < LIMITS.eyeMin){ sample.pts = null; sample.shape = null; }
    const d = seg.feed(sample.shape);
    if (!cur){
      idle.push(sample); if (idle.length > 9) idle.shift();
      if (d?.event === "start"){ cur = newUtt(idle.slice(-(d.include + 1))); idle = []; }
    } else {
      if (d?.event === "cut"){ endUtt(0); cur = newUtt([sample]); }
      else {
        cur.raw.push(sample);
        if (d?.event === "end") endUtt(d.drop);
        else if (d?.event === "discard"){ cur = null; }
      }
    }
    if (cur){
      advance(cur, false);
      if (cur.done - cur.sentAt >= 38) read(cur, false);   // a partial read about every 1.5 s of video
    }
    onUpdate();
  }

  return {
    frame,
    get running(){ return running; },
    get lines(){ return lines; },
    get partial(){ return partial; },
    get speaking(){ return !!cur; },
    get warnings(){ return lastWarn; },
    get live(){ return live; },
    get stats(){ return stats; },
    get pendingFrames(){ return cur ? cur.raw.length : 0; },
    start(){ running = true; seg.reset(); sampler.reset(); idle = []; cur = null; onUpdate(); },
    stop(){
      running = false;
      const d = seg.flush();
      if (cur && d?.event === "end") endUtt(0); else cur = null;
      onUpdate();
    },
    reset(){ running = false; engine.reset(); seg = createSegmenter(); idle = []; cur = null; lines.length = 0; partial = ""; partialBusy = false; onUpdate(); },
    /** Corners of the patch the model sees, in picture coordinates (for the overlay). */
    footprint(){
      if (!live) return null;
      const M = live.M, [cx, cy] = applyM(M, shift(live.pts, live.off)[3]);
      const a = M[0], b = M[3], det = a * a + b * b;
      const inv = ([X, Y]) => { const x = X - M[2], y = Y - M[5]; return [(a * x + b * y) / det + live.off.x, (-b * x + a * y) / det + live.off.y]; };
      const h = CROP / 2;
      return [[cx - h, cy - h], [cx + h, cy - h], [cx + h, cy + h], [cx - h, cy + h]].map(inv);
    },
  };
}
export { similarity };
