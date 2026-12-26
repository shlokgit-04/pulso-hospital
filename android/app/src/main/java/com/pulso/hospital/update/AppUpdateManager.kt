package com.pulso.hospital.update

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.content.FileProvider
import com.pulso.hospital.BuildConfig
import com.pulso.hospital.MainActivity
import com.pulso.hospital.data.AppUpdateInfo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/**
 * Policy-compliant Android in-app update manager for direct GitHub Releases APK distribution.
 *
 * - Queries official GitHub Releases API (`shlokgit-04/pulso-hospital`).
 * - Compares semantic version against BuildConfig.VERSION_NAME.
 * - Pre-downloads APK into `cacheDir/updates/`, verifies exact SHA-256 digest when provided.
 * - Uses `PackageInstaller.Session` (`USER_ACTION_NOT_REQUIRED` on Android 12+ once self-owned)
 *   with automatic fallback to standard FileProvider ACTION_VIEW installer.
 */
object AppUpdateManager {
    private const val LATEST_RELEASE_API =
        "https://api.github.com/repos/shlokgit-04/pulso-hospital/releases/latest"

    @Volatile
    var lastInstallError: String? = null

    private val downloadMutex = Mutex()

    private val client by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .build()
    }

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

    fun getCachedVerifiedApk(context: Context, update: AppUpdateInfo): File? {
        val dir = File(context.cacheDir, "updates")
        val f = File(dir, "pulso-hospital-${update.versionName}.apk")
        if (!f.exists() || f.length() <= 0L) return null
        if (update.sizeBytes > 0L && f.length() != update.sizeBytes) return null
        val expectedSha = update.sha256Hex
        if (!expectedSha.isNullOrBlank()) {
            val got = sha256File(f) ?: return null
            if (!got.equals(expectedSha, ignoreCase = true)) {
                f.delete()
                return null
            }
        }
        return f
    }

    suspend fun checkAndPrefetchUpdate(context: Context): Pair<AppUpdateInfo, File>? {
        val upd = checkForUpdate() ?: return null
        val cached = getCachedVerifiedApk(context, upd)
        if (cached != null) return upd to cached
        val downloaded = downloadAndVerify(context, upd) {}.getOrNull() ?: return null
        postUpdateReadyNotification(context, upd.versionName)
        return upd to downloaded
    }

    suspend fun downloadAndVerify(
        context: Context,
        update: AppUpdateInfo,
        onProgress: (Int) -> Unit
    ): Result<File> = withContext(Dispatchers.IO) {
        downloadMutex.withLock {
            runCatching {
                getCachedVerifiedApk(context, update)?.let { ready ->
                    onProgress(100)
                    return@runCatching ready
                }
                val dir = File(context.cacheDir, "updates").apply { mkdirs() }
                val tmpFile = File(dir, "pulso-hospital-${update.versionName}.apk.tmp")
                val outFile = File(dir, "pulso-hospital-${update.versionName}.apk")
                if (tmpFile.exists()) tmpFile.delete()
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
                        FileOutputStream(tmpFile).use { fos ->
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
                        tmpFile.delete()
                        throw SecurityException("APK SHA-256 integrity check failed")
                    }
                }
                if (!tmpFile.renameTo(outFile)) {
                    tmpFile.copyTo(outFile, overwrite = true)
                    tmpFile.delete()
                }
                outFile
            }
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
        lastInstallError = null

        val sessionStarted = runCatching {
            val pkgInstaller = context.packageManager.packageInstaller
            val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                setAppPackageName(context.packageName)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                }
            }
            val sessionId = pkgInstaller.createSession(params)
            val session = pkgInstaller.openSession(sessionId)
            try {
                apkFile.inputStream().use { input ->
                    session.openWrite("pulso_update.apk", 0, apkFile.length()).use { out ->
                        input.copyTo(out)
                        session.fsync(out)
                    }
                }
                val callbackIntent = Intent(context, AppUpdateInstallReceiver::class.java).apply {
                    setPackage(context.packageName)
                }
                val mutableFlag = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
                val statusPi = PendingIntent.getBroadcast(
                    context,
                    sessionId,
                    callbackIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or mutableFlag
                )
                session.commit(statusPi.intentSender)
            } catch (t: Throwable) {
                runCatching { session.abandon() }
                throw t
            } finally {
                runCatching { session.close() }
            }
        }.isSuccess

        if (sessionStarted) return true

        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apkFile)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        return true
    }

    private fun postUpdateReadyNotification(context: Context, versionName: String) {
        runCatching {
            val mgr = context.getSystemService(NotificationManager::class.java) ?: return
            mgr.createNotificationChannel(
                NotificationChannel("pulso_updates", "Pulso app updates", NotificationManager.IMPORTANCE_DEFAULT)
            )
            val tapIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra("trigger_update", true)
            }
            val pi = PendingIntent.getActivity(
                context,
                4106,
                tapIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val notif = NotificationCompat.Builder(context, "pulso_updates")
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("Pulso v$versionName downloaded")
                .setContentText("Tap to install update in place without losing login.")
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build()
            mgr.notify(4106, notif)
        }
    }

    private fun sha256File(file: File): String? = runCatching {
        val md = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(16 * 1024)
        file.inputStream().use { input ->
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                md.update(buf, 0, n)
            }
        }
        md.digest().joinToString("") { "%02x".format(it) }
    }.getOrNull()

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
