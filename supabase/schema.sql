-- Tables the backend (backend/main.py) reads and writes through the Supabase
-- service key. Safe to run more than once: it creates what is missing and adds
-- any missing columns to tables you already have.
-- Run in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.

create table if not exists public.bookings (
  id text primary key,
  created_at timestamptz not null default now()
);

alter table public.bookings
  add column if not exists user_id text,                 -- Supabase Auth user id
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
  add column if not exists user_phone text default '';

create index if not exists profiles_stripe_customer_idx on public.profiles (stripe_customer_id);

alter table public.bookings enable row level security;
alter table public.profiles enable row level security;

drop policy if exists bookings_select_own on public.bookings;
create policy bookings_select_own
  on public.bookings for select to authenticated
  using ((select auth.uid()::text) = user_id::text);

drop policy if exists bookings_insert_own on public.bookings;
create policy bookings_insert_own
  on public.bookings for insert to authenticated
  with check ((select auth.uid()::text) = user_id::text);

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own
  on public.profiles for select to authenticated
  using ((select auth.uid()::text) = id::text);

drop policy if exists profiles_insert_own on public.profiles;
create policy profiles_insert_own
  on public.profiles for insert to authenticated
  with check ((select auth.uid()::text) = id::text);

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own
  on public.profiles for update to authenticated
  using ((select auth.uid()::text) = id::text)
  with check ((select auth.uid()::text) = id::text);

revoke all on public.bookings from anon, authenticated;
revoke all on public.profiles from anon, authenticated;
grant select, insert on public.bookings to authenticated;
grant select on public.profiles to authenticated;
grant insert (id, user_name, user_phone, updated_at) on public.profiles to authenticated;
grant update (id, user_name, user_phone, updated_at) on public.profiles to authenticated;

-- Existing rows owned by 'admin' or with no user_id are intentionally not
-- visible to signed-in users; reassign only after verifying the real owner.

-- Make PostgREST pick up the new columns immediately.
notify pgrst, 'reload schema';
