package com.bookden.reader;

import android.content.Context;
import com.bookden.who.WhoSpeaks;
import java.io.File;
import java.io.IOException;
import java.util.function.BooleanSupplier;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The AI that works out who says each line (see WhoSpeaks), one for the whole app: reading aloud has it read the pages
 * around the reader, and the worker that prepares chapters a whole chapter. What it answers for a passage is kept with
 * the chapter (answers.json, under the passage's own key), so whichever asks first, no passage is read twice.
 */
final class SpeakerModel {

    static final String PACK = "who";
    static final String FILE = "model.gguf";

    private static volatile SpeakerModel shared;
    private static volatile boolean held;

    static synchronized SpeakerModel get(Context c) {
        if (shared == null) shared = new SpeakerModel(c.getApplicationContext());
        return shared;
    }

    /** The voice has lines to make: a passage that isn't begun waits (one that is goes on, giving way to the voice). */
    static void hold(boolean on) {
        held = on;
    }

    private final Context context;
    private final WhoSpeaks who = new WhoSpeaks();
    private String loadedPath = "";
    private volatile boolean cancelled;

    private SpeakerModel(Context context) {
        this.context = context;
    }

    boolean installed() {
        return WhoSpeaks.available() && VoicePacks.installedVersion(context, PACK) != null && file().isFile();
    }

    private File file() {
        return new File(VoicePacks.dir(context, PACK), FILE);
    }

    /** What it answered for a passage before, or null. */
    static String answer(ChapterStore store, String key) {
        synchronized (store) {
            JSONObject all = store.read("answers.json");
            return all == null || !all.has(key) ? null : all.optString(key);
        }
    }

    /** What it answered before for these passages: { key: answer }. */
    static JSONObject answers(ChapterStore store, JSONArray keys) throws JSONException {
        JSONObject out = new JSONObject();
        synchronized (store) {
            JSONObject all = store.read("answers.json");
            for (int i = 0; all != null && i < keys.length(); i++) if (all.has(keys.getString(i))) out.put(keys.getString(i), all.get(keys.getString(i)));
        }
        return out;
    }

    private static void keep(ChapterStore store, String key, String answer) throws IOException, JSONException {
        synchronized (store) {
            JSONObject all = store.read("answers.json");
            store.write("answers.json", (all == null ? new JSONObject() : all).put(key, answer));
        }
    }

    /**
     * Reads a passage of a chapter, or gives what it answered for it before. Blocks: some seconds, on a slow phone most
     * of a minute, and before that until the voice has no lines to make. stopped: whether the caller has been told to
     * stop already (what tells it so then calls cancel, which stops this wherever it has got to).
     */
    synchronized String read(ChapterStore store, String key, String request, BooleanSupplier stopped) throws IOException, JSONException {
        String had = answer(store, key);
        if (had != null) return had;
        cancelled = false;
        who.arm();
        if (stopped != null && stopped.getAsBoolean()) throw new IllegalStateException("cancelled");
        while (held && !cancelled) {
            try {
                Thread.sleep(25);
            } catch (InterruptedException e) {
                throw new IllegalStateException("cancelled");
            }
        }
        if (cancelled) throw new IllegalStateException("cancelled");
        load();
        who.threads(Phone.workThreads());
        long[] st = new long[2];
        String answer = who.read(request, st);
        Phone.noteModel(context, st[0], st[1]);
        keep(store, key, answer);
        return answer;
    }

    private void load() {
        if (!WhoSpeaks.available()) throw new IllegalStateException("This phone can't run it (" + WhoSpeaks.error() + ")");
        File f = file();
        if (!f.isFile()) throw new IllegalStateException("It isn't downloaded");
        String key = f.getPath() + "|" + VoicePacks.installedVersion(context, PACK);
        if (who.loaded() && key.equals(loadedPath)) return;
        who.load(f.getPath(), Phone.workThreads());
        loadedPath = key;
    }

    /** Stops a reading in progress (from any thread). */
    void cancel() {
        cancelled = true;
        who.cancel();
    }

    /** Frees the model (about half a gigabyte of memory). Waits for a reading in progress. */
    synchronized void unload() {
        who.unload();
        loadedPath = "";
    }
}
