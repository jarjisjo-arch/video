#!/usr/bin/env bash
# Builds Bookden-Installer.apk with the Android SDK's own tools: ./build.sh <version number>
# Signed with Bookden's key (folio-android/folio-upload.jks.enc, opened by the FOLIO_SIGNING_KEY secret).
set -euo pipefail
cd "$(dirname "$0")"
NUMBER="${1:?a version number}"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
BT="$(ls -d "$SDK"/build-tools/* | sort -V | tail -1)"
JAR="$SDK/platforms/android-36/android.jar"
echo "Build tools: $BT"
rm -rf out && mkdir -p out/classes
"$BT/aapt2" compile --dir res -o out/res.zip
"$BT/aapt2" link -I "$JAR" --manifest AndroidManifest.xml --version-code "$NUMBER" --version-name "$NUMBER" -o out/app.apk out/res.zip
javac -nowarn -Xlint:-options -source 11 -target 11 -classpath "$JAR" -d out/classes src/com/bookden/installer/*.java
"$BT/d8" --release --min-api 24 --lib "$JAR" --output out $(find out/classes -name '*.class')
(cd out && zip -q app.apk classes.dex)
"$BT/zipalign" -f -p 4 out/app.apk out/aligned.apk

if [ -z "${FOLIO_SIGNING_KEY:-}" ]; then
  echo "::error::The FOLIO_SIGNING_KEY secret is missing, so the installer can't be signed (see folio-android/play/README.md)"
  exit 1
fi
KEYDIR="$(mktemp -d)"
trap 'rm -rf "$KEYDIR"' EXIT
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in ../folio-android/folio-upload.jks.enc -out "$KEYDIR/key.jks" -pass env:FOLIO_SIGNING_KEY
"$BT/apksigner" sign --ks "$KEYDIR/key.jks" --ks-pass env:FOLIO_SIGNING_KEY --key-pass env:FOLIO_SIGNING_KEY --ks-key-alias folio \
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true --out Bookden-Installer.apk out/aligned.apk
# all three signature schemes: some phone makers' installers refuse an app without the oldest one
"$BT/apksigner" verify --verbose --print-certs --min-sdk-version 18 Bookden-Installer.apk > out/verify.txt
grep -E "Verified using v[123] |certificate SHA-256" out/verify.txt
[ "$(grep -cE "Verified using v[123] scheme .*: true" out/verify.txt)" = 3 ]
"$BT/aapt2" dump badging Bookden-Installer.apk | grep -E "^package|sdkVersion|uses-permission|application-label:"
ls -l Bookden-Installer.apk
