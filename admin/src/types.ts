export interface DeviceRecord {
  id: string;
  patient_id: string;
  device_key: string;
  device_name: string | null;
  android_version: string | null;
  app_version: string | null;
  has_front_camera: boolean;
  has_rear_camera: boolean;
  has_torch: boolean;
  concurrent_cameras: boolean;
  active_camera: 'front' | 'rear' | 'none';
  monitoring_active: boolean;
  monitoring_revoked: boolean;
  monitoring_mode: 'heartbeat' | 'bp' | 'mood' | 'camera_only' | 'idle' | null;
  last_error: string | null;
  last_seen_at: string | null;
  online: boolean;
}

export interface ReadingRecord {
  id: number;
  patient_id: string;
  mode: 'fingertip' | 'face';
  bpm: number;
  signal_quality: number | null;
  hrv_rmssd: number | null;
  hrv_sdnn: number | null;
  respiratory_rate: number | null;
  perfusion_index: number | null;
  stress_index: number | null;
  rhythm_regularity: number | null;
  dominant_channel: string | null;
  state: string | null;
  waveform_snapshot?: number[];
  is_simulated: boolean;
  measured_at: string;
}

export interface BpRecord {
  id: number;
  patient_id: string;
  systolic: number;
  diastolic: number;
  pulse: number | null;
  signal_quality: number | null;
  source: 'experimental_optical' | 'bluetooth_cuff' | 'manual_cuff';
  is_experimental: boolean;
  notes: string | null;
  is_simulated: boolean;
  measured_at: string;
}

export interface MoodRecord {
  id: number;
  patient_id: string;
  category: 'happy' | 'sad' | 'neutral' | 'angry' | 'surprised';
  confidence: number | null;
  source: string;
  guardian_consent_verified: boolean;
  is_experimental: boolean;
  is_simulated: boolean;
  measured_at: string;
}

export interface ConsentRecord {
  consent_type: string;
  granted: boolean;
  granted_by_name: string | null;
  relationship: string | null;
  terms_version: string;
  created_at: string;
}

export interface PatientSummary {
  id: string;
  username: string;
  full_name: string;
  age: number;
  gender: string;
  room: string | null;
  notes: string | null;
  is_minor: boolean;
  created_at: string;
  updated_at: string;
  devices: DeviceRecord[];
  device_online: boolean;
  active_camera: 'front' | 'rear' | 'none';
  monitoring_active: boolean;
  monitoring_revoked: boolean;
  monitoring_mode: string;
  last_seen_at: string | null;
  last_reading: ReadingRecord | null;
  last_bp: BpRecord | null;
  last_mood: MoodRecord | null;
}

export interface PatientDetail {
  patient: {
    id: string;
    username: string;
    full_name: string;
    age: number;
    gender: string;
    room: string | null;
    notes: string | null;
    is_minor: boolean;
    created_at: string;
    updated_at: string;
  };
  devices: DeviceRecord[];
  consents: Record<string, ConsentRecord>;
  readings: ReadingRecord[];
  bp: BpRecord[];
  moods: MoodRecord[];
}

export interface AuditLogRow {
  id: number;
  actor_type: string;
  actor_id: string | null;
  patient_id: string | null;
  action: string;
  detail: Record<string, unknown>;
  created_at: string;
}

export interface DashboardStats {
  registered_patients: number;
  online_devices: number;
  disconnected_devices: number;
  active_heartbeat: number;
  available_cameras: number;
  mood_results_count: number;
  bp_readings_count: number;
  server_time: string;
}

export type TokenGetter = () => Promise<string | null>;
