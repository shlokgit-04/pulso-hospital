import { spawn } from 'child_process';
import WebSocket from 'ws';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = 'http://127.0.0.1:8099';
let pass = 0, fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${detail}`); }
}

const server = spawn(process.execPath, ['server.js'], {
  env: { ...process.env, PORT: '8099', DEV_FAKE_CLERK: '1' },
});
let seed = null;
server.stdout.on('data', (d) => {
  const s = d.toString();
  const m = s.match(/DEV_SEED patient=(\S+) pairing_code=(\d{6})/);
  if (m) seed = { patient: m[1], code: m[2] };
  if (s.includes('listening')) server.emit('up');
});
server.stderr.on('data', (d) => console.error('[server]', d.toString().trim()));
await new Promise((r) => server.on('up', r));
await sleep(300);

// 1 health
let r = await fetch(`${BASE}/api/health`);
check('health 200', r.status === 200);
const health = await r.json();
check('health ok', health.ok === true && health.service === 'pulso-hospital-api');

// 2 unauthorized admin
r = await fetch(`${BASE}/api/patients`);
check('patients unauth 401', r.status === 401);

// 3 admin list
r = await fetch(`${BASE}/api/patients`, { headers: { authorization: 'Bearer dev-admin' } });
check('patients admin 200', r.status === 200);
const { patients } = await r.json();
check('seed patient listed', patients.length >= 1);

// 4 wrong pairing code
r = await fetch(`${BASE}/api/device/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: '000000' }) });
check('pair wrong code 401', r.status === 401);

// 5 correct pairing
r = await fetch(`${BASE}/api/device/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: seed.code, device_label: 'ward-tablet-1' }) });
check('pair 200', r.status === 200);
const pair = await r.json();
check('pair returns token+patient', !!pair.device_token && pair.patient_id === seed.patient);

// reuse same code must fail
r = await fetch(`${BASE}/api/device/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: seed.code }) });
check('pair code single-use 401', r.status === 401);

// 6 device token auth
r = await fetch(`${BASE}/api/device/readings`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${pair.device_token}` }, body: JSON.stringify({ readings: [{ bpm: 72.4, signal_quality: 88, respiratory_rate: 14.5, perfusion_index: 2.3, hrv_rmssd: 42, is_simulated: true }] }) });
check('device readings 200', r.status === 200);
const acc = await r.json();
check('reading accepted', acc.accepted === 1);

// bad token
r = await fetch(`${BASE}/api/device/readings`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer deadbeef' }, body: JSON.stringify({ readings: [{ bpm: 70 }] }) });
check('device bad token 401', r.status === 401);

// 7 patient detail as admin
r = await fetch(`${BASE}/api/patients/${seed.patient}`, { headers: { authorization: 'Bearer dev-admin' } });
check('patient detail 200', r.status === 200);
const det = await r.json();
check('detail has reading', det.readings.length === 1 && det.readings[0].bpm === 72.4);
check('detail has device', det.devices.length === 1 && det.devices[0].label === 'ward-tablet-1');

// 8 bp
r = await fetch(`${BASE}/api/device/bp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${pair.device_token}` }, body: JSON.stringify({ systolic: 118, diastolic: 76, pulse: 71, source: 'device' }) });
check('device bp 201', r.status === 201);

// 9 doctor WS no token fails
const wsFail = await new Promise((resolve) => {
  const ws = new WebSocket(`ws://127.0.0.1:8099/ws/doctor`);
  ws.on('open', () => resolve('opened'));
  ws.on('error', () => resolve('error'));
  ws.on('unexpected-response', () => resolve('rejected'));
  setTimeout(() => resolve('timeout'), 3000);
});
check('doctor ws unauth rejected', wsFail !== 'opened');

// 10-11 doctor WS live flow
const doctorMessages = [];
const doc = new WebSocket(`ws://127.0.0.1:8099/ws/doctor?token=dev-admin`);
const docOpen = new Promise((res) => doc.on('open', res));
doc.on('message', (d) => doctorMessages.push(JSON.parse(d.toString())));
await docOpen;
await sleep(400);
check('doctor got snapshot', doctorMessages.some((m) => m.type === 'snapshot'));

// device WS
const devMsgs = [];
const dev = new WebSocket(`ws://127.0.0.1:8099/ws/device?token=${pair.device_token}`);
const devOpen = new Promise((res) => dev.on('open', res));
dev.on('message', (d) => devMsgs.push(JSON.parse(d.toString())));
await devOpen;
await sleep(300);
check('device got hello', devMsgs.some((m) => m.type === 'hello'));
await sleep(2300); // wait out reading throttle
check('doctor saw device online', doctorMessages.some((m) => m.type === 'device_status' && m.online === true));
check('doctor snapshot shows online', doctorMessages.some((m) => m.type === 'snapshot' && m.patients.some((p) => p.device_online === true)));

dev.send(JSON.stringify({ type: 'reading', bpm: 81.2, signal_quality: 90, is_simulated: true }));
await sleep(500);
check('doctor got live reading', doctorMessages.some((m) => m.type === 'reading' && m.bpm === 81.2));

// 12 frame relay (valid jpeg header)
const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(50, 7)]).toString('base64');
dev.send(JSON.stringify({ type: 'frame', jpeg_b64: fakeJpeg, camera: 'front' }));
await sleep(500);
check('doctor got frame', doctorMessages.some((m) => m.type === 'frame' && m.camera === 'front'));

// bad frame dropped
const before = doctorMessages.length;
dev.send(JSON.stringify({ type: 'frame', jpeg_b64: Buffer.from('notajpeg').toString('base64') }));
await sleep(400);
check('invalid frame dropped', doctorMessages.length === before);

// bp live to doctor
dev.send(JSON.stringify({ type: 'heartbeat' }));
await sleep(300);
check('doctor got device_status heartbeat', doctorMessages.filter((m) => m.type === 'device_status').length >= 2);

// 13 admin me
r = await fetch(`${BASE}/api/admin/me`, { headers: { authorization: 'Bearer dev-admin' } });
check('admin me 200', r.status === 200 && (await r.json()).admin === true);

doc.close(); dev.close();
server.kill();
console.log(`\nRESULT pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
