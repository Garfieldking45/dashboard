// Lip Reader: Lip Reader 2.0 reads continuous silent speech with a pretrained visual speech recognition
// model running in this browser; Classic is the original train-your-words reader, kept as a tab.
import { createClassic } from "../lib/lipclassic.js";
import { OUTER, INNER } from "../lib/lipcore.js";
import { createVsrEngine, MODEL_INFO } from "../lib/vsr/engine.js";
import { createLiveReader } from "../lib/vsr/live.js";
import { INPUT, CROP } from "../lib/vsr/prep.js";

const TAB_KEY = "lipread.tab";
const DOCS = "https://github.com/Garfieldking45/dashboard/blob/main/tracklab/docs/lipreader2.md";
const mb = n => `${(n / 1e6).toFixed(1)} MB`;

export default function lipread(app){
  const { esc, toast } = app;
  let tab = app.store.get(TAB_KEY, "model") === "classic" ? "classic" : "model";
  const classic = createClassic(app);
  let classicMounted = false, $c, $p, engine = null, reader = null, lastPanel = 0;
  let modelState = { state:"idle" }, rec = null;
  const supported = typeof WebAssembly === "object" && "Worker" in window && "OffscreenCanvas" in window && "indexedDB" in window;

  /* ---------- model ---------- */
  function onStatus(s){ modelState = s; renderModel(); renderControls(); }
  async function loadSaved(){
    try{
      const ok = await engine.loadSaved();
      if (!ok) onStatus({ state:"missing" });
    }catch(e){ onStatus({ state:"error", message:String(e.message || e) }); }
  }
  async function loadFiles(files){
    try{ await engine.loadFiles(files); toast("Model loaded."); }
    catch(e){ onStatus({ state:"error", message:String(e.message || e) }); }
  }

  /* ---------- test clip recording (only when you press Record) ---------- */
  function startRec(){
    const types = ["video/webm;codecs=vp9", "video/webm", "video/mp4"];
    const mimeType = types.find(t => window.MediaRecorder?.isTypeSupported?.(t));
    if (!app.cam.stream || !mimeType){ toast("This browser can't record video here."); return; }
    const chunks = [], mr = new MediaRecorder(new MediaStream(app.cam.stream.getVideoTracks()), { mimeType, videoBitsPerSecond:4e6 });
    mr.ondataavailable = e => e.data.size && chunks.push(e.data);
    mr.onstop = () => { if (rec?.discard) return; rec.blob = new Blob(chunks, { type:mimeType.split(";")[0] }); rec.recording = false; renderRec(); };
    rec = { mr, t0:performance.now(), recording:true, ext:mimeType.includes("mp4") ? "mp4" : "webm" };
    mr.start(500);
    renderRec();
  }
  function stopRec(){ if (rec?.recording) rec.mr.stop(); }
  function discardRec(){ if (rec){ rec.discard = true; if (rec.recording) rec.mr.stop(); } rec = null; renderRec(); }
  function saveRec(){
    const text = $c("#recText").value.trim();
    if (!text){ toast("Type the exact words you mouthed."); return; }
    if (!$c("#recConsent").checked){ toast("Confirm that everyone in the clip agreed to be recorded."); return; }
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    const base = `lipread-test-${stamp}`;
    const meta = { transcript:text, condition:$c("#recCond").value, recordedAt:new Date().toISOString(), durationSec:+((rec.dur || 0) / 1000).toFixed(2),
      width:app.canvas.width, height:app.canvas.height, video:`${base}.${rec.ext}`, consent:"Everyone in this clip agreed to be recorded for testing." };
    download(rec.blob, `${base}.${rec.ext}`);
    download(new Blob([JSON.stringify(meta, null, 2)], { type:"application/json" }), `${base}.json`);
    toast("Saved to your device: the clip and its transcript.");
    rec = null; renderRec();
  }
  function download(blob, name){
    const a = Object.assign(document.createElement("a"), { href:URL.createObjectURL(blob), download:name });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  /* ---------- per frame ---------- */
  function frame(){
    const res = app.run("face");
    if (tab === "classic"){ classic.frame(res); return; }
    const { ctx, canvas } = app;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    reader.frame(res);
    const lm = res?.faceLandmarks?.[0];
    if (lm) drawOverlay(lm);
    if (rec?.recording){ rec.dur = performance.now() - rec.t0; app.setTag(`● Recording test clip ${fmtSecs(rec.dur / 1000)}`, true); }
    else if (!lm) app.setTag("No face found", true);
    else app.setTag(reader.speaking ? "Reading your lips" : reader.running ? "Watching" : "Face found");
    const now = performance.now();
    if (now - lastPanel > 120){ lastPanel = now; renderLive(); }
  }
  const fmtSecs = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  function drawOverlay(lm){
    const { ctx, canvas } = app, w = canvas.width, h = canvas.height;
    const hot = reader.speaking;
    ctx.lineWidth = Math.max(2, w / 320);
    ctx.strokeStyle = hot ? "#ff6a4d" : "rgba(255,255,255,.85)";
    for (const loop of [OUTER, INNER]){
      ctx.beginPath();
      loop.forEach((i, k) => { const x = app.vx(lm[i].x * w), y = lm[i].y * h; k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.closePath(); ctx.stroke();
    }
    const fp = reader.footprint();
    if (fp){
      ctx.setLineDash([6, 5]); ctx.lineWidth = Math.max(1.5, w / 480);
      ctx.strokeStyle = hot ? "rgba(255,106,77,.9)" : "rgba(255,255,255,.55)";
      ctx.beginPath(); fp.forEach(([x, y], k) => (k ? ctx.lineTo(app.vx(x), y) : ctx.moveTo(app.vx(x), y))); ctx.closePath(); ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  /* ---------- rendering ---------- */
  function renderControls(){
    if (!$c) return;
    const ready = engine?.ready, run = reader?.running;
    const s = $c("#startBtn");
    s.disabled = !ready && !run;
    s.textContent = run ? "Stop" : "Start reading";
    s.classList.toggle("primary", !run);
    $c("#recBtn").textContent = rec?.recording ? "Stop recording" : "Record test clip";
    $c("#recBtn").setAttribute("aria-pressed", !!rec?.recording);
    $c("#recBtn").disabled = !!rec && !rec.recording;
  }
  function renderRec(){
    if (!$c) return;
    const form = $c("#recForm");
    form.hidden = !rec || rec.recording || !rec.blob;
    if (!form.hidden){ $c("#recText").value = ""; $c("#recConsent").checked = false; $c("#recInfo").textContent = `${fmtSecs((rec.dur || 0) / 1000)} recorded. Nothing has been saved or sent anywhere yet.`; $c("#recText").focus(); }
    renderControls();
  }
  function renderLive(){
    if (!$p || tab !== "model") return;
    const lines = reader.lines;
    const tx = $p("#tx");
    const html = lines.map(l => {
      if (l.error) return `<div class="ln err">Couldn't read that part: ${esc(l.error)}</div>`;
      if (l.empty) return `<div class="ln dim" title="The model's two readings disagreed, so this probably wasn't clear speech">(no clear words read)</div>`;
      return `<div class="ln">${esc(sentence(l.text))}${l.unsure ? ` <span class="flag" title="The model's two readings partly disagree">unsure</span>` : ""}${l.poorView ? ` <span class="flag">poor view</span>` : ""}</div>`;
    }).join("") + (reader.partial ? `<div class="ln partial">${esc(sentence(reader.partial))}…</div>` : reader.speaking ? `<div class="ln partial">…</div>` : "");
    const shown = html || `<span class="dim">${engine?.ready ? "Press Start reading, then mouth a sentence." : "Load the model to start."}</span>`;
    if (tx.innerHTML !== shown){ tx.innerHTML = shown; tx.scrollTop = tx.scrollHeight; }
    const chip = $p("#chip");
    const st = !engine?.ready ? ["Model not loaded", ""] : reader.speaking ? ["Reading your lips", "live"] : reader.running ? ["Watching", "on"] : ["Stopped", ""];
    chip.textContent = st[0]; chip.className = st[1];
    const w = reader.warnings, live = reader.live, warn = $p("#warn");
    if (!live){ warn.textContent = "No face in view. Face the camera."; warn.className = "callout bad"; }
    else if (w.length){ warn.textContent = w.map(x => x.text).join(" "); warn.className = "callout bad"; }
    else { warn.textContent = "Picture looks good for reading."; warn.className = "callout good"; }
    drawMouth(live?.patch);
    const s = reader.stats, last = s.last;
    const tiles = [
      [s.camFps ? s.camFps.toFixed(0) : "–", "camera frames/s tracked"],
      [reader.running && s.inFps ? s.inFps.toFixed(0) : "–", "model input frames/s (needs 25)"],
      [last ? `${(last.ms / 1000).toFixed(1)} s` : "–", last ? `to read ${(last.frames / 25).toFixed(1)} s of video` : "last read time"],
      [last ? `${last.rtf.toFixed(2)}×` : "–", "processing time ÷ video length"],
    ];
    const statsHtml = tiles.map(([v, k]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join("");
    if ($p("#stats").innerHTML !== statsHtml) $p("#stats").innerHTML = statsHtml;
  }
  const sentence = t => { const s = String(t || "").toLowerCase(); return s ? s[0].toUpperCase() + s.slice(1) : s; };
  let mouthImg = null;
  function drawMouth(patch){
    const cv = $p("#mouth"), c = cv.getContext("2d");
    if (!patch){ c.fillStyle = "#15181d"; c.fillRect(0, 0, INPUT, INPUT); return; }
    mouthImg ??= c.createImageData(INPUT, INPUT);
    const o = (CROP - INPUT) / 2, d = mouthImg.data;
    for (let y = 0; y < INPUT; y++) for (let x = 0; x < INPUT; x++){ const v = patch[(y + o) * CROP + x + o], k = (y * INPUT + x) * 4; d[k] = d[k + 1] = d[k + 2] = v; d[k + 3] = 255; }
    c.putImageData(mouthImg, 0, 0);
  }
  function renderModel(){
    if (!$p) return;
    const box = $p("#modelInfo"), s = modelState, i = engine?.info;
    if (!supported){ box.innerHTML = `<p class="callout bad">This browser can't run the model (it needs WebAssembly, Web Workers, OffscreenCanvas and IndexedDB). Try a current Chrome, Edge, Firefox or Safari. The Classic tab still works.</p>`; return; }
    if (s.state === "ready" && i){
      const threadsNote = i.ep === "wasm" ? ` · ${i.threads} thread${i.threads === 1 ? "" : "s"}${i.threads === 1 && !self.crossOriginIsolated ? " (this page can't use more)" : ""}` : "";
      box.innerHTML = `
        <dl class="kv">
          <dt>Name</dt><dd><a href="${MODEL_INFO.source}" target="_blank" rel="noopener">${esc(MODEL_INFO.name)}</a><br><span class="dim">${esc(MODEL_INFO.paper)}</span></dd>
          <dt>Runtime</dt><dd>ONNX Runtime Web ${esc(i.ortVersion)} · ${i.ep === "webgpu" ? "WebGPU (some steps may run on the CPU)" : "WebAssembly"}${threadsNote}</dd>
          <dt>Files</dt><dd>encoder ${mb(i.sizes.encoder)}, decoder ${mb(i.sizes.decoder)}, from ${esc(i.from)}, loaded in ${(i.loadMs / 1000).toFixed(1)} s. ${esc(MODEL_INFO.detail)}</dd>
          <dt>Text</dt><dd>The model's own reading; no language model rewrites it. The model also checks itself: when its two readings (letter-by-letter and whole-sentence) clearly disagree, the line is shown as "no clear words" instead of a guess, and partly disagreeing lines are marked unsure. No percentage is shown because its scores aren't calibrated probabilities.</dd>
          <dt>License</dt><dd>${esc(MODEL_INFO.license)}</dd>
        </dl>
        <div class="row"><label class="btn">Load other files<input type="file" id="pick" accept=".onnx" multiple hidden></label><button class="btn" id="forget" type="button">Forget saved model</button></div>`;
    } else if (s.state === "missing" || s.state === "error"){
      box.innerHTML = `${s.state === "error" ? `<p class="callout bad">${esc(s.message)}</p>` : ""}
        <p class="sub">The model runs entirely on this device. Pick its two files once (about 110 MB: an encoder and a decoder .onnx) and they're saved in this browser for next time. <a href="${DOCS}" target="_blank" rel="noopener">Where the files come from</a></p>
        <div class="row"><label class="btn primary">Pick model files<input type="file" id="pick" accept=".onnx" multiple hidden></label>${s.state === "error" ? `<button class="btn" id="retry" type="button">Try again</button>` : ""}</div>`;
    } else {
      const pct = s.total ? ` ${Math.round(s.got / s.total * 100)}%` : "";
      box.innerHTML = `<p class="sub">${esc(s.message || "Loading…")}${pct}</p>`;
    }
    box.querySelector("#pick")?.addEventListener("change", e => { const f = e.target.files; if (f?.length) loadFiles(f); e.target.value = ""; });
    box.querySelector("#retry")?.addEventListener("click", loadSaved);
    box.querySelector("#forget")?.addEventListener("click", async () => { await engine.forget(); toast("Removed the saved model from this browser. It stays loaded until you leave."); });
  }

  function setTab(t){
    tab = t; app.store.set(TAB_KEY, t);
    $p("#tModel").setAttribute("aria-pressed", t === "model"); $p("#tClassic").setAttribute("aria-pressed", t === "classic");
    $p("#modelBox").hidden = t !== "model"; $p("#classicBox").hidden = t !== "classic";
    $c("#ctlModel").hidden = t !== "model"; $c("#ctlClassic").hidden = t !== "classic";
    if (t === "classic"){
      if (reader?.running) reader.stop();
      if (!classicMounted){ classic.mount($c("#ctlClassic"), $p("#classicBox")); classicMounted = true; }
    }
    app.ctx.clearRect(0, 0, app.canvas.width, app.canvas.height);
    renderControls();
  }

  function mount(){
    $c = app.fill(app.controls, `
      <div id="ctlModel">
        <div class="row">
          <button class="btn primary" id="startBtn" type="button" disabled>Start reading</button>
          <button class="btn" id="resetBtn" type="button">Reset</button>
          <button class="btn" id="recBtn" type="button" aria-pressed="false">Record test clip</button>
        </div>
        <p class="note">Face the camera in even light and mouth sentences normally, without voice. A short pause ends each reading. Video stays on this device.</p>
        <form id="recForm" class="recform" hidden>
          <p class="note" id="recInfo" style="margin-top:0"></p>
          <label class="field" style="display:grid;gap:6px">Exact words you mouthed<textarea id="recText" rows="2" maxlength="300" class="text" style="min-height:64px;padding:8px 10px;font:inherit;border:1px solid var(--line);border-radius:var(--radius);background:var(--panel)"></textarea></label>
          <div class="row">
            <label class="field">Conditions <select id="recCond"><option value="good-light">Good light</option><option value="dim">Dim light</option><option value="side-light">Light from the side</option><option value="far">Far from camera</option><option value="angled">Head angled</option><option value="other">Other</option></select></label>
          </div>
          <label class="toggle"><input type="checkbox" id="recConsent"> Everyone in this clip agreed to be recorded for testing</label>
          <div class="row"><button class="btn primary" type="submit">Save clip and transcript</button><button class="btn" type="button" id="recDiscard">Discard</button></div>
        </form>
      </div>
      <div id="ctlClassic" hidden></div>`);
    $p = app.fill(app.panel, `
      <style>
        #chip{font-size:12px;font-weight:600;padding:3px 10px;border-radius:999px;background:var(--soft);color:var(--muted);white-space:nowrap}
        #chip.on{color:var(--ok)} #chip.live{background:var(--accent-soft);color:var(--accent)}
        #tx{max-height:260px;overflow-y:auto;font-size:20px;letter-spacing:0}
        #tx .ln{padding:2px 0} #tx .ln + .ln{border-top:1px solid var(--line)}
        #tx .partial{color:var(--muted);font-style:italic} #tx .dim,.dim{color:var(--muted)} #tx .err{color:var(--accent);font-size:15px}
        #tx .flag{font-size:12px;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:0 6px;vertical-align:middle}
        .seeing{display:flex;gap:12px;align-items:center;margin:0 0 14px}
        #stats{grid-template-columns:repeat(2,minmax(0,1fr))}
        #mouth{width:110px;height:110px;border-radius:var(--radius);background:#15181d;flex:none}
        .kv{display:grid;grid-template-columns:max-content 1fr;gap:6px 12px;margin:0 0 12px;font-size:14px}
        .kv dt{color:var(--muted)} .kv dd{margin:0;overflow-wrap:anywhere}
        .recform{display:grid;gap:10px;margin-top:12px;padding:12px;border:1px solid var(--line);border-radius:var(--radius)}
        @media (max-width:420px){ .kv{grid-template-columns:1fr} .kv dt{margin-top:6px} }
      </style>
      <div class="seg" role="group" aria-label="Lip Reader engine" style="margin-bottom:14px">
        <button id="tModel" type="button" aria-pressed="true">Lip Reader 2.0</button><button id="tClassic" type="button" aria-pressed="false" title="The original reader: train your own words">Classic</button>
      </div>
      <div id="modelBox">
        <div class="row" style="justify-content:space-between;margin-bottom:8px"><h2 style="margin:0">Transcript</h2><span id="chip">Model not loaded</span></div>
        <div class="big-out" id="tx" aria-live="polite"></div>
        <div class="row" style="margin:10px 0 14px"><button class="btn" id="copyBtn" type="button">Copy</button></div>
        <p id="warn" class="callout"></p>
        <div class="seeing"><canvas id="mouth" width="${INPUT}" height="${INPUT}" aria-label="The mouth image the model sees"></canvas>
          <p class="note" style="margin:0">What the model sees: your mouth, aligned and cut to ${INPUT}×${INPUT} in gray, 25 times a second. The dashed box on the camera shows where it comes from.</p></div>
        <div class="stats" id="stats"></div>
        <h3>Model</h3>
        <div id="modelInfo"></div>
        <p class="note">Silent speech is hard to read: many sounds look the same on the lips (p, b, m), and accuracy drops with side views, dim light, beards or fast speech. Treat the text as a best effort, not a record.</p>
      </div>
      <div id="classicBox" hidden></div>`);

    engine = createVsrEngine({ onStatus });
    reader = createLiveReader({ app, engine, onUpdate:() => {}, onResult:() => renderLive() });
    $c("#startBtn").onclick = () => { if (reader.running) reader.stop(); else reader.start(); renderControls(); renderLive(); };
    $c("#resetBtn").onclick = () => { reader.reset(); renderControls(); renderLive(); };
    $c("#recBtn").onclick = () => { if (rec?.recording) stopRec(); else startRec(); };
    $c("#recForm").onsubmit = e => { e.preventDefault(); saveRec(); };
    $c("#recDiscard").onclick = discardRec;
    $p("#copyBtn").onclick = async () => {
      const text = reader.lines.filter(l => l.text && !l.empty).map(l => sentence(l.text)).join("\n");
      if (!text){ toast("Nothing to copy yet."); return; }
      try{ await navigator.clipboard.writeText(text); toast("Copied."); }catch{ toast("Copy was blocked by the browser."); }
    };
    $p("#tModel").onclick = () => setTab("model");
    $p("#tClassic").onclick = () => setTab("classic");
    setTab(tab);
    renderModel(); renderLive();
    if (supported) loadSaved();
  }

  return {
    camera:"user",
    models:{ face:{ numFaces:1 } },
    mount,
    start(){ app.setTag("No face found", true); },
    frame,
    unmount(){
      discardRec();
      reader?.reset(); engine?.dispose();               // reset, not stop: no final read is queued on the way out
      if (classicMounted) classic.unmount();
    },
  };
}
