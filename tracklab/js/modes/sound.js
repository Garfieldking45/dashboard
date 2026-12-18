// Sound meter: approximate loudness in decibels from the microphone, plus a clap counter.
import { createClapDetector } from "../lib/counters.js";
const PH = '<span class="ph">–</span>';   // small gray placeholder for big readouts

const ADJ_KEY = "tracklab.sound.adjust";
const BASE = 110;       // dB added to the digital level; phone microphones vary, so there's an Adjust slider
const LEVELS = [[85, "Very loud: long exposure can harm hearing"], [70, "Loud"], [55, "Normal conversation"], [40, "Quiet room"], [0, "Very quiet"]];

export default function sound(app){
  const { toast } = app;
  let adjust = app.store.get(ADJ_KEY, 0), stream = null, actx = null, an = null, buf = null, raf = 0;
  let db = 0, minDb = Infinity, maxDb = -Infinity, energy = 0, frames = 0, claps = 0, hist = [], lastDraw = 0;
  const clap = createClapDetector();
  let $c, $p;

  async function start(){
    try{
      stream = await navigator.mediaDevices.getUserMedia({ audio:{ echoCancellation:false, noiseSuppression:false, autoGainControl:false } });
    }catch{ msg("Microphone access was blocked. Allow it for this site in your browser settings.", true); return; }
    actx = new (window.AudioContext || window.webkitAudioContext)();
    await actx.resume?.();
    an = actx.createAnalyser(); an.fftSize = 2048; buf = new Float32Array(an.fftSize);
    actx.createMediaStreamSource(stream).connect(an);
    msg("Listening. Nothing is recorded or saved.");
    const tick = () => {
      raf = requestAnimationFrame(tick);
      an.getFloatTimeDomainData(buf);
      // Level over the whole buffer (~43 ms) for the meter; the newest ~11 ms for claps.
      let s = 0, sNew = 0, peak = 0;
      for (let i = 0; i < buf.length; i++){ const v = buf[i]; s += v * v; if (i >= buf.length - 512){ sNew += v * v; if (Math.abs(v) > peak) peak = Math.abs(v); } }
      const rms = Math.sqrt(s / buf.length), rmsNew = Math.sqrt(sNew / 512), now = performance.now();
      const d = 20 * Math.log10(Math.max(rms, 1e-7)) + BASE + adjust;
      db = db ? db * 0.8 + d * 0.2 : d;
      minDb = Math.min(minDb, db); maxDb = Math.max(maxDb, db);
      energy += 10 ** (db / 10); frames++;
      if (clap.feed(rmsNew, peak, now)){ claps++; renderClaps(); }
      hist.push({ t:now, db }); while (hist.length && now - hist[0].t > 60000) hist.shift();
      if (now - lastDraw > 120){ lastDraw = now; render(); }
    };
    tick(); render();
  }
  function stop(){
    cancelAnimationFrame(raf);
    stream?.getTracks().forEach(t => t.stop()); stream = null;
    actx?.close?.().catch(() => {}); actx = null;
    render();
  }
  function msg(t, bad = false){ const el = $p("#msg"); el.textContent = t; el.className = `callout ${bad ? "bad" : ""}`; }

  function render(){
    const on = !!stream;
    $p("#db").innerHTML = on ? `${Math.max(0, Math.round(db))}<small>dB</small>` : PH;
    $p("#lvl").style.width = on ? `${Math.max(0, Math.min(100, (db - 30) / 80 * 100))}%` : "0";
    const label = on ? (LEVELS.find(([v]) => db >= v) || LEVELS[LEVELS.length - 1])[1] : "";
    $p("#desc").textContent = label; $p("#desc").style.color = on && db >= 85 ? "var(--accent)" : "";
    const avg = frames ? 10 * Math.log10(energy / frames) : NaN;
    $p("#grid").innerHTML = [["Quietest", minDb], ["Average", avg], ["Loudest", maxDb]]
      .map(([k, v]) => `<div class="stat"><b>${Number.isFinite(v) ? Math.max(0, Math.round(v)) + " dB" : "–"}</b><span>${k}</span></div>`).join("");
    $c("#go").textContent = on ? "Stop" : "Start";
    drawChart();
  }
  function renderClaps(){ $p("#claps").textContent = claps; }
  function drawChart(){
    const cv = $p("#chart"), w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr)){ cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const c = cv.getContext("2d"); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
    const y = d => h - (Math.min(110, Math.max(30, d)) - 30) / 80 * (h - 10) - 5;
    c.strokeStyle = "rgba(128,128,128,.35)"; c.fillStyle = "rgba(128,128,128,.9)"; c.font = "11px Inter, sans-serif"; c.lineWidth = 1;
    for (const d of [40, 60, 80, 100]){ c.beginPath(); c.moveTo(0, y(d)); c.lineTo(w, y(d)); c.stroke(); c.fillText(`${d}`, 4, y(d) - 3); }
    if (hist.length < 2) return;
    const t1 = hist[hist.length - 1].t;
    c.strokeStyle = "#d6452b"; c.lineWidth = 2; c.beginPath();
    hist.forEach((p, i) => { const x = w - (t1 - p.t) / 60000 * w; i ? c.lineTo(x, y(p.db)) : c.moveTo(x, y(p.db)); }); c.stroke();
  }

  function mount(){
    $c = app.fill(app.controls, `
      <div class="row">
        <button class="btn big accent" id="go" type="button">Start</button>
        <button class="btn" id="reset" type="button">Reset</button>
      </div>
      <label class="field" style="width:100%">Adjust <input type="range" id="adj" min="-20" max="20" step="1"> <span id="adjVal" style="min-width:4ch"></span></label>`);
    $p = app.fill(app.panel, `
      <h2>Loudness</h2>
      <p class="callout" id="msg">Tap Start to use the microphone.</p>
      <div class="hero" id="db"><span class="ph">–</span></div>
      <div class="bar accent" style="margin:4px 0 8px"><span id="lvl"></span></div>
      <p style="font-weight:600;margin:0 0 12px;min-height:1.5em" id="desc"></p>
      <div class="stats" id="grid"></div>
      <h3>Last minute</h3>
      <canvas class="chart" id="chart"></canvas>
      <div class="divider"></div>
      <div class="row"><div class="stat" style="flex:1"><b id="claps">0</b><span>claps</span></div><button class="btn" id="clapReset" type="button">Reset claps</button></div>
      <p class="note">Approximate. Phone microphones differ, so if you have a real sound meter, match it with Adjust. Claps count as sharp bursts that die away fast; talking and music don't count.</p>`);
    const showAdj = () => { $c("#adjVal").textContent = `${adjust > 0 ? "+" : ""}${adjust} dB`; };
    $c("#adj").value = adjust; showAdj();
    $c("#adj").oninput = e => { adjust = +e.target.value; app.store.set(ADJ_KEY, adjust); showAdj(); };
    $c("#go").onclick = () => stream ? stop() : start();
    $c("#reset").onclick = () => { minDb = Infinity; maxDb = -Infinity; energy = 0; frames = 0; hist = []; render(); };
    $p("#clapReset").onclick = () => { claps = 0; renderClaps(); };
    if (!navigator.mediaDevices?.getUserMedia){ msg("This browser can't use the microphone here.", true); toast("Microphone unavailable."); }
    render();
  }

  return { camera:null, mount, unmount(){ stop(); } };
}
