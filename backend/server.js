// Pulso Hospital Monitoring - API + realtime relay
// Doctor auth: Clerk session JWT (dev instance JWKS). Device auth: pairing-code issued device token (hashed at rest).
import express from 'express';
import http from 'http';
import crypto from 'crypto';
import { WebSocketServer } from 'ws';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import * as db from './db.js';

const CLERK_ISSUER = process.env.CLERK_ISSUER || 'https://giving-corgi-4819.clerk.accounts.dev';
const JWKS = createRemoteJWKSet(new URL(`${CLERK_ISSUER}/.well-known/jwks.json`));
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'vaneshlok04@gmail.com').toLowerCase();
const PORT = Number(process.env.PORT || 8080);
const DEVICE_OFFLINE_AFTER_MS = 45000;
const FRAME_MAX_BYTES = 500000;
const FRAME_MIN_INTERVAL_MS = 900;
const READING_MIN_INTERVAL_MS = 1200;
// Local-dev-only admin test bypass: never active when a database is configured.
const DEV_BYPASS = !process.env.DATABASE_URL && process.env.DEV_FAKE_CLERK === '1';

const ALLOWED_ORIGINS = new Set((process.env.ALLOWED_ORIGINS ||
  'https://shlok.is-a.dev,http://localhost:5173,http://localhost:8080,http://127.0.0.1:5173')
  .split(',').map((s) => s.trim()).filter(Boolean));

const app = express();
app.use(express.json({ limit: '1mb' }));
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const o = req.headers.origin;
  if (o && ALLOWED_ORIGINS.has(o)) {
    res.setHeader('Access-Control-Allow-Origin', o);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

// naive per-IP limiter for unauthenticated endpoints
const rateMap = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const arr = (rateMap.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) { arr.push(now); rateMap.set(key, arr); return false; }
  arr.push(now); rateMap.set(key, arr); return true;
}

// ---------- auth ----------
async function clerkAuth(token) {
  if (DEV_BYPASS && token === 'dev-admin') {
    return { userId: 'dev-admin', email: ADMIN_EMAIL, emailVerified: true };
  }
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, JWKS, { issuer: CLERK_ISSUER, clockTolerance: 30 });
    console.error('[auth-debug] claims:', JSON.stringify({ sub: payload.sub, email: payload.email, email_verified: payload.email_verified, keys: Object.keys(payload) }));
    const userId = typeof payload.sub === 'string' && payload.sub ? payload.sub : null;
    if (!userId) return null;
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : null;
    const emailVerified = payload.email_verified === true || payload.email_verified === 'true';
    return { userId, email, emailVerified };
  } catch {
    return null;
  }
}
function isAdmin(auth) {
  return !!auth && auth.emailVerified && auth.email === ADMIN_EMAIL;
}
async function requireAdmin(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : null;
  const auth = await clerkAuth(token);
  if (!auth) return res.status(401).json({ error: 'Unauthorized' });
  if (!isAdmin(auth)) return res.status(403).json({ error: 'Forbidden: admin access only' });
  req.auth = auth;
  next();
}
async function requireDevice(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : null;
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  const device = await db.getDeviceByTokenHash(db.sha256(token));
  if (!device) return res.status(401).json({ error: 'Unauthorized' });
  req.device = device;
  await db.touchDevice(device.id);
  deviceLastSeen.set(device.id, Date.now());
  next();
}

// ---------- presence ----------
const deviceSockets = new Map();
const deviceLastSeen = new Map();
const doctorSockets = new Set();
const lastFrameAt = new Map();
const lastReadingAt = new Map();
const latestReading = new Map(); // patientId -> reading row
let snapshotTimer = null;

function deviceOnline(deviceId) {
  const seen = deviceLastSeen.get(deviceId);
  return !!seen && Date.now() - seen < DEVICE_OFFLINE_AFTER_MS;
}

async function buildSnapshot() {
  const patients = await db.listPatients();
  const out = [];
  for (const p of patients) {
    const devices = await db.listDevices(p.id);
    const devOut = devices.map((d) => ({
      id: d.id, label: d.label, claimed: d.claimed !== false,
      online: d.claimed !== false && deviceOnline(d.id),
      last_seen_at: d.last_seen_at || null,
    }));
    const anyOnline = devOut.some((d) => d.online);
    const last = latestReading.get(p.id) || null;
    out.push({
      id: p.id, display_name: p.display_name, room: p.room, age: p.age, notes: p.notes,
      created_at: p.created_at,
      device_online: anyOnline,
      devices: devOut,
      last_reading: last ? { bpm: last.bpm, signal_quality: last.signal_quality, is_simulated: last.is_simulated, measured_at: last.measured_at } : null,
    });
  }
  return { type: 'snapshot', patients: out, server_time: new Date().toISOString() };
}

function broadcastToDoctors(msg) {
  const data = JSON.stringify(msg);
  for (const ws of [...doctorSockets]) {
    if (ws.readyState === 1) { try { ws.send(data); } catch { /* ignore */ } }
  }
}

function scheduleSnapshot() {
  if (snapshotTimer) return;
  snapshotTimer = setTimeout(async () => {
    snapshotTimer = null;
    if (doctorSockets.size) broadcastToDoctors(await buildSnapshot());
  }, 1500);
}

function broadcastDeviceStatus(device) {
  broadcastToDoctors({ type: 'device_status', device_id: device.id, patient_id: device.patient_id, online: deviceOnline(device.id), label: device.label });
}

// ---------- API ----------
app.get('/', (req, res) => { res.type('html').send(statusPage()); });
app.get('/status', (req, res) => { res.type('html').send(statusPage()); });
app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'pulso-hospital-api', memory_mode: db.memoryMode, time: new Date().toISOString() });
});

// --- doctor/admin (Clerk) ---
app.get('/api/admin/me', requireAdmin, (req, res) => {
  res.json({ admin: true, email: req.auth.email, user_id: req.auth.userId });
});
app.get('/api/admin/stats', requireAdmin, async (req, res) => {
  try { res.json(await db.adminStats()); } catch (e) { res.status(500).json({ error: 'db_error' }); }
});

app.get('/api/patients', requireAdmin, async (req, res) => {
  try {
    const patients = await db.listPatients();
    const out = [];
    for (const p of patients) {
      const devices = await db.listDevices(p.id);
      const devOut = devices.map((d) => ({ id: d.id, label: d.label, claimed: d.claimed !== false, online: d.claimed !== false && deviceOnline(d.id), last_seen_at: d.last_seen_at || null }));
      out.push({ ...p, devices: devOut, device_online: devOut.some((d) => d.online), last_reading: latestReading.get(p.id) || null });
    }
    res.json({ patients: out });
  } catch (e) { res.status(500).json({ error: 'db_error' }); }
});

app.post('/api/patients', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const name = typeof b.display_name === 'string' ? b.display_name.trim().slice(0, 80) : '';
    if (!name) return res.status(400).json({ error: 'display_name required' });
    const age = Number.isInteger(b.age) && b.age >= 0 && b.age <= 120 ? b.age : null;
    const room = typeof b.room === 'string' ? b.room.trim().slice(0, 40) : null;
    const notes = typeof b.notes === 'string' ? b.notes.trim().slice(0, 500) : null;
    const p = await db.createPatient({ display_name: name, room, age, notes });
    scheduleSnapshot();
    res.status(201).json({ patient: p });
  } catch (e) { res.status(500).json({ error: 'db_error' }); }
});

app.get('/api/patients/:id', requireAdmin, async (req, res) => {
  try {
    const p = await db.getPatient(req.params.id);
    if (!p) return res.status(404).json({ error: 'Not found' });
    const simulated = req.query.simulated === 'true' ? true : req.query.simulated === 'false' ? false : undefined;
    const readings = await db.listReadings(p.id, { limit: Number(req.query.readings_limit) || 200, simulated });
    const bp = await db.listBp(p.id, Number(req.query.bp_limit) || 100);
    const devices = await db.listDevices(p.id);
    res.json({
      patient: p,
      devices: devices.map((d) => ({ ...d, online: d.claimed !== false && deviceOnline(d.id) })),
      readings, bp,
    });
  } catch (e) { res.status(500).json({ error: 'db_error' }); }
});

app.patch('/api/patients/:id', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const fields = {};
    if (typeof b.display_name === 'string' && b.display_name.trim()) fields.display_name = b.display_name.trim().slice(0, 80);
    if (typeof b.room === 'string') fields.room = b.room.trim().slice(0, 40) || null;
    if (typeof b.notes === 'string') fields.notes = b.notes.trim().slice(0, 500) || null;
    if (Number.isInteger(b.age) && b.age >= 0 && b.age <= 120) fields.age = b.age;
    const p = await db.updatePatient(req.params.id, fields);
    if (!p) return res.status(404).json({ error: 'Not found' });
    scheduleSnapshot();
    res.json({ patient: p });
  } catch (e) { res.status(500).json({ error: 'db_error' }); }
});

app.delete('/api/patients/:id', requireAdmin, async (req, res) => {
  try {
    const ok = await db.deletePatient(req.params.id);
    if (!ok) return res.status(404).json({ error: 'Not found' });
    scheduleSnapshot();
    res.json({ deleted: true });
  } catch (e) { res.status(500).json({ error: 'db_error' }); }
});

app.post('/api/patients/:id/pairing-code', requireAdmin, async (req, res) => {
  try {
    const p = await db.getPatient(req.params.id);
    if (!p) return res.status(404).json({ error: 'Not found' });
    const label = typeof (req.body || {}).device_label === 'string' ? req.body.device_label.trim().slice(0, 60) : null;
    const out = await db.createPairingCode(p.id, label);
    res.status(201).json(out);
  } catch (e) { res.status(500).json({ error: 'db_error' }); }
});

// --- device (pairing-code -> device token) ---
app.post('/api/device/pair', async (req, res) => {
  const ip = req.socket.remoteAddress || 'unknown';
  if (!rateLimit('pair:' + ip, 10, 60000)) return res.status(429).json({ error: 'Too many attempts' });
  try {
    const b = req.body || {};
    const code = typeof b.code === 'string' ? b.code.trim() : '';
    if (!/^\d{6}$/.test(code)) return res.status(400).json({ error: '6-digit code required' });
    const label = typeof b.device_label === 'string' ? b.device_label.trim().slice(0, 60) : null;
    const device = await db.claimPairingCode(code, label);
    if (!device) return res.status(401).json({ error: 'Invalid or expired pairing code' });
    const token = crypto.randomBytes(24).toString('hex');
    await db.setDeviceToken(device.id, db.sha256(token));
    const patient = await db.getPatient(device.patient_id);
    deviceLastSeen.set(device.id, Date.now());
    scheduleSnapshot();
    res.json({
      device_token: token, device_id: device.id,
      patient_id: device.patient_id, patient_name: patient ? patient.display_name : null,
      server_time: new Date().toISOString(),
    });
  } catch (e) { res.status(500).json({ error: 'db_error' }); }
});

function cleanReading(x) {
  const bpm = typeof x.bpm === 'number' && x.bpm >= 20 && x.bpm <= 250 ? Math.round(x.bpm * 10) / 10 : null;
  if (bpm === null) return null;
  const sq = Number.isFinite(x.signal_quality) ? Math.max(0, Math.min(100, Math.round(x.signal_quality))) : null;
  const rr = Number.isFinite(x.respiratory_rate) && x.respiratory_rate >= 2 && x.respiratory_rate <= 60 ? Math.round(x.respiratory_rate * 10) / 10 : null;
  const pi = Number.isFinite(x.perfusion_index) && x.perfusion_index >= 0 && x.perfusion_index <= 100 ? Math.round(x.perfusion_index * 100) / 100 : null;
  const hrv = Number.isFinite(x.hrv_rmssd) && x.hrv_rmssd >= 0 && x.hrv_rmssd <= 500 ? Math.round(x.hrv_rmssd * 10) / 10 : null;
  return { bpm, signal_quality: sq, respiratory_rate: rr, perfusion_index: pi, hrv_rmssd: hrv, is_simulated: x.is_simulated === true };
}

async function ingestReading(device, x) {
  const cleaned = cleanReading(x);
  if (!cleaned) return null;
  const row = await db.insertReading({ ...cleaned, patient_id: device.patient_id, device_id: device.id });
  latestReading.set(device.patient_id, row);
  broadcastToDoctors({ type: 'reading', patient_id: device.patient_id, device_id: device.id, ...row });
  scheduleSnapshot();
  return row;
}

app.post('/api/device/readings', requireDevice, async (req, res) => {
  try {
    const b = req.body || {};
    const arr = Array.isArray(b.readings) ? b.readings.slice(0, 50) : [];
    const out = [];
    for (const x of arr) {
      const row = await ingestReading(req.device, x);
      if (row) out.push(row);
    }
    res.json({ accepted: out.length });
  } catch (e) { res.status(500).json({ error: 'db_error' }); }
});

app.post('/api/device/heartbeat', requireDevice, (req, res) => {
  broadcastDeviceStatus(req.device);
  scheduleSnapshot();
  res.json({ ok: true, server_time: new Date().toISOString() });
});

app.post('/api/device/bp', requireDevice, async (req, res) => {
  try {
    const b = req.body || {};
    const s = Number.isInteger(b.systolic) && b.systolic >= 40 && b.systolic <= 300 ? b.systolic : null;
    const d = Number.isInteger(b.diastolic) && b.diastolic >= 20 && b.diastolic <= 250 ? b.diastolic : null;
    if (s === null || d === null) return res.status(400).json({ error: 'systolic and diastolic required' });
    const pulse = Number.isInteger(b.pulse) && b.pulse >= 20 && b.pulse <= 250 ? b.pulse : null;
    const source = b.source === 'device' ? 'device' : 'manual';
    const row = await db.insertBp({ patient_id: req.device.patient_id, device_id: req.device.id, systolic: s, diastolic: d, pulse, source, is_simulated: b.is_simulated === true });
    broadcastToDoctors({ type: 'bp', patient_id: req.device.patient_id, device_id: req.device.id, ...row });
    res.status(201).json(row);
  } catch (e) { res.status(500).json({ error: 'db_error' }); }
});

// admin manual BP entry (nurse station)
app.post('/api/patients/:id/bp', requireAdmin, async (req, res) => {
  try {
    const p = await db.getPatient(req.params.id);
    if (!p) return res.status(404).json({ error: 'Not found' });
    const b = req.body || {};
    const s = Number.isInteger(b.systolic) && b.systolic >= 40 && b.systolic <= 300 ? b.systolic : null;
    const d = Number.isInteger(b.diastolic) && b.diastolic >= 20 && b.diastolic <= 250 ? b.diastolic : null;
    if (s === null || d === null) return res.status(400).json({ error: 'systolic and diastolic required' });
    const pulse = Number.isInteger(b.pulse) && b.pulse >= 20 && b.pulse <= 250 ? b.pulse : null;
    const row = await db.insertBp({ patient_id: p.id, systolic: s, diastolic: d, pulse, source: 'manual', is_simulated: false });
    broadcastToDoctors({ type: 'bp', patient_id: p.id, ...row });
    res.status(201).json(row);
  } catch (e) { res.status(500).json({ error: 'db_error' }); }
});

// ---------- WebSocket ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

function safeSend(ws, msg) { if (ws.readyState === 1) { try { ws.send(JSON.stringify(msg)); } catch { /* ignore */ } } }

server.on('upgrade', async (req, socket, head) => {
  const u = new URL(req.url, 'http://localhost');
  const isDevice = u.pathname === '/ws/device';
  const isDoctor = u.pathname === '/ws/doctor';
  if (!isDevice && !isDoctor) { socket.destroy(); return; }
  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin) && isDoctor) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return; }
  const token = u.searchParams.get('token') || '';
  if (isDevice) {
    const device = await db.getDeviceByTokenHash(db.sha256(token));
    if (!device) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.isDevice = true; ws.device = device;
      onDeviceSocket(ws);
    });
  } else {
    const auth = await clerkAuth(token);
    if (!auth || !isAdmin(auth)) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.isDevice = false;
      onDoctorSocket(ws);
    });
  }
});

function onDeviceSocket(ws) {
  const device = ws.device;
  ws.isAlive = true;
  ws.lastFrame = 0;
  ws.lastReading = 0;
  if (!deviceSockets.has(device.id)) deviceSockets.set(device.id, new Set());
  deviceSockets.get(device.id).add(ws);
  deviceLastSeen.set(device.id, Date.now());
  broadcastDeviceStatus(device);
  scheduleSnapshot();
  safeSend(ws, { type: 'hello', device_id: device.id, patient_id: device.patient_id, reading_interval_ms: 3000, frame_interval_ms: 1200 });
  ws.on('pong', () => { ws.isAlive = true; deviceLastSeen.set(device.id, Date.now()); });
  ws.on('message', async (raw) => {
    deviceLastSeen.set(device.id, Date.now());
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === 'heartbeat') {
      broadcastDeviceStatus(device); scheduleSnapshot(); safeSend(ws, { type: 'ack' });
    } else if (msg.type === 'reading') {
      const now = Date.now();
      if (now - (ws.lastReading || 0) < READING_MIN_INTERVAL_MS) { safeSend(ws, { type: 'ack', throttled: true }); return; }
      ws.lastReading = now;
      try { await ingestReading(device, msg); safeSend(ws, { type: 'ack' }); } catch { safeSend(ws, { type: 'error', error: 'store_failed' }); }
    } else if (msg.type === 'frame') {
      const now = Date.now();
      if (now - (ws.lastFrame || 0) < FRAME_MIN_INTERVAL_MS) return;
      const b64 = typeof msg.jpeg_b64 === 'string' ? msg.jpeg_b64 : '';
      if (!b64 || b64.length > FRAME_MAX_BYTES) return;
      try {
        const head = Buffer.from(b64.slice(0, 8), 'base64');
        if (!(head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)) return;
      } catch { return; }
      ws.lastFrame = now;
      broadcastToDoctors({ type: 'frame', patient_id: device.patient_id, device_id: device.id, camera: msg.camera === 'front' ? 'front' : 'rear', jpeg_b64: b64, ts: new Date().toISOString() });
    } else if (msg.type === 'camera_state') {
      broadcastToDoctors({ type: 'camera_state', patient_id: device.patient_id, device_id: device.id, camera: msg.camera === 'front' ? 'front' : 'rear', streaming: msg.streaming === true });
    }
  });
  ws.on('close', () => {
    const set = deviceSockets.get(device.id);
    if (set) { set.delete(ws); if (!set.size) deviceSockets.delete(device.id); }
    scheduleSnapshot();
  });
}

function onDoctorSocket(ws) {
  doctorSockets.add(ws);
  ws.isAlive = true;
  buildSnapshot().then((snap) => safeSend(ws, snap));
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === 'ping') safeSend(ws, { type: 'pong', server_time: new Date().toISOString() });
  });
  ws.on('close', () => doctorSockets.delete(ws));
  ws.on('error', () => doctorSockets.delete(ws));
}

// presence sweep
setInterval(() => {
  const now = Date.now();
  for (const [id, set] of deviceSockets) {
    const alive = [...set].some((ws) => ws.readyState === 1 && ws.isAlive !== false);
    if (alive) for (const ws of set) if (ws.readyState === 1) { ws.isAlive = false; try { ws.ping(); } catch { /* ignore */ } }
    const seen = deviceLastSeen.get(id) || 0;
    if (!alive && now - seen >= DEVICE_OFFLINE_AFTER_MS) {
      deviceSockets.delete(id);
      // broadcast offline for this device
      for (const ws of doctorSockets) safeSend(ws, { type: 'device_status', device_id: id, online: false });
      scheduleSnapshot();
    }
  }
  if (doctorSockets.size) {
    for (const ws of [...doctorSockets]) {
      if (ws.readyState !== 1) { doctorSockets.delete(ws); continue; }
      if (ws.isAlive === false) { try { ws.terminate(); } catch { /* ignore */ } doctorSockets.delete(ws); continue; }
      ws.isAlive = false; try { ws.ping(); } catch { /* ignore */ }
    }
  }
}, 15000);

// periodic prune + snapshot refresh
setInterval(() => { db.pruneOldReadings(); }, 6 * 60 * 60 * 1000);
setInterval(async () => {
  if (!doctorSockets.size) return;
  try { broadcastToDoctors(await buildSnapshot()); } catch { /* ignore */ }
}, 20000);

function statusPage() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Pulso Hospital API</title>
<style>body{font-family:system-ui,sans-serif;background:#f6f8fb;color:#0f2e5c;max-width:640px;margin:48px auto;padding:0 24px}
h1{font-size:22px} code{background:#e8eef7;padding:2px 6px;border-radius:4px} .ok{color:#0a7d6c;font-weight:600}</style></head>
<body><h1>Pulso Hospital Monitoring API</h1>
<p class="ok">Service is up.</p>
<p>Endpoints: <code>/api/health</code>, doctor panel connects over <code>/ws/doctor</code>, tablet devices over <code>/ws/device</code>.</p>
<p>Memory mode: <code>${db.memoryMode}</code></p></body></html>`;
}

// local dev seed (memory mode + dev bypass only)
if (DEV_BYPASS) {
  (async () => {
    const p = await db.createPatient({ display_name: 'TEST PATIENT (simulated)', room: 'W-101', age: 45, notes: 'Dev seed - simulated data only' });
    const code = await db.createPairingCode(p.id, 'dev-tablet');
    console.log(`DEV_SEED patient=${p.id} pairing_code=${code.code} expires=${code.expires_at}`);
  })();
}

server.listen(PORT, () => {
  console.log(`pulso-hospital-api listening on ${PORT} memory_mode=${db.memoryMode} dev_bypass=${DEV_BYPASS}`);
});
