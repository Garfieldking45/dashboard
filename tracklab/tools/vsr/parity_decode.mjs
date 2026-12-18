// Parity check: the app's full model path (runner.js: ONNX encoder, cached ONNX decoder, JavaScript beam
// search) vs ESPnet's BatchBeamSearch in PyTorch, on the same inputs (from ref_decode.py).
// Usage: node parity_decode.mjs <ref_dir> <dir with encoder/decoder .onnx> [path to onnxruntime-web node build]
import { readFileSync, existsSync } from "node:fs";
import { probeModel, createRunner } from "../../js/lib/vsr/runner.js";
const [refDir, modelDir, ortPath = "onnxruntime-web"] = process.argv.slice(2);
const ort = await import(ortPath);
ort.env.wasm.numThreads = 2;
const pick = (...names) => names.map(n => `${modelDir}/${n}`).find(existsSync);
const enc = await ort.InferenceSession.create(readFileSync(pick("lrs3-vsr-encoder.onnx", "encoder.onnx")));
const dec = await ort.InferenceSession.create(readFileSync(pick("lrs3-vsr-decoder.onnx", "decoder.onnx")));
const { tokens, cases } = JSON.parse(readFileSync(`${refDir}/cases.json`, "utf8"));
const run = createRunner(ort, enc, dec, await probeModel(ort, enc, dec, [tokens]));
const f32 = p => { const b = readFileSync(p); return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4); };
let fails = 0;
for (const [k, c] of cases.entries()){
  const t = performance.now();
  const best = await run.read(f32(`${refDir}/video${k}.bin`), c.T, { beam:c.beam });
  const same = best.yseq.length === c.yseq.length && best.yseq.every((v, i) => v === c.yseq[i]);
  const dScore = Math.abs(best.score - c.score);
  if (!same || dScore > 1e-2) fails++;
  console.log(`case ${k} (T=${c.T}, beam ${c.beam}): tokens ${same ? "identical" : "DIFFERENT"} (${best.yseq.length} vs ${c.yseq.length}), score ${best.score.toFixed(4)} vs ESPnet ${c.score.toFixed(4)} (diff ${dScore.toExponential(1)}), ${(performance.now() - t).toFixed(0)} ms`);
}
console.log(fails ? `${fails} case(s) differ` : "all cases match ESPnet");
process.exit(fails ? 1 : 0);
