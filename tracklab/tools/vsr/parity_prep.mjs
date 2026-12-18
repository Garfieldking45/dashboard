// Parity check: prep.js mouth patches vs the Python/OpenCV reference from parity_prep.py.
import { readFileSync } from "node:fs";
import { interpolateMissing, smoothAt, cutPatch, toInput, CROP } from "../../js/lib/vsr/prep.js";
const dir = process.argv[2];
const { W, H, N, points } = JSON.parse(readFileSync(`${dir}/meta.json`, "utf8"));
const rgb = readFileSync(`${dir}/frames.u8`), ref = readFileSync(`${dir}/patches.u8`);
const filled = interpolateMissing(points);
let sumAbs = 0, maxAbs = 0, worstFrame = -1;
for (let i = 0; i < N; i++){
  const rgba = new Uint8Array(W * H * 4);
  for (let p = 0; p < W * H; p++){ for (let c = 0; c < 3; c++) rgba[p * 4 + c] = rgb[(i * W * H + p) * 3 + c]; rgba[p * 4 + 3] = 255; }
  const { patch } = cutPatch(rgba, W, H, smoothAt(filled, i));
  let fAbs = 0;
  for (let k = 0; k < CROP * CROP; k++){ const d = Math.abs(patch[k] - ref[i * CROP * CROP + k]); fAbs += d; if (d > maxAbs) maxAbs = d; }
  sumAbs += fAbs; if (fAbs / (CROP * CROP) > (worstFrame < 0 ? 0 : 0)) worstFrame = i;
  if (i === 0){ const x = toInput(patch); console.log(`model input check: ${x.length} values, first ${x[0].toFixed(3)}`); }
}
const mean = sumAbs / (N * CROP * CROP);
console.log(`${N} frames: mean |difference| ${mean.toFixed(3)} gray levels (of 255), max ${maxAbs}`);
process.exit(mean < 1.0 ? 0 : 1);
