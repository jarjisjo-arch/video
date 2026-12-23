package com.bookden.reader;

import android.content.Context;
import java.util.HashMap;
import java.util.Map;

/** The words of Bookden's notifications, in the language chosen in Bookden (kept here by setLanguage). */
final class Words {

    private Words() {}

    private static final Map<String, String[]> ALL = new HashMap<>();

    static {
        ALL.put("channel", new String[] {"Preparing chapters", "تجهيز الفصول"});
        ALL.put("listen_channel", new String[] {"Reading aloud", "القراءة بصوت عالٍ"});
        ALL.put("preparing", new String[] {"Preparing chapters to listen to", "جارٍ تجهيز فصول للاستماع"});
        ALL.put("preparing_one", new String[] {"Preparing {name}", "جارٍ تجهيز {name}"});
        ALL.put("speakers", new String[] {"Working out who is speaking", "جارٍ تحديد من يتكلم"});
        ALL.put("voice", new String[] {"Making the voices", "جارٍ إعداد الأصوات"});
        ALL.put("cooling", new String[] {"Waiting for the phone to cool down", "في انتظار أن يبرد الهاتف"});
        ALL.put("ready", new String[] {"{name} is ready to listen to", "{name} جاهز للاستماع"});
        ALL.put("stop", new String[] {"Stop", "إيقاف"});
        ALL.put("play", new String[] {"Play", "تشغيل"});
        ALL.put("pause", new String[] {"Pause", "إيقاف مؤقت"});
        ALL.put("back", new String[] {"Back a sentence", "الجملة السابقة"});
        ALL.put("on", new String[] {"On a sentence", "الجملة التالية"});
        ALL.put("minute", new String[] {"about a minute left", "بقيت دقيقة تقريبًا"});
        ALL.put("minutes", new String[] {"about {n} min left", "بقي نحو {n} دقيقة"});
        ALL.put("hours", new String[] {"about {h} h {n} min left", "بقي نحو {h} س و{n} د"});
    }

    static void setLanguage(Context c, String lang) {
        c.getSharedPreferences("bookden-words", Context.MODE_PRIVATE).edit().putString("lang", lang).apply();
    }

    static String get(Context c, String key) {
        String[] w = ALL.get(key);
        if (w == null) return key;
        return "ar".equals(c.getSharedPreferences("bookden-words", Context.MODE_PRIVATE).getString("lang", "en")) ? w[1] : w[0];
    }

    static String left(Context c, long ms) {
        long min = Math.max(1, Math.round(ms / 60000.0));
        if (min == 1) return get(c, "minute");
        if (min < 60) return get(c, "minutes").replace("{n}", String.valueOf(min));
        return get(c, "hours").replace("{h}", String.valueOf(min / 60)).replace("{n}", String.valueOf(min % 60));
    }
}
