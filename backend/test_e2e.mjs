import { spawn } from 'child_process';
import WebSocket from 'ws';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = 'http://127.0.0.1:8098';
let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${detail}`); }
};

const srv = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: '8098', DEV_FAKE_CLERK: '1' } });
await new Promise((r) => srv.stdout.on('data', (d) => { if (d.toString().includes('listening')) r(); }));
await sleep(200);

// 1 Health
let r = await fetch(`${BASE}/api/health`);
check('health 200', r.status === 200 && (await r.json()).ok === true);

// 2 Unauth rejected
r = await fetch(`${BASE}/api/patients`);
check('admin unauth 401', r.status === 401);

// 3 Register minor patient (NO Google login, NO pairing code!)
r = await fetch(`${BASE}/api/auth/register`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ full_name: 'Child Test', age: 10, gender: 'female', username: 'child_10', password_or_pin: '5678', device_key: 'tab-1' }),
});
const reg = await r.json();
check('patient register 201', r.status === 201 && !!reg.token && reg.patient.is_minor === true);

// 4 Minor mood blocked without guardian consent
r = await fetch(`${BASE}/api/device/mood`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${reg.token}` },
  body: JSON.stringify({ category: 'happy', confidence: 0.9, is_simulated: true }),
});
check('minor mood blocked 403', r.status === 403);

// 5 Grant guardian consent
r = await fetch(`${BASE}/api/patient/consent`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${reg.token}` },
  body: JSON.stringify({ consent_type: 'mood_detection_child', granted: true, granted_by_name: 'Parent A', relationship: 'parent' }),
});
check('guardian consent 201', r.status === 201);

// 6 Mood allowed with consent
r = await fetch(`${BASE}/api/device/mood`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${reg.token}` },
  body: JSON.stringify({ category: 'happy', confidence: 0.85, is_simulated: true }),
});
const mood = await r.json();
check('mood allowed experimental', r.status === 201 && mood.is_experimental === true && mood.guardian_consent_verified === true);

// 7 Patient cannot access admin
r = await fetch(`${BASE}/api/patients`, { headers: { authorization: `Bearer ${reg.token}` } });
check('patient denied admin 401', r.status === 401);

// 8 WebSocket live camera switch + WebRTC offer relay
const docMsgs = [], devMsgs = [];
const doc = new WebSocket('ws://127.0.0.1:8098/ws/doctor?token=dev-admin');
await new Promise((res) => doc.on('open', res));
doc.on('message', (d) => docMsgs.push(JSON.parse(d.toString())));

const dev = new WebSocket(`ws://127.0.0.1:8098/ws/device?token=${reg.token}`);
await new Promise((res) => dev.on('open', res));
dev.on('message', (d) => devMsgs.push(JSON.parse(d.toString())));
await sleep(300);

doc.send(JSON.stringify({ type: 'camera_switch', patient_id: reg.patient.id, camera: 'front' }));
await sleep(250);
check('camera_switch routed to device', devMsgs.some((m) => m.type === 'camera_switch' && m.camera === 'front'));

dev.send(JSON.stringify({ type: 'webrtc_offer', watch_id: 'w1', sdp: { type: 'offer', sdp: 'v=0...' } }));
await sleep(250);
check('webrtc_offer routed to doctor', docMsgs.some((m) => m.type === 'webrtc_offer' && m.watch_id === 'w1'));

// 9 Reconnect overlapping socket must not flash spurious offline
const dev2 = new WebSocket(`ws://127.0.0.1:8098/ws/device?token=${reg.token}`);
await new Promise((res) => dev2.on('open', res));
const beforeOffline = docMsgs.filter((m) => m.type === 'device_status' && m.online === false).length;
dev.close();
await sleep(250);
const afterOffline = docMsgs.filter((m) => m.type === 'device_status' && m.online === false).length;
check('overlapping socket close suppresses false offline', afterOffline === beforeOffline);

// 10 Restore endpoint auth + admin restore check
r = await fetch(`${BASE}/api/patients/${reg.patient.id}/restore`, { method: 'POST' });
check('restore unauth 401', r.status === 401);
r = await fetch(`${BASE}/api/patients/${reg.patient.id}/restore`, {
  method: 'POST',
  headers: { authorization: `Bearer ${reg.token}` },
});
check('patient denied restore 401', r.status === 401);
r = await fetch(`${BASE}/api/patients/${reg.patient.id}/restore`, {
  method: 'POST',
  headers: { authorization: 'Bearer dev-admin' },
});
const restBody = await r.json();
check('admin restore 200', r.status === 200 && restBody.restored === true);

doc.close(); dev2.close(); srv.kill();
console.log(`\nRESULT pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
