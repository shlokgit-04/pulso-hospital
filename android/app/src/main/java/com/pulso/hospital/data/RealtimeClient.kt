package com.pulso.hospital.data

import android.os.Handler
import android.os.Looper
import com.pulso.hospital.BuildConfig
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.net.URLEncoder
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

    private val handler = Handler(Looper.getMainLooper())
    private val activeSocketRef = AtomicReference<WebSocket?>(null)
    private val connectedState = AtomicBoolean(false)
    @Volatile private var connecting = false
    private var token: String? = null
    @Volatile private var closedByUser = false
    private var backoffMs = 500L

    private val reconnectRunnable = Runnable { openSocket() }
    private val pingRunnable = object : Runnable {
        override fun run() {
            val s = activeSocketRef.get()
            if (s != null && connectedState.get() && !closedByUser) {
                s.send("""{"type":"ping"}""")
                handler.postDelayed(this, 15_000L)
            }
        }
    }

    fun isConnected(): Boolean = connectedState.get()

    fun reconnectNowIfDisconnected() {
        val tok = token ?: return
        if (closedByUser || connectedState.get()) return
        backoffMs = 500L
        handler.removeCallbacks(reconnectRunnable)
        openSocket()
    }

    fun connect(sessionToken: String) {
        if ((connectedState.get() || connecting) && token == sessionToken && !closedByUser) {
            return
        }
        token = sessionToken
        closedByUser = false
        backoffMs = 500L
        handler.removeCallbacks(reconnectRunnable)
        openSocket()
    }

    private fun openSocket() {
        val tok = token ?: return
        if (closedByUser) return
        handler.removeCallbacks(reconnectRunnable)
        handler.removeCallbacks(pingRunnable)
        connecting = true

        val prev = activeSocketRef.getAndSet(null)
        prev?.close(1000, "reconnect")

        val encoded = URLEncoder.encode(tok, "UTF-8")
        val req = Request.Builder().url("$relayBase/ws/device?token=$encoded").build()
        val socketHolder = AtomicReference<WebSocket?>(null)
        val newWs = client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (activeSocketRef.get() !== webSocket) return
                connecting = false
                backoffMs = 500L
                handler.removeCallbacks(reconnectRunnable)
                connectedState.set(true)
                onConnectionChange(true)
                handler.removeCallbacks(pingRunnable)
                handler.postDelayed(pingRunnable, 15_000L)
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (activeSocketRef.get() !== webSocket) return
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
                handler.removeCallbacks(pingRunnable)
                connectedState.set(false)
                onConnectionChange(false)
                scheduleReconnect()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (activeSocketRef.get() !== webSocket) return
                activeSocketRef.compareAndSet(webSocket, null)
                connecting = false
                handler.removeCallbacks(pingRunnable)
                connectedState.set(false)
                onConnectionChange(false)
                scheduleReconnect()
            }
        })
        socketHolder.set(newWs)
        activeSocketRef.set(newWs)
    }

    private fun scheduleReconnect() {
        if (closedByUser || token == null) return
        val delay = backoffMs
        backoffMs = (backoffMs * 2).coerceAtMost(8_000L)
        handler.removeCallbacks(reconnectRunnable)
        handler.postDelayed(reconnectRunnable, delay)
    }

    fun send(msg: JSONObject): Boolean = activeSocketRef.get()?.send(msg.toString()) ?: false

    fun disconnect() {
        closedByUser = true
        connecting = false
        token = null
        handler.removeCallbacksAndMessages(null)
        val cur = activeSocketRef.getAndSet(null)
        cur?.close(1000, "disconnect")
        connectedState.set(false)
        onConnectionChange(false)
    }
}
