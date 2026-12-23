package com.bookden.installer;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

/** The phone's answer to an install: a question for the reader, "done", or why not. */
public final class Answer extends BroadcastReceiver {

    @Override public void onReceive(Context c, Intent i) {
        int status = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Job.get(c).ask((Intent) i.getParcelableExtra(Intent.EXTRA_INTENT));
            return;
        }
        Job.get(c).answered(status, i.getIntExtra("android.content.pm.extra.LEGACY_STATUS", 0), i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
    }
}
