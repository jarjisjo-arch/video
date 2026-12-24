#!/usr/bin/env bash
# Builds Bookden.apk: copies the Bookden web app in, creates the Android project with Bookden's native
# helper (read aloud, saving files, keeping the screen on, PDFs from other apps, back button,
# reading-streak reminders, translation on the phone, Google sign-in for the Drive backup),
# icons and splash screen, then a signed APK (Bookden.apk) and a signed app bundle for Google Play (Bookden.aab).
# Needs Node 22+, JDK 21 and the Android SDK. GitHub's ubuntu-latest runner has all of them
# (see .github/workflows/folio-apk.yml).
# VERSION_CODE (a whole number that goes up each build) lets a new APK install over the old one
# and keep the library. The version name is 2.<VERSION_CODE>: builds 1.1 to 1.10 were named
# 1.<VERSION_CODE>, and some phone installers and updaters read a version name as a decimal
# number, which makes 1.10 (= 1.1) look older than 1.9. Every 2.x name is above every 1.x one.
# TEST_ABI=x86_64 builds Bookden-test.apk instead, for the test on a test phone (test/): a debug
# app for that processor, never published.
set -euo pipefail
cd "$(dirname "$0")"
VERSION_CODE="${VERSION_CODE:-1}"
VERSION_NAME="${VERSION_NAME:-2.${VERSION_CODE}}"
ABI="${TEST_ABI:-arm64-v8a}" # the processor the natural voice and the AI that works out who speaks are built for
# FOLIO_SIGNING_KEY: the password of Bookden's private signing key (a GitHub Actions secret, see the end)

npm ci --no-audit --no-fund
./copy-web.sh
# an app that can't open, or that tells a page's paragraphs and what people say apart worse than before, isn't built
node check-imports.mjs www/js
node test/paragraphs.mjs www/js
node test/speech.mjs www/js
rm -rf android
npx cap add android
npx capacitor-assets generate --android \
  --iconBackgroundColor '#132C28' --iconBackgroundColorDark '#132C28' \
  --splashBackgroundColor '#132C28' --splashBackgroundColorDark '#132C28'

# Bookden's native helper, and the activity that loads it
APP_ID=$(node -p "require('./capacitor.config.json').appId")
PKG_DIR="android/app/src/main/java/$(echo "$APP_ID" | tr . /)"
test -f "$PKG_DIR/MainActivity.java"
for f in MainActivity BookView FolioNativePlugin ReminderReceiver NaturalVoice VoicePacks Phone SpeakerModel SpeechCodec \
         ChapterStore ChapterWorker ChapterService ChapterJob ListenService Words; do
  sed "s/^package .*;/package $APP_ID;/" "native/$f.java" > "$PKG_DIR/$f.java"
done
# the page is a BookView, which goes on reading aloud with the phone locked: Capacitor's own layout with that class in it
LAYOUT=res/layout/capacitor_bridge_layout_main.xml
mkdir -p android/app/src/main/res/layout
sed "s/com\.getcapacitor\.CapacitorWebView/$APP_ID.BookView/g" "node_modules/@capacitor/android/capacitor/src/main/$LAYOUT" > "android/app/src/main/$LAYOUT"
grep -q "<$APP_ID.BookView" "android/app/src/main/$LAYOUT" || { echo "::error::Capacitor's layout has changed: BookView isn't in it"; exit 1; }
# the notification icons
mkdir -p android/app/src/main/res/drawable
cp native/res/drawable/ic_stat_folio.xml native/res/drawable/ic_stat_listen.xml android/app/src/main/res/drawable/

# "Open with Bookden" for PDFs in file managers, browsers and chat apps, and "Share to Bookden"
python3 - <<'PY'
p = 'android/app/src/main/AndroidManifest.xml'
s = open(p).read()
launcher = '<category android:name="android.intent.category.LAUNCHER" />\n            </intent-filter>\n'
assert launcher in s, 'launcher intent filter not found'
pdf = '''
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="content" />
                <data android:scheme="file" />
                <data android:mimeType="application/pdf" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <action android:name="android.intent.action.SEND_MULTIPLE" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="application/pdf" />
            </intent-filter>
'''
s = s.replace(launcher, launcher + pdf, 1)
# Reading-streak reminders: an alarm that shows a notification, set again after a restart.
# (Android 13 and later ask the reader before Bookden may show notifications.)
receiver = """
        <receiver android:name=".ReminderReceiver" android:exported="false">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
            </intent-filter>
        </receiver>
        <!-- prepares chapters for listening in the background: in a notification, or as a job while the phone charges -->
        <service android:name=".ChapterService" android:exported="false" android:foregroundServiceType="dataSync|mediaProcessing" />
        <service android:name=".ChapterJob" android:exported="false" android:permission="android.permission.BIND_JOB_SERVICE" />
        <!-- reading aloud with the phone locked: the player in the notifications -->
        <service android:name=".ListenService" android:exported="false" android:foregroundServiceType="mediaPlayback" />
    </application>"""
assert s.count('</application>') == 1, 'application end not found'
s = s.replace('    </application>', receiver, 1)
assert 'ReminderReceiver' in s, 'receiver not added'
perms = """    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
    <uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PROCESSING" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK" />
    <uses-permission android:name="android.permission.WAKE_LOCK" />
</manifest>
"""
assert s.rstrip().endswith('</manifest>'), 'manifest end not found'
s = s.rstrip()[: -len('</manifest>')] + perms
open(p, 'w').write(s)
PY

# The natural voice: Kokoro (an open-source voice model) run on the phone by sherpa-onnx, whose Android
# libraries and Java classes are fetched here at the version Bookden was tested with. The voice itself is
# downloaded inside the app (see folio-android/voices). Only 64-bit ARM phones get it.
# sherpa-onnx comes with ONNX Runtime 1.24.3, whose 8-bit convolutions are slow. Version 1.32 makes the same speech
# about three times as fast (0.18 instead of 0.57 seconds of work for a second of speech, on four ARM cores), so that
# one goes in, and rebind-ort.py lets the library use it.
NATIVE_DL=$(mktemp -d)
fetch() { # url sha256 file
  curl -fsSL --retry 3 -o "$3" "$1"
  echo "$2  $3" | sha256sum -c --quiet - || { echo "::error::$1 isn't the file Bookden was tested with"; exit 1; }
}
SHERPA=1.12.40
fetch "https://github.com/k2-fsa/sherpa-onnx/releases/download/v$SHERPA/sherpa-onnx-v$SHERPA-android.tar.bz2" \
  da420813333033fab3a5061bf1cb5bc3153d87f1de5e63795345b8e44f469233 "$NATIVE_DL/sherpa-android.tar.bz2"
fetch "https://github.com/k2-fsa/sherpa-onnx/releases/download/v$SHERPA/sherpa-onnx-v$SHERPA.jar" \
  01135e584332a64e16ee2e23bfef5bd12e976618003e9002d793170b55fc570b "$NATIVE_DL/sherpa-onnx.jar"
ORT=1.32.0
fetch "https://repo1.maven.org/maven2/com/microsoft/onnxruntime/onnxruntime-android/$ORT/onnxruntime-android-$ORT.aar" \
  8e8dbb412ed4939675a157702f0c1e3621b436a645af7f7244536ac20bfad628 "$NATIVE_DL/onnxruntime.aar"
LIBS="android/app/src/main/jniLibs/$ABI"
mkdir -p android/app/libs "$LIBS"
cp "$NATIVE_DL/sherpa-onnx.jar" "android/app/libs/sherpa-onnx-$SHERPA.jar"
tar xjf "$NATIVE_DL/sherpa-android.tar.bz2" -C "$NATIVE_DL" "./jniLibs/$ABI/libsherpa-onnx-jni.so"
cp "$NATIVE_DL/jniLibs/$ABI/libsherpa-onnx-jni.so" "$LIBS/"
unzip -p "$NATIVE_DL/onnxruntime.aar" "jni/$ABI/libonnxruntime.so" > "$LIBS/libonnxruntime.so"
python3 native/rebind-ort.py "$LIBS/libsherpa-onnx-jni.so" "$LIBS/libonnxruntime.so"

# The AI that works out who is speaking (for a voice per character): llama.cpp, as the llama-cpp-python 0.3.38
# source package carries it, built here with the engine around it (native/who).
fetch "https://files.pythonhosted.org/packages/source/l/llama-cpp-python/llama_cpp_python-0.3.38.tar.gz" \
  0570c9736b5e2a239b651da18687238eeba7fc2369dcdfd8cbb009dc1321e23f "$NATIVE_DL/llama-cpp-python.tar.gz"
tar xzf "$NATIVE_DL/llama-cpp-python.tar.gz" -C "$NATIVE_DL" llama_cpp_python-0.3.38/vendor/llama.cpp
mkdir -p android/app/src/main/cpp android/app/src/main/java/com/bookden/who
mv "$NATIVE_DL/llama_cpp_python-0.3.38/vendor/llama.cpp" android/app/src/main/cpp/llama.cpp
# the source package keeps a pointer to a git folder it doesn't include; without it the build stops asking git
rm -f android/app/src/main/cpp/llama.cpp/.git
cp native/who/CMakeLists.txt native/who/who-core.h native/who/who-core.cpp native/who/who-jni.cpp android/app/src/main/cpp/
cp native/who/java/com/bookden/who/WhoSpeaks.java android/app/src/main/java/com/bookden/who/
rm -rf "$NATIVE_DL"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
NDK_VERSION=$(ls "$SDK/ndk" 2>/dev/null | sort -V | tail -1)
CMAKE_VERSION=$(ls "$SDK/cmake" 2>/dev/null | sort -V | tail -1)
[ -n "$NDK_VERSION" ] || { echo "::error::No Android NDK in $SDK/ndk"; exit 1; }
echo "NDK $NDK_VERSION, CMake ${CMAKE_VERSION:-3.22.1}"
python3 - "$NDK_VERSION" "${CMAKE_VERSION:-3.22.1}" "$ABI" <<'PY2'
import sys
ndk, cmake, abi = sys.argv[1:4]
p = 'android/app/build.gradle'
s = open(p).read()
bt = "    buildTypes {\n"
assert s.count(bt) == 1, 'buildTypes not found'
s = s.replace(bt, f"""    ndkVersion '{ndk}'
    defaultConfig {{
        externalNativeBuild {{ cmake {{ abiFilters '{abi}'; arguments '-DANDROID_STL=c++_static', '-DCMAKE_BUILD_TYPE=RelWithDebInfo' }} }}
    }}
    externalNativeBuild {{
        cmake {{ path 'src/main/cpp/CMakeLists.txt'; version '{cmake}' }}
    }}
""" + bt, 1)
open(p, 'w').write(s)
PY2

# On-phone translation (Google ML Kit): the translator, with languages downloaded when the reader
# asks for them, and a small built-in model that tells which language a passage is in. Also Google
# sign-in for the Drive backup.
python3 - "${TEST_ABI:-}" <<'PY'
import sys
p = 'android/app/build.gradle'
s = open(p).read()
anchor = "    implementation project(':capacitor-android')\n"
assert anchor in s, 'capacitor-android dependency not found'
s = s.replace(anchor, anchor + "    implementation 'com.google.mlkit:translate:17.0.3'\n    implementation 'com.google.mlkit:language-id:17.0.6'\n", 1)
# The Google Drive backup: Google Identity Services asks the reader for access to Bookden's Drive folder.
s = s.replace(anchor, anchor + "    implementation 'com.google.android.gms:play-services-auth:21.4.0'\n", 1)
# The translator's engine is about 17 MB for each kind of processor. Phones use ARM, so only the two
# ARM builds go in, packed compressed (Android unpacks them when it installs the app).
abis = f"'{sys.argv[1]}'" if sys.argv[1] else "'arm64-v8a', 'armeabi-v7a'"
bt = "    buildTypes {\n"
assert s.count(bt) == 1, 'buildTypes not found'
s = s.replace(bt, f"""    defaultConfig {{
        ndk {{ abiFilters {abis} }}
    }}
    packaging {{
        jniLibs {{ useLegacyPackaging = true }}
    }}
""" + bt, 1)
open(p, 'w').write(s)
PY

# a version number that goes up with every build
sed -i "s/versionCode 1\$/versionCode ${VERSION_CODE}/; s/versionName \"1.0\"/versionName \"${VERSION_NAME}\"/" android/app/build.gradle
grep -q "versionCode ${VERSION_CODE}\$" android/app/build.gradle
grep -qF "versionName \"${VERSION_NAME}\"" android/app/build.gradle
grep -q 'android:mimeType="application/pdf"' android/app/src/main/AndroidManifest.xml
grep -q 'registerPlugin(FolioNativePlugin.class)' "$PKG_DIR/MainActivity.java"
grep -q 'android:name=".ReminderReceiver"' android/app/src/main/AndroidManifest.xml
grep -q 'POST_NOTIFICATIONS' android/app/src/main/AndroidManifest.xml
grep -q 'android:foregroundServiceType="dataSync|mediaProcessing"' android/app/src/main/AndroidManifest.xml
grep -q 'android:foregroundServiceType="mediaPlayback"' android/app/src/main/AndroidManifest.xml
grep -q 'android.permission.BIND_JOB_SERVICE' android/app/src/main/AndroidManifest.xml
grep -q 'com.google.mlkit:translate' android/app/build.gradle
grep -q 'play-services-auth' android/app/build.gradle
[ -n "${TEST_ABI:-}" ] || grep -q "abiFilters 'arm64-v8a', 'armeabi-v7a'" android/app/build.gradle
grep -q "externalNativeBuild" android/app/build.gradle
# the voice's library asks for the runtime that is there
grep -q "VERS_$ORT" "$LIBS/libsherpa-onnx-jni.so"
grep -q "VERS_$ORT" "$LIBS/libonnxruntime.so"
test -f android/app/src/main/cpp/llama.cpp/include/llama.h
# every class of Bookden's own is in (one left out of the list above would only fail when it is first used)
for f in native/*.java; do test -f "$PKG_DIR/$(basename "$f")" || { echo "::error::$f isn't copied into the app"; exit 1; }; done
test -f android/app/src/main/res/drawable/ic_stat_folio.xml
test -f android/app/src/main/res/drawable/ic_stat_listen.xml

[ "${SKIP_GRADLE:-}" = 1 ] && { echo "Android project ready (Gradle skipped)"; exit 0; }

cd android
chmod +x gradlew
TASKS="assembleRelease bundleRelease"
[ -n "${TEST_ABI:-}" ] && TASKS=assembleDebug
# Maven Central sometimes turns GitHub's runners away ("429 Too Many Requests"); try again after a pause.
for attempt in 1 2 3; do
  if ./gradlew --no-daemon $TASKS; then break; fi
  if [ "$attempt" = 3 ]; then echo "::error::Gradle failed three times"; exit 1; fi
  echo "Gradle failed (attempt $attempt), trying again in $((attempt * 60)) s"
  sleep $((attempt * 60))
done
if [ -n "${TEST_ABI:-}" ]; then
  cp app/build/outputs/apk/debug/app-debug.apk ../Bookden-test.apk
  ls -l ../Bookden-test.apk
  exit 0
fi
UNSIGNED=app/build/outputs/apk/release/app-release-unsigned.apk
BUNDLE=app/build/outputs/bundle/release/app-release.aab
test -f "$UNSIGNED"
test -f "$BUNDLE"

# Signing. Bookden's private key is in the repository only encrypted (folio-upload.jks.enc); its password is
# the FOLIO_SIGNING_KEY secret (GitHub: Settings → Secrets and variables → Actions). The same key signs the
# APK on the release and the app bundle for Google Play, where it is the "upload key" (Google Play then
# signs the app it delivers with its own key). Without the password nothing is signed or published.
if [ -z "${FOLIO_SIGNING_KEY:-}" ]; then
  echo "::error::The FOLIO_SIGNING_KEY secret is missing, so this build can't be signed. Add it in the repository's Settings → Secrets and variables → Actions (see folio-android/play/README.md)."
  exit 1
fi
KEYDIR=$(mktemp -d)
trap 'rm -rf "$KEYDIR"' EXIT
KS="$KEYDIR/folio-upload.jks"
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in ../folio-upload.jks.enc -out "$KS" -pass env:FOLIO_SIGNING_KEY \
  || { echo "::error::FOLIO_SIGNING_KEY doesn't open folio-upload.jks.enc: check the secret's value"; exit 1; }
# The key stays RSA 3072 (or smaller): with a bigger key the APK is signed with SHA-512, and some phones'
# installers (a Xiaomi HyperOS phone did) refuse that with "package appears to be invalid".
keytool -list -v -keystore "$KS" -storepass:env FOLIO_SIGNING_KEY | grep -qE "(2048|3072)-bit RSA key" \
  || { echo "::error::The signing key must be RSA 2048 or 3072 bits"; exit 1; }

# The APK: signed with all three schemes (v1 JAR + v2 + v3). Some phone makers' installers (Xiaomi, OPPO,
# Realme, Vivo) reject an APK that only has the v2 signature with "package appears to be invalid".
BT=$(ls -d "${ANDROID_HOME:-$ANDROID_SDK_ROOT}"/build-tools/* | sort -V | tail -1)
"$BT/zipalign" -f -p 4 "$UNSIGNED" aligned.apk
"$BT/apksigner" sign --ks "$KS" --ks-pass env:FOLIO_SIGNING_KEY --key-pass env:FOLIO_SIGNING_KEY --ks-key-alias folio \
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true --out ../Bookden.apk aligned.apk
"$BT/apksigner" verify --verbose --print-certs --min-sdk-version 18 ../Bookden.apk | tee verify.txt
grep -q "v1 scheme (JAR signing): true" verify.txt
grep -q "v2 scheme (APK Signature Scheme v2): true" verify.txt
# the engines of the natural voice and of the AI that works out who speaks are in it (64-bit ARM)
unzip -l ../Bookden.apk | grep -q "lib/arm64-v8a/libsherpa-onnx-jni.so"
unzip -l ../Bookden.apk | grep -q "lib/arm64-v8a/libonnxruntime.so"
unzip -l ../Bookden.apk | grep -q "lib/arm64-v8a/libbookden-who.so"
# the right key: its certificate fingerprint (the same SHA-1/SHA-256 Google Cloud and Play know)
grep -qi "SHA-256 digest: 4ae6e1b2c46c424dc4788ee4da5504fc4dc0140a6b3e57148703c9dd1376cd8e" verify.txt

# The app bundle for Google Play, signed the way Play asks for (jarsigner, SHA-256)
cp "$BUNDLE" ../Bookden.aab
jarsigner -keystore "$KS" -storepass:env FOLIO_SIGNING_KEY -keypass:env FOLIO_SIGNING_KEY \
  -sigalg SHA256withRSA -digestalg SHA-256 ../Bookden.aab folio
jarsigner -verify ../Bookden.aab | tee verify-aab.txt
grep -q "jar verified" verify-aab.txt
keytool -printcert -jarfile ../Bookden.aab | grep -E "Owner|SHA1|SHA256"
ls -l ../Bookden.apk ../Bookden.aab
