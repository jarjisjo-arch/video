package com.bookden.reader;

import android.accounts.Account;
import android.app.Activity;
import android.app.ActivityManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Process;
import android.provider.OpenableColumns;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Base64;
import android.view.WindowManager;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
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
import com.google.android.gms.auth.GoogleAuthUtil;
import com.google.android.gms.auth.api.identity.AuthorizationClient;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.ConnectionResult;
import com.google.android.gms.common.GoogleApiAvailability;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.CommonStatusCodes;
import com.google.android.gms.common.api.Scope;
import com.google.android.gms.tasks.Task;
import com.google.mlkit.common.model.DownloadConditions;
import com.google.mlkit.common.model.RemoteModelManager;
import com.google.mlkit.nl.languageid.IdentifiedLanguage;
import com.google.mlkit.nl.languageid.LanguageIdentification;
import com.google.mlkit.nl.languageid.LanguageIdentifier;
import com.google.mlkit.nl.translate.TranslateLanguage;
import com.google.mlkit.nl.translate.TranslateRemoteModel;
import com.google.mlkit.nl.translate.Translation;
import com.google.mlkit.nl.translate.Translator;
import com.google.mlkit.nl.translate.TranslatorOptions;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.json.JSONObject;
import com.bookden.llm.LocalLlm;

/**
 * What Bookden needs from Android that a web page can't do inside an app: read aloud with the
 * phone's voices, save files where the reader chooses, keep the screen on, receive PDFs that
 * other apps open with Bookden or share to it, handle the back button, remind the reader
 * before their reading streak ends, translate passages on the phone, and get the reader's
 * permission to keep Bookden's backup in their Google Drive, and read aloud with the natural
 * voice (Kokoro, on the phone) with a voice for each character, which a small on-phone model
 * helps to tell apart (see NaturalVoice, VoicePacks and com.bookden.llm.LocalLlm).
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
        // Google's account and permission screens for the Drive backup (see googleAuth)
        authLauncher = getBridge().registerForActivityResult(new ActivityResultContracts.StartIntentSenderForResult(), this::onAuthResult);
        // Back: Bookden closes whatever is open, or goes back a screen; at the library it asks to leave.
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
        if (voice != null) voice.destroy();
        if (llm != null) {
            llm.cancel();
            llmWork.execute(llm::unload);
        }
        if (tts != null) {
            tts.stop();
            tts.shutdown();
            tts = null;
            ttsState = 0;
        }
        closeTranslators(null);
        if (languageId != null) {
            languageId.close();
            languageId = null;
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
        intent.putExtra(Intent.EXTRA_TITLE, call.getString("name", "Bookden file"));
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

    // ---- PDFs opened with Bookden ("Open with") or shared to it -------------------------------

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

    // ---- translation on the phone (Google ML Kit) ------------------------------------------------
    // Each language is a model of about 30 MB that is downloaded once, when the reader agrees to it;
    // after that, passages are translated offline and never leave the phone.

    private final Map<String, Translator> translators = new HashMap<>();
    private LanguageIdentifier languageId;

    /** The ML Kit code for a language tag ("ar", "en-US", "iw"), or null if it can't be translated. */
    private static String translatable(String tag) {
        if (tag == null || tag.isEmpty() || tag.equals("und")) return null;
        String t = tag.toLowerCase(Locale.ROOT);
        if (t.startsWith("iw")) t = "he";
        if (t.startsWith("in")) t = "id";
        String code = TranslateLanguage.fromLanguageTag(t);
        if (code == null && t.contains("-")) code = TranslateLanguage.fromLanguageTag(t.substring(0, t.indexOf('-')));
        return code;
    }

    private static DownloadConditions anyNetwork() {
        return new DownloadConditions.Builder().build();
    }

    private Translator translatorFor(String from, String to) {
        String key = from + ">" + to;
        synchronized (translators) {
            Translator tr = translators.get(key);
            if (tr == null) {
                tr = Translation.getClient(new TranslatorOptions.Builder().setSourceLanguage(from).setTargetLanguage(to).build());
                translators.put(key, tr);
            }
            return tr;
        }
    }

    private void closeTranslators(String lang) {
        synchronized (translators) {
            List<String> gone = new ArrayList<>();
            for (Map.Entry<String, Translator> e : translators.entrySet()) {
                if (lang == null || e.getKey().startsWith(lang + ">") || e.getKey().endsWith(">" + lang)) {
                    e.getValue().close();
                    gone.add(e.getKey());
                }
            }
            for (String k : gone) translators.remove(k);
        }
    }

    /** { languages: every code ML Kit translates, downloaded: the ones on this phone }. */
    @PluginMethod
    public void translateInfo(PluginCall call) {
        final JSArray all = new JSArray();
        for (String l : TranslateLanguage.getAllLanguages()) all.put(l);
        RemoteModelManager.getInstance()
            .getDownloadedModels(TranslateRemoteModel.class)
            .addOnSuccessListener((models) -> {
                JSArray have = new JSArray();
                for (TranslateRemoteModel m : models) have.put(m.getLanguage());
                JSObject r = new JSObject();
                r.put("languages", all);
                r.put("downloaded", have);
                call.resolve(r);
            })
            .addOnFailureListener((e) -> call.reject("Couldn't list the translation languages: " + e.getMessage()));
    }

    /** { lang: the passage's language as an ML Kit code, or "" when unsure, confidence }. */
    @PluginMethod
    public void detectLanguage(PluginCall call) {
        String text = call.getString("text", "");
        if (text.length() > 2000) text = text.substring(0, 2000);
        if (languageId == null) languageId = LanguageIdentification.getClient();
        languageId
            .identifyPossibleLanguages(text)
            .addOnSuccessListener((found) -> {
                String best = "";
                float conf = 0f;
                for (IdentifiedLanguage l : found) {
                    String code = translatable(l.getLanguageTag());
                    if (code != null && l.getConfidence() > conf) {
                        best = code;
                        conf = l.getConfidence();
                    }
                }
                JSObject r = new JSObject();
                r.put("lang", best);
                r.put("confidence", conf);
                call.resolve(r);
            })
            .addOnFailureListener((e) -> {
                JSObject r = new JSObject();
                r.put("lang", "");
                r.put("confidence", 0);
                call.resolve(r);
            });
    }

    /** { text } — the passage in the other language. Bookden downloads the languages first. */
    @PluginMethod
    public void translate(PluginCall call) {
        final String text = call.getString("text", "");
        final String from = translatable(call.getString("from"));
        final String to = translatable(call.getString("to"));
        if (from == null || to == null) {
            call.reject("This language can't be translated on the phone");
            return;
        }
        if (from.equals(to) || text.trim().isEmpty()) {
            JSObject r = new JSObject();
            r.put("text", text);
            call.resolve(r);
            return;
        }
        final Translator tr = translatorFor(from, to);
        tr
            .downloadModelIfNeeded(anyNetwork())
            .onSuccessTask((ignored) -> tr.translate(text))
            .addOnSuccessListener((out) -> {
                JSObject r = new JSObject();
                r.put("text", out);
                call.resolve(r);
            })
            .addOnFailureListener((e) -> call.reject("Couldn't translate: " + e.getMessage()));
    }

    /** Downloads a language (about 30 MB) so passages can be translated to and from it offline. */
    @PluginMethod
    public void downloadLanguage(PluginCall call) {
        final String lang = translatable(call.getString("lang"));
        if (lang == null) {
            call.reject("This language can't be translated on the phone");
            return;
        }
        RemoteModelManager.getInstance()
            .download(new TranslateRemoteModel.Builder(lang).build(), anyNetwork())
            .addOnSuccessListener((v) -> call.resolve())
            .addOnFailureListener((e) -> call.reject("Couldn't download the language: " + e.getMessage()));
    }

    /** Removes a downloaded language from the phone to free its space. */
    @PluginMethod
    public void deleteLanguage(PluginCall call) {
        final String lang = translatable(call.getString("lang"));
        if (lang == null) {
            call.resolve();
            return;
        }
        closeTranslators(lang);
        RemoteModelManager.getInstance()
            .deleteDownloadedModel(new TranslateRemoteModel.Builder(lang).build())
            .addOnSuccessListener((v) -> call.resolve())
            .addOnFailureListener((e) -> call.reject("Couldn't remove the language: " + e.getMessage()));
    }

    // ---- Google Drive backup: access to the reader's Drive (Google Identity Services) ----------
    // Bookden keeps its backup in the hidden app folder of the reader's own Google Drive. The first
    // time, Google asks which account to use and whether Bookden may keep its data there; after that
    // an access token (good for an hour) comes back without asking. folio/js/sync.js and gdrive.js
    // make the Drive calls with it. Google only answers if the Google Cloud project that owns Bookden has an
    // Android client for this package and signing key (see folio/README.md).

    private static final String DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.appdata";
    private ActivityResultLauncher<IntentSenderRequest> authLauncher;
    private PluginCall authCall;

    private static List<Scope> driveScopes() {
        return new ArrayList<>(Collections.singletonList(new Scope(DRIVE_SCOPE)));
    }

    /** Asks for this account, so a phone with several Google accounts doesn't show the chooser
     * every time. Looked up by name because not every version of the library has it. */
    private static void requestAccount(AuthorizationRequest.Builder b, String email) {
        if (email == null || email.isEmpty()) return;
        try {
            b.getClass().getMethod("setAccount", Account.class).invoke(b, new Account(email, "com.google"));
        } catch (Exception e) {
            Logger.debug("FolioNative", "AuthorizationRequest.Builder.setAccount unavailable: " + e);
        }
    }

    /** The code folio/js/sync.js acts on: cancelled, not-configured, network, needs-consent or failed. */
    private static String authCode(Exception e) {
        if (e instanceof ApiException) {
            int s = ((ApiException) e).getStatusCode();
            if (s == CommonStatusCodes.CANCELED) return "cancelled";
            if (s == CommonStatusCodes.DEVELOPER_ERROR) return "not-configured";
            if (s == CommonStatusCodes.NETWORK_ERROR) return "network";
            if (s == CommonStatusCodes.SIGN_IN_REQUIRED) return "needs-consent";
        }
        return "failed";
    }

    private static void rejectAuth(PluginCall call, Exception e) {
        String msg = e.getMessage() != null ? e.getMessage() : e.toString();
        call.reject(msg, authCode(e));
    }

    private static void resolveToken(PluginCall call, AuthorizationResult r) {
        String token = r.getAccessToken();
        if (token == null || token.isEmpty()) {
            call.reject("Google didn't give Bookden access to Drive", "failed");
            return;
        }
        JSObject o = new JSObject();
        o.put("token", token);
        call.resolve(o);
    }

    /**
     * { token } for Bookden's folder in the reader's Drive. { account } asks for that Google account.
     * Only with { interactive: true } may Google's account and permission screens open; without
     * it a call that needs them fails with the code "needs-consent".
     */
    @PluginMethod
    public void googleAuth(PluginCall call) {
        final boolean interactive = Boolean.TRUE.equals(call.getBoolean("interactive", false));
        if (GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(getContext()) != ConnectionResult.SUCCESS) {
            call.reject("Google Play services isn't available on this phone", "no-play-services");
            return;
        }
        AuthorizationRequest.Builder b = AuthorizationRequest.builder().setRequestedScopes(driveScopes());
        requestAccount(b, call.getString("account", ""));
        AuthorizationRequest request;
        try {
            request = b.build();
        } catch (Exception e) {
            rejectAuth(call, e);
            return;
        }
        Identity.getAuthorizationClient(getActivity())
            .authorize(request)
            .addOnSuccessListener((result) -> {
                if (!result.hasResolution()) {
                    resolveToken(call, result);
                    return;
                }
                PendingIntent pi = result.getPendingIntent();
                if (!interactive || pi == null || authLauncher == null) {
                    call.reject("Google needs you to choose an account and allow access", "needs-consent");
                    return;
                }
                if (authCall != null) authCall.reject("Another sign-in started", "cancelled");
                authCall = call;
                try {
                    authLauncher.launch(new IntentSenderRequest.Builder(pi.getIntentSender()).build());
                } catch (Exception e) {
                    authCall = null;
                    call.reject("Couldn't open Google's sign-in: " + e.getMessage(), "failed");
                }
            })
            .addOnFailureListener((e) -> rejectAuth(call, e));
    }

    private void onAuthResult(ActivityResult res) {
        PluginCall call = authCall;
        authCall = null;
        if (call == null) return;
        if (res.getData() == null) {
            call.reject("Sign-in was cancelled", "cancelled");
            return;
        }
        try {
            resolveToken(call, Identity.getAuthorizationClient(getActivity()).getAuthorizationResultFromIntent(res.getData()));
        } catch (ApiException e) {
            rejectAuth(call, e);
        }
    }

    // clearToken and revokeAccess came to AuthorizationClient late; they are looked up by name, so
    // Bookden builds with any version of the library and uses them where they are there.

    /** Builds one of the identity requests (ClearTokenRequest, RevokeAccessRequest) by name. */
    private static Object identityRequest(String name, Object[][] setters) throws Exception {
        Class<?> cls = Class.forName("com.google.android.gms.auth.api.identity." + name);
        Object b = cls.getMethod("builder").invoke(null);
        for (Object[] set : setters) b.getClass().getMethod((String) set[0], (Class<?>) set[1]).invoke(b, set[2]);
        return b.getClass().getMethod("build").invoke(b);
    }

    /** Runs a call on the AuthorizationClient by name; null when this library doesn't have it. */
    private Task<?> identityCall(String method, Object request) {
        try {
            AuthorizationClient client = Identity.getAuthorizationClient(getActivity());
            return (Task<?>) AuthorizationClient.class.getMethod(method, request.getClass()).invoke(client, request);
        } catch (Throwable e) {
            Logger.debug("FolioNative", "AuthorizationClient." + method + " unavailable: " + e);
            return null;
        }
    }

    /** Takes a token out of Google Play services' cache, then runs done. */
    private void clearCachedToken(String token, Runnable done) {
        Task<?> task = null;
        try {
            task = identityCall("clearToken", identityRequest("ClearTokenRequest", new Object[][] { { "setToken", String.class, token } }));
        } catch (Throwable e) {
            Logger.debug("FolioNative", "ClearTokenRequest unavailable: " + e);
        }
        if (task != null) {
            task.addOnCompleteListener((t) -> done.run());
            return;
        }
        // the older way; it may not run on the main thread
        new Thread(() -> {
            try {
                GoogleAuthUtil.clearToken(getContext(), token);
            } catch (Exception e) {
                Logger.debug("FolioNative", "clearToken: " + e);
            }
            done.run();
        }).start();
    }

    /** Forgets a token that Drive turned down, so the next googleAuth gets a fresh one. */
    @PluginMethod
    public void googleClearToken(PluginCall call) {
        String token = call.getString("token", "");
        if (token == null || token.isEmpty()) {
            call.resolve();
            return;
        }
        clearCachedToken(token, call::resolve);
    }

    /**
     * Disconnect: withdraws Bookden's access to the account (the backup itself stays in Drive). Where
     * the library can't withdraw it, the reader can in their Google Account; Bookden forgets it anyway.
     */
    @PluginMethod
    public void googleSignOut(PluginCall call) {
        final String token = call.getString("token", "");
        final String email = call.getString("account", "");
        Runnable revoke = () -> {
            Task<?> task = null;
            if (email != null && !email.isEmpty()) {
                try {
                    task = identityCall("revokeAccess", identityRequest("RevokeAccessRequest", new Object[][] {
                        { "setAccount", Account.class, new Account(email, "com.google") },
                        { "setScopes", List.class, driveScopes() },
                    }));
                } catch (Throwable e) {
                    Logger.debug("FolioNative", "RevokeAccessRequest unavailable: " + e);
                }
            }
            if (task != null) task.addOnCompleteListener((t) -> call.resolve());
            else call.resolve();
        };
        if (token == null || token.isEmpty()) revoke.run();
        else clearCachedToken(token, revoke);
    }

    // ---- natural voice: Kokoro on the phone, and a small model that tells who is speaking -------------

    private NaturalVoice voice;
    private LocalLlm llm;
    private String llmPath = "";
    private final ExecutorService voiceWork = Executors.newCachedThreadPool();
    // the model works in the background, behind the voice (whose sentences must be ready in time)
    private final ExecutorService llmWork = Executors.newSingleThreadExecutor((r) -> new Thread(() -> {
        Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND);
        r.run();
    }, "bookden-llm"));

    private synchronized NaturalVoice voice() {
        if (voice == null) {
            voice = new NaturalVoice(getContext());
            voice.setOnInterrupted(() -> notifyListeners("voiceInterrupted", new JSObject()));
        }
        return voice;
    }

    private static JSObject toJs(Map<String, Object> m) {
        JSObject o = new JSObject();
        for (Map.Entry<String, Object> e : m.entrySet()) o.put(e.getKey(), e.getValue());
        return o;
    }

    private static String why(Throwable e) {
        Throwable c = e instanceof ExecutionException && e.getCause() != null ? e.getCause() : e;
        return c.getMessage() != null ? c.getMessage() : c.toString();
    }

    /** What this phone can do: { engine, llm, cores, memory (bytes), free (bytes) }. */
    @PluginMethod
    public void voiceInfo(PluginCall call) {
        voiceWork.execute(() -> {
            JSObject r = new JSObject();
            r.put("engine", NaturalVoice.available());
            if (!NaturalVoice.available()) r.put("engineError", NaturalVoice.LIBRARY_ERROR);
            boolean llmOk = LocalLlm.available();
            r.put("llm", llmOk);
            if (!llmOk) r.put("llmError", LocalLlm.error());
            r.put("cores", Runtime.getRuntime().availableProcessors());
            r.put("threads", NaturalVoice.defaultThreads());
            ActivityManager am = (ActivityManager) getContext().getSystemService(android.content.Context.ACTIVITY_SERVICE);
            if (am != null) {
                ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
                am.getMemoryInfo(mi);
                r.put("memory", mi.totalMem);
            }
            try {
                r.put("free", VoicePacks.freeSpace(getContext()));
            } catch (Exception ignored) {}
            call.resolve(r);
        });
    }

    /** The list of downloadable packs (a small JSON file on Bookden's GitHub release). */
    @PluginMethod
    public void voiceManifest(PluginCall call) {
        final String url = call.getString("url", "");
        voiceWork.execute(() -> {
            try {
                JSObject r = new JSObject();
                r.put("text", VoicePacks.fetchText(url));
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Couldn't get the list of voices: " + why(e), "network");
            }
        });
    }

    @PluginMethod
    public void voicePackDownload(PluginCall call) {
        try {
            VoicePacks.download(getContext(), call.getString("pack", ""), call.getString("url", ""), call.getString("version", ""),
                call.getBoolean("wifiOnly", true), call.getString("title", "Bookden"));
            call.resolve();
        } catch (Exception e) {
            call.reject("Couldn't start the download: " + why(e));
        }
    }

    /** { <pack>: { state, version, done, total, bytes, reason } } for the packs described in `packs`. */
    @PluginMethod
    public void voicePackStatus(PluginCall call) {
        final JSArray defs = call.getArray("packs", new JSArray());
        voiceWork.execute(() -> {
            try {
                JSObject r = new JSObject();
                for (int i = 0; i < defs.length(); i++) {
                    JSONObject d = defs.getJSONObject(i);
                    String pack = d.getString("pack");
                    r.put(pack, toJs(VoicePacks.status(getContext(), pack, d.optString("version", ""), d.optLong("bytes", 0),
                        d.optString("sha256", ""), d.optString("kind", "zip"), d.optString("file", ""))));
                }
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Couldn't check the downloads: " + why(e));
            }
        });
    }

    @PluginMethod
    public void voicePackCancel(PluginCall call) {
        try {
            String pack = call.getString("pack", "");
            VoicePacks.cancel(getContext(), pack);
            VoicePacks.clearFailure(pack);
            call.resolve();
        } catch (Exception e) {
            call.reject(why(e));
        }
    }

    @PluginMethod
    public void voicePackDelete(PluginCall call) {
        final String pack = call.getString("pack", "");
        final boolean isModel = call.getBoolean("model", false);
        if (isModel && llm != null) {
            llm.cancel();
            llmWork.execute(() -> {
                llm.unload();
                llmPath = "";
            });
        } else if (!isModel && voice != null) voice.unload();
        voiceWork.execute(() -> {
            try {
                if (isModel) llmWork.submit(() -> {}).get(); // after the model has let go of the file
                VoicePacks.delete(getContext(), pack);
                call.resolve();
            } catch (Exception e) {
                call.reject(why(e));
            }
        });
    }

    /** Loads the natural voice: { pack, accent: "us" | "gb", threads }. Resolves { sampleRate, voices, threads, loadMs }. */
    @PluginMethod
    public void voiceLoad(PluginCall call) {
        if (!NaturalVoice.available()) {
            call.reject("The natural voice doesn't work on this phone", "unsupported");
            return;
        }
        final java.io.File dir;
        try {
            dir = VoicePacks.dir(getContext(), call.getString("pack", "kokoro-en"));
        } catch (Exception e) {
            call.reject(why(e));
            return;
        }
        final Future<Map<String, Object>> f = voice().load(dir, call.getString("accent", "us"), call.getInt("threads", 0));
        voiceWork.execute(() -> {
            try {
                call.resolve(toJs(f.get()));
            } catch (Exception e) {
                call.reject("Couldn't load the voice: " + why(e), "load");
            }
        });
    }

    /** Starts making sentences into sound ahead of time: { items: [{ id, text, sid, speed }] }. */
    @PluginMethod
    public void voicePrepare(PluginCall call) {
        try {
            JSArray items = call.getArray("items", new JSArray());
            List<Object[]> list = new ArrayList<>();
            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.getJSONObject(i);
                list.add(new Object[] { it.getString("id"), it.optString("text", ""), it.optInt("sid", 0), (float) it.optDouble("speed", 1) });
            }
            voice().prepare(list);
            call.resolve();
        } catch (Exception e) {
            call.reject(why(e));
        }
    }

    /** Plays one sentence: { id, text, sid, speed }. Resolves { outcome: done | stopped | failed, makeMs, audioMs }. */
    @PluginMethod
    public void voicePlay(PluginCall call) {
        voice().play(call.getString("id", ""), call.getString("text", ""), call.getInt("sid", 0), call.getFloat("speed", 1f), (outcome, error, makeMs, audioMs) -> {
            JSObject r = new JSObject();
            r.put("outcome", outcome);
            r.put("makeMs", makeMs);
            r.put("audioMs", audioMs);
            if (error != null) r.put("error", error);
            call.resolve(r);
        });
    }

    @PluginMethod
    public void voiceStop(PluginCall call) {
        if (voice != null) voice.stop(call.getBoolean("clear", false));
        call.resolve();
    }

    @PluginMethod
    public void voiceUnload(PluginCall call) {
        if (voice != null) voice.unload();
        call.resolve();
    }

    /** Loads the small model: { pack, file, ctx, threads }. */
    @PluginMethod
    public void llmLoad(PluginCall call) {
        final String pack = call.getString("pack", "");
        final String file = call.getString("file", "model.gguf");
        final int ctx = call.getInt("ctx", 4096);
        final int threads = call.getInt("threads", 2);
        llmWork.execute(() -> {
            try {
                if (!LocalLlm.available()) throw new IllegalStateException("This phone can't run it (" + LocalLlm.error() + ")");
                synchronized (this) {
                    if (llm == null) llm = new LocalLlm();
                }
                java.io.File f = new java.io.File(VoicePacks.dir(getContext(), pack), new java.io.File(file).getName());
                if (!f.isFile()) throw new IllegalStateException("It isn't downloaded");
                long t0 = System.currentTimeMillis();
                String key = f.getPath() + "|" + ctx + "|" + threads;
                if (!llm.loaded() || !key.equals(llmPath)) {
                    llm.load(f.getPath(), ctx, threads);
                    llmPath = key;
                }
                JSObject r = new JSObject();
                r.put("loadMs", System.currentTimeMillis() - t0);
                call.resolve(r);
            } catch (Throwable e) {
                call.reject("Couldn't load the model: " + why(e), "load");
            }
        });
    }

    /** Continues a prompt: { prompt, grammar, maxTokens }. Resolves { text, promptTokens, madeTokens, promptMs, madeMs }. */
    @PluginMethod
    public void llmRun(PluginCall call) {
        final String prompt = call.getString("prompt", "");
        final String grammar = call.getString("grammar", "");
        final int max = call.getInt("maxTokens", 256);
        llmWork.execute(() -> {
            try {
                if (llm == null || !llm.loaded()) throw new IllegalStateException("The model isn't loaded");
                long[] st = new long[4];
                String out = llm.run(prompt, grammar, max, st);
                JSObject r = new JSObject();
                r.put("text", out);
                r.put("promptTokens", st[0]);
                r.put("madeTokens", st[1]);
                r.put("promptMs", st[2]);
                r.put("madeMs", st[3]);
                call.resolve(r);
            } catch (Throwable e) {
                String w = why(e);
                call.reject(w, "cancelled".equals(w) ? "cancelled" : "failed");
            }
        });
    }

    @PluginMethod
    public void llmCancel(PluginCall call) {
        if (llm != null) llm.cancel();
        call.resolve();
    }

    @PluginMethod
    public void llmUnload(PluginCall call) {
        if (llm != null) llm.cancel();
        llmWork.execute(() -> {
            if (llm != null) llm.unload();
            llmPath = "";
            call.resolve();
        });
    }
}
