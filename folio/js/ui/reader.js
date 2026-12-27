// The reading screen.

import { html, useState, useEffect, useRef, useMemo } from '../lib.js';
import { Icon } from '../icons.js';
import {
  useStore, state, setProgress, updateBook, loadBookFile, getNotes, saveNote, deleteNote,
  setSettings, flushAll,
} from '../store.js';
import {
  ensurePdfjs, openPdf, getOutline, pageParagraphs, readableParagraphs, getPageText, paragraphRects, setOcrHint,
} from '../pdf.js';
import { ReaderEngine, AutoScroller, mergeLineRects } from '../reader/engine.js';
import { Speaker, ttsSupported, getVoices, sortVoices } from '../reader/tts.js';
import {
  NaturalEngine, BookVoices, naturalState, refreshNatural, voiceInstalled, speakersInstalled, readerOpen, warmVoice, looksEnglish,
  speakersComing, releaseModelSoon, onVoiceInterrupted, onNaturalState,
} from '../reader/natural.js';
import {
  chaptersSupported, chapterSpans, spanAt, PreparedChapters, prepareChapter, planAhead, refreshChapters, onChapters, chapterOf,
  chapterMode, noteHeard, heardPast, preparePages, pagesReady, planningNow, choiceOf,
} from '../reader/chapters.js';
import { linesOf, placeOf, placeFromRange, findPlace } from '../reader/place.js';
import { naturalSettings, openNaturalSheet, openBookVoices, voiceLabel } from './voice.js';
import { openChapters, chapterView, orderView, pagesName } from './chapters.js';
import { ReadingTracker, readingPace } from '../stats.js';
import { askPasswordFor, relinkFile, pickFiles } from '../importer.js';
import { leaveReader, takeJump, takeListen } from './app.js';
import { toast, dismissToast, openMenu, promptDialog } from './overlay.js';
import { Cover, openSheetAction, openCoverAction, dnfMenuItem, giveAnotherTry } from './books.js';
import {
  ContentsPanel, DisplayPanel, SearchPanel, FindBar, SelectionBar, HighlightPopover,
  openNoteEditor, openLookup, chapterAt,
} from './reader-panels.js';
import { TextMode, textSelection, TEXT_MIN, TEXT_MAX } from './textmode.js';
import { AiPanel, aiAvailable } from './ai.js';
import { openTranslate } from './translate.js';
import { exportNotes } from '../export.js';
import { saveBlob, canSaveFiles, platform } from '../platform.js';
import {
  isNativeApp, keepAwake, setSystemBarsHidden, nativeVoice, nativePlayer, notificationsState, requestNotifications,
} from '../native.js';
import { uid, debounce, clamp, fmtDuration, isTypingTarget, sanitizeFilename, plural } from '../util.js';
import { t, isRTL } from '../i18n.js';

const RATES = [0.8, 1, 1.15, 1.3, 1.5, 1.75, 2];

// the buttons of the player on the lock screen and in the notifications go to the book that is open
let playerPressed = null;
nativePlayer?.onButton((d) => playerPressed?.(d?.what));

export function Reader({ bookId }) {
  const s = useStore();
  const book = s.books.get(bookId);
  const rs = s.settings.reader;
  const containerRef = useRef(null);
  const viewerRef = useRef(null);
  const textRef = useRef(null);
  const engineRef = useRef(null);
  const docRef = useRef(null);
  const trackerRef = useRef(null);
  const speakerRef = useRef(null);
  const voicesRef = useRef(null); // the natural voice's characters for this book (BookVoices)
  const autoRef = useRef(null);
  const bookRef = useRef(book);
  bookRef.current = book;

  const [phase, setPhase] = useState(book ? 'loading' : 'nobook');
  const [attempt, setAttempt] = useState(0);
  const [err, setErr] = useState('');
  const [engineReady, setEngineReady] = useState(false);
  const [page, setPage] = useState(book?.progress?.page || 1);
  const [pages, setPages] = useState(book?.pages || 0);
  const [chrome, setChrome] = useState(true);
  const [panel, setPanel] = useState(null);
  const [notes, setNotes] = useState([]);
  const [outline, setOutline] = useState([]);
  const [outlined, setOutlined] = useState(false); // the list of contents has been read (it may be empty)
  const [zoomPct, setZoomPct] = useState('');
  const [sel, setSel] = useState(null);
  const [hlPop, setHlPop] = useState(null);
  const [textMode, setTextModeState] = useState(() => book?.textMode ?? (state.settings.reader.defaultMode === 'text'));
  const [textStart, setTextStart] = useState(null);
  const [jump, setJump] = useState(null);
  const [findQ, setFindQ] = useState('');
  const [find, setFind] = useState(null);
  const [tts, setTts] = useState(null);
  const [stop, setStop] = useState(null); // the exact word reading stopped at: { page, para, a, b, n, word, by, ms }
  const stopRef = useRef(null);
  stopRef.current = stop;
  const [auto, setAuto] = useState(null);
  const [scrub, setScrub] = useState(null);
  const [fullscreen, setFullscreen] = useState(!!document.fullscreenElement);
  const fullscreenRef = useRef(fullscreen);

  const finishPrompted = useRef(false);
  const chromeAnchor = useRef(0);
  const quietUntil = useRef(0);
  const textModeRef = useRef(textMode);
  textModeRef.current = textMode;
  const textPos = useRef(null); // your place in flowing text: { page, para, frac }
  const tipToast = useRef(null);
  const textScrolled = useRef(0);
  const offeredDefault = useRef(false);
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  // the book's chapters, as they are prepared to listen to (natural voice)
  const spans = useMemo(() => (chaptersSupported ? chapterSpans(outline, pages || 1, {
    label: (from, to) => (from === to ? t('Page {page}', { page: from }) : t('Pages {from}–{to}', { from, to })),
    part: (name, n) => t('{name}, part {n}', { name, n }),
  }) : []), [outline, pages]);
  const spansRef = useRef(spans);
  spansRef.current = spans;
  const outlinedRef = useRef(outlined);
  outlinedRef.current = outlined;
  const reading = useRef(null); // a chapter being read through for the phone to prepare (finished even when the book closes)
  const planTimer = useRef(0);
  const playerSaid = useRef(''); // what the lock screen's player shows

  // ---- saving position -------------------------------------------------------------
  const pending = useRef(null);
  const saver = useRef(null);
  if (!saver.current) {
    saver.current = debounce(() => {
      if (pending.current && bookRef.current) setProgress(bookRef.current.id, pending.current);
      pending.current = null;
    }, 400);
  }
  const savePos = (p) => { pending.current = p; saver.current(); };
  const saveNow = () => { saver.current.flush(); flushAll(); };

  const zoomSaver = useRef(null);
  if (!zoomSaver.current) zoomSaver.current = debounce((z) => { const b = bookRef.current; if (b && b.zoom !== z) updateBook(b.id, { zoom: z }); }, 900);

  // ---- the word reading stopped at ---------------------------------------------------
  // Kept with the book (and in the Drive backup): shown on the page, where the book opens, and where reading
  // aloud goes on from.
  const saveStop = (place, by) => {
    if (!place || !bookRef.current) return;
    const rec = { ...place, by, ms: Date.now() };
    stopRef.current = rec;
    setStop(rec);
    setProgress(bookRef.current.id, { stop: rec }, { now: by === 'voice' }); // Bookden may be swiped away at any moment
  };
  function clearStop() {
    const was = stopRef.current;
    setStop(null);
    setProgress(book.id, { stop: null });
    toast(t('Removed the mark where you stopped'), { action: was ? { label: t('Undo'), onClick: () => saveStop(was, was.by) } : null });
  }
  // the word's rectangles on its page
  async function placeRects(doc, place) {
    const [data, paras] = await Promise.all([getPageText(doc, place.page), pageParagraphs(doc, place.page)]);
    return paras[place.para] ? mergeLineRects(paragraphRects(data, place.page, paras[place.para], place.a, place.b)) : [];
  }
  // how far up its page the word is (PDF units), with some of the text before it still showing
  async function placeTop(doc, place) {
    const [data, rects] = await Promise.all([getPageText(doc, place.page), placeRects(doc, place)]);
    const [, y0, , y1] = data.view;
    return rects[0] && !data.rotate ? Math.min(y1, y1 - rects[0][2] * (y1 - y0) + (y1 - y0) * 0.16) : null;
  }
  function goToStop() {
    const at = stopRef.current;
    if (!at) return;
    if (textModeRef.current) {
      setPage(at.page);
      setJump((j) => ({ page: at.page, para: at.para, frac: 0, stop: true, seq: (j?.seq || 0) + 1 }));
    } else placeTop(docRef.current, at).then((top) => engineRef.current?.scrollToTop(at.page, top), () => engineRef.current?.goTo(at.page));
  }
  /** "Stop here" on a selected word: where reading silently stopped. */
  async function stopAtSelection() {
    const doc = docRef.current;
    const s0 = sel;
    if (!s0 || !doc) return;
    let place = null;
    if (s0.textMode) {
      const g = s0.segs[0];
      const paras = await pageParagraphs(doc, g.page);
      if (paras[g.para]) place = placeFromRange(paras[g.para].text, g.page, g.para, g.start, g.end);
    } else place = await placeOnPage(doc, s0);
    document.getSelection()?.removeAllRanges();
    setSel(null);
    if (!place) { toast(t('Couldn’t mark that word. Try the one next to it.')); return; }
    saveStop(place, 'you');
    toast(t('Marked “{word}”. The book opens here next time, and Read aloud starts from here.', { word: place.word }), { kind: 'ok', duration: 6000 });
  }
  // a selection in the page view: the same words in the page's paragraphs, nearest to where they were selected
  async function placeOnPage(doc, s0) {
    const [data, paras] = await Promise.all([getPageText(doc, s0.page), pageParagraphs(doc, s0.page)]);
    const word = s0.text.split(/\s+/)[0];
    const at = s0.rects[0];
    let best = null;
    paras.forEach((p, para) => {
      for (let i = p.text.indexOf(word); word && i !== -1; i = p.text.indexOf(word, i + 1)) {
        const r = paragraphRects(data, s0.page, p, i, i + word.length)[0];
        if (!r) continue;
        const far = Math.abs(r[1] - at[1]) + Math.abs(r[2] - at[2]) * 3;
        if (!best || far < best.far) best = { far, place: placeFromRange(p.text, s0.page, para, i, i + word.length) };
      }
    });
    return best?.place || null;
  }

  // ---- engine callbacks (always see the latest state) ------------------------------
  const cb = useRef({});
  cb.current = {
    listen: () => startSpeaking(),
    plan: () => planNow(),
    voices: () => (speakerRef.current ? reloadVoice() : planSoon(1000)),
    player(what) {
      const sp = speakerRef.current;
      if (!sp) return;
      if (what === 'play') sp.resume();
      else if (what === 'pause') sp.pause();
      else if (what === 'next') sp.skip(1);
      else if (what === 'previous') sp.skip(-1);
      else if (what === 'stop') sp.stop();
    },
    onPage(n, total) {
      setPage(n);
      trackerRef.current?.setPage(n);
      if (n >= total && total > 1 && bookRef.current?.status !== 'finished' && !finishPrompted.current) {
        finishPrompted.current = true;
        const b = bookRef.current;
        toast(t('You reached the last page of “{title}”', { title: b.title }), {
          action: { label: t('Mark as finished'), onClick: () => { updateBook(b.id, { status: 'finished' }); toast(t('Marked as finished'), { kind: 'ok' }); } },
          duration: 10000,
        });
      }
    },
    onLocation(loc, frac) {
      const e = engineRef.current;
      if (!e || textModeRef.current) return;
      const total = e.pages || 1;
      const pct = e.layout === 'scroll' ? (loc.pageNumber - 1 + frac) / total : loc.pageNumber / total;
      savePos({ page: loc.pageNumber, top: loc.top, left: loc.left, percent: clamp(pct, 0, 1), mode: 'page' });
    },
    onScale(scale, preset) {
      setZoomPct(`${Math.round(scale * 100)}%`);
      const e = engineRef.current;
      if (!e?.ready || Date.now() < quietUntil.current) return;
      const def = e.layout === 'scroll' ? 'auto' : 'page-fit';
      const z = preset ? (preset === def || preset === 'auto' ? null : preset) : Math.round(scale * 100) / 100;
      zoomSaver.current(z);
    },
    onTap(zone) {
      if (hlPop) { setHlPop(null); return; }
      const e = engineRef.current;
      const turnable = rs.tapZones && e && e.layout !== 'scroll';
      if (zone !== 'center' && turnable) {
        if ((zone === 'left') !== isRTL()) e.prevPage(); else e.nextPage();
        setChrome(false);
        return;
      }
      showChrome(!chrome);
    },
    onHighlightTap(hit, ev) {
      setSel(null);
      setHlPop({ id: hit.id, x: ev.clientX, y: ev.clientY });
    },
    onStopTap(el) { setSel(null); stopMenu(el); },
    onReady() {
      quietUntil.current = Date.now() + 900;
      setEngineReady(true);
      setZoomPct(`${Math.round(engineRef.current.scale * 100)}%`);
    },
    onFind(f) { setFind((old) => ({ ...old, ...f })); },
    onUserScroll(byUser) {
      if (!byUser) return;
      trackerRef.current?.activity();
      if (Date.now() < quietUntil.current || !chrome || panel || sel) return;
      const c = containerRef.current;
      const pos = engineRef.current?.layout === 'horizontal' ? c.scrollLeft : c.scrollTop;
      if (Math.abs(pos - chromeAnchor.current) > 56) setChrome(false);
    },
  };

  function showChrome(v) {
    textScrolled.current = 0;
    if (v) {
      if (textModeRef.current) chromeAnchor.current = textRef.current?.querySelector('.textmode')?.scrollTop || 0;
      else {
        const c = containerRef.current;
        if (c) chromeAnchor.current = engineRef.current?.layout === 'horizontal' ? c.scrollLeft : c.scrollTop;
      }
    }
    setChrome(v);
  }

  // The paragraph at a point on a page (PDF units from the bottom).
  async function paraAtTop(doc, pg, top) {
    if (top == null) return 0;
    const paras = await pageParagraphs(doc, pg).catch(() => []);
    let idx = 0;
    paras.forEach((p, i) => { if (p.top >= top - 2) idx = i; });
    return idx;
  }

  // ---- open the book ------------------------------------------------------------------------
  useEffect(() => {
    if (!book) { setPhase('nobook'); return undefined; }
    let cancelled = false;
    let engine = null;
    let doc = null;
    setPhase('loading');
    setEngineReady(false);
    setOutlined(false);
    readerOpen(true);
    (async () => {
      try {
        await ensurePdfjs();
        const blob = await loadBookFile(book);
        if (cancelled) return;
        if (!blob) { setPhase('nofile'); return; }
        let remember = false;
        const r = await openPdf(blob, { password: book.password, askPassword: askPasswordFor(book.title, (v) => { remember = v; }) });
        if (cancelled) { r.doc.destroy(); return; }
        doc = r.doc;
        docRef.current = doc;
        setOcrHint(doc, book.title); // the language of a book whose text must be read from its pictures
        if (remember && r.password && r.password !== book.password) updateBook(book.id, { password: r.password });
        setPages(doc.numPages);
        const wrap = (k) => (...a) => cb.current[k]?.(...a);
        engine = new ReaderEngine({
          container: containerRef.current,
          viewerEl: viewerRef.current,
          onPage: wrap('onPage'), onLocation: wrap('onLocation'), onScale: wrap('onScale'), onTap: wrap('onTap'),
          onHighlightTap: wrap('onHighlightTap'), onStopTap: wrap('onStopTap'), onReady: wrap('onReady'), onFind: wrap('onFind'), onUserScroll: wrap('onUserScroll'),
        });
        engineRef.current = engine;
        engine.animate = state.settings.reader.animate;
        engine.bookTurn = !!state.settings.reader.bookTurn;
        engine.turnSound = !!state.settings.reader.turnSound;
        const jumpTo = takeJump(book.id);
        const saved = book.progress || {};
        const prog = jumpTo ? { page: jumpTo } : { ...saved };
        if (jumpTo) setPage(jumpTo);
        // the word reading stopped at, found on its page; the book opens there unless it was read on from since
        let mark = null;
        if (saved.stop?.page <= doc.numPages) {
          const paras = await pageParagraphs(doc, saved.stop.page).catch(() => []);
          mark = findPlace(saved.stop, paras.map((x) => x.text));
          if (cancelled) return;
          setStop(mark);
          if (mark && !jumpTo && Math.abs(mark.page - (saved.page || 1)) <= 1) {
            prog.page = mark.page;
            prog.top = paras[mark.para] ? (await placeTop(doc, mark).catch(() => null)) ?? paras[mark.para].top + 4 : null;
            prog.left = null;
            setPage(mark.page);
          } else mark = null;
        }
        // Last read in flowing text: open the page view at that paragraph.
        if (!jumpTo && !mark && saved.mode === 'text' && Array.isArray(saved.tpos)) {
          const [tp, ti] = saved.tpos;
          const paras = await pageParagraphs(doc, tp).catch(() => []);
          prog.page = tp;
          prog.top = paras[ti] ? paras[ti].top + 4 : null;
          prog.left = null;
        }
        if (textModeRef.current) {
          setTextStart(jumpTo ? { page: jumpTo, para: 0, frac: 0 }
            : mark ? { page: mark.page, para: mark.para, frac: 0, stop: true }
            : saved.mode === 'text' && Array.isArray(saved.tpos)
              ? { page: saved.tpos[0], para: saved.tpos[1], frac: saved.tpos[2] || 0 }
              : { page: prog.page || 1, para: await paraAtTop(doc, prog.page || 1, prog.top ?? null), frac: 0 });
        }
        const r0 = state.settings.reader;
        engine.open(doc, {
          page: prog.page || 1, top: prog.top ?? null, left: prog.left ?? null,
          zoom: book.zoom || r0.zoom, layout: r0.layout, spread: r0.spread, rotation: book.rotation || 0,
        });
        const patch = { openedAt: Date.now() };
        if (book.status === 'new') patch.status = 'reading';
        if (doc.numPages !== book.pages) patch.pages = doc.numPages;
        updateBook(book.id, patch);
        // a book you put down stays put down until you say otherwise
        if (book.status === 'dnf') {
          toast(t('“{title}” is on your Did not finish shelf', { title: book.title }), {
            action: { label: t('Give it another try'), onClick: () => { const b = state.books.get(book.id); if (b?.status === 'dnf') giveAnotherTry(b); } },
            duration: 8000,
          });
        }
        trackerRef.current = new ReadingTracker(book.id, {
          isBusy: () => speakerRef.current?.status === 'playing' || !!autoRef.current,
          isListening: () => speakerRef.current?.status === 'playing',
        });
        // opened with Listen from the Library: start reading aloud once the page is up
        if (takeListen(book.id)) setTimeout(() => { if (!cancelled) cb.current.listen?.(); }, 900);
        trackerRef.current.setPage(prog.page || 1);
        getNotes(book.id).then((list) => { if (!cancelled) setNotes(list); });
        getOutline(doc).catch(() => []).then((o) => {
          if (cancelled) return;
          setOutline(o);
          setOutlined(true);
        });
        setPhase('ready');
      } catch (e) {
        if (cancelled) return;
        if (e?.code === 'cancelled') { setPhase('locked'); return; }
        console.error(e);
        setErr(e?.code === 'invalid' ? t('This file isn’t a readable PDF. It may be damaged.') : (e?.message || t('The book couldn’t be opened.')));
        setPhase('error');
      }
    })();
    return () => {
      cancelled = true;
      speakerRef.current?.stop();
      speakerRef.current = null;
      voicesRef.current?.close();
      voicesRef.current = null;
      clearTimeout(planTimer.current);
      planTimer.current = 0;
      readerOpen(false);
      releaseModelSoon(0);
      autoRef.current?.stop();
      autoRef.current = null;
      trackerRef.current?.stop();
      trackerRef.current = null;
      saveNow();
      engine?.destroy();
      engineRef.current = null;
      docRef.current = null;
      if (reading.current) reading.current.catch(() => {}).then(() => doc?.destroy());
      else doc?.destroy();
    };
  }, [bookId, attempt]);

  // the mark on its page (not while reading aloud: the bar and the lit sentence show where that is)
  const showStop = !!stop && tts?.status !== 'playing';
  useEffect(() => {
    if (!engineReady || !engineRef.current) return undefined;
    if (!showStop) { engineRef.current.setStop(null); return undefined; }
    let live = true;
    placeRects(docRef.current, stop).then((rects) => { if (live) engineRef.current?.setStop(rects.length ? { page: stop.page, rects } : null); }, () => {});
    return () => { live = false; };
  }, [engineReady, showStop, stop]);

  // ---- keep the engine in step with settings and notes --------------------------------------
  useEffect(() => {
    const e = engineRef.current;
    if (!e?.ready) return;
    if (e.layout !== rs.layout || e.spread !== rs.spread) {
      quietUntil.current = Date.now() + 600;
      e.setLayout(rs.layout, rs.spread);
    }
  }, [rs.layout, rs.spread, engineReady]);
  useEffect(() => {
    const e = engineRef.current;
    if (!e) return;
    e.animate = rs.animate;
    e.bookTurn = !!rs.bookTurn;
    e.turnSound = !!rs.turnSound;
  }, [rs.animate, rs.bookTurn, rs.turnSound, engineReady]);
  useEffect(() => {
    const e = engineRef.current;
    if (!e || phase !== 'ready') return;
    e.setHighlights(notes.filter((n) => n.kind === 'highlight'));
    e.setBookmarks(notes.filter((n) => n.kind === 'bookmark').map((n) => n.page));
  }, [notes, phase, engineReady]);

  // ---- selection -------------------------------------------------------------------------------
  useEffect(() => {
    if (phase !== 'ready') return undefined;
    const onSel = debounce(() => {
      const ds = document.getSelection();
      if (textModeRef.current) {
        const ts = textSelection(textRef.current);
        setSel(ts ? { ...ts, textMode: true } : null);
        if (ts) setHlPop(null);
        return;
      }
      const info = engineRef.current?.selection();
      setSel(info || null);
      if (info) setHlPop(null);
    }, 220);
    document.addEventListener('selectionchange', onSel);
    return () => { document.removeEventListener('selectionchange', onSel); onSel.cancel(); };
  }, [phase]);
  const pageRef = useRef(page);
  pageRef.current = page;

  // ---- a one-time tip on phones: flowing text is easier there ---------------------------------------
  useEffect(() => {
    if (phase !== 'ready' || textModeRef.current || state.settings.flowTipShown || innerWidth >= 700) return undefined;
    const timer = setTimeout(() => {
      if (textModeRef.current) return;
      setSettings({ flowTipShown: true });
      tipToast.current = toast(t('Text too small? Flowing text lets you scroll and pick your text size.'), {
        action: { label: t('Try it'), onClick: () => setTextMode(true) },
        duration: 9000,
      });
    }, 2500);
    return () => clearTimeout(timer);
  }, [phase]);

  // a call or another app's sound stopped the natural voice: pause, so Play goes on from the same line
  useEffect(() => onVoiceInterrupted(() => speakerRef.current?.pause()), []);

  // the player on the lock screen
  useEffect(() => {
    const pressed = (what) => cb.current.player(what);
    playerPressed = pressed;
    return () => { if (playerPressed === pressed) playerPressed = null; };
  }, []);

  // ---- a book you listen to: the voice ready before you ask, and the next chapters prepared -----------------------
  // what the phone has, known before the menus are opened; once the AI has come, the chapters are planned with it
  useEffect(() => {
    if (!nativeVoice) return undefined;
    if (!naturalState()) refreshNatural().catch(() => {});
    refreshChapters().catch(() => {});
    let had = speakersInstalled();
    return onNaturalState(() => {
      const has = speakersInstalled();
      if (has && !had) cb.current.voices();
      had = has;
    });
  }, []);
  const listened = () => stopRef.current?.by === 'voice' && Date.now() - (stopRef.current.ms || 0) < 21 * 86400000;
  useEffect(() => {
    if (!nativeVoice || phase !== 'ready' || !outlined) return undefined;
    let live = true;
    const timer = setTimeout(async () => {
      await Promise.all([naturalState() || refreshNatural(), refreshChapters()]).catch(() => {});
      const ns = naturalSettings();
      if (!live || !ns.enabled || !voiceInstalled() || !listened()) return;
      planSoon(6000);
      voiceEarly();
    }, 1500);
    return () => { live = false; clearTimeout(timer); };
  }, [phase, outlined]);
  /**
   * The voice loaded before it is asked for, so that reading aloud starts at once, and the AI already reading the page and
   * what follows, so that it knows by then who says each line. Not for a prepared chapter, which plays without them, nor
   * for a page they can't read, nor where memory is short.
   */
  async function voiceEarly() {
    const ns = naturalSettings();
    const doc = docRef.current;
    if (!nativeVoice || !doc || !ns.enabled || !voiceInstalled() || (naturalState()?.info?.memory || 0) < 5.5e9) return;
    if (pagesReady(bookId, pageRef.current, pageRef.current, ns)) return;
    const paras = await pageParagraphs(doc, pageRef.current).catch(() => []);
    if (docRef.current !== doc || !looksEnglish(paras.map((x) => x.text).join(' '))) return;
    await warmVoice(ns.narrator);
    const nat = docRef.current === doc && !paras.need && await naturalVoice().catch(() => null);
    if (nat && docRef.current === doc) nat.voices.early(pageRef.current);
  }
  /** Whether a chapter's pages have text. Pages that are pictures take long to read: only what is needed of them. */
  async function hasText(doc, span) {
    for (const p of new Set([Math.min(span.from + 1, span.to), Math.floor((span.from + span.to) / 2)])) {
      const paras = await pageParagraphs(doc, p).catch(() => ({ need: 'empty' }));
      if (!paras.need || paras.ocr) return true;
    }
    return false;
  }
  // reading aloud goes on into another chapter: the ones after it
  const spanKey = tts?.status === 'playing' && !tts.preparing ? spanAt(spans, tts.page)?.key : null;
  const hearing = useRef(null);
  useEffect(() => {
    if (!spanKey || !outlined) return;
    const i = spans.findIndex((c) => c.key === spanKey);
    if (hearing.current && spans[i - 1]?.key === hearing.current) noteHeard(bookId, hearing.current);
    hearing.current = spanKey;
    planSoon();
  }, [spanKey, outlined]);
  // chosen pages needn't end where a chapter does
  const heardPage = tts?.status === 'playing' && !tts.preparing ? tts.page : 0;
  const lastHeard = useRef(0);
  useEffect(() => {
    if (!heardPage || !chaptersSupported) return;
    heardPast(bookId, lastHeard.current, heardPage);
    lastHeard.current = heardPage;
  }, [heardPage]);
  // a chapter the reader asked for is ready, or all of the pages they chose
  useEffect(() => {
    if (!chaptersSupported) return undefined;
    const asked = new Set();
    return onChapters((s1) => {
      for (const c of s1?.list || []) {
        const id = `${c.book}/${c.chapter}`;
        if (c.state === 'working' && !s1.info.now?.auto) asked.add(id);
        else if (c.state === 'ready' && asked.has(id)) {
          const same = c.order ? s1.list.filter((x) => x.book === c.book && x.order === c.order) : [c];
          if (c.order && (planningNow()?.key === c.order || same.some((x) => x.state === 'working' || x.state === 'waiting'))) continue; // more of them to come
          for (const x of same) asked.delete(`${x.book}/${x.chapter}`);
          if (!document.hidden) toast(t('“{name}” is ready to listen to', { name: c.name }), { kind: 'ok', duration: 6000 });
        }
      }
    });
  }, []);

  // ---- screen wake lock -------------------------------------------------------------------------
  useEffect(() => {
    if (!rs.keepAwake || phase !== 'ready') return undefined;
    if (isNativeApp) { keepAwake(true); return () => keepAwake(false); }
    if (!navigator.wakeLock) return undefined;
    let lock = null;
    let alive = true;
    const req = async () => { try { lock = await navigator.wakeLock.request('screen'); } catch { /* not allowed here */ } };
    req();
    const onVis = () => { if (alive && document.visibilityState === 'visible') req(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { alive = false; document.removeEventListener('visibilitychange', onVis); lock?.release?.().catch(() => {}); };
  }, [rs.keepAwake, phase]);

  useEffect(() => {
    // In the Android app, full screen hides the phone's status and navigation bars.
    if (isNativeApp) return () => setSystemBarsHidden(false);
    const f = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', f);
    return () => document.removeEventListener('fullscreenchange', f);
  }, []);

  // ---- actions ------------------------------------------------------------------------------------
  const total = pages || book?.pages || 1;
  const chapter = chapterAt(outline, page);

  function goPage(p) {
    const n = clamp(Math.round(p), 1, total);
    if (textModeRef.current) {
      setPage(n);
      setJump((j) => ({ page: n, para: 0, frac: 0, seq: (j?.seq || 0) + 1 }));
      savePos({ page: n, top: null, left: null, percent: (n - 1) / total, mode: 'text', tpos: [n, 0, 0] });
    } else engineRef.current?.goTo(n);
  }
  function goItem(it) {
    if (it.url && !it.page) { window.open(it.url, '_blank', 'noopener'); return; }
    if (textModeRef.current || !it.dest) { if (it.page) goPage(it.page); return; }
    engineRef.current?.goToDest(it.dest);
  }

  async function setTextMode(v, { offer = true } = {}) {
    if (v === textModeRef.current) return;
    const doc = docRef.current;
    stopAuto();
    setSel(null);
    setHlPop(null);
    document.getSelection()?.removeAllRanges();
    if (v) {
      // Start at the paragraph at the top of the page you're looking at (the one
      // filling most of the view, not one just peeking in at the top).
      const e = engineRef.current;
      const loc = e?.location;
      const pg = e?.mostVisiblePage() || loc?.pageNumber || pageRef.current;
      const top = loc && loc.pageNumber === pg ? loc.top : null;
      const para = doc ? await paraAtTop(doc, pg, top) : 0;
      if (tipToast.current) { dismissToast(tipToast.current); tipToast.current = null; }
      setPage(pg);
      setJump((j) => ({ page: pg, para, frac: 0, seq: (j?.seq || 0) + 1 }));
    } else {
      // Back to the page view at the paragraph you were reading.
      const a = textPos.current;
      setTimeout(async () => {
        const e = engineRef.current;
        if (!e) return;
        if (a && doc && a.para >= 0) {
          const paras = await pageParagraphs(doc, a.page).catch(() => []);
          e.scrollToTop(a.page, paras[a.para] ? paras[a.para].top + 4 : null);
        } else e.goTo(pageRef.current);
      }, 60);
    }
    setTextModeState(v);
    if (book) updateBook(book.id, { textMode: v });
    const def = state.settings.reader.defaultMode === 'text';
    if (offer && v !== def && !offeredDefault.current) {
      offeredDefault.current = true;
      toast(t(v ? 'Flowing text is on for this book' : 'Showing the original pages for this book'), {
        action: { label: t('Use for all books'), onClick: () => { setSettings({ reader: { defaultMode: v ? 'text' : 'pages' } }); toast(t(v ? 'Books will open in flowing text' : 'Books will open as original pages'), { kind: 'ok' }); } },
        duration: 7000,
      });
    }
  }

  function bumpSize(d) {
    const cur = state.settings.reader.reflow.size;
    const next = clamp(cur + d, TEXT_MIN, TEXT_MAX);
    if (next !== cur) setReader({ reflow: { size: next } });
  }

  function onTextPosition(a) {
    textPos.current = a;
    if (a.page !== pageRef.current) setPage(a.page);
    trackerRef.current?.setPage(a.page);
    trackerRef.current?.activity();
    savePos({ page: a.page, top: null, left: null, percent: a.pct, mode: 'text', tpos: [a.page, a.para, Math.round(a.frac * 1000) / 1000] });
  }

  function onTextScroll(delta) {
    trackerRef.current?.activity();
    if (!chrome || panel || sel) return;
    textScrolled.current += Math.abs(delta);
    if (textScrolled.current > 56) setChrome(false);
  }

  function textFind(dir) {
    const root = textRef.current;
    const el = root?.querySelector('.textmode');
    const marks = [...(root?.querySelectorAll('.tm-find') || [])];
    if (!el || !marks.length) { toast(t('No matches in the text loaded around you. Use Search to look through the whole book.')); return; }
    const line = el.getBoundingClientRect().top + el.clientHeight / 2;
    let i;
    if (dir > 0) i = marks.findIndex((m) => m.getBoundingClientRect().top > line + 8);
    else { i = -1; marks.forEach((m, k) => { if (m.getBoundingClientRect().top < line - 8) i = k; }); }
    if (i < 0) i = dir > 0 ? 0 : marks.length - 1;
    marks[i].scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  const setReader = (patch) => setSettings({ reader: patch });

  function zoom(cmd) {
    const e = engineRef.current;
    if (!e?.ready) return;
    if (cmd === 'in') e.zoomBy(1.15);
    else if (cmd === 'out') e.zoomBy(1 / 1.15);
    else e.setZoom(cmd);
  }

  function rotate() {
    const r = engineRef.current?.rotate(90);
    if (book && r != null) updateBook(book.id, { rotation: r });
  }

  async function toggleBookmark() {
    const existing = notes.find((n) => n.kind === 'bookmark' && n.page === page);
    if (existing) {
      setNotes((ns) => ns.filter((x) => x.id !== existing.id));
      deleteNote(existing.id);
      toast(t('Removed the bookmark on page {page}', { page }));
      return;
    }
    let label = chapter?.title || '';
    if (!label && docRef.current) {
      try {
        const paras = await pageParagraphs(docRef.current, page);
        label = (paras.find((p) => p.text.length > 12)?.text || '').slice(0, 90);
      } catch { /* no text */ }
    }
    const n = { id: uid(), bookId: book.id, kind: 'bookmark', page, label, text: '', createdAt: Date.now() };
    setNotes((ns) => [...ns, n]);
    saveNote(n);
    toast(t('Bookmarked page {page}', { page }), { kind: 'ok' });
  }

  async function addHighlight(color, withNote = false, noteText = '') {
    let info;
    if (textModeRef.current) {
      // Selected in flowing text: find the same words on the page, so the
      // highlight also shows in the page view.
      const ts = sel?.textMode ? sel : textSelection(textRef.current);
      const doc = docRef.current;
      if (!ts || !doc) return;
      const rects = [];
      for (const g of ts.segs) {
        const [data, paras] = await Promise.all([getPageText(doc, g.page), pageParagraphs(doc, g.page)]);
        if (paras[g.para]) rects.push(...paragraphRects(data, g.page, paras[g.para], g.start, g.end));
      }
      info = { text: ts.text, page: ts.page, rects: mergeLineRects(rects), tref: ts.segs.map((g) => [g.page, g.para, g.start, g.end]) };
    } else {
      info = sel && !sel.textMode ? sel : engineRef.current?.selection();
      if (!info) return;
    }
    const n = {
      id: uid(), bookId: book.id, kind: 'highlight', page: info.page, rects: info.rects,
      ...(info.tref ? { tref: info.tref } : {}),
      text: info.text.slice(0, 6000), color, note: noteText, chapter: chapterAt(outline, info.page)?.title || '',
      createdAt: Date.now(),
    };
    setNotes((ns) => [...ns, n]);
    saveNote(n);
    document.getSelection()?.removeAllRanges();
    setSel(null);
    if (withNote) editNote(n);
  }

  function updateNote(n) {
    setNotes((ns) => ns.map((x) => (x.id === n.id ? n : x)));
    saveNote(n);
  }
  function removeNote(n) {
    setNotes((ns) => ns.filter((x) => x.id !== n.id));
    deleteNote(n.id);
    toast(t(n.kind === 'bookmark' ? 'Bookmark removed' : 'Highlight deleted'));
  }
  function editNote(n) {
    openNoteEditor(n, {
      onSave: updateNote,
      onDelete: removeNote,
      canAsk: aiAvailable(),
      onAsk: (x) => openAi({ text: x.text, page: x.page }, 'explain'),
    });
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast(t('Copied')); }
    catch { toast(t('Copying isn’t allowed here. Select the text and copy it yourself.')); }
  }

  // Translate a passage; "Save as a note" keeps the translation with it.
  function translatePassage(text, page, onSaveNote) {
    openTranslate(text, { onSaveNote, askClaude: aiAvailable() ? () => openAi({ text, page }, 'translate') : null });
  }
  function translateSelection(s) {
    translatePassage(s.text, s.page, async (tr) => {
      await addHighlight('yellow', false, tr);
      toast(t('Saved the translation as a note'), { kind: 'ok' });
    });
  }
  function translateHighlight(n) {
    translatePassage(n.text, n.page, (tr) => {
      updateNote({ ...n, note: n.note ? `${n.note}\n\n${tr}` : tr });
      toast(t('Saved the translation as a note'), { kind: 'ok' });
    });
  }

  function openAi(ctx, initial = 'explain') {
    setSel(null);
    setHlPop(null);
    setPanel({ type: 'ai', ctx, initial });
  }
  async function askAboutPage() {
    if (!docRef.current) return;
    const paras = await pageParagraphs(docRef.current, page).catch(() => []);
    const text = paras.map((p) => p.text).join('\n\n');
    if (!text.trim()) { toast(t('This page has no text Claude can read. It may be a scanned image.')); return; }
    openAi({ text, page, isPage: true }, 'summarize');
  }

  function openSearch(q) {
    setSel(null);
    setPanel({ type: 'search', query: q ?? findQ });
  }
  function runFind(q, opts) {
    setFindQ(q);
    engineRef.current?.find(q, opts);
  }
  function closeFind() {
    setFindQ('');
    setFind(null);
    engineRef.current?.clearFind();
  }

  // ---- read aloud --------------------------------------------------------------------------
  // pages read from their pictures first when that's how they can be read
  const deviceLines = async (p) => linesOf((await readableParagraphs(docRef.current, p)).map((x) => x.text), p);

  /** The natural voice for this book, when it is on and downloaded: { engine, lines, voices }, or null. */
  async function naturalVoice() {
    if (!nativeVoice) return null;
    const ns = naturalSettings();
    if (!ns.enabled) return null;
    if (!naturalState()) await refreshNatural().catch(() => null);
    const doc = docRef.current;
    if (!voiceInstalled() || !doc) return null;
    const ai = ns.characters && ns.smart && speakersInstalled();
    const smart = ai || (ns.characters && ns.smart && speakersComing());
    const wants = `${smart} ${ai}`; // (bv.ai goes when the AI won't run here)
    let bv = voicesRef.current;
    if (!bv || bv.narrator !== ns.narrator || bv.characters !== ns.characters || bv.wants !== wants) {
      bv?.close();
      bv = voicesRef.current = new BookVoices({
        book: bookRef.current,
        paragraphs: async (p) => (await readableParagraphs(doc, p)).map((x) => x.text),
        narrator: ns.narrator, characters: ns.characters, smart, ai, pages: doc.numPages,
        chapter: async (p) => {
          const span = outlinedRef.current && spanAt(spansRef.current, p);
          return span && await hasText(doc, span) ? span : null;
        },
      });
      bv.wants = wants;
      bv.onVoices = () => { if (voicesRef.current === bv) speakerRef.current?.voicesChanged(); };
      bv.prepared = new PreparedChapters({ bookId, settings: () => ({ narrator: bv.narrator, characters: bv.characters }) });
    }
    const engine = new NaturalEngine({ narrator: ns.narrator, voices: bv });
    engine.onSlow = () => toast(t('This phone makes the natural voice a little slower than it reads. A chapter prepared first plays without pauses.'), {
      action: { label: t('Prepare this chapter'), onClick: () => prepareSpan(spanAt(spansRef.current, pageRef.current)) }, duration: 10000,
    });
    return { engine, lines: (p) => bv.pageItems(p), voices: bv };
  }

  /** After a change to the natural voice's settings: read on with the new voices, and have the chapters follow. */
  async function reloadVoice() {
    voicesRef.current?.prepared?.forget();
    const sp = speakerRef.current;
    if (sp) {
      const nat = await naturalVoice();
      sp.setEngine(nat?.engine || null, nat ? nat.lines : deviceLines);
    }
    planSoon();
  }

  // ---- chapters prepared to listen to ----------------------------------------------------------
  /** Where the reader is in a chapter: the word reading stopped at, or the page. */
  function placeIn(span) {
    const at = stopRef.current;
    const pg = pageRef.current;
    if (pg < span.from || pg > span.to) return null;
    return at && at.page >= span.from && at.page <= span.to && at.page >= pg - 1 ? at : { page: pg, para: 0, n: 0 };
  }
  /** Where listening goes on: the page being heard, or the one with the word reading stopped at, or the page on the screen. */
  function placeNow() {
    const at = stopRef.current;
    const pg = pageRef.current;
    if (speakerRef.current?.status === 'playing' && tts?.page) return { page: tts.page };
    return at && Math.abs(at.page - pg) === 1 && stopVisible() ? at : { page: pg };
  }

  /** Reads a chapter through and has the phone prepare it, now. */
  const prepareSpan = (span) => prepareNow(span && ((nat) => prepareChapter({ book: bookRef.current, bv: nat.voices, span, place: placeIn(span) })), span?.name);

  /** The same for pages the reader chose. */
  function preparePagesNow(from, to) {
    const name = pagesName(from, to);
    const at = { para: 0, n: 0, ...placeNow() };
    prepareNow(async (nat) => {
      const r = await preparePages({ book: bookRef.current, bv: nat.voices, spans: spansRef.current, from, to, name, place: at.page >= from && at.page <= to ? at : null });
      if (r === 'ready') toast(t('“{name}” is ready to listen to', { name }), { kind: 'ok', duration: 6000 });
      return r;
    }, name);
  }

  async function prepareNow(start, name) {
    const nat = await naturalVoice().catch(() => null);
    if (!nat || !start) { openNaturalSheet(); return; }
    // its progress is shown in a notification, where Android asks for that
    const note = await notificationsState();
    if (!note.granted && note.canAsk) await requestNotifications();
    if (!docRef.current) return; // the book was closed meanwhile
    const work = start(nat);
    reading.current = work;
    try {
      if (await work === false) toast(t('There’s nothing in “{name}” the natural voice can read.', { name }));
    } catch (e) {
      console.warn('prepare chapter', e);
      toast(t('“{name}” couldn’t be prepared. Try again.', { name }), { kind: 'error' });
    }
    if (reading.current === work) reading.current = null;
    if (docRef.current) planSoon();
  }

  /** The next chapters of a book being listened to: planned here, prepared by the phone when it may. */
  function planSoon(ms = 6000) {
    if (!chaptersSupported || planTimer.current) return;
    planTimer.current = setTimeout(() => { planTimer.current = 0; cb.current.plan(); }, ms);
  }
  async function planNow() {
    const doc = docRef.current;
    if (!doc || !outlinedRef.current || !(listened() || speakerRef.current?.status === 'playing')) return;
    const nat = await naturalVoice().catch(() => null);
    if (!nat || docRef.current !== doc) return;
    const bv = nat.voices;
    const here = spanAt(spansRef.current, pageRef.current);
    await planAhead({
      book: bookRef.current, bv, spans: spansRef.current, page: pageRef.current, place: here && placeIn(here),
      readable: (span) => hasText(doc, span), // chapters that are pictures only when the reader asks for them
      alive: () => docRef.current === doc && voicesRef.current === bv,
    }).catch((e) => console.warn('plan chapters', e));
  }

  async function chaptersSheet() {
    if (!naturalState()) await refreshNatural().catch(() => null);
    const ns = naturalSettings();
    if (!voiceInstalled() || !ns.enabled) { openNaturalSheet(); return; }
    const nat = await naturalVoice().catch(() => null);
    openChapters({
      book, spans: spansRef.current, page: placeNow().page, pages: total, settings: ns, voices: nat?.voices || null, onPrepare: prepareSpan,
      onPages: preparePagesNow, onMode: () => planSoon(1000),
      // from where the reader is, or from the beginning of what was chosen when that is somewhere else
      onListen: (from, to) => {
        const pg = placeNow().page;
        if (pg < from || pg > to) startSpeaking(null, from);
        else if (speakerRef.current?.status !== 'playing') startSpeaking();
      },
    });
  }

  // ---- the player on the lock screen ------------------------------------------------------------
  function tellPlayer(st) {
    if (!nativePlayer || !bookRef.current) return;
    const text = st.status === 'stopped' || speakerRef.current?.selectionOnly ? ''
      : `${st.status}|${spanAt(spansRef.current, st.page)?.name || t('Page {page}', { page: st.page })}`;
    if (text === playerSaid.current) return;
    playerSaid.current = text;
    if (!text) nativePlayer.hide();
    else nativePlayer.show({ title: bookRef.current.title, text: text.slice(text.indexOf('|') + 1), playing: st.status === 'playing' });
  }

  /** Reads aloud: a passage (text), from a page's beginning (page), or from where the reader is. */
  async function startSpeaking(text = null, page = 0) {
    if (!ttsSupported()) { toast(t('Read aloud isn’t supported in this browser.')); return; }
    if (!speakerRef.current) {
      speakerRef.current = new Speaker({
        pages: total,
        getPageText: deviceLines,
        onState: (st) => {
          setTts(st.status === 'stopped' ? null : st);
          tellPlayer(st);
          if (st.status !== 'stopped') return;
          voicesRef.current?.rest();
          releaseModelSoon();
          tellChapters(st);
          if (st.reason === 'failed') toast(t('Read aloud didn’t work. Your device may not have a voice installed for this language.'), { kind: 'error', duration: 8000 });
          else if (st.reason === 'blocked') toast(t('Your browser blocked read aloud. Tap Read aloud again to start it.'), { kind: 'error' });
          else if (st.reason === 'sleep') toast(t('Sleep timer: read aloud stopped'));
          else if (st.reason === 'chapter') toast(t('Read aloud stopped at the end of the chapter'));
          else if (st.reason === 'end') toast(t('Read aloud reached the end of the book'));
        },
        onPage: (p) => {
          if (textModeRef.current) setPage(p);
          else engineRef.current?.goTo(p);
        },
        // the word being said, kept as reading goes on and exactly when it stops
        onPlace: (line, char, final) => {
          saveStop(placeOf(line, char), 'voice');
          if (final && !state.settings.stopTipShown) {
            setSettings({ stopTipShown: true });
            toast(t('Your place is marked on the word where reading stopped. Next time it goes on from there.'), { duration: 7000 });
          }
        },
      });
      speakerRef.current.onEngineFailed = () => toast(t('The natural voice stopped working, so your phone’s voice is reading instead.'), { kind: 'error', duration: 8000 });
    }
    const sp = speakerRef.current;
    const nat = await naturalVoice().catch(() => null);
    sp.setEngine(nat?.engine || null, nat ? nat.lines : deviceLines);
    sp.setRate(state.settings.tts.rate || 1);
    const chosen = getVoices().then((list) => { sp.voice = sortVoices(list).find((x) => x.voiceURI === state.settings.tts.voice) || null; }, () => {});
    if (!nat) await chosen; // the natural voice needn't wait for the phone's voices
    setSel(null);
    document.getSelection()?.removeAllRanges();
    if (text) sp.start(pageRef.current, { text });
    else if (page) {
      goPage(page);
      sp.start(page, { from: { page, para: 0, n: 0 } });
    }
    else {
      const at = stopRef.current;
      const from = await startingPlace();
      sp.start(from.page, { from });
      if (at && !from.stop && at.page !== from.page) {
        toast(t('Reading from page {page}. You stopped on page {stop}.', { page: from.page, stop: at.page }), {
          action: { label: t('Go on from there'), onClick: () => { sp.start(at.page, { from: at }); goToStop(); } }, duration: 8000,
        });
      }
    }
    setChrome(false);
  }

  /** Said once: chapters are prepared by themselves, and when. */
  function tellChapters(st) {
    if (!st.natural || state.settings.chapterTipShown || !state.settings.stopTipShown || chapterMode() !== 'charging') return;
    if (!spansRef.current.some((c) => chapterOf(bookId, c.key))) return;
    setSettings({ chapterTipShown: true });
    toast(t('Bookden prepares the next chapters while your phone charges, so they play without pauses.'), {
      action: { label: t('Change'), onClick: chaptersSheet }, duration: 10000,
    });
  }

  /**
   * Where reading aloud starts: the word it stopped at when that is on the page you are on (or next to it and on
   * the screen); else the first paragraph on the screen, not the top of the page.
   */
  async function startingPlace() {
    const at = stopRef.current;
    const pg = pageRef.current;
    if (at && (at.page === pg || (Math.abs(at.page - pg) === 1 && stopVisible()))) return { ...at, stop: true };
    if (textModeRef.current) {
      const a = textPos.current;
      return a?.page && a.para >= 0 ? { page: a.page, para: a.para, n: 0 } : { page: pg, para: 0, n: 0 };
    }
    const loc = engineRef.current?.location;
    const scrolled = engineRef.current?.layout === 'scroll' && loc?.pageNumber === pg;
    return { page: pg, para: scrolled ? await paraAtTop(docRef.current, pg, loc.top) : 0, n: 0 };
  }
  function stopVisible() {
    const el = document.querySelector(textModeRef.current ? '.textmode .tm-stop' : '.pdfViewer .stop-mark');
    const r = el?.getBoundingClientRect();
    return !!r && r.bottom > 0 && r.top < innerHeight;
  }

  /** The mark, tapped: go on aloud from it, or take it away. */
  function stopMenu(anchor) {
    openMenu(anchor, [
      { heading: t('You stopped here') },
      ttsSupported() ? { label: t('Read aloud from here'), icon: 'headphones', onSelect: () => startSpeaking() } : null,
      { label: t('Remove the mark'), icon: 'trash', onSelect: clearStop },
    ], { align: 'start' });
  }

  function ttsMenu(anchor, kind) {
    const sp = speakerRef.current;
    if (!sp) return;
    if (kind === 'rate') {
      openMenu(anchor, [{ heading: t('Speed') }, ...RATES.map((r) => ({
        label: `${r}×`, checked: (state.settings.tts.rate || 1) === r,
        onSelect: () => { setSettings({ tts: { rate: r } }); sp.setRate(r); },
      }))], { align: 'start' });
    } else if (kind === 'sleep') {
      const next = outline.find((it) => it.page && it.page > pageRef.current);
      openMenu(anchor, [
        { heading: t('Stop reading') },
        { label: t('Off'), checked: !tts?.sleepAt && !tts?.stopAtPage, onSelect: () => sp.setSleep(0) },
        ...[10, 20, 30, 45, 60].map((m) => {
          const time = plural(m, 'minute', { object: true });
          return { label: t('In {m} minutes', { m, time }), onSelect: () => { sp.setSleep(m); toast(t('Read aloud will stop in {m} minutes', { m, time })); } };
        }),
        next ? { label: t('At the end of this chapter'), checked: !!tts?.stopAtPage, onSelect: () => { sp.setStopAtPage(next.page); toast(t('Read aloud will stop at the end of this chapter')); } } : null,
      ], { align: 'start' });
    } else if (kind === 'voice') {
      const natOn = !!sp.engine;
      const ns = naturalSettings();
      const setNat = (patch) => { setSettings({ tts: { natural: patch } }); reloadVoice(); };
      // the natural voice first, when the app has it: on or off, the book's voices, its settings
      const natural = !nativeVoice ? [] : voiceInstalled() ? [
        { label: t('Natural voice'), icon: 'sparkles', checked: natOn, onSelect: () => setNat({ enabled: true }) },
        { label: t('Your phone’s voice'), icon: 'device', checked: !natOn, onSelect: () => setNat({ enabled: false }) },
        natOn ? { divider: true } : null,
        natOn ? {
          label: t('Narrator and characters…'), icon: 'quote', hint: voiceLabel(ns.narrator).split(' · ')[0],
          onSelect: () => openBookVoices({ voices: voicesRef.current, onChange: reloadVoice, onPreview: () => speakerRef.current?.pause() }),
        } : null,
        natOn ? { label: t('A voice for each character'), checked: ns.characters, onSelect: () => setNat({ characters: !ns.characters }) } : null,
        natOn ? { label: t('Prepare to listen…'), icon: 'download', hint: chapterHint(), onSelect: chaptersSheet } : null,
        natOn ? { label: t('Natural voice settings…'), icon: 'settings', onSelect: openNaturalSheet } : null,
      ] : [{ label: t('Get the natural voice…'), icon: 'sparkles', onSelect: openNaturalSheet }];
      if (natOn) {
        openMenu(anchor, [{ heading: t('Voice') }, ...natural], { align: 'start' });
        return;
      }
      getVoices().then((list) => {
        const voices = sortVoices(list).slice(0, 40);
        openMenu(anchor, [{ heading: t('Voice') }, ...natural, natural.length ? { divider: true } : null,
          { label: t('Device default'), checked: !state.settings.tts.voice, onSelect: () => { setSettings({ tts: { voice: '' } }); sp.setVoice(null); } },
          ...voices.map((v) => ({
            label: `${v.name}`, hint: v.lang, checked: state.settings.tts.voice === v.voiceURI,
            onSelect: () => { setSettings({ tts: { voice: v.voiceURI } }); sp.setVoice(v); },
          }))], { align: 'start' });
      });
    }
  }

  // ---- auto-scroll -----------------------------------------------------------------------------
  function startAuto() {
    const speed = auto?.speed || 40;
    if (!textModeRef.current && engineRef.current?.layout !== 'scroll') {
      setReader({ layout: 'scroll' });
      toast(t('Switched to scroll layout for auto-scroll'));
    }
    setTimeout(() => {
      autoRef.current?.stop();
      const el = textModeRef.current ? textRef.current?.querySelector('.textmode') : containerRef.current;
      if (!el) return;
      autoRef.current = new AutoScroller(el, speed, () => { autoRef.current = null; setAuto(null); toast(t('Reached the end')); });
      setAuto({ speed, paused: false });
      setChrome(false);
    }, 80);
  }
  function stopAuto() { autoRef.current?.stop(); autoRef.current = null; setAuto(null); }
  function autoSpeed(delta) {
    setAuto((a) => {
      if (!a) return a;
      const speed = clamp(a.speed + delta, 10, 240);
      autoRef.current?.setSpeed(speed);
      return { ...a, speed };
    });
  }
  function autoPause() {
    setAuto((a) => {
      if (!a || !autoRef.current) return a;
      autoRef.current.paused = !a.paused;
      autoRef.current.last = performance.now();
      return { ...a, paused: !a.paused };
    });
  }

  // ---- menus ------------------------------------------------------------------------------------
  async function goToPageDialog() {
    const r = await promptDialog({ title: t('Go to page'), label: t('Page number (1–{total})', { total }), type: 'number', value: String(page), confirmLabel: t('Go') });
    const n = parseInt(r?.value, 10);
    if (n) goPage(n);
  }

  async function downloadPdf() {
    try {
      const blob = await loadBookFile(book);
      if (!blob) { toast(t('The PDF isn’t on this device.'), { kind: 'error' }); return; }
      const name = book.fileName || `${sanitizeFilename(book.title)}.pdf`;
      const ok = await saveBlob(blob, /\.pdf$/i.test(name) ? name : name + '.pdf');
      if (ok) toast(t('Saved a copy of the PDF'), { kind: 'ok' });
    } catch (e) { toast(e.message, { kind: 'error' }); }
  }

  const canFullscreen = isNativeApp || document.fullscreenEnabled;
  function toggleFullscreen() {
    if (isNativeApp) {
      const next = !fullscreenRef.current;
      fullscreenRef.current = next;
      setSystemBarsHidden(next);
      setFullscreen(next);
      return;
    }
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else document.documentElement.requestFullscreen?.().catch(() => toast(t('Full screen isn’t available here.')));
  }

  /** What is prepared where you are, in a word: ready, how far, to be prepared again (by an older Bookden), or nothing. */
  function chapterHint() {
    const ns = naturalSettings();
    const pg = pageRef.current;
    const span = spanAt(spansRef.current, pg);
    if (!span) return '';
    if (pagesReady(bookId, pg, pg, ns)) return t('Ready');
    const views = [...choiceOf(bookId).orders.filter((o) => pg >= o.from && pg <= o.to).map((o) => orderView(bookId, spansRef.current, o, ns, null, { left: true })), chapterView(bookId, span, ns)];
    const v = views.find((x) => x.state === 'working');
    return v ? `${Math.round(v.part * 100)}%` : views.some((x) => x.state === 'old') ? t('Prepare again') : '';
  }

  async function moreMenu(e) {
    const anchor = e.currentTarget;
    if (nativeVoice && !naturalState()) await refreshNatural().catch(() => null);
    if (!tts) voiceEarly(); // Read aloud is in this menu
    openMenu(anchor, [
      ttsSupported() ? { label: t(tts ? 'Stop reading aloud' : 'Read aloud'), icon: 'headphones', onSelect: () => (tts ? speakerRef.current?.stop() : startSpeaking()) } : null,
      chaptersSupported && voiceInstalled() && naturalSettings().enabled ? { label: t('Prepare to listen…'), icon: 'download', hint: chapterHint(), onSelect: chaptersSheet } : null,
      stop && stop.page !== page ? { label: t('Go to where you stopped'), hint: t('Page {page}', { page: stop.page }), icon: 'bookmark-fill', onSelect: goToStop } : null,
      { label: t(auto ? 'Stop auto-scroll' : 'Auto-scroll'), icon: 'auto-scroll', onSelect: () => (auto ? stopAuto() : startAuto()) },
      { label: t('Search this book'), icon: 'search', onSelect: () => openSearch() },
      { label: t('Go to page…'), icon: 'pages', onSelect: goToPageDialog },
      aiAvailable() ? { label: t('Ask Claude about this page'), icon: 'sparkles', onSelect: askAboutPage } : null,
      { divider: true },
      { label: t('Book details'), icon: 'info', onSelect: () => openSheetAction(book.id) },
      dnfMenuItem(book),
      { label: t('Change cover'), icon: 'image', onSelect: () => openCoverAction(book.id) },
      { label: t('Export highlights and notes'), icon: 'download', onSelect: () => exportNotes(book, notes), disabled: !canSaveFiles() },
      { label: t('Save a copy of the PDF'), icon: 'download', onSelect: downloadPdf, disabled: !canSaveFiles() },
      canFullscreen ? { label: t(fullscreen ? 'Exit full screen' : 'Full screen'), icon: fullscreen ? 'minimize' : 'maximize', onSelect: toggleFullscreen } : null,
    ]);
  }

  // ---- keyboard ---------------------------------------------------------------------------------
  const kb = useRef(null);
  kb.current = { phase, sel, panel, hlPop, textMode, total, tts };
  useEffect(() => {
    const onKey = (e) => {
      const k = kb.current;
      if (k.phase !== 'ready' || isTypingTarget(e.target) || e.altKey) return;
      if (document.querySelector('.overlay')) return;
      const eng = engineRef.current;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); openSearch(); return; }
      if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); if (k.textMode) bumpSize(1); else zoom('in'); return; }
      if (mod && e.key === '-') { e.preventDefault(); if (k.textMode) bumpSize(-1); else zoom('out'); return; }
      if (mod && e.key === '0') { e.preventDefault(); if (k.textMode) setReader({ reflow: { size: 19 } }); else zoom('auto'); return; }
      if (mod) return;
      const paged = eng && eng.layout !== 'scroll';
      // Space on a focused button presses the button.
      if (e.key === ' ' && e.target.closest?.('button, a[href], summary, [role="button"], [role="switch"], [role="radio"], [role="tab"], [role="menuitem"]')) return;
      // Flowing text scrolls by itself when it has focus; otherwise these keys move it from here.
      const flow = k.textMode && !textRef.current?.contains(e.target) ? textRef.current?.querySelector('.textmode') : null;
      const flowBy = (dy) => { e.preventDefault(); flow.scrollBy({ top: dy, behavior: 'smooth' }); };
      switch (e.key) {
        case 'ArrowRight': if (!k.textMode) { e.preventDefault(); if (isRTL()) eng?.prevPage(); else eng?.nextPage(); } break;
        case 'ArrowLeft': if (!k.textMode) { e.preventDefault(); if (isRTL()) eng?.nextPage(); else eng?.prevPage(); } break;
        case 'ArrowDown': if (flow) flowBy(64); break;
        case 'ArrowUp': if (flow) flowBy(-64); break;
        case 'PageDown': case ' ':
          if (paged && !k.textMode) { e.preventDefault(); if (e.key === ' ' && e.shiftKey) eng.prevPage(); else eng.nextPage(); }
          else if (flow) flowBy((e.key === ' ' && e.shiftKey ? -1 : 1) * flow.clientHeight * 0.85);
          break;
        case 'PageUp':
          if (paged && !k.textMode) { e.preventDefault(); eng.prevPage(); }
          else if (flow) flowBy(-flow.clientHeight * 0.85);
          break;
        case 'Home': e.preventDefault(); goPage(1); break;
        case 'End': e.preventDefault(); goPage(k.total); break;
        case 'b': toggleBookmark(); break;
        case 't': setPanel({ type: 'contents' }); break;
        case '/': e.preventDefault(); openSearch(); break;
        case 'f': if (isNativeApp || document.fullscreenEnabled) toggleFullscreen(); break;
        case '+': case '=': if (k.textMode) bumpSize(1); else zoom('in'); break;
        case '-': if (k.textMode) bumpSize(-1); else zoom('out'); break;
        case 'Escape':
          if (k.hlPop) setHlPop(null);
          else if (k.sel) { document.getSelection()?.removeAllRanges(); setSel(null); }
          else leaveReader();
          break;
        default:
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // ---- rendering ----------------------------------------------------------------------------------
  if (!book) {
    return html`
      <div class="reader reader-msg">
        <div class="msg-box">
          <h1>${t('This book isn’t in your library')}</h1>
          <p>${t('It may have been deleted on another device.')}</p>
          <button class="btn btn-primary" type="button" onClick=${leaveReader}>${t('Back to library')}</button>
        </div>
      </div>`;
  }

  const pct = Math.round(((book.progress?.percent ?? page / total) || 0) * 100);
  const pagesLeft = Math.max(0, total - page);
  const chapterEnd = outline.find((it) => it.page && it.page > page)?.page;
  const leftInChapter = chapterEnd ? chapterEnd - page : null;
  const isBookmarked = notes.some((n) => n.kind === 'bookmark' && n.page === page);
  const showUI = chrome || !!panel;
  const hlNote = hlPop && notes.find((n) => n.id === hlPop.id);
  const scrubPage = scrub ?? page;

  return html`
    <div class=${'reader' + (showUI ? ' chrome-on' : ' chrome-off')} data-page-theme=${rs.pageTheme} data-layout=${rs.layout}
      data-mode=${textMode ? 'text' : 'page'} style=${`--brightness:${rs.brightness};--warmth:${rs.warmth}`}>
      <div class="reader-stage" aria-hidden=${textMode ? 'true' : undefined}>
        <div class="reader-viewport" ref=${containerRef} tabindex="-1">
          <div class="pdfViewer" ref=${viewerRef}></div>
        </div>
      </div>

      ${textMode && phase === 'ready' ? html`
        <div class="textmode-wrap" ref=${textRef}>
          <${TextMode} doc=${docRef.current} pages=${total} typo=${rs.reflow} start=${textStart} jump=${jump} tts=${tts}
            stop=${showStop ? stop : null} onStopTap=${stopMenu}
            highlights=${notes.filter((n) => n.kind === 'highlight')} findQuery=${findQ}
            onPosition=${onTextPosition} onSize=${(n) => setReader({ reflow: { size: n } })}
            onTap=${() => { if (hlPop) setHlPop(null); else showChrome(!chrome); }}
            onHighlightTap=${(id, ev) => { setSel(null); setHlPop({ id, x: ev.clientX, y: ev.clientY }); }}
            onUserScroll=${onTextScroll}
            onShowOriginal=${(p) => { setTextMode(false, { offer: false }); setTimeout(() => engineRef.current?.goTo(p), 120); }} />
        </div>` : null}

      <div class="reader-dim" aria-hidden="true"></div>
      <div class="reader-warm" aria-hidden="true"></div>

      ${phase !== 'ready' ? html`<${ReaderState} phase=${phase} book=${book} err=${err}
          onRetry=${() => setAttempt((a) => a + 1)} onRelink=${async () => {
            const [file] = await pickFiles({ multiple: false });
            if (file && await relinkFile(book, file)) setAttempt((a) => a + 1);
          }} />` : null}

      <header class="r-top" aria-label=${t('Reader controls')}>
        <button class="icon-btn" type="button" aria-label=${t('Back to library')} onClick=${leaveReader}><${Icon} name="arrow-left" class="icon-dir" /></button>
        <div class="r-title">
          <span class="r-book"><bdi>${book.title}</bdi></span>
          <span class="r-chapter"><bdi>${chapter?.title || book.author || ''}</bdi></span>
        </div>
        <button class="icon-btn hide-narrow" type="button" aria-label=${t('Search this book')} onClick=${() => openSearch()}><${Icon} name="search" /></button>
        <button class=${'icon-btn' + (textMode ? ' on' : '')} type="button" aria-pressed=${String(textMode)}
          aria-label=${t('Flowing text')} title=${t(textMode ? 'Back to the original pages' : 'Flowing text: scroll and choose your text size')}
          onClick=${() => setTextMode(!textMode)} disabled=${phase !== 'ready'}><${Icon} name="text" /></button>
        <button class=${'icon-btn' + (isBookmarked ? ' marked' : '')} type="button" aria-pressed=${String(isBookmarked)}
          aria-label=${t(isBookmarked ? 'Remove bookmark' : 'Bookmark this page')} onClick=${toggleBookmark} disabled=${phase !== 'ready'}>
          <${Icon} name=${isBookmarked ? 'bookmark-fill' : 'bookmark'} />
        </button>
        <button class="icon-btn" type="button" aria-label=${t('Contents and notes')} onClick=${() => setPanel({ type: 'contents' })} disabled=${phase !== 'ready'}><${Icon} name="toc" /></button>
        <button class="icon-btn" type="button" aria-label=${t('Display settings')} onClick=${() => setPanel({ type: 'display' })}><${Icon} name="type" /></button>
        <button class="icon-btn" type="button" aria-label=${t('More')} onClick=${moreMenu} disabled=${phase !== 'ready'}><${Icon} name="more" /></button>
      </header>

      ${findQ && !panel ? html`<${FindBar} query=${findQ} find=${find}
          onPrev=${() => (textMode ? textFind(-1) : runFind(findQ, { again: true, previous: true }))}
          onNext=${() => (textMode ? textFind(1) : runFind(findQ, { again: true }))}
          onClose=${closeFind} onOpen=${() => openSearch(findQ)} />` : null}

      <footer class="r-bottom" aria-label=${t('Page navigation')}>
        <div class="r-scrub">
          ${scrub != null ? html`<div class="scrub-bubble" style=${`--at:${total > 1 ? (scrub - 1) / (total - 1) : 0}`}>
              <strong>${t('Page {page}', { page: scrub })}</strong>${chapterAt(outline, scrub)?.title ? html`<span>${chapterAt(outline, scrub).title}</span>` : null}
            </div>` : null}
          <input id="page-slider" type="range" min="1" max=${total} value=${scrubPage} aria-label=${t('Page')}
            style=${`--v:${total > 1 ? ((scrubPage - 1) / (total - 1)) * 100 : 0}%`}
            aria-valuetext=${t('Page {page} of {pages}', { page: scrubPage, pages: total })} disabled=${phase !== 'ready'}
            onInput=${(e) => setScrub(Number(e.currentTarget.value))}
            onChange=${(e) => { const n = Number(e.currentTarget.value); setScrub(null); goPage(n); }} />
        </div>
        ${textMode ? html`
          <div class="r-nav">
            <button class="r-pagebtn" type="button" onClick=${goToPageDialog}>${t('Page {page}', { page })} <span>${t('of {pages}', { pages: total })}</span></button>
            <span class="r-left">${pct}%${leftInChapter ? ' · ' + t('{time} left in chapter', { time: fmtDuration(leftInChapter * readingPace(), { short: true }) }) : pagesLeft ? ' · ' + t('{time} left', { time: fmtDuration(pagesLeft * readingPace(), { short: true }) }) : ''}</span>
            <div class="fs-ctrl" role="group" aria-label=${t('Text size')}>
              <button class="icon-btn sm" type="button" aria-label=${t('Smaller text')} disabled=${rs.reflow.size <= TEXT_MIN} onClick=${() => bumpSize(-1)}><span class="fs-a fs-a-sm" aria-hidden="true">A</span></button>
              <output class="fs-val" aria-live="polite" aria-label=${t('Text size')}>${rs.reflow.size}</output>
              <button class="icon-btn sm" type="button" aria-label=${t('Larger text')} disabled=${rs.reflow.size >= TEXT_MAX} onClick=${() => bumpSize(1)}><span class="fs-a fs-a-lg" aria-hidden="true">A</span></button>
            </div>
          </div>` : html`
          <div class="r-nav">
            <button class="icon-btn sm" type="button" aria-label=${t('Previous page')} onClick=${() => engineRef.current?.prevPage()}><${Icon} name="chevron-left" class="icon-dir" /></button>
            <button class="r-pagebtn" type="button" onClick=${goToPageDialog}>${t('Page {page}', { page })} <span>${t('of {pages}', { pages: total })}</span></button>
            <span class="r-left">${pct}%${leftInChapter ? ' · ' + t('{time} left in chapter', { time: fmtDuration(leftInChapter * readingPace(), { short: true }) }) : pagesLeft ? ' · ' + t('{time} left', { time: fmtDuration(pagesLeft * readingPace(), { short: true }) }) : ''}</span>
            <button class="icon-btn sm" type="button" aria-label=${t('Next page')} onClick=${() => engineRef.current?.nextPage()}><${Icon} name="chevron-right" class="icon-dir" /></button>
          </div>`}
      </footer>

      <div class="r-mini" aria-hidden="true">${page} / ${total}</div>

      ${tts ? html`
        <div class="ttsbar" role="region" aria-label=${t('Read aloud')}>
          <div class="tts-row">
            <button class="icon-btn sm" type="button" aria-label=${t('Previous sentence')} onClick=${() => speakerRef.current?.skip(-1)}><${Icon} name="skip-back" /></button>
            <button class="icon-btn tts-play" type="button" aria-label=${t(tts.status === 'playing' ? 'Pause' : 'Play')}
              onClick=${() => (tts.status === 'playing' ? speakerRef.current?.pause() : speakerRef.current?.resume())}>
              <${Icon} name=${tts.status === 'playing' ? 'pause' : 'play'} />
            </button>
            <button class="icon-btn sm" type="button" aria-label=${t('Next sentence')} onClick=${() => speakerRef.current?.skip(1)}><${Icon} name="skip-forward" /></button>
            ${tts.preparing
              ? html`<p class="tts-now tts-preparing" aria-live="polite"><span class="spinner xs"></span>${t(tts.asking ? 'Working out who speaks…' : 'Getting the voice ready…')}</p>`
              : html`<p class="tts-now"><span>${t('Page {page}', { page: tts.page })}${tts.who ? html`<b class="tts-who"><bdi>${tts.who.charAt(0).toUpperCase() + tts.who.slice(1)}</bdi></b>` : null}</span><bdi>${tts.sentence}</bdi></p>`}
          </div>
          <div class="tts-row tts-tools">
            <button class="btn btn-sm btn-quiet" type="button" onClick=${(e) => ttsMenu(e.currentTarget, 'rate')}>${state.settings.tts.rate || 1}×</button>
            <button class="btn btn-sm btn-quiet" type="button" onClick=${(e) => ttsMenu(e.currentTarget, 'voice')}><${Icon} name="speaker" /><span>${t('Voice')}</span></button>
            <button class=${'btn btn-sm btn-quiet' + (tts.sleepAt || tts.stopAtPage ? ' on' : '')} type="button" onClick=${(e) => ttsMenu(e.currentTarget, 'sleep')}>
              <${Icon} name="timer" /><span>${tts.sleepAt ? t('{n} min', { n: Math.max(1, Math.round((tts.sleepAt - Date.now()) / 60000)) }) : t(tts.stopAtPage ? 'Chapter end' : 'Sleep')}</span>
            </button>
            <button class="btn btn-sm btn-quiet" type="button" onClick=${() => speakerRef.current?.stop()}><${Icon} name="stop" /><span>${t('Stop')}</span></button>
          </div>
        </div>` : null}

      ${auto ? html`
        <div class="autobar" role="region" aria-label=${t('Auto-scroll')}>
          <${Icon} name="auto-scroll" />
          <button class="icon-btn sm" type="button" aria-label=${t('Slower')} onClick=${() => autoSpeed(-10)}><${Icon} name="minus" /></button>
          <output class="auto-speed">${auto.speed}</output>
          <button class="icon-btn sm" type="button" aria-label=${t('Faster')} onClick=${() => autoSpeed(10)}><${Icon} name="plus" /></button>
          <button class="icon-btn sm" type="button" aria-label=${t(auto.paused ? 'Resume' : 'Pause')} onClick=${autoPause}><${Icon} name=${auto.paused ? 'play' : 'pause'} /></button>
          <button class="icon-btn sm" type="button" aria-label=${t('Stop auto-scroll')} onClick=${stopAuto}><${Icon} name="x" /></button>
        </div>` : null}

      ${sel && !panel ? html`<${SelectionBar} sel=${sel}
          onColor=${(c) => addHighlight(c)}
          onNote=${() => addHighlight('yellow', true)}
          onCopy=${() => { copyText(sel.text); }}
          onTranslate=${() => translateSelection(sel)}
          onLookup=${() => openLookup(sel.text, { canAsk: aiAvailable(), onAsk: () => openAi({ text: sel.text, page: sel.page }, 'define'),
            onTranslate: isNativeApp ? () => translateSelection(sel) : null })}
          onSearch=${() => { const q = sel.text.slice(0, 80); document.getSelection()?.removeAllRanges(); setSel(null); openSearch(q); }}
          onSpeak=${ttsSupported() ? () => startSpeaking(sel.text) : null}
          onStopHere=${stopAtSelection}
          onAsk=${aiAvailable() ? () => openAi({ text: sel.text, page: sel.page }) : null} />` : null}

      ${hlNote ? html`<${HighlightPopover} note=${hlNote} at=${hlPop} onClose=${() => setHlPop(null)}
          onColor=${(c) => updateNote({ ...hlNote, color: c })}
          onNote=${() => { setHlPop(null); editNote(hlNote); }}
          onCopy=${() => { setHlPop(null); copyText(hlNote.text); }}
          onTranslate=${() => { setHlPop(null); translateHighlight(hlNote); }}
          onDelete=${() => { setHlPop(null); removeNote(hlNote); }}
          onAsk=${aiAvailable() ? () => openAi({ text: hlNote.text, page: hlNote.page }) : null} />` : null}

      ${panel?.type === 'contents' ? html`<${ContentsPanel} doc=${docRef.current} outline=${outline} notes=${notes} page=${page} pages=${total}
          tab=${panel.tab} onClose=${() => setPanel(null)} onGoPage=${goPage} onGoItem=${goItem}
          stop=${stop} onGoStop=${goToStop} onClearStop=${clearStop}
          onEditNote=${(n) => { setPanel(null); editNote(n); }} onDeleteNote=${removeNote} />` : null}
      ${panel?.type === 'display' ? html`<${DisplayPanel} settings=${rs} set=${setReader} textMode=${textMode} setTextMode=${setTextMode}
          zoomPct=${zoomPct} onZoom=${zoom} onRotate=${rotate} onClose=${() => setPanel(null)} />` : null}
      ${panel?.type === 'search' ? html`<${SearchPanel} doc=${docRef.current} query=${panel.query} onClose=${() => setPanel(null)}
          onQuery=${(q) => runFind(q)}
          onPick=${(p, q) => {
            setPanel(null);
            if (textMode) {
              setFindQ(q);
              setPage(p);
              setJump((j) => ({ page: p, para: 0, frac: 0, seq: (j?.seq || 0) + 1, find: true }));
              engineRef.current?.find(q);
            } else { goPage(p); setTimeout(() => runFind(q), 120); }
          }} />` : null}
      ${panel?.type === 'ai' ? html`<${AiPanel} book=${book} ctx=${panel.ctx} initial=${panel.initial} onClose=${() => setPanel(null)} />` : null}
    </div>`;
}

function ReaderState({ phase, book, err, onRetry, onRelink }) {
  if (phase === 'loading') {
    return html`
      <div class="reader-msg" role="status">
        <div class="msg-box">
          <div class="msg-cover"><${Cover} book=${book} size="lg" /></div>
          <p class="msg-loading"><span class="spinner"></span>${t('Opening “{title}”…', { title: book.title })}</p>
        </div>
      </div>`;
  }
  const cloud = state.mode === 'cloud';
  const content = {
    nofile: {
      title: t(cloud ? 'This book’s PDF is on another device' : 'The PDF file for this book is missing'),
      text: t(cloud
        ? (book.fileNote === 'too-large'
          ? 'It’s larger than 20 MB, so it stays on the device you added it from. Choose the same PDF on this device to read it here.'
          : 'It hasn’t been uploaded to your library yet. Open Bookden on the device you added it from, or choose the same PDF here.')
        : 'Choose the same PDF again to keep reading. Your progress and notes are still here.'),
      action: html`<button class="btn btn-primary" type="button" onClick=${onRelink}><${Icon} name="upload" /><span>${t('Choose the PDF')}</span></button>`,
    },
    locked: {
      title: t('“{title}” is locked', { title: book.title }),
      text: t('This PDF needs its password before it can be shown.'),
      action: html`<button class="btn btn-primary" type="button" onClick=${onRetry}><${Icon} name="lock" /><span>${t('Enter password')}</span></button>`,
    },
    error: {
      title: t('This book couldn’t be opened'),
      text: err,
      action: html`<button class="btn btn-primary" type="button" onClick=${onRetry}><${Icon} name="refresh" /><span>${t('Try again')}</span></button>`,
    },
  }[phase] || { title: '', text: '' };
  return html`
    <div class="reader-msg">
      <div class="msg-box">
        <div class="msg-cover"><${Cover} book=${book} size="lg" /></div>
        <h1>${content.title}</h1>
        <p>${content.text}</p>
        <div class="msg-actions">
          ${content.action}
          <button class="btn" type="button" onClick=${leaveReader}>${t('Back to library')}</button>
        </div>
      </div>
    </div>`;
}
