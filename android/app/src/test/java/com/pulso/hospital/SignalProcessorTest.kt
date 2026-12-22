package com.pulso.hospital

import com.pulso.hospital.ppg.ANALYSIS_FS
import com.pulso.hospital.ppg.PpgAnalyzer
import com.pulso.hospital.ppg.PpgMode
import com.pulso.hospital.ppg.RegionRgb
import com.pulso.hospital.ppg.RgbSample
import com.pulso.hospital.ppg.SignalQualityState
import com.pulso.hospital.ppg.biquadBandpassZeroPhase
import com.pulso.hospital.ppg.computeFftPowerSpectrum
import com.pulso.hospital.ppg.detectSystolicPeaks
import com.pulso.hospital.ppg.estimateRespiratoryRate
import com.pulso.hospital.ppg.resampleUniform
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

class SignalProcessorTest {

    private fun makePulseSamples(
        bpm: Double,
        durationSec: Double,
        fps: Double = 30.0,
        jitterMs: Double = 0.0,
        redDc: Double = 195.0,
        redAc: Double = 3.2,
        greenDc: Double = 88.0,
        greenAc: Double = 2.4,
        blueDc: Double = 45.0,
        blueAc: Double = 0.6,
        respRateBrpm: Double = 15.0,
        noiseAmp: Double = 0.0,
        clippedBrightPct: Double? = null
    ): List<RgbSample> {
        val dt = 1000.0 / fps
        val total = (durationSec * fps).toInt()
        val fHeart = bpm / 60.0
        val fResp = respRateBrpm / 60.0
        val out = ArrayList<RgbSample>(total)
        for (i in 0 until total) {
            val jitter = if (jitterMs > 0.0 && i > 0) sin(i * 1.7) * jitterMs else 0.0
            val tMs = i * dt + jitter
            val tSec = tMs / 1000.0
            val phase = 2.0 * PI * fHeart * tSec
            val pulseWave = sin(phase) + 0.25 * sin(2.0 * phase - 0.6)
            val respMod = 1.0 + 0.15 * sin(2.0 * PI * fResp * tSec)
            val drift = 0.8 * sin(2.0 * PI * fResp * tSec)
            val noise = noiseAmp * sin(i * 12.9898) * cos(i * 4.1414)
            out.add(
                RgbSample(
                    timeMs = tMs,
                    r = min(255.0, max(0.0, redDc + redAc * pulseWave * respMod + drift + noise)),
                    g = min(255.0, max(0.0, greenDc + greenAc * pulseWave * respMod + drift * 0.5 + noise)),
                    b = min(255.0, max(0.0, blueDc + blueAc * pulseWave * respMod + noise)),
                    clippedDarkPct = 0.0,
                    clippedBrightPct = clippedBrightPct ?: if (redDc >= 253.0) 0.92 else 0.0
                )
            )
        }
        return out
    }

    @Test
    fun resamplesUnevenTimestampsToUniform30Hz() {
        val ts = doubleArrayOf(0.0, 31.0, 68.0, 99.0, 134.0, 166.0, 201.0)
        val vals = DoubleArray(ts.size) { sin((2.0 * PI * 1.2 * ts[it]) / 1000.0) }
        val r = resampleUniform(ts, vals, ANALYSIS_FS)
        assertTrue(r.values.size >= 6)
        assertTrue(r.avgFps in 25.0..35.0)
    }

    @Test
    fun bandpassPreserves75Bpm() {
        val n = 30 * 15
        val raw = DoubleArray(n) { i ->
            val t = i / 30.0
            100.0 + 8.0 * sin(2.0 * PI * 0.12 * t) + 2.0 * sin(2.0 * PI * 1.25 * t) + 1.5 * sin(2.0 * PI * 9.0 * t)
        }
        val filtered = biquadBandpassZeroPhase(raw, 30.0, 0.67, 3.5)
        val spec = computeFftPowerSpectrum(filtered.copyOfRange(60, filtered.size - 60), 30.0)
        assertTrue(spec.peakFreqHz * 60.0 in 73.5..76.5)
        assertTrue(spec.snrDb > 6.0)
    }

    @Test
    fun detectsPeaksAndHrv() {
        val fs = 30.0
        var phase = 0.0
        val signal = DoubleArray((fs * 16).toInt()) { i ->
            val t = i / fs
            val instantFreq = 1.2 + 0.04 * sin(2.0 * PI * 0.2 * t)
            phase += (2.0 * PI * instantFreq) / fs
            sin(phase)
        }
        val p = detectSystolicPeaks(signal, fs, 0.27)
        assertTrue(p.cleanIbisMs.size >= 10)
        assertNotNull(p.bpmMedian)
        assertTrue(p.bpmMedian!! in 68.0..76.0)
        assertNotNull(p.rmssd)
        assertNotNull(p.sdnn)
        assertTrue(p.regularityPct!! > 70.0)
    }

    @Test
    fun estimatesRespiratoryRate() {
        val fs = 30.0
        val raw = DoubleArray((fs * 24).toInt()) { i ->
            val t = i / fs
            180.0 + 2.5 * sin(2.0 * PI * (16.0 / 60.0) * t) + 1.5 * sin(2.0 * PI * 1.2 * t)
        }
        val rr = estimateRespiratoryRate(raw, fs)
        assertNotNull(rr)
        assertTrue(rr!! in 13.0..19.0)
    }

    @Test
    fun recovers76BpmFingertipWithJitterAndRespDrift() {
        val analyzer = PpgAnalyzer(PpgMode.FINGERTIP)
        val samples = makePulseSamples(bpm = 76.0, durationSec = 18.0, jitterMs = 6.0, noiseAmp = 0.25)
        var latest = analyzer.pushSample(samples[0])
        for (i in 1 until samples.size) latest = analyzer.pushSample(samples[i])
        assertEquals(SignalQualityState.LOCKED, latest.state)
        assertNotNull(latest.bpm)
        assertTrue(abs(latest.bpm!! - 76.0) <= 2.5)
        assertTrue(latest.signalQuality >= 60)
        assertNotNull(latest.hrvRmssd)
        assertNotNull(latest.respiratoryRate)
    }

    @Test
    fun fallsBackToGreenWhenRedSaturated() {
        val analyzer = PpgAnalyzer(PpgMode.FINGERTIP)
        val samples = makePulseSamples(
            bpm = 84.0, durationSec = 16.0,
            redDc = 255.0, redAc = 0.0,
            greenDc = 112.0, greenAc = 2.8,
            blueDc = 48.0, blueAc = 0.7,
            clippedBrightPct = 0.4
        )
        var latest = analyzer.pushSample(samples[0])
        for (i in 1 until samples.size) latest = analyzer.pushSample(samples[i])
        assertNotNull(latest.bpm)
        assertTrue(abs(latest.bpm!! - 84.0) <= 3.0)
        assertEquals("green", latest.dominantChannel)
    }

    @Test
    fun recovers81BpmFacePosRppg() {
        val analyzer = PpgAnalyzer(PpgMode.FACE)
        val fps = 30.0
        val total = (18 * fps).toInt()
        val fHeart = 81.0 / 60.0
        var latest = analyzer.pushSample(RgbSample(0.0, 175.0, 132.0, 108.0, 0.0, 0.0))
        for (i in 0 until total) {
            val tSec = i / fps
            val flicker = 12.0 * sin(2.0 * PI * 0.4 * tSec)
            val pulse = sin(2.0 * PI * fHeart * tSec)
            fun mk(off: Double) = RegionRgb(
                175.0 + flicker + 0.5 * pulse + off,
                132.0 + flicker * 0.95 + 1.4 * pulse + off,
                108.0 + flicker * 0.9 + 0.4 * pulse + off,
                0.0, 0.0
            )
            val regions = listOf(mk(0.0), mk(3.0), mk(-2.0))
            latest = analyzer.pushSample(
                RgbSample(tSec * 1000.0, regions[0].r, regions[0].g, regions[0].b, 0.0, 0.0, regions)
            )
        }
        assertNotNull(latest.bpm)
        assertTrue(abs(latest.bpm!! - 81.0) <= 3.0)
        assertEquals("pos-face", latest.dominantChannel)
    }

    @Test
    fun detectsMissingFingerContact() {
        val analyzer = PpgAnalyzer(PpgMode.FINGERTIP)
        var latest = analyzer.pushSample(RgbSample(0.0, 12.0, 14.0, 15.0, 0.96, 0.0))
        for (i in 1 until 60) {
            latest = analyzer.pushSample(RgbSample(i * 1000.0 / 30.0, 12.0, 14.0, 15.0, 0.96, 0.0))
        }
        assertEquals(SignalQualityState.NO_CONTACT, latest.state)
        assertNull(latest.bpm)
    }
}
