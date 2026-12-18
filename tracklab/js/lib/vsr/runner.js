// Runs the exported VSR model (tools/vsr/export_onnx.py) with ONNX Runtime: encoder once per utterance,
// then beam search with a cached decoder step. Shared by the worker, the parity tools and tests, so they
// all exercise the same code. `ort` is the ONNX Runtime module (web or node build).
import { beamSearch, detokenize } from "./decode.js";
import { cer } from "./wer.js";

// The attention decoder can write fluent sentences even when there's no speech (it knows how English
// goes); the CTC branch has to line characters up with frames and outputs almost nothing then. So the
// character disagreement between CTC's greedy reading and the beam result flags made-up text.
// Measured (tools/vsr, 2026-12-18): real mouths (11 GRID clips) 0-42%, no speech (noise, flat gray, a
// frozen face, shuffled frames) 78-96%. Small samples: the thresholds sit between those ranges.
export const UNSURE_ABOVE = 0.4, NOT_SPEECH_ABOVE = 0.6;

/** CTC greedy reading: best token per frame, repeats merged, blanks dropped. */
export function ctcGreedy(ctc, T, V, tokens){
  const out = [];
  let prev = -1;
  for (let t = 0; t < T; t++){
    let b = 0;
    for (let k = 1; k < V; k++) if (ctc[t * V + k] > ctc[t * V + b]) b = k;
    if (b !== prev && b !== 0) out.push(b);
    prev = b;
  }
  return detokenize(out, tokens, V - 1);
}

const F32 = async t => { const d = await t.getData(); t.dispose?.(); return d; };

/** Read the model's shapes and pick the token list whose length matches its output size. */
export async function probeModel(ort, enc, dec, tokenLists){
  for (const [s, need] of [[enc, ["video"]], [dec, ["ys", "cache", "kmem", "vmem"]]])
    if (!need.every(n => s.inputNames.includes(n))) throw new Error("These files aren't the Lip Reader encoder and decoder.");
  const e = await enc.run({ video:new ort.Tensor("float32", new Float32Array(8 * 88 * 88), [1, 1, 8, 88, 88]) });
  const D = e.enc.dims[2], [NL, , H, T, DK] = e.kmem.dims;
  const kmem = new ort.Tensor("float32", await F32(e.kmem), e.kmem.dims), vmem = new ort.Tensor("float32", await F32(e.vmem), e.vmem.dims);
  e.enc.dispose?.(); e.ctc_logp.dispose?.();
  const r = await dec.run({ ys:new ort.Tensor("int64", BigInt64Array.from([0n]), [1, 1]), cache:new ort.Tensor("float32", new Float32Array(0), [NL, 1, 0, D]), kmem, vmem });
  const odim = r.logp.dims[1]; r.logp.dispose?.(); r.new_cache.dispose?.();
  const tokens = tokenLists.find(l => l.length === odim);
  if (!tokens) throw new Error(`This model has ${odim} output tokens, which Tracklab doesn't have a word list for.`);
  return { odim, tokens, D, NL, H, DK, T };
}

/**
 * @param {object} ort  ONNX Runtime module
 * @param {object} enc  encoder session   @param {object} dec  decoder step session
 * @param {{odim:number, tokens:string[], D:number, NL:number}} info  from probeModel
 */
export function createRunner(ort, enc, dec, info){
  const { odim, tokens, D, NL } = info, eos = odim - 1;
  return {
    /** video: Float32Array n*88*88 (already normalized). Returns text and timings, or null if stopped. */
    async read(video, n, { beam = 10, maxTokens = Infinity, shouldStop } = {}){
      const t0 = performance.now();
      const e = await enc.run({ video:new ort.Tensor("float32", video, [1, 1, n, 88, 88]) });
      const T = e.enc.dims[1];
      const ctc = await F32(e.ctc_logp);
      const kmem = new ort.Tensor("float32", await F32(e.kmem), e.kmem.dims), vmem = new ort.Tensor("float32", await F32(e.vmem), e.vmem.dims);
      e.enc.dispose?.();
      const t1 = performance.now();
      let steps = 0;
      // states[b]: hypothesis b's decoder cache, laid out [NL, L-1, D]
      const decodeStep = async (yseqs, states) => {
        steps++;
        const B = yseqs.length, L = yseqs[0].length, P = (L - 1) * D;
        const cache = new Float32Array(NL * B * P);
        for (let l = 0; l < NL; l++) for (let b = 0; b < B; b++) cache.set(states[b].subarray(l * P, (l + 1) * P), (l * B + b) * P);
        const r = await dec.run({ ys:new ort.Tensor("int64", BigInt64Array.from(yseqs.flat(), BigInt), [B, L]),
          cache:new ort.Tensor("float32", cache, [NL, B, L - 1, D]), kmem, vmem });
        const logp = await F32(r.logp), nc = await F32(r.new_cache), Q = L * D;
        const next = Array.from({ length:B }, (_, b) => {
          const s = new Float32Array(NL * Q);
          for (let l = 0; l < NL; l++) s.set(nc.subarray((l * B + b) * Q, (l * B + b + 1) * Q), l * Q);
          return s;
        });
        return { logp, states:next };
      };
      const hyps = await beamSearch({ ctc, T, odim, decodeStep, decState:new Float32Array(0), beam, shouldStop, maxlen:Math.min(T, maxTokens - 1) });
      if (!hyps.length) return null;
      const best = hyps[0], text = detokenize(best.yseq, tokens, eos), ctcText = ctcGreedy(ctc, T, odim, tokens);
      const disagreement = text ? cer(text, ctcText).rate : 0;
      return { text, ctcText, disagreement, unsure:disagreement > UNSURE_ABOVE, notSpeech:!text || disagreement > NOT_SPEECH_ABOVE,
        yseq:best.yseq, score:best.score, tokens:best.yseq.length - 2, frames:n, encMs:t1 - t0, decMs:performance.now() - t1, steps };
    },
  };
}
