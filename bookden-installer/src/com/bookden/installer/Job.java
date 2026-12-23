package com.bookden.installer;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Locale;

/** The work behind the one button: download, check, hand it to Android, and say how it ended. */
final class Job {

    enum Step { LOOKING, READY, DOWNLOADING, CHECKING, INSTALLING, ASKING, DONE, STOPPED }

    interface Listener { void changed(); }

    private static final String TAG = "BookdenInstaller";
    private static final long ROOM = 300_000_000; // the download, the phone's copy of it, and the app unpacked
    private static Job job;

    static synchronized Job get(Context c) {
        if (job == null) job = new Job(c.getApplicationContext());
        return job;
    }

    private final Context app;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final StringBuilder notes = new StringBuilder();
    private Listener listener;
    private long shown, since; // when the progress was last told, when the step began
    private volatile int session; // Android's number for the install that is running; 0: not known (Android had closed this app), -1: answered

    volatile Step step = Step.LOOKING;
    volatile Newest newest = Newest.unknown();
    volatile Phone.Copy old;
    volatile Phone.Copy file;
    volatile long done, of;
    volatile Intent question;       // Android's "Do you want to update this app?", until it is answered
    volatile boolean asked;         // it has been shown (kept here, because Android may rebuild the screen in the meantime)
    volatile Reasons reason;        // after STOPPED

    private Job(Context app) {
        this.app = app;
        look();
    }

    void listen(Listener l) {
        listener = l;
    }

    /** What is on the phone, and what is the newest. */
    void look() {
        if (busy()) return;
        to(Step.LOOKING);
        new Thread(() -> {
            old = Phone.installed(app);
            readPage();
            if (step == Step.LOOKING) to(Step.READY);
        }, "look").start();
    }

    private void readPage() {
        try {
            newest = Newest.look(Newest.PAGE, Newest.WEB_PAGE);
        } catch (IOException | RuntimeException e) {
            newest = Newest.unknown();
            Log.i(TAG, "no page: " + e);
        }
    }

    /** Time to look again: something may have changed since. A result stays on the screen for a while. */
    boolean stale() {
        return step == Step.READY || step == Step.DONE && System.currentTimeMillis() - since > 120_000;
    }

    boolean busy() {
        return step == Step.DOWNLOADING || step == Step.CHECKING || step == Step.INSTALLING;
    }

    /** The Bookden on this phone is the newest, or newer still. */
    boolean upToDate() {
        return old != null && !old.hidden && !newest.version.isEmpty() && Newest.compare(old.version, newest.version) >= 0;
    }

    void start() {
        if (busy()) return;
        reason = null;
        question = null;
        file = null;
        done = 0;
        of = newest.bytes;
        synchronized (notes) {
            notes.setLength(0);
        }
        to(Step.DOWNLOADING);
        new Thread(this::work, "work").start();
    }

    private void work() {
        File apk = new File(app.getCacheDir(), "Bookden.apk");
        try {
            old = Phone.installed(app);
            if (app.getCacheDir().getUsableSpace() < ROOM) {
                stop(Reasons.of(Reasons.STORAGE, null, old));
                return;
            }
            String sum = "";
            boolean whole = false;
            for (int go = 1; go <= 2 && !whole; go++) {
                if (go == 2) to(Step.DOWNLOADING);
                if (go == 2 || newest.sha256.isEmpty()) readPage(); // it may have been offline, or a new version may just have come out
                Fetch.file(Newest.FILE, apk, newest.bytes, this::progress);
                to(Step.CHECKING);
                sum = Fetch.sha256(apk);
                file = Phone.in(app, apk);
                // With the page's checksum the file is known to the last bit; without it, by its signature.
                whole = newest.sha256.isEmpty() ? file != null && file.key.equals(Phone.KEY) : sum.equals(newest.sha256);
                note("File: " + (file == null ? "unreadable" : file) + ", " + apk.length() + " bytes, " + (whole ? "whole" : "DAMAGED") + ", " + sum.substring(0, 12));
            }
            if (!whole) {
                stop("The file arrived damaged, twice.", "Try again on another connection (Wi-Fi instead of mobile data, or without a VPN). If it happens again, send a picture of this screen.");
                return;
            }
            if (file == null || !file.key.equals(Phone.KEY)) {
                // the right bytes, and yet: this phone reads them differently
                note("This phone reads the right file as: " + (file == null ? "no app" : file));
            }
            to(Step.INSTALLING);
            install(apk);
        } catch (Throwable e) {
            Log.w(TAG, "stopped", e);
            note(e.toString());
            if (String.valueOf(e.getMessage()).contains("ENOSPC")) stop(Reasons.of(Reasons.STORAGE, null, old));
            else if (step == Step.DOWNLOADING) stop("The download didn't get through.", "Check the internet connection, then try again.");
            else stop("Something went wrong before the phone was asked.", "Try again. If it happens again, send a picture of this screen.");
        }
    }

    private void install(File apk) throws IOException {
        PackageInstaller all = app.getPackageManager().getPackageInstaller();
        for (PackageInstaller.SessionInfo s : all.getMySessions()) {
            try {
                all.abandonSession(s.getSessionId()); // an earlier try that was left open
            } catch (RuntimeException gone) {
                Log.i(TAG, "session " + s.getSessionId() + ": " + gone);
            }
        }
        PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        p.setAppPackageName(Phone.BOOKDEN);
        p.setSize(apk.length());
        if (Build.VERSION.SDK_INT >= 26) p.setInstallReason(PackageManager.INSTALL_REASON_USER);
        int id = all.createSession(p);
        try (PackageInstaller.Session s = all.openSession(id)) {
            try (InputStream in = new FileInputStream(apk); OutputStream out = s.openWrite("Bookden.apk", 0, apk.length())) {
                byte[] buf = new byte[1 << 16];
                for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
                s.fsync(out);
            }
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            session = id;
            s.commit(PendingIntent.getBroadcast(app, id, new Intent(app, Answer.class), flags).getIntentSender());
        }
    }

    // ---- Android's answers (Answer.java), on the main thread

    /** Not an earlier try's answer, nor the same answer again. In doubt it counts: without an answer this would wait forever. */
    private boolean mine(int id) {
        return session == 0 || id == 0 || session == id;
    }

    void ask(int id, Intent q) {
        if (!mine(id)) return;
        question = q;
        asked = false;
        to(Step.ASKING);
    }

    void answered(int id, int status, int legacy, String message, String more) {
        if (!mine(id)) return;
        session = -1;
        question = null;
        Phone.Copy before = old;
        old = Phone.installed(app);
        if (status == PackageInstaller.STATUS_SUCCESS) {
            note("Installed: " + old);
            new File(app.getCacheDir(), "Bookden.apk").delete();
            to(Step.DONE);
            return;
        }
        note("Answer: " + status + "/" + legacy + " " + message + more);
        stop(Reasons.of(status, message, before));
    }

    /** For the reader's picture of the screen: the phone, both versions, and Android's own words. */
    String details() {
        Phone.Copy o = old;
        String told;
        synchronized (notes) {
            told = notes.toString().trim();
        }
        return Phone.describe()
                + "\nOn the phone: " + (o == null ? "no Bookden" : o + ", from " + Phone.installedBy(app))
                + "\nNewest: " + (newest.version.isEmpty() ? "page not read" : newest.version)
                + "\nFree: " + app.getFilesDir().getUsableSpace() / 1_000_000 + " MB"
                + (told.isEmpty() ? "" : "\n" + told);
    }

    // ----

    private void stop(String what, String todo) {
        stop(Reasons.said(what, todo));
    }

    private void stop(Reasons why) {
        reason = why;
        to(Step.STOPPED);
        Log.i(TAG, "details: " + details().replace('\n', '|'));
    }

    private void note(String s) {
        synchronized (notes) {
            notes.append(s).append('\n');
        }
        Log.i(TAG, s.replace('\n', '|'));
    }

    private void progress(long at, long whole) {
        done = at;
        of = whole;
        long now = System.currentTimeMillis();
        if (now - shown < 150 && at != whole) return;
        shown = now;
        tell();
    }

    private void to(Step s) {
        step = s;
        since = System.currentTimeMillis();
        Log.i(TAG, "step " + s.name().toLowerCase(Locale.ROOT));
        tell();
    }

    private void tell() {
        main.post(() -> {
            if (listener != null) listener.changed();
        });
    }
}
