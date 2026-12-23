"""Makes the voice model a small download without making it slow.

The usual "int8" models do their arithmetic in 8 bits, which for a voice model (mostly convolutions) is several
times slower on a phone's processor than ordinary arithmetic. This keeps the arithmetic as it is and only
stores the weights in 8 bits, a scale for each channel; ONNX Runtime multiplies them back out when it loads
the model (constant folding), so the model runs exactly as fast as the full one, from a quarter of the bytes.
Usage: shrink-model.py <model.onnx> <out.onnx>"""
import sys

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

SMALL = 4096  # tensors with fewer values stay as they are: they cost little, and biases and scales matter most


def scales(w, axis):
    other = tuple(i for i in range(w.ndim) if i != axis)
    s = np.abs(w).max(axis=other, keepdims=True) / 127.0
    s[s == 0] = 1.0
    return s.astype(np.float32)


def quantize(w):
    """The weights in 8 bits, with a scale for each row of whichever axis loses the least."""
    best = None
    for axis in range(w.ndim):
        if w.shape[axis] > w.size // 16:  # too many scales to be worth it
            continue
        s = scales(w, axis)
        q = np.clip(np.rint(w / s), -127, 127).astype(np.int8)
        err = float(((q * s - w) ** 2).sum())
        if best is None or err < best[0]:
            best = (err, q, s)
    return best


def main(src, out):
    model = onnx.load(src)
    g = model.graph
    keep, new, nodes = [], [], []
    lost = total = 0.0
    n8 = 0
    for t in g.initializer:
        w = numpy_helper.to_array(t) if t.data_type == TensorProto.FLOAT else None
        got = quantize(w) if w is not None and w.ndim >= 2 and w.size >= SMALL else None
        if not got:
            keep.append(t)
            continue
        err, q, s = got
        lost += err
        total += float((w ** 2).sum())
        n8 += w.size
        new += [numpy_helper.from_array(q, t.name + '_q8'), numpy_helper.from_array(s, t.name + '_scale')]
        nodes += [
            helper.make_node('Cast', [t.name + '_q8'], [t.name + '_f'], name=t.name + '_cast', to=TensorProto.FLOAT),
            helper.make_node('Mul', [t.name + '_f', t.name + '_scale'], [t.name], name=t.name + '_mul'),
        ]
    # a weight listed among the graph's inputs would hide the node that now makes it
    made = {n.output[0] for n in nodes if n.op_type == 'Mul'}
    inputs = [i for i in g.input if i.name not in made]
    del g.input[:]
    g.input.extend(inputs)
    del g.initializer[:]
    g.initializer.extend(keep + new)
    old = list(g.node)
    del g.node[:]
    g.node.extend(nodes + old)
    onnx.save(model, out)
    print(f'{n8 / 1e6:.1f}M weights in 8 bits, {10 * np.log10(total / lost):.1f} dB above what rounding changed')


main(*sys.argv[1:3])
