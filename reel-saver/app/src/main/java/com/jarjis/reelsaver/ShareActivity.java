package com.jarjis.reelsaver;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.widget.Toast;

/** The entry in the share sheet: hands what was shared to SaveService and is gone at once. */
public class ShareActivity extends Activity {
    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        Intent in = getIntent();
        Uri file = in.getParcelableExtra(Intent.EXTRA_STREAM);
        String text = in.getStringExtra(Intent.EXTRA_TEXT);
        String link = Link.find(text);
        String type = in.getType() == null ? "" : in.getType();
        if (link != null) {
            startForegroundService(new Intent(this, SaveService.class).putExtra("link", link));
            Toast.makeText(this, "Saving to your references…", Toast.LENGTH_SHORT).show();
        } else if (file != null && "content".equals(file.getScheme()) && type.startsWith("video/")) {
            Intent s = new Intent(this, SaveService.class).setData(file).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startForegroundService(s);
            Toast.makeText(this, "Saving to your references…", Toast.LENGTH_SHORT).show();
        } else {
            Toast.makeText(this, "Reel Saver only takes Instagram and TikTok videos", Toast.LENGTH_LONG).show();
        }
        finish();
    }
}
