"""Reference decodes with ESPnet's own BatchBeamSearch (from the model repo), for parity_decode.mjs.
Builds the same model as export_onnx.py (trained weights, or seed-0 random weights), runs a few inputs
through encoder + CTC + beam search (beam, CTC weight 0.1, length bonus 0.5, no LM), and saves the inputs,
CTC log-probs, encoder outputs and best hypotheses.
  python ref_decode.py --repo <model repo> [--conf model.json --weights model.pth] --out <dir>"""
import argparse, json, os, sys
import numpy as np, torch
ap = argparse.ArgumentParser(); ap.add_argument("--repo", required=True); ap.add_argument("--conf"); ap.add_argument("--weights"); ap.add_argument("--out", required=True)
a = ap.parse_args(); sys.path.insert(0, a.repo)
from espnet.nets.pytorch_backend.e2e_asr_transformer import E2E
from espnet.nets.batch_beam_search import BatchBeamSearch
from espnet.nets.scorers.length_bonus import LengthBonus
units = os.path.join(a.repo, "pipelines/tokens/unigram5000_units.txt")
token_list = ["<blank>"] + [l.split()[0] for l in open(units, encoding="utf-8").read().splitlines()] + ["<eos>"]
if a.conf:
    c = json.load(open(a.conf, "rb")); args = argparse.Namespace(**(c if isinstance(c, dict) else c[2]))
    if getattr(args, "labels_type", None) != "unigram5000": token_list = list(args.char_list)
    args.ctc_type = "builtin"
else:
    args = argparse.Namespace(transformer_input_layer="conv3d", transformer_encoder_attn_layer_type="rel_mha", macaron_style=True,
        use_cnn_module=True, cnn_module_kernel=31, adim=256, aheads=4, eunits=2048, elayers=12, dlayers=6, dunits=2048, mtlalpha=0.1,
        relu_type="swish", rel_pos_type="latest", ctc_type="builtin", lsm_weight=0.1, transformer_length_normalized_loss=False,
        report_cer=False, report_wer=False, a_upsample_ratio=1, transformer_attn_dropout_rate=0.0, dropout_rate=0.0, zero_triu=False,
        char_list=token_list, sym_space="<space>", sym_blank="<blank>", labels_type="unigram5000")
odim = len(token_list)
torch.manual_seed(0)
model = E2E(odim, args).eval()
if a.weights: model.load_state_dict(torch.load(a.weights, map_location="cpu"), strict=True)
os.makedirs(a.out, exist_ok=True)
cases = []
for k, (T, beam, seed) in enumerate([(12, 5, 1), (20, 10, 2), (30, 10, 3), (16, 3, 4)]):
    torch.manual_seed(seed)
    video = torch.randn(1, 1, T, 88, 88)
    with torch.no_grad():
        enc = model.encode(video[0]); ctc = model.ctc.log_softmax(enc.unsqueeze(0))[0]
        scorers = model.scorers(); scorers["length_bonus"] = LengthBonus(odim)
        bs = BatchBeamSearch(beam_size=beam, vocab_size=odim, weights=dict(decoder=0.9, ctc=0.1, length_bonus=0.5), scorers=scorers,
                             sos=odim - 1, eos=odim - 1, token_list=token_list, pre_beam_score_key="decoder").eval()
        hyps = bs(enc, maxlenratio=0.0, minlenratio=0.0)
    video[0].numpy().astype(np.float32).tofile(f"{a.out}/video{k}.bin")      # the same input, for the full ONNX path
    enc.numpy().astype(np.float32).tofile(f"{a.out}/enc{k}.bin"); ctc.numpy().astype(np.float32).tofile(f"{a.out}/ctc{k}.bin")
    cases.append(dict(T=T, beam=beam, D=int(enc.shape[1]), yseq=[int(t) for t in hyps[0].yseq], score=float(hyps[0].score)))
    print(f"case {k}: T={T} beam={beam}: {len(hyps[0].yseq)} tokens, score {float(hyps[0].score):.4f}")
json.dump(dict(odim=odim, tokens=token_list, cases=cases), open(f"{a.out}/cases.json", "w"))
