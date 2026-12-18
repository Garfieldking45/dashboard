// Lip Reader 2.0 engine (main thread side): finds the model, starts the inference worker, and turns
// recognize() calls into promises. The model comes from, in order: this browser's saved copy (IndexedDB),
// files hosted next to Tracklab (models/vsr/manifest.json, only if you choose to host them), or files you
// pick. Video never leaves the device; the worker only sees 96x96 grayscale mouth patches.

export const MODEL_INFO = {
  name:"VSR for Multiple Languages, LRS3 visual-only",
  paper:"Ma, Petridis, Pantic (2022), Visual Speech Recognition for Multiple Languages in the Wild",
  source:"https://github.com/mpc001/Visual_Speech_Recognition_for_Multiple_Languages",
  license:"Code BSD-style; weights trained on LRS3 (TED, CC BY-NC-ND) and BBC data: research and private study only, no commercial use.",
  detail:"Character-level model (letters, digits, apostrophe), 52.5M parameters, weights stored as float16.",
  files:{ encoder:"lrs3-vsr-encoder.onnx", decoder:"lrs3-vsr-decoder.onnx" },
};
const BASE = new URL("../../../models/vsr/", import.meta.url);
// Set to true after putting the model files and a manifest.json in models/vsr/ (see docs/lipreader2.md).
// Off by default: the weights' license limits redistribution, and checking for files that aren't there
// would log a 404 on every visit.
export const HOSTED_MODEL = false;
const DB = "tracklab-vsr", STORE = "files";

/* ---------- IndexedDB cache ---------- */
function idb(){
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function cacheOp(mode, fn){
  const db = await idb();
  try{
    return await new Promise((res, rej) => {
      const tx = db.transaction(STORE, mode), st = tx.objectStore(STORE), out = fn(st);
      tx.oncomplete = () => res(out?.result); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
    });
  } finally { db.close(); }
}
export const cache = {
  get:key => cacheOp("readonly", st => st.get(key)),
  put:(key, val) => cacheOp("readwrite", st => { st.put(val, key); }),
  clear:() => cacheOp("readwrite", st => { st.clear(); }),
};

// Token lists by model; the worker picks the one whose length matches the model's output size.
async function fetchTokenLists(){
  const r = await fetch(new URL("tokens.json", BASE));
  if (!r.ok) throw new Error("Couldn't load the model's token list (models/vsr/tokens.json).");
  return Object.values(await r.json());
}

async function fetchWithProgress(url, onProgress){
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url.pathname.split("/").pop()}: HTTP ${r.status}`);
  const total = Number(r.headers.get("content-length")) || 0, reader = r.body.getReader(), parts = [];
  let got = 0;
  for (;;){ const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; onProgress?.(got, total); }
  const out = new Uint8Array(got); let o = 0; for (const p of parts){ out.set(p, o); o += p.length; }
  return out.buffer;
}

/**
 * @param {{ onStatus?:(s:object)=>void }} opts
 */
export function createVsrEngine({ onStatus = () => {} } = {}){
  let worker = null, nextId = 1, info = null;
  const waiting = new Map();
  const status = s => onStatus(s);

  function startWorker(){
    worker = new Worker(new URL("./worker.js", import.meta.url), { type:"module" });
    worker.onmessage = ({ data:m }) => {
      if (m.type === "loaded" || (m.type === "error" && m.stage === "load")){ waiting.get("load")?.[m.type === "loaded" ? "res" : "rej"](m.type === "loaded" ? m : new Error(m.message)); waiting.delete("load"); return; }
      const w = waiting.get(m.id); if (!w) return;
      waiting.delete(m.id);
      if (m.type === "result") w.res(m);
      else if (m.type === "skipped") w.res(null);
      else w.rej(Object.assign(new Error(m.message), { stage:m.stage }));
    };
    worker.onerror = e => { status({ state:"error", message:`Model worker failed: ${e.message || "unknown error"}` }); for (const [, w] of waiting) w.rej(new Error("worker failed")); waiting.clear(); };
  }

  async function boot(files, from, sizes){
    status({ state:"starting", message:"Starting the model…" });
    worker?.terminate(); startWorker();
    const tokenLists = await fetchTokenLists();
    const done = new Promise((res, rej) => waiting.set("load", { res, rej }));
    worker.postMessage({ type:"load", encoder:files.encoder, decoder:files.decoder, tokenLists }, [files.encoder, files.decoder]);
    const m = await done;
    info = { ...MODEL_INFO, ep:m.ep, threads:m.threads, loadMs:m.ms, ortVersion:m.ortVersion, from, sizes };
    status({ state:"ready", info });
    return info;
  }

  return {
    get info(){ return info; },
    get ready(){ return !!info; },
    /** Load from this browser's saved copy or from hosted files. Resolves false if neither exists. */
    async loadSaved(){
      status({ state:"checking", message:"Looking for a saved copy of the model…" });
      try{
        const [e, d] = await Promise.all([cache.get("encoder"), cache.get("decoder")]);
        if (e && d) return boot({ encoder:e, decoder:d }, "saved in this browser", { encoder:e.byteLength, decoder:d.byteLength });
      }catch{ /* private mode or storage blocked: fall through */ }
      if (!HOSTED_MODEL) return false;
      try{
        const r = await fetch(new URL("manifest.json", BASE), { cache:"no-cache" });
        if (!r.ok) return false;
        const man = await r.json();
        const sizes = {}, files = {};
        for (const part of ["encoder", "decoder"]){
          files[part] = await fetchWithProgress(new URL(man[part], BASE), (got, total) =>
            status({ state:"downloading", part, got, total, message:`Downloading the model (${part}) ${(got / 1e6).toFixed(0)}${total ? ` of ${(total / 1e6).toFixed(0)}` : ""} MB` }));
          sizes[part] = files[part].byteLength;
        }
        try{ await cache.put("encoder", files.encoder.slice(0)); await cache.put("decoder", files.decoder.slice(0)); }catch{}
        return boot(files, "hosted with Tracklab", sizes);
      }catch(e){ if (e instanceof SyntaxError) return false; throw e; }
    },
    /** Load from files the user picked (a FileList or array of File). Saves them for next time. */
    async loadFiles(list){
      const arr = [...list];
      const pick = re => arr.find(f => re.test(f.name));
      const ef = pick(/encoder.*\.onnx$/i), df = pick(/decoder.*\.onnx$/i);
      if (!ef || !df) throw new Error("Pick both files: the encoder .onnx and the decoder .onnx.");
      status({ state:"reading", message:"Reading the model files…" });
      const files = { encoder:await ef.arrayBuffer(), decoder:await df.arrayBuffer() };
      const sizes = { encoder:files.encoder.byteLength, decoder:files.decoder.byteLength };
      let saved = false;
      try{ await cache.put("encoder", files.encoder.slice(0)); await cache.put("decoder", files.decoder.slice(0)); saved = true; navigator.storage?.persist?.(); }catch{}
      const i = await boot(files, saved ? "your files (saved for next time)" : "your files (couldn't save in this browser)", sizes);
      return i;
    },
    async forget(){ try{ await cache.clear(); }catch{} },
    /** Recognize n mouth patches (Uint8Array n*96*96). Partial reads can be skipped (resolve null). */
    recognize(patches, n, { final = true, beam = 10 } = {}){
      if (!worker || !info) return Promise.reject(new Error("The model isn't loaded."));
      const id = nextId++;
      const copy = patches.slice(0, n * 96 * 96);
      return new Promise((res, rej) => {
        waiting.set(id, { res, rej });
        worker.postMessage({ type:"recognize", id, patches:copy, n, final, beam }, [copy.buffer]);
      });
    },
    /** Drop queued work (the current run finishes and is discarded). */
    reset(){ worker?.postMessage({ type:"reset" }); for (const [k, w] of waiting) if (k !== "load") w.res(null); for (const k of [...waiting.keys()]) if (k !== "load") waiting.delete(k); },
    dispose(){ worker?.postMessage({ type:"dispose" }); worker = null; info = null; waiting.clear(); },
  };
}
