// Air draw: pinch your thumb and index finger to draw in the air. Hand signs work as controls:
// V sign = next color, open palm held 1 s = clear, thumbs up held 1 s = save a picture.
import { drawHand, oneEuro } from "../lib/hand.js";

const COLORS = ["#ff4d3a", "#ffd23f", "#3ddc84", "#3fa7ff", "#c77dff", "#ffffff"];

export default function draw(app){
  const { toast } = app;
  let strokes = [], cleared = null, color = 0, size = 8, pen = false, showCam = true;
  let gestureSince = 0, gesture = "", fired = "", cursor = null, $c, $p;
  const fx = oneEuro(), fy = oneEuro();

  function frame(now){
    const { canvas, ctx } = app, W = canvas.width, H = canvas.height;
    const r = app.run("hands"), lm = r?.landmarks?.[0], g = r?.gestures?.[0]?.[0];
    const name = g && g.score > 0.6 ? g.categoryName : "None";

    if (lm){
      // Pen position = index fingertip, in screen (mirrored) pixels, smoothed.
      const tip = lm[8], th = lm[4], w = lm[0], mk = lm[9];
      cursor = { x:fx.filter(app.vx(tip.x * W), now), y:fy.filter(tip.y * H, now) };
      const palm = Math.hypot((mk.x - w.x) * W, (mk.y - w.y) * H) || 1;
      const gap = Math.hypot((tip.x - th.x) * W, (tip.y - th.y) * H) / palm;
      const wasPen = pen;
      pen = pen ? gap < 0.45 : gap < 0.33;                 // hysteresis so the line doesn't break up
      if (pen && !wasPen) strokes.push({ c:COLORS[color], s:size, pts:[] });
      if (pen) strokes[strokes.length - 1].pts.push({ x:cursor.x / W, y:cursor.y / H });
    } else { pen = false; cursor = null; fx.reset(); fy.reset(); }

    // Hand-sign controls (only while not drawing). Each fires once per hold.
    if (!pen && name !== gesture){ gesture = name; gestureSince = now; fired = ""; }
    const held = now - gestureSince;
    if (!pen && fired !== gesture){
      if (gesture === "Victory" && held > 250){ color = (color + 1) % COLORS.length; fired = gesture; renderSwatches(); app.beep(880, 60, 0.15); }
      if (gesture === "Open_Palm" && held > 1000 && strokes.length){ clearAll(); fired = gesture; }
      if (gesture === "Thumb_Up" && held > 1000){ savePng(); fired = gesture; }
    }

    ctx.clearRect(0, 0, W, H);
    if (!showCam){ ctx.fillStyle = "#111"; ctx.fillRect(0, 0, W, H); }
    paint(ctx, W, H);
    if (lm) drawHand(app, lm, "rgba(255,255,255,.35)");
    if (cursor){
      ctx.beginPath(); ctx.arc(cursor.x, cursor.y, pen ? size * W / 960 : size * W / 960 + 6, 0, Math.PI * 2);
      ctx.strokeStyle = COLORS[color]; ctx.lineWidth = 3; ctx.stroke();
      if (pen){ ctx.fillStyle = COLORS[color]; ctx.fill(); }
    }
    // Progress ring for held signs.
    if (cursor && (gesture === "Open_Palm" || gesture === "Thumb_Up") && fired !== gesture && !pen){
      ctx.beginPath(); ctx.arc(cursor.x, cursor.y - W * 0.05, W * 0.025, -Math.PI / 2, -Math.PI / 2 + Math.min(1, held / 1000) * Math.PI * 2);
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 5; ctx.stroke();
    }
    app.setTag(pen ? "Drawing" : lm ? ({ Victory:"Next color", Open_Palm:"Hold to clear", Thumb_Up:"Hold to save" }[gesture] || "Pinch to draw") : "Show your hand");
  }

  function paint(ctx, W, H){
    ctx.lineCap = ctx.lineJoin = "round";
    for (const s of strokes){
      if (!s.pts.length) continue;
      ctx.strokeStyle = s.c; ctx.lineWidth = s.s * W / 480;
      ctx.beginPath(); ctx.moveTo(s.pts[0].x * W, s.pts[0].y * H);
      for (let i = 1; i < s.pts.length; i++){
        const a = s.pts[i - 1], b = s.pts[i];
        ctx.quadraticCurveTo(a.x * W, a.y * H, (a.x + b.x) / 2 * W, (a.y + b.y) / 2 * H);
      }
      ctx.stroke();
    }
  }
  function clearAll(){ if (!strokes.length) return; cleared = strokes; strokes = []; toast("Cleared. Tap Undo to bring it back."); app.beep(440, 120); }
  function undo(){ if (cleared){ strokes = cleared; cleared = null; } else strokes.pop(); }

  // Saves the drawing over the camera picture (or on black), mirrored the way you saw it.
  function savePng(){
    const W = app.canvas.width, H = app.canvas.height, out = document.createElement("canvas");
    out.width = W; out.height = H;
    const c = out.getContext("2d");
    if (showCam){ c.save(); if (app.cam.mirror){ c.translate(W, 0); c.scale(-1, 1); } c.drawImage(app.video, 0, 0, W, H); c.restore(); }
    else { c.fillStyle = "#111"; c.fillRect(0, 0, W, H); }
    paint(c, W, H);
    out.toBlob(b => {
      if (!b){ toast("Couldn't make the picture."); return; }
      const a = Object.assign(document.createElement("a"), { href:URL.createObjectURL(b), download:"air-drawing.png" });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast("Saved air-drawing.png"); app.beep(1175, 120);
    }, "image/png");
  }

  function renderSwatches(){
    $c("#sw").innerHTML = COLORS.map((c, i) => `<button class="swatch" data-i="${i}" aria-label="Color ${i + 1}" aria-pressed="${i === color}" style="background:${c}"></button>`).join("");
  }

  function mount(){
    $c = app.fill(app.controls, `
      <style>
        .swatch{width:44px;height:44px;border-radius:50%;border:2px solid var(--line)}
        .swatch[aria-pressed=true]{outline:3px solid var(--ink);outline-offset:2px}
      </style>
      <div class="row" id="sw" role="group" aria-label="Colors"></div>
      <div class="row">
        <label class="field" style="flex:1 1 200px">Brush <input type="range" id="size" min="2" max="24" value="8"></label>
        <button class="btn" id="undo" type="button">Undo</button>
        <button class="btn" id="clear" type="button">Clear</button>
        <button class="btn primary" id="save" type="button">Save picture</button>
      </div>
      <label class="toggle"><input type="checkbox" id="cam" checked> Show camera behind the drawing</label>`);
    $p = app.fill(app.panel, `
      <h2>Hand signs</h2>
      <ul class="list">
        <li><span><b>Pinch</b> thumb and index finger</span><span class="meta">draw</span></li>
        <li><span><b>V sign</b> (two fingers)</span><span class="meta">next color</span></li>
        <li><span><b>Open palm</b>, hold 1 second</span><span class="meta">clear</span></li>
        <li><span><b>Thumbs up</b>, hold 1 second</span><span class="meta">save picture</span></li>
      </ul>
      <p class="note">Your index fingertip is the pen. Keep your hand about an arm's length from the camera. These signs control this page only; a web page can't control other apps.</p>`);
    renderSwatches();
    $c("#sw").onclick = e => { const b = e.target.closest("[data-i]"); if (b){ color = +b.dataset.i; renderSwatches(); } };
    $c("#size").oninput = e => { size = +e.target.value; };
    $c("#undo").onclick = undo;
    $c("#clear").onclick = clearAll;
    $c("#save").onclick = savePng;
    $c("#cam").onchange = e => { showCam = e.target.checked; };
  }

  return { camera:"user", models:{ hands:{ numHands:1 } }, mount, frame, unmount(){} };
}
