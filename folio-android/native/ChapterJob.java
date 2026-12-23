package com.bookden.reader;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

/**
 * Prepares the next chapters by itself while the phone charges: Android starts this when the phone is plugged in
 * (also with Bookden closed, and after a restart) and stops it when it is unplugged. The work goes on from the last
 * line made, so being stopped costs nothing. It stays on while ChapterService does the work, so that Android starts
 * it again should Bookden be closed on the way.
 */
public class ChapterJob extends JobService implements ChapterWorker.Watcher {

    private static final int ID = 7301;
    private static volatile ChapterJob live;

    private final Handler main = new Handler(Looper.getMainLooper());
    private JobParameters params;

    static boolean isRunning() {
        return live != null;
    }

    /** Asks Android to start this when the phone charges, if there is anything to do then; otherwise takes it back. */
    static void schedule(Context c) {
        if (live != null) return; // it looks again when it ends
        JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (js == null) return;
        if (!ChapterWorker.get(c).hasWorkForCharging()) {
            js.cancel(ID);
            return;
        }
        try {
            js.schedule(new JobInfo.Builder(ID, new ComponentName(c, ChapterJob.class))
                .setRequiresCharging(true)
                .setPersisted(true)
                .setBackoffCriteria(60000, JobInfo.BACKOFF_POLICY_LINEAR)
                .build());
        } catch (RuntimeException e) {
            Log.w("BookdenChapters", "couldn't schedule", e);
        }
    }

    /** The notification service couldn't start after all: the work goes on in this job, or in the next one. */
    static void carryOn(Context c) {
        if (live != null) ChapterWorker.get(c).start();
        else schedule(c);
    }

    @Override
    public boolean onStartJob(JobParameters p) {
        ChapterWorker worker = ChapterWorker.get(this);
        live = this;
        params = p;
        if (!worker.hasWork()) {
            done();
            return false;
        }
        worker.watch(this);
        // with a notification when Android allows it (it can take its time then); else quietly, as a job
        if (!ChapterService.start(this)) worker.start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters p) {
        done();
        ChapterWorker worker = ChapterWorker.get(this);
        if (!ChapterService.isRunning()) worker.stop("job");
        return worker.hasWorkForCharging();
    }

    @Override
    public void chapters(boolean idle) {
        if (idle) main.post(this::look);
    }

    private void look() {
        if (live != this || ChapterWorker.get(this).running()) return;
        JobParameters p = params;
        done();
        jobFinished(p, false);
        schedule(this); // for what is left, when the phone charges again
    }

    private void done() {
        params = null;
        if (live == this) live = null;
        ChapterWorker.get(this).unwatch(this);
    }

    @Override
    public void onDestroy() {
        done();
        super.onDestroy();
    }
}
