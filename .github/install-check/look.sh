#!/usr/bin/env bash
# Fetches the versions that were built, and the published one the way a phone gets it, and says what each is
set -euo pipefail
mkdir -p apks all; BT="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)"; echo "build tools: $BT"
while read -r n run name file; do (gh run download "$run" -n "$name" -D "all/$n" && mv "$(find "all/$n" -name "$file" | head -1)" "apks/$n.apk" && rm -rf "all/$n") & done <<'LIST'
folio-1 46667519919 Folio-apk Folio.apk
folio-2 46717638431 Folio-apk Folio.apk
folio-3 47083655450 Folio-apk Folio.apk
folio-4 47096985931 Folio-apk Folio.apk
folio-5 47348578822 Folio-apk Folio.apk
folio-6 47570441748 Folio-apk Folio.apk
folio-7 47571003027 Folio-apk Folio.apk
folio-8 47708483604 Folio-apk Folio.apk
folio-9 47709002314 Folio-apk Folio.apk
folio-10 48066086600 Folio-apk Folio.apk
folio-11 48081328823 Folio-apk Folio.apk
folio-12 48109993240 Folio-apk Folio.apk
folio-13 48384204363 Folio-apk Folio.apk
folio-14 48384813403 Folio-apk Folio.apk
folio-15 48531311038 Folio-apk Folio.apk
bookden-21 49334050241 Bookden-apk Bookden.apk
bookden-22 49336740293 Bookden-apk Bookden.apk
bookden-25 50491969854 Bookden-apk Bookden.apk
bookden-26 50512191583 Bookden-apk Bookden.apk
bookden-29 50517976235 Bookden-apk Bookden.apk
bookden-37 51380441592 Bookden-apk Bookden.apk
LIST
wait
curl -fsSL -A "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/142.0 Mobile Safari/537.36" -D headers.txt -o "apks/Bookden-$NOW.apk" "$LINK"; grep -iE "^(HTTP|content-type|content-length|content-disposition|etag|accept-ranges|cache-control)" headers.txt
for f in $(ls apks/*.apk | sort -V); do
  echo "== $(basename "$f") $(stat -c %s "$f") bytes"; "$BT/aapt" dump badging "$f" 2>/dev/null | grep -E "^package|^sdkVersion|^targetSdk|^native-code|testOnly|debuggable" | cut -c1-170
  "$BT/apksigner" verify --verbose --print-certs "$f" 2>&1 | grep -E "Verified using v[123]|DOES NOT|ERROR|certificate SHA-256|key (algorithm|size)|certificate DN" | sed 's/^/   /'
  "$BT/apksigner" verify --verbose --min-sdk-version 21 --max-sdk-version 23 "$f" 2>&1 | grep -E "Verified using v1|DOES NOT|ERROR" | sed 's/^/   (older check) /'
done
mv apks/bookden-29.apk apks/Bookden.apk
python3 - "apks/Bookden-$NOW.apk" <<'PY'
import sys, zipfile, struct
p = sys.argv[1]; b = bytearray(open(p, 'rb').read()); z = zipfile.ZipFile(p); i = max(z.infolist(), key=lambda i: i.compress_size if i.filename.startswith('assets/') else 0)
at = i.header_offset + 200000; b[at:at + 64] = bytes(64); open('apks/Bookden-damaged.apk', 'wb').write(b); print('damaged in', i.filename)
open('apks/Bookden-half.apk', 'wb').write(open(p, 'rb').read()[:20000000])
PY
keytool -genkeypair -keystore other.p12 -storetype PKCS12 -storepass throwaway -keypass throwaway -alias other -keyalg RSA -keysize 3072 -validity 30 -dname "CN=Other" 2>/dev/null
"$BT/apksigner" sign --ks other.p12 --ks-pass pass:throwaway --out apks/Bookden-otherkey.apk "apks/Bookden-$NOW.apk"; rm -f apks/*.idsig apks/bookden-2[2-8].apk apks/bookden-37.apk apks/folio-15.apk; ls -l apks | awk '{print $5, $9}'
