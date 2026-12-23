package com.bookden.installer;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/** Downloads, going on where it stopped when the connection breaks. */
final class Fetch {

    interface Progress { void at(long done, long of); }

    private static final int TRIES = 6; // in a row, without a single new byte

    private Fetch() {}

    /** The whole file, or an exception. What is already in it is kept only when the server says it is the same file. */
    static void file(String url, File to, long bytes, Progress progress) throws IOException {
        if (to.exists() && !to.delete()) throw new IOException("The old download can't be removed");
        String mark = null;
        long of = bytes;
        for (int tries = 0; ; ) {
            long had = to.length();
            try {
                HttpURLConnection c = open(url);
                if (had > 0 && mark != null) {
                    c.setRequestProperty("Range", "bytes=" + had + "-");
                    c.setRequestProperty("If-Range", mark);
                }
                try {
                    int code = c.getResponseCode();
                    if (code != 200 && code != 206) throw new IOException("The download page answered " + code);
                    boolean on = code == 206;
                    long rest = c.getContentLengthLong();
                    if (rest >= 0) of = (on ? had : 0) + rest;
                    String tag = c.getHeaderField("ETag");
                    mark = tag != null && !tag.startsWith("W/") ? tag : null;
                    long done = on ? had : 0;
                    try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(to, on)) {
                        byte[] buf = new byte[1 << 16];
                        for (int n; (n = in.read(buf)) > 0; ) {
                            out.write(buf, 0, n);
                            done += n;
                            progress.at(done, of);
                        }
                        out.getFD().sync();
                    }
                    if (of >= 0 && done < of) throw new IOException("The connection broke at " + done + " of " + of);
                    return;
                } finally {
                    c.disconnect();
                }
            } catch (IOException e) {
                tries = to.length() > had ? 1 : tries + 1;
                if (tries >= TRIES) throw e;
                try {
                    Thread.sleep(500L << tries);
                } catch (InterruptedException i) {
                    throw e;
                }
            }
        }
    }

    static String text(String url) throws IOException {
        HttpURLConnection c = open(url);
        c.setRequestProperty("Accept", "application/vnd.github+json");
        try {
            if (c.getResponseCode() != 200) throw new IOException("The download page answered " + c.getResponseCode());
            try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[1 << 14];
                for (int n; (n = in.read(buf)) > 0 && out.size() < 1 << 20; ) out.write(buf, 0, n);
                return out.toString("UTF-8");
            }
        } finally {
            c.disconnect();
        }
    }

    static String sha256(File f) throws IOException {
        try (InputStream in = new FileInputStream(f)) {
            MessageDigest d = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[1 << 16];
            for (int n; (n = in.read(buf)) > 0; ) d.update(buf, 0, n);
            return hex(d.digest());
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IOException(e);
        }
    }

    static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(Character.forDigit(x >> 4 & 15, 16)).append(Character.forDigit(x & 15, 16));
        return s.toString();
    }

    private static HttpURLConnection open(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setInstanceFollowRedirects(true);
        c.setConnectTimeout(20000);
        c.setReadTimeout(30000);
        c.setUseCaches(false);
        c.setRequestProperty("User-Agent", "Bookden-Installer");
        c.setRequestProperty("Accept-Encoding", "identity");
        return c;
    }
}
