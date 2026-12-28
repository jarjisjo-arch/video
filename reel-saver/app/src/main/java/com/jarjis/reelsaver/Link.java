package com.jarjis.reelsaver;

import java.net.URI;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Finds the Instagram or TikTok link in shared text. */
final class Link {
    private static final Pattern URL = Pattern.compile("https?://[^\\s\"'<>]+");
    private static final Pattern POST = Pattern.compile("(?<!/share)/(?:reel|reels|p|tv)/([A-Za-z0-9_-]{5,})");

    static String find(String text) {
        if (text == null) return null;
        Matcher m = URL.matcher(text);
        while (m.find()) if (allowed(m.group())) return m.group();
        return null;
    }

    static boolean allowed(String url) {
        String h = host(url);
        return isTikTok(h) || isInstagram(h) || (BuildConfig.DEBUG && h.equals("10.0.2.2"));
    }

    static String host(String url) {
        try { String h = new URI(url).getHost(); return h == null ? "" : h.toLowerCase(); } catch (Exception e) { return ""; }
    }

    static boolean isTikTok(String h) { return h.equals("tiktok.com") || h.endsWith(".tiktok.com"); }
    static boolean isInstagram(String h) { return h.equals("instagram.com") || h.endsWith(".instagram.com"); }

    /** The post's code in an Instagram link, or "" for a TikTok or shortened link. */
    static String code(String url) {
        if (!isInstagram(host(url))) return "";
        Matcher m = POST.matcher(android.net.Uri.decode(url)); // the login page carries the post's address, encoded
        return m.find() ? m.group(1) : "";
    }
}
