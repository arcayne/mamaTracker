-- Records that a stray was announced, with its `opened` notification, and returns the
-- notification id. The alert is stored already closed: it is the record of a message, not an
-- open problem. The index on open alerts allows one per kind and device, which suits a
-- condition but not strays, of which there can be several. Whether an app is still a stray is
-- read from `apps`, never from here.
create function public.announce_stray(p_device_id uuid, p_package text, p_now timestamptz)
  returns uuid
  language plpgsql set search_path = ''
as $$
declare
  v_alert_id uuid;
  v_notification_id uuid;
begin
  insert into public.alerts (device_id, kind, subject, opened_at, resolved_at)
  values (p_device_id, 'stray', p_package, p_now, p_now)
  returning id into v_alert_id;

  insert into public.notifications (alert_id, phase, created_at)
  values (v_alert_id, 'opened', p_now)
  returning id into v_notification_id;
  return v_notification_id;
end;
$$;

-- Stores one curation block. Called by the ingest function in its own transaction, after the
-- tracking work has committed, so a failure here cannot undo or block a fix or an SOS.
-- p_curation is already validated: `apps` is a full snapshot or JSON null.
create function public.curation_apply(p_device_id uuid, p_now timestamptz, p_curation jsonb)
  returns jsonb
  language plpgsql set search_path = ''
as $$
declare
  d public.devices%rowtype;
  v_apps jsonb := p_curation -> 'apps';
  v_snapshot boolean := false;
  v_baseline boolean;
  v_fresh text[] := '{}';
  v_pkg text;
  v_ids uuid[] := '{}';
  v_id uuid;
  v_counts jsonb := p_curation -> 'notification_counts';
  v_dnd boolean := (p_curation ->> 'dnd_on')::boolean;
  v_access boolean := (p_curation ->> 'notification_access')::boolean;
begin
  -- The row lock makes concurrent check-ins and the watchdog take turns.
  select * into d from public.devices dv where dv.id = p_device_id for update;
  if not found then
    raise exception 'device % not found', p_device_id;
  end if;

  -- A snapshot counts only if it lists Seguiment itself: one that does not is empty or cut
  -- short, and acting on it would mark every app removed and then announce them all again.
  if jsonb_typeof(v_apps) = 'array' then
    if exists (select 1 from jsonb_array_elements(v_apps) x
                where x ->> 'package' = public.cfg_self_package()) then
      v_snapshot := true;
    end if;
  end if;

  if v_snapshot then
    v_baseline := d.apps_at is null;

    -- Apps to announce: installed by someone, not Seguiment, and either never seen or seen,
    -- removed and never marked. Worked out before the rows below are written.
    select coalesce(array_agg(i.package order by i.package), '{}') into v_fresh
      from jsonb_to_recordset(v_apps) as i(package text, system boolean)
      left join public.apps a on a.device_id = p_device_id and a.package = i.package
     where not i.system
       and i.package <> public.cfg_self_package()
       and (a.package is null or (a.removed_at is not null and a.mark is null));

    insert into public.apps
      (device_id, package, label, system, installed_at, first_seen_at, last_seen_at)
    select p_device_id, i.package, i.label, i.system, i.installed_at, p_now, p_now
      from jsonb_to_recordset(v_apps) as i(
        package text, label text, system boolean, installed_at timestamptz)
    on conflict (device_id, package) do update
      set label = excluded.label,
          system = excluded.system,
          installed_at = excluded.installed_at,
          last_seen_at = excluded.last_seen_at,
          removed_at = null;

    update public.apps a
       set removed_at = p_now
     where a.device_id = p_device_id
       and a.removed_at is null
       and not exists (select 1 from jsonb_array_elements(v_apps) x
                        where x ->> 'package' = a.package);

    -- The first snapshot is the baseline and announces nothing.
    if not v_baseline then
      foreach v_pkg in array v_fresh loop
        exit when coalesce(array_length(v_ids, 1), 0) >= public.cfg_stray_alert_cap();
        v_id := public.announce_stray(p_device_id, v_pkg, p_now);
        v_ids := array_append(v_ids, v_id);
      end loop;
    end if;
  end if;

  -- Running totals: the larger value wins, so a block sent twice changes nothing.
  if jsonb_typeof(v_counts) = 'array' then
    insert into public.notification_counts (device_id, package, day, count)
    select p_device_id, c.package, c.day, max(c.count)
      from jsonb_to_recordset(v_counts) as c(package text, day date, count int)
     group by c.package, c.day
    on conflict (device_id, package, day) do update
      set count = greatest(public.notification_counts.count, excluded.count);
  end if;

  -- A state the phone did not report (null) keeps its stored value. The `seen` times record
  -- the first good report: until then a bad state is a phone not yet set up, not a loss.
  update public.devices dv set
      curation_at = p_now,
      apps_at = case when v_snapshot then p_now else dv.apps_at end,
      dnd_on = coalesce(v_dnd, dv.dnd_on),
      dnd_seen_on_at =
        case when v_dnd and dv.dnd_seen_on_at is null then p_now else dv.dnd_seen_on_at end,
      notification_access = coalesce(v_access, dv.notification_access),
      notification_access_seen_at =
        case when v_access and dv.notification_access_seen_at is null
             then p_now else dv.notification_access_seen_at end
   where dv.id = p_device_id
  returning dv.* into d;

  -- The two conditions. They close without a message: curation sends three kinds of message only.
  if v_dnd is false and d.dnd_seen_on_at is not null then
    v_id := public.open_condition_alert(p_device_id, 'dnd_off', p_now, null);
    if v_id is not null then
      v_ids := array_append(v_ids, v_id);
    end if;
  elsif v_dnd then
    perform public.resolve_condition_alert(p_device_id, 'dnd_off', p_now, false);
  end if;

  if v_access is false and d.notification_access_seen_at is not null then
    v_id := public.open_condition_alert(p_device_id, 'notification_access_lost', p_now, null);
    if v_id is not null then
      v_ids := array_append(v_ids, v_id);
    end if;
  elsif v_access then
    perform public.resolve_condition_alert(p_device_id, 'notification_access_lost', p_now, false);
  end if;

  -- What the phone needs back: the switch, and the mark of every marked app still installed.
  -- Seguiment itself is always "may notify", whatever its row says.
  return jsonb_build_object(
    'notification_ids', to_jsonb(v_ids),
    'clearing', d.clearing,
    'marks', coalesce((
        select jsonb_object_agg(a.package, a.mark)
          from public.apps a
         where a.device_id = p_device_id
           and a.removed_at is null
           and a.mark is not null), '{}'::jsonb)
      || jsonb_build_object(public.cfg_self_package(), 'may_notify'));
end;
$$;

revoke all on function
  public.announce_stray(uuid, text, timestamptz),
  public.curation_apply(uuid, timestamptz, jsonb)
  from public, anon, authenticated;
grant execute on function
  public.announce_stray(uuid, text, timestamptz),
  public.curation_apply(uuid, timestamptz, jsonb)
  to service_role;
