create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;
create extension if not exists pg_net with schema extensions;

-- Calls the watchdog Edge Function. Reads its URL and the shared secret from
-- Vault (entries `watchdog_url` and `cron_secret`, created at deployment).
-- Returns the pg_net request id, or null when either entry is missing.
create function public.invoke_watchdog() returns bigint
  language plpgsql set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  select s.decrypted_secret into v_url
    from vault.decrypted_secrets s where s.name = 'watchdog_url';
  select s.decrypted_secret into v_secret
    from vault.decrypted_secrets s where s.name = 'cron_secret';
  if v_url is null or v_secret is null then
    return null;
  end if;
  return net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Cron-Secret', v_secret),
    timeout_milliseconds := 30000
  );
end;
$$;

-- Only the scheduled job calls this, and it runs as the owner.
revoke all on function public.invoke_watchdog()
  from public, anon, authenticated, service_role;

-- pg_cron works in UTC. Scheduling a name that already exists replaces that job.
select cron.schedule('watchdog', '*/5 * * * *', 'select public.invoke_watchdog()');
select cron.schedule('purge', '17 3 * * *', 'select public.purge_old()');

-- pg_cron records every run and never trims the record: 288 rows a day from
-- the watchdog alone. Keep one week.
select cron.schedule(
  'cron-history', '47 3 * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$);
