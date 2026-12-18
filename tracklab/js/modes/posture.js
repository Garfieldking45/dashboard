// Posture alert: learns your good sitting posture, then nudges you when you slouch, lean in too close,
// or tilt to one side for a while. Keeps watching once a second if you switch to another tab.
import { fmtTime } from "../lib/stats.js";
const PH = '<span class="ph">–</span>';   // small gray placeholder for big readouts

const BASE_KEY = "tracklab.posture.base", PREF_KEY = "tracklab.posture.prefs";

export default function posture(app){
  const { toast } = app;
  let base = app.store.get(BASE_KEY, null), prefs = { sens:18, delay:10, notify:false, ...app.store.get(PREF_KEY, {}) };
  let calib = null, badSince = 0, alerted = false, lastT = 0, good = 0, bad = 0, alerts = 0, why = "", state = "", lastRows = 0;
  let $c, $p;

  // Posture numbers from the body landmarks (shoulders 11/12, ears 7/8, nose 0).
  function measure(lm, W, H){
    const P = i => ({ x:lm[i].x * W, y:lm[i].y * H, v:lm[i].visibility ?? 1 });
    const lS = P(11), rS = P(12), lE = P(7), rE = P(8), nose = P(0);
    if (lS.v < 0.5 || rS.v < 0.5) return null;
    const sw = Math.hypot(rS.x - lS.x, rS.y - lS.y) || 1;
    const headY = lE.v > 0.4 && rE.v > 0.4 ? (lE.y + rE.y) / 2 : nose.y;
    return {
      neck:((lS.y + rS.y) / 2 - headY) / sw,                       // how high your head sits above your shoulders
      close:sw / W,                                                 // how big your shoulders look: closer to the screen = bigger
      tilt:Math.atan2(rS.y - lS.y, rS.x - lS.x) * 180 / Math.PI,    // shoulder line angle
      lS, rS, headY,
    };
  }

  function frame(now){
    const { canvas, ctx } = app, W = canvas.width, H = canvas.height;
    const dt = lastT ? Math.min(1500, now - lastT) : 0; lastT = now;
    const lm = app.run("pose")?.landmarks?.[0], m = lm && measure(lm, W, H);
    ctx.clearRect(0, 0, W, H);
    if (!m){ app.setTag("Can't see your shoulders", true); state = "unknown"; return; }

    if (calib){
      calib.push(m);
      if (calib.length >= 30){
        const avg = k => calib.reduce((a, x) => a + x[k], 0) / calib.length;
        base = { neck:avg("neck"), close:avg("close"), tilt:avg("tilt") };
        app.store.set(BASE_KEY, base); calib = null; good = bad = alerts = 0; app.beep(660, 120); toast("Good posture saved.");
        render();
      }
      app.setTag("Hold your good posture…", true);
      return;
    }
    if (!base){ app.setTag("Sit up straight, then tap Set good posture", true); drawGuide(m, "#8a8d93"); return; }

    const s = prefs.sens / 100;
    why = m.neck < base.neck * (1 - s) ? "You're slouching" : m.close > base.close * (1 + s * 1.2) ? "You're leaning in too close" : Math.abs(m.tilt - base.tilt) > 6 + 20 * s ? "You're tilting to one side" : "";
    if (why){ bad += dt; badSince ||= now; } else { good += dt; badSince = 0; alerted = false; }
    state = why ? (now - badSince > prefs.delay * 1000 ? "alert" : "drifting") : "good";
    if (state === "alert" && !alerted){
      alerted = true; alerts++;
      app.beep(520, 250, 0.3); setTimeout(() => app.beep(780, 250, 0.3), 280);
      if (prefs.notify && document.hidden && "Notification" in window && Notification.permission === "granted"){ try{ new Notification("Posture check", { body:`${why}. Sit back up.` }); }catch{} }
    }
    drawGuide(m, state === "good" ? "#2fa36b" : state === "drifting" ? "#e8913a" : "#d6452b");
    app.setTag(state === "good" ? "Good posture" : `${why}${state === "alert" ? "!" : ""}`, state !== "good");
    if (now - lastRows > 400){ lastRows = now; render(); }
  }
  function drawGuide(m, color){
    const { ctx, canvas } = app;
    ctx.strokeStyle = color; ctx.lineWidth = Math.max(4, canvas.width / 160); ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(app.vx(m.lS.x), m.lS.y); ctx.lineTo(app.vx(m.rS.x), m.rS.y); ctx.stroke();
    const mx = app.vx((m.lS.x + m.rS.x) / 2), my = (m.lS.y + m.rS.y) / 2;
    ctx.beginPath(); ctx.moveTo(mx, my); ctx.lineTo(mx, m.headY); ctx.stroke();
  }

  function render(){
    const total = good + bad;
    $p("#score").innerHTML = total > 3000 ? `${Math.round(100 * good / total)}<small>%</small>` : PH;
    $p("#state").textContent = !base ? "Not set up yet" : state === "good" ? "Good posture" : state === "unknown" ? "Can't see you" : why || "Watching";
    $p("#state").style.color = state === "good" ? "var(--ok)" : state === "alert" ? "var(--accent)" : "";
    $p("#grid").innerHTML = `<div class="stat"><b>${fmtTime(good / 1000)}</b><span>good posture</span></div>
      <div class="stat"><b>${fmtTime(bad / 1000)}</b><span>slouching or leaning</span></div>
      <div class="stat"><b>${alerts}</b><span>nudges</span></div>`;
    $c("#setBtn").textContent = base ? "Reset good posture" : "Set good posture";
  }

  function mount(){
    $c = app.fill(app.controls, `
      <div class="row"><button class="btn big accent" id="setBtn" type="button">Set good posture</button></div>
      <div class="row">
        <label class="field" style="flex:1 1 220px">Sensitivity <input type="range" id="sens" min="8" max="30" step="1"></label>
        <label class="field">Nudge after <select id="delay"><option value="5">5 s</option><option value="10">10 s</option><option value="30">30 s</option><option value="60">1 min</option></select></label>
      </div>
      <label class="toggle"><input type="checkbox" id="notify"> Notify me when this tab is in the background</label>
      <p class="note">Put the camera in front of you, as for a video call, so it sees your head and shoulders.</p>`);
    $p = app.fill(app.panel, `
      <h2>Posture</h2>
      <div class="hero" id="score"><span class="ph">–</span></div>
      <p style="font-weight:600;margin:0 0 12px" id="state"></p>
      <div class="stats" id="grid"></div>
      <p class="note">Keep this tab open. It checks once a second while you work in other tabs, but it stops if your computer sleeps or your phone locks. Notifications need your permission and don't work on every phone.</p>`);
    const save = () => app.store.set(PREF_KEY, prefs);
    $c("#sens").value = prefs.sens; $c("#delay").value = String(prefs.delay); $c("#notify").checked = prefs.notify;
    $c("#sens").oninput = e => { prefs.sens = +e.target.value; save(); };
    $c("#delay").onchange = e => { prefs.delay = +e.target.value; save(); };
    $c("#notify").onchange = async e => {
      prefs.notify = e.target.checked;
      if (prefs.notify){
        if (!("Notification" in window)){ toast("This browser doesn't support notifications."); prefs.notify = e.target.checked = false; }
        else if (Notification.permission !== "granted"){
          const r = await Notification.requestPermission().catch(() => "denied");
          if (r !== "granted"){ toast("Notifications weren't allowed, so it will just beep."); prefs.notify = e.target.checked = false; }
        }
      }
      save();
    };
    $c("#setBtn").onclick = () => { calib = []; toast("Sit up straight and hold still for a moment…"); };
    render();
  }

  return { camera:"user", background:true, models:{ pose:{ numPoses:1 } }, mount, frame, unmount(){} };
}
