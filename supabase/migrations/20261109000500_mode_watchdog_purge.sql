-- Section 6.4, set-mode: the mode change as one transaction.
-- Returns the new state and the push token, or null when the device does not exist.
create function public.set_mode_apply(p_device_id uuid, p_action text, p_now timestamptz)
  returns jsonb
  language plpgsql set search_path = ''
as $$
declare
  d public.devices%rowtype;
  v_live boolean;
begin
  -- The same row lock that ingest and the watchdog take.
  select * into d from public.devices dv where dv.id = p_device_id for update;
  if not found then
    return null;
  end if;
  v_live := d.mode = 'live' and d.live_until is not null and d.live_until > p_now;

  if p_action = 'stop' then
    update public.devices
       set mode = 'normal', live_until = null, live_started_at = null
     where id = p_device_id;
  elsif p_action = 'extend' and v_live then
    update public.devices
       set live_until = d.live_until + public.cfg_live_duration()
     where id = p_device_id;
  elsif p_action in ('start', 'extend') then
    -- `start`, or `extend` when no live session is running any more.
    -- `greatest` ignores a null, so a first start gets now + 30 minutes.
    update public.devices
       set mode = 'live',
           live_until = greatest(d.live_until, p_now + public.cfg_live_duration()),
           live_started_at =
             case when v_live then coalesce(d.live_started_at, p_now) else p_now end
     where id = p_device_id;
  else
    raise exception 'unknown action %', p_action;
  end if;

  select * into d from public.devices dv where dv.id = p_device_id;
  v_live := d.mode = 'live' and d.live_until is not null and d.live_until > p_now;
  return jsonb_build_object(
    'mode', case when v_live then 'live' else 'normal' end,
    'live_until', d.live_until,
    'fcm_token', d.fcm_token);
end;
$$;

revoke all on function public.set_mode_apply(uuid, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.set_mode_apply(uuid, text, timestamptz) to service_role;

-- Steps 1 to 3 of the watchdog (section 6.4), in one transaction.
-- Returns how many rows each step touched.
create function public.watchdog_apply(p_now timestamptz) returns jsonb
  language plpgsql set search_path = ''
as $$
declare
  v_expired int;
  v_silent int;
  v_stale int;
begin
  -- Step 1: live sessions that have run out. This comes first, so a session
  -- that has just ended is judged by the 2-hour threshold below.
  update public.devices
     set mode = 'normal', live_until = null, live_started_at = null
   where mode = 'live' and live_until is not null and live_until <= p_now;
  get diagnostics v_expired = row_count;

  -- Step 2: silent. One statement locks the device row, tests the condition and
  -- inserts the alert with its notification. An ingest call for the same device
  -- holds the same lock, so it runs wholly before or wholly after this check;
  -- if this statement had to wait for it, the condition is tested again on the
  -- row that ingest left behind.
  with due as (
    select d.id, d.last_battery_pct
      from public.devices d
     where d.last_ingest_at is not null
       and p_now - d.last_ingest_at >
           case when d.mode = 'live'
                 and d.reported_mode = 'live'
                 and d.live_started_at is not null
                 and d.last_ingest_at >= d.live_started_at
                then public.cfg_silent_live()
                else public.cfg_silent_normal()
           end
       for update of d
  ), opened as (
    insert into public.alerts
      (device_id, kind, opened_at, lat, lon, accuracy_m, position_time, battery_pct)
    select due.id, 'silent', p_now, nf.lat, nf.lon, nf.accuracy_m, nf.location_time,
           due.last_battery_pct
      from due
      left join lateral public.newest_fix(due.id) nf on true
    on conflict (device_id, kind) where resolved_at is null and kind <> 'sos' do nothing
    returning id
  )
  insert into public.notifications (alert_id, phase, created_at)
  select id, 'opened', p_now from opened;
  get diagnostics v_silent = row_count;

  -- Step 3: stale_location. Same shape. Every status condition is read from the
  -- device row itself, so the re-test after a lock wait sees what ingest wrote.
  -- `greatest` ignores a null and is null only when both arguments are, in which
  -- case the comparison is null and the rule does not fire. The `silent` alert
  -- that step 2 may have just opened is visible here: same transaction, later
  -- statement.
  with due as (
    select d.id, d.last_battery_pct
      from public.devices d
     where d.location_enabled
       and d.permission = 'always'
       and d.precise
       and p_now - greatest(d.last_location_time, d.location_expected_since)
           > public.cfg_stale_location()
       and not exists (
             select 1 from public.alerts a
              where a.device_id = d.id and a.kind = 'silent' and a.resolved_at is null)
       for update of d
  ), opened as (
    insert into public.alerts
      (device_id, kind, opened_at, lat, lon, accuracy_m, position_time, battery_pct)
    select due.id, 'stale_location', p_now, nf.lat, nf.lon, nf.accuracy_m, nf.location_time,
           due.last_battery_pct
      from due
      left join lateral public.newest_fix(due.id) nf on true
    on conflict (device_id, kind) where resolved_at is null and kind <> 'sos' do nothing
    returning id
  )
  insert into public.notifications (alert_id, phase, created_at)
  select id, 'opened', p_now from opened;
  get diagnostics v_stale = row_count;

  return jsonb_build_object(
    'expired', v_expired, 'silent', v_silent, 'stale_location', v_stale);
end;
$$;

revoke all on function public.watchdog_apply(timestamptz) from public, anon, authenticated;
grant execute on function public.watchdog_apply(timestamptz) to service_role;

-- Records a watchdog run in which nothing failed. The handler calls it last, after the rules
-- and the retries, because only it knows that the whole run got through.
create function public.watchdog_mark_ok(p_now timestamptz) returns void
  language sql set search_path = ''
as $$
  -- `greatest` ignores a null. Two overlapping runs can finish out of order, and the time must
  -- not move backwards.
  update public.watchdog_status set last_ok_at = greatest(last_ok_at, p_now) where id;
$$;
revoke all on function public.watchdog_mark_ok(timestamptz) from public, anon, authenticated;
grant execute on function public.watchdog_mark_ok(timestamptz) to service_role;

-- The daily purge (section 6.4). The scheduled job calls it with no argument;
-- tests pass a time. Returns how many rows each part touched.
create function public.purge_old(p_now timestamptz default now()) returns jsonb
  language plpgsql set search_path = ''
as $$
declare
  v_fixes int;
  v_alerts int;
begin
  delete from public.fixes
   where location_time < p_now - public.cfg_retention();
  get diagnostics v_fixes = row_count;

  -- Alert rows are kept; only the position goes. A position is aged by its own time, as a fix
  -- is: an alert can copy a fix that is already weeks old, and it must not outlive that fix.
  update public.alerts
     set lat = null, lon = null, accuracy_m = null, position_time = null
   where coalesce(position_time, opened_at) < p_now - public.cfg_retention()
     and (lat is not null or lon is not null
          or accuracy_m is not null or position_time is not null);
  get diagnostics v_alerts = row_count;

  return jsonb_build_object('fixes', v_fixes, 'alerts', v_alerts);
end;
$$;

revoke all on function public.purge_old(timestamptz) from public, anon, authenticated;
grant execute on function public.purge_old(timestamptz) to service_role;
