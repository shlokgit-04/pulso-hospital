package dev.shlok.pulsohospital;

import android.content.Context;
import android.content.SharedPreferences;

import androidx.security.crypto.EncryptedSharedPreferences;
import androidx.security.crypto.MasterKey;

/**
 * Device-side storage for the tablet's staff sign-in and patient assignment.
 * Stored with Android Keystore-backed encryption where available; falls back to
 * plain prefs only if the Keystore is unusable on the device.
 */
public final class Prefs {
    private static SharedPreferences p(Context c) {
        try {
            MasterKey mk = new MasterKey.Builder(c)
                    .setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build();
            return EncryptedSharedPreferences.create(
                    c, "pulso_secure", mk,
                    EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                    EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM);
        } catch (Exception e) {
            return c.getSharedPreferences("pulso", Context.MODE_PRIVATE);
        }
    }

    /** One-time migration from the old plain prefs (v1.0.x installs). */
    private static void migrate(Context c) {
        SharedPreferences legacy = c.getSharedPreferences("pulso", Context.MODE_PRIVATE);
        String tok = legacy.getString("device_token", null);
        if (tok != null) {
            SharedPreferences.Editor e = p(c).edit();
            e.putString("device_token", tok);
            e.putString("device_id", legacy.getString("device_id", null));
            e.putString("patient_name", legacy.getString("patient_name", null));
            e.putBoolean("auto_start", legacy.getBoolean("auto_start", true));
            e.apply();
            legacy.edit().clear().apply();
        }
    }

    static String baseUrl(Context c) { migrate(c); return p(c).getString("base_url", MainActivity.DEFAULT_BASE_URL); }
    static void setBaseUrl(Context c, String v) { p(c).edit().putString("base_url", v).apply(); }

    static String token(Context c) { migrate(c); return p(c).getString("device_token", null); }
    static void setToken(Context c, String v) { p(c).edit().putString("device_token", v).apply(); }

    static String deviceId(Context c) { migrate(c); return p(c).getString("device_id", null); }
    static void setDeviceId(Context c, String v) { p(c).edit().putString("device_id", v).apply(); }

    static boolean hasToken(Context c) { return token(c) != null; }

    // staff account (hospital login on the tablet)
    static String staffToken(Context c) { migrate(c); return p(c).getString("staff_token", null); }
    static String staffName(Context c) { migrate(c); return p(c).getString("staff_name", null); }
    static boolean hasStaff(Context c) { return staffToken(c) != null; }
    static void setStaff(Context c, String tok, String name, String email) {
        p(c).edit().putString("staff_token", tok).putString("staff_name", name).putString("staff_email", email).apply();
    }
    static void clearStaff(Context c) { p(c).edit().remove("staff_token").remove("staff_name").remove("staff_email").apply(); }

    // current patient assignment
    static String patientName(Context c) { migrate(c); return p(c).getString("patient_name", null); }
    static void setPatient(Context c, String id, String name, String code, String bed) {
        p(c).edit().putString("patient_id", id).putString("patient_name", name)
                .putString("patient_code", code).putString("patient_bed", bed).apply();
    }
    static void clearPatient(Context c) {
        p(c).edit().remove("patient_id").remove("patient_name").remove("patient_code").remove("patient_bed").apply();
    }

    static boolean autoStart(Context c) { migrate(c); return p(c).getBoolean("auto_start", true); }
    static void setAutoStart(Context c, boolean v) { p(c).edit().putBoolean("auto_start", v).apply(); }
}
