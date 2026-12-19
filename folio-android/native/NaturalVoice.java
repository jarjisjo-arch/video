package com.bookden.reader;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Build;
import android.os.Process;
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
import java.util.concurrent.CancellationException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Bookden's natural voice: Kokoro, an open-source voice model (Apache 2.0), run on the phone by
 * sherpa-onnx. Nothing leaves the phone and it works offline. Bookden's JavaScript decides what to say
 * next, as it does with the phone's own voice: it asks for the next few sentences to be made ahead of
 * time (prepare), then plays them one by one (play), each with the voice of whoever is speaking.
 *
 * Sentences are made into sound on one background thread and played on another through an AudioTrack.
 * The engine crashes the whole app on some input (an unknown pronunciation language, text thousands of
 * characters long), so only the two tested accents are accepted and long text is cut into pieces here too.
 */
final class NaturalVoice {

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

    /** What happened to one played sentence. */
    interface Done {
        void done(String outcome, String error, long makeMs, long audioMs);
    }

    private static final int KEEP_READY = 16; // made-ahead sentences kept at most
    private static final int MAX_PIECE = 300; // characters the engine is given at once

    private static final class Clip {
        final float[] samples;
        final long makeMs;

        Clip(float[] samples, long makeMs) {
            this.samples = samples;
            this.makeMs = makeMs;
        }
    }

    private final Context context;
    private final ExecutorService maker = Executors.newSingleThreadExecutor((r) -> new Thread(r, "bookden-voice-make"));
    private final ExecutorService player = Executors.newSingleThreadExecutor((r) -> new Thread(() -> {
        Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO);
        r.run();
    }, "bookden-voice-play"));
    private final Map<String, Future<Clip>> ready = new LinkedHashMap<>();
    private final AtomicInteger playToken = new AtomicInteger();

    private volatile OfflineTts tts;
    private volatile String loadedKey = "";
    private volatile int sampleRate = 24000;
    private volatile int speakers = 0;
    private volatile long loadMs = 0;

    private AudioTrack track;
    private long framesQueued; // since the track last started from empty
    private Object focusRequest;
    private volatile Done playing;
    private volatile String playingId;

    NaturalVoice(Context context) {
        this.context = context.getApplicationContext();
    }

    // ---- loading -------------------------------------------------------------------------------

    /**
     * Loads the voice from an installed pack. accent: "gb" for British pronunciation, anything else
     * for American. Runs on the maker thread, so it waits for sentences being made. Returns facts for JS.
     */
    Future<Map<String, Object>> load(File dir, String accent, int threads) {
        return maker.submit(() -> {
            boolean gb = "gb".equals(accent);
            int n = threads > 0 ? threads : defaultThreads();
            String key = dir.getAbsolutePath() + "|" + (gb ? "gb" : "us") + "|" + n;
            if (tts == null || !key.equals(loadedKey)) {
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
                OfflineTtsModelConfig model2 = OfflineTtsModelConfig.builder().setKokoro(kokoro).setNumThreads(n).setDebug(false).setProvider("cpu").build();
                OfflineTts made = new OfflineTts(OfflineTtsConfig.builder().setModel(model2).setMaxNumSentences(1).build());
                tts = made;
                sampleRate = made.getSampleRate();
                speakers = made.getNumSpeakers();
                loadedKey = key;
                loadMs = (System.nanoTime() - t0) / 1000000;
            }
            Map<String, Object> r = new LinkedHashMap<>();
            r.put("sampleRate", sampleRate);
            r.put("voices", speakers);
            r.put("threads", n);
            r.put("loadMs", loadMs);
            return r;
        });
    }

    static int defaultThreads() {
        int cores = Runtime.getRuntime().availableProcessors();
        return Math.max(1, Math.min(4, cores <= 4 ? cores - 1 : cores / 2));
    }

    boolean loaded() {
        return tts != null;
    }

    /** Frees the voice (a few hundred MB of memory). */
    void unload() {
        stop(true);
        maker.submit(this::release);
    }

    private void release() {
        OfflineTts t = tts;
        tts = null;
        loadedKey = "";
        if (t != null) t.release();
    }

    // ---- making sentences into sound ------------------------------------------------------------

    /** Starts making these sentences ahead of time (each { id, text, sid, speed }). */
    void prepare(List<Object[]> items) {
        synchronized (ready) {
            for (Object[] it : items) {
                String id = (String) it[0];
                if (ready.containsKey(id)) continue;
                ready.put(id, maker.submit(() -> make((String) it[1], (Integer) it[2], (Float) it[3])));
            }
            // keep the newest few; older ones that haven't started are cancelled
            Iterator<Map.Entry<String, Future<Clip>>> i = ready.entrySet().iterator();
            while (ready.size() > KEEP_READY && i.hasNext()) {
                Map.Entry<String, Future<Clip>> e = i.next();
                if (e.getKey().equals(playingId)) continue;
                e.getValue().cancel(false);
                i.remove();
            }
        }
    }

    private Future<Clip> take(String id, String text, int sid, float speed) {
        synchronized (ready) {
            Future<Clip> f = ready.remove(id);
            if (f != null && !f.isCancelled()) return f;
        }
        return maker.submit(() -> make(text, sid, speed));
    }

    private Clip make(String text, int sid, float speed) {
        OfflineTts t = tts;
        if (t == null) throw new IllegalStateException("The voice isn't loaded");
        long t0 = System.nanoTime();
        String clean = text == null ? "" : text.trim();
        if (clean.isEmpty() || !hasLetterOrDigit(clean)) return new Clip(new float[0], 0);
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
        return new Clip(out, (System.nanoTime() - t0) / 1000000);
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
            if (cut <= 0) cut = MAX_PIECE;
            out.add(rest.substring(0, cut).trim());
            rest = rest.substring(cut).trim();
        }
        if (!rest.isEmpty()) out.add(rest);
        return out;
    }

    // ---- playing --------------------------------------------------------------------------------

    /** Plays one sentence (made ahead or now). done() is called once: "done", "stopped" or "failed". */
    void play(String id, String text, int sid, float speed, Done done) {
        final int token = playToken.incrementAndGet();
        final Future<Clip> f = take(id, text, sid, speed);
        playingId = id;
        playing = done;
        player.execute(() -> {
            Clip clip;
            try {
                clip = f.get();
            } catch (CancellationException e) {
                finish(token, done, "stopped", null, 0, 0);
                return;
            } catch (ExecutionException e) {
                Throwable c = e.getCause() != null ? e.getCause() : e;
                finish(token, done, "failed", String.valueOf(c.getMessage() != null ? c.getMessage() : c), 0, 0);
                return;
            } catch (InterruptedException e) {
                finish(token, done, "stopped", null, 0, 0);
                return;
            }
            if (token != playToken.get()) {
                finish(token, done, "stopped", null, clip.makeMs, 0);
                return;
            }
            long audioMs = clip.samples.length * 1000L / Math.max(1, sampleRate);
            try {
                boolean whole = write(token, clip.samples);
                finish(token, done, whole ? "done" : "stopped", null, clip.makeMs, audioMs);
            } catch (Exception e) {
                finish(token, done, "failed", String.valueOf(e.getMessage()), clip.makeMs, audioMs);
            }
        });
    }

    private void finish(int token, Done done, String outcome, String error, long makeMs, long audioMs) {
        if (playing == done) {
            playing = null;
            playingId = null;
        }
        done.done(token == playToken.get() || !"done".equals(outcome) ? outcome : "stopped", error, makeMs, audioMs);
    }

    /** Writes the sound to the track and waits until it has been heard. False when stopped part-way. */
    private boolean write(int token, float[] samples) throws InterruptedException {
        AudioTrack t = track(token);
        if (t == null) return false;
        final int step = Math.max(1, sampleRate / 10); // 100 ms at a time, so stop() is quick
        for (int at = 0; at < samples.length; at += step) {
            if (token != playToken.get()) return false;
            int n = Math.min(step, samples.length - at);
            int w = t.write(samples, at, n, AudioTrack.WRITE_BLOCKING);
            if (w < 0) throw new IllegalStateException("audio output error " + w);
            synchronized (this) {
                framesQueued += w;
            }
        }
        long target;
        synchronized (this) {
            target = framesQueued;
        }
        // wait for the last of it to be heard (with a margin, in case the position stops moving)
        long deadline = System.currentTimeMillis() + samples.length * 1000L / Math.max(1, sampleRate) + 3000;
        while (token == playToken.get()) {
            long head = t.getPlaybackHeadPosition() & 0xffffffffL;
            if (head >= target || System.currentTimeMillis() > deadline) return true;
            Thread.sleep(15);
        }
        return false;
    }

    private synchronized AudioTrack track(int token) {
        if (token != playToken.get()) return null;
        if (track != null && track.getSampleRate() != sampleRate) {
            track.release();
            track = null;
        }
        if (track == null) {
            int min = AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_FLOAT);
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build();
            AudioFormat fmt = new AudioFormat.Builder()
                .setSampleRate(sampleRate)
                .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .build();
            track = new AudioTrack(attrs, fmt, Math.max(min, sampleRate / 2 * 4), AudioTrack.MODE_STREAM, AudioManager.AUDIO_SESSION_ID_GENERATE);
            framesQueued = 0;
        }
        if (track.getPlayState() != AudioTrack.PLAYSTATE_PLAYING) {
            requestFocus();
            track.play();
        }
        return track;
    }

    /** Stops the sentence being played. clear: also forget the sentences made ahead. */
    void stop(boolean clear) {
        playToken.incrementAndGet();
        synchronized (this) {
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
                for (Future<Clip> f : ready.values()) f.cancel(false);
                ready.clear();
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
    private void requestFocus() {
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

    /** Frees everything (the app is closing). */
    void destroy() {
        stop(true);
        synchronized (this) {
            if (track != null) {
                track.release();
                track = null;
            }
        }
        maker.submit(this::release);
        maker.shutdown();
        player.shutdown();
    }
}
