#!/usr/bin/env bash
# On an emulated phone: shares a short link to the test site, and checks that the right video was found and downloaded.
set -euo pipefail
cd "$(dirname "$0")"
ADB="$ANDROID_HOME/platform-tools/adb"; P=com.jarjis.reelsaver
ffmpeg -v error -y -f lavfi -i testsrc=s=360x640:d=4 -pix_fmt yuv420p clip.mp4
ffmpeg -v error -y -f lavfi -i testsrc2=s=720x1280:r=30:d=20,noise=alls=30:allf=t -f lavfi -i sine=d=20 -c:v libx264 -preset ultrafast -b:v 6M -maxrate 6M -bufsize 6M -pix_fmt yuv420p -c:a aac -shortest big.mp4
ls -l big.mp4; [ "$(stat -c %s big.mp4)" -gt 11000000 ]
python3 site.py clip.mp4 big.mp4 & SITE=$!; trap 'kill $SITE' EXIT
"$ADB" install -r ../app/build/outputs/apk/debug/app-debug.apk
"$ADB" shell pm grant $P android.permission.POST_NOTIFICATIONS
"$ADB" logcat -c
"$ADB" shell am start -W -n $P/.MainActivity; sleep 8
"$ADB" exec-out screencap -p > 1-open.png
"$ADB" shell am start -a android.intent.action.SEND -t text/plain -n $P/.ShareActivity --es android.intent.extra.TEXT "'Look at this http://10.0.2.2:8000/short/x wow'"
sleep 4; "$ADB" exec-out screencap -p > 3-sheet.png
# the sheet: write an instruction, then tap the project "Hourglass"
tap() { "$ADB" shell uiautomator dump /sdcard/u.xml >/dev/null; "$ADB" shell cat /sdcard/u.xml | python3 -c "
import re,sys
m=re.search(r'<node[^>]*'+sys.argv[1]+r'[^>]*bounds=\"\[(\d+),(\d+)\]\[(\d+),(\d+)\]', sys.stdin.read()); a=list(map(int,m.groups())); print((a[0]+a[2])//2,(a[1]+a[3])//2)" "$1"; }
"$ADB" shell input tap $(tap 'class="android.widget.EditText"'); sleep 1; "$ADB" shell input text 'make%sone%slike%sthis'; sleep 2
"$ADB" exec-out screencap -p > 4-typed.png
"$ADB" shell input tap $(tap 'text="Hourglass"')
for i in $(seq 40); do "$ADB" shell run-as $P ls files/outbox 2>/dev/null | grep -q json && break; sleep 2; done
sleep 4
"$ADB" shell cmd statusbar expand-notifications; sleep 2; "$ADB" exec-out screencap -p > 2-shared.png; "$ADB" shell cmd statusbar collapse
"$ADB" logcat -d -s ReelSaver:* AndroidRuntime:E chromium:E | tail -60
"$ADB" shell run-as $P "sh -c 'cat files/outbox/*.json'" | tee meta.json; echo
"$ADB" exec-out run-as $P sh -c "'cat files/outbox/*.mp4'" > got.mp4
cmp clip.mp4 got.mp4 && echo "the right video arrived whole"
grep -q '@tester Test caption' meta.json
grep -q '"project":"Hourglass"' meta.json; grep -q '"note":"make one like this"' meta.json
# text without a video link becomes an instruction
"$ADB" shell am start -W -a android.intent.action.SEND -t text/plain -n $P/.ShareActivity --es android.intent.extra.TEXT "'Try a calmer intro'"; sleep 3
"$ADB" shell input tap $(tap 'text="Gemfinity"'); sleep 4
"$ADB" shell run-as $P "sh -c 'cat files/outbox/*.json'" | grep -q '"project":"Gemfinity","note":"Try a calmer intro"'
# a video over the limit arrives as a smaller copy, whole and with its sound
"$ADB" shell am start -W -a android.intent.action.SEND -t text/plain -n $P/.ShareActivity --es android.intent.extra.TEXT "'http://10.0.2.2:8000/@tester/video/7300000000000000003'"; sleep 3
"$ADB" shell input tap $(tap 'text="Bookden"')
for i in $(seq 60); do BIG=$("$ADB" shell run-as $P "sh -c 'grep -l Long files/outbox/*.json'" | tr -d '\r'); [ -n "$BIG" ] && break; sleep 3; done
"$ADB" logcat -d -s ReelSaver:* | tail -8
"$ADB" exec-out run-as $P cat "${BIG%.json}.mp4" > small.mp4
ls -l small.mp4; [ "$(stat -c %s small.mp4)" -le 9500000 ]
ffprobe -v error -show_entries stream=codec_name,width,height:format=duration -of compact small.mp4 | tee small.txt
grep -q h264 small.txt; grep -q aac small.txt; grep -qE 'duration=(19\.[5-9]|20\.)' small.txt
! "$ADB" logcat -d -s AndroidRuntime:E | grep -q "Process: $P"
