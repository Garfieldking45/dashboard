// ASL fingerspelling: you teach it your hand letters (a few seconds each), then it types what you spell.
// Matching is nearest-neighbor on the hand's shape, trained on your own hands and camera.
import { handFeatures, classify, spread, drawHand } from "../lib/hand.js";
const PH = '<span class="ph">–</span>';   // small gray placeholder for big readouts

const KEY = "tracklab.asl.v1";
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const HOW = {
  A:"Fist, thumb resting against the side of the index finger.", B:"Flat hand, fingers together and up, thumb folded across the palm.",
  C:"Curve the hand into a C.", D:"Index finger up; the other fingers curve to touch the thumb.",
  E:"Fingers bent down, tips resting on the thumb tucked across the palm.", F:"Thumb and index touch in a circle; other three fingers up and spread.",
  G:"Index finger and thumb point sideways, parallel.", H:"Index and middle fingers point sideways together.",
  I:"Pinky up, the rest in a fist.", J:"Pinky up, then trace a J. It moves, so hold the ending pose to record.",
  K:"Index and middle up in a V, thumb between them.", L:"Thumb and index make an L.",
  M:"Thumb tucked under the first three fingers.", N:"Thumb tucked under the first two fingers.",
  O:"All fingertips curve to meet the thumb in an O.", P:"Like K, but pointing down.",
  Q:"Like G, but pointing down.", R:"Index and middle fingers crossed.",
  S:"Fist, thumb across the front of the fingers.", T:"Thumb tucked between the index and middle fingers.",
  U:"Index and middle up together.", V:"Index and middle up, apart.",
  W:"Index, middle and ring fingers up and spread.", X:"Index finger bent like a hook.",
  Y:"Thumb and pinky out.", Z:"Index finger traces a Z. It moves, so hold a pointing index to record.",
};
const PER_LETTER = 60;

export default function asl(app){
  const { toast } = app;
  let db = load(), tab = Object.keys(db.samples).length >= 3 ? "spell" : "teach", sel = "A", text = "";
  let rec = null, cur = null, stableSince = 0, stableLabel = "", typedLabel = "", typedAt = 0, noHandSince = 0, spaced = true, sp = null;
  let $c, $p;

  function load(){ const d = app.store.get(KEY, null); return d?.v === 1 && d.samples ? d : { v:1, samples:{} }; }
  function save(){ sp = null; if (!app.store.set(KEY, db)) toast("Couldn't save. Storage may be full or blocked."); }
  const count = l => db.samples[l]?.length || 0;

  function frame(now){
    const { canvas, ctx } = app, W = canvas.width, H = canvas.height;
    const r = app.run("hands"), lm = r?.landmarks?.[0], hand = r?.handedness?.[0]?.[0]?.categoryName;
    ctx.clearRect(0, 0, W, H);
    if (!lm){
      cur = null; noHandSince ||= now;
      if (tab === "spell" && $c("#autoSpace").checked && !spaced && text && now - noHandSince > 1500){ text += " "; spaced = true; renderText(); }
      if (now - noHandSince > 400) typedLabel = "";        // lowering your hand lets you type the same letter again
      app.setTag("Show your hand", true);
      return;
    }
    noHandSince = 0;
    const f = handFeatures(lm, hand, W, H);
    drawHand(app, lm, rec ? "#d6452b" : "rgba(255,255,255,.85)");

    if (rec){
      if (now >= rec.start){
        if (rec.n++ % 2 === 0) rec.got.push(f.map(v => Math.round(v * 1000) / 1000));
        if (now - rec.start > 1500) finishRecord();
      }
      app.setTag(now < rec.start ? `Get ready: ${sel}` : `Recording ${sel}…`, true);
      return;
    }
    if (tab !== "spell"){ app.setTag(`Teaching ${sel}`); return; }

    const trained = Object.keys(db.samples).filter(l => count(l));
    if (trained.length < 2){ app.setTag("Teach at least 2 letters first", true); return; }
    sp ??= spread(db.samples);
    const res = classify(f, db.samples);
    // Reject hand shapes unlike every taught letter. One recording of a held letter barely varies, so the
    // cutoff has a fixed minimum (1.2 in hand-size units; a fist and a flat hand are about 5.6 apart).
    cur = res && res.nearest < Math.max(1.2, sp * 4) && res.conf >= 0.6 ? res : null;
    // Type a letter once it's held steady for 0.7 s. The same letter again needs a change, a lowered hand, or a longer hold.
    const label = cur?.label || "";
    if (label !== stableLabel){ stableLabel = label; stableSince = now; }
    if (label && now - stableSince > 700){
      const again = label === typedLabel;
      if (!again || now - typedAt > 1900){ text += label; typedLabel = label; typedAt = now; spaced = false; stableSince = now; app.beep(990, 50, 0.12); renderText(); }
    }
    const w = lm[0];
    app.drawText(label || "?", app.vx(w.x * W), Math.min(H * 0.85, w.y * H + H * 0.03), { size:54, align:"center", bg:label ? "rgba(214,69,43,.85)" : "rgba(0,0,0,.5)" });
    app.setTag(label ? `${label} · ${Math.round(cur.conf * 100)}%` : "Not sure");
    $p("#cur").innerHTML = label || PH;
    $p("#conf").style.width = `${cur ? Math.round(cur.conf * 100) : 0}%`;
  }

  function startRecord(){
    if (rec) return;
    rec = { start:performance.now() + 600, got:[], n:0 };
    $c("#recBtn").disabled = true;
  }
  function finishRecord(){
    const got = rec.got; rec = null; $c("#recBtn").disabled = false;
    if (got.length < 5){ toast("Keep your hand in view while it records."); return; }
    db.samples[sel] = [...(db.samples[sel] || []), ...got].slice(-PER_LETTER);
    save(); app.beep(880, 90);
    if ($c("#advance").checked){ const next = LETTERS.find(l => !count(l)); if (next) sel = next; }
    renderTeach();
  }

  function renderText(){ $p("#out").textContent = text || " "; }
  function renderTeach(){
    $c("#grid").innerHTML = LETTERS.map(l => `<button class="lt${l === sel ? " on" : ""}${count(l) ? " has" : ""}" data-l="${l}" aria-pressed="${l === sel}">${l}<small>${count(l) || ""}</small></button>`).join("");
    $c("#how").innerHTML = `<b>${sel}</b>: ${HOW[sel]}`;
    $c("#trained").textContent = `${LETTERS.filter(count).length} of 26 letters taught`;
  }
  function setTab(t){
    tab = t;
    $c("#tSpell").setAttribute("aria-pressed", t === "spell"); $c("#tTeach").setAttribute("aria-pressed", t === "teach");
    $c("#teachBox").hidden = t !== "teach"; $p("#spellBox").hidden = t !== "spell";
    renderTeach();
  }

  function mount(){
    $c = app.fill(app.controls, `
      <style>
        #grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(44px,1fr));gap:6px}
        .lt{min-height:44px;border:1px solid var(--line);border-radius:6px;background:var(--panel);font-weight:600;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.1}
        .lt small{font-size:11px;font-weight:500;color:var(--muted);min-height:12px}
        .lt.has{border-color:var(--ok)}
        .lt.on{background:var(--ink);color:var(--bg)}
        .lt.on small{color:inherit}
      </style>
      <div class="seg" role="group" aria-label="Mode"><button id="tSpell">Spell</button><button id="tTeach">Teach letters</button></div>
      <div id="teachBox">
        <p class="note" id="trained" style="margin:0 0 8px"></p>
        <div id="grid"></div>
        <p class="callout" id="how" style="margin:10px 0"></p>
        <div class="row">
          <button class="btn big accent" id="recBtn" type="button">Record this letter</button>
          <label class="toggle"><input type="checkbox" id="advance" checked> Then go to the next one</label>
        </div>
        <div class="row" style="margin-top:8px">
          <button class="btn" id="delLetter" type="button">Clear this letter</button>
          <button class="btn" id="exportBtn" type="button">Export</button>
          <label class="btn">Import<input type="file" id="importFile" accept=".json,application/json" hidden></label>
        </div>
        <p class="note">Hold the letter steady in front of the camera; it records for 1.5 seconds. Record each letter twice, from slightly different angles, for the best results.</p>
      </div>
      <label class="toggle"><input type="checkbox" id="autoSpace" checked> Add a space when I lower my hand</label>`);
    $p = app.fill(app.panel, `
      <div id="spellBox">
        <h2>Spelling</h2>
        <div class="hero" id="cur"><span class="ph">–</span></div>
        <div class="bar accent" style="margin-bottom:14px"><span id="conf"></span></div>
        <div class="big-out" id="out" aria-live="polite"> </div>
        <div class="row" style="margin-top:10px">
          <button class="btn" id="space" type="button">Space</button>
          <button class="btn" id="back" type="button">Delete</button>
          <button class="btn" id="copy" type="button">Copy</button>
          <button class="btn" id="clear" type="button">Clear</button>
        </div>
        <p class="note">Hold each letter for under a second to type it. For double letters, hold a little longer or drop your hand between them.</p>
      </div>
      <p class="note">It learns your hands, so it only knows letters you've taught it. Letters that look alike (M, N, S, T, A, E) need careful teaching. J and Z normally move; record their ending pose.</p>`);
    $c("#tSpell").onclick = () => setTab("spell"); $c("#tTeach").onclick = () => setTab("teach");
    $c("#grid").onclick = e => { const b = e.target.closest("[data-l]"); if (b){ sel = b.dataset.l; renderTeach(); } };
    $c("#recBtn").onclick = startRecord;
    $c("#delLetter").onclick = () => { delete db.samples[sel]; save(); renderTeach(); };
    $c("#exportBtn").onclick = () => {
      const a = Object.assign(document.createElement("a"), { href:URL.createObjectURL(new Blob([JSON.stringify(db)], { type:"application/json" })), download:"asl-letters.json" });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    $c("#importFile").onchange = async e => {
      const file = e.target.files[0]; e.target.value = "";
      if (!file) return;
      try{
        const d = JSON.parse(await file.text());
        if (d.v !== 1 || !d.samples) throw 0;
        for (const [l, list] of Object.entries(d.samples)) if (LETTERS.includes(l) && Array.isArray(list)) db.samples[l] = [...(db.samples[l] || []), ...list.filter(s => Array.isArray(s) && s.length === 63)].slice(-PER_LETTER);
        save(); renderTeach(); toast("Imported.");
      }catch{ toast("That isn't an ASL letters file."); }
    };
    $p("#space").onclick = () => { text += " "; renderText(); };
    $p("#back").onclick = () => { text = text.slice(0, -1); renderText(); };
    $p("#clear").onclick = () => { text = ""; renderText(); };
    $p("#copy").onclick = async () => { try{ await navigator.clipboard.writeText(text); toast("Copied."); }catch{ toast("Copy was blocked by the browser."); } };
    setTab(tab);
  }

  return { camera:"user", models:{ hands:{ numHands:1 } }, mount, frame, unmount(){} };
}
