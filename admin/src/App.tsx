import {
  ClerkLoaded,
  ClerkLoading,
  SignIn,
  SignedIn,
  SignedOut,
  UserButton,
  useAuth,
  useUser,
} from '@clerk/clerk-react';
import {
  Activity,
  ArrowLeft,
  FileClock,
  HeartPulse,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AuditModal } from './components/AuditModal';
import { BpCard } from './components/BpCard';
import { LiveCameraPanel } from './components/LiveCameraPanel';
import { MoodCard } from './components/MoodCard';
import { PulseWaveform } from './components/PulseWaveform';
import { CONFIG, RTC_CONFIG } from './config';
import { adminApi } from './lib/api';
import type {
  AuditLogRow,
  DashboardStats,
  PatientDetail,
  PatientSummary,
} from './types';

function PulsoMark() {
  return (
    <span className="flex size-9 items-center justify-center rounded-[10px] bg-[#DC2626] text-white">
      <Activity className="size-5" strokeWidth={2} aria-hidden="true" />
    </span>
  );
}

function timeAgo(iso: string | null): string {
  if (!iso) return 'Never';
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (s < 10) return 'Just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

const MOOD_LABEL: Record<string, string> = {
  happy: 'Happy (exp.)',
  sad: 'Sad (exp.)',
  neutral: 'Neutral (exp.)',
  angry: 'Angry (exp.)',
  surprised: 'Surprised (exp.)',
};

function DoctorConsole() {
  const { getToken, signOut } = useAuth();
  const { user, isLoaded } = useUser();
  const getTokenRef = useRef(getToken);
  useEffect(() => {
    getTokenRef.current = getToken;
  }, [getToken]);

  const email = user?.primaryEmailAddress?.emailAddress?.toLowerCase() ?? null;
  const emailVerified = user?.primaryEmailAddress?.verification?.status === 'verified';
  const clientAllowed = email === CONFIG.AUTHORIZED_ADMIN_EMAIL && emailVerified;

  const [serverDenied, setServerDenied] = useState<string | null>(null);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [patients, setPatients] = useState<PatientSummary[]>([]);
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<PatientDetail | null>(null);

  const [wsOk, setWsOk] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);

  // Live telemetry + camera states for selected patient
  const [liveWaveform, setLiveWaveform] = useState<number[]>([]);
  const [liveCamera, setLiveCamera] = useState<'front' | 'rear' | 'none'>('none');
  const [camStreaming, setCamStreaming] = useState(false);
  const [camSwitching, setCamSwitching] = useState(false);
  const [camError, setCamError] = useState<string | null>(null);
  const [fallbackFrame, setFallbackFrame] = useState<string | null>(null);
  const [transport, setTransport] = useState<'connecting' | 'webrtc' | 'fallback' | 'idle'>('idle');
  const [presenceMap, setPresenceMap] = useState<Record<string, { online: boolean; active_camera: 'front' | 'rear' | 'none'; monitoring_mode: string; monitoring_active: boolean; has_front_camera: boolean; has_rear_camera: boolean; has_torch: boolean; concurrent_cameras: boolean }>>({});

  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const watchIdRef = useRef<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  const closePeer = useCallback(() => {
    const pid = selectedIdRef.current;
    if (watchIdRef.current && pid && wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'webrtc_close', patient_id: pid, watch_id: watchIdRef.current }));
    }
    watchIdRef.current = null;
    if (pcRef.current) {
      try { pcRef.current.close(); } catch { /* ignore */ }
      pcRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const loadOverview = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      await adminApi.me(() => getTokenRef.current());
      const [s, p] = await Promise.all([
        adminApi.stats(() => getTokenRef.current()),
        adminApi.listPatients(() => getTokenRef.current()),
      ]);
      setStats(s);
      setPatients(p.patients);
      setLastSync(p.server_time);
      setServerDenied(null);
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 403) {
        setServerDenied(err instanceof Error ? err.message : 'Forbidden: doctor admin account only');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const openPatient = useCallback(async (id: string) => {
    closePeer();
    setSelectedId(id);
    setFallbackFrame(null);
    setCamError(null);
    setTransport('idle');
    setLiveWaveform([]);
    try {
      const d = await adminApi.getPatient(() => getTokenRef.current(), id);
      setDetail(d);
      const wf = d.readings[0]?.waveform_snapshot;
      setLiveWaveform(Array.isArray(wf) ? wf : []);
      const prim = d.devices[0];
      setLiveCamera(prim?.active_camera ?? 'none');
      setCamStreaming(prim?.monitoring_active === true);
    } catch {
      setDetail(null);
    }
  }, [closePeer]);

  const startWebRtcWatch = useCallback((patientId: string) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    closePeer();
    const watchId = `w_${crypto.randomUUID().replace(/-/g, '')}`;
    watchIdRef.current = watchId;
    setTransport('connecting');
    setCamError(null);
    ws.send(JSON.stringify({ type: 'webrtc_watch', patient_id: patientId, watch_id: watchId }));
  }, [closePeer]);

  const handleOffer = useCallback(async (msg: { patient_id: string; watch_id: string; sdp: RTCSessionDescriptionInit }) => {
    if (msg.patient_id !== selectedIdRef.current) return;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    if (pcRef.current) {
      try { pcRef.current.close(); } catch { /* ignore */ }
    }
    watchIdRef.current = msg.watch_id;
    const pc = new RTCPeerConnection(RTC_CONFIG);
    pcRef.current = pc;

    pc.ontrack = (ev) => {
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        void videoRef.current.play().catch(() => {});
      }
      setTransport('webrtc');
      setCamStreaming(true);
    };
    pc.onicecandidate = (ev) => {
      if (!ev.candidate || ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({
        type: 'webrtc_ice',
        patient_id: msg.patient_id,
        watch_id: msg.watch_id,
        candidate: ev.candidate.toJSON(),
      }));
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') setTransport('webrtc');
      else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        setTransport((prev) => (prev === 'webrtc' ? 'fallback' : prev));
      }
    };

    await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    ws.send(JSON.stringify({
      type: 'webrtc_answer',
      patient_id: msg.patient_id,
      watch_id: msg.watch_id,
      sdp: answer,
    }));
  }, []);

  // Connect Cloudflare Durable Object WebSocket relay
  useEffect(() => {
    if (!isLoaded || !clientAllowed) return;
    let cancelled = false;
    let backoff = 1000;
    let timer: number | null = null;

    const connect = async () => {
      if (cancelled) return;
      const tok = await getTokenRef.current();
      if (!tok || cancelled) return;
      const ws = new WebSocket(`${CONFIG.RELAY_WS_BASE}/ws/doctor?token=${encodeURIComponent(tok)}`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (cancelled) { ws.close(); return; }
        backoff = 1000;
        setWsOk(true);
        if (selectedIdRef.current) startWebRtcWatch(selectedIdRef.current);
      };
      ws.onclose = () => {
        setWsOk(false);
        if (cancelled) return;
        timer = window.setTimeout(() => void connect(), backoff);
        backoff = Math.min(backoff * 2, 15000);
      };
      ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
      ws.onmessage = (ev) => {
        let msg: Record<string, unknown>;
        try { msg = JSON.parse(String(ev.data)); } catch { return; }
        const type = String(msg.type || '');
        const pid = String(msg.patient_id || '');

        if (type === 'presence_snapshot' && Array.isArray(msg.devices)) {
          const next: typeof presenceMap = {};
          for (const d of msg.devices as Array<Record<string, unknown>>) {
            next[String(d.patient_id)] = {
              online: d.online === true,
              active_camera: (d.active_camera === 'front' || d.active_camera === 'rear') ? d.active_camera : 'none',
              monitoring_mode: String(d.monitoring_mode || 'idle'),
              monitoring_active: d.monitoring_active === true,
              has_front_camera: d.has_front_camera !== false,
              has_rear_camera: d.has_rear_camera !== false,
              has_torch: d.has_torch !== false,
              concurrent_cameras: d.concurrent_cameras === true,
            };
          }
          setPresenceMap(next);
        } else if (type === 'device_status' && pid) {
          setPresenceMap((prev) => ({
            ...prev,
            [pid]: {
              online: msg.online === true,
              active_camera: (msg.active_camera === 'front' || msg.active_camera === 'rear') ? msg.active_camera : 'none',
              monitoring_mode: String(msg.monitoring_mode || 'idle'),
              monitoring_active: msg.monitoring_active === true,
              has_front_camera: msg.has_front_camera !== false,
              has_rear_camera: msg.has_rear_camera !== false,
              has_torch: msg.has_torch !== false,
              concurrent_cameras: msg.concurrent_cameras === true,
            },
          }));
          if (pid === selectedIdRef.current) {
            if (msg.active_camera === 'front' || msg.active_camera === 'rear' || msg.active_camera === 'none') {
              setLiveCamera(msg.active_camera);
            }
            if (msg.online === false) setTransport('idle');
          }
        } else if (type === 'reading' && pid) {
          const reading = {
            id: Date.now(),
            patient_id: pid,
            mode: (msg.mode === 'face' ? 'face' : 'fingertip') as 'face' | 'fingertip',
            bpm: Number(msg.bpm),
            signal_quality: typeof msg.signal_quality === 'number' ? msg.signal_quality : null,
            hrv_rmssd: typeof msg.hrv_rmssd === 'number' ? msg.hrv_rmssd : null,
            hrv_sdnn: typeof msg.hrv_sdnn === 'number' ? msg.hrv_sdnn : null,
            respiratory_rate: typeof msg.respiratory_rate === 'number' ? msg.respiratory_rate : null,
            perfusion_index: typeof msg.perfusion_index === 'number' ? msg.perfusion_index : null,
            stress_index: typeof msg.stress_index === 'number' ? msg.stress_index : null,
            rhythm_regularity: typeof msg.rhythm_regularity === 'number' ? msg.rhythm_regularity : null,
            dominant_channel: typeof msg.dominant_channel === 'string' ? msg.dominant_channel : null,
            state: typeof msg.state === 'string' ? msg.state : null,
            waveform_snapshot: Array.isArray(msg.waveform_snapshot) ? (msg.waveform_snapshot as number[]) : undefined,
            is_simulated: msg.is_simulated === true,
            measured_at: String(msg.ts || new Date().toISOString()),
          };
          setPatients((prev) => prev.map((p) => p.id === pid ? { ...p, last_reading: reading, device_online: true } : p));
          if (pid === selectedIdRef.current) {
            if (reading.waveform_snapshot?.length) setLiveWaveform(reading.waveform_snapshot);
            setDetail((prev) => prev ? { ...prev, readings: [reading, ...prev.readings].slice(0, 200) } : prev);
          }
        } else if (type === 'bp' && pid) {
          const rec = {
            id: Date.now(),
            patient_id: pid,
            systolic: Number(msg.systolic),
            diastolic: Number(msg.diastolic),
            pulse: typeof msg.pulse === 'number' ? msg.pulse : null,
            signal_quality: typeof msg.signal_quality === 'number' ? msg.signal_quality : null,
            source: (msg.source === 'bluetooth_cuff' || msg.source === 'manual_cuff' ? msg.source : 'experimental_optical') as 'experimental_optical' | 'bluetooth_cuff' | 'manual_cuff',
            is_experimental: msg.source !== 'bluetooth_cuff' && msg.source !== 'manual_cuff',
            notes: null,
            is_simulated: msg.is_simulated === true,
            measured_at: String(msg.ts || new Date().toISOString()),
          };
          setPatients((prev) => prev.map((p) => p.id === pid ? { ...p, last_bp: rec } : p));
          if (pid === selectedIdRef.current) {
            setDetail((prev) => prev ? { ...prev, bp: [rec, ...prev.bp].slice(0, 100) } : prev);
          }
        } else if (type === 'mood' && pid) {
          const rec = {
            id: Date.now(),
            patient_id: pid,
            category: String(msg.category) as 'happy' | 'sad' | 'neutral' | 'angry' | 'surprised',
            confidence: typeof msg.confidence === 'number' ? msg.confidence : null,
            source: 'mlkit_on_device',
            guardian_consent_verified: msg.guardian_consent_verified === true,
            is_experimental: true,
            is_simulated: msg.is_simulated === true,
            measured_at: String(msg.ts || new Date().toISOString()),
          };
          setPatients((prev) => prev.map((p) => p.id === pid ? { ...p, last_mood: rec } : p));
          if (pid === selectedIdRef.current) {
            setDetail((prev) => prev ? { ...prev, moods: [rec, ...prev.moods].slice(0, 100) } : prev);
          }
        } else if (type === 'camera_state' && pid === selectedIdRef.current) {
          setCamSwitching(false);
          setCamError(null);
          if (msg.camera === 'front' || msg.camera === 'rear' || msg.camera === 'none') setLiveCamera(msg.camera);
          setCamStreaming(msg.streaming === true);
        } else if ((type === 'camera_error' || type === 'device_unreachable') && pid === selectedIdRef.current) {
          setCamSwitching(false);
          setCamError(String(msg.error || 'Requested camera is unavailable'));
        } else if (type === 'frame' && pid === selectedIdRef.current && typeof msg.jpeg_b64 === 'string') {
          setFallbackFrame(`data:image/jpeg;base64,${msg.jpeg_b64}`);
          if (msg.camera === 'front' || msg.camera === 'rear') setLiveCamera(msg.camera);
          setTransport((prev) => (prev === 'webrtc' ? prev : 'fallback'));
        } else if (type === 'webrtc_offer' && msg.sdp) {
          void handleOffer({
            patient_id: pid,
            watch_id: String(msg.watch_id || ''),
            sdp: msg.sdp as RTCSessionDescriptionInit,
          });
        } else if (type === 'webrtc_ice' && msg.candidate && pcRef.current) {
          void pcRef.current.addIceCandidate(new RTCIceCandidate(msg.candidate as RTCIceCandidateInit)).catch(() => {});
        } else if (type === 'monitoring_revoked' && pid === selectedIdRef.current) {
          closePeer();
          setTransport('idle');
          setCamStreaming(false);
          setLiveCamera('none');
          setFallbackFrame(null);
          void loadOverview(true);
        }
      };
    };

    void connect();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      closePeer();
      wsRef.current?.close();
    };
  }, [isLoaded, clientAllowed, closePeer, handleOffer, loadOverview, startWebRtcWatch]);

  useEffect(() => {
    if (!isLoaded || !clientAllowed) return;
    void loadOverview(false);
    const interval = window.setInterval(() => {
      if (!document.hidden) void loadOverview(true);
    }, 10_000);
    return () => window.clearInterval(interval);
  }, [isLoaded, clientAllowed, loadOverview]);

  useEffect(() => {
    if (selectedId && wsOk) {
      startWebRtcWatch(selectedId);
    }
  }, [selectedId, wsOk, startWebRtcWatch]);

  const handleSwitchCamera = async (camera: 'front' | 'rear') => {
    if (!selectedId) return;
    setCamSwitching(true);
    setCamError(null);
    void adminApi.requestCameraSwitch(() => getTokenRef.current(), selectedId, camera).catch(() => {});
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({
        type: 'camera_switch',
        patient_id: selectedId,
        camera,
        request_id: crypto.randomUUID(),
      }));
    } else {
      setCamSwitching(false);
      setCamError('Live relay socket is reconnecting — retry in a moment.');
    }
    window.setTimeout(() => setCamSwitching(false), 5000);
  };

  const handleRevoke = async () => {
    if (!selectedId) return;
    closePeer();
    setTransport('idle');
    setFallbackFrame(null);
    await adminApi.revokeMonitoring(() => getTokenRef.current(), selectedId);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'revoke_monitoring', patient_id: selectedId }));
    }
    await openPatient(selectedId);
    await loadOverview(true);
  };

  const filteredPatients = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return patients;
    return patients.filter(
      (p) =>
        p.full_name.toLowerCase().includes(q) ||
        p.username.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        (p.room ?? '').toLowerCase().includes(q),
    );
  }, [patients, search]);

  if (!isLoaded) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <div className="flex items-center gap-3 rounded-2xl border border-[#E5E7EB] bg-white px-5 py-3.5 text-sm text-[#4B5563]">
          <HeartPulse className="size-4 text-[#DC2626]" strokeWidth={1.75} />
          <span>Loading doctor console</span>
        </div>
      </div>
    );
  }

  if (!clientAllowed || serverDenied) {
    return (
      <div className="flex min-h-dvh items-center justify-center p-6">
        <div className="max-w-md rounded-2xl border border-[#FECACA] bg-white p-7 text-center">
          <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-xl bg-[#FEF2F2] text-[#DC2626]">
            <ShieldAlert className="size-6" strokeWidth={1.75} />
          </div>
          <h1 className="text-lg font-medium text-[#111827]">Access restricted</h1>
          <p className="mt-2 text-sm text-[#4B5563]">
            This doctor monitoring console is restricted to <span className="font-mono-num font-medium text-[#111827]">{CONFIG.AUTHORIZED_ADMIN_EMAIL}</span>.
            {email ? ` You are signed in as ${email}.` : ''}
          </p>
          <button
            type="button"
            onClick={() => void signOut()}
            className="mt-5 min-h-10 rounded-[10px] bg-[#DC2626] px-5 text-sm font-medium text-white hover:bg-[#B91C1C]"
          >
            Sign out
          </button>
        </div>
      </div>
    );
  }

  const enrichedPatients = filteredPatients.map((p) => {
    const live = presenceMap[p.id];
    return live
      ? {
          ...p,
          device_online: live.online,
          active_camera: live.active_camera,
          monitoring_mode: live.monitoring_mode,
          monitoring_active: live.monitoring_active,
        }
      : p;
  });

  const onlineCount = patients.filter((p) => presenceMap[p.id]?.online ?? p.device_online).length;
  const activeHrCount = patients.filter((p) => {
    const l = presenceMap[p.id];
    return (l?.online ?? p.device_online) && (l?.monitoring_mode ?? p.monitoring_mode) === 'heartbeat';
  }).length;
  const availCamCount = patients.filter((p) => (presenceMap[p.id]?.online ?? p.device_online) && !p.monitoring_revoked).length;

  const selectedLive = selectedId ? presenceMap[selectedId] : undefined;
  const selectedDevice = detail?.devices[0] ?? null;
  const selectedOnline = selectedLive?.online ?? selectedDevice?.online ?? false;
  const latestReading = detail?.readings[0] ?? null;

  return (
    <div className="min-h-dvh bg-[#F9FAFB]">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-[#E5E7EB] bg-white">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-6 py-3">
          <button
            type="button"
            onClick={() => { closePeer(); setSelectedId(null); setDetail(null); }}
            className="flex items-center gap-3 text-left"
          >
            <PulsoMark />
            <div>
              <div className="text-sm font-semibold tracking-tight text-[#111827]">Pulso Hospital</div>
              <div className="text-xs text-[#6B7280]">Doctor monitoring console</div>
            </div>
          </button>

          <div className="flex items-center gap-3">
            <span className="hidden items-center gap-2 rounded-full border border-[#E5E7EB] bg-[#F9FAFB] px-3 py-1 text-xs text-[#4B5563] sm:inline-flex">
              <span className={`size-1.5 rounded-full ${wsOk ? 'bg-[#15803D]' : 'bg-[#B45309]'}`} />
              <span>{wsOk ? 'Realtime relay connected' : 'Reconnecting'}</span>
            </span>

            <button
              type="button"
              onClick={async () => {
                setAuditOpen(true);
                const r = await adminApi.getAuditLogs(() => getTokenRef.current()).catch(() => ({ logs: [] }));
                setAuditLogs(r.logs);
              }}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-[10px] border border-[#E5E7EB] bg-white px-3 text-xs font-medium text-[#4B5563] hover:bg-[#F9FAFB]"
            >
              <FileClock className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
              <span className="hidden sm:inline">Audit log</span>
            </button>

            <button
              type="button"
              disabled={refreshing}
              onClick={() => {
                void loadOverview(false);
                if (selectedId) void openPatient(selectedId);
              }}
              aria-label="Refresh dashboard"
              className="inline-flex min-h-9 items-center gap-1.5 rounded-[10px] border border-[#E5E7EB] bg-white px-3 text-xs font-medium text-[#4B5563] hover:bg-[#F9FAFB] disabled:opacity-50"
            >
              <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} strokeWidth={1.6} />
            </button>

            <UserButton />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] px-6 py-6">
        {!selectedId ? (
          <>
            {/* Overview Heading */}
            <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
              <div>
                <h1 className="text-xl font-medium text-[#111827]">Live ward overview</h1>
                <p className="mt-1 text-sm text-[#6B7280]">
                  Last sync <span className="font-mono-num">{lastSync ? timeAgo(lastSync) : '—'}</span> · Authorized doctor {email}
                </p>
              </div>
              <div className="relative w-full max-w-xs">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#6B7280]" strokeWidth={1.6} />
                <input
                  type="search"
                  placeholder="Search patient, username, or ID"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="min-h-10 w-full rounded-[10px] border border-[#E5E7EB] bg-white pl-9 pr-3 text-sm text-[#111827] focus:border-[#DC2626] focus:outline-none"
                />
              </div>
            </div>

            {/* KPI Strip — pure numbers */}
            <section className="mb-6 grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-7">
              {[
                { label: 'Registered', value: stats?.registered_patients ?? patients.length },
                { label: 'Online', value: onlineCount, accent: onlineCount > 0 },
                { label: 'Heartbeat live', value: activeHrCount },
                { label: 'Cameras ready', value: availCamCount },
                { label: 'Mood results', value: stats?.mood_results_count ?? 0 },
                { label: 'BP readings', value: stats?.bp_readings_count ?? 0 },
                { label: 'Disconnected', value: Math.max(0, (stats?.registered_patients ?? patients.length) - onlineCount) },
              ].map((k) => (
                <div key={k.label} className="rounded-2xl border border-[#E5E7EB] bg-white px-4 py-3.5">
                  <div className="text-xs text-[#6B7280]">{k.label}</div>
                  <div className={`mt-1 font-mono-num text-2xl font-medium ${k.accent ? 'text-[#15803D]' : 'text-[#111827]'}`}>
                    {k.value}
                  </div>
                </div>
              ))}
            </section>

            {/* Patient Table */}
            <section className="overflow-hidden rounded-2xl border border-[#E5E7EB] bg-white">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#E5E7EB] bg-[#F9FAFB] text-xs text-[#6B7280]">
                      <th className="px-5 py-3 font-medium">Patient</th>
                      <th className="px-4 py-3 font-medium">Age / Gender</th>
                      <th className="px-4 py-3 font-medium">Patient ID</th>
                      <th className="px-4 py-3 font-medium">Device</th>
                      <th className="px-4 py-3 font-medium">Latest BPM</th>
                      <th className="px-4 py-3 font-medium">Latest BP</th>
                      <th className="px-4 py-3 font-medium">Expression</th>
                      <th className="px-5 py-3 font-medium">Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading && (
                      <tr><td colSpan={8} className="px-5 py-10 text-center text-sm text-[#6B7280]">Loading patients...</td></tr>
                    )}
                    {!loading && enrichedPatients.length === 0 && (
                      <tr>
                        <td colSpan={8} className="px-5 py-12 text-center text-sm text-[#6B7280]">
                          No registered patients yet. Patients create their own account directly inside the Pulso Android tablet app — no pairing code required.
                        </td>
                      </tr>
                    )}
                    {enrichedPatients.map((p) => (
                      <tr
                        key={p.id}
                        tabIndex={0}
                        onClick={() => void openPatient(p.id)}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') void openPatient(p.id); }}
                        className="cursor-pointer border-b border-[#F3F4F6] transition-colors last:border-0 hover:bg-[#FEF2F2]/50 focus:bg-[#FEF2F2]/70 focus:outline-none"
                      >
                        <td className="px-5 py-3.5">
                          <div className="font-medium text-[#111827]">{p.full_name}</div>
                          <div className="font-mono-num text-xs text-[#6B7280]">
                            @{p.username}{p.room ? ` · ${p.room}` : ''}{p.is_minor ? ' · Minor' : ''}
                          </div>
                        </td>
                        <td className="px-4 py-3.5 text-[#4B5563]">
                          <span className="font-mono-num">{p.age}y</span> · {p.gender.replace(/_/g, ' ')}
                        </td>
                        <td className="px-4 py-3.5 font-mono-num text-xs text-[#6B7280]">{p.id.slice(0, 8)}</td>
                        <td className="px-4 py-3.5">
                          <span className="inline-flex items-center gap-2 text-xs font-medium text-[#111827]">
                            <span className={`size-2 rounded-full ${p.device_online ? 'bg-[#15803D]' : 'bg-[#9CA3AF]'}`} />
                            {p.device_online ? 'Online' : 'Offline'}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 font-mono-num">
                          {p.last_reading ? (
                            <span className="font-medium text-[#DC2626]">{Math.round(Number(p.last_reading.bpm))} bpm</span>
                          ) : (
                            <span className="text-[#9CA3AF]">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 font-mono-num text-xs text-[#4B5563]">
                          {p.last_bp ? (
                            <span>
                              {p.last_bp.systolic}/{p.last_bp.diastolic}
                              {p.last_bp.is_experimental ? <span className="ml-1 text-[#B45309]">(exp.)</span> : null}
                            </span>
                          ) : (
                            <span className="text-[#9CA3AF]">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-xs text-[#4B5563]">
                          {p.last_mood ? (MOOD_LABEL[p.last_mood.category] ?? p.last_mood.category) : <span className="text-[#9CA3AF]">—</span>}
                        </td>
                        <td className="px-5 py-3.5 font-mono-num text-xs text-[#6B7280]">
                          {timeAgo(p.last_reading?.measured_at ?? p.last_seen_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        ) : !detail ? (
          <div className="rounded-2xl border border-[#E5E7EB] bg-white p-10 text-center text-sm text-[#6B7280]">
            Loading patient telemetry...
          </div>
        ) : (
          /* ── Patient Monitoring Detail View ── */
          <div>
            <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => { closePeer(); setSelectedId(null); setDetail(null); }}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-[10px] border border-[#E5E7EB] bg-white px-3 text-sm font-medium text-[#4B5563] hover:bg-[#F9FAFB]"
                >
                  <ArrowLeft className="size-4" strokeWidth={1.6} />
                  <span>Patients</span>
                </button>
                <div>
                  <h1 className="text-xl font-medium text-[#111827]">{detail.patient.full_name}</h1>
                  <div className="font-mono-num text-xs text-[#6B7280]">
                    @{detail.patient.username} · {detail.patient.age}y {detail.patient.gender.replace(/_/g, ' ')} · ID {detail.patient.id.slice(0, 8)}
                    {detail.patient.room ? ` · Room ${detail.patient.room}` : ''}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-2 rounded-full border border-[#E5E7EB] bg-white px-3 py-1.5 text-xs font-medium text-[#111827]">
                  <span className={`size-2 rounded-full ${selectedOnline ? 'bg-[#15803D]' : 'bg-[#9CA3AF]'}`} />
                  {selectedOnline ? 'Tablet connected' : 'Tablet offline'}
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    if (!confirm(`Delete ${detail.patient.full_name} and all recorded telemetry?`)) return;
                    closePeer();
                    await adminApi.deletePatient(() => getTokenRef.current(), detail.patient.id);
                    setSelectedId(null);
                    setDetail(null);
                    await loadOverview(false);
                  }}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] px-3 text-xs font-medium text-[#B91C1C] hover:bg-[#FEE2E2]"
                >
                  <Trash2 className="size-3.5" strokeWidth={1.6} />
                  <span>Delete</span>
                </button>
              </div>
            </div>

            <div className="grid gap-5 lg:grid-cols-12">
              {/* Left 7 columns: Heart rate + Waveform + History */}
              <div className="space-y-5 lg:col-span-7">
                <section className="rounded-2xl border border-[#E5E7EB] bg-white p-6">
                  <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
                    <div>
                      <div className="text-xs text-[#6B7280]">Heart rate (optical PPG)</div>
                      <div className="mt-1 flex items-baseline gap-2">
                        <span className="font-mono-num text-6xl font-medium leading-none tracking-tight text-[#DC2626]">
                          {latestReading ? Math.round(Number(latestReading.bpm)) : '—'}
                        </span>
                        <span className="text-sm font-medium text-[#6B7280]">BPM</span>
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-4 text-right">
                      <div>
                        <div className="text-[11px] text-[#6B7280]">Signal quality</div>
                        <div className="font-mono-num text-base font-medium text-[#111827]">
                          {latestReading?.signal_quality != null ? `${latestReading.signal_quality}%` : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#6B7280]">HRV (RMSSD)</div>
                        <div className="font-mono-num text-base font-medium text-[#111827]">
                          {latestReading?.hrv_rmssd != null ? `${latestReading.hrv_rmssd} ms` : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#6B7280]">Resp. rate</div>
                        <div className="font-mono-num text-base font-medium text-[#111827]">
                          {latestReading?.respiratory_rate != null ? `${latestReading.respiratory_rate}/m` : '—'}
                        </div>
                      </div>
                    </div>
                  </div>

                  <PulseWaveform
                    samples={liveWaveform}
                    active={selectedOnline && (selectedLive?.monitoring_mode === 'heartbeat' || camStreaming)}
                  />

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[#6B7280]">
                    <span>
                      Channel: <span className="font-mono-num text-[#111827]">{latestReading?.dominant_channel ?? '—'}</span>
                      {' · '}Perfusion: <span className="font-mono-num text-[#111827]">{latestReading?.perfusion_index != null ? `${latestReading.perfusion_index}%` : '—'}</span>
                    </span>
                    <span className="font-mono-num">
                      {latestReading ? `Updated ${timeAgo(latestReading.measured_at)}` : 'No readings yet'}
                    </span>
                  </div>
                </section>

                <section className="rounded-2xl border border-[#E5E7EB] bg-white p-5">
                  <h2 className="mb-3 text-sm font-medium text-[#111827]">Measurement history</h2>
                  <div className="max-h-64 overflow-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-[#E5E7EB] text-[#6B7280]">
                          <th className="py-2 font-medium">Time</th>
                          <th className="py-2 font-medium">BPM</th>
                          <th className="py-2 font-medium">SQI</th>
                          <th className="py-2 font-medium">HRV</th>
                          <th className="py-2 font-medium">Resp</th>
                          <th className="py-2 font-medium">Mode</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.readings.length === 0 && (
                          <tr><td colSpan={6} className="py-6 text-center text-[#6B7280]">No measurements recorded yet</td></tr>
                        )}
                        {detail.readings.slice(0, 25).map((r) => (
                          <tr key={r.id} className="border-b border-[#F3F4F6] last:border-0">
                            <td className="py-2 font-mono-num text-[#6B7280]">{new Date(r.measured_at).toLocaleTimeString()}</td>
                            <td className="py-2 font-mono-num font-medium text-[#111827]">
                              {Number(r.bpm).toFixed(1)}{r.is_simulated ? ' · SIM' : ''}
                            </td>
                            <td className="py-2 font-mono-num text-[#4B5563]">{r.signal_quality != null ? `${r.signal_quality}%` : '—'}</td>
                            <td className="py-2 font-mono-num text-[#4B5563]">{r.hrv_rmssd != null ? `${r.hrv_rmssd}` : '—'}</td>
                            <td className="py-2 font-mono-num text-[#4B5563]">{r.respiratory_rate != null ? `${r.respiratory_rate}` : '—'}</td>
                            <td className="py-2 text-[#4B5563]">{r.mode}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>

              {/* Right 5 columns: Live camera + BP + Mood */}
              <div className="space-y-5 lg:col-span-5">
                <LiveCameraPanel
                  videoRef={videoRef}
                  fallbackFrame={fallbackFrame}
                  online={selectedOnline}
                  monitoringRevoked={selectedDevice?.monitoring_revoked === true}
                  activeCamera={liveCamera}
                  transport={transport}
                  concurrentSupported={selectedLive?.concurrent_cameras ?? selectedDevice?.concurrent_cameras ?? false}
                  hasFront={selectedLive?.has_front_camera ?? selectedDevice?.has_front_camera ?? true}
                  hasRear={selectedLive?.has_rear_camera ?? selectedDevice?.has_rear_camera ?? true}
                  switching={camSwitching}
                  cameraError={camError}
                  onSwitchCamera={(cam) => void handleSwitchCamera(cam)}
                  onReconnectStream={() => selectedId && startWebRtcWatch(selectedId)}
                  onRevokeMonitoring={() => void handleRevoke()}
                />

                <BpCard
                  records={detail.bp}
                  onLogBp={async (input) => {
                    const row = await adminApi.logBp(() => getTokenRef.current(), detail.patient.id, input);
                    setDetail((prev) => prev ? { ...prev, bp: [row, ...prev.bp] } : prev);
                  }}
                />

                <MoodCard
                  records={detail.moods}
                  isMinor={detail.patient.is_minor}
                  moodConsent={detail.consents['mood_detection_child']}
                />
              </div>
            </div>
          </div>
        )}
      </main>

      <AuditModal open={auditOpen} logs={auditLogs} onClose={() => setAuditOpen(false)} />
    </div>
  );
}

export default function App() {
  return (
    <>
      <ClerkLoading>
        <div className="flex min-h-dvh items-center justify-center bg-[#F9FAFB]">
          <div className="flex items-center gap-3 rounded-2xl border border-[#E5E7EB] bg-white px-5 py-3.5 text-sm text-[#4B5563]">
            <HeartPulse className="size-4 text-[#DC2626]" strokeWidth={1.75} />
            <span>Pulso Hospital</span>
          </div>
        </div>
      </ClerkLoading>
      <ClerkLoaded>
        <SignedOut>
          <div className="flex min-h-dvh flex-col items-center justify-center bg-[#F9FAFB] px-4 py-10">
            <div className="mb-6 flex items-center gap-3">
              <PulsoMark />
              <div>
                <h1 className="text-lg font-semibold tracking-tight text-[#111827]">Pulso Hospital</h1>
                <p className="text-xs text-[#6B7280]">Authorized doctor monitoring console</p>
              </div>
            </div>
            <SignIn routing="hash" />
            <p className="mt-5 max-w-sm text-center text-xs text-[#6B7280]">
              Restricted strictly to the authorized clinician account (<span className="font-mono-num">{CONFIG.AUTHORIZED_ADMIN_EMAIL}</span>). Patients register directly in the Pulso Android app.
            </p>
          </div>
        </SignedOut>
        <SignedIn>
          <DoctorConsole />
        </SignedIn>
      </ClerkLoaded>
    </>
  );
}
