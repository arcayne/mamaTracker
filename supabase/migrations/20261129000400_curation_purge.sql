-- The curation part of the daily purge. A function and a job of its own, so `purge_old` and
-- its job stay exactly as they are. The scheduled job calls it with no argument; tests pass a
-- time. Returns how many rows each part removed.
create function public.purge_curation(p_now timestamptz default now()) returns jsonb
  language plpgsql set search_path = ''
as $$
declare
  v_counts int;
  v_apps int;
begin
  -- `day` is the phone's local date, so the edge can be off by one day either way.
  delete from public.notification_counts
   where day < (p_now - public.cfg_retention())::date;
  get diagnostics v_counts = row_count;

  -- An app that left the phone that long ago is forgotten, with its mark.
  delete from public.apps
   where removed_at < p_now - public.cfg_retention();
  get diagnostics v_apps = row_count;

  return jsonb_build_object('notification_counts', v_counts, 'apps', v_apps);
end;
$$;

revoke all on function public.purge_curation(timestamptz) from public, anon, authenticated;
grant execute on function public.purge_curation(timestamptz) to service_role;

-- A few minutes after the v1 purge (03:17). The job runs as the owner.
select cron.schedule('purge-curation', '23 3 * * *', 'select public.purge_curation()');
