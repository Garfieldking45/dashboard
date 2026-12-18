// Object finder: labels what the camera sees, lists it, and can alert you (sound and voice)
// when a chosen kind of thing shows up.
import { parseDets, COCO, Nice, nice } from "../lib/detect.js";

const TARGET_KEY = "tracklab.finder.target";
const PALETTE = ["#d6452b","#2fa36b","#4f7fe0","#e8913a","#9b59b6","#16a2b8","#c2185b","#7a8a00"];
const colorOf = cls => PALETTE[COCO.indexOf(cls) % PALETTE.length];

export default function finder(app){
  const { esc } = app;
  let target = app.store.get(TARGET_KEY, ""), sayNew = false;
  const seen = new Map();     // class -> { hits (recent frames present), lastSeen, announced }
  let targetGoneSince = 0, targetPresent = false, alertUntil = 0, log = [], lastRows = 0, lastSpeak = 0, current = [], $c, $p;

  function frame(now){
    const { canvas, ctx } = app;
    current = parseDets(app.run("object"));
    const here = new Set(current.map(d => d.cls));
    // Smooth presence: something counts as "here" once seen in a few recent frames, and gone after 2 s unseen.
    for (const cls of here){ const s = seen.get(cls) ?? { hits:0, lastSeen:0, since:now }; s.hits = Math.min(10, s.hits + 1); if (now - s.lastSeen > 2000) s.since = now; s.lastSeen = now; seen.set(cls, s); }
    for (const [cls, s] of seen){ if (!here.has(cls)) s.hits = Math.max(0, s.hits - 1); if (now - s.lastSeen > 3000) seen.delete(cls); }

    const tp = target && (seen.get(target)?.hits ?? 0) >= 3;
    if (tp && !targetPresent && (!targetGoneSince || now - targetGoneSince > 2000)) fireAlert(now);
    if (!tp && targetPresent) targetGoneSince = now;
    targetPresent = tp;

    if (sayNew && now - lastSpeak > 1500){
      const fresh = [...seen.entries()].find(([, s]) => s.hits >= 3 && !s.announced);
      if (fresh){ fresh[1].announced = true; lastSpeak = now; app.speak(nice(fresh[0])); }
    }

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const d of current) app.drawBox(d, d.cls === target ? "#d6452b" : colorOf(d.cls), `${nice(d.cls)} ${Math.round(d.score * 100)}%`);
    if (now < alertUntil) app.setTag(`${Nice(target)} spotted!`, true);
    else app.setTag(target ? `Watching for: ${nice(target)}` : `${current.length} thing${current.length === 1 ? "" : "s"} in view`);
    if (now - lastRows > 300){ lastRows = now; render(); }
  }

  function fireAlert(now){
    alertUntil = now + 3000;
    log.unshift({ time:new Date(), cls:target }); log.length = Math.min(log.length, 10);
    if ($c("#beep").checked){ app.beep(880, 120); setTimeout(() => app.beep(1175, 160), 170); }
    if ($c("#voice").checked) app.speak(`${nice(target)} spotted`);
    renderLog();
  }

  function render(){
    const counts = {};
    for (const d of current) counts[d.cls] = (counts[d.cls] || 0) + 1;
    const items = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    $p("#now").innerHTML = items.length ? items.map(([cls, n]) => `<li><span><span class="dot" style="background:${colorOf(cls)}"></span>${esc(Nice(cls))}</span><span class="meta">${n > 1 ? `× ${n}` : ""}</span></li>`).join("")
      : `<li class="empty">Nothing recognized right now.</li>`;
  }
  function renderLog(){
    $p("#log").innerHTML = log.length ? log.map(e => `<li><span>${esc(Nice(e.cls))}</span><span class="meta">${e.time.toLocaleTimeString([], { hour:"numeric", minute:"2-digit", second:"2-digit" })}</span></li>`).join("")
      : `<li class="empty">No alerts yet.</li>`;
  }

  function mount(){
    const opts = COCO.slice().sort((a, b) => nice(a).localeCompare(nice(b)));
    $c = app.fill(app.controls, `
      <div class="row">
        <label class="field">Alert me when I see <select id="target"><option value="">nothing</option>${opts.map(c => `<option value="${c}">${esc(nice(c))}</option>`).join("")}</select></label>
      </div>
      <div class="row">
        <label class="toggle"><input type="checkbox" id="beep" checked> Sound</label>
        <label class="toggle"><input type="checkbox" id="voice"> Say it out loud</label>
        <label class="toggle"><input type="checkbox" id="sayNew"> Name everything new</label>
      </div>
      <p class="note">It knows 80 everyday things: people, animals, vehicles, food, furniture, electronics and more.</p>`);
    $p = app.fill(app.panel, `
      <h2>In view now</h2>
      <ul class="list" id="now"></ul>
      <h3>Alerts</h3>
      <ul class="list" id="log"></ul>
      <p class="note">An alert fires when your thing appears after being gone for at least 2 seconds.</p>`);
    $c("#target").value = target;
    $c("#target").onchange = e => { target = e.target.value; app.store.set(TARGET_KEY, target); targetPresent = false; targetGoneSince = 0; };
    $c("#sayNew").onchange = e => { sayNew = e.target.checked; for (const s of seen.values()) s.announced = true; };
    render(); renderLog();
  }

  return { camera:"environment", models:{ object:{ scoreThreshold:0.4, maxResults:15 } }, mount, frame, unmount(){} };
}
