package dev.shlok.pulsohospital;

import android.content.Context;
import android.content.SharedPreferences;

class Prefs {
    private static SharedPreferences p(Context c) { return c.getSharedPreferences("pulso", Context.MODE_PRIVATE); }
    static String baseUrl(Context c) { return p(c).getString("base_url", MainActivity.DEFAULT_BASE_URL); }
    static void setBaseUrl(Context c, String v) { p(c).edit().putString("base_url", v).apply(); }
    static String token(Context c) { return p(c).getString("device_token", null); }
    static void setToken(Context c, String v) { p(c).edit().putString("device_token", v).apply(); }
    static String patientName(Context c) { return p(c).getString("patient_name", null); }
    static void setPatientName(Context c, String v) { p(c).edit().putString("patient_name", v).apply(); }
    static String deviceId(Context c) { return p(c).getString("device_id", null); }
    static void setDeviceId(Context c, String v) { p(c).edit().putString("device_id", v).apply(); }
    static boolean autoStart(Context c) { return p(c).getBoolean("auto_start", true); }
    static void setAutoStart(Context c, boolean v) { p(c).edit().putBoolean("auto_start", v).apply(); }
    static boolean hasToken(Context c) { return token(c) != null; }
}
