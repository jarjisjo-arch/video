package com.jarjis.reelsaver;

import android.content.Context;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;

/** The projects a reference can be for. Each has its own folder in Drive. The last one used comes first. */
final class Projects {
    static synchronized List<String> all(Context c) {
        List<String> l = new ArrayList<>();
        try {
            JSONArray a = new JSONArray(c.getSharedPreferences("projects", 0).getString("list", "[\"Gemfinity\",\"Hourglass\",\"Bookden\"]"));
            for (int i = 0; i < a.length(); i++) l.add(a.getString(i));
        } catch (Exception e) { l.add("Gemfinity"); }
        return l;
    }

    /** Adds the project if it is new and moves it to the front. Returns the name as it is kept. */
    static synchronized String use(Context c, String name) {
        String clean = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", " ").replaceAll("\\s+", " ").trim();
        if (clean.isEmpty()) return null;
        List<String> l = all(c);
        for (int i = 0; i < l.size(); i++) if (l.get(i).equalsIgnoreCase(clean)) clean = l.remove(i--);
        l.add(0, clean);
        c.getSharedPreferences("projects", 0).edit().putString("list", new JSONArray(l).toString()).apply();
        return clean;
    }
}
