# Android Background Camera & Hardware Limitations

This document records verified Android OS restrictions and recommended hospital tablet configurations. We do **not** bypass Android security controls or fake background streaming.

## 1. Background Camera Foreground Service (`foregroundServiceType="camera"`)
- **Supported:** When a patient opens Pulso, grants `CAMERA` permission, and taps a monitoring feature (`HEARTBEAT DETECTION`, `BLOOD PRESSURE`, or `MOOD DETECTION`), `MonitoringForegroundService` starts immediately from the foreground Activity with a persistent notification (`active-monitoring` + **Revoke** action).
- Once started, monitoring, PPG computation, WebRTC camera streaming, and remote front/rear switching **continue even if the patient minimizes the app or turns the screen off** (subject to manufacturer battery policies).
- **Android 14/15/16 restriction:** Starting a `camera` foreground service directly from `BOOT_COMPLETED` is blocked by Android unless the app is installed as a **Device Owner / Dedicated Kiosk** or exempted by enterprise policy. After a tablet reboot, `BootReceiver` posts a high-priority resume notification instead of silently failing.

## 2. Simultaneous Front & Rear Cameras
- Most budget hospital tablets expose only one active camera pipeline at a time.
- `MonitoringForegroundService` queries `CameraManager.concurrentCameraIds` (API 30+) and reports `concurrent_cameras: true|false` to the doctor dashboard.
- Whether concurrent hardware is present or not, the doctor's **Front camera / Rear camera** toggle performs deterministic CameraX unbind/rebind switching and updates the active lens indicator (or reports a real error if the lens is absent).

## 3. Flashlight (Torch) Thermal Safety
- Rear LED flashlights heat up quickly during continuous fingertip contact.
- Matching original Pulso, the flashlight automatically pauses after **25 seconds** of continuous illumination to prevent discomfort or minor thermal injury while camera monitoring continues safely.

## 4. Battery Optimization & OEM Killers
- On Samsung, Xiaomi, OnePlus, Lenovo, and Realme tablets, set Pulso Hospital to **Unrestricted battery usage** and disable "Put unused apps to sleep" so the OS does not throttle the WebSocket or CameraX pipeline overnight.

## 5. Dedicated Hospital Tablet (Device Owner / Kiosk Mode)
For dedicated ward tablets managed by hospital IT:
1. Factory-reset the tablet and provision Pulso Hospital as Device Owner (or via MDM).
2. Enable `LockTask` mode for `com.pulso.hospital` so patients remain on the clean Pulso interface.
3. Grant `CAMERA` and `POST_NOTIFICATIONS` runtime permissions via MDM policy.
4. Whitelist `com.pulso.hospital` from Doze / battery optimization.
5. Keep tablets powered on bedside charging cradles during long shifts.

## 6. NAT Traversal & WebRTC Fallback
- Public Google STUN servers (`stun.l.google.com:19302`) provide direct peer-to-peer low-latency WebRTC video on typical Wi-Fi and cellular networks.
- Strictly symmetric hospital firewalls may block peer-to-peer UDP; when WebRTC is not connected, Pulso automatically falls back to rate-limited (~1 FPS) encrypted WSS JPEG relay frames (`Relay frame` badge shown in the doctor console) so the doctor always has visual visibility. For high-fps WebRTC behind symmetric NATs, deploy a self-hosted `coturn` TURN server.

## 7. Hardware Verification Status
- Because no physical Android tablet was attached to this build environment, **on-device physical tests remain pending** (real fingertip perfusion, torch thermal behavior, dual-lens switching, overnight screen-off persistence, reboot notification tap, and physical BLE blood-pressure cuff pairing).
- Automated JVM unit tests in `android/app/src/test/java/com/pulso/hospital/` verify the exact optical PPG DSP and BP estimator algorithms against synthetic physiological waveforms matching original Pulso's Vitest suite.
