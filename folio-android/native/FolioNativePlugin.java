package com.folioreader.app;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Base64;
import android.view.WindowManager;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResult;
import androidx.core.content.IntentCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PermissionState;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * What Folio needs from Android that a web page can't do inside an app: read aloud with the
 * phone's voices, save files where the reader chooses, keep the screen on, receive PDFs that
 * other apps open with Folio or share to it, handle the back button, and remind the reader
 * before their reading streak ends.
 * Called from folio/js/native.js.
 */
@CapacitorPlugin(
    name = "FolioNative",
    permissions = { @Permission(alias = "notifications", strings = { "android.permission.POST_NOTIFICATIONS" }) }
)
public class FolioNativePlugin extends Plugin {

    private static final int CHUNK = 1 << 20;

    @Override
    public void load() {
        // Back: Folio closes whatever is open, or goes back a screen; at the library it asks to leave.
        getActivity()
            .getOnBackPressedDispatcher()
            .addCallback(
                getActivity(),
                new OnBackPressedCallback(true) {
                    @Override
                    public void handleOnBackPressed() {
                        if (hasListeners("back")) notifyListeners("back", new JSObject());
                        else getActivity().moveTaskToBack(true);
                    }
                }
            );
    }

    @PluginMethod
    public void exitApp(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            getActivity().moveTaskToBack(true);
            call.resolve();
        });
    }

    // ---- read aloud ------------------------------------------------------------------------

    private TextToSpeech tts;
    private int ttsState = 0; // 0 not started, 1 starting, 2 ready, -1 no engine
    private final List<PluginCall> waitingCalls = new ArrayList<>();
    private final List<Runnable> waitingWork = new ArrayList<>();
    private final Map<String, PluginCall> speaking = new HashMap<>();

    /** Runs work on the main thread once the phone's speech engine is ready. */
    private void withTts(PluginCall call, Runnable work) {
        getBridge().executeOnMainThread(() -> {
            if (ttsState == 2) {
                work.run();
                return;
            }
            if (ttsState == -1) {
                call.reject("No text-to-speech engine on this phone");
                return;
            }
            waitingCalls.add(call);
            waitingWork.add(work);
            if (ttsState == 1) return;
            ttsState = 1;
            tts = new TextToSpeech(getContext(), (status) -> {
                getBridge().executeOnMainThread(() -> {
                    ttsState = status == TextToSpeech.SUCCESS ? 2 : -1;
                    if (ttsState == 2) tts.setOnUtteranceProgressListener(progress);
                    List<PluginCall> calls = new ArrayList<>(waitingCalls);
                    List<Runnable> works = new ArrayList<>(waitingWork);
                    waitingCalls.clear();
                    waitingWork.clear();
                    for (int i = 0; i < works.size(); i++) {
                        if (ttsState == 2) works.get(i).run();
                        else calls.get(i).reject("No text-to-speech engine on this phone");
                    }
                });
            });
        });
    }

    private final UtteranceProgressListener progress = new UtteranceProgressListener() {
        @Override
        public void onStart(String id) {}

        @Override
        public void onDone(String id) {
            finishUtterance(id, false);
        }

        @Override
        @Deprecated
        public void onError(String id) {
            failUtterance(id);
        }

        @Override
        public void onError(String id, int errorCode) {
            failUtterance(id);
        }

        @Override
        public void onStop(String id, boolean interrupted) {
            finishUtterance(id, true);
        }
    };

    private void finishUtterance(String id, boolean stopped) {
        PluginCall call;
        synchronized (speaking) {
            call = speaking.remove(id);
        }
        if (call == null) return;
        JSObject result = new JSObject();
        result.put("stopped", stopped);
        call.resolve(result);
    }

    private void failUtterance(String id) {
        PluginCall call;
        synchronized (speaking) {
            call = speaking.remove(id);
        }
        if (call != null) call.reject("This sentence couldn't be read aloud");
    }

    @PluginMethod
    public void getVoices(PluginCall call) {
        withTts(call, () -> {
            JSArray list = new JSArray();
            Set<Voice> voices = null;
            try {
                voices = tts.getVoices();
            } catch (Exception e) {
                Logger.warn("FolioNative", "getVoices failed: " + e.getMessage());
            }
            if (voices != null) {
                for (Voice v : voices) {
                    Set<String> features = v.getFeatures();
                    if (features != null && features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) continue;
                    JSObject o = new JSObject();
                    o.put("id", v.getName());
                    o.put("lang", v.getLocale().toLanguageTag());
                    o.put("network", v.isNetworkConnectionRequired());
                    o.put("quality", v.getQuality());
                    list.put(o);
                }
            }
            JSObject result = new JSObject();
            result.put("voices", list);
            Voice def = null;
            try {
                def = tts.getDefaultVoice();
            } catch (Exception ignored) {}
            if (def != null) result.put("defaultVoice", def.getName());
            call.resolve(result);
        });
    }

    @PluginMethod
    public void speak(PluginCall call) {
        final String text = call.getString("text", "");
        final float rate = call.getFloat("rate", 1f);
        final String voiceId = call.getString("voice");
        final String lang = call.getString("lang");
        withTts(call, () -> {
            Voice chosen = null;
            if (voiceId != null) {
                Set<Voice> voices = tts.getVoices();
                if (voices != null) {
                    for (Voice v : voices) {
                        if (v.getName().equals(voiceId)) {
                            chosen = v;
                            break;
                        }
                    }
                }
            }
            if (chosen != null) tts.setVoice(chosen);
            else if (lang != null && !lang.isEmpty()) tts.setLanguage(Locale.forLanguageTag(lang));
            else {
                Voice def = tts.getDefaultVoice();
                if (def != null) tts.setVoice(def);
            }
            tts.setSpeechRate(rate);
            String id = UUID.randomUUID().toString();
            synchronized (speaking) {
                speaking.put(id, call);
            }
            int res = tts.speak(text, TextToSpeech.QUEUE_FLUSH, new Bundle(), id);
            if (res != TextToSpeech.SUCCESS) failUtterance(id);
        });
    }

    @PluginMethod
    public void stopSpeaking(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            if (tts != null && ttsState == 2) tts.stop();
            List<PluginCall> pending;
            synchronized (speaking) {
                pending = new ArrayList<>(speaking.values());
                speaking.clear();
            }
            for (PluginCall c : pending) {
                JSObject r = new JSObject();
                r.put("stopped", true);
                c.resolve(r);
            }
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        if (tts != null) {
            tts.stop();
            tts.shutdown();
            tts = null;
            ttsState = 0;
        }
        super.handleOnDestroy();
    }

    // ---- saving files (backups, notes, PDFs) ------------------------------------------------

    private final Map<String, File> outgoing = new HashMap<>();

    private File outgoingFile(String id, boolean remove) {
        synchronized (outgoing) {
            return remove ? outgoing.remove(id) : outgoing.get(id);
        }
    }

    @PluginMethod
    public void fileStart(PluginCall call) {
        try {
            File dir = new File(getContext().getCacheDir(), "outgoing");
            if (!dir.isDirectory() && !dir.mkdirs()) throw new Exception("no cache folder");
            File f = File.createTempFile("save", ".part", dir);
            String id = UUID.randomUUID().toString();
            synchronized (outgoing) {
                outgoing.put(id, f);
            }
            JSObject r = new JSObject();
            r.put("id", id);
            call.resolve(r);
        } catch (Exception e) {
            call.reject("Couldn't prepare the file: " + e.getMessage());
        }
    }

    @PluginMethod
    public void fileAppend(PluginCall call) {
        File f = outgoingFile(call.getString("id", ""), false);
        if (f == null) {
            call.reject("Unknown file");
            return;
        }
        try (FileOutputStream out = new FileOutputStream(f, true)) {
            out.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
            call.resolve();
        } catch (Exception e) {
            call.reject("Couldn't write the file: " + e.getMessage());
        }
    }

    /** Opens Android's "Save as" screen, then copies the prepared file to the place chosen. */
    @PluginMethod
    public void fileSave(PluginCall call) {
        if (outgoingFile(call.getString("id", ""), false) == null) {
            call.reject("Unknown file");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(call.getString("mime", "application/octet-stream"));
        intent.putExtra(Intent.EXTRA_TITLE, call.getString("name", "Folio file"));
        startActivityForResult(call, intent, "fileSaved");
    }

    @ActivityCallback
    private void fileSaved(PluginCall call, ActivityResult result) {
        if (call == null) return;
        final File f = outgoingFile(call.getString("id", ""), true);
        final Uri uri = result.getData() != null ? result.getData().getData() : null;
        if (result.getResultCode() != Activity.RESULT_OK || uri == null || f == null) {
            if (f != null) f.delete();
            JSObject r = new JSObject();
            r.put("saved", false);
            call.resolve(r);
            return;
        }
        execute(() -> {
            try (InputStream in = new FileInputStream(f); OutputStream out = getContext().getContentResolver().openOutputStream(uri, "w")) {
                if (out == null) throw new Exception("the chosen place can't be written");
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                JSObject r = new JSObject();
                r.put("saved", true);
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Couldn't save the file: " + e.getMessage());
            } finally {
                f.delete();
            }
        });
    }

    // ---- keep the screen on while reading --------------------------------------------------

    @PluginMethod
    public void keepAwake(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", true));
        getBridge().executeOnMainThread(() -> {
            if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve();
        });
    }

    // ---- PDFs opened with Folio ("Open with") or shared to it -------------------------------

    private final List<Uri> incoming = new ArrayList<>();
    private final Map<String, File> received = new HashMap<>();

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent == null) return;
        String action = intent.getAction();
        List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_VIEW.equals(action) && intent.getData() != null) {
            uris.add(intent.getData());
        } else if (Intent.ACTION_SEND.equals(action)) {
            Uri u = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri.class);
            if (u != null) uris.add(u);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri.class);
            if (list != null) uris.addAll(list);
        }
        if (uris.isEmpty()) return;
        // Read each PDF once, even if Android hands the same intent over again.
        intent.setAction(Intent.ACTION_MAIN);
        synchronized (incoming) {
            incoming.addAll(uris);
        }
        notifyListeners("incoming", new JSObject(), true);
    }

    /** Copies the PDFs waiting to be added into the app's cache and lists them. */
    @PluginMethod
    public void takeIncoming(PluginCall call) {
        List<Uri> uris;
        synchronized (incoming) {
            uris = new ArrayList<>(incoming);
            incoming.clear();
        }
        JSArray files = new JSArray();
        ContentResolver resolver = getContext().getContentResolver();
        for (Uri uri : uris) {
            try {
                String name = null;
                if ("content".equals(uri.getScheme())) {
                    try (Cursor c = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
                        if (c != null && c.moveToFirst() && !c.isNull(0)) name = c.getString(0);
                    } catch (Exception ignored) {}
                }
                if (name == null) name = uri.getLastPathSegment();
                if (name == null || name.isEmpty()) name = "Shared.pdf";
                File dir = new File(getContext().getCacheDir(), "incoming");
                if (!dir.isDirectory() && !dir.mkdirs()) throw new Exception("no cache folder");
                File f = File.createTempFile("in", ".pdf", dir);
                try (InputStream in = resolver.openInputStream(uri); OutputStream out = new FileOutputStream(f)) {
                    if (in == null) throw new Exception("can't open " + uri);
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                String id = UUID.randomUUID().toString();
                synchronized (received) {
                    received.put(id, f);
                }
                JSObject o = new JSObject();
                o.put("id", id);
                o.put("name", name);
                o.put("size", f.length());
                files.put(o);
            } catch (Exception e) {
                Logger.warn("FolioNative", "Couldn't read an incoming PDF: " + e.getMessage());
            }
        }
        JSObject r = new JSObject();
        r.put("files", files);
        call.resolve(r);
    }

    /** One piece of a received PDF, base64-encoded. */
    @PluginMethod
    public void readIncoming(PluginCall call) {
        File f;
        synchronized (received) {
            f = received.get(call.getString("id", ""));
        }
        if (f == null) {
            call.reject("Unknown file");
            return;
        }
        long offset = Math.max(0, number(call, "offset", 0));
        int length = (int) Math.max(1, Math.min(number(call, "length", CHUNK), 4 * CHUNK));
        try (RandomAccessFile raf = new RandomAccessFile(f, "r")) {
            long total = raf.length();
            int n = (int) Math.max(0, Math.min(length, total - offset));
            byte[] buf = new byte[n];
            raf.seek(offset);
            raf.readFully(buf);
            JSObject r = new JSObject();
            r.put("data", Base64.encodeToString(buf, Base64.NO_WRAP));
            r.put("done", offset + n >= total);
            call.resolve(r);
        } catch (Exception e) {
            call.reject("Couldn't read the file: " + e.getMessage());
        }
    }

    /** A number sent from JavaScript, whichever Java type the JSON parser chose for it. */
    private static long number(PluginCall call, String name, long fallback) {
        Object v = call.getData().opt(name);
        return v instanceof Number ? ((Number) v).longValue() : fallback;
    }

    @PluginMethod
    public void releaseIncoming(PluginCall call) {
        File f;
        synchronized (received) {
            f = received.remove(call.getString("id", ""));
        }
        if (f != null) f.delete();
        call.resolve();
    }

    // ---- reading-streak reminders ---------------------------------------------------------

    /** Replaces the scheduled reminders with these: [{ id, at, title, body }] (see ReminderReceiver). */
    @PluginMethod
    public void setReminders(PluginCall call) {
        try {
            JSArray items = call.getArray("items");
            ReminderReceiver.schedule(getContext(), items == null ? new JSArray() : items);
            call.resolve();
        } catch (Exception e) {
            call.reject("Couldn't set the reminders", e);
        }
    }

    @PluginMethod
    public void notificationsState(PluginCall call) {
        JSObject r = new JSObject();
        r.put("granted", ReminderReceiver.allowed(getContext()));
        r.put("canAsk", Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED);
        call.resolve(r);
    }

    /** Asks for permission to show notifications where Android needs one (13 and later). */
    @PluginMethod
    public void requestNotifications(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notificationsAnswered");
            return;
        }
        notificationsState(call);
    }

    @PermissionCallback
    private void notificationsAnswered(PluginCall call) {
        notificationsState(call);
    }
}
