// Eye tracking: a line of sight for everyone in view, and what (or who) each person is looking at.
import { parseDets, nice } from "../lib/detect.js";
import { createTracker } from "../lib/tracker.js";
import { faceBox } from "../lib/face.js";
import { fmtTime, median } from "../lib/stats.js";
import { readEyes, locate, toCamera, offCamera, sightLine, lookedAtPerson, boxOnLine, createSteady } from "../lib/gaze.js";

const COLORS = ["#4f8ff0", "#f2a33a", "#3dbb7e", "#e0609f", "#a884f0", "#35bfc7"];
const AT_CAMERA = 10, STILL_AT_CAMERA = 13;    // degrees; the second is looser so the label doesn't flicker
const SHUT = 0.16;                            // eyelid gap over eye width
const BLINK = 350;                            // ms the last direction is kept through a blink
const TINY = 26;                              // px across both eyes; below this the irises are a few pixels
const OBJ_KEY = "tracklab.gaze.objects";

export default function gaze(app){
  const { esc, toast } = app;
  const faces = createTracker({ maxAge:900 });
  let objects = app.store.get(OBJ_KEY, true) !== false, objReady = false, things = [], tick = 0;
  let calUntil = 0, contactMs = 0, contacts = 0, wasContact = false, contactOff = 0, lastT = 0, lastRows = 0, $c, $p;

  const color = t => COLORS[(t.id - 1) % COLORS.length];
  const name = t => `Person ${t.id}`;

  function measure(t, W, H, F, now){
    const d = t.data, raw = readEyes(t.box.lm, W, H);
    d.steady ??= createSteady(); d.bias ??= { x:0, y:0 }; d.camMs ??= 0;
    if (!raw) return;
    d.small = raw.span < TINY; d.eye = raw.eye;
    d.span = d.span ? d.span * 0.8 + raw.span * 0.2 : raw.span;
    d.shut = raw.open < SHUT;
    if (d.shut){ if (now - (d.openAt || 0) > BLINK) d.dir = null; }
    else {
      d.openAt = now;
      if (now < calUntil) (d.cal ||= []).push(raw);
      const g = d.steady.add(raw.gx - d.bias.x, raw.gy - d.bias.y, now);
      d.g = g;
    }
    d.pos = locate(raw.eye, d.span, W, H, F);
    if (d.g && !(d.shut && !d.dir)) d.dir = toCamera(d.g.gx, d.g.gy, d.pos);
  }

  // Side of the picture as it appears on screen, so it matches what you see even in a mirrored view.
  function side(g){
    const x = app.cam.mirror ? -g.gx : g.gx, h = Math.abs(x) > 0.16 ? (x > 0 ? "right" : "left") : "", v = Math.abs(g.gy) > 0.16 ? (g.gy > 0 ? "down" : "up") : "";
    return h && v ? `${v} and ${h}` : h || v || "just past the camera";
  }

  function frame(now){
    const { canvas, ctx } = app, W = canvas.width, H = canvas.height, F = app.focal(W);
    const dt = lastT ? Math.min(250, now - lastT) : 0; lastT = now;
    const res = app.run("face");
    faces.update((res?.faceLandmarks || []).map(lm => ({ ...faceBox(lm, W, H), cls:"face", lm })), now);
    if (objects && objReady && tick++ % 5 === 0) things = parseDets(app.run("object"), n => n !== "person");
    const live = [...faces.tracks.values()].filter(t => t.lastSeen === now);
    for (const t of live) measure(t, W, H, F, now);
    if (calUntil && now >= calUntil) finishCalibration(live);

    const seeing = live.filter(t => t.data.dir).map(t => ({ id:t.id, pos:t.data.pos, dir:t.data.dir, t }));
    const everyone = live.filter(t => t.data.pos).map(t => ({ id:t.id, pos:t.data.pos, t }));
    for (const t of live) t.data.target = null;
    for (const me of seeing){
      const d = me.t.data, off = offCamera(d.g.gx, d.g.gy);
      d.line = null;
      if (off < (d.atCam ? STILL_AT_CAMERA : AT_CAMERA)){ d.atCam = true; d.camMs += dt; d.target = { kind:"camera", label:"The camera" }; continue; }
      d.atCam = false;
      let line = sightLine(me.pos, me.dir, W, H, F);
      const who = lookedAtPerson(me, everyone);
      if (who){
        d.target = { kind:"person", id:who.id, label:name(who.t) };
        line = [d.eye, who.t.data.eye];
      } else {
        const hit = objects ? boxOnLine(line, things) : null;
        if (hit){ d.target = { kind:"object", label:`Toward the ${nice(hit.box.cls)}`, box:hit.box }; line = [...line.slice(0, hit.seg), hit.at]; }
        else d.target = { kind:"away", label:side(d.g).replace(/^./, c => c.toUpperCase()) };
      }
      d.line = line;
    }
    const pairs = [];
    for (const a of live) for (const b of live) if (a.id < b.id && a.data.target?.id === b.id && b.data.target?.id === a.id) pairs.push([a, b]);
    if (pairs.length){
      contactMs += dt; contactOff = 0;
      if (!wasContact){ contacts++; wasContact = true; }
    } else if (wasContact){ contactOff ||= now; if (now - contactOff > 500) wasContact = false; }

    ctx.clearRect(0, 0, W, H);
    for (const b of things) if (objects && live.some(t => t.data.target?.box === b)) app.drawBox(b, "#8a8d93", nice(b.cls));
    for (const t of live) drawPerson(t, pairs.some(p => p.includes(t)));
    app.setTag(calUntil ? "Everyone look at the camera" : !live.length ? "Looking for faces" : pairs.length ? "Eye contact" : `${live.length} ${live.length > 1 ? "people" : "person"}`, !!calUntil);
    if (now - lastRows > 250){ lastRows = now; render(live); }
  }

  function drawPerson(t, contact){
    const { ctx, canvas, vx } = app, d = t.data, W = canvas.width, c = color(t), lw = Math.max(3, W / 240);
    if (!d.eye) return;
    ctx.lineCap = ctx.lineJoin = "round";
    if (d.line?.length > 1){
      const pts = d.line.map(p => ({ x:vx(p.x), y:p.y }));
      const path = () => { ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.stroke(); };
      ctx.setLineDash(d.small ? [lw * 3, lw * 3] : []);
      ctx.strokeStyle = "rgba(0,0,0,.55)"; ctx.lineWidth = lw * (contact ? 3 : 2); path();
      ctx.strokeStyle = c; ctx.lineWidth = lw * (contact ? 2 : 1); path();
      ctx.setLineDash([]);
      const e = pts.at(-1), b = pts.at(-2), a = Math.atan2(e.y - b.y, e.x - b.x), s = lw * 5;
      if (d.target?.kind !== "person"){
        ctx.fillStyle = c; ctx.beginPath(); ctx.moveTo(e.x, e.y);
        ctx.lineTo(e.x - s * Math.cos(a - 0.45), e.y - s * Math.sin(a - 0.45)); ctx.lineTo(e.x - s * Math.cos(a + 0.45), e.y - s * Math.sin(a + 0.45)); ctx.fill();
      }
    }
    // Irises, so you can see what it's tracking. Looking at the camera has no line to draw, so it gets rings.
    if (!d.shut) for (const [mid, edge] of [[468, 469], [473, 474]]){
      const p = t.box.lm[mid], q = t.box.lm[edge], x = vx(p.x * W), y = p.y * canvas.height;
      const r = Math.max(2, Math.hypot((p.x - q.x) * W, (p.y - q.y) * canvas.height));
      ctx.strokeStyle = c; ctx.lineWidth = Math.max(1.5, lw * 0.6);
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
      if (d.target?.kind === "camera"){ ctx.beginPath(); ctx.arc(x, y, r * 2.4, 0, Math.PI * 2); ctx.stroke(); }
    }
    app.drawText(String(t.id), vx(t.box.x + t.box.w / 2), Math.min(canvas.height - W / 24, t.box.y + t.box.h + 4), { size:Math.max(20, 14 * 960 / (canvas.clientWidth || 960)), bg:c, color:"#111", align:"center" });
  }

  function status(t){
    const d = t.data;
    if (d.shut && !d.dir) return "Eyes closed";
    return d.target?.label || "Can't tell";
  }

  function render(live){
    const list = live.slice().sort((a, b) => a.id - b.id);
    $p("#rows").innerHTML = list.length ? list.map(t => `<tr>
        <td><span class="dot" style="background:${color(t)}"></span>${name(t)}</td>
        <td>${esc(status(t))}${t.data.small ? ` <span class="meta-s">too far for a good read</span>` : ""}</td>
        <td class="num">${fmtTime((t.data.camMs || 0) / 1000)}</td></tr>`).join("")
      : `<tr><td colspan="3" class="empty">No faces yet. Works best within about 6 feet (2 m).</td></tr>`;
    $p("#sum").innerHTML = `<div class="stat"><b>${list.length}</b><span>in view</span></div>
      <div class="stat"><b>${contacts}</b><span>times eye contact was made</span></div>
      <div class="stat"><b>${fmtTime(contactMs / 1000)}</b><span>eye contact time</span></div>`;
  }

  function calibrate(){
    if (!faces.tracks.size){ toast("No faces in view yet."); return; }
    for (const t of faces.tracks.values()) t.data.cal = [];
    calUntil = performance.now() + 2000;
    $c("#cal").disabled = true;
    app.beep(660, 90);
  }
  function finishCalibration(live){
    calUntil = 0; $c("#cal").disabled = false;
    let done = 0, off = 0;
    for (const t of live){
      const s = t.data.cal || [];
      if (s.length < 8) continue;
      const b = { x:median(s.map(r => r.gx)), y:median(s.map(r => r.gy)) };
      if (Math.hypot(b.x, b.y) > 0.4){ off++; continue; }       // clearly not looking at the camera
      t.data.bias = b; done++;
    }
    app.beep(880, 120);
    toast(done ? `Set for ${done} ${done > 1 ? "people" : "person"}.${off ? ` ${off} weren't looking at the camera.` : ""}` : "Nobody was looking at the camera long enough. Try again.");
  }

  async function loadObjects(){
    if (!objects || objReady) return;
    $p("#objNote").textContent = "Downloading the object model…"; $p("#objNote").hidden = false;
    try{ await app.ensureModel("object", { scoreThreshold:0.4, maxResults:12 }); objReady = true; $p("#objNote").hidden = true; }
    catch{ $p("#objNote").textContent = "The object model didn't download, so things aren't named. People still work."; }
  }

  function clear(){ faces.clear(); contactMs = contacts = 0; wasContact = false; contactOff = 0; things = []; render([]); }

  function mount(){
    $c = app.fill(app.controls, `
      <div class="row">
        <button class="btn" id="cal" type="button">Calibrate</button>
        <button class="btn" id="reset" type="button">Reset</button>
        <label class="toggle"><input type="checkbox" id="obj"> Name things they look at</label>
      </div>
      <p class="note">For a closer read, have everyone look into the camera and tap Calibrate. It takes two seconds and lasts until they leave the picture.</p>`);
    $c("#cal").onclick = calibrate;
    $c("#reset").onclick = clear;
    $c("#obj").checked = objects;
    $c("#obj").onchange = e => { objects = e.target.checked; app.store.set(OBJ_KEY, objects); if (!objects){ things = []; $p("#objNote").hidden = true; } else loadObjects(); };
    $p = app.fill(app.panel, `
      <h2>Who's looking where</h2>
      <p class="sub">Up to 6 people at once. Rings around the eyes mean they're looking at the camera.</p>
      <table><thead><tr><th>Person</th><th>Looking at</th><th>At camera</th></tr></thead><tbody id="rows"></tbody></table>
      <div class="stats" id="sum" style="margin-top:14px"></div>
      <p class="callout" id="objNote" hidden></p>
      <p class="note">A good guess, not a measurement. It's most reliable at telling whether someone is looking at the camera; for sideways looks trust the direction more than the exact angle. The camera can't see how far away things are, so "toward the laptop" means the line crosses it in the picture. Glasses glare, dim light, and faces turned side-on make it worse. A dashed line means the eyes are too small to read well.</p>`);
    render([]);
  }

  return {
    camera:"user", fullView:true,
    models:{ face:{ numFaces:6, outputFaceBlendshapes:false, minFaceDetectionConfidence:0.4, minFacePresenceConfidence:0.4 } },
    mount, frame,
    start(){ loadObjects(); },
    cameraChanged(){ faces.clear(); things = []; },
    unmount(){ faces.clear(); },
  };
}
