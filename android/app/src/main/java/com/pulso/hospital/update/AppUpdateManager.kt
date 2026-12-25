package com.pulso.hospital.update

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.pulso.hospital.BuildConfig
import com.pulso.hospital.data.AppUpdateInfo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/**
 * Policy-compliant Android in-app update checker for direct APK distribution.
 *
 * - Queries official GitHub Releases API (`shlokgit-04/pulso-hospital`).
 * - Compares semantic version against BuildConfig.VERSION_NAME.
 * - Downloads APK into app cacheDir/updates/, verifies exact SHA-256 digest when provided.
 * - Launches the standard Android Package Installer (never bypasses OS install consent!).
 * - Patient registration, device key, and consents in EncryptedSharedPreferences remain intact
 *   across in-place upgrades when signed with the same persistent release keystore.
 */
object AppUpdateManager {
    private const val LATEST_RELEASE_API =
        "https://api.github.com/repos/shlokgit-04/pulso-hospital/releases/latest"

    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()

    suspend fun checkForUpdate(): AppUpdateInfo? = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder()
                .url(LATEST_RELEASE_API)
                .header("Accept", "application/vnd.github+json")
                .header("Cache-Control", "no-cache")
                .header("Pragma", "no-cache")
                .build()
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@runCatching null
                val json = JSONObject(res.body?.string().orEmpty())
                val tag = json.optString("tag_name").removePrefix("v").trim()
                if (tag.isBlank() || !isNewerVersion(tag, BuildConfig.VERSION_NAME)) return@runCatching null
                val assets = json.optJSONArray("assets") ?: return@runCatching null
                for (i in 0 until assets.length()) {
                    val asset = assets.getJSONObject(i)
                    val name = asset.optString("name")
                    if (name.endsWith(".apk", ignoreCase = true)) {
                        val url = asset.optString("browser_download_url")
                        val digestRaw = asset.optString("digest")
                        val sha256 = if (digestRaw.startsWith("sha256:")) digestRaw.removePrefix("sha256:") else null
                        return@runCatching AppUpdateInfo(
                            versionName = tag,
                            apkUrl = url,
                            sha256Hex = sha256,
                            sizeBytes = asset.optLong("size", 0L),
                            releaseNotes = json.optString("body").take(300)
                        )
                    }
                }
                null
            }
        }.getOrNull()
    }

    suspend fun downloadAndVerify(
        context: Context,
        update: AppUpdateInfo,
        onProgress: (Int) -> Unit
    ): Result<File> = withContext(Dispatchers.IO) {
        runCatching {
            val dir = File(context.cacheDir, "updates").apply { mkdirs() }
            val outFile = File(dir, "pulso-hospital-${update.versionName}.apk")
            if (outFile.exists()) outFile.delete()

            val req = Request.Builder().url(update.apkUrl).build()
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) throw IllegalStateException("Download failed (HTTP ${res.code})")
                val total = res.body?.contentLength()?.takeIf { it > 0 } ?: update.sizeBytes
                val body = res.body ?: throw IllegalStateException("Empty APK response")
                val md = MessageDigest.getInstance("SHA-256")
                var readTotal = 0L
                val buf = ByteArray(16 * 1024)
                body.byteStream().use { input ->
                    FileOutputStream(outFile).use { fos ->
                        while (true) {
                            val n = input.read(buf)
                            if (n <= 0) break
                            fos.write(buf, 0, n)
                            md.update(buf, 0, n)
                            readTotal += n
                            if (total > 0) onProgress(((readTotal * 100) / total).toInt().coerceIn(0, 100))
                        }
                    }
                }
                val gotHex = md.digest().joinToString("") { "%02x".format(it) }
                if (!update.sha256Hex.isNullOrBlank() && !gotHex.equals(update.sha256Hex, ignoreCase = true)) {
                    outFile.delete()
                    throw SecurityException("APK SHA-256 integrity check failed")
                }
            }
            outFile
        }
    }

    fun launchSystemInstaller(context: Context, apkFile: File): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            val permIntent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}")
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(permIntent)
            return false
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apkFile)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        return true
    }

    fun isNewerVersion(remote: String, local: String): Boolean {
        val r = remote.split(".").mapNotNull { it.toIntOrNull() }
        val l = local.split(".").mapNotNull { it.toIntOrNull() }
        val maxLen = maxOf(r.size, l.size)
        for (i in 0 until maxLen) {
            val rv = r.getOrElse(i) { 0 }
            val lv = l.getOrElse(i) { 0 }
            if (rv != lv) return rv > lv
        }
        return false
    }
}
