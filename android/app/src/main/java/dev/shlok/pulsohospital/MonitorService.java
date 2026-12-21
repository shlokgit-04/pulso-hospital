package dev.shlok.pulsohospital;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.util.Log;

import org.json.JSONObject;

import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/**
 * Foreground monitor: WebSocket to the hospital backend, heartbeat every 10 s,
 * PPG readings every ~3 s, optional small JPEG frames for the doctor console.
 * Runs with foregroundServiceType camera|dataSync so camera access continues
 * while the UI is minimized on Android 11+.
 */
public class MonitorService extends Service {
    public static final String EXTRA_ALLOW_CAMERA = "allow_camera";
    private static final String TAG = "PulsoService";
    private static final String CHANNEL = "pulso_monitor";

    /** Live snapshot polled by the UI (same process). */
    public static class Status {
        public volatile String wsState = "idle";       // idle|connecting|online|offline
        public volatile String patientName = null;
        public volatile String deviceId = null;
        public volatile float bpm = Float.NaN;
        public volatile float quality = 0;
        public volatile boolean cameraStreaming = false;
        public volatile String camera = "none";        // rear|front|none
        public volatile String cameraError = null;
        public volatile long startedAt = 0;
        public volatile long lastAckAt = 0;
        public volatile int readingsSent = 0;
        public volatile int framesSent = 0;
        public volatile boolean devMode = false;
        public volatile boolean assignmentRevoked = false;
    }
    public static final Status status = new Status();

    private final Handler main = new Handler();
    private HandlerThread worker;
    private Handler workerHandler;
    private WsClient ws;
    private CameraEngine camera;
    private OkHttpClient http = new OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build();

    private long readingInterval = 3000, frameInterval = 1200;
    private long lastReadingAt = 0;
    private boolean allowCamera = true;

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        allowCamera = intent == null || intent.getBooleanExtra(EXTRA_ALLOW_CAMERA, true);
        startInForeground();
        status.startedAt = System.currentTimeMillis();
        status.patientName = Prefs.patientName(this);
        status.deviceId = Prefs.deviceId(this);
        if (worker == null) {
            worker = new HandlerThread("pulso-monitor");
            worker.start();
            workerHandler = new Handler(worker.getLooper());
        }
        connectWs();
        return START_STICKY;
    }

    private void startInForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Patient monitoring", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Keeps the patient monitor connected");
            nm.createNotificationChannel(ch);
        }
        Notification n = null;
        if (Build.VERSION.SDK_INT >= 26) {
            n = new Notification.Builder(this, CHANNEL)
                    .setContentTitle("Pulso Monitor running")
                    .setContentText("Sending vitals to the hospital console")
                    .setSmallIcon(android.R.drawable.ic_menu_compass)
                    .setOngoing(true)
                    .build();
        }
        int type = 0;
        if (Build.VERSION.SDK_INT >= 29) {
            type = ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC;
            if (allowCamera && hasCameraPermission()) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
        }
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(1, n, type);
            } else {
                startForeground(1, n);
            }
        } catch (SecurityException e) {
            // camera-type FGS refused (permission not granted): retry data-sync only
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            }
            status.cameraError = "camera foreground type refused";
        }
    }

    private boolean hasCameraPermission() {
        return checkSelfPermission(android.Manifest.permission.CAMERA) == android.content.pm.PackageManager.PERMISSION_GRANTED;
    }

    private String wsUrl() {
        String base = Prefs.baseUrl(this);
        String httpBase = base.replaceFirst("^https://", "wss://").replaceFirst("^http://", "ws://");
        return httpBase.replaceAll("/+$", "") + "/ws/device?token=" + Prefs.token(this);
    }

    private void connectWs() {
        if (ws != null) { try { ws.close(); } catch (Exception ignored) {} }
        status.wsState = "connecting";
        ws = new WsClient(new WsClient.Listener() {
            @Override public void onOpen() {
                status.wsState = "online";
                sendNow(heartbeat());
                if (allowCamera && hasCameraPermission()) startCamera(); else reportCameraDenied();
            }
            @Override public void onHello(long ri, long fi, boolean assigned) {
                readingInterval = ri; frameInterval = fi;
                if (!assigned) handleUnassigned();
            }
            @Override public void onAck(boolean assigned) { if (!assigned) handleUnassigned(); }
            @Override public void onUnassigned() { handleUnassigned(); }
            @Override public void onClosed() { status.wsState = "offline"; }
            @Override public void onSendError(String m) { Log.w(TAG, "ws send: " + m); }
        });
        ws.connect(wsUrl());
        scheduleLoops();
    }

    private void scheduleLoops() {
        workerHandler.postDelayed(this::heartbeatLoop, 10_000);
        workerHandler.postDelayed(this::readingLoop, readingInterval);
    }

    private void heartbeatLoop() {
        if (workerHandler == null) return;
        sendNow(heartbeat());
        workerHandler.postDelayed(this::heartbeatLoop, 10_000);
    }

    private void readingLoop() {
        if (workerHandler == null) return;
        long now = System.currentTimeMillis();
        if (status.cameraStreaming && !Float.isNaN(status.bpm) && now - lastReadingAt >= readingInterval) {
            lastReadingAt = now;
            try {
                JSONObject r = new JSONObject();
                r.put("type", "reading");
                r.put("bpm", Math.round(status.bpm * 10f) / 10f);
                r.put("signal_quality", Math.round(status.quality));
                r.put("is_simulated", false);
                sendNow(r);
                status.readingsSent++;
            } catch (Exception ignored) {}
        }
        workerHandler.postDelayed(this::readingLoop, Math.max(1000, readingInterval));
    }

    private JSONObject heartbeat() {
        try {
            JSONObject h = new JSONObject();
            h.put("type", "heartbeat");
            h.put("ts", System.currentTimeMillis());
            h.put("camera", status.camera);
            return h;
        } catch (Exception e) { return new JSONObject(); }
    }

    private void sendNow(JSONObject msg) {
        if (ws != null) ws.send(msg);
    }

    private void startCamera() {
        if (camera != null) { camera.stop(); camera = null; }
        camera = new CameraEngine(this, new CameraEngine.Listener() {
            @Override public void onGreenSample(long t, float v) { /* bpm read via status */ }
            @Override public void onJpeg(byte[] jpeg) {
                try {
                    JSONObject f = new JSONObject();
                    f.put("type", "frame");
                    f.put("camera", camera.cameraName());
                    f.put("jpeg_b64", android.util.Base64.encodeToString(jpeg, android.util.Base64.NO_WRAP));
                    sendNow(f);
                    status.framesSent++;
                } catch (Exception ignored) {}
            }
            @Override public void onState(boolean streaming, String cam) {
                status.cameraStreaming = streaming;
                status.camera = streaming ? cam : "none";
                if (streaming) status.cameraError = null;
                sendNow(cameraState(cam, streaming));
            }
            @Override public void onError(String message) {
                status.cameraError = message;
                status.cameraStreaming = false;
                if ("camera permission denied".equals(message)) status.camera = "denied";
                sendNow(cameraState("none", false));
            }
        });
        // keep bpm fresh: sample loop updates status from engine
        workerHandler.post(new Runnable() {
            @Override public void run() {
                if (camera != null) {
                    status.bpm = camera.latestBpm();
                    status.quality = camera.latestQuality();
                }
                if (workerHandler != null) workerHandler.postDelayed(this, 500);
            }
        });
        boolean ok = camera.start();
        if (!ok) status.cameraError = status.cameraError != null ? status.cameraError : "camera failed to start";
    }

    private JSONObject cameraState(String cam, boolean streaming) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "camera_state");
            o.put("camera", streaming ? cam : "none");
            o.put("streaming", streaming);
            return o;
        } catch (Exception e) { return new JSONObject(); }
    }

    private void reportCameraDenied() {
        status.camera = "denied";
        status.cameraStreaming = false;
        status.cameraError = "camera permission not granted";
        sendNow(cameraState("none", false));
    }

    /** Assignment revoked or removed on the server: stop everything, hand the tablet back to patient selection. */
    private void handleUnassigned() {
        status.wsState = "unassigned";
        status.assignmentRevoked = true;
        status.cameraStreaming = false;
        status.camera = "none";
        try { if (camera != null) { camera.stop(); camera = null; staticCamera = null; } } catch (Exception ignored) {}
        if (workerHandler != null) workerHandler.removeCallbacksAndMessages(null);
        Prefs.clearPatient(this);
        stopSelf();
    }

    /** Experimental camera BP estimate from the live PPG stream (null when unavailable). */
    public static BpEstimator.Result currentBpEstimate() {
        CameraEngine cam = staticCamera;
        if (cam == null) return null;
        return BpEstimator.estimate(cam.latestFeatures());
    }

    /** Called by the UI to switch front/rear. */
    public static void switchCamera(Context ctx) {
        // no-op if service not running; camera switch handled via static hook below
        if (staticCamera != null) staticCamera.switchCamera();
    }
    private static CameraEngine staticCamera;

    @Override
    public void onDestroy() {
        if (workerHandler != null) { workerHandler.removeCallbacksAndMessages(null); workerHandler = null; }
        if (worker != null) { worker.quitSafely(); worker = null; }
        if (camera != null) { camera.stop(); camera = null; staticCamera = null; }
        if (ws != null) { ws.close(); ws = null; }
        status.wsState = "idle";
        status.cameraStreaming = false;
        super.onDestroy();
    }
}
