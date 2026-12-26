import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createRemoteJWKSet, jwtVerify } from "jose";

const CLERK_ISSUER = "https://giving-corgi-4819.clerk.accounts.dev";
const JWKS = createRemoteJWKSet(new URL(`${CLERK_ISSUER}/.well-known/jwks.json`));
const ADMIN_EMAIL = (Deno.env.get("ADMIN_EMAIL") ?? "shlokvane04@gmail.com").trim().toLowerCase();
const ONLINE_WINDOW_MS = 45_000;
const SESSION_TTL_DAYS = 90;

const ALLOWED_GENDERS = new Set(["male", "female", "non_binary", "prefer_not_to_say"]);
const ALLOWED_CONSENT_TYPES = new Set(["monitoring_camera", "mood_detection_child", "telehealth_stream"]);
const ALLOWED_RELATIONSHIPS = new Set(["self", "parent", "guardian", "hospital_authority"]);
const ALLOWED_BP_SOURCES = new Set(["experimental_optical", "bluetooth_cuff", "manual_cuff"]);
const ALLOWED_MOOD_CATEGORIES = new Set(["happy", "sad", "neutral", "angry", "surprised"]);
const ALLOWED_CAMERAS = new Set(["front", "rear", "none"]);
const ALLOWED_MODES = new Set(["heartbeat", "bp", "mood", "camera_only", "idle"]);
const USERNAME_RE = /^[a-z0-9._-]{3,40}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EXACT_ALLOWED_ORIGINS = new Set([
  "https://pulso-hospital-admin.netlify.app",
  "https://pulso-monitor.netlify.app",
  "https://shlok.is-a.dev",
]);

function resolveAllowedOrigin(origin: string | null): string {
  if (!origin) return "https://pulso-hospital-admin.netlify.app";
  if (
    EXACT_ALLOWED_ORIGINS.has(origin) ||
    /^https:\/\/[a-z0-9-]+--pulso-hospital-admin\.netlify\.app$/i.test(origin) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)
  ) {
    return origin;
  }
  return "https://pulso-hospital-admin.netlify.app";
}

function corsHeaders(origin: string | null): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": resolveAllowedOrigin(origin),
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
}

function json(body: unknown, status: number, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(origin) },
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function hashPassword(password: string): Promise<string> {
  const iterations = 100_000;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return `pbkdf2_sha256$${iterations}$${bytesToBase64(salt)}$${bytesToBase64(new Uint8Array(bits))}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 500_000) return false;
  const salt = base64ToBytes(parts[2]!);
  const expected = base64ToBytes(parts[3]!);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, expected.length * 8);
  return timingSafeEqualBytes(new Uint8Array(bits), expected);
}

function generateSessionToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return "pst_" + Array.from(bytes).map((x) => x.toString(16).padStart(2, "0")).join("");
}

function extractBearer(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  if (!h.startsWith("Bearer ")) return null;
  const t = h.slice(7).trim();
  return t.length > 0 ? t : null;
}

interface AdminIdentity {
  userId: string;
  email: string | null;
  emailVerified: boolean;
}

async function verifyAdminToken(token: string | null): Promise<AdminIdentity | null> {
  if (!token || token.startsWith("pst_")) return null;
  try {
    const { payload } = await jwtVerify(token, JWKS, { issuer: CLERK_ISSUER, clockTolerance: 30 });
    const userId = typeof payload.sub === "string" && payload.sub.length > 0 ? payload.sub : null;
    if (!userId) return null;
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : null;
    const emailVerified = payload.email_verified === true || payload.email_verified === "true";
    return { userId, email, emailVerified };
  } catch {
    return null;
  }
}

function isAuthorizedAdmin(auth: AdminIdentity | null): auth is AdminIdentity {
  return !!auth && auth.emailVerified && auth.email === ADMIN_EMAIL;
}

interface PatientSession {
  sessionId: string;
  patient: Record<string, unknown>;
  device: Record<string, unknown>;
}

async function verifyPatientToken(supabase: SupabaseClient, token: string | null): Promise<PatientSession | null> {
  if (!token || !token.startsWith("pst_")) return null;
  const tokenHash = await sha256Hex(token);
  const { data: session, error } = await supabase
    .from("hospital_sessions")
    .select("id, patient_id, device_id, expires_at, revoked_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (error || !session || session.revoked_at) return null;
  if (Date.parse(session.expires_at) <= Date.now()) return null;

  const [{ data: patient }, { data: device }] = await Promise.all([
    supabase
      .from("hospital_patients")
      .select("id, username, full_name, age, gender, room, notes, is_minor, created_at, updated_at")
      .eq("id", session.patient_id)
      .maybeSingle(),
    supabase.from("hospital_devices").select("*").eq("id", session.device_id).maybeSingle(),
  ]);
  if (!patient || !device) return null;

  await supabase.from("hospital_devices").update({ last_seen_at: new Date().toISOString() }).eq("id", device.id);
  return { sessionId: session.id, patient, device };
}

async function getLatestConsents(supabase: SupabaseClient, patientId: string): Promise<Record<string, unknown>> {
  const { data } = await supabase
    .from("hospital_consents")
    .select("consent_type, granted, granted_by_name, relationship, terms_version, created_at")
    .eq("patient_id", patientId)
    .order("created_at", { ascending: false })
    .limit(50);
  const out: Record<string, unknown> = {};
  for (const row of data ?? []) {
    if (!(row.consent_type in out)) out[row.consent_type] = row;
  }
  return out;
}

async function logAudit(
  supabase: SupabaseClient,
  actorType: "admin" | "patient" | "device" | "system",
  actorId: string | null,
  patientId: string | null,
  action: string,
  detail: Record<string, unknown> = {},
): Promise<void> {
  try {
    await supabase.from("hospital_audit_logs").insert({
      actor_type: actorType,
      actor_id: actorId,
      patient_id: patientId,
      action,
      detail,
    });
  } catch {
    // non-fatal best effort
  }
}

function boundedNum(v: unknown, min: number, max: number): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) return null;
  return v;
}

function boundedInt(v: unknown, min: number, max: number): number | null {
  const n = boundedNum(v, min, max);
  return n === null ? null : Math.round(n);
}

function cleanStr(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s.length > 0 ? s.slice(0, max) : null;
}

function sanitizeSdp(raw: unknown, expectedType: "offer" | "answer"): { type: string; sdp: string } | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (rec.type !== expectedType || typeof rec.sdp !== "string" || rec.sdp.length < 10 || rec.sdp.length > 65535) {
    return null;
  }
  return { type: expectedType, sdp: rec.sdp };
}

function sanitizeIce(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.candidate !== "string" || rec.candidate.length > 2048) return null;
  return {
    candidate: rec.candidate,
    sdpMid: typeof rec.sdpMid === "string" ? rec.sdpMid.slice(0, 64) : null,
    sdpMLineIndex: typeof rec.sdpMLineIndex === "number" && Number.isInteger(rec.sdpMLineIndex) ? rec.sdpMLineIndex : null,
  };
}

function sanitizePatientPublic(p: Record<string, unknown>) {
  const { password_hash: _drop, ...safe } = p;
  return safe;
}

function isOnline(lastSeenIso: unknown): boolean {
  if (typeof lastSeenIso !== "string") return false;
  return Date.now() - Date.parse(lastSeenIso) < ONLINE_WINDOW_MS;
}

async function safeJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const parsed = await req.json();
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }

  const url = new URL(req.url);
  const route = url.pathname.replace(/^(\/functions\/v1)?\/pulso-hospital-api/, "") || "/";

  if (req.method === "GET" && (route === "/" || route === "/health" || route === "/api/health")) {
    return json(
      {
        ok: true,
        service: "pulso-hospital-api",
        architecture: "patient-app + doctor-admin (no nurse / no pairing codes)",
        time: new Date().toISOString(),
      },
      200,
      origin,
    );
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) {
    return json({ error: "Server configuration error" }, 500, origin);
  }
  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    // ── PATIENT REGISTRATION (NO GOOGLE LOGIN, NO NURSE, NO PAIRING CODES) ──
    if (req.method === "POST" && route === "/api/auth/register") {
      const b = await safeJson(req);
      const fullName = cleanStr(b.full_name, 100);
      const rawUser = cleanStr(b.username, 40)?.toLowerCase() ?? "";
      const password = typeof b.password_or_pin === "string" ? b.password_or_pin : "";
      const age = boundedInt(typeof b.age === "string" ? Number(b.age) : b.age, 0, 120);
      const gender = typeof b.gender === "string" ? b.gender.trim().toLowerCase() : "";
      const room = cleanStr(b.room, 40);
      const deviceKey = cleanStr(b.device_key, 128) ?? `dev-${crypto.randomUUID()}`;

      if (!fullName) return json({ error: "Full name is required" }, 400, origin);
      if (!USERNAME_RE.test(rawUser)) {
        return json({ error: "Username must be 3-40 chars (letters, numbers, ., _, -)" }, 400, origin);
      }
      if (password.length < 4 || password.length > 128) {
        return json({ error: "Password or PIN must be 4-128 characters" }, 400, origin);
      }
      if (age === null) return json({ error: "Age must be between 0 and 120" }, 400, origin);
      if (!ALLOWED_GENDERS.has(gender)) return json({ error: "Invalid gender option" }, 400, origin);

      const { data: existing } = await supabase
        .from("hospital_patients")
        .select("id")
        .eq("username", rawUser)
        .maybeSingle();
      if (existing) return json({ error: "Username is already taken" }, 409, origin);

      const passwordHash = await hashPassword(password);
      const { data: patient, error: pErr } = await supabase
        .from("hospital_patients")
        .insert({
          username: rawUser,
          password_hash: passwordHash,
          full_name: fullName,
          age,
          gender,
          room,
        })
        .select("id, username, full_name, age, gender, room, notes, is_minor, created_at, updated_at")
        .single();
      if (pErr || !patient) return json({ error: pErr?.message ?? "Registration failed" }, 500, origin);

      const { data: device, error: dErr } = await supabase
        .from("hospital_devices")
        .insert({
          patient_id: patient.id,
          device_key: deviceKey,
          device_name: cleanStr(b.device_name, 80) ?? "Android Tablet",
          android_version: cleanStr(b.android_version, 40),
          app_version: cleanStr(b.app_version, 40),
          has_front_camera: b.has_front_camera !== false,
          has_rear_camera: b.has_rear_camera !== false,
          has_torch: b.has_torch !== false,
          concurrent_cameras: b.concurrent_cameras === true,
          last_seen_at: new Date().toISOString(),
        })
        .select("*")
        .single();
      if (dErr || !device) return json({ error: dErr?.message ?? "Device registration failed" }, 500, origin);

      const token = generateSessionToken();
      const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 86_400_000).toISOString();
      await supabase.from("hospital_sessions").insert({
        patient_id: patient.id,
        device_id: device.id,
        token_hash: await sha256Hex(token),
        expires_at: expiresAt,
      });

      await logAudit(supabase, "patient", patient.id, patient.id, "patient.register", {
        username: rawUser,
        device_id: device.id,
        is_minor: patient.is_minor,
      });

      return json({ token, expires_at: expiresAt, patient, device, consents: {} }, 201, origin);
    }

    // ── PATIENT LOGIN ──
    if (req.method === "POST" && route === "/api/auth/login") {
      const b = await safeJson(req);
      const rawUser = cleanStr(b.username, 40)?.toLowerCase() ?? "";
      const password = typeof b.password_or_pin === "string" ? b.password_or_pin : "";
      const deviceKey = cleanStr(b.device_key, 128) ?? `dev-${crypto.randomUUID()}`;
      if (!rawUser || !password) return json({ error: "Username and password/PIN required" }, 400, origin);

      const { data: patient } = await supabase
        .from("hospital_patients")
        .select("*")
        .eq("username", rawUser)
        .maybeSingle();
      if (!patient || !(await verifyPassword(password, patient.password_hash))) {
        return json({ error: "Invalid username or password/PIN" }, 401, origin);
      }

      const { data: device, error: dErr } = await supabase
        .from("hospital_devices")
        .upsert(
          {
            patient_id: patient.id,
            device_key: deviceKey,
            device_name: cleanStr(b.device_name, 80) ?? "Android Tablet",
            android_version: cleanStr(b.android_version, 40),
            app_version: cleanStr(b.app_version, 40),
            has_front_camera: b.has_front_camera !== false,
            has_rear_camera: b.has_rear_camera !== false,
            has_torch: b.has_torch !== false,
            concurrent_cameras: b.concurrent_cameras === true,
            monitoring_revoked: false,
            monitoring_active: false,
            monitoring_mode: "idle",
            active_camera: "none",
            last_error: null,
            last_seen_at: new Date().toISOString(),
          },
          { onConflict: "patient_id,device_key" },
        )
        .select("*")
        .single();
      if (dErr || !device) return json({ error: dErr?.message ?? "Device association failed" }, 500, origin);

      const token = generateSessionToken();
      const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 86_400_000).toISOString();
      await supabase.from("hospital_sessions").insert({
        patient_id: patient.id,
        device_id: device.id,
        token_hash: await sha256Hex(token),
        expires_at: expiresAt,
      });

      const consents = await getLatestConsents(supabase, patient.id);
      await logAudit(supabase, "patient", patient.id, patient.id, "patient.login", {
        device_id: device.id,
      });

      return json(
        { token, expires_at: expiresAt, patient: sanitizePatientPublic(patient), device, consents },
        200,
        origin,
      );
    }

    // ── PATIENT / DEVICE AUTHENTICATED ROUTES ──
    const bearer = extractBearer(req);
    const isPatientRoute =
      route === "/api/auth/logout" ||
      route === "/api/patient/me" ||
      route === "/api/device/me" ||
      route === "/api/patient/consent" ||
      route === "/api/patient/revoke" ||
      route === "/api/device/heartbeat" ||
      route === "/api/device/readings" ||
      route === "/api/device/bp" ||
      route === "/api/device/mood" ||
      route === "/api/webrtc/watches";

    if (isPatientRoute) {
      const ps = await verifyPatientToken(supabase, bearer);
      if (!ps) return json({ error: "Unauthorized" }, 401, origin);
      const patientId = String(ps.patient.id);
      const deviceId = String(ps.device.id);

      if (req.method === "POST" && route === "/api/auth/logout") {
        await supabase.from("hospital_sessions").update({ revoked_at: new Date().toISOString() }).eq("id", ps.sessionId);
        await supabase
          .from("hospital_devices")
          .update({ monitoring_active: false, monitoring_mode: "idle" })
          .eq("id", deviceId);
        await logAudit(supabase, "patient", patientId, patientId, "patient.logout", { device_id: deviceId });
        return json({ ok: true }, 200, origin);
      }

      if (req.method === "GET" && (route === "/api/patient/me" || route === "/api/device/me")) {
        const [consents, rRes, bpRes, moodRes] = await Promise.all([
          getLatestConsents(supabase, patientId),
          supabase.from("hospital_readings").select("*").eq("patient_id", patientId).order("measured_at", { ascending: false }).limit(1),
          supabase.from("hospital_bp_readings").select("*").eq("patient_id", patientId).order("measured_at", { ascending: false }).limit(1),
          supabase.from("hospital_mood_readings").select("*").eq("patient_id", patientId).order("measured_at", { ascending: false }).limit(1),
        ]);
        return json(
          {
            patient: ps.patient,
            device: ps.device,
            consents,
            latest_reading: rRes.data?.[0] ?? null,
            latest_bp: bpRes.data?.[0] ?? null,
            latest_mood: moodRes.data?.[0] ?? null,
          },
          200,
          origin,
        );
      }

      if (req.method === "POST" && route === "/api/patient/consent") {
        const b = await safeJson(req);
        const consentType = typeof b.consent_type === "string" ? b.consent_type : "";
        const granted = b.granted === true;
        const relationship = typeof b.relationship === "string" ? b.relationship : "self";
        const grantedByName = cleanStr(b.granted_by_name, 100);
        const termsVersion = cleanStr(b.terms_version, 20) ?? "1.0";

        if (!ALLOWED_CONSENT_TYPES.has(consentType)) {
          return json({ error: "Invalid consent_type" }, 400, origin);
        }
        if (!ALLOWED_RELATIONSHIPS.has(relationship)) {
          return json({ error: "Invalid relationship" }, 400, origin);
        }
        if (ps.patient.is_minor && consentType === "mood_detection_child" && granted) {
          if (!grantedByName || !["parent", "guardian", "hospital_authority"].includes(relationship)) {
            return json(
              { error: "Guardian or hospital authority name and relationship required for minors" },
              400,
              origin,
            );
          }
        }

        const { data: row, error } = await supabase
          .from("hospital_consents")
          .insert({
            patient_id: patientId,
            consent_type: consentType,
            granted,
            granted_by_name: grantedByName,
            relationship,
            terms_version: termsVersion,
          })
          .select("*")
          .single();
        if (error) return json({ error: error.message }, 500, origin);
        await logAudit(supabase, "patient", patientId, patientId, "patient.consent", {
          consent_type: consentType,
          granted,
          relationship,
        });
        return json({ consent: row, consents: await getLatestConsents(supabase, patientId) }, 201, origin);
      }

      if (req.method === "POST" && route === "/api/patient/revoke") {
        await supabase
          .from("hospital_devices")
          .update({ monitoring_active: false, monitoring_revoked: true, monitoring_mode: "idle", active_camera: "none" })
          .eq("id", deviceId);
        await supabase
          .from("hospital_webrtc_signals")
          .update({ status: "closed", updated_at: new Date().toISOString() })
          .eq("patient_id", patientId)
          .eq("status", "open");
        await logAudit(supabase, "patient", patientId, patientId, "monitoring.revoked_by_patient", { device_id: deviceId });
        return json({ revoked: true }, 200, origin);
      }

      if (req.method === "POST" && route === "/api/device/heartbeat") {
        const b = await safeJson(req);
        const patch: Record<string, unknown> = { last_seen_at: new Date().toISOString() };
        if (typeof b.active_camera === "string" && ALLOWED_CAMERAS.has(b.active_camera)) patch.active_camera = b.active_camera;
        if (typeof b.monitoring_mode === "string" && ALLOWED_MODES.has(b.monitoring_mode)) patch.monitoring_mode = b.monitoring_mode;
        if (typeof b.monitoring_active === "boolean") patch.monitoring_active = b.monitoring_active;
        if (b.resume === true) patch.monitoring_revoked = false;
        if (typeof b.app_version === "string" && b.app_version.trim()) patch.app_version = b.app_version.trim().slice(0, 40);
        if (typeof b.has_front_camera === "boolean") patch.has_front_camera = b.has_front_camera;
        if (typeof b.has_rear_camera === "boolean") patch.has_rear_camera = b.has_rear_camera;
        if (typeof b.has_torch === "boolean") patch.has_torch = b.has_torch;
        if (typeof b.concurrent_cameras === "boolean") patch.concurrent_cameras = b.concurrent_cameras;
        if (b.last_error === null) patch.last_error = null;
        else if (typeof b.last_error === "string") patch.last_error = b.last_error.slice(0, 240);

        const { data: updated } = await supabase.from("hospital_devices").update(patch).eq("id", deviceId).select("*").single();
        return json({ ok: true, device: updated, server_time: new Date().toISOString() }, 200, origin);
      }

      if (req.method === "POST" && route === "/api/device/readings") {
        const b = await safeJson(req);
        const items = Array.isArray(b.readings) ? b.readings.slice(0, 50) : [b];
        const rows = [];
        for (const item of items) {
          if (!item || typeof item !== "object") continue;
          const rec = item as Record<string, unknown>;
          const bpm = boundedNum(rec.bpm, 20, 250);
          if (bpm === null) continue;
          const wf = Array.isArray(rec.waveform_snapshot)
            ? rec.waveform_snapshot.slice(-240).filter((n): n is number => typeof n === "number" && Number.isFinite(n)).map((n) => Math.max(-1.5, Math.min(1.5, Number(n.toFixed(4)))))
            : [];
          rows.push({
            patient_id: patientId,
            device_id: deviceId,
            mode: rec.mode === "face" ? "face" : "fingertip",
            bpm: Number(bpm.toFixed(1)),
            signal_quality: boundedInt(rec.signal_quality, 0, 100),
            hrv_rmssd: boundedNum(rec.hrv_rmssd, 0, 500),
            hrv_sdnn: boundedNum(rec.hrv_sdnn, 0, 500),
            respiratory_rate: boundedNum(rec.respiratory_rate, 2, 60),
            perfusion_index: boundedNum(rec.perfusion_index, 0, 100),
            stress_index: boundedInt(rec.stress_index, 0, 100),
            rhythm_regularity: boundedNum(rec.rhythm_regularity, 0, 100),
            dominant_channel: cleanStr(rec.dominant_channel, 24),
            state: cleanStr(rec.state, 24),
            waveform_snapshot: wf,
            is_simulated: rec.is_simulated === true,
          });
        }
        if (rows.length === 0) return json({ accepted: 0 }, 200, origin);
        const { error } = await supabase.from("hospital_readings").insert(rows);
        if (error) return json({ error: error.message }, 500, origin);
        return json({ accepted: rows.length }, 201, origin);
      }

      if (req.method === "POST" && route === "/api/device/bp") {
        const b = await safeJson(req);
        const sys = boundedInt(b.systolic, 40, 300);
        const dia = boundedInt(b.diastolic, 20, 250);
        if (sys === null || dia === null) return json({ error: "Valid systolic and diastolic required" }, 400, origin);
        const source = typeof b.source === "string" && ALLOWED_BP_SOURCES.has(b.source) ? b.source : "experimental_optical";
        const { data: row, error } = await supabase
          .from("hospital_bp_readings")
          .insert({
            patient_id: patientId,
            device_id: deviceId,
            systolic: sys,
            diastolic: dia,
            pulse: boundedInt(b.pulse, 20, 250),
            signal_quality: boundedInt(b.signal_quality, 0, 100),
            source,
            is_experimental: source === "experimental_optical",
            notes: cleanStr(b.notes, 300),
            is_simulated: b.is_simulated === true,
          })
          .select("*")
          .single();
        if (error) return json({ error: error.message }, 500, origin);
        return json(row, 201, origin);
      }

      if (req.method === "POST" && route === "/api/device/mood") {
        const b = await safeJson(req);
        const category = typeof b.category === "string" ? b.category.toLowerCase().trim() : "";
        if (!ALLOWED_MOOD_CATEGORIES.has(category)) {
          return json({ error: "category must be happy, sad, neutral, angry, or surprised" }, 400, origin);
        }
        const consents = await getLatestConsents(supabase, patientId);
        const moodConsent = consents["mood_detection_child"] as { granted?: boolean } | undefined;
        const consentVerified = moodConsent?.granted === true;
        if (ps.patient.is_minor && !consentVerified) {
          return json({ error: "Guardian consent required before mood classification for minors" }, 403, origin);
        }
        const { data: row, error } = await supabase
          .from("hospital_mood_readings")
          .insert({
            patient_id: patientId,
            device_id: deviceId,
            category,
            confidence: boundedNum(b.confidence, 0, 1),
            source: "mlkit_on_device",
            guardian_consent_verified: consentVerified,
            is_experimental: true,
            is_simulated: b.is_simulated === true,
          })
          .select("*")
          .single();
        if (error) return json({ error: error.message }, 500, origin);
        return json(row, 201, origin);
      }

      if (req.method === "GET" && route === "/api/webrtc/watches") {
        const { data } = await supabase
          .from("hospital_webrtc_signals")
          .select("*")
          .eq("patient_id", patientId)
          .eq("status", "open")
          .order("created_at", { ascending: false })
          .limit(5);
        return json({ watches: data ?? [] }, 200, origin);
      }
    }

    // ── SHARED WEBRTC SIGNALING FALLBACK (ADMIN OR PATIENT) ──
    if (route === "/api/webrtc/signal" || route.startsWith("/api/webrtc/signal/")) {
      const adminAuth = await verifyAdminToken(bearer);
      const adminOk = isAuthorizedAdmin(adminAuth);
      const ps = adminOk ? null : await verifyPatientToken(supabase, bearer);
      if (!adminOk && !ps) return json({ error: "Unauthorized" }, 401, origin);

      if (req.method === "GET" && route.startsWith("/api/webrtc/signal/")) {
        const watchId = route.slice("/api/webrtc/signal/".length);
        const { data } = await supabase.from("hospital_webrtc_signals").select("*").eq("watch_id", watchId).maybeSingle();
        if (!data) return json({ error: "Not found" }, 404, origin);
        if (!adminOk && ps && data.patient_id !== ps.patient.id) return json({ error: "Forbidden" }, 403, origin);
        return json(data, 200, origin);
      }

      if (req.method === "POST" && route === "/api/webrtc/signal") {
        const b = await safeJson(req);
        const watchId = cleanStr(b.watch_id, 128);
        if (!watchId) return json({ error: "watch_id required" }, 400, origin);
        const { data: existing } = await supabase.from("hospital_webrtc_signals").select("*").eq("watch_id", watchId).maybeSingle();
        if (!existing) return json({ error: "Watch not found" }, 404, origin);
        if (!adminOk && ps && existing.patient_id !== ps.patient.id) return json({ error: "Forbidden" }, 403, origin);

        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (b.close === true) patch.status = "closed";
        if (adminOk) {
          const ans = sanitizeSdp(b.answer_sdp, "answer");
          if (ans) patch.answer_sdp = ans;
          if (Array.isArray(b.ice_candidates)) {
            const added = b.ice_candidates.map(sanitizeIce).filter(Boolean);
            patch.admin_ice = [...(existing.admin_ice ?? []), ...added].slice(-80);
          }
        } else {
          const off = sanitizeSdp(b.offer_sdp, "offer");
          if (off) patch.offer_sdp = off;
          if (Array.isArray(b.ice_candidates)) {
            const added = b.ice_candidates.map(sanitizeIce).filter(Boolean);
            patch.patient_ice = [...(existing.patient_ice ?? []), ...added].slice(-80);
          }
        }
        const { data: updated, error } = await supabase
          .from("hospital_webrtc_signals")
          .update(patch)
          .eq("watch_id", watchId)
          .select("*")
          .single();
        if (error) return json({ error: error.message }, 500, origin);
        return json(updated, 200, origin);
      }
    }

    // ── ADMIN ROUTES (STRICTLY shlokvane04@gmail.com VERIFIED CLERK JWT) ──
    const adminAuth = await verifyAdminToken(bearer);
    if (!adminAuth) return json({ error: "Unauthorized" }, 401, origin);
    if (!isAuthorizedAdmin(adminAuth)) {
      await logAudit(supabase, "admin", adminAuth.userId, null, "admin.forbidden_attempt", {
        email: adminAuth.email,
      });
      return json({ error: "Forbidden: restricted to authorized doctor account" }, 403, origin);
    }

    if (req.method === "GET" && route === "/api/admin/me") {
      return json({ admin: true, email: adminAuth.email, user_id: adminAuth.userId }, 200, origin);
    }

    if (req.method === "GET" && route === "/api/admin/audit") {
      const { data, error } = await supabase
        .from("hospital_audit_logs")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(150);
      if (error) return json({ error: error.message }, 500, origin);
      return json({ logs: data ?? [] }, 200, origin);
    }

    if (req.method === "POST" && route === "/api/admin/patients/reset-all") {
      const b = await safeJson(req);
      if (b.confirm !== "RESET_ALL_PATIENTS") {
        return json({ error: "Confirmation token RESET_ALL_PATIENTS required" }, 400, origin);
      }
      const { error: delAuditErr } = await supabase.from("hospital_audit_logs").delete().neq("id", 0);
      if (delAuditErr) return json({ error: delAuditErr.message }, 500, origin);
      const { error: delPatErr } = await supabase
        .from("hospital_patients")
        .delete()
        .neq("id", "00000000-0000-0000-0000-000000000000");
      if (delPatErr) return json({ error: delPatErr.message }, 500, origin);
      await logAudit(supabase, "admin", adminAuth.userId, null, "admin.reset_all_patients");
      return json({ deleted: true }, 200, origin);
    }

    if (req.method === "POST" && route === "/api/webrtc/watch") {
      const b = await safeJson(req);
      const patientId = cleanStr(b.patient_id, 64);
      if (!patientId || !UUID_RE.test(patientId)) return json({ error: "Valid patient_id required" }, 400, origin);
      const requestedCamera = b.camera === "front" ? "front" : "rear";
      const watchId = "w_" + crypto.randomUUID().replace(/-/g, "");
      const { data, error } = await supabase
        .from("hospital_webrtc_signals")
        .insert({ patient_id: patientId, watch_id: watchId, requested_camera: requestedCamera, status: "open" })
        .select("*")
        .single();
      if (error) return json({ error: error.message }, 500, origin);
      await logAudit(supabase, "admin", adminAuth.userId, patientId, "camera.watch_opened", { watch_id: watchId, camera: requestedCamera });
      return json(data, 201, origin);
    }

    if (req.method === "GET" && (route === "/api/admin/stats" || route === "/api/patients")) {
      const [pRes, dRes, rRes, bpRes, mRes] = await Promise.all([
        supabase.from("hospital_patients").select("id, username, full_name, age, gender, room, notes, is_minor, created_at, updated_at").order("created_at", { ascending: false }),
        supabase.from("hospital_devices").select("*").order("last_seen_at", { ascending: false }),
        supabase.from("hospital_readings").select("id, patient_id, mode, bpm, signal_quality, hrv_rmssd, respiratory_rate, perfusion_index, dominant_channel, state, is_simulated, measured_at").order("measured_at", { ascending: false }).limit(500),
        supabase.from("hospital_bp_readings").select("*").order("measured_at", { ascending: false }).limit(300),
        supabase.from("hospital_mood_readings").select("*").order("measured_at", { ascending: false }).limit(300),
      ]);

      const patients = pRes.data ?? [];
      const devicesByPatient = new Map<string, Array<Record<string, unknown>>>();
      for (const d of dRes.data ?? []) {
        const list = devicesByPatient.get(d.patient_id) ?? [];
        list.push({ ...d, online: isOnline(d.last_seen_at) });
        devicesByPatient.set(d.patient_id, list);
      }
      const latestReadingByPatient = new Map<string, Record<string, unknown>>();
      for (const r of rRes.data ?? []) if (!latestReadingByPatient.has(r.patient_id)) latestReadingByPatient.set(r.patient_id, r);
      const latestBpByPatient = new Map<string, Record<string, unknown>>();
      for (const bp of bpRes.data ?? []) if (!latestBpByPatient.has(bp.patient_id)) latestBpByPatient.set(bp.patient_id, bp);
      const latestMoodByPatient = new Map<string, Record<string, unknown>>();
      for (const m of mRes.data ?? []) if (!latestMoodByPatient.has(m.patient_id)) latestMoodByPatient.set(m.patient_id, m);

      const enriched = patients.map((p) => {
        const devices = devicesByPatient.get(p.id) ?? [];
        const online = devices.some((d) => d.online === true);
        const primaryDevice = devices[0] ?? null;
        return {
          ...p,
          devices,
          device_online: online,
          active_camera: primaryDevice?.active_camera ?? "none",
          monitoring_active: primaryDevice?.monitoring_active === true,
          monitoring_revoked: primaryDevice?.monitoring_revoked === true,
          monitoring_mode: primaryDevice?.monitoring_mode ?? "idle",
          last_seen_at: primaryDevice?.last_seen_at ?? null,
          last_reading: latestReadingByPatient.get(p.id) ?? null,
          last_bp: latestBpByPatient.get(p.id) ?? null,
          last_mood: latestMoodByPatient.get(p.id) ?? null,
        };
      });

      if (route === "/api/admin/stats") {
        return json(
          {
            registered_patients: enriched.length,
            online_devices: enriched.filter((p) => p.device_online).length,
            disconnected_devices: enriched.filter((p) => !p.device_online).length,
            active_heartbeat: enriched.filter((p) => p.device_online && p.monitoring_mode === "heartbeat").length,
            available_cameras: enriched.filter((p) => p.device_online && !p.monitoring_revoked).length,
            mood_results_count: (mRes.data ?? []).length,
            bp_readings_count: (bpRes.data ?? []).length,
            server_time: new Date().toISOString(),
          },
          200,
          origin,
        );
      }
      return json({ patients: enriched, server_time: new Date().toISOString() }, 200, origin);
    }

    const patMatch = route.match(/^\/api\/patients\/([0-9a-f-]{36})(\/(bp|camera|revoke|restore))?$/i);
    if (patMatch) {
      const patientId = patMatch[1]!;
      const sub = patMatch[3] ?? null;

      if (!sub && req.method === "GET") {
        const { data: patient } = await supabase
          .from("hospital_patients")
          .select("id, username, full_name, age, gender, room, notes, is_minor, created_at, updated_at")
          .eq("id", patientId)
          .maybeSingle();
        if (!patient) return json({ error: "Not found" }, 404, origin);

        const [devRes, rRes, bpRes, mRes, consents] = await Promise.all([
          supabase.from("hospital_devices").select("*").eq("patient_id", patientId).order("last_seen_at", { ascending: false }),
          supabase.from("hospital_readings").select("*").eq("patient_id", patientId).order("measured_at", { ascending: false }).limit(200),
          supabase.from("hospital_bp_readings").select("*").eq("patient_id", patientId).order("measured_at", { ascending: false }).limit(100),
          supabase.from("hospital_mood_readings").select("*").eq("patient_id", patientId).order("measured_at", { ascending: false }).limit(100),
          getLatestConsents(supabase, patientId),
        ]);
        const devices = (devRes.data ?? []).map((d) => ({ ...d, online: isOnline(d.last_seen_at) }));
        return json({ patient, devices, consents, readings: rRes.data ?? [], bp: bpRes.data ?? [], moods: mRes.data ?? [] }, 200, origin);
      }

      if (!sub && req.method === "PATCH") {
        const b = await safeJson(req);
        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (typeof b.full_name === "string" && b.full_name.trim()) patch.full_name = b.full_name.trim().slice(0, 100);
        if (b.room !== undefined) patch.room = cleanStr(b.room, 40);
        if (b.notes !== undefined) patch.notes = cleanStr(b.notes, 500);
        const { data: updated, error } = await supabase
          .from("hospital_patients")
          .update(patch)
          .eq("id", patientId)
          .select("id, username, full_name, age, gender, room, notes, is_minor, created_at, updated_at")
          .maybeSingle();
        if (error) return json({ error: error.message }, 500, origin);
        if (!updated) return json({ error: "Not found" }, 404, origin);
        await logAudit(supabase, "admin", adminAuth.userId, patientId, "patient.updated", patch);
        return json({ patient: updated }, 200, origin);
      }

      if (!sub && req.method === "DELETE") {
        const { error } = await supabase.from("hospital_patients").delete().eq("id", patientId);
        if (error) return json({ error: error.message }, 500, origin);
        await logAudit(supabase, "admin", adminAuth.userId, patientId, "patient.deleted");
        return json({ deleted: true }, 200, origin);
      }

      if (sub === "bp" && req.method === "POST") {
        const b = await safeJson(req);
        const sys = boundedInt(b.systolic, 40, 300);
        const dia = boundedInt(b.diastolic, 20, 250);
        if (sys === null || dia === null) return json({ error: "Valid systolic and diastolic required" }, 400, origin);
        const { data: row, error } = await supabase
          .from("hospital_bp_readings")
          .insert({
            patient_id: patientId,
            systolic: sys,
            diastolic: dia,
            pulse: boundedInt(b.pulse, 20, 250),
            source: b.source === "bluetooth_cuff" ? "bluetooth_cuff" : "manual_cuff",
            is_experimental: false,
            notes: cleanStr(b.notes, 300),
            is_simulated: false,
          })
          .select("*")
          .single();
        if (error) return json({ error: error.message }, 500, origin);
        await logAudit(supabase, "admin", adminAuth.userId, patientId, "bp.logged_by_doctor", { systolic: sys, diastolic: dia });
        return json(row, 201, origin);
      }

      if (sub === "camera" && req.method === "POST") {
        const b = await safeJson(req);
        const camera = b.camera === "front" ? "front" : b.camera === "rear" ? "rear" : null;
        if (!camera) return json({ error: "camera must be 'front' or 'rear'" }, 400, origin);
        await logAudit(supabase, "admin", adminAuth.userId, patientId, "camera.switch_requested", { camera });
        return json({ ok: true, patient_id: patientId, camera, requested_at: new Date().toISOString() }, 200, origin);
      }

      if (sub === "revoke" && req.method === "POST") {
        await supabase
          .from("hospital_devices")
          .update({ monitoring_active: false, monitoring_revoked: true, monitoring_mode: "idle", active_camera: "none" })
          .eq("patient_id", patientId);
        await supabase
          .from("hospital_webrtc_signals")
          .update({ status: "closed", updated_at: new Date().toISOString() })
          .eq("patient_id", patientId)
          .eq("status", "open");
        await logAudit(supabase, "admin", adminAuth.userId, patientId, "monitoring.revoked_by_doctor");
        return json({ revoked: true }, 200, origin);
      }

      if (sub === "restore" && req.method === "POST") {
        const { data: revAudit } = await supabase
          .from("hospital_audit_logs")
          .select("action")
          .eq("patient_id", patientId)
          .in("action", ["monitoring.revoked_by_doctor", "monitoring.revoked_by_patient"])
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        await supabase
          .from("hospital_devices")
          .update({ monitoring_revoked: false, last_error: null })
          .eq("patient_id", patientId);
        await logAudit(supabase, "admin", adminAuth.userId, patientId, "monitoring.restored_by_doctor", {
          last_revoked_by: revAudit?.action ?? null,
        });
        return json({
          restored: true,
          last_revoked_by: revAudit?.action === "monitoring.revoked_by_patient" ? "patient" : "doctor",
        }, 200, origin);
      }
    }

    return json({ error: "Route not found" }, 404, origin);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Internal server error" }, 500, origin);
  }
});
