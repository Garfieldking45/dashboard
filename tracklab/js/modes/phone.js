// Phone check: spots people holding a phone and times how long each one is on it.
// A phone counts as someone's when it sits near their hands or face. With a selfie camera it also
// watches for the head tilting down, which catches a phone held below the frame.
import { parseDets } from "../lib/detect.js";
import { createTracker } from "../lib/tracker.js";
import { headPose, blend, createBaseline } from "../lib/face.js";
import { fmtTime } from "../lib/stats.js";

const HOLD = 1500;      // ms a person stays "on phone" after the phone was last seen (detection flickers)

export default function phone(app){
  const { esc } = app;
  const people = createTracker({ maxAge:1500 });
  const stats = new Map();          // person id -> { phoneMs, pickups, onSince, offSince, lastSeen, status }
  let faceOn = false, faceBase = createBaseline(25), downSince = 0, lookingDown = false;
  let lastT = 0, lastRows = 0, phonesInView = 0, $p;

  const stat = id => {
    let s = stats.get(id);
    if (!s){ s = { phoneMs:0, pickups:0, phoneAt:0, wasOn:false, offSince:0, lastSeen:0, status:"" }; stats.set(id, s); }
    return s;
  };

  // Which person a phone belongs to: the closest one whose hands/upper body area contains it.
  function owner(ph, list){
    const px = ph.x + ph.w / 2, py = ph.y + ph.h / 2;
    let best = null, bd = Infinity;
    for (const t of list){
      const b = t.box, x0 = b.x - b.w * 0.25, x1 = b.x + b.w * 1.25, y0 = b.y - b.h * 0.1, y1 = b.y + b.h * 0.8;
      if (px < x0 || px > x1 || py < y0 || py > y1) continue;
      const d = Math.hypot((px - (b.x + b.w / 2)) / b.w, (py - (b.y + b.h * 0.35)) / b.h);
      if (d < bd){ bd = d; best = t; }
    }
    return best;
  }

  function frame(now){
    const { canvas, ctx } = app, W = canvas.width, H = canvas.height;
    const dt = lastT ? Math.min(250, now - lastT) : 0; lastT = now;
    const dets = parseDets(app.run("object"), n => n === "person" || n === "cell phone");
    const phones = dets.filter(d => d.cls === "cell phone");
    people.update(dets.filter(d => d.cls === "person"), now);
    const live = [...people.tracks.values()].filter(t => t.lastSeen === now);
    phonesInView = phones.length;
    const owned = new Set();
    for (const ph of phones){ const o = owner(ph, live); if (o){ stat(o.id).phoneAt = now; owned.add(ph); } }

    // Selfie close-up: the head tilting down (or eyes looking down) for over a second.
    if (faceOn && app.models.face){
      const fr = app.run("face"), lm = fr?.faceLandmarks?.[0];
      if (lm){
        const pose = headPose(lm), b = blend(fr), eyesDown = ((b.eyeLookDownLeft || 0) + (b.eyeLookDownRight || 0)) / 2;
        faceBase.add(pose.pitch);
        const down = faceBase.ready && (pose.pitch - faceBase.value > 0.12 || eyesDown > 0.55);
        if (down){ downSince ||= now; } else downSince = 0;
        lookingDown = !!downSince && now - downSince > 1000;
      } else { downSince = 0; lookingDown = false; }
    }

    // A face filling the frame often has no full-body "person" box; treat the biggest person (or "you") as the face's owner.
    const main = live.slice().sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h)[0];
    for (const t of live){
      const s = stat(t.id); s.lastSeen = now;
      const on = now - s.phoneAt < HOLD;
      if (on){ s.phoneMs += dt; if (!s.wasOn && (!s.offSince || now - s.offSince > 3000)) s.pickups++; }
      else if (s.wasOn) s.offSince = now;
      s.wasOn = on;
      s.status = on ? "On phone" : (t === main && lookingDown) ? "Looking down" : "Not on phone";
    }
    if (!live.length && faceOn && lookingDown){
      const s = stat(0); s.lastSeen = now; s.status = "Looking down";
    }

    ctx.clearRect(0, 0, W, H);
    for (const t of live){
      const s = stat(t.id), on = s.status === "On phone";
      app.drawBox(t.box, on ? "#d6452b" : s.status === "Looking down" ? "#e8913a" : "#2fa36b", on ? `On phone · ${fmtTime(s.phoneMs / 1000)}` : s.status);
    }
    for (const ph of phones) app.drawBox(ph, owned.has(ph) ? "#f2c230" : "#8a8d93", "phone");
    app.setTag(phones.length ? `${phones.length} phone${phones.length > 1 ? "s" : ""} in view` : live.length ? "Watching" : "No one in view");
    if (now - lastRows > 250){ lastRows = now; render(now); }
  }

  function render(now){
    const rows = [...stats.entries()].filter(([, s]) => now - s.lastSeen < 10000).sort((a, b) => b[1].phoneMs - a[1].phoneMs);
    const onNow = rows.filter(([, s]) => s.status === "On phone").length;
    const total = [...stats.values()].reduce((a, s) => a + s.phoneMs, 0), picks = [...stats.values()].reduce((a, s) => a + s.pickups, 0);
    $p("#sum").innerHTML = `<div class="stat"><b>${onNow}</b><span>on a phone now</span></div>
      <div class="stat"><b>${fmtTime(total / 1000)}</b><span>total phone time</span></div>
      <div class="stat"><b>${picks}</b><span>pickups</span></div>`;
    $p("#rows").innerHTML = rows.length ? rows.map(([id, s]) => `<tr>
      <td>${id ? `Person #${id}` : "You"}</td>
      <td style="color:${s.status === "On phone" ? "var(--accent)" : s.status === "Looking down" ? "#c77a1e" : "var(--ok)"}">${esc(s.status)}</td>
      <td class="num">${fmtTime(s.phoneMs / 1000)}</td><td class="num">${s.pickups}</td></tr>`).join("")
      : `<tr><td colspan="4" class="empty">No one in view yet.</td></tr>`;
  }

  async function setupFace(){
    faceOn = app.cam.facing !== "environment";
    faceBase.reset(); downSince = 0; lookingDown = false;
    $p("#faceNote").hidden = !faceOn;
    if (faceOn){
      try{ await app.ensureModel("face", { numFaces:1 }); }
      catch{ faceOn = false; $p("#faceNote").textContent = "Couldn't download the face model, so head tilt isn't checked."; }
    }
  }

  function mount(){
    const $c = app.fill(app.controls, `
      <div class="row"><button class="btn" id="reset" type="button">Reset times</button></div>
      <p class="note">Point it at people. A phone counts as someone's when it's near their hands or face.</p>`);
    $c("#reset").onclick = () => { stats.clear(); people.clear(); render(performance.now()); };
    $p = app.fill(app.panel, `
      <h2>Who's on their phone</h2>
      <p class="sub">Live status and phone time for everyone in view.</p>
      <div class="stats" id="sum"></div>
      <table><thead><tr><th>Person</th><th>Status</th><th>Phone time</th><th>Pickups</th></tr></thead><tbody id="rows"></tbody></table>
      <p class="callout" id="faceNote" hidden style="margin-top:14px">Selfie camera: it also notices your head tilting down for over a second ("Looking down"), which can mean a phone below the frame, or a book.</p>
      <p class="note">A good guess, not proof. Phones mostly hidden in a hand or seen edge-on are the hardest to spot.</p>`);
    render(performance.now());
  }

  return {
    camera:"environment",
    models:{ object:{ scoreThreshold:0.3, maxResults:12 } },
    mount,
    start(){ setupFace(); },
    frame,
    cameraChanged(){ people.clear(); setupFace(); },
    unmount(){},
  };
}
