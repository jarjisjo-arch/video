# Bookden

A private reading app for your PDF books. Add PDFs, give them covers, and read with your place, highlights and notes saved automatically. It works on phones, tablets and computers, installs like an app, and keeps working offline.

## What it does

**Library**
- Add PDFs by picking them or dragging them in (or sharing them to Bookden on Android). Title, author and page count are read from each file, and a cover is made from page 1. Duplicates are skipped.
- *Continue reading* card with your page, percent read and estimated time left.
- Filter by Reading, Not started, Finished, Did not finish, Favorites or your own **shelves**; sort by recent, added, title, author or progress; covers or list view; search titles, authors and tags.
- **Did not finish** shelf: when you decide not to finish a book, choose **Move to Did not finish** in its ⋯ menu (also in the reader's menu, or as its status in Book details). It leaves Reading and Continue reading, keeps the page where you stopped and the date, and shows a slate ribbon on a slightly faded cover. Opening it later reminds you it's on the shelf; **Give it another try** puts it back in Reading at the same page. Moving either way can be undone, and Stats counts the books you didn't finish this year.
- **To read list**: the first option in the Library's filter row (and under Library on wide screens) is a list of books you want to read one day, before you have them. Type a title and press Enter, add an author if you like, or paste a whole list at once (one book per line; bullets and numbers are dropped). Each book gets a cloth cover made from its title. Tap one to add a note (why you want it, who recommended it), move it to the top or remove it (with Undo). When you get the book, **Add PDF** puts it in your library under the title and author you wrote and takes it off the list. The list is searchable, synced like the rest of the library and included in backups.
- Book details: edit title and author, star rating, favorite, status, shelves, tags, your own notes about the book, time spent, and file info.

**Arabic**
- The whole interface is in English or Arabic (Settings → Language: Automatic follows the phone). In Arabic everything runs right to left: the layout, the page slider, and page turning (the next page is to the left, by tap, swipe or arrow key, as in an Arabic book). Numbers stay in Western digits; dates, plurals and the two-of-something forms are proper Arabic. Book titles, notes and the books themselves are never translated.

**Custom covers**
- **Design** a cover: 5 styles × 12 book-cloth colors, serif or sans lettering, your own title text.
- **Photo**: any picture, dragged and zoomed to fit the 2:3 shape.
- **A page**: any page of the book.

**Reader**
- Exact position saved automatically and restored on any device that shares the library.
- Layouts: continuous scroll, one page at a time, or side-by-side swiping; two-page spreads like an open book.
- Pinch, Ctrl+scroll or buttons to zoom; fit width or fit page; rotate.
- Page slider with chapter preview, go to page, chapter list, page thumbnails.
- Page colors: Paper, Sepia, Dusk and Night, plus brightness and a warm night-light filter.
- **Flowing text**: the lines button at the top turns a book into one continuous column of text that you scroll through, at the text size you pick (A− and A+ at the bottom, a slider, pinching the text, or Ctrl + and −). Your place stays put while the size changes, sentences carry on across page breaks, small numbers mark where each original page begins, and highlights, notes, search and read aloud all work there. Arabic and Hebrew books flow right to left; running heads and printed page numbers are left out, and contents pages read as "Title … 12". Typeface, line spacing, margins and alignment are adjustable, and every book can open in flowing text if you prefer it.
- **Reading pages from their pictures**: when a page is only a picture (a scan), or its hidden text is garbled, flowing text reads the words from the page image on your device and shows how far along it is. Scanned books are read page by page as you scroll; for a single picture page, tap *Read the text in its picture*. Poems keep their verse lines and the gap between half-lines. The language is guessed from the book and can be changed at the top of the text. Each page is read once and remembered, and read aloud uses the same text.
- Tap edges or swipe to turn, keyboard shortcuts, full screen, keep the screen awake, page-turn animation.
- Turn pages like a real book (Settings → Reading, in the Pages layout; off by default): the page curls over with light and shadow, rolls back if you let go early, and follows your finger when you pull it. Two-page spreads turn over the middle, and right to left in Arabic. An optional page-turn sound is made on the device, with no sound files.
- Password-protected PDFs (the password can be remembered).

**Highlights and notes**
- Select text to highlight in five colors, add notes, copy, translate, look up a word, find it in the book, or have it read aloud.
- **Translate**: select a passage (or tap a highlight) and choose **Translate**. In the Android app the phone translates it offline, so the text never leaves the phone: the passage's language is detected, English goes into Arabic and Arabic into English by default, and about 60 other languages can be picked. Each language is downloaded once (about 30 MB), after asking. The translation can be copied, read aloud, or saved as a note on the passage. **Settings → Translation** sets the language to translate into and lists the downloaded languages, to remove them or add more. Elsewhere Translate asks Claude (on claude.ai) or opens Google Translate.
- Bookmarks with chapter labels.
- **Notebook** of every highlight, note and bookmark across all books: search, filter by kind, book or color, copy with the source, and export as Markdown.
- Full-text search inside a book with snippets and match navigation.

**Listening, goals and more**
- **Read aloud** with the device's voices: speed, voice choice, sentence skipping, sleep timer (minutes or end of chapter), automatic page turns, and the spoken sentence highlighted in flowing text.
- **Stops on the word**: when reading aloud stops, the exact word is marked in the book. The book opens there the next time, and reading aloud starts from that word, not from the start of the page or the chapter. **Stop here** in the selection menu marks a word by hand when you read with your eyes.
- **Natural voice** (Android app, English books): a human-sounding voice that runs on the phone, with a voice of its own for each character. See below.
- **Prepared chapters and pages** (Android app, with the natural voice): the phone gets a chapter, the next pages or any run of pages you choose ready to listen to in the background, so they play without a pause. See below.
- **Auto-scroll** at an adjustable speed.
- **Reading streak**: a small golden star in the corner of the Library and Stats counts the days in a row you've read; it shines once today counts. When you open the app, the streak shows for a moment at the top ("12-day streak · Read 5 more minutes today to keep your streak"), then its star flies into the corner, so it never takes over the Library. A day counts after 5 minutes of reading (or 1, 10 or 15; you choose). A full-screen celebration marks each new day, with confetti for milestones (3 days, 1 week, 2 weeks, 1 month and on up to 1,000 days). **Streak freezes** cover a missed day so the streak carries on: you start with one, earn another every 7 days in a row, and can hold two. Tap the star for the calendar, milestones and settings. In the Android app you can also turn on a **daily reminder** at a time you choose. It only comes if you haven't read yet that day, with a last call in the evening.
- **Stats**: today against a daily minutes goal, a yearly books goal, a reading calendar (days covered by a freeze are marked), minutes per day or month, and your most-read books.
- **Backups**: one .zip with every PDF, cover, highlight, note, shelf and reading-time record; restore merges into any copy of Bookden.
- **Google Drive backup** (Android app): keeps your library in your own Google Drive and brings it back on a new phone. See below.
- **Ask Claude** about a passage or page (explain, summarize, define, translate, or ask a question) when Bookden runs on claude.ai.

## Three ways to use it

### Hosted on claude.ai
Bookden runs as a claude.ai artifact. There your library is saved privately in your claude.ai account, so books, progress, highlights and stats follow you between your phone and computer. PDFs larger than 20 MB stay on the device you added them from (open the same file on another device to read it there).

### On your own site (installable app)
Bookden is plain static files: no build step and no server code. Serve this `folio/` folder from any web server:

```bash
cd folio
python3 -m http.server 8000      # then open http://localhost:8000
```

Served over HTTPS (or from localhost), Bookden is installable from the browser menu ("Install app" or "Add to Home Screen"), works offline, accepts PDFs shared from other apps on Android, and can open PDFs directly on desktop. In this mode your books are stored only in the browser on that device; use **Settings → Back up everything** to move a library between devices.

To publish it with **GitHub Pages**: in the repository's settings open *Pages*, set *Source* to *GitHub Actions*, then run the **Deploy Bookden to GitHub Pages** workflow from the *Actions* tab. (Pages on private repositories needs a paid GitHub plan.)

### Android app
Download **[Bookden.apk](https://github.com/jarjisjo-arch/video/releases/download/bookden-latest/Bookden.apk)** on an Android phone (Android 7 or newer), open it and allow the install. Installing a newer version over it keeps your library.

Bookden used to be called Folio. Bookden is a new app on the phone (package `com.bookden.reader`), signed with Bookden's own private key, so it doesn't install over Folio. To move your library: in Folio, check that **Google Drive backup** shows your books are backed up (turn on **Back up PDFs** to keep the PDFs too), or use **Settings → Back up everything**; uninstall Folio, install Bookden, then **Connect Google Drive** with the same account (or **Restore a backup**).

The app is the same Bookden with a few things only an app can do:
- **Open with Bookden**: PDFs in your file manager, browser downloads or chat apps open straight in Bookden, and you can share PDFs to it.
- **Read aloud** uses the phone's own voices (Settings → Text-to-speech on the phone adds more).
- **Natural voice** (English books): **Settings → Natural voice → Download** (about 119 MB, Wi-Fi only unless you switch that off; it downloads in the background with Android's download manager and can be removed again). Bookden then reads aloud with Kokoro, an open voice model running on the phone, with no internet needed: a narrator voice you pick (American or British, men's and women's voices, with *Hear it*), and a voice for each character. Who says each line is worked out by an AI on the phone that reads the story itself (**AI that works out who speaks** in the same settings, about 440 MB): ModernBookNLP, trained on novels for exactly this. It reads about six pages at a time, sees who is there and who answers whom, and gives every line to a person; nothing in Bookden overrules it. It reads ahead of the voice, and starts as soon as the book is open. On chapters of novels it had never seen, it gives 93 lines in a hundred to the right person (`folio-android/voices/eval` measures this again whenever the AI or the code around it changes, and an AI that does worse isn't published), so a wrong voice can still happen now and then. Every character keeps one voice for the whole book; the read-aloud bar shows who is speaking, and **Voice → Narrator and characters** lets you change any voice. Without the AI, Bookden guesses from the words around a line ("said Alice", "he replied", two people taking turns). Books in other languages, and any lines the English voice can't say, use the phone's own voice. Once it has read a little, **Settings → Natural voice** tells how long an hour of listening takes to make on this phone; on a slow phone there may be short pauses between lines, which a prepared chapter doesn't have. A call or another app's sound pauses reading. (The place of a word inside a natural line is worked out from the lengths of the words, so the mark can be a word off.)
- **Prepared chapters and pages**: **⋯ → Prepare to listen** has the phone get part of the book ready by itself. You choose what: a **Chapter** from the list, the **Next pages** (5, 10, 20, 50 or any number, from where you are), or **From–to**, from one page to another. Each book remembers how you chose last. Pages may go across chapters or overlap what is prepared already: only what is missing is made. They are ready the next time you open the book, and stay until you have heard them and are two chapters further on. **Only what I choose in this book** keeps Bookden from preparing that book's next chapters by itself. For what you choose, first the AI reads it and works out who says each line, then every line is made into sound and kept. What you ask for goes before what is prepared by itself. It goes on with Bookden closed or the screen off, with a notification that shows how far it is, and says when it is ready. **Stop**, there or in Bookden, keeps what is made so far, and *Prepare now* goes on from it. The chapters that come next in the book you listen to are prepared by themselves while the phone charges; the same sheet and Settings change that to *At any time* or *Only when I ask*. (Plugged in with Bookden open, they start at once; with Bookden closed, Android starts them about a quarter of an hour after the battery begins to fill, or at once when it is 90% full.) A chapter takes about half a megabyte for each minute of sound, and its sound is removed once you are two chapters further on, or with the book. Some phones (Samsung, Xiaomi and others) pause apps in the background: **Settings → Apps → Bookden → Battery → Unrestricted** lets it go on; while such a phone stops it, the sheet and Settings say so. **Settings → Natural voice → Chapters to listen to** shows what the phone is doing and about how long is left.
- **Listening with the phone locked**: reading aloud goes on like music, with a player on the lock screen and in the notifications (back a sentence, pause, on a sentence, stop), which the buttons on headphones work too.
- Backups, exported notes and PDF copies go through Android's **Save** screen, so you choose the folder.
- The screen stays on while reading (if you keep that setting on), full screen hides the phone's bars, and the back button closes panels before leaving a book.
- **Translate on the phone** with Google's ML Kit: passages are translated offline, and only the language packs (about 30 MB each, when you agree) are downloaded.
- **Streak reminders**: tap the star, then turn on **Daily reminder**. Android 13 and newer ask whether Bookden may show notifications. Reminders are set with Android's alarms and come back after the phone restarts, so they work even when Bookden is closed.
- **Google Drive backup**: **Settings → Google Drive backup → Connect Google Drive**. Your books and their PDFs, covers, progress, highlights and notes, shelves, the To read list, reading time and settings are kept in your own Google Drive, and stay up to date as you read. On a new phone (or after reinstalling), tap **Restore from Google Drive** on the empty library and pick the same account. Two phones connected to one account keep each other up to date.

Books are stored in the app on that phone, not in the claude.ai library. **Settings → Back up everything** and **Restore a backup** move a library between the two.

#### Google Drive backup

Bookden asks Google only for `drive.appdata`: a hidden folder in your Drive that only Bookden can open. It can't see any of your other files, and you don't need a server or to pay for anything (the backup counts toward your Google storage, 15 GB free). What goes there: `folio-library` (books, progress, notes and highlights, shelves, the To read list, reading time and settings, gzipped), `cover-<book id>` and `pdf-<book id>.pdf`. The sample guide isn't backed up, and neither are settings that belong to one phone (its voice, reminders, the Library filter).

How it stays right on several phones (`js/sync.js`): each phone keeps its whole library and merges the copy in Drive into it. For each book, note, shelf and To read entry the newest change wins; a deletion is remembered and wins over older changes, so a book deleted on one phone goes from the others too; reading time is kept per phone and day, so nothing is counted twice. A copy in Drive that can't be read is left alone rather than written over. Changes are sent a few minutes after you make them and as soon as you leave Bookden; Bookden also looks for changes from your other phones when you come back to it and every 10 minutes while it's open. PDFs move one at a time, on Wi-Fi only unless you allow mobile data; a book opened before its PDF has come down fetches it straight away.

**Setting it up (once, for whoever builds the APK).** Google only lets an app use Drive once it is registered in a Google Cloud project with the app's package name and signing certificate. It's free.

1. Open [console.cloud.google.com](https://console.cloud.google.com), sign in, and create a project (for example "Bookden").
2. **APIs & Services → Library**: find **Google Drive API** and press **Enable**.
3. **Google Auth Platform** (it used to be called "OAuth consent screen") → **Get started**: app name **Bookden**, your email as the support email, audience **External**, your email as the contact, agree, **Create**.
4. **Data Access → Add or remove scopes**: tick **`…/auth/drive.appdata`** (paste `https://www.googleapis.com/auth/drive.appdata` under "Manually add scopes" if it isn't listed), **Update**, then **Save**.
5. **Clients → Create client**: type **Android**, package name **`com.bookden.reader`**, SHA-1 certificate fingerprint **`7B:92:0F:AB:B2:B9:56:67:0B:F3:F2:1F:06:E2:45:97:41:B3:F8:98`**, then **Create**. (That is the fingerprint of Bookden's signing key, `folio-android/folio-upload.jks.enc`.) Copies installed from Google Play are signed by Play's own key: add a second Android client with the SHA-1 Play Console shows under **App integrity → App signing** (see `folio-android/play/README.md`). No client ID or secret goes into the app.
6. **Audience → Publish app**, so any Google account can connect. `drive.appdata` is a non-sensitive scope, so Google doesn't need to review the app. (Left in *Testing*, only the test users you add there can connect, and Google asks them to allow it again every 7 days.)
7. In Bookden: **Settings → Google Drive backup → Connect Google Drive**. A new client can take a few minutes to start working.

If Connect says "this copy of Bookden isn't registered in Google Cloud yet", the package name or SHA-1 in step 5 doesn't match the app. If it says the Drive API is turned off, do step 2.

How it's built: `folio-android/` wraps this folder with [Capacitor](https://capacitorjs.com) 8 and adds a small native helper (`folio-android/native/`). The **Build Bookden Android app** workflow (`.github/workflows/folio-apk.yml`) runs on every push that changes `folio/` or `folio-android/`, builds a signed APK and an app bundle for Google Play (`Bookden.aab`) and uploads both to the `bookden-latest` release. (A commit with `[test]` in its message is not released.) **Bookden on test phones** (`.github/workflows/bookden-android-test.yml`) tries every change on Android 14, 15 and 16, on ARM processors and in the emulator: listening with the phone locked, chapters prepared in the background, and the work done while the phone charges (`folio-android/test/`). The APK and the bundle are signed with Bookden's private key: it is kept in the repository only encrypted (`folio-android/folio-upload.jks.enc`), and its password is the `FOLIO_SIGNING_KEY` Actions secret, so every build is signed the same way and updates install over each other. On Google Play it is the upload key (Play signs the app it delivers with its own key). Everything for the Play Store listing (texts in English and Arabic, icon, feature graphics, screenshots, the answers to Play Console's forms) is in `folio-android/play/`.

## Privacy

- Self-hosted and the Android app: nothing is uploaded unless you connect Google Drive. PDFs, covers and notes live in IndexedDB storage on your device.
- The Google Drive backup goes straight from the phone to your own Drive, into a hidden folder only Bookden can open; Bookden can't see your other files. **Disconnect** withdraws Bookden's access (the backup stays in Drive for later), and **Delete backup** removes it.
- On claude.ai: data is stored under your own private area of the artifact's database (`data/users/<you>/…`), which other people who open the artifact can't read. PDFs and covers are stored as the artifact's files.
- Translating in the Android app happens on the phone; the only thing fetched is a language pack from Google, the first time a language is used and only after you agree.
- The natural voice and the AI that works out who speaks are downloaded from Bookden's GitHub release when you ask for them; after that, reading aloud, working out who speaks and preparing chapters happen entirely on the phone, and prepared chapters are kept only there.
- "Look up" on a self-hosted copy asks the free dictionaryapi.dev service for single words. Web search, Wikipedia and translation open in a new tab only when you tap them.

## How it's built

- Vanilla ES modules with [Preact](https://preactjs.com) + [htm](https://github.com/developit/htm), vendored in `vendor/`.
- [PDF.js](https://mozilla.github.io/pdf.js/) 3.11.174 (with `isEvalSupported: false`, so documents can't run code) for rendering, text, search and outlines.
- Storage adapters: `js/db/local.js` (IndexedDB) and `js/db/cloud.js` (the claude.ai document store, plus its file storage for PDFs and covers).
- A service worker (`sw.js`) precaches the app for offline use. Bump `VERSION` in it when you change app files.
- [Tesseract.js](https://github.com/naptha/tesseract.js) 7 (`js/ocr.js`) reads pages that are only pictures, or whose hidden text is junk, in a background worker. `js/pdf.js` decides when a page needs it, renders the page in grey at about 200 dpi, and keeps the result in IndexedDB (`folio-ocr`). The Android app and the GitHub Pages workflow bundle the engine and the Arabic and English data under `vendor/tesseract/` (made from npm by `folio-android/copy-web.sh`; it isn't kept in git); without that folder it is loaded from jsDelivr when first needed.
- PDF.js 3.11 reverses the letters of Arabic and Hebrew ligatures when it extracts text (يف for في). `js/pdf.js` starts its worker with a small fix for that (`folioGlyph`); if a host doesn't allow it, PDF.js runs unchanged.

```
folio/
  index.html, manifest.webmanifest, sw.js
  css/app.css                 all styles (light and dark themes)
  js/main.js                  start-up
  js/store.js                 app state and saving
  js/streak.js                the reading streak: counting days, freezes, celebrations, reminders
  js/i18n.js, js/i18n-ar.js   the interface language: t('English text') and its Arabic
  js/pdf.js, js/importer.js   PDF loading, metadata, covers
  js/reader/                  viewer engine, search, read aloud
  js/ui/                      screens: library, To read list, reader, translate, notebook, stats, settings…
  js/native.js                the Android app's bridge to its native helper
  js/sync.js, js/gdrive.js    the Google Drive backup: merging, covers and PDFs; Drive's REST API
  vendor/                     PDF.js, Preact + htm (with licenses)
  samples/                    the sample guide
  tools/                      make_sample.py, build-artifact.mjs
```

### Rebuilding
- Sample guide: `pip install reportlab && python3 tools/make_sample.py`
- claude.ai build: `npm i -D esbuild && node tools/build-artifact.mjs dist-artifact` (produces `page.html` and the files to publish next to it).

## Limits

- Text read from a page's picture can have a few wrong words, especially in small, decorated or faint print. Search inside the book finds it on pages that have already been read this way. The Android app and the GitHub Pages copy read Arabic and English without downloading anything; other languages, and the claude.ai version, download what they need the first time (about 2 to 15 MB per language).
- Flowing text rebuilds paragraphs from the PDF's layout; complex layouts (tables, multiple columns, footnotes) may come out imperfect, and pictures are left out (switch back to the original pages to see them). In some Arabic PDFs a vowel mark can land on the neighbouring letter.
- Read aloud uses the voices installed on your device; quality and languages vary by system.

Licenses: PDF.js is Apache 2.0, Preact is MIT, htm is Apache 2.0, Tesseract.js and its language data are Apache 2.0 (see `vendor/`). Downloaded in the Android app: the Kokoro voice is Apache 2.0, played by sherpa-onnx (Apache 2.0) with eSpeak NG (GPL 3.0); the AI that works out who speaks is ModernBookNLP's model by Gaspard Michel (MIT), built on ModernBERT (Apache 2.0) and trained on the Project Dialogism Novel Corpus by Vishnubhotla, Hammond and Hirst (CC BY 4.0), run by llama.cpp (MIT); see `vendor/LICENSE-modernbooknlp`.
