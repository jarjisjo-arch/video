# Folio

A private reading app for your PDF books. Add PDFs, give them covers, and read with your place, highlights and notes saved automatically. It works on phones, tablets and computers, installs like an app, and keeps working offline.

## What it does

**Library**
- Add PDFs by picking them or dragging them in (or sharing them to Folio on Android). Title, author and page count are read from each file, and a cover is made from page 1. Duplicates are skipped.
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
- Password-protected PDFs (the password can be remembered).

**Highlights and notes**
- Select text to highlight in five colors, add notes, copy, translate, look up a word, find it in the book, or have it read aloud.
- **Translate**: select a passage (or tap a highlight) and choose **Translate**. In the Android app the phone translates it offline, so the text never leaves the phone: the passage's language is detected, English goes into Arabic and Arabic into English by default, and about 60 other languages can be picked. Each language is downloaded once (about 30 MB), after asking. The translation can be copied, read aloud, or saved as a note on the passage. **Settings → Translation** sets the language to translate into and lists the downloaded languages, to remove them or add more. Elsewhere Translate asks Claude (on claude.ai) or opens Google Translate.
- Bookmarks with chapter labels.
- **Notebook** of every highlight, note and bookmark across all books: search, filter by kind, book or color, copy with the source, and export as Markdown.
- Full-text search inside a book with snippets and match navigation.

**Listening, goals and more**
- **Read aloud** with the device's voices: speed, voice choice, sentence skipping, sleep timer (minutes or end of chapter), automatic page turns, and the spoken sentence highlighted in flowing text.
- **Auto-scroll** at an adjustable speed.
- **Reading streak**: a small golden star in the corner of the Library and Stats counts the days in a row you've read; it shines once today counts. When you open the app, the streak shows for a moment at the top ("12-day streak · Read 5 more minutes today to keep your streak"), then its star flies into the corner, so it never takes over the Library. A day counts after 5 minutes of reading (or 1, 10 or 15; you choose). A full-screen celebration marks each new day, with confetti for milestones (3 days, 1 week, 2 weeks, 1 month and on up to 1,000 days). **Streak freezes** cover a missed day so the streak carries on: you start with one, earn another every 7 days in a row, and can hold two. Tap the star for the calendar, milestones and settings. In the Android app you can also turn on a **daily reminder** at a time you choose. It only comes if you haven't read yet that day, with a last call in the evening.
- **Stats**: today against a daily minutes goal, a yearly books goal, a reading calendar (days covered by a freeze are marked), minutes per day or month, and your most-read books.
- **Backups**: one .zip with every PDF, cover, highlight, note, shelf and reading-time record; restore merges into any copy of Folio.
- **Ask Claude** about a passage or page (explain, summarize, define, translate, or ask a question) when Folio runs on claude.ai.

## Three ways to use it

### Hosted on claude.ai
Folio runs as a claude.ai artifact. There your library is saved privately in your claude.ai account, so books, progress, highlights and stats follow you between your phone and computer. PDFs larger than 20 MB stay on the device you added them from (open the same file on another device to read it there).

### On your own site (installable app)
Folio is plain static files: no build step and no server code. Serve this `folio/` folder from any web server:

```bash
cd folio
python3 -m http.server 8000      # then open http://localhost:8000
```

Served over HTTPS (or from localhost), Folio is installable from the browser menu ("Install app" or "Add to Home Screen"), works offline, accepts PDFs shared from other apps on Android, and can open PDFs directly on desktop. In this mode your books are stored only in the browser on that device; use **Settings → Back up everything** to move a library between devices.

To publish it with **GitHub Pages**: in the repository's settings open *Pages*, set *Source* to *GitHub Actions*, then run the **Deploy Folio to GitHub Pages** workflow from the *Actions* tab. (Pages on private repositories needs a paid GitHub plan.)

### Android app
Download **[Folio.apk](https://github.com/jarjisjo-arch/video/releases/download/folio-latest/Folio.apk)** on an Android phone (Android 7 or newer), open it and allow the install. Installing a newer version over it keeps your library.

The app is the same Folio with a few things only an app can do:
- **Open with Folio**: PDFs in your file manager, browser downloads or chat apps open straight in Folio, and you can share PDFs to it.
- **Read aloud** uses the phone's own voices (Settings → Text-to-speech on the phone adds more).
- Backups, exported notes and PDF copies go through Android's **Save** screen, so you choose the folder.
- The screen stays on while reading (if you keep that setting on), full screen hides the phone's bars, and the back button closes panels before leaving a book.
- **Translate on the phone** with Google's ML Kit: passages are translated offline, and only the language packs (about 30 MB each, when you agree) are downloaded.
- **Streak reminders**: tap the star, then turn on **Daily reminder**. Android 13 and newer ask whether Folio may show notifications. Reminders are set with Android's alarms and come back after the phone restarts, so they work even when Folio is closed.

Books are stored in the app on that phone, not in the claude.ai library. **Settings → Back up everything** and **Restore a backup** move a library between the two.

How it's built: `folio-android/` wraps this folder with [Capacitor](https://capacitorjs.com) 8 and adds a small native helper (`folio-android/native/`). The **Build Folio Android app** workflow (`.github/workflows/folio-apk.yml`) runs on every push that changes `folio/` or `folio-android/`, builds a signed APK and uploads it to the `folio-latest` release. The signing key (`folio-share.keystore`) is kept in the repository on purpose, with its password in `build-android.sh`, so every build is signed the same way and updates install over each other. It is not a secret, so this APK is for sideloading only; a Google Play release would need its own private key.

## Privacy

- Self-hosted and the Android app: nothing is uploaded. PDFs, covers and notes live in IndexedDB storage on your device.
- On claude.ai: data is stored under your own private area of the artifact's database (`data/users/<you>/…`), which other people who open the artifact can't read. PDFs and covers are stored as the artifact's files.
- Translating in the Android app happens on the phone; the only thing fetched is a language pack from Google, the first time a language is used and only after you agree.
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

Licenses: PDF.js is Apache 2.0, Preact is MIT, htm is Apache 2.0, Tesseract.js and its language data are Apache 2.0 (see `vendor/`).
