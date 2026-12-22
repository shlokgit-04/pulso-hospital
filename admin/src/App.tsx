import {
  ClerkLoaded,
  ClerkLoading,
  Show,
  SignIn,
  UserButton,
  useAuth,
  useUser,
} from '@clerk/react';
import {
  Activity,
  FileClock,
  HeartPulse,
  RefreshCw,
  Search,
  ShieldAlert,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AuditModal } from './components/AuditModal';
import { FullScreenCameraMonitor, type StreamStats } from './components/FullScreenCameraMonitor';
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

const EMPTY_STATS: StreamStats = {
  fps: 0,
  bitrateKbps: 0,
  rttMs: null,
  quality: 'Idle',
  resolution: null,
};

interface PresenceEntry {
  online: boolean;
  active_camera: 'front' | 'rear' | 'none';
  monitoring_mode: string;
  monitoring_active: boolean;
  doctor_camera_active: boolean;
  doctor_heartbeat_active: boolean;
  patient_selftest_active: boolean;
  has_front_camera: boolean;
  has_rear_camera: boolean;
  has_torch: boolean;
  concurrent_cameras: boolean;
  app_version?: string | null;
}

function DoctorConsole() {
  const { getToken, signOut } = useAuth();
  const { user, isLoaded } = useUser();
  const getTokenRef = useRef(getToken);
  useEffect(() => { getTokenRef.current = getToken; }, [getToken]);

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
  const [wsReconnecting, setWsReconnecting] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);

  // Separate camera & heartbeat monitoring states for the open patient
  const [doctorCameraActive, setDoctorCameraActive] = useState(false);
  const [doctorHeartbeatActive, setDoctorHeartbeatActive] = useState(false);
  const [patientSelfTestActive, setPatientSelfTestActive] = useState(false);
  const [liveWaveform, setLiveWaveform] = useState<number[]>([]);
  const [liveCamera, setLiveCamera] = useState<'front' | 'rear' | 'none'>('none');
  const [camSwitching, setCamSwitching] = useState(false);
  const [camError, setCamError] = useState<string | null>(null);
  const [resourceNote, setResourceNote] = useState<string | null>(null);
  const [fallbackFrame, setFallbackFrame] = useState<string | null>(null);
  const [transport, setTransport] = useState<'connecting' | 'webrtc' | 'fallback' | 'idle'>('idle');
  const [streamStats, setStreamStats] = useState<StreamStats>(EMPTY_STATS);
  const [presenceMap, setPresenceMap] = useState<Record<string, PresenceEntry>>({});

  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const watchIdRef = useRef<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const prevBytesRef = useRef<{ bytes: number; ts: number; frames: number } | null>(null);
  const statsTimerRef = useRef<number | null>(null);
  useEffect(() => { selectedIdRef.current = selectedId; }, [selectedId]);

  const stopStatsTimer = useCallback(() => {
    if (statsTimerRef.current !== null) {
      window.clearInterval(statsTimerRef.current);
      statsTimerRef.current = null;
    }
    prevBytesRef.current = null;
    setStreamStats(EMPTY_STATS);
  }, []);

  const startStatsTimer = useCallback((pc: RTCPeerConnection) => {
    stopStatsTimer();
    statsTimerRef.current = window.setInterval(async () => {
      if (pc.connectionState !== 'connected') return;
      try {
        const report = await pc.getStats();
        let bytes = 0;
        let frames = 0;
        let fps = 0;
        let rttMs: number | null = null;
        let resolution: string | null = null;
        let packetsLost = 0;
        let packetsReceived = 0;

        report.forEach((stat) => {
          if (stat.type === 'inbound-rtp' && stat.kind === 'video') {
            bytes = Number(stat.bytesReceived || 0);
            frames = Number(stat.framesDecoded || 0);
            if (typeof stat.framesPerSecond === 'number') fps = Math.round(stat.framesPerSecond);
            packetsLost = Number(stat.packetsLost || 0);
            packetsReceived = Number(stat.packetsReceived || 0);
            if (stat.frameWidth && stat.frameHeight) {
              resolution = `${stat.frameWidth}×${stat.frameHeight}`;
            }
          } else if (stat.type === 'candidate-pair' && stat.state === 'succeeded' && typeof stat.currentRoundTripTime === 'number') {
            rttMs = Math.round(stat.currentRoundTripTime * 1000);
          }
        });

        const now = Date.now();
        let bitrateKbps = 0;
        if (prevBytesRef.current) {
          const dtSec = Math.max(0.1, (now - prevBytesRef.current.ts) / 1000);
          bitrateKbps = Math.max(0, Math.round(((bytes - prevBytesRef.current.bytes) * 8) / (dtSec * 1000)));
          if (!fps) fps = Math.max(0, Math.round((frames - prevBytesRef.current.frames) / dtSec));
        }
        prevBytesRef.current = { bytes, ts: now, frames };

        const totalPkts = packetsReceived + packetsLost;
        const lossPct = totalPkts > 0 ? (packetsLost / totalPkts) * 100 : 0;
        const quality: StreamStats['quality'] =
          fps >= 15 && lossPct < 3 && (rttMs === null || rttMs < 250)
            ? 'Good'
            : fps >= 8 && lossPct < 8
              ? 'Fair'
              : 'Poor';

        setStreamStats({ fps, bitrateKbps, rttMs, quality, resolution });
      } catch {
        // ignore transient stats errors
      }
    }, 1500);
  }, [stopStatsTimer]);

  const closePeer = useCallback((notifyLeave = false) => {
    stopStatsTimer();
    const pid = selectedIdRef.current;
    if (watchIdRef.current && pid && wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'webrtc_close', patient_id: pid, watch_id: watchIdRef.current }));
    }
    if (notifyLeave && wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'watch_leave' }));
    }
    watchIdRef.current = null;
    if (pcRef.current) {
      try { pcRef.current.close(); } catch { /* ignore */ }
      pcRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
  }, [stopStatsTimer]);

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
      if ((err as { status?: number }).status === 403) {
        setServerDenied(err instanceof Error ? err.message : 'Forbidden');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const startWebRtcWatch = useCallback((patientId: string) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    closePeer(false);
    const watchId = `w_${crypto.randomUUID().replace(/-/g, '')}`;
    watchIdRef.current = watchId;
    setTransport('connecting');
    setCamError(null);
    setDoctorCameraActive(true);
    ws.send(JSON.stringify({ type: 'webrtc_watch', patient_id: patientId, watch_id: watchId }));
  }, [closePeer]);

  const openPatient = useCallback(async (id: string) => {
    closePeer(false);
    setSelectedId(id);
    setFallbackFrame(null);
    setCamError(null);
    setResourceNote(null);
    setTransport('idle');
    setLiveWaveform([]);
    setDoctorHeartbeatActive(false); // Heartbeat HUD starts OFF by default — camera ONLY!
    setDoctorCameraActive(true);     // Full-screen camera opens immediately!
    try {
      const d = await adminApi.getPatient(() => getTokenRef.current(), id);
      setDetail(d);
      const prim = d.devices[0];
      setLiveCamera(prim?.active_camera ?? 'none');
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        startWebRtcWatch(id);
      }
    } catch {
      setDetail(null);
    }
  }, [closePeer, startWebRtcWatch]);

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
      // Minimize browser video playback buffer for ultra-low latency
      const recv = ev.receiver as RTCRtpReceiver & { playoutDelayHint?: number };
      if (recv && 'playoutDelayHint' in recv) recv.playoutDelayHint = 0;

      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        void videoRef.current.play().catch(() => {});
      }
      setTransport('webrtc');
      startStatsTimer(pc);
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
      if (pc.connectionState === 'connected') {
        setTransport('webrtc');
        startStatsTimer(pc);
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        stopStatsTimer();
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
  }, [startStatsTimer, stopStatsTimer]);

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
        setWsReconnecting(false);
        if (selectedIdRef.current) startWebRtcWatch(selectedIdRef.current);
      };
      ws.onclose = () => {
        setWsOk(false);
        if (cancelled) return;
        setWsReconnecting(true);
        timer = window.setTimeout(() => void connect(), backoff);
        backoff = Math.min(backoff * 2, 15000);
      };
      ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
      ws.onmessage = (ev) => {
        let msg: Record<string, unknown>;
        try { msg = JSON.parse(String(ev.data)); } catch { return; }
        const type = String(msg.type || '');
        const pid = String(msg.patient_id || '');

        const toPresence = (d: Record<string, unknown>): PresenceEntry => ({
          online: d.online !== false,
          active_camera: (d.active_camera === 'front' || d.active_camera === 'rear') ? d.active_camera : 'none',
          monitoring_mode: String(d.monitoring_mode || 'idle'),
          monitoring_active: d.monitoring_active === true,
          doctor_camera_active: d.doctor_camera_active === true,
          doctor_heartbeat_active: d.doctor_heartbeat_active === true,
          patient_selftest_active: d.patient_selftest_active === true,
          has_front_camera: d.has_front_camera !== false,
          has_rear_camera: d.has_rear_camera !== false,
          has_torch: d.has_torch !== false,
          concurrent_cameras: d.concurrent_cameras === true,
          app_version: typeof d.app_version === 'string' ? d.app_version : null,
        });

        if (type === 'presence_snapshot' && Array.isArray(msg.devices)) {
          const next: Record<string, PresenceEntry> = {};
          for (const d of msg.devices as Array<Record<string, unknown>>) next[String(d.patient_id)] = toPresence(d);
          setPresenceMap(next);
        } else if ((type === 'device_status' || type === 'session_state') && pid) {
          const entry = toPresence(msg);
          setPresenceMap((prev) => ({ ...prev, [pid]: entry }));
          if (pid === selectedIdRef.current) {
            if (msg.active_camera === 'front' || msg.active_camera === 'rear' || msg.active_camera === 'none') {
              setLiveCamera(msg.active_camera);
            }
            if (typeof msg.doctor_camera_active === 'boolean') setDoctorCameraActive(msg.doctor_camera_active);
            if (typeof msg.doctor_heartbeat_active === 'boolean') setDoctorHeartbeatActive(msg.doctor_heartbeat_active);
            if (typeof msg.patient_selftest_active === 'boolean') setPatientSelfTestActive(msg.patient_selftest_active);
            setResourceNote(typeof msg.resource_note === 'string' ? msg.resource_note : null);
            if (msg.online === false) { stopStatsTimer(); setTransport('idle'); }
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
          if (pid === selectedIdRef.current) setDetail((prev) => prev ? { ...prev, bp: [rec, ...prev.bp].slice(0, 100) } : prev);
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
          if (pid === selectedIdRef.current) setDetail((prev) => prev ? { ...prev, moods: [rec, ...prev.moods].slice(0, 100) } : prev);
        } else if (type === 'camera_state' && pid === selectedIdRef.current) {
          setCamSwitching(false);
          setCamError(null);
          if (msg.camera === 'front' || msg.camera === 'rear' || msg.camera === 'none') setLiveCamera(msg.camera);
          if (typeof msg.doctor_camera_active === 'boolean') setDoctorCameraActive(msg.doctor_camera_active);
          if (typeof msg.doctor_heartbeat_active === 'boolean') setDoctorHeartbeatActive(msg.doctor_heartbeat_active);
          if (typeof msg.patient_selftest_active === 'boolean') setPatientSelfTestActive(msg.patient_selftest_active);
          setResourceNote(typeof msg.resource_note === 'string' ? msg.resource_note : null);
        } else if ((type === 'camera_error' || type === 'device_unreachable') && pid === selectedIdRef.current) {
          setCamSwitching(false);
          setCamError(String(msg.error || 'Requested camera operation unavailable'));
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
          closePeer(false);
          setTransport('idle');
          setDoctorCameraActive(false);
          setDoctorHeartbeatActive(false);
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
      closePeer(true);
      wsRef.current?.close();
    };
  }, [isLoaded, clientAllowed, closePeer, handleOffer, loadOverview, startWebRtcWatch, stopStatsTimer]);

  useEffect(() => {
    if (!isLoaded || !clientAllowed) return;
    void loadOverview(false);
    const interval = window.setInterval(() => { if (!document.hidden) void loadOverview(true); }, 10_000);
    return () => window.clearInterval(interval);
  }, [isLoaded, clientAllowed, loadOverview]);

  const sendCommand = (payload: Record<string, unknown>) => {
    if (!selectedId || wsRef.current?.readyState !== WebSocket.OPEN) {
      setCamError('Live relay is reconnecting — try again shortly.');
      return false;
    }
    wsRef.current.send(JSON.stringify({ ...payload, patient_id: selectedId, request_id: crypto.randomUUID() }));
    return true;
  };

  const handleCameraOn = () => {
    setCamError(null);
    setDoctorCameraActive(true);
    if (selectedId) {
      void adminApi.requestCameraSwitch(() => getTokenRef.current(), selectedId, liveCamera === 'front' ? 'front' : 'rear').catch(() => {});
      startWebRtcWatch(selectedId);
      sendCommand({ type: 'camera_on', camera: liveCamera === 'front' ? 'front' : 'rear' });
    }
  };

  const handleCameraOff = () => {
    closePeer(true);
    setDoctorCameraActive(false);
    setFallbackFrame(null);
    setTransport('idle');
    sendCommand({ type: 'camera_off' });
  };

  const handleSwitchCamera = (camera: 'front' | 'rear') => {
    setCamSwitching(true);
    setCamError(null);
    if (selectedId) void adminApi.requestCameraSwitch(() => getTokenRef.current(), selectedId, camera).catch(() => {});
    sendCommand({ type: 'camera_switch', camera });
    window.setTimeout(() => setCamSwitching(false), 4000);
  };

  const handleHeartbeatOn = () => {
    setCamError(null);
    setDoctorHeartbeatActive(true);
    sendCommand({ type: 'heartbeat_start' });
  };

  const handleHeartbeatOff = () => {
    setDoctorHeartbeatActive(false);
    setLiveWaveform([]);
    sendCommand({ type: 'heartbeat_stop' });
  };

  const handleRevoke = async () => {
    if (!selectedId) return;
    closePeer(true);
    setTransport('idle');
    setDoctorCameraActive(false);
    setDoctorHeartbeatActive(false);
    setFallbackFrame(null);
    await adminApi.revokeMonitoring(() => getTokenRef.current(), selectedId);
    sendCommand({ type: 'revoke_monitoring' });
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
      ? { ...p, device_online: live.online, active_camera: live.active_camera, monitoring_mode: live.monitoring_mode, monitoring_active: live.monitoring_active }
      : p;
  });

  const onlineCount = patients.filter((p) => presenceMap[p.id]?.online ?? p.device_online).length;
  const activeHrCount = patients.filter((p) => {
    const l = presenceMap[p.id];
    return (l?.online ?? p.device_online) && (l?.doctor_heartbeat_active || l?.patient_selftest_active || (l?.monitoring_mode ?? p.monitoring_mode) === 'heartbeat');
  }).length;
  const availCamCount = patients.filter((p) => (presenceMap[p.id]?.online ?? p.device_online) && !p.monitoring_revoked).length;

  const selectedLive = selectedId ? presenceMap[selectedId] : undefined;
  const selectedDevice = detail?.devices[0] ?? null;

  // Clicking a patient IMMEDIATELY opens Full-Screen Camera Monitor!
  if (selectedId && detail) {
    return (
      <FullScreenCameraMonitor
        detail={detail}
        videoRef={videoRef}
        fallbackFrame={fallbackFrame}
        online={selectedLive?.online ?? selectedDevice?.online ?? false}
        reconnecting={wsReconnecting}
        monitoringRevoked={selectedDevice?.monitoring_revoked === true}
        doctorCameraActive={doctorCameraActive}
        doctorHeartbeatActive={doctorHeartbeatActive}
        patientSelfTestActive={patientSelfTestActive}
        activeCamera={liveCamera}
        hasFront={selectedLive?.has_front_camera ?? selectedDevice?.has_front_camera ?? true}
        hasRear={selectedLive?.has_rear_camera ?? selectedDevice?.has_rear_camera ?? true}
        concurrentSupported={selectedLive?.concurrent_cameras ?? selectedDevice?.concurrent_cameras ?? false}
        transport={transport}
        streamStats={streamStats}
        cameraError={camError}
        resourceNote={resourceNote}
        liveWaveform={liveWaveform}
        switching={camSwitching}
        onCameraOn={handleCameraOn}
        onCameraOff={handleCameraOff}
        onSwitchCamera={handleSwitchCamera}
        onHeartbeatOn={handleHeartbeatOn}
        onHeartbeatOff={handleHeartbeatOff}
        onReconnect={() => selectedId && startWebRtcWatch(selectedId)}
        onRevoke={() => void handleRevoke()}
        onLogBp={async (input) => {
          const row = await adminApi.logBp(() => getTokenRef.current(), detail.patient.id, input);
          setDetail((prev) => prev ? { ...prev, bp: [row, ...prev.bp] } : prev);
        }}
        onDeletePatient={async () => {
          if (!confirm(`Delete ${detail.patient.full_name} and all recorded telemetry?`)) return;
          closePeer(true);
          await adminApi.deletePatient(() => getTokenRef.current(), detail.patient.id);
          setSelectedId(null);
          setDetail(null);
          await loadOverview(false);
        }}
        onBack={() => {
          closePeer(true);
          setSelectedId(null);
          setDetail(null);
          setDoctorHeartbeatActive(false);
          setFallbackFrame(null);
          setTransport('idle');
        }}
      />
    );
  }

  return (
    <div className="min-h-dvh bg-[#F9FAFB]">
      <header className="sticky top-0 z-20 border-b border-[#E5E7EB] bg-white">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-6 py-3">
          <div className="flex items-center gap-3">
            <PulsoMark />
            <div>
              <div className="text-sm font-semibold tracking-tight text-[#111827]">Pulso Hospital</div>
              <div className="text-xs text-[#6B7280]">Doctor monitoring console</div>
            </div>
          </div>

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
              onClick={() => void loadOverview(false)}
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
        <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-xl font-medium text-[#111827]">Live ward overview</h1>
            <p className="mt-1 text-sm text-[#6B7280]">
              Click any patient to open full-screen camera monitoring · Last sync <span className="font-mono-num">{lastSync ? timeAgo(lastSync) : '—'}</span>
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
              <div className={`mt-1 font-mono-num text-2xl font-medium ${k.accent ? 'text-[#15803D]' : 'text-[#111827]'}`}>{k.value}</div>
            </div>
          ))}
        </section>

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
                {loading && <tr><td colSpan={8} className="px-5 py-10 text-center text-sm text-[#6B7280]">Loading patients...</td></tr>}
                {!loading && enrichedPatients.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-5 py-12 text-center text-sm text-[#6B7280]">
                      No registered patients yet. Patients create their own account directly inside the Pulso Android tablet app.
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
                      {p.last_reading ? <span className="font-medium text-[#DC2626]">{Math.round(Number(p.last_reading.bpm))} bpm</span> : <span className="text-[#9CA3AF]">—</span>}
                    </td>
                    <td className="px-4 py-3.5 font-mono-num text-xs text-[#4B5563]">
                      {p.last_bp ? <span>{p.last_bp.systolic}/{p.last_bp.diastolic}{p.last_bp.is_experimental ? <span className="ml-1 text-[#B45309]">(exp.)</span> : null}</span> : <span className="text-[#9CA3AF]">—</span>}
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
        <Show when="signed-out">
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
        </Show>
        <Show when="signed-in">
          <DoctorConsole />
        </Show>
      </ClerkLoaded>
    </>
  );
}
