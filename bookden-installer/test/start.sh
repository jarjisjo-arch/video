#!/usr/bin/env bash
# start.sh <system image>: an emulated phone with Google's services and the Play Store
set -euo pipefail
SDK="$ANDROID_HOME"; TOOLS="$(ls -d "$SDK"/cmdline-tools/*/bin | sort -V | tail -1)"; export ANDROID_AVD_HOME="$HOME/.android/avd"; mkdir -p "$ANDROID_AVD_HOME"
echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules >/dev/null; sudo udevadm control --reload-rules && sudo udevadm trigger --name-match=kvm
yes 2>/dev/null | "$TOOLS/sdkmanager" --licenses >/dev/null || true
"$TOOLS/sdkmanager" --install emulator platform-tools "$1" 2>&1 | tr '\r' '\n' | grep -v '%' | tail -3
echo no | "$TOOLS/avdmanager" create avd --force -n phone -k "$1" -d pixel_6 >/dev/null
printf 'hw.ramSize=6144\nhw.cpu.ncore=4\ndisk.dataPartition.size=8G\nhw.lcd.width=720\nhw.lcd.height=1560\nhw.lcd.density=280\nshowDeviceFrame=no\n' >> "$ANDROID_AVD_HOME/phone.avd/config.ini"
boot() { nohup "$SDK/emulator/emulator" -avd phone -no-window -no-audio -no-boot-anim -no-snapshot -no-metrics -gpu swangle_indirect -memory 6144 -cores 4 > emulator.log 2>&1 & }
ADB="$SDK/platform-tools/adb"; boot
timeout 100 "$ADB" wait-for-device || { echo "it didn't come up, once more"; tail -15 emulator.log; pkill -9 -f qemu-system || true; "$ADB" kill-server || true; sleep 3; boot; timeout 200 "$ADB" wait-for-device; }
for i in $(seq 150); do [ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break; sleep 2; [ "$i" = 150 ] && { tail -40 emulator.log; exit 1; }; done
while [ "$("$ADB" shell getprop init.svc.bootanim | tr -d '\r')" = running ]; do sleep 1; done
"$ADB" shell 'settings put global hide_error_dialogs 1'; sleep 25; echo up
