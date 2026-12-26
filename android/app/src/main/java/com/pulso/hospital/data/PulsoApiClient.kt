package com.pulso.hospital.data

import android.os.Build
import com.pulso.hospital.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

data class AuthResult(val token: String, val patient: PatientProfile)

class PulsoApiClient(private val apiBase: String = BuildConfig.API_BASE) {
    private val jsonType = "application/json; charset=utf-8".toMediaType()
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(20, TimeUnit.SECONDS)
        .build()

    suspend fun register(
        fullName: String,
        age: Int,
        gender: String,
        username: String,
        passwordOrPin: String,
        deviceKey: String,
        caps: DeviceCapabilities,
        room: String? = null
    ): Result<AuthResult> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject()
                .put("full_name", fullName.trim())
                .put("age", age)
                .put("gender", gender)
                .put("username", username.trim().lowercase())
                .put("password_or_pin", passwordOrPin)
                .put("device_key", deviceKey)
                .put("device_name", "${Build.MANUFACTURER} ${Build.MODEL}")
                .put("android_version", "Android ${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT})")
                .put("app_version", BuildConfig.VERSION_NAME)
                .put("has_front_camera", caps.hasFrontCamera)
                .put("has_rear_camera", caps.hasRearCamera)
                .put("has_torch", caps.hasTorch)
                .put("concurrent_cameras", caps.concurrentCameras)
            if (!room.isNullOrBlank()) payload.put("room", room.trim())
            val body = post("/api/auth/register", payload, null)
            parseAuth(body)
        }
    }

    suspend fun login(
        username: String,
        passwordOrPin: String,
        deviceKey: String,
        caps: DeviceCapabilities
    ): Result<AuthResult> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject()
                .put("username", username.trim().lowercase())
                .put("password_or_pin", passwordOrPin)
                .put("device_key", deviceKey)
                .put("device_name", "${Build.MANUFACTURER} ${Build.MODEL}")
                .put("android_version", "Android ${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT})")
                .put("app_version", BuildConfig.VERSION_NAME)
                .put("has_front_camera", caps.hasFrontCamera)
                .put("has_rear_camera", caps.hasRearCamera)
                .put("has_torch", caps.hasTorch)
                .put("concurrent_cameras", caps.concurrentCameras)
            val body = post("/api/auth/login", payload, null)
            parseAuth(body)
        }
    }

    suspend fun logout(token: String) = withContext(Dispatchers.IO) {
        runCatching { post("/api/auth/logout", JSONObject(), token) }
    }

    suspend fun recordConsent(
        token: String,
        consentType: String,
        granted: Boolean,
        grantedByName: String?,
        relationship: String
    ): Result<Boolean> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject()
                .put("consent_type", consentType)
                .put("granted", granted)
                .put("relationship", relationship)
            if (!grantedByName.isNullOrBlank()) payload.put("granted_by_name", grantedByName.trim())
            post("/api/patient/consent", payload, token)
            true
        }
    }

    suspend fun revokeMonitoring(token: String) = withContext(Dispatchers.IO) {
        runCatching { post("/api/patient/revoke", JSONObject(), token) }
    }

    suspend fun heartbeat(
        token: String,
        activeCamera: String,
        mode: MonitoringMode,
        monitoringActive: Boolean,
        caps: DeviceCapabilities,
        resume: Boolean = false,
        lastError: String? = null
    ) = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject()
                .put("active_camera", activeCamera)
                .put("monitoring_mode", mode.apiValue)
                .put("monitoring_active", monitoringActive)
                .put("app_version", BuildConfig.VERSION_NAME)
                .put("has_front_camera", caps.hasFrontCamera)
                .put("has_rear_camera", caps.hasRearCamera)
                .put("has_torch", caps.hasTorch)
                .put("concurrent_cameras", caps.concurrentCameras)
                .put("resume", resume)
                .put("last_error", lastError ?: JSONObject.NULL)
            post("/api/device/heartbeat", payload, token)
        }
    }

    suspend fun sendReading(
        token: String,
        mode: String,
        bpm: Double,
        sqi: Int,
        hrvRmssd: Double?,
        hrvSdnn: Double?,
        respRate: Double?,
        perfusionIndex: Double?,
        stressIndex: Int?,
        rhythmRegularity: Double?,
        dominantChannel: String?,
        state: String,
        waveform: List<Float>
    ) = withContext(Dispatchers.IO) {
        runCatching {
            val wf = JSONArray()
            waveform.takeLast(200).forEach { wf.put(it.toDouble()) }
            val payload = JSONObject()
                .put("mode", mode)
                .put("bpm", bpm)
                .put("signal_quality", sqi)
                .put("state", state)
                .put("waveform_snapshot", wf)
            if (hrvRmssd != null) payload.put("hrv_rmssd", hrvRmssd)
            if (hrvSdnn != null) payload.put("hrv_sdnn", hrvSdnn)
            if (respRate != null) payload.put("respiratory_rate", respRate)
            if (perfusionIndex != null) payload.put("perfusion_index", perfusionIndex)
            if (stressIndex != null) payload.put("stress_index", stressIndex)
            if (rhythmRegularity != null) payload.put("rhythm_regularity", rhythmRegularity)
            if (dominantChannel != null) payload.put("dominant_channel", dominantChannel)
            post("/api/device/readings", payload, token)
        }
    }

    suspend fun sendBp(token: String, reading: BpReading) = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject()
                .put("systolic", reading.systolic)
                .put("diastolic", reading.diastolic)
                .put("source", reading.source)
            if (reading.pulse != null) payload.put("pulse", reading.pulse)
            if (reading.signalQuality != null) payload.put("signal_quality", reading.signalQuality)
            post("/api/device/bp", payload, token)
        }
    }

    suspend fun sendMood(token: String, result: MoodResult): Result<Boolean> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject()
                .put("category", result.category.apiValue)
                .put("confidence", result.confidence.toDouble())
            post("/api/device/mood", payload, token)
            true
        }
    }

    private fun post(path: String, json: JSONObject, token: String?): JSONObject {
        val builder = Request.Builder()
            .url(apiBase + path)
            .post(json.toString().toRequestBody(jsonType))
            .header("Content-Type", "application/json")
        if (!token.isNullOrBlank()) builder.header("Authorization", "Bearer $token")
        client.newCall(builder.build()).execute().use { res ->
            val raw = res.body?.string().orEmpty()
            val obj = runCatching { JSONObject(raw) }.getOrElse { JSONObject() }
            if (!res.isSuccessful) {
                throw IllegalStateException(obj.optString("error").ifBlank { "Request failed (HTTP ${res.code})" })
            }
            return obj
        }
    }

    private fun parseAuth(body: JSONObject): AuthResult {
        val token = body.getString("token")
        val p = body.getJSONObject("patient")
        val profile = PatientProfile(
            id = p.getString("id"),
            username = p.getString("username"),
            fullName = p.getString("full_name"),
            age = p.getInt("age"),
            gender = p.getString("gender"),
            room = if (p.isNull("room")) null else p.optString("room"),
            isMinor = p.optBoolean("is_minor", p.getInt("age") < 18)
        )
        return AuthResult(token, profile)
    }
}
