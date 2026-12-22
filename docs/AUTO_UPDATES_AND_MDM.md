# Pulso Hospital Android Auto-Updates & MDM Guide

## 1. Current Distribution Method (Direct APK — In-App Updater Built In)
Starting in **v2.0.0**, `com.pulso.hospital` includes `AppUpdateManager.kt` (`android/app/src/main/java/com/pulso/hospital/update/AppUpdateManager.kt`):
- Automatically checks `https://api.github.com/repos/shlokgit-04/pulso-hospital/releases/latest` when the patient opens the app (and via **Account & privacy → Check for updates**).
- Compares semantic versions (`isNewerVersion`), shows a clean **Update available** banner when a newer release exists.
- Downloads the APK into `cacheDir/updates/` with live progress percentage.
- Verifies the exact **SHA-256 digest** published by GitHub Releases before launching Android's standard system `PackageInstaller` (`FileProvider` + `REQUEST_INSTALL_PACKAGES`).
- Never bypasses Android install security or performs covert silent installation.
- Preserves patient login, device ID, and consent records stored in `EncryptedSharedPreferences` during in-place upgrades **as long as builds are signed with the same persistent release keystore**.

### One-Time Persistent Keystore Setup (Recommended)
To make every future GitHub Release APK upgrade cleanly in-place without uninstalling:
1. Generate a release keystore locally (keep it private — never commit `.jks`!):
   ```bash
   keytool -genkey -v -keystore pulso-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias pulso
   ```
2. Base64-encode and add GitHub Actions secrets in `shlokgit-04/pulso-hospital`:
   - `KEYSTORE_B64`
   - `KEYSTORE_PASSWORD`
   - `KEY_ALIAS` (`pulso`)
   - `KEY_PASSWORD`
3. Every tagged or pushed Android release will be signed with the exact same certificate, allowing seamless in-place upgrades.

*(Important: Because `v1.0.0` was signed with an ephemeral CI debug key, uninstall `v1.0.0` once and install `v2.0.0` signed with your persistent keystore.)*

## 2. Automated Silent Updates for Hospital-Owned Tablets (Best Practice)
For zero-touch hospital ward updates across many tablets:
- **Managed Google Play (Android Enterprise / MDM):**
  - Publish `com.pulso.hospital` as a **Private App** inside your hospital's Managed Google Play account (free with Android Enterprise).
  - Enroll ward tablets via QR code in an MDM (Google Endpoint Management, Microsoft Intune, ManageEngine, or Scalefusion).
  - Configure **Always Update / High Priority Auto-Update** policy — Managed Google Play installs new releases silently in the background with zero patient interaction.
- **Play In-App Updates API (`IMMEDIATE` / `FLEXIBLE`):**
  - Once distributed via Google Play / Managed Google Play, pair `AppUpdateManagerFactory` with `AppUpdateType.IMMEDIATE` for critical clinical fixes.

## 3. Rollback & Recovery Safety
- Each release keeps its immutable tag & APK on GitHub Releases (`v2.0.0`, `v2.0.1`, ...).
- `SessionStore` uses non-destructive `SharedPreferences` keys; backend API endpoints remain backwards compatible with `v1.x` and `v2.x`.
- If a download fails SHA-256 verification, the file is deleted immediately and the existing working app version remains untouched.
