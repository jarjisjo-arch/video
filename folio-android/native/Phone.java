package com.bookden.reader;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.os.BatteryManager;
import android.os.Build;
import android.os.PowerManager;
import java.io.BufferedReader;
import java.io.FileReader;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/** What this phone is like: its fast cores, how quickly it makes speech, its battery and its temperature. */
final class Phone {

    private Phone() {}

    // ---- cores -----------------------------------------------------------------------------------

    // ARM's small, slow cores, by part number: Cortex-A53, A55, A510, A520 (and A35, A7)
    private static final Set<String> SMALL = new HashSet<>(Arrays.asList("0xd03", "0xd05", "0xd46", "0xd80", "0xd04", "0xc07"));
    private static int threads;

    /** Threads for heavy work: the phone's fast cores, two to four of them. A slow core would hold the others up. */
    static synchronized int workThreads() {
        if (threads == 0) {
            int cores = Runtime.getRuntime().availableProcessors();
            int fast = 0;
            int all = 0;
            try (BufferedReader r = new BufferedReader(new FileReader("/proc/cpuinfo"))) {
                for (String line; (line = r.readLine()) != null; ) {
                    if (!line.startsWith("CPU part")) continue;
                    all++;
                    if (!SMALL.contains(line.substring(line.indexOf(':') + 1).trim().toLowerCase(Locale.ROOT))) fast++;
                }
            } catch (Exception ignored) {}
            int want = all >= cores && fast > 0 ? fast : cores <= 4 ? cores - 1 : cores / 2;
            threads = Math.max(cores > 1 ? 2 : 1, Math.min(4, want));
        }
        return threads;
    }

    // ---- speed, measured as the phone works -------------------------------------------------------

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("bookden-speed", Context.MODE_PRIVATE);
    }

    private static synchronized void blend(Context c, String key, float now, float weight) {
        SharedPreferences p = prefs(c);
        float was = p.getFloat(key, 0);
        p.edit().putFloat(key, was <= 0 ? now : was + (now - was) * weight).apply();
    }

    /** A line was made: seconds of work for a second of speech, averaged over the last few dozen lines. */
    static void noteVoice(Context c, long makeMs, long audioMs) {
        if (audioMs < 700 || makeMs <= 0) return;
        blend(c, "voice", makeMs / (float) audioMs, 0.06f);
    }

    /** The AI that works out who speaks has read a passage: ms for a token, averaged over the last few. */
    static void noteModel(Context c, long tokens, long ms) {
        if (tokens > 100 && ms > 0) blend(c, "who", ms / (float) tokens, 0.3f);
    }

    /** Seconds of work for a second of speech; 0 when not measured yet. */
    static float voiceWork(Context c) {
        return prefs(c).getFloat("voice", 0);
    }

    /** How long that AI takes over a passage of this many characters (ms). */
    static long modelMs(Context c, int chars) {
        float token = prefs(c).getFloat("who", 0);
        return (long) (chars / 4.5f * (token > 0 ? token : 12f));
    }

    // ---- battery and heat ----------------------------------------------------------------------------

    private static Intent battery(Context c) {
        return c.getApplicationContext().registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
    }

    static boolean charging(Context c) {
        Intent b = battery(c);
        return b != null && b.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0;
    }

    /** Battery level, 0 to 100 (100 when unknown). */
    static int batteryLevel(Context c) {
        Intent b = battery(c);
        if (b == null) return 100;
        int level = b.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
        int scale = b.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
        return level < 0 || scale <= 0 ? 100 : level * 100 / scale;
    }

    /** Whether the phone says it is too hot to go on working hard. */
    static boolean hot(Context c) {
        if (Build.VERSION.SDK_INT < 29) return false;
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.getCurrentThermalStatus() >= PowerManager.THERMAL_STATUS_SEVERE;
    }
}
