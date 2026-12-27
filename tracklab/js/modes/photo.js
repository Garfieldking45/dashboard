// Photo spot: finds the best framing in what the camera sees, tells you which way to move, and can scan a
// place while you pan around, keep the best views, and guide you back to one.
import { parseDets, nice } from "../lib/detect.js";
import { createTracker } from "../lib/tracker.js";
import { faceBox, headPose } from "../lib/face.js";
import { clamp } from "../lib/stats.js";
import { motionAccess, listenMotion } from "../lib/sensors.js";
import { GW, GH, toGray, standout, integrate, bestFrame, advise, lightTips, sharpness, matchView } from "../lib/compose.js";

const SHAPES = { "4:3":4 / 3, "3:4":3 / 4, "1:1":1, "16:9":16 / 9, "9:16":9 / 16 };
const FURNITURE = new Set(["dining table", "couch", "bed", "chair", "bench", "sink", "refrigerator", "oven", "traffic light"]);
const SHAPE_KEY = "tracklab.photo.shape", AUTO_KEY = "tracklab.photo.auto";
const SCAN_MS = 30000, KEEP = 4, HOLD_MS = 900;
const pct = s => Math.round(s * 100);

export default function photo(app){
  const { esc, toast } = app;
  const tracker = createTracker({ maxAge:900 });
  const small = Object.assign(document.createElement("canvas"), { width:GW, height:GH }), sctx = small.getContext("2d", { willReadFrequently:true });
  const mid = Object.assign(document.createElement("canvas"), { width:160, height:120 }), mctx = mid.getContext("2d", { willReadFrequently:true });
  let shape = app.store.get(SHAPE_KEY, "auto"), auto = app.store.get(AUTO_KEY, false) === true;
  let tick = 0, faces = [], pickId = null, plan = null, shown = null, tips = [], subjectName = "", lastThink = 0, lastRows = 0;
  let shots = [], nextShot = 1, scan = null, guide = null, holdSince = 0, armed = true, roll = null, stopMotion = null, alive = false, $c, $p;

  const aspect = () => SHAPES[shape] || (app.canvas.width >= app.canvas.height ? 4 / 3 : 3 / 4);

  /* ---------- what's the subject? ---------- */
  function findSubject(live){
    const people = live.filter(t => t.cls === "person"), W = app.canvas.width, H = app.canvas.height;
    const personFor = f => people.find(p => f.x + f.w / 2 > p.box.x && f.x + f.w / 2 < p.box.x + p.box.w && f.y + f.h / 2 > p.box.y && f.y + f.h / 2 < p.box.y + p.box.h * 0.6);
    const wrap = (boxes, more) => {
      const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
      const x1 = Math.max(...boxes.map(b => b.x + b.w)), y1 = Math.max(...boxes.map(b => b.y + b.h));
      const b = { x:clamp(x, 0, W), y:clamp(y, 0, H) }; b.w = clamp(x1, 0, W) - b.x; b.h = clamp(y1, 0, H) - b.y;
      return { fx:b.x + b.w / 2, fy:b.y + b.h / 2, look:0, count:1, face:false, ...b, ...more };
    };
    // When a body fills the view it's a portrait: frame the head and shoulders, not the whole person.
    const close = b => b && b.h < H * 0.8 && b.w < W * 0.8 ? b : null;
    const picked = live.find(t => t.id === pickId);
    let fs = faces;
    if (picked){
      if (picked.cls !== "person") return { ...wrap([picked.box]), name:nice(picked.cls) };
      fs = faces.filter(f => personFor(f) === picked);
      if (!fs.length) return { ...wrap([picked.box], { face:true, fy:picked.box.y + picked.box.h * 0.12 }), name:"person" };
    }
    if (fs.length){
      const big = Math.max(...fs.map(f => f.h)), main = fs.filter(f => f.h > big * 0.45);      // background faces don't count
      const boxes = main.map(f => close(personFor(f)?.box) || { x:f.x - f.w * 0.5, y:f.y - f.h * 0.25, w:f.w * 2, h:f.h * 2.2 });
      return { ...wrap(boxes, { face:true, count:main.length, fx:main.reduce((a, f) => a + f.x + f.w / 2, 0) / main.length,
        fy:main.reduce((a, f) => a + f.eyeY, 0) / main.length, look:main.length === 1 ? main[0].look : 0 }), name:main.length > 1 ? `${main.length} people` : "person" };
    }
    if (people.length){
      const big = Math.max(...people.map(p => p.box.h)), main = people.filter(p => p.box.h > big * 0.5);
      return { ...wrap(main.map(p => p.box), { face:true, count:main.length, fy:main.reduce((a, p) => a + p.box.y + p.box.h * 0.12, 0) / main.length }), name:main.length > 1 ? `${main.length} people` : "person" };
    }
    const obj = live.filter(t => !FURNITURE.has(t.cls) && t.box.w * t.box.h > W * H * 0.006).sort((a, b) => b.box.w * b.box.h * b.score - a.box.w * a.box.h * a.score)[0];
    return obj ? { ...wrap([obj.box]), name:nice(obj.cls) } : null;
  }

  /* ---------- analysis, a few times a second ---------- */
  function think(now, live){
    const { canvas, video } = app, W = canvas.width, H = canvas.height;
    sctx.drawImage(video, 0, 0, GW, GH);
    const rgba = sctx.getImageData(0, 0, GW, GH).data, gray = toGray(rgba);
    mctx.drawImage(video, 0, 0, 160, 120);
    const sharp = sharpness(toGray(mctx.getImageData(0, 0, 160, 120).data), 160, 120);
    const subject = findSubject(live), scene = { W, H, subject, map:integrate(standout(rgba)) };
    plan = { ...bestFrame(scene, aspect(), plan?.best), scene, gray, sharp };
    plan.advice = advise(plan, app.cam.mirror);
    subjectName = subject?.name || (scene.map.total ? "what stands out most" : "nothing yet");
    tips = lightTips(gray, subject, W, H, sharp);
    if (scan) collect(now);
    if (guide) follow(now);
  }

  /* ---------- scan: keep the best different views ---------- */
  function collect(now){
    if (now > scan.until){ endScan(); return; }
    const moved = scan.prev ? plan.gray.reduce((a, v, i) => a + Math.abs(v - scan.prev[i]), 0) / plan.gray.length : 99;
    scan.prev = plan.gray;
    const mean = plan.gray.reduce((a, v) => a + v, 0) / plan.gray.length;
    if (moved > 14 || plan.sharp < 1.5 || mean < 25) return;        // swinging around, blurry, or dark
    const score = plan.best.score - 0.05 * tips.length;
    // The same view again replaces its earlier entry instead of filling the list.
    const twin = scan.found.find(s => matchView(plan.gray, s.gray).corr > 0.72);
    if (twin){ if (score > twin.rank + 0.02) Object.assign(twin, shoot(score)); return; }
    if (scan.found.length < KEEP) scan.found.push(shoot(score));
    else { const low = scan.found.reduce((a, b) => b.rank < a.rank ? b : a); if (score > low.rank) scan.found[scan.found.indexOf(low)] = shoot(score); }
  }
  function startScan(){
    if (!plan){ toast("Give the camera a second."); return; }
    stopGuide(); pickId = null;
    scan = { until:performance.now() + SCAN_MS, found:[], prev:null };
    $c("#scan").textContent = "Stop scan"; app.beep(660, 90);
  }
  function endScan(){
    const found = scan.found.sort((a, b) => b.rank - a.rank); scan = null;
    $c("#scan").textContent = "Scan this place";
    if (!found.length){ toast("No clear view yet. Pan slower and try again."); return; }
    shots = [...found, ...shots]; found.forEach(s => { s.id = nextShot++; s.kind = "Scan"; });
    app.beep(990, 160); toast(`Found ${found.length} good ${found.length > 1 ? "views" : "view"}.`);
    renderShots();
  }

  /* ---------- guide back to a kept view ---------- */
  function follow(now){
    const m = matchView(plan.gray, guide.shot.gray), flip = app.cam.mirror;
    const ok = m.corr > 0.45;
    if (!ok){ guide.text = "Pan around until this view comes back"; guide.dir = ""; guide.lined = 0; return; }
    const ax = Math.abs(m.dx), ay = Math.abs(m.dy);
    if (ax <= 0.045 && ay <= 0.06){ guide.lined ||= now; guide.text = m.corr > 0.7 ? "Lined up" : "Almost the same spot. Step forward or back a little."; guide.dir = ""; return; }
    guide.lined = 0;
    guide.dir = ax >= ay ? (m.dx > 0 ? "right" : "left") : (m.dy > 0 ? "down" : "up");
    const say = flip && guide.dir === "left" ? "right" : flip && guide.dir === "right" ? "left" : guide.dir;
    guide.text = ax >= ay ? `Turn ${say}` : `Tilt ${say}`;
  }
  function stopGuide(){ guide = null; $c("#stopGuide").hidden = true; }

  /* ---------- pictures ---------- */
  function shoot(rank, crop = plan.best){
    const { canvas, video } = app, W = canvas.width, H = canvas.height;
    const img = document.createElement("canvas");
    img.width = Math.round(crop.w); img.height = Math.round(crop.h);
    img.getContext("2d").drawImage(video, crop.x, crop.y, crop.w, crop.h, 0, 0, img.width, img.height);
    const ghost = document.createElement("canvas"); ghost.width = Math.min(640, W); ghost.height = Math.round(ghost.width * H / W);
    ghost.getContext("2d").drawImage(video, 0, 0, ghost.width, ghost.height);
    return { img, ghost, gray:plan.gray, rank, score:crop.score, rule:crop.rule, name:subjectName, facing:app.cam.facing };
  }
  function snap(){
    if (!plan || app.video.readyState < 2){ toast("Give the camera a second."); return; }
    shots.unshift({ ...shoot(plan.best.score), id:nextShot++, kind:"Photo" });
    if (shots.length > 12){ shots.length = 12; toast("Keeping the newest 12. Save the ones you want."); }
    app.beep(1200, 70); flash = performance.now(); renderShots();
  }
  let flash = 0;
  function save(s){
    s.img.toBlob(async blob => {
      if (!blob){ toast("Couldn't make the picture."); return; }
      const file = new File([blob], `photo-spot-${s.id}.jpg`, { type:"image/jpeg" });
      // On phones the share sheet has "Save Image", which puts it in the photo library.
      if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files:[file] })){
        try{ await navigator.share({ files:[file] }); return; }catch(e){ if (e.name === "AbortError") return; }
      }
      const a = Object.assign(document.createElement("a"), { href:URL.createObjectURL(blob), download:file.name });
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }, "image/jpeg", 0.93);
  }

  /* ---------- each frame ---------- */
  function frame(now){
    const { canvas } = app, W = canvas.width, H = canvas.height;
    // The two models take turns so phones keep up.
    if (tick % 4 === 0) tracker.update(parseDets(app.run("object")), now);
    else if (tick % 4 === 2) faces = (app.run("face")?.faceLandmarks || []).map(lm => {
      const p = headPose(lm); return { ...faceBox(lm, W, H), eyeY:(lm[33].y + lm[263].y) / 2 * H, look:clamp(p.yaw / 0.3, -1, 1) };
    });
    tick++;
    const live = [...tracker.tracks.values()];
    if (pickId != null && !live.some(t => t.id === pickId)) pickId = null;
    if (!plan || now - lastThink > 220){ lastThink = now; think(now, live); }

    const b = plan.best, ease = 0.18;
    shown = shown && Math.abs(shown.w / shown.h - b.w / b.h) < 0.02 ? { x:shown.x + (b.x - shown.x) * ease, y:shown.y + (b.y - shown.y) * ease, w:shown.w + (b.w - shown.w) * ease, h:shown.h + (b.h - shown.h) * ease } : { ...b };

    const good = guide ? !!guide.lined : plan.advice.key === "hold" && b.score > 0.72;
    if (good) holdSince ||= now; else { holdSince = 0; armed = true; }
    if (auto && !scan && good && armed && now - holdSince > HOLD_MS && !tips.length){ armed = false; snap(); }
    draw(now, good);
    if (now - lastRows > 300){ lastRows = now; render(good); }
  }

  function draw(now, good){
    const { ctx, canvas, vx } = app, W = canvas.width, H = canvas.height, lw = Math.max(2, W / 320), f = shown;
    ctx.clearRect(0, 0, W, H);
    if (guide){
      ctx.save(); ctx.globalAlpha = 0.4;
      if (app.cam.mirror){ ctx.translate(W, 0); ctx.scale(-1, 1); }
      ctx.drawImage(guide.shot.ghost, 0, 0, W, H); ctx.restore();
      if (guide.dir) arrow(guide.dir, W, H);
    } else {
      const x = vx(app.cam.mirror ? f.x + f.w : f.x), line = good ? "#5fd99a" : "#fff";
      ctx.fillStyle = "rgba(0,0,0,.42)"; ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.rect(x, f.y, f.w, f.h); ctx.fill("evenodd");
      ctx.strokeStyle = "rgba(255,255,255,.35)"; ctx.lineWidth = Math.max(1, lw / 2); ctx.beginPath();
      for (const k of [1 / 3, 2 / 3]){ ctx.moveTo(x + f.w * k, f.y); ctx.lineTo(x + f.w * k, f.y + f.h); ctx.moveTo(x, f.y + f.h * k); ctx.lineTo(x + f.w, f.y + f.h * k); }
      ctx.stroke();
      ctx.strokeStyle = line; ctx.lineWidth = lw * 2; ctx.lineCap = "square"; ctx.beginPath();
      const L = Math.min(f.w, f.h) * 0.12, i = lw;
      for (const [cx, sx] of [[x + i, 1], [x + f.w - i, -1]]) for (const [cy, sy] of [[f.y + i, 1], [f.y + f.h - i, -1]]){ ctx.moveTo(cx + L * sx, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + L * sy); }
      ctx.stroke();
      if (!scan && ["left", "right", "up", "down"].includes(plan.advice.key)) arrow(plan.advice.key, W, H);
    }
    if (roll != null){                                             // level line, from the phone's own tilt sensor
      const level = Math.abs(roll) < 1.2, r = W * 0.12, a = roll * Math.PI / 180;
      ctx.lineWidth = lw * 1.5; ctx.lineCap = "round"; ctx.strokeStyle = level ? "#5fd99a" : "#ffc94d"; ctx.beginPath();
      ctx.moveTo(W / 2 - r * Math.cos(a), H / 2 - r * Math.sin(a)); ctx.lineTo(W / 2 + r * Math.cos(a), H / 2 + r * Math.sin(a)); ctx.stroke();
    }
    const text = scan ? `Pan slowly. ${scan.found.length} kept, ${Math.max(0, Math.ceil((scan.until - now) / 1000))} s left` : guide ? guide.text : plan.advice.text;
    const size = Math.max(30, 19 * 960 / (canvas.clientWidth || 960));       // stays readable on a phone
    app.drawText(text, W / 2, H - (size * 1.7 / 960 + 0.02) * W, { size, align:"center", bg:good ? "rgba(20,110,65,.88)" : "rgba(0,0,0,.68)" });
    if (now - flash < 160){ ctx.fillStyle = "rgba(255,255,255,.7)"; ctx.fillRect(0, 0, W, H); }
  }
  // dir is in picture terms; the mirror flips it so it points the way things move on screen.
  function arrow(dir, W, H){
    const { ctx } = app, s = Math.min(W, H) * 0.06, d = app.cam.mirror && dir === "left" ? "right" : app.cam.mirror && dir === "right" ? "left" : dir;
    const [x, y, a] = { left:[s * 1.4, H / 2, Math.PI], right:[W - s * 1.4, H / 2, 0], up:[W / 2, s * 1.6, -Math.PI / 2], down:[W / 2, H - W * 0.12 - s * 1.6, Math.PI / 2] }[d];
    ctx.save(); ctx.translate(x, y); ctx.rotate(a);
    ctx.lineWidth = s * 0.5; ctx.lineCap = ctx.lineJoin = "round"; ctx.strokeStyle = "rgba(0,0,0,.5)";
    for (const c of ["rgba(0,0,0,.5)", "#ffc94d"]){ ctx.strokeStyle = c; ctx.beginPath(); ctx.moveTo(-s * 0.4, -s * 0.8); ctx.lineTo(s * 0.4, 0); ctx.lineTo(-s * 0.4, s * 0.8); ctx.stroke(); ctx.lineWidth = s * 0.28; }
    ctx.restore();
  }

  function render(good){
    const b = plan.best;
    app.setTag(scan ? "Scanning" : guide ? "Going back to a view" : good ? "Good spot" : "");
    $p("#score").textContent = pct(b.score);
    $p("#bar").style.width = `${pct(b.score)}%`;
    $p("#why").textContent = `Framing ${subjectName}: ${b.rule}.`;
    $p("#clear").hidden = pickId == null;
    const list = tips.slice();
    if (roll != null && Math.abs(roll) >= 3) list.push(`Tilted ${Math.abs(Math.round(roll))} degrees. Level it out.`);
    $p("#tips").hidden = !list.length; $p("#tips").textContent = list.join(" ");
  }

  function renderShots(){
    $p("#shotsEmpty").hidden = shots.length > 0;
    const ul = $p("#shots"); ul.innerHTML = "";
    for (const s of shots){
      const li = document.createElement("li");
      const t = document.createElement("canvas"); t.height = 144; t.width = Math.round(144 * s.img.width / s.img.height);
      t.getContext("2d").drawImage(s.img, 0, 0, t.width, t.height);
      t.setAttribute("role", "img"); t.setAttribute("aria-label", `${s.kind} ${s.id}, ${s.name}`);
      const info = document.createElement("div");
      info.innerHTML = `<strong>${esc(s.kind)} ${s.id} <span class="meta-s">score ${pct(s.score)}</span></strong><span class="meta-s">${esc(s.name)}, ${esc(s.rule)}</span>
        <div class="row"><button class="btn" data-a="save">Save</button><button class="btn" data-a="go">Go back to it</button><button class="btn" data-a="del" aria-label="Delete ${esc(s.kind)} ${s.id}">Delete</button></div>`;
      info.onclick = e => {
        const a = e.target.closest("button")?.dataset.a;
        if (a === "save") save(s);
        if (a === "del"){ shots = shots.filter(x => x !== s); if (guide?.shot === s) stopGuide(); renderShots(); }
        if (a === "go"){
          if (s.facing !== app.cam.facing){ toast("That view was from the other camera. Flip first."); return; }
          if (scan) endScan();
          guide = { shot:s, text:"Pan around until this view comes back", dir:"", lined:0 };
          $c("#stopGuide").hidden = false; app.canvas.scrollIntoView({ block:"center", behavior:"smooth" });
        }
      };
      li.append(t, info); ul.append(li);
    }
  }

  function onTap(e){
    const p = app.tapToImage(e);
    const hit = [...tracker.tracks.values()].filter(t => p.x >= t.box.x && p.x <= t.box.x + t.box.w && p.y >= t.box.y && p.y <= t.box.y + t.box.h).sort((a, b) => a.box.w * a.box.h - b.box.w * b.box.h)[0];
    if (!hit){ toast("Couldn't pick that out. Try a person or a clear object."); return; }
    pickId = hit.id; plan = null; toast(`Framing the ${nice(hit.cls)}.`);
  }

  async function toggleLevel(){
    if (stopMotion){ stopMotion(); stopMotion = null; roll = null; $c("#level").setAttribute("aria-pressed", "false"); return; }
    const r = await motionAccess();
    if (!alive) return;
    if (r !== "ok"){ toast(r === "denied" ? "Motion access was turned down, so there's no level." : "This device has no tilt sensor."); return; }
    stopMotion = listenMotion(m => {
      const flat = Math.hypot(m.ax, m.ay);
      if (flat < 3){ roll = null; return; }                         // phone lying flat: there's no level to show
      let a = Math.atan2(m.ax, m.ay) * 180 / Math.PI; a -= Math.round(a / 90) * 90;
      roll = roll == null || Math.abs(a - roll) > 20 ? a : roll * 0.85 + a * 0.15;
    }, () => { stopMotion?.(); stopMotion = null; $c("#level").setAttribute("aria-pressed", "false"); toast("This device isn't sharing tilt. Try it on your phone."); });
    $c("#level").setAttribute("aria-pressed", "true");
  }

  // Photos deserve more pixels than tracking does. Falls back quietly if the camera can't.
  const resolution = (w, h) => app.cam.stream?.getVideoTracks()[0]?.applyConstraints({ width:{ ideal:w }, height:{ ideal:h } }).catch(() => {});

  function mount(){
    alive = true;
    $c = app.fill(app.controls, `
      <div class="row">
        <button class="btn primary" id="snap" type="button">Take photo</button>
        <button class="btn" id="scan" type="button">Scan this place</button>
        <button class="btn" id="stopGuide" type="button" hidden>Stop guiding</button>
      </div>
      <div class="row">
        <label class="field">Shape <select id="shape"><option value="auto">Match camera</option>${Object.keys(SHAPES).map(s => `<option>${s}</option>`).join("")}</select></label>
        <button class="btn" id="level" type="button" aria-pressed="false">Level line</button>
        <label class="toggle"><input type="checkbox" id="auto"> Snap by itself when it's right</label>
      </div>
      <p class="note">Tap a person or thing in the picture to make it the subject. Scan keeps the best views while you pan slowly around the room or outdoors.</p>`);
    $c("#snap").onclick = snap;
    $c("#scan").onclick = () => scan ? endScan() : startScan();
    $c("#stopGuide").onclick = stopGuide;
    $c("#shape").value = SHAPES[shape] ? shape : "auto";
    $c("#shape").onchange = e => { shape = e.target.value; app.store.set(SHAPE_KEY, shape); plan = null; };
    $c("#auto").checked = auto;
    $c("#auto").onchange = e => { auto = e.target.checked; app.store.set(AUTO_KEY, auto); };
    $c("#level").onclick = toggleLevel;
    $p = app.fill(app.panel, `
      <h2>This view</h2>
      <p class="sub" id="why">Waiting for the camera.</p>
      <div class="stats"><div class="stat"><b id="score">–</b><span>framing score out of 100</span><div class="bar accent" style="margin-top:8px"><span id="bar"></span></div></div></div>
      <button class="btn" id="clear" type="button" hidden style="margin-bottom:14px">Pick the subject for me</button>
      <p class="callout" id="tips" hidden></p>
      <h2>Your shots</h2>
      <p class="empty" id="shotsEmpty">Photos and scan results land here. They stay on this page until you save them.</p>
      <ul class="shots" id="shots"></ul>
      <p class="note">The score follows common photo rules: thirds, headroom, room to look into, clean edges. It can't judge taste, so break the rules when you like the shot. Leaving this mode clears unsaved shots.</p>`);
    $p("#clear").onclick = () => { pickId = null; plan = null; };
    app.canvas.addEventListener("click", onTap);
  }

  return {
    camera:"environment", fullView:true,
    models:{ object:{ scoreThreshold:0.4, maxResults:10 }, face:{ numFaces:6, outputFaceBlendshapes:false } },
    mount, frame,
    start(){ resolution(1920, 1440); },
    cameraChanged(){ tracker.clear(); faces = []; plan = shown = null; pickId = null; if (scan) endScan(); stopGuide(); resolution(1920, 1440); },
    unmount(){ alive = false; stopMotion?.(); stopMotion = null; scan = guide = null; shots = []; app.canvas.removeEventListener("click", onTap); resolution(960, 720); },
  };
}
