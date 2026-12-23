"""Where a voice model's time goes, by kind of operation, and what other ways of storing or computing its weights
would give. Usage: bench-ops.py <kokoro-multi-lang-v1_0 folder> <int8 model.onnx> <work folder> [threads]"""
import collections
import json
import os
import sys
import time

import numpy as np
import onnx
import onnxruntime as ort
from onnx import TensorProto

full_dir, int8, work = sys.argv[1:4]
threads = int(sys.argv[4]) if len(sys.argv) > 4 else 4
os.makedirs(work, exist_ok=True)
full = f'{full_dir}/model.onnx'


def snake(src, out):
    """The voice's activations are x + sin(ax)^2 / a. The runtime works sines out on one core; this writes sin^2 as a
    short polynomial of the distance to the nearest multiple of pi, which it spreads over all of them."""
    from onnx import helper, numpy_helper
    m = onnx.load(src)
    g = m.graph
    r2 = np.linspace(0, 0.25, 20001)
    y = np.sin(np.pi * np.sqrt(r2)) ** 2
    a = np.stack([r2 ** k for k in range(1, 6)], 1)
    c = np.linalg.lstsq(a, y, rcond=None)[0]
    print('  polynomial error', float(np.abs(a @ c - y).max()))
    consts = {'pi_inv': 1 / np.pi, **{f'c{k}': c[k] for k in range(5)}}
    g.initializer.extend(numpy_helper.from_array(np.array(v, dtype=np.float32), 'snake_' + k) for k, v in consts.items())
    users = collections.defaultdict(list)
    for n in g.node:
        for i in n.input:
            users[i].append(n)
    nodes = []
    skip = set()
    for n in g.node:
        nxt = users[n.output[0]]
        if n.op_type == 'Sin' and len(nxt) == 1 and nxt[0].op_type == 'Pow':
            u, end, b = n.input[0], nxt[0].output[0], n.output[0]
            skip.add(nxt[0].name)
            step = [('Mul', [u, 'snake_pi_inv'], b + '_y'), ('Round', [b + '_y'], b + '_k'), ('Sub', [b + '_y', b + '_k'], b + '_r'),
                    ('Mul', [b + '_r', b + '_r'], b + '_q'), ('Mul', [b + '_q', 'snake_c4'], b + '_p4')]
            for k in (3, 2, 1, 0):
                step += [('Add', [b + f'_p{k + 1}', f'snake_c{k}'], b + f'_a{k}'), ('Mul', [b + f'_a{k}', b + '_q'], end if k == 0 else b + f'_p{k}')]
            nodes += [helper.make_node(op, i, [o], name=o + '_n') for op, i, o in step]
        elif n.name not in skip:
            nodes.append(n)
    del g.node[:]
    g.node.extend(nodes)
    onnx.save(m, out)


def variants():
    only = os.environ.get('ONLY')
    for name, path in all_variants():
        if not only or name.split()[0] in only.split(','):
            yield name, path


def all_variants():
    yield 'full', full
    yield 'int8', int8
    out = f'{work}/snake.onnx'
    if not os.path.exists(out):
        snake(full, out)
    yield 'sines as a polynomial', out
    # only the matrix products in 8 bits: phones have instructions for those
    from onnxruntime.quantization import QuantType, quantize_dynamic
    out = f'{work}/matmul8.onnx'
    if not os.path.exists(out):
        quantize_dynamic(full, out, op_types_to_quantize=['MatMul', 'Gemm', 'LSTM'], weight_type=QuantType.QInt8, per_channel=True)
    yield 'matrix products in 8 bits', out
    # half-precision arithmetic, which newer phones do twice as fast
    out = f'{work}/half.onnx'
    if not os.path.exists(out):
        from onnxruntime.transformers.float16 import convert_float_to_float16
        m = convert_float_to_float16(onnx.load(full), keep_io_types=True, op_block_list=[
            'LSTM', 'Resize', 'RandomNormalLike', 'Range', 'CumSum', 'STFT', 'Pow', 'ReduceMean', 'InstanceNormalization', 'Sin', 'Cos', 'Atan', 'Exp', 'Sqrt', 'Reciprocal',
            'Gather', 'MatMul', 'Softmax', 'Erf', 'Div', 'Where', 'Round', 'Clip', 'Gemm', 'ScatterND', 'NonZero', 'ConstantOfShape'])
        onnx.save(m, out)
    yield 'convolutions in half precision', out


def inputs(sess):
    ids = np.array([[0] + [43 + (i * 7) % 40 if i % 6 else 16 for i in range(90)] + [0]], dtype=np.int64)
    style = np.fromfile(f'{full_dir}/voices.bin', dtype=np.float32).reshape(-1, 510, 1, 256)[3, 90]
    feed = {}
    for i in sess.get_inputs():
        if 'int' in i.type and len(i.shape) == 2:
            feed[i.name] = ids
        elif len(i.shape) == 2:
            feed[i.name] = style.reshape(1, 256)
        else:
            feed[i.name] = np.array([1], dtype=np.int32 if 'int32' in i.type else np.float32)
    return feed


for name, path in variants():
    try:
        so = ort.SessionOptions()
        so.intra_op_num_threads = threads
        so.enable_profiling = True
        so.profile_file_prefix = f'{work}/prof'
        so.log_severity_level = 3
        s = ort.InferenceSession(path, so, providers=['CPUExecutionProvider'])
        feed = inputs(s)
        s.run(None, feed)
        t0 = time.time()
        for _ in range(2):
            out = s.run(None, feed)[0]
        took = (time.time() - t0) / 2
        secs = out.size / 24000
        ops = collections.Counter()
        for e in json.load(open(s.end_profiling())):
            if e.get('cat') == 'Node' and e['name'].endswith('_kernel_time'):
                ops[e['args']['op_name']] += e['dur']
        total = sum(ops.values())
        print(f'{ort.__version__} {name:32} {threads} threads: {took / secs:.2f} s of work per second ({os.path.getsize(path) / 1e6:.0f} MB) | '
              + ', '.join(f'{k} {100 * v / total:.0f}%' for k, v in ops.most_common(7)), flush=True)
    except Exception as e:  # a variant this runtime can't run
        print(f'{name:32} failed: {str(e)[:200]}', flush=True)
