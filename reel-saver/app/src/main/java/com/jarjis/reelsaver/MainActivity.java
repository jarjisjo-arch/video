package com.jarjis.reelsaver;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.ApiException;
import org.json.JSONArray;
import org.json.JSONObject;

/** Connects Google Drive once, and shows what was saved. */
public class MainActivity extends Activity implements SharedPreferences.OnSharedPreferenceChangeListener {
    private static final int CONNECT = 7;
    private TextView status;
    private Button connect;
    private LinearLayout list;
    private boolean connected;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        int p = dp(20);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(p, p, p, p);
        box.addView(text("Reel Saver", 28, true));
        box.addView(text("In Instagram or TikTok, tap Share and choose Reel Saver. Then tap the project it's for. It goes to that project's folder in \"" + Drive.FOLDER + "\" in your Google Drive. Public videos only.", 16, false));
        status = text("Checking Google Drive…", 16, true);
        box.addView(status);
        connect = new Button(this);
        connect.setText("Connect Google Drive");
        connect.setAllCaps(false);
        connect.setVisibility(View.GONE);
        connect.setOnClickListener(v -> check(true));
        box.addView(connect);
        Button write = new Button(this);
        write.setText("Send Claude an instruction");
        write.setAllCaps(false);
        write.setOnClickListener(v -> startActivity(new Intent(this, ShareActivity.class)));
        box.addView(write);
        list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        box.addView(list);
        ScrollView s = new ScrollView(this);
        s.setFitsSystemWindows(true);
        s.addView(box);
        setContentView(s);
        if (Build.VERSION.SDK_INT >= 33) requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 1);
    }

    @Override protected void onResume() {
        super.onResume();
        getSharedPreferences("history", 0).registerOnSharedPreferenceChangeListener(this);
        show();
        if (!connected) check(false);
        else sendWaiting();
    }

    @Override protected void onPause() {
        getSharedPreferences("history", 0).unregisterOnSharedPreferenceChangeListener(this);
        super.onPause();
    }

    @Override public void onSharedPreferenceChanged(SharedPreferences p, String k) { show(); }

    private void check(boolean ask) {
        Identity.getAuthorizationClient(this).authorize(Drive.request()).addOnSuccessListener(r -> {
            if (!r.hasResolution()) { ready(); return; }
            notReady("Google Drive isn't connected yet");
            if (ask) try {
                startIntentSenderForResult(r.getPendingIntent().getIntentSender(), CONNECT, null, 0, 0, 0);
            } catch (Exception e) { problem(e); }
        }).addOnFailureListener(this::problem);
    }

    @Override protected void onActivityResult(int req, int res, Intent data) {
        if (req != CONNECT) return;
        try {
            AuthorizationResult r = Identity.getAuthorizationClient(this).getAuthorizationResultFromIntent(data);
            if (r.getAccessToken() != null) ready(); else notReady("Google Drive isn't connected yet");
        } catch (Exception e) { problem(e); }
    }

    private void problem(Exception e) {
        int code = e instanceof ApiException ? ((ApiException) e).getStatusCode() : 0;
        if (code == 10) notReady("Google doesn't know this app yet. The Android client in Google Cloud is missing, or was added a few minutes ago.");
        else if (code == 16) notReady("Google Drive wasn't connected. Tap Connect to try again. If it keeps happening, check the Android client in Google Cloud.");
        else notReady("Couldn't connect Google Drive: " + e.getMessage());
    }

    private void ready() {
        connected = true;
        status.setText("Google Drive is connected ✓");
        connect.setVisibility(View.GONE);
        sendWaiting();
    }

    private void notReady(String why) { connected = false; status.setText(why); connect.setVisibility(View.VISIBLE); }

    private void sendWaiting() {
        if (SaveService.waiting(this) > 0) startForegroundService(new Intent(this, SaveService.class));
    }

    private void show() {
        list.removeAllViews();
        JSONArray a = History.all(this);
        if (a.length() > 0) list.addView(text("Latest", 20, true));
        for (int i = 0; i < a.length(); i++) {
            JSONObject o = a.optJSONObject(i);
            String link = o.optString("link");
            boolean ok = o.optBoolean("ok"), again = !ok && !link.isEmpty();
            TextView t = text((ok ? "✓ " : "✗ ") + o.optString("text") + (again ? "\n" + link + "\nTap to try again" : ""), 15, false);
            if (again) t.setOnClickListener(v -> {
                t.setText("Trying again…");
                startForegroundService(new Intent(this, SaveService.class).putExtra("link", link)
                    .putExtra("project", o.optString("project")).putExtra("note", o.optString("note")));
            });
            list.addView(t);
        }
    }

    private TextView text(String s, int sp, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(0xFF1C1B22);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setPadding(0, dp(8), 0, dp(8));
        return t;
    }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
}
