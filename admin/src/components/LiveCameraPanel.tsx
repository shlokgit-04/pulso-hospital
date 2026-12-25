import { Camera, RefreshCw, ShieldOff, Video, Wifi, WifiOff } from 'lucide-react';
import type { RefObject } from 'react';

interface LiveCameraPanelProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  fallbackFrame: string | null;
  online: boolean;
  monitoringRevoked: boolean;
  activeCamera: 'front' | 'rear' | 'none';
  transport: 'connecting' | 'webrtc' | 'fallback' | 'idle';
  concurrentSupported: boolean;
  hasFront: boolean;
  hasRear: boolean;
  switching: boolean;
  cameraError: string | null;
  onSwitchCamera: (cam: 'front' | 'rear') => void;
  onReconnectStream: () => void;
  onRevokeMonitoring: () => void;
}

export function LiveCameraPanel({
  videoRef,
  fallbackFrame,
  online,
  monitoringRevoked,
  activeCamera,
  transport,
  concurrentSupported,
  hasFront,
  hasRear,
  switching,
  cameraError,
  onSwitchCamera,
  onReconnectStream,
  onRevokeMonitoring,
}: LiveCameraPanelProps) {
  const showWebRtcVideo = transport === 'webrtc';
  const showFallback = !showWebRtcVideo && Boolean(fallbackFrame);

  return (
    <section className="rounded-2xl border border-[#E5E7EB] bg-white p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Video className="size-4 text-[#4B5563]" strokeWidth={1.6} aria-hidden="true" />
          <h2 className="text-sm font-medium text-[#111827]">Live patient camera</h2>
        </div>

        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E7EB] bg-[#F9FAFB] px-2.5 py-1 font-mono-num text-[11px] font-medium text-[#4B5563]">
            {online ? (
              <Wifi className="size-3 text-[#15803D]" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <WifiOff className="size-3 text-[#6B7280]" strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>
              {transport === 'webrtc'
                ? 'WebRTC live'
                : transport === 'fallback'
                  ? 'Relay frame'
                  : transport === 'connecting'
                    ? 'Connecting'
                    : online
                      ? 'Ready'
                      : 'Offline'}
            </span>
          </span>

          <span className="rounded-full border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1 font-mono-num text-[11px] font-medium text-[#B91C1C]">
            {activeCamera === 'front' ? 'Front camera' : activeCamera === 'rear' ? 'Rear camera' : 'Camera idle'}
          </span>
        </div>
      </div>

      {/* Video viewport */}
      <div className="relative aspect-[4/3] w-full overflow-hidden rounded-xl border border-[#E5E7EB] bg-[#111827]">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`h-full w-full object-cover ${showWebRtcVideo ? 'block' : 'hidden'}`}
        />

        {showFallback && fallbackFrame && (
          <img
            src={fallbackFrame}
            alt="Patient tablet live relay camera frame"
            className="h-full w-full object-cover"
          />
        )}

        {!showWebRtcVideo && !showFallback && (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center text-[#9CA3AF]">
            <Camera className="mb-2 size-8 opacity-60" strokeWidth={1.4} aria-hidden="true" />
            <p className="text-sm font-medium text-[#F9FAFB]">
              {monitoringRevoked
                ? 'Monitoring revoked for this patient'
                : !online
                  ? 'Tablet is offline'
                  : transport === 'connecting'
                    ? 'Establishing WebRTC stream...'
                    : 'Waiting for authorized camera feed'}
            </p>
            <p className="mt-1 max-w-xs text-xs text-[#9CA3AF]">
              {monitoringRevoked
                ? 'The patient or doctor revoked monitoring. It resumes when the patient starts a scan on the tablet.'
                : 'Select Front or Rear below to switch the tablet camera remotely once connected.'}
            </p>
          </div>
        )}
      </div>

      {cameraError && (
        <div
          role="alert"
          className="mt-3 rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs font-medium text-[#991B1B]"
        >
          {cameraError}
        </div>
      )}

      {/* Remote camera controls */}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!online || monitoringRevoked || !hasFront || switching}
          onClick={() => onSwitchCamera('front')}
          className={`inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-[10px] border px-3 text-sm font-medium transition-colors disabled:opacity-45 ${
            activeCamera === 'front'
              ? 'border-[#DC2626] bg-[#DC2626] text-white'
              : 'border-[#E5E7EB] bg-white text-[#111827] hover:bg-[#F9FAFB]'
          }`}
        >
          <Camera className="size-4" strokeWidth={1.6} aria-hidden="true" />
          <span>Front camera</span>
        </button>

        <button
          type="button"
          disabled={!online || monitoringRevoked || !hasRear || switching}
          onClick={() => onSwitchCamera('rear')}
          className={`inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-[10px] border px-3 text-sm font-medium transition-colors disabled:opacity-45 ${
            activeCamera === 'rear'
              ? 'border-[#DC2626] bg-[#DC2626] text-white'
              : 'border-[#E5E7EB] bg-white text-[#111827] hover:bg-[#F9FAFB]'
          }`}
        >
          <Camera className="size-4" strokeWidth={1.6} aria-hidden="true" />
          <span>Rear camera</span>
        </button>

        <button
          type="button"
          disabled={!online || monitoringRevoked}
          onClick={onReconnectStream}
          aria-label="Reconnect live video stream"
          className="inline-flex min-h-10 items-center justify-center rounded-[10px] border border-[#E5E7EB] bg-white px-3 text-[#4B5563] transition-colors hover:bg-[#F9FAFB] disabled:opacity-45"
        >
          <RefreshCw className="size-4" strokeWidth={1.6} aria-hidden="true" />
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#F3F4F6] pt-3 text-xs text-[#6B7280]">
        <span>
          {concurrentSupported
            ? 'Simultaneous front/rear camera supported by hardware'
            : 'Single-lens switching mode (hardware does not support concurrent cameras)'}
        </span>
          <button
            type="button"
            disabled={monitoringRevoked}
            onClick={onRevokeMonitoring}
            className="inline-flex items-center gap-1 rounded-[8px] px-2 py-1 font-medium text-[#B91C1C] transition-colors hover:bg-[#FEF2F2] disabled:opacity-40"
          >
            <ShieldOff className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
            <span>Revoke stream</span>
          </button>
      </div>
    </section>
  );
}
