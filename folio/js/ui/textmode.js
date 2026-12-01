// "Text only" mode: the book's words re-flowed into a comfortable column,
// loaded page by page as you scroll.

import { html, useState, useEffect, useRef } from '../lib.js';
import { pageParagraphs } from '../pdf.js';

let legibleLoaded = false;
function ensureLegibleFont() {
  if (legibleLoaded) return;
  legibleLoaded = true;
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = 'https://fonts.googleapis.com/css2?family=Atkinson+Hyperlegible:ital,wght@0,400;0,700;1,400&display=swap';
  document.head.append(l);
}

function markSentence(text, sentence) {
  if (!sentence) return text;
  const i = text.indexOf(sentence);
  if (i < 0) return text;
  return [text.slice(0, i), html`<mark class="tts-mark">${sentence}</mark>`, text.slice(i + sentence.length)];
}

export function TextMode({ doc, startPage, pages, typo, onPage, tts, jump }) {
  const ref = useRef(null);
  const [blocks, setBlocks] = useState([]);
  const range = useRef({ first: startPage, last: startPage - 1 });
  const gen = useRef(0);
  const busy = useRef(-1); // generation currently loading, -1 when idle
  const current = useRef(startPage);

  useEffect(() => { if (typo.font === 'legible') ensureLegibleFont(); }, [typo.font]);

  const isBusy = () => busy.current === gen.current;

  const loadNext = async (count = 2) => {
    if (isBusy()) return;
    const g = gen.current;
    const r = range.current;
    if (r.last >= pages) return;
    busy.current = g;
    const add = [];
    for (let p = r.last + 1; p <= Math.min(pages, r.last + count); p++) {
      const paras = await pageParagraphs(doc, p);
      if (g !== gen.current) return;
      add.push({ page: p, paras });
    }
    r.last += add.length;
    setBlocks((b) => [...b, ...add]);
    busy.current = -1;
  };

  const loadPrev = async () => {
    if (isBusy()) return;
    const g = gen.current;
    const r = range.current;
    if (r.first <= 1) return;
    busy.current = g;
    const p = r.first - 1;
    const paras = await pageParagraphs(doc, p);
    if (g !== gen.current) return;
    const el = ref.current;
    const before = el.scrollHeight;
    const top = el.scrollTop;
    r.first = p;
    setBlocks((b) => [{ page: p, paras }, ...b]);
    requestAnimationFrame(() => {
      el.scrollTop = top + (el.scrollHeight - before);
      if (g === gen.current) busy.current = -1;
    });
  };

  // (Re)start at a page: on open, and when the reader jumps elsewhere.
  useEffect(() => {
    const start = jump?.page || startPage;
    gen.current++;
    busy.current = -1;
    range.current = { first: start, last: start - 1 };
    current.current = start;
    setBlocks([]);
    if (ref.current) ref.current.scrollTop = 0;
    loadNext(3);
  }, [doc, jump?.seq]);

  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    if (el.scrollTop + el.clientHeight > el.scrollHeight - 1400) loadNext(2);
    if (el.scrollTop < 240) loadPrev();
    const sections = el.querySelectorAll('.tm-page');
    let page = null;
    const limit = el.getBoundingClientRect().top + el.clientHeight * 0.25;
    for (const s of sections) {
      if (s.getBoundingClientRect().top <= limit) page = Number(s.dataset.page);
      else break;
    }
    if (page == null && sections[0]) page = Number(sections[0].dataset.page);
    if (page && page !== current.current) { current.current = page; onPage(page); }
  };

  // Follow the sentence being read aloud.
  useEffect(() => {
    if (!tts?.sentence) return;
    if (tts.page > range.current.last) loadNext(2);
    const m = ref.current?.querySelector('.tts-mark');
    m?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [tts?.sentence, tts?.page]);

  const style = `--tm-size:${typo.size}px;--tm-lh:${typo.lineHeight};`;
  return html`
    <div class=${`textmode tm-font-${typo.font} tm-w-${typo.width} tm-align-${typo.align}`} ref=${ref} style=${style}
      onScroll=${onScroll} tabindex="0" aria-label="Book text">
      <div class="tm-col">
        ${blocks.map((b) => html`
          <section key=${b.page} class="tm-page" data-page=${b.page} aria-label=${`Page ${b.page}`}>
            <p class="tm-marker"><span>Page ${b.page}</span></p>
            ${b.paras.length ? b.paras.map((p, i) => {
              const content = tts?.page === b.page ? markSentence(p.text, tts.sentence) : p.text;
              return p.type === 'h'
                ? html`<h3 key=${i} class="tm-h">${content}</h3>`
                : html`<p key=${i}>${content}</p>`;
            }) : html`<p class="tm-empty">This page has no text to show. It may be a picture or a scanned page.</p>`}
          </section>`)}
        ${range.current.last >= pages && blocks.length ? html`<p class="tm-end">End of book</p>` : null}
      </div>
    </div>`;
}
