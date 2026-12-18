# Lip Reader 2.0 tools

Python 3 with `torch onnx onnxruntime` (and `opencv-python-headless` for the preprocessing check), Node 22 with `onnxruntime-web` for the JavaScript checks. `<repo>` is a clone of https://github.com/mpc001/Visual_Speech_Recognition_for_Multiple_Languages.

| Script | What it does |
|---|---|
| `export_onnx.py --repo <repo> --conf model.json --weights model.pth --out <dir>` | Builds the repo's model, exports encoder (+CTC) and decoder to ONNX, compares with PyTorch, stores weights as int8 (`wq8.py`), compares again, writes `manifest.json`. Without `--conf/--weights` it uses random weights to check operators only. |
| `wq8.py in.onnx out.onnx` | Weight-only int8 storage (DequantizeLinear on weights); arithmetic stays float32. |
| `ref_decode.py --repo <repo> [--conf --weights] --out <dir>` | ESPnet's own beam search on a few inputs, for the parity check. |
| `node parity_decode.mjs <ref dir> <fp32 decoder.onnx> [ort path]` | JavaScript beam search vs ESPnet: tokens and scores. |
| `python parity_prep.py <dir> <repo>/pipelines/detectors/mediapipe/20words_mean_face.npy` then `node parity_prep.mjs <dir>` | Mouth patches vs the repo's OpenCV path. |
| `run_eval.py --model <dir> [--clips ...] --report out.json` | Runs `eval/` headlessly (needs internet for the CDNs). |

Unit tests: `npm test` in `tracklab/`.
