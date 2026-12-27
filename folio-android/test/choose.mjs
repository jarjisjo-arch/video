// Pages the reader chooses, on a test phone: the next four pages, across two chapters, while Bookden prepares a chapter by
// itself; then they are listened to when the book is opened the next time. What overlaps isn't made twice, the book keeps
// how the reader chose, and a book can be left to the reader's own choices.
import { App, PACKS, PKG, test, expect, log, sleep, sh, shot, screenOff, screenOn, home, swipeAway, unplugged, notes, silences } from './phone.mjs';

const READY = 7302;
const card = (app) => app.run(() => document.querySelector('.ch-card').innerText.replace(/\s+/g, ' '));
const type = (app, id, v) => app.run((i, x) => { const e = document.querySelector(i); e.value = x; e.dispatchEvent(new Event('input', { bubbles: true })); }, id, String(v));
const phone = (app, method, o = {}) => app.run((m, x) => window.Capacitor.nativePromise('FolioNative', m, x), method, o);
const sheet = async (app) => {
  await app.more('Prepare to listen');
  await app.until('the sheet', () => !!document.querySelector('.ch-card'));
  await sleep(800);
};

await test('Pages the reader chooses', async (app) => {
  sh(`pm grant ${PKG} android.permission.POST_NOTIFICATIONS`);
  unplugged();
  await app.start();
  await app.download(...PACKS);
  const id = await app.addBook();
  await app.goPage(8);

  log('a chapter is being prepared by itself');
  await app.more('Read aloud');
  await app.until('the chapters ahead', async () => (await window.Capacitor.nativePromise('FolioNative', 'chapterList', { book: '' })).chapters.length >= 2, { timeout: 150000, every: 1500 });
  await app.tap('.ttsbar button', 'Stop');
  await sleep(1000);
  await phone(app, 'chapterMode', { mode: 'any' });
  await app.until('some of it', async () => {
    const r = await window.Capacitor.nativePromise('FolioNative', 'chapterList', { book: '' });
    return r.now?.auto && r.now.chapter === 'p7-9' && r.chapters.find((c) => c.chapter === 'p7-9').made >= 12;
  }, { timeout: 8 * 60000, every: 1000 });

  log('the next four pages');
  await app.goPage(8);
  await sheet(app);
  await app.tap('.ch-card .segmented button', 'Next pages');
  await sleep(300);
  expect(/ready in about/.test(await card(app)), `ten pages, not asked for yet, though a chapter in them waits: ${await card(app)}`);
  await type(app, '#ch-count', 4);
  await sleep(300);
  const says = await card(app);
  shot('next-pages');
  const [, from, to] = /Pages (\d+)–(\d+)/.exec(says) || [];
  expect(Number(to) - Number(from) === 3 && Math.abs(from - 8) <= 1, `the sheet: ${says}`);
  const order = `p${from}-${to}`;
  const t0 = Date.now();
  await app.tap('.ch-card .btn-primary');
  const now = await app.until('the chosen pages to begin', async () => { const r = await window.Capacitor.nativePromise('FolioNative', 'chapterList', { book: '' }); return r.now && !r.now.auto && r.now; }, { timeout: 60000, every: 300 });
  expect(Date.now() - t0 < 30000, `they go first: ${now.chapter} began ${Date.now() - t0} ms after they were asked for`);
  let c;
  for (let i = 0; i < 40; i++) { c = await app.chapters(); if (c.chapters.filter((x) => x.order === order).length >= 2) break; await sleep(500); }
  const pieces = c.chapters.filter((x) => x.order === order).map((x) => x.chapter);
  expect(pieces.length === 2, `cut where the chapter ends: ${pieces.join(', ')}`);
  await sleep(1500);
  log('  the sheet:', await card(app));
  shot('working');

  log('swiped away, screen off');
  app.disconnect();
  home();
  await sleep(1000);
  expect(swipeAway(), 'swiped away from the recent apps');
  screenOff();
  let ready;
  for (;;) {
    await sleep(3000);
    ready = notes().find((x) => x.id === READY);
    if (ready) break;
    if (Date.now() - t0 > 15 * 60000) throw new Error('it takes too long: ' + JSON.stringify(notes()));
  }
  expect(ready.title === `Pages ${from}–${to} is ready to listen to`, `told once, when all of them are ready, after ${Math.round((Date.now() - t0) / 1000)} s: ${JSON.stringify(ready)}`);
  await screenOn();

  log('the next time');
  sh(`am force-stop ${PKG}`);
  await sleep(1500);
  app = Object.assign(new App(), { errors: app.errors });
  await app.start();
  await phone(app, 'chapterMode', { mode: 'tap' }); // (nothing else at work while it is listened to)
  await app.openBook(id);
  c = await app.chapters();
  const mine = c.chapters.filter((x) => pieces.includes(x.chapter));
  expect(mine.length === 2 && mine.every((x) => x.state === 'ready' && x.asked), `still there: ${mine.map((x) => `${x.chapter} ${x.state}, ${x.made} sounds`).join('; ')}`);
  for (const p of pieces) { const has = await app.chapter(id, p); expect(!has.without, `${p}: ${has.lines} lines, ${has.without} without sound`); }
  const wrote = sh('logcat -d -s BookdenChapters').split('\n').filter((l) => /is ready:/.test(l));
  const borrowed = wrote.reduce((n, l) => n + Number(/(\d+) taken/.exec(l)?.[1] || 0), 0);
  expect(borrowed > 0, `what both have is made once: ${wrote.map((l) => l.slice(l.indexOf(': ') + 2)).join('; ')}`);
  await app.goPage(Number(from));
  await sheet(app);
  const later = await card(app);
  shot('next-time');
  expect(/Ready/.test(later) && await app.run(() => document.querySelector('#ch-count')?.value) === '4', `the book remembers four pages at a time: ${later}`);
  await app.tap('.ch-card .btn-primary', 'Listen');
  const last = pieces.sort((a, b) => parseInt(b.slice(1), 10) - parseInt(a.slice(1), 10))[0];
  await app.until('the first sound', () => window.__rec.plays.find((p) => p.start), { timeout: 60000, every: 60 });
  await app.until('the second chapter', (k) => window.__rec.plays.some((p) => p.chapter === k && p.end), { timeout: 8 * 60000, every: 1000 }, last);
  const plays = await app.plays();
  const s = silences(plays);
  expect(plays.every((p) => p.stored || !p.end), `every line from the kept sound, on into the next chapter (${s.lines} lines)`);
  expect(s.longest < 1200, `no pauses: ${s.longest} ms at most`);
  await app.tap('.ttsbar button', 'Stop');
  await sleep(1000);

  log('pages that are ready already');
  await sheet(app);
  await app.tap('.ch-card .segmented button', 'From–to');
  await sleep(300);
  await type(app, '#ch-from', Number(from) + 1);
  await type(app, '#ch-to', Number(from) + 1);
  await sleep(400);
  expect(/Ready/.test(await card(app)), `nothing to do for a page of them: ${await card(app)}`);

  log('only what the reader chooses');
  await phone(app, 'chapterMode', { mode: 'charging' });
  await app.run(async () => (await import('/js/reader/chapters.js')).refreshChapters());
  await sleep(500);
  await app.tap('#ch-only');
  await sleep(2500);
  c = await app.chapters();
  expect(c.chapters.length && c.chapters.every((x) => x.asked || x.state === 'ready'), `nothing waits any more that wasn't asked for: ${c.chapters.map((x) => `${x.chapter} ${x.state}`).join(', ')}`);
  await app.run(() => document.querySelector('#ch-only').scrollIntoView({ block: 'center' }));
  await sleep(400);
  shot('only');
  await app.tap('.ch-row .icon-btn');
  await app.tap('.btn-danger');
  await sleep(2500);
  c = await app.chapters();
  expect(!c.chapters.some((x) => pieces.includes(x.chapter)), `removed again: ${c.chapters.map((x) => x.chapter).join(', ') || 'nothing left'}`);
});
