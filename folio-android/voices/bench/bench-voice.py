"""How fast the natural voice makes speech on this processor: load time, seconds of work for a second of
speech (below 1 is faster than listening), and memory, for a model file and a number of threads.
Usage: bench-voice.py <pack folder> <model file> <threads> [threads …]"""
import os
import resource
import sys
import time

import sherpa_onnx

LINES = [
    (3, 'There was a table set out under a tree in front of the house, and the March Hare and the Hatter were having tea at it.'),
    (2, "I don't see any wine,"),
    (3, 'she remarked.'),
    (16, 'You might just as well say that I see what I eat is the same thing as I eat what I see!'),
    (3, 'said the Hatter, and here the conversation dropped, and the party sat silent for a minute.'),
]


def main():
    d, model = sys.argv[1], sys.argv[2]
    for threads in [int(x) for x in sys.argv[3:]] or [4]:
        t0 = time.time()
        tts = sherpa_onnx.OfflineTts(sherpa_onnx.OfflineTtsConfig(
            model=sherpa_onnx.OfflineTtsModelConfig(
                kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(
                    model=model, voices=f'{d}/voices.bin', tokens=f'{d}/tokens.txt', data_dir=f'{d}/espeak-ng-data',
                    lexicon=f'{d}/lexicon-us-en.txt', lang='en-us'),
                num_threads=threads, provider='cpu'),
            max_num_sentences=1))
        load = time.time() - t0
        tts.generate('Hello there.', sid=3, speed=1.0)  # the first line warms the engine up
        made = heard = 0.0
        for sid, text in LINES:
            t0 = time.time()
            a = tts.generate(text, sid=sid, speed=1.0)
            made += time.time() - t0
            heard += len(a.samples) / a.sample_rate
        rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
        print(f'{os.path.basename(model):28} {threads} threads: load {load:4.1f} s, {made / heard:5.2f} s of work per second of speech '
              f'({heard:.1f} s made in {made:.1f} s), {rss:.0f} MB', flush=True)
        del tts


main()
