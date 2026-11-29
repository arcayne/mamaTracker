-- Who is an admin. Security definer so that it can read `admins` for any caller.
create function public.is_admin() returns boolean
  language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.admins a where a.user_id = (select auth.uid())
  );
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated, service_role;

-- Tables: admins may select; nobody writes through the API.
revoke all on table
  public.devices, public.fixes, public.alerts, public.notifications, public.admins,
  public.watchdog_status
  from anon, authenticated;
grant select on table
  public.fixes, public.alerts, public.notifications, public.admins, public.watchdog_status
  to authenticated;
-- The device row holds two secrets: the hash of the device token and the push token. The
-- dashboard needs neither, so a signed-in user may read only the columns named here. A new
-- column on `devices` is closed until it is added to this list.
grant select (
  id, name, app_version, mode, live_until, live_started_at, reported_mode,
  location_expected_since, last_ingest_at, last_location_time, last_battery_pct, last_charging,
  location_enabled, permission, precise, battery_exempt
) on table public.devices to authenticated;
grant all on table
  public.devices, public.fixes, public.alerts, public.notifications, public.admins,
  public.watchdog_status
  to service_role;

alter table public.devices enable row level security;
alter table public.fixes enable row level security;
alter table public.alerts enable row level security;
alter table public.notifications enable row level security;
alter table public.admins enable row level security;
alter table public.watchdog_status enable row level security;

create policy admins_read on public.devices
  for select to authenticated using ((select public.is_admin()));
create policy admins_read on public.fixes
  for select to authenticated using ((select public.is_admin()));
create policy admins_read on public.alerts
  for select to authenticated using ((select public.is_admin()));
create policy admins_read on public.notifications
  for select to authenticated using ((select public.is_admin()));
create policy admins_read on public.admins
  for select to authenticated using ((select public.is_admin()));
create policy admins_read on public.watchdog_status
  for select to authenticated using ((select public.is_admin()));

-- The one client write (section 6.3). Returns true if an alert was closed.
create function public.acknowledge_sos(alert_id uuid) returns boolean
  language plpgsql security definer set search_path = ''
as $$
declare
  v_count int;
begin
  if not public.is_admin() then
    raise exception 'only an admin may acknowledge an alert' using errcode = '42501';
  end if;
  update public.alerts a
     set resolved_at = now(),
         resolved_by = auth.uid()
   where a.id = acknowledge_sos.alert_id
     and a.kind = 'sos'
     and a.resolved_at is null;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;
revoke all on function public.acknowledge_sos(uuid) from public, anon;
grant execute on function public.acknowledge_sos(uuid) to authenticated;
