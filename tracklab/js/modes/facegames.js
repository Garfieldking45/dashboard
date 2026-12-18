// Face games: a staring contest (first to blink loses) and a don't-laugh challenge (first to smile loses).
// Works solo (beat your best time) or with two people side by side in one camera.
import { blend, faceBox } from "../lib/face.js";

const BEST_KEY = "tracklab.facegames.best";
const PROMPTS = [
  "Picture a penguin stuck in a revolving door.",
  "Imagine a cat proudly bringing home a whole pizza.",
  "A goose is now the principal of your school.",
  "Your shoes start squeaking every time you think.",
  "A dog in sunglasses is driving the bus today.",
  "Your sandwich just said 'please don't'.",
  "A tiny horse is doing your homework, badly.",
  "Somebody sneezes and the whole room claps.",
  "A pigeon is trying to buy a ticket for the movies.",
  "Your reflection waves first.",
  "A cow wins the spelling bee with the word 'moo'.",
  "The toaster has opinions about your outfit.",
];

export default function facegames(app){
  const { toast } = app;
  let game = "stare", phase = "idle";           // idle | calibrating | countdown | playing | over
  let players = [], t0 = 0, result = "", best = app.store.get(BEST_KEY, { stare:0, laugh:0 }), prompt = "", nextPrompt = 0;
  let $c, $p;

  // Faces sorted left to right as you see them, so players keep their side.
  function faces(fr, W, H){
    const out = (fr?.faceLandmarks || []).map((lm, i) => {
      const b = blend(fr, i), box = faceBox(lm, W, H);
      return { box, vx:app.vx(box.x + box.w / 2), blink:((b.eyeBlinkLeft || 0) + (b.eyeBlinkRight || 0)) / 2,
        smile:((b.mouthSmileLeft || 0) + (b.mouthSmileRight || 0)) / 2, jaw:b.jawOpen || 0 };
    });
    return out.sort((a, b) => a.vx - b.vx);
  }

  function frame(now){
    const { canvas, ctx } = app, W = canvas.width, H = canvas.height;
    const fs = faces(app.run("face"), W, H);
    ctx.clearRect(0, 0, W, H);
    const names = fs.length === 2 ? ["Left", "Right"] : ["You"];

    if (phase === "calibrating"){
      if (fs.length !== players.length){ phase = "idle"; toast("Keep the same faces in view while it gets ready."); render(); return; }
      fs.forEach((f, i) => { const p = players[i]; p.blinks.push(f.blink); p.smiles.push(f.smile); p.jaws.push(f.jaw); });
      if (now - t0 > 1500){
        players.forEach(p => {
          const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
          p.base = { blink:avg(p.blinks), smile:avg(p.smiles), jaw:avg(p.jaws) };
        });
        phase = "countdown"; t0 = now;
      }
    } else if (phase === "countdown"){
      const left = 3 - Math.floor((now - t0) / 800);
      if (left <= 0){ phase = "playing"; t0 = now; app.beep(1046, 160); nextPrompt = now; }
      else{
        if (left !== players.beat){ players.beat = left; app.beep(660, 90); }
        app.drawText(String(left), W / 2, H * 0.35, { size:120, align:"center" });
      }
    } else if (phase === "playing"){
      if (fs.length < players.length){
        players.lost ||= now;
        if (now - players.lost > 1000){ phase = "over"; result = "Lost track of a face, so this round doesn't count."; render(); }
      } else players.lost = 0;
      fs.slice(0, players.length).forEach((f, i) => {
        const p = players[i];
        // Blink: both eyes well past your resting level for 2 frames. Laugh: a big smile, or a smile with an open mouth.
        const blinking = f.blink > Math.max(0.45, p.base.blink + 0.3);
        const laughing = f.smile > Math.max(0.45, p.base.smile + 0.3) || (f.smile > p.base.smile + 0.15 && f.jaw > p.base.jaw + 0.3);
        p.hits = (game === "stare" ? blinking : laughing) ? p.hits + 1 : 0;
        if (p.hits >= (game === "stare" ? 2 : 6) && phase === "playing") finish(i, now);
      });
      if (game === "laugh" && now >= nextPrompt){ prompt = PROMPTS[Math.floor(Math.random() * PROMPTS.length)]; nextPrompt = now + 5000; }
      app.drawText(((now - t0) / 1000).toFixed(1), W / 2, H * 0.03, { size:56, align:"center" });
      if (game === "laugh") app.drawText(prompt, W / 2, H * 0.84, { size:28, align:"center" });
    }

    fs.forEach((f, i) => {
      const lost = phase === "over" && players.loser === i;
      app.drawBox(f.box, lost ? "#d6452b" : "#2fa36b", `${names[i] || "?"}${phase === "playing" ? (game === "stare" ? ` · eyes ${f.blink > 0.4 ? "closing" : "open"}` : "") : ""}`);
    });
    if (phase === "over") app.drawText(result, W / 2, H * 0.4, { size:34, align:"center", bg:"rgba(214,69,43,.85)" });
    app.setTag(phase === "idle" ? (fs.length ? `${fs.length === 2 ? "2 players" : "1 player"} ready` : "No face found") : phase === "playing" ? "Go!" : phase === "over" ? "Round over" : "Get ready", phase === "playing");
  }

  function finish(i, now){
    phase = "over"; players.loser = i;
    const secs = (now - t0) / 1000, what = game === "stare" ? "blinked" : "laughed";
    if (players.length === 2){ result = `${i === 0 ? "Left" : "Right"} ${what} first! ${i === 0 ? "Right" : "Left"} wins (${secs.toFixed(1)} s)`; }
    else{
      result = `You ${what} after ${secs.toFixed(1)} s`;
      if (secs > (best[game] || 0)){ best[game] = secs; app.store.set(BEST_KEY, best); result += ". New best!"; }
    }
    app.beep(330, 300); render();
  }

  function start(){
    const fr = app.run("face"), fs = faces(fr, app.canvas.width, app.canvas.height);
    if (!fs.length){ toast("No face found. Look at the camera."); return; }
    players = fs.slice(0, 2).map(() => ({ blinks:[], smiles:[], jaws:[], hits:0 }));
    phase = "calibrating"; t0 = performance.now(); render();
    toast(game === "stare" ? "Look at the camera normally for a moment…" : "Keep a straight face for a moment…");
  }

  function render(){
    $c("#go").textContent = phase === "idle" || phase === "over" ? (phase === "over" ? "Play again" : "Start") : "Playing…";
    $c("#go").disabled = !(phase === "idle" || phase === "over");
    $p("#best").textContent = best[game] ? `${best[game].toFixed(1)} s` : "–";
    $p("#how").textContent = game === "stare"
      ? "Stare at the camera without blinking. Solo: last as long as you can. Two people: sit side by side; whoever blinks first loses."
      : "Keep a straight face while prompts appear. Solo: last as long as you can. Two people: whoever laughs or smiles first loses. Friends off camera are allowed to be funny.";
  }

  function mount(){
    $c = app.fill(app.controls, `
      <div class="row">
        <div class="seg" role="group" aria-label="Game"><button id="gS">Staring contest</button><button id="gL">Don't laugh</button></div>
        <button class="btn big accent" id="go" type="button">Start</button>
      </div>`);
    $p = app.fill(app.panel, `
      <h2>How to play</h2>
      <p class="sub" id="how"></p>
      <div class="stats"><div class="stat"><b id="best">–</b><span>your solo best</span></div></div>
      <p class="note">It learns each player's resting face first, so naturally squinty eyes or a resting smile don't count. Good light on your face helps it see blinks.</p>`);
    const setGame = g => { game = g; phase = "idle"; $c("#gS").setAttribute("aria-pressed", g === "stare"); $c("#gL").setAttribute("aria-pressed", g === "laugh"); render(); };
    $c("#gS").onclick = () => setGame("stare"); $c("#gL").onclick = () => setGame("laugh");
    $c("#go").onclick = start;
    setGame("stare");
  }

  return { camera:"user", models:{ face:{ numFaces:2 } }, mount, frame, unmount(){} };
}
