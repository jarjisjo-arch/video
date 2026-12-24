package com.bookden.who;

import android.os.Build;
import java.io.BufferedReader;
import java.io.FileReader;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * The AI that works out who says each line of a story, on the phone: ModernBookNLP's model, which the reader downloads,
 * run by llama.cpp (native/who/who-core.cpp). Built for 64-bit ARM phones with the dot-product and half-precision
 * instructions (most phones from 2018 on); on others it reports itself unavailable instead of loading code the
 * processor can't run.
 */
public final class WhoSpeaks {

    private static boolean tried;
    private static String libraryError;

    /** True when this phone can run it (and its code loaded). */
    public static synchronized boolean available() {
        if (!tried) {
            tried = true;
            if (!cpuSupported()) libraryError = "cpu";
            else {
                try {
                    System.loadLibrary("bookden-who");
                } catch (Throwable e) {
                    libraryError = String.valueOf(e);
                }
            }
        }
        return libraryError == null;
    }

    public static synchronized String error() {
        available();
        return libraryError;
    }

    static boolean cpuSupported() {
        if (Build.SUPPORTED_ABIS.length > 0 && "x86_64".equals(Build.SUPPORTED_ABIS[0])) return true; // an emulator, in tests
        if (!Arrays.asList(Build.SUPPORTED_ABIS).contains("arm64-v8a")) return false;
        boolean dot = false;
        boolean half = false;
        try (BufferedReader r = new BufferedReader(new FileReader("/proc/cpuinfo"))) {
            for (String line; (line = r.readLine()) != null; ) {
                if (!line.startsWith("Features")) continue;
                String f = " " + line.substring(line.indexOf(':') + 1).trim() + " ";
                dot = f.contains(" asimddp ");
                half = f.contains(" asimdhp ") && f.contains(" fphp ");
                if (!dot || !half) return false; // every core must have them
            }
        } catch (Exception e) {
            return false;
        }
        return dot && half;
    }

    private volatile long handle;

    public synchronized void load(String path, int nThreads) {
        if (!available()) throw new IllegalStateException("This phone can't run the model");
        unload();
        handle = nativeLoad(path.getBytes(StandardCharsets.UTF_8), nThreads);
    }

    public boolean loaded() {
        return handle != 0;
    }

    /** Reads one passage (see bookden_who_read in who-core.h). stats gets { tokens, ms }. */
    public synchronized String read(String request, long[] stats) {
        if (handle == 0) throw new IllegalStateException("The model isn't loaded");
        byte[] out = nativeRead(handle, request.getBytes(StandardCharsets.UTF_8), stats);
        return out == null ? "" : new String(out, StandardCharsets.UTF_8);
    }

    /** Who says each piece of speech, from the answers for a chapter's passages (bookden_who_decide). Needs no model. */
    public static String decide(String request) {
        if (!available()) throw new IllegalStateException("This phone can't run the model");
        byte[] out = nativeDecide(request.getBytes(StandardCharsets.UTF_8));
        return out == null ? "" : new String(out, StandardCharsets.UTF_8);
    }

    // freeing waits for these: they may come from another thread
    private final Object use = new Object();

    /** Stops a reading in progress (from any thread). */
    public void cancel() {
        synchronized (use) {
            if (handle != 0) nativeCancel(handle);
        }
    }

    /** Forgets an earlier cancel(); one that comes after this stops the next reading, even before it has begun. */
    public void arm() {
        synchronized (use) {
            if (handle != 0) nativeArm(handle);
        }
    }

    /** How many of the phone's cores the next reading uses. */
    public synchronized void threads(int n) {
        if (handle != 0) nativeThreads(handle, n);
    }

    public synchronized void unload() {
        synchronized (use) {
            long h = handle;
            handle = 0;
            if (h != 0) nativeFree(h);
        }
    }

    private static native long nativeLoad(byte[] path, int nThreads);

    private static native byte[] nativeRead(long handle, byte[] request, long[] stats);

    private static native byte[] nativeDecide(byte[] request);

    private static native void nativeCancel(long handle);

    private static native void nativeArm(long handle);

    private static native void nativeThreads(long handle, int n);

    private static native void nativeFree(long handle);
}
