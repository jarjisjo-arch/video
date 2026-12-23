#!/usr/bin/env bash
# What does Android 16 in a container need on this machine? Tries several ways of starting it.
set -uo pipefail
uname -r
ls -la /dev/dma_heap /dev/udmabuf /dev/dri /dev/ion 2>&1 | head -20
grep -E "DMABUF|UDMABUF|ASHMEM|MEMFD|DRM_VGEM|DRM_VKMS" "/boot/config-$(uname -r)" || true
sudo apt-get update -qq
sudo apt-get install -yqq "linux-modules-extra-$(uname -r)" adb >/dev/null 2>&1
sudo modprobe binder_linux devices="binder,hwbinder,vndbinder"
sudo modprobe udmabuf 2>&1 || true
sudo modprobe vgem 2>&1 || true
ls -la /dev/dma_heap /dev/udmabuf /dev/dri 2>&1 | head -20
OK=''
try() {
  local name="$1" props="$2"; shift 2
  docker rm -f phone >/dev/null 2>&1; sudo rm -rf "$HOME/phone-data"; mkdir -p "$HOME/phone-data"
  if [ -n "$props" ]; then printf '%b' "$props" | sudo tee "$HOME/phone-data/local.prop" >/dev/null; sudo chmod 644 "$HOME/phone-data/local.prop"; fi
  docker run -d --privileged --name phone --cpus=4 -v "$HOME/phone-data:/data" -p 127.0.0.1:6555:5555 redroid/redroid:16.0.0_64only-latest \
    androidboot.redroid_width=720 androidboot.redroid_height=1560 androidboot.redroid_dpi=280 "$@" >/dev/null
  for i in $(seq 25); do
    adb connect 127.0.0.1:6555 >/dev/null 2>&1 || true
    if [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; then
      echo "=== $name: UP after $((i * 2)) s"; OK="$OK $name"
      adb shell dumpsys SurfaceFlinger | grep -iE "GLES|vulkan|backend" | head -5
      return 0
    fi
    sleep 2
  done
  echo "=== $name: not up"
  docker exec phone /system/bin/logcat -d -b main,system,crash 2>/dev/null | grep -iE "gralloc|allocator|mapper|minigbm|dma.?buf|dma_heap|memfd|ashmem|composer|hwc|egl|vulkan|gpu|Abort message" | grep -vE "avc:|SELinux|servicemanager: Caller" | cut -c1-220 | awk '!seen[substr($0, 34)]++' | head -40
}
try as-now '' androidboot.use_memfd=true
echo '--- what is in it'
docker exec phone /system/bin/getprop | grep -iE "gralloc|egl|vulkan|hwc|redroid|memfd|render|sf\.|gpu" | head -40
docker exec phone /system/bin/sh -c 'ls /vendor/lib64/hw /vendor/bin/hw /vendor/etc/vintf/manifest 2>/dev/null; ls -la /dev | head -60'
try guest '' androidboot.use_memfd=true androidboot.redroid_gpu_mode=guest
try without-memfd ''
try no-priming 'service.sf.prime_shader_cache=0\ndebug.sf.prime_shader_cache.hole_punch=0\n' androidboot.use_memfd=true
try no-priming-gl 'service.sf.prime_shader_cache=0\ndebug.renderengine.backend=skiaglthreaded\n' androidboot.use_memfd=true androidboot.redroid_gpu_mode=guest
echo "THESE WORKED:${OK:- none}"
[ -n "$OK" ]
