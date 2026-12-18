// Shot and juggling counter. Juggling counts each touch (the ball stops falling and goes back up);
// Shots counts attempts and makes through a hoop you mark on the picture.
import { parseDets } from "../lib/detect.js";
import { createTracker } from "../lib/tracker.js";
import { createBounceCounter, shotEvent } from "../lib/counters.js";

const MODE_KEY = "tracklab.shots.mode", HOOP_KEY = "tracklab.shots.hoop", BEST_KEY = "tracklab.shots.best";

export default function shots(app){
  const { toast } = app;
  const tracker = createTracker({ maxAge:500 }), bounce = createBounceCounter();
  let mode = app.store.get(MODE_KEY, "juggle") === "shots" ? "shots" : "juggle";
  let hoop = app.store.get(HOOP_KEY, null);          // fractions of the frame: { x, y, w }
  let best = app.store.get(BEST_KEY, 0), touches = 0, streaks = [], lastBallAt = 0, sound = true;
  let makes = 0, attempts = 0, shotLog = [], setting = false, pts = [], $c, $p;

  // The ball being juggled: the one seen most recently, with the most sightings.
  const mainBall = now => [...tracker.tracks.values()].filter(t => now - t.lastSeen < 100).sort((a, b) => b.hits - a.hits)[0];

  function endStreak(){
    if (touches > 0){
      streaks.unshift(touches); streaks = streaks.slice(0, 8);
      if (touches > best){ best = touches; app.store.set(BEST_KEY, best); toast(`New best: ${best}!`); }
    }
    touches = 0; bounce.reset(); render();
  }

  function frame(now){
    const { canvas, ctx } = app, W = canvas.width, H = canvas.height;
    tracker.update(parseDets(app.run("object"), n => n === "sports ball"), now);
    ctx.clearRect(0, 0, W, H);

    if (mode === "juggle"){
      const b = mainBall(now);
      if (b && b.lastSeen === now){
        lastBallAt = now;
        if (bounce.feed(b.cy, H * 0.05)){ touches++; if (sound) app.beep(880, 60, 0.15); render(); }
        app.drawBox(b.box, "#f2c230", `${touches}`);
      }
      // Dropped: ball gone for a moment (or rolled off the bottom).
      if (touches && lastBallAt && now - lastBallAt > 900) endStreak();
      app.drawText(`${touches}`, W / 2, H * 0.04, { size:64, align:"center" });
    } else {
      if (hoop){
        const hp = { x:hoop.x * W, y:hoop.y * H, w:hoop.w * W };
        for (const t of tracker.tracks.values()){
          if (t.lastSeen !== now) continue;
          const p = { x:t.cx, y:t.cy }, prev = t.data.prev;
          if (p.y < hp.y - hp.w * 0.3) t.data.aboveAt = now;
          const e = shotEvent(prev, p, hp, t.data.aboveAt, now);
          if (e){
            attempts++; if (e === "make") makes++;
            t.data.aboveAt = 0;
            shotLog.unshift({ e, time:new Date() }); shotLog = shotLog.slice(0, 10);
            if (sound) e === "make" ? (app.beep(880, 90), setTimeout(() => app.beep(1320, 140), 110)) : app.beep(330, 160);
            render();
          }
          t.data.prev = p;
          app.drawBox(t.box, "#f2c230", "ball");
        }
        drawHoop(hp);
      }
      if (setting) for (const q of pts){ ctx.fillStyle = "#e8913a"; ctx.beginPath(); ctx.arc(app.vx(q.x), q.y, W / 90, 0, 7); ctx.fill(); }
    }
    app.setTag(setting ? "Tap the left edge of the rim, then the right edge" : mode === "shots" && !hoop ? "Mark the hoop first" : tracker.tracks.size ? "Ball in view" : "Waiting for a ball", setting || (mode === "shots" && !hoop));
  }
  function drawHoop(hp){
    const { ctx, canvas } = app, x = app.vx(hp.x);
    ctx.strokeStyle = "#e8913a"; ctx.lineWidth = Math.max(3, canvas.width / 220);
    ctx.beginPath(); ctx.ellipse(x, hp.y, hp.w / 2, hp.w / 8, 0, 0, Math.PI * 2); ctx.stroke();
  }

  function render(){
    $p("#jBox").hidden = mode !== "juggle"; $p("#sBox").hidden = mode !== "shots";
    $c("#hoopBtn").hidden = mode !== "shots";
    $p("#touches").textContent = touches; $p("#best").textContent = best;
    $p("#streaks").innerHTML = streaks.length ? streaks.map((n, i) => `<li><span>${n} touch${n === 1 ? "" : "es"}</span><span class="meta">${i ? "" : "last"}</span></li>`).join("") : `<li class="empty">Your streaks show up here.</li>`;
    $p("#makes").innerHTML = `${makes}<small>/ ${attempts}</small>`;
    $p("#pct").textContent = attempts ? `${Math.round(100 * makes / attempts)}%` : "–";
    $p("#shotLog").innerHTML = shotLog.length ? shotLog.map(s => `<li><span style="color:${s.e === "make" ? "var(--ok)" : "var(--accent)"}">${s.e === "make" ? "Make" : "Miss"}</span><span class="meta">${s.time.toLocaleTimeString([], { hour:"numeric", minute:"2-digit", second:"2-digit" })}</span></li>`).join("") : `<li class="empty">${hoop ? "Take a shot." : 'Tap "Mark hoop" first.'}</li>`;
  }

  function onTap(e){
    if (!setting) return;
    pts.push(app.tapToImage(e));
    if (pts.length < 2) return;
    const W = app.canvas.width, H = app.canvas.height, [a, b] = pts;
    if (Math.abs(b.x - a.x) < W * 0.02){ toast("Tap the two edges of the rim."); pts = []; return; }
    hoop = { x:(a.x + b.x) / 2 / W, y:(a.y + b.y) / 2 / H, w:Math.abs(b.x - a.x) / W };
    app.store.set(HOOP_KEY, hoop); setting = false; pts = [];
    $c("#hoopBtn").textContent = "Mark hoop"; toast("Hoop set."); render();
  }

  function mount(){
    $c = app.fill(app.controls, `
      <div class="row">
        <div class="seg" role="group" aria-label="Count"><button id="mJ">Juggling</button><button id="mS">Shots</button></div>
        <button class="btn" id="hoopBtn" type="button">Mark hoop</button>
        <label class="toggle"><input type="checkbox" id="sound" checked> Sound</label>
      </div>
      <p class="note">Prop the phone up so the whole ball path is in view. For shots, film from the side with the hoop in frame.</p>`);
    $p = app.fill(app.panel, `
      <div id="jBox">
        <h2>Juggling</h2>
        <div class="hero" id="touches">0</div>
        <div class="stats"><div class="stat"><b id="best">0</b><span>best streak</span></div></div>
        <ul class="list" id="streaks"></ul>
        <div class="row" style="margin-top:12px"><button class="btn" id="endBtn" type="button">End streak</button></div>
      </div>
      <div id="sBox">
        <h2>Shots</h2>
        <div class="hero" id="makes">0</div>
        <div class="stats"><div class="stat"><b id="pct">–</b><span>made</span></div></div>
        <ul class="list" id="shotLog"></ul>
        <div class="row" style="margin-top:12px"><button class="btn" id="resetShots" type="button">Reset</button></div>
      </div>
      <p class="note">A shot counts when the ball goes above the rim and then drops past it; inside the rim is a make. A ball the camera can't see clearly (blurry, small or dark) gets missed.</p>`);
    const setMode = m => {
      mode = m; app.store.set(MODE_KEY, m);
      $c("#mJ").setAttribute("aria-pressed", m === "juggle"); $c("#mS").setAttribute("aria-pressed", m === "shots");
      tracker.clear(); bounce.reset(); setting = false; render();
    };
    $c("#mJ").onclick = () => setMode("juggle"); $c("#mS").onclick = () => setMode("shots");
    $c("#hoopBtn").onclick = () => { setting = !setting; pts = []; $c("#hoopBtn").textContent = setting ? "Cancel" : "Mark hoop"; };
    $c("#sound").onchange = e => { sound = e.target.checked; };
    $p("#endBtn").onclick = endStreak;
    $p("#resetShots").onclick = () => { makes = attempts = 0; shotLog = []; render(); };
    app.canvas.addEventListener("click", onTap);
    setMode(mode);
  }

  return {
    camera:"environment",
    models:{ object:{ scoreThreshold:0.25, maxResults:5 } },
    mount, frame,
    cameraChanged(){ tracker.clear(); bounce.reset(); },
    unmount(){ app.canvas.removeEventListener("click", onTap); },
  };
}
