#!/usr/bin/env bash
# Starts Android in a container on an ARM machine (redroid), so that Bookden's ARM build runs on a real ARM processor,
# as on a phone: container.sh <Android version, e.g. 15.0.0>. Needs Linux on 64-bit ARM with Docker.
set -euo pipefail
sudo apt-get update -qq
sudo apt-get install -yqq "linux-modules-extra-$(uname -r)" adb >/dev/null
sudo modprobe binder_linux devices="binder,hwbinder,vndbinder"
mkdir -p "$HOME/phone-data"
docker run -d --privileged --name phone -v "$HOME/phone-data:/data" -p 127.0.0.1:5555:5555 \
  "redroid/redroid:${1}_64only-latest" \
  androidboot.redroid_width=720 androidboot.redroid_height=1560 androidboot.redroid_dpi=280 androidboot.use_memfd=true
for i in $(seq 90); do
  adb connect 127.0.0.1:5555 >/dev/null 2>&1 || true
  [ "$(adb -s 127.0.0.1:5555 shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break
  sleep 2
  [ "$i" = 90 ] && { echo "::error::Android didn't start"; docker logs phone | tail -20; sudo dmesg | tail -40; exit 1; }
done
echo "Android $(adb shell getprop ro.build.version.release | tr -d '\r') is up on $(uname -m)"
