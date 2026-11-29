-- SQL-side thresholds from spec section 3. Change a value here and nowhere else.
create function public.cfg_live_duration() returns interval
  language sql immutable as $$ select interval '30 minutes' $$;
create function public.cfg_silent_normal() returns interval
  language sql immutable as $$ select interval '2 hours' $$;
create function public.cfg_silent_live() returns interval
  language sql immutable as $$ select interval '5 minutes' $$;
create function public.cfg_stale_location() returns interval
  language sql immutable as $$ select interval '3 hours' $$;
create function public.cfg_retention() returns interval
  language sql immutable as $$ select interval '30 days' $$;
create function public.cfg_notify_claim() returns interval
  language sql immutable as $$ select interval '60 seconds' $$;
create function public.cfg_notify_cutoff() returns interval
  language sql immutable as $$ select interval '24 hours' $$;

revoke all on function
  public.cfg_live_duration(), public.cfg_silent_normal(), public.cfg_silent_live(),
  public.cfg_stale_location(), public.cfg_retention(), public.cfg_notify_claim(),
  public.cfg_notify_cutoff()
  from public, anon, authenticated;
grant execute on function
  public.cfg_live_duration(), public.cfg_silent_normal(), public.cfg_silent_live(),
  public.cfg_stale_location(), public.cfg_retention(), public.cfg_notify_claim(),
  public.cfg_notify_cutoff()
  to service_role;

create table public.devices (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  token_hash text not null unique,
  fcm_token text,
  app_version text not null default '',
  mode text not null default 'normal' check (mode in ('normal', 'live')),
  live_until timestamptz,
  live_started_at timestamptz,
  reported_mode text not null default 'normal' check (reported_mode in ('normal', 'live')),
  location_expected_since timestamptz,
  last_ingest_at timestamptz,
  last_location_time timestamptz,
  last_battery_pct int,
  last_charging boolean,
  location_enabled boolean not null default true,
  permission text not null default 'always'
    check (permission in ('always', 'while_in_use', 'denied')),
  precise boolean not null default true,
  battery_exempt boolean not null default true
);

create table public.fixes (
  id uuid primary key,                       -- generated on the phone
  device_id uuid not null references public.devices (id) on delete cascade,
  recorded_at timestamptz not null,
  location_time timestamptz not null,
  received_at timestamptz not null,          -- server time
  lat double precision not null,
  lon double precision not null,
  accuracy_m double precision,
  provider text,
  fresh boolean not null,
  battery_pct int,
  charging boolean,
  mode text not null check (mode in ('normal', 'live'))
);
create index fixes_device_location_time on public.fixes (device_id, location_time desc);

create table public.alerts (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices (id) on delete cascade,
  source text not null default 'tracker',
  kind text not null
    check (kind in ('sos', 'silent', 'stale_location', 'location_off', 'permission_lost')),
  event_id uuid unique,                      -- sos only: the phone's event id
  opened_at timestamptz not null,
  resolved_at timestamptz,
  resolved_by uuid references auth.users (id) on delete set null,
  lat double precision,
  lon double precision,
  accuracy_m double precision,
  position_time timestamptz,                 -- time of the position above
  battery_pct int
);
create unique index alerts_one_open_condition on public.alerts (device_id, kind)
  where resolved_at is null and kind <> 'sos';
create index alerts_device_opened on public.alerts (device_id, opened_at desc);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  alert_id uuid not null references public.alerts (id) on delete cascade,
  phase text not null check (phase in ('opened', 'resolved')),
  created_at timestamptz not null,
  sent_at timestamptz,
  last_attempt_at timestamptz,
  attempts int not null default 0,
  last_error text,
  unique (alert_id, phase)
);
create index notifications_unsent on public.notifications (created_at) where sent_at is null;

create table public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);

-- When the watchdog last ran to the end. If the scheduled job, the Vault entries or the
-- function break, no alert can be sent and nothing else shows it: the dashboard reads this row
-- and warns when the time is old. One row, always present; null until the first good run.
create table public.watchdog_status (
  id boolean primary key default true check (id),
  last_ok_at timestamptz
);
insert into public.watchdog_status default values;

-- New tables are closed to every API role until granted. The functions and the tests work
-- through the service role; the access migration (Task 4) decides what signed-in users may read.
grant all on table
  public.devices, public.fixes, public.alerts, public.notifications, public.admins,
  public.watchdog_status
  to service_role;
