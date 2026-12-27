package com.bookden.reader;

import android.content.Context;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.RandomAccessFile;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The prepared chapters on the phone, and pages the reader chose, which are kept as chapters are. Each has a folder,
 * chapters/&lt;book&gt;/&lt;chapter&gt;/, with the plan Bookden's JavaScript made for it (plan.json: the lines, the passages
 * for the AI that works out who speaks), its answers as they come (answers.json), and the sound: sound.bin, one line after
 * another, and index.tsv, where each line is. The book's own folder has its characters and their voices (cast.json, see
 * ChapterWorker.cast).
 * Everything is written as it is made, so work cut short (the phone unplugged, Bookden closed) goes on from there.
 */
final class ChapterStore {

    private static final Map<String, ChapterStore> open = new HashMap<>();

    static File base(Context c) {
        File d = c.getExternalFilesDir("chapters");
        if (d == null) d = new File(c.getFilesDir(), "chapters");
        if (!d.isDirectory()) d.mkdirs();
        return d;
    }

    /** A name safe to use as a folder. */
    static String safe(String name) {
        String s = name == null ? "" : name.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9_-]", "");
        if (s.isEmpty()) throw new IllegalArgumentException("bad name");
        return s;
    }

    static File dir(Context c, String book, String chapter) {
        return new File(new File(base(c), safe(book)), safe(chapter));
    }

    static ChapterStore get(Context c, String book, String chapter) {
        return get(dir(c, book, chapter));
    }

    static synchronized ChapterStore get(File dir) {
        String key = dir.getPath();
        ChapterStore s = open.get(key);
        if (s == null) {
            s = new ChapterStore(dir);
            open.put(key, s);
        }
        return s;
    }

    static synchronized void delete(File dir) {
        ChapterStore s = open.remove(dir.getPath());
        if (s != null) s.close();
        VoicePacks.deleteTree(dir);
        File book = dir.getParentFile();
        String[] left = book == null ? null : book.list();
        if (left != null && left.length == 0) book.delete();
    }

    /** A line's sound in a prepared chapter, or null. Cheap: the index is kept in memory. */
    static Sound find(Context c, String book, String chapter, String id) {
        if (book == null || chapter == null || book.isEmpty() || chapter.isEmpty()) return null;
        try {
            File d = dir(c, book, chapter);
            return new File(d, "index.tsv").isFile() ? get(d).find(id) : null;
        } catch (Exception e) {
            return null;
        }
    }

    static boolean has(Context c, String book, String chapter, String id) {
        return find(c, book, chapter, id) != null;
    }

    // ---- one chapter --------------------------------------------------------------------------------

    /** Where a line's sound is, and how it is kept. */
    final class Sound {
        final long at;
        final int length;
        final int samples;
        final int from;
        final int to;
        final int codec;

        Sound(long at, int length, int samples, int from, int to, int codec) {
            this.at = at;
            this.length = length;
            this.samples = samples;
            this.from = from;
            this.to = to;
            this.codec = codec;
        }

        NaturalVoice.Clip load() throws Exception {
            byte[] data = new byte[length];
            try (RandomAccessFile f = new RandomAccessFile(new File(dir, "sound.bin"), "r")) {
                f.seek(at);
                f.readFully(data);
            }
            return new NaturalVoice.Clip(SpeechCodec.decode(data, codec, samples), from, to, 0, true);
        }
    }

    final File dir;
    private final Map<String, Sound> sounds = new LinkedHashMap<>();
    private long end; // of the sound known to be whole
    private long samples;
    private RandomAccessFile out;
    private Writer index;

    private ChapterStore(File dir) {
        this.dir = dir;
        File sound = new File(dir, "sound.bin");
        File idx = new File(dir, "index.tsv");
        long size = sound.length();
        if (!idx.isFile()) return;
        try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(idx), StandardCharsets.UTF_8))) {
            for (String line; (line = r.readLine()) != null; ) {
                String[] f = line.split("\t");
                if (f.length != 7) continue; // cut short while being written
                try {
                    Sound s = new Sound(Long.parseLong(f[1]), Integer.parseInt(f[2]), Integer.parseInt(f[3]), Integer.parseInt(f[4]), Integer.parseInt(f[5]), Integer.parseInt(f[6]));
                    if (s.length <= 0 || s.at + s.length > size) continue;
                    if (sounds.put(f[0], s) == null) samples += s.samples;
                    end = Math.max(end, s.at + s.length);
                } catch (NumberFormatException ignored) {}
            }
        } catch (IOException ignored) {}
    }

    synchronized Sound find(String id) {
        return sounds.get(id);
    }

    synchronized List<String> ids() {
        return new ArrayList<>(sounds.keySet());
    }

    synchronized int count() {
        return sounds.size();
    }

    /** How long its sound lasts (ms). */
    synchronized long audioMs() {
        return samples * 1000L / NaturalVoice.RATE;
    }

    /** Keeps a line's sound. It counts once its place in the index is written, after the sound itself. */
    synchronized void add(String id, NaturalVoice.Clip clip) throws IOException {
        if (sounds.containsKey(id)) return;
        SpeechCodec.Packed p = SpeechCodec.encode(clip.samples);
        append(id, p.data, clip.samples.length, clip.from, clip.to, p.codec);
    }

    /**
     * Keeps a copy of a line's sound from another part of the book that has it: pages the reader chose can be part of a
     * chapter that is prepared, and the other way round. False when none of them has it.
     */
    boolean borrow(String id, List<ChapterStore> others) throws IOException {
        for (ChapterStore o : others) {
            Sound s = o.find(id);
            if (s == null) continue;
            byte[] data = new byte[s.length];
            try (RandomAccessFile f = new RandomAccessFile(new File(o.dir, "sound.bin"), "r")) {
                f.seek(s.at);
                f.readFully(data);
            } catch (IOException e) {
                continue; // removed meanwhile
            }
            synchronized (this) {
                if (!sounds.containsKey(id)) append(id, data, s.samples, s.from, s.to, s.codec);
            }
            return true;
        }
        return false;
    }

    /** The other prepared parts of the same book that have any sound. */
    List<ChapterStore> others() {
        List<ChapterStore> out = new ArrayList<>();
        File[] all = dir.getParentFile().listFiles(File::isDirectory);
        for (File d : all == null ? new File[0] : all) if (!d.equals(dir) && new File(d, "index.tsv").isFile()) out.add(get(d));
        return out;
    }

    private void append(String id, byte[] data, int count, int from, int to, int codec) throws IOException {
        if (out == null) {
            dir.mkdirs();
            out = new RandomAccessFile(new File(dir, "sound.bin"), "rw");
            out.setLength(end); // anything after the last whole line was cut short
            out.seek(end);
            File idx = new File(dir, "index.tsv");
            boolean midLine = idx.length() > 0 && !endsWithNewline(idx);
            index = new OutputStreamWriter(new FileOutputStream(idx, true), StandardCharsets.UTF_8);
            if (midLine) index.write('\n');
        }
        out.write(data);
        Sound s = new Sound(end, data.length, count, from, to, codec);
        end += data.length;
        index.write(id + "\t" + s.at + "\t" + s.length + "\t" + s.samples + "\t" + s.from + "\t" + s.to + "\t" + s.codec + "\n");
        index.flush();
        sounds.put(id, s);
        samples += s.samples;
    }

    /** Drops the sounds a changed plan doesn't need any more, when they take up a good part of the space. */
    synchronized void keepOnly(java.util.Set<String> ids) throws IOException {
        long extra = 0;
        for (Map.Entry<String, Sound> e : sounds.entrySet()) if (!ids.contains(e.getKey())) extra += e.getValue().length;
        if (extra == 0 || extra * 4 < end) return;
        close();
        File sound = new File(dir, "sound.bin");
        File small = new File(dir, "sound.new");
        Map<String, Sound> kept = new LinkedHashMap<>();
        StringBuilder idx = new StringBuilder();
        long at = 0;
        long count = 0;
        try (RandomAccessFile in = new RandomAccessFile(sound, "r"); FileOutputStream o = new FileOutputStream(small)) {
            for (Map.Entry<String, Sound> e : sounds.entrySet()) {
                if (!ids.contains(e.getKey())) continue;
                Sound s = e.getValue();
                byte[] data = new byte[s.length];
                in.seek(s.at);
                in.readFully(data);
                o.write(data);
                Sound k = new Sound(at, s.length, s.samples, s.from, s.to, s.codec);
                kept.put(e.getKey(), k);
                idx.append(e.getKey()).append('\t').append(k.at).append('\t').append(k.length).append('\t').append(k.samples).append('\t').append(k.from).append('\t').append(k.to).append('\t').append(k.codec).append('\n');
                at += s.length;
                count += s.samples;
            }
        }
        // the index goes first: if this is cut short here, lines are made again rather than read from the wrong place
        File index0 = new File(dir, "index.tsv");
        index0.delete();
        sound.delete();
        if (!small.renameTo(sound)) throw new IOException("couldn't write the sound");
        try (FileOutputStream o = new FileOutputStream(index0)) {
            o.write(idx.toString().getBytes(StandardCharsets.UTF_8));
        }
        sounds.clear();
        sounds.putAll(kept);
        end = at;
        samples = count;
    }

    private static boolean endsWithNewline(File f) throws IOException {
        try (RandomAccessFile r = new RandomAccessFile(f, "r")) {
            r.seek(f.length() - 1);
            return r.read() == '\n';
        }
    }

    synchronized void close() {
        try {
            if (index != null) index.close();
        } catch (IOException ignored) {}
        try {
            if (out != null) out.close();
        } catch (IOException ignored) {}
        index = null;
        out = null;
    }

    long bytes() {
        return VoicePacks.treeSize(dir);
    }

    // ---- small files ---------------------------------------------------------------------------------

    /** Reads one of the chapter's JSON files; null when it isn't there (or was cut short). */
    JSONObject read(String name) {
        return readJson(new File(dir, name));
    }

    static JSONObject readJson(File f) {
        if (!f.isFile()) return null;
        try (FileInputStream in = new FileInputStream(f)) {
            byte[] b = new byte[(int) f.length()];
            int n = 0;
            for (int k; n < b.length && (k = in.read(b, n, b.length - n)) > 0; ) n += k;
            return new JSONObject(new String(b, 0, n, StandardCharsets.UTF_8));
        } catch (IOException | JSONException e) {
            return null;
        }
    }

    /** Writes one of the chapter's JSON files whole, or not at all. */
    void write(String name, JSONObject o) throws IOException {
        dir.mkdirs();
        writeJson(new File(dir, name), o);
    }

    static void writeJson(File f, JSONObject o) throws IOException {
        File tmp = new File(f.getPath() + ".tmp");
        try (FileOutputStream w = new FileOutputStream(tmp)) {
            w.write(o.toString().getBytes(StandardCharsets.UTF_8));
        }
        if (!tmp.renameTo(f)) {
            f.delete();
            if (!tmp.renameTo(f)) throw new IOException("couldn't write " + f.getName());
        }
    }
}
