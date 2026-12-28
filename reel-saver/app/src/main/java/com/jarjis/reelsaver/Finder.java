package com.jarjis.reelsaver;

import android.content.Context;
import android.graphics.Bitmap;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;
import org.json.JSONTokener;

/**
 * Opens a public link in a hidden browser page, signed in to nothing, and reads which video it shows.
 * A post that needs a login is reported as such; the app never asks for one.
 */
final class Finder {
    interface Done { void found(JSONObject page, String pageUrl, String userAgent); void failed(String why); }

    private static final String DESKTOP =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/%s.0.0.0 Safari/537.36";
    private static final long PER_PAGE_MS = 20000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Context ctx;
    private final Done done;
    private final String js;
    private final String link;
    private final List<String[]> tries = new ArrayList<>(); // { url, "desktop" or "" }
    private WebView web;
    private String phoneUa;
    private String code;
    private String lastState = "wait";
    private long deadline;
    private boolean over;

    Finder(Context ctx, String link, Done done) throws Exception {
        this.ctx = ctx;
        this.link = link;
        this.done = done;
        this.code = Link.code(link);
        try (InputStream in = ctx.getAssets().open("extract.js")) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
            js = b.toString("UTF-8").trim();
        }
    }

    void start() {
        web = new WebView(ctx);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setBlockNetworkImage(true);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        phoneUa = s.getUserAgentString();
        CookieManager.getInstance().setAcceptCookie(true);
        web.measure(View.MeasureSpec.makeMeasureSpec(1280, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1600, View.MeasureSpec.EXACTLY));
        web.layout(0, 0, 1280, 1600);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                String sc = r.getUrl().getScheme();
                return !("https".equals(sc) || (BuildConfig.DEBUG && "http".equals(sc))); // no jumping into the TikTok or Instagram app
            }
            @Override public void onPageStarted(WebView v, String url, Bitmap icon) {
                if (code.isEmpty() && !(code = Link.code(url)).isEmpty()) { // a shortened Instagram link has just been opened
                    tries.clear();
                    instagram();
                }
            }
        });
        if (code.isEmpty()) {
            tries.add(new String[] { link, "desktop" });
            tries.add(new String[] { link, "" });
        } else instagram();
        next();
        main.postDelayed(poll, 1000);
    }

    /** Three public views of a post: the phone page (past its "open the app" screen), the one other sites embed, the desktop page. */
    private void instagram() {
        String post = "https://www.instagram.com/" + (link.contains("/p/") ? "p/" : "reel/") + code + "/";
        tries.add(new String[] { post + "?l=1", "" });
        tries.add(new String[] { post + "embed/captioned/", "desktop" });
        tries.add(new String[] { post, "desktop" });
    }

    private void next() {
        String[] t = tries.remove(0);
        String chrome = phoneUa.replaceAll(".*Chrome/(\\d+).*", "$1");
        web.getSettings().setUserAgentString(t[1].isEmpty() ? phoneUa : String.format(DESKTOP, chrome.matches("\\d+") ? chrome : "140"));
        deadline = System.currentTimeMillis() + PER_PAGE_MS;
        web.loadUrl(t[0]);
    }

    private final Runnable poll = new Runnable() {
        @Override public void run() {
            if (over) return;
            web.evaluateJavascript(js + "(" + JSONObject.quote(code) + ")", r -> {
                if (over) return;
                try {
                    JSONObject page = new JSONObject((String) new JSONTokener(r).nextValue());
                    lastState = page.getString("state");
                    if (lastState.equals("ok")) {
                        String ua = web.getSettings().getUserAgentString(), at = web.getUrl();
                        CookieManager.getInstance().flush();
                        close();
                        done.found(page, at, ua);
                        return;
                    }
                } catch (Exception e) { /* the page is still loading */ }
                if (lastState.equals("photo")) { close(); done.failed("That post is photos, not a video"); return; }
                if (!lastState.equals("wait") || System.currentTimeMillis() > deadline) {
                    if (tries.isEmpty()) {
                        close();
                        done.failed(lastState.equals("gone") ? "That video is private or was deleted"
                            : "The app won't show this one without signing in. Save or screen-record it, then share that video to Reel Saver.");
                        return;
                    }
                    lastState = "wait";
                    next();
                }
                main.postDelayed(this, 1000);
            });
        }
    };

    private void close() {
        over = true;
        web.stopLoading();
        web.destroy();
    }
}
