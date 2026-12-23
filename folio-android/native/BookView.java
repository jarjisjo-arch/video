package com.bookden.reader;

import android.content.Context;
import android.util.AttributeSet;
import android.view.View;
import com.getcapacitor.CapacitorWebView;

/**
 * The page Bookden lives in. Android's browser freezes a page whose window can't be seen: after five minutes, newer
 * versions after one. The page hands over each line that is read aloud, so with the phone locked the reading would
 * fall silent then. While there is a player (ListenService), the page therefore isn't told that its window is gone.
 */
public class BookView extends CapacitorWebView {

    // (all of this is used on the main thread only)
    private static BookView shown;
    private static boolean listening;

    private int window = View.GONE; // what Android last said of the window

    public BookView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    /** The player came, or it went. */
    static void listening(boolean on) {
        if (listening == on) return;
        listening = on;
        if (shown != null) shown.tell();
    }

    private void tell() {
        super.onWindowVisibilityChanged(listening ? View.VISIBLE : window);
    }

    @Override
    protected void onWindowVisibilityChanged(int visibility) {
        window = visibility;
        tell();
    }

    @Override
    protected void onAttachedToWindow() {
        shown = this;
        super.onAttachedToWindow();
    }

    @Override
    protected void onDetachedFromWindow() {
        if (shown == this) shown = null;
        super.onDetachedFromWindow();
    }
}
