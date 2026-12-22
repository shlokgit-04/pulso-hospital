package com.pulso.hospital.webrtc

import android.content.Context
import android.graphics.Bitmap
import android.os.SystemClock
import org.json.JSONObject
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.JavaI420Buffer
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.VideoFrame
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import java.util.concurrent.TimeUnit

/**
 * Low-latency WebRTC sender driven directly by CameraX Analysis frames (zero camera contention!).
 * One single camera hardware session powers PPG + Torch + ML Kit Mood + WebRTC simultaneously.
 */
class WebRtcCameraEngine(
    context: Context,
    private val sendSignal: (JSONObject) -> Unit,
    private val onPeerConnectedChange: (Boolean) -> Unit
) {
    private val eglBase: EglBase = EglBase.create()
    private val factory: PeerConnectionFactory
    private val videoSource: VideoSource
    private val videoTrack: VideoTrack
    private var peerConnection: PeerConnection? = null
    private var currentWatchId: String? = null
    private var lastFramePushMs = 0L
    @Volatile
    private var isConnected = false

    init {
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(context.applicationContext)
                .setEnableInternalTracer(false)
                .createInitializationOptions()
        )
        factory = PeerConnectionFactory.builder()
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(eglBase.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(eglBase.eglBaseContext))
            .createPeerConnectionFactory()
        videoSource = factory.createVideoSource(false)
        videoTrack = factory.createVideoTrack("pulso_video_0", videoSource)
        videoTrack.setEnabled(true)
    }

    fun isPeerConnected(): Boolean = isConnected

    /**
     * Converts a compact RGBA Bitmap from CameraX into I420 and feeds the WebRTC VideoSource.
     * Throttled to ~15 FPS so ordinary hospital tablets stay cool and responsive.
     */
    fun pushBitmapFrame(bitmap: Bitmap, rotationDegrees: Int) {
        if (peerConnection == null) return
        val now = SystemClock.elapsedRealtime()
        if (now - lastFramePushMs < 66L) return
        lastFramePushMs = now

        val w = (bitmap.width / 2) * 2
        val h = (bitmap.height / 2) * 2
        if (w < 16 || h < 16) return

        val pixels = IntArray(w * h)
        bitmap.getPixels(pixels, 0, w, 0, 0, w, h)
        val i420 = JavaI420Buffer.allocate(w, h)
        val yBuf = i420.dataY
        val uBuf = i420.dataU
        val vBuf = i420.dataV
        val yStride = i420.strideY
        val uStride = i420.strideU
        val vStride = i420.strideV

        for (j in 0 until h) {
            val rowOff = j * w
            val yRow = j * yStride
            val uvRow = (j shr 1) * uStride
            val vRow = (j shr 1) * vStride
            for (i in 0 until w) {
                val c = pixels[rowOff + i]
                val r = (c shr 16) and 0xFF
                val g = (c shr 8) and 0xFF
                val b = c and 0xFF
                val y = ((66 * r + 129 * g + 25 * b + 128) shr 8) + 16
                yBuf.put(yRow + i, y.coerceIn(0, 255).toByte())
                if ((j and 1) == 0 && (i and 1) == 0) {
                    val u = ((-38 * r - 74 * g + 112 * b + 128) shr 8) + 128
                    val v = ((112 * r - 94 * g - 18 * b + 128) shr 8) + 128
                    val idx = i shr 1
                    uBuf.put(uvRow + idx, u.coerceIn(0, 255).toByte())
                    vBuf.put(vRow + idx, v.coerceIn(0, 255).toByte())
                }
            }
        }

        val frame = VideoFrame(i420, rotationDegrees, TimeUnit.MILLISECONDS.toNanos(now))
        videoSource.capturerObserver.onFrameCaptured(frame)
        frame.release()
    }

    fun startOffer(watchId: String) {
        closePeer()
        currentWatchId = watchId
        val iceServers = listOf(
            PeerConnection.IceServer.builder("stun:stun.l.google.com:19302").createIceServer(),
            PeerConnection.IceServer.builder("stun:stun1.l.google.com:19302").createIceServer()
        )
        val rtcConfig = PeerConnection.RTCConfiguration(iceServers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
        }

        val pc = factory.createPeerConnection(rtcConfig, object : PeerConnection.Observer {
            override fun onIceCandidate(candidate: IceCandidate) {
                val wid = currentWatchId ?: return
                sendSignal(
                    JSONObject()
                        .put("type", "webrtc_ice")
                        .put("watch_id", wid)
                        .put(
                            "candidate",
                            JSONObject()
                                .put("candidate", candidate.sdp)
                                .put("sdpMid", candidate.sdpMid)
                                .put("sdpMLineIndex", candidate.sdpMLineIndex)
                        )
                )
            }

            override fun onConnectionChange(newState: PeerConnection.PeerConnectionState) {
                isConnected = newState == PeerConnection.PeerConnectionState.CONNECTED
                onPeerConnectedChange(isConnected)
            }

            override fun onSignalingChange(p0: PeerConnection.SignalingState?) {}
            override fun onIceConnectionChange(p0: PeerConnection.IceConnectionState?) {}
            override fun onIceConnectionReceivingChange(p0: Boolean) {}
            override fun onIceGatheringChange(p0: PeerConnection.IceGatheringState?) {}
            override fun onIceCandidatesRemoved(p0: Array<out IceCandidate>?) {}
            override fun onAddStream(p0: MediaStream?) {}
            override fun onRemoveStream(p0: MediaStream?) {}
            override fun onDataChannel(p0: org.webrtc.DataChannel?) {}
            override fun onRenegotiationNeeded() {}
            override fun onAddTrack(p0: RtpReceiver?, p1: Array<out MediaStream>?) {}
        }) ?: return

        peerConnection = pc
        pc.addTrack(videoTrack, listOf("pulso_stream"))

        val constraints = MediaConstraints().apply {
            mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveAudio", "false"))
            mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveVideo", "false"))
        }
        pc.createOffer(object : SimpleSdpObserver() {
            override fun onCreateSuccess(desc: SessionDescription) {
                pc.setLocalDescription(SimpleSdpObserver(), desc)
                sendSignal(
                    JSONObject()
                        .put("type", "webrtc_offer")
                        .put("watch_id", watchId)
                        .put("sdp", JSONObject().put("type", "offer").put("sdp", desc.description))
                )
            }
        }, constraints)
    }

    fun applyAnswer(watchId: String, sdpText: String) {
        if (watchId != currentWatchId) return
        peerConnection?.setRemoteDescription(
            SimpleSdpObserver(),
            SessionDescription(SessionDescription.Type.ANSWER, sdpText)
        )
    }

    fun addRemoteIce(watchId: String, candJson: JSONObject) {
        if (watchId != currentWatchId) return
        val sdp = candJson.optString("candidate").ifBlank { return }
        val mid = candJson.optString("sdpMid", "")
        val idx = candJson.optInt("sdpMLineIndex", 0)
        peerConnection?.addIceCandidate(IceCandidate(mid, idx, sdp))
    }

    fun closePeer() {
        isConnected = false
        currentWatchId = null
        try { peerConnection?.close() } catch (_: Exception) {}
        peerConnection = null
        onPeerConnectedChange(false)
    }

    fun release() {
        closePeer()
        try { videoTrack.dispose() } catch (_: Exception) {}
        try { videoSource.dispose() } catch (_: Exception) {}
        try { factory.dispose() } catch (_: Exception) {}
        try { eglBase.release() } catch (_: Exception) {}
    }
}

private open class SimpleSdpObserver : SdpObserver {
    override fun onCreateSuccess(desc: SessionDescription) {}
    override fun onSetSuccess() {}
    override fun onCreateFailure(error: String?) {}
    override fun onSetFailure(error: String?) {}
}
