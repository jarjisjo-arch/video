package com.bookden.reader;

import android.content.Context;
import com.bookden.llm.LocalLlm;
import java.io.File;
import java.util.function.BooleanSupplier;

/**
 * The small language model that works out who is speaking (Qwen, run by llama.cpp), one for the whole app: reading
 * aloud asks it about the page ahead, and the worker that prepares chapters about a whole chapter. It gives way to
 * the voice: while a line is being made into sound it waits, so the two don't fight over the phone's processor.
 */
final class SpeakerModel {

    static final String PACK = "speakers";
    static final String FILE = "model.gguf";
    static final int CONTEXT = 2560; // tokens it reads at once: its memory grows with this (about 290 MB)

    static final class Answer {
        final String text;
        final long promptTokens;
        final long madeTokens;
        final long promptMs;
        final long madeMs;

        Answer(String text, long[] st) {
            this.text = text;
            promptTokens = st[0];
            madeTokens = st[1];
            promptMs = st[2];
            madeMs = st[3];
        }
    }

    private static volatile SpeakerModel shared;
    private static volatile boolean held;

    static synchronized SpeakerModel get(Context c) {
        if (shared == null) shared = new SpeakerModel(c.getApplicationContext());
        return shared;
    }

    /** Makes the model wait between steps (the voice needs the processor), or go on. */
    static void hold(boolean on) {
        held = on;
        SpeakerModel m = shared;
        if (m != null) m.llm.hold(on);
    }

    private final Context context;
    private final LocalLlm llm = new LocalLlm();
    private String loadedPath = "";
    private volatile boolean cancelled;

    private SpeakerModel(Context context) {
        this.context = context;
    }

    boolean installed() {
        return LocalLlm.available() && VoicePacks.installedVersion(context, PACK) != null && file().isFile();
    }

    private File file() {
        return new File(VoicePacks.dir(context, PACK), FILE);
    }

    boolean loaded() {
        return llm.loaded();
    }

    /** Loads the model when it isn't. Blocks: a few seconds, and before that until the voice has no lines to make. */
    synchronized void load() {
        cancelled = false;
        open();
    }

    private void open() {
        if (!LocalLlm.available()) throw new IllegalStateException("This phone can't run it (" + LocalLlm.error() + ")");
        File f = file();
        if (!f.isFile()) throw new IllegalStateException("It isn't downloaded");
        String key = f.getPath() + "|" + VoicePacks.installedVersion(context, PACK);
        if (llm.loaded() && key.equals(loadedPath)) return;
        // reading more than a gigabyte in is work too, and as reading aloud begins every line is still waited for
        while (held && !cancelled) {
            try {
                Thread.sleep(25);
            } catch (InterruptedException e) {
                throw new IllegalStateException("cancelled");
            }
        }
        if (cancelled) throw new IllegalStateException("cancelled");
        llm.load(f.getPath(), CONTEXT, Phone.workThreads());
        loadedPath = key;
        llm.hold(held);
    }

    /**
     * Continues a prompt, held to a grammar. Blocks. threads: how many cores to use. stopped: whether the caller has
     * been told to stop already (what tells it so then calls cancel, which stops this wherever it has got to).
     */
    synchronized Answer run(String prompt, String grammar, int maxTokens, int threads, BooleanSupplier stopped) {
        cancelled = false;
        llm.arm();
        if (stopped != null && stopped.getAsBoolean()) throw new IllegalStateException("cancelled");
        open();
        if (cancelled) throw new IllegalStateException("cancelled");
        long[] st = new long[4];
        llm.threads(threads);
        String text = llm.run(prompt, grammar, maxTokens, st);
        Phone.noteModel(context, st[0], st[2], st[1], st[3]);
        return new Answer(text, st);
    }

    /** Stops a run in progress (from any thread). */
    void cancel() {
        cancelled = true;
        llm.cancel();
    }

    /** Frees the model (about 1.5 GB of memory). Waits for a run in progress. */
    synchronized void unload() {
        llm.unload();
        loadedPath = "";
    }
}
