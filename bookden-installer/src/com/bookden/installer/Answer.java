package com.bookden.installer;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Bundle;

import java.util.Arrays;
import java.util.List;
import java.util.TreeSet;

/** The phone's answer to an install: a question for the reader, "done", or why not. */
public final class Answer extends BroadcastReceiver {

    private static final String LEGACY_STATUS = "android.content.pm.extra.LEGACY_STATUS";
    private static final List<String> TOLD = Arrays.asList(PackageInstaller.EXTRA_STATUS, PackageInstaller.EXTRA_STATUS_MESSAGE, LEGACY_STATUS,
            PackageInstaller.EXTRA_SESSION_ID, PackageInstaller.EXTRA_PACKAGE_NAME, "android.content.pm.extra.PRE_APPROVAL");

    @Override public void onReceive(Context c, Intent i) {
        int id = i.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, 0), status = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Job.get(c).ask(id, (Intent) i.getParcelableExtra(Intent.EXTRA_INTENT));
            return;
        }
        Job.get(c).answered(id, status, i.getIntExtra(LEGACY_STATUS, 0), i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE), more(i.getExtras()));
    }

    /** What a phone's maker or a newer Android adds to its answer. */
    private static String more(Bundle b) {
        StringBuilder s = new StringBuilder();
        try {
            for (String k : new TreeSet<>(b.keySet())) {
                Object v = TOLD.contains(k) ? null : b.get(k);
                if (v instanceof String || v instanceof Number || v instanceof Boolean) s.append("\n").append(k.substring(k.lastIndexOf('.') + 1)).append(": ").append(v);
            }
        } catch (RuntimeException e) {
            s.append("\n").append(e);
        }
        return s.toString();
    }
}
