# Pulso Hospital Monitoring

Hospital patient-monitoring layer built on top of the existing Pulso PPG web app (https://shlok.is-a.dev/pulso/, preserved unchanged).

- `backend/` — Node.js API + realtime WebSocket relay (Express + ws + Postgres). Deploys to Render (root dir `backend`).
- `admin/` — doctor console static site, deployed to GitHub Pages at https://shlok.is-a.dev/pulso-hospital/ (Clerk sign-in; admin is shlokvane04@gmail.com).
- `android/` — native Android tablet app (Kotlin): PPG via CameraX in a camera foreground service, staff login + patient selection device assignment, live readings + camera frames to the backend, BP interface.

Doctor auth: Clerk session JWTs verified against the Clerk JWKS. Device auth: tablets self-register when staff sign in on the device; a device token is issued and stored hashed, bound to one patient at a time. Assignments can be revoked from the doctor console.

Simulated data: dev/simulation readings carry `is_simulated = true` end to end and are shown with a SIM badge in the console; they are never merged into real patient series.
