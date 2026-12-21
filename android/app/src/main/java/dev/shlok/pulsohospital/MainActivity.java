package dev.shlok.pulsohospital;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.text.method.ScrollingMovementMethod;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.concurrent.TimeUnit;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/**
 * Tablet workflow: hospital staff sign in with their account, pick the patient
 * this tablet monitors, and monitoring starts. The assignment is stored on the
 * device and survives restarts; no pairing codes anywhere.
 */
public class MainActivity extends Activity {
    public static final String DEFAULT_BASE_URL = "https://pulso-hospital.onrender.com";

    private static final int REQ_PERMS = 7;
    private OkHttpClient http = new OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build();
    private Handler ui = new Handler();
    private View loginPanel, patientsPanel, monitorPanel;
    private EditText loginEmail, loginPass;
    private TextView loginErr, staffLabel, patientsErr, statusView, bigBpm, qualityView, patientView, connView, camView, bpResult;
    private Button startBtn, stopBtn, switchBtn, streamBtn, bpBtn;
    private boolean streaming = true;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_main);
        loginPanel = findViewById(R.id.login_panel);
        patientsPanel = findViewById(R.id.patients_panel);
        monitorPanel = findViewById(R.id.monitor_panel);
        loginEmail = findViewById(R.id.login_email);
        loginPass = findViewById(R.id.login_pass);
        loginErr = findViewById(R.id.login_err);
        staffLabel = findViewById(R.id.staff_label);
        patientsErr = findViewById(R.id.patients_err);
        statusView = findViewById(R.id.status_log);
        statusView.setMovementMethod(new ScrollingMovementMethod());
        bigBpm = findViewById(R.id.big_bpm);
        qualityView = findViewById(R.id.quality);
        patientView = findViewById(R.id.patient);
        connView = findViewById(R.id.conn);
        camView = findViewById(R.id.cam);
        bpResult = findViewById(R.id.bp_result);
        startBtn = findViewById(R.id.start_btn);
        stopBtn = findViewById(R.id.stop_btn);
        switchBtn = findViewById(R.id.switch_btn);
        streamBtn = findViewById(R.id.stream_btn);
        bpBtn = findViewById(R.id.bp_btn);
        findViewById(R.id.login_btn).setOnClickListener(v -> login());
        findViewById(R.id.signout_btn).setOnClickListener(v -> {
            Prefs.clearStaff(this);
            showLogin();
        });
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
        changeMonitorPanelView(R.id.change_btn).setOnClickListener(v -> {
            stopService(new Intent(this, MonitorService.class));
            if (Prefs.hasStaff(this)) loadPatients(); else showLogin();
        });
        bpBtn.setOnClickListener(v -> runCameraBp());

        requestPerms();
        resumeFlow();
        ui.post(tick);
    }

    private Button changeMonitorPanelView(int id) { return findViewById(id); }

    private void requestPerms() {
        java.util.ArrayList<String> need = new java.util.ArrayList<>();
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.CAMERA);
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.POST_NOTIFICATIONS);
        if (!need.isEmpty()) requestPermissions(need.toArray(new String[0]), REQ_PERMS);
    }

    // ---------- flow ----------
    private void showLogin() { loginPanel.setVisibility(View.VISIBLE); patientsPanel.setVisibility(View.GONE); monitorPanel.setVisibility(View.GONE); }
    private void showPatients() { loginPanel.setVisibility(View.GONE); patientsPanel.setVisibility(View.VISIBLE); monitorPanel.setVisibility(View.GONE); }
    private void showMonitor() { loginPanel.setVisibility(View.GONE); patientsPanel.setVisibility(View.GONE); monitorPanel.setVisibility(View.VISIBLE); }

    private void resumeFlow() {
        String devTok = Prefs.token(this);
        if (devTok == null) { if (Prefs.hasStaff(this)) loadPatients(); else showLogin(); return; }
        setBusy("Checking saved assignment…");
        new Thread(() -> {
            try {
                Response r = http.newCall(new Request.Builder()
                        .url(Prefs.baseUrl(this) + "/api/devices/me")
                        .header("authorization", "Bearer " + devTok).build()).execute();
                String txt = r.body() != null ? r.body().string() : "";
                r.close();
                JSONObject j = new JSONObject(txt);
                if (r.code() == 200 && j.optBoolean("assigned")) {
                    JSONObject p = j.getJSONObject("patient");
                    Prefs.setPatient(this, p.optString("id"), p.optString("display_name"), p.optString("patient_code"), p.optString("bed"));
                    runOnUiThread(() -> { setBusy(null); showMonitor(); startMonitoring(false); });
                } else if (r.code() == 200) {
                    // device registered but unassigned: staff sign-in decides the next patient
                    if (Prefs.hasStaff(this)) runOnUiThread(() -> { setBusy(null); loadPatients(); });
                    else runOnUiThread(() -> { setBusy(null); showLogin(); });
                } else {
                    // token invalid or server unreachable: fall back to staff sign-in
                    if (Prefs.hasStaff(this)) runOnUiThread(() -> { setBusy(null); loadPatients(); });
                    else runOnUiThread(() -> { setBusy(null); showLogin(); });
                }
            } catch (Exception e) {
                runOnUiThread(() -> { setBusy(null); if (Prefs.hasStaff(MainActivity.this)) loadPatients(); else showLogin(); });
            }
        }).start();
    }

    private void setBusy(String msg) {
        if (msg != null) { loginErr.setVisibility(View.VISIBLE); loginErr.setText(msg); loginErr.setTextColor(0xFF5A6B85); }
        else loginErr.setVisibility(View.GONE);
    }

    private void login() {
        final String email = loginEmail.getText().toString().trim();
        final String pass = loginPass.getText().toString();
        if (email.isEmpty() || pass.isEmpty()) { loginErr.setVisibility(View.VISIBLE); loginErr.setTextColor(0xFFB3412F); loginErr.setText("Enter your staff email and password"); return; }
        loginErr.setVisibility(View.VISIBLE); loginErr.setTextColor(0xFF5A6B85); loginErr.setText("Signing in…");
        new Thread(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("email", email);
                body.put("password", pass);
                Response r = http.newCall(new Request.Builder()
                        .url(Prefs.baseUrl(this) + "/api/auth/login")
                        .post(RequestBody.create(body.toString(), MediaType.parse("application/json"))).build()).execute();
                String txt = r.body() != null ? r.body().string() : "";
                r.close();
                if (r.code() == 200) {
                    JSONObject j = new JSONObject(txt);
                    Prefs.setStaff(this, j.getString("staff_token"), j.optString("name"), j.optString("email"));
                    runOnUiThread(() -> loadPatients());
                } else {
                    String err = "Sign-in failed (HTTP " + r.code() + ")";
                    try { err = new JSONObject(txt).optString("error", err); } catch (Exception ignored) {}
                    String e2 = err;
                    runOnUiThread(() -> { loginErr.setTextColor(0xFFB3412F); loginErr.setText(e2); });
                }
            } catch (Exception e) {
                runOnUiThread(() -> { loginErr.setTextColor(0xFFB3412F); loginErr.setText("Sign-in failed: " + e.getMessage()); });
            }
        }).start();
    }

    private void loadPatients() {
        showPatients();
        staffLabel.setText("Signed in: " + Prefs.staffName(this));
        patientsErr.setText("Loading patient list…");
        new Thread(() -> {
            try {
                Response r = http.newCall(new Request.Builder()
                        .url(Prefs.baseUrl(this) + "/api/patients")
                        .header("authorization", "Bearer " + Prefs.staffToken(this)).build()).execute();
                String txt = r.body() != null ? r.body().string() : "";
                r.close();
                if (r.code() == 401) { Prefs.clearStaff(this); runOnUiThread(() -> showLogin()); return; }
                JSONObject j = new JSONObject(txt);
                JSONArray arr = j.getJSONArray("patients");
                final java.util.List<JSONObject> rows = new java.util.ArrayList<>();
                for (int i = 0; i < arr.length(); i++) rows.add(arr.getJSONObject(i));
                runOnUiThread(() -> {
                    patientsErr.setText("");
                    LinearLayout list = findViewById(R.id.patient_list);
                    list.removeAllViews();
                    for (JSONObject p : rows) list.addView(patientRow(p));
                    if (rows.isEmpty()) patientsErr.setText("No patients registered yet. Create one on the doctor console.");
                });
            } catch (Exception e) {
                runOnUiThread(() -> patientsErr.setText("Could not load patients: " + e.getMessage()));
            }
        }).start();
    }

    private View patientRow(JSONObject p) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.VERTICAL);
        row.setBackgroundResource(R.drawable.row_bg);
        row.setPadding(36, 32, 36, 32);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = 20;
        row.setLayoutParams(lp);
        TextView name = new TextView(this);
        name.setText(p.optString("display_name"));
        name.setTextColor(0xFF0F2E5C); name.setTextSize(18); name.setTypeface(null, android.graphics.Typeface.BOLD);
        row.addView(name);
        TextView meta = new TextView(this);
        String bed = p.optString("bed", "");
        meta.setText((p.optString("patient_code", "").isEmpty() ? "" : "ID " + p.optString("patient_code") + "  ·  ") + (bed.isEmpty() ? "" : "Bed " + bed) + (p.optBoolean("device_online") ? "  ·  tablet already online" : ""));
        meta.setTextColor(0xFF5A6B85); meta.setTextSize(13);
        row.addView(meta);
        row.setOnClickListener(v -> confirmAssign(p));
        return row;
    }

    private void confirmAssign(JSONObject p) {
        String currentName = Prefs.patientName(this);
        String msg = "Assign this tablet to " + p.optString("display_name") +
                (p.optBoolean("device_online") ? "?\n\nThis patient already has a tablet streaming; assigning this one replaces it." : "?");
        if (currentName != null && !currentName.equals(p.optString("display_name"))) {
            msg = "This tablet currently monitors " + currentName + ".\n\n" + msg;
        }
        new AlertDialog.Builder(this)
                .setTitle("Confirm assignment")
                .setMessage(msg)
                .setPositiveButton("Assign", (d, w) -> assignDevice(p))
                .setNegativeButton("Cancel", null)
                .show();
    }

    private void assignDevice(JSONObject patient) {
        setBusyOnPatients("Registering tablet…");
        new Thread(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("label", android.os.Build.MODEL);
                Response r = http.newCall(new Request.Builder()
                        .url(Prefs.baseUrl(this) + "/api/devices/register")
                        .header("authorization", "Bearer " + Prefs.staffToken(this))
                        .post(RequestBody.create(body.toString(), MediaType.parse("application/json"))).build()).execute();
                String txt = r.body() != null ? r.body().string() : "";
                r.close();
                if (r.code() != 201) { failAssign("Register failed (HTTP " + r.code() + ")"); return; }
                JSONObject j = new JSONObject(txt);
                final String devTok = j.getString("device_token");
                final String devId = j.getString("device_id");

                JSONObject ab = new JSONObject();
                ab.put("patient_id", patient.optString("id"));
                Response r2 = http.newCall(new Request.Builder()
                        .url(Prefs.baseUrl(this) + "/api/devices/" + devId + "/assign")
                        .header("authorization", "Bearer " + Prefs.staffToken(this))
                        .post(RequestBody.create(ab.toString(), MediaType.parse("application/json"))).build()).execute();
                String t2 = r2.body() != null ? r2.body().string() : "";
                r2.close();
                if (r2.code() != 200) { failAssign("Assign failed (HTTP " + r2.code() + ") " + t2); return; }
                Prefs.setToken(this, devTok);
                Prefs.setDeviceId(this, devId);
                Prefs.setPatient(this, patient.optString("id"), patient.optString("display_name"), patient.optString("patient_code"), patient.optString("bed"));
                runOnUiThread(() -> { setBusyOnPatients(null); showMonitor(); startMonitoring(true); toast("Monitoring " + patient.optString("display_name")); });
            } catch (Exception e) {
                failAssign("Assignment failed: " + e.getMessage());
            }
        }).start();
    }

    private void setBusyOnPatients(String msg) { patientsErr.setText(msg == null ? "" : msg); }
    private void failAssign(String msg) { runOnUiThread(() -> { setBusyOnPatients(null); patientsErr.setText(msg); }); }

    private void startMonitoring(boolean withCamera) {
        if (!Prefs.hasToken(this)) { toast("Sign in and pick a patient first"); return; }
        Intent i = new Intent(this, MonitorService.class);
        i.putExtra(MonitorService.EXTRA_ALLOW_CAMERA, withCamera);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i);
        toast("Monitoring started" + (withCamera ? " (camera on)" : ""));
    }

    // ---------- camera BP (experimental) ----------
    private void runCameraBp() {
        BpEstimator.Result res = MonitorService.currentBpEstimate();
        if (res == null) {
            bpResult.setText("Camera-based BP unavailable right now.\nKeep monitoring running with a fingertip fully covering the rear camera, steady, for at least 30 seconds, then try again.");
            bpResult.setTextColor(0xFF5A6B85);
            return;
        }
        String txt = "EXPERIMENTAL ESTIMATE — not for medical decisions\n" +
                res.sbp + " / " + res.dbp + " mmHg (±" + res.uncertainty + " mmHg) · pulse " + Math.round(res.bpm) + "\n" +
                "Signal quality " + Math.round(res.quality) + "%. Use a validated BP monitor for clinical readings.";
        bpResult.setText(txt);
        bpResult.setTextColor(0xFFB3412F);
        // log it on the patient record, flagged as an estimate
        new Thread(() -> {
            try {
                JSONObject b = new JSONObject();
                b.put("systolic", res.sbp);
                b.put("diastolic", res.dbp);
                b.put("pulse", Math.round(res.bpm));
                b.put("source", "device");
                b.put("is_estimated", true);
                http.newCall(new Request.Builder()
                        .url(Prefs.baseUrl(this) + "/api/device/bp")
                        .header("authorization", "Bearer " + Prefs.token(this))
                        .post(RequestBody.create(b.toString(), MediaType.parse("application/json"))).build()).execute().close();
            } catch (Exception ignored) {}
        }).start();
    }

    // ---------- live status ----------
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            MonitorService.Status s = MonitorService.status;
            connView.setText("Link: " + s.wsState + (s.lastAckAt > 0 ? "  (ack " + ((System.currentTimeMillis() - s.lastAckAt) / 1000) + "s ago)" : ""));
            float bpm = s.bpm;
            bigBpm.setText(Float.isNaN(bpm) ? "--" : String.valueOf(Math.round(bpm)));
            qualityView.setText(Float.isNaN(bpm) ? "Place a fingertip over the rear camera" : "BPM  ·  signal quality " + Math.round(s.quality) + "%");
            camView.setText(s.cameraStreaming ? "Camera: " + s.camera + " · streaming to console" : "Camera: " + (s.camera.equals("denied") ? "permission denied" : "idle"));
            patientView.setText(Prefs.patientName(MainActivity.this) == null ? "No patient assigned" : "Monitoring: " + Prefs.patientName(MainActivity.this));
            StringBuilder sb = new StringBuilder();
            sb.append("device ").append(s.deviceId == null ? "-" : s.deviceId);
            sb.append("  readings ").append(s.readingsSent);
            sb.append("  frames ").append(s.framesSent);
            if (s.startedAt > 0) sb.append("  up ").append((System.currentTimeMillis() - s.startedAt) / 1000).append("s");
            if (s.cameraError != null) sb.append("\n").append(s.cameraError);
            statusView.setText(sb.toString());
            if (s.assignmentRevoked) {
                s.assignmentRevoked = false;
                Prefs.clearPatient(MainActivity.this);
                toast("Tablet assignment was revoked by the hospital");
                if (Prefs.hasStaff(MainActivity.this)) loadPatients(); else showLogin();
            }
            ui.postDelayed(this, 1000);
        }
    };

    private void toast(String m) { Toast.makeText(this, m, Toast.LENGTH_SHORT).show(); }

    @Override
    protected void onDestroy() { super.onDestroy(); ui.removeCallbacks(tick); }
}
