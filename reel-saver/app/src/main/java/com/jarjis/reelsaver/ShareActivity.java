package com.jarjis.reelsaver;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/**
 * The small sheet after Share: an optional instruction, then one tap on the project sends it.
 * Opened from the app itself, or with text that has no video link in it, it sends just the instruction.
 */
public class ShareActivity extends Activity {
    private String link;
    private Uri file;
    private EditText note;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        Intent in = getIntent();
        String text = in.getStringExtra(Intent.EXTRA_TEXT), type = in.getType() == null ? "" : in.getType();
        link = Link.find(text);
        Uri f = in.getParcelableExtra(Intent.EXTRA_STREAM);
        if (link == null && f != null && "content".equals(f.getScheme()) && type.startsWith("video/")) file = f;

        getWindow().setGravity(Gravity.BOTTOM);
        getWindow().setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE | WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        int p = dp(20);
        box.setPadding(p, p, p, p);
        box.addView(title(video() ? "Send this video to Claude" : "Send Claude an instruction"));
        note = new EditText(this);
        note.setHint(video() ? "What should I do with it? (optional)" : "Write or dictate the instruction");
        note.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        note.setMaxLines(5);
        if (!video() && text != null) note.setText(text);
        box.addView(note);
        TextView which = new TextView(this);
        which.setText("Tap the project to send");
        which.setPadding(0, dp(12), 0, dp(4));
        box.addView(which);
        LinearLayout rows = new LinearLayout(this);
        rows.setOrientation(LinearLayout.VERTICAL);
        LinearLayout row = null;
        int n = 0;
        for (String name : Projects.all(this)) {
            if (n++ % 2 == 0) rows.addView(row = new LinearLayout(this));
            row.addView(button(name, () -> send(name)));
        }
        if (n % 2 == 0) rows.addView(row = new LinearLayout(this));
        row.addView(button("+ New project", this::ask));
        android.widget.ScrollView scroll = new android.widget.ScrollView(this);
        scroll.addView(rows);
        box.addView(scroll);
        setContentView(box);
    }

    private boolean video() { return link != null || file != null; }

    private void ask() {
        EditText name = new EditText(this);
        name.setHint("Project name");
        name.setSingleLine(true);
        new AlertDialog.Builder(this).setTitle("New project").setView(name)
            .setPositiveButton("Send", (d, w) -> send(name.getText().toString())).setNegativeButton("Cancel", null).show();
    }

    private void send(String name) {
        String words = note.getText().toString().trim();
        if (!video() && words.isEmpty()) { note.setError("Write the instruction first"); note.requestFocus(); return; }
        String project = Projects.use(this, name);
        if (project == null) { Toast.makeText(this, "Give the project a name", Toast.LENGTH_SHORT).show(); return; }
        Intent s = new Intent(this, SaveService.class).putExtra("project", project).putExtra("note", words);
        if (link != null) s.putExtra("link", link);
        if (file != null) s.setData(file).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startForegroundService(s);
        Toast.makeText(this, "Sending to " + project + "…", Toast.LENGTH_SHORT).show();
        finish();
    }

    private Button button(String text, Runnable tap) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setMaxLines(1);
        b.setLayoutParams(new LinearLayout.LayoutParams(0, dp(56), 1));
        b.setOnClickListener(v -> tap.run());
        return b;
    }

    private TextView title(String s) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(20);
        t.setTextColor(0xFF1C1B22);
        t.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        t.setPadding(0, 0, 0, dp(8));
        return t;
    }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
}
