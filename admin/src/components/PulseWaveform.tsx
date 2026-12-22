import { useEffect, useRef } from 'react';

interface PulseWaveformProps {
  samples: number[];
  active: boolean;
  emptyLabel?: string;
}

export function PulseWaveform({
  samples,
  active,
  emptyLabel = 'Waiting for optical PPG signal',
}: PulseWaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const draw = () => {
      const rect = container.getBoundingClientRect();
      const width = Math.max(260, Math.floor(rect.width));
      const height = 176;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr;
        canvas.height = height * dpr;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);

      // Clinical grid
      ctx.strokeStyle = '#F3F4F6';
      ctx.lineWidth = 1;
      for (let c = 1; c < 10; c++) {
        const x = Math.round((width * c) / 10) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
      for (let r = 1; r < 4; r++) {
        const y = Math.round((height * r) / 4) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      // Baseline
      ctx.strokeStyle = '#FEE2E2';
      ctx.beginPath();
      ctx.moveTo(0, height / 2);
      ctx.lineTo(width, height / 2);
      ctx.stroke();

      if (samples.length < 2) {
        ctx.fillStyle = '#6B7280';
        ctx.font = '500 13px Figtree, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(emptyLabel, width / 2, height / 2);
        ctx.restore();
        return;
      }

      const padY = 18;
      const usableH = height - padY * 2;
      ctx.beginPath();
      for (let i = 0; i < samples.length; i++) {
        const x = (i / Math.max(1, samples.length - 1)) * width;
        const clamped = Math.max(-1, Math.min(1, samples[i]!));
        const y = height / 2 - (clamped * usableH) / 2;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.lineTo(width, height);
      ctx.lineTo(0, height);
      ctx.closePath();
      ctx.fillStyle = 'rgba(220, 38, 38, 0.06)';
      ctx.fill();

      ctx.beginPath();
      for (let i = 0; i < samples.length; i++) {
        const x = (i / Math.max(1, samples.length - 1)) * width;
        const clamped = Math.max(-1, Math.min(1, samples[i]!));
        const y = height / 2 - (clamped * usableH) / 2;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = active ? '#DC2626' : '#EF4444';
      ctx.lineWidth = 2.25;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();

      if (active) {
        const lastVal = Math.max(-1, Math.min(1, samples[samples.length - 1]!));
        const lastY = height / 2 - (lastVal * usableH) / 2;
        ctx.beginPath();
        ctx.arc(width - 4, lastY, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#DC2626';
        ctx.fill();
      }
      ctx.restore();
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(container);
    return () => ro.disconnect();
  }, [samples, active, emptyLabel]);

  return (
    <div ref={containerRef} className="overflow-hidden rounded-xl border border-[#E5E7EB] bg-white">
      <canvas ref={canvasRef} role="img" aria-label="Live optical PPG pulse waveform" className="block h-[176px] w-full" />
      <div className="flex items-center justify-between border-t border-[#F3F4F6] bg-[#F9FAFB] px-3 py-1.5 font-mono-num text-[11px] text-[#6B7280]">
        <span>-8s</span>
        <span>-6s</span>
        <span>-4s</span>
        <span>-2s</span>
        <span className="font-medium text-[#DC2626]">{active ? 'Live' : 'Last'}</span>
      </div>
    </div>
  );
}
