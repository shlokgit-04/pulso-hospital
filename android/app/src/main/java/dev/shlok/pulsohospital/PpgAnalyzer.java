package dev.shlok.pulsohospital;

/** PPG pulse estimate from mean-green camera frames. Pure logic, no Android imports. */
public class PpgAnalyzer {
    private static final int WINDOW = 300; // ~10-15 s of samples
    private final long[] ts = new long[WINDOW];
    private final float[] g = new float[WINDOW];
    private int head = 0;      // next write position
    private int filled = 0;    // samples in buffer

    private float lastBpm = Float.NaN;
    private float lastQuality = 0;
    private BpEstimator.Features lastFeatures = null;

    /** Push one frame (t in ms, greenMean 0-255). Returns bpm, or NaN when unsure. */
    public synchronized float push(long t, float greenMean) {
        ts[head] = t;
        g[head] = greenMean;
        head = (head + 1) % WINDOW;
        if (filled < WINDOW) filled++;
        if (filled < 80) return Float.NaN;
        compute();
        return lastBpm;
    }

    /** Waveform features for the experimental BP estimator (null when unusable). */
    public synchronized BpEstimator.Features features() { return lastFeatures; }

    private void compute() {
        // flatten buffer in time order
        long[] time = new long[filled];
        float[] val = new float[filled];
        int start = (head - filled + WINDOW) % WINDOW;
        for (int i = 0; i < filled; i++) {
            int idx = (start + i) % WINDOW;
            time[i] = ts[idx];
            val[i] = g[idx];
        }
        // detrend: subtract moving average over ~1.5 s
        int span = Math.max(10, filled / 10);
        float[] d = new float[filled];
        for (int i = 0; i < filled; i++) {
            float sum = 0; int cnt = 0;
            for (int k = -span; k <= span; k++) {
                int j = i + k;
                if (j < 0 || j >= filled) continue;
                sum += val[j]; cnt++;
            }
            d[i] = val[i] - sum / cnt;
        }
        // adaptive threshold from signal energy
        float energy = 0;
        for (int i = 0; i < filled; i++) energy += Math.abs(d[i]);
        float thr = energy / filled * 0.5f;
        // peak + trough detection, min 300 ms between peaks
        int peaks = 0;
        long first = -1, last = -1;
        int[] peakIdx = new int[64];
        int[] troughIdx = new int[64];
        int nPeaks = 0, nTroughs = 0;
        boolean wantPeak = true;
        for (int i = 1; i < filled - 1; i++) {
            if (d[i] > thr && d[i] >= d[i - 1] && d[i] > d[i + 1]) {
                if (last >= 0 && time[i] - last < 300) continue;
                if (first < 0) first = time[i];
                last = time[i];
                if (nPeaks < 64) peakIdx[nPeaks++] = i;
                peaks++;
                wantPeak = false;
            } else if (d[i] < -thr && d[i] <= d[i - 1] && d[i] < d[i + 1] && !wantPeak && nTroughs < 64) {
                troughIdx[nTroughs++] = i;
                wantPeak = true;
            }
        }
        if (first < 0 || last <= first || peaks < 4) { lastBpm = Float.NaN; lastFeatures = null; return; }
        float seconds = (last - first) / 1000f;
        float bpm = (peaks - 1) * 60f / seconds;
        if (bpm < 40 || bpm > 180) { lastBpm = Float.NaN; lastFeatures = null; return; }
        // regularity: expected ~1.2 beats/s -> score peaks vs duration
        float expected = seconds * 1.2f;
        float q = 100f * Math.min(1f, Math.abs(peaks - 1 - expected) / expected < 0.35f ? 1f : 0.4f);
        lastQuality = Math.max(0, Math.min(100, q));
        lastBpm = Math.round(bpm * 10f) / 10f;

        // ---- beat morphology for the experimental BP module ----
        float upAcc = 0, widAcc = 0, refAcc = 0, beatAcc = 0; int beats = 0;
        for (int k = 1; k < nPeaks; k++) {
            int pk = peakIdx[k], pp = peakIdx[k - 1];
            // trough right before this peak
            int tr = -1;
            for (int t = nTroughs - 1; t >= 0; t--) { if (troughIdx[t] < pk && troughIdx[t] > pp) { tr = troughIdx[t]; break; } }
            if (tr < 0) continue;
            long beatMs = time[pk] - time[pp];
            if (beatMs < 300 || beatMs > 1500) continue;
            float base = d[tr];
            float amp = d[pk] - base;
            if (amp <= 0) continue;
            long upMs = time[pk] - time[tr];
            // pulse width: time above 50% of amplitude around the peak
            int wL = pk, wR = pk;
            while (wL > pp && d[wL] > base + amp * 0.5f) wL--;
            while (wR < filled - 1 && d[wR] > base + amp * 0.5f) wR++;
            long widthMs = time[wR] - time[wL];
            // dicrotic reflection: local max in the second half of the beat
            float dicAmp = 0;
            for (int i = pk + 3; i < pp + (pk - pp) && i < filled - 1; i++) {
                if (i >= filled - 1) break;
                if (d[i] > d[i - 1] && d[i] >= d[i + 1] && d[i] > base + amp * 0.25f) dicAmp = Math.max(dicAmp, d[i] - base);
            }
            upAcc += (float) upMs / beatMs;
            widAcc += (float) widthMs / beatMs;
            refAcc += amp > 0 ? dicAmp / amp : 0;
            beatAcc += beatMs;
            beats++;
        }
        if (beats >= 3) {
            BpEstimator.Features f = new BpEstimator.Features();
            f.upstrokeIndex = upAcc / beats;
            f.widthRatio = widAcc / beats;
            f.reflectIndex = refAcc / beats;
            f.quality = lastQuality;
            f.bpm = lastBpm;
            lastFeatures = f;
        } else {
            lastFeatures = null;
        }
    }

    public synchronized float quality() { return lastQuality; }
    public synchronized float lastBpm() { return lastBpm; }
}
