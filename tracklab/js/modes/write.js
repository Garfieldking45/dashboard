// Handwriting: tracks a real pen from the hand holding it, traces what you write, and reads it with an
// on-device handwriting model (Microsoft's TrOCR via transformers.js, downloaded once, about 64 MB).
import { createDepth, penPose, createPaper, createPenState, heading } from "../lib/pen.js";
import { drawHand, oneEuro, HAND_LINKS } from "../lib/hand.js";

const PREF_KEY = "tracklab.write.prefs", TEXT_KEY = "tracklab.write.text";
const TIP_CM = 2.5;                          // typical distance from fingertips to the pen tip
const OCR_LIB = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.web.min.js";
const OCR_MODEL = "Xenova/trocr-small-handwritten";
const PH = '<span class="ph">–</span>';

// The handwriting model is shared across visits to this mode (it's big; load it once per page).
let ocrP = null;
function loadOcr(onProgress){
  return ocrP ??= (async () => {
    const { pipeline } = await import(OCR_LIB);
    return pipeline("image-to-text", OCR_MODEL, { dtype:"q8", progress_callback:onProgress });
  })().catch(e => { ocrP = null; throw e; });
}

export default function write(app){
  const { toast, esc } = app;
  let prefs = { detect:"auto", penCm:14, rot:0, sens:1, ...app.store.get(PREF_KEY, {}) };
  let lines = app.store.get(TEXT_KEY, []);
  const depth = createDepth(), paper = createPaper(), state = createPenState();
  const fz = oneEuro(5, 0.3), fx = oneEuro(1.5, 0.02), fy = oneEuro(1.5, 0.02);
  let strokes = [], cur = null, wasDown = false, lifts = 0, ink = 0, holding = false;
  let maxZ = 0, lastT = 0, prevTip = null, speed = 0, speedHist = [], lastInkAt = 0, readSig = "", reading = false;
  let pose = null, Z = 0, height = NaN, view = null, lastPanel = 0, guess = "", ocrMsg = "", $c, $p;

  const savePrefs = () => app.store.set(PREF_KEY, prefs);
  const thresholds = () => state.set({ downMm:5 * prefs.sens, upMm:8 * prefs.sens });
  thresholds();

  // Page coordinates: the picture turned by the chosen rotation, so the trace reads upright.
  function toPage(p, W, H){
    switch (prefs.rot){
      case 90: return { x:H - p.y, y:p.x };
      case 180: return { x:W - p.x, y:H - p.y };
      case 270: return { x:p.y, y:W - p.x };
      default: return { x:p.x, y:p.y };
    }
  }

  function frame(now){
    const { canvas, ctx } = app, W = canvas.width, H = canvas.height;
    const dt = lastT ? Math.min(0.25, (now - lastT) / 1000) : 0; lastT = now;
    const r = app.run("hands"), lm = r?.landmarks?.[0], wl = r?.worldLandmarks?.[0];
    view = wl ? { wl } : null;                 // 3D hand for the simulated view
    ctx.clearRect(0, 0, W, H);
    let down = false;
    pose = null;
    if (lm && wl){
      const dm = depth.measure(lm, wl, W, H, app.focal(W));
      if (dm){
        pose = penPose(lm, wl, W, H, dm.s, { tipCm:TIP_CM, penCm:prefs.penCm });
        pose.s = dm.s;
        Z = fz.filter(dm.Z, now);
        const tip = { x:fx.filter(pose.tip.x, now), y:fy.filter(pose.tip.y, now) };
        pose.tipS = tip;
        if (prefs.detect === "auto"){
          paper.add(tip.x / W, tip.y / H, Z); maxZ = Math.max(maxZ, Z);
          height = (paper.floorAt(tip.x / W, tip.y / H) ?? maxZ) - Z;
          down = state.feed(height);
        } else { height = NaN; down = holding; }
        const pxPerCm = dm.s / 100;
        if (prevTip && dt > 0){
          const d = Math.hypot(tip.x - prevTip.x, tip.y - prevTip.y) / pxPerCm;
          speed = speed * 0.6 + (d / dt) * 0.4;
          if (down && wasDown) ink += d;
        }
        prevTip = tip;
        speedHist.push({ t:now, v:speed, down }); while (speedHist.length && now - speedHist[0].t > 6000) speedHist.shift();
        // Strokes are kept in camera pixels; turned into page coordinates only for showing and reading.
        if (down && !wasDown){ cur = { pts:[], pxPerCm }; strokes.push(cur); }
        if (down){ const last = cur.pts[cur.pts.length - 1]; if (!last || Math.hypot(tip.x - last.x, tip.y - last.y) > 0.6) cur.pts.push({ x:tip.x, y:tip.y }); lastInkAt = now; }
      }
    } else { prevTip = null; fx.reset(); fy.reset(); }
    if (!down && wasDown && cur) endStroke();
    wasDown = down;

    // Picture overlay: your strokes, the virtual pen, and a faint hand outline.
    ctx.lineCap = ctx.lineJoin = "round"; ctx.strokeStyle = "#6fdcff"; ctx.lineWidth = Math.max(2, W / 260);
    for (const s of strokes){ ctx.beginPath(); s.pts.forEach((p, i) => i ? ctx.lineTo(app.vx(p.x), p.y) : ctx.moveTo(app.vx(p.x), p.y)); ctx.stroke(); }
    if (lm) drawHand(app, lm, "rgba(255,255,255,.35)");
    if (pose){
      const t = pose.tipS, b = pose.back;
      ctx.strokeStyle = "rgba(111,220,255,.9)"; ctx.lineWidth = Math.max(4, W / 120);
      ctx.beginPath(); ctx.moveTo(app.vx(t.x), t.y); ctx.lineTo(app.vx(b.x), b.y); ctx.stroke();
      ctx.beginPath(); ctx.arc(app.vx(t.x), t.y, Math.max(5, W / 110), 0, Math.PI * 2);
      ctx.fillStyle = down ? "#6fdcff" : "rgba(0,0,0,.5)"; ctx.fill(); ctx.strokeStyle = "#6fdcff"; ctx.lineWidth = 2; ctx.stroke();
    }
    app.setTag(!lm ? "Show your writing hand" : !pose ? "Hold your hand flatter to the camera" : down ? "Pen down" : "Lifted", !pose);

    // Read the line after a pause in writing.
    const sig = strokes.length + ":" + strokes.reduce((a, s) => a + s.pts.length, 0);
    if (!down && strokes.length && sig !== readSig && now - lastInkAt > 1500 && !reading) read(sig);
    if (now - lastPanel > 80){ lastPanel = now; panel(down); }
  }

  function endStroke(){
    const s = cur; cur = null;
    const lenCm = s.pts.reduce((a, p, i) => i ? a + Math.hypot(p.x - s.pts[i - 1].x, p.y - s.pts[i - 1].y) : 0, 0) / s.pxPerCm;
    if (s.pts.length < 4 || lenCm < 0.3){ strokes.pop(); return; }   // a twitch, not a stroke
    lifts++;
  }

  /* ---------- reading the line ---------- */
  // Render the strokes as dark ink on white, the way handwriting scans look, then let the model read it.
  function lineImage(){
    const W = app.canvas.width, H = app.canvas.height, pts = strokes.flatMap(s => s.pts.map(p => toPage(p, W, H)));
    if (!pts.length) return null;
    const x0 = Math.min(...pts.map(p => p.x)), x1 = Math.max(...pts.map(p => p.x)), y0 = Math.min(...pts.map(p => p.y)), y1 = Math.max(...pts.map(p => p.y));
    const k = 110 / Math.max(20, y1 - y0), pad = 28;
    const cv = document.createElement("canvas");
    cv.width = Math.min(2400, Math.round((x1 - x0) * k + pad * 2)); cv.height = Math.round((y1 - y0) * k + pad * 2);
    const c = cv.getContext("2d");
    c.fillStyle = "#fff"; c.fillRect(0, 0, cv.width, cv.height);
    c.strokeStyle = "#111"; c.lineWidth = 6; c.lineCap = c.lineJoin = "round";
    for (const s of strokes){ c.beginPath(); s.pts.forEach((p, i) => { const q = toPage(p, W, H), x = (q.x - x0) * k + pad, y = (q.y - y0) * k + pad; i ? c.lineTo(x, y) : c.moveTo(x, y); }); c.stroke(); }
    return cv;
  }
  async function read(sig){
    readSig = sig;
    const cv = lineImage();
    if (!cv) return;
    reading = true;
    try{
      ocrMsg = "Getting the handwriting model ready…"; panel(false);
      const ocr = await loadOcr(p => {
        if (p.status === "progress_total" && p.total) ocrMsg = `Downloading the handwriting model: ${(p.loaded / 1e6).toFixed(0)} of ${(p.total / 1e6).toFixed(0)} MB (first time only)`;
      });
      ocrMsg = "Reading…"; panel(false);
      const out = await ocr(cv, { max_new_tokens:40 });
      guess = (out?.[0]?.generated_text || "").trim();
      ocrMsg = guess ? "" : "Couldn't make out any words. Try writing bigger.";
    }catch(e){
      console.error(e);
      ocrMsg = "The handwriting model didn't load. Check your connection, then tap Read it.";
      readSig = "";
    }finally{ reading = false; panel(false); }
  }

  /* ---------- panel ---------- */
  function panel(down){
    const W = app.canvas.width, H = app.canvas.height;
    const hd = pose ? heading(toPage(pose.tipS, W, H), toPage(pose.back, W, H)) : NaN;
    const tiles = (el, items) => { $p(el).innerHTML = items.map(([k, v]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join(""); };
    tiles("#main", [
      ["Pen angle", pose ? `${Math.round(pose.angle)}°` : "–"],
      ["Tip height", prefs.detect !== "auto" ? "–" : Number.isFinite(height) && pose ? `${Math.max(0, height * 1000).toFixed(1)} mm` : "–"],
      ["Ink", `${ink.toFixed(1)} cm`],
      ["Strokes / lifts", `${strokes.length} / ${lifts}`],
    ]);
    tiles("#grip", [
      ["Index bend", pose ? `${Math.round(pose.index)}°` : "–"], ["Thumb bend", pose ? `${Math.round(pose.thumb)}°` : "–"],
      ["Grip", pose ? `${pose.gripCm.toFixed(1)} cm` : "–"], ["Heading", Number.isFinite(hd) ? `${hd > 0 ? "+" : ""}${Math.round(hd)}°` : "–"],
      ["Cap height", pose ? `${(pose.capCm + Math.max(0, Number.isFinite(height) ? height * 100 : 0)).toFixed(1)} cm` : "–"], ["Pen length", `${prefs.penCm} cm`],
    ]);
    $p("#speed").innerHTML = pose ? `${speed.toFixed(1)}<small>cm/s</small>` : PH;
    const badge = $p("#badge"); badge.textContent = down ? "Pen down" : "Lifted"; badge.classList.toggle("on", down);
    $p("#guess").textContent = guess || "";
    $p("#ocr").textContent = ocrMsg; $p("#ocr").hidden = !ocrMsg;
    drawTrace(); drawSpeed(); draw3d();
  }
  const sizeCanvas = cv => {
    const w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)){ cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const c = cv.getContext("2d"); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
    return { c, w, h };
  };
  function drawTrace(){
    const { c, w, h } = sizeCanvas($p("#trace")), W = app.canvas.width, H = app.canvas.height;
    const pts = strokes.flatMap(s => s.pts.map(p => toPage(p, W, H)));
    if (!pts.length){ c.fillStyle = "rgba(255,255,255,.45)"; c.font = "14px Inter, sans-serif"; c.fillText("Your writing shows up here.", 14, h / 2 + 5); return; }
    const x0 = Math.min(...pts.map(p => p.x)), x1 = Math.max(...pts.map(p => p.x)), y0 = Math.min(...pts.map(p => p.y)), y1 = Math.max(...pts.map(p => p.y));
    const k = Math.min((w - 28) / Math.max(1, x1 - x0), (h - 24) / Math.max(1, y1 - y0)), ox = (w - (x1 - x0) * k) / 2, oy = (h - (y1 - y0) * k) / 2;
    c.strokeStyle = "#fff"; c.lineWidth = 2.5; c.lineCap = c.lineJoin = "round";
    for (const s of strokes){ c.beginPath(); s.pts.forEach((p, i) => { const q = toPage(p, W, H), x = (q.x - x0) * k + ox, y = (q.y - y0) * k + oy; i ? c.lineTo(x, y) : c.moveTo(x, y); }); c.stroke(); }
  }
  function drawSpeed(){
    const { c, w, h } = sizeCanvas($p("#spark"));
    if (speedHist.length < 2) return;
    const t1 = speedHist[speedHist.length - 1].t, max = Math.max(10, ...speedHist.map(p => p.v));
    for (let i = 1; i < speedHist.length; i++){
      const a = speedHist[i - 1], b = speedHist[i], X = p => w - (t1 - p.t) / 6000 * w, Y = p => h - 4 - p.v / max * (h - 8);
      c.strokeStyle = b.down ? "#6fdcff" : "rgba(255,255,255,.4)"; c.lineWidth = b.down ? 2.5 : 1.5;
      c.beginPath(); c.moveTo(X(a), Y(a)); c.lineTo(X(b), Y(b)); c.stroke();
    }
  }
  // Three-quarter view built from the tracked 3D hand: the hand, the virtual pen, and the paper under the
  // tip (lowered by the measured tip height, so a lift is visible). Turned like the trace.
  function draw3d(){
    const { c, w, h } = sizeCanvas($p("#view3d"));
    if (!pose || !view){ c.fillStyle = "rgba(255,255,255,.45)"; c.font = "14px Inter, sans-serif"; c.fillText("Show your writing hand.", 14, h / 2 + 5); return; }
    const { wl } = view, g3 = pose.g3, d3 = pose.d3, back = prefs.penCm - TIP_CM;
    const T3 = { x:g3.x + d3.x * TIP_CM / 100, y:g3.y + d3.y * TIP_CM / 100, z:g3.z + d3.z * TIP_CM / 100 };
    const B3 = { x:g3.x - d3.x * back / 100, y:g3.y - d3.y * back / 100, z:g3.z - d3.z * back / 100 };
    const lift = prefs.detect === "auto" && Number.isFinite(height) ? Math.max(0, height) : 0;
    // camera axes (x right, y down the picture, z away from the camera) to page axes turned like the trace
    const turn = (dx, dy) => prefs.rot === 90 ? [-dy, dx] : prefs.rot === 180 ? [-dx, -dy] : prefs.rot === 270 ? [dy, -dx] : [dx, dy];
    const scene = p => { const [X, Yd] = turn(p.x - T3.x, p.y - T3.y); return { X, Y:-Yd, Z:T3.z - p.z }; };  // Y up the page, Z up off the paper
    const az = 35 * Math.PI / 180, el = 20 * Math.PI / 180, k = Math.min(w * 0.9, h) * 6, ox = w * 0.58, oy = h * 0.68;
    const pr = ({ X, Y, Z }) => { const x = X * Math.cos(az) + Y * Math.sin(az), d = -X * Math.sin(az) + Y * Math.cos(az); return { x:ox + x * k, y:oy - (Z * Math.cos(el) + d * Math.sin(el)) * k }; };
    const line = (a, b) => { c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.stroke(); };
    const floor = -lift;
    // paper: 2 cm grid
    c.strokeStyle = "rgba(255,255,255,.1)"; c.lineWidth = 1;
    for (let i = -5; i <= 5; i++){
      line(pr({ X:i * 0.02, Y:-0.08, Z:floor }), pr({ X:i * 0.02, Y:0.1, Z:floor }));
      if (i >= -4 && i <= 5) line(pr({ X:-0.1, Y:i * 0.02, Z:floor }), pr({ X:0.1, Y:i * 0.02, Z:floor }));
    }
    // recent ink, laid on the paper around the tip
    c.strokeStyle = "rgba(255,255,255,.8)"; c.lineWidth = 1.5;
    for (const st of strokes.slice(-8)){
      c.beginPath();
      st.pts.slice(-150).forEach((p, i) => { const [X, Yd] = turn((p.x - pose.tipS.x) / pose.s, (p.y - pose.tipS.y) / pose.s), q = pr({ X, Y:-Yd, Z:floor }); i ? c.lineTo(q.x, q.y) : c.moveTo(q.x, q.y); });
      c.stroke();
    }
    const t = scene(T3), b = scene(B3);
    // pen shadow on the paper, and a drop line from a lifted tip
    c.strokeStyle = "rgba(0,0,0,.45)"; c.lineWidth = 6; c.lineCap = "round";
    line(pr({ ...t, Z:floor }), pr({ ...b, Z:floor }));
    if (lift > 0.0015){ c.strokeStyle = "rgba(111,220,255,.6)"; c.lineWidth = 1.5; c.setLineDash([3, 3]); line(pr(t), pr({ ...t, Z:floor })); c.setLineDash([]); }
    // hand
    const P = wl.map(p => pr(scene(p)));
    c.strokeStyle = "rgba(255,255,255,.7)"; c.lineWidth = 1.5;
    for (const [i, j] of HAND_LINKS) line(P[i], P[j]);
    c.fillStyle = "#fff"; for (const p of P){ c.beginPath(); c.arc(p.x, p.y, 2.2, 0, Math.PI * 2); c.fill(); }
    // pen
    c.strokeStyle = "#6fdcff"; c.lineWidth = 6; line(pr(t), pr(b));
    c.fillStyle = "#6fdcff"; const tp = pr(t); c.beginPath(); c.arc(tp.x, tp.y, 3.5, 0, Math.PI * 2); c.fill();
    c.fillStyle = "rgba(255,255,255,.9)"; c.font = "600 14px Inter, sans-serif";
    c.fillText(`${Math.round(pose.angle)}° pen angle`, 12, 22);
    if (lift > 0.0015) c.fillText(`${(lift * 1000).toFixed(1)} mm up`, 12, 42);
  }

  /* ---------- controls ---------- */
  // In Hold mode Space is the pen, even with a button focused (buttons still work with Enter);
  // only text fields keep their Space.
  function onKey(e){
    if (e.code !== "Space" || prefs.detect !== "hold" || e.target.matches("input:not([type=range]),textarea,select")) return;
    e.preventDefault(); holding = e.type === "keydown";
    $c("#hold")?.setAttribute("aria-pressed", holding);
  }
  function clearPage(){ strokes = []; cur = null; lifts = 0; ink = 0; guess = ""; ocrMsg = ""; readSig = ""; panel(false); }
  function renderLines(){
    $p("#lines").innerHTML = lines.length ? lines.map(l => `<li><span>${esc(l)}</span></li>`).join("") : `<li class="empty">Lines you keep show up here.</li>`;
  }
  function renderControls(){
    $c("#dAuto").setAttribute("aria-pressed", prefs.detect === "auto"); $c("#dHold").setAttribute("aria-pressed", prefs.detect === "hold");
    $c("#hold").hidden = prefs.detect !== "hold"; $c("#paperBtn").hidden = prefs.detect !== "auto"; $c("#sensWrap").hidden = prefs.detect !== "auto";
  }

  function mount(){
    $c = app.fill(app.controls, `
      <button class="btn big accent" id="hold" type="button" aria-pressed="false" hidden>Hold to write (or Space)</button>
      <div class="row">
        <div class="seg" role="group" aria-label="How pen down is detected"><button id="dAuto" type="button">Auto pen-down</button><button id="dHold" type="button">Hold</button></div>
        <button class="btn" id="paperBtn" type="button">Set paper</button>
      </div>
      <div class="row">
        <button class="btn primary" id="readBtn" type="button">Read it</button>
        <button class="btn" id="keepBtn" type="button">Keep line</button>
        <button class="btn" id="clearBtn" type="button">Clear</button>
      </div>
      <div class="row">
        <label class="field">Pen length <input id="penCm" type="number" min="8" max="20" step="0.5" inputmode="decimal"> cm</label>
        <button class="btn" id="rotBtn" type="button">Turn trace</button>
      </div>
      <label class="field" id="sensWrap" style="width:100%"><span style="white-space:nowrap">Lift sensitivity</span> <input id="sens" type="range" min="0.6" max="1.6" step="0.1"></label>
      <p class="note">Set the camera above the paper looking straight down (a phone on a stand or propped on books), with your whole hand in view. Write big, letters about 3 cm tall, one line at a time. Lift the pen clearly between words. For Auto, touch the pen to the paper and tap Set paper once.</p>`);
    $p = app.fill(app.panel, `
      <style>
        .dark{background:#15181d;border-radius:var(--radius);display:block;width:100%}
        #badge{font-size:12px;font-weight:600;padding:3px 10px;border-radius:999px;background:var(--soft);color:var(--muted)}
        #badge.on{background:#6fdcff;color:#06222c}
        #guess{margin-top:10px}
        #guess:empty::before{content:"Pause after a line and it reads it here.";color:var(--muted);font-size:15px;letter-spacing:0}
        #main{grid-template-columns:repeat(2,minmax(0,1fr))}
        #hold{touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
        #hold[aria-pressed=true]{background:var(--ink);border-color:var(--ink);color:var(--bg)}
      </style>
      <div class="row" style="justify-content:space-between;margin-bottom:8px"><h2 style="margin:0">What you wrote</h2><span id="badge">Lifted</span></div>
      <canvas id="trace" class="dark" style="height:130px"></canvas>
      <div class="big-out" id="guess" aria-live="polite"></div>
      <p class="callout" id="ocr" hidden></p>
      <div class="stats" id="main" style="margin-top:10px"></div>
      <h3>Air speed</h3>
      <div class="row" style="align-items:center;flex-wrap:nowrap">
        <div class="hero" id="speed" style="font-size:40px;margin:0;flex:none">${PH}</div>
        <canvas id="spark" class="dark" style="height:56px;flex:1"></canvas>
      </div>
      <h3>Simulated 3D</h3>
      <canvas id="view3d" class="dark" style="height:220px"></canvas>
      <div class="stats" id="grip" style="margin-top:10px"></div>
      <h3>Kept lines</h3>
      <ul class="list" id="lines"></ul>
      <div class="row" style="margin-top:10px"><button class="btn" id="copyBtn" type="button">Copy all</button><button class="btn" id="wipeBtn" type="button">Clear lines</button></div>
      <p class="note">The pen is estimated from your grip, and the distance to the paper from how big your hand looks, so tip height is a rough guide (about ±2 mm) and small lifts can be missed. The handwriting model reads neat lines best. It downloads once from Hugging Face, then reading happens on this device.</p>`);

    const hold = $c("#hold");
    hold.addEventListener("pointerdown", e => { e.preventDefault(); hold.setPointerCapture(e.pointerId); holding = true; hold.setAttribute("aria-pressed", "true"); });
    const up = () => { holding = false; hold.setAttribute("aria-pressed", "false"); };
    hold.addEventListener("pointerup", up); hold.addEventListener("pointercancel", up);
    hold.addEventListener("contextmenu", e => e.preventDefault());
    addEventListener("keydown", onKey); addEventListener("keyup", onKey);
    $c("#dAuto").onclick = () => { prefs.detect = "auto"; savePrefs(); state.reset(); renderControls(); };
    $c("#dHold").onclick = () => { prefs.detect = "hold"; savePrefs(); renderControls(); };
    $c("#paperBtn").onclick = () => {
      if (!pose){ toast("Show your hand with the pen touching the paper first."); return; }
      paper.touch(pose.tipS.x / app.canvas.width, pose.tipS.y / app.canvas.height, Z); state.reset(); toast("Paper set.");
    };
    $c("#readBtn").onclick = () => { if (!strokes.length){ toast("Write something first."); return; } if (!reading) read("manual" + Date.now()); };
    $c("#keepBtn").onclick = () => {
      if (!guess){ toast("Nothing read yet. Tap Read it first."); return; }
      lines.push(guess); app.store.set(TEXT_KEY, lines); renderLines(); clearPage();
    };
    $c("#clearBtn").onclick = clearPage;
    $c("#rotBtn").onclick = () => { prefs.rot = (prefs.rot + 90) % 360; savePrefs(); readSig = ""; panel(false); toast(`Trace turned ${prefs.rot}°`); };
    $c("#penCm").value = prefs.penCm;
    $c("#penCm").onchange = e => { prefs.penCm = Math.max(8, Math.min(20, parseFloat(e.target.value) || 14)); e.target.value = prefs.penCm; savePrefs(); };
    $c("#sens").value = prefs.sens;
    $c("#sens").oninput = e => { prefs.sens = +e.target.value; savePrefs(); thresholds(); };
    $p("#copyBtn").onclick = async () => { try{ await navigator.clipboard.writeText(lines.join("\n")); toast("Copied."); }catch{ toast("Copy was blocked by the browser."); } };
    $p("#wipeBtn").onclick = () => { lines = []; app.store.set(TEXT_KEY, lines); renderLines(); };
    renderControls(); renderLines(); panel(false);
  }

  return {
    camera:"environment", noMirror:true,
    models:{ hands:{ numHands:1 } },
    mount, frame,
    cameraChanged(){ depth.reset(); paper.reset(); state.reset(); maxZ = 0; },
    unmount(){ removeEventListener("keydown", onKey); removeEventListener("keyup", onKey); },
  };
}
