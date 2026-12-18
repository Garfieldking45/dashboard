// Rock paper scissors against the computer. Your throw is read from the hand gesture model:
// fist = rock, open palm = paper, V sign = scissors.
import { drawHand } from "../lib/hand.js";

const MAP = { Closed_Fist:"rock", Open_Palm:"paper", Victory:"scissors" };
const BEATS = { rock:"scissors", paper:"rock", scissors:"paper" };
const SCORE_KEY = "tracklab.rps.score";
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

export default function rps(app){
  let score = app.store.get(SCORE_KEY, { you:0, cpu:0, draw:0 });
  let phase = "idle", t0 = 0, beat = -1, votes = {}, last = null, live = "", $c, $p;

  function frame(now){
    const { canvas, ctx } = app, W = canvas.width, H = canvas.height;
    const r = app.run("hands"), lm = r?.landmarks?.[0], g = r?.gestures?.[0]?.[0];
    live = g && g.score > 0.5 ? MAP[g.categoryName] || "" : "";
    ctx.clearRect(0, 0, W, H);
    if (lm) drawHand(app, lm);

    if (phase === "count"){
      const words = ["Rock", "Paper", "Scissors", "Shoot!"], k = Math.floor((now - t0) / 600);
      if (k !== beat && k < 4){ beat = k; app.beep(k === 3 ? 1046 : 660, k === 3 ? 160 : 90); }
      if (k < 4) app.drawText(words[k], W / 2, H * 0.36, { size:96, align:"center" });
      if (k >= 3){ phase = "read"; t0 = now; votes = {}; }
    } else if (phase === "read"){
      // Take the most common gesture over half a second after "Shoot!".
      if (live) votes[live] = (votes[live] || 0) + 1;
      app.drawText("Shoot!", W / 2, H * 0.36, { size:96, align:"center" });
      if (now - t0 > 500) decide();
    }
    if (phase === "result" && last){
      app.drawText(last.text, W / 2, H * 0.36, { size:56, align:"center", bg:last.outcome === "win" ? "rgba(47,163,107,.9)" : last.outcome === "lose" ? "rgba(214,69,43,.9)" : "rgba(0,0,0,.7)" });
      if (last.you) app.drawText(`You: ${cap(last.you)} · Computer: ${cap(last.cpu)}`, W / 2, H * 0.55, { size:30, align:"center" });
    }
    app.setTag(live ? `I see: ${live}` : lm ? "Make a fist, palm or V" : "Show your hand", !lm);
    $p("#live").textContent = live ? cap(live) : "–";
  }

  function decide(){
    const you = Object.entries(votes).sort((a, b) => b[1] - a[1])[0]?.[0];
    phase = "result";
    if (!you){ last = { text:"Didn't catch your hand. Try again.", outcome:"none" }; render(); return; }
    const pick = new Uint32Array(1); crypto.getRandomValues(pick);
    const cpu = ["rock", "paper", "scissors"][pick[0] % 3];
    const outcome = you === cpu ? "draw" : BEATS[you] === cpu ? "win" : "lose";
    score[{ win:"you", lose:"cpu", draw:"draw" }[outcome]]++;
    app.store.set(SCORE_KEY, score);
    last = { you, cpu, outcome, text:outcome === "win" ? "You win!" : outcome === "lose" ? "Computer wins" : "Draw" };
    app.beep(outcome === "win" ? 1320 : outcome === "lose" ? 300 : 660, 220);
    render();
  }

  function render(){
    $p("#you").textContent = score.you; $p("#cpu").textContent = score.cpu; $p("#draw").textContent = score.draw;
    $c("#play").textContent = phase === "result" ? "Play again" : "Play";
    $c("#play").disabled = phase === "count" || phase === "read";
  }

  function mount(){
    $c = app.fill(app.controls, `
      <div class="row">
        <button class="btn big accent" id="play" type="button">Play</button>
        <button class="btn" id="reset" type="button">Reset score</button>
      </div>
      <p class="note">On "Shoot!", show a fist (rock), an open palm (paper) or a V with two fingers (scissors), facing the camera.</p>`);
    $p = app.fill(app.panel, `
      <h2>Score</h2>
      <div class="stats">
        <div class="stat"><b id="you">0</b><span>you</span></div>
        <div class="stat"><b id="cpu">0</b><span>computer</span></div>
        <div class="stat"><b id="draw">0</b><span>draws</span></div>
      </div>
      <h3>It sees right now</h3>
      <div class="result" id="live">–</div>
      <p class="note">The computer's pick is random and never looks at your hand.</p>`);
    $c("#play").onclick = () => { phase = "count"; t0 = performance.now(); beat = -1; last = null; render(); };
    $c("#reset").onclick = () => { score = { you:0, cpu:0, draw:0 }; app.store.set(SCORE_KEY, score); render(); };
    render();
  }

  return { camera:"user", models:{ hands:{ numHands:1 } }, mount, frame, unmount(){} };
}
