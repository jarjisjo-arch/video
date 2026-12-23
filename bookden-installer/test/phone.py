"""Bookden Installer on an emulated phone, used the way a person uses it. PART: fresh, update or reasons."""
import os, re, subprocess, sys, time, xml.etree.ElementTree as ET

ME, BOOKDEN, FILES = 'com.bookden.installer', 'com.bookden.reader', os.environ.get('FILES', 'files')
os.makedirs('shots', exist_ok=True)
shots, bad = 0, 0


def adb(*a, t=180):
    r = subprocess.run(['adb', *a], capture_output=True, text=True, timeout=t, errors='replace')
    return (r.stdout + r.stderr).replace('\r', '').strip()


def sh(c, t=180):
    return adb('shell', c, t=t)


def say(*a):
    print(*a, flush=True)


def check(what, ok, more=''):
    global bad
    bad += not ok
    say(f'   {"ok " if ok else "BAD"} {what}', '' if ok else f'| {more}')
    if not ok:
        shot('BAD')
        for l in adb('logcat', '-d', '-v', 'brief').split('\n'):
            if 'BookdenInstaller' in l or ('Finsky' not in l and re.search(r'PackageInstall|InstallSession|AndroidRuntime', l) and re.search(r'fail|error|exception|fatal|invalid|INSTALL_', l, re.I)):
                say('      log:', l[:400])


def shot(name):
    global shots
    shots += 1
    with open(f'shots/{shots:02d}-{name}.png', 'wb') as f:
        subprocess.run(['adb', 'exec-out', 'screencap', '-p'], stdout=f, timeout=60)


def screen():
    for _ in range(3):
        sh('rm -f /sdcard/w.xml; uiautomator dump /sdcard/w.xml >/dev/null 2>&1', t=60)
        x = sh('cat /sdcard/w.xml')
        try:
            root = ET.fromstring(x[x.index('<?xml'):])
        except Exception:
            time.sleep(1)
            continue
        out = []
        for n in root.iter('node'):
            s, b = (n.get('text') or n.get('content-desc') or '').strip(), re.findall(r'\d+', n.get('bounds') or '')
            if s and len(b) == 4 and n.get('package') != 'com.android.systemui':
                out.append((s, (int(b[0]) + int(b[2])) // 2, (int(b[1]) + int(b[3])) // 2, n.get('package')))
        return out
    return []


def words(items):
    return ' | '.join(dict.fromkeys(i[0] for i in items))


def wait(pattern, seconds=60):
    """The first screen that says it."""
    end = time.time() + seconds
    while True:
        items = screen()
        if re.search(pattern, words(items), re.I):
            return items
        if time.time() > end:
            say('      the screen says:', words(items)[:700])
            return None
        time.sleep(1)


def tap(pattern, items=None):
    for s, x, y, p in items or screen():
        if re.fullmatch(pattern, s, re.I):
            sh(f'input tap {x} {y}')
            return True
    return False


def version(pkg=BOOKDEN):
    d = sh(f'dumpsys package {pkg}')
    m = re.search(r'versionCode=(\d+).*?versionName=(\S+)', d, re.S)
    return m[2] if m else 'none'


def start():
    adb('logcat', '-c')
    sh(f'am force-stop {ME}; am start -W -n {ME}/.MainActivity')


def permit():
    """What the switch in the settings does. Right after an install Android may still drop it again, so it is looked at twice."""
    held = 0
    for _ in range(8):
        held = held + 1 if 'allow' in sh(f'appops get {ME} REQUEST_INSTALL_PACKAGES') else 0
        if held == 2:
            return
        sh(f'appops set {ME} REQUEST_INSTALL_PACKAGES allow')
        time.sleep(2)
    say('      the permission does not hold:', sh(f'appops get {ME} REQUEST_INSTALL_PACKAGES'))


def press(label):
    """The installer's own button, once it is there."""
    items = wait(label, 45)
    check(f'the button "{label}"', bool(items) and tap(label, items))


def answer(label, meanwhile=None):
    """Android's question, answered; Play Protect's too, if it asks."""
    question, may = r'do you want to (install|update) this app|(install|update) this app\?', r'only this time|allow this time|always allow'
    items = wait(f'{question}|{may}', 150)
    if items and re.search(may, words(items), re.I):  # Android 17 asks first whether this app may install apps
        say('      may it install:', words(items)[:400])
        shot('may-it')
        check('"only this time"', tap('only this time|allow this time', items) or tap('always allow', items))
        time.sleep(2)
        items = wait(question, 60)
    check("Android's own question", bool(items))
    if meanwhile:
        sh(meanwhile)
        time.sleep(4)
        items = screen()
    shot('question')
    check(f'"{label}"', tap(label, items))
    for _ in range(3):
        time.sleep(3)
        items = screen()
        if re.search(r'play protect', words(items), re.I) and not any(i[3] == ME for i in items):
            say('      Play Protect:', words(items)[:300])
            shot('play-protect')
            tap('more details', items) or tap("install anyway|install without scanning|don.t send", items)


def opens():
    """Bookden, by the installer's button. A phone that has just started updates its own apps in the background, and an
    update of its web view closes every app that uses it: then a person would tap again, and so does this."""
    for go in (1, 2):
        press('open bookden')
        items = wait('your first pdf|sample guide', 45)
        if items:
            break
        for l in adb('logcat', '-d', '-v', 'time').split('\n'):
            if re.search(r'(Killing|Force stopping|Displayed|START u\d+|am_kill|WIN DEATH|has died).*com\.bookden\.reader|updated.*webview|webview.*updat', l, re.I) and 'Finsky' not in l:
                say('      why:', l[:300])
    shot('bookden')
    check('Bookden opens', bool(items))


def ends(pattern, name, seconds=150):
    items = wait(pattern, seconds)
    shot(name)
    check(f'it says "{pattern}"', bool(items))
    return items


API = int(sh('getprop ro.build.version.sdk') or 0)
say('Android', sh('getprop ro.build.version.release'), 'API', sh('getprop ro.build.version.sdk'), '| newest Bookden', os.environ['NOW'])
NOW, UPDATE = os.environ['NOW'], r'update bookden( to [0-9.]+)?'
INSTALL = r'install bookden( [0-9.]+)?'
sh('svc power stayon true; settings put global stay_on_while_plugged_in 7')
say(adb('install', f'{FILES}/Bookden-Installer.apk'))
part = os.environ['PART']

if part == 'fresh':
    say('== a phone without Bookden, and an installer that isn\'t allowed to install yet')
    start()
    items = wait(INSTALL)
    shot('ready')
    check('ready, no Bookden on the phone', bool(items) and 'none' in words(items), words(items or []))
    press(INSTALL)
    if API < 37:
        items = wait('allow from this source')
        shot('allow')
        check('it says what to allow', bool(items) and tap('open that screen', items))
        time.sleep(4)
        items = screen()
        shot('settings')
        say('      settings:', words(items)[:300])
        check('the switch', tap('allow from this source', items))
        time.sleep(2)
        sh('input keyevent KEYCODE_BACK')
    answer('install')
    ends('is installed', 'done')
    check(f'Bookden {NOW} is on the phone', version() == NOW, version())
    opens()
    start()
    items = wait('this phone has the newest bookden|bookden is installed')
    shot('newest')
    check('next time it says there is nothing to do', bool(items))

if part == 'update':
    say('== over 2.29 that has been used')
    say(adb('install', f'{FILES}/Bookden-2.29.apk'))
    sh(f'monkey -p {BOOKDEN} -c android.intent.category.LAUNCHER 1')
    wait('your first pdf|sample guide', 60)
    before = sh(f'dumpsys package {BOOKDEN} | grep firstInstallTime')
    permit()
    start()
    items = wait(UPDATE)
    shot('ready')
    check('it sees 2.29', bool(items) and '2.29' in words(items), words(items or []))
    press(UPDATE)
    answer('update')
    ends('is installed', 'done')
    check(f'Bookden {NOW} is on the phone', version() == NOW, version())
    check('as an update: its data is kept', sh(f'dumpsys package {BOOKDEN} | grep firstInstallTime') == before)
    opens()

if part == 'reasons':
    permit()
    say('== the question is closed with Cancel')
    start()
    press(INSTALL)
    answer('cancel', meanwhile='cmd uimode night yes')  # Android rebuilds the screen: the question must not come twice
    ends('question was closed', 'cancelled')
    sh('cmd uimode night no')
    say('== a Bookden signed with another key is on the phone')
    say(adb('install', f'{FILES}/Bookden-otherkey.apk'))
    start()
    press('install it again|' + UPDATE)
    answer('update')
    items = ends('signed with a different key', 'other-key')
    say('      it shows:', words(items or [])[:900])
    say('== a newer Bookden is on the phone')
    adb('uninstall', BOOKDEN)
    say(adb('install', f'{FILES}/Bookden-newer.apk'))
    start()
    press('install it again')
    answer('update')
    items = ends('is newer than this one', 'newer')
    say('      it shows:', words(items or [])[:900])
    adb('uninstall', BOOKDEN)
    say('== no internet')
    sh('svc wifi disable; svc data disable')
    time.sleep(3)
    start()
    press(INSTALL)
    ends("download didn't get through|download didn’t get through", 'offline')
    sh('svc wifi enable; svc data enable')
    say('== no room')
    free = int(sh("df -k /data | tail -1").split()[3]) * 1024
    sh(f'fallocate -l {free - 200_000_000} /data/local/tmp/big')
    say('      free:', sh('df -h /data | tail -1'))
    start()
    press(INSTALL)
    ends("isn't enough free space|isn’t enough free space", 'full')
    sh('rm -f /data/local/tmp/big')

say('ALL FINE' if not bad else f'{bad} BAD')
sys.exit(1 if bad else 0)
