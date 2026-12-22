import { ShieldCheck, Smile } from 'lucide-react';
import type { ConsentRecord, MoodRecord } from '../types';

interface MoodCardProps {
  records: MoodRecord[];
  isMinor: boolean;
  moodConsent?: ConsentRecord;
}

const LABELS: Record<MoodRecord['category'], string> = {
  happy: 'Happy expression',
  sad: 'Sad expression',
  neutral: 'Neutral expression',
  angry: 'Angry expression',
  surprised: 'Surprised expression',
};

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function MoodCard({ records, isMinor, moodConsent }: MoodCardProps) {
  const latest = records[0] ?? null;

  return (
    <section className="rounded-2xl border border-[#E5E7EB] bg-white p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Smile className="size-4 text-[#4B5563]" strokeWidth={1.6} aria-hidden="true" />
          <h2 className="text-sm font-medium text-[#111827]">Expression screening</h2>
        </div>
        <span className="rounded-full border border-[#E5E7EB] bg-[#F9FAFB] px-2.5 py-0.5 text-[11px] font-medium text-[#4B5563]">
          Experimental
        </span>
      </div>

      {latest ? (
        <div className="mb-3 flex items-baseline justify-between gap-2">
          <span className="text-lg font-medium text-[#111827]">{LABELS[latest.category]}</span>
          <span className="font-mono-num text-xs text-[#6B7280]">
            {latest.confidence !== null ? `${Math.round(latest.confidence * 100)}% conf.` : 'On-device'}
          </span>
        </div>
      ) : (
        <p className="mb-3 text-sm text-[#6B7280]">No expression classifications recorded</p>
      )}

      <div className="mb-3 flex items-center gap-2 rounded-[10px] border border-[#E5E7EB] bg-[#F9FAFB] px-3 py-2 text-xs text-[#4B5563]">
        <ShieldCheck
          className={`size-4 shrink-0 ${moodConsent?.granted ? 'text-[#15803D]' : 'text-[#6B7280]'}`}
          strokeWidth={1.6}
          aria-hidden="true"
        />
        <span>
          {isMinor
            ? moodConsent?.granted
              ? `Guardian consent recorded (${moodConsent.granted_by_name ?? moodConsent.relationship ?? 'authorized'}). No video saved.`
              : 'Minor account — waiting for explicit guardian consent before classification.'
            : 'Processed locally on tablet with ML Kit. No facial video is stored.'}
        </span>
      </div>

      <p className="mb-3 text-xs leading-relaxed text-[#6B7280]">
        Experimental facial expression classification only. Does not establish emotional or mental state and is not a psychological diagnosis.
      </p>

      {records.length > 0 && (
        <div className="max-h-36 overflow-auto border-t border-[#F3F4F6] pt-2">
          {records.slice(0, 6).map((m) => (
            <div key={m.id} className="flex items-center justify-between py-1.5 text-xs">
              <span className="font-medium text-[#111827]">
                {LABELS[m.category]}
                {m.is_simulated ? <span className="ml-1 text-[#B45309]">· SIM</span> : null}
              </span>
              <span className="font-mono-num text-[#6B7280]">
                {m.confidence !== null ? `${Math.round(m.confidence * 100)}%` : '—'} · {fmtTime(m.measured_at)}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
