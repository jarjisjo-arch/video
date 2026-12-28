#!/usr/bin/env bash
# Starts an emulated Android phone and waits for it: emulator.sh <API level> [host]
# Needs the Android SDK and KVM (GitHub's ubuntu-latest has both). host: with the machine's own processor. The
# emulator's usual one has no AVX2, so the voice is slower there than on a phone, and the AI that works out who speaks far too slow.
set -euo pipefail
API="$1"
SDK="${ANDROID_HOME:?set ANDROID_HOME}"
export ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$HOME/.android/avd}"
TOOLS="$(ls -d "$SDK"/cmdline-tools/*/bin | sort -V | tail -1)"
IMAGE="system-images;android-$API;google_apis;x86_64"
mkdir -p "$ANDROID_AVD_HOME"
yes 2>/dev/null | "$TOOLS/sdkmanager" --licenses >/dev/null || true
"$TOOLS/sdkmanager" --install emulator platform-tools "$IMAGE" 2>&1 | tr '\r' '\n' | grep -v '%' | tail -5
echo no | "$TOOLS/avdmanager" create avd --force -n phone -k "$IMAGE" -d pixel_6 >/dev/null
cat >> "$ANDROID_AVD_HOME/phone.avd/config.ini" <<'INI'
hw.ramSize=7168
hw.cpu.ncore=4
disk.dataPartition.size=8G
hw.lcd.width=720
hw.lcd.height=1560
hw.lcd.density=280
showDeviceFrame=no
INI
# (with -gpu swiftshader_indirect the whole phone freezes as soon as Bookden draws a book's cover)
nohup "$SDK/emulator/emulator" -avd phone -no-window -no-audio -no-boot-anim -no-snapshot -no-metrics \
  -gpu swangle_indirect -memory 7168 -cores 4 ${2:+-qemu -cpu "$2"} > emulator.log 2>&1 &
timeout 300 "$SDK/platform-tools/adb" wait-for-device
for i in $(seq 150); do
  [ "$("$SDK/platform-tools/adb" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break
  sleep 2
  [ "$i" = 150 ] && { echo "::error::the emulated phone didn't start"; tail -40 emulator.log; exit 1; }
done
# let it settle: a fresh phone goes on setting itself up, and rebuilds what is on the screen while it does
ADB="$SDK/platform-tools/adb"
while [ "$("$ADB" shell getprop init.svc.bootanim | tr -d '\r')" = running ]; do sleep 1; done
"$ADB" shell 'settings put global hide_error_dialogs 1'
sleep 25
echo "Android $("$SDK/platform-tools/adb" shell getprop ro.build.version.release | tr -d '\r') (API $API) is up"
