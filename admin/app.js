(async function () {
  const CFG = window.PULSO_CONFIG;
  const app = document.getElementById('app');
  const state = {
    token: null, email: null, patients: [], devices: [], staff: [],
    selected: null, detail: null,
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
      const t = setInterval(() => { if (window.Clerk) { clearInterval(t); resolve(); } }, 50);
      setTimeout(() => { clearInterval(t); resolve(); }, 8000);
    });
  }

  await waitForClerk();
  if (!window.Clerk) { app.innerHTML = '<div class="login"><h1>Authentication unavailable</h1><p class="muted">Clerk failed to load. Check the network and reload.</p></div>'; return; }
  await window.Clerk.load();

  function renderLogin() {
    app.innerHTML = '<div class="login"><h1>Pulso Hospital — Doctor Console</h1><p class="muted">Sign in with your hospital account to continue.</p><button id="signin">Sign in</button></div>';
    document.getElementById('signin').onclick = () => window.Clerk.openSignIn();
    window.Clerk.addListener(() => { if (window.Clerk.user && !state.token) start(); });
  }

  function showNotAuthorized() {
    const who = window.Clerk.user && window.Clerk.user.primaryEmailAddress ? window.Clerk.user.primaryEmailAddress.emailAddress : 'unknown';
    app.innerHTML = '<div class="login"><h1>Not authorized</h1><p class="muted">This console is restricted to the hospital administrator. Signed in as ' + esc(who) + '.</p><button class="sec" id="out">Sign out</button></div>';
    document.getElementById('out').onclick = () => window.Clerk.signOut().then(() => location.reload());
  }

  async function start() {
    state.token = await getToken();
    try {
      const res = await api('/api/admin/me');
      if (res.status === 403) { showNotAuthorized(); return; }
      const me = await res.json();
      state.email = me.email;
    } catch (e) {
      if (String(e.message) === 'unauthorized') return;
      showNotAuthorized();
      return;
    }
    connectWs();
    await refresh();
    renderList();
  }

  async function refresh() {
    const { patients } = await (await api('/api/patients')).json();
    state.patients = patients;
    try { state.devices = (await (await api('/api/devices')).json()).devices; } catch { /* ignore */ }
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
        if (m.patient_id === state.selected && state.detail) { state.detail.bp.unshift(m); paintDetailLive(); }
      } else if (m.type === 'device_status') {
        if (!state.selected) renderList();
      }
    };
  }

  function mergeSnapshotIntoDetail(snap) {
    const p = snap.patients.find((x) => x.id === state.selected);
    if (p && state.detail) {
      state.detail.patient = { ...state.detail.patient, room: p.bed, patient_code: p.patient_code, age: p.age, notes: p.notes, display_name: p.display_name };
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
    document.getElementById('refreshbtn').onclick = async () => {
      await refresh();
      if (state.selected) await openPatient(state.selected); else renderList();
    };
  }

  // ---------- patient board ----------
  function renderList() {
    renderShell('Patient board');
    const c = document.getElementById('content');
    const rows = state.patients.map((p) => {
      const lr = p.last_reading;
      const sim = lr && lr.is_simulated;
      const hr = lr && (!sim || !state.hideSim) ? lr.bpm : null;
      const dev = (p.devices || [])[0];
      const tablet = dev ? esc(dev.label || 'tablet') : '<span class="muted">none</span>';
      const cam = p.camera_streaming ? '<span class="ok">streaming</span>' : (p.device_online ? 'idle' : '—');
      const bp = p.bp_available ? '<span class="ok">available</span>' : '—';
      const lastBp = p.last_bp ? `${p.last_bp.systolic}/${p.last_bp.diastolic}${p.last_bp.is_estimated ? ' <span class="badge sim">EST</span>' : ''}` : '—';
      return `<tr class="click" data-id="${p.id}">
        <td><strong>${esc(p.display_name)}</strong><div class="muted">${esc(p.bed || '')}</div></td>
        <td><code>${esc(p.patient_code || '—')}</code></td>
        <td>${tablet}</td>
        <td><span class="dot ${p.device_online ? 'on' : 'off'}"></span> ${p.device_online ? 'Online' : 'Offline'}</td>
        <td>${hr == null ? '—' : '<strong>' + hr + '</strong> bpm'} ${sim ? '<span class="badge sim">SIM</span>' : ''}</td>
        <td>${cam}</td>
        <td>${bp}<div class="muted">${lastBp === '—' ? 'no BP yet' : 'last ' + lastBp}</div></td>
        <td class="muted">${lr ? timeAgo(lr.measured_at) : 'no readings yet'}</td>
        <td><button class="sec open" data-id="${p.id}">Open</button> <button class="sec danger" data-del="${p.id}" data-name="${esc(p.display_name)}">Delete</button></td>
      </tr>`;
    }).join('');
    c.innerHTML = `
      <div class="row" style="justify-content:space-between;margin-bottom:14px">
        <h1 style="margin:0">Patients</h1>
        <div class="row"><button id="addpat">+ Add patient</button></div>
      </div>
      <div class="card">
        <table>
          <thead><tr><th>Patient</th><th>Patient ID</th><th>Tablet</th><th>Status</th><th>Live BPM</th><th>Camera</th><th>BP</th><th>Last sync</th><th></th></tr></thead>
          <tbody>${rows || '<tr><td colspan="9" class="muted">No patients registered yet. Use “Add patient”.</td></tr>'}</tbody>
        </table>
      </div>
      <div class="grid" style="grid-template-columns: 1.3fr 1fr; margin-top:16px; align-items:start">
        <div class="card" id="tabletspanel">
          <h2>Tablets</h2>
          <div class="muted" style="margin-bottom:8px">Registered hospital tablets. A tablet signs in on the device and picks its patient; you can also assign or revoke from here.</div>
          ${(state.devices || []).map((d) => `
            <div class="kv">
              <span><span class="dot ${d.online ? 'on' : 'off'}"></span> ${esc(d.label || 'tablet')}</span>
              <span>${d.patient ? esc(d.patient.display_name) + ' (' + esc(d.patient.patient_code || '') + ')' : '<span class="muted">unassigned</span>'}
                ${d.patient ? `<button class="sec danger revoke" data-dev="${d.id}">Revoke</button>` : `<button class="sec assign" data-dev="${d.id}">Assign</button>`}
              </span>
            </div>`).join('') || '<div class="muted">No tablets registered yet. They register themselves when a staff member signs in on the tablet.</div>'}
        </div>
        <div class="card" id="staffpanel">
          <h2>Staff accounts</h2>
          <div class="muted" style="margin-bottom:8px">Accounts hospital staff use to sign in on tablets.</div>
          <div id="staffrows"></div>
          <button class="sec" id="addstaff" style="margin-top:10px">+ Add staff account</button>
        </div>
      </div>`;
    paintStaffRows();
    c.querySelectorAll('tr.click').forEach((tr) => tr.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      openPatient(tr.dataset.id);
    }));
    c.querySelectorAll('button.open').forEach((b) => b.addEventListener('click', () => openPatient(b.dataset.id)));
    c.querySelectorAll('button[data-del]').forEach((b) => b.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!confirm('Delete ' + b.dataset.name + ' and all its data?')) return;
      const res = await api('/api/patients/' + b.dataset.del, { method: 'DELETE' });
      if (res.status === 200) { await refresh(); renderList(); }
      else toast('Could not delete patient');
    }));
    c.querySelectorAll('button.revoke').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Revoke this tablet from its patient?')) return;
      const res = await api('/api/devices/' + b.dataset.dev + '/assignment', { method: 'DELETE' });
      if (res.status === 200) { toast('Tablet revoked'); await refresh(); renderList(); }
      else toast('Could not revoke');
    }));
    c.querySelectorAll('button.assign').forEach((b) => b.addEventListener('click', () => assignTabletModal(b.dataset.dev)));
    document.getElementById('addpat').onclick = addPatientModal;
    document.getElementById('addstaff').onclick = addStaffModal;
  }

  function paintStaffRows() {
    const el = document.getElementById('staffrows');
    if (!el) return;
    api('/api/staff').then(async (res) => {
      if (res.status !== 200) { el.innerHTML = '<div class="muted">Could not load staff accounts.</div>'; return; }
      const { staff } = await res.json();
      state.staff = staff;
      el.innerHTML = staff.map((s) => `
        <div class="kv">
          <span>${esc(s.name)}<div class="muted">${esc(s.email)} · ${esc(s.role)}</div></span>
          <button class="sec danger" data-staff="${s.id}" data-name="${esc(s.name)}">Remove</button>
        </div>`).join('') || '<div class="muted">No staff accounts yet.</div>';
      el.querySelectorAll('button[data-staff]').forEach((b) => b.addEventListener('click', async () => {
        if (!confirm('Remove ' + b.dataset.name + '? Their tablets stop accepting their sign-in.')) return;
        const res2 = await api('/api/staff/' + b.dataset.staff, { method: 'DELETE' });
        if (res2.status === 200) { toast('Staff account removed'); paintStaffRows(); }
        else toast('Could not remove staff account');
      }));
    }).catch(() => { el.innerHTML = '<div class="muted">Could not load staff accounts.</div>'; });
  }

  function addStaffModal() {
    modal(`<h2>Add staff account</h2>
      <div class="grid" style="gap:10px">
        <div class="field"><label>Name</label><input id="s-name" placeholder="e.g. Ward Nurse"></div>
        <div class="field"><label>Email</label><input id="s-email" placeholder="staff@hospital.com"></div>
        <div class="field"><label>Password (min 6 characters)</label><div class="row" style="gap:8px"><input id="s-pass" type="password"><button class="sec" id="s-gen" type="button">Generate</button></div><div class="muted" id="s-gen-note" style="display:none;font-size:12px;margin-top:4px">Auto-generated. Copy it now and hand it to the staff member; it is shown only here.</div></div>
        <div class="field"><label>Role</label><select id="s-role"><option value="staff">Staff (can sign in on tablets)</option><option value="admin">Admin</option></select></div>
        <div class="row" style="justify-content:flex-end"><button class="sec" id="m-cancel">Cancel</button><button id="m-save">Create account</button></div>
      </div>`);
    document.getElementById('m-cancel').onclick = closeModal;
    document.getElementById('s-gen').onclick = () => {
      const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
      const pass = Array.from(crypto.getRandomValues(new Uint8Array(12))).map((b) => chars[b % chars.length]).join('');
      const el = document.getElementById('s-pass');
      el.value = pass; el.type = 'text';
      document.getElementById('s-gen-note').style.display = 'block';
    };
    document.getElementById('m-save').onclick = async () => {
      const body = {
        name: document.getElementById('s-name').value,
        email: document.getElementById('s-email').value,
        password: document.getElementById('s-pass').value,
        role: document.getElementById('s-role').value,
      };
      if (!body.name.trim() || !body.email.trim() || body.password.length < 6) { toast('Name, email and a 6+ character password are required'); return; }
      const res = await api('/api/staff', { method: 'POST', body: JSON.stringify(body) });
      if (res.status === 201) { closeModal(); paintStaffRows(); toast('Staff account created'); }
      else { const j = await res.json().catch(() => ({})); toast(j.error || 'Could not create account (' + res.status + ')'); }
    };
  }

  async function assignTabletModal(deviceId) {
    await refresh();
    const dev = (state.devices || []).find((d) => d.id === deviceId);
    if (!dev) { toast('Tablet not found'); return; }
    const opts = state.patients.map((p) => `<option value="${p.id}">${esc(p.display_name)} · ${esc(p.patient_code || '')} · ${esc(p.bed || '')}</option>`).join('');
    modal(`<h2>Assign tablet</h2>
      <p class="muted">${esc(dev.label || 'Tablet')} ${dev.online ? '(online)' : '(offline right now, will connect when it starts)'}</p>
      <div class="grid" style="gap:10px">
        <div class="field"><label>Patient</label><select id="a-pat">${opts}</select></div>
        <div class="row" style="justify-content:flex-end"><button class="sec" id="m-cancel">Cancel</button><button id="m-save">Assign</button></div>
      </div>`);
    document.getElementById('m-cancel').onclick = closeModal;
    document.getElementById('m-save').onclick = async () => {
      const pid = document.getElementById('a-pat').value;
      if (!pid) { toast('No patient selected'); return; }
      const res = await api('/api/devices/' + deviceId + '/assign', { method: 'POST', body: JSON.stringify({ patient_id: pid }) });
      if (res.status === 200) { closeModal(); toast('Tablet assigned'); await refresh(); renderList(); }
      else toast('Could not assign tablet');
    };
  }

  function addPatientModal() {
    modal(`<h2>Add patient</h2>
      <div class="grid" style="gap:10px">
        <div class="field"><label>Patient name</label><input id="f-name" placeholder="e.g. Rahul Kulkarni"></div>
        <div class="row">
          <div class="field" style="flex:1"><label>Patient ID</label><input id="f-code" placeholder="leave blank for automatic ID"></div>
          <div class="field" style="flex:1"><label>Bed number</label><input id="f-room" placeholder="e.g. W-204"></div>
        </div>
        <div class="row"><div class="field" style="width:110px"><label>Age</label><input id="f-age" type="number" min="0" max="120"></div>
        <div class="field" style="flex:1"><label>Notes (optional)</label><input id="f-notes" placeholder="clinical notes"></div></div>
        <div class="row" style="justify-content:flex-end"><button class="sec" id="m-cancel">Cancel</button><button id="m-save">Create patient</button></div>
      </div>`);
    document.getElementById('m-cancel').onclick = closeModal;
    document.getElementById('m-save').onclick = async () => {
      const body = {
        display_name: document.getElementById('f-name').value,
        patient_code: document.getElementById('f-code').value,
        room: document.getElementById('f-room').value,
        age: parseInt(document.getElementById('f-age').value, 10) || undefined,
        notes: document.getElementById('f-notes').value,
      };
      if (!body.display_name.trim()) { toast('Name is required'); return; }
      if (!body.patient_code.trim()) delete body.patient_code;
      const res = await api('/api/patients', { method: 'POST', body: JSON.stringify(body) });
      if (res.status === 201) { closeModal(); await refresh(); renderList(); toast('Patient added'); const j = await res.json(); openPatient(j.patient.id); }
      else { const j = await res.json().catch(() => ({})); toast(j.error || 'Could not add patient (' + res.status + ')'); }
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
    const online = d.devices.some((x) => x.online);
    const vs = visibleSeries();
    const last = vs.length ? vs[vs.length - 1] : null;
    c.innerHTML = `
      <div class="row" style="justify-content:space-between;margin-bottom:14px">
        <div><button class="sec" id="back">← Patients</button> <h1 style="display:inline;margin-left:8px">${esc(p.display_name)}</h1>
        <div class="muted">Patient ID <code>${esc(p.patient_code || '—')}</code> · Bed ${esc(p.room || '—')} · Age ${p.age == null ? '—' : p.age} ${p.notes ? '· ' + esc(p.notes) : ''}</div></div>
        <div class="row">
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
            <tbody>${bpRowsHtml(d.bp)}</tbody></table>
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
            <h2>Assigned tablet</h2>
            ${(d.devices || []).map((x) => `
              <div class="kv"><span><span class="dot ${x.online ? 'on' : 'off'}"></span> ${esc(x.label || 'tablet')}</span>
              <span class="muted">${x.online ? 'connected' : 'offline · last seen ' + timeAgo(x.last_seen_at)} · camera ${x.camera_streaming ? 'streaming' : 'idle'}</span></div>`).join('') || '<div class="muted">No tablet assigned yet. Staff sign in on the tablet and pick this patient, or assign one from the Tablets panel.</div>'}
            ${(d.devices || []).length ? '<button class="sec danger" id="unassign">Revoke tablet</button>' : ''}
          </div>
          <div class="card">
            <h2>Blood pressure sources</h2>
            <div class="muted">Connect a validated Bluetooth BP monitor (Bluetooth SIG Blood Pressure profile) to the tablet for clinical readings. The tablet also offers an experimental camera-based estimate, clearly marked <span class="badge sim">EST</span> here — it is <strong>not</strong> for medical decisions.</div>
          </div>
        </div>
      </div>`;
    document.getElementById('back').onclick = () => { state.selected = null; state.detail = null; renderList(); };
    const un = document.getElementById('unassign');
    if (un) un.onclick = async () => {
      const dev = (d.devices || [])[0];
      if (!dev || !confirm('Revoke this tablet? The tablet returns to patient selection.')) return;
      const res = await api('/api/devices/' + dev.id + '/assignment', { method: 'DELETE' });
      if (res.status === 200) { toast('Tablet revoked'); openPatient(p.id); }
      else toast('Could not revoke');
    };
    document.getElementById('delpat').onclick = async () => {
      if (!confirm('Delete ' + p.display_name + ' and all its data?')) return;
      const res = await api('/api/patients/' + p.id, { method: 'DELETE' });
      if (res.status === 200) { state.selected = null; state.detail = null; await refresh(); renderList(); }
    };
    document.getElementById('bp-add').onclick = async () => {
      const s = parseInt(document.getElementById('bp-sys').value, 10), dd = parseInt(document.getElementById('bp-dia').value, 10), pl = parseInt(document.getElementById('bp-pul').value, 10);
      if (!s || !dd) { toast('Systolic and diastolic required'); return; }
      const res = await api('/api/patients/' + p.id + '/bp', { method: 'POST', body: JSON.stringify({ systolic: s, diastolic: dd, pulse: pl || undefined }) });
      if (res.status === 201) { const j = await res.json(); state.detail.bp.unshift(j); paintDetailLive(); toast('BP logged'); }
      else toast('Could not log BP');
    };
    paintDetailLive();
  }

  function bpRowsHtml(list) {
    return (list || []).slice(0, 8).map((b) => `<tr><td class="muted">${fmtTime(b.measured_at)}</td><td><strong>${b.systolic}/${b.diastolic}</strong> mmHg</td><td>${b.pulse == null ? '—' : b.pulse}</td><td>${esc(b.source)}${b.is_estimated ? ' <span class="badge sim">EST</span>' : ''}${b.is_simulated ? ' <span class="badge sim">SIM</span>' : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No BP readings yet</td></tr>';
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
      if (bt && state.detail.bp && state.detail.bp.length) bt.innerHTML = bpRowsHtml(state.detail.bp);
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
