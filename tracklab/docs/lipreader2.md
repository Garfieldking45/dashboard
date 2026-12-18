# Lip Reader 2.0

Lip Reader 2.0 reads continuous silent speech from the camera with a pretrained visual speech recognition (VSR) model running entirely in the browser. The original reader stays available as the **Classic** tab.

Status: the engine, pipeline, interface and evaluation tools are built and tested with a randomly initialized copy of the model. **Accuracy has not been measured yet**: that needs the trained weights converted (see "Getting the model files") and a run of the evaluation page. No accuracy numbers appear in this document until then.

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
| Auto-AVSR VSR (Ma et al., 2023) | 250M parameters, 891 MB checkpoint | 19.1 to 20.3% on LRS3 | Best accuracy. Too large for a comfortable browser download (about 250 MB even with 8-bit weights) and slow on CPU. |
| **VSR for Multiple Languages, LRS3 visual-only (Ma, Petridis, Pantic, 2022)** | **186 MB checkpoint, about 50M parameters (56.4M in the reconstructed config)** | **32.3% on LRS3**, decoded with beam 40 and a language model | **Chosen.** Same family as Auto-AVSR (3D-conv + ResNet-18 front end, Conformer encoder, Transformer decoder + CTC over 5000 SentencePiece units). Exports to standard ONNX operators. |
| AV-HuBERT (Meta) | larger | strong | Meta research-only license; fairseq conversion harder. |
| PyTorch real-time AV-ASR recipe | n/a | n/a | BSD-2 code but no released weights; would need training. |
| LRW word classifiers, LipNet | small | n/a | Isolated 500 words, or GRID's fixed grammar only. |

Sources: https://github.com/mpc001/Visual_Speech_Recognition_for_Multiple_Languages (model zoo, configs, preprocessing code), https://github.com/mpc001/auto_avsr, https://arxiv.org/abs/2202.13084.

The published 32.3% used beam 40 plus an RNN language model (weight 0.6). Lip Reader 2.0 uses beam 10 and **no language model**, so the text is the model's own reading. Its accuracy has to be measured, not quoted.

### License

- Model repo code: BSD-style (see `models/vsr/LICENSE-model-repo.txt`). The word-piece list in `models/vsr/units.txt` comes from it.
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
       ─► Web Worker: ONNX Runtime Web encoder (+CTC), beam search          js/lib/vsr/worker.js
          (beam 10, CTC weight 0.1, length bonus 0.5, ESPnet rules)         js/lib/vsr/decode.js
       ─► partial text every ~1.5 s while mouthing, final text after a pause  js/lib/vsr/live.js
```

Every preprocessing constant comes from the model repo's `pipelines/detectors/mediapipe/video_process.py`, `pipelines/data/transforms.py` and `20words_mean_face.npy`. Deliberate differences:

- The four points come from face-mesh groups that match the 68-point groups the mean face was built from (eye contours, nose base 31 to 35, all lip points), not the face detector's keypoints.
- The similarity transform is a least-squares fit instead of OpenCV's LMEDS. On clean points every point is an inlier and the two agree.
- Utterances longer than 12 s are cut back to back (no overlap, so no duplicated text). The exported model accepts up to 1500 frames (60 s) and hypotheses up to 399 tokens; the engine refuses longer input instead of misreading it.
- When trailing still frames are trimmed at the end of an utterance, the last few frames may already have been smoothed with those frames in their window. They are still frames, so this changes nothing visible.

## 4. Verified so far

| Check | Result | How |
|---|---|---|
| ONNX export vs PyTorch, float32 | mean relative error about 5e-7 at 25, 75 and 300 frames; 100% CTC best-token agreement | `tools/vsr/export_onnx.py` |
| 8-bit weight storage vs PyTorch | encoder mean relative error about 1%; 100% CTC best-token agreement; decoder top-5 identical | same |
| Longest input | 1500 frames runs | same |
| JS beam search vs ESPnet BatchBeamSearch | identical tokens on 4 cases, scores within 1e-5 | `tools/vsr/ref_decode.py` + `parity_decode.mjs` |
| CTC prefix scores | equal brute-force sums over all alignments | `tests/decode.test.mjs` |
| Beam search vs exhaustive search | same best hypothesis and score | same |
| Mouth patches vs OpenCV (repo's exact code path) | mean difference 0.001 gray levels, max 1, over 40 frames incl. 4 faceless | `tools/vsr/parity_prep.py` + `.mjs` |
| Browser pipeline | model loads (WebAssembly), 25 fps input, partial and final text, Stop, Reset, recording saves locally with no uploads, model restored after reload, Classic tab works, no console errors | Playwright with stand-in face model and random weights |

All of this used **random weights** (and a stand-in face tracker in the browser test), so it proves the numerics and plumbing, not accuracy.

## 5. Getting the model files

1. Download the checkpoint from the model repo's README: Model zoo, "VSR for multiple languages models", LRS3, **Visual-only** row (WER 32.3, 186 MB). It contains `model.pth` and `model.json`.
2. Convert (Python 3, `pip install torch onnx onnxruntime`):
   ```
   git clone https://github.com/mpc001/Visual_Speech_Recognition_for_Multiple_Languages
   python tools/vsr/export_onnx.py --repo Visual_Speech_Recognition_for_Multiple_Languages \
       --conf <unzipped>/model.json --weights <unzipped>/model.pth --out vsr-onnx
   ```
   This writes `lrs3-vsr-encoder.onnx` and `lrs3-vsr-decoder.onnx` (about 49 MB together) and `manifest.json`, and fails if the export drifts from PyTorch.
3. In the Lip Reader, pick both files once. They're saved in this browser.

### Hosting (optional)

To have the app download the model itself, put both files and `manifest.json` in `models/vsr/` and set `HOSTED_MODEL = true` in `js/lib/vsr/engine.js`. GitHub rejects files over 100 MB; these fit. Mind the license note above before doing this on a public site.

## 6. Compatibility, speed, size

- Runtime: ONNX Runtime Web 1.31.1 from jsDelivr, inside a Web Worker. With a WebGPU adapter it loads the WebGPU build (7.1 MB compressed WebAssembly) and runs WebGPU with CPU fallback for unsupported steps; otherwise the CPU build (3.8 MB compressed).
- Threads: WebAssembly threads need a cross-origin-isolated page. GitHub Pages doesn't send the required headers, so the CPU path runs on **1 thread** there. The model panel shows what is actually used.
- Measured in a 2-core cloud VM (not your hardware; random weights, decode length capped in the test): encoding 3 s of video took about 1.3 s with 2 threads and 6.8 s with 1 thread in Node; in headless Chrome, single-threaded, a full read of 2.7 s of video took 3.4 s. Expect your desktop to differ; the Lip Reader and the evaluation page measure it on the spot.
- Needs: WebAssembly, module Web Workers, OffscreenCanvas, IndexedDB. Unsupported browsers get a clear message; Classic still works.
- Memory stays bounded: patches are cut as frames arrive and raw pixels dropped, utterances cap at 12 s, partial reads that go stale are dropped, GPU tensors are disposed after each read.

## 7. Privacy

- Camera frames are processed on the device. The worker only receives 96×96 gray mouth patches; nothing is sent to a server. The only downloads are the runtime and face tracker code/models from CDNs.
- Nothing is recorded unless you press **Record test clip**. The clip and its transcript are then saved to your device by download, after you confirm that everyone in it agreed. Nothing is uploaded.
- Transcripts live in memory and are cleared by Reset or by leaving the mode. No facial data is stored. The model files are the only thing kept (until you press "Forget saved model").

## 8. Evaluation procedure

Open `eval/` (or run `tools/vsr/run_eval.py`). Both engines read the same clips in the same browser:

- **Clips**: the 11 bundled GRID clips (`eval/grid/`, CC BY 4.0, studio recordings of consenting talkers; out of domain for this model) and/or your own consented recordings made with **Record test clip** (video + `.json` transcript and condition label).
- **Metrics**: WER and CER, pooled over clips (total errors over total reference length), with substitutions, deletions and insertions reported; read time median and 90th percentile; real-time factor (read time over video length); whole-pipeline frames per second; model load time; per-condition breakdown.
- **Text normalization**: lowercase, punctuation removed, apostrophes kept.
- **Splits**: the VSR model was trained on LRS3 only, so GRID and your clips are pure evaluation data. Classic's guess mode has no training. Classic's trained mode only runs if you give it a training file, which must come from different recordings than the evaluation clips.
- **Baseline**: Classic, run in the same pass. It outputs one word or phrase per clip, so on sentences its WER is high by construction; that is the honest comparison with what the old reader did.

Report the JSON file the page downloads; it includes the environment, runtime, model sizes and every clip's reference and hypotheses.

## 9. Limitations

- Silent speech is ambiguous: p, b and m look the same, as do many other sounds. Side views, dim light, beards, masks, fast speech and accents reduce accuracy. Mouthing without voice also changes articulation compared with the TED talks the model learned from.
- English only. LRS3's vocabulary and speaking style.
- No confidence is shown: the model's scores aren't calibrated probabilities.
- Occlusion (a hand over the mouth) isn't detected directly; the picture checks cover small faces, edges, dim or flat light and turned heads.
- No language model, by design. An optional one would have to be shown separately from the raw reading.
