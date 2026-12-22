import {
  ArrowLeft,
  Camera,
  CameraOff,
  FlipHorizontal2,
  FlipVertical2,
  HeartPulse,
  Maximize2,
  Minimize2,
  PanelRight,
  RefreshCw,
  RotateCcw,
  RotateCw,
  ShieldOff,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { PatientDetail } from '../types';
import { BpCard } from './BpCard';
import { MoodCard } from './MoodCard';
import { PulseWaveform } from './PulseWaveform';

export interface StreamStats {
  fps: number;
  bitrateKbps: number;
  rttMs: number | null;
  quality: 'Good' | 'Fair' | 'Poor' | 'Idle';
  resolution: string | null;
}

interface FullScreenCameraMonitorProps {
  detail: PatientDetail;
  videoRef: RefObject<HTMLVideoElement | null>;
  fallbackFrame: string | null;
  online: boolean;
  reconnecting: boolean;
  monitoringRevoked: boolean;
  doctorCameraActive: boolean;
  doctorHeartbeatActive: boolean;
  patientSelfTestActive: boolean;
  activeCamera: 'front' | 'rear' | 'none';
  hasFront: boolean;
  hasRear: boolean;
  concurrentSupported: boolean;
  transport: 'connecting' | 'webrtc' | 'fallback' | 'idle';
  streamStats: StreamStats;
  cameraError: string | null;
  resourceNote: string | null;
  liveWaveform: number[];
  switching: boolean;
  onCameraOn: () => void;
  onCameraOff: () => void;
  onSwitchCamera: (cam: 'front' | 'rear') => void;
  onHeartbeatOn: () => void;
  onHeartbeatOff: () => void;
  onReconnect: () => void;
  onRevoke: () => void;
  onLogBp: (input: { systolic: number; diastolic: number; pulse?: number; source: 'manual_cuff' | 'bluetooth_cuff'; notes?: string }) => Promise<void>;
  onDeletePatient: () => void;
  onBack: () => void;
}

export function FullScreenCameraMonitor({
  detail,
  videoRef,
  fallbackFrame,
  online,
  reconnecting,
  monitoringRevoked,
  doctorCameraActive,
  doctorHeartbeatActive,
  patientSelfTestActive,
  activeCamera,
  hasFront,
  hasRear,
  concurrentSupported,
  transport,
  streamStats,
  cameraError,
  resourceNote,
  liveWaveform,
  switching,
  onCameraOn,
  onCameraOff,
  onSwitchCamera,
  onHeartbeatOn,
  onHeartbeatOff,
  onReconnect,
  onRevoke,
  onLogBp,
  onDeletePatient,
  onBack,
}: FullScreenCameraMonitorProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [rotation, setRotation] = useState(0); // 0, 90, 180, 270 (pure display transform!)
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && rootRef.current?.requestFullscreen) {
        await rootRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // ignore if browser disallows fullscreen
    }
  };

  const transformCss = `rotate(${rotation}deg) scaleX(${flipH ? -1 : 1}) scaleY(${flipV ? -1 : 1})`;
  const latestReading = detail.readings[0] ?? null;
  const showWebRtc = transport === 'webrtc';
  const showFallback = !showWebRtc && Boolean(fallbackFrame);

  const qualityColor =
    streamStats.quality === 'Good'
      ? 'text-[#4ADE80]'
      : streamStats.quality === 'Fair'
        ? 'text-[#FBBF24]'
        : streamStats.quality === 'Poor'
          ? 'text-[#F87171]'
          : 'text-[#9CA3AF]';

  return (
    <div ref={rootRef} className="fixed inset-0 z-40 flex flex-col bg-[#0B0F17] text-white">
      {/* Minimal top overlay header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-[#0B0F17]/90 px-4 py-2.5 backdrop-blur-sm">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-[10px] border border-white/15 bg-white/5 px-3 text-xs font-medium text-white transition-colors hover:bg-white/10"
          >
            <ArrowLeft className="size-4" strokeWidth={1.6} />
            <span>Patients</span>
          </button>

          <div>
            <div className="flex items-center gap-2">
              <span className={`size-2 rounded-full ${online ? 'bg-[#22C55E]' : 'bg-[#6B7280]'}`} />
              <h1 className="text-sm font-medium text-white">{detail.patient.full_name}</h1>
              <span className="font-mono-num text-xs text-white/60">
                {detail.patient.age}y · {detail.patient.room ?? detail.patient.id.slice(0, 8)}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Stream quality / FPS / RTT status pill */}
          <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1 font-mono-num text-[11px]">
            {online ? (
              <Wifi className={`size-3.5 ${qualityColor}`} strokeWidth={1.75} />
            ) : (
              <WifiOff className="size-3.5 text-[#9CA3AF]" strokeWidth={1.75} />
            )}
            <span>
              {reconnecting
                ? 'Reconnecting'
                : transport === 'webrtc'
                  ? `WebRTC · ${streamStats.fps} FPS`
                  : transport === 'fallback'
                    ? 'Relay fallback'
                    : transport === 'connecting'
                      ? 'Connecting'
                      : online
                        ? 'Standby'
                        : 'Offline'}
            </span>
            {transport === 'webrtc' && streamStats.bitrateKbps > 0 && (
              <span className="text-white/60">{streamStats.bitrateKbps} kbps</span>
            )}
            {transport === 'webrtc' && streamStats.rttMs !== null && (
              <span className="text-white/60">{streamStats.rttMs} ms</span>
            )}
            {transport === 'webrtc' && (
              <span className={`font-medium ${qualityColor}`}>{streamStats.quality}</span>
            )}
          </div>

          <button
            type="button"
            onClick={() => setDetailsOpen((v) => !v)}
            className={`inline-flex min-h-9 items-center gap-1.5 rounded-[10px] border px-3 text-xs font-medium transition-colors ${
              detailsOpen ? 'border-[#DC2626] bg-[#DC2626] text-white' : 'border-white/15 bg-white/5 text-white hover:bg-white/10'
            }`}
          >
            <PanelRight className="size-3.5" strokeWidth={1.6} />
            <span>Details</span>
          </button>

          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            className="inline-flex min-h-9 items-center justify-center rounded-[10px] border border-white/15 bg-white/5 px-2.5 text-white hover:bg-white/10"
          >
            {isFullscreen ? <Minimize2 className="size-4" strokeWidth={1.6} /> : <Maximize2 className="size-4" strokeWidth={1.6} />}
          </button>

          <button
            type="button"
            disabled={monitoringRevoked}
            onClick={onRevoke}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-[10px] border border-[#DC2626]/50 bg-[#DC2626]/15 px-3 text-xs font-medium text-[#FCA5A5] hover:bg-[#DC2626]/25 disabled:opacity-40"
          >
            <ShieldOff className="size-3.5" strokeWidth={1.6} />
            <span className="hidden sm:inline">Revoke</span>
          </button>
        </div>
      </header>

      {/* Main full-screen video viewport */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-black">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          style={{ transform: transformCss }}
          className={`h-full w-full object-contain transition-transform duration-200 ${showWebRtc ? 'block' : 'hidden'}`}
        />

        {showFallback && fallbackFrame && (
          <img
            src={fallbackFrame}
            alt="Patient live relay frame"
            style={{ transform: transformCss }}
            className="h-full w-full object-contain transition-transform duration-200"
          />
        )}

        {!showWebRtc && !showFallback && (
          <div className="flex flex-col items-center justify-center px-6 text-center">
            <Camera className="mb-3 size-12 text-white/30" strokeWidth={1.3} />
            <p className="text-base font-medium text-white/90">
              {monitoringRevoked
                ? 'Monitoring revoked for this patient'
                : !online
                  ? 'Tablet is offline'
                  : !doctorCameraActive
                    ? 'Camera monitoring is OFF'
                    : transport === 'connecting'
                      ? 'Establishing low-latency WebRTC video...'
                      : 'Waiting for tablet camera stream...'}
            </p>
            <p className="mt-1.5 max-w-md text-xs text-white/55">
              {!doctorCameraActive && online && !monitoringRevoked
                ? 'Press Camera ON below to start observing the patient. Heartbeat measurement stays off until enabled separately.'
                : concurrentSupported
                  ? 'Dual-camera hardware supported on this tablet.'
                  : 'Single-lens switching mode — Front or Rear switches cleanly via remote command.'}
            </p>
          </div>
        )}

        {/* Active lens + display transform indicator */}
        <div className="pointer-events-none absolute left-4 top-4 flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-white/15 bg-black/60 px-2.5 py-1 font-mono-num text-[11px] font-medium backdrop-blur-sm">
            {activeCamera === 'front' ? 'Front camera' : activeCamera === 'rear' ? 'Rear camera' : 'Camera idle'}
            {rotation !== 0 || flipH || flipV ? ` · ${rotation}°${flipH ? ' · FlipH' : ''}${flipV ? ' · FlipV' : ''}` : ''}
          </span>
          {streamStats.resolution && transport === 'webrtc' && (
            <span className="rounded-full border border-white/15 bg-black/60 px-2.5 py-1 font-mono-num text-[11px] text-white/75 backdrop-blur-sm">
              {streamStats.resolution}
            </span>
          )}
          {patientSelfTestActive && (
            <span className="rounded-full border border-[#FBBF24]/40 bg-[#B45309]/40 px-2.5 py-1 text-[11px] font-medium text-[#FDE68A] backdrop-blur-sm">
              Patient self-test active
            </span>
          )}
        </div>

        {/* Error / resource conflict banner */}
        {(cameraError || resourceNote) && (
          <div
            role="alert"
            className="absolute left-1/2 top-14 max-w-xl -translate-x-1/2 rounded-[10px] border border-[#FECACA]/40 bg-[#7F1D1D]/90 px-4 py-2 text-xs font-medium text-white backdrop-blur-sm"
          >
            {cameraError || resourceNote}
          </div>
        )}

        {/* Optional Heartbeat HUD — HIDDEN by default until doctor enables Heartbeat ON! */}
        {doctorHeartbeatActive && (
          <aside className="absolute right-4 top-4 w-[320px] max-w-[calc(100vw-2rem)] rounded-2xl border border-white/15 bg-white/95 p-4 text-[#111827] shadow-2xl backdrop-blur-md">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <HeartPulse className="size-4 text-[#DC2626]" strokeWidth={1.8} />
                <span className="text-xs font-semibold text-[#111827]">Heartbeat monitoring</span>
              </div>
              <span className="rounded-full bg-[#FEF2F2] px-2 py-0.5 font-mono-num text-[10px] font-medium text-[#DC2626]">
                {latestReading?.state ?? 'waiting'}
              </span>
            </div>

            <div className="mb-2 flex items-baseline justify-between">
              <div className="flex items-baseline gap-1.5">
                <span className="font-mono-num text-4xl font-medium leading-none text-[#DC2626]">
                  {latestReading ? Math.round(Number(latestReading.bpm)) : '—'}
                </span>
                <span className="text-xs text-[#6B7280]">BPM</span>
              </div>
              <div className="text-right font-mono-num text-[11px] text-[#4B5563]">
                <div>SQI {latestReading?.signal_quality != null ? `${latestReading.signal_quality}%` : '—'}</div>
                <div>{latestReading?.hrv_rmssd != null ? `HRV ${latestReading.hrv_rmssd} ms` : 'Fingertip + flash'}</div>
              </div>
            </div>

            <PulseWaveform
              samples={liveWaveform}
              active={doctorHeartbeatActive}
              emptyLabel="Place fingertip on rear lens + flash"
            />
            <p className="mt-2 text-[11px] leading-snug text-[#6B7280]">
              Requires fingertip covering rear camera &amp; flashlight (not face camera).
            </p>
          </aside>
        )}

        {/* Optional Details slide-over (BP, Mood, History, Delete) */}
        {detailsOpen && (
          <div className="absolute inset-y-0 right-0 z-30 flex w-full max-w-md flex-col border-l border-[#E5E7EB] bg-[#F9FAFB] text-[#111827] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#E5E7EB] bg-white px-5 py-3.5">
              <div>
                <h2 className="text-sm font-medium text-[#111827]">Patient clinical details</h2>
                <p className="font-mono-num text-[11px] text-[#6B7280]">@{detail.patient.username} · ID {detail.patient.id.slice(0, 8)}</p>
              </div>
              <button
                type="button"
                aria-label="Close details panel"
                onClick={() => setDetailsOpen(false)}
                className="flex size-8 items-center justify-center rounded-[8px] text-[#6B7280] hover:bg-[#F3F4F6]"
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="flex-1 space-y-4 overflow-auto p-4">
              <BpCard records={detail.bp} onLogBp={onLogBp} />
              <MoodCard
                records={detail.moods}
                isMinor={detail.patient.is_minor}
                moodConsent={detail.consents['mood_detection_child']}
              />
              <section className="rounded-2xl border border-[#E5E7EB] bg-white p-4">
                <h3 className="mb-2 text-xs font-medium text-[#111827]">Recent PPG history</h3>
                <div className="max-h-40 overflow-auto text-xs">
                  {detail.readings.length === 0 ? (
                    <p className="text-[#6B7280]">No readings yet</p>
                  ) : (
                    detail.readings.slice(0, 12).map((r) => (
                      <div key={r.id} className="flex justify-between border-b border-[#F3F4F6] py-1.5 last:border-0 font-mono-num">
                        <span className="text-[#6B7280]">{new Date(r.measured_at).toLocaleTimeString()}</span>
                        <span className="font-medium text-[#111827]">{Number(r.bpm).toFixed(1)} bpm</span>
                        <span className="text-[#6B7280]">SQI {r.signal_quality ?? '—'}%</span>
                      </div>
                    ))
                  )}
                </div>
              </section>
              <button
                type="button"
                onClick={onDeletePatient}
                className="inline-flex min-h-9 w-full items-center justify-center gap-2 rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] text-xs font-medium text-[#B91C1C] hover:bg-[#FEE2E2]"
              >
                <Trash2 className="size-3.5" />
                <span>Delete patient record</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom control dock — TWO STRICTLY SEPARATED GROUPS */}
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 bg-[#0B0F17]/95 px-4 py-3 backdrop-blur-sm">
        {/* Group A: CAMERA MONITORING */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-[11px] font-medium text-white/50">Camera</span>

          <button
            type="button"
            disabled={!online || monitoringRevoked}
            onClick={doctorCameraActive ? onCameraOff : onCameraOn}
            className={`inline-flex min-h-9 items-center gap-1.5 rounded-[10px] border px-3 text-xs font-medium transition-colors disabled:opacity-40 ${
              doctorCameraActive
                ? 'border-[#15803D] bg-[#15803D] text-white'
                : 'border-white/20 bg-white/10 text-white hover:bg-white/15'
            }`}
          >
            {doctorCameraActive ? <Camera className="size-3.5" /> : <CameraOff className="size-3.5" />}
            <span>{doctorCameraActive ? 'Camera ON' : 'Camera OFF'}</span>
          </button>

          <button
            type="button"
            disabled={!online || monitoringRevoked || !hasFront || switching}
            onClick={() => onSwitchCamera('front')}
            className={`min-h-9 rounded-[10px] border px-3 text-xs font-medium transition-colors disabled:opacity-40 ${
              activeCamera === 'front'
                ? 'border-[#DC2626] bg-[#DC2626] text-white'
                : 'border-white/15 bg-white/5 text-white hover:bg-white/10'
            }`}
          >
            Front
          </button>
          <button
            type="button"
            disabled={!online || monitoringRevoked || !hasRear || switching}
            onClick={() => onSwitchCamera('rear')}
            className={`min-h-9 rounded-[10px] border px-3 text-xs font-medium transition-colors disabled:opacity-40 ${
              activeCamera === 'rear'
                ? 'border-[#DC2626] bg-[#DC2626] text-white'
                : 'border-white/15 bg-white/5 text-white hover:bg-white/10'
            }`}
          >
            Rear
          </button>

          <div className="mx-1 h-5 w-px bg-white/15" />

          {/* Zero-restart pure CSS display rotation & flip */}
          <button
            type="button"
            onClick={() => setRotation((r) => (r + 270) % 360)}
            aria-label="Rotate 90 degrees counterclockwise"
            title="Rotate 90° CCW (display)"
            className="inline-flex min-h-9 items-center justify-center rounded-[10px] border border-white/15 bg-white/5 px-2.5 text-white hover:bg-white/10"
          >
            <RotateCcw className="size-4" strokeWidth={1.6} />
          </button>
          <button
            type="button"
            onClick={() => setRotation((r) => (r + 90) % 360)}
            aria-label="Rotate 90 degrees clockwise"
            title="Rotate 90° CW (display)"
            className="inline-flex min-h-9 items-center justify-center rounded-[10px] border border-white/15 bg-white/5 px-2.5 text-white hover:bg-white/10"
          >
            <RotateCw className="size-4" strokeWidth={1.6} />
          </button>
          <button
            type="button"
            onClick={() => setFlipH((v) => !v)}
            aria-label="Flip horizontally"
            title="Flip horizontal (display)"
            className={`inline-flex min-h-9 items-center justify-center rounded-[10px] border px-2.5 transition-colors ${
              flipH ? 'border-[#DC2626] bg-[#DC2626] text-white' : 'border-white/15 bg-white/5 text-white hover:bg-white/10'
            }`}
          >
            <FlipHorizontal2 className="size-4" strokeWidth={1.6} />
          </button>
          <button
            type="button"
            onClick={() => setFlipV((v) => !v)}
            aria-label="Flip vertically"
            title="Flip vertical (display)"
            className={`inline-flex min-h-9 items-center justify-center rounded-[10px] border px-2.5 transition-colors ${
              flipV ? 'border-[#DC2626] bg-[#DC2626] text-white' : 'border-white/15 bg-white/5 text-white hover:bg-white/10'
            }`}
          >
            <FlipVertical2 className="size-4" strokeWidth={1.6} />
          </button>
          <button
            type="button"
            disabled={!online || monitoringRevoked}
            onClick={onReconnect}
            aria-label="Reconnect camera stream"
            title="Reconnect stream"
            className="inline-flex min-h-9 items-center justify-center rounded-[10px] border border-white/15 bg-white/5 px-2.5 text-white hover:bg-white/10 disabled:opacity-40"
          >
            <RefreshCw className="size-4" strokeWidth={1.6} />
          </button>
        </div>

        {/* Group B: HEARTBEAT MONITORING (completely independent!) */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-[11px] font-medium text-white/50">Heartbeat</span>
          <button
            type="button"
            disabled={!online || monitoringRevoked || !hasRear}
            onClick={doctorHeartbeatActive ? onHeartbeatOff : onHeartbeatOn}
            className={`inline-flex min-h-9 items-center gap-1.5 rounded-[10px] border px-3.5 text-xs font-medium transition-colors disabled:opacity-40 ${
              doctorHeartbeatActive
                ? 'border-[#DC2626] bg-[#DC2626] text-white'
                : 'border-white/20 bg-white/10 text-white hover:bg-white/15'
            }`}
          >
            <HeartPulse className="size-3.5" strokeWidth={1.8} />
            <span>{doctorHeartbeatActive ? 'Heartbeat ON' : 'Heartbeat OFF'}</span>
          </button>
        </div>
      </footer>
    </div>
  );
}
