package dev.shlok.pulsohospital;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.text.method.ScrollingMovementMethod;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.util.concurrent.TimeUnit;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

public class MainActivity extends Activity {
    public static final String DEFAULT_BASE_URL = "https://stunning-meme-gxqp59q7j65vhp4p-10000.app.github.dev";

    private static final int REQ_PERMS = 7;
    private OkHttpClient http = new OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build();
    private Handler ui = new Handler();
    private TextView statusView, bigBpm, qualityView, patientView, connView, camView;
    private Button startBtn, stopBtn, switchBtn, streamBtn;
    private boolean streaming = true;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_main);
        EditText baseUrl = findViewById(R.id.base_url);
        baseUrl.setText(Prefs.baseUrl(this));
        EditText code = findViewById(R.id.code);
        Button pairBtn = findViewById(R.id.pair_btn);
        statusView = findViewById(R.id.status_log);
        statusView.setMovementMethod(new ScrollingMovementMethod());
        bigBpm = findViewById(R.id.big_bpm);
        qualityView = findViewById(R.id.quality);
        patientView = findViewById(R.id.patient);
        connView = findViewById(R.id.conn);
        camView = findViewById(R.id.cam);
        startBtn = findViewById(R.id.start_btn);
        stopBtn = findViewById(R.id.stop_btn);
        switchBtn = findViewById(R.id.switch_btn);
        streamBtn = findViewById(R.id.stream_btn);

        requestPerms();

        pairBtn.setOnClickListener(v -> pair(baseUrl.getText().toString().trim(), code.getText().toString().trim()));
        startBtn.setOnClickListener(v -> startMonitoring(true));
        stopBtn.setOnClickListener(v -> stopService(new Intent(this, MonitorService.class)));
        switchBtn.setOnClickListener(v -> {
            if (MonitorService.status.cameraStreaming) {
                Toast.makeText(this, "Switching camera", Toast.LENGTH_SHORT).show();
                MonitorService.switchCamera(this);
            } else {
                Toast.makeText(this, "Start monitoring first", Toast.LENGTH_SHORT).show();
            }
        });
        streamBtn.setOnClickListener(v -> {
            streaming = !streaming;
            streamBtn.setText(streaming ? "Streaming: ON" : "Streaming: OFF");
        });

        if (Prefs.hasToken(this)) {
            patientView.setText("Paired: " + Prefs.patientName(this));
            if (MonitorService.status.startedAt == 0) startMonitoring(false);
        }
        ui.post(tick);
    }

    private void requestPerms() {
        java.util.ArrayList<String> need = new java.util.ArrayList<>();
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.CAMERA);
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.POST_NOTIFICATIONS);
        if (!need.isEmpty()) requestPermissions(need.toArray(new String[0]), REQ_PERMS);
    }

    private void pair(String base, String codeTxt) {
        if (!codeTxt.matches("\\d{6}")) { toast("Enter the 6-digit pairing code from the doctor console"); return; }
        if (base.isEmpty()) { toast("Backend URL required"); return; }
        Prefs.setBaseUrl(this, base.replaceAll("/+$", ""));
        toast("Pairing...");
        String url = base.replaceAll("/+$", "") + "/api/device/pair";
        new Thread(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("code", codeTxt);
                body.put("device_label", android.os.Build.MODEL);
                Request req = new Request.Builder().url(url)
                        .post(RequestBody.create(body.toString(), MediaType.parse("application/json")))
                        .build();
                try (Response r = http.newCall(req).execute()) {
                    String txt = r.body() != null ? r.body().string() : "";
                    if (r.code() == 200) {
                        JSONObject j = new JSONObject(txt);
                        Prefs.setToken(this, j.getString("device_token"));
                        Prefs.setDeviceId(this, j.optString("device_id"));
                        Prefs.setPatientName(this, j.optString("patient_name"));
                        runOnUiThread(() -> {
                            patientView.setText("Paired: " + j.optString("patient_name") + " (device " + j.optString("device_id") + ")");
                            toast("Paired with " + j.optString("patient_name"));
                            startMonitoring(true);
                        });
                    } else {
                        String err = "Pair failed: HTTP " + r.code();
                        try { err = new JSONObject(txt).optString("error", err); } catch (Exception ignored) {}
                        String e2 = err;
                        runOnUiThread(() -> toast(e2));
                    }
                }
            } catch (Exception e) {
                runOnUiThread(() -> toast("Pair failed: " + e.getMessage()));
            }
        }).start();
    }

    private void startMonitoring(boolean withCamera) {
        if (!Prefs.hasToken(this)) { toast("Pair with a patient first"); return; }
        Intent i = new Intent(this, MonitorService.class);
        i.putExtra(MonitorService.EXTRA_ALLOW_CAMERA, withCamera);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i);
        toast("Monitoring started" + (withCamera ? " (camera on)" : ""));
    }

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            MonitorService.Status s = MonitorService.status;
            connView.setText("Link: " + s.wsState + (s.lastAckAt > 0 ? "  (ack " + ((System.currentTimeMillis() - s.lastAckAt) / 1000) + "s ago)" : ""));
            float bpm = s.bpm;
            bigBpm.setText(Float.isNaN(bpm) ? "--" : String.valueOf(Math.round(bpm)));
            qualityView.setText(Float.isNaN(bpm) ? "Place a fingertip over the rear camera" : "BPM  ·  signal quality " + Math.round(s.quality) + "%");
            camView.setText(s.cameraStreaming ? "Camera: " + s.camera + " · streaming to console" : "Camera: " + (s.camera.equals("denied") ? "permission denied" : "idle"));
            patientView.setText(Prefs.hasToken(MainActivity.this) ? "Paired: " + Prefs.patientName(MainActivity.this) : "Not paired");
            StringBuilder sb = new StringBuilder();
            sb.append("device ").append(s.deviceId == null ? "-" : s.deviceId);
            sb.append("  readings ").append(s.readingsSent);
            sb.append("  frames ").append(s.framesSent);
            if (s.startedAt > 0) sb.append("  up ").append((System.currentTimeMillis() - s.startedAt) / 1000).append("s");
            if (s.cameraError != null) sb.append("\n").append(s.cameraError);
            statusView.setText(sb.toString());
            ui.postDelayed(this, 1000);
        }
    };

    private void toast(String m) { Toast.makeText(this, m, Toast.LENGTH_SHORT).show(); }

    @Override
    protected void onDestroy() { super.onDestroy(); ui.removeCallbacks(tick); }
}
