package dev.shlok.pulsohospital;

import org.json.JSONObject;

import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/** Device WebSocket with exponential-backoff reconnect. */
public class WsClient {
    public interface Listener {
        void onOpen();
        void onHello(long readingIntervalMs, long frameIntervalMs);
        void onClosed();
        void onSendError(String message);
    }

    private final OkHttpClient http = new OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .pingInterval(20, TimeUnit.SECONDS)
            .build();
    private final Listener listener;
    private volatile WebSocket ws;
    private volatile boolean wantConnected = false;
    private int backoffMs = 1000;

    public WsClient(Listener listener) { this.listener = listener; }

    public void connect(String url) {
        wantConnected = true;
        backoffMs = 1000;
        open(url);
    }

    private void open(String url) {
        Request req = new Request.Builder().url(url).build();
        ws = http.newWebSocket(req, new WebSocketListener() {
            @Override public void onOpen(WebSocket webSocket, Response response) {
                backoffMs = 1000;
                listener.onOpen();
            }
            @Override public void onMessage(WebSocket webSocket, String text) {
                try {
                    JSONObject m = new JSONObject(text);
                    if ("hello".equals(m.optString("type"))) {
                        listener.onHello(m.optLong("reading_interval_ms", 3000), m.optLong("frame_interval_ms", 1200));
                    }
                } catch (Exception ignored) {}
            }
            @Override public void onFailure(WebSocket webSocket, Throwable t, Response response) {
                listener.onClosed();
                if (wantConnected) {
                    new Thread(() -> {
                        try { Thread.sleep(backoffMs); } catch (InterruptedException ignored) { return; }
                        backoffMs = Math.min(backoffMs * 2, 30000);
                        if (wantConnected) open(url);
                    }).start();
                }
            }
            @Override public void onClosed(WebSocket webSocket, int code, String reason) {
                listener.onClosed();
            }
        });
    }

    public boolean send(JSONObject msg) {
        WebSocket w = ws;
        if (w == null) { listener.onSendError("not connected"); return false; }
        return w.send(msg.toString());
    }

    public void close() {
        wantConnected = false;
        WebSocket w = ws;
        if (w != null) try { w.close(1000, "bye"); } catch (Exception ignored) {}
    }
}
