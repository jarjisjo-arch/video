package com.bookden.installer;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;

import java.io.File;
import java.security.MessageDigest;

/** What is on this phone, and what is in a file. */
final class Phone {

    static final String BOOKDEN = "com.bookden.reader";
    /** The certificate every Bookden since 2.22 is signed with. */
    static final String KEY = "4ae6e1b2c46c424dc4788ee4da5504fc4dc0140a6b3e57148703c9dd1376cd8e";

    /** One Bookden: installed, or in a file. */
    static final class Copy {
        final String version, key;
        final long code;
        final boolean hidden; // on the phone, but not for this user (a private space, another user, or removed with its data kept)

        Copy(String version, long code, String key, boolean hidden) {
            this.version = version;
            this.code = code;
            this.key = key;
            this.hidden = hidden;
        }

        @Override public String toString() {
            return version + " (" + code + "), key " + (key.isEmpty() ? "unreadable" : key.equals(KEY) ? "OK" : key.substring(0, 12)) + (hidden ? ", hidden" : "");
        }
    }

    private Phone() {}

    static Copy installed(Context c) {
        PackageManager pm = c.getPackageManager();
        try {
            return copy(pm.getPackageInfo(BOOKDEN, flags()), false);
        } catch (PackageManager.NameNotFoundException e) {
            try {
                return copy(pm.getPackageInfo(BOOKDEN, flags() | PackageManager.MATCH_UNINSTALLED_PACKAGES), true);
            } catch (PackageManager.NameNotFoundException none) {
                return null;
            }
        }
    }

    /** What the phone reads in the file; null when it can't read it at all. An empty key: the signature doesn't fit the contents. */
    static Copy in(Context c, File apk) {
        PackageManager pm = c.getPackageManager();
        PackageInfo i = pm.getPackageArchiveInfo(apk.getPath(), flags());
        if (i == null) i = pm.getPackageArchiveInfo(apk.getPath(), 0);
        return i == null || !BOOKDEN.equals(i.packageName) ? null : copy(i, false);
    }

    static String installedBy(Context c) {
        try {
            String by = Build.VERSION.SDK_INT >= 30
                    ? c.getPackageManager().getInstallSourceInfo(BOOKDEN).getInstallingPackageName()
                    : c.getPackageManager().getInstallerPackageName(BOOKDEN);
            return by == null ? "unknown" : by;
        } catch (Exception e) {
            return "nobody";
        }
    }

    /** "samsung SM-A556E, Android 16 (API 36), One UI 8.0, patch 2026-12-01" */
    static String describe() {
        String ui = "";
        try { // Samsung only: 90000 more than the number of its One UI
            int n = Build.VERSION.class.getField("SEM_PLATFORM_INT").getInt(null) - 90000;
            if (n > 0) ui = ", One UI " + n / 10000 + "." + n / 100 % 100;
        } catch (Exception notSamsung) {
            // another maker's phone
        }
        return Build.MANUFACTURER + " " + Build.MODEL + ", Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")" + ui
                + ", patch " + Build.VERSION.SECURITY_PATCH;
    }

    private static int flags() {
        return Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_SIGNATURES : PackageManager.GET_SIGNATURES;
    }

    private static Copy copy(PackageInfo i, boolean hidden) {
        Signature[] s = null;
        if (Build.VERSION.SDK_INT >= 28 && i.signingInfo != null) s = i.signingInfo.getApkContentsSigners();
        if (s == null || s.length == 0) s = i.signatures;
        String key = "";
        if (s != null && s.length > 0) {
            try {
                key = Fetch.hex(MessageDigest.getInstance("SHA-256").digest(s[0].toByteArray()));
            } catch (java.security.NoSuchAlgorithmException e) {
                key = "";
            }
        }
        long code = Build.VERSION.SDK_INT >= 28 ? i.getLongVersionCode() : i.versionCode;
        return new Copy(i.versionName == null ? "?" : i.versionName, code, key, hidden);
    }
}
