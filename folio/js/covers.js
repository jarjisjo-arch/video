// Cover art: designed covers drawn on canvas, automatic covers from page 1,
// and cropping a photo to the 2:3 book shape.

import { canvasToBlob, hashString } from './util.js';

export const COVER_W = 600;
export const COVER_H = 900;

// Book-cloth colours: background, lettering, foil.
export const CLOTHS = [
  { id: 'bottle', name: 'Bottle green', bg: '#1F4D3F', fg: '#F2EBDD', accent: '#C9A45C' },
  { id: 'oxblood', name: 'Oxblood', bg: '#6B1F2A', fg: '#F6E9E2', accent: '#D8B26E' },
  { id: 'navy', name: 'Navy', bg: '#1C2B4A', fg: '#EEF1F7', accent: '#E1C16E' },
  { id: 'mustard', name: 'Mustard', bg: '#C8962E', fg: '#1E1A12', accent: '#3A2A10' },
  { id: 'slate', name: 'Slate', bg: '#44505C', fg: '#F1F3F5', accent: '#E8D9A8' },
  { id: 'plum', name: 'Plum', bg: '#4B2A4F', fg: '#F4E9F2', accent: '#D9B85F' },
  { id: 'teal', name: 'Teal', bg: '#1F5E63', fg: '#EAF4F2', accent: '#F0C674' },
  { id: 'rust', name: 'Rust', bg: '#9A4527', fg: '#FBEFE7', accent: '#F3D28B' },
  { id: 'charcoal', name: 'Charcoal', bg: '#24262B', fg: '#F1EFEA', accent: '#C9A45C' },
  { id: 'sage', name: 'Sage', bg: '#8FA58A', fg: '#17211A', accent: '#2E3B2C' },
  { id: 'blush', name: 'Blush', bg: '#E8B4AE', fg: '#3A1A1A', accent: '#7A2E2E' },
  { id: 'ink', name: 'Ink', bg: '#14213D', fg: '#F7F4EA', accent: '#FFE45C' },
];

export const TEMPLATES = [
  { id: 'classic', label: 'Classic' },
  { id: 'band', label: 'Band' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'swiss', label: 'Swiss' },
  { id: 'split', label: 'Split' },
];

export const clothFor = (seed) => CLOTHS[hashString(String(seed || '')) % CLOTHS.length];
export const clothById = (id) => CLOTHS.find((c) => c.id === id) || CLOTHS[0];

const SERIF = '"Literata", "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';
const SANS = '"Figtree", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const PAPER = '#F4F2ED';
const INK = '#1D1E22';

async function fontsReady() {
  if (!document.fonts?.load) return;
  try {
    await Promise.race([
      Promise.all([
        document.fonts.load(`600 40px "Literata"`),
        document.fonts.load(`800 40px "Figtree"`),
        document.fonts.load(`500 20px "Figtree"`),
      ]),
      new Promise((r) => setTimeout(r, 1500)),
    ]);
  } catch { /* fall back to system fonts */ }
}

function wrap(ctx, text, maxWidth) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (!line || ctx.measureText(test).width <= maxWidth) line = test;
    else { lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  return lines;
}

function fitText(ctx, text, { font, maxWidth, maxLines, maxSize, minSize }) {
  for (let size = maxSize; size >= minSize; size -= 2) {
    ctx.font = font(size);
    const lines = wrap(ctx, text, maxWidth);
    if (lines.length <= maxLines && lines.every((l) => ctx.measureText(l).width <= maxWidth)) return { size, lines };
  }
  ctx.font = font(minSize);
  let lines = wrap(ctx, text, maxWidth);
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, '') + '…';
  }
  return { size: minSize, lines };
}

function spaced(ctx, text, x, y, spacing, align, maxWidth) {
  const chars = [...text];
  const widths = chars.map((c) => ctx.measureText(c).width);
  let total = widths.reduce((s, w) => s + w, 0) + spacing * (chars.length - 1);
  let k = 1;
  if (maxWidth && total > maxWidth) { k = maxWidth / total; total = maxWidth; }
  let cx = align === 'center' ? x - total / 2 : align === 'right' ? x - total : x;
  ctx.save();
  ctx.textAlign = 'left';
  ctx.translate(cx, y);
  ctx.scale(k, 1);
  let off = 0;
  chars.forEach((c, i) => { ctx.fillText(c, off, 0); off += widths[i] + spacing; });
  ctx.restore();
}

function cloth(ctx, w, h, color, strength = 0.07) {
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  ctx.globalAlpha = strength;
  ctx.fillStyle = '#000';
  for (let y = 0; y < h; y += 3) ctx.fillRect(0, y, w, 1);
  ctx.globalAlpha = strength * 0.55;
  ctx.fillStyle = '#fff';
  for (let x = 0; x < w; x += 4) ctx.fillRect(x, 0, 1, h);
  ctx.restore();
}

function diamond(ctx, x, y, r) {
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r, y);
  ctx.closePath();
  ctx.fill();
}

export async function drawCover(canvas, { template = 'classic', clothId, title = '', author = '', font = 'serif' } = {}) {
  await fontsReady();
  const c = clothById(clothId);
  canvas.width = COVER_W;
  canvas.height = COVER_H;
  const ctx = canvas.getContext('2d');
  const W = COVER_W;
  const H = COVER_H;
  const display = font === 'sans' ? SANS : SERIF;
  const weight = font === 'sans' ? 800 : 600;
  const t = title.trim() || 'Untitled';
  const a = author.trim();
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  if (template === 'classic') {
    cloth(ctx, W, H, c.bg);
    ctx.strokeStyle = c.accent;
    ctx.lineWidth = 3;
    ctx.strokeRect(34, 34, W - 68, H - 68);
    ctx.lineWidth = 1.5;
    ctx.strokeRect(46, 46, W - 92, H - 92);
    ctx.fillStyle = c.fg;
    ctx.textAlign = 'center';
    const { size, lines } = fitText(ctx, t, { font: (s) => `${weight} ${s}px ${display}`, maxWidth: W - 150, maxLines: 5, maxSize: 66, minSize: 28 });
    const lh = size * 1.14;
    const top = H * 0.42 - (lines.length * lh) / 2 + size * 0.78;
    lines.forEach((l, i) => ctx.fillText(l, W / 2, top + i * lh));
    const oy = top + (lines.length - 1) * lh + size * 0.5 + 30;
    ctx.fillStyle = c.accent;
    diamond(ctx, W / 2, oy, 7);
    ctx.fillRect(W / 2 - 72, oy - 0.75, 54, 1.5);
    ctx.fillRect(W / 2 + 18, oy - 0.75, 54, 1.5);
    if (a) {
      ctx.fillStyle = c.fg;
      ctx.font = `600 22px ${SANS}`;
      spaced(ctx, a.toUpperCase(), W / 2, H - 118, 3.2, 'center', W - 150);
    }
  } else if (template === 'band') {
    cloth(ctx, W, H, c.bg);
    const bandY = H * 0.63;
    ctx.fillStyle = c.accent;
    ctx.fillRect(0, bandY, W, 16);
    ctx.fillStyle = c.fg;
    const { size, lines } = fitText(ctx, t, { font: (s) => `${weight} ${s}px ${display}`, maxWidth: W - 112, maxLines: 5, maxSize: 74, minSize: 30 });
    const lh = size * 1.1;
    const last = bandY - 44;
    lines.forEach((l, i) => ctx.fillText(l, 56, last - (lines.length - 1 - i) * lh));
    if (a) {
      ctx.font = `600 22px ${SANS}`;
      ctx.globalAlpha = 0.9;
      spaced(ctx, a.toUpperCase(), 56, bandY + 16 + 62, 2.6, 'left', W - 112);
      ctx.globalAlpha = 1;
    }
  } else if (template === 'minimal') {
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = c.bg;
    ctx.beginPath();
    ctx.arc(W * 0.74, H * 0.78, W * 0.44, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = c.accent;
    ctx.beginPath();
    ctx.arc(W * 0.74, H * 0.78, W * 0.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = INK;
    const { size, lines } = fitText(ctx, t, { font: (s) => `${weight} ${s}px ${display}`, maxWidth: W - 112, maxLines: 6, maxSize: 60, minSize: 28 });
    const lh = size * 1.14;
    lines.forEach((l, i) => ctx.fillText(l, 56, 96 + size + i * lh));
    if (a) {
      ctx.font = `500 24px ${SANS}`;
      ctx.fillStyle = '#55565C';
      ctx.fillText(a, 56, 96 + size + lines.length * lh + 22, W - 112);
    }
  } else if (template === 'swiss') {
    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = c.fg;
    ctx.globalAlpha = 0.16;
    ctx.lineWidth = 1;
    for (let x = W / 6; x < W; x += W / 6) { ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); ctx.stroke(); }
    for (let y = H / 9; y < H; y += H / 9) { ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); ctx.stroke(); }
    ctx.globalAlpha = 1;
    ctx.fillStyle = c.accent;
    ctx.fillRect(W - 48 - 30, 56, 30, 30);
    ctx.fillStyle = c.fg;
    if (a) {
      ctx.font = `600 22px ${SANS}`;
      ctx.fillText(a, 48, 80, W - 160);
    }
    const { size, lines } = fitText(ctx, t, { font: (s) => `800 ${s}px ${SANS}`, maxWidth: W - 96, maxLines: 6, maxSize: 96, minSize: 34 });
    const lh = size * 1.0;
    lines.forEach((l, i) => ctx.fillText(l, 48, H - 64 - (lines.length - 1 - i) * lh));
  } else {
    // split
    const split = H * 0.58;
    cloth(ctx, W, split, c.bg);
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, split, W, H - split);
    ctx.fillStyle = c.fg;
    ctx.textAlign = 'center';
    const { size, lines } = fitText(ctx, t, { font: (s) => `${weight} ${s}px ${display}`, maxWidth: W - 120, maxLines: 5, maxSize: 64, minSize: 28 });
    const lh = size * 1.12;
    lines.forEach((l, i) => ctx.fillText(l, W / 2, split - 52 - (lines.length - 1 - i) * lh));
    if (a) {
      ctx.fillStyle = INK;
      ctx.font = `600 22px ${SANS}`;
      spaced(ctx, a.toUpperCase(), W / 2, split + 96, 3, 'center', W - 120);
    }
    ctx.fillStyle = c.bg;
    ctx.fillRect(W / 2 - 24, split + 128, 48, 3);
  }
}

export async function designCoverBlob(opts) {
  const canvas = document.createElement('canvas');
  await drawCover(canvas, opts);
  return canvasToBlob(canvas, 'image/jpeg', 0.9);
}

/** Cover from a rendered first page. Wide pages are set on cloth with the title. */
export async function composeAutoCover(pageCanvas, { title = '', author = '' } = {}) {
  const ar = pageCanvas.width / pageCanvas.height;
  if (ar <= 0.85) return canvasToBlob(pageCanvas, 'image/jpeg', 0.86);
  await fontsReady();
  const canvas = document.createElement('canvas');
  canvas.width = COVER_W;
  canvas.height = COVER_H;
  const ctx = canvas.getContext('2d');
  const c = clothFor(title);
  cloth(ctx, COVER_W, COVER_H, c.bg);
  const pw = COVER_W - 96;
  const ph = Math.min(pw / ar, COVER_H * 0.45);
  const px = (COVER_W - ph * ar) / 2;
  const py = 120;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = 26;
  ctx.shadowOffsetY = 10;
  ctx.fillStyle = '#fff';
  ctx.fillRect(px, py, ph * ar, ph);
  ctx.restore();
  ctx.drawImage(pageCanvas, px, py, ph * ar, ph);
  ctx.fillStyle = c.fg;
  const { size, lines } = fitText(ctx, title || 'Untitled', { font: (s) => `600 ${s}px ${SERIF}`, maxWidth: COVER_W - 96, maxLines: 4, maxSize: 50, minSize: 26 });
  const lh = size * 1.15;
  const y = py + ph + 76;
  lines.forEach((l, i) => ctx.fillText(l, 48, y + i * lh));
  if (author) {
    ctx.font = `500 22px ${SANS}`;
    ctx.globalAlpha = 0.85;
    ctx.fillText(author, 48, y + lines.length * lh + 14, COVER_W - 96);
    ctx.globalAlpha = 1;
  }
  return canvasToBlob(canvas, 'image/jpeg', 0.88);
}

/**
 * Crop an image to the cover. `view` describes what the frame shows:
 * frame size (fw, fh) in CSS px, image offset (x, y) and displayed size (w, h).
 */
export function cropToCover(img, view) {
  const canvas = document.createElement('canvas');
  canvas.width = COVER_W;
  canvas.height = COVER_H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, COVER_W, COVER_H);
  const k = COVER_W / view.fw;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, view.x * k, view.y * k, view.w * k, view.h * k);
  return canvasToBlob(canvas, 'image/jpeg', 0.9);
}
