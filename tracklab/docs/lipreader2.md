# Lip Reader 2.0

Lip Reader 2.0 reads continuous silent speech from the camera with a pretrained visual speech recognition (VSR) model running entirely in the browser. The original reader stays available as the **Classic** tab.

Status (2026-12-18): the trained weights are converted and verified against the original PyTorch model (section 4). **Accuracy on webcam use has not been measured yet.** That needs a run of the evaluation page in a normal browser, which can load MediaPipe; the build machine can't. The only accuracy figure below is a labeled sanity check on studio clips with a different face tracker, and it is not a claim about everyday use.

## 1. What was wrong with the old reader

Traced in `js/modes/lipread.js` and `js/lib/lipcore.js` (now `js/lib/lipclassic.js`):

1. MediaPipe Face Landmarker runs at the screen's frame rate. Each frame becomes 35 numbers: 13 lip and jaw distances divided by the eye distance, plus 22 mouth blendshape scores, smoothed over time.
2. An utterance is cut out with a hold button or a lip-motion threshold.
3. Recognition is either
   - **trained**: nearest-neighbour dynamic time warping against the user's own 3 recordings per word (closed vocabulary, one word or phrase per utterance), or
   - **guess**: each frame is sorted into 6 mouth shapes by fixed thresholds, and the shape string is compared with about 200 words whose shapes come from their spelling.

Root causes, separately:

- The picture itself is discarded. Teeth, tongue and lip texture never reach the recognizer, and blendshapes are coarse animation controls.
- Trained mode only knows trained phrases, from three samples each, and reads one at a time.
- Guess mode maps spelling, not sounds, onto six hand-set shapes, so many words collide.
- No 3D head-pose normalization; results depend on the frame rate (run-length filters count frames).
- No continuous recognition at all.

## 2. Model choice

Candidates checked against the requirements (sequence input, continuous recognition, verifiable source and license, browser-feasible, no server):

| Model | Size | Published WER | Notes |
|---|---|---|---|
| Auto-AVSR VSR (Ma et al., 2023) | 250M parameters, 891 MB checkpoint | 19.1 to 20.3% on LRS3 | Best accuracy. Too large for a comfortable browser download and slow on CPU. |
| **VSR for Multiple Languages, LRS3 visual-only (Ma, Petridis, Pantic, 2022)** | **186 MB checkpoint, 52.5M parameters** | **32.3% on LRS3**, decoded with beam 40 and a language model | **Chosen.** 3D-conv + ResNet-18 front end, 12-block Conformer encoder, 6-block Transformer decoder + CTC. This checkpoint outputs **characters** (41 tokens: A to Z, digits, apostrophe, space, blank, unknown, end). Exports to standard ONNX operators. |
| AV-HuBERT (Meta) | larger | strong | Meta research-only license; fairseq conversion harder. |
| PyTorch real-time AV-ASR recipe | n/a | n/a | BSD-2 code but no released weights; would need training. |
| LRW word classifiers, LipNet | small | n/a | Isolated 500 words, or GRID's fixed grammar only. |

Sources: https://github.com/mpc001/Visual_Speech_Recognition_for_Multiple_Languages (model zoo, configs, preprocessing code), https://github.com/mpc001/auto_avsr, https://arxiv.org/abs/2202.13084.

The published 32.3% used beam 40 plus an RNN language model (weight 0.6). Lip Reader 2.0 uses beam 10 and **no language model**, so the text is the model's own reading. Its accuracy has to be measured, not quoted. (On the 11 sanity clips, beam 10 and beam 40 gave identical text.)

### License

- Model repo code: BSD-style (see `models/vsr/LICENSE-model-repo.txt`). The character list in `models/vsr/tokens.json` is the checkpoint's own (`model.json`).
- Weights: trained on LRS3 (TED talks, CC BY-NC-ND 4.0) and BBC-derived data. The repo's license limits BBC content to individual research and private study and forbids commercial use. Personal, non-commercial use fits. Hosting the converted weights publicly would be redistribution, so by default the app loads them from files you pick and keeps them in the browser (IndexedDB). See "Hosting" for the opt-in alternative.

## 3. Pipeline

```
camera ─► MediaPipe Face Landmarker (already in Tracklab)
       ─► frames picked at 25 fps by video time               js/lib/vsr/prep.js  createSampler
       ─► 4 points per frame: eyes, nose base, mouth           stablePoints (face-mesh groups)
       ─► utterance split by lip motion                         js/lib/vsr/segment.js
       ─► per utterance: interpolate faceless frames, smooth ±6 frames keeping the frame's centroid,
          similarity transform onto the mean face, 96×96 gray patch around the mouth (bilinear,
          black outside), center 88×88, /255, mean 0.421, std 0.165          prep.js
       ─► Web Worker (js/lib/vsr/worker.js) running js/lib/vsr/runner.js:
          encoder ONNX: CTC log-probabilities + each decoder layer's cross-attention keys/values, once
          decoder ONNX: one step per token with a cache of earlier layer outputs
          beam search (beam 10, CTC weight 0.1, length bonus 0.5, ESPnet rules)   decode.js
          self-check: CTC greedy reading vs beam result                           runner.js
       ─► partial text every ~1.5 s while mouthing, final text after a pause  js/lib/vsr/live.js
```

Every preprocessing constant comes from the model repo's `pipelines/detectors/mediapipe/video_process.py`, `pipelines/data/transforms.py` and `20words_mean_face.npy`. Deliberate differences:

- The four points come from face-mesh groups that match the 68-point groups the mean face was built from (eye contours, nose base 31 to 35, all lip points), not the face detector's keypoints.
- The similarity transform is a least-squares fit instead of OpenCV's LMEDS. On clean points every point is an inlier and the two agree.
- Utterances longer than 12 s are cut back to back (no overlap, so no duplicated text). The exported model accepts up to 1500 frames (60 s) and hypotheses up to 1499 characters; the engine refuses longer input instead of misreading it.
- When trailing still frames are trimmed at the end of an utterance, the last few frames may already have been smoothed with those frames in their window. They are still frames, so this changes nothing visible.

### Self-check against made-up text

The attention decoder knows how English sentences go, so on input with no speech it still writes fluent lines ("this is the first thing that you can do is" for a flat gray picture). The CTC branch has to tie each character to frames, and on such input it outputs almost nothing. The runner compares the two readings by character error rate:

- above 60% disagreement: the line is shown as "(no clear words read)" and left out of Copy;
- above 40%: shown, marked "unsure";
- otherwise shown as read.

Measured with `tools/vsr/selfcheck.mjs`: real mouths (11 GRID clips) 0 to 42%, inputs with no speech (noise, flat gray, texture, a frozen face, shuffled frames) 72 to 96%. These are small samples and the thresholds sit between them; webcam use may need retuning. The check catches text invented from nothing. It does **not** catch a fluent misreading of real speech: most of the GRID lines below were wrong yet passed it.

## 4. Verified

With the trained weights (`LRS3_V_WER32.3`):

| Check | Result | How |
|---|---|---|
| Cached decoder step vs the repo's `forward_one_step` | max difference 3.3e-6 | `tools/vsr/export_onnx.py` |
| ONNX float32 vs PyTorch, 25/75/300 frames | encoder relative error ≤ 7.9e-6, decoder ≤ 6.2e-6 | same |
| Shipped float16 weights vs PyTorch | encoder relative error ≤ 7.2e-4; CTC best token 100% equal; decoder top-5 100% equal | same |
| Longest input | 1500 frames runs | same |
| Full app path (runner.js) vs ESPnet BatchBeamSearch | identical tokens on 4 cases, float32 and float16 (scores within 7.2e-4) | `ref_decode.py` + `parity_decode.mjs` |
| Same, on 11 real GRID mouths | text identical to PyTorch on 11/11 | `sanity_grid.py` + `selfcheck.mjs` |
| int8 weight storage (rejected) | encoder error up to 11.5%, text changed on 3 of 11 clips | `export_onnx.py --int8` |
| Browser, headless Chrome | real model loads from picked files (110.4 MB) and again from IndexedDB after reload (1.8 to 2.7 s); 25 fps input; partial and final lines; self-check hides made-up lines from a stand-in face; Stop, Reset, test recording saved locally; no uploads; no console errors | Playwright, stand-in face tracker |

Checked earlier with random weights and still covered by unit tests: CTC prefix scores equal brute-force sums, beam search equals exhaustive search on small cases, mouth patches match OpenCV (mean difference 0.001 gray levels).

### Sanity check on real faces (not the evaluation)

`tools/vsr/sanity_grid.py` finds face points with OpenCV Haar detectors (MediaPipe can't be loaded on the build machine), cuts patches exactly as the repo does and decodes the 11 bundled GRID clips: **WER 80.3% (53 of 66 words)**. GRID sentences are letter/digit commands ("lay red with p nine again", read as "like red with me and again"), far from the TED speech the model learned, and Haar points are rougher than MediaPipe's. Treat this as "the converted model reads real mouths the same way the original does", not as an accuracy figure.

## 5. Getting the model files

1. Download the checkpoint from the model repo's README: Model zoo, "VSR for multiple languages models", LRS3, **Visual-only** row (WER 32.3). It contains `model.pth` and `model.json`.
2. Convert (Python 3, `pip install torch onnx onnxruntime`):
   ```
   git clone https://github.com/mpc001/Visual_Speech_Recognition_for_Multiple_Languages
   python tools/vsr/export_onnx.py --repo Visual_Speech_Recognition_for_Multiple_Languages \
       --conf <unzipped>/model.json --weights <unzipped>/model.pth --out vsr-onnx
   ```
   This writes `lrs3-vsr-encoder.onnx` (91.3 MB) and `lrs3-vsr-decoder.onnx` (19.1 MB) with float16 weights, plus `tokens.json` and `manifest.json`, and fails if the export drifts from PyTorch. `--int8` makes files about half that size but changes the text (section 4).
3. In the Lip Reader, pick both files once. They're saved in this browser.

### Hosting (optional)

To have the app download the model itself, put both files and `manifest.json` in `models/vsr/` and set `HOSTED_MODEL = true` in `js/lib/vsr/engine.js`. GitHub rejects files over 100 MB; these fit. Mind the license note above before doing this on a public site.

## 6. Compatibility, speed, size

- Runtime: ONNX Runtime Web 1.31.1 from jsDelivr, inside a Web Worker. With a WebGPU adapter it loads the WebGPU build (7.1 MB compressed WebAssembly) and runs WebGPU with CPU fallback for unsupported steps; otherwise the CPU build (3.8 MB compressed). **WebGPU is untested**: the build machine has no GPU. If WebGPU fails to load the model, the worker retries on CPU.
- Threads: WebAssembly threads need a cross-origin-isolated page. GitHub Pages doesn't send the required headers, so the CPU path runs on **1 thread** there. The model panel shows what is actually used.
- Measured on a 2-core cloud VM, not your hardware, for a 3 s clip:
  - Node, 2 threads: encoder 1.3 s + decoding 0.7 s;
  - Node, 1 thread: encoder 2.3 s + decoding 1.0 s;
  - headless Chrome, 1 thread: 4.0 s median per clip, with a stand-in face whose made-up lines are long (more decoding steps).
  
  So on that machine reading lags behind speech: partial lines arrive late and stale ones are skipped, final lines still arrive. A desktop CPU will be faster; the Lip Reader and the evaluation page measure it on the spot.
- Needs: WebAssembly, module Web Workers, OffscreenCanvas, IndexedDB. Unsupported browsers get a clear message; Classic still works.
- Memory stays bounded: patches are cut as frames arrive and raw pixels dropped, utterances cap at 12 s, partial reads that go stale are dropped, tensors are disposed after each read, and the decoder cache only lives for one read.

## 7. Privacy

- Camera frames are processed on the device. The worker only receives 96×96 gray mouth patches; nothing is sent to a server. The only downloads are the runtime and face tracker code/models from CDNs.
- Nothing is recorded unless you press **Record test clip**. The clip and its transcript are then saved to your device by download, after you confirm that everyone in it agreed. Nothing is uploaded.
- Transcripts live in memory and are cleared by Reset or by leaving the mode. No facial data is stored. The model files are the only thing kept (until you press "Forget saved model").

## 8. Evaluation procedure

Open `eval/` (or run `tools/vsr/run_eval.py`). Both engines read the same clips in the same browser:

- **Clips**: the 11 bundled GRID clips (`eval/grid/`, CC BY 4.0, studio recordings of consenting talkers; out of domain for this model) and/or your own consented recordings made with **Record test clip** (video + `.json` transcript and condition label).
- **Metrics**: WER and CER, pooled over clips (total errors over total reference length), with substitutions, deletions and insertions reported; read time median and 90th percentile; real-time factor (read time over video length); whole-pipeline frames per second; model load time; per-condition breakdown.
- **Scoring**: the model's raw reading is scored, even when the self-check would hide it in the app; the per-clip table shows which lines the app would hide or mark unsure.
- **Text normalization**: lowercase, punctuation removed, apostrophes kept.
- **Splits**: the VSR model was trained on LRS3 only, so GRID and your clips are pure evaluation data. Classic's guess mode has no training. Classic's trained mode only runs if you give it a training file, which must come from different recordings than the evaluation clips.
- **Baseline**: Classic, run in the same pass. It outputs one word or phrase per clip, so on sentences its WER is high by construction; that is the honest comparison with what the old reader did.

Report the JSON file the page downloads; it includes the environment, runtime, model sizes and every clip's reference and hypotheses.

## 9. Limitations

- Silent speech is ambiguous: p, b and m look the same, as do many other sounds. Side views, dim light, beards, masks, fast speech and accents reduce accuracy. Mouthing without voice also changes articulation compared with the TED talks the model learned from.
- English only. LRS3's vocabulary and speaking style. Spelled letters and digits (as in GRID) read poorly.
- No confidence percentage: the model's scores aren't calibrated probabilities. The self-check flags are a coarse filter, not a confidence score.
- Occlusion (a hand over the mouth) isn't detected directly; the picture checks cover small faces, edges, dim or flat light and turned heads.
- No language model, by design. An optional one would have to be shown separately from the raw reading.
