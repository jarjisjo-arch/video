package com.bookden.reader;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Bookden's reading-streak reminders. FolioNativePlugin.setReminders hands over the next few
 * reminders (worked out in folio/js/streak.js); each is an alarm that comes back here and shows a
 * notification. The list is kept so the alarms can be set again after the phone restarts.
 */
public class ReminderReceiver extends BroadcastReceiver {

    static final String CHANNEL = "streak";
    private static final String PREFS = "folio_reminders";
    private static final String KEY = "items";
    private static final int MAX_ID = 16;

    @Override
    public void onReceive(Context ctx, Intent intent) {
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            restore(ctx);
            return;
        }
        show(ctx, intent.getIntExtra("id", 1), intent.getStringExtra("title"), intent.getStringExtra("body"));
    }

    /** Whether Bookden may show notifications (Android 13 and later ask the reader first). */
    static boolean allowed(Context ctx) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null || !nm.areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT >= 33) {
            return ctx.checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    static void show(Context ctx, int id, String title, String body) {
        if (!allowed(ctx)) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            // named in the phone's language; creating it again only renames it
            boolean ar = "ar".equals(java.util.Locale.getDefault().getLanguage());
            NotificationChannel ch = new NotificationChannel(CHANNEL, ar ? "\u0633\u0644\u0633\u0644\u0629 \u0627\u0644\u0642\u0631\u0627\u0621\u0629" : "Reading streak", NotificationManager.IMPORTANCE_DEFAULT);
            ch.setDescription(ar ? "\u062a\u0630\u0643\u064a\u0631 \u0628\u0627\u0644\u0642\u0631\u0627\u0621\u0629 \u0642\u0628\u0644 \u0623\u0646 \u062a\u0646\u062a\u0647\u064a \u0633\u0644\u0633\u0644\u062a\u0643" : "A reminder to read before your streak ends");
            nm.createNotificationChannel(ch);
            b = new Notification.Builder(ctx, CHANNEL);
        } else {
            b = new Notification.Builder(ctx);
        }
        Intent open = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
        if (open == null) open = new Intent(Intent.ACTION_MAIN).setPackage(ctx.getPackageName());
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
        PendingIntent tap = PendingIntent.getActivity(ctx, 100 + id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        int icon = ctx.getResources().getIdentifier("ic_stat_folio", "drawable", ctx.getPackageName());
        if (icon == 0) icon = ctx.getApplicationInfo().icon;
        String text = body == null ? "" : body;
        b.setSmallIcon(icon)
            .setContentTitle(title == null ? "Time to read" : title)
            .setContentText(text)
            .setStyle(new Notification.BigTextStyle().bigText(text))
            .setColor(0xFFFF5A36)
            .setAutoCancel(true)
            .setContentIntent(tap)
            .setCategory(Notification.CATEGORY_REMINDER);
        try {
            nm.notify(7000 + id, b.build());
        } catch (SecurityException e) {
            // not allowed after all
        }
    }

    private static Intent intentFor(Context ctx, int id, String title, String body) {
        Intent i = new Intent(ctx, ReminderReceiver.class);
        i.setAction(ctx.getPackageName() + ".STREAK_REMINDER");
        i.putExtra("id", id);
        i.putExtra("title", title);
        i.putExtra("body", body);
        return i;
    }

    /** Replaces every scheduled reminder with these: [{ id, at (ms since 1970), title, body }]. */
    static void schedule(Context ctx, JSONArray items) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        for (int id = 1; id <= MAX_ID; id++) {
            PendingIntent old = PendingIntent.getBroadcast(ctx, id, intentFor(ctx, id, null, null), PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE);
            if (old != null) {
                am.cancel(old);
                old.cancel();
            }
        }
        long now = System.currentTimeMillis();
        JSONArray kept = new JSONArray();
        for (int i = 0; i < items.length(); i++) {
            JSONObject it = items.optJSONObject(i);
            if (it == null) continue;
            int id = it.optInt("id", 0);
            long at = it.optLong("at", 0);
            if (id < 1 || id > MAX_ID || at <= now) continue;
            String title = it.optString("title", "Time to read");
            String body = it.optString("body", "");
            PendingIntent pi = PendingIntent.getBroadcast(ctx, id, intentFor(ctx, id, title, body), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            kept.put(it);
        }
        prefs(ctx).edit().putString(KEY, kept.toString()).apply();
    }

    private static void restore(Context ctx) {
        try {
            schedule(ctx, new JSONArray(prefs(ctx).getString(KEY, "[]")));
        } catch (Exception e) {
            // nothing to restore
        }
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
