package com.bookden.reader;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

/**
 * Reading aloud goes on with the phone locked or another app open, like music: this tells Android so, with the usual
 * player in the notifications and on the lock screen (back a sentence, pause, on a sentence, stop), which headphones'
 * buttons work too. The reading itself is done by Bookden's reader; the buttons are passed on to it.
 */
public class ListenService extends Service {

    interface Buttons {
        /** play | pause | next | previous | stop */
        void pressed(String what);
    }

    private static final String CHANNEL = "listen";
    private static final int NOTE = 7310;
    private static final String PRESSED = "com.bookden.reader.LISTEN.";
    static volatile Buttons buttons;
    private static volatile ListenService live;
    private static volatile String title = "";
    private static volatile String text = "";
    private static volatile boolean playing;

    private MediaSession session;
    private PowerManager.WakeLock awake;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable giveUp = this::end; // paused for long enough: let Android have its resources back

    /** Reading started, paused or came to another page. Android only lets it start while Bookden is on the screen. */
    static void show(Context c, String bookTitle, String where, boolean isPlaying) {
        title = bookTitle;
        text = where;
        playing = isPlaying;
        ListenService s = live;
        if (s != null) {
            s.main.post(s::refresh);
            return;
        }
        if (!isPlaying) return;
        try {
            Intent i = new Intent(c, ListenService.class);
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i);
            else c.startService(i);
        } catch (IllegalStateException | SecurityException e) {
            Log.i("BookdenListen", "no player now: " + e.getMessage()); // reading goes on while Bookden is on the screen
        }
    }

    static boolean isRunning() {
        return live != null;
    }

    static void hide() {
        playing = false;
        ListenService s = live;
        if (s != null) s.main.post(s::end);
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // headphones pulled out: pause, as players do
    private final BroadcastReceiver unplugged = new BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent i) {
            press("pause");
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, Words.get(this, "listen_channel"), NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            manager().createNotificationChannel(ch);
        }
        session = new MediaSession(this, "Bookden");
        session.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                press("play");
            }

            @Override
            public void onPause() {
                press("pause");
            }

            @Override
            public void onSkipToNext() {
                press("next");
            }

            @Override
            public void onSkipToPrevious() {
                press("previous");
            }

            @Override
            public void onStop() {
                press("stop");
            }
        }, main);
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        awake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bookden:listen");
        awake.setReferenceCounted(false);
        IntentFilter noisy = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(unplugged, noisy, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(unplugged, noisy);
    }

    private static void press(String what) {
        Buttons b = buttons;
        if (b != null) b.pressed(what);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        if (action != null && action.startsWith(PRESSED)) press(action.substring(PRESSED.length()));
        if (live == null) {
            try {
                if (Build.VERSION.SDK_INT >= 29) startForeground(NOTE, note(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                else startForeground(NOTE, note());
            } catch (IllegalStateException | SecurityException e) {
                Log.w("BookdenListen", "couldn't start", e);
                stopSelf();
                return START_NOT_STICKY;
            }
            live = this;
            BookView.listening(true); // the page goes on with the phone locked
        }
        refresh();
        return START_NOT_STICKY;
    }

    private void refresh() {
        if (live != this) return;
        session.setMetadata(new MediaMetadata.Builder().putString(MediaMetadata.METADATA_KEY_TITLE, title).putString(MediaMetadata.METADATA_KEY_ARTIST, text).build());
        long can = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_STOP;
        session.setPlaybackState(new PlaybackState.Builder().setActions(can)
            .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f).build());
        session.setActive(true);
        main.removeCallbacks(giveUp);
        if (playing) awake.acquire(6 * 3600000L);
        else {
            if (awake.isHeld()) awake.release();
            main.postDelayed(giveUp, 20 * 60000L);
        }
        manager().notify(NOTE, note());
    }

    private void end() {
        main.removeCallbacks(giveUp);
        live = null;
        BookView.listening(false);
        if (awake.isHeld()) awake.release();
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onTaskRemoved(Intent root) {
        end(); // Bookden was swiped away: its reader is gone, and the reading with it
    }

    @Override
    public void onDestroy() {
        if (live == this) {
            live = null;
            BookView.listening(false);
        }
        try {
            unregisterReceiver(unplugged);
        } catch (IllegalArgumentException ignored) {}
        if (awake.isHeld()) awake.release();
        session.release();
        super.onDestroy();
    }

    private NotificationManager manager() {
        return (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
    }

    private Notification.Action button(int icon, String word, String what, int code) {
        Intent i = new Intent(this, ListenService.class).setAction(PRESSED + what);
        PendingIntent p = PendingIntent.getService(this, code, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Action.Builder(android.graphics.drawable.Icon.createWithResource(this, icon), Words.get(this, word), p).build();
    }

    private Notification note() {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (open != null) b.setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        return b.setSmallIcon(R.drawable.ic_stat_listen).setColor(0xFF1F6B5A).setShowWhen(false).setOngoing(playing)
            .setVisibility(Notification.VISIBILITY_PUBLIC).setContentTitle(title).setContentText(text)
            .addAction(button(android.R.drawable.ic_media_previous, "back", "previous", 11))
            .addAction(playing ? button(android.R.drawable.ic_media_pause, "pause", "pause", 12) : button(android.R.drawable.ic_media_play, "play", "play", 13))
            .addAction(button(android.R.drawable.ic_media_next, "on", "next", 14))
            .addAction(button(android.R.drawable.ic_menu_close_clear_cancel, "stop", "stop", 15))
            .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0, 1, 2))
            .build();
    }
}
