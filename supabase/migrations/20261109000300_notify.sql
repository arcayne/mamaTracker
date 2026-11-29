-- Newest stored fix of a device: "newest" means greatest location_time (section 7).
create function public.newest_fix(p_device_id uuid)
  returns table (lat double precision, lon double precision, accuracy_m double precision,
                 location_time timestamptz)
  language sql stable set search_path = ''
as $$
  select f.lat, f.lon, f.accuracy_m, f.location_time
    from public.fixes f
   where f.device_id = p_device_id
   order by f.location_time desc
   limit 1;
$$;

-- Opens a condition alert and its `opened` notification in one go.
-- Returns the notification id, or null if an alert of this kind is already open.
create function public.open_condition_alert(
  p_device_id uuid, p_kind text, p_now timestamptz, p_battery int
) returns uuid
  language plpgsql set search_path = ''
as $$
declare
  v_alert_id uuid;
  v_notification_id uuid;
begin
  insert into public.alerts
    (device_id, kind, opened_at, lat, lon, accuracy_m, position_time, battery_pct)
  select p_device_id, p_kind, p_now, nf.lat, nf.lon, nf.accuracy_m, nf.location_time, p_battery
    from (select 1) as one
    left join lateral public.newest_fix(p_device_id) nf on true
  on conflict (device_id, kind) where resolved_at is null and kind <> 'sos' do nothing
  returning id into v_alert_id;

  if v_alert_id is null then
    return null;
  end if;

  insert into public.notifications (alert_id, phase, created_at)
  values (v_alert_id, 'opened', p_now)
  returning id into v_notification_id;
  return v_notification_id;
end;
$$;

-- Resolves the open condition alert of this kind, if any.
-- Returns the id of the `resolved` notification, or null when nothing was open
-- or when p_notify is false (the stale-location takeover in section 6.2).
create function public.resolve_condition_alert(
  p_device_id uuid, p_kind text, p_now timestamptz, p_notify boolean
) returns uuid
  language plpgsql set search_path = ''
as $$
declare
  v_alert_id uuid;
  v_notification_id uuid;
begin
  update public.alerts a
     set resolved_at = p_now
   where a.device_id = p_device_id
     and a.kind = p_kind
     and a.kind <> 'sos'
     and a.resolved_at is null
  returning a.id into v_alert_id;

  if v_alert_id is null or not p_notify then
    return null;
  end if;

  insert into public.notifications (alert_id, phase, created_at)
  values (v_alert_id, 'resolved', p_now)
  returning id into v_notification_id;
  return v_notification_id;
end;
$$;

-- The claim rule of section 6.5. True only for the caller that may send now.
create function public.claim_notification(p_id uuid, p_now timestamptz) returns boolean
  language plpgsql set search_path = ''
as $$
declare
  v_count int;
begin
  update public.notifications n
     set last_attempt_at = p_now
   where n.id = p_id
     and n.sent_at is null
     and (n.last_attempt_at is null
          or n.last_attempt_at < p_now - public.cfg_notify_claim());
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

create function public.notification_sent(p_id uuid, p_now timestamptz) returns void
  language sql set search_path = ''
as $$
  update public.notifications
     set sent_at = p_now, attempts = attempts + 1, last_error = null
   where id = p_id;
$$;

create function public.notification_failed(p_id uuid, p_error text) returns void
  language sql set search_path = ''
as $$
  update public.notifications
     set attempts = attempts + 1, last_error = left(p_error, 500)
   where id = p_id;
$$;

-- Everything the message formatter needs, as one JSON object.
create function public.notification_context(p_id uuid) returns jsonb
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
    'last_contact_at', d.last_ingest_at)
    from public.notifications n
    join public.alerts a on a.id = n.alert_id
    join public.devices d on d.id = a.device_id
   where n.id = p_id;
$$;

-- Unsent rows still worth retrying (24-hour cutoff), SOS first.
create function public.pending_notifications(p_now timestamptz) returns setof uuid
  language sql stable set search_path = ''
as $$
  select n.id
    from public.notifications n
    join public.alerts a on a.id = n.alert_id
   where n.sent_at is null
     and n.created_at > p_now - public.cfg_notify_cutoff()
   order by (a.kind = 'sos') desc, n.created_at;
$$;

-- Of the given SOS event ids, those the phone may stop resending (section 6.4):
-- the `opened` message was sent, or an admin acknowledged the alert.
create function public.sos_notified(p_device_id uuid, p_event_ids uuid[]) returns uuid[]
  language sql stable set search_path = ''
as $$
  select coalesce(array_agg(a.event_id), '{}')
    from public.alerts a
   where a.device_id = p_device_id
     and a.kind = 'sos'
     and a.event_id = any (p_event_ids)
     and (a.resolved_at is not null
          or exists (select 1 from public.notifications n
                      where n.alert_id = a.id and n.phase = 'opened'
                        and n.sent_at is not null));
$$;

revoke all on function
  public.newest_fix(uuid),
  public.open_condition_alert(uuid, text, timestamptz, int),
  public.resolve_condition_alert(uuid, text, timestamptz, boolean),
  public.claim_notification(uuid, timestamptz),
  public.notification_sent(uuid, timestamptz),
  public.notification_failed(uuid, text),
  public.notification_context(uuid),
  public.pending_notifications(timestamptz),
  public.sos_notified(uuid, uuid[])
  from public, anon, authenticated;
grant execute on function
  public.newest_fix(uuid),
  public.open_condition_alert(uuid, text, timestamptz, int),
  public.resolve_condition_alert(uuid, text, timestamptz, boolean),
  public.claim_notification(uuid, timestamptz),
  public.notification_sent(uuid, timestamptz),
  public.notification_failed(uuid, text),
  public.notification_context(uuid),
  public.pending_notifications(timestamptz),
  public.sos_notified(uuid, uuid[])
  to service_role;
