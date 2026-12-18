// Distance finder: how far away people and vehicles are, from how tall they look.
// distance = focal length (px) x real height / height in the picture (px).
import { parseDets } from "../lib/detect.js";
import { createTracker } from "../lib/tracker.js";

const REF = { person:1.7, car:1.55, truck:2.3, bus:3.1, bicycle:1.05, motorcycle:1.2, "stop sign":0.76 };
const FOCAL_KEY = "tracklab.focal", UNIT_KEY = "tracklab.distUnits";
const fmt = (m, u) => u === "m" ? (m < 10 ? `${m.toFixed(1)} m` : `${Math.round(m)} m`) : `${Math.round(m * 3.28084)} ft`;

export default function distance(app){
  const { esc, toast } = app;
  const tracker = createTracker({ maxAge:600 });
  let units = app.store.get(UNIT_KEY, "ft") === "m" ? "m" : "ft";
  let calib = app.store.get(FOCAL_KEY, {});           // facing -> focal length as a fraction of frame width
  let picking = false, lastRows = 0, rows = [], $c, $p;

  const focal = W => { const f = calib[app.cam.facing || "webcam"]; return f ? f * W : app.focal(W); };

  function frame(now){
    const { canvas, ctx } = app, W = canvas.width, H = canvas.height, F = focal(W);
    tracker.update(parseDets(app.run("object"), n => n in REF), now);
    ctx.clearRect(0, 0, W, H);
    rows = [];
    for (const t of tracker.tracks.values()){
      if (t.lastSeen !== now) continue;
      const b = t.box, cut = b.y <= 3 || b.y + b.h >= H - 3;
      if (!cut){
        const d = F * REF[t.cls] / b.h;
        t.data.d = t.data.d ? t.data.d * 0.75 + d * 0.25 : d;      // smooth out box jitter
      }
      const label = cut ? `${t.cls} · partly out of view` : `${t.cls} · ${fmt(t.data.d, units)}`;
      app.drawBox(b, picking && t.cls === "person" ? "#f2c230" : "#4f7fe0", label);
      if (!cut) rows.push(t);
    }
    app.setTag(picking ? "Tap the person you measured" : rows.length ? "Measuring" : "Looking for people and vehicles", picking);
    if (now - lastRows > 250){ lastRows = now; render(); }
  }

  function render(){
    const list = rows.slice().sort((a, b) => a.data.d - b.data.d);
    $p("#rows").innerHTML = list.length ? list.map(t => `<li><span>${esc(t.cls)} #${t.id}</span><b style="font-variant-numeric:tabular-nums">${fmt(t.data.d, units)}</b></li>`).join("")
      : `<li class="empty">No people or vehicles fully in view.</li>`;
    const cal = calib[app.cam.facing || "webcam"];
    $p("#calState").className = `callout ${cal ? "good" : ""}`;
    $p("#calState").textContent = cal ? "Calibrated for this camera." : "Using a typical phone camera's zoom. Calibrate once for better accuracy.";
  }

  function onTap(e){
    if (!picking) return;
    if (!(parseFloat($c("#calDist").value) > 0)){ toast("Enter the distance first."); return; }
    const p = app.tapToImage(e);
    const hit = [...tracker.tracks.values()].find(t => t.cls === "person" && p.x >= t.box.x && p.x <= t.box.x + t.box.w && p.y >= t.box.y && p.y <= t.box.y + t.box.h);
    if (!hit){ toast("Tap inside a person's box."); return; }
    const dist = parseFloat($c("#calDist").value), height = parseFloat($c("#calHeight").value);
    const dm = units === "m" ? dist : dist * 0.3048, hm = units === "m" ? height / 100 : height * 0.0254;
    // focal = distance x height in picture / real height
    calib[app.cam.facing || "webcam"] = dm * hit.box.h / hm / app.canvas.width;
    app.store.set(FOCAL_KEY, calib);
    picking = false; $c("#calBox").hidden = true; tracker.clear();
    toast("Calibrated."); render();
  }

  function mount(){
    $c = app.fill(app.controls, `
      <div class="row">
        <div class="seg" role="group" aria-label="Units"><button id="uFt">feet</button><button id="uM">meters</button></div>
        <button class="btn" id="calBtn" type="button">Calibrate</button>
      </div>
      <div class="callout row" id="calBox" hidden>
        <span style="flex:1 1 100%">Have someone stand a known distance away, fully in view. Enter the distance and their height, then tap them.</span>
        <label class="field">Distance <input id="calDist" type="number" min="1" step="0.5" inputmode="decimal"></label>
        <label class="field">Their height <input id="calHeight" type="number" min="50" step="1" inputmode="decimal"> <span id="hUnit"></span></label>
        <button class="btn" id="calCancel" type="button">Cancel</button>
      </div>
      <p class="note">Works for people, cars, trucks, buses, bikes and stop signs that are fully in view.</p>`);
    $p = app.fill(app.panel, `
      <h2>How far away</h2>
      <p class="callout" id="calState"></p>
      <ul class="list" id="rows"></ul>
      <p class="note">An estimate. It assumes typical sizes (adults about 1.7 m, cars about 1.55 m tall), so a kid or a tall truck reads off. Expect about 15 to 25% error before calibrating.</p>`);
    const setUnits = u => {
      units = u; app.store.set(UNIT_KEY, u);
      $c("#uFt").setAttribute("aria-pressed", u === "ft"); $c("#uM").setAttribute("aria-pressed", u === "m");
      $c("#calDist").placeholder = u === "m" ? "meters" : "feet";
      $c("#calHeight").value = u === "m" ? 170 : 67; $c("#hUnit").textContent = u === "m" ? "cm" : "in";
      render();
    };
    $c("#uFt").onclick = () => setUnits("ft"); $c("#uM").onclick = () => setUnits("m");
    $c("#calBtn").onclick = () => { picking = true; $c("#calBox").hidden = false; $c("#calDist").focus(); };
    $c("#calCancel").onclick = () => { picking = false; $c("#calBox").hidden = true; };
    app.canvas.addEventListener("click", onTap);
    setUnits(units);
  }

  return {
    camera:"environment",
    models:{ object:{ scoreThreshold:0.4, maxResults:10 } },
    mount, frame,
    cameraChanged(){ tracker.clear(); render(); },
    unmount(){ app.canvas.removeEventListener("click", onTap); },
  };
}
