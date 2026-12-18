// Jump height: hold the phone against your chest and jump. In the air the phone is in free fall and reads
// about 0 g, so the hang time gives the height (h = g x t² / 8).
import { createJumpDetector } from "../lib/counters.js";
import { motionAccess, listenMotion, motionMessage } from "../lib/sensors.js";
const PH = '<span class="ph">–</span>';   // small gray placeholder for big readouts

const LOG_KEY = "tracklab.jump.log", UNIT_KEY = "tracklab.jump.units";

export default function jump(app){
  let units = app.store.get(UNIT_KEY, "in") === "cm" ? "cm" : "in", log = app.store.get(LOG_KEY, []);
  let stopListen = null, det = null, rest = [], phase = "idle", $c, $p;
  const fmt = m => units === "cm" ? `${Math.round(m * 100)} cm` : `${(m * 39.37).toFixed(1)} in`;

  async function start(){
    const r = await motionAccess();
    if (r !== "ok"){ setMsg(motionMessage(r), true); return; }
    phase = "settling"; rest = []; det = null; setMsg("Hold still for a second…");
    stopListen = listenMotion(s => {
      if (phase === "settling"){
        rest.push(s.mag);
        if (rest.length >= 50){
          const avg = rest.reduce((a, b) => a + b, 0) / rest.length;
          det = createJumpDetector(9.81, avg); phase = "ready"; setMsg("Ready. Jump!"); app.beep(660, 120);
        }
        return;
      }
      const ev = det.feed(s.mag, s.t);
      if (det.inAir && phase !== "air"){ phase = "air"; setMsg("In the air…"); }
      if (!det.inAir && phase === "air"){ phase = "ready"; setMsg("Ready. Jump!"); }
      if (ev){
        log.unshift({ h:ev.height, t:ev.flight, at:Date.now() }); log = log.slice(0, 20); app.store.set(LOG_KEY, log);
        app.beep(990, 120); render();
      }
    }, () => { setMsg(motionMessage("unsupported"), true); stop(); });
    render();
  }
  function stop(){ stopListen?.(); stopListen = null; phase = "idle"; render(); }
  function setMsg(t, bad = false){ const el = $p("#msg"); el.textContent = t; el.className = `callout ${bad ? "bad" : phase === "ready" ? "good" : ""}`; }

  function render(){
    const last = log[0], best = log.reduce((m, j) => Math.max(m, j.h), 0);
    $p("#last").innerHTML = last ? fmt(last.h).replace(/ (\S+)$/, "<small>$1</small>") : PH;
    $p("#hang").textContent = last ? `${last.t.toFixed(2)} s hang time` : "";
    $p("#best").textContent = best ? fmt(best) : "–";
    $p("#count").textContent = log.length;
    $p("#log").innerHTML = log.length ? log.map(j => `<li><span>${fmt(j.h)}</span><span class="meta">${j.t.toFixed(2)} s · ${new Date(j.at).toLocaleTimeString([], { hour:"numeric", minute:"2-digit" })}</span></li>`).join("") : `<li class="empty">Your jumps show up here.</li>`;
    $c("#go").textContent = phase === "idle" ? "Start" : "Stop";
  }

  function mount(){
    $c = app.fill(app.controls, `
      <div class="row">
        <button class="btn big accent" id="go" type="button">Start</button>
        <div class="seg" role="group" aria-label="Units"><button id="uIn">inches</button><button id="uCm">cm</button></div>
      </div>
      <p class="note">Hold the phone flat against your chest with both hands, then jump straight up and land on your feet with soft knees. Keep a firm grip.</p>`);
    $p = app.fill(app.panel, `
      <h2>Last jump</h2>
      <p class="callout" id="msg">Tap Start, then jump.</p>
      <div class="hero" id="last"><span class="ph">–</span></div>
      <p class="note" id="hang" style="margin:-4px 0 12px"></p>
      <div class="stats"><div class="stat"><b id="best">–</b><span>best</span></div><div class="stat"><b id="count">0</b><span>jumps</span></div></div>
      <ul class="list" id="log"></ul>
      <div class="row" style="margin-top:12px"><button class="btn" id="clear" type="button">Clear</button></div>
      <p class="note">Measures how high your body rises from hang time. Tucking your legs makes the hang time longer, which reads higher than you rose. Accurate to about an inch with a steady grip.</p>`);
    const setUnits = u => { units = u; app.store.set(UNIT_KEY, u); $c("#uIn").setAttribute("aria-pressed", u === "in"); $c("#uCm").setAttribute("aria-pressed", u === "cm"); render(); };
    $c("#uIn").onclick = () => setUnits("in"); $c("#uCm").onclick = () => setUnits("cm");
    $c("#go").onclick = () => phase === "idle" ? start() : stop();
    $p("#clear").onclick = () => { log = []; app.store.set(LOG_KEY, log); render(); };
    setUnits(units);
  }

  return { camera:null, mount, unmount(){ stop(); } };
}
