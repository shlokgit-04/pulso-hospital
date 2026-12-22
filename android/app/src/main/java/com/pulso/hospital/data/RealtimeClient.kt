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

class RealtimeClient(
    private val relayBase: String = BuildConfig.RELAY_WS_BASE,
    private val onConnectionChange: (Boolean) -> Unit,
    private val onCommand: (JSONObject) -> Unit
) {
    private val client = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()

    private val handler = Handler(Looper.getMainLooper())
    private var ws: WebSocket? = null
    private var token: String? = null
    private var closedByUser = false
    private var backoffMs = 1500L

    fun connect(sessionToken: String) {
        token = sessionToken
        closedByUser = false
        backoffMs = 1500L
        openSocket()
    }

    private fun openSocket() {
        val tok = token ?: return
        if (closedByUser) return
        ws?.cancel()
        val encoded = URLEncoder.encode(tok, "UTF-8")
        val req = Request.Builder().url("$relayBase/ws/device?token=$encoded").build()
        ws = client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                backoffMs = 1500L
                onConnectionChange(true)
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                runCatching { JSONObject(text) }.getOrNull()?.let { msg ->
                    if (msg.optString("type") != "ack" && msg.optString("type") != "pong") {
                        onCommand(msg)
                    }
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                onConnectionChange(false)
                scheduleReconnect()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                onConnectionChange(false)
                scheduleReconnect()
            }
        })
    }

    private fun scheduleReconnect() {
        if (closedByUser || token == null) return
        val delay = backoffMs
        backoffMs = (backoffMs * 2).coerceAtMost(15_000L)
        handler.removeCallbacksAndMessages(null)
        handler.postDelayed({ openSocket() }, delay)
    }

    fun send(msg: JSONObject): Boolean = ws?.send(msg.toString()) ?: false

    fun disconnect() {
        closedByUser = true
        token = null
        handler.removeCallbacksAndMessages(null)
        ws?.close(1000, "disconnect")
        ws = null
        onConnectionChange(false)
    }
}
