package com.bookden.llm;

import android.os.Build;
import java.io.BufferedReader;
import java.io.FileReader;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * Bookden's small on-phone language model (llama.cpp running a Qwen model the reader downloads), used to
 * work out who is speaking each line of dialogue. Built for 64-bit ARM phones with the dot-product and
 * half-precision instructions (most phones from 2018 on); on others it reports itself unavailable instead
 * of loading code the processor can't run.
 */
public final class LocalLlm {

    private static boolean tried;
    private static String libraryError;

    /** True when this phone can run the model (and its code loaded). */
    public static synchronized boolean available() {
        if (!tried) {
            tried = true;
            if (!cpuSupported()) libraryError = "cpu";
            else {
                try {
                    System.loadLibrary("bookden-llm");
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

    public synchronized void load(String path, int nCtx, int nThreads) {
        if (!available()) throw new IllegalStateException("This phone can't run the model");
        unload();
        handle = nativeLoad(path.getBytes(StandardCharsets.UTF_8), nCtx, nThreads);
    }

    public boolean loaded() {
        return handle != 0;
    }

    /** Continues the prompt; stats gets { prompt tokens, made tokens, prompt ms, making ms }. */
    public synchronized String run(String prompt, String grammar, int maxTokens, long[] stats) {
        if (handle == 0) throw new IllegalStateException("The model isn't loaded");
        byte[] out = nativeRun(handle, prompt.getBytes(StandardCharsets.UTF_8), grammar == null ? null : grammar.getBytes(StandardCharsets.UTF_8), maxTokens, stats);
        return out == null ? "" : new String(out, StandardCharsets.UTF_8);
    }

    /** Stops a run in progress (from any thread). */
    public void cancel() {
        long h = handle;
        if (h != 0) nativeCancel(h);
    }

    public synchronized void unload() {
        long h = handle;
        handle = 0;
        if (h != 0) nativeFree(h);
    }

    private static native long nativeLoad(byte[] path, int nCtx, int nThreads);

    private static native byte[] nativeRun(long handle, byte[] prompt, byte[] grammar, int maxTokens, long[] stats);

    private static native void nativeCancel(long handle);

    private static native void nativeFree(long handle);
}
