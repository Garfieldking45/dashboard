"""Reference mouth patches computed exactly as the model repo's MediaPipe pipeline does
(video_process.py: interpolate, smooth +/-6 frames, cv2.estimateAffinePartial2D LMEDS, cv2.warpAffine to
256x256, cut 96x96 around the transformed mouth point), on synthetic frames and face points.
Writes frames, points and patches for parity_prep.mjs. Usage: python parity_prep.py <out_dir> <mean_face.npy>"""
import sys, json, numpy as np, cv2
out, mean_face = sys.argv[1], sys.argv[2]
ref = np.load(mean_face)
stable_ref = np.vstack([ref[36:42].mean(0), ref[42:48].mean(0), ref[31:36].mean(0), ref[48:68].mean(0)])
rng = np.random.default_rng(7)
W, H, N = 360, 288, 40
yy, xx = np.mgrid[0:H, 0:W]
frames, points = [], []
for i in range(N):
    # textured frame: gradients, blobs, noise (all three color channels differ)
    f = np.stack([128 + 60 * np.sin(xx / (9 + c) + i * 0.3) * np.cos(yy / (13 - c)) + 30 * np.sin((xx + yy) / 31) for c in range(3)], -1)
    f += rng.normal(0, 8, f.shape)
    frames.append(np.clip(f, 0, 255).astype(np.uint8))
    # a face that drifts, rotates and scales, with jittery points; every 9th frame has no face
    ang = 0.15 * np.sin(i / 6); sc = 1.0 + 0.1 * np.sin(i / 9); cx, cy = 180 + 12 * np.sin(i / 7), 150 + 6 * np.cos(i / 5)
    base = np.array([[-27, -30], [27, -30], [0, 12], [0, 34]], float) * sc
    R = np.array([[np.cos(ang), -np.sin(ang)], [np.sin(ang), np.cos(ang)]])
    p = base @ R.T + [cx, cy] + rng.normal(0, 1.2, (4, 2))
    points.append(None if i % 9 == 4 else p)
# interpolate missing (video_process.interpolate_landmarks)
lm = list(points)
valid = [k for k, v in enumerate(lm) if v is not None]
for a, b in zip(valid, valid[1:]):
    for k in range(1, b - a): lm[a + k] = lm[a] + k / (b - a) * (lm[b] - lm[a])
patches = []
for idx, frame in enumerate(frames):
    m = min(12 // 2, idx, len(lm) - 1 - idx)
    sm = np.mean([lm[x] for x in range(idx - m, idx + m + 1)], axis=0)
    sm += lm[idx].mean(axis=0) - sm.mean(axis=0)
    g = cv2.cvtColor(frame, cv2.COLOR_RGB2GRAY)
    M = cv2.estimateAffinePartial2D(np.vstack([sm[x] for x in (0, 1, 2, 3)]), stable_ref, method=cv2.LMEDS)[0]
    warped = cv2.warpAffine(g, M, dsize=(256, 256), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    tl = np.matmul(sm, M[:, :2].T) + M[:, 2]
    cxp, cyp = tl[3]
    y0 = int(round(np.clip(cyp - 48, 0, 256))); x0 = int(round(np.clip(cxp - 48, 0, 256)))
    patches.append(warped[y0:y0 + 96, x0:x0 + 96])
np.stack(frames).tofile(f"{out}/frames.u8"); np.stack(patches).tofile(f"{out}/patches.u8")
json.dump(dict(W=W, H=H, N=N, points=[None if p is None else p.tolist() for p in points]), open(f"{out}/meta.json", "w"))
print(f"wrote {N} frames, {sum(p is None for p in points)} without a face, patches {np.stack(patches).shape}")
