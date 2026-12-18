// Mouth region preprocessing for the VSR model, ported from the model repo's MediaPipe pipeline
// (Visual_Speech_Recognition_for_Multiple_Languages, pipelines/detectors/mediapipe/video_process.py and
// pipelines/data/transforms.py). Every constant below comes from that code:
//   4 stable points (right eye, left eye, nose, mouth) per frame, missing frames linearly interpolated,
//   points smoothed over +/-6 frames (window_margin 12) keeping the current frame's centroid,
//   a similarity transform onto the mean face's points (256x256 reference),
//   a 96x96 grayscale patch around the transformed mouth point (cv2 bilinear, black border),
//   then center crop 88x88, /255, normalize with mean 0.421 and std 0.165. Video at 25 fps.
// Differences, kept on purpose and documented: the four points come from the face mesh instead of the
// face detector's keypoints (the mean-face points are averages of 68-point landmarks, which the mesh can
// match more closely), and the transform is a least-squares fit instead of cv2's LMEDS (identical for
// clean points, all four points are inliers in normal use).

export const FPS = 25;
export const CROP = 96, INPUT = 88, MEAN = 0.421, STD = 0.165, HALF_WINDOW = 6;
// Mean face (20words_mean_face.npy): means of 68-point groups 36-41, 42-47, 31-35 and 48-67.
export const REF = [[102.0739, 94.2723], [156.3613, 93.5782], [129.0037, 135.9034], [129.3134, 157.823]];

// Face mesh indices matching those 68-point groups. "Right" is the subject's right eye, which is on the
// left of an unmirrored camera picture, as in the 68-point convention.
export const MESH = {
  rightEye:[33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
  leftEye:[263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466],
  noseBase:[2, 97, 98, 326, 327],
  mouth:[61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146,
         78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95],
};

/** Four stable points in pixels from face-mesh landmarks (normalized 0..1). */
export function stablePoints(lm, W, H){
  const mean = idx => { let x = 0, y = 0; for (const i of idx){ x += lm[i].x; y += lm[i].y; } return [x / idx.length * W, y / idx.length * H]; };
  return [mean(MESH.rightEye), mean(MESH.leftEye), mean(MESH.noseBase), mean(MESH.mouth)];
}

/** Fill frames without a face (null) by linear interpolation; ends copy the nearest detected frame.
 *  Returns null if no frame has a face. */
export function interpolateMissing(points){
  const valid = points.map((p, i) => (p ? i : -1)).filter(i => i >= 0);
  if (!valid.length) return null;
  const out = points.slice();
  for (let k = 1; k < valid.length; k++){
    const a = valid[k - 1], b = valid[k];
    for (let i = a + 1; i < b; i++){
      const f = (i - a) / (b - a);
      out[i] = out[a].map((pa, j) => [pa[0] + f * (out[b][j][0] - pa[0]), pa[1] + f * (out[b][j][1] - pa[1])]);
    }
  }
  for (let i = 0; i < valid[0]; i++) out[i] = out[valid[0]];
  for (let i = valid[valid.length - 1] + 1; i < out.length; i++) out[i] = out[valid[valid.length - 1]];
  return out;
}

/** Smoothed points for frame i: mean over +/-m frames (m shrinks at the ends), shifted so the centroid
 *  matches frame i's own centroid. */
export function smoothAt(points, i, half = HALF_WINDOW){
  const m = Math.min(half, i, points.length - 1 - i);
  const k = points[i].length, s = Array.from({ length:k }, () => [0, 0]);
  for (let f = i - m; f <= i + m; f++) for (let j = 0; j < k; j++){ s[j][0] += points[f][j][0]; s[j][1] += points[f][j][1]; }
  const n = 2 * m + 1;
  let cx = 0, cy = 0, ox = 0, oy = 0;
  for (let j = 0; j < k; j++){ s[j][0] /= n; s[j][1] /= n; cx += s[j][0]; cy += s[j][1]; ox += points[i][j][0]; oy += points[i][j][1]; }
  const dx = (ox - cx) / k, dy = (oy - cy) / k;
  return s.map(([x, y]) => [x + dx, y + dy]);
}

/** Least-squares similarity transform (rotation, uniform scale, translation) mapping src onto dst.
 *  Returns [a, -b, tx, b, a, ty], i.e. x' = a*x - b*y + tx, y' = b*x + a*y + ty (a 2x3 matrix). */
export function similarity(src, dst){
  const n = src.length;
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++){ sx += src[i][0]; sy += src[i][1]; dx += dst[i][0]; dy += dst[i][1]; }
  sx /= n; sy /= n; dx /= n; dy /= n;
  let num_a = 0, num_b = 0, den = 0;
  for (let i = 0; i < n; i++){
    const px = src[i][0] - sx, py = src[i][1] - sy, qx = dst[i][0] - dx, qy = dst[i][1] - dy;
    num_a += px * qx + py * qy; num_b += px * qy - py * qx; den += px * px + py * py;
  }
  const a = num_a / den, b = num_b / den;
  return [a, -b, dx - (a * sx - b * sy), b, a, dy - (b * sx + a * sy)];
}
export const applyM = (M, [x, y]) => [M[0] * x + M[1] * y + M[2], M[3] * x + M[4] * y + M[5]];

/** cv2.COLOR_RGB2GRAY on 8-bit values (fixed point, as OpenCV computes it). */
export const gray8 = (r, g, b) => (r * 4899 + g * 9617 + b * 1868 + 8192) >> 14;

/**
 * Cut the 96x96 grayscale mouth patch from an RGBA frame, as warpAffine + cut_patch do.
 * @param {Uint8ClampedArray|Uint8Array} rgba frame pixels (W*H*4)
 * @param {number[][]} pts smoothed stable points (pixels)
 * @returns {{patch:Uint8Array, M:number[], outside:number}} outside = share of patch pixels taken from outside the frame
 */
export function cutPatch(rgba, W, H, pts){
  const M = similarity(pts, REF);
  const [cx, cy] = applyM(M, pts[3]);
  const x0 = Math.round(cx - CROP / 2), y0 = Math.round(cy - CROP / 2);
  // inverse of the similarity: src = R^-1 (dst - t) / s
  const a = M[0], b = M[3], det = a * a + b * b;
  const ia = a / det, ib = b / det, tx = M[2], ty = M[5];
  const patch = new Uint8Array(CROP * CROP);
  let outside = 0;
  const px = (x, y) => (x < 0 || y < 0 || x >= W || y >= H) ? 0 : (k => gray8(rgba[k], rgba[k + 1], rgba[k + 2]))((y * W + x) * 4);
  for (let v = 0; v < CROP; v++){
    for (let u = 0; u < CROP; u++){
      const X = x0 + u - tx, Y = y0 + v - ty;
      const sxp = ia * X + ib * Y, syp = -ib * X + ia * Y;    // R^-1 / s applied to (X, Y)
      const fx0 = Math.floor(sxp), fy0 = Math.floor(syp), fx = sxp - fx0, fy = syp - fy0;
      if (fx0 < 0 || fy0 < 0 || fx0 + 1 >= W || fy0 + 1 >= H) outside++;
      const val = (1 - fy) * ((1 - fx) * px(fx0, fy0) + fx * px(fx0 + 1, fy0)) + fy * ((1 - fx) * px(fx0, fy0 + 1) + fx * px(fx0 + 1, fy0 + 1));
      patch[v * CROP + u] = Math.min(255, Math.max(0, Math.round(val)));
    }
  }
  return { patch, M, outside:outside / (CROP * CROP) };
}

/** Center crop 88x88 of a 96x96 patch, scaled and normalized like the training transform. */
export function toInput(patch, out = new Float32Array(INPUT * INPUT)){
  const o = (CROP - INPUT) / 2;
  for (let y = 0; y < INPUT; y++) for (let x = 0; x < INPUT; x++)
    out[y * INPUT + x] = (patch[(y + o) * CROP + x + o] / 255 - MEAN) / STD;
  return out;
}

/** Picks frames at 25 fps from a camera running at its own rate (usually 30), from frame timestamps
 *  in seconds. Returns true for frames to keep. */
export function createSampler(fps = FPS){
  let next = null;
  const step = 1 / fps;
  return {
    accept(t){
      if (next === null || t - next > 2 * step) next = t;     // start, or catch up after a stall
      if (t + step / 2 < next) return false;
      next += step;
      return true;
    },
    reset(){ next = null; },
  };
}

/** Simple, explainable picture checks on a 96x96 patch and the stable points. */
export function quality(patch, pts, outside){
  let s = 0, s2 = 0;
  for (let i = 0; i < patch.length; i++){ s += patch[i]; s2 += patch[i] * patch[i]; }
  const mean = s / patch.length, sd = Math.sqrt(Math.max(0, s2 / patch.length - mean * mean));
  const eye = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
  // Head turn: the nose sits off the line between the eyes' midpoint and the mouth when the head turns.
  const mx = (pts[0][0] + pts[1][0]) / 2, my = (pts[0][1] + pts[1][1]) / 2;
  const ax = pts[3][0] - mx, ay = pts[3][1] - my, len = Math.hypot(ax, ay) || 1;
  const turn = Math.abs(((pts[2][0] - mx) * ay - (pts[2][1] - my) * ax) / len) / (eye || 1);
  return { mean, sd, eye, turn, outside };
}

// Thresholds for the warnings. The mean face has 54 px between the eyes and the model sees the mouth at
// that scale, so a smaller face is upscaled (blurry) before the model sees it.
export const LIMITS = { eyeTooSmall:40, eyeMin:22, dark:45, bright:225, flat:10, turn:0.18, outside:0.02 };

export function warnings(q){
  const w = [];
  if (q.eye < LIMITS.eyeTooSmall) w.push({ id:"small", text:"Face is small in the picture. Move closer." });
  if (q.outside > LIMITS.outside) w.push({ id:"edge", text:"Mouth is near the edge of the picture." });
  if (q.mean < LIMITS.dark) w.push({ id:"dark", text:"Too dark around the mouth. Add light in front of you." });
  else if (q.mean > LIMITS.bright) w.push({ id:"bright", text:"Too bright around the mouth." });
  else if (q.sd < LIMITS.flat) w.push({ id:"flat", text:"Very low contrast around the mouth." });
  if (q.turn > LIMITS.turn) w.push({ id:"turn", text:"Head is turned. Face the camera." });
  return w;
}
