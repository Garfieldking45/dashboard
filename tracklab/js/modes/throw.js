// Throw speed: how fast a ball is moving, sized by the ball itself (you pick the ball type),
// and the peak speed of each throw or kick.
import { parseDets, unitStore } from "../lib/detect.js";
import { createTracker } from "../lib/tracker.js";
import { fit, median, fmtSpeed } from "../lib/stats.js";
const PH = '<span class="ph">–</span>';   // small gray placeholder for big readouts

const BALLS = [
  { id:"baseball",   label:"Baseball",    d:0.074 },
  { id:"softball",   label:"Softball",    d:0.097 },
  { id:"tennis",     label:"Tennis ball", d:0.067 },
  { id:"soccer",     label:"Soccer ball", d:0.22 },
  { id:"basketball", label:"Basketball",  d:0.24 },
  { id:"volleyball", label:"Volleyball",  d:0.21 },
];
const BALL_KEY = "tracklab.throw.ball", LOG_KEY = "tracklab.throw.log";

export default function throwSpeed(app){
  const tracker = createTracker({ maxAge:350 }), U = unitStore(app);
  let ball = BALLS.find(b => b.id === app.store.get(BALL_KEY, "soccer")) || BALLS[3];
  let units = U.get(), throws = app.store.get(LOG_KEY, []);
  const info = new Map();      // track id -> { peak, n } kept until the throw is recorded
  let $c, $p;

  // Speed from a best-fit line through the last quarter second of positions, scaled by the ball's size.
  function measure(t, now){
    const pts = t.hist.filter(p => now - p.t <= 250);
    if (pts.length < 3) return null;
    const fx = fit(pts, "cx"), fy = fit(pts, "cy");
    if (!fx || !fy) return null;
    const size = median(t.hist.slice(-6).map(p => (p.w + p.h) / 2)), scale = size / ball.d;
    const v = Math.hypot(fx.v, fy.v) / scale, se = Math.hypot(fx.se, fy.se) / scale;
    return { v, steady: se < 0.25 * v + 0.5 };
  }

  function frame(now){
    const { canvas, ctx } = app, W = canvas.width, H = canvas.height;
    tracker.update(parseDets(app.run("object"), n => n === "sports ball"), now);
    ctx.clearRect(0, 0, W, H);
    for (const t of tracker.tracks.values()){
      const m = t.lastSeen === now ? measure(t, now) : null;
      const i = info.get(t.id) ?? { peak:0, n:0 }; info.set(t.id, i);
      if (m?.steady){ i.n++; i.peak = Math.max(i.peak, m.v); }
      if (t.lastSeen !== now) continue;
      // trail
      ctx.strokeStyle = "rgba(242,194,48,.9)"; ctx.lineWidth = Math.max(2, W / 300); ctx.beginPath();
      t.hist.forEach((p, k) => { const x = app.vx(p.cx); k ? ctx.lineTo(x, p.cy) : ctx.moveTo(x, p.cy); }); ctx.stroke();
      app.drawBox(t.box, "#f2c230", m ? fmtSpeed(m.v, units) : "ball");
    }
    // A throw ends when its ball has been gone for a moment: record its peak.
    for (const [id, i] of info){
      if (tracker.tracks.has(id)) continue;
      info.delete(id);
      if (i.n >= 2 && i.peak > 2){ throws.unshift({ v:i.peak, ball:ball.label, at:Date.now() }); throws = throws.slice(0, 20); app.store.set(LOG_KEY, throws); app.beep(990, 90); render(); }
    }
    app.setTag(tracker.tracks.size ? "Ball in view" : "Waiting for a ball");
  }

  function render(){
    const last = throws[0], best = throws.reduce((m, t) => Math.max(m, t.v), 0);
    $p("#last").innerHTML = last ? `${fmtSpeed(last.v, units).replace(/ (\S+)$/, "<small>$1</small>")}` : PH;
    $p("#best").textContent = best ? fmtSpeed(best, units) : "–";
    $p("#count").textContent = throws.length;
    $p("#log").innerHTML = throws.length ? throws.map(t => `<li><span>${fmtSpeed(t.v, units)}</span><span class="meta">${t.ball} · ${new Date(t.at).toLocaleTimeString([], { hour:"numeric", minute:"2-digit" })}</span></li>`).join("")
      : `<li class="empty">No throws yet. Throw or kick the ball across the camera's view.</li>`;
  }

  function mount(){
    $c = app.fill(app.controls, `
      <div class="row">
        <label class="field">Ball <select id="ball">${BALLS.map(b => `<option value="${b.id}">${b.label}</option>`).join("")}</select></label>
        <div class="seg" role="group" aria-label="Units"><button id="uMph">mph</button><button id="uKmh">km/h</button></div>
      </div>
      <p class="note">Prop the phone up to the side so the ball flies across the picture, not toward it. Bright light helps; a blurry ball gets missed.</p>`);
    $p = app.fill(app.panel, `
      <h2>Last throw</h2>
      <div class="hero" id="last"><span class="ph">–</span></div>
      <div class="stats"><div class="stat"><b id="best">–</b><span>best</span></div><div class="stat"><b id="count">0</b><span>throws</span></div></div>
      <ul class="list" id="log"></ul>
      <div class="row" style="margin-top:12px"><button class="btn" id="clear" type="button">Clear history</button></div>
      <p class="note">An estimate from the ball's size in the picture. Normal phone cameras film about 30 frames a second, so very fast pitches can blur too much to measure; kicks and tosses work best.</p>`);
    $c("#ball").value = ball.id;
    $c("#ball").onchange = e => { ball = BALLS.find(b => b.id === e.target.value); app.store.set(BALL_KEY, ball.id); };
    const setUnits = u => { units = u; U.set(u); $c("#uMph").setAttribute("aria-pressed", u === "mph"); $c("#uKmh").setAttribute("aria-pressed", u === "kmh"); render(); };
    $c("#uMph").onclick = () => setUnits("mph"); $c("#uKmh").onclick = () => setUnits("kmh");
    $p("#clear").onclick = () => { throws = []; app.store.set(LOG_KEY, throws); render(); };
    setUnits(units);
  }

  return { camera:"environment", models:{ object:{ scoreThreshold:0.25, maxResults:5 } }, mount, frame, cameraChanged(){ tracker.clear(); }, unmount(){} };
}
