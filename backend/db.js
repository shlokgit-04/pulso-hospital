// Pulso Hospital Edition - self-hosted data layer (NO nurse / NO pairing codes)
import crypto from 'crypto';
import pg from 'pg';

const { Pool } = pg;
export const memoryMode = !process.env.DATABASE_URL;
const pool = memoryMode ? null : new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PG_NO_SSL ? false : { rejectUnauthorized: false }, max: 5 });

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 32);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(pw, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'base64');
  const exp = Buffer.from(parts[2], 'base64');
  const got = crypto.scryptSync(pw, salt, exp.length);
  return exp.length === got.length && crypto.timingSafeEqual(exp, got);
}

const mem = {
  patients: new Map(),
  devices: new Map(),
  sessions: new Map(),
  consents: [],
  readings: [],
  bp: [],
  moods: [],
  audit: [],
  seq: 1,
};

const safePatient = (p) => { const { password_hash, ...rest } = p; return rest; };

export async function findPatientByUsername(username) {
  const u = username.toLowerCase();
  if (memoryMode) return [...mem.patients.values()].find((p) => p.username === u) || null;
  const r = await pool.query('select * from hospital_patients where username = $1', [u]);
  return r.rows[0] || null;
}

export async function createPatient({ username, password_hash, full_name, age, gender, room }) {
  if (memoryMode) {
    const now = new Date().toISOString();
    const p = { id: crypto.randomUUID(), username, password_hash, full_name, age, gender, room: room || null, notes: null, is_minor: age < 18, created_at: now, updated_at: now };
    mem.patients.set(p.id, p);
    return safePatient(p);
  }
  const r = await pool.query(
    'insert into hospital_patients (username, password_hash, full_name, age, gender, room) values ($1,$2,$3,$4,$5,$6) returning id, username, full_name, age, gender, room, notes, is_minor, created_at, updated_at',
    [username, password_hash, full_name, age, gender, room || null]);
  return r.rows[0];
}

export async function getPatient(id) {
  if (memoryMode) { const p = mem.patients.get(id); return p ? safePatient(p) : null; }
  const r = await pool.query('select id, username, full_name, age, gender, room, notes, is_minor, created_at, updated_at from hospital_patients where id = $1', [id]);
  return r.rows[0] || null;
}

export async function listPatients() {
  if (memoryMode) return [...mem.patients.values()].map(safePatient);
  const r = await pool.query('select id, username, full_name, age, gender, room, notes, is_minor, created_at, updated_at from hospital_patients order by created_at desc');
  return r.rows;
}

export async function deletePatient(id) {
  if (memoryMode) return mem.patients.delete(id);
  const r = await pool.query('delete from hospital_patients where id = $1', [id]);
  return r.rowCount > 0;
}

export async function upsertDevice(patient_id, device_key, info = {}) {
  const now = new Date().toISOString();
  if (memoryMode) {
    for (const d of mem.devices.values()) {
      if (d.patient_id === patient_id && d.device_key === device_key) {
        Object.assign(d, { ...info, last_seen_at: now });
        return d;
      }
    }
    const d = { id: crypto.randomUUID(), patient_id, device_key, device_name: info.device_name || 'Android Tablet', active_camera: 'rear', monitoring_active: false, monitoring_revoked: false, monitoring_mode: 'idle', has_front_camera: true, has_rear_camera: true, has_torch: true, concurrent_cameras: false, last_seen_at: now, created_at: now, ...info };
    mem.devices.set(d.id, d);
    return d;
  }
  const r = await pool.query(
    `insert into hospital_devices (patient_id, device_key, device_name, android_version, app_version, has_front_camera, has_rear_camera, has_torch, concurrent_cameras, last_seen_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
     on conflict (patient_id, device_key) do update set
       device_name = excluded.device_name,
       has_front_camera = excluded.has_front_camera,
       has_rear_camera = excluded.has_rear_camera,
       has_torch = excluded.has_torch,
       concurrent_cameras = excluded.concurrent_cameras,
       last_seen_at = now()
     returning *`,
    [patient_id, device_key, info.device_name || 'Android Tablet', info.android_version || null, info.app_version || null, info.has_front_camera !== false, info.has_rear_camera !== false, info.has_torch !== false, info.concurrent_cameras === true]);
  return r.rows[0];
}

export async function listDevices(patientId) {
  if (memoryMode) return [...mem.devices.values()].filter((d) => d.patient_id === patientId);
  const r = await pool.query('select * from hospital_devices where patient_id = $1 order by last_seen_at desc', [patientId]);
  return r.rows;
}

export async function updateDevice(deviceId, patch) {
  if (memoryMode) { const d = mem.devices.get(deviceId); if (d) Object.assign(d, patch); return d || null; }
  const keys = Object.keys(patch);
  if (!keys.length) return null;
  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
  const r = await pool.query(`update hospital_devices set ${sets} where id = $1 returning *`, [deviceId, ...keys.map((k) => patch[k])]);
  return r.rows[0] || null;
}

export async function createSession(patient_id, device_id, token) {
  const expires_at = new Date(Date.now() + 90 * 86400_000).toISOString();
  const token_hash = sha256(token);
  if (memoryMode) {
    const s = { id: crypto.randomUUID(), patient_id, device_id, token_hash, expires_at, revoked_at: null };
    mem.sessions.set(token_hash, s);
    return s;
  }
  const r = await pool.query('insert into hospital_sessions (patient_id, device_id, token_hash, expires_at) values ($1,$2,$3,$4) returning *', [patient_id, device_id, token_hash, expires_at]);
  return r.rows[0];
}

export async function resolveSession(token) {
  if (!token || !token.startsWith('pst_')) return null;
  const h = sha256(token);
  if (memoryMode) {
    const s = mem.sessions.get(h);
    if (!s || s.revoked_at || Date.parse(s.expires_at) <= Date.now()) return null;
    const p = mem.patients.get(s.patient_id);
    const d = mem.devices.get(s.device_id);
    return p && d ? { session: s, patient: safePatient(p), device: d } : null;
  }
  const r = await pool.query('select * from hospital_sessions where token_hash = $1 and revoked_at is null and expires_at > now()', [h]);
  const s = r.rows[0];
  if (!s) return null;
  const patient = await getPatient(s.patient_id);
  const d = await pool.query('select * from hospital_devices where id = $1', [s.device_id]);
  return patient && d.rows[0] ? { session: s, patient, device: d.rows[0] } : null;
}

export async function revokeSession(sessionId) {
  if (memoryMode) {
    for (const s of mem.sessions.values()) if (s.id === sessionId) s.revoked_at = new Date().toISOString();
    return;
  }
  await pool.query('update hospital_sessions set revoked_at = now() where id = $1', [sessionId]);
}

export async function insertConsent(x) {
  if (memoryMode) {
    const row = { id: crypto.randomUUID(), ...x, created_at: new Date().toISOString() };
    mem.consents.push(row);
    return row;
  }
  const r = await pool.query('insert into hospital_consents (patient_id, consent_type, granted, granted_by_name, relationship, terms_version) values ($1,$2,$3,$4,$5,$6) returning *', [x.patient_id, x.consent_type, x.granted, x.granted_by_name || null, x.relationship || null, x.terms_version || '1.0']);
  return r.rows[0];
}

export async function getLatestConsents(patientId) {
  const rows = memoryMode
    ? mem.consents.filter((c) => c.patient_id === patientId).reverse()
    : (await pool.query('select * from hospital_consents where patient_id = $1 order by created_at desc limit 50', [patientId])).rows;
  const out = {};
  for (const r of rows) if (!(r.consent_type in out)) out[r.consent_type] = r;
  return out;
}

export async function insertReading(x) {
  if (memoryMode) {
    const row = { id: mem.seq++, ...x, measured_at: new Date().toISOString() };
    mem.readings.push(row);
    return row;
  }
  const r = await pool.query('insert into hospital_readings (patient_id, device_id, mode, bpm, signal_quality, hrv_rmssd, hrv_sdnn, respiratory_rate, perfusion_index, stress_index, rhythm_regularity, dominant_channel, state, waveform_snapshot, is_simulated) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning *', [x.patient_id, x.device_id || null, x.mode || 'fingertip', x.bpm, x.signal_quality ?? null, x.hrv_rmssd ?? null, x.hrv_sdnn ?? null, x.respiratory_rate ?? null, x.perfusion_index ?? null, x.stress_index ?? null, x.rhythm_regularity ?? null, x.dominant_channel || null, x.state || null, JSON.stringify(x.waveform_snapshot || []), !!x.is_simulated]);
  return r.rows[0];
}

export async function listReadings(patientId, limit = 200) {
  if (memoryMode) return mem.readings.filter((r) => r.patient_id === patientId).slice(-limit).reverse();
  return (await pool.query('select * from hospital_readings where patient_id = $1 order by measured_at desc limit $2', [patientId, limit])).rows;
}

export async function insertBp(x) {
  if (memoryMode) {
    const row = { id: mem.seq++, ...x, measured_at: new Date().toISOString() };
    mem.bp.push(row);
    return row;
  }
  const r = await pool.query('insert into hospital_bp_readings (patient_id, device_id, systolic, diastolic, pulse, signal_quality, source, is_experimental, notes, is_simulated) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *', [x.patient_id, x.device_id || null, x.systolic, x.diastolic, x.pulse ?? null, x.signal_quality ?? null, x.source, !!x.is_experimental, x.notes || null, !!x.is_simulated]);
  return r.rows[0];
}

export async function listBp(patientId, limit = 100) {
  if (memoryMode) return mem.bp.filter((r) => r.patient_id === patientId).slice(-limit).reverse();
  return (await pool.query('select * from hospital_bp_readings where patient_id = $1 order by measured_at desc limit $2', [patientId, limit])).rows;
}

export async function insertMood(x) {
  if (memoryMode) {
    const row = { id: mem.seq++, ...x, is_experimental: true, measured_at: new Date().toISOString() };
    mem.moods.push(row);
    return row;
  }
  const r = await pool.query('insert into hospital_mood_readings (patient_id, device_id, category, confidence, source, guardian_consent_verified, is_experimental, is_simulated) values ($1,$2,$3,$4,$5,$6,true,$7) returning *', [x.patient_id, x.device_id || null, x.category, x.confidence ?? null, x.source || 'mlkit_on_device', !!x.guardian_consent_verified, !!x.is_simulated]);
  return r.rows[0];
}

export async function listMoods(patientId, limit = 100) {
  if (memoryMode) return mem.moods.filter((r) => r.patient_id === patientId).slice(-limit).reverse();
  return (await pool.query('select * from hospital_mood_readings where patient_id = $1 order by measured_at desc limit $2', [patientId, limit])).rows;
}

export async function logAudit(actor_type, actor_id, patient_id, action, detail = {}) {
  if (memoryMode) { mem.audit.push({ id: mem.seq++, actor_type, actor_id, patient_id, action, detail, created_at: new Date().toISOString() }); return; }
  await pool.query('insert into hospital_audit_logs (actor_type, actor_id, patient_id, action, detail) values ($1,$2,$3,$4,$5)', [actor_type, actor_id, patient_id, action, JSON.stringify(detail)]);
}

export async function listAudit(limit = 150) {
  if (memoryMode) return mem.audit.slice(-limit).reverse();
  return (await pool.query('select * from hospital_audit_logs order by created_at desc limit $1', [limit])).rows;
}
