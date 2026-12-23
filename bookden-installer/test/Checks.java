package com.bookden.installer;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.File;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.util.Random;
import java.util.concurrent.atomic.AtomicInteger;

/** The parts that need no phone: broken downloads, the release page, and the reasons in plain words. See README.md. */
public final class Checks {

    private static int bad;

    public static void main(String[] a) throws Exception {
        byte[] whole = new byte[3_000_000], other = new byte[3_000_000];
        new Random(1).nextBytes(whole);
        new Random(2).nextBytes(other);
        AtomicInteger asked = new AtomicInteger();
        HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        s.createContext("/whole", x -> send(x, whole, whole.length, "\"one\""));
        s.createContext("/breaks", x -> send(x, whole, 700_000, "\"one\""));                       // every answer stops after 700 kB
        s.createContext("/changes", x -> send(x, asked.getAndIncrement() == 0 ? whole : other, asked.get() == 1 ? 900_000 : 9_000_000, asked.get() == 1 ? "\"one\"" : "\"two\""));
        s.createContext("/notag", x -> send(x, whole, asked.getAndIncrement() < 1 ? 500_000 : whole.length, null));
        s.createContext("/moved", x -> {
            x.getResponseHeaders().add("Location", "/breaks");
            x.sendResponseHeaders(302, -1);
            x.close();
        });
        s.createContext("/gone", x -> {
            asked.incrementAndGet();
            x.sendResponseHeaders(404, -1);
            x.close();
        });
        s.start();
        String at = "http://127.0.0.1:" + s.getAddress().getPort();
        File f = File.createTempFile("bookden", ".apk");
        long[] last = new long[2];
        Fetch.Progress p = (done, of) -> {
            last[0] = done;
            last[1] = of;
        };

        Fetch.file(at + "/whole", f, -1, p);
        check("a whole download", same(f, whole) && last[0] == whole.length && last[1] == whole.length);
        Fetch.file(at + "/breaks", f, whole.length, p);
        check("a download that breaks four times goes on where it stopped", same(f, whole) && last[0] == whole.length);
        Fetch.file(at + "/moved", f, whole.length, p);
        check("the same through a forwarded link", same(f, whole));
        asked.set(0);
        Fetch.file(at + "/changes", f, whole.length, p);
        check("a new file on the server halfway: starts again, never mixes the two", same(f, other));
        asked.set(0);
        Fetch.file(at + "/notag", f, whole.length, p);
        check("a server that can't say whether it's the same file: starts again", same(f, whole));
        check("the checksum", Fetch.sha256(f).equals(Fetch.hex(java.security.MessageDigest.getInstance("SHA-256").digest(whole))));
        s.stop(0);

        Newest n = Newest.read("{\"assets\":[{\"name\":\"Bookden-2.39.aab\",\"size\":7,\"digest\":\"sha256:aa\"},{\"name\":\"Bookden-2.39.apk\",\"size\":45,\"digest\":\"sha256:bb\"},"
                + "{\"name\":\"Bookden.apk\",\"size\":45,\"digest\":\"sha256:bb\"},{\"name\":\"Bookden-Installer.apk\",\"size\":3,\"digest\":null}]}");
        check("the release page", n.version.equals("2.39") && n.bytes == 45 && n.sha256.equals("bb"));
        n = Newest.read("{\"assets\":[{\"name\":\"Bookden.apk\",\"size\":45,\"digest\":null}]}");
        check("a release page without checksums", n.version.isEmpty() && n.bytes == 45 && n.sha256.isEmpty());

        String web = "<ul><li class=\"Box-row\"><a href=\"/x/releases/download/bookden-latest/Bookden-2.39.aab\">Bookden-2.39.aab</a> sha256:" + "a".repeat(64) + "</li>"
                + "<li class=\"Box-row\"><a href=\"/x/releases/download/bookden-latest/Bookden-2.39.apk\">Bookden-2.39.apk</a> sha256:" + "b".repeat(64) + "</li>"
                + "<li class=\"Box-row\"><a href=\"/x/releases/download/bookden-latest/Bookden-Installer.apk\">Bookden-Installer.apk</a> sha256:" + "c".repeat(64) + "</li>"
                + "<li class=\"Box-row\"><a href=\"/x/releases/download/bookden-latest/Bookden.apk\">Bookden.apk</a> sha256:" + "d".repeat(64) + "</li></ul>";
        n = Newest.readWeb(web);
        check("the release page made for people", n.version.equals("2.39") && n.sha256.equals("d".repeat(64)) && n.bytes == -1);
        n = Newest.readWeb("<html>something else</html>");
        check("a page that says nothing", n.version.isEmpty() && n.sha256.isEmpty());
        s = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        s.createContext("/limit", x -> say(x, 403, "{\"message\":\"API rate limit exceeded\"}"));
        s.createContext("/web", x -> say(x, 200, web));
        s.start();
        at = "http://127.0.0.1:" + s.getAddress().getPort();
        check("GitHub's hourly limit: the other page answers", Newest.look(at + "/limit", at + "/web").version.equals("2.39"));
        s.stop(0);

        check("2.9 is older than 2.10, 2.39 is 2.39", Newest.compare("2.9", "2.10") < 0 && Newest.compare("2.39", "2.39") == 0 && Newest.compare("3", "2.39") > 0 && Newest.compare("?", "2.39") < 0);

        Phone.Copy here = new Phone.Copy("2.29", 29, Phone.KEY, false), hidden = new Phone.Copy("2.29", 29, "ab", true);
        says("newer", 4, "INSTALL_FAILED_VERSION_DOWNGRADE: Downgrade detected: Update version code 29 is older than current 39", here, "is newer than this one");
        says("newer, hidden", 4, "INSTALL_FAILED_VERSION_DOWNGRADE: Downgrade detected", hidden, "still remembers a newer Bookden");
        says("another key", 5, "INSTALL_FAILED_UPDATE_INCOMPATIBLE: Existing package com.bookden.reader signatures do not match newer version; ignoring!", here, "signed with a different key, so Android");
        says("another key, hidden", 5, "INSTALL_FAILED_UPDATE_INCOMPATIBLE: Existing package com.bookden.reader signatures do not match newer version; ignoring!", null, "though it isn't in your apps");
        says("no space", 6, "INSTALL_FAILED_INSUFFICIENT_STORAGE", here, "enough free space");
        says("closed", 3, "INSTALL_FAILED_ABORTED: User rejected permissions", here, "question was closed");
        says("Play Protect", 3, "INSTALL_FAILED_VERIFICATION_FAILURE", here, "Play Protect");
        says("blocked", 2, null, here, "blocks apps from outside");
        says("damaged on the phone", 4, "INSTALL_PARSE_FAILED_NO_CERTIFICATES: Failed to collect certificates from /data/app/vmdl1.tmp/Bookden.apk using APK Signature Scheme v3: SHA-256 digest of contents did not verify", here, "the phone's storage");
        says("invalid", 4, "INSTALL_FAILED_INVALID_APK: something of this phone's own", here, "calls the file invalid");
        says("anything else", 1, null, null, "The phone refused it");

        long t = System.currentTimeMillis();
        HttpServer g = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        check("nobody answers: gives up with an error", fails(at + "/whole", f) && System.currentTimeMillis() - t > 5000);
        g.stop(0);
        f.delete();
        if (a.length > 0) { // the real pages, as they are now
            Newest api = Newest.read(Fetch.text(Newest.PAGE)), page = Newest.readWeb(Fetch.text(Newest.WEB_PAGE));
            System.out.println("     " + api.version + " " + api.bytes + " " + api.sha256 + " | " + page.version + " " + page.sha256);
            check("both real pages say the same", !api.version.isEmpty() && api.version.equals(page.version) && api.sha256.length() == 64 && api.sha256.equals(page.sha256));
        }
        System.out.println(bad == 0 ? "ALL FINE" : bad + " BAD");
        System.exit(bad == 0 ? 0 : 1);
    }

    private static void say(HttpExchange x, int code, String body) throws IOException {
        byte[] b = body.getBytes("UTF-8");
        x.sendResponseHeaders(code, b.length);
        x.getResponseBody().write(b);
        x.close();
    }

    private static boolean fails(String url, File f) {
        try {
            Fetch.file(url, f, 10, (d, o) -> { });
            return false;
        } catch (IOException e) {
            return true;
        }
    }

    private static void says(String what, int status, String message, Phone.Copy old, String words) {
        Reasons r = Reasons.of(status, message, old);
        check("reason: " + what, r.what.contains(words) && !r.todo.isEmpty());
    }

    private static void check(String what, boolean ok) {
        if (!ok) bad++;
        System.out.println((ok ? "ok   " : "BAD  ") + what);
    }

    private static boolean same(File f, byte[] b) throws IOException {
        return java.util.Arrays.equals(Files.readAllBytes(f.toPath()), b);
    }

    /** Sends the file from where it is asked for, at most `most` bytes of it, and then breaks the connection. */
    private static void send(HttpExchange x, byte[] file, int most, String tag) throws IOException {
        String range = x.getRequestHeaders().getFirst("Range"), only = x.getRequestHeaders().getFirst("If-Range");
        int from = range != null && tag != null && tag.equals(only) ? Integer.parseInt(range.replaceAll("\\D", "")) : 0;
        if (tag != null) x.getResponseHeaders().add("ETag", tag);
        x.sendResponseHeaders(from > 0 ? 206 : 200, file.length - from);
        try {
            x.getResponseBody().write(file, from, Math.min(most, file.length - from));
            x.getResponseBody().flush();
            if (most < file.length - from) throw new IOException("break it");
        } finally {
            x.close();
        }
    }
}
