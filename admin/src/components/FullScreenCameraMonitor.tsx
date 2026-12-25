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
  ShieldCheck,
  ShieldOff,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { PatientDetail } from '../types';
import { BpCard } from './BpCard';
import { ConfirmDialog } from './ConfirmDialog';
import { MoodCard } from './MoodCard';
import { PulseWaveform } from './PulseWaveform';

export interface StreamStats {
  fps: number;
  bitrateKbps: number;
  rttMs: number | null;
  jitterBufferMs: number | null;
  candidateType: string | null;
  quality: 'Good' | 'Fair' | 'Poor' | 'Idle';
  resolution: string | null;
}

interface FullScreenCameraMonitorProps {
  detail: PatientDetail;
  videoRef: RefObject<HTMLVideoElement | null>;
  hasFallbackFrame: boolean;
  registerFallbackSink: (sink: ((jpegB64: string | null) => void) | null) => void;
  online: boolean;
  reconnecting: boolean;
  monitoringRevoked: boolean;
  lastRevokedNotice?: string | null;
  doctorCameraActive: boolean;
  doctorHeartbeatActive: boolean;
  patientSelfTestActive: boolean;
  activeCamera: 'front' | 'rear' | 'none';
  hasFront: boolean;
  hasRear: boolean;
  concurrentSupported: boolean;
  turnEnabled: boolean;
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
  onRevoke: () => Promise<void> | void;
  onRestore: () => Promise<void> | void;
  onLogBp: (input: { systolic: number; diastolic: number; pulse?: number; source: 'manual_cuff' | 'bluetooth_cuff'; notes?: string }) => Promise<void>;
  onDeletePatient: () => Promise<void> | void;
  onBack: () => void;
}

function readSavedRotation(patientId: string): number {
  try {
    const raw = window.localStorage.getItem(`pulso_rot_${patientId}`);
    const parsed = raw !== null ? Number(raw) : NaN;
    if (parsed === 0 || parsed === 90 || parsed === 180 || parsed === 270) return parsed;
  } catch {
    // ignore storage failures
  }
  return 270; // Default 270° camera angle per clinical monitor layout
}

export function FullScreenCameraMonitor({
  detail,
  videoRef,
  hasFallbackFrame,
  registerFallbackSink,
  online,
  reconnecting,
  monitoringRevoked,
  lastRevokedNotice,
  doctorCameraActive,
  doctorHeartbeatActive,
  patientSelfTestActive,
  activeCamera,
  hasFront,
  hasRear,
  concurrentSupported,
  turnEnabled,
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
  onRestore,
  onLogBp,
  onDeletePatient,
  onBack,
}: FullScreenCameraMonitorProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const fallbackCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [rotation, setRotation] = useState<number>(() => readSavedRotation(detail.patient.id));
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [revokeConfirmOpen, setRevokeConfirmOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  // Persist selected rotation per patient cleanly
  useEffect(() => {
    setRotation(readSavedRotation(detail.patient.id));
  }, [detail.patient.id]);

  const updateRotation = (nextOrUpdater: number | ((prev: number) => number)) => {
    setRotation((prev) => {
      const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
      try {
        window.localStorage.setItem(`pulso_rot_${detail.patient.id}`, String(next));
      } catch {
        // ignore storage failures
      }
      return next;
    });
  };

  // Track container bounds so 90°/270° rotated streams fill the viewport without cropping top/bottom edges
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setViewportSize({ w: Math.max(0, Math.floor(r.width)), h: Math.max(0, Math.floor(r.height)) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Zero-re-render latest-frame-wins fallback canvas sink
  useEffect(() => {
    let latestB64: string | null = null;
    let busy = false;
    let disposed = false;

    const renderNext = async () => {
      if (disposed || busy) return;
      const b64 = latestB64;
      latestB64 = null;
      const canvas = fallbackCanvasRef.current;
      if (!canvas) return;
      if (b64 === null) {
        const ctx = canvas.getContext('2d');
        ctx?.clearRect(0, 0, canvas.width, canvas.height);
        return;
      }
      busy = true;
      try {
        const binStr = atob(b64);
        const bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
        const blob = new Blob([bytes], { type: 'image/jpeg' });
        if ('createImageBitmap' in window) {
          const bmp = await createImageBitmap(blob);
          if (!disposed && fallbackCanvasRef.current) {
            const c = fallbackCanvasRef.current;
            if (c.width !== bmp.width || c.height !== bmp.height) {
              c.width = bmp.width;
              c.height = bmp.height;
            }
            const ctx = c.getContext('2d');
            ctx?.drawImage(bmp, 0, 0);
          }
          bmp.close();
        } else {
          const url = URL.createObjectURL(blob);
          await new Promise<void>((resolve) => {
            const img = new Image();
            img.onload = () => {
              if (!disposed && fallbackCanvasRef.current) {
                const c = fallbackCanvasRef.current;
                if (c.width !== img.naturalWidth || c.height !== img.naturalHeight) {
                  c.width = img.naturalWidth;
                  c.height = img.naturalHeight;
                }
                c.getContext('2d')?.drawImage(img, 0, 0);
              }
              URL.revokeObjectURL(url);
              resolve();
            };
            img.onerror = () => {
              URL.revokeObjectURL(url);
              resolve();
            };
            img.src = url;
          });
        }
      } catch {
        // Ignore corrupt frame cleanly
      } finally {
        busy = false;
        if (!disposed && latestB64 !== null) {
          requestAnimationFrame(() => void renderNext());
        }
      }
    };

    const sink = (b64: string | null) => {
      latestB64 = b64;
      if (!busy) {
        requestAnimationFrame(() => void renderNext());
      }
    };

    registerFallbackSink(sink);
    return () => {
      disposed = true;
      registerFallbackSink(null);
    };
  }, [registerFallbackSink]);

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

  const isQuarterTurn = rotation === 90 || rotation === 270;
  const transformCss = `rotate(${rotation}deg) scaleX(${flipH ? -1 : 1}) scaleY(${flipV ? -1 : 1})`;
  const mediaBoxStyle: React.CSSProperties =
    isQuarterTurn && viewportSize.w > 0 && viewportSize.h > 0
      ? { width: `${viewportSize.h}px`, height: `${viewportSize.w}px`, transform: transformCss }
      : { width: '100%', height: '100%', transform: transformCss };

  const latestReading = detail.readings[0] ?? null;
  const showWebRtc = transport === 'webrtc' && doctorCameraActive;
  const showFallback = !showWebRtc && hasFallbackFrame && doctorCameraActive;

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
      {/* Minimal clinical top header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-[#0B0F17] px-4 py-2.5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-[10px] border border-white/15 bg-white/5 px-3 text-xs font-medium text-white transition-colors hover:bg-white/10"
          >
            <ArrowLeft className="size-4" strokeWidth={1.6} aria-hidden="true" />
            <span>Patients</span>
          </button>

          <div>
            <div className="flex items-center gap-2">
              <span className={`size-2 rounded-full ${online ? 'bg-[#22C55E]' : 'bg-[#6B7280]'}`} />
              <h1 className="text-sm font-medium text-white text-balance">{detail.patient.full_name}</h1>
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
              <Wifi className={`size-3.5 ${qualityColor}`} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <WifiOff className="size-3.5 text-[#9CA3AF]" strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>
              {reconnecting
                ? 'Reconnecting'
                : showWebRtc
                  ? `WebRTC · ${streamStats.fps} FPS`
                  : transport === 'fallback' && doctorCameraActive
                    ? 'Relay stream'
                    : transport === 'connecting' && doctorCameraActive
                      ? 'Connecting'
                      : online
                        ? 'Standby (cam off)'
                        : 'Offline'}
            </span>
            {showWebRtc && streamStats.bitrateKbps > 0 && (
              <span className="text-white/60">{streamStats.bitrateKbps} kbps</span>
            )}
            {showWebRtc && streamStats.rttMs !== null && (
              <span className="text-white/60">{streamStats.rttMs} ms</span>
            )}
            {showWebRtc && streamStats.candidateType && (
              <span className="text-white/50 uppercase">{streamStats.candidateType}</span>
            )}
            {showWebRtc && (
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
            <PanelRight className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
            <span>Details</span>
          </button>

          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            className="inline-flex min-h-9 items-center justify-center rounded-[10px] border border-white/15 bg-white/5 px-2.5 text-white hover:bg-white/10"
          >
            {isFullscreen ? <Minimize2 className="size-4" strokeWidth={1.6} aria-hidden="true" /> : <Maximize2 className="size-4" strokeWidth={1.6} aria-hidden="true" />}
          </button>

          {monitoringRevoked ? (
            <button
              type="button"
              disabled={actionBusy}
              onClick={async () => {
                setActionBusy(true);
                try {
                  await onRestore();
                } finally {
                  setActionBusy(false);
                }
              }}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-[10px] border border-[#22C55E]/50 bg-[#15803D] px-3 text-xs font-medium text-white hover:bg-[#166534] disabled:opacity-45"
            >
              <ShieldCheck className="size-3.5" strokeWidth={1.7} aria-hidden="true" />
              <span>{actionBusy ? 'Restoring...' : 'Restore'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setRevokeConfirmOpen(true)}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-[10px] border border-[#DC2626]/50 bg-[#DC2626]/15 px-3 text-xs font-medium text-[#FCA5A5] hover:bg-[#DC2626]/25"
            >
              <ShieldOff className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
              <span className="hidden sm:inline">Revoke</span>
            </button>
          )}
        </div>
      </header>

      {/* Main full-screen video viewport */}
      <div ref={viewportRef} className="relative flex flex-1 items-center justify-center overflow-hidden bg-black">
        <div
          style={mediaBoxStyle}
          className={`flex shrink-0 items-center justify-center ${showWebRtc || showFallback ? 'flex' : 'hidden'}`}
        >
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            disablePictureInPicture
            disableRemotePlayback
            className={`h-full w-full object-contain ${showWebRtc ? 'block' : 'hidden'}`}
          />
          <canvas
            ref={fallbackCanvasRef}
            aria-label="Patient live relay frame"
            className={`h-full w-full object-contain ${showFallback ? 'block' : 'hidden'}`}
          />
        </div>

        {!showWebRtc && !showFallback && (
          <div className="flex flex-col items-center justify-center px-6 text-center">
            <Camera className="mb-3 size-12 text-white/30" strokeWidth={1.3} aria-hidden="true" />
            <p className="text-base font-medium text-white/95 text-balance">
              {monitoringRevoked
                ? 'Monitoring revoked for this patient'
                : !online
                  ? 'Tablet is offline'
                  : !doctorCameraActive
                    ? 'Camera is OFF on patient tablet'
                    : transport === 'connecting'
                      ? 'Establishing low-latency WebRTC video...'
                      : 'Waiting for tablet camera stream...'}
            </p>
            <p className="mt-1.5 max-w-md text-xs text-white/60 text-pretty">
              {monitoringRevoked
                ? 'Click Restore above (or top right) to reinstate doctor monitoring. If the patient revoked consent on their tablet, they must tap a test once on the app.'
                : !doctorCameraActive && online
                  ? 'Camera hardware and green camera indicator are OFF on the tablet (zero camera RAM) until you click Camera ON.'
                  : concurrentSupported
                    ? 'Dual-camera hardware supported on this tablet.'
                    : 'Single-lens switching mode — Front or Rear switches smoothly via remote command.'}
            </p>

            {monitoringRevoked && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={async () => {
                  setActionBusy(true);
                  try {
                    await onRestore();
                  } finally {
                    setActionBusy(false);
                  }
                }}
                className="mt-4 inline-flex min-h-10 items-center gap-2 rounded-[10px] bg-[#15803D] px-5 text-xs font-medium text-white hover:bg-[#166534] disabled:opacity-50"
              >
                <ShieldCheck className="size-4" strokeWidth={1.75} aria-hidden="true" />
                <span>{actionBusy ? 'Restoring monitoring...' : 'Restore patient monitoring'}</span>
              </button>
            )}

            {!monitoringRevoked && online && !doctorCameraActive && (
              <button
                type="button"
                onClick={onCameraOn}
                className="mt-4 inline-flex min-h-10 items-center gap-2 rounded-[10px] bg-[#DC2626] px-5 text-xs font-medium text-white hover:bg-[#B91C1C]"
              >
                <Camera className="size-4" strokeWidth={1.75} aria-hidden="true" />
                <span>Turn Camera ON</span>
              </button>
            )}
          </div>
        )}

        {/* Active lens + display rotation indicator */}
        <div className="pointer-events-none absolute left-4 top-4 flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-white/15 bg-black/75 px-2.5 py-1 font-mono-num text-[11px] font-medium">
            {activeCamera === 'front' ? 'Front camera' : activeCamera === 'rear' ? 'Rear camera' : 'Camera off'}
            {` · ${rotation}°${flipH ? ' · FlipH' : ''}${flipV ? ' · FlipV' : ''}`}
          </span>
          {streamStats.resolution && showWebRtc && (
            <span className="rounded-full border border-white/15 bg-black/75 px-2.5 py-1 font-mono-num text-[11px] text-white/80">
              {streamStats.resolution}
            </span>
          )}
          {turnEnabled && (
            <span className="rounded-full border border-white/15 bg-black/75 px-2.5 py-1 font-mono-num text-[10px] text-white/70">
              TURN ready
            </span>
          )}
          {patientSelfTestActive && (
            <span className="rounded-full border border-[#FBBF24]/40 bg-[#B45309]/60 px-2.5 py-1 text-[11px] font-medium text-[#FDE68A]">
              Patient self-test active
            </span>
          )}
        </div>

        {/* Error / resource conflict / restore notice banner */}
        {(cameraError || resourceNote || lastRevokedNotice) && (
          <div
            role="alert"
            className="absolute left-1/2 top-14 max-w-xl -translate-x-1/2 rounded-[10px] border border-[#FECACA]/40 bg-[#7F1D1D]/95 px-4 py-2 text-xs font-medium text-white"
          >
            {cameraError || resourceNote || lastRevokedNotice}
          </div>
        )}

        {/* Optional Heartbeat HUD — HIDDEN by default until doctor enables Heartbeat ON */}
        {doctorHeartbeatActive && (
          <aside className="absolute right-4 top-4 w-[320px] max-w-[calc(100vw-2rem)] rounded-2xl border border-[#E5E7EB] bg-white p-4 text-[#111827] shadow-2xl">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <HeartPulse className="size-4 text-[#DC2626]" strokeWidth={1.8} aria-hidden="true" />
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
                <X className="size-4" aria-hidden="true" />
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
                      <div key={r.id} className="flex justify-between border-b border-[#F3F4F6] py-1.5 font-mono-num last:border-0">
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
                onClick={() => setDeleteConfirmOpen(true)}
                className="inline-flex min-h-9 w-full items-center justify-center gap-2 rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] text-xs font-medium text-[#B91C1C] hover:bg-[#FEE2E2]"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                <span>Delete patient record</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom control dock — TWO STRICTLY SEPARATED GROUPS */}
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 bg-[#0B0F17] px-4 py-3">
        {/* Group A: CAMERA MONITORING */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-[11px] font-medium text-white/50">Camera</span>

          <button
            type="button"
            disabled={monitoringRevoked || (!doctorCameraActive && !online)}
            onClick={doctorCameraActive ? onCameraOff : onCameraOn}
            className={`inline-flex min-h-9 items-center gap-1.5 rounded-[10px] border px-3.5 text-xs font-medium transition-colors disabled:opacity-40 ${
              doctorCameraActive
                ? 'border-[#15803D] bg-[#15803D] text-white hover:bg-[#166534]'
                : 'border-white/20 bg-white/10 text-white hover:bg-white/15'
            }`}
          >
            {doctorCameraActive ? <Camera className="size-3.5" aria-hidden="true" /> : <CameraOff className="size-3.5" aria-hidden="true" />}
            <span>{doctorCameraActive ? 'Camera ON · Tap to OFF' : 'Camera OFF'}</span>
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

          {/* Zero-restart display rotation (defaults 270°) & flip */}
          <button
            type="button"
            onClick={() => updateRotation((r) => (r + 270) % 360)}
            aria-label="Rotate 90 degrees counterclockwise"
            title="Rotate 90° CCW"
            className="inline-flex min-h-9 items-center justify-center rounded-[10px] border border-white/15 bg-white/5 px-2.5 text-white hover:bg-white/10"
          >
            <RotateCcw className="size-4" strokeWidth={1.6} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => updateRotation((r) => (r + 90) % 360)}
            aria-label="Rotate 90 degrees clockwise"
            title="Rotate 90° CW"
            className="inline-flex min-h-9 items-center justify-center rounded-[10px] border border-white/15 bg-white/5 px-2.5 text-white hover:bg-white/10"
          >
            <RotateCw className="size-4" strokeWidth={1.6} aria-hidden="true" />
          </button>
          {rotation !== 270 && (
            <button
              type="button"
              onClick={() => updateRotation(270)}
              title="Reset to default 270° angle"
              className="min-h-9 rounded-[10px] border border-white/15 bg-white/5 px-2.5 font-mono-num text-[11px] font-medium text-white/80 hover:bg-white/10"
            >
              270°
            </button>
          )}
          <button
            type="button"
            onClick={() => setFlipH((v) => !v)}
            aria-label="Flip horizontally"
            title="Flip horizontal"
            className={`inline-flex min-h-9 items-center justify-center rounded-[10px] border px-2.5 transition-colors ${
              flipH ? 'border-[#DC2626] bg-[#DC2626] text-white' : 'border-white/15 bg-white/5 text-white hover:bg-white/10'
            }`}
          >
            <FlipHorizontal2 className="size-4" strokeWidth={1.6} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setFlipV((v) => !v)}
            aria-label="Flip vertically"
            title="Flip vertical"
            className={`inline-flex min-h-9 items-center justify-center rounded-[10px] border px-2.5 transition-colors ${
              flipV ? 'border-[#DC2626] bg-[#DC2626] text-white' : 'border-white/15 bg-white/5 text-white hover:bg-white/10'
            }`}
          >
            <FlipVertical2 className="size-4" strokeWidth={1.6} aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={!online || monitoringRevoked}
            onClick={onReconnect}
            aria-label="Reconnect camera stream"
            title="Reconnect stream"
            className="inline-flex min-h-9 items-center justify-center rounded-[10px] border border-white/15 bg-white/5 px-2.5 text-white hover:bg-white/10 disabled:opacity-40"
          >
            <RefreshCw className="size-4" strokeWidth={1.6} aria-hidden="true" />
          </button>
        </div>

        {/* Group B: HEARTBEAT MONITORING */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-[11px] font-medium text-white/50">Heartbeat</span>
          <button
            type="button"
            disabled={monitoringRevoked || (!doctorHeartbeatActive && (!online || !hasRear))}
            onClick={doctorHeartbeatActive ? onHeartbeatOff : onHeartbeatOn}
            className={`inline-flex min-h-9 items-center gap-1.5 rounded-[10px] border px-3.5 text-xs font-medium transition-colors disabled:opacity-40 ${
              doctorHeartbeatActive
                ? 'border-[#DC2626] bg-[#DC2626] text-white hover:bg-[#B91C1C]'
                : 'border-white/20 bg-white/10 text-white hover:bg-white/15'
            }`}
          >
            <HeartPulse className="size-3.5" strokeWidth={1.8} aria-hidden="true" />
            <span>{doctorHeartbeatActive ? 'Heartbeat ON' : 'Heartbeat OFF'}</span>
          </button>
        </div>
      </footer>

      <ConfirmDialog
        open={revokeConfirmOpen}
        title={`Revoke monitoring for ${detail.patient.full_name}?`}
        description="This immediately turns off the tablet camera, stops heartbeat measurement, and pauses remote doctor controls until restored."
        confirmLabel="Revoke monitoring"
        tone="danger"
        busy={actionBusy}
        onCancel={() => setRevokeConfirmOpen(false)}
        onConfirm={async () => {
          setActionBusy(true);
          try {
            await onRevoke();
            setRevokeConfirmOpen(false);
          } finally {
            setActionBusy(false);
          }
        }}
      />

      <ConfirmDialog
        open={deleteConfirmOpen}
        title={`Delete ${detail.patient.full_name}?`}
        description="This permanently removes the patient account, registered device, and all recorded telemetry from the database."
        confirmLabel="Delete patient"
        tone="danger"
        busy={actionBusy}
        onCancel={() => setDeleteConfirmOpen(false)}
        onConfirm={async () => {
          setActionBusy(true);
          try {
            await onDeletePatient();
            setDeleteConfirmOpen(false);
          } finally {
            setActionBusy(false);
          }
        }}
      />
    </div>
  );
}
