// Focus tracker: watches a study session for sleepy eyes, looking away, leaving, and phone pickups,
// then scores the session as the share of time you were focused.
import { parseDets } from "../lib/detect.js";
import { headPose, blend, faceBox } from "../lib/face.js";
import { median, fmtTime } from "../lib/stats.js";
const PH = '<span class="ph">–</span>';   // small gray placeholder for big readouts

const HIST_KEY = "tracklab.focus.history";
const STATES = {
  focused: { label:"Focused",      color:"#2fa36b" },
  away:    { label:"Away",         color:"#8a8d93" },
  phone:   { label:"On phone",     color:"#d6452b" },
  closed:  { label:"Eyes closed",  color:"#9b59b6" },
  looking: { label:"Looking away", color:"#e8913a" },
};

export default function focus(app){
  let phase = "idle";                       // idle | calibrating | running | paused
  let base = null, calib = [], t = {}, events = { pickups:0, drowsy:0, lookaways:0 };
  let state = "focused", lastT = 0, n = 0, phoneAt = 0, noFaceSince = 0, closedSince = 0, lookSince = 0, lastAlert = 0;
  let history = app.store.get(HIST_KEY, []), lastRows = 0, phones = [], $c, $p;

  const reset = () => { base = null; calib = []; t = Object.fromEntries(Object.keys(STATES).map(k => [k, 0])); events = { pickups:0, drowsy:0, lookaways:0 }; state = "focused"; };
  reset();

  function frame(now){
    const { canvas, ctx } = app, W = canvas.width, H = canvas.height;
    const dt = lastT ? Math.min(250, now - lastT) : 0; lastT = now;
    const fr = app.run("face"), lm = fr?.faceLandmarks?.[0];
    if (++n % 3 === 0 && app.models.object){
      phones = parseDets(app.run("object"), c => c === "cell phone");
      if (phones.length) phoneAt = now;
    }
    ctx.clearRect(0, 0, W, H);
    if (phase === "idle" || phase === "paused"){
      if (lm) app.drawBox(faceBox(lm, W, H), "#8a8d93", phase === "paused" ? "Paused" : "Ready");
      return;
    }

    let pose = null, eyes = 0;
    if (lm){ pose = headPose(lm); const b = blend(fr); eyes = ((b.eyeBlinkLeft || 0) + (b.eyeBlinkRight || 0)) / 2; noFaceSince = 0; }
    else noFaceSince ||= now;

    if (phase === "calibrating"){
      if (pose) calib.push(pose);
      if (calib.length >= 45){
        base = { yaw:median(calib.map(p => p.yaw)), pitch:median(calib.map(p => p.pitch)) };
        phase = "running"; app.beep(660, 120); renderControls();
      }
      app.setTag("Look at your work normally…", true);
      if (lm) app.drawBox(faceBox(lm, W, H), "#4f7fe0", "Learning your normal position");
      return;
    }

    // What you're doing right now. Short blinks and glances don't count against you.
    const prev = state;
    closedSince = pose && eyes > 0.55 ? (closedSince || now) : 0;
    const off = pose && (Math.abs(pose.yaw - base.yaw) > 0.22 || Math.abs(pose.pitch - base.pitch) > 0.15);
    lookSince = off ? (lookSince || now) : 0;
    if (noFaceSince && now - noFaceSince > 2000) state = "away";
    else if (now - phoneAt < 1500) state = "phone";
    else if (closedSince && now - closedSince > 1200) state = "closed";
    else if (lookSince && now - lookSince > 1500) state = "looking";
    else if (!noFaceSince) state = "focused";
    t[state] += dt;
    if (state !== prev){
      if (state === "phone") events.pickups++;
      if (state === "closed") events.drowsy++;
      if (state === "looking") events.lookaways++;
    }
    const alertable = (state === "closed" && now - closedSince > 3000) || (state === "phone" && prev !== "phone");
    if ($c("#alerts").checked && alertable && now - lastAlert > 4000){ lastAlert = now; app.beep(520, 300, 0.3); }

    if (lm) app.drawBox(faceBox(lm, W, H), STATES[state].color, STATES[state].label);
    for (const p of phones) app.drawBox(p, "#d6452b", "phone");
    app.setTag(STATES[state].label, state !== "focused");
    if (now - lastRows > 300){ lastRows = now; render(); }
  }

  const total = () => Object.values(t).reduce((a, b) => a + b, 0);
  const score = () => total() > 0 ? Math.round(100 * t.focused / total()) : 0;

  function render(){
    $p("#score").innerHTML = total() > 0 ? `${score()}<small>%</small>` : PH;
    $p("#now").textContent = phase === "running" ? STATES[state].label : phase === "paused" ? "Paused" : phase === "calibrating" ? "Getting ready" : "Not started";
    $p("#now").style.color = phase === "running" ? STATES[state].color : "";
    $p("#grid").innerHTML = [
      ["Session", fmtTime(total() / 1000)], ["Focused", fmtTime(t.focused / 1000)], ["Looking away", fmtTime(t.looking / 1000)],
      ["Eyes closed", fmtTime(t.closed / 1000)], ["Away", fmtTime(t.away / 1000)], ["On phone", fmtTime(t.phone / 1000)],
      ["Phone pickups", events.pickups], ["Sleepy moments", events.drowsy],
    ].map(([k, v]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join("");
    $p("#hist").innerHTML = history.length ? history.map(h => `<li><span>${h.score}% focused · ${fmtTime(h.secs)}</span><span class="meta">${new Date(h.at).toLocaleDateString([], { month:"short", day:"numeric" })} · ${h.pickups} pickup${h.pickups === 1 ? "" : "s"}</span></li>`).join("")
      : `<li class="empty">Finished sessions show up here.</li>`;
  }
  function renderControls(){
    $c("#start").textContent = phase === "idle" ? "Start session" : phase === "paused" ? "Resume" : "Pause";
    $c("#end").hidden = phase === "idle";
  }

  function mount(){
    $c = app.fill(app.controls, `
      <div class="row">
        <button class="btn big accent" id="start" type="button">Start session</button>
        <button class="btn" id="end" type="button" hidden>End and save</button>
        <label class="toggle"><input type="checkbox" id="alerts" checked> Alert sounds</label>
      </div>
      <p class="note">Put the camera where it sees your face while you work. It learns your normal position in the first few seconds.</p>`);
    $p = app.fill(app.panel, `
      <h2>Focus score</h2>
      <div class="hero" id="score"><span class="ph">–</span></div>
      <p style="font-weight:600;margin:0 0 12px" id="now">Not started</p>
      <div class="stats" id="grid"></div>
      <h3>Past sessions</h3>
      <ul class="list" id="hist"></ul>
      <p class="note">Score = share of the session you were focused. Glances under 1.5 s and blinks don't count against you. Looking down at notes can read as "looking away"; that's a known limit.</p>`);
    $c("#start").onclick = () => {
      if (phase === "idle"){ reset(); phase = "calibrating"; }
      else if (phase === "paused") phase = base ? "running" : "calibrating";
      else phase = "paused";
      lastT = 0; renderControls(); render();
      if (phase === "paused") app.setTag("Paused");
    };
    $c("#end").onclick = () => {
      if (total() > 5000){
        history.unshift({ at:Date.now(), secs:Math.round(total() / 1000), score:score(), pickups:events.pickups });
        history = history.slice(0, 10); app.store.set(HIST_KEY, history);
      }
      phase = "idle"; renderControls(); render(); app.setTag("");
    };
    render(); renderControls();
  }

  return {
    camera:"user",
    models:{ face:{ numFaces:1 }, object:{ scoreThreshold:0.35, maxResults:6 } },
    mount, frame,
    unmount(){},
  };
}
