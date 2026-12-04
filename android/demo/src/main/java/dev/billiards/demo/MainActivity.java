package dev.billiards.demo;

import android.app.Activity;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.View;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import dev.billiards.sdk.BilliardsSdk;
import dev.billiards.sdk.CoreDiagnostics;
import dev.billiards.sdk.GameSession;
import dev.billiards.sdk.SdkException;
import java.net.URI;

/** Ordinary voice-room-style host. All game rendering lives inside the SDK View. */
public final class MainActivity extends Activity {
    private GameSession session;
    private TextView status;
    private TextView diagnostics;
    private FrameLayout slot;
    private boolean large;
    private boolean soundEnabled=true;

    static URI webSocketEndpoint(Bundle options) {
        String endpoint = options == null ? null : options.getString("billiardsWebSocketUrl");
        return URI.create(TextUtils.isEmpty(endpoint) ? "ws://127.0.0.1:8788/ws" : endpoint);
    }

    @Override public void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(android.graphics.Color.rgb(25,19,22));
        root.setPadding(16, 8, 16, 12);
        if (android.os.Build.VERSION.SDK_INT >= 30) root.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets bars = insets.getInsets(android.view.WindowInsets.Type.systemBars());
            v.setPadding(16 + bars.left, 8 + bars.top, 16 + bars.right, 12 + bars.bottom);
            return insets;
        });
        LinearLayout toolbar = new LinearLayout(this);
        toolbar.setGravity(android.view.Gravity.CENTER_VERTICAL);
        TextView brand = new TextView(this);
        brand.setText("桌球 Demo"); brand.setTextColor(android.graphics.Color.WHITE); brand.setTextSize(15);
        toolbar.addView(brand, new LinearLayout.LayoutParams(-2, -1));
        status = new TextView(this);
        status.setTextColor(android.graphics.Color.rgb(168,232,205)); status.setTextSize(12);
        status.setSingleLine(true); status.setEllipsize(TextUtils.TruncateAt.END); status.setText("加载中");
        LinearLayout.LayoutParams statusParams = new LinearLayout.LayoutParams(0, -1, 1); statusParams.setMargins(16, 0, 8, 0);
        toolbar.addView(status, statusParams);
        Button debug = new Button(this); debug.setText("调试"); debug.setTextSize(12); debug.setMinHeight(0); debug.setMinWidth(0);
        toolbar.addView(debug, new LinearLayout.LayoutParams(72, 44));
        root.addView(toolbar, new LinearLayout.LayoutParams(-1, 48));
        LinearLayout debugPanel = new LinearLayout(this);
        debugPanel.setOrientation(LinearLayout.VERTICAL); debugPanel.setPadding(8, 4, 8, 8);
        debugPanel.setBackgroundColor(android.graphics.Color.rgb(31,42,53)); debugPanel.setVisibility(View.GONE);
        diagnostics = new TextView(this); diagnostics.setTextColor(android.graphics.Color.LTGRAY); diagnostics.setTextSize(11); diagnostics.setMaxLines(3);
        debugPanel.addView(diagnostics, new LinearLayout.LayoutParams(-1, -2));
        LinearLayout controls = new LinearLayout(this);
        debugPanel.addView(controls);
        root.addView(debugPanel, new LinearLayout.LayoutParams(-1, -2));
        Button create = button(controls, "加载");
        Button destroy = button(controls, "释放");
        Button resize = button(controls, "尺寸");
        Button sound = button(controls, "静音");
        debug.setOnClickListener(v -> { boolean show=debugPanel.getVisibility()!=View.VISIBLE; debugPanel.setVisibility(show?View.VISIBLE:View.GONE); debug.setText(show?"收起":"调试"); });
        sound.setOnClickListener(v -> { soundEnabled=!soundEnabled; if(session!=null)session.setSoundEnabled(soundEnabled); sound.setText(soundEnabled ? "静音" : "开启声音"); });
        slot = new FrameLayout(this);
        root.addView(slot, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(root);
        BilliardsSdk.initialize(new BilliardsSdk.Config(webSocketEndpoint(getIntent().getExtras()), true));
        try {
            double[] hit = CoreDiagnostics.aimInitialRack(0, 1);
            diagnostics.setText("C++ " + CoreDiagnostics.version() + "; balls=" + CoreDiagnostics.initialLayout().length / 3
                + "; first aim target=" + (int) hit[3]);
        } catch (LinkageError | RuntimeException error) { diagnostics.setText("JNI failure: " + error.getMessage()); }
        create.setOnClickListener(v -> createSession());
        destroy.setOnClickListener(v -> { destroySession(); setHostStatus("已释放", "Session destroyed"); });
        resize.setOnClickListener(v -> {
            large = !large;
            slot.setLayoutParams(new LinearLayout.LayoutParams(-1, large ? 600 : 400));
        });
        createSession();
    }
    private Button button(LinearLayout parent, String title) {
        Button button = new Button(this); button.setText(title); button.setTextSize(12); button.setMinHeight(0); button.setMinWidth(0); parent.addView(button,new LinearLayout.LayoutParams(0,44,1)); return button;
    }
    private void setHostStatus(String summary, String detail) {
        status.setText(summary); diagnostics.setText(detail);
    }
    private void createSession() {
        if (session != null) { session.load(); return; } // Retry failures; already loaded is idempotent.
        session = BilliardsSdk.createSession(this, new GameSession.Listener() {
            @Override public void onLoadProgress(float progress) { setHostStatus(progress == 1 ? "已就绪" : "加载中", progress == 1 ? "SDK 已加载 · 点击球桌内开始对局" : "正在加载 Cocos 场景…"); }
            @Override public void onReplayExported(String json) {
                try {
                    java.io.File file = new java.io.File(getFilesDir(),"billiards-replay.json");
                    try(java.io.FileOutputStream output=new java.io.FileOutputStream(file)){output.write(json.getBytes(java.nio.charset.StandardCharsets.UTF_8));}
                    setHostStatus("回放已保存", "回放已保存至宿主私有目录");
                } catch(java.io.IOException e){setHostStatus("保存失败", "回放保存失败："+e.getMessage());}
            }
            @Override public void onMatchEnded(String json){setHostStatus("本局结束", "可导出回放或重新开始");}
            @Override public void onError(SdkException error) { setHostStatus("运行异常", error.code + "\n" + error.getMessage() + "\n点加载重试，若仍在释放请稍后再试"); }
        });
        slot.addView(session.getGameView(), new FrameLayout.LayoutParams(-1, -1));
        session.setSoundEnabled(soundEnabled);session.load();
    }
    private void destroySession() {
        if (session != null) { session.destroy(); session.destroy(); session = null; }
    }
    @Override protected void onPause() { if (session != null) session.pauseRendering(); super.onPause(); }
    @Override protected void onResume() { super.onResume(); if (session != null) session.resumeRendering(); }
    @Override protected void onDestroy() { destroySession(); BilliardsSdk.release(); super.onDestroy(); }
}
