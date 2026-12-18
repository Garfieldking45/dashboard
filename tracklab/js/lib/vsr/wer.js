// Word and character error rates: (substitutions + deletions + insertions) / reference length,
// from a Levenshtein alignment that also reports each kind of error.

/** Lowercase, keep letters, digits and apostrophes, single spaces. */
export function normalizeText(s){
  return String(s ?? "").toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Minimum edit alignment between two sequences. Ties prefer substitution, then deletion. */
export function editOps(ref, hyp){
  const n = ref.length, m = hyp.length;
  const D = Array.from({ length:n + 1 }, (_, i) => new Int32Array(m + 1).fill(0).map((_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++)
    D[i][j] = Math.min(D[i - 1][j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1), D[i - 1][j] + 1, D[i][j - 1] + 1);
  let i = n, j = m, sub = 0, del = 0, ins = 0;
  while (i > 0 || j > 0){
    if (i > 0 && j > 0 && D[i][j] === D[i - 1][j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1)){ if (ref[i - 1] !== hyp[j - 1]) sub++; i--; j--; }
    else if (i > 0 && D[i][j] === D[i - 1][j] + 1){ del++; i--; }
    else { ins++; j--; }
  }
  return { sub, del, ins, edits:sub + del + ins, n };
}

const words = s => { const t = normalizeText(s); return t ? t.split(" ") : []; };
const chars = s => [...normalizeText(s)];

export const wer = (ref, hyp) => { const o = editOps(words(ref), words(hyp)); return { ...o, rate:o.n ? o.edits / o.n : (o.edits ? 1 : 0) }; };
export const cer = (ref, hyp) => { const o = editOps(chars(ref), chars(hyp)); return { ...o, rate:o.n ? o.edits / o.n : (o.edits ? 1 : 0) }; };

/** Corpus-level rates: total errors over total reference length (not an average of per-clip rates). */
export function aggregate(items, key = "wer"){
  const s = items.reduce((a, r) => ({ sub:a.sub + r[key].sub, del:a.del + r[key].del, ins:a.ins + r[key].ins, n:a.n + r[key].n }), { sub:0, del:0, ins:0, n:0 });
  return { ...s, edits:s.sub + s.del + s.ins, rate:s.n ? (s.sub + s.del + s.ins) / s.n : 0 };
}
