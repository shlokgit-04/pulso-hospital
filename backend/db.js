// Pulso Hospital Monitoring - data layer
// Postgres in production; isolated in-memory store when DATABASE_URL is absent (local dev only).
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
  seq: 1,
};
const memId = (p) => p + '-' + crypto.randomUUID();

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function patientRow(p) {
  return p; // already plain object
}
function deviceRow(d) {
  const { token_hash, ...rest } = d;
  return rest;
}

// ---- patients ----
export async function createPatient({ display_name, room, age, notes }) {
  if (memoryMode) {
    const p = { id: memId('pat'), display_name, room: room || null, age: age || null, notes: notes || null, created_at: new Date().toISOString() };
    mem.patients.set(p.id, p);
    return p;
  }
  const r = await pool.query(
    'insert into patients (display_name, room, age, notes) values ($1,$2,$3,$4) returning *',
    [display_name, room || null, age || null, notes || null]);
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

// ---- devices / pairing ----
export async function createPairingCode(patientId, label) {
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const expires = new Date(Date.now() + 15 * 60 * 1000);
  if (memoryMode) {
    const d = { id: memId('dev'), patient_id: patientId, label: label || null, token_hash: null, pairing_code: code, pairing_expires_at: expires.toISOString(), claimed: false, created_at: new Date().toISOString(), last_seen_at: null };
    mem.devices.set(d.id, d);
    return { id: d.id, code, expires_at: expires.toISOString() };
  }
  const r = await pool.query(
    'insert into devices (patient_id, label, pairing_code, pairing_expires_at) values ($1,$2,$3,$4) returning id, pairing_code, pairing_expires_at',
    [patientId, label || null, code, expires]);
  const row = r.rows[0];
  return { id: row.id, code: row.pairing_code, expires_at: row.pairing_expires_at };
}

export async function claimPairingCode(code, deviceLabel) {
  const now = new Date();
  if (memoryMode) {
    for (const d of mem.devices.values()) {
      if (d.pairing_code === code && !d.claimed && d.pairing_expires_at && new Date(d.pairing_expires_at) > now) {
        d.claimed = true;
        if (deviceLabel) d.label = deviceLabel;
        return d;
      }
    }
    return null;
  }
  const r = await pool.query(
    'update devices set claimed = true, label = coalesce($2, label) where pairing_code = $1 and claimed = false and pairing_expires_at > now() returning *',
    [code, deviceLabel || null]);
  return r.rows[0] || null;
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

export async function listDevices(patientId) {
  if (memoryMode) {
    return [...mem.devices.values()].filter((d) => d.patient_id === patientId).map(deviceRow);
  }
  const r = await pool.query('select id, patient_id, label, claimed, created_at, last_seen_at from devices where patient_id = $1 order by created_at asc', [patientId]);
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
  const r = await pool.query('select id, patient_id, label, claimed, created_at, last_seen_at from devices where id = $1', [deviceId]);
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
    const row = { id: mem.seq++, patient_id: x.patient_id, device_id: x.device_id || null, systolic: x.systolic, diastolic: x.diastolic, pulse: x.pulse ?? null, source: x.source || 'manual', is_simulated: !!x.is_simulated, measured_at: new Date().toISOString() };
    mem.bp.push(row);
    return row;
  }
  const r = await pool.query(
    'insert into bp_readings (patient_id, device_id, systolic, diastolic, pulse, source, is_simulated) values ($1,$2,$3,$4,$5,$6,$7) returning *',
    [x.patient_id, x.device_id || null, x.systolic, x.diastolic, x.pulse ?? null, x.source || 'manual', !!x.is_simulated]);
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
    return { total_patients: mem.patients.size, total_devices: mem.devices.size, total_readings: mem.readings.length, total_bp: mem.bp.length };
  }
  const r = await pool.query('select (select count(*) from patients) as total_patients, (select count(*) from devices) as total_devices, (select count(*) from readings) as total_readings, (select count(*) from bp_readings) as total_bp');
  return r.rows[0];
}

export async function pruneOldReadings() {
  if (memoryMode) return;
  try { await pool.query("delete from readings where measured_at < now() - interval '14 days'"); await pool.query("delete from bp_readings where measured_at < now() - interval '90 days'"); } catch { /* best effort */ }
}
