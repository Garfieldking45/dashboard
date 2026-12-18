// Lip Reader 2.0 inference worker: runs the VSR model with ONNX Runtime Web off the main thread.
// Messages in:  { type:"load", encoder:ArrayBuffer, decoder:ArrayBuffer, tokens:string[], prefer:"auto"|"wasm" }
//               { type:"recognize", id, patches:Uint8Array (n x 96 x 96), n, final:boolean, beam }
//               { type:"reset" }
// Messages out: { type:"loaded", ep, threads, ms, ortVersion } | { type:"result", id, final, text, ... }
//               { type:"error", id?, stage, message }
import { beamSearch, detokenize } from "./decode.js";
import { toInput, CROP, INPUT } from "./prep.js";

const ORT_VERSION = "1.31.1";
// Limits baked into the exported model's positional tables (tools/vsr/export_onnx.py defaults).
export const MAX_FRAMES = 1500, MAX_TOKENS = 400;
const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
let ort = null, enc = null, dec = null, tokens = null, ep = "", odim = 0;
let busy = false, pendingPartial = null;
const finals = [];
let latestPartialId = -1, generation = 0;

// The WebGPU build of ONNX Runtime needs a 7 MB (compressed) WebAssembly file, the CPU-only build 4 MB,
// so the WebGPU build is only downloaded when this device actually has a WebGPU adapter.
async function hasWebGPU(){
  try{ return !!(await navigator.gpu?.requestAdapter()); }catch{ return false; }
}

async function load(msg){
  const t0 = performance.now();
  const gpu = msg.prefer !== "wasm" && await hasWebGPU();
  ort ??= await import(`${ORT_BASE}${gpu ? "ort.webgpu.min.mjs" : "ort.wasm.min.mjs"}`);
  ort.env.wasm.wasmPaths = ORT_BASE;
  // Threads need a cross-origin isolated page (SharedArrayBuffer); GitHub Pages isn't, so this is often 1.
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  const tries = gpu ? [["webgpu", "wasm"], ["wasm"]] : [["wasm"]];
  let lastErr;
  for (const eps of tries){
    try{
      await release();
      enc = await ort.InferenceSession.create(new Uint8Array(msg.encoder), { executionProviders:eps, graphOptimizationLevel:"all" });
      dec = await ort.InferenceSession.create(new Uint8Array(msg.decoder), { executionProviders:eps, graphOptimizationLevel:"all" });
      ep = eps[0];
      break;
    }catch(e){ lastErr = e; enc = dec = null; }
  }
  if (!enc) throw lastErr || new Error("No runtime could load the model");
  if (!enc.inputNames.includes("video") || !dec.inputNames.includes("ys")) throw new Error("These files aren't the Lip Reader encoder and decoder.");
  tokens = msg.tokens; odim = tokens.length;
  return { ep, threads:ort.env.wasm.numThreads, ms:performance.now() - t0, ortVersion:ORT_VERSION };
}

async function release(){ try{ await enc?.release(); await dec?.release(); }catch{} enc = dec = null; }

async function recognize(job){
  const { id, patches, n, final, beam = 10 } = job;
  if (n > MAX_FRAMES) throw new Error(`That's ${(n / 25).toFixed(0)} s in one go; the model reads at most ${MAX_FRAMES / 25} s at a time.`);
  const gen = generation;
  const video = new Float32Array(n * INPUT * INPUT);
  for (let i = 0; i < n; i++) toInput(patches.subarray(i * CROP * CROP, (i + 1) * CROP * CROP), video.subarray(i * INPUT * INPUT, (i + 1) * INPUT * INPUT));
  const t0 = performance.now();
  const out = await enc.run({ video:new ort.Tensor("float32", video, [1, 1, n, INPUT, INPUT]) });
  const encData = await out.enc.getData(), ctc = await out.ctc_logp.getData();
  const T = out.enc.dims[1], D = out.enc.dims[2];
  out.enc.dispose(); out.ctc_logp.dispose();
  const t1 = performance.now();
  let steps = 0;
  const decodeStep = async yseqs => {
    steps++;
    const B = yseqs.length, L = yseqs[0].length;
    const mem = new Float32Array(B * encData.length);
    for (let b = 0; b < B; b++) mem.set(encData, b * encData.length);
    const r = await dec.run({ ys:new ort.Tensor("int64", BigInt64Array.from(yseqs.flat(), BigInt), [B, L]), memory:new ort.Tensor("float32", mem, [B, T, D]) });
    const logp = await r.logp.getData(); r.logp.dispose();
    return logp;
  };
  // A partial read is dropped as soon as a newer one or a final read is waiting.
  const shouldStop = () => gen !== generation || (!final && (latestPartialId !== id || finals.length > 0));
  const hyps = await beamSearch({ ctc, T, odim, decodeStep, beam, shouldStop, maxlen:Math.min(T, MAX_TOKENS - 1) });
  if (!hyps.length && shouldStop()) return null;
  const best = hyps[0];
  return { id, final, frames:n, text:best ? detokenize(best.yseq, tokens, odim - 1) : "", score:best?.score ?? null,
    tokens:best ? best.yseq.length - 2 : 0, encMs:t1 - t0, decMs:performance.now() - t1, steps };
}

async function pump(){
  if (busy || !enc) return;
  const job = finals.shift() || pendingPartial;
  if (!job) return;
  if (job === pendingPartial) pendingPartial = null;
  busy = true;
  try{
    const r = await recognize(job);
    if (r) postMessage({ type:"result", ...r });
    else postMessage({ type:"skipped", id:job.id, final:job.final });
  }catch(e){
    postMessage({ type:"error", id:job.id, final:job.final, stage:"inference", message:String(e?.message || e) });
  }finally{ busy = false; pump(); }
}

self.onmessage = async ({ data:m }) => {
  if (m.type === "load"){
    try{ postMessage({ type:"loaded", ...(await load(m)) }); }
    catch(e){ postMessage({ type:"error", stage:"load", message:String(e?.message || e) }); }
  } else if (m.type === "recognize"){
    if (m.final) finals.push(m); else { pendingPartial = m; latestPartialId = m.id; }
    pump();
  } else if (m.type === "reset"){
    generation++; finals.length = 0; pendingPartial = null; latestPartialId = -1;
  } else if (m.type === "dispose"){
    generation++; finals.length = 0; pendingPartial = null;
    await release(); close();
  }
};
