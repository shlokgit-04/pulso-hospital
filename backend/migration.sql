-- Pulso Hospital Edition self-hosted PostgreSQL schema (NO nurse / NO pairing codes)
create table if not exists hospital_patients (
  id uuid primary key default gen_random_uuid(),
  username text not null unique check (username ~ '^[a-z0-9._-]{3,40}$'),
  password_hash text not null,
  full_name text not null,
  age integer not null check (age >= 0 and age <= 120),
  gender text not null check (gender in ('male', 'female', 'non_binary', 'prefer_not_to_say')),
  room text,
  notes text,
  is_minor boolean generated always as (age < 18) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists hospital_devices (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references hospital_patients(id) on delete cascade,
  device_key text not null,
  device_name text,
  android_version text,
  app_version text,
  has_front_camera boolean not null default true,
  has_rear_camera boolean not null default true,
  has_torch boolean not null default true,
  concurrent_cameras boolean not null default false,
  active_camera text not null default 'rear' check (active_camera in ('front', 'rear', 'none')),
  monitoring_active boolean not null default false,
  monitoring_revoked boolean not null default false,
  monitoring_mode text default 'idle',
  last_error text,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (patient_id, device_key)
);

create table if not exists hospital_sessions (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references hospital_patients(id) on delete cascade,
  device_id uuid not null references hospital_devices(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists hospital_consents (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references hospital_patients(id) on delete cascade,
  consent_type text not null check (consent_type in ('monitoring_camera', 'mood_detection_child', 'telehealth_stream')),
  granted boolean not null,
  granted_by_name text,
  relationship text,
  terms_version text not null default '1.0',
  created_at timestamptz not null default now()
);

create table if not exists hospital_readings (
  id bigserial primary key,
  patient_id uuid not null references hospital_patients(id) on delete cascade,
  device_id uuid references hospital_devices(id) on delete set null,
  mode text not null default 'fingertip',
  bpm numeric(5,1) not null check (bpm >= 20 and bpm <= 250),
  signal_quality integer check (signal_quality >= 0 and signal_quality <= 100),
  hrv_rmssd numeric(6,2),
  hrv_sdnn numeric(6,2),
  respiratory_rate numeric(4,1),
  perfusion_index numeric(5,2),
  stress_index integer,
  rhythm_regularity numeric(5,2),
  dominant_channel text,
  state text,
  waveform_snapshot jsonb not null default '[]'::jsonb,
  is_simulated boolean not null default false,
  measured_at timestamptz not null default now()
);

create table if not exists hospital_bp_readings (
  id bigserial primary key,
  patient_id uuid not null references hospital_patients(id) on delete cascade,
  device_id uuid references hospital_devices(id) on delete set null,
  systolic integer not null check (systolic >= 40 and systolic <= 300),
  diastolic integer not null check (diastolic >= 20 and diastolic <= 250),
  pulse integer,
  signal_quality integer,
  source text not null check (source in ('experimental_optical', 'bluetooth_cuff', 'manual_cuff')),
  is_experimental boolean not null default false,
  notes text,
  is_simulated boolean not null default false,
  measured_at timestamptz not null default now()
);

create table if not exists hospital_mood_readings (
  id bigserial primary key,
  patient_id uuid not null references hospital_patients(id) on delete cascade,
  device_id uuid references hospital_devices(id) on delete set null,
  category text not null check (category in ('happy', 'sad', 'neutral', 'angry', 'surprised')),
  confidence numeric(4,3),
  source text not null default 'mlkit_on_device',
  guardian_consent_verified boolean not null default false,
  is_experimental boolean not null default true,
  is_simulated boolean not null default false,
  measured_at timestamptz not null default now()
);

create table if not exists hospital_audit_logs (
  id bigserial primary key,
  actor_type text not null,
  actor_id text,
  patient_id uuid,
  action text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
