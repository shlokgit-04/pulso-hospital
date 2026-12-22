package com.pulso.hospital.ppg

import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.round

data class BpEstimateResult(
    val systolic: Int,
    val diastolic: Int,
    val source: String, // "experimental_optical" | "bluetooth_cuff" | "manual_cuff"
    val isExperimental: Boolean,
    val formatted: String
)

/**
 * Exact Kotlin port of original Pulso `src/lib/health/bpEstimator.ts`.
 * Explicitly UNCALIBRATED experimental optical trend — NOT for diagnosis or treatment.
 */
fun estimateOpticalBpTrend(
    bpm: Double?,
    hrvRmssd: Double?,
    stressIndex: Int?,
    perfusionIndex: Double?,
    age: Int?
): BpEstimateResult? {
    if (bpm == null || !bpm.isFinite()) return null

    val ageFactor = max(0.0, ((age ?: 35) - 30) * 0.28)
    val hrDelta = (bpm - 70.0) * 0.32
    val hrvDelta = if (hrvRmssd != null) (40.0 - min(80.0, hrvRmssd)) * 0.14 else 0.0
    val stressDelta = if (stressIndex != null) (stressIndex - 40) * 0.1 else 0.0
    val piDelta = if (perfusionIndex != null) (2.0 - min(5.0, perfusionIndex)) * 1.2 else 0.0

    val systolic = round(min(175.0, max(90.0, 114.0 + ageFactor + hrDelta + hrvDelta + stressDelta + piDelta))).toInt()
    val diastolic = round(min(110.0, max(58.0, 74.0 + ageFactor * 0.45 + hrDelta * 0.45 + hrvDelta * 0.4))).toInt()

    return BpEstimateResult(
        systolic = systolic,
        diastolic = diastolic,
        source = "experimental_optical",
        isExperimental = true,
        formatted = "~$systolic/$diastolic mmHg"
    )
}

/**
 * Bluetooth SIG Blood Pressure Measurement characteristic (0x2A35) parser
 * for future integration with validated external BLE cuffs (service 0x1810).
 */
object BluetoothBpProfileParser {
    const val SERVICE_UUID = "00001810-0000-1000-8000-00805f9b34fb"
    const val CHAR_BP_MEASUREMENT = "00002a35-0000-1000-8000-00805f9b34fb"

    fun parseSfloat(low: Int, high: Int): Double {
        val raw = ((high and 0xFF) shl 8) or (low and 0xFF)
        var mantissa = raw and 0x0FFF
        if (mantissa >= 0x0800) mantissa -= 0x1000
        var exponent = (raw shr 12) and 0x0F
        if (exponent >= 0x08) exponent -= 0x10
        return mantissa * 10.0.pow(exponent.toDouble())
    }

    fun parseMeasurement(bytes: ByteArray): Pair<Int, Int>? {
        if (bytes.size < 7) return null
        val flags = bytes[0].toInt() and 0xFF
        val isKpa = (flags and 0x01) != 0
        var sys = parseSfloat(bytes[1].toInt(), bytes[2].toInt())
        var dia = parseSfloat(bytes[3].toInt(), bytes[4].toInt())
        if (isKpa) {
            sys *= 7.50062
            dia *= 7.50062
        }
        val s = round(sys).toInt()
        val d = round(dia).toInt()
        if (s !in 40..300 || d !in 20..250) return null
        return s to d
    }
}
