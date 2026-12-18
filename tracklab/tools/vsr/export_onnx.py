"""Convert the LRS3 visual-only VSR checkpoint (Visual_Speech_Recognition_for_Multiple_Languages) to the two
ONNX files Lip Reader 2.0 loads, and verify them.

  python export_onnx.py --repo <path to the model repo> --conf model.json --weights model.pth --out <dir>
  python export_onnx.py --repo <path> --out <dir>            # random weights: checks operators only

Graphs (opset 17):
  encoder: video [1,1,T,88,88] -> enc [1,T,D], ctc_logp [1,T,V], kmem/vmem [NL,1,H,T,dk]
           kmem/vmem are each decoder layer's cross-attention keys and values, computed once per utterance.
  decoder: one beam-search step with a cache. ys [B,L], cache [NL,B,L-1,D], kmem, vmem
           -> logp [B,V] for the last position, new_cache [NL,B,L,D]
           Same arithmetic as the repo's Decoder.forward_one_step with a cache, except cross-attention
           reads the precomputed keys and values instead of recomputing them every step for every beam.
Then: compare ONNX Runtime with PyTorch, store weights as float16 (default; --int8 is smaller but changed
transcripts in testing), compare again, write tokens.json and manifest.json (sizes, SHA-256)."""
import argparse, json, math, os, sys, hashlib, time, subprocess
import numpy as np, torch

ap = argparse.ArgumentParser()
ap.add_argument("--repo", required=True)
ap.add_argument("--conf"); ap.add_argument("--weights")
ap.add_argument("--out", required=True)
ap.add_argument("--max-frames", type=int, default=1500, help="longest utterance in 25 fps frames (60 s)")
ap.add_argument("--max-tokens", type=int, default=1500, help="longest hypothesis; ESPnet allows one token per frame")
ap.add_argument("--int8", action="store_true", help="int8 weight storage instead of float16 (lossy)")
a = ap.parse_args()
sys.path.insert(0, a.repo)
from espnet.nets.pytorch_backend.e2e_asr_transformer import E2E
from espnet.nets.pytorch_backend.transformer.mask import subsequent_mask

units = os.path.join(a.repo, "pipelines/tokens/unigram5000_units.txt")
token_list = ["<blank>"] + [l.split()[0] for l in open(units, encoding="utf-8").read().splitlines()] + ["<eos>"]
if a.conf:
    confs = json.load(open(a.conf, "rb")); args = argparse.Namespace(**(confs if isinstance(confs, dict) else confs[2]))
    # As pipelines/model.py: unigram models use the units file, character models their own char_list
    # (LRS3_V_WER32.3 is a character model: 41 outputs).
    if getattr(args, "labels_type", None) != "unigram5000": token_list = list(args.char_list)
    args.ctc_type = "builtin"            # warpctc only matters for the training loss; inference uses log_softmax
else:
    args = argparse.Namespace(transformer_input_layer="conv3d", transformer_encoder_attn_layer_type="rel_mha", macaron_style=True,
        use_cnn_module=True, cnn_module_kernel=31, adim=256, aheads=4, eunits=2048, elayers=12, dlayers=6, dunits=2048, mtlalpha=0.1,
        relu_type="swish", rel_pos_type="latest", ctc_type="builtin", lsm_weight=0.1, transformer_length_normalized_loss=False,
        report_cer=False, report_wer=False, a_upsample_ratio=1, transformer_attn_dropout_rate=0.0, dropout_rate=0.0, zero_triu=False,
        char_list=token_list, sym_space="<space>", sym_blank="<blank>", labels_type="unigram5000")
odim = len(token_list)
torch.manual_seed(0)
model = E2E(odim, args).eval()
if a.weights:
    model.load_state_dict(torch.load(a.weights, map_location="cpu", weights_only=True), strict=True)
dec = model.decoder
NL, H = len(dec.decoders), dec.decoders[0].src_attn.h
DK, D = dec.decoders[0].src_attn.d_k, args.adim
assert dec.normalize_before and not dec.decoders[0].concat_after, "step graph assumes pre-norm without concat (the repo's defaults)"
print(f"model: {sum(p.numel() for p in model.parameters())/1e6:.1f}M parameters, adim {D}, encoder {args.elayers} blocks, "
      f"decoder {NL} blocks x {H} heads, input {args.transformer_input_layer}, attention {args.transformer_encoder_attn_layer_type}, "
      f"{odim} tokens, {'trained weights' if a.weights else 'RANDOM weights (operator check only)'}")

# Positional tables: built for 5000 positions by default; rebuild for the lengths the app sends.
for name, m in model.named_modules():
    if hasattr(m, "extend_pe") and getattr(m, "pe", None) is not None:
        L = a.max_frames if name.startswith("encoder") else a.max_tokens
        m.pe = None; m.extend_pe(torch.tensor(0.0).expand(1, L))

class Enc(torch.nn.Module):
    def __init__(s, m): super().__init__(); s.m = m
    def forward(s, video):
        enc, _ = s.m.encoder(video, None)
        ks, vs = [], []
        for layer in s.m.decoder.decoders:
            sa = layer.src_attn
            ks.append(sa.linear_k(enc).view(1, -1, sa.h, sa.d_k).transpose(1, 2))
            vs.append(sa.linear_v(enc).view(1, -1, sa.h, sa.d_k).transpose(1, 2))
        return enc, s.m.ctc.log_softmax(enc), torch.stack(ks), torch.stack(vs)

class Step(torch.nn.Module):
    """DecoderLayer.forward with a cache (normalize_before, no concat_after, eval mode), unrolled."""
    def __init__(s, m): super().__init__(); s.d = m.decoder
    def forward(s, ys, cache, kmem, vmem):
        x, new = s.d.embed(ys), []
        B = ys.shape[0]
        for i, layer in enumerate(s.d.decoders):
            t = layer.norm1(x)
            q_in, residual = t[:, -1:, :], x[:, -1:, :]
            # the last row of the causal mask is all ones, so the newest position attends to every position
            h = residual + layer.self_attn(q_in, t, t, None)
            sa = layer.src_attn
            q = sa.linear_q(layer.norm2(h)).view(B, -1, sa.h, sa.d_k).transpose(1, 2)            # [B,H,1,dk]
            att = torch.softmax(torch.matmul(q, kmem[i].transpose(-2, -1)) / math.sqrt(sa.d_k), dim=-1)
            o = torch.matmul(att, vmem[i]).transpose(1, 2).contiguous().view(B, -1, sa.h * sa.d_k)
            h = h + sa.linear_out(o)
            h = h + layer.feed_forward(layer.norm3(h))
            x = torch.cat([cache[i], h], dim=1)
            new.append(x)
        return torch.log_softmax(s.d.output_layer(s.d.after_norm(x[:, -1])), dim=-1), torch.stack(new)

# Built once in eval mode: torch.onnx.export restores a fresh wrapper's default training mode afterwards,
# which would flip the shared model (and its BatchNorm) into training mode.
enc_w, step_w = Enc(model).eval(), Step(model).eval()

# The unrolled step must equal the repo's own forward_one_step (no cache), position by position.
with torch.no_grad():
    v = torch.randn(1, 1, 30, 88, 88)
    enc, _, km, vm = enc_w(v)
    ys = torch.tensor([[odim - 1, 7, 3, 12, 9, 21, 5]] * 2); ys[1, 3:] = torch.tensor([4, 4, 17, 2])
    cache = torch.zeros(NL, 2, 0, D); worst = 0
    for L in range(1, ys.shape[1] + 1):
        lp, cache = step_w(ys[:, :L], cache, km, vm)
        ref, _ = model.decoder.forward_one_step(ys[:, :L], subsequent_mask(L).unsqueeze(0), enc.expand(2, -1, -1), cache=None)
        worst = max(worst, (lp - ref).abs().max().item())
print(f"cached step vs repo forward_one_step over 7 positions: max |logp difference| {worst:.2e}")
assert worst < 1e-4

os.makedirs(a.out, exist_ok=True)
fp32 = os.path.join(a.out, "fp32"); os.makedirs(fp32, exist_ok=True)
with torch.no_grad(): _, _, km, vm = enc_w(torch.randn(1, 1, 40, 88, 88))
ys3, c3 = torch.tensor([[odim - 1, 5, 17]] * 2), torch.zeros(NL, 2, 2, D)
torch.onnx.export(enc_w, (torch.randn(1, 1, 40, 88, 88),), f"{fp32}/encoder.onnx", input_names=["video"], output_names=["enc", "ctc_logp", "kmem", "vmem"],
    dynamic_axes={"video": {2: "T"}, "enc": {1: "T"}, "ctc_logp": {1: "T"}, "kmem": {3: "T"}, "vmem": {3: "T"}}, opset_version=17, dynamo=False)
torch.onnx.export(step_w, (ys3, c3, km, vm), f"{fp32}/decoder.onnx", input_names=["ys", "cache", "kmem", "vmem"], output_names=["logp", "new_cache"],
    dynamic_axes={"ys": {0: "B", 1: "L"}, "cache": {1: "B", 2: "Lm1"}, "kmem": {3: "T"}, "vmem": {3: "T"}, "logp": {0: "B"}, "new_cache": {1: "B", 2: "L"}},
    opset_version=17, dynamo=False)
assert not model.training, "export left the model in training mode"

import onnxruntime as ort
def check(d, label, tol):
    se, sd = ort.InferenceSession(f"{d}/encoder.onnx"), ort.InferenceSession(f"{d}/decoder.onnx")
    worst = []
    for T in (25, 75, 300):
        x = torch.randn(1, 1, T, 88, 88)
        with torch.no_grad(): et, ct, kt, vt = enc_w(x)
        eo, co, ko, vo = se.run(None, {"video": x.numpy()})
        rel = np.abs(eo - et.numpy()).mean() / np.abs(et.numpy()).mean()
        agree = (co.argmax(-1) == ct.numpy().argmax(-1)).mean()
        # walk 6 decoder steps through ONNX (its own caches) and through PyTorch
        y = torch.tensor([[odim - 1, 3, 9, 15, 4, 22]] * 3)
        cache_o, cache_t, dmax, top = np.zeros((NL, 3, 0, D), np.float32), torch.zeros(NL, 3, 0, D), 0, []
        for L in range(1, 7):
            lo, cache_o = sd.run(None, {"ys": y[:, :L].numpy(), "cache": cache_o, "kmem": ko, "vmem": vo})
            with torch.no_grad(): lt, cache_t = step_w(y[:, :L], cache_t, kt, vt)
            dmax = max(dmax, np.abs(lo - lt.numpy()).max())
            top.append(np.mean([len(set(np.argsort(-lo[b])[:5]) & set(np.argsort(-lt.numpy()[b])[:5])) / 5 for b in range(3)]))
        worst.append(rel)
        print(f"  {label} T={T:4d}: encoder mean rel. error {rel:.2e}, CTC best-token agreement {agree*100:.1f}%, "
              f"decoder max |logp diff| {dmax:.2e}, top-5 overlap {np.mean(top)*100:.0f}%")
    assert max(worst) < tol, f"{label} differs from PyTorch more than {tol}"
    out = se.run(None, {"video": np.zeros((1, 1, a.max_frames, 88, 88), np.float32)})[0]   # longest allowed input
    assert out.shape[1] == a.max_frames, out.shape
    print(f"  {label}: longest input ({a.max_frames} frames, {a.max_frames/25:.0f} s) runs, output {out.shape}")
print("verify float32 export against PyTorch:"); check(fp32, "fp32", 1e-4)

here = os.path.dirname(os.path.abspath(__file__))
names = {"encoder": "lrs3-vsr-encoder.onnx", "decoder": "lrs3-vsr-decoder.onnx"}
store = os.path.join(a.out, "stored"); os.makedirs(store, exist_ok=True)
for part in names:
    subprocess.run([sys.executable, os.path.join(here, "wq8.py"), f"{fp32}/{part}.onnx", f"{store}/{part}.onnx"] + ([] if a.int8 else ["--fp16"]), check=True)
kind = "int8" if a.int8 else "fp16"
print(f"verify {kind}-stored weights against PyTorch:"); check(store, kind, 5e-2 if a.int8 else 1e-2)
for part, fn in names.items(): os.replace(f"{store}/{part}.onnx", os.path.join(a.out, fn))
os.rmdir(store)
sha = lambda p: hashlib.sha256(open(p, "rb").read()).hexdigest()
json.dump(token_list, open(os.path.join(a.out, "tokens.json"), "w"))
print(f"tokens: {len(token_list)} ({'characters' if len(token_list) < 100 else 'word pieces'}): {token_list[:6]} ... {token_list[-3:]}")
man = {"encoder": names["encoder"], "decoder": names["decoder"], "weights": kind, "maxFrames": a.max_frames, "maxTokens": a.max_tokens,
       "tokens": len(token_list), "decoderLayers": NL, "dModel": D,
       "sha256": {k: sha(os.path.join(a.out, f)) for k, f in names.items()}, "bytes": {k: os.path.getsize(os.path.join(a.out, f)) for k, f in names.items()},
       "trained": bool(a.weights), "created": time.strftime("%Y-%m-%d")}
json.dump(man, open(os.path.join(a.out, "manifest.json"), "w"), indent=1)
print("wrote", {k: f"{v/1e6:.1f} MB" for k, v in man["bytes"].items()}, "->", a.out)
