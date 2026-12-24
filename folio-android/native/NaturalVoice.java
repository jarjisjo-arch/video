package com.bookden.reader;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.media.PlaybackParams;
import android.os.Build;
import android.os.Process;
import android.os.SystemClock;
import com.k2fsa.sherpa.onnx.GeneratedAudio;
import com.k2fsa.sherpa.onnx.OfflineTts;
import com.k2fsa.sherpa.onnx.OfflineTtsConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsKokoroModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig;
import java.io.File;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.FutureTask;
import java.util.concurrent.LinkedBlockingDeque;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.DoubleConsumer;

/**
 * Bookden's natural voice: Kokoro (an open-source voice model) run on the phone by sherpa-onnx. There is one for
 * the whole app, shared by reading aloud and by the worker that prepares chapters (ChapterWorker). Lines are made
 * into sound on one thread, a few ahead of the one being heard, and played on another through a single audio
 * track, so they follow each other without a gap. A line from a prepared chapter is read from storage instead,
 * without the voice being loaded at all.
 */
final class NaturalVoice {

    static final String PACK = "kokoro-en";
    /** Why the voice's code can't run on this phone, or null. */
    static final String LIBRARY_ERROR;

    static {
        String err = null;
        try {
            System.loadLibrary("sherpa-onnx-jni");
        } catch (Throwable e) {
            err = String.valueOf(e);
        }
        LIBRARY_ERROR = err;
    }

    static boolean available() {
        return LIBRARY_ERROR == null;
    }

    private static NaturalVoice shared;

    static synchronized NaturalVoice get(Context c) {
        if (shared == null) shared = new NaturalVoice(c);
        return shared;
    }

    /** The voice if anything has used it yet, or null. */
    static synchronized NaturalVoice ifMade() {
        return shared;
    }

    /** Something to say. id names its sound (the words and the voice, see clipId in natural.js). */
    static final class Line {
        final String id;
        final String text;
        final int sid;
        final float speed;
        final int gapMs; // silence after it
        final String accent; // "us" | "gb"
        final String book; // the prepared chapter it may be in, or ""
        final String chapter;

        Line(String id, String text, int sid, float speed, int gapMs, String accent, String book, String chapter) {
            this.id = id;
            this.text = text;
            this.sid = sid;
            this.speed = speed;
            this.gapMs = gapMs;
            this.accent = accent;
            this.book = book;
            this.chapter = chapter;
        }

        String key() {
            return id + "@" + speed;
        }
    }

    interface Done {
        /**
         * outcome: "done", "stopped" (part: how far through its words it was, 0 to 1) or "failed" (error). kept: its
         * sound is still at hand, so it can go on from there at once.
         */
        void done(String outcome, String error, long makeMs, long audioMs, double part, boolean stored, boolean kept);
    }

    interface Started {
        void started(String id);
    }

    interface At {
        /** A line is being heard, and is this far through its words (0 to 1). Said every two seconds. */
        void at(String id, double part);
    }

    /** A line's sound. from and to: where its words start and end, without the silence around them. */
    static final class Clip {
        final float[] samples;
        final int from;
        final int to;
        final long makeMs;
        final boolean stored;

        Clip(float[] samples, int from, int to, long makeMs, boolean stored) {
            this.samples = samples;
            this.from = from;
            this.to = to;
            this.makeMs = makeMs;
            this.stored = stored;
        }

        static Clip of(float[] samples, long makeMs) {
            int a = 0;
            int b = samples.length;
            while (a < b && Math.abs(samples[a]) < 0.012f) a++;
            while (b > a && Math.abs(samples[b - 1]) < 0.012f) b--;
            return a < b ? new Clip(samples, a, b, makeMs, false) : new Clip(samples, 0, samples.length, makeMs, false);
        }

        /**
         * The sample to start at to be heard from a word this far (0 to 1) through the words. Its place is an estimate,
         * good to a quarter of a second or so, so it starts at the quietest moment just before. Measured over 810 places
         * in 52 lines: 97% start before the word is said, nine in ten of them by half a second at most.
         */
        int startAt(double part) {
            int at = from + (int) (Math.max(0, Math.min(1, part)) * (to - from));
            if (at - from < RATE / 4) return 0;
            int win = RATE / 40; // 25 ms
            int hop = RATE / 200;
            int best = at;
            double least = Double.MAX_VALUE;
            for (int i = Math.max(from, at - RATE * 45 / 100); i <= Math.min(to - win, at - RATE / 10); i += hop) {
                double sum = 0;
                for (int k = i; k < i + win; k++) sum += samples[k] * samples[k];
                if (sum < least) {
                    least = sum;
                    best = i;
                }
            }
            return best;
        }
    }

    static final int RATE = 24000;
    private static final int KEEP_READY = 24; // made-ahead sentences kept at most
    private static final int MAX_PIECE = 300; // characters the engine is given at once
    private static final int PLACE_EVERY = 2000; // ms between two reports of how far a line has got (At)

    private final Context context;
    // makes lines into sound, one at a time; while it has any to make, the AI doesn't begin on a passage (SpeakerModel.hold)
    private final LinkedBlockingDeque<Runnable> toMake = new LinkedBlockingDeque<>();
    private final ThreadPoolExecutor maker = new ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, toMake, (r) -> new Thread(r, "bookden-voice-make")) {
        @Override
        protected void beforeExecute(Thread t, Runnable r) {
            SpeakerModel.hold(true);
        }

        @Override
        protected void afterExecute(Runnable r, Throwable t) {
            if (getQueue().isEmpty()) SpeakerModel.hold(false);
        }
    };
    private final ExecutorService reader = Executors.newSingleThreadExecutor((r) -> new Thread(r, "bookden-voice-read"));
    private final ExecutorService player = Executors.newSingleThreadExecutor((r) -> new Thread(() -> {
        Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO);
        r.run();
    }, "bookden-voice-play"));
    private final Map<String, Future<Clip>> ready = new LinkedHashMap<>();
    private String keptKey; // the line that was stopped part-way, to go on from there (guarded by ready)
    private Clip kept;
    private final AtomicInteger playToken = new AtomicInteger();
    private final AtomicInteger made = new AtomicInteger(); // lines made for the reader since they were last forgotten
    private volatile int clears; // how often they were forgotten (guarded by ready)

    private volatile OfflineTts tts;
    private volatile String loadedKey = "";
    private volatile int speakers = 0;
    private volatile long loadMs = 0;

    private final Object trackLock = new Object(); // the track and the counts below
    private AudioTrack track;
    private float trackSpeed = 1f;
    private long framesQueued; // since the track last started from empty
    private long clipStart; // where the line being played starts in them
    private Clip clipPlaying;
    private volatile double stoppedPart;
    private Object focusRequest;
    private volatile String playingKey;

    private NaturalVoice(Context context) {
        this.context = context.getApplicationContext();
    }

    // ---- loading -------------------------------------------------------------------------------

    /** Loads the voice (accent: "gb" for British pronunciation, anything else for American). Facts for JavaScript. */
    Future<Map<String, Object>> load(String accent) {
        return maker.submit(() -> {
            ensureLoaded(accent);
            Map<String, Object> r = new LinkedHashMap<>();
            r.put("sampleRate", RATE);
            r.put("voices", speakers);
            r.put("threads", threads());
            r.put("loadMs", loadMs);
            return r;
        });
    }

    // on the maker thread
    private void ensureLoaded(String accent) {
        boolean gb = "gb".equals(accent);
        File dir = VoicePacks.dir(context, PACK);
        String key = dir.getAbsolutePath() + "|" + VoicePacks.installedVersion(context, PACK) + "|" + (gb ? "gb" : "us");
        if (tts != null && key.equals(loadedKey)) return;
        release();
        File model = new File(dir, "model.int8.onnx");
        if (!model.isFile()) throw new IllegalStateException("The voice isn't downloaded");
        long t0 = System.nanoTime();
        OfflineTtsKokoroModelConfig kokoro = OfflineTtsKokoroModelConfig.builder()
            .setModel(model.getAbsolutePath())
            .setVoices(new File(dir, "voices.bin").getAbsolutePath())
            .setTokens(new File(dir, "tokens.txt").getAbsolutePath())
            .setDataDir(new File(dir, "espeak-ng-data").getAbsolutePath())
            .setLexicon(new File(dir, gb ? "lexicon-gb-en.txt" : "lexicon-us-en.txt").getAbsolutePath())
            // eSpeak's names: "en" is British English, "en-us" American (an unknown name crashes the app)
            .setLang(gb ? "en" : "en-us")
            .build();
        OfflineTtsModelConfig config = OfflineTtsModelConfig.builder().setKokoro(kokoro).setNumThreads(threads()).setDebug(false).setProvider("cpu").build();
        OfflineTts made = new OfflineTts(OfflineTtsConfig.builder().setModel(config).setMaxNumSentences(1).build());
        tts = made;
        speakers = made.getNumSpeakers();
        loadedKey = key;
        loadMs = (System.nanoTime() - t0) / 1000000;
    }

    static int threads() {
        return Phone.workThreads();
    }

    boolean loaded() {
        return tts != null;
    }

    /** Frees the voice (a few hundred MB of memory), unless the reader is hearing it. */
    void unload() {
        maker.submit(this::release);
    }

    private void release() {
        OfflineTts t = tts;
        tts = null;
        loadedKey = "";
        if (t != null) t.release();
    }

    // ---- making sentences into sound ------------------------------------------------------------

    /** Starts making these lines ahead of time. */
    void prepare(List<Line> lines) {
        synchronized (ready) {
            int soon = 0;
            for (Line l : lines) {
                String key = l.key();
                if (ready.containsKey(key)) continue;
                ChapterStore.Sound s = ChapterStore.find(context, l.book, l.chapter, l.id);
                if (s == null) ready.put(key, maker.submit(forReader(l)));
                else if (soon++ < 3) ready.put(key, reader.submit((Callable<Clip>) s::load)); // unpacking is quick
            }
            // keep the newest few; older ones that haven't started are cancelled
            Iterator<Map.Entry<String, Future<Clip>>> i = ready.entrySet().iterator();
            while (ready.size() > KEEP_READY && i.hasNext()) {
                Map.Entry<String, Future<Clip>> e = i.next();
                if (e.getKey().equals(playingKey)) continue;
                e.getValue().cancel(false);
                i.remove();
            }
        }
    }

    /** A line that somebody else says after all: it isn't made in this voice, unless it has been already. */
    void drop(String id, float speed) {
        synchronized (ready) {
            Future<Clip> f = ready.get(id + "@" + speed);
            if (f == null || !toMake.remove(f)) return;
            f.cancel(false);
            ready.remove(id + "@" + speed);
        }
    }

    // The sound of the line to be heard now. If it has still to be made, it goes before the lines made ahead and the chapters.
    private Future<Clip> take(Line l) {
        synchronized (ready) {
            Future<Clip> f = ready.remove(l.key());
            if (f != null && !f.isCancelled()) {
                if (toMake.remove(f)) toMake.addFirst((Runnable) f);
                return f;
            }
            if (l.key().equals(keptKey)) {
                Clip k = kept;
                FutureTask<Clip> now = new FutureTask<>(() -> k);
                now.run();
                return now;
            }
        }
        ChapterStore.Sound s = ChapterStore.find(context, l.book, l.chapter, l.id);
        if (s != null) return reader.submit((Callable<Clip>) s::load);
        FutureTask<Clip> now = new FutureTask<>(forReader(l));
        toMake.addFirst(now);
        maker.prestartCoreThread();
        return now;
    }

    private Callable<Clip> forReader(Line l) {
        final int asked = clears;
        return () -> {
            Clip c = make(l.text, l.sid, l.speed, l.accent);
            if (asked == clears) made.incrementAndGet();
            return c;
        };
    }

    /** Makes one line for a chapter being prepared, after any the reader is waiting for. Blocks until it is made. */
    Clip makeForChapter(String text, int sid, String accent) throws Exception {
        try {
            return maker.submit(() -> make(text, sid, 1f, accent)).get();
        } catch (ExecutionException e) {
            throw e.getCause() instanceof Exception ? (Exception) e.getCause() : e;
        }
    }

    /** Whether lines are waiting to be made (the reader is listening to a chapter that isn't prepared). */
    boolean busy() {
        return maker.getActiveCount() > 0 || !maker.getQueue().isEmpty();
    }

    private Clip make(String text, int sid, float speed, String accent) {
        String clean = text == null ? "" : text.trim();
        if (clean.isEmpty() || !hasLetterOrDigit(clean)) return new Clip(new float[0], 0, 0, 0, false);
        ensureLoaded(accent);
        OfflineTts t = tts;
        long t0 = System.nanoTime();
        long w0 = SystemClock.currentThreadTimeMillis();
        int voice = Math.max(0, Math.min(speakers > 0 ? speakers - 1 : 0, sid));
        float rate = Math.max(0.5f, Math.min(2.0f, speed));
        List<float[]> parts = new ArrayList<>();
        int total = 0;
        for (String piece : pieces(clean)) {
            GeneratedAudio g = t.generate(piece, voice, rate);
            float[] s = g.getSamples();
            if (s == null || s.length == 0) continue;
            parts.add(s);
            total += s.length;
        }
        float[] out = new float[total];
        int at = 0;
        for (float[] s : parts) {
            System.arraycopy(s, 0, out, at, s.length);
            at += s.length;
        }
        long ms = (System.nanoTime() - t0) / 1000000;
        // (this thread works all along: far more time than that is time the phone kept Bookden asleep)
        if (ms < 4 * (SystemClock.currentThreadTimeMillis() - w0) + 2000) Phone.noteVoice(context, ms, total * 1000L / RATE);
        return Clip.of(out, ms);
    }

    private static boolean hasLetterOrDigit(String s) {
        for (int i = 0; i < s.length(); i++) if (Character.isLetterOrDigit(s.charAt(i))) return true;
        return false;
    }

    /** Text the engine can take safely: pieces of at most MAX_PIECE characters, cut at a pause or a space. */
    static List<String> pieces(String text) {
        List<String> out = new ArrayList<>();
        String rest = text;
        while (rest.length() > MAX_PIECE) {
            int cut = -1;
            for (String mark : new String[] {". ", "; ", ": ", ", ", " "}) {
                int i = rest.lastIndexOf(mark, MAX_PIECE - mark.length());
                if (i > MAX_PIECE / 3) {
                    cut = i + mark.length();
                    break;
                }
            }
            if (cut < 0) cut = MAX_PIECE;
            String piece = rest.substring(0, cut).trim();
            if (!piece.isEmpty()) out.add(piece);
            rest = rest.substring(cut).trim();
        }
        if (!rest.isEmpty()) out.add(rest);
        return out;
    }

    // ---- playing --------------------------------------------------------------------------------

    // The line's sound, once it is made; null when it isn't waited for any more: the line was stopped, or passed over. It
    // is then with the lines made ahead again, for when it is wanted after all.
    private Clip soundOf(Line l, Future<Clip> f, int token, int asked) throws InterruptedException, ExecutionException {
        while (true) {
            try {
                return f.get(40, TimeUnit.MILLISECONDS);
            } catch (TimeoutException e) {
                if (token == playToken.get()) continue;
                synchronized (ready) {
                    if (asked == clears) ready.putIfAbsent(l.key(), f);
                    else f.cancel(false);
                }
                return null;
            }
        }
    }

    /**
     * Plays one line (prepared, made ahead, or made now), from this far (0 to 1) through its words. done() is called once.
     * The first line of all waits until this many of the lines after it are made (ahead), or for this long after its own
     * making began (hold, in ms), so that nothing has to be waited for later.
     */
    void play(Line l, double from, int ahead, long hold, Started started, At at, Done done) {
        final int token = playToken.incrementAndGet();
        final int enough = made.get() + 1 + ahead;
        final int asked = clears;
        final long call = System.nanoTime();
        final Future<Clip> f = take(l);
        playingKey = l.key();
        player.execute(() -> {
            Clip clip;
            try {
                clip = soundOf(l, f, token, asked);
                if (clip == null) {
                    done.done("stopped", null, 0, 0, from, false, false);
                    return;
                }
                if (ahead > 0) {
                    long begun = Math.max(call, System.nanoTime() - clip.makeMs * 1000000);
                    while (token == playToken.get() && made.get() < enough && System.nanoTime() - begun < hold * 1000000) Thread.sleep(15);
                }
            } catch (CancellationException | InterruptedException e) {
                done.done("stopped", null, 0, 0, from, false, false);
                return;
            } catch (ExecutionException e) {
                Throwable c = e.getCause() != null ? e.getCause() : e;
                done.done("failed", String.valueOf(c.getMessage() != null ? c.getMessage() : c), 0, 0, 0, false, false);
                return;
            }
            long audioMs = clip.samples.length * 1000L / RATE;
            if (token != playToken.get()) {
                keep(l, clip);
                done.done("stopped", null, clip.makeMs, audioMs, from, clip.stored, true);
                return;
            }
            try {
                started.started(l.id);
                // a prepared line was made at its natural speed: the track plays it faster or slower
                boolean whole = write(token, clip, from, clip.stored ? l.speed : 1f, l.gapMs, (part) -> at.at(l.id, part));
                if (!whole) keep(l, clip);
                done.done(whole ? "done" : "stopped", null, clip.makeMs, audioMs, whole ? 1 : stoppedPart, clip.stored, !whole);
            } catch (Exception e) {
                done.done("failed", String.valueOf(e.getMessage()), clip.makeMs, audioMs, 0, clip.stored, false);
            }
        });
    }

    private void keep(Line l, Clip clip) {
        synchronized (ready) {
            keptKey = l.key();
            kept = clip;
        }
    }

    /** Writes the sound to the track and waits until it has (all but) been heard. False when stopped part-way. */
    private boolean write(int token, Clip clip, double from, float speed, int gapMs, DoubleConsumer place) throws InterruptedException {
        final int step = RATE / 16; // about 60 ms at a time, so stop() is quick
        long told = System.currentTimeMillis();
        final int start = from > 0 ? clip.startAt(from) : 0;
        final float[] silence = new float[Math.max(0, Math.round(gapMs * RATE / 1000f / Math.max(1f, speed)))];
        AudioTrack t;
        synchronized (trackLock) {
            stoppedPart = from;
            if (token != playToken.get()) return false;
            t = track();
            setSpeed(t, speed);
            clipStart = framesQueued - start;
            clipPlaying = clip;
        }
        for (float[] part : new float[][] {clip.samples, silence}) {
            for (int at = part == clip.samples ? start : 0; at < part.length; at += step) {
                // looked at before the lock is taken again, so that stop() gets it
                if (token != playToken.get()) return cutOff();
                double heard;
                synchronized (trackLock) {
                    if (token != playToken.get()) return cutOff();
                    int n = Math.min(step, part.length - at);
                    int w = t.write(part, at, n, AudioTrack.WRITE_BLOCKING);
                    if (w < 0) throw new IllegalStateException("audio output error " + w);
                    framesQueued += w;
                    heard = heard();
                }
                if (System.currentTimeMillis() - told >= PLACE_EVERY) {
                    told = System.currentTimeMillis();
                    place.accept(heard);
                }
            }
        }
        // wait for the last of it to be heard, all but the final moments (silence), so the next line follows closely;
        // with a margin, in case the position stops moving
        long target = framesQueued - RATE / 20;
        long deadline = System.currentTimeMillis() + (long) ((clip.samples.length - start + silence.length) * 1000.0 / RATE / speed) + 2000;
        while (token == playToken.get()) {
            long head = t.getPlaybackHeadPosition() & 0xffffffffL;
            if (head >= target || System.currentTimeMillis() > deadline) return true;
            Thread.sleep(8);
        }
        return cutOff();
    }

    // the line was stopped: how far it had got (stop() may have seen to that already, before it cleared the track)
    private boolean cutOff() {
        synchronized (trackLock) {
            notePlace();
        }
        return false;
    }

    // with trackLock held: how far through its words the line being played is
    private double heard() {
        long frames = (track.getPlaybackHeadPosition() & 0xffffffffL) - clipStart;
        int words = Math.max(1, clipPlaying.to - clipPlaying.from);
        return Math.max(0, Math.min(1, (frames - clipPlaying.from) / (double) words));
    }

    // with trackLock held: the line is over, or stopped here
    private void notePlace() {
        if (track == null || clipPlaying == null) return;
        stoppedPart = heard();
        clipPlaying = null;
    }

    private void setSpeed(AudioTrack t, float speed) {
        if (speed == trackSpeed) return;
        try {
            t.setPlaybackParams(new PlaybackParams().setSpeed(speed).setPitch(1f).setAudioFallbackMode(PlaybackParams.AUDIO_FALLBACK_MODE_DEFAULT));
            trackSpeed = speed;
        } catch (Exception ignored) {} // this phone can't: the line plays at its natural speed
    }

    // with trackLock held
    private AudioTrack track() {
        if (track == null) {
            int min = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_FLOAT);
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build();
            AudioFormat fmt = new AudioFormat.Builder()
                .setSampleRate(RATE)
                .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .build();
            track = new AudioTrack(attrs, fmt, Math.max(min, RATE / 2 * 4), AudioTrack.MODE_STREAM, AudioManager.AUDIO_SESSION_ID_GENERATE);
            framesQueued = 0;
            trackSpeed = 1f;
        }
        if (track.getPlayState() != AudioTrack.PLAYSTATE_PLAYING) {
            requestFocus();
            track.play();
        }
        return track;
    }

    /** Stops the line being played. clear: also forget the lines made ahead. */
    void stop(boolean clear) {
        playToken.incrementAndGet(); // first: the thread writing the sound lets go of the lock when it sees it
        synchronized (trackLock) {
            notePlace();
            if (track != null) {
                try {
                    track.pause();
                    track.flush();
                    track.stop();
                } catch (IllegalStateException ignored) {}
                framesQueued = 0;
            }
        }
        abandonFocus();
        if (clear) {
            synchronized (ready) {
                clears++;
                made.set(0);
                for (Future<Clip> f : ready.values()) f.cancel(false);
                ready.clear();
                keptKey = null;
                kept = null;
            }
        }
    }

    // ---- other sound on the phone (a call, music): stop reading ---------------------------------------

    interface Interrupted {
        void interrupted();
    }

    private volatile Interrupted onInterrupted;

    void setOnInterrupted(Interrupted fn) {
        onInterrupted = fn;
    }

    private final AudioManager.OnAudioFocusChangeListener focusListener = (change) -> {
        if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            stop(false);
            Interrupted fn = onInterrupted;
            if (fn != null) fn.interrupted();
        }
    };

    @SuppressWarnings("deprecation")
    private synchronized void requestFocus() {
        AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (am == null || focusRequest != null) return;
        if (Build.VERSION.SDK_INT >= 26) {
            AudioFocusRequest req = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setOnAudioFocusChangeListener(focusListener)
                .build();
            am.requestAudioFocus(req);
            focusRequest = req;
        } else {
            am.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
            focusRequest = focusListener;
        }
    }

    @SuppressWarnings("deprecation")
    private void abandonFocus() {
        AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        Object req;
        synchronized (this) {
            req = focusRequest;
            focusRequest = null;
        }
        if (am == null || req == null) return;
        if (Build.VERSION.SDK_INT >= 26 && req instanceof AudioFocusRequest) am.abandonAudioFocusRequest((AudioFocusRequest) req);
        else am.abandonAudioFocus(focusListener);
    }

    /** The app's screen is closing: silence, and the memory back unless a chapter is being prepared. */
    void quiet(boolean keepLoaded) {
        stop(true);
        synchronized (trackLock) {
            if (track != null) {
                track.release();
                track = null;
                trackSpeed = 1f;
            }
        }
        if (!keepLoaded) unload();
    }
}
