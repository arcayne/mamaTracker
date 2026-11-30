-- Admins may read the two new tables and the curation columns of the device; nobody writes
-- through the API. The two secret columns of `devices` stay out of the column list.
revoke all on table public.apps, public.notification_counts from anon, authenticated;
grant select on table public.apps, public.notification_counts to authenticated;
grant select (
  curation_at, apps_at, dnd_on, dnd_seen_on_at, notification_access,
  notification_access_seen_at, clearing
) on table public.devices to authenticated;

alter table public.apps enable row level security;
alter table public.notification_counts enable row level security;

create policy admins_read on public.apps
  for select to authenticated using ((select public.is_admin()));
create policy admins_read on public.notification_counts
  for select to authenticated using ((select public.is_admin()));

-- True for an app whose "may_notify" mark shows that the admins have been through her apps: one
-- that someone installed, that is on the phone, and that is not Seguiment. Only such apps are at
-- risk from clearing, so only they count for the two safeguards below. Marking Seguiment itself
-- or an app that came with the phone proves nothing: the phone never clears those anyway.
create function public.protects_clearing(a public.apps) returns boolean
  language sql stable set search_path = ''
as $$
  select a.mark = 'may_notify' and a.removed_at is null and not a.system
         and a.package <> public.cfg_self_package();
$$;
revoke all on function public.protects_clearing(public.apps) from public, anon, authenticated;
grant execute on function public.protects_clearing(public.apps) to service_role;

-- Marks an app "may_notify" or "silent", or clears its mark with null. Returns false when the
-- phone never reported that app. An unmarked app that someone installed is a stray, so marking
-- one makes it one of her apps and clearing the mark makes it a stray again. Neither sends a
-- message: only a snapshot from the phone announces a stray. While clearing is on, the last
-- "may_notify" mark of an installed app cannot be taken away.
create function public.set_app_mark(p_device_id uuid, p_package text, p_mark text)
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
create function public.set_clearing(p_device_id uuid, p_on boolean) returns boolean
  language plpgsql security definer set search_path = ''
as $$
declare
  v_count int;
begin
  if not public.is_admin() then
    raise exception 'only an admin may change clearing' using errcode = '42501';
  end if;
  if p_on and not exists (
    select 1 from public.apps a
     where a.device_id = p_device_id and public.protects_clearing(a)
  ) and exists (select 1 from public.devices dv where dv.id = p_device_id) then
    raise exception 'mark at least one app "may notify" first' using errcode = '22023';
  end if;

  update public.devices dv set clearing = coalesce(p_on, false) where dv.id = p_device_id;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

revoke all on function
  public.set_app_mark(uuid, text, text), public.set_clearing(uuid, boolean)
  from public, anon;
grant execute on function
  public.set_app_mark(uuid, text, text), public.set_clearing(uuid, boolean)
  to authenticated;
