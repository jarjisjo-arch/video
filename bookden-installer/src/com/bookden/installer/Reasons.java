package com.bookden.installer;

/** Android's reasons for refusing an app, in plain words: what happened, and what to do. */
final class Reasons {

    // PackageInstaller's numbers
    static final int BLOCKED = 2, ABORTED = 3, INVALID = 4, CONFLICT = 5, STORAGE = 6, INCOMPATIBLE = 7;

    final String what, todo;

    private Reasons(String what, String todo) {
        this.what = what;
        this.todo = todo;
    }

    /**
     * @param status  PackageInstaller.EXTRA_STATUS
     * @param message PackageInstaller.EXTRA_STATUS_MESSAGE, Android's own words
     * @param old     the Bookden on the phone, or null
     */
    static Reasons of(int status, String message, Phone.Copy old) {
        String m = message == null ? "" : message.toUpperCase(java.util.Locale.ROOT);
        boolean seen = old != null && !old.hidden;
        if (has(m, "VERSION_DOWNGRADE", "DOWNGRADE DETECTED")) {
            return seen
                    ? new Reasons("The Bookden on this phone (" + old.version + ") is newer than this one.", "You don't need this one: keep the Bookden you have.")
                    : new Reasons("The phone still remembers a newer Bookden, though it isn't in your apps.", "It may be in a private space (Secure Folder, PrivateSpace), in a cloned app, or under another user of this phone. Remove it there, then try again.");
        }
        if (has(m, "UPDATE_INCOMPATIBLE", "SIGNATURES DO NOT MATCH", "INCONSISTENT_CERTIFICATES", "SIGNATURES ARE INCONSISTENT")) {
            return seen
                    ? new Reasons("The Bookden on this phone was signed with a different key, so Android won't put this one over it.",
                            "In Bookden, use Settings → Back up everything. Then uninstall Bookden, come back here and tap the button again. Restore the backup in the new Bookden.")
                    : new Reasons("Another copy of Bookden, signed with a different key, is still on this phone, though it isn't in your apps.",
                            "It may be in a private space (Secure Folder, PrivateSpace), in a cloned app, or under another user of this phone. Remove it there, then try again.");
        }
        if (status == STORAGE || has(m, "INSUFFICIENT_STORAGE", "NOT ENOUGH SPACE", "NO SPACE LEFT"))
            return new Reasons("There isn't enough free space on the phone.", "Free about 500 MB, then try again.");
        if (status == INCOMPATIBLE || has(m, "NO_MATCHING_ABIS", "CPU_ABI", "OLDER_SDK"))
            return new Reasons("This phone can't run this version of Bookden.", "Send a picture of this screen, so the app can be changed.");
        if (has(m, "VERIFICATION_FAILURE", "VERIFICATION_TIMEOUT", "DEVELOPER_VERIFICATION", "PLAY PROTECT"))
            return new Reasons("The phone's safety check (Google Play Protect) stopped it.", "Send a picture of this screen, and of what Play Protect says if it shows something.");
        if (status == BLOCKED || has(m, "USER_RESTRICTED", "BLOCKED BY", "POLICY"))
            return new Reasons("A setting on this phone blocks apps from outside its stores.", "On a Samsung, look at Settings → Security and privacy → Auto Blocker. Then try again.");
        if (status == ABORTED)
            return new Reasons("The question was closed before the app was installed.", "Tap the button again, and choose Update (or Install) when the phone asks.");
        if (has(m, "DID NOT VERIFY", "NO_CERTIFICATES"))
            return new Reasons("The file was whole when it arrived, and no longer was when the phone read it. That points to the phone's storage.",
                    "Restart the phone, free some space, then try again. If it happens again, send a picture of this screen.");
        if (status == INVALID)
            return new Reasons("The phone calls the file invalid. The file itself is right: it was checked just now.", "Send a picture of this screen. The lines below hold the exact reason.");
        return new Reasons("The phone refused it.", "Send a picture of this screen. The lines below hold the exact reason.");
    }

    static Reasons said(String what, String todo) {
        return new Reasons(what, todo);
    }

    private static boolean has(String m, String... words) {
        for (String w : words) if (m.contains(w)) return true;
        return false;
    }
}
