// Pulso Hospital Monitoring - data layer
// Postgres in production; isolated in-memory store when DATABASE_URL is absent (local dev only).
// v2: staff accounts + tokens, tablet self-registration + assignment (pairing codes removed).
import pg from 'pg';
import crypto from 'crypto';

const { Pool } = pg;

export const memoryMode = !process.env.DATABASE_URL;
let pool = null;
if (!memoryMode) {
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 30000,
  });
}
export function getPool() { return pool; }

const mem = {
  patients: new Map(),
  devices: new Map(),
  readings: [],
  bp: [],
  staffUsers: new Map(),
  staffTokens: new Map(),
  seq: 1,
};
const memId = (p) => p + '-' + crypto.randomUUID();

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function deviceRow(d) {
  const { token_hash, ...rest } = d;
  return rest;
}

// ---- patients ----
export async function nextPatientCode() {
  if (memoryMode) {
    let max = 1000;
    for (const p of mem.patients.values()) {
      const m = /^PID-(\d+)$/.exec(p.patient_code || '');
      if (m) max = Math.max(max, Number(m[1]));
    }
    return 'PID-' + (max + 1);
  }
  const r = await pool.query(
    "select coalesce(max(substring(patient_code from 5)::int), 1000) + 1 as next from patients where patient_code ~ '^PID-[0-9]+$'");
  return 'PID-' + (r.rows[0].next || 1001);
}

export async function createPatient({ display_name, patient_code, room, age, notes }) {
  const code = patient_code && patient_code.trim() ? patient_code.trim().slice(0, 24) : await nextPatientCode();
  if (memoryMode) {
    for (const p of mem.patients.values()) {
      if (p.patient_code && p.patient_code === code) { const e = new Error('duplicate patient_code'); e.code = '23505'; throw e; }
    }
    const p = { id: memId('pat'), display_name, patient_code: code, room: room || null, age: age || null, notes: notes || null, created_at: new Date().toISOString() };
    mem.patients.set(p.id, p);
    return p;
  }
  const r = await pool.query(
    'insert into patients (display_name, patient_code, room, age, notes) values ($1,$2,$3,$4,$5) returning *',
    [display_name, code, room || null, age || null, notes || null]);
  return r.rows[0];
}

export async function getPatient(id) {
  if (memoryMode) return mem.patients.get(id) || null;
  const r = await pool.query('select * from patients where id = $1', [id]);
  return r.rows[0] || null;
}

export async function updatePatient(id, fields) {
  if (memoryMode) {
    const p = mem.patients.get(id);
    if (!p) return null;
    Object.assign(p, fields);
    return p;
  }
  const keys = Object.keys(fields);
  if (!keys.length) return getPatient(id);
  const sets = keys.map((k, i) => `${k} = $${i + 2}`);
  const r = await pool.query(
    `update patients set ${sets.join(', ')} where id = $1 returning *`,
    [id, ...keys.map((k) => fields[k])]);
  return r.rows[0] || null;
}

export async function deletePatient(id) {
  if (memoryMode) return mem.patients.delete(id);
  const r = await pool.query('delete from patients where id = $1 returning id', [id]);
  return r.rowCount > 0;
}

export async function listPatients() {
  if (memoryMode) return [...mem.patients.values()].sort((a, b) => a.created_at < b.created_at ? -1 : 1);
  const r = await pool.query('select * from patients order by created_at asc');
  return r.rows;
}

// ---- staff accounts ----
export async function createStaffUser({ name, email, password, role }) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  const password_hash = salt + ':' + hash;
  if (memoryMode) {
    const u = { id: memId('staff'), name, email: email.toLowerCase(), role: role === 'admin' ? 'admin' : 'staff', password_hash, created_at: new Date().toISOString() };
    mem.staffUsers.set(u.id, u);
    return { id: u.id, name: u.name, email: u.email, role: u.role, created_at: u.created_at };
  }
  const r = await pool.query(
    'insert into staff_users (name, email, password_hash, role) values ($1,$2,$3,$4) returning id, name, email, role, created_at',
    [name, email.toLowerCase(), password_hash, role === 'admin' ? 'admin' : 'staff']);
  return r.rows[0];
}

export async function getStaffByEmail(email) {
  if (memoryMode) {
    for (const u of mem.staffUsers.values()) if (u.email === String(email).toLowerCase()) return u;
    return null;
  }
  const r = await pool.query('select * from staff_users where email = $1', [String(email).toLowerCase()]);
  return r.rows[0] || null;
}

export async function listStaffUsers() {
  if (memoryMode) return [...mem.staffUsers.values()].map(({ password_hash, ...u }) => u).sort((a, b) => a.created_at < b.created_at ? -1 : 1);
  const r = await pool.query('select id, name, email, role, created_at from staff_users order by created_at asc');
  return r.rows;
}

export async function deleteStaffUser(id) {
  if (memoryMode) {
    const had = mem.staffUsers.delete(id);
    for (const [t, tok] of mem.staffTokens) if (tok.user_id === id) mem.staffTokens.delete(t);
    return had;
  }
  await pool.query('delete from staff_tokens where user_id = $1', [id]);
  const r = await pool.query('delete from staff_users where id = $1 returning id', [id]);
  return r.rowCount > 0;
}

export function verifyStaffPassword(user, password) {
  try {
    const [salt, hash] = String(user.password_hash).split(':');
    const test = crypto.scryptSync(password, salt, 64);
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), test);
  } catch { return false; }
}

export async function createStaffToken(userId, days = 30) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + days * 86400 * 1000);
  if (memoryMode) {
    mem.staffTokens.set(sha256(token), { user_id: userId, token_hash: sha256(token), expires_at: expires.toISOString(), created_at: new Date().toISOString() });
    return { token, expires_at: expires.toISOString() };
  }
  await pool.query('insert into staff_tokens (user_id, token_hash, expires_at) values ($1,$2,$3)', [userId, sha256(token), expires]);
  return { token, expires_at: expires.toISOString() };
}

export async function getStaffByTokenHash(tokenHash) {
  const now = new Date();
  if (memoryMode) {
    const tok = mem.staffTokens.get(tokenHash);
    if (!tok || new Date(tok.expires_at) < now) return null;
    const u = mem.staffUsers.get(tok.user_id);
    return u ? { id: u.id, name: u.name, email: u.email, role: u.role } : null;
  }
  const r = await pool.query(
    `select u.id, u.name, u.email, u.role from staff_tokens t join staff_users u on u.id = t.user_id
     where t.token_hash = $1 and t.expires_at > now()`, [tokenHash]);
  return r.rows[0] || null;
}

export async function deleteStaffToken(tokenHash) {
  if (memoryMode) return mem.staffTokens.delete(tokenHash);
  const r = await pool.query('delete from staff_tokens where token_hash = $1 returning id', [tokenHash]);
  return r.rowCount > 0;
}

// ---- devices: registered by staff, assigned to one patient at a time ----
export async function createDevice(label) {
  if (memoryMode) {
    const d = { id: memId('dev'), patient_id: null, label: label || null, token_hash: null, created_at: new Date().toISOString(), last_seen_at: null, assigned_at: null };
    mem.devices.set(d.id, d);
    return d;
  }
  const r = await pool.query(
    'insert into devices (patient_id, label) values (null, $1) returning *', [label || null]);
  return r.rows[0];
}

export async function setDeviceToken(deviceId, tokenHash) {
  if (memoryMode) {
    const d = mem.devices.get(deviceId);
    if (!d) return null;
    d.token_hash = tokenHash;
    return d;
  }
  const r = await pool.query('update devices set token_hash = $2 where id = $1 returning *', [deviceId, tokenHash]);
  return r.rows[0] || null;
}

export async function getDeviceByTokenHash(tokenHash) {
  if (memoryMode) {
    for (const d of mem.devices.values()) if (d.token_hash === tokenHash) return d;
    return null;
  }
  const r = await pool.query('select * from devices where token_hash = $1', [tokenHash]);
  return r.rows[0] || null;
}

/** Assign device -> patient. A device monitors exactly one patient; the patient's
 *  previous device (if any) is unassigned. Returns { device, displaced } */
export async function assignDevice(deviceId, patientId) {
  const displaced = await listDevices(patientId).then((devs) => devs.find((d) => d.id !== deviceId) || null);
  if (displaced) await unassignDevice(displaced.id, false);
  const at = new Date().toISOString();
  if (memoryMode) {
    const d = mem.devices.get(deviceId);
    if (!d) return null;
    d.patient_id = patientId;
    d.assigned_at = at;
    return { device: deviceRow(d), displaced: displaced ? displaced.id : null };
  }
  const r = await pool.query('update devices set patient_id = $2, assigned_at = $3 where id = $1 returning *', [deviceId, patientId, at]);
  if (!r.rows[0]) return null;
  return { device: r.rows[0], displaced: displaced ? displaced.id : null };
}

export async function unassignDevice(deviceId, clearToken = true) {
  if (memoryMode) {
    const d = mem.devices.get(deviceId);
    if (!d) return null;
    d.patient_id = null;
    d.assigned_at = null;
    if (clearToken) d.token_hash = null;
    return deviceRow(d);
  }
  const r = await pool.query(
    clearToken
      ? 'update devices set patient_id = null, assigned_at = null, token_hash = null where id = $1 returning *'
      : 'update devices set patient_id = null, assigned_at = null where id = $1 returning *',
    [deviceId]);
  return r.rows[0] || null;
}

export async function listDevices(patientId) {
  if (memoryMode) {
    return [...mem.devices.values()].filter((d) => d.patient_id === patientId).map(deviceRow);
  }
  const r = await pool.query('select id, patient_id, label, created_at, last_seen_at, assigned_at from devices where patient_id = $1 order by created_at asc', [patientId]);
  return r.rows;
}

export async function listAllDevices() {
  if (memoryMode) return [...mem.devices.values()].map(deviceRow);
  const r = await pool.query('select id, patient_id, label, created_at, last_seen_at, assigned_at from devices order by created_at asc');
  return r.rows;
}

export async function touchDevice(deviceId) {
  const now = new Date();
  if (memoryMode) {
    const d = mem.devices.get(deviceId);
    if (d) d.last_seen_at = now.toISOString();
    return;
  }
  await pool.query('update devices set last_seen_at = $2 where id = $1', [deviceId, now]);
}

export async function getDevice(deviceId) {
  if (memoryMode) {
    const d = mem.devices.get(deviceId);
    return d ? deviceRow(d) : null;
  }
  const r = await pool.query('select id, patient_id, label, created_at, last_seen_at, assigned_at from devices where id = $1', [deviceId]);
  return r.rows[0] || null;
}

// ---- readings ----
export async function insertReading(x) {
  if (memoryMode) {
    const row = { id: mem.seq++, patient_id: x.patient_id, device_id: x.device_id || null, measured_at: new Date().toISOString(), bpm: x.bpm, signal_quality: x.signal_quality ?? null, respiratory_rate: x.respiratory_rate ?? null, perfusion_index: x.perfusion_index ?? null, hrv_rmssd: x.hrv_rmssd ?? null, is_simulated: !!x.is_simulated };
    mem.readings.push(row);
    if (mem.readings.length > 20000) mem.readings.splice(0, mem.readings.length - 20000);
    return row;
  }
  const r = await pool.query(
    'insert into readings (patient_id, device_id, bpm, signal_quality, respiratory_rate, perfusion_index, hrv_rmssd, is_simulated) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *',
    [x.patient_id, x.device_id || null, x.bpm, x.signal_quality ?? null, x.respiratory_rate ?? null, x.perfusion_index ?? null, x.hrv_rmssd ?? null, !!x.is_simulated]);
  return r.rows[0];
}

export async function listReadings(patientId, { limit = 200, simulated } = {}) {
  const cap = Math.min(Math.max(limit, 1), 500);
  if (memoryMode) {
    let rows = mem.readings.filter((r) => r.patient_id === patientId);
    if (simulated === true) rows = rows.filter((r) => r.is_simulated);
    if (simulated === false) rows = rows.filter((r) => !r.is_simulated);
    return rows.slice(-cap).reverse();
  }
  let q = 'select * from readings where patient_id = $1';
  const params = [patientId];
  if (simulated === true) q += ' and is_simulated = true';
  if (simulated === false) q += ' and is_simulated = false';
  q += ` order by measured_at desc limit $${params.length + 1}`;
  params.push(cap);
  const r = await pool.query(q, params);
  return r.rows;
}

// ---- blood pressure ----
export async function insertBp(x) {
  if (memoryMode) {
    const row = { id: mem.seq++, patient_id: x.patient_id, device_id: x.device_id || null, systolic: x.systolic, diastolic: x.diastolic, pulse: x.pulse ?? null, source: x.source || 'manual', is_estimated: !!x.is_estimated, is_simulated: !!x.is_simulated, measured_at: new Date().toISOString() };
    mem.bp.push(row);
    return row;
  }
  const r = await pool.query(
    'insert into bp_readings (patient_id, device_id, systolic, diastolic, pulse, source, is_estimated, is_simulated) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *',
    [x.patient_id, x.device_id || null, x.systolic, x.diastolic, x.pulse ?? null, x.source || 'manual', !!x.is_estimated, !!x.is_simulated]);
  return r.rows[0];
}

export async function listBp(patientId, limit = 100) {
  const cap = Math.min(Math.max(limit, 1), 200);
  if (memoryMode) {
    return mem.bp.filter((r) => r.patient_id === patientId).slice(-cap).reverse();
  }
  const r = await pool.query('select * from bp_readings where patient_id = $1 order by measured_at desc limit $2', [patientId, cap]);
  return r.rows;
}

export async function adminStats() {
  if (memoryMode) {
    return { total_patients: mem.patients.size, total_devices: mem.devices.size, total_staff: mem.staffUsers.size, total_readings: mem.readings.length, total_bp: mem.bp.length };
  }
  const r = await pool.query('select (select count(*) from patients) as total_patients, (select count(*) from devices) as total_devices, (select count(*) from staff_users) as total_staff, (select count(*) from readings) as total_readings, (select count(*) from bp_readings) as total_bp');
  return r.rows[0];
}

export async function pruneOldReadings() {
  if (memoryMode) return;
  try { await pool.query("delete from readings where measured_at < now() - interval '14 days'"); await pool.query("delete from bp_readings where measured_at < now() - interval '90 days'"); await pool.query("delete from staff_tokens where expires_at < now()"); } catch { /* best effort */ }
}
