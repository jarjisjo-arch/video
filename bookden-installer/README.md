# Bookden Installer

A tiny Android app with one button. It downloads the newest Bookden, checks that the file is whole, and
installs it. When the phone refuses, it says why in plain words and shows Android's own message, which the
phone's normal install screen hides behind "App not installed as package appears to be invalid".

Download: https://github.com/jarjisjo-arch/video/releases/download/bookden-latest/Bookden-Installer.apk

- **What it reads:** which Bookden is on the phone (version and signing key), and the download page on GitHub
  (version, size, checksum). It sends nothing.
- **Permissions:** internet, and installing apps. The phone still asks before every install.
- **Checks:** the file's SHA-256 from the download page. If that page can't be read, the file's signature.
- **A broken connection:** the download goes on where it stopped.

## Building and testing

`build.sh <number>` builds and signs it with the Android SDK's own tools (no Gradle). GitHub does this on every
push that changes this folder (`.github/workflows/bookden-installer.yml`), uses it on emulated phones with
Android 14 to 17 (`test/phone.py`: a phone without Bookden, an update, and every kind of refusal), and then
publishes it. With `[test]` in the commit message nothing is published.

The parts that need no phone (broken downloads, the download page, the wording) are checked by `test/Checks.java`.
It needs a full Android jar for `org.json`, for example Robolectric's `android-all`:

```
javac -d out -cp android-all.jar src/com/bookden/installer/*.java test/Checks.java
java -cp out:android-all.jar com.bookden.installer.Checks
```
