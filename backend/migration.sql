-- Pulso Hospital Monitoring schema (v1)
create table if not exists patients (
  id uuid primary key default gen_random_uuid(),
  display_name text not null,
  room text,
  age integer,
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists devices (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid references patients(id) on delete cascade,
  label text,
  token_hash text unique,
  pairing_code text,
  pairing_expires_at timestamptz,
  claimed boolean not null default false,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz
);

create table if not exists readings (
  id bigserial primary key,
  patient_id uuid not null references patients(id) on delete cascade,
  device_id uuid references devices(id) on delete set null,
  measured_at timestamptz not null default now(),
  bpm numeric(5,1) not null check (bpm >= 20 and bpm <= 250),
  signal_quality integer check (signal_quality >= 0 and signal_quality <= 100),
  respiratory_rate numeric(4,1),
  perfusion_index numeric(5,2),
  hrv_rmssd numeric(6,2),
  is_simulated boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists idx_readings_patient_time on readings (patient_id, measured_at desc);

create table if not exists bp_readings (
  id bigserial primary key,
  patient_id uuid not null references patients(id) on delete cascade,
  device_id uuid references devices(id) on delete set null,
  systolic integer not null check (systolic >= 40 and systolic <= 300),
  diastolic integer not null check (diastolic >= 20 and diastolic <= 250),
  pulse integer,
  source text not null default 'manual',
  is_simulated boolean not null default false,
  measured_at timestamptz not null default now()
);
create index if not exists idx_bp_patient_time on bp_readings (patient_id, measured_at desc);

-- v2: pairing codes removed; staff accounts + tokens; patient ID + tablet assignment
alter table patients add column if not exists patient_code text;
create unique index if not exists idx_patients_patient_code on patients (patient_code) where patient_code is not null;

do $$
declare r record; i int := 1001;
begin
  for r in select id from patients where patient_code is null order by created_at asc loop
    update patients set patient_code = 'PID-' || i where id = r.id;
    i := i + 1;
  end loop;
end $$;

alter table devices drop column if exists pairing_code;
alter table devices drop column if exists pairing_expires_at;
alter table devices drop column if exists claimed;
alter table devices add column if not exists assigned_at timestamptz;

create table if not exists staff_users (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null unique,
  password_hash text not null,
  role text not null default 'staff',
  created_at timestamptz not null default now()
);

create table if not exists staff_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references staff_users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

alter table bp_readings add column if not exists is_estimated boolean not null default false;
