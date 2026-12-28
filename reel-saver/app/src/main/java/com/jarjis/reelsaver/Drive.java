package com.jarjis.reelsaver;

import android.content.Context;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.Scope;
import com.google.android.gms.tasks.Tasks;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.Collections;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/** Saves files to the "Video references" folder. The app can only see files it made itself (drive.file). */
final class Drive {
    static final String FOLDER = "Video references";
    private static final String API = "https://www.googleapis.com/drive/v3/files";

    static final class NotConnected extends IOException { NotConnected() { super("Google Drive isn't connected"); } }
    private static final class Http extends IOException {
        final int code;
        Http(int code, String body) { super("Google Drive answered " + code + ": " + body); this.code = code; }
    }

    static AuthorizationRequest request() {
        return AuthorizationRequest.builder()
            .setRequestedScopes(Collections.singletonList(new Scope("https://www.googleapis.com/auth/drive.file"))).build();
    }

    /** Off the main thread. */
    static String token(Context c) throws Exception {
        AuthorizationResult r = Tasks.await(Identity.getAuthorizationClient(c).authorize(request()), 30, TimeUnit.SECONDS);
        if (r.hasResolution() || r.getAccessToken() == null) throw new NotConnected();
        return r.getAccessToken();
    }

    static void upload(Context c, String token, File f, String name, String about) throws Exception {
        try {
            send(token, f, name, about, folder(c, token, false));
        } catch (Http e) {
            if (e.code != 404) throw e;
            send(token, f, name, about, folder(c, token, true)); // the folder was deleted: look again or make a new one
        }
    }

    private static String folder(Context c, String token, boolean again) throws Exception {
        var prefs = c.getSharedPreferences("drive", 0);
        String id = prefs.getString("folder", null);
        if (id != null && !again) return id;
        String q = "name='" + FOLDER + "' and mimeType='application/vnd.google-apps.folder' and trashed=false";
        JSONArray found = json(open(API + "?fields=files(id)&q=" + URLEncoder.encode(q, "UTF-8"), "GET", token), null).getJSONArray("files");
        if (found.length() > 0) id = found.getJSONObject(0).getString("id");
        else id = json(open(API + "?fields=id", "POST", token),
            new JSONObject().put("name", FOLDER).put("mimeType", "application/vnd.google-apps.folder")).getString("id");
        prefs.edit().putString("folder", id).apply();
        return id;
    }

    private static void send(String token, File f, String name, String about, String folder) throws Exception {
        HttpURLConnection h = open("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id", "POST", token);
        h.setRequestProperty("X-Upload-Content-Type", "video/mp4");
        h.setRequestProperty("X-Upload-Content-Length", String.valueOf(f.length()));
        json(h, new JSONObject().put("name", name).put("description", about).put("mimeType", "video/mp4")
            .put("parents", new JSONArray().put(folder)));
        String to = h.getHeaderField("Location");
        if (to == null) throw new IOException("Google Drive gave no upload address");
        HttpURLConnection p = open(to, "PUT", token);
        p.setDoOutput(true);
        p.setRequestProperty("Content-Type", "video/mp4");
        p.setFixedLengthStreamingMode(f.length());
        try (InputStream in = new FileInputStream(f); OutputStream out = p.getOutputStream()) {
            byte[] buf = new byte[65536];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
        }
        json(p, null);
    }

    private static HttpURLConnection open(String url, String method, String token) throws IOException {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setRequestMethod(method);
        h.setConnectTimeout(20000);
        h.setReadTimeout(60000);
        h.setRequestProperty("Authorization", "Bearer " + token);
        return h;
    }

    private static JSONObject json(HttpURLConnection h, JSONObject body) throws Exception {
        if (body != null) {
            h.setDoOutput(true);
            h.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            try (OutputStream o = h.getOutputStream()) { o.write(body.toString().getBytes("UTF-8")); }
        }
        int code = h.getResponseCode();
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        try (InputStream in = code < 400 ? h.getInputStream() : h.getErrorStream()) {
            byte[] buf = new byte[8192];
            if (in != null) for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
        }
        String s = b.toString("UTF-8");
        if (code >= 300) throw new Http(code, s.length() > 200 ? s.substring(0, 200) : s);
        return s.trim().startsWith("{") ? new JSONObject(s) : new JSONObject();
    }
}
