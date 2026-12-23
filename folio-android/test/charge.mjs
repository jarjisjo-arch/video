// The next chapters prepared by themselves while the phone charges, on an emulated phone: planned while listening, begun
// by Android once the phone is plugged in with Bookden closed, stopped when it is unplugged, carried on from the last
// line, and carried on after a restart of the phone too.
import { App, PKG, test, expect, log, sleep, sh, adb, shot, screenOff, screenOn, home, swipeAway, running, unplugged, charging, service, logcat } from './phone.mjs';

// how many lines are kept, counted from outside Bookden
const kept = () => Number(sh(`run-as ${PKG} sh -c 'cat files/chapters/*/*/index.tsv 2>/dev/null | wc -l'`)) || 0;
const done = () => sh(`run-as ${PKG} sh -c 'ls files/chapters/*/*/done.json 2>/dev/null'`).split('\n').filter(Boolean);
const job = () => sh(`dumpsys jobscheduler ${PKG}`);
const until = async (what, ok, ms, every = 3000) => { const t = Date.now(); for (;;) { const v = ok(); if (v) return Math.round((Date.now() - t) / 1000); if (Date.now() - t > ms) { expect(false, `${what}, within ${Math.round(ms / 1000)} s`); return 0; } await sleep(every); } };

await test('While the phone charges', async (app) => {
  sh(`pm grant ${PKG} android.permission.POST_NOTIFICATIONS`);
  unplugged(80);
  await app.start();
  await app.download('kokoro-en', 'speakers');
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
  await app.more('Prepare this chapter to listen');
  await app.until('the sheet', () => !!document.querySelector('.ch-card'));
  await sleep(800);
  shot('waiting');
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
  charging(81);
  const s1 = await until('Android begins the work by itself', () => /ChapterJob/.test(job()) && running() && kept() > k0 + 3, 6 * 60000);
  if (s1) log(`  ${kept() - k0} lines made ${s1} s after plugging in, ${service('ChapterService')?.foreground ? 'with a notification' : 'quietly, as a job'}`);
  else log('  Android says:', job().split('\n').filter((l) => /ChapterJob|constraints|Ready|Standby|satisfied|running/i.test(l)).slice(0, 30).join('\n   '));

  log('unplugged');
  unplugged(82);
  await sleep(9000);
  const k1 = kept();
  await sleep(12000);
  expect(kept() === k1 && k1 > 0, `it stops: ${k1} lines, then ${kept()}`);

  log('plugged in again');
  await sleep(2000);
  charging(83);
  const s2 = await until('it goes on', () => kept() > k1 + 2, 6 * 60000);
  if (s2) log(`  after ${s2} s, from line ${k1} on`);
  const s3 = await until('the first chapter is ready', () => done().length > 0, 15 * 60000, 5000);
  if (s3) log(`  the first chapter is ready after ${s3} s more`);

  log('the phone is restarted');
  const k2 = kept();
  logcat();
  adb(['reboot']);
  await sleep(8000);
  adb(['wait-for-device'], { timeout: 180000 });
  for (let i = 0; i < 120 && sh('getprop sys.boot_completed') !== '1'; i++) await sleep(1500);
  await sleep(5000);
  unplugged(83);
  await sleep(5000);
  charging(84);
  const s4 = await until('the work goes on without opening Bookden', () => kept() > k2 + 2, 6 * 60000);
  if (s4) log(`  after ${s4} s`);

  log('what Bookden says');
  await screenOn();
  app = Object.assign(new App(), { errors: app.errors });
  await app.start();
  c = await app.chapters();
  log('  ' + c.chapters.map((x) => `${x.name}: ${x.state}, ${x.made} of ${x.count} lines`).join('\n           '));
  expect(c.chapters.some((x) => x.state === 'ready' && x.made === x.count), 'the first chapter is whole');
  await app.openBook(id);
  await app.more('Prepare this chapter to listen');
  await app.until('the sheet', () => !!document.querySelector('.ch-card'));
  await sleep(1200);
  shot('sheet-later');
});
