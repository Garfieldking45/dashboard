// Runs the app's model path (runner.js) on the patches sanity_grid.py saved and on inputs with no speech
// in them. Prints, per input: the text, whether it matches PyTorch/ESPnet, and the disagreement between the
// beam result and CTC's greedy reading that the app uses to hide made-up text (UNSURE_ABOVE, NOT_SPEECH_ABOVE).
// Usage: node selfcheck.mjs <sanity_grid out dir> <dir with lrs3-vsr-encoder/decoder.onnx> [onnxruntime-web node build] [threads]
import { readFileSync } from "node:fs";
import { toInput, CROP, INPUT } from "../../js/lib/vsr/prep.js";
import { probeModel, createRunner, UNSURE_ABOVE, NOT_SPEECH_ABOVE } from "../../js/lib/vsr/runner.js";
import { wer } from "../../js/lib/vsr/wer.js";

const [dir, modelDir, ortPath = "onnxruntime-web", threads = "2"] = process.argv.slice(2);
const ort = await import(ortPath);
ort.env.wasm.numThreads = Number(threads);
const lists = Object.values(JSON.parse(readFileSync(new URL("../../models/vsr/tokens.json", import.meta.url), "utf8")));
const enc = await ort.InferenceSession.create(readFileSync(`${modelDir}/lrs3-vsr-encoder.onnx`));
const dec = await ort.InferenceSession.create(readFileSync(`${modelDir}/lrs3-vsr-decoder.onnx`));
const run = createRunner(ort, enc, dec, await probeModel(ort, enc, dec, lists));
const SZ = CROP * CROP, N = 75 * SZ;

async function read(p){
  const n = p.length / SZ, v = new Float32Array(n * INPUT * INPUT);
  for (let i = 0; i < n; i++) toInput(p.subarray(i * SZ, (i + 1) * SZ), v.subarray(i * INPUT * INPUT, (i + 1) * INPUT * INPUT));
  return run.read(v, n, { beam:10 });
}
const verdict = r => r.notSpeech ? "hidden (no clear words)" : r.unsure ? "shown, marked unsure" : "shown";
const pct = x => `${(x * 100).toFixed(0)}%`;

const torchRes = JSON.parse(readFileSync(`${dir}/torch.json`, "utf8"));
const speech = [], none = [], enc_ = [], dec_ = [];
let same = 0, edits = 0, nref = 0;
console.log("Real mouths (GRID, Haar face points):");
for (const t of torchRes){
  const r = await read(readFileSync(`${dir}/${t.clip}.u8`)), text = r.text.toLowerCase();
  same += text === t.torch_b10.toLowerCase();
  const w = wer(t.ref, text); edits += w.edits; nref += w.n;
  speech.push(r.disagreement); enc_.push(r.encMs); dec_.push(r.decMs);
  console.log(`  ${t.clip.padEnd(12)} ${pct(r.disagreement).padStart(4)}  ${verdict(r).padEnd(24)} ${text}${text === t.torch_b10.toLowerCase() ? "" : `  (PyTorch: ${t.torch_b10.toLowerCase()})`}`);
}

let s = 7;
const rand = () => (s = (s * 16807) % 2147483647) / 2147483647;
const first = readFileSync(`${dir}/${torchRes[0].clip}.u8`), other = readFileSync(`${dir}/${torchRes.at(-1).clip}.u8`);
const order = Array.from({ length:75 }, (_, i) => i).sort(() => rand() - 0.5);
const noSpeech = [
  ["random noise", Uint8Array.from({ length:N }, () => rand() * 255)],
  ["flat gray", new Uint8Array(N).fill(110)],
  ["smooth texture", Uint8Array.from({ length:N }, (_, i) => 128 + 60 * Math.sin((i % 96) / 7 + Math.floor(i / SZ) / 9) * Math.cos(Math.floor(i / 96) % 96 / 11))],
  ["one frame held 3 s", Uint8Array.from({ length:N }, (_, i) => first[i % SZ])],
  ["frames shuffled", Uint8Array.from({ length:N }, (_, i) => other[order[Math.floor(i / SZ)] * SZ + i % SZ])],
];
console.log("No speech:");
for (const [label, p] of noSpeech){
  const r = await read(p);
  none.push(r.disagreement);
  console.log(`  ${label.padEnd(18)} ${pct(r.disagreement).padStart(4)}  ${verdict(r).padEnd(24)} ${r.text.toLowerCase()}`);
}
const med = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
console.log(`\nText == PyTorch/ESPnet on ${same}/${torchRes.length}; WER vs GRID ${(100 * edits / nref).toFixed(1)}% (${edits}/${nref} words)`);
console.log(`Disagreement: speech ${pct(Math.min(...speech))} to ${pct(Math.max(...speech))}, no speech ${pct(Math.min(...none))} to ${pct(Math.max(...none))}; app thresholds unsure > ${pct(UNSURE_ABOVE)}, hidden > ${pct(NOT_SPEECH_ABOVE)}`);
console.log(`Per 3 s clip (${threads} thread${threads === "1" ? "" : "s"}): encoder ${med(enc_).toFixed(0)} ms, decoding ${med(dec_).toFixed(0)} ms`);
