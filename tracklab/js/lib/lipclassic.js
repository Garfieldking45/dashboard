// Lip Reader "Classic": train words by silently mouthing them, then it reads them (and guesses untrained
// ones) with template matching. Moved here unchanged from the Lipread mode so Lip Reader 2.0 can sit
// beside it; uses the same saved-data key, so existing training carries over.
import * as L from "./lipcore.js";

const KEY = "lipread.v1";
const STARTER = ["yes","no","hello","goodbye","thank you","please","sorry","okay","help","stop",
  "wait","what","I love you","good morning","good night","how are you","I'm hungry","I'm tired",
  "water","bathroom","let's go","come here","maybe","call me","see you later"];

export function createClassic(app){
  const { esc, toast } = app;
  let db = load(), tab = "train", selectedId = null;
  let recording = false, frames = [], smooth = null, faceSeen = false;
  const auto = { on:false, active:false, above:0, below:0, prev:null, energy:0 };
  const transcript = [], last = { seq:null, added:false };
  let $c, $p;

  function load(){
    const d = app.store.get(KEY, null);
    return d && d.dim === L.DIM && Array.isArray(d.phrases) ? d : { dim:L.DIM, phrases:[] };
  }
  function save(){
    db._norm = null;
    const { _norm, ...clean } = db;
    if (!app.store.set(KEY, clean)) toast("Couldn't save. Storage may be full or blocked.");
  }
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  /* ---------- capture ---------- */
  function startCapture(){
    if (recording || !faceSeen) return false;
    if (tab === "train" && !selectedId){ toast("Pick a word in the list first."); return false; }
    recording = true; frames = [];
    $c("#hold").classList.add("active");
    app.setTag(tab === "train" ? "Recording" : "Reading", true);
    return true;
  }
  function stopCapture(){
    if (!recording) return;
    recording = false;
    $c("#hold").classList.remove("active");
    app.setTag("Ready");
    const seq = frames; frames = [];
    if (seq.length < L.MIN_FRAMES){ toast("Too short. Hold a little longer."); return; }
    if (tab === "train") addSample(seq);
    else { last.seq = seq; showResult(L.classify(seq, db), $p("#guessOn").checked ? L.guessWords(seq, db) : null); }
  }
  function addSample(seq){
    const p = db.phrases.find(x => x.id === selectedId);
    if (!p) return;
    p.samples.push(seq.map(fr => fr.map(v => Math.round(v * 1000) / 1000)));
    let msg = `Saved try ${p.samples.length} for "${p.text}"`;
    if ($p("#advance").checked && p.samples.length >= L.TARGET){
      const next = db.phrases.filter(x => x.samples.length < L.TARGET).sort((a, b) => a.samples.length - b.samples.length)[0];
      if (next){ selectedId = next.id; msg += `. Next: "${next.text}"`; }
      else msg += `. Every word has ${L.TARGET} tries. Try the Read tab.`;
    }
    save(); renderPhrases(); toast(msg);
  }

  // Auto-detect: start when the lips move for a few frames, stop after a short stillness.
  function autoStep(f){
    if (auto.prev){
      let e = 0; for (let i = 0; i < L.GEO_PAIRS.length; i++) e += Math.abs(f[i] - auto.prev[i]);
      auto.energy = auto.energy * 0.6 + e * 0.4;
    }
    auto.prev = f.slice();
    const T = 0.035;
    if (!auto.active){
      auto.above = auto.energy > T ? auto.above + 1 : 0;
      if (auto.above >= 3 && startCapture()){ auto.active = true; auto.below = 0; }
    } else {
      auto.below = auto.energy < T * 0.6 ? auto.below + 1 : 0;
      if (auto.below >= 14 || frames.length > 150) endAuto();
    }
  }
  function endAuto(){
    auto.active = false; auto.above = 0;
    if (frames.length > 10) frames.length -= Math.min(10, auto.below);   // trim the still frames at the end
    stopCapture();
  }

  /* ---------- per frame ---------- */
  function frame(res){
    const { ctx, canvas } = app;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const has = res?.faceLandmarks?.length > 0;
    if (has !== faceSeen){
      faceSeen = has;
      $c("#hold").disabled = !has;
      if (!has){ app.setTag("No face found", true); if (recording) stopCapture(); if (auto.active) endAuto(); }
      else app.setTag("Ready");
    }
    if (has){
      drawLips(res.faceLandmarks[0]);
      const raw = L.frameFeatures(res, canvas.width, canvas.height);
      smooth = smooth ? smooth.map((v, i) => v * 0.4 + raw[i] * 0.6) : raw;
      if (recording) frames.push(smooth.slice());
      if (auto.on) autoStep(smooth);
    }
    // In training, show the word to mouth right on the picture.
    const p = tab === "train" && db.phrases.find(x => x.id === selectedId);
    if (p) app.drawText(`${p.text}  ·  ${p.samples.length} of ${L.TARGET}`, canvas.width / 2, canvas.height * 0.86, { size:34, align:"center" });
  }
  function drawLips(lm){
    const { ctx, canvas } = app, w = canvas.width, h = canvas.height;
    ctx.lineWidth = Math.max(2, w / 320);
    ctx.strokeStyle = recording ? "#ff6a4d" : "rgba(255,255,255,.85)";
    for (const loop of [L.OUTER, L.INNER]){
      ctx.beginPath();
      loop.forEach((i, k) => { const x = app.vx(lm[i].x * w), y = lm[i].y * h; k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.closePath(); ctx.stroke();
    }
  }

  /* ---------- panel ---------- */
  function renderPhrases(){
    const ul = $p("#phrases");
    if (!db.phrases.length){ ul.innerHTML = `<li class="empty">No words yet. Tap "Add starter words", or add your own.</li>`; updateReadHint(); return; }
    ul.innerHTML = db.phrases.map(p => `
      <li data-id="${esc(p.id)}" class="${p.id === selectedId ? "sel" : ""}">
        <button class="pick" aria-pressed="${p.id === selectedId}">${esc(p.text)}</button>
        <span class="meta" style="color:${p.samples.length >= L.TARGET ? "var(--ok)" : ""}">${p.samples.length} ${p.samples.length === 1 ? "try" : "tries"}</span>
        ${p.samples.length ? `<button class="btn icon undo" aria-label="Remove last try of ${esc(p.text)}" title="Remove last try">↶</button>` : ""}
        <button class="btn icon rm" aria-label="Delete ${esc(p.text)}" title="Delete word">×</button>
      </li>`).join("");
    ul.querySelector("li.sel")?.scrollIntoView({ block:"nearest" });
    updateReadHint();
  }
  function updateReadHint(){
    const n = db.phrases.filter(p => p.samples.length).length;
    const el = $p("#readSub");
    if (el) el.textContent = n < 2 ? "Mouth a common word and it guesses from your lip shapes. Training words makes it much more accurate." : `Mouth one of your ${n} trained words, or any common word for a guess.`;
  }
  function showResult(scores, guess){
    const r = $p("#result"), c = $p("#cands"), sh = $p("#shapes");
    const top = scores?.[0], sure = !!top && top.p >= L.UNSURE_BELOW;
    sh.hidden = !guess;
    if (guess) sh.innerHTML = guess.shapes.length ? "Lip shapes seen: " + guess.shapes.map(v => `<b>${L.VNAME[v]}</b>`).join(" · ") : "Your lips barely moved. Try exaggerating a little.";
    const items = [];
    if (scores) scores.slice(0, sure ? 4 : 2).forEach(x => items.push({ text:x.text, pct:x.p, label:`trained ${Math.round(x.p * 100)}%` }));
    if (guess && !sure) guess.words.forEach(g => {
      if (items.length < 6 && !items.some(i => i.text.toLowerCase() === g.text.toLowerCase())) items.push({ text:g.text, pct:g.match, label:`guess ${Math.round(g.match * 100)}%` });
    });
    if (sure){ r.textContent = top.text; r.className = "result"; }
    else if (guess?.words.length){ r.innerHTML = `<span class="kind">Best guess</span>${esc(guess.words[0].text)}`; r.className = "result dim"; }
    else if (top){ r.textContent = `Not sure (${top.text}?)`; r.className = "result dim"; }
    else { r.textContent = "Train a few words, or turn on guessing"; r.className = "result dim"; }
    c.innerHTML = items.map(i => `<li data-text="${esc(i.text)}"><button class="cand" aria-label="I mouthed ${esc(i.text)}"><span>${esc(i.text)}</span><span class="meta">${i.label}</span></button><span class="bar"><span style="width:${(Math.max(0, i.pct) * 100).toFixed(1)}%"></span></span></li>`).join("");
    $p("#teach").hidden = !items.length;
    last.added = sure;
    if (sure){ transcript.push(top.text); renderTranscript(); }
  }
  // Tapping the word you actually mouthed saves that try as training.
  function teach(text){
    if (!last.seq) return;
    let p = db.phrases.find(x => x.text.toLowerCase() === text.toLowerCase());
    if (!p){ p = { id:newId(), text, samples:[] }; db.phrases.push(p); }
    p.samples.push(last.seq.map(fr => fr.map(v => Math.round(v * 1000) / 1000)));
    last.seq = null;
    if (last.added) transcript[transcript.length - 1] = text; else transcript.push(text);
    renderTranscript(); save(); renderPhrases();
    const r = $p("#result"); r.textContent = text; r.className = "result";
    toast(`Learned. "${text}" now has ${p.samples.length} tries.`);
  }
  const renderTranscript = () => { $p("#transcript").textContent = transcript.join(" "); };

  function setTab(t){
    tab = t;
    $p("#tTrain").setAttribute("aria-pressed", t === "train");
    $p("#tRead").setAttribute("aria-pressed", t === "read");
    $p("#trainBox").hidden = t !== "train";
    $p("#readBox").hidden = t !== "read";
    $c("#hold").textContent = t === "train" ? "Hold to record a try" : "Hold to mouth";
    if (recording) stopCapture();
  }

  /* ---------- events ---------- */
  function onKey(e){
    if (e.code !== "Space" || e.target.matches("input,textarea,select,button")) return;
    e.preventDefault();
    if (e.type === "keydown" && !e.repeat) startCapture();
    if (e.type === "keyup") stopCapture();
  }

  function mount(controlsEl, panelEl){
    $c = app.fill(controlsEl, `
      <div class="row">
        <button class="btn big accent hold" id="hold" disabled>Hold to record a try</button>
        <label class="toggle"><input type="checkbox" id="auto"> Auto-detect</label>
      </div>
      <p class="note" id="hint">Hold the button (or Space) while you silently mouth the word, then let go. Keep your face centered and well lit.</p>`);
    $p = app.fill(panelEl, `
      <style>
        #phrases li.sel{background:var(--accent-soft)}
        #phrases .pick{flex:1;text-align:start;background:none;border:0;padding:8px 4px;min-height:44px;font-weight:500;overflow-wrap:anywhere}
        .btn.icon{min-width:44px;padding:0;border:0;background:none;color:var(--muted);font-size:20px}
        .btn.icon:hover{color:var(--accent)}
        #cands{list-style:none;margin:0 0 12px;padding:0}
        #cands li{margin-bottom:8px}
        #cands .cand{display:flex;justify-content:space-between;gap:10px;width:100%;background:none;border:0;padding:6px 0;min-height:40px;text-align:start;font-weight:500}
        #cands li:first-child .bar > span{background:var(--accent)}
        .kind{display:block;font-size:14px;font-weight:500;color:var(--muted);margin-bottom:4px}
        #shapes{font-size:13px;color:var(--muted);margin:-6px 0 12px}
        #shapes b{color:var(--ink);font-weight:600}
      </style>
      <div class="seg" role="group" aria-label="Mode" style="margin-bottom:14px">
        <button id="tTrain" aria-pressed="true">Train</button><button id="tRead" aria-pressed="false">Read</button>
      </div>
      <div id="trainBox">
        <p class="sub">Add words, then mouth each one ${L.TARGET} times. The easy way: turn on Auto-detect and mouth the word shown on the picture, pausing between tries. It moves to the next word by itself.</p>
        <form class="row" id="addForm" style="margin-bottom:10px">
          <input class="text" id="newPhrase" placeholder="Add a word or phrase" maxlength="60" autocomplete="off" aria-label="New word or phrase" style="flex:1">
          <button class="btn primary" type="submit">Add</button>
        </form>
        <div class="row" style="margin-bottom:10px">
          <button class="btn" id="starter" type="button">Add starter words</button>
          <label class="toggle"><input type="checkbox" id="advance" checked> Jump to the next word after ${L.TARGET}</label>
        </div>
        <ul class="list" id="phrases" style="max-height:420px;overflow-y:auto"></ul>
        <details style="margin-top:14px">
          <summary style="cursor:pointer;min-height:32px">Move training to another device</summary>
          <p class="note">Training is saved in this browser only. Export it, then import the file on your other device.</p>
          <div class="row" style="margin-top:8px">
            <button class="btn" id="exportBtn" type="button">Export file</button>
            <label class="btn">Import file<input type="file" id="importFile" accept=".json,application/json" hidden></label>
            <button class="btn" id="resetBtn" type="button">Delete all</button>
          </div>
        </details>
      </div>
      <div id="readBox" hidden>
        <p class="sub" id="readSub"></p>
        <label class="toggle"><input type="checkbox" id="guessOn" checked> Guess words I haven't trained</label>
        <div id="result" class="result dim">…</div>
        <p id="shapes" hidden></p>
        <ul id="cands"></ul>
        <p class="note" id="teach" hidden style="margin:-4px 0 12px">Tap the word you actually mouthed and it learns from that try.</p>
        <h3>Transcript</h3>
        <div class="big-out" id="transcript" aria-live="polite"></div>
        <div class="row" style="margin-top:10px">
          <button class="btn" id="undoBtn" type="button">Remove last</button>
          <button class="btn" id="copyBtn" type="button">Copy</button>
          <button class="btn" id="clearBtn" type="button">Clear</button>
        </div>
      </div>`);

    const hold = $c("#hold");
    hold.addEventListener("pointerdown", e => { e.preventDefault(); hold.setPointerCapture(e.pointerId); startCapture(); });
    hold.addEventListener("pointerup", stopCapture);
    hold.addEventListener("pointercancel", stopCapture);
    hold.addEventListener("contextmenu", e => e.preventDefault());
    addEventListener("keydown", onKey); addEventListener("keyup", onKey);
    $c("#auto").onchange = e => {
      auto.on = e.target.checked; auto.active = false; auto.above = 0;
      $c("#hint").textContent = auto.on ? "Auto-detect is on. Start mouthing and it records until your lips stop. Pause between words."
        : "Hold the button (or Space) while you silently mouth the word, then let go. Keep your face centered and well lit.";
      if (!auto.on && recording) stopCapture();
    };
    $p("#tTrain").onclick = () => setTab("train");
    $p("#tRead").onclick = () => setTab("read");
    $p("#addForm").onsubmit = e => {
      e.preventDefault();
      const t = $p("#newPhrase").value.trim();
      if (!t) return;
      if (db.phrases.some(p => p.text.toLowerCase() === t.toLowerCase())){ toast("That word is already in the list."); return; }
      const id = newId(); db.phrases.push({ id, text:t, samples:[] });
      selectedId = id; $p("#newPhrase").value = ""; save(); renderPhrases();
    };
    $p("#starter").onclick = () => {
      const have = new Set(db.phrases.map(p => p.text.toLowerCase()));
      const add = STARTER.filter(t => !have.has(t.toLowerCase()));
      if (!add.length){ toast("The starter words are already in your list."); return; }
      add.forEach(text => db.phrases.push({ id:newId(), text, samples:[] }));
      selectedId ??= db.phrases.find(p => p.samples.length < L.TARGET)?.id ?? null;
      save(); renderPhrases();
      toast(`Added ${add.length} words.`);
    };
    $p("#phrases").onclick = e => {
      const li = e.target.closest("li[data-id]"); if (!li) return;
      const p = db.phrases.find(x => x.id === li.dataset.id); if (!p) return;
      if (e.target.closest(".rm")){
        if (p.samples.length && !li.dataset.confirm){ li.dataset.confirm = 1; toast(`Tap × again to delete "${p.text}".`); setTimeout(() => delete li.dataset.confirm, 3000); return; }
        db.phrases = db.phrases.filter(x => x !== p);
        if (selectedId === p.id) selectedId = null;
        save();
      } else if (e.target.closest(".undo")){ p.samples.pop(); save(); toast("Removed the last try."); }
      else selectedId = p.id;
      renderPhrases();
    };
    $p("#cands").onclick = e => { const li = e.target.closest("li[data-text]"); if (li) teach(li.dataset.text); };
    $p("#undoBtn").onclick = () => { transcript.pop(); renderTranscript(); };
    $p("#clearBtn").onclick = () => { transcript.length = 0; renderTranscript(); };
    $p("#copyBtn").onclick = async () => { try{ await navigator.clipboard.writeText(transcript.join(" ")); toast("Copied."); }catch{ toast("Copy was blocked by the browser."); } };
    $p("#exportBtn").onclick = () => {
      const { _norm, ...clean } = db;
      const a = Object.assign(document.createElement("a"), { href:URL.createObjectURL(new Blob([JSON.stringify(clean)], { type:"application/json" })), download:"lipread-training.json" });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    $p("#importFile").onchange = async e => {
      const file = e.target.files[0]; e.target.value = "";
      if (!file) return;
      try{
        const d = JSON.parse(await file.text());
        if (d.dim !== L.DIM || !Array.isArray(d.phrases)) throw 0;
        let added = 0;
        for (const p of d.phrases){
          if (typeof p.text !== "string" || !Array.isArray(p.samples)) continue;
          const mine = db.phrases.find(x => x.text.toLowerCase() === p.text.toLowerCase());
          if (mine) mine.samples.push(...p.samples); else db.phrases.push({ id:newId(), text:p.text, samples:p.samples });
          added += p.samples.length;
        }
        save(); renderPhrases(); toast(`Imported ${added} tries.`);
      }catch{ toast("That file isn't a Lipread training file."); }
    };
    let armed = false;
    $p("#resetBtn").onclick = e => {
      if (!armed){ armed = true; e.target.textContent = "Tap again to confirm"; setTimeout(() => { armed = false; e.target.textContent = "Delete all"; }, 3000); return; }
      db = { dim:L.DIM, phrases:[] }; selectedId = null; save(); renderPhrases();
      armed = false; e.target.textContent = "Delete all";
    };
    renderPhrases();
  }

  return {
    mount,
    frame,
    // Leaving the tab: stop any capture and give the keyboard back.
    unmount(){ if (recording){ recording = false; frames = []; } auto.on = false; faceSeen = false; removeEventListener("keydown", onKey); removeEventListener("keyup", onKey); },
  };
}
