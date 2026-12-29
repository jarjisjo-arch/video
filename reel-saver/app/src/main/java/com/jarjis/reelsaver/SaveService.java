package com.jarjis.reelsaver;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;
import android.webkit.CookieManager;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/** Takes shared links one after another: finds the video, downloads it, uploads it to Drive. */
public class SaveService extends Service {
    static final String TAG = "ReelSaver";
    private static final long MAX_SIZE = 300_000_000L;
    /** Claude's Drive connection opens files up to 10 MB. A bigger video is also saved in pieces of this size. */
    static final long PIECE = 9_000_000L;
    static final String PIECES = "Parts for Claude";
    private static final int RUNNING = 1;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final ArrayDeque<Intent> queue = new ArrayDeque<>();
    private boolean busy;
    private volatile String project = "", note = ""; // of the one being saved now
    private int noteId = 100;

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel("work", "Saving", NotificationManager.IMPORTANCE_LOW));
        nm.createNotificationChannel(new NotificationChannel("result", "Saved or failed", NotificationManager.IMPORTANCE_DEFAULT));
    }

    @Override public int onStartCommand(Intent in, int flags, int id) {
        Notification n = note("work", "Saving video…", "", true);
        if (Build.VERSION.SDK_INT >= 29) startForeground(RUNNING, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        else startForeground(RUNNING, n);
        if (in != null) queue.add(in);
        pump();
        return START_NOT_STICKY;
    }

    @Override public void onDestroy() { io.shutdown(); super.onDestroy(); }

    private void pump() {
        if (busy) return;
        Intent in = queue.poll();
        if (in == null) { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); return; }
        busy = true;
        String link = in.getStringExtra("link");
        project = text(in, "project");
        note = text(in, "note");
        if (link != null) find(link);
        else {
            Uri file = in.getData();
            io.execute(() -> {
                try {
                    if (file != null) copy(file);
                    else if (!note.isEmpty()) keep(null, stamp() + " instruction", "", "");
                    sendAll();
                } catch (Exception e) { fail("", e); }
                next();
            });
        }
    }

    static int pieces(long size) { return size <= PIECE ? 0 : (int) ((size + PIECE - 1) / PIECE); }

    private static String text(Intent in, String key) { String s = in.getStringExtra(key); return s == null ? "" : s; }

    private void next() { main.post(() -> { busy = false; pump(); }); }

    private void find(String link) {
        try {
            new Finder(this, link, new Finder.Done() {
                @Override public void found(JSONObject page, String at, String ua) {
                    io.execute(() -> { try { download(page, link, at, ua); sendAll(); } catch (Exception e) { fail(link, e); } next(); });
                }
                @Override public void failed(String why) { fail(link, new IOException(why)); next(); }
            }).start();
        } catch (Exception e) { fail(link, e); next(); }
    }

    // --- getting the video -------------------------------------------------------------------------------

    private void download(JSONObject page, String link, String at, String ua) throws Exception {
        JSONArray vs = page.getJSONArray("videos");
        List<JSONObject> order = new ArrayList<>();
        for (int i = 0; i < vs.length(); i++) order.add(vs.getJSONObject(i));
        order.sort((a, b) -> Long.compare(rank(b), rank(a)));
        String who = page.optString("author"), caption = page.optString("caption").replaceAll("\\s+", " ").trim();
        String name = stamp() + (who.isEmpty() ? "" : " @" + who) + (caption.isEmpty() ? "" : " " + cut(caption, 60));
        name = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "").trim();
        File part = new File(getCacheDir(), "part.mp4");
        IOException last = new IOException("The video wouldn't download");
        for (JSONObject v : order) {
            try {
                fetch(v.getString("url"), at, ua, part);
                keep(part, name, link, "Original: " + at.split("\\?")[0] + (who.isEmpty() ? "" : "\nBy: @" + who) + (caption.isEmpty() ? "" : "\nCaption: " + cut(caption, 1500)));
                return;
            } catch (IOException e) { Log.w(TAG, "version failed", e); last = e; }
        }
        throw last;
    }

    /** A version Claude can open first: small enough, then H.264, then the biggest. Unknown sizes come next, then the smallest too-big one. */
    private static long rank(JSONObject v) {
        long size = v.optLong("size");
        String codec = v.optString("codec").toLowerCase(Locale.ROOT);
        long known = codec.contains("264") ? 1L << 40 : codec.contains("265") || codec.contains("hevc") ? 0 : -(1L << 52);
        if (size > PIECE) return known - (1L << 50) - size;
        return known + (size > 0 ? (1L << 45) + size : v.optLong("h"));
    }

    private void fetch(String url, String at, String ua, File to) throws IOException {
        for (int hop = 0; hop < 6; hop++) {
            HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
            h.setInstanceFollowRedirects(false); // the cookies depend on the address, so each hop gets its own
            h.setConnectTimeout(20000);
            h.setReadTimeout(30000);
            h.setRequestProperty("User-Agent", ua);
            h.setRequestProperty("Referer", at);
            String cookie = CookieManager.getInstance().getCookie(url);
            if (cookie != null) h.setRequestProperty("Cookie", cookie);
            int code = h.getResponseCode();
            if (code / 100 == 3 && h.getHeaderField("Location") != null) {
                url = new URL(new URL(url), h.getHeaderField("Location")).toString();
                h.disconnect();
                continue;
            }
            if (code != 200) { h.disconnect(); throw new IOException("The video's server answered " + code); }
            try (InputStream in = h.getInputStream()) { write(in, to); }
            if (h.getContentLengthLong() > 0 && h.getContentLengthLong() != to.length()) throw new IOException("The download was cut off");
            if (!isVideo(to)) throw new IOException("What came back isn't a video");
            return;
        }
        throw new IOException("Too many redirects");
    }

    private static boolean isVideo(File f) throws IOException {
        byte[] b = new byte[12];
        try (InputStream in = new FileInputStream(f)) { if (in.read(b) < 12) return false; }
        return new String(b, 4, 4, StandardCharsets.US_ASCII).equals("ftyp");
    }

    private void copy(Uri file) throws Exception {
        File part = new File(getCacheDir(), "part.mp4");
        try (InputStream in = getContentResolver().openInputStream(file)) {
            if (in == null) throw new IOException("That video can't be opened");
            write(in, part);
        }
        keep(part, stamp() + " shared video", "", "Shared from the phone");
    }

    private static void write(InputStream in, File to) throws IOException {
        long all = 0;
        try (FileOutputStream out = new FileOutputStream(to)) {
            byte[] buf = new byte[65536];
            for (int n; (n = in.read(buf)) > 0; ) {
                if ((all += n) > MAX_SIZE) throw new IOException("The video is over 300 MB");
                out.write(buf, 0, n);
            }
        }
    }

    // --- the outbox: downloaded videos wait here until Drive has them --------------------------------------

    static File outbox(Context c) { File d = new File(c.getFilesDir(), "outbox"); d.mkdirs(); return d; }

    static int waiting(Context c) { File[] f = outbox(c).listFiles((d, n) -> n.endsWith(".json")); return f == null ? 0 : f.length; }

    private void keep(File part, String name, String link, String about) throws Exception {
        String key = String.valueOf(System.currentTimeMillis());
        File video = new File(outbox(this), key + ".mp4");
        if (part != null && !part.renameTo(video)) throw new IOException("No room to keep the video");
        JSONObject o = new JSONObject().put("name", name).put("link", link).put("about", about).put("project", project).put("note", note);
        try (FileOutputStream f = new FileOutputStream(new File(outbox(this), key + ".json"))) { f.write(o.toString().getBytes("UTF-8")); }
        Log.i(TAG, "kept " + video.length() + " bytes: " + name);
    }

    private void sendAll() throws Exception {
        File[] metas = outbox(this).listFiles((d, n) -> n.endsWith(".json"));
        if (metas == null || metas.length == 0) return;
        java.util.Arrays.sort(metas);
        String token;
        try { token = Drive.token(this); }
        catch (Exception e) {
            Log.w(TAG, "no Drive access", e);
            result("Tap to connect Google Drive", metas.length + (metas.length == 1 ? " item is" : " items are") + " waiting on your phone");
            return;
        }
        for (File meta : metas) {
            byte[] raw = new byte[(int) meta.length()];
            try (java.io.DataInputStream in = new java.io.DataInputStream(new FileInputStream(meta))) { in.readFully(raw); }
            JSONObject o = new JSONObject(new String(raw, "UTF-8"));
            File video = new File(meta.getPath().replace(".json", ".mp4"));
            String name = o.getString("name"), about = o.getString("about"), to = o.optString("project"), words = o.optString("note");
            try {
                // The video, then its pieces if it is big. What has been sent is written down, so a lost connection goes on from there.
                long size = video.length();
                int pieces = pieces(size);
                for (int i = o.optInt("sent"); video.exists() && i <= pieces; i++) {
                    if (i == 0) Drive.upload(this, token, video, 0, size, "video/mp4", to, name + ".mp4", about);
                    else Drive.upload(this, token, video, (i - 1) * PIECE, Math.min(PIECE, size - (i - 1) * PIECE), "application/octet-stream",
                        to + "/" + PIECES, name + String.format(Locale.US, ".mp4.part%02dof%02d", i, pieces), "");
                    o.put("sent", i + 1);
                    write(new java.io.ByteArrayInputStream(o.toString().getBytes("UTF-8")), meta);
                }
                // next to it, a text file of the same name with everything Claude needs to know
                File card = new File(getCacheDir(), "card.txt");
                String all = "Project: " + (to.isEmpty() ? "not chosen" : to) + "\nInstruction: " + (words.isEmpty() ? "none" : words) + (about.isEmpty() ? "" : "\n" + about)
                    + (pieces == 0 ? "" : "\nVideo: over 10 MB, so it is also in " + pieces + " pieces in \"" + PIECES + "\". Join them in order (cat) to get the same .mp4") + "\n";
                try (FileOutputStream f = new FileOutputStream(card)) { f.write(all.getBytes("UTF-8")); }
                Drive.upload(this, token, card, 0, card.length(), "text/plain", to, name + ".txt", "");
            } catch (Exception e) {
                Log.w(TAG, "upload failed", e);
                result("Couldn't reach Google Drive", "It's kept on your phone. Open Reel Saver to try again.");
                return;
            }
            video.delete();
            meta.delete();
            History.add(this, true, (to.isEmpty() ? "" : to + ": ") + name, o.getString("link"), to, words);
            result(to.isEmpty() ? "Saved to Video references" : "Sent to " + to, name);
        }
    }

    // --- telling the person --------------------------------------------------------------------------------

    private void fail(String link, Exception e) {
        Log.w(TAG, "failed: " + link, e);
        String why = e.getMessage() == null ? e.toString() : e.getMessage();
        History.add(this, false, why, link, project, note);
        result("Couldn't save that video", why);
    }

    private void result(String title, String text) {
        getSystemService(NotificationManager.class).notify(noteId++, note("result", title, text, false));
    }

    private Notification note(String channel, String title, String text, boolean running) {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, channel).setSmallIcon(R.drawable.ic_note).setContentTitle(title).setContentText(text)
            .setStyle(new Notification.BigTextStyle().bigText(text)).setContentIntent(open).setAutoCancel(true)
            .setOngoing(running).setColor(getColor(R.color.brand)).build();
    }

    private static String stamp() { return new SimpleDateFormat("yyyy-MM-dd HH.mm.ss", Locale.US).format(new Date()); }

    private static String cut(String s, int max) {
        if (s.length() <= max) return s;
        int end = Character.isHighSurrogate(s.charAt(max - 1)) ? max - 1 : max; // never half an emoji
        return s.substring(0, end);
    }
}
