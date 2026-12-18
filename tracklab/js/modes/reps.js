// Rep counter: counts squats or push-ups from your body's joint angles and checks your form.
import { angle } from "../lib/stats.js";
import { createRepCounter } from "../lib/counters.js";

// Pose landmark numbers (MediaPipe): shoulders 11/12, elbows 13/14, wrists 15/16, hips 23/24, knees 25/26, ankles 27/28.
const SIDES = { left:{ sh:11, el:13, wr:15, hip:23, kn:25, an:27 }, right:{ sh:12, el:14, wr:16, hip:24, kn:26, an:28 } };
const EX = {
  squat:  { label:"Squats",   down:110, up:155, joints:["hip","kn","an"],             tip:"Stand sideways or facing the camera, whole body in view." },
  pushup: { label:"Push-ups", down:95,  up:150, joints:["sh","el","wr","hip","an"],   tip:"Set the phone on the floor to your side so it sees you from head to feet." },
};
const BONES = [[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],[23,25],[25,27],[24,26],[26,28]];

export default function reps(app){
  let ex = "squat", counter = createRepCounter(EX.squat), smooth = null, target = 10, sets = [], tips = new Map(), lastTipAt = 0;
  let speakCount = false, $c, $p;

  function warn(msg){ tips.set(msg, (tips.get(msg) || 0) + 1); }

  function frame(now){
    const { canvas, ctx } = app, W = canvas.width, H = canvas.height;
    const lm = app.run("pose")?.landmarks?.[0];
    ctx.clearRect(0, 0, W, H);
    if (!lm){ app.setTag("Step into view", true); return; }
    const P = i => ({ x:lm[i].x * W, y:lm[i].y * H, v:lm[i].visibility ?? 1 });

    // Use the side of the body the camera sees best.
    const vis = s => Object.values(SIDES[s]).reduce((a, i) => a + (lm[i].visibility ?? 1), 0);
    const S = SIDES[vis("left") >= vis("right") ? "left" : "right"], E = EX[ex];
    const ok = E.joints.every(j => P(S[j]).v > 0.5);

    ctx.lineWidth = Math.max(3, W / 200); ctx.strokeStyle = "rgba(255,255,255,.8)";
    for (const [a, b] of BONES){ const A = P(a), B = P(b); if (A.v < 0.4 || B.v < 0.4) continue; ctx.beginPath(); ctx.moveTo(app.vx(A.x), A.y); ctx.lineTo(app.vx(B.x), B.y); ctx.stroke(); }
    if (!ok){ app.setTag("Step back so your whole body is in view", true); return; }

    const a = ex === "squat" ? angle(P(S.hip), P(S.kn), P(S.an)) : angle(P(S.sh), P(S.el), P(S.wr));
    smooth = smooth == null ? a : smooth * 0.5 + a * 0.5;
    const jointP = P(ex === "squat" ? S.kn : S.el);
    app.drawText(`${Math.round(smooth)}°`, app.vx(jointP.x) + W * 0.02, jointP.y, { size:24 });

    // Form checks while in the low part of the movement.
    if (counter.phase === "down" && now - lastTipAt > 1500){
      if (ex === "squat"){
        const sh = P(S.sh), hip = P(S.hip), lean = Math.abs(Math.atan2(sh.x - hip.x, hip.y - sh.y)) * 180 / Math.PI;
        if (lean > 50){ warn("Keep your chest up"); lastTipAt = now; }
        const kL = P(25), kR = P(26), aL = P(27), aR = P(28);
        if ([kL, kR, aL, aR].every(p => p.v > 0.6) && Math.abs(aR.x - aL.x) > W * 0.05 && Math.abs(kR.x - kL.x) < 0.75 * Math.abs(aR.x - aL.x)){ warn("Push your knees out"); lastTipAt = now; }
      } else {
        const body = angle(P(S.sh), P(S.hip), P(S.an));
        if (body < 155){ warn("Keep your body in a straight line"); lastTipAt = now; }
      }
    }
    const rep = counter.feed(smooth, now);
    if (rep){
      if (ex === "squat" && rep.min > 95) warn("Go a little lower");
      if (ex === "pushup" && rep.min > 85) warn("Go a little lower");
      app.beep(880, 70, 0.2);
      if (speakCount) app.speak(String(rep.reps));
      if (rep.reps === target){ app.beep(1320, 300); app.speak(`${target}! Set done.`); }
      render();
    }
    app.setTag(counter.phase === "ready" ? (ex === "squat" ? "Stand up straight to start" : "Arms straight to start") : counter.phase === "down" ? "Down" : "Up");
    app.drawText(String(counter.reps), W * 0.03, H * 0.03, { size:72 });
  }

  function render(){
    $p("#count").innerHTML = `${counter.reps}<small>/ ${target}</small>`;
    $p("#bar").style.width = `${Math.min(100, 100 * counter.reps / target)}%`;
    $p("#tips").innerHTML = tips.size ? [...tips.entries()].sort((a, b) => b[1] - a[1]).map(([m, n]) => `<li><span>${m}</span><span class="meta">${n}×</span></li>`).join("") : `<li class="empty">No form notes yet.</li>`;
    $p("#sets").innerHTML = sets.length ? sets.map((s, i) => `<li><span>Set ${sets.length - i}: ${s.reps} ${EX[s.ex].label.toLowerCase()}</span></li>`).join("") : `<li class="empty">Finished sets show up here.</li>`;
    $c("#tip").textContent = EX[ex].tip;
  }

  function mount(){
    $c = app.fill(app.controls, `
      <div class="row">
        <div class="seg" role="group" aria-label="Exercise"><button id="eS">Squats</button><button id="eP">Push-ups</button></div>
        <label class="field">Goal <input id="target" type="number" min="1" max="200" value="10" inputmode="numeric"></label>
        <label class="toggle"><input type="checkbox" id="say"> Count out loud</label>
      </div>
      <p class="note" id="tip"></p>`);
    $p = app.fill(app.panel, `
      <h2>Reps</h2>
      <div class="hero" id="count">0</div>
      <div class="bar accent" style="margin-bottom:14px"><span id="bar"></span></div>
      <div class="row"><button class="btn primary" id="done" type="button">Finish set</button><button class="btn" id="reset" type="button">Reset</button></div>
      <h3>Form notes</h3><ul class="list" id="tips"></ul>
      <h3>Sets</h3><ul class="list" id="sets"></ul>
      <p class="note">A rep counts when the knee (squats) or elbow (push-ups) bends past the low point and straightens again.</p>`);
    const setEx = e => { ex = e; counter = createRepCounter(EX[e]); smooth = null; tips.clear(); $c("#eS").setAttribute("aria-pressed", e === "squat"); $c("#eP").setAttribute("aria-pressed", e === "pushup"); render(); };
    $c("#eS").onclick = () => setEx("squat"); $c("#eP").onclick = () => setEx("pushup");
    $c("#target").onchange = e => { target = Math.max(1, Math.min(200, parseInt(e.target.value) || 10)); e.target.value = target; render(); };
    $c("#say").onchange = e => { speakCount = e.target.checked; };
    $p("#done").onclick = () => { if (counter.reps){ sets.unshift({ ex, reps:counter.reps }); } counter.reset(); tips.clear(); render(); };
    $p("#reset").onclick = () => { counter.reset(); tips.clear(); sets = []; render(); };
    setEx("squat");
  }

  return { camera:"user", models:{ pose:{ numPoses:1 } }, mount, frame, unmount(){} };
}
