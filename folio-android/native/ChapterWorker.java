package com.bookden.reader;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Prepares chapters to listen to, with no need of Bookden's screen: first the speaker model goes over the whole
 * chapter and says who speaks the lines the words alone don't settle, then every line is made into sound and kept.
 * The two never run together, so each has the phone's processor to itself. It runs inside ChapterService (a
 * notification with its progress) or ChapterJob (Android starts it when the phone is charging).
 *
 * What to prepare is a list kept on the phone: chapters the reader asked for, then the ones that come next in the
 * book being listened to. Those are prepared by themselves while the phone charges, at any time, or not at all
 * (mode: "charging", "any", "tap").
 */
final class ChapterWorker {

    private static final String TAG = "BookdenChapters";
    private static final String[] ABOUT = {"title", "name", "from", "to", "narrator", "characters", "count", "chars", "version", "model", "key", "voicesKey"};
    private static ChapterWorker shared;

    static synchronized ChapterWorker get(Context c) {
        if (shared == null) shared = new ChapterWorker(c.getApplicationContext());
        return shared;
    }

    interface Watcher {
        /** Progress (a few times a second at most), and once with idle: true when the work is over or stopped. */
        void chapters(boolean idle);
    }

    /** What is being done now. */
    static final class Status {
        final String book;
        final String chapter;
        final String title; // the book's
        final String name; // the chapter's
        final boolean auto;
        volatile String phase = "start"; // start | speakers | voice
        volatile double part; // how much of the chapter is done, 0 to 1
        volatile long leftMs = -1;
        volatile String wait = ""; // "heat": waiting for the phone to cool down

        Status(String book, String chapter, String title, String name, boolean auto) {
            this.book = book;
            this.chapter = chapter;
            this.title = title;
            this.name = name;
            this.auto = auto;
        }
    }

    private static final class Stopped extends Exception {
        Stopped(String why) {
            super(why);
        }
    }

    private final Context context;
    private final List<Watcher> watchers = new CopyOnWriteArrayList<>();
    private Thread thread;
    private volatile boolean stopping;
    private boolean again; // start() was called while it was working or stopping
    private volatile String stopWhy = "";
    private volatile Status now;
    private volatile String lastReady = ""; // the last chapter finished, for its notification
    private long told;

    private ChapterWorker(Context context) {
        this.context = context;
    }

    // ---- the list ------------------------------------------------------------------------------------

    private SharedPreferences prefs() {
        return context.getSharedPreferences("bookden-chapters", Context.MODE_PRIVATE);
    }

    String mode() {
        return prefs().getString("mode", "charging");
    }

    void setMode(String mode) {
        prefs().edit().putString("mode", mode).remove("snooze").apply();
    }

    private File listFile() {
        return new File(ChapterStore.base(context), "list.json");
    }

    // [{ book, chapter, auto }], in the order they are to be prepared
    private synchronized List<JSONObject> list() {
        List<JSONObject> out = new ArrayList<>();
        JSONObject o = ChapterStore.readJson(listFile());
        JSONArray a = o == null ? null : o.optJSONArray("chapters");
        for (int i = 0; a != null && i < a.length(); i++) {
            JSONObject it = a.optJSONObject(i);
            if (it != null) out.add(it);
        }
        return out;
    }

    private synchronized void saveList(List<JSONObject> items) {
        try {
            JSONArray a = new JSONArray();
            for (JSONObject it : items) a.put(it);
            ChapterStore.writeJson(listFile(), new JSONObject().put("chapters", a));
        } catch (IOException | JSONException e) {
            Log.w(TAG, "list", e);
        }
    }

    private static boolean same(JSONObject it, String book, String chapter) {
        return it.optString("book").equals(book) && it.optString("chapter").equals(chapter);
    }

    /**
     * A chapter to prepare. asked: the reader asked for it (it goes first and runs on battery too); otherwise it
     * waits for its turn and for the times the reader chose. A new plan for a chapter keeps what still fits it.
     */
    void put(String book, String chapter, JSONObject plan, boolean asked) throws IOException, JSONException {
        String b = ChapterStore.safe(book);
        String c = ChapterStore.safe(chapter);
        ChapterStore store = ChapterStore.get(context, b, c);
        Status s = now;
        if (plan != null && s != null && s.book.equals(b) && s.chapter.equals(c)) {
            // being prepared with an older plan: that stops first (whoever puts a chapter starts the work again)
            JSONObject old = store.read("plan.json");
            if (old == null || !old.optString("key").equals(plan.optString("key"))) stopAndWait("changed");
        }
        putNow(store, b, c, plan, asked);
    }

    private synchronized void putNow(ChapterStore store, String b, String c, JSONObject plan, boolean asked) throws IOException, JSONException {
        if (plan != null) {
            JSONObject old = store.read("plan.json");
            boolean sameAsks = old != null && old.optString("asksKey").equals(plan.optString("asksKey"));
            boolean samePlan = old != null && old.optString("key").equals(plan.optString("key"));
            if (!sameAsks) new File(store.dir, "answers.json").delete();
            if (!samePlan) {
                new File(store.dir, "lines.json").delete();
                new File(store.dir, "done.json").delete();
                store.write("plan.json", plan);
                // nothing (more) to ask the speaker model: who says what is settled now, and lines made for an
                // earlier plan can be heard straight away
                JSONObject answers = store.read("answers.json");
                JSONArray asks = plan.optJSONArray("asks");
                int open = asks == null ? 0 : asks.length() - (answers == null ? 0 : answers.length());
                if (open <= 0 || !SpeakerModel.get(context).installed()) store.write("lines.json", settle(plan, answers).json);
            }
            // the few facts the screens show, without reading the whole plan each time
            JSONObject was = store.read("about.json");
            JSONObject about = new JSONObject();
            for (String k : ABOUT) if (plan.has(k)) about.put(k, plan.get(k));
            about.put("asked", asked || (was != null && was.optBoolean("asked")));
            store.write("about.json", about);
        }
        if (store.read("plan.json") == null) throw new IOException("There is no plan for that chapter");
        new File(store.dir, "failed.json").delete();
        List<JSONObject> items = list();
        boolean wasAsked = false;
        for (int i = items.size() - 1; i >= 0; i--) {
            if (!same(items.get(i), b, c)) continue;
            wasAsked = !items.get(i).optBoolean("auto");
            items.remove(i);
        }
        if (!isDone(store)) {
            JSONObject it = new JSONObject().put("book", b).put("chapter", c).put("auto", !asked && !wasAsked);
            int at = items.size();
            if (asked) for (at = 0; at < items.size() && !items.get(at).optBoolean("auto"); ) at++;
            items.add(at, it);
        }
        saveList(items);
        if (asked) prefs().edit().remove("snooze").apply();
    }

    static boolean isDone(ChapterStore store) {
        return new File(store.dir, "done.json").isFile();
    }

    /** Takes a chapter off the list and removes what was prepared. */
    void remove(String book, String chapter) {
        String b = ChapterStore.safe(book);
        String c = ChapterStore.safe(chapter);
        Status s = now;
        if (s != null && s.book.equals(b) && s.chapter.equals(c)) stopAndWait("removed");
        synchronized (this) {
            List<JSONObject> items = list();
            items.removeIf((it) -> same(it, b, c));
            saveList(items);
        }
        ChapterStore.delete(ChapterStore.dir(context, b, c));
    }

    /** Removes everything prepared (for one book, or all of them with book ""). */
    void removeAll(String book) {
        String b = book == null || book.isEmpty() ? "" : ChapterStore.safe(book);
        Status s = now;
        if (s != null && (b.isEmpty() || s.book.equals(b))) stopAndWait("removed");
        synchronized (this) {
            List<JSONObject> items = list();
            items.removeIf((it) -> b.isEmpty() || it.optString("book").equals(b));
            saveList(items);
        }
        File[] books = ChapterStore.base(context).listFiles(File::isDirectory);
        for (File d : books == null ? new File[0] : books) {
            if (!b.isEmpty() && !d.getName().equals(b)) continue;
            File[] chapters = d.listFiles(File::isDirectory);
            for (File ch : chapters == null ? new File[0] : chapters) ChapterStore.delete(ch);
        }
    }

    // Plugged in; or Android says so, by having started the job that waits for it (its own notion of charging comes a
    // little before or after the battery's, and a job that finds nothing to do isn't started again).
    private boolean charging() {
        return ChapterJob.isRunning() || Phone.charging(context);
    }

    /** The next chapter that may be prepared now, or null. */
    private JSONObject next() {
        if (VoicePacks.installedVersion(context, NaturalVoice.PACK) == null) return null;
        boolean charging = charging();
        int level = Phone.batteryLevel(context);
        for (JSONObject it : list()) {
            if (why(it, charging, level) == null) return it;
        }
        return null;
    }

    // why a chapter has to wait: null when it can go on
    private String why(JSONObject it, boolean charging, int level) {
        if (!it.optBoolean("auto")) return charging || level > 10 ? null : "battery";
        String mode = mode();
        if ("tap".equals(mode)) return "tap";
        if (System.currentTimeMillis() < prefs().getLong("snooze", 0)) return "snooze";
        if (charging) return null;
        return "any".equals(mode) && level > 25 ? null : "charging";
    }

    /** Whether there is anything to do right now. */
    boolean hasWork() {
        return next() != null;
    }

    /** Whether there is anything left to do once the phone is charging. */
    boolean hasWorkForCharging() {
        if (VoicePacks.installedVersion(context, NaturalVoice.PACK) == null) return false;
        for (JSONObject it : list()) if (why(it, true, 100) == null) return true;
        return false;
    }

    /** The reader stopped it: chapters that weren't asked for wait for another day. */
    void snooze() {
        prefs().edit().putLong("snooze", System.currentTimeMillis() + 10 * 3600000L).apply();
        synchronized (this) {
            List<JSONObject> items = list();
            try {
                for (JSONObject it : items) it.put("auto", true);
            } catch (JSONException ignored) {}
            saveList(items);
        }
    }

    // ---- running ----------------------------------------------------------------------------------------

    /** How far it is; null when it does nothing, and from the moment it is told to stop. */
    Status status() {
        return stopping ? null : now;
    }

    /** Whether it is at work, and wasn't told to stop. */
    synchronized boolean working() {
        return thread != null && !stopping;
    }

    /** Whether it still needs the voice or the speaker model: told to stop, it finishes the line it is making. */
    synchronized boolean running() {
        return thread != null;
    }

    String takeReady() {
        String r = lastReady;
        lastReady = "";
        return r;
    }

    void watch(Watcher w) {
        if (!watchers.contains(w)) watchers.add(w);
    }

    void unwatch(Watcher w) {
        watchers.remove(w);
    }

    private void tell(boolean idle, boolean force) {
        long t = System.currentTimeMillis();
        if (!idle && !force && t - told < 700) return;
        told = t;
        for (Watcher w : watchers) w.chapters(idle);
    }

    /** Starts working through the list (when it isn't already), also right after a stop. */
    synchronized void start() {
        stopping = false;
        if (thread != null) {
            again = true; // it may be on its way out: it looks at this before it goes
            return;
        }
        thread = new Thread(this::work, "bookden-chapters");
        thread.start();
    }

    /**
     * Stops after the line being made (or at once, while the speaker model works). What is made stays. For everyone who
     * looks it has stopped now: a long line can take some seconds.
     */
    void stop(String why) {
        synchronized (this) {
            if (thread == null) return;
            stopWhy = why;
            stopping = true;
            again = false;
        }
        SpeakerModel.get(context).cancel();
        tell(true, true);
    }

    /** Stops, and waits until it has. */
    private void stopAndWait(String why) {
        Thread t;
        synchronized (this) {
            t = thread;
        }
        stop(why);
        if (t == null || t == Thread.currentThread()) return;
        try {
            t.join(30000);
        } catch (InterruptedException ignored) {}
    }

    private void work() {
        while (true) {
            for (JSONObject it; !stopping && (it = next()) != null; ) {
                try {
                    prepare(it);
                } catch (Stopped e) {
                    Log.i(TAG, "stopped: " + e.getMessage());
                    break;
                } catch (Throwable e) {
                    Log.e(TAG, "couldn't prepare " + it, e);
                    failed(it, e);
                }
            }
            now = null;
            synchronized (this) {
                if (!again) {
                    thread = null;
                    break;
                }
                again = false;
            }
        }
        // the notification goes at once; only then the memory, which may have to wait for a question of the page's own
        // (someone is listening to this book)
        tell(true, true);
        if (!running()) SpeakerModel.get(context).unload();
        if (!running() && !FolioNativePlugin.readerOpen) NaturalVoice.get(context).unload();
    }

    // a chapter that can't be prepared doesn't hold up the rest
    private synchronized void failed(JSONObject it, Throwable e) {
        String b = it.optString("book");
        String c = it.optString("chapter");
        List<JSONObject> items = list();
        items.removeIf((x) -> same(x, b, c));
        saveList(items);
        try {
            ChapterStore.get(context, b, c).write("failed.json", new JSONObject().put("why", String.valueOf(e.getMessage() == null ? e : e.getMessage())));
        } catch (Exception ignored) {}
    }

    // between two steps: stop when asked or when the phone was unplugged, wait while it is too hot
    private void pause(JSONObject it, Status s) throws Stopped {
        while (true) {
            if (stopping) throw new Stopped(stopWhy);
            String why = why(it, charging(), Phone.batteryLevel(context));
            if (why != null) throw new Stopped(why); // unplugged, or the battery is low
            if (!Phone.hot(context)) {
                s.wait = "";
                return;
            }
            if (s.wait.isEmpty()) {
                s.wait = "heat";
                tell(false, true);
            }
            try {
                Thread.sleep(2000);
            } catch (InterruptedException ignored) {}
        }
    }

    private void prepare(JSONObject it) throws Exception {
        String b = it.getString("book");
        String c = it.getString("chapter");
        ChapterStore store = ChapterStore.get(context, b, c);
        JSONObject plan = store.read("plan.json");
        if (plan == null) throw new IOException("There is no plan");
        Status s = new Status(b, c, plan.optString("title"), plan.optString("name"), it.optBoolean("auto"));
        now = s;
        tell(false, true);

        NaturalVoice voice = NaturalVoice.get(context);
        JSONArray lines = plan.getJSONArray("lines");
        JSONArray asks = plan.optJSONArray("asks");
        if (asks == null) asks = new JSONArray();
        SpeakerModel model = SpeakerModel.get(context);
        JSONObject answers = store.read("answers.json");
        if (answers == null) answers = new JSONObject();

        // how long each part should take, for the progress and the time left
        float work = Phone.voiceWork(context) > 0 ? Phone.voiceWork(context) : 0.6f;
        double perChar = 1000 / 17.0 * work; // ms of work for a character
        long chars = 0;
        for (int i = 0; i < lines.length(); i++) if (!lines.getJSONObject(i).has("x")) chars += lines.getJSONObject(i).getString("s").length();
        boolean useModel = plan.optBoolean("model") && model.installed();
        double[] askMs = new double[asks.length()];
        double askAll = 0;
        for (int i = 0; useModel && i < asks.length(); i++) {
            JSONObject a = asks.getJSONObject(i);
            askMs[i] = Phone.modelMs(context, a.getString("prompt").length(), a.getJSONArray("lines").length());
            askAll += askMs[i];
        }
        double all = askAll + chars * perChar;

        // 1. who speaks: the model, over the whole chapter
        double done = 0;
        if (useModel && answers.length() < asks.length()) {
            s.phase = "speakers";
            if (!voice.busy() && !FolioNativePlugin.readerOpen) voice.unload(); // room for the model
            for (int i = 0; i < asks.length(); i++) {
                String key = String.valueOf(i);
                if (!answers.has(key)) {
                    s.part = done / all;
                    s.leftMs = (long) (all - done);
                    tell(false, false);
                    pause(it, s);
                    JSONObject a = asks.getJSONObject(i);
                    String text = "";
                    try {
                        text = model.run(a.getString("prompt"), a.getString("grammar"), a.getInt("max"), Phone.workThreads(), () -> stopping).text;
                    } catch (IllegalStateException e) {
                        if (stopping) throw new Stopped(stopWhy);
                        if ("cancelled".equals(e.getMessage())) { // told to stop, and to go on before it had: asked again
                            i--;
                            continue;
                        }
                        Log.w(TAG, "speaker model: " + e.getMessage()); // the words' own answer stands for these lines
                    }
                    answers.put(key, text);
                    store.write("answers.json", answers);
                }
                done += askMs[i];
            }
            model.unload(); // and room for the voice
        }

        // 2. a voice for each line
        Settled settled = settle(plan, answers);
        store.write("lines.json", settled.json);
        store.keepOnly(settled.ids);

        // 3. the sound, from where the reader is to the end, then the part before
        s.phase = "voice";
        done = askAll;
        String accent = plan.optString("accent", "us");
        int first = Math.max(0, Math.min(lines.length() - 1, plan.optInt("start")));
        for (int k = 0; k < lines.length(); k++) {
            int i = (first + k) % lines.length();
            JSONObject l = lines.getJSONObject(i);
            if (l.has("x")) continue; // not for this voice (Arabic, …): the phone's own reads it
            String id = l.getString("h") + "." + settled.voices[i];
            String text = l.getString("s");
            if (store.find(id) == null) {
                s.part = done / all;
                s.leftMs = (long) ((all - done) / perChar * 1000 / 17.0 * (Phone.voiceWork(context) > 0 ? Phone.voiceWork(context) : 0.6f));
                tell(false, false);
                pause(it, s);
                store.add(id, voice.makeForChapter(text, settled.voices[i], accent));
            }
            done += text.length() * perChar;
        }
        store.close();
        store.write("done.json", new JSONObject().put("at", System.currentTimeMillis()));
        s.part = 1;
        s.leftMs = 0;
        lastReady = b + "/" + c;
        synchronized (this) {
            List<JSONObject> items = list();
            items.removeIf((x) -> same(x, b, c));
            saveList(items);
        }
        if (SpeechCodec.trouble != null) Log.w(TAG, "sound kept without loss: " + SpeechCodec.trouble);
        tell(false, true);
    }

    // ---- who says each line ---------------------------------------------------------------------------------

    static final class Settled {
        int[] voices; // for each line
        final Set<String> ids = new HashSet<>(); // the sounds the chapter needs
        JSONObject json; // { v: [the voice of each line], w: [who says it, or ""], named: lines the model named }
    }

    /**
     * Puts the model's answers into the plan. plan: { narrator, voices: { name: voice }, genders: { name: "m" | "f" },
     * segs: [{ v, w }] (each piece of speech, with the voice and the name the words alone give it), lines: [{ q (its
     * piece of speech, or -1), h, … }], asks: [{ lines: [{ q, g }] }] }. An answer is taken when it names someone,
     * and someone of the right gender where the words say "he" or "she". (speakers-llm.js applyAnswer does the same.)
     */
    static Settled settle(JSONObject plan, JSONObject answers) throws JSONException {
        JSONArray segs = plan.optJSONArray("segs");
        int n = segs == null ? 0 : segs.length();
        int[] v = new int[n];
        String[] w = new String[n];
        for (int i = 0; i < n; i++) {
            v[i] = segs.getJSONObject(i).getInt("v");
            w[i] = segs.getJSONObject(i).optString("w");
        }
        JSONObject voices = plan.optJSONObject("voices");
        JSONObject genders = plan.optJSONObject("genders");
        JSONArray asks = plan.optJSONArray("asks");
        int named = 0;
        for (int i = 0; asks != null && voices != null && answers != null && i < asks.length(); i++) {
            JSONObject got;
            try {
                got = new JSONObject(answers.optString(String.valueOf(i), "{}"));
            } catch (JSONException e) {
                continue; // cut short
            }
            JSONArray of = asks.getJSONObject(i).getJSONArray("lines");
            for (int k = 0; k < of.length(); k++) {
                JSONObject line = of.optJSONObject(k);
                String name = got.optString(String.valueOf(k + 1));
                if (line == null || name.isEmpty() || !voices.has(name)) continue;
                String want = line.optString("g");
                String is = genders == null ? "" : genders.optString(name);
                if (!want.isEmpty() && !is.isEmpty() && !want.equals(is)) continue;
                int q = line.getInt("q");
                v[q] = voices.getInt(name);
                w[q] = name;
                named++;
            }
        }
        Settled out = new Settled();
        JSONArray lines = plan.getJSONArray("lines");
        out.voices = new int[lines.length()];
        JSONArray lv = new JSONArray();
        JSONArray lw = new JSONArray();
        int narrator = plan.getInt("narrator");
        for (int i = 0; i < lines.length(); i++) {
            JSONObject l = lines.getJSONObject(i);
            int q = l.optInt("q", -1);
            out.voices[i] = q >= 0 && q < n ? v[q] : narrator;
            lv.put(out.voices[i]);
            lw.put(q >= 0 && q < n ? w[q] : "");
            if (!l.has("x")) out.ids.add(l.getString("h") + "." + out.voices[i]);
        }
        out.json = new JSONObject().put("v", lv).put("w", lw).put("named", named);
        return out;
    }

    // ---- for the screens --------------------------------------------------------------------------------------

    /** Everything prepared or waiting (of one book, or all): what the chapter screens show. */
    JSONObject describe(String book) throws JSONException {
        String only = book == null || book.isEmpty() ? "" : ChapterStore.safe(book);
        List<JSONObject> waiting = list();
        Status s = status();
        JSONArray out = new JSONArray();
        long bytes = 0;
        File[] books = ChapterStore.base(context).listFiles(File::isDirectory);
        for (File d : books == null ? new File[0] : books) {
            File[] chapters = d.listFiles(File::isDirectory);
            for (File ch : chapters == null ? new File[0] : chapters) {
                long size = VoicePacks.treeSize(ch);
                bytes += size;
                if (!only.isEmpty() && !d.getName().equals(only)) continue;
                ChapterStore store = ChapterStore.get(ch);
                JSONObject about = store.read("about.json");
                if (about == null) continue;
                JSONObject o = new JSONObject();
                for (String k : ABOUT) if (about.has(k)) o.put(k, about.get(k));
                o.put("asked", about.optBoolean("asked"));
                String state = isDone(store) ? "ready" : new File(ch, "failed.json").isFile() ? "failed" : "waiting";
                int place = -1;
                for (int i = 0; i < waiting.size(); i++) if (same(waiting.get(i), d.getName(), ch.getName())) place = i;
                if ("waiting".equals(state) && place < 0) state = "partial";
                boolean current = s != null && s.book.equals(d.getName()) && s.chapter.equals(ch.getName());
                if (current) state = "working";
                o.put("book", d.getName()).put("chapter", ch.getName()).put("state", state).put("bytes", size)
                    .put("made", store.count()).put("audioMs", store.audioMs()).put("settled", new File(ch, "lines.json").isFile())
                    .put("place", place).put("auto", place >= 0 && waiting.get(place).optBoolean("auto"));
                if (place >= 0 && !current) {
                    String why = why(waiting.get(place), charging(), Phone.batteryLevel(context));
                    if (why != null) o.put("why", why);
                }
                if ("failed".equals(state)) o.put("why", store.read("failed.json") == null ? "" : store.read("failed.json").optString("why"));
                out.put(o);
            }
        }
        JSONObject r = new JSONObject().put("chapters", out).put("bytes", bytes).put("mode", mode()).put("running", working())
            .put("charging", Phone.charging(context)).put("work", Phone.voiceWork(context))
            .put("askMs", Phone.modelMs(context, 1000, 0)).put("lineMs", Phone.modelMs(context, 0, 1));
        if (s != null) {
            r.put("now", new JSONObject().put("book", s.book).put("chapter", s.chapter).put("phase", s.phase).put("part", s.part)
                .put("leftMs", s.leftMs).put("wait", s.wait).put("auto", s.auto));
        }
        return r;
    }
}
