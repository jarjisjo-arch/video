package com.bookden.reader;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.util.Log;
import com.bookden.who.WhoSpeaks;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Prepares chapters to listen to, with no need of Bookden's screen: first the AI reads the whole chapter and works out
 * who says each line, then everyone who speaks gets a voice and every line is made into sound and kept. The two never
 * run together, so each has the phone's processor to itself. It runs inside ChapterService (a notification with its
 * progress) or ChapterJob (Android starts it when the phone is charging).
 *
 * What to prepare is a list kept on the phone: chapters and pages the reader asked for (pages that go across chapters come
 * as several pieces with the same "order"), then the ones that come next in the
 * book being listened to. Those are prepared by themselves while the phone charges, at any time, or not at all
 * (mode: "charging", "any", "tap").
 */
final class ChapterWorker {

    private static final String TAG = "BookdenChapters";
    static final int PLAN = 2; // the plans this can work through (PLAN_VERSION in folio/js/reader/chapters.js)
    private static final String[] ABOUT = {"title", "name", "from", "to", "narrator", "characters", "count", "chars", "version", "model", "key", "voicesKey", "order"};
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
        } else if (plan != null && asked && s != null && s.auto) {
            stopAndWait("asked"); // what the reader asks for doesn't wait for what is prepared by itself, which goes on after it
        }
        putNow(store, b, c, plan, asked);
    }

    private synchronized void putNow(ChapterStore store, String b, String c, JSONObject plan, boolean asked) throws IOException, JSONException {
        if (plan != null) {
            JSONObject old = store.read("plan.json");
            if (old == null || !old.optString("key").equals(plan.optString("key"))) {
                new File(store.dir, "lines.json").delete();
                new File(store.dir, "done.json").delete();
                store.write("plan.json", plan);
                // nothing (more) for the AI to read: who says what is settled now, and lines made for an earlier plan can
                // be heard straight away
                if (toRead(plan, store).isEmpty()) settleNow(b, store, plan);
            }
            // the few facts the screens show, without reading the whole plan each time
            JSONObject was = store.read("about.json");
            JSONObject about = new JSONObject();
            for (String k : ABOUT) if (plan.has(k)) about.put(k, plan.get(k));
            about.put("asked", asked || (was != null && was.optBoolean("asked")));
            store.write("about.json", about);
        } else if (asked) {
            // prepared by itself before, and now asked for: it stays until it has been heard
            JSONObject about = store.read("about.json");
            if (about != null && !about.optBoolean("asked")) store.write("about.json", about.put("asked", true));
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
            String order = plan == null ? "" : plan.optString("order");
            if (!order.isEmpty()) it.put("order", order);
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

    // ---- the book's characters ---------------------------------------------------------------------------

    private File castFile(String book) {
        return new File(new File(ChapterStore.base(context), book), "cast.json");
    }

    /**
     * A book's characters and their voices, { name: { v, g, n, ai (how much the AI has heard them say), … } }. from: as
     * Bookden's page has them, or null. Whoever turned out to speak in a chapter prepared since is added to them, and what
     * comes of it is kept here and returned: page and phone give everyone the same voice.
     */
    synchronized JSONObject cast(String book, JSONObject from) throws IOException, JSONException {
        File f = castFile(ChapterStore.safe(book));
        JSONObject here = ChapterStore.readJson(f);
        if (from == null) return here == null ? new JSONObject() : here;
        for (Iterator<String> it = here == null ? null : here.keys(); it != null && it.hasNext(); ) {
            String name = it.next();
            JSONObject a = here.getJSONObject(name);
            JSONObject b = from.optJSONObject(name);
            if (b == null) from.put(name, a);
            else if (a.has("ai") && !b.has("ai") && !b.optBoolean("fixed")) for (String k : new String[] {"ai", "ag", "v"}) if (a.has(k)) b.put(k, a.get(k));
        }
        f.getParentFile().mkdirs();
        ChapterStore.writeJson(f, from);
        return from;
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
            VoicePacks.deleteTree(d);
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
        JSONObject about = ChapterStore.get(context, it.optString("book"), it.optString("chapter")).read("about.json");
        if (about == null || about.optInt("version") != PLAN) return "old"; // planned by an older Bookden: it is planned again when the book is opened
        if (about.optBoolean("model") && !SpeakerModel.get(context).installed()) return "ai"; // still to be downloaded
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

    /** Whether it still needs the voice or the AI: told to stop, it finishes the line it is making. */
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
        Thread t = new Thread(this::work, "bookden-chapters");
        thread = t;
        t.start();
        Thread clock = new Thread(() -> watchClock(t), "bookden-chapters-clock");
        clock.setDaemon(true);
        clock.start();
    }

    /**
     * Stops after the line being made (or at once, while the AI reads). What is made stays. For everyone who looks it has
     * stopped now: a long line can take some seconds.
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

    // Notices when the phone has put the work to sleep: a look every few seconds that comes much too late. (Many phones do
    // that some time after the screen goes off, notification or not; Settings says so, and what helps.)
    private void watchClock(Thread work) {
        final long every = 5000;
        for (long t = SystemClock.elapsedRealtime(); work.isAlive(); ) {
            try {
                work.join(every);
            } catch (InterruptedException e) {
                return;
            }
            long now = SystemClock.elapsedRealtime();
            if (now - t > every + 60000) noteStall(now - t - every);
            t = now;
        }
    }

    private void noteStall(long ms) {
        Log.i(TAG, "the phone stopped the work for " + ms / 1000 + " s");
        long now = System.currentTimeMillis();
        prefs().edit().putLong("stalled", stalledMs() + ms).putLong("stalledAt", now).apply();
    }

    /** How long the phone has kept the work stopped (ms), as of the last day it did. */
    private long stalledMs() {
        return System.currentTimeMillis() - prefs().getLong("stalledAt", 0) < 24 * 3600000L ? prefs().getLong("stalled", 0) : 0;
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
        JSONObject about = store.read("about.json"); // (the same plan may have come again under another name)
        Status s = new Status(b, c, plan.optString("title"), (about == null ? plan : about).optString("name"), it.optBoolean("auto"));
        now = s;
        tell(false, true);

        NaturalVoice voice = NaturalVoice.get(context);
        JSONArray lines = plan.getJSONArray("lines");
        SpeakerModel model = SpeakerModel.get(context);

        // how long each part should take, for the progress and the time left
        double perChar = 1000 / 17.0 * voiceWork(); // ms of work for a character
        long chars = 0;
        for (int i = 0; i < lines.length(); i++) if (!lines.getJSONObject(i).has("x")) chars += lines.getJSONObject(i).getString("s").length();
        List<JSONObject> passages = model.installed() ? toRead(plan, store) : new ArrayList<>();
        double reading = 0; // ms, for the AI to read them
        for (JSONObject w : passages) reading += Phone.modelMs(context, w.getString("t").length());
        double all = reading + chars * perChar;

        // 1. who speaks: the AI reads the whole chapter
        double done = 0;
        if (!passages.isEmpty()) {
            s.phase = "speakers";
            if (!voice.busy() && !FolioNativePlugin.readerOpen) voice.unload(); // room for it
            for (JSONObject w : passages) {
                double takes = Phone.modelMs(context, w.getString("t").length());
                s.part = done / all;
                s.leftMs = (long) (all - done);
                tell(false, false);
                while (true) {
                    pause(it, s);
                    try {
                        model.read(store, w.getString("k"), w.toString(), () -> stopping);
                        break;
                    } catch (IllegalStateException e) {
                        if (stopping) throw new Stopped(stopWhy);
                        if ("cancelled".equals(e.getMessage())) continue; // told to stop, and to go on before it had: asked again
                        Log.w(TAG, "who speaks: " + e.getMessage()); // the words' own answer stands for these lines
                        break;
                    }
                }
                done += takes;
            }
            model.unload(); // and room for the voice
        }

        // 2. a voice for each line
        Settled settled = settleNow(b, store, plan);
        store.keepOnly(settled.ids);
        done = reading;

        // 3. the sound, from where the reader is to the end, then the part before
        s.phase = "voice";
        String accent = plan.optString("accent", "us");
        List<ChapterStore> others = store.others();
        int made = 0;
        int borrowed = 0;
        int first = Math.max(0, Math.min(lines.length() - 1, plan.optInt("start")));
        for (int k = 0; k < lines.length(); k++) {
            int i = (first + k) % lines.length();
            JSONObject l = lines.getJSONObject(i);
            if (l.has("x")) continue; // not for this voice (Arabic, …): the phone's own reads it
            String id = l.getString("h") + "." + settled.voices[i];
            String text = l.getString("s");
            if (store.find(id) == null) {
                s.part = done / all;
                s.leftMs = (long) ((all - done) / perChar * 1000 / 17.0 * voiceWork());
                tell(false, false);
                pause(it, s);
                if (store.borrow(id, others)) borrowed++;
                else {
                    store.add(id, voice.makeForChapter(text, settled.voices[i], accent));
                    made++;
                }
            }
            done += text.length() * perChar;
        }
        Log.i(TAG, c + " is ready: " + made + " lines made, " + borrowed + " taken from other parts of the book");
        store.close();
        store.write("done.json", new JSONObject().put("at", System.currentTimeMillis()));
        s.part = 1;
        s.leftMs = 0;
        synchronized (this) {
            List<JSONObject> items = list();
            items.removeIf((x) -> same(x, b, c));
            saveList(items);
            // pages the reader chose are ready when all of their pieces are
            String order = it.optString("order");
            boolean more = false;
            for (JSONObject x : items) more |= !order.isEmpty() && x.optString("book").equals(b) && x.optString("order").equals(order);
            if (!more) lastReady = b + "/" + c;
        }
        if (SpeechCodec.trouble != null) Log.w(TAG, "sound kept without loss: " + SpeechCodec.trouble);
        tell(false, true);
    }

    private float voiceWork() {
        float work = Phone.voiceWork(context);
        return work > 0 ? work : 0.6f;
    }

    // ---- who says each line ---------------------------------------------------------------------------------

    /** The chapter's passages the AI hasn't read yet. */
    private static List<JSONObject> toRead(JSONObject plan, ChapterStore store) throws JSONException {
        List<JSONObject> out = new ArrayList<>();
        JSONObject who = plan.optJSONObject("who");
        JSONArray windows = who == null ? null : who.optJSONArray("windows");
        JSONObject answers = store.read("answers.json");
        for (int i = 0; windows != null && i < windows.length(); i++) {
            JSONObject w = windows.getJSONObject(i);
            if (answers == null || !answers.has(w.getString("k"))) out.add(w);
        }
        return out;
    }

    /** What the AI makes of the chapter as a whole, from its answers for the passages; null without any. */
    private static JSONObject decide(JSONObject plan, ChapterStore store) throws JSONException {
        JSONObject who = plan.optJSONObject("who");
        JSONObject answers = store.read("answers.json");
        if (who == null || answers == null || !WhoSpeaks.available()) return null;
        JSONArray windows = who.getJSONArray("windows");
        JSONArray given = new JSONArray();
        for (int i = 0; i < windows.length(); i++) {
            String a = answers.optString(windows.getJSONObject(i).getString("k"));
            if (!a.isEmpty()) given.put(new JSONObject(a));
        }
        if (given.length() == 0) return null;
        JSONObject q = new JSONObject().put("people", who.getJSONArray("people")).put("turns", who.getJSONArray("turns")).put("answers", given);
        return new JSONObject(WhoSpeaks.decide(q.toString()));
    }

    // who says what, as far as it is known, and a voice for each line; the book's characters gain the ones who speak
    private synchronized Settled settleNow(String book, ChapterStore store, JSONObject plan) throws IOException, JSONException {
        JSONObject cast = cast(book, null);
        String before = cast.toString();
        JSONObject decision = null;
        try {
            decision = decide(plan, store);
        } catch (IllegalStateException | JSONException e) {
            Log.w(TAG, "who speaks", e);
        }
        Settled settled = settle(plan, decision, cast);
        if (!cast.toString().equals(before)) cast(book, cast);
        store.write("lines.json", settled.json);
        return settled;
    }

    static final class Settled {
        int[] voices; // for each line
        final Set<String> ids = new HashSet<>(); // the sounds the chapter needs
        JSONObject json; // { v: [the voice of each line], w: [who says it, or ""], named: pieces of speech the AI gave to someone }
    }

    /**
     * A voice for each line. plan: { narrator, pools: { m: [voices], f: [voices] }, segs: [{ v, w }] (each piece of
     * speech, with the voice and the name the words alone give it), lines: [{ q (its piece of speech, or -1), h, … }],
     * who: { people: [{ n, d, r }], segs: [which piece of the plan's each piece it was asked about is], … } }.
     * decision: what the AI made of it (bookden_who_decide), or null: then the words' own answer stands.
     */
    static Settled settle(JSONObject plan, JSONObject decision, JSONObject cast) throws JSONException {
        JSONArray segs = plan.optJSONArray("segs");
        int n = segs == null ? 0 : segs.length();
        int[] v = new int[n];
        String[] w = new String[n];
        for (int i = 0; i < n; i++) {
            v[i] = segs.getJSONObject(i).getInt("v");
            w[i] = segs.getJSONObject(i).optString("w");
        }
        int narrator = plan.getInt("narrator");
        int named = 0;
        JSONObject who = plan.optJSONObject("who");
        if (who != null && decision != null) {
            JSONArray people = who.getJSONArray("people");
            JSONArray of = who.getJSONArray("segs");
            JSONArray says = decision.getJSONArray("who");
            int[] voice = voices(people, decision, plan.getJSONObject("pools"), narrator, cast, new JSONObject());
            for (int i = 0; i < says.length(); i++) {
                int p = says.getInt(i);
                int at = of.getInt(i);
                if (p < 0 || at < 0) continue;
                String name = people.getJSONObject(p).getString("n");
                v[at] = voice[p];
                w[at] = name.startsWith("#") ? "" : name;
                named++;
            }
        }
        Settled out = new Settled();
        JSONArray lines = plan.getJSONArray("lines");
        out.voices = new int[lines.length()];
        JSONArray lv = new JSONArray();
        JSONArray lw = new JSONArray();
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

    /**
     * A voice for each of the people named in a chapter: the ones who speak in it, as the AI has it (decision, see
     * bookden_who_decide). Whoever has a voice keeps it, unless it turns out to be a man's for a woman or the other way
     * round (and the reader didn't choose it), or was only a guess from the words and somebody else's now. The others
     * choose in the order of how much they say: a voice nobody in the book has, or else one that isn't heard in this
     * chapter, from whoever says least. Someone without a name ("the girl") chooses from the end of the list.
     * cast (the book's characters) and nameless ({ "the girl": her voice }) gain the ones who speak.
     */
    static int[] voices(JSONArray people, JSONObject decision, JSONObject pools, int narrator, JSONObject cast, JSONObject nameless) throws JSONException {
        JSONArray says = decision.getJSONArray("who");
        JSONArray genders = decision.getJSONArray("g");
        int[] out = new int[people.length()];
        int[] lines = new int[out.length];
        String[] g = new String[out.length];
        for (int i = 0; i < says.length(); i++) if (says.getInt(i) >= 0) lines[says.getInt(i)]++;
        Arrays.fill(out, narrator); // (whoever tells the story, when they speak in it)
        Map<Integer, Integer> used = new HashMap<>(); // voice -> how much is said with it in the book
        for (Iterator<String> it = cast.keys(); it.hasNext(); ) {
            JSONObject c = cast.optJSONObject(it.next());
            if (c != null && c.has("v") && (c.has("ai") || c.optBoolean("fixed"))) used.merge(c.getInt("v"), 1 + c.optInt("ai"), Integer::sum);
        }
        Set<Integer> here = new HashSet<>();
        List<Integer> others = new ArrayList<>();
        for (int p = 0; p < out.length; p++) {
            JSONObject x = people.getJSONObject(p);
            String name = x.getString("n");
            if (lines[p] == 0 || name.startsWith("#")) continue;
            boolean role = x.optInt("r") != 0;
            JSONObject c = role ? null : cast.optJSONObject(name);
            g[p] = genders.optString(p);
            // what the AI made of a man or woman it has heard say more than here stands
            if (c != null && c.has("ag") && c.optInt("ai") > lines[p] && x.optString("g").isEmpty()) g[p] = c.getString("ag");
            int v = role ? nameless.optInt(name, -1) : c == null ? -1 : c.optInt("v", -1);
            boolean fits = g[p].isEmpty() || has(pools.getJSONArray(g[p]), v);
            boolean own = role ? !here.contains(v) : c != null && (c.has("ai") || !used.containsKey(v) && !here.contains(v));
            if (v >= 0 && v != narrator && (fits && own || c != null && c.optBoolean("fixed"))) {
                out[p] = v;
                here.add(v);
            } else others.add(p);
        }
        others.sort((a, b) -> lines[b] - lines[a]);
        for (int p : others) {
            JSONObject x = people.getJSONObject(p);
            JSONArray pool = pools.getJSONArray(g[p].isEmpty() ? x.optString("d", "m") : g[p]);
            long least = Long.MAX_VALUE;
            for (int k = 0; k < pool.length(); k++) {
                int v = pool.getInt(x.optInt("r") != 0 ? pool.length() - 1 - k : k);
                long cost = (here.contains(v) ? 1000000000L : 0) + (used.containsKey(v) ? used.get(v) : 0);
                if (cost >= least) continue;
                least = cost;
                out[p] = v;
            }
            here.add(out[p]);
            if (x.optInt("r") == 0) used.merge(out[p], 1 + lines[p], Integer::sum);
        }
        for (int p = 0; p < out.length; p++) {
            JSONObject x = people.getJSONObject(p);
            String name = x.getString("n");
            if (lines[p] == 0 || name.startsWith("#")) continue;
            if (x.optInt("r") != 0) {
                nameless.put(name, out[p]);
                continue;
            }
            JSONObject c = cast.optJSONObject(name);
            if (c == null) cast.put(name, c = new JSONObject());
            c.put("v", out[p]).put("ai", Math.max(c.optInt("ai"), lines[p]));
            if (!g[p].isEmpty()) c.put("ag", g[p]);
        }
        return out;
    }

    private static boolean has(JSONArray a, int v) {
        for (int i = 0; a != null && i < a.length(); i++) if (a.optInt(i) == v) return true;
        return false;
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
            .put("readMs", Phone.modelMs(context, 1000)).put("stalledMs", stalledMs());
        if (s != null) {
            r.put("now", new JSONObject().put("book", s.book).put("chapter", s.chapter).put("phase", s.phase).put("part", s.part)
                .put("leftMs", s.leftMs).put("wait", s.wait).put("auto", s.auto));
        }
        return r;
    }
}
