// Reading aloud in the natural voice on a test phone: how soon it starts, the silences between the lines, going on
// with the phone locked for longer than seven minutes and nobody watching, the player on the lock screen, and the exact
// word it stops at: kept when Bookden is closed or swiped away in the middle of a sentence, and where the reading starts
// from the next time.
import { App, PACKS, PKG, test, expect, log, sleep, sh, shot, screenOff, screenOn, swipeAway, unplugged, notes, player, service, silences, sounding, wakefulness, busy, plain } from './phone.mjs';
import { charAt, partAt, startIn } from '../../folio/js/reader/place.js';

const LOCKED = Number(process.env.LOCKED_MS || 7.5 * 60000); // past the five minutes after which browsers freeze a hidden page (newer ones: one)

await test('Listening', async (app) => {
  unplugged(); // and no permission for notifications: the player on the lock screen doesn't need it
  await app.start();
  shot('library');
  await app.download(...PACKS); // with the AI that works out who speaks reading the pages ahead at the same time
  const id = await app.addBook();
  await app.goPage(2);
  const stop = () => app.run(async (b) => (await import('/js/store.js')).state.books.get(b).progress.stop, id);

  log(`reading aloud, for the first time in this book${await app.run(() => matchMedia('(prefers-reduced-motion: reduce)').matches) ? '' : ', with moving signs on the screen'}`);
  const asked = await app.run(() => window.__rec.asked = Date.now());
  await app.more('Read aloud');
  log('  meanwhile the processor is busy with', busy());
  const first = await app.until('the first sound', () => window.__rec.plays.find((p) => p.start), { timeout: 90000, every: 100 });
  const load = await app.run(() => window.__rec.calls.find((c) => c.method === 'voiceLoad'));
  expect(!load.error, `the voice was called for after ${load.call - asked} ms and there in ${load.end - load.call} ms (${load.loadMs} ms to load it)${load.error ? ': ' + load.error : ''}`);
  // (the book was opened a moment ago: when its first lines leave open who speaks, the AI has to read the passage first: once for each chapter)
  const looked = await app.run((ms) => window.__rec.calls.some((c) => c.method === 'whoRead' && c.call < ms), first.call);
  const slow = Math.max(0, load.loadMs - 1500); // (some of the emulator's computers take twice as long to load the voice)
  expect(first.start - asked - slow < (!looked ? 5000 : process.env.SLOW ? 15000 : 9000), `the first sound came ${first.start - asked} ms after asking (the line was asked for after ${first.call - asked} ms)`);
  await sleep(35000);
  shot('reading');
  let plays = await app.plays();
  const s = silences(plays);
  log(`  ${s.lines} lines; silence between them: ${s.middle} ms in the middle, ${s.longest} ms at most`);
  expect(s.longest < 700, 'no silence while the lines after the first are still being made');
  log('  made ahead:', plays.filter((p) => p.end).map((p) => `${(p.makeMs / Math.max(1, p.audioMs)).toFixed(2)}`).join(' '), '(seconds of work for a second of speech)');
  const reads = () => app.run(() => window.__rec.calls.filter((c) => c.method === 'whoRead'));
  const read = (await reads())[0];
  if (read) log(`  the AI was given its first passage ${read.call - first.start} ms after the first sound, and ${read.end ? `had read it ${read.end - read.call} ms later${read.error ? ': ' + read.error : ''}` : 'is still reading it, or waiting for the voice'}`);
  expect(plays.filter((p) => p.outcome === 'done').length >= 4, 'several lines were read to their end');
  const pl = player();
  expect(pl?.state === 'PLAYING' && /Six Chapters|novel/i.test(pl.text), 'the phone knows it is playing: ' + JSON.stringify(pl));
  expect(service('ListenService')?.foreground, 'as a player that may go on in the background: ' + JSON.stringify(service('ListenService')));
  log('  notifications:', JSON.stringify(notes()));

  log('paused and played again with the buttons on the lock screen');
  let n0 = plays.length;
  screenOff();
  await sleep(6000);
  sh('cmd media_session dispatch pause');
  await sleep(2500);
  expect(player()?.state === 'PAUSED', 'pause: ' + JSON.stringify(player()));
  plays = await app.plays();
  const cut = plays[plays.length - 1];
  await sleep(4000);
  expect((await app.plays()).length === plays.length, 'and nothing is read meanwhile');
  sh('cmd media_session dispatch play');
  await sleep(3500);
  expect(player()?.state === 'PLAYING', 'play: ' + JSON.stringify(player()));
  const again = (await app.plays())[plays.length];
  // on from the word it was at, or the pause just before it; a short line from its beginning
  const back = startIn(cut.text, charAt(cut.text, cut.part || 0));
  expect(again && again.id === cut.id && again.start - again.call < 400 && Math.abs(again.from - (back ? partAt(cut.text, back) : 0)) < 0.01,
    `it goes on in the line it was in: “${cut.text}” stopped at ${cut.part?.toFixed(2)}, went on from “${cut.text.slice(back, back + 24)}” (${again?.from?.toFixed(2)}), heard after ${again?.start - again?.call} ms`);
  sh('cmd media_session dispatch next');
  await sleep(2500);
  expect((await app.plays()).length > plays.length + 1, 'on a sentence');

  log(`locked for ${Math.round(LOCKED / 60000)} minutes, with nobody watching`);
  n0 = (await app.plays()).length;
  app.disconnect();
  const t0 = Date.now();
  const seen = new Set();
  const screens = new Set();
  while (Date.now() - t0 < LOCKED) {
    await sleep(15000);
    const p = player();
    if (p?.state !== 'PLAYING') { expect(false, `still playing after ${Math.round((Date.now() - t0) / 1000)} s: ${JSON.stringify(p)}`); break; }
    seen.add(p.text);
    screens.add(wakefulness());
  }
  await app.connect();
  const now = await app.run(() => Date.now());
  plays = (await app.plays()).slice(n0 - 1);
  const k = silences(plays);
  log(`  ${k.lines} lines in ${Math.round((Date.now() - t0) / 1000)} s; silence between lines: ${k.middle} ms in the middle, ${k.longest} ms at most, ${k.over1s} over a second`);
  log('  what the player said:', [...seen].join(' | '));
  expect(!screens.has('Awake'), `the screen was off all along: ${[...screens].join(', ')}`);
  expect(plays.slice(2).every((p) => !p.hidden), 'the page was kept awake');
  // a page that is frozen leaves a line unfinished until it wakes up (a line's pause after it is 0.65 s at most)
  const late = plays.map((p) => ({ text: p.text, over: (p.end || now) - (p.start || now) - (p.audioMs || p.text.length * 80 + 1000) })).sort((a, b) => b.over - a.over)[0];
  expect(late.over < 2500, `reading never fell asleep: no line took more than ${Math.round(late.over)} ms longer than its sound (“${late.text.slice(0, 40)}”)`);
  expect(k.longest < 2500, 'no long silence');
  const passages = await reads();
  if (passages.length) log(`  the AI read ${passages.filter((c) => c.end && !c.error).length} passages so far, in ${passages.filter((c) => c.end).map((c) => Math.round((c.end - c.call) / 1000)).join(', ')} s`);
  if (PACKS.includes('who')) expect(passages.some((c) => c.end && !c.error), 'the AI has read ahead while the voice was speaking');

  log('stopped from the lock screen');
  sh('cmd media_session dispatch stop');
  await sleep(3000);
  const m1 = await stop();
  let last = (await app.plays()).at(-1);
  expect(!service('ListenService')?.foreground && last.end && m1?.word && plain(last.text).includes(plain(m1.word)), `at “${m1?.word}”, after ${Math.round((last.part || 0) * 100)}% of “${last.text}”`);
  expect(await app.run(() => document.hidden), 'and the page may rest now');
  await screenOn({ unlock: false });
  shot('lock-screen');
  await screenOn();
  await sleep(1500);
  shot('unlocked');
  expect(!(await app.run(() => document.hidden)), 'until the phone is unlocked');

  log('stopped in the middle of a line');
  await app.goPage(4); // it opens with a long sentence
  await app.more('Read aloud');
  await app.until('a long line to be under way', () => { const p = window.__rec.plays.at(-1); const ms = Date.now() - p.start; return p.start && !p.end && p.text.length > 80 && ms > 2600 && ms < 4600; }, { timeout: 90000, every: 80 });
  await app.tap('.ttsbar button', 'Stop');
  await sleep(1200);
  last = (await app.plays()).at(-1);
  const mark = await stop();
  log(`  “${last.text}”: stopped after ${Math.round((last.part || 0) * 100)}% of it, marked at “${mark?.word}”, page ${mark?.page}`);
  expect(mark?.word && mark.page === 4 && plain(last.text).includes(plain(mark.word)), 'the word is marked');
  shot('stopped');
  await sleep(2500);

  log('Bookden closed for good and opened again');
  app.disconnect();
  sh(`am force-stop ${PKG}`);
  await sleep(2000);
  app = Object.assign(new App(), { errors: app.errors });
  await app.start();
  await app.openBook(id);
  await app.until('the mark', () => !!document.querySelector('.stop-mark'), { timeout: 15000 });
  await sleep(1200);
  const seenMark = () => app.run(() => { const m = document.querySelector('.stop-mark')?.getBoundingClientRect(); return !!m && m.top > 40 && m.bottom < innerHeight; });
  expect(await seenMark(), 'it opens with the marked word on the screen');
  expect((await stop())?.word === mark.word, 'the same word');
  shot('reopened');
  const early = await app.until('the voice, which loads by itself for a book that was listened to', () => window.__rec.calls.find((c) => c.method === 'voiceLoad' && c.end), { timeout: 60000 });
  log(`  the voice loaded by itself in ${early.end - early.call} ms`);
  const t2 = await app.run(() => Date.now());
  await app.more('Read aloud');
  log('  meanwhile the processor is busy with', busy());
  const from = await app.until('the reading to start', () => window.__rec.plays.find((p) => p.start), { timeout: 90000, every: 100 });
  expect(from.start - t2 < 3500, `it reads on soon, with “${from.text.slice(0, 60)}”: ${from.start - t2} ms after opening the menu (${from.start - from.call} ms after the line was asked for)`);
  await sleep(4000);
  const one = (await app.plays()).find((p) => p.start && p.end);
  if (one) log(`  that line took ${one.makeMs} ms to make, for ${one.audioMs} ms of speech`);
  const said = plain((await app.plays()).map((p) => p.text).join(' ')); // (a long line is made in two parts, so that it starts sooner)
  const at = said.indexOf(plain(mark.word));
  expect(from.from === 0 && at >= 0 && at <= 26 && !last.text.startsWith(from.text), 'from the marked word, not from the beginning of the sentence');
  shot('reading-on');
  await app.tap('.ttsbar button', 'Stop');
  await sleep(1500);
  expect(!service('ListenService')?.foreground, 'the player is gone when reading stops');

  log('swiped away in the middle of a line');
  await app.goPage(11);
  await app.more('Read aloud');
  const line = await app.until('a long line to be well under way', async (b) => {
    const p = window.__rec.plays.at(-1);
    const ms = Date.now() - p.start;
    const { n: at = 0, page } = (await import('/js/store.js')).state.books.get(b).progress.stop || {};
    const from = ((window.__from ||= {})[p.call] ??= at); // where the line starts in its paragraph
    // (with some four seconds of it still to be heard: swiping takes a while. The voice says 17 characters a second)
    return p.start && !p.end && ms > 5200 && ms < 6400 && p.text.length * 59 - ms > 3800 && { text: p.text, ms, from, at, page };
  }, { timeout: 120000, every: 80 }, id);
  app.disconnect();
  swipeAway();
  await sleep(3000);
  expect(!sounding() && !service('ListenService')?.foreground, 'it is silent');
  app = Object.assign(new App(), { errors: app.errors });
  await app.start();
  await app.openBook(id);
  const m2 = await stop();
  const far = (n) => `${Math.round(100 * (n - line.from) / line.text.length)}%`;
  expect(m2?.page === line.page && m2.n >= Math.max(line.at, line.from + 16) && m2.n < line.from + line.text.length && plain(line.text).includes(plain(m2.word)),
    `${line.ms} ms into “${line.text}”: marked at “${m2?.word}”, ${far(m2?.n)} of the way (a moment before it was at ${far(line.at)})`);
  await app.until('the mark', () => !!document.querySelector('.stop-mark'), { timeout: 15000 });
  await sleep(1200);
  expect(await seenMark(), 'and it opens with that word on the screen');
  shot('after-swiping');
});
