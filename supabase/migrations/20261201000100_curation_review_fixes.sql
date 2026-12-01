-- Small corrections to the curation functions, found in review. Each function is replaced whole;
-- its grants stay as they are.
--
-- curation_apply:
--   * install times are compared to the whole second;
--   * the two condition alerts keep no copy of the phone's last position;
--   * the order of their two messages is stated, not left to the order of a VALUES list.
-- set_app_mark and set_clearing:
--   * both take the device's row lock first, so two admins acting at the same moment cannot
--     leave clearing on with no app allowed to notify;
--   * Seguiment's own row cannot be marked;
--   * the refusal to switch clearing on says which apps count.

-- Stores one curation block. Called by the ingest function in its own transaction, after the
-- tracking work has committed, so a failure here cannot undo or block a fix or an SOS.
-- p_curation is already validated: `apps` is a full snapshot or JSON null.
create or replace function public.curation_apply(
  p_device_id uuid, p_now timestamptz, p_curation jsonb
)
  returns jsonb
  language plpgsql set search_path = ''
as $$
declare
  d public.devices%rowtype;
  v_apps jsonb := p_curation -> 'apps';
  v_pkgs text[] := '{}';   -- the packages the snapshot lists
  v_snapshot boolean;
  v_fresh text[];
  v_pkg text;
  v_ids uuid[] := '{}';
  v_id uuid;
  v_counts jsonb := p_curation -> 'notification_counts';
  v_dnd boolean := (p_curation ->> 'dnd_on')::boolean;
  v_access boolean := (p_curation ->> 'notification_access')::boolean;
  cond record;
begin
  -- The row lock makes concurrent check-ins and the watchdog take turns.
  select * into d from public.devices dv where dv.id = p_device_id for update;
  if not found then
    raise exception 'device % not found', p_device_id;
  end if;

  -- A snapshot counts only if it lists Seguiment itself: one that does not is empty or cut
  -- short, and acting on it would mark every app removed and then announce them all again.
  if jsonb_typeof(v_apps) = 'array' then
    v_pkgs := array(select x ->> 'package' from jsonb_array_elements(v_apps) x);
  end if;
  v_snapshot := public.cfg_self_package() = any (v_pkgs);

  if v_snapshot then
    -- Apps to announce: installed by someone, not Seguiment, and either never seen, or
    -- unmarked and installed anew. The install time tells a new install from an update: an
    -- update keeps it, and an app that is only missing from one snapshot was being updated.
    -- Install times are compared to the whole second: one build of the phone's app may send
    -- a fraction of a second and the next one none.
    -- When either install time is unknown, an app counts as installed anew once it has been
    -- gone for long enough. Worked out before the rows below are written. The first snapshot
    -- is the baseline and announces nothing; a later one announces up to the cap.
    select coalesce(array_agg(f.package order by f.package), '{}') into v_fresh
      from (
        select i.package
          from jsonb_to_recordset(v_apps) as i(
            package text, system boolean, installed_at timestamptz)
          left join public.apps a on a.device_id = p_device_id and a.package = i.package
         where not i.system
           and i.package <> public.cfg_self_package()
           and (a.package is null
                or (a.mark is null
                    and case when i.installed_at is not null and a.installed_at is not null
                             then date_trunc('second', i.installed_at)
                                  <> date_trunc('second', a.installed_at)
                             else a.removed_at < p_now - public.cfg_stray_reannounce_after()
                        end))
         order by i.package
         limit case when d.apps_at is null then 0 else public.cfg_stray_alert_cap() end
      ) f;

    insert into public.apps
      (device_id, package, label, system, installed_at, first_seen_at, last_seen_at)
    select p_device_id, i.package, i.label, i.system, i.installed_at, p_now, p_now
      from jsonb_to_recordset(v_apps) as i(
        package text, label text, system boolean, installed_at timestamptz)
    on conflict (device_id, package) do update
      set label = excluded.label,
          system = excluded.system,
          -- A snapshot that does not know the install time keeps the one already stored.
          installed_at = coalesce(excluded.installed_at, public.apps.installed_at),
          last_seen_at = excluded.last_seen_at,
          removed_at = null;

    update public.apps a
       set removed_at = p_now
     where a.device_id = p_device_id
       and a.removed_at is null
       and a.package <> all (v_pkgs);

    foreach v_pkg in array v_fresh loop
      v_ids := array_append(v_ids, public.announce_stray(p_device_id, v_pkg, p_now));
    end loop;
  end if;

  -- Running totals: only a larger value is written, so a block sent twice changes nothing.
  if jsonb_typeof(v_counts) = 'array' then
    insert into public.notification_counts (device_id, package, day, count)
    select p_device_id, c.package, c.day, max(c.count)
      from jsonb_to_recordset(v_counts) as c(package text, day date, count int)
     group by c.package, c.day
    on conflict (device_id, package, day) do update
      set count = excluded.count
      where excluded.count > public.notification_counts.count;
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

  -- The two conditions follow one rule: a state reported bad opens its alert, but only once it
  -- has been reported good; a state reported good closes it. They close without a message:
  -- curation sends three kinds of message only. `ord` is the order of their messages.
  for cond in
    select * from (values
      (1, 'dnd_off', v_dnd, d.dnd_seen_on_at),
      (2, 'notification_access_lost', v_access, d.notification_access_seen_at)
    ) as t(ord, kind, reported, seen_at)
    order by t.ord
  loop
    if cond.reported is false and cond.seen_at is not null then
      v_id := public.open_condition_alert(p_device_id, cond.kind, p_now, null);
      if v_id is not null then
        v_ids := array_append(v_ids, v_id);
        -- `open_condition_alert` copies the newest position into every alert it opens. These
        -- two are not about where the phone is, so their rows keep none.
        update public.alerts al
           set lat = null, lon = null, accuracy_m = null, position_time = null
         where al.device_id = p_device_id and al.kind = cond.kind and al.resolved_at is null;
      end if;
    elsif cond.reported then
      perform public.resolve_condition_alert(p_device_id, cond.kind, p_now, false);
    end if;
  end loop;

  -- What the phone needs back: the switch, and the mark of every marked app. An app marked
  -- removed is included on purpose: it may only be missing from one snapshot while it is being
  -- updated, and without its mark the phone would treat it as unmarked and clear its
  -- notifications. Seguiment itself is always "may notify", whatever its row says.
  return jsonb_build_object(
    'notification_ids', to_jsonb(v_ids),
    'clearing', d.clearing,
    'marks', coalesce((
        select jsonb_object_agg(a.package, a.mark)
          from public.apps a
         where a.device_id = p_device_id
           and a.mark is not null), '{}'::jsonb)
      || jsonb_build_object(public.cfg_self_package(), 'may_notify'));
end;
$$;

-- Marks an app "may_notify" or "silent", or clears its mark with null. Returns false when the
-- phone never reported that app. An unmarked app that someone installed is a stray, so marking
-- one makes it one of her apps and clearing the mark makes it a stray again. Neither sends a
-- message: only a snapshot from the phone announces a stray. While clearing is on, the last
-- "may_notify" mark of an installed app cannot be taken away. Seguiment's own row cannot be
-- marked at all: the phone is always told that Seguiment may notify, whatever its row says.
create or replace function public.set_app_mark(p_device_id uuid, p_package text, p_mark text)
  returns boolean
  language plpgsql security definer set search_path = ''
as $$
declare
  v_count int;
begin
  if not public.is_admin() then
    raise exception 'only an admin may mark an app' using errcode = '42501';
  end if;
  if p_mark is not null and p_mark not in ('may_notify', 'silent') then
    raise exception 'unknown mark %', p_mark using errcode = '22023';
  end if;
  if p_package = public.cfg_self_package() then
    raise exception 'Seguiment itself cannot be marked' using errcode = '22023';
  end if;

  -- The device's row lock makes this call, `set_clearing` and a check-in take turns. Without
  -- it, two admins who each take away one of the last two "may_notify" marks at the same
  -- moment would both pass the check below.
  perform 1 from public.devices dv where dv.id = p_device_id for update;

  -- While clearing is on, at least one installed app must be allowed to notify: the state
  -- `set_clearing` refuses to switch on must not be reachable by changing a mark either.
  if p_mark is distinct from 'may_notify'
     and exists (select 1 from public.devices dv where dv.id = p_device_id and dv.clearing)
     and exists (select 1 from public.apps a
                  where a.device_id = p_device_id and a.package = p_package
                    and public.protects_clearing(a))
     and not exists (select 1 from public.apps a
                      where a.device_id = p_device_id and a.package <> p_package
                        and public.protects_clearing(a)) then
    raise exception 'this is the last app that may notify: switch clearing off first'
      using errcode = '22023';
  end if;

  update public.apps a
     set mark = p_mark, marked_at = now(), marked_by = auth.uid()
   where a.device_id = p_device_id and a.package = p_package;
  get diagnostics v_count = row_count;

  return v_count > 0;
end;
$$;

-- Switches the phone's clearing of notifications on or off. Returns false for an unknown device.
-- It cannot be switched on while no app that someone installed is marked "may_notify": with
-- none marked, the phone would clear the notifications of every such app, her real ones included.
create or replace function public.set_clearing(p_device_id uuid, p_on boolean) returns boolean
  language plpgsql security definer set search_path = ''
as $$
declare
  v_count int;
begin
  if not public.is_admin() then
    raise exception 'only an admin may change clearing' using errcode = '42501';
  end if;
  -- Taken before the marks are read, for the reason given in `set_app_mark`.
  perform 1 from public.devices dv where dv.id = p_device_id for update;
  if p_on and not exists (
    select 1 from public.apps a
     where a.device_id = p_device_id and public.protects_clearing(a)
  ) and exists (select 1 from public.devices dv where dv.id = p_device_id) then
    -- Seguiment itself and the apps that came with the phone do not count.
    raise exception 'mark at least one app that someone installed "may notify" first'
      using errcode = '22023';
  end if;

  update public.devices dv set clearing = coalesce(p_on, false) where dv.id = p_device_id;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;
