export const CONFIG = {
  API_BASE:
    (import.meta.env.VITE_API_BASE as string | undefined) ||
    'https://qjmtuhnhrrdzshzkaowi.supabase.co/functions/v1/pulso-hospital-api',
  RELAY_WS_BASE:
    (import.meta.env.VITE_RELAY_WS_BASE as string | undefined) ||
    'wss://pulso-hospital-relay.vaneshlok04.workers.dev',
  RELAY_HTTP_BASE:
    (import.meta.env.VITE_RELAY_HTTP_BASE as string | undefined) ||
    'https://pulso-hospital-relay.vaneshlok04.workers.dev',
  CLERK_PUBLISHABLE_KEY:
    (import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined) ||
    'pk_test_Z2l2aW5nLWNvcmdpLTQ4MTkuY2xlcmsuYWNjb3VudHMuZGV2JA',
  AUTHORIZED_ADMIN_EMAIL: 'shlokvane04@gmail.com',
};

export const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];

export const RTC_CONFIG: RTCConfiguration = {
  iceServers: DEFAULT_ICE_SERVERS,
  iceCandidatePoolSize: 4,
};

export async function fetchIceServers(token: string | null): Promise<{ iceServers: RTCIceServer[]; turnEnabled: boolean }> {
  if (!token) return { iceServers: DEFAULT_ICE_SERVERS, turnEnabled: false };
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetch(`${CONFIG.RELAY_HTTP_BASE}/turn-credentials`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal: ctrl.signal,
    });
    if (!res.ok) return { iceServers: DEFAULT_ICE_SERVERS, turnEnabled: false };
    const data = (await res.json()) as { iceServers?: RTCIceServer[]; turnEnabled?: boolean };
    if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
      return { iceServers: data.iceServers, turnEnabled: data.turnEnabled === true };
    }
  } catch {
    // Graceful STUN fallback
  } finally {
    window.clearTimeout(timer);
  }
  return { iceServers: DEFAULT_ICE_SERVERS, turnEnabled: false };
}
