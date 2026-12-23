// The next chapters prepared by themselves while the phone charges, on a test phone: planned while listening, begun
// by Android once the phone is plugged in with Bookden closed, stopped when it is unplugged, carried on from the last
// line, and carried on after a restart of the phone too.
import { App, PACKS, PKG, test, expect, log, sleep, sh, restart, shot, screenOff, screenOn, home, swipeAway, running, unplugged, charging, service, logcat } from './phone.mjs';

// what is kept, seen from outside Bookden: its chapters' folders, the answers about who speaks, the lines made into sound
const DIR = `/sdcard/Android/data/${PKG}/files/chapters`;
const files = (name) => sh(`ls ${DIR}/*/*/${name} 2>/dev/null`).split('\n').filter((l) => l.endsWith(name));
const kept = () => ({ lines: Number(sh(`cat ${DIR}/*/*/index.tsv 2>/dev/null | wc -l`)) || 0, answers: Number(sh(`cat ${DIR}/*/*/answers.json 2>/dev/null | wc -c`)) || 0, ready: files('done.json').length });
const more = (a, b) => b.lines > a.lines || b.answers > a.answers || b.ready > a.ready;
const say = (k) => `${k.ready} chapters ready, ${k.lines} lines, ${k.answers} letters of answers`;
const job = () => sh(`dumpsys jobscheduler ${PKG}`);
const until = async (what, ok, ms, every = 2000) => { const t = Date.now(); for (;;) { const v = ok(); if (v) return Math.max(1, Math.round((Date.now() - t) / 1000)); if (Date.now() - t > ms) { expect(false, `${what}, within ${Math.round(ms / 1000)} s`); return 0; } await sleep(every); } };
// Android's own record of when the job ran
const history = () => log('  Android wrote down:\n' + sh('dumpsys jobscheduler').split('\n').filter((l) => /(START|STOP)[^:]*: /.test(l) && l.includes(PKG)).slice(-16).map((l) => '           ' + l.trim().slice(0, 150)).join('\n'));

await test('While the phone charges', async (app) => {
  sh(`pm grant ${PKG} android.permission.POST_NOTIFICATIONS`);
  unplugged(80);
  await app.start();
  await app.download(...PACKS);
  const id = await app.addBook();
  await app.goPage(2);

  log('planned while listening');
  await app.more('Read aloud');
  let c;
  const t0 = Date.now();
  for (;;) {
    c = await app.chapters();
    if (c.chapters.length >= 3) break;
    if (Date.now() - t0 > 150000) break;
    await sleep(1500);
  }
  expect(c.chapters.length >= 2 && c.chapters.every((x) => x.state === 'waiting' && x.why === 'charging' && x.auto), `after ${Math.round((Date.now() - t0) / 1000)} s: ` + c.chapters.map((x) => `${x.name} ${x.state} (${x.why})`).join(', '));
  await app.tap('.ttsbar button', 'Stop');
  await sleep(1500);
  expect(/ChapterJob/.test(job()) && /CHARGING/.test(job()), 'Android is asked to begin when the phone charges');
  const planned = files('plan.json').length;
  expect(planned >= 2, `${planned} chapters are planned on the phone; ${say(kept())}`);
  await app.more('Prepare this chapter to listen');
  await app.until('the sheet', () => !!document.querySelector('.ch-card'));
  await sleep(800);
  shot('waiting');

  log('plugged in with Bookden open');
  charging(81);
  const t1 = Date.now();
  await app.until('the work to start', async () => (await window.Capacitor.nativePromise('FolioNative', 'chapterList', { book: '' })).now, { timeout: 60000 });
  expect(Date.now() - t1 < 15000 && service('ChapterService')?.foreground, `it starts at once, ${Math.round((Date.now() - t1) / 1000)} s after plugging in, with a notification`);
  await sleep(2500);
  shot('charging');
  unplugged(81);
  await app.until('the work to stop', async () => !(await window.Capacitor.nativePromise('FolioNative', 'chapterList', { book: '' })).now, { timeout: 150000 });
  await sleep(1500);
  expect(!service('ChapterService')?.foreground, 'and stops when unplugged');

  log('Bookden closed');
  app.disconnect();
  home();
  await sleep(1000);
  swipeAway();
  await sleep(1500);
  sh(`am kill ${PKG}`);
  await sleep(1500);
  log('  Bookden is', running() ? 'still in memory' : 'closed');
  screenOff();
  const k0 = kept();

  log('plugged in');
  charging(82);
  const s1 = await until('Android begins the work by itself', () => running() && more(k0, kept()), 6 * 60000);
  if (s1) log(`  ok  Android begins the work by itself: something new ${s1} s after plugging in (${say(kept())}), ${service('ChapterService')?.foreground ? 'with a notification' : 'quietly, as a job'}`);
  else log('  Android says:', job().split('\n').filter((l) => /ChapterJob|constraints|Ready|Standby|satisfied|running/i.test(l)).slice(0, 30).join('\n   '));
  await sleep(20000);

  log('unplugged');
  unplugged(83);
  await sleep(9000);
  const k1 = kept();
  await sleep(15000);
  const k2 = kept();
  expect(!more(k1, k2) && more(k0, k1), `it stops: ${say(k1)}, and no more 15 s later`);

  log('plugged in again');
  await sleep(2000);
  charging(84);
  const s2 = await until('it goes on', () => more(k2, kept()), 6 * 60000);
  const k3 = kept();
  if (s2) expect(k3.lines >= k2.lines && k3.answers >= k2.answers, `it goes on after ${s2} s, from where it was: ${say(k3)}`);
  const s3 = await until('the first chapter is ready', () => kept().ready > 0, 15 * 60000, 4000);
  if (s3) log(`  ok  the first chapter is ready after ${s3} s more`);
  history();

  log('the phone is restarted');
  const k4 = kept();
  expect(k4.ready < planned, `with work left: ${k4.ready} of ${planned} chapters ready`);
  logcat();
  await restart();
  await sleep(5000);
  unplugged(84); // (it may have begun already: the phone was charging when it was switched off)
  await sleep(9000);
  const k5 = kept();
  if (more(k4, k5)) log(`  ok  the work went on as soon as the phone was up: ${say(k5)}`);
  if (k5.ready < planned) {
    charging(85);
    const s4 = await until('the work goes on without opening Bookden', () => more(k5, kept()), 6 * 60000);
    if (s4) log(`  ok  the work goes on without opening Bookden, ${s4} s after plugging in: ${say(kept())}`);
  } else expect(more(k4, k5), 'the work went on without opening Bookden, to its end');
  history();

  log('what Bookden says');
  await screenOn();
  app = Object.assign(new App(), { errors: app.errors });
  await app.start();
  c = await app.chapters();
  log('  ' + c.chapters.map((x) => `${x.name}: ${x.state}, ${x.made} sounds for ${x.count} lines`).join('\n           '));
  const whole = c.chapters.find((x) => x.state === 'ready');
  const has = whole && await app.chapter(id, whole.chapter);
  expect(has && has.lines === whole.count && !has.without, `the first chapter is whole: ${has?.lines} lines, ${has?.without} of them without sound`);
  await app.openBook(id);
  await app.more('Prepare this chapter to listen');
  await app.until('the sheet', () => !!document.querySelector('.ch-card'));
  await sleep(1200);
  shot('sheet-later');
});
