// Utterance segmentation and error-rate scoring.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSegmenter } from "../js/lib/vsr/segment.js";
import { wer, cer, aggregate, normalizeText } from "../js/lib/vsr/wer.js";

const still = [0.5, 0.3, 0.1, 0.4], move = i => still.map((v, k) => v + (i % 2 ? 0.05 : -0.05) * (k + 1));
function run(seg, pattern){
  const events = [];
  let i = 0;
  for (const [kind, n] of pattern) for (let k = 0; k < n; k++, i++){ const e = seg.feed(kind === "talk" ? move(i) : still); if (e) events.push({ i, ...e }); }
  return events;
}

test("an utterance starts after a few moving frames and ends after a pause", () => {
  const ev = run(createSegmenter(), [["still", 20], ["talk", 50], ["still", 40]]);
  assert.equal(ev.length, 2);
  assert.equal(ev[0].event, "start"); assert.ok(ev[0].i >= 21 && ev[0].i <= 24, `start at ${ev[0].i}`);
  // talking stops at frame 70; the motion average takes ~8 frames to settle, then 20 still frames end it
  assert.equal(ev[1].event, "end"); assert.ok(ev[1].i >= 90 && ev[1].i <= 100, `end at ${ev[1].i}`);
  assert.ok(ev[1].drop > 0, "trailing still frames are trimmed");
});

test("long speech is cut into back-to-back pieces with no overlap", () => {
  const ev = run(createSegmenter({ maxFrames:30 }), [["talk", 100], ["still", 40]]);
  const cuts = ev.filter(e => e.event === "cut");
  assert.ok(cuts.length >= 2);
  cuts.forEach((c, k) => k && assert.equal(c.i - cuts[k - 1].i, 29, "each piece is maxFrames long"));
});

test("a twitch shorter than the minimum is discarded", () => {
  const ev = run(createSegmenter({ minFrames:30 }), [["still", 10], ["talk", 4], ["still", 40]]);
  assert.deepEqual(ev.map(e => e.event), ["start", "discard"]);
});

test("WER counts substitutions, deletions and insertions over reference words", () => {
  const a = wer("bin blue at f two now", "bin blue at s two");
  assert.deepEqual([a.sub, a.del, a.ins, a.n], [1, 1, 0, 6]); assert.equal(a.rate, 2 / 6);
  const b = wer("set white", "set the white soon");
  assert.deepEqual([b.sub, b.del, b.ins], [0, 0, 2]); assert.equal(b.rate, 1);
  assert.equal(wer("Hello, World!", "hello world").rate, 0, "case and punctuation are ignored");
  assert.equal(wer("", "").rate, 0); assert.equal(wer("", "x").rate, 1);
});

test("CER works on characters, spaces included", () => {
  const c = cer("two now", "too now");
  assert.deepEqual([c.sub, c.del, c.ins, c.n], [1, 0, 0, 7]);
});

test("corpus rates pool errors over all clips instead of averaging clip rates", () => {
  const items = [{ wer:wer("a b c d e f g h i j", "a b c d e f g h i j") }, { wer:wer("x y", "") }];
  assert.equal(aggregate(items).rate, 2 / 12);
  assert.equal(normalizeText("  It’s   OK.  "), "it's ok");
});
