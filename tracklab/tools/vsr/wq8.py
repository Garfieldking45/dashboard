"""Weight-only int8 storage for an ONNX graph: each large weight tensor (used directly as a MatMul, Gemm or
Conv weight, or a Gather embedding table) becomes int8 per output channel plus a float scale, followed by
DequantizeLinear. ONNX Runtime folds that back to float32 when the session loads, so inference arithmetic
is unchanged float32 and only the download shrinks (about 4x). Other constants (positional tables, masks)
stay float32.   Usage: python wq8.py in.onnx out.onnx"""
import sys, os, numpy as np, onnx
from onnx import numpy_helper, helper, TensorProto

src, dst = sys.argv[1], sys.argv[2]
FP16 = "--fp16" in sys.argv[3:]          # store weights as float16 + Cast instead of int8 + DequantizeLinear
m = onnx.load(src); g = m.graph
WEIGHT_SLOT = {"MatMul": 1, "Gemm": 1, "Conv": 1, "Gather": 0}
consumers = {}
for n in g.node:
    for k, name in enumerate(n.input): consumers.setdefault(name, []).append((n, k))

new_inits, new_nodes, done, kept = [], [], 0, 0
for init in list(g.initializer):
    if init.data_type != TensorProto.FLOAT or np.prod(init.dims) < 4096 or len(init.dims) < 2: continue
    # Follow Identity nodes (the exporter shares equal tensors through them) to the real consumers
    uses, stack = [], list(consumers.get(init.name, []))
    while stack:
        n, k = stack.pop()
        if n.op_type == "Identity": stack += consumers.get(n.output[0], [])
        else: uses.append((n, k))
    if not uses or not all(WEIGHT_SLOT.get(n.op_type) == k for n, k in uses): kept += 1; continue
    w = numpy_helper.to_array(init).astype(np.float32)
    if FP16:
        g.initializer.remove(init)
        new_inits.append(numpy_helper.from_array(w.astype(np.float16), init.name + "_h"))
        new_nodes.append(helper.make_node("Cast", [init.name + "_h"], [init.name], to=TensorProto.FLOAT, name=init.name + "_cast"))
        done += 1; continue
    # MatMul weights are [in, out] (scale per column); Conv [out, in, ...] and Gather tables [rows, dim] per row
    axis = 1 if all(n.op_type == "MatMul" for n, _ in uses) else 0
    red = tuple(i for i in range(w.ndim) if i != axis)
    scale = np.maximum(np.abs(w).max(axis=red), 1e-12) / 127.0
    shp = [1] * w.ndim; shp[axis] = -1
    q = np.clip(np.round(w / scale.reshape(shp)), -127, 127).astype(np.int8)
    g.initializer.remove(init)
    new_inits += [numpy_helper.from_array(q, init.name + "_q"), numpy_helper.from_array(scale.astype(np.float32), init.name + "_scale")]
    new_nodes.append(helper.make_node("DequantizeLinear", [init.name + "_q", init.name + "_scale"], [init.name], axis=axis, name=init.name + "_dq"))
    done += 1
g.initializer.extend(new_inits)
for n in reversed(new_nodes): g.node.insert(0, n)
if m.opset_import[0].version < 13: m.opset_import[0].version = 13
onnx.checker.check_model(m)
onnx.save(m, dst)
print(f"{os.path.basename(src)}: {done} weight tensors stored as {'float16' if FP16 else 'int8'} ({kept} other large constants kept float), "
      f"{os.path.getsize(src)/1e6:.1f} MB -> {os.path.getsize(dst)/1e6:.1f} MB")
