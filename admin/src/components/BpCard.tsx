import { AlertTriangle, Gauge } from 'lucide-react';
import { useState } from 'react';
import type { BpRecord } from '../types';

interface BpCardProps {
  records: BpRecord[];
  onLogBp: (input: { systolic: number; diastolic: number; pulse?: number; source: 'manual_cuff' | 'bluetooth_cuff'; notes?: string }) => Promise<void>;
}

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function BpCard({ records, onLogBp }: BpCardProps) {
  const [sys, setSys] = useState('');
  const [dia, setDia] = useState('');
  const [pulse, setPulse] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const latest = records[0] ?? null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    const s = Number(sys);
    const d = Number(dia);
    const p = pulse.trim() ? Number(pulse) : undefined;
    if (!Number.isInteger(s) || s < 40 || s > 300 || !Number.isInteger(d) || d < 20 || d > 250 || s <= d) {
      setErr('Enter valid systolic and diastolic mmHg values (systolic > diastolic)');
      return;
    }
    setSaving(true);
    try {
      await onLogBp({ systolic: s, diastolic: d, pulse: p, source: 'manual_cuff' });
      setSys('');
      setDia('');
      setPulse('');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Unable to save BP reading');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-2xl border border-[#E5E7EB] bg-white p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Gauge className="size-4 text-[#4B5563]" strokeWidth={1.6} aria-hidden="true" />
          <h2 className="text-sm font-medium text-[#111827]">Blood pressure</h2>
        </div>
        {latest && (
          <span
            className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
              latest.is_experimental
                ? 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]'
                : 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]'
            }`}
          >
            {latest.is_experimental
              ? 'Experimental optical'
              : latest.source === 'bluetooth_cuff'
                ? 'Bluetooth cuff'
                : 'Manual cuff'}
          </span>
        )}
      </div>

      {latest ? (
        <div className="mb-3 flex items-baseline gap-2">
          <span className="font-mono-num text-3xl font-medium text-[#111827]">
            {latest.systolic}/{latest.diastolic}
          </span>
          <span className="text-xs text-[#6B7280]">mmHg</span>
          {latest.signal_quality !== null && (
            <span className="ml-auto font-mono-num text-xs text-[#6B7280]">
              SQI {latest.signal_quality}%
            </span>
          )}
        </div>
      ) : (
        <p className="mb-3 text-sm text-[#6B7280]">No BP readings recorded yet</p>
      )}

      <div className="mb-4 flex items-start gap-2 rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.7} aria-hidden="true" />
        <span>
          Camera-based optical BP readings are experimental, uncalibrated trends and must not be used for diagnosis or treatment decisions. Log validated cuff measurements below.
        </span>
      </div>

      <form onSubmit={submit} className="mb-4 grid grid-cols-4 gap-2">
        <input
          type="number"
          inputMode="numeric"
          aria-label="Systolic mmHg"
          placeholder="Sys"
          value={sys}
          onChange={(e) => setSys(e.target.value)}
          className="min-h-9 rounded-[10px] border border-[#E5E7EB] px-2.5 font-mono-num text-sm text-[#111827] focus:border-[#DC2626] focus:outline-none"
        />
        <input
          type="number"
          inputMode="numeric"
          aria-label="Diastolic mmHg"
          placeholder="Dia"
          value={dia}
          onChange={(e) => setDia(e.target.value)}
          className="min-h-9 rounded-[10px] border border-[#E5E7EB] px-2.5 font-mono-num text-sm text-[#111827] focus:border-[#DC2626] focus:outline-none"
        />
        <input
          type="number"
          inputMode="numeric"
          aria-label="Pulse BPM (optional)"
          placeholder="Pulse"
          value={pulse}
          onChange={(e) => setPulse(e.target.value)}
          className="min-h-9 rounded-[10px] border border-[#E5E7EB] px-2.5 font-mono-num text-sm text-[#111827] focus:border-[#DC2626] focus:outline-none"
        />
        <button
          type="submit"
          disabled={saving}
          className="min-h-9 rounded-[10px] bg-[#111827] px-3 text-xs font-medium text-white transition-colors hover:bg-[#1F2937] disabled:opacity-50"
        >
          {saving ? 'Saving' : 'Log cuff'}
        </button>
      </form>
      {err && <p className="mb-3 text-xs text-[#B91C1C]">{err}</p>}

      {records.length > 0 && (
        <div className="max-h-44 overflow-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#E5E7EB] text-[#6B7280]">
                <th className="py-1.5 font-medium">Time</th>
                <th className="py-1.5 font-medium">Reading</th>
                <th className="py-1.5 font-medium">Source</th>
              </tr>
            </thead>
            <tbody>
              {records.slice(0, 8).map((r) => (
                <tr key={r.id} className="border-b border-[#F3F4F6] last:border-0">
                  <td className="py-2 font-mono-num text-[#6B7280]">{fmtTime(r.measured_at)}</td>
                  <td className="py-2 font-mono-num font-medium text-[#111827]">
                    {r.systolic}/{r.diastolic}
                    {r.pulse ? <span className="ml-1.5 font-normal text-[#6B7280]">({r.pulse} bpm)</span> : null}
                  </td>
                  <td className="py-2 text-[#4B5563]">
                    {r.source === 'experimental_optical'
                      ? 'Optical (exp.)'
                      : r.source === 'bluetooth_cuff'
                        ? 'BLE cuff'
                        : 'Manual cuff'}
                    {r.is_simulated ? ' · SIM' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
