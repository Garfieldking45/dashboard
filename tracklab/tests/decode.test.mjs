// Beam search and CTC prefix scoring, checked against brute force on tiny problems.
import { test } from "node:test";
import assert from "node:assert/strict";
import { beamSearch, detokenize, _internals } from "../js/lib/vsr/decode.js";
const { ctcScores, initCtcState } = _internals;

// Seeded random numbers so failures reproduce
function rng(seed){ let s = seed; return () => (s = (s * 16807) % 2147483647) / 2147483647; }
// Float64 so each row sums to 1 to double precision (float32 rows don't quite, which brute force notices)
function logSoftmaxRows(T, V, r, sharp = 2){
  const out = new Float64Array(T * V);
  for (let t = 0; t < T; t++){
    const z = Array.from({ length:V }, () => (r() - 0.5) * 2 * sharp), m = Math.max(...z);
    const lse = m + Math.log(z.reduce((a, v) => a + Math.exp(v - m), 0));
    z.forEach((v, k) => (out[t * V + k] = v - lse));
  }
  return out;
}
// All CTC paths over V symbols for T frames, with their log-probabilities and collapsed label sequences
function allPaths(ctc, T, V){
  const out = [];
  const rec = (t, path, lp) => {
    if (t === T){
      const lab = path.filter((v, i) => v !== path[i - 1]).filter(v => v !== 0);
      out.push({ lab, lp }); return;
    }
    for (let v = 0; v < V; v++) rec(t + 1, [...path, v], lp + ctc[t * V + v]);
  };
  rec(0, [], 0);
  return out;
}
const lse = a => { const m = Math.max(...a); return m === -Infinity ? -Infinity : m + Math.log(a.reduce((s, v) => s + Math.exp(v - m), 0)); };
const startsWith = (a, h) => h.every((v, i) => a[i] === v);
const eqSeq = (a, h) => a.length === h.length && startsWith(a, h);

test("CTC prefix scores equal brute-force sums over all alignments", () => {
  const T = 5, V = 5, blank = 0, eos = 4, ctc = logSoftmaxRows(T, V, rng(3)), paths = allPaths(ctc, T, V);
  const prefixLp = h => lse(paths.filter(p => startsWith(p.lab, h)).map(p => p.lp));
  const fullLp = h => lse(paths.filter(p => eqSeq(p.lab, h)).map(p => p.lp));
  // walk a few prefixes, including a repeated label (the "same as last token" case)
  for (const seq of [[1, 2], [2, 2], [3, 1, 3]]){
    let state = initCtcState(ctc, T, V, blank), prefix = [];
    for (const tok of seq){
      const { psi, states } = ctcScores(ctc, T, V, blank, eos, state, prefix.length ? prefix[prefix.length - 1] : eos, prefix.length, [1, 2, 3]);
      for (const c of [1, 2, 3]) assert.ok(Math.abs(psi.get(c) - prefixLp([...prefix, c])) < 1e-9, `prefix ${[...prefix, c]}`);
      assert.ok(Math.abs(psi.get(eos) - fullLp(prefix)) < 1e-9, `ending after ${prefix}`);
      state = { r:states.get(tok), s:psi.get(tok) };
      prefix = [...prefix, tok];
    }
  }
});

test("beam search finds the exhaustive best hypothesis when nothing is pruned", async () => {
  const T = 3, V = 5, blank = 0, eos = 4, r = rng(11);
  const ctc = logSoftmaxRows(T, V, r), paths = allPaths(ctc, T, V);
  const prefixLp = h => (h.length ? lse(paths.filter(p => startsWith(p.lab, h)).map(p => p.lp)) : 0);
  const fullLp = h => lse(paths.filter(p => eqSeq(p.lab, h)).map(p => p.lp));
  // toy decoder: a fixed distribution per (last token, length)
  const table = new Map();
  const dec = y => { const k = `${y[y.length - 1]}:${y.length}`; if (!table.has(k)) table.set(k, logSoftmaxRows(1, V, rng(y.length * 31 + y[y.length - 1] + 7), 1.5)); return table.get(k); };
  const decodeStep = async yseqs => { const out = new Float32Array(yseqs.length * V); yseqs.forEach((y, b) => out.set(dec(y), b * V)); return out; };
  // exhaustive scoring with ESPnet's rules: 0.9 decoder + 0.1 CTC prefix delta + 0.5 per token, eos forced at maxlen
  let best = { score:-Infinity };
  const labels = [1, 2, 3];
  const all = [[]];
  for (let len = 1; len <= T; len++) for (const s of all.filter(a => a.length === len - 1)) for (const l of labels) all.push([...s, l]);
  for (const y of all){
    let score = 0, ys = [eos];
    for (const tok of y){ score += 0.9 * dec(ys)[tok] + 0.1 * (prefixLp([...ys.slice(1), tok]) - prefixLp(ys.slice(1))) + 0.5; ys = [...ys, tok]; }
    if (y.length < T) score += 0.9 * dec(ys)[eos] + 0.1 * (fullLp(y) - prefixLp(y)) + 0.5;
    if (score > best.score) best = { score, y };
  }
  const [got] = await beamSearch({ ctc, T, odim:V, decodeStep, beam:40 });
  const tokens = got.yseq.slice(1).filter(t => t !== eos);
  assert.deepEqual(tokens, best.y);
  assert.ok(Math.abs(got.score - best.score) < 1e-5, `${got.score} vs ${best.score}`);
});

test("decoding stops early when the decoder ends the sentence", async () => {
  const T = 40, V = 6, eos = 5;
  // CTC that clearly reads tokens 2 then 3; a decoder that says 2, 3, then end
  const ctc = new Float32Array(T * V).fill(Math.log(1e-4));
  for (let t = 0; t < T; t++){ const k = t < 12 ? 2 : t < 24 ? 3 : 0; ctc[t * V + k] = Math.log(0.9995); }
  let calls = 0;
  const want = { 1:2, 2:3, 3:eos };
  const decodeStep = async yseqs => {
    calls++;
    const out = new Float32Array(yseqs.length * V).fill(Math.log(0.01));
    yseqs.forEach((y, b) => { out[b * V + (want[y.length] ?? eos)] = Math.log(0.95); });
    return out;
  };
  const [got] = await beamSearch({ ctc, T, odim:V, decodeStep, beam:4 });
  assert.deepEqual(got.yseq, [eos, 2, 3, eos]);
  assert.ok(calls < T / 2, `stopped after ${calls} steps, not ${T}`);   // end detection, not the length limit
});

test("a cancelled search returns nothing", async () => {
  const ctc = logSoftmaxRows(10, 5, rng(5));
  const res = await beamSearch({ ctc, T:10, odim:5, decodeStep:async y => logSoftmaxRows(y.length, 5, rng(1)), shouldStop:() => true });
  assert.deepEqual(res, []);
});

test("detokenize joins word pieces and drops markers", () => {
  const tokens = ["<blank>", "▁HELLO", "▁WOR", "LD", "<unk>", "<eos>"];
  assert.equal(detokenize([5, 1, 2, 3, 5], tokens, 5), "HELLO WORLD");
  assert.equal(detokenize([5, 4, 1, 5], tokens, 5), "HELLO");
  const chars = ["<blank>", "<unk>", "<space>", "H", "I", "<eos>"];
  assert.equal(detokenize([5, 3, 4, 2, 3, 4, 5], chars, 5), "HI HI", "character model spaces");
});

test("ctcGreedy merges repeats, drops blanks and reads <space>", async () => {
  const { ctcGreedy } = await import("../js/lib/vsr/runner.js");
  const tokens = ["<blank>", "<unk>", "A", "B", "<space>", "<eos>"], V = tokens.length;
  const path = [2, 2, 0, 2, 4, 3, 3, 0, 0];
  const ctc = new Float32Array(path.length * V).fill(-9);
  path.forEach((k, t) => { ctc[t * V + k] = -0.1; });
  assert.equal(ctcGreedy(ctc, path.length, V, tokens), "AA B");
});
