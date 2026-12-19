// Turning pages like a real book (the "Turn pages like a real book" setting, in the Pages layout).
//
// When the page changes, a picture of the page that turns is laid over the reader as a leaf cut into
// thin vertical strips, and the leaf is bent the way paper bends: the free edge lifts and rolls over a
// curl that travels towards the spine, and the part that has rolled over lies on top, back side up,
// until the whole page has turned and lies flat on the other side. The curl tightens as it reaches the
// spine, so the page lands flat. Each strip is shaded by how it faces the light (dark inside the curl,
// a soft sheen on its back), the curl throws a shadow on the page it uncovers and the rolled-over part
// throws one on the paper under its edge. Going forward, the old page turns away and the new one is
// already underneath; going back, the previous page rolls back onto the old one. With two pages side by
// side, the back of the turning leaf is the page that lands on the other side. A finger can hold the
// leaf (see ReaderEngine): the edge it holds follows it, and letting go finishes or undoes the turn.

import { clamp } from '../util.js';

const STRIP_PX = 16; // about how wide each strip is, in CSS pixels
const CURL = 0.14; // radius of the curl, as a share of the page width
const FLATTEN = 0.3; // over the last 30% of the way to the spine the curl tightens and the page lands flat
const MAX_DPR = 2;
export const TURN_MS = 680;
export const turnStats = { started: 0 };
const HL = ['yellow', 'green', 'blue', 'pink', 'purple'];
const RAD = Math.PI / 180;

export const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
export const turnDpr = () => Math.min(MAX_DPR, globalThis.devicePixelRatio || 1);

/** How the reader shows pages right now: page colour, the theme's filter, highlight colours. */
export function pageLook(reader, sampleDiv) {
  const cs = getComputedStyle(reader);
  const hl = {};
  for (const k of HL) hl[k] = cs.getPropertyValue(`--hl-${k}`).trim() || '#FFE45C';
  const wrap = sampleDiv?.querySelector('.canvasWrapper');
  const filter = wrap && wrap.isConnected ? getComputedStyle(wrap).filter : 'none';
  const bg = cs.getPropertyValue('--page-bg').trim() || '#FFFFFF';
  const dark = /^(dusk|night)$/.test(reader.dataset.pageTheme || '');
  return { hl, filter: filter || 'none', bg, dark, dpr: turnDpr() };
}

const pageCanvas = (div) => div?.querySelector('.canvasWrapper canvas') || div?.querySelector('canvas');

/** The paper's colour as the reader shows it (through the theme's filter), from the page's corners. */
function paperColor(src, filter) {
  try {
    const c = document.createElement('canvas');
    c.width = 8;
    c.height = 2;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (filter && filter !== 'none') g.filter = filter;
    const k = Math.max(2, Math.round(Math.min(src.width, src.height) * 0.015));
    [[k, k], [src.width - 2 * k, k], [k, src.height - 2 * k], [src.width - 2 * k, src.height - 2 * k]]
      .forEach(([x, y], i) => g.drawImage(src, x, y, k, k, i * 2, 0, 2, 2));
    const d = g.getImageData(0, 0, 8, 2).data;
    const corners = [0, 1, 2, 3].map((i) => {
      const o = i * 8; // the first pixel of each corner's 2x2 block
      return [d[o], d[o + 1], d[o + 2]];
    }).sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));
    const mid = [0, 1, 2].map((j) => Math.round((corners[1][j] + corners[2][j]) / 2)); // the middle two, in case one corner has a picture
    return `rgb(${mid.join(',')})`;
  } catch {
    return null;
  }
}

/** True when PDF.js has drawn the page (its canvas has pixels). */
export function isPainted(div) {
  const c = pageCanvas(div);
  return !!(c && c.width > 1 && c.height > 1 && !div.querySelector('.loadingIcon:not(.notVisible)'));
}

/**
 * A picture of a page as the reader sees it: the PDF.js canvas through the theme's filter, then the
 * highlights. `back` paints the other side of the paper instead, with the page faintly showing
 * through. Without a drawn page it's blank paper.
 */
export function paintPage(div, w, h, look, { back = false } = {}) {
  const c = document.createElement('canvas');
  c.width = Math.max(2, Math.round(w * look.dpr));
  c.height = Math.max(2, Math.round(h * look.dpr));
  const g = c.getContext('2d');
  const src = div && pageCanvas(div);
  const drawn = src && src.width >= 2;
  g.fillStyle = (back && drawn && paperColor(src, look.filter)) || look.bg;
  g.fillRect(0, 0, c.width, c.height);
  if (!drawn) return c;
  g.save();
  if (look.filter && look.filter !== 'none') g.filter = look.filter;
  if (back) {
    g.globalAlpha = 0.07;
    g.translate(c.width, 0);
    g.scale(-1, 1);
  }
  try { g.drawImage(src, 0, 0, c.width, c.height); } catch { /* a canvas PDF.js just released */ }
  g.restore();
  if (!back) {
    g.save();
    g.globalCompositeOperation = look.dark ? 'source-over' : 'multiply';
    g.globalAlpha = look.dark ? 0.36 : 0.88;
    for (const el of div.querySelectorAll('.hl-layer .hl')) {
      const color = HL.find((k) => el.classList.contains(`hl-${k}`)) || 'yellow';
      const pct = (v) => (parseFloat(v) || 0) / 100;
      g.fillStyle = look.hl[color];
      g.fillRect(pct(el.style.left) * c.width, pct(el.style.top) * c.height, pct(el.style.width) * c.width, pct(el.style.height) * c.height);
    }
    g.restore();
  }
  return c;
}

/** A point on the turning page, `s` pixels from the spine: [x from the spine, height above the page]. */
function at(s, X, R) {
  if (s <= X) return [s, 0];
  const arc = s - X;
  if (R < 1e-3) return [X - arc, 0];
  const half = Math.PI * R;
  if (arc <= half) {
    const phi = arc / R;
    return [X + R * Math.sin(phi), R * (1 - Math.cos(phi))];
  }
  return [X - (arc - half), 2 * R];
}

/** How far the paper at `s` has turned: 0 lying flat, π turned over. */
const slope = (s, X, R) => (s <= X ? 0 : R < 1e-3 ? Math.PI : Math.min(Math.PI, (s - X) / R));

/** Light on the printed side (facing the reader while the page lies flat): darker inside the curl. */
const frontLight = (phi) => 1 - 0.55 * (1 - Math.max(0, Math.cos(phi)) ** 0.85);

/** Light on the back of the leaf (facing the reader once turned over): a sheen near the top of the curl,
 * darker as the curl falls away, and the rolled-over paper a shade greyer than the page while it's up. */
const backLight = (phi, sheen, up) => {
  const psi = Math.PI - phi;
  const c = Math.max(0, Math.cos(psi));
  return 1 - 0.05 * up - 0.66 * (1 - c) + sheen * Math.exp(-(((psi - 0.6) / 0.32) ** 2));
};

const tone = (v) => (v < 1 ? `rgba(0,0,0,${(1 - v).toFixed(3)})` : `rgba(255,255,255,${Math.min(0.4, v - 1).toFixed(3)})`);
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/**
 * One turning leaf over the reader.
 *   host      positioned element that holds the reader viewport (the overlay goes in it)
 *   viewport  the scrolling viewport: the overlay covers and is clipped to it
 *   rect      where the leaf lies before it turns, in client pixels ({ left, top, width, height })
 *   spine     'left' or 'right': the edge the leaf turns around
 *   front     picture on the leaf's face, back: picture that shows once it has turned over
 *   under     [{ rect, canvas }]: pictures that lie under the leaf while it turns
 *   from, to  0 = lying on its own side, 1 = turned over onto the other side
 *   clip      hide what turns past the spine (a single page: there is no page on the other side)
 */
export class BookTurn {
  constructor({ host, viewport, rect, spine, front, back, under = [], from = 0, to = 1, dpr, clip = false, dark = false }) {
    this.spine = spine;
    this.from = from;
    this.to = to;
    this.dpr = dpr;
    this.done = false;
    turnStats.started++;
    const h = host.getBoundingClientRect();
    const v = viewport.getBoundingClientRect();
    const wrap = document.createElement('div');
    wrap.className = 'turn-wrap';
    wrap.setAttribute('aria-hidden', 'true');
    Object.assign(wrap.style, { left: `${v.left - h.left}px`, top: `${v.top - h.top}px`, width: `${v.width}px`, height: `${v.height}px` });
    const W = rect.width;
    const H = rect.height;
    const x = rect.left - v.left;
    const y = rect.top - v.top;
    const spineX = spine === 'left' ? x : x + W;
    this.W = W;
    this.H = H;
    this.R0 = Math.max(16, W * CURL);
    this.mir = spine === 'left' ? 1 : -1; // on screen, x = spineX + mir * (distance from the spine)
    wrap.style.perspectiveOrigin = `${clip ? x + W / 2 : spineX}px ${y + H / 2}px`;
    wrap.style.perspective = `${Math.round(Math.max(1500, W * 4))}px`;
    if (clip) wrap.style.clipPath = spine === 'left' ? `inset(0 0 0 ${Math.max(0, spineX)}px)` : `inset(0 ${Math.max(0, v.width - spineX)}px 0 0)`;
    for (const u of under) {
      const el = u.canvas;
      el.className = 'turn-under';
      Object.assign(el.style, { left: `${u.rect.left - v.left}px`, top: `${u.rect.top - v.top}px`, width: `${u.rect.width}px`, height: `${u.rect.height}px` });
      wrap.append(el);
    }
    // the shadow the curl throws on the page it uncovers
    const castW = Math.max(26, this.R0 * 1.5);
    const cast = document.createElement('div');
    cast.className = 'turn-cast';
    Object.assign(cast.style, {
      left: `${spine === 'left' ? spineX : spineX - castW}px`, top: `${y}px`, width: `${castW}px`, height: `${H}px`,
      backgroundImage: `linear-gradient(${spine === 'left' ? 90 : 270}deg, rgba(0,0,0,.42), rgba(0,0,0,.14) 35%, rgba(0,0,0,0))`,
    });
    wrap.append(cast);
    this.cast = cast;

    const leaf = document.createElement('div');
    leaf.className = 'turn-leaf';
    Object.assign(leaf.style, { left: `${x}px`, top: `${y}px`, width: `${W}px`, height: `${H}px` });
    // the shadow the rolled-over part throws just past its edge
    const flapW = Math.max(14, this.R0 * 0.9);
    const flap = document.createElement('div');
    flap.className = 'turn-flap-shadow';
    Object.assign(flap.style, {
      left: `${spine === 'left' ? -flapW : W}px`, width: `${flapW}px`, height: `${H}px`,
      backgroundImage: `linear-gradient(${spine === 'left' ? 90 : 270}deg, rgba(0,0,0,0), rgba(0,0,0,.22))`,
    });
    this.flap = flap;
    this.flapW = flapW;
    const n = clamp(Math.round(W / STRIP_PX), 16, 44);
    const w = W / n;
    this.strips = [];
    for (let i = 0; i < n; i++) {
      const s = document.createElement('div');
      s.className = 'turn-strip';
      Object.assign(s.style, { left: `${spine === 'left' ? i * w : W - (i + 1) * w}px`, width: `${w}px`, height: `${H}px`, transformOrigin: spine === 'left' ? '0 50%' : '100% 50%' });
      const f = document.createElement('div');
      f.className = 'turn-face';
      const fc = document.createElement('canvas');
      const fs = document.createElement('i');
      fs.className = 'turn-shade';
      f.append(fc, fs);
      const b = document.createElement('div');
      b.className = 'turn-face turn-back';
      const bc = document.createElement('canvas');
      const bs = document.createElement('i');
      bs.className = 'turn-shade';
      b.append(bc, bs);
      s.append(f, b);
      leaf.append(s);
      this.strips.push({ el: s, fc, bc, fs, bs });
    }
    leaf.append(flap);
    wrap.append(leaf);
    this.wrap = wrap;
    this.sheen = dark ? 0.035 : 0.13; // a dark page hardly shines
    this.setFace('front', front);
    this.setFace('back', back);
    this.set(0);
    host.append(wrap);
  }

  /** Cuts a picture into the strips' faces. Front pictures run from the spine outward on the leaf's
   * own side; back pictures are seen after the turn, on the other side of the spine. A page turning
   * over shows no back for its first frames, so its back is cut a few strips a frame, from the free
   * edge in (and at once for any strip that is already showing it). */
  setFace(which, picture) {
    if (!picture) return;
    const n = this.strips.length;
    if (which === 'front') {
      for (let i = 0; i < n; i++) this._cut(i, 'front', picture);
      return;
    }
    this.backPic = picture;
    this.backCut = new Array(n).fill(false);
    cancelAnimationFrame(this.backRaf);
    if (this.from > this.to) { // coming back: the back shows from the start
      for (let i = 0; i < n; i++) this._cutBack(i);
      return;
    }
    const chunk = () => {
      if (this.done) return;
      let k = 0;
      for (let i = n - 1; i >= 0 && k < 6; i--) if (!this.backCut[i]) { this._cutBack(i); k++; }
      if (this.backCut.includes(false)) this.backRaf = requestAnimationFrame(chunk);
    };
    this.backRaf = requestAnimationFrame(chunk);
  }

  _cutBack(i) {
    if (this.backCut[i]) return;
    this._cut(i, 'back', this.backPic);
    this.backCut[i] = true;
  }

  _cut(i, which, picture) {
    const n = this.strips.length;
    const pw = picture.width;
    const ph = picture.height;
    const sw = pw / n;
    const s = this.strips[i];
    const c = which === 'front' ? s.fc : s.bc;
    // which slice of the picture this strip shows on that face
    const fromLeft = which === 'front' ? (this.spine === 'left' ? i : n - 1 - i) : (this.spine === 'left' ? n - 1 - i : i);
    const sx = Math.max(0, Math.floor(fromLeft * sw));
    const sWidth = Math.min(pw - sx, Math.ceil(sw) + 1); // one pixel of overlap hides seams between strips
    c.width = Math.max(1, sWidth);
    c.height = ph;
    c.getContext('2d').drawImage(picture, sx, 0, sWidth, ph, 0, 0, sWidth, ph);
  }

  /** The curl at turn g (0 lying flat on its own side, 1 turned over): where it is and how round. */
  _shape(g) {
    const X = this.W * (1 - g);
    return { X, R: this.R0 * Math.min(1, X / (FLATTEN * this.W)) };
  }

  _g(p) {
    return clamp(this.from + (this.to - this.from) * p, 0, 1);
  }

  /** Where the part a finger holds is, from the spine: the free edge while turning a page over, the
   * front of the curl while one comes back. */
  _handle(g) {
    const { X, R } = this._shape(g);
    const W = this.W;
    if (this.from < this.to) return at(W, X, R)[0];
    if (R < 1e-3) return X;
    return W - X >= (Math.PI / 2) * R ? X + R : X + R * Math.sin((W - X) / R);
  }

  /** Progress (0…1) at which the part a finger holds has moved `dist` pixels in the turning direction. */
  progressFor(dist) {
    const fwd = this.from < this.to;
    const target = fwd ? this.W - dist : dist;
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 22; k++) {
      const mid = (lo + hi) / 2;
      const h = this._handle(this._g(mid));
      if (fwd ? h > target : h < target) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }

  /** Puts the leaf at progress p (0…1, already eased) between its two sides. */
  set(p) {
    this.p = p;
    const { X, R } = this._shape(this._g(p));
    const W = this.W;
    const n = this.strips.length;
    const w = W / n;
    const mir = this.mir;
    const sheen = this.sheen;
    const up = R / this.R0; // 1 while the curl is round, 0 once the page has landed
    let P = at(0, X, R);
    let phi0 = slope(0, X, R);
    for (let i = 0; i < n; i++) {
      const s0 = i * w;
      const Q = at(s0 + w, X, R);
      const phi1 = slope(s0 + w, X, R);
      const ang = Math.atan2(Q[1] - P[1], Q[0] - P[0]); // 0 flat, π turned over
      if (ang > 1.2 && this.backCut && !this.backCut[i]) this._cutBack(i);
      const st = this.strips[i];
      const tf = `translate3d(${((P[0] - s0) * mir).toFixed(2)}px,0,${P[1].toFixed(2)}px) rotateY(${((-ang * mir) / RAD).toFixed(2)}deg)`;
      if (st.tf !== tf) { st.el.style.transform = tf; st.tf = tf; }
      // shading runs across each strip from the slope at its spine side to the slope at its outer side
      const spineLeft = this.spine === 'left';
      const f0 = tone(frontLight(phi0));
      const f1 = tone(frontLight(phi1));
      const b0 = tone(backLight(phi0, sheen, up));
      const b1 = tone(backLight(phi1, sheen, up));
      const fg = `linear-gradient(90deg,${spineLeft ? f0 : f1},${spineLeft ? f1 : f0})`;
      const bg = `linear-gradient(90deg,${spineLeft ? b1 : b0},${spineLeft ? b0 : b1})`; // the back is seen mirrored
      if (st.fg !== fg) { st.fs.style.backgroundImage = fg; st.fg = fg; }
      if (st.bg !== bg) { st.bs.style.backgroundImage = bg; st.bg = bg; }
      P = Q;
      phi0 = phi1;
    }
    const arc = W - X; // how much of the page has lifted
    const forming = smooth(0, (Math.PI / 2) * this.R0, arc);
    const landing = up;
    // the curl's front edge, where the uncovered page starts
    const ext = R < 1e-3 ? X : arc >= (Math.PI / 2) * R ? X + R : X + R * Math.sin(arc / R);
    this.cast.style.transform = `translateX(${((ext - 3) * mir).toFixed(2)}px)`;
    this.cast.style.opacity = (forming * landing).toFixed(3);
    const edge = at(W, X, R)[0];
    this.flap.style.transform = `translate3d(${(edge * mir).toFixed(2)}px,0,0.6px)`;
    this.flap.style.opacity = (smooth(Math.PI * R, Math.PI * R * 1.3 + 1, arc) * landing).toFixed(3);
  }
  /** Animates from the current progress to `target` (0 or 1). Resolves when it gets there. */
  play(target = 1, ms = TURN_MS) {
    const start = this.p ?? 0;
    const span = Math.abs(target - start);
    const dur = Math.max(120, ms * span);
    return new Promise((resolve) => {
      const t0 = performance.now();
      const step = (now) => {
        if (this.done) return resolve();
        const k = clamp((now - t0) / dur, 0, 1);
        this.set(start + (target - start) * easeInOut(k));
        if (k < 1) this.raf = requestAnimationFrame(step);
        else resolve();
      };
      this.raf = requestAnimationFrame(step);
    });
  }

  end() {
    this.done = true;
    cancelAnimationFrame(this.raf);
    cancelAnimationFrame(this.backRaf);
    this.wrap.remove();
  }
}
