#!/usr/bin/env bash
# Starts Android in a container on an ARM machine (redroid), so that Bookden's ARM build runs on a real ARM processor,
# as on a phone: container.sh <Android version, e.g. 15.0.0> [processors it may use: fewer make a slower phone].
# Needs Linux on 64-bit ARM with Docker (GitHub's ubuntu-24.04-arm). The tests need PHONE_CONTAINER=1 with it.
set -euo pipefail
if ! sudo modprobe binder_linux devices="binder,hwbinder,vndbinder" 2>/dev/null; then
  sudo apt-get update -qq
  sudo apt-get install -yqq "linux-modules-extra-$(uname -r)" >/dev/null
  sudo modprobe binder_linux devices="binder,hwbinder,vndbinder"
fi
command -v adb >/dev/null || { sudo apt-get update -qq; sudo apt-get install -yqq adb >/dev/null; }
mkdir -p "$HOME/phone-data"
docker run -d --privileged --name phone --cpus="${2:-4}" -v "$HOME/phone-data:/data" -p 127.0.0.1:6555:5555 \
  "redroid/redroid:${1}_64only-latest" \
  androidboot.redroid_width=720 androidboot.redroid_height=1560 androidboot.redroid_dpi=280 androidboot.use_memfd=true >/dev/null
for i in $(seq 90); do
  adb connect 127.0.0.1:6555 >/dev/null 2>&1 || true
  [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break
  sleep 2
  [ "$i" = 90 ] && { echo "::error::Android didn't start"; docker exec phone /system/bin/logcat -d -b crash,main,system 2>&1 | grep -E " [EF] |FATAL|Abort message" | grep -v "SELinux" | head -60; exit 1; }
done
adb shell 'settings put global hide_error_dialogs 1'
sleep 10
echo "Android $(adb shell getprop ro.build.version.release | tr -d '\r') is up on $(uname -m)"
