// Step counter: steps, cadence, pace and distance from the motion sensor while the page is open.
import { createStepCounter } from "../lib/counters.js";
import { motionAccess, listenMotion, motionMessage } from "../lib/sensors.js";
import { fmtDist, fmtTime, MPH, KMH } from "../lib/stats.js";
import { unitStore } from "../lib/detect.js";

const HEIGHT_KEY = "tracklab.steps.height";

export default function steps(app){
  const U = unitStore(app);
  let units = U.get(), heightCm = app.store.get(HEIGHT_KEY, 170), counter = createStepCounter();
  let stopListen = null, dist = 0, startedAt = 0, elapsed = 0, cadence = 0, ticker = null, $c, $p;

  // Step length grows with speed: about 41% of your height walking, about 65% running (typical values).
  const stepLen = cad => heightCm / 100 * (cad > 150 ? 0.65 : 0.415);

  async function start(){
    const r = await motionAccess();
    if (r !== "ok"){ msg(motionMessage(r), true); return; }
    msg("Counting. Keep this page open with the screen on.");
    startedAt = performance.now();
    stopListen = listenMotion(s => {
      if (counter.feed(s.mag, s.t)){ cadence = counter.cadence(s.t); dist += stepLen(cadence || 100); }
    }, () => { msg(motionMessage("unsupported"), true); stop(); });
    ticker = setInterval(render, 500);
    app.keepAwake(true); render();
  }
  function stop(){
    if (stopListen){ elapsed += performance.now() - startedAt; stopListen(); }
    stopListen = null; clearInterval(ticker); app.keepAwake(false); render();
  }
  function msg(t, bad = false){ const el = $p("#msg"); el.textContent = t; el.className = `callout ${bad ? "bad" : ""}`; }

  function render(){
    const now = performance.now(), secs = (elapsed + (stopListen ? now - startedAt : 0)) / 1000;
    cadence = counter.cadence(now);
    const pace = cadence / 60 * stepLen(cadence);
    $p("#steps").textContent = counter.steps.toLocaleString();
    $p("#grid").innerHTML = [
      ["Steps per minute", cadence ? Math.round(cadence) : "–"],
      ["Pace", cadence ? `${(pace * (units === "kmh" ? KMH : MPH)).toFixed(1)} ${units === "kmh" ? "km/h" : "mph"}` : "–"],
      ["Distance", fmtDist(dist, units)], ["Time", fmtTime(secs)],
    ].map(([k, v]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join("");
    $c("#go").textContent = stopListen ? "Pause" : elapsed ? "Resume" : "Start";
  }

  function mount(){
    $c = app.fill(app.controls, `
      <div class="row">
        <button class="btn big accent" id="go" type="button">Start</button>
        <button class="btn" id="reset" type="button">Reset</button>
      </div>
      <div class="row">
        <label class="field">Your height <input id="h" type="number" inputmode="numeric"> <span id="hU"></span></label>
        <div class="seg" role="group" aria-label="Units"><button id="uMi">miles</button><button id="uKm">km</button></div>
      </div>
      <p class="note">Hold the phone or keep it in a front pocket.</p>`);
    $p = app.fill(app.panel, `
      <h2>Steps</h2>
      <p class="callout" id="msg">Tap Start, then walk.</p>
      <div class="hero" id="steps">0</div>
      <div class="stats" id="grid"></div>
      <p class="note">Only counts while this page is open and the screen is on (it keeps the screen awake). Your phone's own health app counts all day in the background, so the numbers won't match it. Distance and pace use typical step lengths for your height, so they're estimates.</p>`);
    // Height is kept in cm; shown in inches when you use miles.
    const showHeight = () => { const inch = units === "mph"; $c("#h").value = inch ? Math.round(heightCm / 2.54) : heightCm; $c("#hU").textContent = inch ? "in" : "cm"; };
    $c("#h").onchange = e => {
      const v = parseFloat(e.target.value), cm = units === "mph" ? v * 2.54 : v;
      heightCm = Math.max(90, Math.min(230, Math.round(cm) || 170)); app.store.set(HEIGHT_KEY, heightCm); showHeight();
    };
    const setUnits = u => { units = u; U.set(u); $c("#uMi").setAttribute("aria-pressed", u === "mph"); $c("#uKm").setAttribute("aria-pressed", u === "kmh"); showHeight(); render(); };
    $c("#uMi").onclick = () => setUnits("mph"); $c("#uKm").onclick = () => setUnits("kmh");
    $c("#go").onclick = () => stopListen ? stop() : start();
    $c("#reset").onclick = () => { counter = createStepCounter(); dist = 0; elapsed = 0; if (stopListen) startedAt = performance.now(); render(); };
    setUnits(units);
  }

  return { camera:null, mount, unmount(){ stop(); } };
}
