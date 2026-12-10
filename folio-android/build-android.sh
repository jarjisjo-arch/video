#!/usr/bin/env bash
# Builds Folio.apk: copies the Folio web app in, creates the Android project with Folio's native
# helper (read aloud, saving files, keeping the screen on, PDFs from other apps, back button,
# reading-streak reminders, translation on the phone, Google sign-in for the Drive backup),
# icons and splash screen, then a signed APK.
# Needs Node 22+, JDK 21 and the Android SDK. GitHub's ubuntu-latest runner has all of them
# (see .github/workflows/folio-apk.yml).
# VERSION_CODE (a whole number that goes up each build) lets a new APK install over the old one
# and keep the library. The version name is 2.<VERSION_CODE>: builds 1.1 to 1.10 were named
# 1.<VERSION_CODE>, and some phone installers and updaters read a version name as a decimal
# number, which makes 1.10 (= 1.1) look older than 1.9. Every 2.x name is above every 1.x one.
set -euo pipefail
cd "$(dirname "$0")"
VERSION_CODE="${VERSION_CODE:-1}"
VERSION_NAME="${VERSION_NAME:-2.${VERSION_CODE}}"
KEY_PASS=folio-share  # not secret: the key is committed so every build is signed the same way

npm ci --no-audit --no-fund
./copy-web.sh
rm -rf android
npx cap add android
npx capacitor-assets generate --android \
  --iconBackgroundColor '#2029B8' --iconBackgroundColorDark '#2029B8' \
  --splashBackgroundColor '#2029B8' --splashBackgroundColorDark '#2029B8'

# Folio's native helper, and the activity that loads it
APP_ID=$(node -p "require('./capacitor.config.json').appId")
PKG_DIR="android/app/src/main/java/$(echo "$APP_ID" | tr . /)"
test -f "$PKG_DIR/MainActivity.java"
for f in MainActivity FolioNativePlugin ReminderReceiver; do
  sed "s/^package .*;/package $APP_ID;/" "native/$f.java" > "$PKG_DIR/$f.java"
done
# the streak reminder's notification icon
mkdir -p android/app/src/main/res/drawable
cp native/res/drawable/ic_stat_folio.xml android/app/src/main/res/drawable/

# "Open with Folio" for PDFs in file managers, browsers and chat apps, and "Share to Folio"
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
# (Android 13 and later ask the reader before Folio may show notifications.)
receiver = """
        <receiver android:name=".ReminderReceiver" android:exported="false">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
            </intent-filter>
        </receiver>
    </application>"""
assert s.count('</application>') == 1, 'application end not found'
s = s.replace('    </application>', receiver, 1)
assert 'ReminderReceiver' in s, 'receiver not added'
perms = """    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
    <uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />
</manifest>
"""
assert s.rstrip().endswith('</manifest>'), 'manifest end not found'
s = s.rstrip()[: -len('</manifest>')] + perms
open(p, 'w').write(s)
PY

# On-phone translation (Google ML Kit): the translator, with languages downloaded when the reader
# asks for them, and a small built-in model that tells which language a passage is in. Also Google
# sign-in for the Drive backup.
python3 - <<'PY'
p = 'android/app/build.gradle'
s = open(p).read()
anchor = "    implementation project(':capacitor-android')\n"
assert anchor in s, 'capacitor-android dependency not found'
s = s.replace(anchor, anchor + "    implementation 'com.google.mlkit:translate:17.0.3'\n    implementation 'com.google.mlkit:language-id:17.0.6'\n", 1)
# The Google Drive backup: Google Identity Services asks the reader for access to Folio's Drive folder.
s = s.replace(anchor, anchor + "    implementation 'com.google.android.gms:play-services-auth:21.4.0'\n", 1)
# The translator's engine is about 17 MB for each kind of processor. Phones use ARM, so only the two
# ARM builds go in, packed compressed (Android unpacks them when it installs the app).
bt = "    buildTypes {\n"
assert s.count(bt) == 1, 'buildTypes not found'
s = s.replace(bt, """    defaultConfig {
        ndk { abiFilters 'arm64-v8a', 'armeabi-v7a' }
    }
    packaging {
        jniLibs { useLegacyPackaging = true }
    }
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
grep -q 'com.google.mlkit:translate' android/app/build.gradle
grep -q 'play-services-auth' android/app/build.gradle
grep -q "abiFilters 'arm64-v8a', 'armeabi-v7a'" android/app/build.gradle
test -f android/app/src/main/res/drawable/ic_stat_folio.xml

[ "${SKIP_GRADLE:-}" = 1 ] && { echo "Android project ready (Gradle skipped)"; exit 0; }

cd android
chmod +x gradlew
./gradlew --no-daemon assembleRelease
UNSIGNED=app/build/outputs/apk/release/app-release-unsigned.apk

# Sign with all three schemes (v1 JAR + v2 + v3). Some phone makers' installers (Xiaomi, OPPO, Realme, Vivo)
# reject an APK that only has the v2 signature with "package appears to be invalid".
BT=$(ls -d "${ANDROID_HOME:-$ANDROID_SDK_ROOT}"/build-tools/* | sort -V | tail -1)
"$BT/zipalign" -f -p 4 "$UNSIGNED" aligned.apk
"$BT/apksigner" sign --ks ../folio-share.keystore --ks-pass "pass:$KEY_PASS" --key-pass "pass:$KEY_PASS" --ks-key-alias folio \
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true --out ../Folio.apk aligned.apk
"$BT/apksigner" verify --verbose --min-sdk-version 18 ../Folio.apk | tee verify.txt
grep -q "v1 scheme (JAR signing): true" verify.txt
grep -q "v2 scheme (APK Signature Scheme v2): true" verify.txt
ls -l ../Folio.apk
