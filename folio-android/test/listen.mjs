// Reading aloud in the natural voice on a test phone: how soon it starts, the silences between the lines, going
// on with the phone locked for longer than seven minutes and nobody watching, the player on the lock screen, and the
// exact word it stops at: kept when Bookden is closed, and where the reading starts from the next time.
import { App, PACKS, PKG, test, expect, log, sleep, sh, shot, screenOff, screenOn, unplugged, notes, player, service, silences } from './phone.mjs';

const LOCKED = Number(process.env.LOCKED_MS || 7.5 * 60000); // past the five minutes after which browsers slow a hidden page down

await test('Listening', async (app) => {
  unplugged(); // and no permission for notifications: the player on the lock screen doesn't need it
  await app.start();
  shot('library');
  await app.download(...PACKS); // with the speaker model working on the page ahead at the same time
  const id = await app.addBook();
  await app.goPage(2);

  log('reading aloud, for the first time in this book');
  await app.more('Read aloud');
  const asked = await app.run(() => window.__rec.asked = Date.now());
  const first = await app.until('the first sound', () => window.__rec.plays.find((p) => p.start), { timeout: 90000, every: 100 });
  const load = await app.run(() => window.__rec.calls.find((c) => c.method === 'voiceLoad'));
  expect(!load.error, `the voice loaded in ${load.end - load.call} ms${load.error ? ': ' + load.error : ''}`);
  expect(first.start - asked < 9000, `the first sound came ${first.start - asked} ms after asking`);
  await sleep(35000);
  shot('reading');
  let plays = await app.plays();
  const s = silences(plays);
  log(`  ${s.lines} lines; silence between them: ${s.middle} ms in the middle, ${s.longest} ms at most`);
  log('  made ahead:', plays.filter((p) => p.end).map((p) => `${(p.makeMs / Math.max(1, p.audioMs)).toFixed(2)}`).join(' '), '(seconds of work for a second of speech)');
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
  expect(again && again.id === cut.id && again.from > 0 && again.kept, `it goes on inside the line it was in: stopped at ${cut.part?.toFixed(2)}, went on at ${again?.from?.toFixed(2)}, heard after ${again?.start - again?.call} ms`);
  sh('cmd media_session dispatch next');
  await sleep(2500);
  expect((await app.plays()).length > plays.length + 1, 'on a sentence');

  log(`locked for ${Math.round(LOCKED / 60000)} minutes, with nobody watching`);
  n0 = (await app.plays()).length;
  app.disconnect();
  const t0 = Date.now();
  const seen = new Set();
  while (Date.now() - t0 < LOCKED) {
    await sleep(15000);
    const p = player();
    if (p?.state !== 'PLAYING') { expect(false, `still playing after ${Math.round((Date.now() - t0) / 1000)} s: ${JSON.stringify(p)}`); break; }
    seen.add(p.text);
  }
  await app.connect();
  plays = (await app.plays()).slice(n0 - 1);
  const k = silences(plays);
  const spoken = plays.reduce((a, p) => a + (p.outcome === 'done' ? p.audioMs : 0), 0);
  log(`  ${k.lines} lines, ${Math.round(spoken / 1000)} s of speech in ${Math.round((Date.now() - t0) / 1000)} s; silence between lines: ${k.middle} ms in the middle, ${k.longest} ms at most, ${k.over1s} over a second`);
  log('  what the player said:', [...seen].join(' | '));
  expect(plays.slice(2).every((p) => p.hidden), 'Bookden was hidden all along');
  expect(spoken > (Date.now() - t0) * 0.8, 'reading never fell asleep');
  expect(k.longest < 2500, 'no long silence');
  await screenOn({ unlock: false });
  shot('lock-screen');
  await screenOn();
  await sleep(1500);
  shot('unlocked');

  log('stopped in the middle of a line');
  await app.until('a long line to be under way', () => { const p = window.__rec.plays.at(-1); const ms = Date.now() - p.start; return p.start && !p.end && p.text.length > 90 && ms > 2600 && ms < 4600; }, { timeout: 120000, every: 80 });
  await app.tap('.ttsbar button', 'Stop');
  await sleep(1200);
  const last = (await app.plays()).at(-1);
  const stop = () => app.run(async (b) => (await import('/js/store.js')).state.books.get(b).progress.stop, id);
  const mark = await stop();
  log(`  “${last.text}”: stopped after ${Math.round((last.part || 0) * 100)}% of it, marked at “${mark?.word}”, page ${mark?.page}`);
  expect(mark?.word && last.text.includes(mark.word), 'the word is marked');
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
  const seenMark = await app.run(() => { const r = document.querySelector('.stop-mark').getBoundingClientRect(); return r.top > 40 && r.bottom < innerHeight; });
  expect(seenMark, 'it opens with the marked word on the screen');
  expect((await stop())?.word === mark.word, 'the same word');
  shot('reopened');
  const early = await app.until('the voice, which loads by itself for a book that was listened to', () => window.__rec.calls.find((c) => c.method === 'voiceLoad' && c.end), { timeout: 60000 });
  log(`  the voice loaded by itself in ${early.end - early.call} ms`);
  const t2 = await app.run(() => Date.now());
  await app.more('Read aloud');
  const from = await app.until('the reading to start', () => window.__rec.plays.find((p) => p.start), { timeout: 90000, every: 100 });
  const said = from.text;
  log(`  it reads on with “${said.slice(0, 60)}”, ${from.start - t2} ms after opening the menu`);
  expect(from.start - t2 < 6000, 'soon');
  const at = said.indexOf(mark.word);
  expect(from.from === 0 ? at >= 0 && at <= 26 && said.length < last.text.length : false, 'from the marked word, not from the beginning of the sentence');
  await sleep(4000);
  shot('reading-on');
  await app.tap('.ttsbar button', 'Stop');
  await sleep(1500);
  expect(!service('ListenService')?.foreground, 'the player is gone when reading stops');
});
