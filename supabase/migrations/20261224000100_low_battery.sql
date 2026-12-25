-- Low battery and switch-off (low-battery design, sections 3 and 6). As in the files before this
-- one, a section number without a name is one of the first design.
-- Added to a database that is already live: no earlier migration file is edited. The functions
-- `ingest` and `watchdog` are deployed before it is applied, because the ones of before cannot
-- word a `battery_low` message (docs/deployment/backend.md, section 12).

-- A reading at this level or below is very low when the phone says that it is not charging.
-- When it says that it is charging, such a reading counts for nothing.
create function public.cfg_battery_low_pct() returns int
  language sql immutable as $$ select 10 $$;
-- A reading at this level or above is clear. So is one above the low mark while the phone says
-- that it is charging.
create function public.cfg_battery_clear_pct() returns int
  language sql immutable as $$ select 15 $$;
-- A very low reading confirms a run of them that began this long ago: not sooner, because two
-- requests can come seconds apart, and not later, because the run may be long over.
create function public.cfg_battery_confirm_min() returns interval
  language sql immutable as $$ select interval '2 minutes' $$;
create function public.cfg_battery_confirm_max() returns interval
  language sql immutable as $$ select interval '90 minutes' $$;
-- The silent threshold once the phone has said that it is switching off.
create function public.cfg_silent_shutdown() returns interval
  language sql immutable as $$ select interval '5 minutes' $$;

revoke all on function
  public.cfg_battery_low_pct(), public.cfg_battery_clear_pct(),
  public.cfg_battery_confirm_min(), public.cfg_battery_confirm_max(),
  public.cfg_silent_shutdown()
  from public, anon, authenticated;
grant execute on function
  public.cfg_battery_low_pct(), public.cfg_battery_clear_pct(),
  public.cfg_battery_confirm_min(), public.cfg_battery_confirm_max(),
  public.cfg_silent_shutdown()
  to service_role;

-- `devices` is readable column by column (20261109000200_access.sql). These two get no grant: the
-- dashboard reads neither.
alter table public.devices
  add column battery_low_since timestamptz,  -- start of the current run of very low readings
  add column shutdown_at timestamptz;        -- announced switch-off; null once back or in an alert

-- One more condition kind. The index `alerts_one_open_condition` fits it as it stands.
alter table public.alerts
  add column shutdown_at timestamptz;        -- silent only: the switch-off announced before it
alter table public.alerts drop constraint alerts_kind_check;
alter table public.alerts add constraint alerts_kind_check check (kind in (
  'sos', 'silent', 'stale_location', 'location_off', 'permission_lost', 'battery_low',
  'stray', 'notification_access_lost', 'dnd_off'));

-- Replaced to add `device_charging` and `alert_shutdown_at`. The rest is the body in
-- 20261129000100_curation_schema.sql; the grants stay as they are.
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
    'device_charging', d.last_charging,
    'last_contact_at', d.last_ingest_at,
    'alert_shutdown_at', a.shutdown_at,
    'subject', a.subject,
    'subject_label', (
      select ap.label from public.apps ap
       where ap.device_id = a.device_id and ap.package = a.subject))
    from public.notifications n
    join public.alerts a on a.id = n.alert_id
    join public.devices d on d.id = a.device_id
   where n.id = p_id;
$$;

-- Replaced by a version with two more arguments and the `battery_low` rule (low-battery design
-- 6.3). The rest is the body in 20261109000400_ingest.sql.
-- Section 6.4, steps 8 and 9: the level-triggered rules of section 6.2 that ingest owns.
-- Runs after the device row has been updated. Returns the notifications it created.
-- p_has_status is false for the minimal form, which judges no status rule.
-- p_battery_pct and p_charging are what this request itself says, null when it does not say. The
-- device row must not be asked instead: it keeps the last known value, which would turn a missing
-- reading into a second very low one.
create function public.ingest_rules(
  p_device_id uuid, p_now timestamptz, p_has_status boolean, p_battery_pct int, p_charging boolean
) returns uuid[]
  language plpgsql set search_path = ''
as $$
declare
  d public.devices%rowtype;
  v_ids uuid[] := '{}';
  v_id uuid;
  v_recovered boolean := false;
  v_back boolean := false;   -- this request ends a silence
  v_low_open boolean;
begin
  select * into d from public.devices dv where dv.id = p_device_id;

  -- silent: any accepted request means the phone is back in contact.
  v_id := public.resolve_condition_alert(p_device_id, 'silent', p_now, true);
  if v_id is not null then
    v_ids := array_append(v_ids, v_id);
    v_recovered := true;
    v_back := true;
  end if;

  if p_has_status then
    -- location_off
    if not d.location_enabled then
      -- It explains a stale location, so that alert closes without a message.
      perform public.resolve_condition_alert(p_device_id, 'stale_location', p_now, false);
      v_id := public.open_condition_alert(p_device_id, 'location_off', p_now, d.last_battery_pct);
      if v_id is not null then
        v_ids := array_append(v_ids, v_id);
      end if;
    else
      v_id := public.resolve_condition_alert(p_device_id, 'location_off', p_now, true);
      if v_id is not null then
        v_ids := array_append(v_ids, v_id);
        v_recovered := true;
      end if;
    end if;

    -- permission_lost
    if d.permission <> 'always' or not d.precise then
      perform public.resolve_condition_alert(p_device_id, 'stale_location', p_now, false);
      v_id := public.open_condition_alert(
        p_device_id, 'permission_lost', p_now, d.last_battery_pct);
      if v_id is not null then
        v_ids := array_append(v_ids, v_id);
      end if;
    else
      v_id := public.resolve_condition_alert(p_device_id, 'permission_lost', p_now, true);
      if v_id is not null then
        v_ids := array_append(v_ids, v_id);
        v_recovered := true;
      end if;
    end if;

    -- battery_low. A missing value makes its comparison null, and a null condition takes no
    -- branch: a reading with a part missing counts only where the part it has is enough.
    v_low_open := exists (
      select 1 from public.alerts a
       where a.device_id = p_device_id and a.kind = 'battery_low' and a.resolved_at is null);
    --
    -- "Charging" counts only together with a level above the low mark. At that mark or below it
    -- neither clears nor confirms: the phone says "charging" the moment a charger makes contact,
    -- also one that loses it again or is too weak to hold the level (low-battery design 2).
    if p_battery_pct >= public.cfg_battery_clear_pct()
       or (p_charging and p_battery_pct > public.cfg_battery_low_pct()) then
      -- Clear. When the phone is also back from a silence, that message says enough. v_recovered
      -- stays as it is: only the three recoveries above restart the stale-location clock.
      update public.devices set battery_low_since = null where id = p_device_id;
      v_id := public.resolve_condition_alert(p_device_id, 'battery_low', p_now, not v_back);
      if v_id is not null then
        v_ids := array_append(v_ids, v_id);
      end if;
    elsif p_battery_pct > public.cfg_battery_low_pct() then
      -- In between: it breaks a run, but an open alert waits for a clear reading.
      if not v_low_open then
        update public.devices set battery_low_since = null where id = p_device_id;
      end if;
    elsif p_battery_pct <= public.cfg_battery_low_pct() and not p_charging and not v_low_open then
      -- Very low: the first reading begins a run and a later one confirms it.
      if d.battery_low_since is null
         or p_now - d.battery_low_since > public.cfg_battery_confirm_max() then
        update public.devices set battery_low_since = p_now where id = p_device_id;
      elsif p_now - d.battery_low_since >= public.cfg_battery_confirm_min() then
        v_id := public.open_condition_alert(p_device_id, 'battery_low', p_now, p_battery_pct);
        if v_id is not null then
          v_ids := array_append(v_ids, v_id);
        end if;
      end if;
    end if;
  end if;

  -- stale_location: resolved once the newest location is 3 hours old or less.
  if d.last_location_time is not null
     and p_now - d.last_location_time <= public.cfg_stale_location() then
    v_id := public.resolve_condition_alert(p_device_id, 'stale_location', p_now, true);
    if v_id is not null then
      v_ids := array_append(v_ids, v_id);
    end if;
  end if;

  -- Step 9: a recovery restarts the stale-location clock.
  if v_recovered then
    update public.devices set location_expected_since = p_now where id = p_device_id;
  end if;

  return v_ids;
end;
$$;

revoke all on function public.ingest_rules(uuid, timestamptz, boolean, int, boolean)
  from public, anon, authenticated;
grant execute on function public.ingest_rules(uuid, timestamptz, boolean, int, boolean)
  to service_role;

-- Replaced to store `shutdown_at` and to pass the request's own battery reading to the rules. The
-- rest is the body in 20261109000400_ingest.sql; the grants stay as they are.
-- Section 6.4, steps 5 to 8, as one transaction. Called only by the ingest function.
-- p_events and p_fixes are JSON arrays already validated and in server time.
-- p_status is null for the minimal form.
create or replace function public.ingest_apply(
  p_device_id uuid, p_now timestamptz, p_status jsonb, p_fcm_token text,
  p_events jsonb, p_fixes jsonb
) returns jsonb
  language plpgsql set search_path = ''
as $$
declare
  d public.devices%rowtype;
  v_has_status boolean := p_status is not null and jsonb_typeof(p_status) = 'object';
  v_live boolean;
  v_ids uuid[] := '{}';      -- condition notifications created by this call
  v_sos_ids uuid[] := '{}';  -- unsent SOS notifications for the events in this call
begin
  -- The row lock makes concurrent requests and the watchdog take turns.
  perform 1 from public.devices dv where dv.id = p_device_id for update;
  if not found then
    raise exception 'device % not found', p_device_id;
  end if;

  -- Step 5: store fixes, ignoring ids that already exist.
  insert into public.fixes
    (id, device_id, recorded_at, location_time, received_at, lat, lon, accuracy_m,
     provider, fresh, battery_pct, charging, mode)
  select f.id, p_device_id, f.recorded_at, f.location_time, p_now, f.lat, f.lon, f.accuracy_m,
         f.provider, f.fresh, f.battery_pct, f.charging, f.mode
    from jsonb_to_recordset(coalesce(p_fixes, '[]'::jsonb)) as f(
      id uuid, recorded_at timestamptz, location_time timestamptz,
      lat double precision, lon double precision, accuracy_m double precision, provider text,
      fresh boolean, battery_pct int, charging boolean, mode text)
  on conflict (id) do nothing;

  -- Step 6: the device row. With no status (minimal form) every `p_status ->> …` is
  -- null, so coalesce keeps the stored value. `greatest` ignores a null, so
  -- last_location_time never moves backwards.
  update public.devices dv set
      last_ingest_at = p_now,
      location_expected_since =
        case when dv.last_ingest_at is null then p_now else dv.location_expected_since end,
      last_location_time = greatest(
        dv.last_location_time,
        (select max(f.location_time) from public.fixes f where f.device_id = p_device_id)),
      fcm_token = coalesce(p_fcm_token, dv.fcm_token),
      -- coalesce on purpose: a status that does not know the battery level or charging state
      -- (null) keeps the last known value, as the minimal form (null p_status) does.
      last_battery_pct = coalesce((p_status ->> 'battery_pct')::int, dv.last_battery_pct),
      last_charging = coalesce((p_status ->> 'charging')::boolean, dv.last_charging),
      location_enabled = coalesce((p_status ->> 'location_enabled')::boolean, dv.location_enabled),
      permission = coalesce(p_status ->> 'permission', dv.permission),
      precise = coalesce((p_status ->> 'precise')::boolean, dv.precise),
      battery_exempt = coalesce((p_status ->> 'battery_exempt')::boolean, dv.battery_exempt),
      reported_mode = coalesce(p_status ->> 'mode', dv.reported_mode),
      app_version = coalesce(p_status ->> 'app_version', dv.app_version),
      -- Low-battery design 6.4. A status that does not announce a switch-off takes an earlier
      -- announcement back. With no status it stays: an SOS sent alone must not undo it.
      shutdown_at = case
        when not v_has_status then dv.shutdown_at
        when (p_status ->> 'shutting_down')::boolean then p_now
        else null end
   where dv.id = p_device_id;

  -- Step 7: SOS events.
  v_sos_ids := public.ingest_sos(p_device_id, p_now, coalesce(p_events, '[]'::jsonb));

  -- Steps 8 and 9: the condition rules. No status object means the minimal form.
  v_ids := public.ingest_rules(
    p_device_id, p_now, v_has_status,
    (p_status ->> 'battery_pct')::int, (p_status ->> 'charging')::boolean);

  -- Step 10: the response. Mode is the effective mode (section 6.4).
  select * into d from public.devices dv where dv.id = p_device_id;
  v_live := d.mode = 'live' and d.live_until is not null and d.live_until > p_now;
  return jsonb_build_object(
    'mode', case when v_live then 'live' else 'normal' end,
    'live_remaining_s',
      case when v_live then ceil(extract(epoch from d.live_until - p_now))::int else 0 end,
    'notification_ids', to_jsonb(v_ids),
    'sos_notification_ids', to_jsonb(v_sos_ids));
end;
$$;

-- The version with three arguments, which `create or replace` would have left beside the new one.
-- It is dropped only here, when nothing calls it any more.
drop function public.ingest_rules(uuid, timestamptz, boolean);

-- Replaced to add the threshold after an announced switch-off, and to move the time of the
-- announcement into the alert (low-battery design 6.4). The rest is the body in
-- 20261109000500_mode_watchdog_purge.sql; the grants stay as they are.
-- Steps 1 to 3 of the watchdog (section 6.4), in one transaction.
-- Returns how many rows each step touched.
create or replace function public.watchdog_apply(p_now timestamptz) returns jsonb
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
  -- A phone that has said it is switching off has 5 minutes in any mode. The alert
  -- takes the time it said so from the device, so that one announcement counts for
  -- one alert: a later silence has the usual thresholds, even if all that came in
  -- between was a request with no status, which takes no announcement back.
  with due as (
    select d.id, d.last_battery_pct, d.shutdown_at
      from public.devices d
     where d.last_ingest_at is not null
       and p_now - d.last_ingest_at >
           case when d.shutdown_at is not null
                then public.cfg_silent_shutdown()
                when d.mode = 'live'
                 and d.reported_mode = 'live'
                 and d.live_started_at is not null
                 and d.last_ingest_at >= d.live_started_at
                then public.cfg_silent_live()
                else public.cfg_silent_normal()
           end
       for update of d
  ), opened as (
    insert into public.alerts
      (device_id, kind, opened_at, lat, lon, accuracy_m, position_time, battery_pct, shutdown_at)
    select due.id, 'silent', p_now, nf.lat, nf.lon, nf.accuracy_m, nf.location_time,
           due.last_battery_pct, due.shutdown_at
      from due
      left join lateral public.newest_fix(due.id) nf on true
    on conflict (device_id, kind) where resolved_at is null and kind <> 'sos' do nothing
    returning id, device_id
  ), taken as (
    update public.devices d set shutdown_at = null
      from opened
     where d.id = opened.device_id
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
