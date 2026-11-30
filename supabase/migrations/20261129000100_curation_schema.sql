-- Curation (docs/curation/contract.md).
-- Added to a database that is already live: no earlier migration file is edited.

-- Seguiment's own package. It is never a stray and may always notify.
create function public.cfg_self_package() returns text
  language sql immutable as $$ select 'dev.mamatracker.app' $$;
-- At most this many strays are announced by one snapshot; the rest are recorded unannounced.
create function public.cfg_stray_alert_cap() returns int
  language sql immutable as $$ select 5 $$;

-- Used only when an app's install time is unknown: one that is missing from a snapshot and back
-- within this time is taken to have been updated, not installed again, and is not announced.
create function public.cfg_stray_reannounce_after() returns interval
  language sql immutable as $$ select interval '1 day' $$;

revoke all on function
  public.cfg_self_package(), public.cfg_stray_alert_cap(), public.cfg_stray_reannounce_after()
  from public, anon, authenticated;
grant execute on function
  public.cfg_self_package(), public.cfg_stray_alert_cap(), public.cfg_stray_reannounce_after()
  to service_role;

alter table public.devices
  add column curation_at timestamptz,                 -- last curation block stored
  add column apps_at timestamptz,                     -- last installed-apps snapshot; null: none yet
  add column dnd_on boolean,                          -- null until the phone reports it
  add column dnd_seen_on_at timestamptz,              -- first time Do Not Disturb was reported on
  add column notification_access boolean,
  add column notification_access_seen_at timestamptz, -- first time access was reported held
  add column clearing boolean not null default false; -- may the phone clear notifications

-- Every app the phone has reported. `mark` null on an app that someone installed means a stray;
-- `mark` null on an app that came with the phone means it is left alone.
create table public.apps (
  device_id uuid not null references public.devices (id) on delete cascade,
  package text not null,
  label text not null,
  system boolean not null,                            -- came with the phone
  installed_at timestamptz,
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  removed_at timestamptz,                             -- missing from the latest snapshot
  mark text check (mark in ('may_notify', 'silent')),
  marked_at timestamptz,
  marked_by uuid references auth.users (id) on delete set null,
  primary key (device_id, package)
);

-- Running total of notifications per app and day, the day being the phone's local date.
create table public.notification_counts (
  device_id uuid not null references public.devices (id) on delete cascade,
  package text not null,
  day date not null,
  count int not null check (count >= 0),
  primary key (device_id, package, day)
);

-- Closed to every API role until granted; the admin migration decides what admins may read.
grant all on table public.apps, public.notification_counts to service_role;

-- Alerts: three more kinds, and the app a stray alert is about.
alter table public.alerts add column subject text;
alter table public.alerts drop constraint alerts_kind_check;
alter table public.alerts add constraint alerts_kind_check check (kind in (
  'sos', 'silent', 'stale_location', 'location_off', 'permission_lost',
  'stray', 'notification_access_lost', 'dnd_off'));

-- The index `alerts_one_open_condition` stays exactly as it is: the watchdog's own statements
-- name its predicate. The two new condition kinds fit it. A stray alert would not, because
-- there can be several strays at once, so a stray alert is stored already closed (see
-- `announce_stray` in the next migration).

-- Replaced to add `subject` and `subject_label`. The rest is the body in 20261109000300_notify.sql.
create or replace function public.notification_context(p_id uuid) returns jsonb
  language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'phase', n.phase,
    'kind', a.kind,
    'device_name', d.name,
    'opened_at', a.opened_at,
    'resolved_at', a.resolved_at,
    'alert_position', case when a.lat is null or a.lon is null then null else
      jsonb_build_object('lat', a.lat, 'lon', a.lon,
                         'accuracy_m', a.accuracy_m, 'time', a.position_time) end,
    'newest_position', (
      select jsonb_build_object('lat', nf.lat, 'lon', nf.lon,
                                'accuracy_m', nf.accuracy_m, 'time', nf.location_time)
        from public.newest_fix(d.id) nf),
    'alert_battery_pct', a.battery_pct,
    'device_battery_pct', d.last_battery_pct,
    'last_contact_at', d.last_ingest_at,
    'subject', a.subject,
    'subject_label', (
      select ap.label from public.apps ap
       where ap.device_id = a.device_id and ap.package = a.subject))
    from public.notifications n
    join public.alerts a on a.id = n.alert_id
    join public.devices d on d.id = a.device_id
   where n.id = p_id;
$$;
