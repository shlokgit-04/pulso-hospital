package com.pulso.hospital.data

enum class GenderOption(val apiValue: String, val label: String) {
    MALE("male", "Male"),
    FEMALE("female", "Female"),
    NON_BINARY("non_binary", "Non-binary"),
    PREFER_NOT_TO_SAY("prefer_not_to_say", "Prefer not to say");

    companion object {
        fun fromApi(value: String?): GenderOption =
            entries.firstOrNull { it.apiValue == value } ?: PREFER_NOT_TO_SAY
    }
}

enum class MonitoringMode(val apiValue: String, val label: String) {
    IDLE("idle", "Ready"),
    HEARTBEAT("heartbeat", "Heartbeat detection"),
    BP("bp", "Blood pressure"),
    MOOD("mood", "Mood detection"),
    CAMERA_ONLY("camera_only", "Doctor camera monitor")
}

enum class MoodCategory(val apiValue: String, val label: String) {
    HAPPY("happy", "Happy expression"),
    SAD("sad", "Sad expression"),
    NEUTRAL("neutral", "Neutral expression"),
    ANGRY("angry", "Angry expression"),
    SURPRISED("surprised", "Surprised expression")
}

data class PatientProfile(
    val id: String,
    val username: String,
    val fullName: String,
    val age: Int,
    val gender: String,
    val room: String? = null,
    val isMinor: Boolean = age < 18
)

data class DeviceCapabilities(
    val hasFrontCamera: Boolean = false,
    val hasRearCamera: Boolean = false,
    val hasTorch: Boolean = false,
    val concurrentCameras: Boolean = false
)

data class MoodResult(
    val category: MoodCategory,
    val confidence: Float,
    val timestampMs: Long,
    val faceDetected: Boolean = true
)

data class BpReading(
    val systolic: Int,
    val diastolic: Int,
    val pulse: Int?,
    val signalQuality: Int?,
    val source: String, // "experimental_optical", "bluetooth_cuff", "manual_cuff"
    val isExperimental: Boolean,
    val timestampMs: Long
)

data class AppUpdateInfo(
    val versionName: String,
    val apkUrl: String,
    val sha256Hex: String?,
    val sizeBytes: Long,
    val releaseNotes: String
)

data class LiveMonitoringUiState(
    val mode: MonitoringMode = MonitoringMode.IDLE,
    val activeCamera: String = "none", // "rear", "front", "none"
    val torchActive: Boolean = false,
    val torchSupported: Boolean = false,
    val torchElapsedSeconds: Int = 0,
    val torchThermalPaused: Boolean = false,
    val cameraStreaming: Boolean = false,
    val doctorCameraActive: Boolean = false,
    val doctorHeartbeatActive: Boolean = false,
    val patientSelfTestActive: Boolean = false,
    val patientMoodActive: Boolean = false,
    val doctorWatching: Boolean = false,
    val resourceNote: String? = null,
    val wsConnected: Boolean = false,
    val webrtcConnected: Boolean = false,
    val monitoringRevoked: Boolean = false,
    val cameraError: String? = null,
    val statusMessage: String = "Ready",
    val ppgState: String = "standby",
    val bpm: Double? = null,
    val signalQuality: Int = 0,
    val hrvRmssd: Double? = null,
    val hrvSdnn: Double? = null,
    val respiratoryRate: Double? = null,
    val perfusionIndex: Double? = null,
    val stressIndex: Int? = null,
    val rhythmRegularity: Double? = null,
    val detectedPulses: Int = 0,
    val dominantChannel: String? = null,
    val fps: Double = 0.0,
    val streamFps: Double = 0.0,
    val waveform: List<Float> = emptyList(),
    val warningMessage: String? = null,
    val latestBp: BpReading? = null,
    val latestMood: MoodResult? = null,
    val faceDetected: Boolean = false,
    val readyUpdateVersion: String? = null,
    val capabilities: DeviceCapabilities = DeviceCapabilities()
)
