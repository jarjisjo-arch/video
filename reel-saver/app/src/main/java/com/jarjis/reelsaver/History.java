package com.jarjis.reelsaver;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;

/** The last 30 results, newest first, for the app's own screen. */
final class History {
    static synchronized void add(Context c, boolean ok, String text, String link, String project, String note) {
        try {
            JSONArray old = all(c), now = new JSONArray();
            now.put(new JSONObject().put("ok", ok).put("text", text).put("link", link).put("project", project).put("note", note));
            for (int i = 0; i < old.length() && now.length() < 30; i++) {
                JSONObject o = old.getJSONObject(i);
                if (!o.getBoolean("ok") && !link.isEmpty() && link.equals(o.getString("link"))) continue; // tried again since
                now.put(o);
            }
            c.getSharedPreferences("history", 0).edit().putString("list", now.toString()).apply();
        } catch (Exception e) { throw new IllegalStateException(e); }
    }

    static synchronized JSONArray all(Context c) {
        try { return new JSONArray(c.getSharedPreferences("history", 0).getString("list", "[]")); }
        catch (Exception e) { return new JSONArray(); }
    }
}
