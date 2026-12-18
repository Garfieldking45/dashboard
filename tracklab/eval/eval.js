// Lip Reader evaluation: both engines on the same clips, scored with WER/CER against reference transcripts.
// Each clip is read at 25 fps by time. Pass 1 tracks the face on every frame (points for Lip Reader 2.0,
// features for Classic); pass 2 cuts the mouth patches from the smoothed points, as the model repo does
// for a clip. Everything runs locally.
import { FilesetResolver, FaceLandmarker } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";
import { createVsrEngine } from "../js/lib/vsr/engine.js";
import { stablePoints, interpolateMissing, smoothAt, cutPatch, quality, warnings, FPS, CROP } from "../js/lib/vsr/prep.js";
import { wer, cer, aggregate, normalizeText } from "../js/lib/vsr/wer.js";
import * as L from "../js/lib/lipcore.js";

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" }[c]));
const FACE_MODEL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";

let clips = [], trainDb = null, report = null, landmarker = null, tsBase = 0;
const engine = createVsrEngine({ onStatus:renderModel });

/* ---------- model ---------- */
function renderModel(s){
  const box = $("model"), i = engine.info;
  if (s?.state === "ready" && i){
    box.innerHTML = `<p class="callout good">Loaded: ${esc(i.name)} · ONNX Runtime Web ${esc(i.ortVersion)} · ${i.ep === "webgpu" ? "WebGPU" : `WebAssembly, ${i.threads} thread${i.threads === 1 ? "" : "s"}`} · ${((i.sizes.encoder + i.sizes.decoder) / 1e6).toFixed(1)} MB · loaded in ${(i.loadMs / 1000).toFixed(1)} s</p>`;
  } else if (s?.state === "missing" || s?.state === "error"){
    box.innerHTML = `${s.state === "error" ? `<p class="callout bad">${esc(s.message)}</p>` : ""}<label class="btn primary">Pick model files<input type="file" id="pickModel" accept=".onnx" multiple hidden></label>`;
    box.querySelector("#pickModel").onchange = async e => { try{ await engine.loadFiles(e.target.files); }catch(err){ renderModel({ state:"error", message:err.message }); } };
  } else box.innerHTML = `<p class="sub">${esc(s?.message || "Loading…")}</p>`;
  updateRun();
}
engine.loadSaved().then(ok => { if (!ok) renderModel({ state:"missing" }); }).catch(e => renderModel({ state:"error", message:e.message }));

/* ---------- clips ---------- */
$("useGrid").onclick = async () => {
  const man = await (await fetch("grid/manifest.json")).json();
  clips = man.clips.map(c => ({ name:c.video, url:`grid/${c.video}`, transcript:c.transcript, condition:c.condition }));
  $("clipInfo").textContent = `${clips.length} GRID clips (${man.license}). Out of domain for the model: a repeatable check, not everyday accuracy.`;
  updateRun();
};
$("pickClips").onchange = async e => {
  const files = [...e.target.files], vids = files.filter(f => f.type.startsWith("video/") || /\.(webm|mp4|mov)$/i.test(f.name));
  const metas = new Map();
  for (const f of files.filter(f => f.name.endsWith(".json"))){ try{ const m = JSON.parse(await f.text()); metas.set(m.video || f.name.replace(/\.json$/, ""), m); }catch{} }
  const missing = [];
  clips = vids.map(v => {
    const m = metas.get(v.name) || metas.get(v.name.replace(/\.[^.]+$/, ""));
    if (!m?.transcript){ missing.push(v.name); return null; }
    return { name:v.name, url:URL.createObjectURL(v), transcript:m.transcript, condition:m.condition || "unlabeled" };
  }).filter(Boolean);
  $("clipInfo").textContent = `${clips.length} clip${clips.length === 1 ? "" : "s"} with transcripts.${missing.length ? ` Skipped (no transcript file): ${missing.join(", ")}.` : ""}`;
  updateRun();
};
$("pickTrain").onchange = async e => {
  try{ const d = JSON.parse(await e.target.files[0].text()); if (d.dim !== L.DIM || !Array.isArray(d.phrases)) throw 0; trainDb = d; $("clipInfo").textContent += ` Classic training: ${d.phrases.filter(p => p.samples.length).length} trained words.`; }
  catch{ alert("That isn't a Classic training file."); }
};
function updateRun(){ $("run").disabled = !engine.ready || !clips.length; }

/* ---------- reading a clip ---------- */
const vid = $("vid"), cv = document.createElement("canvas"), cx = cv.getContext("2d", { willReadFrequently:true });
function seek(t){
  return new Promise(res => {
    const done = () => { vid.removeEventListener("seeked", done); res(); };
    vid.addEventListener("seeked", done); vid.currentTime = t;
  });
}
async function openClip(url){
  vid.src = url;
  await new Promise((res, rej) => { vid.onloadeddata = res; vid.onerror = () => rej(new Error("This browser can't play the clip.")); });
  // Some recordings report Infinity until the end has been read once
  if (!isFinite(vid.duration)){ await seek(1e9); await seek(0); }
  cv.width = vid.videoWidth; cv.height = vid.videoHeight;
  return Math.max(1, Math.floor(vid.duration * FPS + 1e-6));
}
async function getLandmarker(){
  if (landmarker) return landmarker;
  const fs = await FilesetResolver.forVisionTasks(WASM);
  for (const delegate of ["GPU", "CPU"]){
    try{ landmarker = await FaceLandmarker.createFromOptions(fs, { baseOptions:{ modelAssetPath:FACE_MODEL, delegate }, runningMode:"VIDEO", numFaces:1, outputFaceBlendshapes:true }); return landmarker; }catch(e){ if (delegate === "CPU") throw e; }
  }
}

async function readClip(clip, onFrame){
  const n = await openClip(clip.url), W = cv.width, H = cv.height;
  const lmk = await getLandmarker();
  const pts = [], feats = [];
  let smooth = null;
  const t0 = performance.now();
  for (let k = 0; k < n; k++){                                   // pass 1: face tracking
    await seek((k + 0.5) / FPS);
    cx.drawImage(vid, 0, 0, W, H);
    const res = lmk.detectForVideo(cv, tsBase += 40);
    if (res.faceLandmarks?.length){
      pts.push(stablePoints(res.faceLandmarks[0], W, H));
      const raw = L.frameFeatures(res, W, H);
      smooth = smooth ? smooth.map((v, i) => v * 0.4 + raw[i] * 0.6) : raw;   // as the Classic reader smooths
      feats.push(smooth.slice());
    } else pts.push(null);
    onFrame(k / n / 2);
  }
  const tTrack = performance.now() - t0;
  const filled = interpolateMissing(pts);
  if (!filled) return { n, error:"No face found in any frame.", tTrack };
  const patches = new Uint8Array(n * CROP * CROP);
  let poor = 0;
  const t1 = performance.now();
  for (let k = 0; k < n; k++){                                   // pass 2: mouth patches
    await seek((k + 0.5) / FPS);
    cx.drawImage(vid, 0, 0, W, H);
    const p = smoothAt(filled, k);
    const { patch, outside } = cutPatch(cx.getImageData(0, 0, W, H).data, W, H, p);
    patches.set(patch, k * CROP * CROP);
    if (warnings(quality(patch, p, outside)).length) poor++;
    onFrame(0.5 + k / n / 2);
  }
  const tCrop = performance.now() - t1;
  return { n, patches, feats, faceFrames:pts.filter(Boolean).length, poor, tTrack, tCrop };
}

function classicRead(feats){
  if (feats.length < L.MIN_FRAMES) return "";
  const db = trainDb ? { ...trainDb, _norm:null } : { dim:L.DIM, phrases:[] };
  const scores = trainDb ? L.classify(feats, db) : null;
  const top = scores?.[0];
  if (top && top.p >= L.UNSURE_BELOW) return top.text;            // the Classic reader's own rule
  return L.guessWords(feats, db).words[0]?.text || "";
}

/* ---------- run ---------- */
$("run").onclick = async () => {
  $("run").disabled = true; $("dl").disabled = true; $("prog").hidden = false;
  const rows = [];
  try{
    for (const [ci, clip] of clips.entries()){
      const step = f => { $("prog").value = (ci + f) / clips.length; $("progText").textContent = `Clip ${ci + 1} of ${clips.length}: ${clip.name}`; };
      step(0);
      const r = await readClip(clip, step);
      const row = { clip:clip.name, condition:clip.condition, reference:normalizeText(clip.transcript), frames:r.n, seconds:r.n / FPS,
        faceFrames:r.faceFrames ?? 0, poorViewFrames:r.poor ?? 0, trackMs:r.tTrack, cropMs:r.tCrop ?? 0 };
      if (r.error){ row.error = r.error; row.vsr = row.classic = ""; }
      else {
        const v = await engine.recognize(r.patches, r.n, { final:true });
        row.vsr = normalizeText(v?.text); row.vsrCheck = v ? { disagreement:v.disagreement, flag:v.notSpeech ? "no clear words" : v.unsure ? "unsure" : "" } : null; row.encMs = v?.encMs; row.decMs = v?.decMs; row.inferMs = (v?.encMs || 0) + (v?.decMs || 0);
        row.classic = normalizeText(classicRead(r.feats));
      }
      row.vsrWer = wer(row.reference, row.vsr); row.vsrCer = cer(row.reference, row.vsr);
      row.classicWer = wer(row.reference, row.classic); row.classicCer = cer(row.reference, row.classic);
      rows.push(row);
    }
    report = buildReport(rows);
    render(report);
  }catch(e){
    $("progText").textContent = `Stopped: ${e.message}`;
  }finally{ $("run").disabled = false; $("dl").disabled = !report; $("prog").hidden = true; }
};

const med = a => { const b = a.filter(Number.isFinite).sort((x, y) => x - y); return b.length ? b[Math.floor((b.length - 1) / 2)] : null; };
const pct = (a, q) => { const b = a.filter(Number.isFinite).sort((x, y) => x - y); return b.length ? b[Math.min(b.length - 1, Math.ceil(q * b.length) - 1)] : null; };
function summarize(rows){
  const ok = rows.filter(r => !r.error);
  const frames = ok.reduce((a, r) => a + r.frames, 0), secs = frames / FPS;
  const procMs = ok.reduce((a, r) => a + r.trackMs + r.cropMs + (r.inferMs || 0), 0);
  return {
    clips:rows.length, failed:rows.length - ok.length, referenceWords:aggregate(rows.map(r => ({ w:r.vsrWer })), "w").n,
    vsr:{ wer:aggregate(rows.map(r => ({ w:r.vsrWer })), "w"), cer:aggregate(rows.map(r => ({ w:r.vsrCer })), "w") },
    classic:{ wer:aggregate(rows.map(r => ({ w:r.classicWer })), "w"), cer:aggregate(rows.map(r => ({ w:r.classicCer })), "w"), mode:trainDb ? "trained + guess" : "guess only (untrained)" },
    readMsMedian:med(ok.map(r => r.inferMs)), readMsP90:pct(ok.map(r => r.inferMs), 0.9),
    realTimeFactor:secs ? ok.reduce((a, r) => a + (r.inferMs || 0), 0) / 1000 / secs : null,
    processingFps:procMs ? frames / (procMs / 1000) : null,
  };
}
function buildReport(rows){
  const i = engine.info;
  const conds = [...new Set(rows.map(r => r.condition))];
  return {
    createdAt:new Date().toISOString(),
    environment:{ userAgent:navigator.userAgent, hardwareConcurrency:navigator.hardwareConcurrency, crossOriginIsolated:self.crossOriginIsolated },
    model:{ name:i.name, source:i.source, runtime:`ONNX Runtime Web ${i.ortVersion}`, ep:i.ep, threads:i.threads, loadMs:i.loadMs, bytes:i.sizes, decoding:"beam 10, CTC weight 0.1, length bonus 0.5, no language model" },
    classicNote:"Classic reads one word or phrase per clip; its guess mode only knows about 200 common words.",
    summary:summarize(rows),
    byCondition:Object.fromEntries(conds.map(c => [c, summarize(rows.filter(r => r.condition === c))])),
    clips:rows,
  };
}

/* ---------- results ---------- */
const P = x => (x == null ? "–" : `${(x * 100).toFixed(1)}%`);
const ms = x => (x == null ? "–" : `${(x / 1000).toFixed(2)} s`);
function sumTable(s){
  const edits = w => `${w.sub} / ${w.del} / ${w.ins}`;
  return `<table><thead><tr><th>Engine</th><th class="num">WER</th><th class="num">S / D / I</th><th class="num">CER</th><th class="num">Ref. words</th></tr></thead><tbody>
    <tr><td>Lip Reader 2.0</td><td class="num">${P(s.vsr.wer.rate)}</td><td class="num">${edits(s.vsr.wer)}</td><td class="num">${P(s.vsr.cer.rate)}</td><td class="num">${s.vsr.wer.n}</td></tr>
    <tr><td>Classic (${esc(s.classic.mode)})</td><td class="num">${P(s.classic.wer.rate)}</td><td class="num">${edits(s.classic.wer)}</td><td class="num">${P(s.classic.cer.rate)}</td><td class="num">${s.classic.wer.n}</td></tr>
  </tbody></table>
  <p class="note">Lip Reader 2.0 speed: read time median ${ms(s.readMsMedian)}, 90th percentile ${ms(s.readMsP90)}, ${s.realTimeFactor == null ? "–" : s.realTimeFactor.toFixed(2) + "×"} real time. Whole pipeline (tracking, cropping, reading): ${s.processingFps == null ? "–" : s.processingFps.toFixed(1)} frames/s. ${s.failed ? `${s.failed} clip(s) failed.` : ""}</p>`;
}
function render(r){
  $("results").hidden = false;
  $("summary").innerHTML = sumTable(r.summary);
  $("byCond").innerHTML = `<table><thead><tr><th>Condition</th><th class="num">Clips</th><th class="num">2.0 WER</th><th class="num">Classic WER</th><th class="num">2.0 CER</th></tr></thead><tbody>${
    Object.entries(r.byCondition).map(([c, s]) => `<tr><td>${esc(c)}</td><td class="num">${s.clips}</td><td class="num">${P(s.vsr.wer.rate)}</td><td class="num">${P(s.classic.wer.rate)}</td><td class="num">${P(s.vsr.cer.rate)}</td></tr>`).join("")}</tbody></table>`;
  $("perClip").innerHTML = `<table><thead><tr><th>Clip</th><th>Reference</th><th>Lip Reader 2.0</th><th class="num">WER</th><th>Classic</th><th class="num">WER</th><th class="num">Read</th></tr></thead><tbody>${
    r.clips.map(c => `<tr><td class="mono">${esc(c.clip)}</td><td>${esc(c.reference)}</td><td>${c.error ? `<span class="dim">${esc(c.error)}</span>` : (esc(c.vsr) || '<span class="dim">(nothing)</span>') + (c.vsrCheck?.flag ? ` <span class="flag" title="The app would show this line as ${esc(c.vsrCheck.flag)}; it is still scored as read">${esc(c.vsrCheck.flag)}</span>` : "")}</td><td class="num">${P(c.vsrWer.rate)}</td><td>${esc(c.classic) || '<span class="dim">(nothing)</span>'}</td><td class="num">${P(c.classicWer.rate)}</td><td class="num">${ms(c.inferMs)}</td></tr>`).join("")}</tbody></table>`;
  $("envNote").textContent = `Model loaded in ${ms(r.model.loadMs)} on ${r.model.ep === "webgpu" ? "WebGPU" : `WebAssembly (${r.model.threads} thread${r.model.threads === 1 ? "" : "s"})`}; ${r.environment.hardwareConcurrency} CPU threads reported. Decoding: ${r.model.decoding}.`;
}
$("dl").onclick = () => {
  const a = Object.assign(document.createElement("a"), { href:URL.createObjectURL(new Blob([JSON.stringify(report, null, 1)], { type:"application/json" })), download:`lipreader-eval-${report.createdAt.slice(0, 19).replace(/[:T]/g, "-")}.json` });
  document.body.append(a); a.click(); a.remove();
};
