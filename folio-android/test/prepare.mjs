// A chapter prepared in the background on a test phone: asked for in the reader, then Bookden is swiped away, the
// screen goes off and Android puts the phone to sleep. The notification shows how far it is and says when it is
// ready; the chapter then plays from its kept sound. Also what happens when Android's daily time for such work is up.
import { App, API, PACKS, PKG, test, expect, log, sleep, sh, shot, screenOff, screenOn, home, swipeAway, running, unplugged, notes, player, processor, service, silences } from './phone.mjs';
import { charAt, partAt, startIn } from '../../folio/js/reader/place.js';

const WORKING = 7301;
const READY = 7302;

await test('Preparing a chapter', async (app) => {
  sh(`pm grant ${PKG} android.permission.POST_NOTIFICATIONS`);
  unplugged();
  await app.start();
  await app.download(...PACKS);
  const id = await app.addBook();
  await app.goPage(5);

  log('asked for in the reader');
  await app.more('Prepare this chapter to listen');
  await app.until('the sheet', () => !!document.querySelector('.ch-card'));
  await sleep(800);
  shot('sheet');
  log('  the sheet:', await app.run(() => document.querySelector('.ch-card').innerText.replace(/\s+/g, ' ')));
  await app.tap('.ch-card .btn-primary');
  const asked = Date.now();
  let c;
  for (;;) {
    c = await app.chapters();
    if (c.now) break;
    if (Date.now() - asked > 90000) throw new Error('nothing started: ' + JSON.stringify(c));
    await sleep(500);
  }
  log(`  work started after ${Date.now() - asked} ms:`, JSON.stringify(c.now));
  await sleep(2500);
  const sv = service('ChapterService');
  expect(sv?.foreground && sv.types === (API >= 35 ? 0x2000 : 0x1), `Android lets it work with a notification: ${JSON.stringify(sv)}`);
  let n = notes().find((x) => x.id === WORKING);
  expect(n && /Preparing Chapter 2/.test(n.title), 'the notification: ' + JSON.stringify(n));
  shot('working');
  sh('cmd statusbar expand-notifications');
  await sleep(1800);
  shot('notification');
  sh('cmd statusbar collapse');
  await sleep(800);

  log('swiped away, screen off, phone asleep');
  app.disconnect();
  home();
  await sleep(1000);
  const pid = running();
  expect(swipeAway(), 'swiped away from the recent apps');
  screenOff();
  await sleep(1500);
  sh('dumpsys deviceidle enable deep; dumpsys deviceidle force-idle deep');
  log('  the phone is in', sh('dumpsys deviceidle get deep'), '| screen', /mWakefulness=(\w+)/.exec(sh('dumpsys power'))?.[1]);
  let was = '';
  for (;;) {
    await sleep(8000);
    const all = notes();
    n = all.find((x) => x.id === WORKING);
    const line = n ? `${n.sub} ${n.text}` : '';
    if (line !== was) { was = line; log('  ', line || 'no notification'); }
    const ready = all.find((x) => x.id === READY);
    if (ready) {
      expect(/is ready to listen to/.test(ready.title), `told when it is ready, ${Math.round((Date.now() - asked) / 1000)} s after asking: ${JSON.stringify(ready)}`);
      break;
    }
    if (!n && running() !== pid) throw new Error('Bookden was closed in the middle of the work');
    if (Date.now() - asked > 20 * 60000) throw new Error('it takes too long: ' + line);
  }
  expect(running() === pid, 'by the same Bookden, which was never closed');
  await sleep(1500);
  expect(!service('ChapterService')?.foreground, 'the service is over when the work is');
  sh('dumpsys deviceidle unforce');
  await screenOn();
  sh('cmd statusbar expand-notifications');
  await sleep(1500);
  shot('ready');
  sh('cmd statusbar collapse');

  log('listening to it');
  app = Object.assign(new App(), { errors: app.errors });
  await app.start();
  await app.openBook(id);
  c = await app.chapters();
  const ch = c.chapters.find((x) => x.chapter === 'p4-6');
  const has = await app.chapter(id, 'p4-6');
  expect(ch?.state === 'ready' && has.lines === ch.count && !has.without, `the whole chapter is there: ${has.lines} lines, ${has.without} of them without sound (${has.sounds} different sounds, ${has.voices} voices)`);
  log(`  ${Math.round(ch.audioMs / 1000)} s of speech, ${(ch.bytes / 1e6).toFixed(1)} MB (${(ch.bytes / 1e6 / (ch.audioMs / 60000)).toFixed(2)} MB a minute); ${c.work?.toFixed(2)} s of work for a second of speech; a question to the model takes ${Math.round(c.askMs / 1000 * 10) / 10} s for 1000 letters and ${Math.round(c.lineMs)} ms a line`);
  expect(ch.bytes / (ch.audioMs / 60000) < 0.9e6, 'kept small (AAC)');
  if (PACKS.includes('speakers')) expect(ch.settled, 'the speaker model has settled who speaks');
  log(`  who speaks: ${Object.entries(has.who.reduce((o, w) => { o[w || 'the narrator, or nobody named'] = (o[w || 'the narrator, or nobody named'] || 0) + 1; return o; }, {})).map(([w, n]) => `${w} ${n}`).join(', ')}; ${has.named} settled by the model`);
  await app.goPage(4);
  await app.more('Read aloud');
  const t = await app.run(() => Date.now());
  const first = await app.until('the first sound', () => window.__rec.plays.find((p) => p.start), { timeout: 60000, every: 60 });
  expect(first.start - t < 2500, `the first sound came ${first.start - t} ms after asking`);
  await sleep(25000);
  shot('listening');
  screenOff();
  await sleep(4000);
  const work = await processor(18);
  expect(work < 30 && player()?.state === 'PLAYING', `with the phone locked it takes ${work}% of one processor`);
  await screenOn();
  await sleep(1500);
  shot('unlocked');
  const plays = await app.plays();
  const s = silences(plays);
  log(`  ${s.lines} lines; silence between them: ${s.middle} ms in the middle, ${s.longest} ms at most`);
  expect(plays.every((p) => p.stored || !p.end), 'every line from the kept sound');
  expect(s.longest < 1200, 'no pauses');
  await app.tap('.ttsbar button', 'Stop');
  await sleep(1500);
  const all = await app.plays();
  const cut = all.at(-1);
  shot('stopped');
  await app.more('Read aloud');
  const on = await app.until('the reading to go on', (k) => window.__rec.plays[k]?.start && window.__rec.plays[k], { timeout: 20000, every: 60 }, all.length);
  const back = startIn(cut.text, charAt(cut.text, cut.part || 0));
  expect(on.id === cut.id && on.chapter && Math.abs(on.from - (back ? partAt(cut.text, back) : 0)) < 0.02,
    `stopped after ${Math.round((cut.part || 0) * 100)}% of “${cut.text}”, on from “${cut.text.slice(back, back + 30)}” (${on.from.toFixed(2)}) in the same sound, ${on.start - on.call} ms after it was asked for`);
  await sleep(1500);
  await app.tap('.ttsbar button', 'Stop');
  await sleep(1000);

  if (API >= 35) {
    log("Android's time for background work runs out");
    sh('device_config put activity_manager media_processing_fgs_timeout_duration 20000');
    await app.goPage(8);
    await app.more('Prepare this chapter to listen');
    await app.until('the sheet', () => !!document.querySelector('.ch-card'));
    await app.tap('.ch-card .btn-primary');
    for (let i = 0; ; i++) {
      if (service('ChapterService')?.foreground) break;
      if (i > 90) throw new Error('nothing started: ' + JSON.stringify(await app.chapters()));
      await sleep(1000);
    }
    app.disconnect();
    home();
    const t1 = Date.now();
    while (service('ChapterService')?.foreground && Date.now() - t1 < 90000) await sleep(1000);
    expect(!service('ChapterService')?.foreground, `it stops in time, after ${Math.round((Date.now() - t1) / 1000)} s`);
    await sleep(12000);
    expect(running(), 'and Bookden is not closed for it');
    const jobs = sh(`dumpsys jobscheduler ${PKG}`);
    expect(/ChapterJob/.test(jobs) && /CHARGING/.test(jobs), 'the rest waits for the charger');
    sh('device_config delete activity_manager media_processing_fgs_timeout_duration');
    app = Object.assign(new App(), { errors: app.errors });
    await app.start();
    await sleep(4000);
    c = await app.chapters();
    expect(c.now?.chapter === 'p7-9' && service('ChapterService')?.foreground, 'opening Bookden lets it go on: ' + JSON.stringify(c.now || c));
    await app.run(() => window.Capacitor.nativePromise('FolioNative', 'chapterStop', {}));
    await sleep(1500);
    expect(!service('ChapterService')?.foreground, 'and Stop stops it, also in the middle of a long line');
    c = await app.chapters();
    expect(!c.now && !c.running, 'and Bookden shows it: ' + JSON.stringify(c.now || c.chapters.find((x) => x.chapter === 'p7-9')?.state));
  }
});
