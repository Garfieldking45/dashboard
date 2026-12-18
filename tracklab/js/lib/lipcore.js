// Lipread's engine: lip features per frame, matching against trained samples (DTW), and guessing
// untrained words from mouth shapes. Moved here unchanged from the single-page version.
export const MIN_FRAMES = 6;
export const MAX_LEN = 40;          // sequences are resampled to at most this many frames
export const UNSURE_BELOW = 0.45;   // top match probability below this shows "Not sure"
export const TARGET = 3;            // samples per word before auto-advancing

// Landmark indices (MediaPipe face mesh)
export const OUTER = [61,185,40,39,37,0,267,269,270,409,291,375,321,405,314,17,84,181,91,146];
export const INNER = [78,191,80,81,82,13,312,311,310,415,308,324,318,402,317,14,87,178,88,95];
export const GEO_PAIRS = [[61,291],[0,17],[13,14],[78,308],[0,13],[14,17],[1,152],[37,84],[267,314],[82,87],[312,317],[40,91],[270,321]];
export const BLENDS = ["jawOpen","mouthClose","mouthFunnel","mouthPucker","mouthLeft","mouthRight","mouthSmileLeft","mouthSmileRight",
  "mouthStretchLeft","mouthStretchRight","mouthRollLower","mouthRollUpper","mouthShrugLower","mouthShrugUpper",
  "mouthPressLeft","mouthPressRight","mouthLowerDownLeft","mouthLowerDownRight","mouthUpperUpLeft","mouthUpperUpRight",
  "mouthDimpleLeft","mouthDimpleRight"];
export const DIM = GEO_PAIRS.length + BLENDS.length;


export function frameFeatures(res, w, h){
  const L = res.faceLandmarks[0];
  const dist = (a,b) => Math.hypot((L[a].x-L[b].x)*w, (L[a].y-L[b].y)*h);
  const eye = dist(33,263) || 1;
  const f = GEO_PAIRS.map(([a,b]) => dist(a,b)/eye);
  const cats = res.faceBlendshapes?.[0]?.categories || [];
  const map = Object.fromEntries(cats.map(c => [c.categoryName, c.score]));
  for (const n of BLENDS) f.push(map[n] ?? 0);
  return f;
}

function getNorm(db){
  if (db._norm) return db._norm;
  const mean = new Array(DIM).fill(0), sd = new Array(DIM).fill(0);
  let n = 0;
  for (const p of db.phrases) for (const s of p.samples) for (const fr of s){ n++; fr.forEach((v,i)=>mean[i]+=v); }
  if (!n) return null;
  mean.forEach((_,i)=>mean[i]/=n);
  for (const p of db.phrases) for (const s of p.samples) for (const fr of s) fr.forEach((v,i)=>sd[i]+=(v-mean[i])**2);
  sd.forEach((_,i)=>sd[i]=Math.sqrt(sd[i]/n) || 1);
  return db._norm = { mean, sd };
}

function resample(seq){
  if (seq.length <= MAX_LEN) return seq;
  const out = [];
  for (let i = 0; i < MAX_LEN; i++) out.push(seq[Math.round(i*(seq.length-1)/(MAX_LEN-1))]);
  return out;
}
const zseq = (seq, nm) => resample(seq).map(fr => fr.map((v,i)=>(v-nm.mean[i])/nm.sd[i]));

function dtw(a, b){
  const n = a.length, m = b.length, band = Math.max(Math.abs(n-m), Math.ceil(Math.max(n,m)*0.3));
  let prev = new Float64Array(m+1).fill(Infinity), cur = new Float64Array(m+1);
  prev[0] = 0;
  for (let i = 1; i <= n; i++){
    cur.fill(Infinity);
    const lo = Math.max(1, i-band), hi = Math.min(m, i+band);
    for (let j = lo; j <= hi; j++){
      let d = 0; const x = a[i-1], y = b[j-1];
      for (let k = 0; k < x.length; k++){ const t = x[k]-y[k]; d += t*t; }
      cur[j] = Math.sqrt(d) + Math.min(prev[j], cur[j-1], prev[j-1]);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[m] / (n+m);
}

export function classify(seq, db){
  const trained = db.phrases.filter(p => p.samples.length);
  if (trained.length < 2) return null;
  const nm = getNorm(db), q = zseq(seq, nm);
  const scores = trained.map(p => {
    const ds = p.samples.map(s => dtw(q, zseq(s, nm))).sort((x,y)=>x-y);
    const k = Math.min(2, ds.length);
    return { text:p.text, d: ds.slice(0,k).reduce((a,b)=>a+b,0)/k };
  }).sort((a,b)=>a.d-b.d);
  const best = scores[0].d || 1e-6;
  const ex = scores.map(s => Math.exp(-6*(s.d/best - 1)));
  const sum = ex.reduce((a,b)=>a+b,0);
  scores.forEach((s,i)=>s.p = ex[i]/sum);
  return scores;
}


/* ---------- guessing untrained words ----------
   Each frame is sorted into one of six visible mouth shapes (visemes). The run of shapes is
   compared against common words spelled out as the shapes they would make. Many sounds look
   identical on the lips (p/b/m, t/d/n/k), so this is a rough guess, never a sure answer. */
const B = n => GEO_PAIRS.length + BLENDS.indexOf(n);
export const VNAME = { M:"closed", F:"lip tuck", O:"round", A:"open", E:"wide", N:"relaxed" };

function viseme(f){
  const open = f[2], jaw = f[B("jawOpen")];
  const round = Math.max(f[B("mouthPucker")], f[B("mouthFunnel")]);
  const spread = (f[B("mouthSmileLeft")] + f[B("mouthSmileRight")] + f[B("mouthStretchLeft")] + f[B("mouthStretchRight")]) / 2;
  const press = Math.max(f[B("mouthClose")], (f[B("mouthPressLeft")] + f[B("mouthPressRight")]) / 2);
  if (open < 0.025 || press > 0.35) return f[B("mouthRollLower")] > 0.35 ? "F" : "M";
  if (round > 0.4) return "O";
  if (jaw > 0.3 || open > 0.22) return "A";
  if (spread > 0.35) return "E";
  return "N";
}

// Rest position (closed or relaxed lips) at the start and end carries no information.
const trimRest = a => { let i = 0, j = a.length; while (i < j && "MN".includes(a[i])) i++; while (j > i && "MN".includes(a[j-1])) j--; return a.slice(i, j); };
const collapse = a => a.filter((v,i) => v !== a[i-1]);

function observedShapes(seq){
  const runs = [];
  for (const f of seq){ const v = viseme(f), r = runs[runs.length-1]; if (r && r.v === v) r.n++; else runs.push({ v, n:1 }); }
  return trimRest(collapse(runs.filter(r => r.n >= 2).map(r => r.v)));
}

const DIGRAPHS = [["you","EO"],["igh","AE"],["oo","O"],["ou","AO"],["ow","AO"],["oy","OE"],["oi","OE"],["ee","E"],["ea","E"],["ai","AE"],["ay","AE"],
  ["sh","O"],["ch","O"],["th","N"],["ph","F"],["wh","O"],["qu","NO"],["ck","N"],["ng","N"]];
const LETTERS = { p:"M", b:"M", m:"M", f:"F", v:"F", w:"O", o:"O", a:"A", e:"E", i:"E", y:"E", j:"O", "ā":"AE", "ī":"AE", "ō":"O", "ū":"O" };

function wordShapes(text){
  let s = " " + text.toLowerCase().replace(/[^a-z' ]/g, "").replace(/'/g, "") + " ";
  s = s.replace(/([aiou])([b-df-hj-np-tv-z])e(?= )/g, (_, v, c) => ({ a:"ā", i:"ī", o:"ō", u:"ū" }[v]) + c) // magic e: "like", "home"
       .replace(/([a-z]{2,})e(?= )/g, "$1")                                                               // silent final e: "love", "come"
       .replace(/ i /g, " ī ").replace(/ ([^aeiou ]{1,2})y /g, " $1ī ");                                      // "I", "my", "why"
  const out = [];
  for (let k = 0; k < s.length;){
    if (s[k] === " "){ k++; continue; }
    const d = DIGRAPHS.find(([g]) => s.startsWith(g, k));
    if (d){ out.push(...d[1]); k += d[0].length; continue; }
    out.push(...(LETTERS[s[k]] || "N")); k++;
  }
  return trimRest(collapse(out));
}

const SIM = { NE:.5, NA:.6, NO:.7, FM:.6, FN:.6, AE:.7, AO:.7, EO:.9, MN:.6 };
const subCost = (a,b) => a === b ? 0 : (SIM[a+b] ?? SIM[b+a] ?? 1);
const gapCost = v => v === "N" ? 0.4 : 1;
function shapeDistance(a, b){
  const n = a.length, m = b.length, D = Array.from({ length:n+1 }, () => new Array(m+1).fill(0));
  for (let i = 1; i <= n; i++) D[i][0] = D[i-1][0] + gapCost(a[i-1]);
  for (let j = 1; j <= m; j++) D[0][j] = D[0][j-1] + gapCost(b[j-1]);
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++)
    D[i][j] = Math.min(D[i-1][j] + gapCost(a[i-1]), D[i][j-1] + gapCost(b[j-1]), D[i-1][j-1] + subCost(a[i-1], b[j-1]));
  return D[n][m] / Math.max(n, m, 1);
}

// Common spoken words, most frequent first (earlier words win ties).
const COMMON = ("yes no okay hi hello hey bye goodbye thanks thank you please sorry what why who where when how " +
  "I you me my we us he she they it this that is are was am be do did don't can can't will won't not " +
  "good bad great nice cool fine love like want need help stop wait go come look see know think " +
  "here there now later today tomorrow tonight morning night maybe sure really very more again " +
  "home school work food water drink eat sleep tired hungry bathroom phone money car mom dad friend " +
  "fun funny happy sad mad scared hurt sick cold hot big small fast slow open close call text play " +
  "game music movie watch talk tell say ask give take make get let's alright awesome wow oh ok cute " +
  "boy girl man baby dog cat house room bed door outside inside up down left right yeah nope wrong true").split(" ");
const PHRASES = ["I love you","how are you","see you later","good morning","good night","what's up","shut up","come here",
  "let's go","I'm hungry","I'm tired","I don't know","never mind","be right back","oh my god","thank you"];
// Phrases go first so a full phrase beats a single word with the same lip shapes.
const DICT = (() => {
  const words = [...new Set([...PHRASES, ...COMMON.filter(w => w)])];
  return words.map((text, rank) => ({ text, rank, shapes: wordShapes(text) })).filter(w => w.shapes.length);
})();

export function guessWords(seq, db){
  const shapes = observedShapes(seq);
  if (!shapes.length) return { shapes, words:[] };
  // Words in the user's own list (even untrained ones) are checked first.
  const mine = db.phrases.map(p => ({ text:p.text, rank:-1, shapes:wordShapes(p.text) })).filter(w => w.shapes.length);
  const seen = new Set();
  const words = [...mine, ...DICT]
    .filter(w => !seen.has(w.text.toLowerCase()) && seen.add(w.text.toLowerCase()))
    .map(w => ({ text:w.text, d: shapeDistance(shapes, w.shapes) + (w.rank < 0 ? -0.05 : w.rank * 0.0004) }))
    .sort((a,b) => a.d - b.d).slice(0, 5)
    .map(w => ({ text:w.text, match: Math.max(0, Math.min(1, 1 - w.d)) }));
  return { shapes, words };
}

