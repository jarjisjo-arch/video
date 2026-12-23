package com.bookden.installer;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** The newest Bookden, as its download page on GitHub describes it: version, size and checksum. */
final class Newest {

    static final String PAGE = "https://api.github.com/repos/jarjisjo-arch/video/releases/tags/bookden-latest";
    static final String FILE = "https://github.com/jarjisjo-arch/video/releases/download/bookden-latest/Bookden.apk";

    final String version; // "2.39", or "" when the page can't be read
    final String sha256;  // or ""
    final long bytes;     // or -1

    Newest(String version, String sha256, long bytes) {
        this.version = version;
        this.sha256 = sha256;
        this.bytes = bytes;
    }

    /** The page couldn't be read: the file can still be downloaded, and its signature tells whether it is whole. */
    static Newest unknown() {
        return new Newest("", "", -1);
    }

    /** 2.9 comes before 2.10. */
    static int compare(String a, String b) {
        String[] x = a.split("\\."), y = b.split("\\.");
        for (int i = 0; i < Math.max(x.length, y.length); i++) {
            int d = number(x, i) - number(y, i);
            if (d != 0) return d;
        }
        return 0;
    }

    private static int number(String[] parts, int i) {
        try {
            return i < parts.length ? Integer.parseInt(parts[i]) : 0;
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    static Newest read(String json) throws JSONException {
        JSONArray files = new JSONObject(json).getJSONArray("assets");
        String version = "", sum = "";
        long bytes = -1;
        for (int i = 0; i < files.length(); i++) {
            JSONObject f = files.getJSONObject(i);
            String name = f.optString("name");
            if (name.equals("Bookden.apk")) {
                bytes = f.optLong("size", -1);
                String d = f.isNull("digest") ? "" : f.optString("digest");
                if (d.startsWith("sha256:")) sum = d.substring(7);
            } else if (name.matches("Bookden-[0-9.]+\\.apk")) {
                version = name.substring(8, name.length() - 4);
            }
        }
        return new Newest(version, sum, bytes);
    }
}
