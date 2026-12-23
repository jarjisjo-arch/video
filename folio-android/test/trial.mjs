// Can a book be added and read on this phone? (while looking for a way to run Android 16 in the cloud)
import { App, test, log, sleep, sh, shot, busy } from './phone.mjs';

if (process.env.WEBVIEW_FLAGS) sh(`echo 'webview ${process.env.WEBVIEW_FLAGS}' > /data/local/tmp/webview-command-line; chmod 644 /data/local/tmp/webview-command-line`);
await test('Adding a book', async (app) => {
  await app.start();
  shot('library');
  await app.addBook();
  shot('book');
  for (const p of [3, 8, 14, 20]) await app.goPage(p);
  shot('page');
  log('  the processor is busy with', busy());
  await sleep(1000);
  log('IT WORKS HERE');
});
