#!/usr/bin/env bash
# Copies the Folio web app into www/ for Capacitor to bundle into the Android app.
# The service worker, web manifest and build tools stay out: the app has its files already.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf www && mkdir -p www
cp -r ../folio/index.html ../folio/css ../folio/js ../folio/vendor ../folio/icons ../folio/samples www/
