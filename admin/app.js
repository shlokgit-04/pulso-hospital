(async function () {
  const CFG = window.PULSO_CONFIG;
  const app = document.getElementById('app');
  const state = {
    token: null, email: null, patients: [], selected: null, detail: null,
    ws: null, wsOk: false, hideSim: true, series: [], lastFrame: null, camLabel: '—',
    camStreaming: false,
  };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const timeAgo = (iso) => {
    if (!iso) return '—';
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    return new Date(iso).toLocaleString();
  };
  const fmtTime = (iso) => iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';

  async function getToken() { return await window.Clerk.session.getToken(); }
  async function api(path, opts = {}) {
    const token = await getToken();
    const res = await fetch(CFG.API_BASE + path, {
      ...opts,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...(opts.headers || {}) },
    });
    if (res.status === 401) { renderLogin(); throw new Error('unauthorized'); }
    return res;
  }

  // ---------- boot ----------
  function waitForClerk() {
    return new Promise((resolve) => {
      const t = setInterval(() => { if (window.Clerk && window.__internal_ClerkUICtor) { clearInterval(t); resolve(); } }, 50);
      setTimeout(() => { clearInterval(t); resolve(); }, 15000);
    });
  }

  await waitForClerk();
  if (!window.Clerk) { app.innerHTML = '<div class="login"><h1>Authentication unavailable</h1><p class="muted">Clerk failed to load. Check the network and reload.</p></div>'; return; }
  await window.Clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } });

  function renderLogin() {
    app.innerHTML = '<div class="login"><h1>Pulso Hospital — Doctor Console</h1><p class="muted">Sign in with your hospital account to continue.</p><button id="signin">Sign in</button></div>';
    document.getElementById('signin').onclick = () => window.Clerk.openSignIn();
    window.Clerk.addListener(() => { if (window.Clerk.user && !state.token) start(); });
  }

  function renderNotAuthorized() {
    app.innerHTML = '<div class="login"><h1>Not authorized</h1><p class="muted">This console is restricted to the hospital administrator. Signed in as ' + esc(window.Clerk.user && window.Clerk.user.primaryEmailAddress ? window.Clerk.user.primaryEmailAddress.emailAddress : 'unknown') + '.</p><button class="sec" id="out">Sign out</button></div>';
    document.getElementById('out').onclick = () => window.Clerk.signOut().then(() => renderLogin());
  }
  async function start() {
    state.token = await getToken();
    try {
      const meRes = await api('/api/admin/me');
      if (!meRes.ok) { renderNotAuthorized(); return; }
      const me = await meRes.json();
      state.email = me.email;
    } catch (e) {
      if (String(e.message) === 'unauthorized') return;
      renderNotAuthorized();
      return;
    }
    connectWs();
    await refresh();
    renderList();
  }

  async function refresh() {
    const res = await api('/api/patients');
    if (!res.ok) throw new Error('patients ' + res.status);
    const { patients } = await res.json();
    state.patients = patients || [];
    if (state.selected) {
      const p = patients.find((x) => x.id === state.selected);
      if (p) state.patients_find = p;
      else { state.selected = null; state.detail = null; }
    }
  }

  // ---------- websocket ----------
  let wsBackoff = 1000;
  function connectWs() {
    if (state.ws) { try { state.ws.close(); } catch (e) {} }
    const token = state.token;
    const proto = CFG.API_BASE.startsWith('https') ? 'wss' : 'ws';
    const ws = new WebSocket(proto + '://' + CFG.API_BASE.replace(/^https?:\/\//, '') + '/ws/doctor?token=' + encodeURIComponent(token));
    state.ws = ws;
    ws.onopen = () => { state.wsOk = true; wsBackoff = 1000; paintStatus(); };
    ws.onclose = () => { state.wsOk = false; paintStatus(); wsBackoff = Math.min(wsBackoff * 2, 15000); setTimeout(connectWs, wsBackoff); };
    ws.onerror = () => { try { ws.close(); } catch (e) {} };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.type === 'snapshot') {
        state.patients = m.patients;
        if (!state.selected) renderList(); else if (state.detail) { mergeSnapshotIntoDetail(m); paintDetailLive(); }
      } else if (m.type === 'reading') {
        const p = state.patients.find((x) => x.id === m.patient_id);
        if (p) p.last_reading = { bpm: m.bpm, signal_quality: m.signal_quality, is_simulated: m.is_simulated, measured_at: m.measured_at };
        if (m.patient_id === state.selected) {
          state.series.push({ bpm: m.bpm, sq: m.signal_quality, sim: m.is_simulated, t: m.measured_at });
          if (state.series.length > 120) state.series.shift();
          paintDetailLive();
        }
        if (!state.selected) renderList();
      } else if (m.type === 'frame') {
        if (m.patient_id === state.selected) { state.lastFrame = 'data:image/jpeg;base64,' + m.jpeg_b64; state.camLabel = m.camera; paintCam(); }
      } else if (m.type === 'camera_state') {
        if (m.patient_id === state.selected) { state.camLabel = m.camera; state.camStreaming = m.streaming; paintCam(); }
      } else if (m.type === 'bp') {
        if (m.patient_id === state.selected && state.detail && !state.detail.bp.some((b) => b.id === m.id)) { state.detail.bp.unshift(m); paintDetailLive(); }
      } else if (m.type === 'device_status') {
        if (!state.selected) renderList();
      }
    };
  }

  function mergeSnapshotIntoDetail(snap) {
    const p = snap.patients.find((x) => x.id === state.selected);
    if (p && state.detail) {
      state.detail.patient = { ...state.detail.patient, room: p.room, age: p.age, notes: p.notes, display_name: p.display_name };
      state.detail.devices = p.devices.map((d) => ({ ...d, last_seen_at: d.last_seen_at }));
    }
  }

  // ---------- views ----------
  function paintStatus() {
    const el = document.getElementById('wsdot');
    if (el) { el.className = 'dot ' + (state.wsOk ? 'on' : 'warn'); el.title = state.wsOk ? 'Live connection active' : 'Reconnecting…'; }
  }

  function renderShell(title) {
    app.innerHTML = `
      <div class="topbar">
        <div class="brand">PULSO <span>Hospital</span></div>
        <div class="muted" style="color:#9db4d8">${esc(title)}</div>
        <div class="spacer"></div>
        <span>Doctor console · ${esc(state.email || '')}</span>
        <span class="dot" id="wsdot" title=""></span>
        <button class="sec" id="refreshbtn">Refresh</button>
      </div>
      <div class="wrap" id="content"></div>`;
    paintStatus();
    document.getElementById('refreshbtn').onclick = async () => { await refresh(); state.selected ? renderDetail() : renderList(); };
  }

  function renderList() {
    renderShell('Patient board');
    const c = document.getElementById('content');
    const rows = state.patients.map((p) => {
      const lr = p.last_reading;
      const sim = lr && lr.is_simulated;
      const hr = lr && (!sim || !state.hideSim) ? lr.bpm : null;
      return `<tr class="click" data-id="${p.id}">
        <td><strong>${esc(p.display_name)}</strong><div class="muted">${esc(p.room || '')}</div></td>
        <td>${p.age == null ? '—' : p.age}</td>
        <td><span class="dot ${p.device_online ? 'on' : 'off'}"></span> ${p.device_online ? 'Connected' : 'Offline'}</td>
        <td>${hr == null ? '—' : '<strong>' + hr + '</strong> bpm'} ${sim ? '<span class="badge sim">SIM</span>' : ''}</td>
        <td class="muted">${lr ? timeAgo(lr.measured_at) : 'no readings yet'}</td>
        <td><button class="sec open" data-id="${p.id}">Open</button> <button class="sec pair" data-id="${p.id}">Pair tablet</button></td>
      </tr>`;
    }).join('');
    c.innerHTML = `
      <div class="row" style="justify-content:space-between;margin-bottom:14px">
        <h1 style="margin:0">Patients</h1>
        <div class="row">
          <button id="addpat">+ Add patient</button>
        </div>
      </div>
      <div class="card">
        <table>
          <thead><tr><th>Patient</th><th>Age</th><th>Device</th><th>Latest HR</th><th>Updated</th><th></th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6" class="muted">No patients registered yet. Add one to get a tablet pairing code.</td></tr>'}</tbody>
        </table>
      </div>`;
    c.querySelectorAll('tr.click').forEach((tr) => tr.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      openPatient(tr.dataset.id);
    }));
    c.querySelectorAll('button.open').forEach((b) => b.addEventListener('click', () => openPatient(b.dataset.id)));
    c.querySelectorAll('button.pair').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); makePairCode(b.dataset.id); }));
    document.getElementById('addpat').onclick = addPatientModal;
  }

  function addPatientModal() {
    modal(`<h2>Add patient</h2>
      <div class="grid" style="gap:10px">
        <div class="field"><label>Patient name</label><input id="f-name" placeholder="e.g. Test Patient One"></div>
        <div class="row"><div class="field" style="flex:1"><label>Room / bed</label><input id="f-room" placeholder="e.g. W-204"></div>
        <div class="field" style="width:110px"><label>Age</label><input id="f-age" type="number" min="0" max="120"></div></div>
        <div class="field"><label>Notes (optional)</label><input id="f-notes" placeholder="clinical notes"></div>
        <div class="row" style="justify-content:flex-end"><button class="sec" id="m-cancel">Cancel</button><button id="m-save">Create patient</button></div>
      </div>`);
    document.getElementById('m-cancel').onclick = closeModal;
    document.getElementById('m-save').onclick = async () => {
      const body = {
        display_name: document.getElementById('f-name').value,
        room: document.getElementById('f-room').value,
        age: parseInt(document.getElementById('f-age').value, 10) || undefined,
        notes: document.getElementById('f-notes').value,
      };
      if (!body.display_name.trim()) { toast('Name is required'); return; }
      const res = await api('/api/patients', { method: 'POST', body: JSON.stringify(body) });
      if (res.status === 201) { closeModal(); await refresh(); renderList(); toast('Patient added'); const j = await res.json(); openPatient(j.patient.id); }
      else toast('Could not add patient (' + res.status + ')');
    };
  }

  async function openPatient(id) {
    state.selected = id;
    state.series = []; state.lastFrame = null; state.camLabel = '—'; state.camStreaming = false;
    const res = await api('/api/patients/' + id + '?readings_limit=200&simulated=' + (state.hideSim ? 'false' : ''));
    if (res.status !== 200) { toast('Could not load patient'); return; }
    const j = await res.json();
    state.detail = j;
    state.series = j.readings.slice(0, 120).reverse().map((r) => ({ bpm: Number(r.bpm), sq: r.signal_quality, sim: r.is_simulated, t: r.measured_at }));
    renderDetail();
  }

  function visibleSeries() { return state.series.filter((s) => !s.sim || !state.hideSim); }

  function renderDetail() {
    renderShell('Patient detail');
    const c = document.getElementById('content');
    const d = state.detail; if (!d) return;
    const p = d.patient;
    const online = d.devices.some((x) => x.claimed !== false && x.online);
    const vs = visibleSeries();
    const last = vs.length ? vs[vs.length - 1] : null;
    c.innerHTML = `
      <div class="row" style="justify-content:space-between;margin-bottom:14px">
        <div><button class="sec" id="back">← Patients</button> <h1 style="display:inline;margin-left:8px">${esc(p.display_name)}</h1>
        <div class="muted">Room ${esc(p.room || '—')} · Age ${p.age == null ? '—' : p.age} ${p.notes ? '· ' + esc(p.notes) : ''}</div></div>
        <div class="row">
          <button class="sec pair">Pair tablet</button>
          <button class="danger" id="delpat">Delete</button>
        </div>
      </div>
      <div class="grid" style="grid-template-columns: 1.2fr 1fr">
        <div class="grid" style="gap:16px">
          <div class="card">
            <div class="vital">
              <div><div class="lbl">Heart rate (PPG)</div><span class="num" id="hrnum">${last ? Math.round(last.bpm) : '—'}</span><span class="unit">bpm</span></div>
              <div class="sub" id="hrsub">${last ? 'updated ' + fmtTime(last.t) : 'waiting for readings'}<br>signal ${last && last.sq != null ? last.sq + '%' : '—'} ${last && last.sim ? '<span class="badge sim">SIMULATED</span>' : ''}</div>
            </div>
            <canvas id="wave" width="900" height="240"></canvas>
            <div class="muted">Recent heart-rate trend${state.hideSim ? ' · simulated readings hidden' : ''}</div>
          </div>
          <div class="card">
            <h2>Blood pressure</h2>
            <table id="bptable"><thead><tr><th>When</th><th>Sys/Dia</th><th>Pulse</th><th>Source</th></tr></thead>
            <tbody>${(d.bp || []).slice(0, 8).map((b) => `<tr><td class="muted">${fmtTime(b.measured_at)}</td><td><strong>${b.systolic}/${b.diastolic}</strong> mmHg</td><td>${b.pulse == null ? '—' : b.pulse}</td><td>${esc(b.source)}${b.is_simulated ? ' <span class="badge sim">SIM</span>' : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No BP readings yet</td></tr>'}</tbody></table>
            <div class="row" style="margin-top:10px">
              <input id="bp-sys" type="number" placeholder="Sys" style="width:90px">
              <input id="bp-dia" type="number" placeholder="Dia" style="width:90px">
              <input id="bp-pul" type="number" placeholder="Pulse" style="width:90px">
              <button id="bp-add" class="sec">Log BP</button>
            </div>
          </div>
          <div class="card">
            <h2>Readings history</h2>
            <table><thead><tr><th>Time</th><th>HR</th><th>Signal</th><th>Resp</th><th>Perf</th></tr></thead>
            <tbody>${(d.readings || []).slice(0, 15).map((r) => `<tr><td class="muted">${fmtTime(r.measured_at)}</td><td><strong>${Number(r.bpm)}</strong>${r.is_simulated ? ' <span class="badge sim">SIM</span>' : ''}</td><td>${r.signal_quality == null ? '—' : r.signal_quality + '%'}</td><td>${r.respiratory_rate == null ? '—' : r.respiratory_rate}</td><td>${r.perfusion_index == null ? '—' : r.perfusion_index}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No readings yet</td></tr>'}</tbody></table>
          </div>
        </div>
        <div class="grid" style="gap:16px;align-content:start">
          <div class="card">
            <h2>Camera monitor <span class="muted">(${esc(state.camLabel)} · ${state.camStreaming ? 'streaming' : (online ? 'stream idle' : 'device offline')})</span></h2>
            <img id="cam" class="cam" alt="patient camera feed" src="${state.lastFrame || ''}">
            <div class="muted" id="camnote">Live frames stream while the tablet's monitoring service is running, even with its screen off.</div>
          </div>
          <div class="card">
            <h2>Devices</h2>
            ${(d.devices || []).map((x) => `<div class="kv"><span><span class="dot ${x.claimed === false ? 'warn' : x.online ? 'on' : 'off'}"></span> ${esc(x.label || 'tablet')}</span><span class="muted">${x.claimed === false ? 'awaiting pairing' : x.online ? 'connected' : 'offline · last seen ' + timeAgo(x.last_seen_at)}</span></div>`).join('') || '<div class="muted">No tablets paired yet. Use “Pair tablet”.</div>'}
          </div>
          <div class="card">
            <h2>BP hardware</h2>
            <div class="muted">Connect a Bluetooth BP monitor (Bluetooth SIG Blood Pressure profile) to the tablet; readings push to the same endpoint as vitals. Until a cuff is paired, use “Log BP” to record manual nurse readings.</div>
          </div>
        </div>
      </div>`;
    document.getElementById('back').onclick = () => { state.selected = null; state.detail = null; renderList(); };
    c.querySelector('button.pair').onclick = () => makePairCode(p.id);
    document.getElementById('delpat').onclick = async () => {
      if (!confirm('Delete ' + p.display_name + ' and all its data?')) return;
      const res = await api('/api/patients/' + p.id, { method: 'DELETE' });
      if (res.status === 200) { state.selected = null; state.detail = null; await refresh(); renderList(); }
    };
    document.getElementById('bp-add').onclick = async () => {
      const btn = document.getElementById('bp-add');
      if (btn.dataset.busy) return;
      const s = parseInt(document.getElementById('bp-sys').value, 10), dd = parseInt(document.getElementById('bp-dia').value, 10), pl = parseInt(document.getElementById('bp-pul').value, 10);
      if (!s || !dd) { toast('Systolic and diastolic required'); return; }
      btn.dataset.busy = '1'; btn.disabled = true;
      try {
        const res = await api('/api/patients/' + p.id + '/bp', { method: 'POST', body: JSON.stringify({ systolic: s, diastolic: dd, pulse: pl || undefined }) });
        if (res.status === 201) {
          const j = await res.json();
          if (!state.detail.bp.some((b) => b.id === j.id)) { state.detail.bp.unshift(j); paintDetailLive(); }
          document.getElementById('bp-sys').value = ''; document.getElementById('bp-dia').value = ''; document.getElementById('bp-pul').value = '';
          toast('BP logged');
        }
      } finally { btn.dataset.busy = ''; btn.disabled = false; }
    };
    paintDetailLive();
  }

  function paintDetailLive() {
    const el = document.getElementById('hrnum'); if (!el) return;
    const vs = visibleSeries();
    const last = vs.length ? vs[vs.length - 1] : null;
    el.textContent = last ? Math.round(last.bpm) : '—';
    document.getElementById('hrsub').innerHTML = last ? 'updated ' + fmtTime(last.t) + '<br>signal ' + (last.sq != null ? last.sq + '%' : '—') + (last.sim ? ' <span class="badge sim">SIMULATED</span>' : '') : 'waiting for readings';
    drawWave();
    if (state.detail) {
      const bt = document.getElementById('bptable').querySelector('tbody');
      if (bt && state.detail.bp && state.detail.bp.length) {
        bt.innerHTML = state.detail.bp.slice(0, 8).map((b) => `<tr><td class="muted">${fmtTime(b.measured_at)}</td><td><strong>${b.systolic}/${b.diastolic}</strong> mmHg</td><td>${b.pulse == null ? '—' : b.pulse}</td><td>${esc(b.source)}${b.is_simulated ? ' <span class="badge sim">SIM</span>' : ''}</td></tr>`).join('');
      }
    }
  }

  function paintCam() {
    const img = document.getElementById('cam'); if (!img) return;
    if (state.lastFrame) img.src = state.lastFrame;
    const sub = document.querySelector('.card h2 .muted');
    if (sub) sub.textContent = '(' + state.camLabel + ' · ' + (state.camStreaming ? 'streaming' : 'stream idle') + ')';
  }

  function drawWave() {
    const cv = document.getElementById('wave'); if (!cv) return;
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height, pad = 8;
    ctx.clearRect(0, 0, W, H);
    const vs = visibleSeries();
    ctx.strokeStyle = '#dce6f2'; ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) { const y = pad + (H - 2 * pad) * i / 4; ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(W - pad, y); ctx.stroke(); }
    if (vs.length < 2) { ctx.fillStyle = '#5b708c'; ctx.font = '14px system-ui'; ctx.fillText('waiting for readings…', 14, H / 2); return; }
    const vals = vs.map((s) => s.bpm);
    const min = Math.min(...vals) - 4, max = Math.max(...vals) + 4;
    ctx.strokeStyle = '#0e7d6d'; ctx.lineWidth = 2.5; ctx.beginPath();
    vs.forEach((s, i) => {
      const x = pad + (W - 2 * pad) * i / Math.max(vs.length - 1, 1);
      const y = H - pad - (H - 2 * pad) * (s.bpm - min) / (max - min || 1);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.stroke();
    const lastP = vs[vs.length - 1];
    const lx = W - pad, ly = H - pad - (H - 2 * pad) * (lastP.bpm - min) / (max - min || 1);
    ctx.fillStyle = '#0e7d6d'; ctx.beginPath(); ctx.arc(lx - 4, ly, 4, 0, 7); ctx.fill();
    ctx.fillStyle = '#0f2e5c'; ctx.font = '700 15px system-ui'; ctx.fillText(Math.round(lastP.bpm) + ' bpm', lx - 74, Math.max(ly - 10, 18));
  }

  async function makePairCode(id) {
    const res = await api('/api/patients/' + id + '/pairing-code', { method: 'POST', body: JSON.stringify({ device_label: 'ward-tablet' }) });
    if (res.status !== 201) { toast('Could not create pairing code'); return; }
    const j = await res.json();
    const exp = new Date(j.expires_at);
    modal(`<h2>Pair a tablet</h2>
      <p class="muted">On the tablet, open Pulso Monitor, enter this code. The code is single-use and expires at ${esc(exp.toLocaleTimeString())}.</p>
      <div class="paircode">${esc(j.code)}</div>
      <div class="muted">Server: <code>${esc(CFG.API_BASE)}</code></div>
      <div class="row" style="justify-content:flex-end;margin-top:14px"><button id="m-done">Done</button></div>`);
    document.getElementById('m-done').onclick = () => { closeModal(); if (state.selected) openPatient(state.selected); else { refresh().then(renderList); } };
  }

  function modal(html) {
    closeModal();
    const el = document.createElement('div');
    el.className = 'modal'; el.id = 'modal';
    el.innerHTML = '<div class="inner">' + html + '</div>';
    el.addEventListener('click', (e) => { if (e.target === el) closeModal(); });
    document.body.appendChild(el);
  }
  function closeModal() { const m = document.getElementById('modal'); if (m) m.remove(); }
  let toastT;
  function toast(msg) {
    let el = document.getElementById('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; document.body.appendChild(el); }
    el.textContent = msg; clearTimeout(toastT); toastT = setTimeout(() => el.remove(), 2600);
  }

  if (window.Clerk.user) start(); else renderLogin();
})();
