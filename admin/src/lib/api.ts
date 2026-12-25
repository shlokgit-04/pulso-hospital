import { CONFIG } from '../config';
import type {
  AuditLogRow,
  BpRecord,
  DashboardStats,
  PatientDetail,
  PatientSummary,
  TokenGetter,
} from '../types';

async function request<T>(
  getToken: TokenGetter,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const token = await getToken();
  const res = await fetch(`${CONFIG.API_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export const adminApi = {
  me: (getToken: TokenGetter) =>
    request<{ admin: boolean; email: string; user_id: string }>(getToken, '/api/admin/me'),
  stats: (getToken: TokenGetter) =>
    request<DashboardStats>(getToken, '/api/admin/stats'),
  listPatients: (getToken: TokenGetter) =>
    request<{ patients: PatientSummary[]; server_time: string }>(getToken, '/api/patients'),
  getPatient: (getToken: TokenGetter, id: string) =>
    request<PatientDetail>(getToken, `/api/patients/${id}`),
  updatePatient: (getToken: TokenGetter, id: string, patch: { full_name?: string; room?: string | null; notes?: string | null }) =>
    request<{ patient: PatientDetail['patient'] }>(getToken, `/api/patients/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deletePatient: (getToken: TokenGetter, id: string) =>
    request<{ deleted: boolean }>(getToken, `/api/patients/${id}`, { method: 'DELETE' }),
  logBp: (
    getToken: TokenGetter,
    id: string,
    body: { systolic: number; diastolic: number; pulse?: number; source?: 'manual_cuff' | 'bluetooth_cuff'; notes?: string },
  ) =>
    request<BpRecord>(getToken, `/api/patients/${id}/bp`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  requestCameraSwitch: (getToken: TokenGetter, id: string, camera: 'front' | 'rear') =>
    request<{ ok: boolean; camera: string }>(getToken, `/api/patients/${id}/camera`, {
      method: 'POST',
      body: JSON.stringify({ camera }),
    }),
  revokeMonitoring: (getToken: TokenGetter, id: string) =>
    request<{ revoked: boolean }>(getToken, `/api/patients/${id}/revoke`, { method: 'POST' }),
  restoreMonitoring: (getToken: TokenGetter, id: string) =>
    request<{ restored: boolean; last_revoked_by?: 'doctor' | 'patient' }>(getToken, `/api/patients/${id}/restore`, {
      method: 'POST',
    }),
  resetAllPatients: (getToken: TokenGetter) =>
    request<{ deleted: boolean }>(getToken, '/api/admin/patients/reset-all', {
      method: 'POST',
      body: JSON.stringify({ confirm: 'RESET_ALL_PATIENTS' }),
    }),
  getAuditLogs: (getToken: TokenGetter) =>
    request<{ logs: AuditLogRow[] }>(getToken, '/api/admin/audit'),
};
