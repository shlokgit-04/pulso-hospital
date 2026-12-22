# Pulso Hospital Edition

Original Pulso optical vital-sign monitoring rebuilt into a unified hospital tablet + doctor console system — **with zero nurse management system, zero pairing codes, and zero fake measurements.**

## Live Production Deployments

| Component | URL | Stack |
|---|---|---|
| **Doctor Admin Dashboard** | https://pulso-hospital-admin.netlify.app | Vite + React 19 + TypeScript + Tailwind CSS + Clerk (restricted to `shlokvane04@gmail.com`) |
| **Centralized Backend API** | https://qjmtuhnhrrdzshzkaowi.supabase.co/functions/v1/pulso-hospital-api | Supabase Edge Functions + PostgreSQL 17 (`ap-south-1`, RLS-locked `hospital_*` tables) |
| **Realtime Relay & WebRTC Signaling** | `wss://pulso-hospital-relay.vaneshlok04.workers.dev` | Cloudflare Workers + SQLite Durable Object WebSocket Hibernation |
| **Android Tablet APK** | https://github.com/shlokgit-04/pulso-hospital/releases/latest/download/pulso-hospital-v1.0.0.apk | Native Kotlin + Jetpack Compose + CameraX + Stream WebRTC + ML Kit Face Detection |
| **Original Pulso (preserved)** | https://pulso-monitor.netlify.app / https://shlok.is-a.dev/pulso/ | Unmodified |

## Architecture

- **`android/`** — Native Kotlin hospital tablet app matching the original Pulso red-and-white identity:
  - Self-service patient registration & login (full name, age, gender, username, password/PIN — **no Google login, no pairing codes**).
  - Exact Kotlin port of original Pulso's `signalProcessor.ts` (30 Hz resampling, zero-phase 2nd-order Butterworth bandpass, 1024-pt radix-2 FFT with parabolic interpolation & 2nd-harmonic disambiguation, systolic peaks, HRV RMSSD/SDNN, respiratory rate, 3-ROI POS rPPG, red-channel saturation fallback, SQI, contact/clipping/low-light checks).
  - Preserved experimental optical BP trend estimator (`BpEstimator.kt`) with prominent medical disclaimer + manual cuff entry + Bluetooth SIG Blood Pressure Profile (`0x1810` / `0x2A35`) parser ready for validated external cuffs.
  - Experimental on-device ML Kit facial expression screening (`MoodClassifier.kt`) with mandatory guardian consent for minors (`age < 18`), zero video/image storage, and explicit non-diagnostic labeling.
  - Native `MonitoringForegroundService` (`foregroundServiceType="camera"`) running independently of the UI with WakeLock, persistent notification (including Revoke action), WebRTC live camera streaming, automatic JPEG relay fallback for symmetric hospital NATs, remote `FRONT`/`REAR` camera switching, and 25s flashlight thermal safety limit.
- **`admin/`** — Dedicated Doctor Monitoring Console (Clerk authentication, **no hardcoded passwords**, strictly restricted server-side to verified `shlokvane04@gmail.com`). Displays ward KPIs, searchable patient list, live PPG waveform oscilloscope, low-latency WebRTC video viewer with remote front/rear camera switching, BP card, experimental expression screening card, audit logs, and revoke control.
- **`supabase/functions/pulso-hospital-api/`** — Production PostgreSQL 17 REST API with PBKDF2-SHA256 (100k iterations) patient password hashing, SHA-256 hashed 90-day opaque session tokens, Clerk JWKS verification, guardian consent enforcement for minors, and audit logging.
- **`cloudflare-relay/`** — Global low-latency WebSocket relay & WebRTC signaling Durable Object.
- **`backend/`** — Self-hosted Node.js Express + `ws` + PostgreSQL equivalent (`Dockerfile` included) with zero nurse/pairing code for on-premise hospital deployment.

## Security & Medical Disclaimers

- Optical blood pressure estimates are **experimental and uncalibrated** — do not use for diagnosis or treatment decisions.
- Facial expression classifications are **experimental** — they do not determine emotional or mental states and are not psychological diagnoses.
- Zero facial videos are recorded or stored.
- All `hospital_*` PostgreSQL tables enable RLS with deny-all policies for `anon`/`authenticated`.
- No hardcoded passwords or auth secrets exist anywhere in source code.

See [`docs/ANDROID_LIMITATIONS_AND_KIOSK.md`](docs/ANDROID_LIMITATIONS_AND_KIOSK.md) for honest physical-hardware limitations and dedicated-device/kiosk deployment guidance.
