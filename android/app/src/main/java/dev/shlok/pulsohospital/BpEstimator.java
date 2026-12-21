package dev.shlok.pulsohospital;

/**
 * EXPERIMENTAL camera-based blood pressure estimation from PPG pulse-waveform
 * features. Single-camera PPG BP estimation does not meet clinical accuracy
 * standards (AAMI/BHS); published studies report mean errors around 11-12 mmHg
 * at best. Everything this class produces is an estimate, surfaced to staff only
 * with an explicit "not for medical decisions" label, and it refuses to output
 * anything when signal quality is low. For clinical readings use a validated
 * Bluetooth BP monitor.
 */
public final class BpEstimator {
    public static class Features {
        public float upstrokeIndex;   // upstroke time / beat time (lower ~ stiffer arteries)
        public float widthRatio;      // pulse width / beat time (higher ~ wider pulse)
        public float reflectIndex;    // dicrotic peak / systolic peak
        public float quality;         // PPG signal quality 0-100
        public float bpm;
    }
    public static class Result {
        public int sbp, dbp;
        public int uncertainty = 12;
        public float bpm, quality;
    }

    // literature-anchored guard: refuse below this quality
    private static final float MIN_QUALITY = 65f;

    public static Result estimate(Features f) {
        if (f == null || f.quality < MIN_QUALITY) return null;
        if (f.bpm < 45 || f.bpm > 130) return null;
        if (f.upstrokeIndex <= 0.02f || f.upstrokeIndex >= 0.6f) return null;
        // Heuristic pulse-wave analysis mapping (uncalibrated, experimental):
        // steeper systolic upstroke -> higher systolic; wider relative pulse width -> higher diastolic.
        float sbp = 100f + 25f * (0.25f - f.upstrokeIndex) / 0.15f;
        float dbp = 62f + 20f * (f.widthRatio - 0.40f) / 0.15f;
        // mild HR correction (tachycardia raises MAP slightly)
        float map = dbp + (sbp - dbp) / 3f;
        map += (f.bpm - 70f) * 0.08f;
        sbp = map + (sbp - dbp) * 0.62f;
        dbp = map - (sbp - dbp) * 0.38f;
        Result r = new Result();
        r.sbp = clamp(Math.round(sbp), 70, 190);
        r.dbp = clamp(Math.round(dbp), 40, 120);
        if (r.dbp >= r.sbp - 10) r.dbp = r.sbp - 10;
        r.bpm = f.bpm;
        r.quality = f.quality;
        return r;
    }

    private static int clamp(int v, int lo, int hi) { return Math.max(lo, Math.min(hi, v)); }
}
