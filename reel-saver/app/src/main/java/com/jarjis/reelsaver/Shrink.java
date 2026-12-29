package com.jarjis.reelsaver;

import android.content.Context;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.effect.Presentation;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.DefaultEncoderFactory;
import androidx.media3.transformer.EditedMediaItem;
import androidx.media3.transformer.Effects;
import androidx.media3.transformer.ExportException;
import androidx.media3.transformer.ExportResult;
import androidx.media3.transformer.Transformer;
import androidx.media3.transformer.VideoEncoderSettings;
import java.io.File;
import java.util.Collections;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** Makes a smaller copy of a video that is too big for Claude to open from Drive. */
@UnstableApi
final class Shrink {
    /** Claude's Drive connection opens files up to 10 MB; this leaves a little room. */
    static final long LIMIT = 9_500_000L;

    /** Off the main thread. Returns true when the file is now under the limit; otherwise it is left as it was. */
    static boolean fit(Context c, File f) {
        if (f.length() <= LIMIT) return true;
        File small = new File(c.getCacheDir(), "small.mp4");
        double aim = 8_000_000;
        for (int i = 0; i < 2; i++, aim *= 0.6) {
            small.delete();
            try {
                if (!run(c, f, small, aim)) break;
            } catch (Exception e) { Log.w(SaveService.TAG, "couldn't make a smaller copy", e); break; }
            Log.i(SaveService.TAG, "smaller copy: " + f.length() + " to " + small.length() + " bytes");
            if (small.length() > 0 && small.length() <= LIMIT) return small.renameTo(f);
        }
        small.delete();
        return false;
    }

    private static boolean run(Context c, File from, File to, double bytes) throws Exception {
        long ms;
        int w, h;
        MediaMetadataRetriever m = new MediaMetadataRetriever();
        try {
            m.setDataSource(from.getPath());
            ms = Long.parseLong(m.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
            w = Integer.parseInt(m.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
            h = Integer.parseInt(m.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
            String turn = m.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION);
            if ("90".equals(turn) || "270".equals(turn)) { int x = w; w = h; h = x; }
        } finally { m.release(); }
        int rate = (int) Math.max(120_000, Math.min(3_000_000, bytes * 8000 / Math.max(ms, 1000) - 130_000)); // 130 kbit/s for the sound
        double scale = Math.min(1, (rate < 700_000 ? 480.0 : 720.0) / Math.min(w, h));
        Presentation size = Presentation.createForWidthAndHeight(even(w * scale), even(h * scale), Presentation.LAYOUT_SCALE_TO_FIT);
        CountDownLatch done = new CountDownLatch(1);
        Exception[] wrong = new Exception[1];
        Transformer[] t = new Transformer[1];
        Handler main = new Handler(Looper.getMainLooper());
        main.post(() -> {
            try {
                t[0] = new Transformer.Builder(c)
                    .setVideoMimeType(MimeTypes.VIDEO_H264).setAudioMimeType(MimeTypes.AUDIO_AAC)
                    .setEncoderFactory(new DefaultEncoderFactory.Builder(c)
                        .setRequestedVideoEncoderSettings(new VideoEncoderSettings.Builder().setBitrate(rate).build()).build())
                    .addListener(new Transformer.Listener() {
                        @Override public void onCompleted(Composition x, ExportResult r) { done.countDown(); }
                        @Override public void onError(Composition x, ExportResult r, ExportException e) { wrong[0] = e; done.countDown(); }
                    }).build();
                t[0].start(new EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(from)))
                    .setEffects(new Effects(Collections.emptyList(), Collections.singletonList(size))).build(), to.getPath());
            } catch (Exception e) { wrong[0] = e; done.countDown(); }
        });
        boolean finished = done.await(10, TimeUnit.MINUTES);
        if (!finished) main.post(() -> { if (t[0] != null) t[0].cancel(); });
        if (wrong[0] != null) throw wrong[0];
        return finished;
    }

    private static int even(double n) { return Math.max(2, (int) Math.round(n / 2) * 2); }
}
