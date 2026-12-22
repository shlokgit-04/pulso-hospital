import { DurableObject } from "cloudflare:workers";

const API_BASE = "https://qjmtuhnhrrdzshzkaowi.supabase.co/functions/v1/pulso-hospital-api";
const FRAME_MAX_B64 = 180_000;
const FRAME_MIN_INTERVAL_MS = 280; // ~3 FPS max smooth fallback when WebRTC unavailable
const ALLOWED_ORIGINS = new Set([
  "https://pulso-hospital-admin.netlify.app",
  "https://pulso-monitor.netlify.app",
  "https://shlok.is-a.dev",
]);

function isAllowedOrigin(origin) {
  if (!origin) return true;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  if (/^https:\/\/[a-z0-9-]+--pulso-hospital-admin\.netlify\.app$/i.test(origin)) return true;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  return false;
}

function corsHeaders(origin) {
  const allow = origin && isAllowedOrigin(origin) ? origin : "https://pulso-hospital-admin.netlify.app";
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Vary": "Origin",
  };
}

function isJpegBase64(b64) {
  if (typeof b64 !== "string" || b64.length < 16 || b64.length > FRAME_MAX_B64) return false;
  try {
    const bin = atob(b64.slice(0, 8));
    return bin.charCodeAt(0) === 0xff && bin.charCodeAt(1) === 0xd8 && bin.charCodeAt(2) === 0xff;
  } catch {
    return false;
  }
}

const DOCTOR_COMMANDS = new Set([
  "camera_on",
  "camera_off",
  "camera_switch",
  "heartbeat_start",
  "heartbeat_stop",
  "webrtc_watch",
  "webrtc_answer",
  "webrtc_ice",
  "webrtc_close",
  "revoke_monitoring",
  "request_status",
  "request_snapshot",
]);

export class HospitalRelay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
  }

  getMeta(ws) {
    try { return ws.deserializeAttachment() || null; } catch { return null; }
  }

  setMeta(ws, meta) {
    try { ws.serializeAttachment(meta); } catch {}
  }

  allSockets() { return this.ctx.getWebSockets(); }

  broadcastDoctors(msg) {
    const payload = JSON.stringify(msg);
    for (const ws of this.allSockets()) {
      const m = this.getMeta(ws);
      if (m && m.role === "doctor") {
        try { ws.send(payload); } catch {}
      }
    }
  }

  sendToPatient(patientId, msg) {
    const payload = JSON.stringify(msg);
    let sent = 0;
    for (const ws of this.allSockets()) {
      const m = this.getMeta(ws);
      if (m && m.role === "device" && m.patient_id === patientId) {
        try { ws.send(payload); sent++; } catch {}
      }
    }
    return sent;
  }

  countWatchers(patientId) {
    let n = 0;
    for (const ws of this.allSockets()) {
      const m = this.getMeta(ws);
      if (m && m.role === "doctor" && m.watching_patient_id === patientId) n++;
    }
    return n;
  }

  buildPresenceSnapshot() {
    const devices = [];
    for (const ws of this.allSockets()) {
      const m = this.getMeta(ws);
      if (m && m.role === "device") {
        devices.push({
          device_id: m.device_id,
          patient_id: m.patient_id,
          active_camera: m.active_camera || "none",
          monitoring_mode: m.monitoring_mode || "idle",
          monitoring_active: !!m.monitoring_active,
          doctor_camera_active: !!m.doctor_camera_active,
          doctor_heartbeat_active: !!m.doctor_heartbeat_active,
          patient_selftest_active: !!m.patient_selftest_active,
          app_version: m.app_version || null,
          has_front_camera: m.has_front_camera !== false,
          has_rear_camera: m.has_rear_camera !== false,
          has_torch: m.has_torch !== false,
          concurrent_cameras: !!m.concurrent_cameras,
          last_seen_ms: m.last_seen_ms || Date.now(),
          online: true,
        });
      }
    }
    return { type: "presence_snapshot", devices, server_time: new Date().toISOString() };
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response(JSON.stringify(this.buildPresenceSnapshot()), {
        headers: { "Content-Type": "application/json" },
      });
    }
    const role = request.headers.get("x-pulso-role");
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    if (role === "device") {
      const meta = {
        role: "device",
        patient_id: request.headers.get("x-pulso-patient-id"),
        device_id: request.headers.get("x-pulso-device-id"),
        active_camera: request.headers.get("x-pulso-camera") || "none",
        monitoring_mode: request.headers.get("x-pulso-mode") || "idle",
        monitoring_active: request.headers.get("x-pulso-active") === "true",
        doctor_camera_active: false,
        doctor_heartbeat_active: false,
        patient_selftest_active: false,
        app_version: request.headers.get("x-pulso-app-version") || null,
        has_front_camera: request.headers.get("x-pulso-front") !== "false",
        has_rear_camera: request.headers.get("x-pulso-rear") !== "false",
        has_torch: request.headers.get("x-pulso-torch") !== "false",
        concurrent_cameras: request.headers.get("x-pulso-concurrent") === "true",
        last_seen_ms: Date.now(),
        last_frame_ms: 0,
      };
      this.ctx.acceptWebSocket(server, ["device", "p:" + meta.patient_id]);
      this.setMeta(server, meta);
      const watchers = this.countWatchers(meta.patient_id);
      server.send(JSON.stringify({
        type: "hello",
        patient_id: meta.patient_id,
        device_id: meta.device_id,
        watchers,
        server_time: new Date().toISOString(),
      }));
      this.broadcastDoctors({
        type: "device_status",
        patient_id: meta.patient_id,
        device_id: meta.device_id,
        online: true,
        active_camera: meta.active_camera,
        monitoring_mode: meta.monitoring_mode,
        monitoring_active: meta.monitoring_active,
        doctor_camera_active: meta.doctor_camera_active,
        doctor_heartbeat_active: meta.doctor_heartbeat_active,
        patient_selftest_active: meta.patient_selftest_active,
        app_version: meta.app_version,
        concurrent_cameras: meta.concurrent_cameras,
        has_front_camera: meta.has_front_camera,
        has_rear_camera: meta.has_rear_camera,
        has_torch: meta.has_torch,
        ts: new Date().toISOString(),
      });
    } else if (role === "doctor") {
      const meta = {
        role: "doctor",
        user_id: request.headers.get("x-pulso-user-id"),
        email: request.headers.get("x-pulso-email"),
        watching_patient_id: null,
        connected_at: Date.now(),
      };
      this.ctx.acceptWebSocket(server, ["doctor"]);
      this.setMeta(server, meta);
      server.send(JSON.stringify(this.buildPresenceSnapshot()));
    } else {
      return new Response("Forbidden", { status: 403 });
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    const meta = this.getMeta(ws);
    if (!meta) return;
    let msg;
    try { msg = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)); } catch { return; }
    if (!msg || typeof msg !== "object") return;

    if (meta.role === "device") {
      const now = Date.now();
      meta.last_seen_ms = now;
      if (msg.type === "heartbeat" || msg.type === "session_state") {
        if (msg.active_camera === "front" || msg.active_camera === "rear" || msg.active_camera === "none") meta.active_camera = msg.active_camera;
        if (typeof msg.monitoring_mode === "string") meta.monitoring_mode = msg.monitoring_mode.slice(0, 24);
        if (typeof msg.monitoring_active === "boolean") meta.monitoring_active = msg.monitoring_active;
        if (typeof msg.doctor_camera_active === "boolean") meta.doctor_camera_active = msg.doctor_camera_active;
        if (typeof msg.doctor_heartbeat_active === "boolean") meta.doctor_heartbeat_active = msg.doctor_heartbeat_active;
        if (typeof msg.patient_selftest_active === "boolean") meta.patient_selftest_active = msg.patient_selftest_active;
        if (typeof msg.has_front_camera === "boolean") meta.has_front_camera = msg.has_front_camera;
        if (typeof msg.has_rear_camera === "boolean") meta.has_rear_camera = msg.has_rear_camera;
        if (typeof msg.has_torch === "boolean") meta.has_torch = msg.has_torch;
        if (typeof msg.concurrent_cameras === "boolean") meta.concurrent_cameras = msg.concurrent_cameras;
        if (typeof msg.app_version === "string") meta.app_version = msg.app_version.slice(0, 24);
        this.setMeta(ws, meta);
        this.broadcastDoctors({
          ...msg,
          type: msg.type === "session_state" ? "session_state" : "device_status",
          patient_id: meta.patient_id,
          device_id: meta.device_id,
          online: true,
          active_camera: meta.active_camera,
          monitoring_mode: meta.monitoring_mode,
          monitoring_active: meta.monitoring_active,
          doctor_camera_active: meta.doctor_camera_active,
          doctor_heartbeat_active: meta.doctor_heartbeat_active,
          patient_selftest_active: meta.patient_selftest_active,
          app_version: meta.app_version,
          has_front_camera: meta.has_front_camera,
          has_rear_camera: meta.has_rear_camera,
          has_torch: meta.has_torch,
          concurrent_cameras: meta.concurrent_cameras,
          ts: new Date().toISOString(),
        });
        if (msg.type === "heartbeat") ws.send(JSON.stringify({ type: "ack", server_time: new Date().toISOString() }));
      } else if (msg.type === "reading" || msg.type === "bp" || msg.type === "webrtc_offer" || msg.type === "webrtc_ice") {
        this.broadcastDoctors({ ...msg, patient_id: meta.patient_id, device_id: meta.device_id, ts: msg.ts || new Date().toISOString() });
      } else if (msg.type === "mood") {
        this.broadcastDoctors({ ...msg, type: "mood", patient_id: meta.patient_id, device_id: meta.device_id, is_experimental: true, ts: msg.ts || new Date().toISOString() });
      } else if (msg.type === "camera_state") {
        if (msg.camera === "front" || msg.camera === "rear" || msg.camera === "none") meta.active_camera = msg.camera;
        if (typeof msg.streaming === "boolean") meta.monitoring_active = msg.streaming;
        if (typeof msg.doctor_camera_active === "boolean") meta.doctor_camera_active = msg.doctor_camera_active;
        if (typeof msg.doctor_heartbeat_active === "boolean") meta.doctor_heartbeat_active = msg.doctor_heartbeat_active;
        if (typeof msg.patient_selftest_active === "boolean") meta.patient_selftest_active = msg.patient_selftest_active;
        this.setMeta(ws, meta);
        this.broadcastDoctors({
          ...msg,
          type: "camera_state",
          patient_id: meta.patient_id,
          device_id: meta.device_id,
          camera: meta.active_camera,
          streaming: !!msg.streaming,
          torch_active: !!msg.torch_active,
          concurrent_cameras: !!meta.concurrent_cameras,
          ts: new Date().toISOString(),
        });
      } else if (msg.type === "camera_error") {
        this.broadcastDoctors({
          type: "camera_error",
          patient_id: meta.patient_id,
          device_id: meta.device_id,
          requested_camera: msg.requested_camera === "front" ? "front" : "rear",
          error: typeof msg.error === "string" ? msg.error.slice(0, 240) : "Camera unavailable",
          ts: new Date().toISOString(),
        });
      } else if (msg.type === "frame") {
        if (now - (meta.last_frame_ms || 0) < FRAME_MIN_INTERVAL_MS) return;
        if (!isJpegBase64(msg.jpeg_b64)) return;
        meta.last_frame_ms = now;
        this.setMeta(ws, meta);
        this.broadcastDoctors({
          type: "frame",
          patient_id: meta.patient_id,
          device_id: meta.device_id,
          camera: msg.camera === "front" ? "front" : "rear",
          jpeg_b64: msg.jpeg_b64,
          ts: new Date().toISOString(),
        });
      } else if (msg.type === "revoked") {
        meta.monitoring_active = false;
        meta.doctor_camera_active = false;
        meta.doctor_heartbeat_active = false;
        meta.patient_selftest_active = false;
        meta.active_camera = "none";
        meta.monitoring_mode = "idle";
        this.setMeta(ws, meta);
        this.broadcastDoctors({ type: "monitoring_revoked", patient_id: meta.patient_id, device_id: meta.device_id, by: "patient", ts: new Date().toISOString() });
      } else {
        this.setMeta(ws, meta);
      }
      return;
    }

    if (meta.role === "doctor") {
      if (msg.type === "get_presence") {
        ws.send(JSON.stringify(this.buildPresenceSnapshot()));
        return;
      }
      const targetPatient = typeof msg.patient_id === "string" ? msg.patient_id : null;
      if (msg.type === "watch_leave") {
        const prev = meta.watching_patient_id;
        meta.watching_patient_id = null;
        this.setMeta(ws, meta);
        if (prev) this.sendToPatient(prev, { type: "watcher_count", count: this.countWatchers(prev) });
        return;
      }
      if (!targetPatient || !DOCTOR_COMMANDS.has(msg.type)) return;

      if (msg.type === "webrtc_watch" || msg.type === "camera_on") {
        const prev = meta.watching_patient_id;
        meta.watching_patient_id = targetPatient;
        this.setMeta(ws, meta);
        if (prev && prev !== targetPatient) {
          this.sendToPatient(prev, { type: "watcher_count", count: this.countWatchers(prev) });
        }
      } else if (msg.type === "webrtc_close" || msg.type === "camera_off") {
        if (meta.watching_patient_id === targetPatient) {
          meta.watching_patient_id = null;
          this.setMeta(ws, meta);
        }
      }

      const delivered = this.sendToPatient(targetPatient, {
        ...msg,
        from_admin: meta.email,
        watchers: this.countWatchers(targetPatient),
        ts: new Date().toISOString(),
      });
      if (delivered === 0 && msg.type !== "webrtc_ice" && msg.type !== "webrtc_close") {
        ws.send(JSON.stringify({
          type: "device_unreachable",
          patient_id: targetPatient,
          command: msg.type,
          request_id: msg.request_id || null,
          error: "Patient tablet is offline or disconnected",
        }));
      } else if (msg.type === "camera_switch" || msg.type === "camera_on" || msg.type === "camera_off" || msg.type === "heartbeat_start" || msg.type === "heartbeat_stop") {
        ws.send(JSON.stringify({
          type: "command_dispatched",
          patient_id: targetPatient,
          command: msg.type,
          camera: msg.camera || null,
          request_id: msg.request_id || null,
          delivered,
        }));
      }
    }
  }

  async webSocketClose(ws) {
    const meta = this.getMeta(ws);
    if (meta && meta.role === "device") {
      this.broadcastDoctors({
        type: "device_status",
        patient_id: meta.patient_id,
        device_id: meta.device_id,
        online: false,
        active_camera: "none",
        monitoring_active: false,
        doctor_camera_active: false,
        doctor_heartbeat_active: false,
        patient_selftest_active: false,
        ts: new Date().toISOString(),
      });
    } else if (meta && meta.role === "doctor" && meta.watching_patient_id) {
      const prev = meta.watching_patient_id;
      meta.watching_patient_id = null;
      this.setMeta(ws, meta);
      this.sendToPatient(prev, { type: "watcher_count", count: this.countWatchers(prev) });
    }
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
    if (url.pathname === "/" || url.pathname === "/health") {
      return new Response(JSON.stringify({ ok: true, service: "pulso-hospital-relay", version: "2.0.0", ws_endpoints: ["/ws/device", "/ws/doctor"], api_base: API_BASE, time: new Date().toISOString() }), { headers: { "Content-Type": "application/json", ...corsHeaders(origin) } });
    }
    if (url.pathname === "/ws/device") {
      const token = url.searchParams.get("token") || "";
      if (!token.startsWith("pst_")) return new Response("Unauthorized", { status: 401 });
      const check = await fetch(API_BASE + "/api/device/me", { headers: { authorization: "Bearer " + token } });
      if (!check.ok) return new Response("Unauthorized", { status: 401 });
      const info = await check.json();
      if (!info?.patient?.id || !info?.device?.id) return new Response("Unauthorized", { status: 401 });
      const headers = new Headers(request.headers);
      headers.set("x-pulso-role", "device");
      headers.set("x-pulso-patient-id", String(info.patient.id));
      headers.set("x-pulso-device-id", String(info.device.id));
      headers.set("x-pulso-camera", String(info.device.active_camera || "none"));
      headers.set("x-pulso-mode", String(info.device.monitoring_mode || "idle"));
      headers.set("x-pulso-active", String(info.device.monitoring_active === true));
      headers.set("x-pulso-app-version", String(info.device.app_version || ""));
      headers.set("x-pulso-front", String(info.device.has_front_camera !== false));
      headers.set("x-pulso-rear", String(info.device.has_rear_camera !== false));
      headers.set("x-pulso-torch", String(info.device.has_torch !== false));
      headers.set("x-pulso-concurrent", String(info.device.concurrent_cameras === true));
      return env.HOSPITAL_RELAY.get(env.HOSPITAL_RELAY.idFromName("global")).fetch(new Request(request.url, { headers }));
    }
    if (url.pathname === "/ws/doctor") {
      if (origin && !isAllowedOrigin(origin)) return new Response("Origin forbidden", { status: 403 });
      const token = url.searchParams.get("token") || "";
      if (!token) return new Response("Unauthorized", { status: 401 });
      const check = await fetch(API_BASE + "/api/admin/me", { headers: { authorization: "Bearer " + token } });
      if (check.status === 403) return new Response("Forbidden", { status: 403 });
      if (!check.ok) return new Response("Unauthorized", { status: 401 });
      const info = await check.json();
      if (!info?.admin) return new Response("Forbidden", { status: 403 });
      const headers = new Headers(request.headers);
      headers.set("x-pulso-role", "doctor");
      headers.set("x-pulso-user-id", String(info.user_id || ""));
      headers.set("x-pulso-email", String(info.email || ""));
      return env.HOSPITAL_RELAY.get(env.HOSPITAL_RELAY.idFromName("global")).fetch(new Request(request.url, { headers }));
    }
    return new Response("Not found", { status: 404, headers: corsHeaders(origin) });
  },
};
