// Tracklab shell: the mode menu, hash routing, the shared camera, lazy model downloads, and helpers.
// Each mode lives in js/modes/<id>.js and exports a function (app) => { camera, models, mount, frame, unmount }.
import { FilesetResolver, FaceLandmarker, ObjectDetector, PoseLandmarker, GestureRecognizer }
  from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";

window.tlBooted = true;
const $ = id => document.getElementById(id);

export const MODES = [
  { id:"lipread",     group:"Face",              title:"Lip Reader",            blurb:"Mouth sentences silently and a lip-reading model reads them." },
  { id:"gaze",        group:"Face",              title:"Eye tracking",          blurb:"Draws a line where each person is looking, several people at once." },
  { id:"focus",       group:"Face",              title:"Focus tracker",         blurb:"Scores a study session: sleepy eyes, looking away, phone pickups." },
  { id:"facegames",   group:"Face",              title:"Face games",            blurb:"Staring contest and a don't-laugh challenge, solo or with a friend." },
  { id:"speed",       group:"People and things", title:"Speed",                 blurb:"How fast cars and people are going, several at once." },
  { id:"phone",       group:"People and things", title:"Phone check",           blurb:"Spots who's on their phone and for how long." },
  { id:"counter",     group:"People and things", title:"People and car counter",blurb:"Counts everything that crosses a line you draw." },
  { id:"finder",      group:"People and things", title:"Object finder",         blurb:"Names what it sees, or alerts you when something shows up." },
  { id:"photo",       group:"People and things", title:"Photo spot",            blurb:"Finds the best framing, tells you where to move, and scans a place for its best views." },
  { id:"distance",    group:"People and things", title:"Distance finder",       blurb:"How far away people and cars are." },
  { id:"reps",        group:"Body and hands",    title:"Rep counter",           blurb:"Counts squats and push-ups and checks your form." },
  { id:"posture",     group:"Body and hands",    title:"Posture alert",         blurb:"Nudges you when you slouch at your desk." },
  { id:"asl",         group:"Body and hands",    title:"ASL fingerspelling",    blurb:"Teach it your hand letters, then spell words to type them." },
  { id:"rps",         group:"Body and hands",    title:"Rock paper scissors",   blurb:"Play against the computer with your hand." },
  { id:"draw",        group:"Body and hands",    title:"Air draw",              blurb:"Pinch to draw in the air, with hand-sign controls." },
  { id:"write",       group:"Body and hands",    title:"Handwriting",           blurb:"Write with a real pen. It tracks the pen and reads your words." },
  { id:"throw",       group:"Sports",            title:"Throw speed",           blurb:"How fast you threw or kicked a ball." },
  { id:"shots",       group:"Sports",            title:"Shot and juggling counter", blurb:"Counts juggling touches, or shots through a hoop." },
  { id:"speedometer", group:"Phone sensors",     title:"Speedometer",           blurb:"How fast you're going, from GPS, with a windshield display." },
  { id:"jump",        group:"Phone sensors",     title:"Jump height",           blurb:"Hold your phone and jump. It times your hang time." },
  { id:"gforce",      group:"Phone sensors",     title:"G-force meter",         blurb:"G-forces on car rides and roller coasters, with records." },
  { id:"steps",       group:"Phone sensors",     title:"Step counter",          blurb:"Steps, pace and distance while you walk or run." },
  { id:"sound",       group:"Phone sensors",     title:"Sound meter",           blurb:"How loud it is, plus a clap counter." },
];

/* ---------- small helpers ---------- */
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
const store = {
  get(k, fallback){ try{ const v = localStorage.getItem(k); return v == null ? fallback : JSON.parse(v); }catch{ return fallback; } },
  set(k, v){ try{ localStorage.setItem(k, JSON.stringify(v)); return true; }catch{ return false; } },
};
let toastTimer;
function toast(t, ms = 2400){ const el = $("toast"); el.textContent = t; el.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), ms); }
function status(t, err = false){ const el = $("status"); el.textContent = t; el.classList.toggle("err", err); }
let tagState = "";
function setTag(t, warn = false){
  const key = t + warn; if (key === tagState) return; tagState = key;
  const el = $("tag"); el.textContent = t; el.hidden = !t; el.classList.toggle("warn", warn);
}

// Sound: browsers only allow audio after a tap, so the context is created on the first one.
let audio = null;
addEventListener("pointerdown", () => { try{ audio ??= new (window.AudioContext || window.webkitAudioContext)(); audio.resume?.(); }catch{} }, { capture:true });
function beep(freq = 880, ms = 140, vol = 0.25){
  if (!audio) return;
  try{
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
    o.frequency.value = freq; o.connect(g); g.connect(audio.destination);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + ms / 1000);
    o.start(t); o.stop(t + ms / 1000 + 0.02);
  }catch{}
}
function speak(text){
  try{ const u = new SpeechSynthesisUtterance(text); u.rate = 1.05; speechSynthesis.cancel(); speechSynthesis.speak(u); }catch{}
}
// Keep the screen on while a sensor mode runs (pages stop getting sensor data when the screen locks).
let wakeLock = null, wantWake = false;
async function keepAwake(on){
  wantWake = on;
  try{
    if (on && !wakeLock && navigator.wakeLock){ wakeLock = await navigator.wakeLock.request("screen"); wakeLock.addEventListener?.("release", () => { wakeLock = null; }); }
    if (!on && wakeLock){ await wakeLock.release(); wakeLock = null; }
  }catch{ wakeLock = null; }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && wantWake) keepAwake(true); });

/* ---------- camera ---------- */
const video = $("video"), canvas = $("overlay"), ctx = canvas.getContext("2d");
const cam = { stream:null, facing:"", mirror:true, autoMirror:true, want:"" };

async function openCamera(pick){
  const stream = await navigator.mediaDevices.getUserMedia({ video:{ ...pick, width:{ ideal:960 }, height:{ ideal:720 } }, audio:false });
  stopCamera();
  cam.stream = stream; video.srcObject = stream;
  await video.play();
  canvas.width = video.videoWidth; canvas.height = video.videoHeight;
  cam.facing = stream.getVideoTracks()[0].getSettings().facingMode || "";
  // Mirror selfie views. Laptop webcams don't report a direction, and they face you, so mirror those too.
  cam.autoMirror = cam.facing !== "environment" && !(cam.facing === "" && pick.facingMode?.exact === "environment");
  applyMirror(); fitView();
  const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "videoinput");
  $("flipBtn").hidden = cams.length < 2;
  lastVideoTime = -1;
}
// A mode can turn mirroring off (a camera looking down at paper should show writing the right way round).
function applyMirror(){
  cam.mirror = !!cam.autoMirror && !current_mode?.noMirror;
  $("cam").classList.toggle("mirror", cam.mirror);
}
// Most modes crop the picture to a 4:3 window. Modes that need every edge visible set fullView.
function fitView(){
  const full = !!current_mode?.fullView && canvas.height > 0;
  $("cam").classList.toggle("full", full);
  $("cam").style.setProperty("--ar", full ? canvas.width / canvas.height : "");
}
function stopCamera(){
  cam.stream?.getTracks().forEach(t => t.stop());
  cam.stream = null; video.srcObject = null;
}
async function flipCamera(){
  const btn = $("flipBtn"); btn.disabled = true;
  const current = cam.stream?.getVideoTracks()[0]?.getSettings().deviceId;
  try{
    const want = cam.facing === "user" ? "environment" : "user";
    let ok = false;
    try{ await openCamera({ facingMode:{ exact:want } }); ok = cam.stream.getVideoTracks()[0].getSettings().deviceId !== current; }catch{}
    if (!ok){
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "videoinput");
      const next = cams[(cams.findIndex(c => c.deviceId === current) + 1) % cams.length];
      await openCamera({ deviceId:{ exact:next.deviceId } });
    }
    current_mode?.cameraChanged?.();
  }catch{ toast("Couldn't switch cameras."); }
  finally{ btn.disabled = false; }
}
$("flipBtn").onclick = flipCamera;

/* ---------- models ---------- */
const WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const MODEL = {
  face:   { label:"face",   url:"https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task", cls:FaceLandmarker,
            base:{ runningMode:"VIDEO", numFaces:1, outputFaceBlendshapes:true } },
  object: { label:"object", url:"https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite", cls:ObjectDetector,
            base:{ runningMode:"VIDEO", scoreThreshold:0.4, maxResults:10 } },
  pose:   { label:"body",   url:"https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task", cls:PoseLandmarker,
            base:{ runningMode:"VIDEO", numPoses:1 } },
  hands:  { label:"hand",   url:"https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task", cls:GestureRecognizer,
            base:{ runningMode:"VIDEO", numHands:1 } },
};
let filesetP = null;
const loaded = {}, lastTs = {};

// Download with a byte counter, so a slow connection shows real progress instead of a frozen screen.
async function fetchBytes(url, onProgress){
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const total = +res.headers.get("content-length") || 0;
  if (!res.body?.getReader){ const b = new Uint8Array(await res.arrayBuffer()); onProgress(b.length, total); return b; }
  const reader = res.body.getReader(), parts = [];
  let got = 0;
  for (;;){
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length; onProgress(got, total);
  }
  const out = new Uint8Array(got); let o = 0;
  for (const p of parts){ out.set(p, o); o += p.length; }
  return out;
}
function loadModel(name, onProgress){
  return loaded[name] ??= (async () => {
    const m = MODEL[name];
    filesetP ??= FilesetResolver.forVisionTasks(WASM);
    const [files, bytes] = await Promise.all([filesetP, fetchBytes(m.url, onProgress)]);
    const make = delegate => m.cls.createFromOptions(files, { baseOptions:{ modelAssetBuffer:bytes, delegate }, ...m.base });
    try{ return await make("GPU"); }catch{ return await make("CPU"); }
  })().catch(e => { delete loaded[name]; throw e; });
}
// Run a model on the current frame. Video timestamps must always increase, per model.
function run(name, opts){
  const task = models[name];
  if (!task) return null;
  const ts = lastTs[name] = Math.max(performance.now(), (lastTs[name] || 0) + 1);
  return name === "hands" ? task.recognizeForVideo(video, ts) : task.detectForVideo(video, ts);
}
const models = {};

/* ---------- drawing helpers (selfie views are mirrored, labels must not be) ---------- */
const vx = x => cam.mirror ? canvas.width - x : x;
function drawBox(b, color, label){
  const W = canvas.width, fs = Math.max(14, Math.round(W / 34)), pad = 6, h = fs + pad;
  const x0 = cam.mirror ? W - (b.x + b.w) : b.x;
  ctx.lineWidth = Math.max(2, W / 320); ctx.strokeStyle = color;
  ctx.strokeRect(x0, b.y, b.w, b.h);
  if (!label) return;
  ctx.font = `600 ${fs}px Inter, system-ui, sans-serif`; ctx.textBaseline = "bottom";
  const w = ctx.measureText(label).width + pad * 2;
  const x = Math.max(0, Math.min(x0, W - w)), y = Math.max(0, b.y - h);
  ctx.fillStyle = color; ctx.fillRect(x, y, w, h);
  ctx.fillStyle = "#fff"; ctx.fillText(label, x + pad, y + h - pad / 2);
}
function drawText(text, x, y, { size = 28, color = "#fff", bg = "rgba(0,0,0,.6)", align = "left" } = {}){
  const fs = Math.round(size * canvas.width / 960), pad = Math.round(fs * 0.35);
  ctx.font = `700 ${fs}px Inter, system-ui, sans-serif`; ctx.textBaseline = "top";
  const w = ctx.measureText(text).width + pad * 2, x0 = align === "center" ? x - w / 2 : align === "right" ? x - w : x;
  ctx.fillStyle = bg; ctx.fillRect(x0, y, w, fs + pad * 2);
  ctx.fillStyle = color; ctx.fillText(text, x0 + pad, y + pad);
}
// Where a tap on the picture lands, in video pixels (undoing the cover crop and any mirroring).
function tapToImage(e){
  const r = canvas.getBoundingClientRect(), W = canvas.width, H = canvas.height;
  const s = Math.max(r.width / W, r.height / H), ox = (r.width - W * s) / 2, oy = (r.height - H * s) / 2;
  let x = (e.clientX - r.left - ox) / s;
  const y = (e.clientY - r.top - oy) / s;
  if (cam.mirror) x = W - x;
  return { x:Math.max(0, Math.min(W, x)), y:Math.max(0, Math.min(H, y)) };
}

/* ---------- the app object handed to every mode ---------- */
const app = {
  video, canvas, ctx, cam, models, run, store, toast, status, setTag, beep, speak, keepAwake, esc,
  vx, drawBox, drawText, tapToImage,
  controls: $("controls"), panel: $("panel"),
  // Focal length in px from typical fields of view (about 67° back cameras, 74° front, 70° webcams).
  focal: W => W * (cam.facing === "user" ? 0.66 : cam.facing === "environment" ? 0.755 : 0.72),
  // Fill a slot with markup and get a query helper scoped to it.
  fill(el, html){ el.innerHTML = html; return sel => el.querySelector(sel); },
  // Load an extra model mid-mode (for example only when the selfie camera is in use).
  async ensureModel(name, opts = {}){
    models[name] = await loadModel(name, () => {});
    await models[name].setOptions({ ...MODEL[name].base, ...opts });
    return models[name];
  },
};

/* ---------- routing and mode lifecycle ---------- */
let current_mode = null, current_id = "", loadToken = 0, lastVideoTime = -1;

function renderHome(){
  const groups = [...new Set(MODES.map(m => m.group))];
  $("modeList").innerHTML = groups.map(g => `<section class="group"><h2>${esc(g)}</h2><ul>${
    MODES.filter(m => m.group === g).map(m => `<li><a href="#${m.id}"><strong>${esc(m.title)}</strong><span>${esc(m.blurb)}</span></a></li>`).join("")
  }</ul></section>`).join("");
}

async function route(){
  const id = location.hash.slice(1);
  const meta = MODES.find(m => m.id === id);
  const token = ++loadToken;
  if (current_mode){ try{ current_mode.unmount?.(); }catch(e){ console.error(e); } current_mode = null; }
  keepAwake(false);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  app.controls.innerHTML = ""; app.panel.innerHTML = ""; setTag("");
  if (!meta){
    current_id = ""; stopCamera();
    $("home").hidden = false; $("modeView").hidden = true; $("back").hidden = true; $("modeTitle").textContent = "";
    document.title = "Tracklab"; status("");
    return;
  }
  current_id = id;
  $("home").hidden = true; $("modeView").hidden = false; $("back").hidden = false;
  $("modeTitle").textContent = meta.title; document.title = `${meta.title} · Tracklab`;
  status("");
  let mode;
  try{ mode = (await import(`./modes/${id}.js`)).default(app); }
  catch(e){ console.error(e); status("Couldn't load this mode. Check your connection and reload.", true); return; }
  if (token !== loadToken) return;
  current_mode = mode;
  const usesCam = !!mode.camera;
  $("modeView").classList.toggle("solo", !usesCam);
  // Sensor modes have no camera, but their controls live in the same column, so only the camera hides.
  $("cam").hidden = !usesCam; $("camCtl").hidden = !usesCam;
  if (!usesCam) stopCamera();
  mode.mount();
  if (!usesCam){ window.scrollTo(0, 0); return; }

  // Camera modes: camera first, then the models this mode needs.
  const msg = $("camMsg"); msg.hidden = false;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia){
    msg.textContent = "The camera needs a secure (https) page."; status("Camera unavailable", true); return;
  }
  try{
    if (!cam.stream || (mode.camera !== cam.want)){
      msg.textContent = "Waiting for camera permission…";
      cam.want = mode.camera;
      await openCamera({ facingMode:{ ideal:mode.camera } });
    }
  }catch(e){
    if (token !== loadToken) return;
    msg.textContent = "Camera access was blocked. Allow it in your browser's site settings, then reload.";
    status("Camera blocked", true); return;
  }
  if (token !== loadToken) return;
  applyMirror(); fitView();
  const need = Object.keys(mode.models || {});
  const progress = {};
  const show = () => {
    const parts = need.filter(n => !models[n]).map(n => {
      const p = progress[n];
      return p?.total ? `${MODEL[n].label} model ${(p.got / 1e6).toFixed(1)} of ${(p.total / 1e6).toFixed(1)} MB` : `${MODEL[n].label} model`;
    });
    msg.textContent = parts.length ? `Downloading ${parts.join(", ")}…` : "Starting…";
  };
  show();
  try{
    await Promise.all(need.map(async n => {
      models[n] = await loadModel(n, (got, total) => { progress[n] = { got, total }; if (token === loadToken) show(); });
      await models[n].setOptions({ ...MODEL[n].base, ...mode.models[n] });
    }));
  }catch(e){
    console.error(e);
    if (token !== loadToken) return;
    msg.textContent = "A model didn't download. Check your connection, then reload.";
    status("Model download failed", true); return;
  }
  if (token !== loadToken) return;
  msg.hidden = true;
  mode.start?.();
}

let frameErr = false;
function runFrame(force){
  const mode = current_mode;
  if (!mode?.frame || !mode.camera || !$("camMsg").hidden || video.readyState < 2) return;
  if (!force && video.currentTime === lastVideoTime) return;
  lastVideoTime = video.currentTime;
  if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight){ canvas.width = video.videoWidth; canvas.height = video.videoHeight; fitView(); }
  try{ mode.frame(performance.now()); frameErr = false; }
  catch(e){ if (!frameErr){ console.error(e); status("Something went wrong reading the camera. Try reloading.", true); } frameErr = true; }
}
function loop(){ requestAnimationFrame(loop); runFrame(false); }
// Browsers pause animation frames in hidden tabs. Modes that should keep watching (posture) get a
// slower tick instead. It stops if the phone locks or the browser suspends the tab.
setInterval(() => { if (document.hidden && current_mode?.background) runFrame(true); }, 1000);

renderHome();
addEventListener("hashchange", route);
route();
loop();
