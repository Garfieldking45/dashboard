// Splits a stream of video frames (25 fps) into utterances from lip motion, for continuous reading.
// Segments never overlap, so the same words can't be read twice; a long run is cut at maxFrames and
// the next segment starts at the following frame.

/** Lip motion for one frame: change in lip shape since the last frame, scaled by eye distance so
 *  distance from the camera doesn't matter. lm: face-mesh landmarks (0..1). */
const PAIRS = [[61, 291], [0, 17], [13, 14], [78, 308], [37, 84], [267, 314], [82, 87], [312, 317]];
export function lipShape(lm, W, H){
  const d = (a, b) => Math.hypot((lm[a].x - lm[b].x) * W, (lm[a].y - lm[b].y) * H);
  const eye = d(33, 263) || 1;
  return PAIRS.map(([a, b]) => d(a, b) / eye);
}

export function createSegmenter({ threshold = 0.03, startFrames = 3, endFrames = 20, preRoll = 8, maxFrames = 300, minFrames = 12 } = {}){
  let prev = null, energy = 0, above = 0, below = 0, speaking = false, length = 0;
  return {
    get speaking(){ return speaking; },
    get energy(){ return energy; },
    /** Feed one frame's lip shape (or null when there's no face). Returns the decision for this frame:
     *  "start" (with how many earlier frames to include), "end" (with how many final still frames to drop),
     *  "cut" (segment hit maxFrames; this frame starts the next one), or null. */
    feed(shape){
      if (shape && prev){ let e = 0; for (let i = 0; i < shape.length; i++) e += Math.abs(shape[i] - prev[i]); energy = energy * 0.6 + e * 0.4; }
      else if (!shape) energy *= 0.6;
      prev = shape;
      if (!speaking){
        above = energy > threshold ? above + 1 : 0;
        if (above >= startFrames){ speaking = true; below = 0; length = preRoll + 1; return { event:"start", include:preRoll }; }
        return null;
      }
      length++;
      below = energy < threshold * 0.6 ? below + 1 : 0;
      if (below >= endFrames){
        speaking = false; above = 0;
        const drop = Math.max(0, below - 6);                    // keep about a quarter second of stillness
        const kept = length - drop;
        return kept >= minFrames ? { event:"end", drop } : { event:"discard" };
      }
      if (length >= maxFrames){ length = 1; return { event:"cut" }; }
      return null;
    },
    /** Force the current segment to end (Stop button). */
    flush(){ const was = speaking; speaking = false; above = below = 0; return was && length >= minFrames ? { event:"end", drop:0 } : was ? { event:"discard" } : null; },
    reset(){ prev = null; energy = 0; above = below = 0; speaking = false; length = 0; },
  };
}
