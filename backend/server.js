// Pulso Hospital Edition - self-hosted Node.js API + WebRTC Signaling WebSocket Relay
// Zero nurse system. Zero pairing codes. Patient auth (username + password/PIN) + Clerk admin (shlokvane04@gmail.com only).
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { WebSocketServer } from 'ws';
import * as db from './db.js';

const CLERK_ISSUER = process.env.CLERK_ISSUER || 'https://giving-corgi-4819.clerk.accounts.dev';
const JWKS = createRemoteJWKSet(new URL(`${CLERK_ISSUER}/.well-known/jwks.json`));
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'shlokvane04@gmail.com').toLowerCase();
const PORT = Number(process.env.PORT || 8080);
const DEV_BYPASS = !process.env.DATABASE_URL && process.env.DEV_FAKE_CLERK === '1';

const app = express();
app.use(express.json({ limit: '1mb' }));
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const o = req.headers.origin;
  if (o) {
    res.setHeader('Access-Control-Allow-Origin', o);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

const deviceSockets = new Map(); // patientId -> Set<ws>
const doctorSockets = new Set();

const send = (ws, msg) => { if (ws.readyState === 1) try { ws.send(JSON.stringify(msg)); } catch {} };
const broadcastDoctors = (msg) => { for (const ws of doctorSockets) send(ws, msg); };
const sendToPatient = (pid, msg) => { let n = 0; for (const ws of deviceSockets.get(pid) || []) { send(ws, msg); n++; } return n; };

async function authAdmin(token) {
  if (DEV_BYPASS && token === 'dev-admin') return { userId: 'dev-admin', email: ADMIN_EMAIL, emailVerified: true };
  if (!token || token.startsWith('pst_')) return null;
  try {
    const { payload } = await jwtVerify(token, JWKS, { issuer: CLERK_ISSUER, clockTolerance: 30 });
    return {
      userId: typeof payload.sub === 'string' ? payload.sub : null,
      email: typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : null,
      emailVerified: payload.email_verified === true || payload.email_verified === 'true',
    };
  } catch { return null; }
}
const isAdmin = (a) => !!a && a.userId && a.emailVerified && a.email === ADMIN_EMAIL;

const bearer = (req) => { const h = req.headers.authorization || ''; return h.startsWith('Bearer ') ? h.slice(7).trim() : null; };
async function requireAdmin(req, res, next) {
  const a = await authAdmin(bearer(req));
  if (!a) return res.status(401).json({ error: 'Unauthorized' });
  if (!isAdmin(a)) return res.status(403).json({ error: 'Forbidden' });
  req.auth = a; next();
}
async function requirePatient(req, res, next) {
  const ps = await db.resolveSession(bearer(req));
  if (!ps) return res.status(401).json({ error: 'Unauthorized' });
  req.ps = ps; next();
}

app.get('/api/health', (_, res) => res.json({ ok: true, service: 'pulso-hospital-api', memory_mode: db.memoryMode, architecture: 'patient+doctor (no nurse/pairing)' }));

app.post('/api/auth/register', async (req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim().toLowerCase();
  const full_name = String(b.full_name || '').trim();
  const pw = String(b.password_or_pin || '');
  const age = Number(b.age);
  const gender = String(b.gender || '').trim().toLowerCase();
  if (!full_name || !/^[a-z0-9._-]{3,40}$/.test(username) || pw.length < 4 || !Number.isInteger(age) || age < 0 || age > 120) {
    return res.status(400).json({ error: 'Invalid registration fields' });
  }
  if (await db.findPatientByUsername(username)) return res.status(409).json({ error: 'Username taken' });
  const patient = await db.createPatient({ username, password_hash: db.hashPassword(pw), full_name, age, gender: ['male', 'female', 'non_binary', 'prefer_not_to_say'].includes(gender) ? gender : 'prefer_not_to_say', room: b.room });
  const device = await db.upsertDevice(patient.id, String(b.device_key || `dev-${crypto.randomUUID()}`), b);
  const token = 'pst_' + crypto.randomBytes(32).toString('hex');
  await db.createSession(patient.id, device.id, token);
  await db.logAudit('patient', patient.id, patient.id, 'patient.register', { username });
  res.status(201).json({ token, patient, device, consents: {} });
});

app.post('/api/auth/login', async (req, res) => {
  const b = req.body || {};
  const p = await db.findPatientByUsername(String(b.username || '').trim().toLowerCase());
  if (!p || !db.verifyPassword(String(b.password_or_pin || ''), p.password_hash)) return res.status(401).json({ error: 'Invalid credentials' });
  const device = await db.upsertDevice(p.id, String(b.device_key || `dev-${crypto.randomUUID()}`), b);
  const token = 'pst_' + crypto.randomBytes(32).toString('hex');
  await db.createSession(p.id, device.id, token);
  const { password_hash, ...patient } = p;
  await db.logAudit('patient', p.id, p.id, 'patient.login');
  res.json({ token, patient, device, consents: await db.getLatestConsents(p.id) });
});

app.post('/api/auth/logout', requirePatient, async (req, res) => {
  await db.revokeSession(req.ps.session.id);
  res.json({ ok: true });
});

app.get('/api/patient/me', requirePatient, async (req, res) => res.json({ patient: req.ps.patient, device: req.ps.device, consents: await db.getLatestConsents(req.ps.patient.id) }));
app.get('/api/device/me', requirePatient, async (req, res) => res.json({ patient: req.ps.patient, device: req.ps.device, consents: await db.getLatestConsents(req.ps.patient.id) }));

app.post('/api/patient/consent', requirePatient, async (req, res) => {
  const b = req.body || {};
  if (req.ps.patient.is_minor && b.consent_type === 'mood_detection_child' && b.granted === true && !b.granted_by_name) {
    return res.status(400).json({ error: 'Guardian name required for minors' });
  }
  const consent = await db.insertConsent({ patient_id: req.ps.patient.id, consent_type: b.consent_type, granted: b.granted === true, granted_by_name: b.granted_by_name, relationship: b.relationship || 'self' });
  await db.logAudit('patient', req.ps.patient.id, req.ps.patient.id, 'patient.consent', { consent_type: b.consent_type, granted: consent.granted });
  res.status(201).json({ consent, consents: await db.getLatestConsents(req.ps.patient.id) });
});

app.post('/api/device/readings', requirePatient, async (req, res) => {
  const items = Array.isArray(req.body?.readings) ? req.body.readings.slice(0, 50) : [req.body || {}];
  let accepted = 0;
  for (const r of items) {
    if (typeof r.bpm !== 'number' || r.bpm < 20 || r.bpm > 250) continue;
    const row = await db.insertReading({ ...r, patient_id: req.ps.patient.id, device_id: req.ps.device.id });
    broadcastDoctors({ type: 'reading', ...row });
    accepted++;
  }
  res.status(201).json({ accepted });
});

app.post('/api/device/bp', requirePatient, async (req, res) => {
  const b = req.body || {};
  const src = ['experimental_optical', 'bluetooth_cuff', 'manual_cuff'].includes(b.source) ? b.source : 'experimental_optical';
  const row = await db.insertBp({ patient_id: req.ps.patient.id, device_id: req.ps.device.id, systolic: b.systolic, diastolic: b.diastolic, pulse: b.pulse, signal_quality: b.signal_quality, source: src, is_experimental: src === 'experimental_optical', is_simulated: !!b.is_simulated });
  broadcastDoctors({ type: 'bp', ...row });
  res.status(201).json(row);
});

app.post('/api/device/mood', requirePatient, async (req, res) => {
  const b = req.body || {};
  if (!['happy', 'sad', 'neutral', 'angry', 'surprised'].includes(b.category)) return res.status(400).json({ error: 'Invalid mood category' });
  const consents = await db.getLatestConsents(req.ps.patient.id);
  const ok = consents.mood_detection_child?.granted === true;
  if (req.ps.patient.is_minor && !ok) return res.status(403).json({ error: 'Guardian consent required for minor mood classification' });
  const row = await db.insertMood({ patient_id: req.ps.patient.id, device_id: req.ps.device.id, category: b.category, confidence: b.confidence, guardian_consent_verified: ok, is_simulated: !!b.is_simulated });
  broadcastDoctors({ type: 'mood', ...row });
  res.status(201).json(row);
});

app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ admin: true, email: req.auth.email }));
app.get('/api/admin/audit', requireAdmin, async (_, res) => res.json({ logs: await db.listAudit() }));
app.get('/api/patients', requireAdmin, async (_, res) => {
  const patients = await db.listPatients();
  const out = await Promise.all(patients.map(async (p) => ({ ...p, devices: await db.listDevices(p.id), device_online: (deviceSockets.get(p.id)?.size || 0) > 0 })));
  res.json({ patients: out });
});
app.get('/api/patients/:id', requireAdmin, async (req, res) => {
  const patient = await db.getPatient(req.params.id);
  if (!patient) return res.status(404).json({ error: 'Not found' });
  res.json({ patient, devices: await db.listDevices(patient.id), consents: await db.getLatestConsents(patient.id), readings: await db.listReadings(patient.id), bp: await db.listBp(patient.id), moods: await db.listMoods(patient.id) });
});
app.post('/api/patients/:id/camera', requireAdmin, async (req, res) => {
  const cam = req.body?.camera === 'front' ? 'front' : 'rear';
  await db.logAudit('admin', req.auth.userId, req.params.id, 'camera.switch_requested', { camera: cam });
  const delivered = sendToPatient(req.params.id, { type: 'camera_switch', camera: cam, request_id: crypto.randomUUID() });
  res.json({ ok: true, camera: cam, delivered });
});

app.post('/api/patients/:id/restore', requireAdmin, async (req, res) => {
  const patient = await db.getPatient(req.params.id);
  if (!patient) return res.status(404).json({ error: 'Not found' });
  await db.logAudit('admin', req.auth.userId, req.params.id, 'monitoring.restored_by_doctor');
  res.json({ restored: true, last_revoked_by: 'doctor' });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

server.on('upgrade', async (req, socket, head) => {
  const u = new URL(req.url, 'http://localhost');
  const tok = u.searchParams.get('token') || '';
  if (u.pathname === '/ws/device') {
    const ps = await db.resolveSession(tok);
    if (!ps) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const pid = ps.patient.id;
      if (!deviceSockets.has(pid)) deviceSockets.set(pid, new Set());
      deviceSockets.get(pid).add(ws);
      send(ws, { type: 'hello', patient_id: pid, device_id: ps.device.id });
      broadcastDoctors({ type: 'device_status', patient_id: pid, device_id: ps.device.id, online: true });
      ws.on('message', (raw) => {
        let m; try { m = JSON.parse(raw.toString()); } catch { return; }
        broadcastDoctors({ ...m, patient_id: pid, device_id: ps.device.id });
      });
      ws.on('close', () => {
        const s = deviceSockets.get(pid);
        if (s) {
          s.delete(ws);
          if (!s.size) {
            deviceSockets.delete(pid);
            broadcastDoctors({ type: 'device_status', patient_id: pid, online: false });
          }
        }
      });
    });
  } else if (u.pathname === '/ws/doctor') {
    const a = await authAdmin(tok);
    if (!isAdmin(a)) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      doctorSockets.add(ws);
      send(ws, { type: 'presence_snapshot', online_patient_ids: [...deviceSockets.keys()] });
      ws.on('message', (raw) => {
        let m; try { m = JSON.parse(raw.toString()); } catch { return; }
        if (m.patient_id) sendToPatient(m.patient_id, m);
      });
      ws.on('close', () => doctorSockets.delete(ws));
    });
  } else socket.destroy();
});

server.listen(PORT, () => console.log(`pulso-hospital-api listening on ${PORT} memory_mode=${db.memoryMode}`));
