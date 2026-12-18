"""Convert the LRS3 visual-only VSR checkpoint (Visual_Speech_Recognition_for_Multiple_Languages) to the two
ONNX files Lip Reader 2.0 loads, and verify them.

  python export_onnx.py --repo <path to the model repo> --conf model.json --weights model.pth --out <dir>
  python export_onnx.py --repo <path> --out <dir>            # random weights: checks operators only

Steps: build the repo's own E2E model, load the weights, shorten the positional-encoding tables to the
lengths the app uses, export encoder (+CTC log-probs) and decoder (one step) at opset 17, compare ONNX
Runtime with PyTorch, store large weights as int8 (wq8.py; arithmetic stays float32), compare again, and
write manifest.json with sizes and SHA-256 hashes."""
import argparse, json, os, sys, hashlib, time, subprocess
import numpy as np, torch

ap = argparse.ArgumentParser()
ap.add_argument("--repo", required=True)
ap.add_argument("--conf"); ap.add_argument("--weights")
ap.add_argument("--out", required=True)
ap.add_argument("--max-frames", type=int, default=1500, help="longest utterance in 25 fps frames (60 s)")
ap.add_argument("--max-tokens", type=int, default=400)
a = ap.parse_args()
sys.path.insert(0, a.repo)
from espnet.nets.pytorch_backend.e2e_asr_transformer import E2E
from espnet.nets.pytorch_backend.transformer.mask import subsequent_mask

units = os.path.join(a.repo, "pipelines/tokens/unigram5000_units.txt")
token_list = ["<blank>"] + [l.split()[0] for l in open(units, encoding="utf-8").read().splitlines()] + ["<eos>"]
odim = len(token_list)
if a.conf:
    confs = json.load(open(a.conf, "rb")); args = argparse.Namespace(**(confs if isinstance(confs, dict) else confs[2]))
else:
    args = argparse.Namespace(transformer_input_layer="conv3d", transformer_encoder_attn_layer_type="rel_mha", macaron_style=True,
        use_cnn_module=True, cnn_module_kernel=31, adim=256, aheads=4, eunits=2048, elayers=12, dlayers=6, dunits=2048, mtlalpha=0.1,
        relu_type="swish", rel_pos_type="latest", ctc_type="builtin", lsm_weight=0.1, transformer_length_normalized_loss=False,
        report_cer=False, report_wer=False, a_upsample_ratio=1, transformer_attn_dropout_rate=0.0, dropout_rate=0.0, zero_triu=False,
        char_list=token_list, sym_space="<space>", sym_blank="<blank>", labels_type="unigram5000")
torch.manual_seed(0)
model = E2E(odim, args).eval()
if a.weights:
    model.load_state_dict(torch.load(a.weights, map_location="cpu"), strict=True)
print(f"model: {sum(p.numel() for p in model.parameters())/1e6:.1f}M parameters, adim {args.adim}, encoder {args.elayers} blocks, "
      f"decoder {args.dlayers} blocks, input {args.transformer_input_layer}, attention {args.transformer_encoder_attn_layer_type}, "
      f"{'trained weights' if a.weights else 'RANDOM weights (operator check only)'}")

# Positional tables: built for 5000 positions by default; rebuild for the lengths the app sends.
for name, m in model.named_modules():
    if hasattr(m, "extend_pe") and getattr(m, "pe", None) is not None:
        L = a.max_frames if name.startswith("encoder") else a.max_tokens
        m.pe = None; m.extend_pe(torch.tensor(0.0).expand(1, L))

class Enc(torch.nn.Module):
    def __init__(s, m): super().__init__(); s.m = m
    def forward(s, video):
        enc, _ = s.m.encoder(video, None)
        return enc, s.m.ctc.log_softmax(enc)
class Dec(torch.nn.Module):
    def __init__(s, m): super().__init__(); s.m = m
    def forward(s, ys, memory):
        logp, _ = s.m.decoder.forward_one_step(ys, subsequent_mask(ys.shape[1], device=ys.device).unsqueeze(0), memory, cache=None)
        return logp
# Built once in eval mode: torch.onnx.export restores a fresh wrapper's default training mode afterwards,
# which would flip the shared model (and its BatchNorm) into training mode.
enc_w, dec_w = Enc(model).eval(), Dec(model).eval()
os.makedirs(a.out, exist_ok=True)
fp32 = os.path.join(a.out, "fp32"); os.makedirs(fp32, exist_ok=True)
v = torch.randn(1, 1, 40, 88, 88); ys = torch.tensor([[odim - 1, 5, 17]])
with torch.no_grad(): mem = enc_w(v)[0]
torch.onnx.export(enc_w, (v,), f"{fp32}/encoder.onnx", input_names=["video"], output_names=["enc", "ctc_logp"],
    dynamic_axes={"video": {2: "T"}, "enc": {1: "T"}, "ctc_logp": {1: "T"}}, opset_version=17, dynamo=False)
torch.onnx.export(dec_w, (ys, mem), f"{fp32}/decoder.onnx", input_names=["ys", "memory"], output_names=["logp"],
    dynamic_axes={"ys": {0: "B", 1: "L"}, "memory": {0: "B", 1: "T"}, "logp": {0: "B"}}, opset_version=17, dynamo=False)
assert not model.training, "export left the model in training mode"

import onnxruntime as ort
def check(d, label, tol):
    se, sd = ort.InferenceSession(f"{d}/encoder.onnx"), ort.InferenceSession(f"{d}/decoder.onnx")
    worst = []
    for T in (25, 75, 300):
        x = torch.randn(1, 1, T, 88, 88)
        with torch.no_grad(): et, ct = enc_w(x)
        eo, co = se.run(None, {"video": x.numpy()})
        y = torch.tensor([[odim - 1] + list(range(3, 3 + min(12, T)))] * 2)
        mm = et.expand(2, -1, -1).contiguous()
        with torch.no_grad(): lt = dec_w(y, mm)
        lo = sd.run(None, {"ys": y.numpy(), "memory": mm.numpy()})[0]
        rel = np.abs(eo - et.numpy()).mean() / np.abs(et.numpy()).mean()
        agree = (co.argmax(-1) == ct.numpy().argmax(-1)).mean()
        top = np.mean([len(set(np.argsort(-lo[b])[:5]) & set(np.argsort(-lt.numpy()[b])[:5])) / 5 for b in range(2)])
        worst.append(rel)
        print(f"  {label} T={T:5d}: encoder mean rel. error {rel:.2e}, CTC best-token agreement {agree*100:.1f}%, decoder top-5 overlap {top*100:.0f}%")
    assert max(worst) < tol, f"{label} differs from PyTorch more than {tol}"
    out = se.run(None, {"video": np.zeros((1, 1, a.max_frames, 88, 88), np.float32)})[0]   # longest allowed input
    assert out.shape[1] == a.max_frames, out.shape
    print(f"  {label}: longest input ({a.max_frames} frames, {a.max_frames/25:.0f} s) runs, output {out.shape}")
print("verify float32 export against PyTorch:"); check(fp32, "fp32", 1e-4)

here = os.path.dirname(os.path.abspath(__file__))
names = {"encoder": "lrs3-vsr-encoder.onnx", "decoder": "lrs3-vsr-decoder.onnx"}
for part, fn in names.items():
    subprocess.run([sys.executable, os.path.join(here, "wq8.py"), f"{fp32}/{part}.onnx", os.path.join(a.out, fn)], check=True)
os.makedirs(os.path.join(a.out, "w8"), exist_ok=True)
for part, fn in names.items():
    os.replace(os.path.join(a.out, fn), os.path.join(a.out, "w8", f"{part}.onnx"))
print("verify int8-stored weights against PyTorch:"); check(os.path.join(a.out, "w8"), "int8w", 5e-2)
for part, fn in names.items(): os.replace(os.path.join(a.out, "w8", f"{part}.onnx"), os.path.join(a.out, fn))
os.rmdir(os.path.join(a.out, "w8"))
sha = lambda p: hashlib.sha256(open(p, "rb").read()).hexdigest()
man = {"encoder": names["encoder"], "decoder": names["decoder"], "maxFrames": a.max_frames, "maxTokens": a.max_tokens,
       "sha256": {k: sha(os.path.join(a.out, f)) for k, f in names.items()}, "bytes": {k: os.path.getsize(os.path.join(a.out, f)) for k, f in names.items()},
       "trained": bool(a.weights), "created": time.strftime("%Y-%m-%d")}
json.dump(man, open(os.path.join(a.out, "manifest.json"), "w"), indent=1)
print("wrote", {k: f"{v/1e6:.1f} MB" for k, v in man["bytes"].items()}, "->", a.out)
