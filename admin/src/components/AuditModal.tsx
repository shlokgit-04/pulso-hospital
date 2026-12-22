import { X } from 'lucide-react';
import { useEffect } from 'react';
import type { AuditLogRow } from '../types';

interface AuditModalProps {
  open: boolean;
  logs: AuditLogRow[];
  onClose: () => void;
}

export function AuditModal({ open, logs, onClose }: AuditModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#111827]/40 p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="flex max-h-[80vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[#E5E7EB] bg-white shadow-lg">
        <div className="flex items-center justify-between border-b border-[#E5E7EB] px-5 py-4">
          <h2 className="text-base font-medium text-[#111827]">Security audit log</h2>
          <button
            type="button"
            aria-label="Close audit log"
            onClick={onClose}
            className="flex size-8 items-center justify-center rounded-[8px] text-[#6B7280] hover:bg-[#F3F4F6] hover:text-[#111827]"
          >
            <X className="size-4" strokeWidth={1.75} />
          </button>
        </div>
        <div className="overflow-auto p-5">
          {logs.length === 0 ? (
            <p className="text-sm text-[#6B7280]">No audit events yet</p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#E5E7EB] text-[#6B7280]">
                  <th className="py-2 pr-3 font-medium">Timestamp</th>
                  <th className="py-2 pr-3 font-medium">Actor</th>
                  <th className="py-2 pr-3 font-medium">Action</th>
                  <th className="py-2 font-medium">Details</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((l) => (
                  <tr key={l.id} className="border-b border-[#F3F4F6] last:border-0">
                    <td className="py-2 pr-3 whitespace-nowrap font-mono-num text-[#6B7280]">
                      {new Date(l.created_at).toLocaleString()}
                    </td>
                    <td className="py-2 pr-3 text-[#4B5563]">{l.actor_type}</td>
                    <td className="py-2 pr-3 font-mono-num font-medium text-[#111827]">{l.action}</td>
                    <td className="py-2 font-mono-num text-[#6B7280] break-all">
                      {Object.keys(l.detail || {}).length ? JSON.stringify(l.detail) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
