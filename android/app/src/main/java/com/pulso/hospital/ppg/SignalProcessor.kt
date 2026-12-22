package com.pulso.hospital.ppg

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round
import kotlin.math.sin
import kotlin.math.sqrt

const val ANALYSIS_FS = 30.0
const val MIN_BPM = 40.0
const val MAX_BPM = 210.0
private const val MIN_HZ = MIN_BPM / 60.0
private const val MAX_HZ = MAX_BPM / 60.0
private const val MAX_WINDOW_MS = 20_000.0
private const val WAVEFORM_WINDOW_SAMPLES = 240

enum class PpgMode { FINGERTIP, FACE }

enum class SignalQualityState(val apiValue: String) {
    STANDBY("standby"),
    CALIBRATING("calibrating"),
    NO_CONTACT("no_contact"),
    CLIPPED("clipped"),
    MOTION("motion"),
    LOW_LIGHT("low_light"),
    PRELIMINARY("preliminary"),
    LOCKED("locked")
}

data class RegionRgb(
    val r: Double,
    val g: Double,
    val b: Double,
    val clippedDarkPct: Double,
    val clippedBrightPct: Double
)

data class RgbSample(
    val timeMs: Double,
    val r: Double,
    val g: Double,
    val b: Double,
    val clippedDarkPct: Double,
    val clippedBrightPct: Double,
    val regions: List<RegionRgb>? = null
)

data class BpmSeriesPoint(val t: Double, val bpm: Double, val sqi: Int)

data class PpgLiveMetrics(
    val state: SignalQualityState,
    val bpm: Double?,
    val confidencePct: Int,
    val signalQuality: Int,
    val hrvRmssd: Double?,
    val hrvSdnn: Double?,
    val respiratoryRate: Double?,
    val perfusionIndex: Double?,
    val stressIndex: Int?,
    val rhythmRegularity: Double?,
    val detectedPulses: Int,
    val dominantChannel: String?,
    val fps: Double,
    val filteredWaveform: List<Float>,
    val bpmSeries: List<BpmSeriesPoint>,
    val lastBeatTimeMs: Double?,
    val warningKey: String?
)

data class ResampleResult(
    val timesMs: DoubleArray,
    val values: DoubleArray,
    val avgFps: Double,
    val maxGapMs: Double
)

data class FftSpectrumResult(
    val freqsHz: DoubleArray,
    val power: DoubleArray,
    val peakFreqHz: Double,
    val peakPower: Double,
    val snrDb: Double,
    val harmonicConfirmed: Boolean
)

data class PeakAnalysisResult(
    val peakIndices: List<Int>,
    val peakTimesSec: List<Double>,
    val ibisMs: List<Double>,
    val cleanIbisMs: List<Double>,
    val bpmMedian: Double?,
    val rmssd: Double?,
    val sdnn: Double?,
    val regularityPct: Double?
)

private data class ChannelAnalysis(
    val channel: String,
    val filtered: DoubleArray,
    val bpm: Double,
    val spectralBpm: Double,
    val peakBpm: Double?,
    val snrDb: Double,
    val sqi: Int,
    val peaks: PeakAnalysisResult,
    val perfusionIndex: Double
)

private data class BiquadCoeffs(
    val b0: Double,
    val b1: Double,
    val b2: Double,
    val a1: Double,
    val a2: Double
)

private fun clamp(v: Double, lo: Double, hi: Double): Double = min(hi, max(lo, v))
private fun round1(v: Double): Double = round(v * 10.0) / 10.0
private fun round2(v: Double): Double = round(v * 100.0) / 100.0

private fun mean(arr: DoubleArray): Double {
    if (arr.isEmpty()) return 0.0
    var s = 0.0
    for (v in arr) s += v
    return s / arr.size
}

private fun meanList(arr: List<Double>): Double {
    if (arr.isEmpty()) return 0.0
    var s = 0.0
    for (v in arr) s += v
    return s / arr.size
}

private fun stdDev(arr: DoubleArray): Double {
    if (arr.size < 2) return 0.0
    val m = mean(arr)
    var sumSq = 0.0
    for (v in arr) {
        val d = v - m
        sumSq += d * d
    }
    return sqrt(sumSq / (arr.size - 1))
}

private fun stdDevList(arr: List<Double>): Double {
    if (arr.size < 2) return 0.0
    val m = meanList(arr)
    var sumSq = 0.0
    for (v in arr) {
        val d = v - m
        sumSq += d * d
    }
    return sqrt(sumSq / (arr.size - 1))
}

private fun median(arr: List<Double>): Double {
    if (arr.isEmpty()) return 0.0
    val sorted = arr.sorted()
    val mid = sorted.size / 2
    return if (sorted.size % 2 == 0) (sorted[mid - 1] + sorted[mid]) / 2.0 else sorted[mid]
}

fun resampleUniform(timestampsMs: DoubleArray, values: DoubleArray, fs: Double = ANALYSIS_FS): ResampleResult {
    val n = min(timestampsMs.size, values.size)
    if (n == 0) return ResampleResult(DoubleArray(0), DoubleArray(0), 0.0, 0.0)
    if (n == 1) return ResampleResult(doubleArrayOf(timestampsMs[0]), doubleArrayOf(values[0]), 0.0, 0.0)

    val cleanT = ArrayList<Double>(n)
    val cleanV = ArrayList<Double>(n)
    cleanT.add(timestampsMs[0])
    cleanV.add(values[0])
    var maxGap = 0.0
    for (i in 1 until n) {
        val t = timestampsMs[i]
        val prev = cleanT[cleanT.size - 1]
        if (t > prev) {
            val gap = t - prev
            if (gap > maxGap) maxGap = gap
            cleanT.add(t)
            cleanV.add(values[i])
        }
    }
    if (cleanT.size < 2) return ResampleResult(cleanT.toDoubleArray(), cleanV.toDoubleArray(), 0.0, maxGap)

    val startMs = cleanT[0]
    val endMs = cleanT[cleanT.size - 1]
    val totalSec = max(0.001, (endMs - startMs) / 1000.0)
    val avgFps = (cleanT.size - 1) / totalSec
    val stepMs = 1000.0 / fs
    val outT = ArrayList<Double>()
    val outV = ArrayList<Double>()

    var src = 0
    var t = startMs
    while (t <= endMs + 1e-6) {
        while (src < cleanT.size - 2 && cleanT[src + 1] < t) src++
        val t0 = cleanT[src]
        val t1 = cleanT[src + 1]
        val v0 = cleanV[src]
        val v1 = cleanV[src + 1]
        val alpha = if (t1 > t0) clamp((t - t0) / (t1 - t0), 0.0, 1.0) else 0.0
        outT.add(t)
        outV.add(v0 + alpha * (v1 - v0))
        t += stepMs
    }
    return ResampleResult(outT.toDoubleArray(), outV.toDoubleArray(), avgFps, maxGap)
}

private fun butterworthLowPass(cutoffHz: Double, fs: Double): BiquadCoeffs {
    val k = kotlin.math.tan((PI * cutoffHz) / fs)
    val k2 = k * k
    val norm = 1.0 / (1.0 + sqrt(2.0) * k + k2)
    return BiquadCoeffs(k2 * norm, 2.0 * k2 * norm, k2 * norm, 2.0 * (k2 - 1.0) * norm, (1.0 - sqrt(2.0) * k + k2) * norm)
}

private fun butterworthHighPass(cutoffHz: Double, fs: Double): BiquadCoeffs {
    val k = kotlin.math.tan((PI * cutoffHz) / fs)
    val k2 = k * k
    val norm = 1.0 / (1.0 + sqrt(2.0) * k + k2)
    return BiquadCoeffs(norm, -2.0 * norm, norm, 2.0 * (k2 - 1.0) * norm, (1.0 - sqrt(2.0) * k + k2) * norm)
}

private fun runBiquad(x: DoubleArray, c: BiquadCoeffs): DoubleArray {
    val y = DoubleArray(x.size)
    var x1 = if (x.isNotEmpty()) x[0] else 0.0
    var x2 = x1
    val zeroDc = abs(c.b0 + c.b1 + c.b2) < 1e-6
    var y1 = if (zeroDc) 0.0 else x1
    var y2 = y1
    for (i in x.indices) {
        val xi = x[i]
        val yi = c.b0 * xi + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2
        y[i] = yi
        x2 = x1; x1 = xi; y2 = y1; y1 = yi
    }
    return y
}

private fun filtfilt(signal: DoubleArray, c: BiquadCoeffs): DoubleArray {
    val n = signal.size
    if (n < 6) return signal.copyOf()
    val pad = min(24, n - 1)
    val padded = DoubleArray(n + 2 * pad)
    var idx = 0
    for (i in pad downTo 1) padded[idx++] = 2.0 * signal[0] - signal[i]
    for (i in 0 until n) padded[idx++] = signal[i]
    for (i in 1..pad) padded[idx++] = 2.0 * signal[n - 1] - signal[n - 1 - i]

    val fwd = runBiquad(padded, c)
    fwd.reverse()
    val bwd = runBiquad(fwd, c)
    bwd.reverse()
    return bwd.copyOfRange(pad, pad + n)
}

fun biquadBandpassZeroPhase(
    signal: DoubleArray,
    fs: Double,
    lowCutHz: Double = MIN_HZ,
    highCutHz: Double = MAX_HZ
): DoubleArray {
    val m = mean(signal)
    val centered = DoubleArray(signal.size) { signal[it] - m }
    if (signal.size < 12) return centered
    val hp = butterworthHighPass(lowCutHz, fs)
    val lp = butterworthLowPass(highCutHz, fs)
    return filtfilt(filtfilt(centered, hp), lp)
}

private fun nextPowerOf2(n: Int): Int {
    var p = 1
    while (p < n) p = p shl 1
    return p
}

private fun fftRadix2(re: DoubleArray, im: DoubleArray) {
    val n = re.size
    var j = 0
    for (i in 1 until n) {
        var bit = n shr 1
        while (j and bit != 0) {
            j = j xor bit
            bit = bit shr 1
        }
        j = j xor bit
        if (i < j) {
            val tr = re[i]; re[i] = re[j]; re[j] = tr
            val ti = im[i]; im[i] = im[j]; im[j] = ti
        }
    }
    var len = 2
    while (len <= n) {
        val ang = (-2.0 * PI) / len
        val wLenCos = cos(ang)
        val wLenSin = sin(ang)
        val half = len shr 1
        var i = 0
        while (i < n) {
            var wCos = 1.0
            var wSin = 0.0
            for (k in 0 until half) {
                val uRe = re[i + k]
                val uIm = im[i + k]
                val vRe = re[i + k + half] * wCos - im[i + k + half] * wSin
                val vIm = re[i + k + half] * wSin + im[i + k + half] * wCos
                re[i + k] = uRe + vRe
                im[i + k] = uIm + vIm
                re[i + k + half] = uRe - vRe
                im[i + k + half] = uIm - vIm
                val nextCos = wCos * wLenCos - wSin * wLenSin
                wSin = wCos * wLenSin + wSin * wLenCos
                wCos = nextCos
            }
            i += len
        }
        len = len shl 1
    }
}

fun computeFftPowerSpectrum(
    signal: DoubleArray,
    fs: Double,
    minHz: Double = MIN_HZ,
    maxHz: Double = MAX_HZ,
    fftSize: Int = 1024
): FftSpectrumResult {
    val size = max(fftSize, nextPowerOf2(signal.size))
    val re = DoubleArray(size)
    val im = DoubleArray(size)
    val m = mean(signal)
    val len = signal.size
    for (i in 0 until len) {
        val hann = if (len > 1) 0.5 * (1.0 - cos((2.0 * PI * i) / (len - 1))) else 1.0
        re[i] = (signal[i] - m) * hann
    }
    fftRadix2(re, im)

    val half = size shr 1
    val df = fs / size
    val freqs = DoubleArray(half + 1)
    val power = DoubleArray(half + 1)
    val minBin = max(1, kotlin.math.floor(minHz / df).toInt())
    val maxBin = min(half - 2, kotlin.math.ceil(maxHz / df).toInt())

    var bestBin = minBin
    var bestPower = -1.0
    for (k in 0..half) {
        val p = re[k] * re[k] + im[k] * im[k]
        freqs[k] = k * df
        power[k] = p
        if (k in minBin..maxBin && p > bestPower) {
            bestPower = p
            bestBin = k
        }
    }

    // Disambiguate 2nd harmonic (strong dicrotic notch at 2*f)
    var selectedBin = bestBin
    val halfBin = round(bestBin / 2.0).toInt()
    if (halfBin >= minBin && bestBin * df > 1.55) {
        var localSubMax = 0.0
        var subMaxBin = halfBin
        for (k in max(minBin, halfBin - 2)..min(maxBin, halfBin + 2)) {
            if (power[k] > localSubMax) {
                localSubMax = power[k]
                subMaxBin = k
            }
        }
        if (localSubMax >= bestPower * 0.62) selectedBin = subMaxBin
    }

    val pPrev = power[max(0, selectedBin - 1)]
    val pCurr = power[selectedBin]
    val pNext = power[min(power.size - 1, selectedBin + 1)]
    val denom = pPrev - 2.0 * pCurr + pNext
    val delta = if (abs(denom) > 1e-12) clamp((0.5 * (pPrev - pNext)) / denom, -0.5, 0.5) else 0.0
    val peakFreqHz = (selectedBin + delta) * df

    val harmonicBin = round(selectedBin * 2.0).toInt()
    var harmonicConfirmed = false
    if (harmonicBin < power.size - 2) {
        val hPeak = max(power[harmonicBin - 1], max(power[harmonicBin], power[harmonicBin + 1]))
        harmonicConfirmed = hPeak > pCurr * 0.03
    }

    var sigEnergy = 0.0
    val noisePowers = ArrayList<Double>()
    for (k in minBin..maxBin) {
        when {
            abs(k - selectedBin) <= 2 -> sigEnergy += power[k]
            abs(k - harmonicBin) > 2 -> noisePowers.add(power[k])
        }
    }
    val noiseFloor = max(1e-12, median(noisePowers) * 3.0)
    val snrDb = 10.0 * log10(max(1e-12, sigEnergy) / noiseFloor)

    return FftSpectrumResult(freqs, power, peakFreqHz, pCurr, snrDb, harmonicConfirmed)
}

fun detectSystolicPeaks(signal: DoubleArray, fs: Double, minDistanceSec: Double = 0.27): PeakAnalysisResult {
    if (signal.size < 10) {
        return PeakAnalysisResult(emptyList(), emptyList(), emptyList(), emptyList(), null, null, null, null)
    }
    val threshold = stdDev(signal) * 0.25
    val minSamples = max(2, round(minDistanceSec * fs).toInt())
    val candidates = ArrayList<Pair<Int, Double>>()
    for (i in 1 until signal.size - 1) {
        val prev = signal[i - 1]
        val curr = signal[i]
        val next = signal[i + 1]
        if (curr > prev && curr >= next && curr > threshold) candidates.add(i to curr)
    }
    val kept = ArrayList<Pair<Int, Double>>()
    for (cand in candidates.sortedByDescending { it.second }) {
        if (kept.none { abs(it.first - cand.first) < minSamples }) kept.add(cand)
    }
    kept.sortBy { it.first }

    val peakIndices = kept.map { it.first }
    val peakTimesSec = kept.map { (idx, _) ->
        val y0 = signal[idx - 1]; val y1 = signal[idx]; val y2 = signal[idx + 1]
        val denom = y0 - 2.0 * y1 + y2
        val offset = if (abs(denom) > 1e-12) clamp((0.5 * (y0 - y2)) / denom, -0.5, 0.5) else 0.0
        (idx + offset) / fs
    }

    val ibis = ArrayList<Double>()
    val pairs = ArrayList<Pair<Int, Double>>()
    for (i in 1 until peakTimesSec.size) {
        val ibi = (peakTimesSec[i] - peakTimesSec[i - 1]) * 1000.0
        if (ibi in 285.0..1500.0) {
            ibis.add(ibi)
            pairs.add(i to ibi)
        }
    }
    if (ibis.size < 3) {
        return PeakAnalysisResult(peakIndices, peakTimesSec, ibis, ibis, if (ibis.isNotEmpty()) 60000.0 / median(ibis) else null, null, null, null)
    }
    val medIbi = median(ibis)
    val cleanPairs = pairs.filter { abs(it.second - medIbi) <= medIbi * 0.25 }
    val cleanIbis = cleanPairs.map { it.second }
    if (cleanIbis.size < 3) {
        return PeakAnalysisResult(peakIndices, peakTimesSec, ibis, cleanIbis, 60000.0 / medIbi, null, null, null)
    }

    val bpmMedian = 60000.0 / median(cleanIbis)
    val sdnnVal = if (cleanIbis.size >= 4) stdDevList(cleanIbis) else null
    val diffSq = ArrayList<Double>()
    for (i in 1 until cleanPairs.size) {
        if (cleanPairs[i].first == cleanPairs[i - 1].first + 1) {
            val d = cleanPairs[i].second - cleanPairs[i - 1].second
            diffSq.add(d * d)
        }
    }
    val rmssdVal = if (diffSq.size >= 3) sqrt(meanList(diffSq)) else null
    val cv = if (sdnnVal != null) sdnnVal / max(1.0, median(cleanIbis)) else 0.0
    val regularity = if (sdnnVal != null) clamp(100.0 - cv * 220.0, 0.0, 100.0) else null

    return PeakAnalysisResult(
        peakIndices,
        peakTimesSec,
        ibis,
        cleanIbis,
        bpmMedian,
        rmssdVal?.let { round1(it) },
        sdnnVal?.let { round1(it) },
        regularity?.let { round1(it) }
    )
}

fun estimateRespiratoryRate(rawSignal: DoubleArray, fs: Double): Double? {
    if (rawSignal.size < fs * 12) return null
    val filtered = biquadBandpassZeroPhase(rawSignal, fs, 0.12, 0.45)
    val trim = min(30, kotlin.math.floor(filtered.size * 0.08).toInt())
    if (filtered.size - 2 * trim < fs * 8) return null
    val core = filtered.copyOfRange(trim, filtered.size - trim)
    val spec = computeFftPowerSpectrum(core, fs, 0.12, 0.45, 1024)
    if (spec.snrDb < 2.2) return null
    val brpm = spec.peakFreqHz * 60.0
    if (brpm < 7.0 || brpm > 28.0) return null
    return round1(brpm)
}

fun computePosSignal(r: DoubleArray, g: DoubleArray, b: DoubleArray): DoubleArray {
    val n = min(r.size, min(g.size, b.size))
    if (n < 8) return DoubleArray(0)
    val mr = max(5.0, mean(r))
    val mg = max(5.0, mean(g))
    val mb = max(5.0, mean(b))
    val s1 = DoubleArray(n)
    val s2 = DoubleArray(n)
    for (i in 0 until n) {
        val rn = r[i] / mr; val gn = g[i] / mg; val bn = b[i] / mb
        s1[i] = gn - bn
        s2[i] = gn + bn - 2.0 * rn
    }
    val alpha = stdDev(s1) / max(1e-6, stdDev(s2))
    return DoubleArray(n) { s1[it] + alpha * s2[it] }
}

private fun analyzeSingleSeries(channel: String, rawValues: DoubleArray, timestampsMs: DoubleArray): ChannelAnalysis? {
    val resampled = resampleUniform(timestampsMs, rawValues, ANALYSIS_FS)
    if (resampled.values.size < ANALYSIS_FS * 3.5) return null
    val dcMean = max(5.0, mean(resampled.values))
    val normalized = DoubleArray(resampled.values.size) { resampled.values[it] / dcMean - 1.0 }
    val filtered = biquadBandpassZeroPhase(normalized, ANALYSIS_FS, MIN_HZ, MAX_HZ)
    val trim = min(18, kotlin.math.floor(filtered.size * 0.08).toInt())
    val endIdx = max(trim + 10, filtered.size - trim).coerceAtMost(filtered.size)
    if (endIdx - trim < ANALYSIS_FS * 2.5) return null
    val core = filtered.copyOfRange(trim, endIdx)

    val fft = computeFftPowerSpectrum(core, ANALYSIS_FS, MIN_HZ, MAX_HZ, 1024)
    val spectralBpm = fft.peakFreqHz * 60.0
    val peaks = detectSystolicPeaks(core, ANALYSIS_FS, 0.27)
    val peakBpm = peaks.bpmMedian
    var bpm = spectralBpm
    var agreementScore = 15.0
    if (peakBpm != null) {
        val diff = abs(spectralBpm - peakBpm)
        when {
            diff <= 4.0 -> { bpm = 0.65 * spectralBpm + 0.35 * peakBpm; agreementScore = 30.0 }
            diff <= 9.0 -> {
                bpm = if (fft.snrDb >= 8.0) 0.8 * spectralBpm + 0.2 * peakBpm else 0.55 * spectralBpm + 0.45 * peakBpm
                agreementScore = 18.0
            }
            else -> agreementScore = 4.0
        }
    }

    val sortedCore = core.sorted()
    val p10 = sortedCore[(sortedCore.size * 0.1).toInt()]
    val p90 = sortedCore[(sortedCore.size * 0.9).toInt().coerceAtMost(sortedCore.lastIndex)]
    val pi = round2(clamp((p90 - p10) * 100.0, 0.0, 25.0))

    val absVals = core.map { abs(it) }
    val medAbs = max(1e-5, median(absVals))
    val maxAbs = absVals.maxOrNull() ?: 0.0
    val spikeRatio = maxAbs / medAbs
    val motionPenalty = if (spikeRatio > 7.0) clamp((spikeRatio - 7.0) * 5.0, 0.0, 35.0) else 0.0

    val snrScore = clamp((fft.snrDb + 1.0) * 4.5, 0.0, 55.0)
    val harmonicBonus = if (fft.harmonicConfirmed) 10.0 else 0.0
    val fpsPenalty = when {
        resampled.avgFps < 15.0 -> 20.0
        resampled.maxGapMs > 300.0 -> 10.0
        else -> 0.0
    }
    val sqi = round(clamp(snrScore + agreementScore + harmonicBonus - motionPenalty - fpsPenalty, 0.0, 100.0)).toInt()
    return ChannelAnalysis(channel, filtered, bpm, spectralBpm, peakBpm, fft.snrDb, sqi, peaks, pi)
}

private fun computeStressIndex(bpm: Double?, rmssd: Double?): Int? {
    if (bpm == null) return null
    val hrComp = clamp(((bpm - 52.0) / 58.0) * 100.0, 5.0, 95.0)
    if (rmssd == null) return round(hrComp).toInt()
    val hrvComp = clamp((1.0 - (rmssd - 12.0) / 70.0) * 100.0, 5.0, 95.0)
    return round(clamp(0.45 * hrComp + 0.55 * hrvComp, 5.0, 98.0)).toInt()
}

class PpgAnalyzer(initialMode: PpgMode = PpgMode.FINGERTIP) {
    private var mode: PpgMode = initialMode
    private val samples = ArrayList<RgbSample>()
    private val bpmSeries = ArrayList<BpmSeriesPoint>()
    private var lastComputeSampleCount = 0
    private var totalDetectedPulses = 0
    private var lastPeakTimestampSec = -1.0
    private var startTimeMs: Double? = null
    private var smoothedBpm: Double? = null
    private var latestMetrics: PpgLiveMetrics = emptyMetrics(SignalQualityState.STANDBY)

    fun setMode(nextMode: PpgMode) {
        if (mode != nextMode) {
            mode = nextMode
            reset()
        }
    }

    fun reset() {
        samples.clear()
        bpmSeries.clear()
        lastComputeSampleCount = 0
        totalDetectedPulses = 0
        lastPeakTimestampSec = -1.0
        startTimeMs = null
        smoothedBpm = null
        latestMetrics = emptyMetrics(SignalQualityState.STANDBY)
    }

    private fun emptyMetrics(state: SignalQualityState) = PpgLiveMetrics(
        state = state, bpm = null, confidencePct = 0, signalQuality = 0,
        hrvRmssd = null, hrvSdnn = null, respiratoryRate = null, perfusionIndex = null,
        stressIndex = null, rhythmRegularity = null, detectedPulses = 0,
        dominantChannel = null, fps = 0.0, filteredWaveform = emptyList(),
        bpmSeries = emptyList(), lastBeatTimeMs = null, warningKey = null
    )

    fun pushSample(sample: RgbSample): PpgLiveMetrics {
        if (startTimeMs == null) startTimeMs = sample.timeMs
        samples.add(sample)
        val cutoff = sample.timeMs - MAX_WINDOW_MS
        while (samples.isNotEmpty() && samples[0].timeMs < cutoff) samples.removeAt(0)

        val firstMs = samples[0].timeMs
        val windowSec = (sample.timeMs - firstMs) / 1000.0
        val recent = samples.takeLast(20)
        val avgDark = recent.map { it.clippedDarkPct }.average()
        val avgBright = recent.map { it.clippedBrightPct }.average()
        val avgR = recent.map { it.r }.average()
        val avgG = recent.map { it.g }.average()
        val avgB = recent.map { it.b }.average()
        val fps = if (windowSec > 0.25) (samples.size - 1) / windowSec else 0.0

        if (mode == PpgMode.FINGERTIP) {
            val noContact = avgDark > 0.85 || (avgR < 45.0 && avgG < 45.0 && avgB < 45.0)
            val nonSkin = avgR < 65.0 || (avgR < avgB * 1.1 && avgG < 180.0)
            if (noContact || (samples.size >= 15 && nonSkin)) {
                latestMetrics = emptyMetrics(SignalQualityState.NO_CONTACT).copy(
                    fps = round1(fps), bpmSeries = bpmSeries.toList(),
                    detectedPulses = totalDetectedPulses, warningKey = "warn_no_contact"
                )
                return latestMetrics
            }
            if (avgBright > 0.9 && avgG > 250.0 && avgB > 245.0) {
                latestMetrics = emptyMetrics(SignalQualityState.CLIPPED).copy(
                    fps = round1(fps), bpmSeries = bpmSeries.toList(),
                    detectedPulses = totalDetectedPulses, warningKey = "warn_clipped"
                )
                return latestMetrics
            }
        } else if (avgR < 35.0 && avgG < 35.0 && avgB < 35.0) {
            latestMetrics = emptyMetrics(SignalQualityState.LOW_LIGHT).copy(
                fps = round1(fps), bpmSeries = bpmSeries.toList(),
                detectedPulses = totalDetectedPulses, warningKey = "warn_low_light"
            )
            return latestMetrics
        }

        if (windowSec < 4.0 || samples.size < 40) {
            latestMetrics = emptyMetrics(SignalQualityState.CALIBRATING).copy(
                fps = round1(fps), filteredWaveform = quickPreview(),
                bpmSeries = bpmSeries.toList(), detectedPulses = totalDetectedPulses
            )
            return latestMetrics
        }

        if (samples.size - lastComputeSampleCount < 6 && latestMetrics.filteredWaveform.isNotEmpty()) {
            latestMetrics = latestMetrics.copy(fps = round1(fps))
            return latestMetrics
        }
        lastComputeSampleCount = samples.size

        val times = DoubleArray(samples.size) { samples[it].timeMs }
        val rArr = DoubleArray(samples.size) { samples[it].r }
        val gArr = DoubleArray(samples.size) { samples[it].g }
        val bArr = DoubleArray(samples.size) { samples[it].b }

        var best: ChannelAnalysis? = null
        var rawForResp = gArr

        if (mode == PpgMode.FINGERTIP) {
            val candidates = ArrayList<ChannelAnalysis>(3)
            if (avgR <= 251.0) analyzeSingleSeries("red", rArr, times)?.let { candidates.add(it) }
            if (avgG <= 251.0) analyzeSingleSeries("green", gArr, times)?.let { candidates.add(it) }
            if (avgB <= 251.0) analyzeSingleSeries("blue", bArr, times)?.let { candidates.add(it) }
            if (candidates.isEmpty()) analyzeSingleSeries("green", gArr, times)?.let { candidates.add(it) }
            candidates.sortByDescending { it.sqi + it.snrDb * 2.0 }
            best = candidates.firstOrNull()
            if (best != null) {
                rawForResp = when (best.channel) {
                    "red" -> rArr
                    "green" -> gArr
                    else -> bArr
                }
            }
        } else {
            val hasThreeRois = samples.all { it.regions != null && it.regions.size == 3 }
            if (hasThreeRois) {
                val roiResults = ArrayList<ChannelAnalysis>(3)
                for (rIdx in 0 until 3) {
                    val rr = DoubleArray(samples.size) { samples[it].regions!![rIdx].r }
                    val gg = DoubleArray(samples.size) { samples[it].regions!![rIdx].g }
                    val bb = DoubleArray(samples.size) { samples[it].regions!![rIdx].b }
                    val pos = computePosSignal(rr, gg, bb)
                    analyzeSingleSeries("pos-face", pos, times)?.let { roiResults.add(it) }
                }
                if (roiResults.isNotEmpty()) {
                    roiResults.sortByDescending { it.sqi + it.snrDb * 2.0 }
                    val top = roiResults[0]
                    val agreeing = roiResults.filter { abs(it.bpm - top.bpm) <= 6.0 }
                    best = if (agreeing.size >= 2) {
                        top.copy(bpm = agreeing.map { it.bpm }.average(), sqi = min(100, top.sqi + 8))
                    } else top
                }
            } else {
                best = analyzeSingleSeries("pos-face", computePosSignal(rArr, gArr, bArr), times)
            }
            rawForResp = gArr
        }

        if (best == null) return latestMetrics

        smoothedBpm = if (smoothedBpm == null) {
            best.bpm
        } else {
            val prev = smoothedBpm!!
            val jump = abs(best.bpm - prev)
            val alpha = if (jump > 12.0 && best.sqi < 55) 0.15 else 0.35
            prev * (1.0 - alpha) + best.bpm * alpha
        }
        val displayBpm = round1(clamp(smoothedBpm!!, MIN_BPM, MAX_BPM))

        var lastBeatTimeMs = latestMetrics.lastBeatTimeMs
        val latestPeakSec = best.peaks.peakTimesSec.lastOrNull() ?: -1.0
        val absPeakSec = firstMs / 1000.0 + latestPeakSec
        if (latestPeakSec > 0.0 && absPeakSec > lastPeakTimestampSec + 0.25) {
            totalDetectedPulses += if (lastPeakTimestampSec < 0.0) best.peaks.peakTimesSec.size else 1
            lastPeakTimestampSec = absPeakSec
            lastBeatTimeMs = sample.timeMs
        }

        val respUniform = resampleUniform(times, rawForResp, ANALYSIS_FS)
        val respRate = estimateRespiratoryRate(respUniform.values, ANALYSIS_FS)
        val stress = computeStressIndex(displayBpm, best.peaks.rmssd)
        val elapsedSec = round1((sample.timeMs - (startTimeMs ?: sample.timeMs)) / 1000.0)
        if (bpmSeries.isEmpty() || elapsedSec - bpmSeries.last().t >= 0.8) {
            bpmSeries.add(BpmSeriesPoint(elapsedSec, displayBpm, best.sqi))
        }

        val recentWave = if (best.filtered.size > WAVEFORM_WINDOW_SAMPLES) {
            best.filtered.copyOfRange(best.filtered.size - WAVEFORM_WINDOW_SAMPLES, best.filtered.size)
        } else best.filtered
        val maxAmp = max(1e-5, recentWave.maxOfOrNull { abs(it) } ?: 1e-5)
        val normalizedWave = recentWave.map { clamp(it / maxAmp, -1.0, 1.0).toFloat() }

        val state = when {
            best.sqi < 32 -> SignalQualityState.MOTION
            windowSec >= 12.0 && best.sqi >= 50 -> SignalQualityState.LOCKED
            else -> SignalQualityState.PRELIMINARY
        }
        val warningKey = if (state == SignalQualityState.MOTION) "warn_motion" else null

        latestMetrics = PpgLiveMetrics(
            state = state,
            bpm = if (state == SignalQualityState.MOTION && smoothedBpm == null) null else displayBpm,
            confidencePct = best.sqi,
            signalQuality = best.sqi,
            hrvRmssd = best.peaks.rmssd,
            hrvSdnn = best.peaks.sdnn,
            respiratoryRate = respRate,
            perfusionIndex = best.perfusionIndex,
            stressIndex = stress,
            rhythmRegularity = best.peaks.regularityPct,
            detectedPulses = totalDetectedPulses,
            dominantChannel = best.channel,
            fps = round1(fps),
            filteredWaveform = normalizedWave,
            bpmSeries = bpmSeries.toList(),
            lastBeatTimeMs = lastBeatTimeMs,
            warningKey = warningKey
        )
        return latestMetrics
    }

    private fun quickPreview(): List<Float> {
        if (samples.size < 15) return emptyList()
        val vals = samples.map { it.g }
        val m = vals.average()
        val centered = vals.map { it - m }
        val maxA = max(0.5, centered.maxOfOrNull { abs(it) } ?: 0.5)
        return centered.takeLast(WAVEFORM_WINDOW_SAMPLES).map { clamp(it / maxA, -1.0, 1.0).toFloat() }
    }
}
