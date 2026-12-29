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
NAME=$("$ADB" shell run-as $P ls files/outbox | tr -d '\r' | grep mp4)
"$ADB" exec-out run-as $P cat "files/outbox/$NAME" > got.mp4
cmp clip.mp4 got.mp4; echo "the right video arrived whole"
grep -q '@tester Test caption' meta.json
grep -q '"project":"Hourglass"' meta.json; grep -q '"note":"make one like this"' meta.json
# text without a video link becomes an instruction
"$ADB" shell am start -W -a android.intent.action.SEND -t text/plain -n $P/.ShareActivity --es android.intent.extra.TEXT "'Try a calmer intro'"; sleep 3
"$ADB" shell input tap $(tap 'text="Gemfinity"'); sleep 4
"$ADB" shell run-as $P "sh -c 'cat files/outbox/*.json'" | grep -q '"project":"Gemfinity","note":"Try a calmer intro"'
# a big video arrives whole (its pieces are cut while it is sent to Drive)
"$ADB" shell am start -W -a android.intent.action.SEND -t text/plain -n $P/.ShareActivity --es android.intent.extra.TEXT "'http://10.0.2.2:8000/@tester/video/7300000000000000003'"; sleep 3
"$ADB" shell input tap $(tap 'text="Bookden"')
for i in $(seq 20); do BIG=$("$ADB" shell run-as $P "sh -c 'grep -l Long files/outbox/*.json'" | tr -d '\r' || true); [ -n "$BIG" ] && break; sleep 3; done
"$ADB" exec-out run-as $P cat "${BIG%.json}.mp4" > bigback.mp4; cmp big.mp4 bigback.mp4; echo "the big video arrived whole"
# everything waiting goes to a stand-in Drive, whose connection fails once in the middle; the next try goes on from there
rm -rf drive; mkdir drive
"$ADB" shell run-as $P touch files/stand-in-drive
for n in 1 2; do
  "$ADB" shell am start -W -a android.intent.action.SEND -t text/plain -n $P/.ShareActivity --es android.intent.extra.TEXT "'Try number $n'"; sleep 3
  "$ADB" shell input tap $(tap 'text="Bookden"'); sleep 15
done
"$ADB" logcat -d -s ReelSaver:* | tail -5
(cd drive && find . -type f | sort)
R="drive/Video references"
cmp big.mp4 "$R/Bookden/"*"Long one.mp4"
cat "$R/Bookden/Parts for Claude/"*.part* | cmp big.mp4 -
[ "$(find "$R" -name '*.part*' -size +9000000c | wc -l)" = 0 ]
grep -q 'pieces' "$R/Bookden/"*"Long one.txt"
cmp clip.mp4 "$R/Hourglass/"*.mp4; grep -q 'Instruction: make one like this' "$R/Hourglass/"*.txt
grep -q 'Instruction: Try a calmer intro' "$R/Gemfinity/"*instruction.txt
[ -z "$("$ADB" shell run-as $P ls files/outbox)" ]
! "$ADB" logcat -d -s AndroidRuntime:E | grep -q "Process: $P"
