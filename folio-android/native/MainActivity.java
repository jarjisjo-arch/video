package com.bookden.reader;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Bookden's native helper: read aloud, saving files, screen on, PDFs from other apps, back button.
        registerPlugin(FolioNativePlugin.class);
        super.onCreate(savedInstanceState);
        if (getBridge() != null && getBridge().getWebView() != null) {
            // Bookden has its own text size controls; the phone's font size setting would also
            // enlarge the toolbars past their space.
            getBridge().getWebView().getSettings().setTextZoom(100);
        }
    }
}
