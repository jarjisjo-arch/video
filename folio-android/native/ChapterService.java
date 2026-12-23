package com.bookden.reader;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import org.json.JSONObject;

/**
 * Keeps Bookden working while it prepares chapters, whatever is on the screen: Android asks for a notification that
 * stays while it does, which shows how far it is and has a Stop button. When it is done the notification says the
 * chapter is ready. The work itself is ChapterWorker's.
 */
public class ChapterService extends Service implements ChapterWorker.Watcher {

    private static final String TAG = "BookdenChapters";
    private static final String STOP = "com.bookden.reader.STOP_CHAPTERS";
    private static final String CHANNEL = "chapters";
    private static final int WORKING = 7301;
    private static final int READY = 7302;

    private static volatile ChapterService live; // the one that is showing its notification
    private static volatile long blockedUntil; // Android has no more time for this today

    private PowerManager.WakeLock awake;
    private final Handler main = new Handler(Looper.getMainLooper());
    private int lastId;

    /** Starts working in a notification. False when Android doesn't allow it now (Bookden isn't on the screen). */
    static boolean start(Context c) {
        if (System.currentTimeMillis() < blockedUntil) return false;
        try {
            Intent i = new Intent(c, ChapterService.class);
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i);
            else c.startService(i);
            return true;
        } catch (IllegalStateException | SecurityException e) { // ForegroundServiceStartNotAllowedException
            Log.i(TAG, "no notification service now: " + e.getMessage());
            return false;
        }
    }

    static boolean isRunning() {
        return live != null;
    }

    /** Bookden came to the screen: Android gives its background work its time back. */
    static void unblock() {
        blockedUntil = 0;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, Words.get(this, "channel"), NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            manager().createNotificationChannel(ch);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        lastId = startId;
        ChapterWorker worker = ChapterWorker.get(this);
        if (live != this) {
            try {
                if (Build.VERSION.SDK_INT >= 35) startForeground(WORKING, note(), 0x2000 /* FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING */);
                else if (Build.VERSION.SDK_INT >= 29) startForeground(WORKING, note(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
                else startForeground(WORKING, note());
            } catch (IllegalStateException | SecurityException e) {
                // no time left today, or the phone has just started: it goes on as a job, while the phone charges
                Log.i(TAG, "no notification service now: " + e.getMessage());
                blockedUntil = System.currentTimeMillis() + 6 * 3600000L;
                stopSelf(startId);
                ChapterJob.carryOn(this);
                return START_NOT_STICKY;
            }
            live = this;
        }
        if (intent != null && STOP.equals(intent.getAction())) {
            worker.snooze();
            worker.stop("tapped");
            end();
            return START_NOT_STICKY;
        }
        if (awake == null) {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            awake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bookden:chapters");
            awake.setReferenceCounted(false);
        }
        awake.acquire(6 * 3600000L);
        worker.watch(this);
        worker.start();
        return START_NOT_STICKY;
    }

    @Override
    public void chapters(boolean idle) {
        main.post(this::look);
    }

    private void look() {
        if (live != this) return;
        ChapterWorker worker = ChapterWorker.get(this);
        String ready = worker.takeReady();
        if (!ready.isEmpty()) sayReady(ready);
        if (worker.running()) manager().notify(WORKING, note());
        else end();
    }

    private void end() {
        if (live != this) return;
        live = null;
        ChapterWorker.get(this).unwatch(this);
        if (awake != null && awake.isHeld()) awake.release();
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf(lastId); // unless it was asked to start again meanwhile
        ChapterJob.schedule(this); // anything left goes on the next time the phone charges
    }

    /** Android 15 and later give this kind of work six hours a day. */
    public void onTimeout(int startId, int type) {
        blockedUntil = System.currentTimeMillis() + 6 * 3600000L;
        ChapterWorker.get(this).stop("time");
        end();
    }

    @Override
    public void onDestroy() {
        if (live == this) {
            live = null;
            ChapterWorker.get(this).stop("closed");
        }
        ChapterWorker.get(this).unwatch(this);
        if (awake != null && awake.isHeld()) awake.release();
        super.onDestroy();
    }

    // ---- notifications ---------------------------------------------------------------------------------

    private NotificationManager manager() {
        return (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
    }

    private Notification.Builder builder() {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (open != null) b.setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        return b.setSmallIcon(R.drawable.ic_stat_listen).setColor(0xFF1F6B5A).setShowWhen(false);
    }

    private Notification note() {
        ChapterWorker.Status s = ChapterWorker.get(this).status();
        Notification.Builder b = builder().setOngoing(true).setOnlyAlertOnce(true);
        if (s == null) b.setContentTitle(Words.get(this, "preparing")).setProgress(0, 0, true);
        else {
            int pct = (int) Math.round(s.part * 100);
            String text = !s.wait.isEmpty() ? Words.get(this, "cooling") : s.phase.equals("speakers") ? Words.get(this, "speakers") : Words.get(this, "voice");
            if (s.leftMs > 0 && s.wait.isEmpty()) text += " · " + Words.left(this, s.leftMs);
            b.setContentTitle(Words.get(this, "preparing_one").replace("{name}", s.name.isEmpty() ? s.title : s.name)).setContentText(text)
                .setSubText(pct + "%").setProgress(100, pct, false);
        }
        Intent stop = new Intent(this, ChapterService.class).setAction(STOP);
        PendingIntent p = PendingIntent.getService(this, 1, stop, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        b.addAction(new Notification.Action.Builder(null, Words.get(this, "stop"), p).build());
        Notification n = b.build();
        n.flags |= Notification.FLAG_NO_CLEAR;
        return n;
    }

    private void sayReady(String which) {
        if (FolioNativePlugin.onScreen) return; // the reader sees it in Bookden
        String[] at = which.split("/");
        JSONObject about = ChapterStore.get(this, at[0], at[1]).read("about.json");
        if (about == null) return;
        manager().notify(READY, builder().setAutoCancel(true).setContentTitle(Words.get(this, "ready").replace("{name}", about.optString("name")))
            .setContentText(about.optString("title")).build());
    }
}
