package com.pulso.hospital.data

import android.os.SystemClock
import com.pulso.hospital.BuildConfig
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class RealtimeClient(
    private val relayBase: String = BuildConfig.RELAY_WS_BASE,
    private val onConnectionChange: (Boolean) -> Unit,
    private val onCommand: (JSONObject) -> Unit
) {
    private val client = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .retryOnConnectionFailure(true)
        .build()

    private val scheduler = Executors.newSingleThreadScheduledExecutor()
    private val activeSocketRef = AtomicReference<WebSocket?>(null)
    private val connectedState = AtomicBoolean(false)
    private var reconnectFuture: ScheduledFuture<*>? = null
    private var pingFuture: ScheduledFuture<*>? = null
    @Volatile private var connecting = false
    @Volatile private var token: String? = null
    @Volatile private var closedByUser = false
    @Volatile private var lastServerRxElapsedMs = 0L
    private var backoffMs = 500L

    fun isConnected(): Boolean = connectedState.get()

    fun reconnectNowIfDisconnected() {
        if (token == null || closedByUser || connectedState.get()) return
        backoffMs = 500L
        reconnectFuture?.cancel(false)
        openSocket()
    }

    /** Called by background loops & Doze AlarmManager ticks to detect zombie NAT sockets immediately. */
    fun ensureAliveAndPing() {
        if (token == null || closedByUser) return
        val ws = activeSocketRef.get()
        if (!connectedState.get() || ws == null) {
            if (!connecting) {
                backoffMs = 500L
                reconnectFuture?.cancel(false)
                openSocket()
            }
            return
        }
        val silenceMs = SystemClock.elapsedRealtime() - lastServerRxElapsedMs
        if (lastServerRxElapsedMs > 0L && silenceMs > 45_000L) {
            // Silent zombie TCP connection after Doze or router NAT timeout — replace socket cleanly
            activeSocketRef.compareAndSet(ws, null)
            connectedState.set(false)
            onConnectionChange(false)
            runCatching { ws.cancel() }
            backoffMs = 500L
            openSocket()
            return
        }
        if (!ws.send("""{"type":"ping"}""")) {
            activeSocketRef.compareAndSet(ws, null)
            connectedState.set(false)
            onConnectionChange(false)
            runCatching { ws.cancel() }
            openSocket()
        }
    }

    fun connect(sessionToken: String) {
        if ((connectedState.get() || connecting) && token == sessionToken && !closedByUser) {
            return
        }
        token = sessionToken
        closedByUser = false
        backoffMs = 500L
        reconnectFuture?.cancel(false)
        openSocket()
    }

    @Synchronized
    private fun openSocket() {
        val tok = token ?: return
        if (closedByUser) return
        reconnectFuture?.cancel(false)
        pingFuture?.cancel(false)
        connecting = true

        val prev = activeSocketRef.getAndSet(null)
        prev?.close(1000, "reconnect")

        val encoded = URLEncoder.encode(tok, "UTF-8")
        val req = Request.Builder().url("$relayBase/ws/device?token=$encoded").build()
        val newWs = client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (activeSocketRef.get() !== webSocket) return
                connecting = false
                backoffMs = 500L
                lastServerRxElapsedMs = SystemClock.elapsedRealtime()
                reconnectFuture?.cancel(false)
                connectedState.set(true)
                onConnectionChange(true)
                scheduleNextPing()
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (activeSocketRef.get() !== webSocket) return
                lastServerRxElapsedMs = SystemClock.elapsedRealtime()
                runCatching { JSONObject(text) }.getOrNull()?.let { msg ->
                    val t = msg.optString("type")
                    if (t != "ack" && t != "pong") {
                        onCommand(msg)
                    }
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (activeSocketRef.get() !== webSocket) return
                activeSocketRef.compareAndSet(webSocket, null)
                connecting = false
                pingFuture?.cancel(false)
                connectedState.set(false)
                onConnectionChange(false)
                scheduleReconnect()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (activeSocketRef.get() !== webSocket) return
                activeSocketRef.compareAndSet(webSocket, null)
                connecting = false
                pingFuture?.cancel(false)
                connectedState.set(false)
                onConnectionChange(false)
                scheduleReconnect()
            }
        })
        activeSocketRef.set(newWs)
    }

    private fun scheduleNextPing() {
        pingFuture?.cancel(false)
        if (closedByUser || token == null) return
        pingFuture = scheduler.schedule({
            ensureAliveAndPing()
            if (connectedState.get() && !closedByUser) scheduleNextPing()
        }, 15L, TimeUnit.SECONDS)
    }

    private fun scheduleReconnect() {
        if (closedByUser || token == null) return
        val delay = backoffMs
        backoffMs = (backoffMs * 2).coerceAtMost(8_000L)
        reconnectFuture?.cancel(false)
        reconnectFuture = scheduler.schedule({ openSocket() }, delay, TimeUnit.MILLISECONDS)
    }

    fun send(msg: JSONObject): Boolean = activeSocketRef.get()?.send(msg.toString()) ?: false

    fun disconnect() {
        closedByUser = true
        connecting = false
        token = null
        reconnectFuture?.cancel(false)
        pingFuture?.cancel(false)
        runCatching { scheduler.shutdownNow() }
        val cur = activeSocketRef.getAndSet(null)
        cur?.close(1000, "disconnect")
        connectedState.set(false)
        onConnectionChange(false)
    }
}
