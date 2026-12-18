// Lip Reader 2.0 inference worker: runs the VSR model with ONNX Runtime Web off the main thread.
// Messages in:  { type:"load", encoder:ArrayBuffer, decoder:ArrayBuffer, tokenLists:string[][], prefer:"auto"|"wasm" }
//               { type:"recognize", id, patches:Uint8Array (n x 96 x 96), n, final:boolean, beam }
//               { type:"reset" } | { type:"dispose" }
// Messages out: { type:"loaded", ep, threads, ms, ortVersion, odim } | { type:"result", id, final, text, ... }
//               { type:"skipped", id } | { type:"error", id?, stage, message }
import { probeModel, createRunner } from "./runner.js";
import { toInput, CROP, INPUT } from "./prep.js";

const ORT_VERSION = "1.31.1";
const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
// Limits baked into the exported model's positional tables (tools/vsr/export_onnx.py defaults).
const MAX_FRAMES = 1500, MAX_TOKENS = 1500;
let ort = null, enc = null, dec = null, runner = null, ep = "";
let busy = false, pendingPartial = null, latestPartialId = -1, generation = 0;
const finals = [];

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
  let lastErr;
  for (const eps of gpu ? [["webgpu", "wasm"], ["wasm"]] : [["wasm"]]){
    try{
      await release();
      enc = await ort.InferenceSession.create(new Uint8Array(msg.encoder), { executionProviders:eps, graphOptimizationLevel:"all" });
      dec = await ort.InferenceSession.create(new Uint8Array(msg.decoder), { executionProviders:eps, graphOptimizationLevel:"all" });
      const info = await probeModel(ort, enc, dec, msg.tokenLists);
      runner = createRunner(ort, enc, dec, info);
      ep = eps[0];
      return { ep, threads:ort.env.wasm.numThreads, ms:performance.now() - t0, ortVersion:ORT_VERSION, odim:info.odim };
    }catch(e){ lastErr = e; if (/aren't the Lip Reader|word list/.test(e?.message)) break; }   // wrong files: no point retrying on CPU
  }
  await release();
  throw lastErr || new Error("No runtime could load the model");
}

async function release(){ try{ await enc?.release(); await dec?.release(); }catch{} enc = dec = runner = null; }

async function recognize(job){
  const { id, patches, n, final, beam = 10 } = job;
  if (n > MAX_FRAMES) throw new Error(`That's ${(n / 25).toFixed(0)} s in one go; the model reads at most ${MAX_FRAMES / 25} s at a time.`);
  const gen = generation;
  const video = new Float32Array(n * INPUT * INPUT);
  for (let i = 0; i < n; i++) toInput(patches.subarray(i * CROP * CROP, (i + 1) * CROP * CROP), video.subarray(i * INPUT * INPUT, (i + 1) * INPUT * INPUT));
  // A partial read is dropped as soon as a newer one or a final read is waiting.
  const shouldStop = () => gen !== generation || (!final && (latestPartialId !== id || finals.length > 0));
  const r = await runner.read(video, n, { beam, maxTokens:MAX_TOKENS, shouldStop });
  if (!r) return null;
  const { yseq, ...rest } = r;
  return { id, final, ...rest };
}

async function pump(){
  if (busy || !runner) return;
  const job = finals.shift() || pendingPartial;
  if (!job) return;
  if (job === pendingPartial) pendingPartial = null;
  busy = true;
  try{
    const r = await recognize(job);
    postMessage(r ? { type:"result", ...r } : { type:"skipped", id:job.id, final:job.final });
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
