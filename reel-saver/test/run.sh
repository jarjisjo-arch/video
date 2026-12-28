#!/usr/bin/env bash
# On an emulated phone: shares a short link to the test site, and checks that the right video was found and downloaded.
set -euo pipefail
cd "$(dirname "$0")"
ADB="$ANDROID_HOME/platform-tools/adb"; P=com.jarjis.reelsaver
ffmpeg -v error -y -f lavfi -i testsrc=s=360x640:d=4 -pix_fmt yuv420p clip.mp4
python3 site.py clip.mp4 & SITE=$!; trap 'kill $SITE' EXIT
"$ADB" install -r ../app/build/outputs/apk/debug/app-debug.apk
"$ADB" shell pm grant $P android.permission.POST_NOTIFICATIONS
"$ADB" logcat -c
"$ADB" shell am start -W -n $P/.MainActivity; sleep 8
"$ADB" exec-out screencap -p > 1-open.png
"$ADB" shell am start -a android.intent.action.SEND -t text/plain -n $P/.ShareActivity --es android.intent.extra.TEXT "'Look at this http://10.0.2.2:8000/short/x wow'"
for i in $(seq 40); do "$ADB" shell run-as $P ls files/outbox 2>/dev/null | grep -q json && break; sleep 2; done
sleep 4
"$ADB" shell cmd statusbar expand-notifications; sleep 2; "$ADB" exec-out screencap -p > 2-shared.png; "$ADB" shell cmd statusbar collapse
"$ADB" logcat -d -s ReelSaver:* AndroidRuntime:E chromium:E | tail -60
"$ADB" shell run-as $P "sh -c 'cat files/outbox/*.json'" | tee meta.json; echo
"$ADB" exec-out run-as $P sh -c "'cat files/outbox/*.mp4'" > got.mp4
cmp clip.mp4 got.mp4 && echo "the right video arrived whole"
grep -q '@tester Test caption' meta.json
# something that isn't a video link is turned away without a crash
"$ADB" shell am start -a android.intent.action.SEND -t text/plain -n $P/.ShareActivity --es android.intent.extra.TEXT "'https://example.com/x'"; sleep 3
! "$ADB" logcat -d -s AndroidRuntime:E | grep -q "Process: $P"
