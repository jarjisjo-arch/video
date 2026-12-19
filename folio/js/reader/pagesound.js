// The sound of a paper page turning (the "Page-turn sound" setting), made on the spot with the Web
// Audio API, so there is no sound file to download or license: the soft rustle as the page leaves
// the others, its swish through the air with the crackle of paper fibres, and the light flap as it
// lands. Every turn varies a little, as real pages do.

let ctx = null;
let noise = null;
let lastAt = 0;
export const soundStats = { played: 0 };

/** Pinkish noise: paper sounds sit lower than plain white noise. */
export function makeNoise(c, seconds = 1.2) {
  const len = Math.floor(c.sampleRate * seconds);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99765 * b0 + w * 0.099046;
    b1 = 0.963 * b1 + w * 0.2965164;
    b2 = 0.57 * b2 + w * 1.0526913;
    d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.22;
  }
  return buf;
}

const rnd = (a, b) => a + Math.random() * (b - a);

function burst(c, buf, out, { at, dur, type, freq, freq2, q = 0.7, gain, attack = 0.01 }) {
  const src = c.createBufferSource();
  src.buffer = buf;
  src.playbackRate.value = rnd(0.92, 1.08);
  const f = c.createBiquadFilter();
  f.type = type;
  f.Q.value = q;
  f.frequency.setValueAtTime(freq, at);
  if (freq2) f.frequency.exponentialRampToValueAtTime(freq2, at + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(gain, at + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  src.connect(f).connect(g).connect(out);
  src.start(at, Math.random() * (buf.duration - dur - 0.1), dur + 0.05);
}

/** Schedules one page turn on any audio context (also an offline one, to listen to it in tests).
 * `landIn`: seconds until the page lands, to match a turn drawn on screen (about 0.3 s by default). */
export function scheduleTurn(c, dest, buf, t, volume = 0.8, landIn = 0) {
  const out = c.createGain();
  out.gain.value = volume * 1.8;
  const room = c.createBiquadFilter();
  room.type = 'lowpass';
  room.frequency.value = 7200;
  out.connect(room).connect(dest);
  const k = rnd(0.9, 1.12);
  // the page leaves the others: a short crisp rustle
  burst(c, buf, out, { at: t, dur: 0.075, type: 'bandpass', freq: 3200 * k, q: 0.9, gain: 0.24, attack: 0.006 });
  // its swish through the air, rising as it speeds up over the spine
  const sw = landIn ? Math.min(0.55, Math.max(0.2, landIn)) * rnd(0.88, 0.95) : rnd(0.24, 0.3);
  burst(c, buf, out, { at: t + 0.02, dur: sw, type: 'bandpass', freq: 650 * k, freq2: 2100 * k, q: 0.55, gain: 0.55, attack: sw * (landIn ? 0.5 : 0.4) });
  // the crackle of paper fibres along the way
  for (let i = 0; i < 6; i++) {
    burst(c, buf, out, { at: t + 0.03 + Math.random() * sw * 0.85, dur: 0.012, type: 'highpass', freq: 3600, q: 0.5, gain: rnd(0.05, 0.13), attack: 0.002 });
  }
  // the light flap as it lands
  const land = t + sw + rnd(0, 0.03);
  burst(c, buf, out, { at: land, dur: 0.1, type: 'lowpass', freq: 950 * k, freq2: 280, q: 0.8, gain: 0.5, attack: 0.004 });
  burst(c, buf, out, { at: land + 0.004, dur: 0.05, type: 'bandpass', freq: 1800 * k, q: 1.2, gain: 0.12, attack: 0.003 });
  return land + 0.12 - t;
}

/** Plays a page turn. Turns in quick succession are played softer, like a thumb riffling pages. */
export function playPageTurn({ volume = 0.8, landIn = 0 } = {}) {
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AC) return false;
  try {
    if (!ctx) {
      ctx = new AC();
      noise = makeNoise(ctx);
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const now = performance.now();
    const quick = now - lastAt < 260;
    lastAt = now;
    scheduleTurn(ctx, ctx.destination, noise, ctx.currentTime + 0.005, quick ? volume * 0.55 : volume, landIn);
    soundStats.played++;
    return true;
  } catch (e) {
    console.warn('page-turn sound', e);
    return false;
  }
}
