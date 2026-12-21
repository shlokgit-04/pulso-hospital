import { spawn } from 'child_process';
import WebSocket from 'ws';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = 'http://127.0.0.1:8099';
const ADMIN = { authorization: 'Bearer dev-admin' };
let pass = 0, fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${detail}`); }
}
async function j(path, opts = {}, tok) {
  const res = await fetch(BASE + path, {
    ...opts,
    headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}), ...(opts.headers || {}) },
  });
  let body = null;
  try { body = await res.json(); } catch { /* ignore */ }
  return { status: res.status, body };
}

const server = spawn(process.execPath, ['server.js'], {
  env: { ...process.env, PORT: '8099', DEV_FAKE_CLERK: '1' },
});
server.stdout.on('data', (d) => { if (d.toString().includes('listening')) server.emit('up'); });
server.stderr.on('data', (d) => console.error('[server]', d.toString().trim()));
await new Promise((r) => server.on('up', r));
await sleep(300);

// 1 health
let r = await j('/api/health');
check('health 200', r.status === 200 && r.body.ok === true);

// 2 staff management (admin)
r = await j('/api/staff', { method: 'POST', body: JSON.stringify({ name: 'Ward Nurse', email: 'nurse@test.local', password: 'secret123', role: 'staff' }) }, 'dev-admin');
check('staff create 201', r.status === 201, JSON.stringify(r.body));
const staffId = r.body && r.body.staff && r.body.staff.id;
r = await j('/api/staff', {}, 'dev-admin');
check('staff list has new nurse', r.status === 200 && r.body.staff.some((s) => s.email === 'nurse@test.local'));

// 3 bad login rejected
r = await j('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: 'nurse@test.local', password: 'wrong' }) });
check('bad login 401', r.status === 401);
r = await j('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: 'nurse@test.local', password: 'secret123' }) });
check('staff login 200', r.status === 200 && r.body.staff_token, JSON.stringify(r.body).slice(0, 80));
const staffTok = r.body.staff_token;
r = await j('/api/auth/me', {}, staffTok);
check('staff me', r.status === 200 && r.body.email === 'nurse@test.local');

// 4 create patient (admin) with patient id + bed
r = await j('/api/patients', { method: 'POST', body: JSON.stringify({ display_name: 'Rahul Kulkarni', room: 'W-204', age: 42 }) }, 'dev-admin');
check('patient create 201', r.status === 201);
const p1 = r.body.patient;
check('patient_code auto PID-', /^PID-\d+$/.test(p1.patient_code), p1.patient_code);
r = await j('/api/patients', { method: 'POST', body: JSON.stringify({ display_name: 'Meera Joshi', patient_code: 'PID-2001', room: 'W-207' }) }, 'dev-admin');
check('patient custom code', r.status === 201 && r.body.patient.patient_code === 'PID-2001');
const p2 = r.body.patient;
r = await j('/api/patients', { method: 'POST', body: JSON.stringify({ display_name: 'Dup', patient_code: 'PID-2001' }) }, 'dev-admin');
check('duplicate patient code 409', r.status === 409, JSON.stringify(r.body));

// 5 old pairing endpoints removed
r = await j(`/api/patients/${p1.id}/pairing-code`, { method: 'POST', body: JSON.stringify({}) }, 'dev-admin');
check('pairing-code endpoint gone (404)', r.status === 404);
r = await j('/api/device/pair', { method: 'POST', body: JSON.stringify({ code: '123456' }) });
check('device/pair endpoint gone (404)', r.status === 404);

// 6 staff patient list (limited view, has code + bed)
r = await j('/api/patients', {}, staffTok);
check('staff patients list 200', r.status === 200 && Array.isArray(r.body.patients));
const staffView = r.body.patients.find((x) => x.id === p1.id);
check('staff view has patient_code+bed', staffView && staffView.patient_code && staffView.bed === 'W-204', JSON.stringify(staffView));

// 7 register device with staff token
r = await j('/api/devices/register', { method: 'POST', body: JSON.stringify({ label: 'Ward-2 tablet' }) }, staffTok);
check('device register 201', r.status === 201 && r.body.device_token, JSON.stringify(r.body).slice(0, 100));
const devTok = r.body.device_token, devId = r.body.device_id;
check('device starts unassigned', r.body.assigned === false);

// 8 devices/me unassigned
r = await j('/api/devices/me', {}, devTok);
check('devices/me unassigned', r.status === 200 && r.body.assigned === false && r.body.patient === null);

// 9 readings rejected before assignment
r = await j('/api/device/readings', { method: 'POST', body: JSON.stringify({ readings: [{ bpm: 72, signal_quality: 90 }] }) }, devTok);
check('readings 409 before assignment', r.status === 409 && r.body.error === 'unassigned', JSON.stringify(r.body));

// 10 ws before assignment: hello assigned false
function wsConnect(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:8099/ws/device?token=${token}`);
    const msgs = [];
    ws.on('message', (d) => { const m = JSON.parse(d.toString()); msgs.push(m); if (m.type === 'hello') resolve({ ws, msgs }); });
    ws.on('error', reject);
    setTimeout(() => reject(new Error('ws timeout')), 4000);
  });
}
const pre = await wsConnect(devTok);
check('hello assigned:false pre-assign', pre.msgs[0].assigned === false);
pre.ws.close();

// 11 assign
r = await j(`/api/devices/${devId}/assign`, { method: 'POST', body: JSON.stringify({ patient_id: p1.id }) }, staffTok);
check('assign 200', r.status === 200 && r.body.assigned === true && r.body.patient.display_name === 'Rahul Kulkarni', JSON.stringify(r.body));
r = await j('/api/devices/me', {}, devTok);
check('devices/me assigned now', r.body.assigned === true && r.body.patient.patient_code === p1.patient_code);

// 12 readings accepted after assignment
r = await j('/api/device/readings', { method: 'POST', body: JSON.stringify({ readings: [{ bpm: 72, signal_quality: 90 }] }) }, devTok);
check('readings 200 after assignment', r.status === 200 && r.body.accepted === 1);

// 13 bp with is_estimated
r = await j('/api/device/bp', { method: 'POST', body: JSON.stringify({ systolic: 122, diastolic: 81, pulse: 70, source: 'device', is_estimated: true }) }, devTok);
check('device bp 201 estimated', r.status === 201 && r.body.is_estimated === true, JSON.stringify(r.body));

// 14 live ws: readings + frames flow, hello assigned:true
const live = await wsConnect(devTok);
check('hello assigned:true', live.msgs[0].assigned === true && live.msgs[0].patient_id === p1.id);

// doctor ws
const docWs = new WebSocket(`ws://127.0.0.1:8099/ws/doctor?token=dev-admin`);
const docMsgs = [];
docWs.on('message', (d) => docMsgs.push(JSON.parse(d.toString())));
await new Promise((r2) => docWs.on('open', r2));
await sleep(500);

function jpegByte() { return Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64'); }
live.ws.send(JSON.stringify({ type: 'reading', bpm: 75.5, signal_quality: 88, is_simulated: false }));
await sleep(400);
live.ws.send(JSON.stringify({ type: 'frame', camera: 'rear', jpeg_b64: jpegByte() }));
await sleep(400);
check('doctor got reading', docMsgs.some((m) => m.type === 'reading' && m.patient_id === p1.id && m.bpm === 75.5), JSON.stringify(docMsgs.map((m) => m.type)));
check('doctor got frame', docMsgs.some((m) => m.type === 'frame' && m.patient_id === p1.id));
live.ws.send(JSON.stringify({ type: 'heartbeat' }));
await sleep(500);
check('doctor got device_status online', docMsgs.some((m) => m.type === 'device_status' && m.device_id === devId && m.online === true));
const snap = docMsgs.filter((m) => m.type === 'snapshot').pop();
const snapP1 = snap && snap.patients.find((x) => x.id === p1.id);
check('snapshot has code+bed+camera+bp fields', snapP1 && snapP1.patient_code && snapP1.bed === 'W-204' && 'camera_streaming' in snapP1 && 'bp_available' in snapP1 && 'last_sync' in snapP1, JSON.stringify(snapP1 || {}).slice(0, 200));

// 15 reassign device to patient 2 -> patient 1's device slot displaced
r = await j(`/api/devices/${devId}/assign`, { method: 'POST', body: JSON.stringify({ patient_id: p2.id }) }, staffTok);
check('reassign moves device', r.status === 200 && r.body.patient.id === p2.id, JSON.stringify(r.body));
r = await j('/api/devices/me', {}, devTok);
check('devices/me shows patient 2', r.body.patient.id === p2.id);

// 16 admin revoke
r = await j(`/api/devices/${devId}/assignment`, { method: 'DELETE' }, 'dev-admin');
check('admin revoke assignment', r.status === 200 && r.body.assigned === false);
r = await j('/api/devices/me', {}, devTok);
check('devices/me unassigned after revoke', r.body.assigned === false && r.body.patient === null);
check('readings 409 after revoke', (await j('/api/device/readings', { method: 'POST', body: JSON.stringify({ readings: [{ bpm: 70 }] }) }, devTok)).status === 409);

// 17 admin device list
r = await j('/api/devices', {}, 'dev-admin');
check('admin devices list', r.status === 200 && r.body.devices.some((d) => d.id === devId && d.assigned === false));

// 18 patient detail includes devices + bp + patient_code
r = await j(`/api/patients/${p1.id}`, {}, 'dev-admin');
check('patient detail', r.status === 200 && r.body.patient.patient_code === p1.patient_code && r.body.bp.length >= 1);

// 19 unauth checks
r = await j('/api/patients');
check('patients unauth 401', r.status === 401);
r = await j('/api/devices/me', {}, 'garbage-token');
check('devices/me bad token 401', r.status === 401);
r = await j('/api/staff', {}, staffTok);
check('staff mgmt forbidden for staff role', r.status === 403 || r.status === 401);

// 20 delete staff, logout invalidates token
r = await j('/api/auth/logout', { method: 'POST' }, staffTok);
check('logout ok', r.status === 200);
r = await j('/api/auth/me', {}, staffTok);
check('token dead after logout', r.status === 401);
r = await j(`/api/staff/${staffId}`, { method: 'DELETE' }, 'dev-admin');
check('staff delete 200', r.status === 200);

// 21 ws with valid token but unassigned cannot send frames silently (already covered), device_status shows assigned flag
live.ws.close();
docWs.close();

console.log(`\nRESULT pass=${pass} fail=${fail}`);
server.kill();
process.exit(fail ? 1 : 0);
