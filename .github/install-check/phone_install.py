# Installs the real, published files the way a person does: through Android's own screens. Prints what the phone says.
import subprocess, sys, re, time, xml.etree.ElementTree as ET, os
OUT = 'shots'; os.makedirs(OUT, exist_ok=True); shots = 0; bad = []
def adb(*a, t=180):
    r = subprocess.run(['adb', *a], capture_output=True, text=True, timeout=t, errors='replace'); return (r.stdout + r.stderr).replace('\r', '').strip()
def sh(c, t=180): return adb('shell', c, t=t)
def say(*a): print(*a, flush=True)
def shot(n):
    global shots; shots += 1
    with open(f'{OUT}/{shots:02d}-{n}.png', 'wb') as f: subprocess.run(['adb', 'exec-out', 'screencap', '-p'], stdout=f, timeout=60)
def screen():
    for _ in range(3):
        sh('rm -f /sdcard/w.xml; uiautomator dump /sdcard/w.xml >/dev/null 2>&1', t=60); x = sh('cat /sdcard/w.xml')
        try: root = ET.fromstring(x[x.index('<?xml'):] if '<?xml' in x else x)
        except Exception: time.sleep(1); continue
        out = []
        for n in root.iter('node'):
            s = (n.get('text') or n.get('content-desc') or '').strip(); b = re.findall(r'\d+', n.get('bounds') or '')
            if s and len(b) == 4: out.append((s, (int(b[0]) + int(b[2])) // 2, (int(b[1]) + int(b[3])) // 2, n.get('package')))
        return out
    return []
def tap(items, pattern):
    for s, x, y, p in items:
        if re.fullmatch(pattern, s, re.I): sh(f'input tap {x} {y}'); return s
    return None
def version(pkg):
    d = sh(f'dumpsys package {pkg}'); m = re.search(r'versionCode=(\d+).*?versionName=(\S+)', d, re.S); return f'{m[2]} (code {m[1]})' if m else 'not installed'
BUTTONS = r'install|update|install anyway|update anyway|install without scanning|don.t send|scan app|more details|open anyway|continue|allow|download anyway|download|open|package installer|just once|got it|done'
def follow(what, pkg, want, minutes=2):
    """Goes through the installer's screens until it says how it ended."""
    seen = None; end = time.time() + minutes * 60; last = 0
    while time.time() < end:
        items = [i for i in screen() if i[3] != 'com.android.systemui']; words = ' | '.join(dict.fromkeys(i[0] for i in items))[:600]
        if words != seen: say('      screen:', words); shot(re.sub(r'\W+', '-', what)[:40]); seen = words
        if re.search(r'app not installed|problem parsing|blocked|isn.t compatible|appears to be invalid|conflicts with', words, re.I) and not re.search('more details', words, re.I): break
        if re.search(r'app installed', words, re.I): tap(items, 'done'); break
        if want in version(pkg) and time.time() - last > 6: say('      (it is there)'); tap(items, 'done'); break
        for b in ('update', 'install', 'update anyway', 'install anyway', 'install without scanning', "don't send", 'more details', 'scan app', 'download anyway', 'open'):
            if tap(items, re.escape(b)): last = time.time(); time.sleep(3); break
        else: time.sleep(2)
    v = version(pkg); ok = want in v; say(f'   {"ok " if ok else "NOT"} {what}: now {v}')
    if not ok: bad.append(what); logs()
    return ok
def logs():
    for l in adb('logcat', '-d', '-v', 'brief').split('\n'):
        if 'Finsky' not in l and re.search(r'PackageInstall|PackageManager|InstallFail|InstallSession|ApkSignature|installd|ApkVerifier', l) and re.search(r'fail|error|invalid|reject|INSTALL_|downgrade|signature|verif|digest', l, re.I): say('      log:', l[:330])
def checked(pkg):
    for l in [l for l in adb('logcat', '-d', '-v', 'time').split('\n') if re.search(r'VerifyApps|verification|PackageInstallerSession|PlayProtect|PLAY_PROTECT', l, re.I) and not re.search('Cannot suspend', l)][-45:]: say('      time:', l[:260])
def fresh(): adb('logcat', '-c')
def plain(what, apk, pkg, want, *flags):
    fresh(); r = adb('install', *flags, apk, t=400); v = version(pkg); ok = want in v
    say(f'   {"ok " if ok else "NOT"} {what}: {r.splitlines()[-1][:200] if r else ""} | now {v}')
    if not ok: bad.append(what); logs()
def by_files(what, apk, pkg, want):
    """From the Files app: Downloads, a tap on the file."""
    fresh(); name = os.path.basename(apk); adb('push', apk, f'/sdcard/Download/{name}', t=400); sh(f'content call --uri content://media/ --method scan_file --arg /sdcard/Download/{name}'); time.sleep(3)
    files = 'com.google.android.documentsui' if 'com.google.android.documentsui' in sh('pm list packages documentsui') else 'com.android.documentsui'
    for a in (files, 'com.android.providers.downloads', 'com.android.providers.downloads.ui', 'com.android.mtp', 'com.android.providers.media.module', 'com.google.android.providers.media.module', 'com.android.soundpicker'): sh(f'appops set {a} REQUEST_INSTALL_PACKAGES allow')  # on some the question comes from "Download Manager", "MTP Host" or "Sounds"
    sh(f'am force-stop {files}'); sh('input keyevent KEYCODE_HOME'); time.sleep(1)
    say('     ', sh('am start -a android.intent.action.VIEW_DOWNLOADS').split('\n')[-1][:160]); time.sleep(5)
    for _ in range(5):
        items = screen()
        if tap(items, re.escape(name)): break
        time.sleep(3)
    else: say('      the file is not on the screen:', ' | '.join(i[0] for i in items)[:400]); shot('files'); bad.append(what); return
    for _ in range(3):
        time.sleep(5); items = screen(); hit = next((i for i in items if i[0] == name), None)
        if any('packageinstaller' in (i[3] or '') for i in items) or not hit: break
        sh(f'input tap {hit[1]} {hit[2] - 150}')  # nothing happened: once more, on the picture above the name
    follow(what, pkg, want)
def by_chrome(what, url, pkg, want):
    """The link opened in Chrome, downloaded, and opened from there."""
    if 'com.android.chrome' not in sh('pm list packages com.android.chrome'): say('   --', what, ': no Chrome on this phone'); return
    fresh(); sh('appops set com.android.chrome REQUEST_INSTALL_PACKAGES allow; pm grant com.android.chrome android.permission.POST_NOTIFICATIONS'); sh('am force-stop com.android.chrome')
    sh(f"am start -a android.intent.action.VIEW -d '{url}' com.android.chrome"); end = time.time() + 240; seen = None; done = 0
    while time.time() < end:
        items = [i for i in screen() if i[3] != 'com.android.systemui']; words = ' | '.join(dict.fromkeys(i[0] for i in items))[:500]
        if words != seen: say('      Chrome:', words); shot('chrome'); seen = words
        if any(i[3] and 'packageinstaller' in i[3] for i in items): break
        if tap(items, r'use without an account|no thanks|not now|got it|skip|accept & continue|more|stay signed out|continue without an account|download anyway|download|open|keep|ok|continue|allow'): time.sleep(3)
        else: time.sleep(2)
    say('      in Downloads:', sh('ls -l /sdcard/Download').replace('\n', ' ; ')[:400]); began = time.time(); follow(what, pkg, want, 6); say(f'      after {time.time() - began:.0f} s; what checked it:'); checked(pkg)
if __name__ == '__main__':
    A = os.environ.get('APKS', 'apks'); B = 'com.bookden.reader'; F = 'com.folioreader.app'; now = os.environ['NOW']
    say('Android', sh('getprop ro.build.version.release'), 'API', sh('getprop ro.build.version.sdk'), sh('getprop ro.build.fingerprint'), '| processors:', sh('getprop ro.product.cpu.abilist'), '| page size', sh('getconf PAGE_SIZE'))
    for p in ('com.google.android.packageinstaller', 'com.android.packageinstaller', 'com.google.android.gms', 'com.android.vending', 'com.android.chrome', 'com.google.android.verifier'): say('  ', p, version(p))
    sh('settings put global package_verifier_user_consent 1; settings put global stay_on_while_plugged_in 7; svc power stayon true')
    part = os.environ['PART']; new = f'{A}/Bookden-{now}.apk'; old = f'{A}/Bookden.apk'  # Bookden.apk: 2.29, as in the phone's Downloads
    def refused(what, apk):
        by_files(what, apk, B, 'never'); bad[:] = [b for b in bad if b != what]
    if part == 'history':
        say('== the old app, every version over the one before')
        for c in range(1, 15):
            if os.path.exists(f'{A}/folio-{c}.apk'): plain(f'Folio build {c}', f'{A}/folio-{c}.apk', F, f'(code {c})', '-r')
        say('== straight from 1.9 to each that was refused')
        for c in (10, 11, 14): adb('uninstall', F); plain('Folio build 9', f'{A}/folio-9.apk', F, '(code 9)'); plain(f'Folio build {c} over it', f'{A}/folio-{c}.apk', F, f'(code {c})', '-r')
        say('== Bookden 2.21, the first, on a phone without it'); plain('Bookden 2.21', f'{A}/bookden-21.apk', B, '(code 21)'); adb('uninstall', B)
        say('== Bookden 2.29, and the published version over it'); plain('Bookden 2.29', old, B, '(code 29)'); plain(f'Bookden {now} over it', new, B, f'{now} ', '-r')
    if part == 'files':
        say('== from the Files app, over 2.29 that has been used'); plain('Bookden 2.29', old, B, '(code 29)'); sh(f'monkey -p {B} -c android.intent.category.LAUNCHER 1'); time.sleep(15); shot('bookden-29'); by_files(f'Bookden {now} from the Files app over 2.29', new, B, f'{now} ')
        say('== from the Files app, on a phone without Bookden'); adb('uninstall', B); by_files(f'Bookden {now} from the Files app', new, B, f'{now} ')
    if part == 'messages':
        say('== what the phone says when it refuses a file'); plain(f'Bookden {now}', new, B, f'{now} ')
        refused('an older file (2.29) over the newer', old)
        refused('a damaged file', f'{A}/Bookden-damaged.apk'); refused('half a download', f'{A}/Bookden-half.apk'); refused('the same app signed with another key', f'{A}/Bookden-otherkey.apk')
    if part == 'chrome':
        say('== the link opened in Chrome, over 2.29'); plain('Bookden 2.29', old, B, '(code 29)'); by_chrome(f'Bookden {now} by its link in Chrome over 2.29', os.environ['LINK'], B, f'{now} ')
    if part == 'helper':
        H = 'com.bookden.installer'; arm = 'arm64' in sh('getprop ro.product.cpu.abilist'); say('== the installer by its link in Chrome, and Bookden through it, over 2.29')
        if arm: plain('Bookden 2.29', old, B, '(code 29)')
        before = sh(f'dumpsys package {B} | grep firstInstallTime')
        by_chrome('Bookden Installer by its link in Chrome', os.environ['HELPER'], H, '(code '); 
        if version(H) == 'not installed': subprocess.run(['curl', '-fsSL', '-o', 'installer.apk', os.environ['HELPER']]); say('      without Chrome:', adb('install', 'installer.apk'))
        sh(f'am start -W -n {H}/.MainActivity'); end = time.time() + 240; seen = None
        while time.time() < end and f'{now} ' not in version(B):
            items = [i for i in screen() if i[3] != 'com.android.systemui']; words = ' | '.join(dict.fromkeys(i[0] for i in items))[:500]
            if words != seen: say('      screen:', words); shot('helper'); seen = words
            if re.search("can.t run this version", words): break
            if tap(items, r'(update|install|get the newest) bookden.*|open that screen|only this time|allow this time|update|install|more details|install anyway|install without scanning|don.t send'): time.sleep(3)
            elif tap(items, 'allow from this source'): time.sleep(2); sh('input keyevent KEYCODE_BACK'); time.sleep(2)
            else: time.sleep(1)
        time.sleep(3); shot('helper-done'); say('      screen:', ' | '.join(dict.fromkeys(i[0] for i in screen()))[:400]); v = version(B); ok = f'{now} ' in v and sh(f'dumpsys package {B} | grep firstInstallTime') == before
        if not arm: ok = bool(re.search("can.t run this version", seen or '')); say('      (this phone runs no ARM code: it has to say that it can\'t run Bookden)')
        say(f'   {"ok " if ok else "NOT"} Bookden through it, as an update with its data kept: now {v}'); bad += [] if ok else ['Bookden through the installer']
    say('ALL INSTALLED' if not bad else 'PROBLEMS: ' + '; '.join(bad)); sys.exit(1 if bad else 0)
