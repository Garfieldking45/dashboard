// People and car counter: counts everything that crosses a line, by type and direction.
import { parseDets } from "../lib/detect.js";
import { createTracker } from "../lib/tracker.js";
import { createLineCounter } from "../lib/counters.js";

const LINE_KEY = "tracklab.counter.line";
const GROUPS = [
  { id:"people", label:"People", color:"#2fa36b", has:["person"] },
  { id:"bikes",  label:"Bikes",  color:"#4f7fe0", has:["bicycle","motorcycle"] },
  { id:"cars",   label:"Cars",   color:"#d6452b", has:["car"] },
  { id:"big",    label:"Trucks and buses", color:"#e8913a", has:["truck","bus"] },
];
const groupOf = cls => GROUPS.find(g => g.has.includes(cls));

export default function counter(app){
  const { toast } = app;
  const tracker = createTracker({ maxAge:800 }), lines = createLineCounter();
  let line = app.store.get(LINE_KEY, { a:{ x:0.5, y:0.08 }, b:{ x:0.5, y:0.92 } });     // stored as fractions of the frame
  let counts = fresh(), log = [], show = "all", drawing = false, pts = [], lastRows = 0, tick = true, $c, $p;

  function fresh(){ return Object.fromEntries(GROUPS.map(g => [g.id, { pos:0, neg:0 }])); }
  const px = (p, W, H) => ({ x:p.x * W, y:p.y * H });
  const wanted = g => g && (show === "all" || (show === "people" ? g.id === "people" : g.id !== "people"));

  // Names for the two directions, as you see them on screen (the picture may be mirrored).
  function dirNames(){
    const dx = line.b.x - line.a.x, dy = line.b.y - line.a.y;
    let nx = -dy, ny = dx;                 // points to the "positive" side
    if (app.cam.mirror) nx = -nx;
    return Math.abs(nx) >= Math.abs(ny) ? (nx > 0 ? ["Left to right", "Right to left"] : ["Right to left", "Left to right"])
                                         : (ny > 0 ? ["Top to bottom", "Bottom to top"] : ["Bottom to top", "Top to bottom"]);
  }

  function frame(now){
    const { canvas, ctx } = app, W = canvas.width, H = canvas.height;
    const dets = parseDets(app.run("object"), n => wanted(groupOf(n)));
    tracker.update(dets, now);
    const L = { a:px(line.a, W, H), b:px(line.b, W, H) };
    for (const t of tracker.tracks.values()){
      if (t.lastSeen !== now) continue;
      const d = lines.update(t.id, { x:t.cx, y:t.cy }, L, W * 0.02);
      if (!d) continue;
      const g = groupOf(t.cls);
      counts[g.id][d > 0 ? "pos" : "neg"]++;
      log.unshift({ time:new Date(), g, d }); log.length = Math.min(log.length, 12);
      if (tick) app.beep(d > 0 ? 990 : 660, 70, 0.15);
    }
    for (const id of [...tracker.tracks.keys()]) if (now - tracker.tracks.get(id).lastSeen > 700) lines.forget(id);

    ctx.clearRect(0, 0, W, H);
    drawLine(L, W);
    for (const t of tracker.tracks.values()){
      if (t.lastSeen !== now) continue;
      const g = groupOf(t.cls);
      app.drawBox(t.box, g.color, `${t.cls} #${t.id}`);
    }
    if (drawing) for (const p of pts){ ctx.fillStyle = "#d6452b"; ctx.beginPath(); ctx.arc(app.vx(p.x), p.y, W / 90, 0, 7); ctx.fill(); }
    app.setTag(drawing ? "Tap two points for the line" : "Counting", drawing);
    if (now - lastRows > 200){ lastRows = now; render(); }
  }
  function drawLine(L, W){
    const { ctx } = app, a = { x:app.vx(L.a.x), y:L.a.y }, b = { x:app.vx(L.b.x), y:L.b.y };
    ctx.lineCap = "round";
    ctx.strokeStyle = "rgba(0,0,0,.55)"; ctx.lineWidth = W / 110; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.strokeStyle = "#fff"; ctx.lineWidth = W / 260; ctx.setLineDash([W / 50, W / 80]); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.setLineDash([]);
  }

  function render(){
    const [pos, neg] = dirNames();
    const active = GROUPS.filter(g => wanted(g));
    const tot = { pos:0, neg:0 };
    active.forEach(g => { tot.pos += counts[g.id].pos; tot.neg += counts[g.id].neg; });
    $p("#big").textContent = tot.pos + tot.neg;
    $p("#head").innerHTML = `<tr><th>Type</th><th>${pos}</th><th>${neg}</th><th>Total</th></tr>`;
    $p("#rows").innerHTML = active.map(g => `<tr><td><span class="dot" style="background:${g.color}"></span>${g.label}</td>
      <td class="num">${counts[g.id].pos}</td><td class="num">${counts[g.id].neg}</td><td class="num">${counts[g.id].pos + counts[g.id].neg}</td></tr>`).join("")
      + `<tr><td><b>All</b></td><td class="num">${tot.pos}</td><td class="num">${tot.neg}</td><td class="num">${tot.pos + tot.neg}</td></tr>`;
    $p("#log").innerHTML = log.length ? log.map(e => `<li><span>${e.g.label.split(" ")[0]} · ${e.d > 0 ? pos : neg}</span><span class="meta">${e.time.toLocaleTimeString([], { hour:"numeric", minute:"2-digit", second:"2-digit" })}</span></li>`).join("")
      : `<li class="empty">Nothing has crossed yet.</li>`;
  }

  function onTap(e){
    if (!drawing) return;
    const p = app.tapToImage(e); pts.push(p);
    if (pts.length === 2){
      const W = app.canvas.width, H = app.canvas.height;
      if (Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) < W * 0.05){ toast("Those points are too close. Try again."); pts = []; return; }
      line = { a:{ x:pts[0].x / W, y:pts[0].y / H }, b:{ x:pts[1].x / W, y:pts[1].y / H } };
      app.store.set(LINE_KEY, line); drawing = false; pts = []; lines.clear();
      $c("#lineBtn").textContent = "Move line"; toast("Line set."); render();
    }
  }

  function mount(){
    $c = app.fill(app.controls, `
      <div class="row">
        <button class="btn primary" id="lineBtn" type="button">Move line</button>
        <label class="field">Count <select id="show"><option value="all">everything</option><option value="people">people</option><option value="vehicles">vehicles</option></select></label>
        <label class="toggle"><input type="checkbox" id="tick" checked> Tick sound</label>
      </div>
      <p class="note">Draw the line across the path things take. Each one counts once when it fully crosses. Prop the phone up so the line stays put.</p>`);
    $p = app.fill(app.panel, `
      <h2>Crossings</h2>
      <div class="hero" id="big" style="font-size:clamp(48px,12vw,84px)">0</div>
      <table><thead id="head"></thead><tbody id="rows"></tbody></table>
      <div class="row" style="margin-top:12px"><button class="btn" id="copy" type="button">Copy counts</button><button class="btn" id="reset" type="button">Reset</button></div>
      <h3>Latest</h3><ul class="list" id="log"></ul>`);
    $c("#lineBtn").onclick = () => { drawing = !drawing; pts = []; $c("#lineBtn").textContent = drawing ? "Cancel" : "Move line"; };
    $c("#show").onchange = e => { show = e.target.value; tracker.clear(); lines.clear(); render(); };
    $c("#tick").onchange = e => { tick = e.target.checked; };
    $p("#reset").onclick = () => { counts = fresh(); log = []; render(); };
    $p("#copy").onclick = async () => {
      const [pos, neg] = dirNames();
      const text = GROUPS.filter(g => wanted(g)).map(g => `${g.label}: ${counts[g.id].pos} ${pos.toLowerCase()}, ${counts[g.id].neg} ${neg.toLowerCase()}`).join("\n");
      try{ await navigator.clipboard.writeText(text); toast("Copied."); }catch{ toast("Copy was blocked by the browser."); }
    };
    app.canvas.addEventListener("click", onTap);
    render();
  }

  return {
    camera:"environment",
    models:{ object:{ scoreThreshold:0.4, maxResults:15 } },
    mount, frame,
    cameraChanged(){ tracker.clear(); lines.clear(); render(); },
    unmount(){ app.canvas.removeEventListener("click", onTap); },
  };
}
