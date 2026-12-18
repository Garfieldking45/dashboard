# Lip Reader 2.0 tools

Python 3 with `torch onnx onnxruntime` (and `opencv-python-headless` for the preprocessing and sanity checks), Node 22 with `onnxruntime-web` for the JavaScript checks. `<repo>` is a clone of https://github.com/mpc001/Visual_Speech_Recognition_for_Multiple_Languages. `<ort>` is the path to `onnxruntime-web/dist/ort.node.min.mjs` (defaults to the `onnxruntime-web` package).

| Script | What it does |
|---|---|
| `export_onnx.py --repo <repo> --conf model.json --weights model.pth --out <dir> [--int8]` | Builds the repo's model and exports an encoder (CTC + cross-attention keys/values) and a cached one-step decoder to ONNX. Checks the cached step against the repo's decoder, ONNX against PyTorch at 25/75/300 frames and the 1500-frame limit, then stores weights as float16 (default) or int8 and checks again. Writes `tokens.json` and `manifest.json`. Without `--conf/--weights` it uses random weights to check operators only. |
| `wq8.py in.onnx out.onnx [--fp16]` | Weight-only storage: int8 + DequantizeLinear, or float16 + Cast. Arithmetic stays float32. |
| `ref_decode.py --repo <repo> [--conf --weights] --out <dir>` | ESPnet's own beam search on a few inputs; saves the inputs and results for `parity_decode.mjs`. |
| `node parity_decode.mjs <ref dir> <model dir> [<ort>]` | The app's full model path (`runner.js`) vs ESPnet: tokens and scores. |
| `python parity_prep.py <dir> <repo>/pipelines/detectors/mediapipe/20words_mean_face.npy` then `node parity_prep.mjs <dir>` | Mouth patches vs the repo's OpenCV path. |
| `sanity_grid.py --repo <repo> --conf --weights --haar <opencv>/data/haarcascades --grid ../../eval/grid --out <dir>` | Real-face sanity check with OpenCV Haar face points (not the evaluation): PyTorch text at beam 10 and 40, saves patches. |
| `node selfcheck.mjs <sanity dir> <model dir> [<ort>] [threads]` | The app's path on those patches and on no-speech inputs: text vs PyTorch, WER vs GRID, self-check disagreement, timings. |
| `run_eval.py --model <dir> [--clips ...] --report out.json` | Runs `eval/` headlessly (needs internet for the CDNs). |

Unit tests: `npm test` in `tracklab/`.
