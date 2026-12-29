# Reel Saver
Small Android app: Share a public Instagram reel or TikTok to it, and the video is saved to the "Video references" folder in Google Drive.

- `Finder.java` opens the link in a hidden, signed-out browser page and `extract.js` reads which video it shows. When Instagram or TikTok changes its pages, `extract.js` is what to fix.
- `SaveService.java` downloads it (the best version under 9 MB if there is one) and keeps it in an outbox until Drive has it.
- `ShareActivity.java` is the sheet: an optional instruction and one tap on the project. Each item in Drive is `Video references/<project>/<name>.mp4` plus `<name>.txt` with the project, instruction and original link; an instruction alone is just the .txt.
- Claude opens at most 10 MB per file from Drive, so a bigger video is also uploaded in 9 MB byte pieces to `<project>/Parts for Claude`; `cat` them in order to get the same file. `test/run.sh` checks this against a stand-in Drive.
- `Drive.java` uses the `drive.file` scope: the app only sees files it made. It needs an Android OAuth client in Google Cloud with package `com.jarjis.reelsaver` and the signing key's SHA-1.
- Signed with the same key as Bookden (`FOLIO_SIGNING_KEY` secret). Every push builds, tests on an emulator, then publishes to the `reel-saver-latest` release.
