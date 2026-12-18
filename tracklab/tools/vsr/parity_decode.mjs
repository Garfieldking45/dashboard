// Parity check: the JavaScript beam search vs ESPnet's BatchBeamSearch on the same encoder/CTC outputs.
// Needs reference cases from ref_decode.py and the matching exported decoder.onnx (fp32).
// Usage: node parity_decode.mjs <ref_dir> <decoder.onnx> [path to onnxruntime-web]
import { readFileSync } from "node:fs";
import { beamSearch } from "../../js/lib/vsr/decode.js";
const [refDir, decPath, ortPath = "onnxruntime-web"] = process.argv.slice(2);
const ort = await import(ortPath);
ort.env.wasm.numThreads = 2;
const dec = await ort.InferenceSession.create(readFileSync(decPath), { executionProviders:["wasm"] });
const { odim, cases } = JSON.parse(readFileSync(`${refDir}/cases.json`, "utf8"));
const f32 = p => { const b = readFileSync(p); return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4); };
let fails = 0;
for (const [k, c] of cases.entries()){
  const ctc = f32(`${refDir}/ctc${k}.bin`), enc = f32(`${refDir}/enc${k}.bin`);
  const decodeStep = async yseqs => {
    const B = yseqs.length, L = yseqs[0].length;
    const ys = new ort.Tensor("int64", BigInt64Array.from(yseqs.flat().map(BigInt)), [B, L]);
    const mem = new Float32Array(B * enc.length); for (let b = 0; b < B; b++) mem.set(enc, b * enc.length);
    const out = await dec.run({ ys, memory:new ort.Tensor("float32", mem, [B, c.T, c.D]) });
    return out.logp.data;
  };
  const t = performance.now();
  const [best] = await beamSearch({ ctc, T:c.T, odim, decodeStep, beam:c.beam });
  const same = best && best.yseq.length === c.yseq.length && best.yseq.every((v, i) => v === c.yseq[i]);
  const dScore = best ? Math.abs(best.score - c.score) : Infinity;
  if (!same || dScore > 1e-3) fails++;
  console.log(`case ${k} (T=${c.T}, beam ${c.beam}): tokens ${same ? "identical" : "DIFFERENT"} (${best?.yseq.length} vs ${c.yseq.length}), score ${best?.score.toFixed(4)} vs ESPnet ${c.score.toFixed(4)} (diff ${dScore.toExponential(1)}), ${(performance.now() - t).toFixed(0)} ms`);
}
console.log(fails ? `${fails} case(s) differ` : "all cases match ESPnet");
process.exit(fails ? 1 : 0);
