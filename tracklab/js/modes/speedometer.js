// Speedometer: your own speed from GPS, with top and average speed, distance, trip time, an alert speed,
// and a windshield mode (mirrored digits that reflect correctly off a car windshield at night).
import { haversine, fmtDist, fmtTime, MPH, KMH } from "../lib/stats.js";
import { unitStore } from "../lib/detect.js";
const PH = '<span class="ph">–</span>';   // small gray placeholder for big readouts

const ALERT_KEY = "tracklab.speedo.alert";

export default function speedometer(app){
  const { toast } = app, U = unitStore(app);
  let units = U.get(), watch = null, running = false, alertAt = app.store.get(ALERT_KEY, 0), alerted = false;
  let speed = 0, top = 0, dist = 0, moving = 0, elapsed = 0, startedAt = 0, prevFix = null, lastFixAt = 0, acc = null, ticker = null;
  let $c, $p;

  const shown = mps => Math.round(mps * (units === "kmh" ? KMH : MPH));
  const unitName = () => units === "kmh" ? "km/h" : "mph";

  function onFix(pos){
    const c = pos.coords, t = pos.timestamp || Date.now();
    acc = c.accuracy; lastFixAt = performance.now();
    if (acc > 30){ render(); return; }           // too vague to trust for speed or distance
    let v = c.speed != null && c.speed >= 0 ? c.speed : null;
    if (prevFix){
      const d = haversine(prevFix.lat, prevFix.lon, c.latitude, c.longitude), dt = (t - prevFix.t) / 1000;
      if (v === null && dt > 0.5) v = d / dt;
      const vNow = v ?? 0;
      if (dt > 0 && vNow > 0.7 && d > 1){ dist += d; moving += dt; }
    }
    if (v !== null){
      speed = v < 0.5 ? 0 : speed ? speed * 0.4 + v * 0.6 : v;     // GPS wanders a little when you stand still
      if (acc <= 20 && speed > top) top = speed;
    }
    prevFix = { lat:c.latitude, lon:c.longitude, t };
    if (alertAt){
      const s = shown(speed);
      if (s > alertAt && !alerted){ alerted = true; app.beep(880, 200, 0.35); setTimeout(() => app.beep(880, 200, 0.35), 260); }
      if (s < alertAt - 2) alerted = false;
    }
    render();
  }
  function onErr(e){
    if (e.code === 1){ stop(); $p("#gps").textContent = "Location access is blocked. Allow it for this site in your browser settings (on iPhone, also turn on Precise Location)."; $p("#gps").className = "callout bad"; }
    else { $p("#gps").textContent = "Still looking for GPS. Go outside with a clear view of the sky."; $p("#gps").className = "callout"; }
  }

  function start(){
    if (!navigator.geolocation){ toast("This browser can't share your location."); return; }
    running = true; startedAt = performance.now();
    watch = navigator.geolocation.watchPosition(onFix, onErr, { enableHighAccuracy:true, maximumAge:0, timeout:20000 });
    ticker = setInterval(render, 500);
    app.keepAwake(true); render();
  }
  function stop(){
    if (watch != null) navigator.geolocation.clearWatch(watch);
    watch = null;
    if (running) elapsed += performance.now() - startedAt;
    running = false; clearInterval(ticker); speed = 0; prevFix = null;
    app.keepAwake(false); render();
  }

  function render(){
    const tripMs = elapsed + (running ? performance.now() - startedAt : 0);
    const stale = running && lastFixAt && performance.now() - lastFixAt > 5000;
    $p("#speed").innerHTML = running ? `${shown(speed)}<small>${unitName()}</small>` : PH;
    $p("#grid").innerHTML = [
      ["Top speed", top ? `${shown(top)} ${unitName()}` : "–"],
      ["Average (moving)", moving > 5 ? `${shown(dist / moving)} ${unitName()}` : "–"],
      ["Distance", fmtDist(dist, units)],
      ["Trip time", fmtTime(tripMs / 1000)],
      ["Moving time", fmtTime(moving)],
    ].map(([k, v]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join("");
    const g = $p("#gps");
    if (!running && !g.classList.contains("bad")){ g.className = "callout"; g.textContent = "Tap Start. Your location stays on this device."; }
    else if (running && acc != null && !stale){ g.className = `callout ${acc <= 20 ? "good" : ""}`; g.textContent = acc <= 20 ? `GPS locked (±${Math.round(acc)} m)` : `Weak GPS (±${Math.round(acc)} m). Readings may jump.`; }
    else if (running && (stale || acc == null)){ g.className = "callout"; g.textContent = "Waiting for GPS…"; }
    $c("#go").textContent = running ? "Pause" : elapsed ? "Resume" : "Start";
    const hud = $c("#hud");
    if (!hud.hidden){ hud.querySelector("b").textContent = running ? shown(speed) : "–"; hud.querySelector("span").textContent = unitName(); }
  }

  function mount(){
    $c = app.fill(app.controls, `
      <div class="row">
        <button class="btn big accent" id="go" type="button">Start</button>
        <button class="btn" id="hudBtn" type="button">Windshield mode</button>
      </div>
      <div class="row">
        <div class="seg" role="group" aria-label="Units"><button id="uMph">mph</button><button id="uKmh">km/h</button></div>
        <label class="field">Beep above <input id="alert" type="number" min="0" max="300" inputmode="numeric" placeholder="off"></label>
        <button class="btn" id="reset" type="button">Reset trip</button>
      </div>
      <div id="hud" hidden role="dialog" aria-label="Windshield display, tap to close" style="position:fixed;inset:0;z-index:50;background:#000;color:#3dff7a;display:grid;place-items:center;transform:scaleX(-1);cursor:pointer">
        <div style="text-align:center;line-height:.9"><b style="display:block;font-size:min(46vw,70vh);font-variant-numeric:tabular-nums">–</b><span style="font-size:8vw">mph</span></div>
      </div>`);
    $p = app.fill(app.panel, `
      <h2>Your speed</h2>
      <div class="hero" id="speed" style="font-size:clamp(72px,24vw,150px)"><span class="ph">–</span></div>
      <p class="callout" id="gps"></p>
      <div class="stats" id="grid"></div>
      <p class="note">Needs GPS outdoors and the screen on (it keeps the screen awake while running). Speed is what your phone's GPS reports, usually within 1 to 2 mph once locked. Windshield mode flips the digits so they read correctly reflected in the glass at night. Mount the phone, don't hold it while driving.</p>`);
    const setUnits = u => { units = u; U.set(u); $c("#uMph").setAttribute("aria-pressed", u === "mph"); $c("#uKmh").setAttribute("aria-pressed", u === "kmh"); render(); };
    $c("#uMph").onclick = () => setUnits("mph"); $c("#uKmh").onclick = () => setUnits("kmh");
    $c("#go").onclick = () => running ? stop() : start();
    $c("#reset").onclick = () => { top = dist = moving = elapsed = 0; if (running) startedAt = performance.now(); render(); };
    $c("#alert").value = alertAt || "";
    $c("#alert").onchange = e => { alertAt = Math.max(0, parseInt(e.target.value) || 0); app.store.set(ALERT_KEY, alertAt); alerted = false; };
    $c("#hudBtn").onclick = () => { $c("#hud").hidden = false; document.documentElement.requestFullscreen?.().catch(() => {}); render(); };
    $c("#hud").onclick = () => { $c("#hud").hidden = true; if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {}); };
    setUnits(units);
  }

  return { camera:null, mount, unmount(){ stop(); } };
}
