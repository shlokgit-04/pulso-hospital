package com.pulso.hospital

import com.pulso.hospital.ppg.BluetoothBpProfileParser
import com.pulso.hospital.ppg.estimateOpticalBpTrend
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BpEstimatorTest {
    @Test
    fun returnsNullWhenBpmUnavailable() {
        assertNull(estimateOpticalBpTrend(null, 42.0, 30, 2.0, 65))
    }

    @Test
    fun producesBoundedExperimentalEstimate() {
        val res = estimateOpticalBpTrend(72.0, 38.0, 35, 2.2, 40)
        assertNotNull(res)
        assertEquals("experimental_optical", res!!.source)
        assertTrue(res.isExperimental)
        assertTrue(res.systolic in 90..175)
        assertTrue(res.diastolic in 58..110)
    }

    @Test
    fun parsesBluetoothSigBpMeasurementMmHg() {
        // flags=0 (mmHg), systolic=120, diastolic=80, MAP=93
        val bytes = byteArrayOf(0x00, 120, 0x00, 80, 0x00, 93, 0x00)
        val parsed = BluetoothBpProfileParser.parseMeasurement(bytes)
        assertEquals(120 to 80, parsed)
    }
}
