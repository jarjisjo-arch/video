package com.bookden.reader;

import android.app.DownloadManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * The extra downloads behind Bookden's natural voice (the Kokoro voice, the small Qwen model that works
 * out who is speaking), fetched inside the app the first time a reader turns them on, the way a game
 * downloads its extra content. Android's download manager does the downloading (it carries on in the
 * background, shows its progress in a notification and can wait for Wi-Fi); then the file is checked
 * against its SHA-256 and unpacked into the app's own storage. Removing a pack frees the space.
 *
 * A pack is described by Bookden's JavaScript: { pack, url, bytes, sha256, version, kind: "zip" | "file", file }.
 */
final class VoicePacks {

    private static final String PREFS = "bookden-voice-packs";
    private static final ExecutorService installer = Executors.newSingleThreadExecutor((r) -> new Thread(r, "bookden-voice-install"));
    private static final Map<String, String> installing = new HashMap<>(); // pack -> "installing" | "failed:<why>"

    private VoicePacks() {}

    static String safe(String pack) {
        String s = pack == null ? "" : pack.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9_-]", "");
        if (s.isEmpty()) throw new IllegalArgumentException("bad pack name");
        return s;
    }

    static File base(Context c) {
        File d = c.getExternalFilesDir("voices");
        if (d == null) d = new File(c.getFilesDir(), "voices");
        if (!d.isDirectory()) d.mkdirs();
        return d;
    }

    static File dir(Context c, String pack) {
        return new File(base(c), safe(pack));
    }

    /** The installed version of a pack, or null. */
    static String installedVersion(Context c, String pack) {
        File mark = new File(dir(c, pack), ".installed");
        if (!mark.isFile()) return null;
        try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(mark), StandardCharsets.UTF_8))) {
            String v = r.readLine();
            return v == null ? "" : v.trim();
        } catch (Exception e) {
            return null;
        }
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static DownloadManager dm(Context c) {
        return (DownloadManager) c.getSystemService(Context.DOWNLOAD_SERVICE);
    }

    // ---- downloading -------------------------------------------------------------------------------

    /** Starts downloading a pack. wifiOnly: wait for Wi-Fi (or another network that isn't metered). */
    static void download(Context c, String pack, String url, String version, boolean wifiOnly, String title) {
        String p = safe(pack);
        cancel(c, p);
        if (!url.startsWith("https://")) throw new IllegalArgumentException("not an https address");
        File target = new File(downloadsDir(c), p + ".download");
        if (target.exists()) target.delete();
        DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url))
            .setTitle(title)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
            .setAllowedOverMetered(!wifiOnly)
            .setAllowedOverRoaming(false)
            .setDestinationInExternalFilesDir(c, "voice-downloads", p + ".download");
        long id = dm(c).enqueue(req);
        prefs(c).edit().putLong("id." + p, id).putString("version." + p, version).apply();
        synchronized (installing) {
            installing.remove(p);
        }
    }

    private static File downloadsDir(Context c) {
        File d = c.getExternalFilesDir("voice-downloads");
        if (d == null) throw new IllegalStateException("The phone's storage isn't available");
        if (!d.isDirectory()) d.mkdirs();
        return d;
    }

    static void cancel(Context c, String pack) {
        String p = safe(pack);
        long id = prefs(c).getLong("id." + p, -1);
        if (id >= 0) dm(c).remove(id);
        prefs(c).edit().remove("id." + p).apply();
        try {
            File f = new File(downloadsDir(c), p + ".download");
            if (f.exists()) f.delete();
        } catch (Exception ignored) {}
    }

    /** Removes a pack and anything still downloading for it. */
    static void delete(Context c, String pack) {
        String p = safe(pack);
        cancel(c, p);
        deleteTree(dir(c, p));
        deleteTree(new File(base(c), "." + p + ".tmp"));
        synchronized (installing) {
            installing.remove(p);
        }
    }

    /**
     * Where a pack is: { state, version, done, total, reason }. state: none, installed, queued, waiting-wifi,
     * waiting-network, downloading, installing, failed. A finished download is checked and installed from
     * here (also when it finished while Bookden was closed).
     */
    static Map<String, Object> status(Context c, String pack, String version, long bytes, String sha256, String kind, String file) {
        String p = safe(pack);
        Map<String, Object> r = new HashMap<>();
        String have = installedVersion(c, p);
        // the version on the phone, also while a newer one downloads (the old one is used until then)
        if (have != null) r.put("have", have);
        synchronized (installing) {
            String s = installing.get(p);
            if (s != null) {
                if (s.startsWith("failed:")) {
                    r.put("state", "failed");
                    r.put("reason", s.substring(7));
                } else {
                    r.put("state", "installing");
                }
                return r;
            }
        }
        long id = prefs(c).getLong("id." + p, -1);
        if (id < 0) {
            r.put("state", have != null ? "installed" : "none");
            if (have != null) {
                r.put("version", have);
                r.put("bytes", treeSize(dir(c, p)));
            }
            return r;
        }
        try (Cursor q = dm(c).query(new DownloadManager.Query().setFilterById(id))) {
            if (q == null || !q.moveToFirst()) {
                prefs(c).edit().remove("id." + p).apply();
                r.put("state", have != null ? "installed" : "none");
                return r;
            }
            int status = q.getInt(q.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
            long done = q.getLong(q.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
            long total = q.getLong(q.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
            int reason = q.getInt(q.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON));
            r.put("done", done);
            r.put("total", total > 0 ? total : bytes);
            switch (status) {
                case DownloadManager.STATUS_PENDING:
                    r.put("state", "queued");
                    break;
                case DownloadManager.STATUS_RUNNING:
                    r.put("state", "downloading");
                    break;
                case DownloadManager.STATUS_PAUSED:
                    r.put("state", reason == DownloadManager.PAUSED_QUEUED_FOR_WIFI ? "waiting-wifi" : "waiting-network");
                    break;
                case DownloadManager.STATUS_FAILED:
                    r.put("state", "failed");
                    r.put("reason", reason == DownloadManager.ERROR_INSUFFICIENT_SPACE ? "space" : "download:" + reason);
                    prefs(c).edit().remove("id." + p).apply();
                    dm(c).remove(id);
                    break;
                case DownloadManager.STATUS_SUCCESSFUL:
                    r.put("state", "installing");
                    install(c, p, id, version, bytes, sha256, kind, file);
                    break;
                default:
                    r.put("state", "queued");
            }
        }
        return r;
    }

    private static void install(Context c, String p, long id, String version, long bytes, String sha256, String kind, String file) {
        synchronized (installing) {
            if (installing.containsKey(p)) return;
            installing.put(p, "installing");
        }
        installer.execute(() -> {
            File got = null;
            try {
                got = new File(downloadsDir(c), p + ".download");
                if (!got.isFile()) throw new IllegalStateException("missing");
                if (bytes > 0 && got.length() != bytes) throw new IllegalStateException("size");
                if (sha256 != null && !sha256.isEmpty() && !sha256.equalsIgnoreCase(sha256Of(got))) throw new IllegalStateException("checksum");
                File tmp = new File(base(c), "." + p + ".tmp");
                deleteTree(tmp);
                if (!tmp.mkdirs()) throw new IllegalStateException("storage");
                if ("zip".equals(kind)) {
                    unzip(got, tmp);
                } else {
                    String name = file == null || file.isEmpty() ? "model.bin" : new File(file).getName();
                    if (!got.renameTo(new File(tmp, name))) copy(got, new File(tmp, name));
                }
                File dest = dir(c, p);
                deleteTree(dest);
                // a zip holds one folder: its contents become the pack
                File[] kids = tmp.listFiles();
                File from = tmp;
                if ("zip".equals(kind) && kids != null && kids.length == 1 && kids[0].isDirectory()) from = kids[0];
                if (!from.renameTo(dest)) throw new IllegalStateException("storage");
                deleteTree(tmp);
                try (OutputStream o = new FileOutputStream(new File(dest, ".installed"))) {
                    o.write((version == null ? "" : version).getBytes(StandardCharsets.UTF_8));
                }
                synchronized (installing) {
                    installing.remove(p);
                }
            } catch (Throwable e) {
                deleteTree(dir(c, p));
                synchronized (installing) {
                    installing.put(p, "failed:" + (e.getMessage() == null ? "install" : e.getMessage()));
                }
            } finally {
                // the download is done with either way (installed, or to be fetched again)
                prefs(c).edit().remove("id." + p).apply();
                if (got != null && got.exists()) got.delete();
                try {
                    dm(c).remove(id);
                } catch (Exception ignored) {}
            }
        });
    }

    /** Forgets a failed install, so the reader can try again. */
    static void clearFailure(String pack) {
        synchronized (installing) {
            String s = installing.get(safe(pack));
            if (s != null && s.startsWith("failed:")) installing.remove(safe(pack));
        }
    }

    static String sha256Of(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new BufferedInputStream(new FileInputStream(f), 1 << 16)) {
            byte[] buf = new byte[1 << 16];
            for (int n; (n = in.read(buf)) > 0; ) md.update(buf, 0, n);
        }
        StringBuilder sb = new StringBuilder();
        for (byte b : md.digest()) sb.append(String.format(Locale.ROOT, "%02x", b));
        return sb.toString();
    }

    private static void unzip(File zip, File into) throws Exception {
        String root = into.getCanonicalPath() + File.separator;
        byte[] buf = new byte[1 << 16];
        try (ZipInputStream z = new ZipInputStream(new BufferedInputStream(new FileInputStream(zip), 1 << 16))) {
            for (ZipEntry e; (e = z.getNextEntry()) != null; ) {
                File out = new File(into, e.getName());
                if (!out.getCanonicalPath().startsWith(root)) throw new IllegalStateException("bad zip");
                if (e.isDirectory()) {
                    out.mkdirs();
                    continue;
                }
                File parent = out.getParentFile();
                if (parent != null && !parent.isDirectory()) parent.mkdirs();
                try (OutputStream o = new FileOutputStream(out)) {
                    for (int n; (n = z.read(buf)) > 0; ) o.write(buf, 0, n);
                }
            }
        }
    }

    private static void copy(File from, File to) throws Exception {
        byte[] buf = new byte[1 << 16];
        try (InputStream in = new FileInputStream(from); OutputStream o = new FileOutputStream(to)) {
            for (int n; (n = in.read(buf)) > 0; ) o.write(buf, 0, n);
        }
    }

    static void deleteTree(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        f.delete();
    }

    static long treeSize(File f) {
        if (f == null || !f.exists()) return 0;
        if (f.isFile()) return f.length();
        long n = 0;
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) n += treeSize(k);
        return n;
    }

    /** Free space where packs go, in bytes. */
    static long freeSpace(Context c) {
        return base(c).getUsableSpace();
    }

    /** Fetches a small text file (the list of packs): GitHub's release downloads can't be read from the web view. */
    static String fetchText(String url) throws Exception {
        if (!url.startsWith("https://")) throw new IllegalArgumentException("not an https address");
        HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
        con.setInstanceFollowRedirects(true);
        con.setConnectTimeout(15000);
        con.setReadTimeout(20000);
        con.setRequestProperty("Accept", "application/json");
        try {
            int code = con.getResponseCode();
            if (code != 200) throw new IllegalStateException("HTTP " + code);
            try (InputStream in = con.getInputStream()) {
                byte[] buf = new byte[1 << 14];
                java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
                for (int n; (n = in.read(buf)) > 0; ) {
                    out.write(buf, 0, n);
                    if (out.size() > (1 << 20)) throw new IllegalStateException("too big");
                }
                return out.toString("UTF-8");
            }
        } finally {
            con.disconnect();
        }
    }
}
