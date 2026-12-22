export const CONFIG = {
  API_BASE:
    (import.meta.env.VITE_API_BASE as string | undefined) ||
    'https://qjmtuhnhrrdzshzkaowi.supabase.co/functions/v1/pulso-hospital-api',
  RELAY_WS_BASE:
    (import.meta.env.VITE_RELAY_WS_BASE as string | undefined) ||
    'wss://pulso-hospital-relay.vaneshlok04.workers.dev',
  CLERK_PUBLISHABLE_KEY:
    (import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined) ||
    'pk_test_Z2l2aW5nLWNvcmdpLTQ4MTkuY2xlcmsuYWNjb3VudHMuZGV2JA',
  AUTHORIZED_ADMIN_EMAIL: 'shlokvane04@gmail.com',
};

export const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ],
};
