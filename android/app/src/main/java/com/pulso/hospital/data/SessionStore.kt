package com.pulso.hospital.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import java.util.UUID

class SessionStore(context: Context) {
    private val prefs: SharedPreferences = try {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            context,
            "pulso_hospital_secure_prefs",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    } catch (_: Exception) {
        // Fallback only if hardware keystore is unavailable on an emulator image
        context.getSharedPreferences("pulso_hospital_prefs_fallback", Context.MODE_PRIVATE)
    }

    fun getOrCreateDeviceKey(): String {
        val existing = prefs.getString("device_key", null)
        if (!existing.isNullOrBlank()) return existing
        val created = "tab-${UUID.randomUUID()}"
        prefs.edit().putString("device_key", created).apply()
        return created
    }

    fun saveSession(token: String, patient: PatientProfile) {
        prefs.edit()
            .putString("session_token", token)
            .putString("patient_id", patient.id)
            .putString("patient_username", patient.username)
            .putString("patient_full_name", patient.fullName)
            .putInt("patient_age", patient.age)
            .putString("patient_gender", patient.gender)
            .putString("patient_room", patient.room)
            .putBoolean("patient_is_minor", patient.isMinor)
            .putBoolean("monitoring_revoked", false)
            .putBoolean("patient_revoked", false)
            .apply()
    }

    fun getToken(): String? = prefs.getString("session_token", null)

    fun getPatient(): PatientProfile? {
        val id = prefs.getString("patient_id", null) ?: return null
        val username = prefs.getString("patient_username", null) ?: return null
        val fullName = prefs.getString("patient_full_name", null) ?: return null
        val age = prefs.getInt("patient_age", 0)
        val gender = prefs.getString("patient_gender", "prefer_not_to_say") ?: "prefer_not_to_say"
        val room = prefs.getString("patient_room", null)
        val isMinor = prefs.getBoolean("patient_is_minor", age < 18)
        return PatientProfile(id, username, fullName, age, gender, room, isMinor)
    }

    fun setMonitoringConsent(granted: Boolean) {
        prefs.edit().putBoolean("consent_monitoring_camera", granted).apply()
    }

    fun hasMonitoringConsent(): Boolean = prefs.getBoolean("consent_monitoring_camera", false)

    fun setMoodConsent(granted: Boolean) {
        prefs.edit().putBoolean("consent_mood_child", granted).apply()
    }

    fun hasMoodConsent(): Boolean = prefs.getBoolean("consent_mood_child", false)

    fun setLastMonitoringMode(mode: MonitoringMode) {
        prefs.edit().putString("last_monitoring_mode", mode.apiValue).apply()
    }

    fun getLastMonitoringMode(): MonitoringMode {
        val v = prefs.getString("last_monitoring_mode", MonitoringMode.IDLE.apiValue)
        return MonitoringMode.entries.firstOrNull { it.apiValue == v } ?: MonitoringMode.IDLE
    }

    fun setRevoked(revoked: Boolean) {
        prefs.edit().putBoolean("monitoring_revoked", revoked).apply()
    }

    fun isRevoked(): Boolean = prefs.getBoolean("monitoring_revoked", false)

    fun setPatientRevoked(revoked: Boolean) {
        prefs.edit().putBoolean("patient_revoked", revoked).apply()
    }

    fun isPatientRevoked(): Boolean = prefs.getBoolean("patient_revoked", false)

    fun clearSession() {
        val key = getOrCreateDeviceKey()
        prefs.edit().clear().putString("device_key", key).apply()
    }
}
