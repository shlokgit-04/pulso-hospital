# Pulso Hospital Monitoring

Hospital patient-monitoring layer built on top of the existing Pulso PPG web app (https://shlok.is-a.dev/pulso/, preserved unchanged).

- `backend/` — Node.js API + realtime WebSocket relay (Express + ws + Postgres). Deploys to Render (root dir `backend`).
- `admin/` — doctor console static site, deployed to GitHub Pages at https://shlok.is-a.dev/pulso-hospital/ (single admin username/password, set by ADMIN_USERNAME / ADMIN_PASSWORD env vars, defaults shlok / 123)..
- `android/` — native Android tablet app (Kotlin): PPG via CameraX in a camera foreground service, staff login + patient selection device assignment, live readings + camera frames to the backend, BP interface.

Doctor auth: a single admin username/password (env ADMIN_USERNAME / ADMIN_PASSWORD, defaults shlok / 123) exchanged at POST /api/admin/login for a bearer token. Device auth: tablets self-register when staff sign in on the device; a device token is issued and stored hashed, bound to one patient at a time. Assignments can be revoked from the doctor console.

Simulated data: dev/simulation readings carry `is_simulated = true` end to end and are shown with a SIM badge in the console; they are never merged into real patient series.
