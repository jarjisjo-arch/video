# Bookden on Google Play

Everything needed to put Bookden on Google Play: the files to upload, the text to paste and the answers to Google's forms, in the order Play Console asks for them. The package name is **`com.bookden.reader`** and can never change once the app is on Play.

Direct downloads:

- App bundle for Play: [Bookden.aab](https://github.com/jarjisjo-arch/video/releases/download/bookden-latest/Bookden.aab) (every build makes a new one, with a higher version)
- Icon: [icon-512.png](https://raw.githubusercontent.com/jarjisjo-arch/video/ccr-068b36ea-3r2550/folio-android/play/icon-512.png)
- Feature graphic: [English](https://raw.githubusercontent.com/jarjisjo-arch/video/ccr-068b36ea-3r2550/folio-android/play/feature-graphic-en.png) · [Arabic](https://raw.githubusercontent.com/jarjisjo-arch/video/ccr-068b36ea-3r2550/folio-android/play/feature-graphic-ar.png)
- Phone screenshots (1080 × 1920): [`screenshots/en/`](screenshots/en) and [`screenshots/ar/`](screenshots/ar), seven each, in the order to upload them

## 1. Once, before anything else

1. **The signing secret.** Bookden's private key is in `folio-android/folio-upload.jks.enc`, encrypted. Its password is the `FOLIO_SIGNING_KEY` secret: on GitHub, **Settings → Secrets and variables → Actions → New repository secret**, name `FOLIO_SIGNING_KEY`, value the password (it is not in this repository). Then **Actions → Build Bookden Android app → Run workflow**. Without the secret, builds stop before signing. Keep the password somewhere safe too: every update must be signed with this key. (If it is ever lost, Play can reset the upload key, but phones that installed the APK from GitHub would have to reinstall.)
2. **The website** (home page and privacy policy, from `docs/`): **Settings → Pages → Deploy from a branch**, branch `ccr-068b36ea-3r2550`, folder `/docs`, **Save**. After a minute, https://jarjisjo-arch.github.io/video/privacy.html opens.
3. **Google Drive sign-in for the GitHub APK.** The app has a new name, package and key. In Google Cloud, **Google Auth Platform → Clients → Android client**: package name **`com.bookden.reader`**, SHA-1 **`7B:92:0F:AB:B2:B9:56:67:0B:F3:F2:1F:06:E2:45:97:41:B3:F8:98`**, **Save**. Then **Branding → App name: Bookden**, **Save** (it's the name Google shows when you connect).

## 2. A developer account

Sign up at [play.google.com/console/signup](https://play.google.com/console/signup): a one-time US$25 fee and an identity check.

- A **personal** account must run a **closed test with at least 12 testers for 14 days in a row** before the app can go to everyone (section 6). An **organization** account (it needs a D-U-N-S number) doesn't.
- Play shows the developer name you choose. Use a support email you are happy to make public.

## 3. Create the app

**Home → Create app**: app name `Bookden: PDF Book Reader`, default language **English (United States)**, **App**, **Free** or **Paid**. Decide this now: a free app can never become paid later (in-app purchases can still be added). Accept the declarations and **Create app**.

## 4. App content (Dashboard → "Set up your app")

| Form | Answer |
|---|---|
| Privacy policy | `https://jarjisjo-arch.github.io/video/privacy.html` |
| App access | All functionality is available without special access. (Google Drive backup is optional and uses the reviewer's own Google account.) |
| Ads | No, my app does not contain ads |
| Content rating | See below |
| Target audience | **18 and over**. It's who the app is aimed at, not who may install it, and it keeps the review simple. "Could your app unintentionally appeal to children?" No |
| News app | No |
| COVID-19 apps | My app is not a publicly available COVID-19 contact tracing or status app |
| Data safety | See below |
| Government apps | No |
| Financial features | My app doesn't provide any financial features |
| Health | My app does not have any health features |
| Advertising ID | No (Bookden doesn't use it, and its manifest has no AD_ID permission) |
| Foreground service permissions | See below (Play asks once a bundle that has them is uploaded) |

**Content rating** (IARC questionnaire): email address for the certificate, category **Reference, News, or Educational**, then **No** to every question: violence, fear, sexuality, gambling, language, controlled substances, crude humour, users interacting or sharing content with each other, sharing location, buying digital goods, web browsing inside the app. (Search and Wikipedia links open the phone's browser.) Expected rating: Everyone / PEGI 3.

**Data safety.** Bookden has no servers and no accounts. These answers describe what leaves the phone. Check them against Google's current wording when you fill them in.

- Does your app collect or share any of the required user data types? **Yes**
- Is all of the user data collected by your app encrypted in transit? **Yes** (HTTPS)
- Account creation: **My app does not allow users to create an account** (Google sign-in only gives Bookden access to its Drive folder)
- Can users ask for their data to be deleted? **Yes**: Settings → Google Drive backup → Delete backup, or delete Bookden's hidden data in Google Drive (Settings → Manage apps)

| Data type | Collected | Shared | Ephemeral | Required or optional | Why |
|---|---|---|---|---|---|
| Files and docs (PDFs and covers, to the user's own Google Drive) | Yes | No | No | Optional | App functionality |
| App activity → Other user-generated content (highlights, notes, shelves, To read list) | Yes | No | No | Optional | App functionality |
| App activity → App interactions (reading progress, reading time) | Yes | No | No | Optional | App functionality |
| App activity → In-app search history (a word sent to dictionaryapi.dev when you tap Look up) | Yes | No | Yes | Optional | App functionality |
| App info and performance → Diagnostics (Google ML Kit, the on-phone translator, reports how it performs) | Yes | No | No | Required | Analytics |
| Device or other IDs (ML Kit's installation ID for those reports) | Yes | No | No | Required | Analytics |

The last two come from Google's ML Kit library: compare them with the "Data disclosure" page of ML Kit's documentation before you submit.

**Foreground service permissions.** Bookden goes on working with the screen off in two cases, and Play wants to know what each is for. For each type it asks for a description, what the user would notice if the system stopped it, and a link to a short screen recording (an unlisted YouTube video is fine).

| Type | What it is for | If it were stopped | What to record |
|---|---|---|---|
| `mediaPlayback` | Reading the book aloud with the screen off or in another app, started by the user with Read aloud, with a player on the lock screen | The reading would break off in the middle of a sentence | Tap Read aloud, lock the phone, pause and play on the lock screen |
| `mediaProcessing` (Android 15 and newer) | Making a chapter the user asked for into speech on the phone (Prepare this chapter to listen), with a notification that shows the progress and a Stop button | The chapter wouldn't be ready when the user wants to listen | ⋯ → Prepare this chapter to listen → Prepare, leave the app, show the notification |
| `dataSync` (Android 14 and older; choose **Local file processing**) | The same work on phones that don't have `mediaProcessing` yet | The same | The same recording |

## 5. Store listing (Grow users → Store presence → Main store listing)

- App name, short and full description: the English text below
- App icon: `icon-512.png`; feature graphic: `feature-graphic-en.png`; phone screenshots: `screenshots/en/1-library.jpg` to `7-backup.jpg`, in that order
- **Store settings**: category **Books & Reference**; contact email (required, public); website `https://jarjisjo-arch.github.io/video/`
- **Translations → Add your own translation → Arabic (ar)**: the Arabic text below, with `feature-graphic-ar.png` and `screenshots/ar/` (choose to use different graphics for this language)

## 6. Closed test (personal accounts: 12 testers for 14 days)

1. **Test and release → Testing → Closed testing → Create track** (or use **Alpha**).
2. **Countries/regions**: add the ones you want.
3. **Testers**: create an email list with at least 12 Gmail addresses of people with Android phones (or use a Google Group). Copy the **opt-in link**.
4. **Create release**: upload `Bookden.aab` (the link at the top). Play asks to use **Play App Signing**: accept. That is the "upload key" for this AAB. Add the release notes below, **Next → Save → Send for review / Start rollout**.
5. Send the testers the opt-in link: each taps **Become a tester**, then installs Bookden from Play and keeps it for 14 days.
6. After 14 days: **Dashboard → Apply for production** and answer the questions about the test.

## 7. Google Drive backup for copies from Play

Play signs the app it delivers with its own key, so Google Cloud needs that fingerprint too: **Test and release → Setup → App integrity → App signing**, copy the **App signing key certificate SHA-1**. In Google Cloud: **Google Auth Platform → Clients → Create client → Android**, package `com.bookden.reader`, that SHA-1. Keep the other Android client too (it's for the APK on GitHub).

Publish the Google sign-in too: Google Auth Platform → Branding (home page, privacy policy, authorized domain `jarjisjo-arch.github.io`) → Audience → **Publish app**. Otherwise only the test users listed there can connect Google Drive.

## 8. Production

**Test and release → Production → Create release** (or promote the closed-test release), the countries, **Review release → Start rollout**. Google's review takes from a few hours to a few days. Updates: push a change, wait for the build, upload the new `Bookden.aab` in a new release.

Note: Play installs and GitHub APK installs are signed by different keys, so one can't update the other; a phone switches by uninstalling and restoring from Google Drive.

---

## Listing text (English)

App name (30 max)
```
Bookden: PDF Book Reader
```

Short description (80 max)
```
Read PDF books, keep your place, highlight, take notes and back up to Drive.
```

Full description (4000 max)
```
Bookden is a calm, private reader for the PDF books you already have.

PICK UP RIGHT WHERE YOU LEFT OFF
• Every book opens on the page you stopped at, with your progress and the time left.
• Read the original pages, or switch to flowing text and choose your text size.
• Turn pages like a real book if you like: the page curls under your finger, with a soft paper sound.
• Listen: Bookden reads aloud with your phone's voices.

HIGHLIGHT AND TAKE NOTES
• Five highlight colours, notes and bookmarks.
• The Notebook gathers everything you marked, with search and export.

A LIBRARY THAT LOOKS LIKE ONE
• Beautiful covers, your own shelves, a To read list and Did not finish.
• Open PDFs straight from your files, your browser or chat apps.

READ EVERY DAY
• Daily goals, a reading streak and gentle reminders, if you want them.
• See your reading time and pages over the weeks.

MADE FOR ARABIC AND ENGLISH
• The whole app in Arabic or English, right to left included.
• Translate any passage on your phone, with no account.
• Scanned books too: Bookden reads the text in pages that are only pictures.

PRIVATE BY DESIGN
• Your books stay on your phone. No account, no ads, no tracking.
• Optional backup to your own Google Drive, in a hidden folder only Bookden can open. Move to a new phone without losing a page.
```

Release notes
```
The first version of Bookden on Google Play.
```

## Listing text (Arabic)

App name
```
Bookden: قارئ كتب PDF
```

Short description
```
اقرأ كتب PDF وتابع من حيث توقفت، ظلّل ودوّن، واحفظ نسخة في Google Drive.
```

Full description
```
Bookden قارئ هادئ وخاص لكتبك بصيغة PDF.

تابع القراءة من حيث توقفت
• يُفتح كل كتاب على الصفحة التي توقفت عندها، مع تقدّمك والوقت المتبقي.
• اقرأ الصفحات كما هي، أو انتقل إلى النص المتدفّق واختر حجم الخط.
• قلّب الصفحات كأنك تقرأ كتابًا حقيقيًا إن أحببت: تنثني الصفحة تحت إصبعك، مع صوت ورق خفيف.
• استمع: يقرأ Bookden بصوت عالٍ بأصوات هاتفك.

ظلّل ودوّن ملاحظاتك
• خمسة ألوان للتظليل، وملاحظات وعلامات.
• يجمع الدفتر كل ما ظلّلته، مع البحث والتصدير.

مكتبة تشبه المكتبات
• أغلفة جميلة، ورفوفك الخاصة، وقائمة للقراءة لاحقًا، وكتب لم تكملها.
• افتح ملفات PDF مباشرة من ملفاتك أو المتصفح أو تطبيقات المحادثة.

اقرأ كل يوم
• أهداف يومية، وسلسلة قراءة، وتذكيرات لطيفة إن أردتها.
• تابع وقت قراءتك وصفحاتك على مرّ الأسابيع.

مصمَّم للعربية والإنجليزية
• التطبيق كله بالعربية أو الإنجليزية، مع الكتابة من اليمين إلى اليسار.
• ترجم أي فقرة على هاتفك، دون حساب.
• والكتب المصوّرة أيضًا: يقرأ Bookden النص في الصفحات التي هي صور فقط.

الخصوصية أولًا
• تبقى كتبك على هاتفك. لا حساب، ولا إعلانات، ولا تتبّع.
• نسخة احتياطية اختيارية في Google Drive الخاص بك، في مجلد مخفي لا يفتحه إلا Bookden. انتقل إلى هاتف جديد دون أن تفقد صفحة.
```

Release notes
```
أول إصدار من Bookden على Google Play.
```

---

How the graphics were made: the screenshots are the real app (the same web code as the APK) with demo books, public-domain classics with covers designed for them, taken with Playwright at 412 × 800 and framed at 1080 × 1920. The icon is `folio/icons/icon.svg` with square corners, since Play rounds them itself.
