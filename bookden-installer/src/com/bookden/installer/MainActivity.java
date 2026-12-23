package com.bookden.installer;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

/** One screen, one button: what is on the phone, what is the newest, and how the install went. */
public final class MainActivity extends Activity implements Job.Listener {

    private static final long REMEMBER = 10 * 60_000; // how long a tap waits for the phone's permission

    private Job job;
    private SharedPreferences kept;
    private boolean visible, allowing;
    private int ink, soft, accent, card;
    private TextView phone, newest, say, more, details;
    private ProgressBar bar;
    private Button first, second;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        boolean night = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        ink = night ? 0xFFF1ECE0 : 0xFF1B1A22;
        soft = night ? 0xFFA9B5AF : 0xFF5C5866;
        accent = night ? 0xFF2C8A73 : 0xFF1F6B5A;
        card = night ? 0xFF13211E : 0xFFFFFDF8;
        kept = getSharedPreferences("installer", MODE_PRIVATE);
        job = Job.get(this);
        build(night);
        draw();
    }

    @Override protected void onResume() {
        super.onResume();
        visible = true;
        job.listen(this);
        if (job.stale()) job.look();
        changed();
    }

    @Override protected void onPause() {
        visible = false;
        super.onPause();
    }

    /** Something moved: go on by itself where the reader has already said yes, and show it. */
    @Override public void changed() {
        if (!visible) return;
        boolean free = !job.busy() && job.step != Job.Step.LOOKING;
        if (free && allowed() && System.currentTimeMillis() - kept.getLong("wanted", 0) < REMEMBER) {
            go(); // they tapped the button, allowed this app to install, and came back
            return;
        }
        if (job.step == Job.Step.ASKING && !job.asked) ask();
        draw();
    }

    private void go() {
        if (!allowed()) {
            kept.edit().putLong("wanted", System.currentTimeMillis()).apply();
            allowing = true;
            draw();
            return;
        }
        kept.edit().remove("wanted").apply();
        allowing = false;
        job.start();
    }

    /** Android 8 to 16 want this app allowed in the settings first. From Android 17 the phone asks for it by itself, with the install. */
    private boolean allowed() {
        return Build.VERSION.SDK_INT < 26 || Build.VERSION.SDK_INT >= 37 || getPackageManager().canRequestPackageInstalls();
    }

    private void allow() {
        try {
            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
        } catch (ActivityNotFoundException e) {
            startActivity(new Intent(Settings.ACTION_SETTINGS));
        }
    }

    /** Android's own question: "Do you want to update this app?" */
    private void ask() {
        Intent q = job.question;
        if (q == null) return;
        job.asked = true;
        try {
            startActivity(q);
        } catch (RuntimeException e) {
            Toast.makeText(this, "The phone's question can't be opened: " + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    // ---- the screen

    private void draw() {
        Phone.Copy old = job.old;
        boolean here = old != null && !old.hidden;
        String v = job.newest.version;
        Job.Step s = job.step;
        phone.setText(here ? old.version : s == Job.Step.LOOKING && old == null ? "…" : "none");
        newest.setText(!v.isEmpty() ? v : s == Job.Step.LOOKING ? "…" : "not known");
        bar.setVisibility(job.busy() ? View.VISIBLE : View.GONE);
        details.setVisibility(s == Job.Step.STOPPED ? View.VISIBLE : View.GONE);
        if (job.busy()) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        String install = here ? "Update Bookden to " + v : "Install Bookden" + (v.isEmpty() ? "" : " " + v);
        if (allowing && !allowed()) {
            show("First, your phone has to allow this app to install Bookden.", "On the next screen, turn on the switch (“Allow from this source” or “Allow app installs”). Then come back here.");
            first("Open that screen", x -> allow());
            second(null, null);
            return;
        }
        switch (s) {
            case LOOKING:
                show("Looking for the newest Bookden…", "");
                first(null, null);
                second(null, null);
                break;
            case READY:
                if (job.upToDate()) {
                    show("This phone has the newest Bookden.", "");
                    first("Open Bookden", x -> open());
                    second("Install it again", x -> go());
                } else if (here && v.isEmpty()) {
                    show("The newest version can't be looked up right now.", "You can still get it. Your books, bookmarks and voices stay where they are.");
                    first("Get the newest Bookden", x -> go());
                    second(null, null);
                } else {
                    show(here ? "There is a newer Bookden." : "Ready to install Bookden.", here ? "Your books, bookmarks and voices stay where they are." : "");
                    first(install, x -> go());
                    second(null, null);
                }
                break;
            case DOWNLOADING:
                bar.setIndeterminate(job.of <= 0 || job.done == 0);
                if (job.of > 0) bar.setProgress((int) (1000 * job.done / job.of));
                show("Downloading…", job.of > 0 ? mb(job.done) + " of " + mb(job.of) + " MB" : mb(job.done) + " MB");
                first(null, null);
                second(null, null);
                break;
            case CHECKING:
                bar.setIndeterminate(true);
                show("Checking the file…", "");
                first(null, null);
                second(null, null);
                break;
            case INSTALLING:
                bar.setIndeterminate(true);
                show("Handing it to your phone…", "");
                first(null, null);
                second(null, null);
                break;
            case ASKING:
                boolean new17 = Build.VERSION.SDK_INT >= 37 && !getPackageManager().canRequestPackageInstalls();
                show("Your phone asks before it installs.", (new17 ? "If it asks whether this app may install apps, allow it. Then tap" : "Tap") + " Update (or Install) when it asks. Installing can take a minute.");
                first(null, null);
                second("Ask again", x -> ask());
                break;
            case DONE:
                show("Bookden " + (here ? old.version + " " : "") + "is installed.", "You can keep this app for the next update, or uninstall it.");
                first("Open Bookden", x -> open());
                second(null, null);
                break;
            default: // STOPPED
                show(job.reason.what, job.reason.todo);
                details.setText(job.details());
                first("Try again", x -> go());
                second("Copy the lines above", x -> copy());
        }
    }

    private void open() {
        Intent i = getPackageManager().getLaunchIntentForPackage(Phone.BOOKDEN);
        if (i != null) startActivity(i);
        else Toast.makeText(this, "Open Bookden from your home screen", Toast.LENGTH_LONG).show();
    }

    private void copy() {
        ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE)).setPrimaryClip(ClipData.newPlainText("Bookden Installer", job.details()));
        if (Build.VERSION.SDK_INT < 33) Toast.makeText(this, "Copied", Toast.LENGTH_SHORT).show();
    }

    private static String mb(long bytes) {
        return String.valueOf(bytes / 1_000_000);
    }

    private void show(String what, String todo) {
        say.setText(what);
        more.setText(todo);
        more.setVisibility(todo.isEmpty() ? View.GONE : View.VISIBLE);
    }

    private void first(String label, View.OnClickListener tap) {
        button(first, label, tap);
    }

    private void second(String label, View.OnClickListener tap) {
        button(second, label, tap);
    }

    private static void button(Button b, String label, View.OnClickListener tap) {
        b.setVisibility(label == null ? View.GONE : View.VISIBLE);
        b.setText(label);
        b.setOnClickListener(tap);
    }

    private void build(boolean night) {
        LinearLayout page = column();
        page.setPadding(dp(24), dp(40), dp(24), dp(32));

        TextView title = text(30, ink, "Bookden Installer");
        title.setTypeface(Typeface.create(Typeface.SERIF, Typeface.BOLD));
        page.addView(title);
        page.addView(text(16, soft, "Downloads the newest Bookden, checks it and installs it. If your phone refuses, it shows you why."), below(8));

        LinearLayout box = column();
        box.setPadding(dp(18), dp(6), dp(18), dp(6));
        box.setBackground(round(card, 16));
        phone = row(box, "On this phone");
        newest = row(box, "Newest");
        page.addView(box, below(24));

        say = text(19, ink, "");
        say.setTypeface(Typeface.DEFAULT_BOLD);
        say.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        page.addView(say, below(28));
        more = text(16, soft, "");
        page.addView(more, below(8));

        bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(1000);
        bar.setProgressTintList(ColorStateList.valueOf(accent));
        bar.setIndeterminateTintList(ColorStateList.valueOf(accent));
        page.addView(bar, below(16));

        details = text(13, ink, "");
        details.setTypeface(Typeface.MONOSPACE);
        details.setTextIsSelectable(true);
        details.setPadding(dp(14), dp(12), dp(14), dp(12));
        details.setBackground(round(card, 12));
        page.addView(details, below(20));

        first = new Button(this);
        style(first, Color.WHITE, accent);
        page.addView(first, below(24));
        second = new Button(this);
        style(second, night ? 0xFF8FD6C3 : accent, Color.TRANSPARENT);
        page.addView(second, below(6));

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.addView(page);
        scroll.setOnApplyWindowInsetsListener((v, in) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets e = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                v.setPadding(e.left, e.top, e.right, e.bottom);
            } else {
                v.setPadding(in.getSystemWindowInsetLeft(), in.getSystemWindowInsetTop(), in.getSystemWindowInsetRight(), in.getSystemWindowInsetBottom());
            }
            return in;
        });
        int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
        if (!night) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | (Build.VERSION.SDK_INT >= 26 ? View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR : 0);
        scroll.setSystemUiVisibility(flags);
        setContentView(scroll);
    }

    private TextView row(LinearLayout box, String label) {
        LinearLayout line = new LinearLayout(this);
        line.setPadding(0, dp(12), 0, dp(12));
        TextView l = text(16, soft, label);
        line.addView(l, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        TextView value = text(16, ink, "");
        value.setTypeface(Typeface.DEFAULT_BOLD);
        value.setGravity(Gravity.END);
        line.addView(value);
        box.addView(line);
        return value;
    }

    private void style(Button b, int text, int back) {
        b.setAllCaps(false);
        b.setTextSize(17);
        b.setTextColor(text);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setMinHeight(dp(54));
        b.setStateListAnimator(null);
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(0x33888888), round(back, 27), round(Color.WHITE, 27)));
    }

    private LinearLayout column() {
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        return l;
    }

    private TextView text(int size, int color, String s) {
        TextView t = new TextView(this);
        t.setTextSize(size);
        t.setTextColor(color);
        t.setText(s);
        t.setLineSpacing(0, 1.15f);
        return t;
    }

    private GradientDrawable round(int color, int radius) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(dp(radius));
        return d;
    }

    private LinearLayout.LayoutParams below(int gap) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        p.topMargin = dp(gap);
        return p;
    }

    private int dp(int n) {
        return Math.round(n * getResources().getDisplayMetrics().density);
    }
}
