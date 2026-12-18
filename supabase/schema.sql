-- Tables the backend (backend/main.py) reads and writes through the Supabase
-- service key. Safe to run more than once: it creates what is missing and adds
-- any missing columns to tables you already have.
-- Run in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.

create table if not exists public.bookings (
  id text primary key,
  created_at timestamptz not null default now()
);

alter table public.bookings
  add column if not exists user_id text,                 -- Supabase user id, or 'admin' for X-API-Key calls
  add column if not exists user_name text,
  add column if not exists user_phone text,
  add column if not exists user_email text,
  add column if not exists expo_push_token text default '',
  add column if not exists booking_type text,
  add column if not exists channel text default 'voice',
  add column if not exists venue_name text,
  add column if not exists venue_phone text default '',
  add column if not exists venue_address text default '',
  add column if not exists maps_url text default '',
  add column if not exists target_url text default '',
  add column if not exists portal_username text default '',
  add column if not exists portal_password text default '',  -- stored Fernet-encrypted by the backend
  add column if not exists target_date text,
  add column if not exists preferred_time text,
  add column if not exists fallback_window text,
  add column if not exists party_size integer default 1,
  add column if not exists extra_details text default '',
  add column if not exists trigger_at timestamptz,
  add column if not exists status text default 'scheduled',
  add column if not exists attempts integer default 0,
  add column if not exists notes text,
  add column if not exists booked_time text,
  add column if not exists confirmation_number text,
  add column if not exists vapi_call_id text,
  add column if not exists transcript text,
  add column if not exists ics_base64 text;

create index if not exists bookings_user_id_idx on public.bookings (user_id);
create index if not exists bookings_status_idx on public.bookings (status);
create index if not exists bookings_vapi_call_id_idx on public.bookings (vapi_call_id);

create table if not exists public.profiles (
  id text primary key,
  updated_at timestamptz default now()
);

alter table public.profiles
  add column if not exists stripe_customer_id text,
  add column if not exists subscription_status text default 'inactive',
  add column if not exists user_name text default '',
  add column if not exists user_email text default '',
  add column if not exists user_phone text default '',
  add column if not exists providers_using jsonb not null default '[]'::jsonb,
  add column if not exists providers_interested jsonb not null default '[]'::jsonb,
  add column if not exists profile_setup_complete boolean not null default false;

create index if not exists profiles_stripe_customer_idx on public.profiles (stripe_customer_id);

-- The backend uses the service key, which bypasses row level security. Turning
-- RLS on with no policies stops the app's publishable key from reading these
-- tables directly.
alter table public.bookings enable row level security;
alter table public.profiles enable row level security;

-- Make PostgREST pick up the new columns immediately.
notify pgrst, 'reload schema';
