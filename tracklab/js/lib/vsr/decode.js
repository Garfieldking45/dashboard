// Joint CTC/attention beam search, matching ESPnet's BatchBeamSearch as used by the
// "Visual Speech Recognition for Multiple Languages" models (Ma et al., 2022):
//   score(token) = (1 - ctcWeight) * decoder + ctcWeight * CTC prefix delta + penalty, summed over the hypothesis.
// Pre-beam: each hypothesis only scores its top int(1.5 * beam) tokens by decoder score with CTC;
// end-of-sentence always gets a CTC score. No language model: what comes out is the model's own reading.
// Pure JavaScript, no DOM, so it can run in a worker and in Node tests.

const LOGZERO = -1e10;
const lae = (a, b) => {                                  // log(exp(a) + exp(b))
  if (a < b){ const t = a; a = b; b = t; }
  return b <= LOGZERO ? a : a + Math.log1p(Math.exp(b - a));
};

// ctc: Float32Array of log-probabilities [T, odim]. A hypothesis's CTC state is r (Float64Array [T, 2]:
// non-blank, blank forward log-probs) and s (its own prefix log-probability).
function initCtcState(ctc, T, odim, blank){
  const r = new Float64Array(T * 2).fill(LOGZERO);
  let c = 0;
  for (let t = 0; t < T; t++){ c += ctc[t * odim + blank]; r[t * 2 + 1] = c; }
  return { r, s:0 };
}

// CTC prefix scores for candidate tokens `ids` after a hypothesis with prefix length outLen (sos excluded).
// Returns { psi: Map(token -> log prefix prob), states: Map(token -> new r) }. Follows CTCPrefixScoreTH.
function ctcScores(ctc, T, odim, blank, eos, state, lastId, outLen, ids){
  const { r: rp } = state;
  const rsum = new Float64Array(T);
  for (let t = 0; t < T; t++) rsum[t] = lae(rp[t * 2], rp[t * 2 + 1]);
  const start = Math.max(outLen, 1);
  const psi = new Map(), states = new Map();
  for (const c of ids){
    if (c === blank) continue;
    const r = new Float64Array(T * 2).fill(LOGZERO);
    const phi = t => (c === lastId ? rp[t * 2 + 1] : rsum[t]);
    if (outLen === 0) r[0] = ctc[c];                       // r[0]^n = x_0(c) for the first token
    for (let t = start; t < T; t++){
      const xc = ctc[t * odim + c], xb = ctc[t * odim + blank];
      r[t * 2] = lae(r[(t - 1) * 2], phi(t - 1)) + xc;
      r[t * 2 + 1] = lae(r[(t - 1) * 2], r[(t - 1) * 2 + 1]) + xb;
    }
    // log psi = logsumexp over t in [start, T) of phi(t-1) + x_t(c), plus r^n at start-1
    let p = r[(start - 1) * 2];
    for (let t = start; t < T; t++) p = lae(p, phi(t - 1) + ctc[t * odim + c]);
    psi.set(c, p); states.set(c, r);
  }
  psi.set(eos, rsum[T - 1]);                             // ending here: the whole prefix explains all frames
  return { psi, states };
}

function topK(arr, k){                                    // indices of the k largest values, largest first
  const idx = [];
  for (let i = 0; i < arr.length; i++){
    const v = arr[i];
    if (idx.length < k){ idx.push(i); if (idx.length === k) idx.sort((a, b) => arr[b] - arr[a]); continue; }
    if (v <= arr[idx[k - 1]]) continue;
    let j = k - 1; while (j > 0 && arr[idx[j - 1]] < v){ idx[j] = idx[j - 1]; j--; }
    idx[j] = i;
  }
  if (idx.length < k) idx.sort((a, b) => arr[b] - arr[a]);
  return idx;
}

// Eq. 50 of Watanabe et al. (2017), as in ESPnet's end_detect: stop once the best finished hypotheses of
// the last M lengths are all far worse than the best finished one overall.
function endDetect(ended, i, M = 3, Dend = -10){
  if (!ended.length) return false;
  const best = Math.max(...ended.map(h => h.score));
  let count = 0;
  for (let m = 0; m < M; m++){
    const same = ended.filter(h => h.yseq.length === i - m);
    if (same.length && Math.max(...same.map(h => h.score)) - best < Dend) count++;
  }
  return count === M;
}

/**
 * @param {object} p
 * @param {Float32Array} p.ctc  CTC log-probs [T, odim]
 * @param {number} p.T
 * @param {number} p.odim
 * @param {(yseqs:number[][], states:any[]) => Promise<Float32Array|{logp:Float32Array, states:any[]}>} p.decodeStep
 *   decoder log-probs [B, odim] for the last position; a stateful decoder also returns each row's next state
 *   (its cache), which that row's children inherit
 * @param {*} [p.decState]  the first hypothesis's decoder state (an empty cache)
 * @param {number} [p.beam=10] @param {number} [p.ctcWeight=0.1] @param {number} [p.penalty=0.5]
 * @param {number} [p.sos] @param {number} [p.eos] @param {number} [p.blank=0] @param {number} [p.nbest=1]
 * @param {() => boolean} [p.shouldStop]  checked between steps so a newer request can cancel this one
 * @param {number} [p.maxlen=T]  longest hypothesis in tokens (ESPnet: the number of frames)
 * @returns {Promise<{yseq:number[], score:number}[]>}  best first; yseq includes sos and eos
 */
export async function beamSearch({ ctc, T, odim, decodeStep, beam = 10, ctcWeight = 0.1, penalty = 0.5,
  sos = odim - 1, eos = odim - 1, blank = 0, nbest = 1, shouldStop, maxlen = T, decState = null }){
  const preBeam = Math.floor(1.5 * beam);
  let running = [{ yseq:[sos], score:0, ctc:initCtcState(ctc, T, odim, blank), dec:decState }];
  const ended = [];
  for (let i = 0; i < maxlen; i++){
    if (shouldStop?.()) return [];
    const res = await decodeStep(running.map(h => h.yseq), running.map(h => h.dec));
    const dec = res.logp ?? res, nextStates = res.states;
    const cand = [];                                     // { h, tok, score, r, s }
    for (let b = 0; b < running.length; b++){
      const h = running[b], d = dec.subarray(b * odim, (b + 1) * odim);
      const ids = topK(d, preBeam);
      const outLen = h.yseq.length - 1, last = h.yseq[h.yseq.length - 1];
      const { psi, states } = ctcScores(ctc, T, odim, blank, eos, h.ctc, last, outLen, ids);
      // only pre-beam tokens and eos have a finite CTC score; everything else is out of the running
      for (const [tok, p] of psi){
        const score = h.score + (1 - ctcWeight) * d[tok] + ctcWeight * (p - h.ctc.s) + penalty;
        cand.push({ b, tok, score, r:states.get(tok), s:p });
      }
    }
    cand.sort((x, y) => y.score - x.score);
    let next = cand.slice(0, beam).map(c => ({ yseq:[...running[c.b].yseq, c.tok], score:c.score, ctc:{ r:c.r, s:c.s }, dec:nextStates ? nextStates[c.b] : null }));
    if (i === maxlen - 1) next = next.map(h => ({ ...h, yseq:[...h.yseq, eos] }));   // as ESPnet: every hypothesis ends here
    running = [];
    for (const h of next) (h.yseq[h.yseq.length - 1] === eos ? ended : running).push(h);
    if (endDetect(ended, i)) break;
    if (!running.length) break;
  }
  return ended.sort((a, b) => b.score - a.score).slice(0, nbest).map(({ yseq, score }) => ({ yseq, score }));
}

/** Token ids (without sos/eos) to text. Character models mark spaces with "<space>"; SentencePiece
 *  models start words with "▁". Unknown-token markers are dropped. */
export function detokenize(yseq, tokens, eos){
  return yseq.filter(t => t !== eos && t > 0).map(t => tokens[t] ?? "").join("")
    .replace(/<space>|▁/g, " ").replace(/<eos>|<unk>/g, "").trim().replace(/\s+/g, " ");
}

export const _internals = { lae, ctcScores, initCtcState, topK, endDetect };
