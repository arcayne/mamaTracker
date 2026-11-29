-- Section 6.4, steps 5 to 8, as one transaction. Called only by the ingest function.
-- p_events and p_fixes are JSON arrays already validated and in server time.
-- p_status is null for the minimal form.
create function public.ingest_apply(
  p_device_id uuid, p_now timestamptz, p_status jsonb, p_fcm_token text,
  p_events jsonb, p_fixes jsonb
) returns jsonb
  language plpgsql set search_path = ''
as $$
declare
  d public.devices%rowtype;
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
      app_version = coalesce(p_status ->> 'app_version', dv.app_version)
   where dv.id = p_device_id;

  -- Step 7: SOS events.
  v_sos_ids := public.ingest_sos(p_device_id, p_now, coalesce(p_events, '[]'::jsonb));

  -- Steps 8 and 9: the condition rules. No status object means the minimal form.
  v_ids := public.ingest_rules(
    p_device_id, p_now, p_status is not null and jsonb_typeof(p_status) = 'object');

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

revoke all on function public.ingest_apply(uuid, timestamptz, jsonb, text, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.ingest_apply(uuid, timestamptz, jsonb, text, jsonb, jsonb)
  to service_role;

-- Section 6.4, step 7. Opens an alert for each SOS event not seen before, with its
-- `opened` notification, and switches the device to live mode.
-- Returns the unsent `opened` notifications of every event listed, new or duplicate,
-- so the caller can send or retry them (step 9).
create function public.ingest_sos(p_device_id uuid, p_now timestamptz, p_events jsonb)
  returns uuid[]
  language plpgsql set search_path = ''
as $$
declare
  e record;
  v_alert_id uuid;
begin
  for e in
    select * from jsonb_to_recordset(p_events) as x(
      id uuid, occurred_at timestamptz, lat double precision, lon double precision,
      accuracy_m double precision, location_time timestamptz)
  loop
    -- The event's own position if it has one, else the newest stored fix
    -- (which includes any fix stored by this same request).
    insert into public.alerts
      (device_id, kind, event_id, opened_at, lat, lon, accuracy_m, position_time, battery_pct)
    select p_device_id, 'sos', e.id, e.occurred_at,
           case when e.lat is not null then e.lat else nf.lat end,
           case when e.lat is not null then e.lon else nf.lon end,
           case when e.lat is not null then e.accuracy_m else nf.accuracy_m end,
           case when e.lat is not null then e.location_time else nf.location_time end,
           dv.last_battery_pct
      from public.devices dv
      left join lateral public.newest_fix(dv.id) nf on true
     where dv.id = p_device_id
    on conflict (event_id) do nothing
    returning id into v_alert_id;

    -- v_alert_id is null for a duplicate: nothing new to open, live mode untouched.
    if v_alert_id is not null then
      insert into public.notifications (alert_id, phase, created_at)
      values (v_alert_id, 'opened', p_now);

      -- The right-hand sides read the row as it was before this update.
      update public.devices dv set
          live_started_at =
            case when dv.mode = 'live' and dv.live_until > p_now
                 then coalesce(dv.live_started_at, p_now) else p_now end,
          mode = 'live',
          live_until = greatest(dv.live_until, p_now + public.cfg_live_duration())
       where dv.id = p_device_id;
    end if;
  end loop;

  return coalesce((
    select array_agg(n.id order by n.created_at)
      from public.notifications n
      join public.alerts a on a.id = n.alert_id
     where a.device_id = p_device_id
       and a.kind = 'sos'
       and a.event_id in (select (x ->> 'id')::uuid from jsonb_array_elements(p_events) x)
       and n.phase = 'opened'
       and n.sent_at is null
       and n.created_at > p_now - public.cfg_notify_cutoff()), '{}');
end;
$$;

revoke all on function public.ingest_sos(uuid, timestamptz, jsonb)
  from public, anon, authenticated;
grant execute on function public.ingest_sos(uuid, timestamptz, jsonb) to service_role;

-- Section 6.4, steps 8 and 9: the level-triggered rules of section 6.2 that ingest owns.
-- Runs after the device row has been updated. Returns the notifications it created.
-- p_has_status is false for the minimal form, which judges no status rule.
create function public.ingest_rules(p_device_id uuid, p_now timestamptz, p_has_status boolean)
  returns uuid[]
  language plpgsql set search_path = ''
as $$
declare
  d public.devices%rowtype;
  v_ids uuid[] := '{}';
  v_id uuid;
  v_recovered boolean := false;
begin
  select * into d from public.devices dv where dv.id = p_device_id;

  -- silent: any accepted request means the phone is back in contact.
  v_id := public.resolve_condition_alert(p_device_id, 'silent', p_now, true);
  if v_id is not null then
    v_ids := array_append(v_ids, v_id);
    v_recovered := true;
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

revoke all on function public.ingest_rules(uuid, timestamptz, boolean)
  from public, anon, authenticated;
grant execute on function public.ingest_rules(uuid, timestamptz, boolean) to service_role;
