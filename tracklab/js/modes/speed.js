// Speed (SpeedScope): live speed of every person and vehicle in view, with camera-shake cancelling.
// Same storage keys as the old page, so a saved scale and mode carry over.
import { createSpeedEngine, frameLuma } from "../lib/speedcore.js";

const CAL_KEY = "speedscope.cal.v1", MODE_KEY = "speedscope.mode.v1", UNIT_KEY = "speedscope.units";
const VEHICLES = new Set(["car","truck","bus","motorcycle","bicycle","train","boat"]);
const COLORS = { person:"#2fa36b", car:"#d6452b", truck:"#e8913a", bus:"#e8913a", motorcycle:"#4f7fe0", bicycle:"#4f7fe0", default:"#8a8d93" };

export default function speed(app){
  const { esc, toast } = app;
  const E = createSpeedEngine(), acv = document.createElement("canvas");
  let cal = loadCal(), scaleMode = app.store.get(MODE_KEY, "auto") === "manual" ? "manual" : "auto";
  let units = app.store.get(UNIT_KEY, "mph") === "kmh" ? "kmh" : "mph", filter = "all", running = true;
  let calMode = false, calPts = [], lastRows = 0, now0 = 0;
  let $c, $p;

  function loadCal(){ const c = app.store.get(CAL_KEY, null); return c && c.pixelDist > 0 && c.meters > 0 ? c : null; }
  const metric = () => scaleMode === "auto" || !!cal;
  const speedText = v => !Number.isFinite(v) ? "…" : !metric() ? `${Math.round(v)} px/s` : units === "mph" ? `${Math.round(v * 2.2369)} mph` : `${Math.round(v * 3.6)} km/h`;
  const trackText = t => t.far ? "too far" : !Number.isFinite(t.speed) ? "…" : t.moving ? speedText(t.speed) : "still";
  const wanted = n => filter === "vehicle" ? VEHICLES.has(n) : filter === "person" ? n === "person" : VEHICLES.has(n) || n === "person";
  const configure = () => E.configure({ scaleMode, cal, facing:app.cam.facing });

  function frame(now){
    if (!running) return;
    const { canvas, ctx } = app, W = canvas.width, H = canvas.height;
    const res = app.run("object"), boxes = [], dets = [];
    for (const d of res?.detections || []){
      const c = d.categories?.[0], b = d.boundingBox;
      if (!c || !b) continue;
      const box = { x:b.originX, y:b.originY, w:b.width, h:b.height, cls:c.categoryName };
      boxes.push(box);                                 // every object is left out of the camera-motion check
      if (wanted(box.cls)) dets.push(box);
    }
    try{ E.updateCamera(frameLuma(app.video, acv, E.AW), boxes, W, H, now); }catch{ E.breakCamera(now); }
    now0 = now;
    E.updateTracks(dets, now, W, H);
    const steady = now >= E.cam.steadyAt;
    app.setTag(steady ? "Live" : "Hold steady", !steady);

    ctx.clearRect(0, 0, W, H);
    if (calMode){ drawCal(); return; }
    for (const t of E.tracks.values()){
      if (now - t.lastSeen > 120) continue;
      app.drawBox(t.box, COLORS[t.cls] || COLORS.default, `${t.cls} · ${trackText(t)}`);
    }
    if (now - lastRows > 160){ lastRows = now; renderRows(); }
  }
  function drawCal(){
    const { ctx, canvas } = app;
    ctx.strokeStyle = ctx.fillStyle = "#d6452b";
    ctx.lineWidth = Math.max(3, canvas.width / 240);
    for (const p of calPts){ ctx.beginPath(); ctx.arc(app.vx(p.x), p.y, ctx.lineWidth * 2, 0, 7); ctx.fill(); }
    if (calPts.length === 2){ ctx.beginPath(); ctx.moveTo(app.vx(calPts[0].x), calPts[0].y); ctx.lineTo(app.vx(calPts[1].x), calPts[1].y); ctx.stroke(); }
  }

  function renderRows(){
    const live = [...E.tracks.values()].filter(t => now0 - t.lastSeen < 300 && !t.far && t.moving && Number.isFinite(t.speed)).sort((a, b) => b.speed - a.speed);
    const tb = $p("#rows");
    if (!live.length){ tb.innerHTML = `<tr><td colspan="3" class="empty">Nothing moving yet.</td></tr>`; return; }
    tb.innerHTML = live.slice(0, 12).map(t => `<tr>
      <td><span class="dot" style="background:${COLORS[t.cls] || COLORS.default}"></span>${esc(t.cls)} #${t.id}</td>
      <td class="num">${esc(speedText(t.speed))}</td>
      <td class="num" style="color:var(--muted)">${metric() && t.maxSpeed > 0 ? esc(speedText(t.maxSpeed)) : "—"}</td></tr>`).join("");
  }
  function renderCalState(){
    const el = $p("#calState");
    $p("#mAuto").setAttribute("aria-pressed", scaleMode === "auto");
    $p("#mManual").setAttribute("aria-pressed", scaleMode === "manual");
    if (scaleMode === "auto"){ el.className = "callout good"; el.textContent = "Auto scale is on. Each object is sized by its height (people about 1.7 m, cars about 1.55 m), so there's nothing to set up."; }
    else if (cal){ el.className = "callout good"; el.textContent = `My scale: ${cal.pixelDist.toFixed(0)} px = ${cal.meters.toFixed(2)} m. Tap "Set scale" to redo.`; }
    else { el.className = "callout bad"; el.textContent = "Not calibrated. Speeds show in pixels per second until you set the scale."; }
  }
  function setScaleMode(m){
    scaleMode = m; app.store.set(MODE_KEY, m);
    E.tracks.clear(); configure(); renderCalState(); renderRows();
    if (m === "manual" && !cal) startCal();
  }
  function startCal(){
    calMode = true; calPts = [];
    $c("#calBox").hidden = false;
    ["#calDist","#calUnit","#calSave"].forEach(s => $c(s).disabled = true);
    $c("#calMsg").textContent = "Tap two points on the picture a known distance apart (flat ground is best).";
  }
  function endCal(){ calMode = false; calPts = []; $c("#calBox").hidden = true; $c("#calDist").value = ""; }
  function onTap(e){
    if (!calMode || calPts.length >= 2) return;
    calPts.push(app.tapToImage(e));
    $c("#calMsg").textContent = calPts.length === 1 ? "Now tap the second point." : "Type the real distance between the two points.";
    if (calPts.length === 2){ ["#calDist","#calUnit","#calSave"].forEach(s => $c(s).disabled = false); $c("#calDist").focus(); }
  }

  function mount(){
    $c = app.fill(app.controls, `
      <div class="row">
        <button class="btn primary" id="runBtn" type="button">Pause</button>
        <button class="btn" id="calBtn" type="button">Set scale</button>
        <div class="seg" role="group" aria-label="Units"><button id="uMph">mph</button><button id="uKmh">km/h</button></div>
        <label class="field">Track <select id="filter"><option value="all">everything</option><option value="vehicle">vehicles</option><option value="person">people</option></select></label>
      </div>
      <div class="row callout" id="calBox" hidden>
        <span id="calMsg" style="flex:1 1 100%"></span>
        <label class="field"><input id="calDist" type="number" min="0" step="0.1" inputmode="decimal" placeholder="distance" aria-label="Real distance"></label>
        <label class="field"><select id="calUnit" aria-label="Distance unit"><option value="m">meters</option><option value="ft">feet</option></select></label>
        <button class="btn primary" id="calSave" type="button">Save scale</button>
        <button class="btn" id="calCancel" type="button">Cancel</button>
      </div>
      <p class="note">Handheld is fine. It cancels out shake and keeps up if you pan to follow a car. Stand still while you film; propped up at chest height gives the steadiest numbers.</p>`);
    $p = app.fill(app.panel, `
      <h2>Live speeds</h2>
      <p class="sub">Everything moving in view, fastest first.</p>
      <div class="seg" role="group" aria-label="Scale" style="margin-bottom:10px"><button id="mAuto">Auto scale</button><button id="mManual">My scale</button></div>
      <p class="callout" id="calState"></p>
      <table><thead><tr><th>Object</th><th>Now</th><th>Top</th></tr></thead><tbody id="rows"></tbody></table>
      <p class="note">An estimate, not a radar gun. Walking while you film throws it off. Auto scale assumes average sizes, so kids read fast and SUVs a little slow. My scale only measures sideways movement, best at the distance of your line.</p>`);
    const setUnits = u => { units = u; app.store.set(UNIT_KEY, u); $c("#uMph").setAttribute("aria-pressed", u === "mph"); $c("#uKmh").setAttribute("aria-pressed", u === "kmh"); renderRows(); };
    setUnits(units);
    $c("#uMph").onclick = () => setUnits("mph");
    $c("#uKmh").onclick = () => setUnits("kmh");
    $c("#filter").onchange = e => { filter = e.target.value; E.tracks.clear(); };
    $c("#runBtn").onclick = e => {
      running = !running; e.target.textContent = running ? "Pause" : "Resume";
      app.setTag(running ? "Live" : "Paused"); if (running) E.resetCamera();
    };
    $c("#calBtn").onclick = startCal;
    $c("#calCancel").onclick = () => { endCal(); if (scaleMode === "manual" && !cal) setScaleMode("auto"); };
    $c("#calSave").onclick = () => {
      const v = parseFloat($c("#calDist").value);
      if (!(v > 0)){ toast("Enter a distance greater than 0."); return; }
      const meters = $c("#calUnit").value === "ft" ? v * 0.3048 : v;
      const pixelDist = Math.hypot(calPts[1].x - calPts[0].x, calPts[1].y - calPts[0].y);
      if (pixelDist < 5){ toast("Those points are too close together."); return; }
      cal = { pixelDist, meters }; app.store.set(CAL_KEY, cal);
      endCal(); setScaleMode("manual"); toast("Scale saved. Switched to My scale.");
    };
    $p("#mAuto").onclick = () => { if (calMode) endCal(); setScaleMode("auto"); };
    $p("#mManual").onclick = () => setScaleMode("manual");
    app.canvas.addEventListener("click", onTap);
    renderCalState(); renderRows();
  }

  return {
    camera:"environment",
    models:{ object:{ scoreThreshold:0.4, maxResults:10 } },
    mount,
    start(){ configure(); E.resetCamera(); app.setTag("Live"); },
    frame,
    cameraChanged(){ E.resetCamera(); E.tracks.clear(); configure(); if (scaleMode === "manual") toast("Switched camera. Redo your scale if the view changed."); },
    unmount(){ app.canvas.removeEventListener("click", onTap); },
  };
}
