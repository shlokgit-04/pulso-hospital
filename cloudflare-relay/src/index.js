import { DurableObject } from "cloudflare:workers";

const API_BASE = "https://qjmtuhnhrrdzshzkaowi.supabase.co/functions/v1/pulso-hospital-api";
const FRAME_MAX_B64 = 500_000;
const FRAME_MIN_INTERVAL_MS = 850;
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

export class HospitalRelay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
  }

  getMeta(ws) {
    try {
      return ws.deserializeAttachment() || null;
    } catch {
      return null;
    }
  }

  setMeta(ws, meta) {
    try {
      ws.serializeAttachment(meta);
    } catch {
      // ignore
    }
  }

  allSockets() {
    return this.ctx.getWebSockets();
  }

  broadcastDoctors(msg) {
    const payload = JSON.stringify(msg);
    for (const ws of this.allSockets()) {
      const m = this.getMeta(ws);
      if (m && m.role === "doctor") {
        try { ws.send(payload); } catch { /* ignore stale socket */ }
      }
    }
  }

  sendToPatient(patientId, msg) {
    const payload = JSON.stringify(msg);
    let sent = 0;
    for (const ws of this.allSockets()) {
      const m = this.getMeta(ws);
      if (m && m.role === "device" && m.patient_id === patientId) {
        try { ws.send(payload); sent++; } catch { /* ignore */ }
      }
    }
    return sent;
  }

  buildPresenceSnapshot() {
    const devices = [];
    for (const ws of this.allSockets()) {
      const m = this.getMeta(ws);
      if (m && m.role === "device") {
        devices.push({
          device_id: m.device_id,
          patient_id: m.patient_id,
          active_camera: m.active_camera || "rear",
          monitoring_mode: m.monitoring_mode || "idle",
          monitoring_active: !!m.monitoring_active,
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
    const url = new URL(request.url);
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
        active_camera: request.headers.get("x-pulso-camera") || "rear",
        monitoring_mode: request.headers.get("x-pulso-mode") || "idle",
        monitoring_active: request.headers.get("x-pulso-active") === "true",
        has_front_camera: request.headers.get("x-pulso-front") !== "false",
        has_rear_camera: request.headers.get("x-pulso-rear") !== "false",
        has_torch: request.headers.get("x-pulso-torch") !== "false",
        concurrent_cameras: request.headers.get("x-pulso-concurrent") === "true",
        last_seen_ms: Date.now(),
        last_frame_ms: 0,
      };
      this.ctx.acceptWebSocket(server, ["device", `p:${meta.patient_id}`]);
      this.setMeta(server, meta);
      server.send(JSON.stringify({
        type: "hello",
        patient_id: meta.patient_id,
        device_id: meta.device_id,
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
    try {
      msg = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;

    if (meta.role === "device") {
      const now = Date.now();
      meta.last_seen_ms = now;

      if (msg.type === "heartbeat") {
        if (msg.active_camera === "front" || msg.active_camera === "rear" || msg.active_camera === "none") {
          meta.active_camera = msg.active_camera;
        }
        if (typeof msg.monitoring_mode === "string") meta.monitoring_mode = msg.monitoring_mode.slice(0, 24);
        if (typeof msg.monitoring_active === "boolean") meta.monitoring_active = msg.monitoring_active;
        if (typeof msg.has_front_camera === "boolean") meta.has_front_camera = msg.has_front_camera;
        if (typeof msg.has_rear_camera === "boolean") meta.has_rear_camera = msg.has_rear_camera;
        if (typeof msg.has_torch === "boolean") meta.has_torch = msg.has_torch;
        if (typeof msg.concurrent_cameras === "boolean") meta.concurrent_cameras = msg.concurrent_cameras;
        this.setMeta(ws, meta);
        this.broadcastDoctors({
          type: "device_status",
          patient_id: meta.patient_id,
          device_id: meta.device_id,
          online: true,
          active_camera: meta.active_camera,
          monitoring_mode: meta.monitoring_mode,
          monitoring_active: meta.monitoring_active,
          has_front_camera: meta.has_front_camera,
          has_rear_camera: meta.has_rear_camera,
          has_torch: meta.has_torch,
          concurrent_cameras: meta.concurrent_cameras,
          ts: new Date().toISOString(),
        });
        ws.send(JSON.stringify({ type: "ack", server_time: new Date().toISOString() }));
      } else if (msg.type === "reading") {
        this.broadcastDoctors({
          ...msg,
          type: "reading",
          patient_id: meta.patient_id,
          device_id: meta.device_id,
          ts: msg.ts || new Date().toISOString(),
        });
      } else if (msg.type === "bp") {
        this.broadcastDoctors({
          ...msg,
          type: "bp",
          patient_id: meta.patient_id,
          device_id: meta.device_id,
          ts: msg.ts || new Date().toISOString(),
        });
      } else if (msg.type === "mood") {
        this.broadcastDoctors({
          ...msg,
          type: "mood",
          patient_id: meta.patient_id,
          device_id: meta.device_id,
          is_experimental: true,
          ts: msg.ts || new Date().toISOString(),
        });
      } else if (msg.type === "camera_state") {
        if (msg.camera === "front" || msg.camera === "rear" || msg.camera === "none") meta.active_camera = msg.camera;
        if (typeof msg.streaming === "boolean") meta.monitoring_active = msg.streaming;
        this.setMeta(ws, meta);
        this.broadcastDoctors({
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
      } else if (msg.type === "webrtc_offer" || msg.type === "webrtc_ice") {
        this.broadcastDoctors({
          ...msg,
          patient_id: meta.patient_id,
          device_id: meta.device_id,
          ts: new Date().toISOString(),
        });
      } else if (msg.type === "revoked") {
        meta.monitoring_active = false;
        meta.active_camera = "none";
        meta.monitoring_mode = "idle";
        this.setMeta(ws, meta);
        this.broadcastDoctors({
          type: "monitoring_revoked",
          patient_id: meta.patient_id,
          device_id: meta.device_id,
          by: "patient",
          ts: new Date().toISOString(),
        });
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
      if (!targetPatient) return;

      const allowed = new Set([
        "camera_switch",
        "webrtc_watch",
        "webrtc_answer",
        "webrtc_ice",
        "webrtc_close",
        "revoke_monitoring",
        "request_snapshot",
      ]);
      if (!allowed.has(msg.type)) return;

      const delivered = this.sendToPatient(targetPatient, {
        ...msg,
        from_admin: meta.email,
        ts: new Date().toISOString(),
      });
      if (delivered === 0 && (msg.type === "camera_switch" || msg.type === "webrtc_watch")) {
        ws.send(JSON.stringify({
          type: "device_unreachable",
          patient_id: targetPatient,
          command: msg.type,
          request_id: msg.request_id || null,
          error: "Patient tablet is offline or disconnected",
        }));
      } else if (msg.type === "camera_switch") {
        ws.send(JSON.stringify({
          type: "command_dispatched",
          patient_id: targetPatient,
          command: "camera_switch",
          camera: msg.camera === "front" ? "front" : "rear",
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
        ts: new Date().toISOString(),
      });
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
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (url.pathname === "/" || url.pathname === "/health") {
      return new Response(
        JSON.stringify({
          ok: true,
          service: "pulso-hospital-relay",
          ws_endpoints: ["/ws/device", "/ws/doctor"],
          api_base: API_BASE,
          time: new Date().toISOString(),
        }),
        { headers: { "Content-Type": "application/json", ...corsHeaders(origin) } },
      );
    }

    if (url.pathname === "/ws/device") {
      const token = url.searchParams.get("token") || "";
      if (!token.startsWith("pst_")) return new Response("Unauthorized", { status: 401 });
      const check = await fetch(`${API_BASE}/api/device/me`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (!check.ok) return new Response("Unauthorized", { status: 401 });
      const info = await check.json();
      if (!info?.patient?.id || !info?.device?.id) return new Response("Unauthorized", { status: 401 });

      const headers = new Headers(request.headers);
      headers.set("x-pulso-role", "device");
      headers.set("x-pulso-patient-id", String(info.patient.id));
      headers.set("x-pulso-device-id", String(info.device.id));
      headers.set("x-pulso-camera", String(info.device.active_camera || "rear"));
      headers.set("x-pulso-mode", String(info.device.monitoring_mode || "idle"));
      headers.set("x-pulso-active", String(info.device.monitoring_active === true));
      headers.set("x-pulso-front", String(info.device.has_front_camera !== false));
      headers.set("x-pulso-rear", String(info.device.has_rear_camera !== false));
      headers.set("x-pulso-torch", String(info.device.has_torch !== false));
      headers.set("x-pulso-concurrent", String(info.device.concurrent_cameras === true));

      const id = env.HOSPITAL_RELAY.idFromName("global");
      const stub = env.HOSPITAL_RELAY.get(id);
      return stub.fetch(new Request(request.url, { headers }));
    }

    if (url.pathname === "/ws/doctor") {
      if (origin && !isAllowedOrigin(origin)) return new Response("Origin forbidden", { status: 403 });
      const token = url.searchParams.get("token") || "";
      if (!token) return new Response("Unauthorized", { status: 401 });
      const check = await fetch(`${API_BASE}/api/admin/me`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (check.status === 403) return new Response("Forbidden", { status: 403 });
      if (!check.ok) return new Response("Unauthorized", { status: 401 });
      const info = await check.json();
      if (!info?.admin) return new Response("Forbidden", { status: 403 });

      const headers = new Headers(request.headers);
      headers.set("x-pulso-role", "doctor");
      headers.set("x-pulso-user-id", String(info.user_id || ""));
      headers.set("x-pulso-email", String(info.email || ""));

      const id = env.HOSPITAL_RELAY.idFromName("global");
      const stub = env.HOSPITAL_RELAY.get(id);
      return stub.fetch(new Request(request.url, { headers }));
    }

    return new Response("Not found", { status: 404, headers: corsHeaders(origin) });
  },
};
