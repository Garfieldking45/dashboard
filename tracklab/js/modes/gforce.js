// G-force meter. "Felt g" is what your body feels (1.0 sitting still, near 0 at the top of a drop,
// 3+ in a tight loop). "Push" is the acceleration from speeding up, braking or turning, without gravity.
import { motionAccess, listenMotion, motionMessage } from "../lib/sensors.js";
const PH = '<span class="ph">–</span>';   // small gray placeholder for big readouts

const REC_KEY = "tracklab.gforce.records";
const G = 9.81;

export default function gforce(app){
  let rec = { maxFelt:0, minFelt:Infinity, maxPush:0, ...app.store.get(REC_KEY, {}) };
  if (!Number.isFinite(rec.minFelt)) rec.minFelt = Infinity;      // "no record yet" doesn't survive saving
  let stopListen = null, felt = 1, push = 0, dir = { x:0, y:0 }, grav = null, hist = [], lastDraw = 0, $c, $p;

  async function start(){
    const r = await motionAccess();
    if (r !== "ok"){ msg(motionMessage(r), true); return; }
    msg("Measuring. Records save automatically.");
    stopListen = listenMotion(s => {
      felt = felt * 0.7 + (s.mag / G) * 0.3;
      // Without gravity: use the phone's own value when it has one, otherwise remove a slow average.
      let lx, ly, lz;
      if (s.lin){ ({ x:lx, y:ly, z:lz } = s.lin); }
      else {
        grav = grav ? { x:grav.x * 0.95 + s.ax * 0.05, y:grav.y * 0.95 + s.ay * 0.05, z:grav.z * 0.95 + s.az * 0.05 } : { x:s.ax, y:s.ay, z:s.az };
        lx = s.ax - grav.x; ly = s.ay - grav.y; lz = s.az - grav.z;
      }
      push = push * 0.7 + Math.hypot(lx, ly, lz) / G * 0.3;
      dir = { x:dir.x * 0.8 + lx / G * 0.2, y:dir.y * 0.8 + ly / G * 0.2 };
      hist.push({ t:s.t, g:felt }); while (hist.length && s.t - hist[0].t > 20000) hist.shift();
      let changed = false;
      if (felt > rec.maxFelt){ rec.maxFelt = felt; changed = true; }
      if (felt < rec.minFelt){ rec.minFelt = felt; changed = true; }
      if (push > rec.maxPush){ rec.maxPush = push; changed = true; }
      if (changed) app.store.set(REC_KEY, rec);
      if (s.t - lastDraw > 100){ lastDraw = s.t; render(); }
    }, () => { msg(motionMessage("unsupported"), true); stop(); });
    render();
  }
  function stop(){ stopListen?.(); stopListen = null; render(); }
  function msg(t, bad = false){ const el = $p("#msg"); el.textContent = t; el.className = `callout ${bad ? "bad" : ""}`; }

  function render(){
    $p("#felt").innerHTML = stopListen ? `${felt.toFixed(2)}<small>g</small>` : PH;
    $p("#grid").innerHTML = [
      ["Push now", stopListen ? `${push.toFixed(2)} g` : "–"], ["Highest felt", rec.maxFelt ? `${rec.maxFelt.toFixed(2)} g` : "–"],
      ["Lowest felt", Number.isFinite(rec.minFelt) ? `${rec.minFelt.toFixed(2)} g` : "–"], ["Biggest push", rec.maxPush ? `${rec.maxPush.toFixed(2)} g` : "–"],
    ].map(([k, v]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join("");
    $c("#go").textContent = stopListen ? "Stop" : "Start";
    drawChart(); drawDial();
  }
  function drawChart(){
    const cv = $p("#chart"), w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr)){ cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const c = cv.getContext("2d"); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
    const y = g => h - (Math.min(3, Math.max(0, g)) / 3) * (h - 10) - 5;
    c.strokeStyle = "rgba(128,128,128,.35)"; c.lineWidth = 1;
    for (const g of [0, 1, 2, 3]){ c.beginPath(); c.moveTo(0, y(g)); c.lineTo(w, y(g)); c.stroke(); c.fillStyle = "rgba(128,128,128,.9)"; c.font = "11px Inter, sans-serif"; c.fillText(`${g} g`, 4, y(g) - 3); }
    if (hist.length < 2) return;
    const t1 = hist[hist.length - 1].t;
    c.strokeStyle = "#d6452b"; c.lineWidth = 2; c.beginPath();
    hist.forEach((p, i) => { const x = w - (t1 - p.t) / 20000 * w; i ? c.lineTo(x, y(p.g)) : c.moveTo(x, y(p.g)); }); c.stroke();
  }
  // Where the push points, relative to the phone (screen up = top of the circle). Edge of the circle = 1 g.
  function drawDial(){
    const cv = $p("#dial"), s = cv.clientWidth, dpr = devicePixelRatio || 1;
    if (cv.width !== Math.round(s * dpr)){ cv.width = cv.height = Math.round(s * dpr); }
    const c = cv.getContext("2d"); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, s, s);
    const r = s / 2 - 4;
    c.strokeStyle = "rgba(128,128,128,.5)"; c.lineWidth = 1;
    for (const k of [0.5, 1]){ c.beginPath(); c.arc(s / 2, s / 2, r * k, 0, Math.PI * 2); c.stroke(); }
    c.beginPath(); c.moveTo(s / 2, 4); c.lineTo(s / 2, s - 4); c.moveTo(4, s / 2); c.lineTo(s - 4, s / 2); c.stroke();
    const px = s / 2 + Math.max(-1, Math.min(1, dir.x)) * r, py = s / 2 - Math.max(-1, Math.min(1, dir.y)) * r;
    c.fillStyle = "#d6452b"; c.beginPath(); c.arc(px, py, 7, 0, Math.PI * 2); c.fill();
  }

  function mount(){
    $c = app.fill(app.controls, `
      <div class="row">
        <button class="btn big accent" id="go" type="button">Start</button>
        <button class="btn" id="reset" type="button">Reset records</button>
      </div>
      <p class="note">For rides, keep the phone secured in a pocket or zipped bag. In a car, set it flat and still (a mount or cup holder).</p>`);
    $p = app.fill(app.panel, `
      <h2>Felt g-force</h2>
      <p class="callout" id="msg">Tap Start.</p>
      <div class="hero" id="felt"><span class="ph">–</span></div>
      <div class="stats" id="grid"></div>
      <h3>Last 20 seconds</h3>
      <canvas class="chart" id="chart"></canvas>
      <div class="row" style="margin-top:14px;align-items:flex-start">
        <canvas id="dial" style="width:140px;height:140px;flex:none"></canvas>
        <p class="note" style="flex:1 1 180px;margin:0">The dot shows which way the push points, relative to your phone's screen. Outer ring = 1 g.</p>
      </div>
      <p class="note">Phone sensors usually top out around 8 to 16 g, far above any ride. Bumps and vibration add short spikes.</p>`);
    $c("#go").onclick = () => stopListen ? stop() : start();
    $c("#reset").onclick = () => { rec = { maxFelt:0, minFelt:Infinity, maxPush:0 }; app.store.set(REC_KEY, { maxFelt:0, maxPush:0 }); render(); };
    render();
  }

  return { camera:null, mount, unmount(){ stop(); } };
}
