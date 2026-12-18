"""Real-face sanity check on the bundled GRID clips. NOT the app's evaluation (that is eval/ with MediaPipe):
face points here come from OpenCV Haar detectors, for machines that can't load MediaPipe. Mouth patches
follow the model repo's video_process.py; each clip is decoded with PyTorch + ESPnet (beam 10 and 40, no
LM) and its 96x96 patches are saved for selfcheck.mjs.

Usage: python sanity_grid.py --repo <model repo> --conf model.json --weights model.pth \
           --haar <opencv>/data/haarcascades --grid tracklab/eval/grid --out <dir>"""
import sys, json, os, argparse, time
import numpy as np, cv2, torch

ap = argparse.ArgumentParser()
for a in ("--repo", "--conf", "--weights", "--haar", "--grid", "--out"): ap.add_argument(a, required=True)
A = ap.parse_args()
sys.path.insert(0, A.repo)
from espnet.nets.pytorch_backend.e2e_asr_transformer import E2E
from espnet.nets.batch_beam_search import BatchBeamSearch
from espnet.nets.scorers.length_bonus import LengthBonus

face, eye, smile = (cv2.CascadeClassifier(os.path.join(A.haar, n)) for n in
                    ("haarcascade_frontalface_default.xml", "haarcascade_eye.xml", "haarcascade_smile.xml"))
ref = np.load(f"{A.repo}/pipelines/detectors/mediapipe/20words_mean_face.npy")
stable = np.vstack([ref[36:42].mean(0), ref[42:48].mean(0), ref[31:36].mean(0), ref[48:68].mean(0)])
eye_mid_y = stable[:2, 1].mean()
RATIO = (stable[3, 1] - eye_mid_y) / np.hypot(*(stable[1] - stable[0]))   # mouth drop below the eyes, in eye distances
K = (stable[2, 1] - eye_mid_y) / (stable[3, 1] - eye_mid_y)               # nose position between eyes and mouth

def points(g):
    fs = face.detectMultiScale(g, 1.1, 5)
    if not len(fs): return None
    x, y, w, h = max(fs, key=lambda r: r[2] * r[3])
    es = sorted(eye.detectMultiScale(g[y:y + h // 2, x:x + w], 1.1, 5), key=lambda e: -e[2] * e[3])[:2]
    if len(es) < 2: return None
    r_eye, l_eye = sorted([(x + ex + ew / 2, y + ey + eh / 2) for ex, ey, ew, eh in es])   # image left = subject's right
    mid = ((r_eye[0] + l_eye[0]) / 2, (r_eye[1] + l_eye[1]) / 2)
    ms = smile.detectMultiScale(g[y + h // 2:y + h, x:x + w], 1.3, 15)
    if len(ms):
        mx, my, mw, mh = max(ms, key=lambda m: m[2] * m[3]); mouth = (x + mx + mw / 2, y + h // 2 + my + mh / 2)
    else:
        ex_, ey_ = l_eye[0] - r_eye[0], l_eye[1] - r_eye[1]
        mouth = (mid[0] - ey_ * RATIO, mid[1] + ex_ * RATIO)
    nose = (mid[0] + K * (mouth[0] - mid[0]), mid[1] + K * (mouth[1] - mid[1]))
    return np.array([r_eye, l_eye, nose, mouth], float)

def patches_for(path):
    cap, frames = cv2.VideoCapture(path), []
    while True:
        ok, f = cap.read()
        if not ok: break
        frames.append(f)
    lm = [points(cv2.cvtColor(f, cv2.COLOR_BGR2GRAY)) for f in frames]
    valid = [k for k, p in enumerate(lm) if p is not None]
    if not valid: raise SystemExit(f"no eyes found in {path}")
    for a, b in zip(valid, valid[1:]):
        for k in range(1, b - a): lm[a + k] = lm[a] + k / (b - a) * (lm[b] - lm[a])
    for k in range(valid[0]): lm[k] = lm[valid[0]]
    for k in range(valid[-1] + 1, len(lm)): lm[k] = lm[valid[-1]]
    out = []
    for i, f in enumerate(frames):
        m = min(6, i, len(lm) - 1 - i)
        sm = np.mean([lm[x] for x in range(i - m, i + m + 1)], axis=0); sm += lm[i].mean(0) - sm.mean(0)
        g = cv2.cvtColor(cv2.cvtColor(f, cv2.COLOR_BGR2RGB), cv2.COLOR_RGB2GRAY)
        M = cv2.estimateAffinePartial2D(sm, stable, method=cv2.LMEDS)[0]
        wp = cv2.warpAffine(g, M, (256, 256), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
        cx, cy = (sm @ M[:, :2].T + M[:, 2])[3]
        y0, x0 = int(round(np.clip(cy - 48, 0, 256))), int(round(np.clip(cx - 48, 0, 256)))
        out.append(wp[y0:y0 + 96, x0:x0 + 96])
    return np.stack(out), len(valid), len(frames)

conf = json.load(open(A.conf, "rb"))[2]
args = argparse.Namespace(**conf); args.ctc_type = "builtin"
tokens = list(args.char_list); odim = len(tokens)
model = E2E(odim, args).eval()
model.load_state_dict(torch.load(A.weights, map_location="cpu", weights_only=True))

def decode(p96, beam):
    x = torch.tensor(p96[:, 4:92, 4:92] / 255.0, dtype=torch.float32)
    x = ((x - 0.421) / 0.165).unsqueeze(0)
    with torch.no_grad():
        enc = model.encode(x)
        sc = model.scorers(); sc["length_bonus"] = LengthBonus(odim)
        bs = BatchBeamSearch(beam_size=beam, vocab_size=odim, weights=dict(decoder=0.9, ctc=0.1, length_bonus=0.5), scorers=sc,
                             sos=odim - 1, eos=odim - 1, token_list=tokens, pre_beam_score_key="decoder").eval()
        h = bs(enc, maxlenratio=0.0, minlenratio=0.0)[0]
    return "".join(tokens[t] for t in h.yseq[1:-1]).replace("<space>", " ").replace("<unk>", "").strip()

os.makedirs(A.out, exist_ok=True)
man = json.load(open(os.path.join(A.grid, "manifest.json")))
res = []
for c in man["clips"]:
    p, found, n = patches_for(os.path.join(A.grid, c["video"]))
    p.astype(np.uint8).tofile(os.path.join(A.out, f"{c['video']}.u8"))
    t = time.time(); b10 = decode(p, 10); t10 = time.time() - t; b40 = decode(p, 40)
    res.append(dict(clip=c["video"], ref=c["transcript"], frames=n, faceFrames=found, torch_b10=b10, torch_b40=b40, sec_b10=round(t10, 2)))
    print(f"{c['video']:11s} faces {found}/{n} | ref: {c['transcript']:32s} | beam 10: {b10.lower():34s} | beam 40: {b40.lower()}")
json.dump(res, open(os.path.join(A.out, "torch.json"), "w"), indent=1)
