package dev.shlok.pulsohospital;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.graphics.YuvImage;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Camera2 engine: keeps a repeating YUV_420_888 capture on a background thread,
 * computes mean green for PPG and (optionally) produces small JPEG frames for
 * the doctor console. Designed to run inside a camera-type foreground service,
 * which keeps camera access alive when the activity is minimized (Android 11+).
 */
public class CameraEngine {
    private static final String TAG = "PulsoCamera";
    public interface Listener {
        void onGreenSample(long tMs, float greenMean);
        void onJpeg(byte[] jpeg);
        void onState(boolean streaming, String camera);
        void onError(String message);
    }

    private final Context context;
    private final Listener listener;
    private final PpgAnalyzer ppg = new PpgAnalyzer();

    private HandlerThread thread;
    private Handler handler;
    private CameraDevice camera;
    private CameraCaptureSession session;
    private ImageReader reader;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private volatile boolean wantJpeg = true;
    private volatile int lensFacing = CameraCharacteristics.LENS_FACING_BACK;
    private long lastJpegAt = 0;

    public CameraEngine(Context context, Listener listener) {
        this.context = context;
        this.listener = listener;
    }

    public boolean start() {
        if (running.get()) return true;
        thread = new HandlerThread("pulso-camera");
        thread.start();
        handler = new Handler(thread.getLooper());
        running.set(true);
        open(lensFacing);
        return running.get();
    }

    public void stop() {
        running.set(false);
        try { if (session != null) { session.close(); session = null; } } catch (Exception ignored) {}
        try { if (camera != null) { camera.close(); camera = null; } } catch (Exception ignored) {}
        try { if (reader != null) { reader.close(); reader = null; } } catch (Exception ignored) {}
        if (thread != null) { thread.quitSafely(); thread = null; }
        listener.onState(false, cameraName());
    }

    public void switchCamera() {
        lensFacing = (lensFacing == CameraCharacteristics.LENS_FACING_BACK)
                ? CameraCharacteristics.LENS_FACING_FRONT : CameraCharacteristics.LENS_FACING_BACK;
        if (running.get()) { closeOnly(); open(lensFacing); }
        else listener.onState(false, cameraName());
    }

    public void setWantJpeg(boolean want) { wantJpeg = want; }
    public String cameraName() { return lensFacing == CameraCharacteristics.LENS_FACING_FRONT ? "front" : "rear"; }
    public float latestBpm() { return ppg.lastBpm(); }
    public BpEstimator.Features latestFeatures() { return ppg.features(); }
    public float latestQuality() { return ppg.quality(); }

    private void closeOnly() {
        try { if (session != null) { session.close(); session = null; } } catch (Exception ignored) {}
        try { if (camera != null) { camera.close(); camera = null; } } catch (Exception ignored) {}
        try { if (reader != null) { reader.close(); reader = null; } } catch (Exception ignored) {}
    }

    @SuppressLint("MissingPermission")
    private void open(int facing) {
        try {
            CameraManager cm = (CameraManager) context.getSystemService(Context.CAMERA_SERVICE);
            String id = findCamera(cm, facing);
            if (id == null) { listener.onError("no camera for facing " + facing); running.set(false); return; }
            reader = ImageReader.newInstance(640, 480, ImageFormat.YUV_420_888, 4);
            reader.setOnImageAvailableListener(this::onImage, handler);
            cm.openCamera(id, new CameraDevice.StateCallback() {
                @Override public void onOpened(CameraDevice c) {
                    camera = c;
                    try {
                        c.createCaptureSession(java.util.Collections.singletonList(reader.getSurface()),
                                new CameraCaptureSession.StateCallback() {
                                    @Override public void onConfigured(CameraCaptureSession s) {
                                        session = s;
                                        try {
                                            CaptureRequest.Builder b = c.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                                            b.addTarget(reader.getSurface());
                                            b.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO);
                                            s.setRepeatingRequest(b.build(), null, handler);
                                            listener.onState(true, cameraName());
                                        } catch (Exception e) {
                                            listener.onError("session start failed: " + e.getMessage());
                                        }
                                    }
                                    @Override public void onConfigureFailed(CameraCaptureSession s) {
                                        listener.onError("session configure failed");
                                    }
                                }, handler);
                    } catch (Exception e) {
                        listener.onError("session create failed: " + e.getMessage());
                    }
                }
                @Override public void onDisconnected(CameraDevice c) { try { c.close(); } catch (Exception ignored) {} running.set(false); listener.onState(false, cameraName()); }
                @Override public void onError(CameraDevice c, int error) { try { c.close(); } catch (Exception ignored) {} running.set(false); listener.onError("camera error " + error); }
            }, handler);
        } catch (SecurityException e) {
            running.set(false);
            listener.onError("camera permission denied");
        } catch (Exception e) {
            running.set(false);
            listener.onError("open failed: " + e.getMessage());
        }
    }

    private String findCamera(CameraManager cm, int facing) {
        try {
            for (String id : cm.getCameraIdList()) {
                CameraCharacteristics ch = cm.getCameraCharacteristics(id);
                Integer f = ch.get(CameraCharacteristics.LENS_FACING);
                if (f != null && f == facing) return id;
            }
        } catch (Exception ignored) {}
        return null;
    }

    private void onImage(ImageReader r) {
        if (!running.get()) return;
        Image img = null;
        try {
            img = r.acquireLatestImage();
            if (img == null) return;
            long t = System.currentTimeMillis();
            float green = meanGreen(img);
            float bpm = ppg.push(t, green);
            if (bpm != Float.NaN && !Float.isNaN(bpm)) {
                listener.onGreenSample(t, bpm); // bpm carried via latestBpm(); sample marks activity
            }
            if (wantJpeg && t - lastJpegAt >= 1200) {
                byte[] jpeg = yuvToJpeg(img, 35);
                if (jpeg != null && jpeg.length < 200_000) { lastJpegAt = t; listener.onJpeg(jpeg); }
            }
        } catch (Exception e) {
            Log.w(TAG, "frame error", e);
        } finally {
            if (img != null) img.close();
        }
    }

    /** Mean green channel approximated from YUV (BT.601). Sub-samples for speed. */
    private float meanGreen(Image img) {
        try {
            Image.Plane uP = img.getPlanes()[1];
            Image.Plane vP = img.getPlanes()[2];
            double uMean = planeMean(uP), vMean = planeMean(vP);
            double yMean = planeMean(img.getPlanes()[0]);
            double g = yMean - 0.344136 * (uMean - 128) - 0.714136 * (vMean - 128);
            return (float) Math.max(0, Math.min(255, g));
        } catch (Exception e) { return Float.NaN; }
    }

    private double planeMean(Image.Plane p) {
        ByteBuffer b = p.getBuffer();
        b.rewind();
        int step = Math.max(1, b.remaining() / 4096);
        double sum = 0; int n = 0;
        for (int i = 0; i < b.remaining(); i += step) { sum += (b.get(i) & 0xff); n++; }
        return n > 0 ? sum / n : 128;
    }

    /** YUV_420_888 -> NV21 -> JPEG (small, for doctor console live view). */
    private byte[] yuvToJpeg(Image img, int quality) {
        try {
            int w = img.getWidth(), h = img.getHeight();
            byte[] nv21 = new byte[w * h * 3 / 2];
            Image.Plane yP = img.getPlanes()[0];
            Image.Plane uP = img.getPlanes()[1];
            Image.Plane vP = img.getPlanes()[2];
            ByteBuffer yB = yP.getBuffer(); yB.rewind();
            int pos = 0;
            int yRowStride = yP.getRowStride(), yPixStride = yP.getPixelStride();
            for (int row = 0; row < h; row++) {
                for (int col = 0; col < w; col++) {
                    nv21[pos++] = yB.get(row * yRowStride + col * yPixStride);
                }
            }
            int chromaRowStride = uP.getRowStride(), chromaPixStride = uP.getPixelStride();
            ByteBuffer uB = uP.getBuffer(); uB.rewind();
            ByteBuffer vB = vP.getBuffer(); vB.rewind();
            for (int row = 0; row < h / 2; row++) {
                for (int col = 0; col < w / 2; col++) {
                    nv21[pos++] = vB.get(row * chromaRowStride + col * chromaPixStride);
                    nv21[pos++] = uB.get(row * chromaRowStride + col * chromaPixStride);
                }
            }
            YuvImage yuv = new YuvImage(nv21, ImageFormat.NV21, w, h, null);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            yuv.compressToJpeg(new Rect(0, 0, w, h), quality, out);
            return out.toByteArray();
        } catch (Exception e) {
            return null;
        }
    }
}
