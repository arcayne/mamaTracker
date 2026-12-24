# Deploying the mamaTracker backend

For the owner. About an hour. You need: this repository with the tests passing, the Supabase CLI, Deno, a Telegram account, and a password manager for the values marked **keep**.

None of the values you create here goes into git. `.env.admin` and any downloaded key file stay on your laptop.

Run every command from the repository root (the folder that holds `deno.json`).

## 1. Create the Supabase project

1. At supabase.com create a project named `mamatracker` in an EU region (for example Frankfurt). Generate the database password and **keep** it.
2. Plan: the free plan can pause a project it considers inactive and keeps no backups. This system exists to raise an alarm, so the paid plan is the safer choice. Your decision; check the current plan terms.
3. From Project Settings > API, note the project reference (the `abcd…` part of the URL), the project URL, and the service-role key (**keep**). A new project may show it as the "secret key", starting `sb_secret_`: that is the same thing and works wherever this document says service-role key.
4. Copy `.env.admin.example` to `.env.admin`, run `chmod 600 .env.admin`, and fill in `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. The later sections read their values from this file.

## 2. Apply the database

```bash
supabase login
```

```bash
supabase link --project-ref YOUR-PROJECT-REF
```

```bash
supabase db push
```

`supabase link` and `supabase db push` may ask for the database password from section 1.

Expected: it lists every file in `supabase/migrations/`, asks for confirmation and ends with `Finished supabase db push.`

Do not run `supabase config push`. `supabase/config.toml` describes the local stack only.

## 3. Close sign-up and create the two admins

1. Authentication settings: switch off "Allow new users to sign up". Leave anonymous sign-ins off, which is the default.
2. Authentication > Users > Add user: create one user per admin with an email and a password each admin chooses, with "Auto Confirm User" ticked.
3. In the SQL Editor, with the two real addresses in lowercase:

```sql
insert into public.admins (user_id)
  select id from auth.users where lower(email) in ('first@example.com', 'second@example.com')
  on conflict do nothing;
select u.email, a.user_id is not null as admin
  from auth.users u left join public.admins a on a.user_id = u.id
 order by u.email;
```

Expected: exactly two rows, the two admins, both with `admin` `true`.

- A row with `false`: the address here differs from the one typed in step 2. Correct the address in the first statement and run the block again; it is safe to repeat. If the mistake is in the user itself, delete that user under Authentication > Users (its admin row goes with it), add it again and run the block again.
- A third row: an account nobody should have. Delete it under Authentication > Users.

4. Check that sign-up is really closed:

```bash
(set -a; . ./.env.admin; set +a; curl -s "$SUPABASE_URL/auth/v1/settings" -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" | grep -o '"disable_signup":[a-z]*\|"anonymous_users":[a-z]*')
```

Expected: `"anonymous_users":false` and `"disable_signup":true`. If either differs, change the setting from step 1 and run this again. If nothing is printed, the project did not accept the key at this address: check the two switches in the dashboard by eye instead.

## 4. Telegram

1. In Telegram, talk to `@BotFather`, send `/newbot`, follow the prompts. **Keep** the token it gives you.
2. Create a group with both admins and add the bot to it.
3. Make the group a supergroup now. A new group is a basic group, and Telegram gives it a new id on the day it is upgraded, which would silently stop every alert. In the group's settings set "Chat history for new members" to Visible and save: that setting upgrades the group at once.
4. In the group's settings set Auto-Delete Messages to 1 month.
5. Only after steps 3 and 4, send `/start@YOUR_BOT_NAME` in the group.
6. Put the bot token into `.env.admin` as `TELEGRAM_BOT_TOKEN`. Then read the group's id:

```bash
(set -a; . ./.env.admin; set +a; curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/getUpdates" | grep -o '"chat":{"id":-[0-9]*' | sort -u)
```

Expected: a line such as `"chat":{"id":-1001234567890`. The number must start with `-100`: that is what a supergroup's id looks like. Put it, with its minus sign, into `.env.admin` as `TELEGRAM_CHAT_ID`. If two lines appear, use the one that starts with `-100`. If none does, the group is still a basic group: repeat step 3, send the `/start` message again and read the id again.

7. Prove it:

```bash
deno task telegram-test
```

Expected: `Sent. Check the group.` and the message appears in the group. If Telegram ever answers that the group "was upgraded to a supergroup", the group has a new id: read it again as in step 6 and follow "A new Telegram group or bot" in section 10.

## 5. Function secrets

```bash
(set -a; . ./.env.admin; set +a; CRON_SECRET="$(openssl rand -hex 32)"; supabase secrets set TELEGRAM_BOT_TOKEN="$TELEGRAM_BOT_TOKEN" TELEGRAM_CHAT_ID="$TELEGRAM_CHAT_ID" CRON_SECRET="$CRON_SECRET"; echo "cron secret: $CRON_SECRET")
```

Expected: `Finished supabase secrets set.` and one line with the cron secret. Note it until section 7, which needs it once. After that no copy of it needs to be kept.

The push credential comes from the Firebase project that the phone app uses (created for the phone spike). If the spike was run on this laptop, the key is already at `spike/tools/service-account.json`, which git ignores: use that path below. Otherwise, in the Firebase console: Project settings > Service accounts > Generate new private key, and save the file outside this repository. Then:

```bash
supabase secrets set FCM_SERVICE_ACCOUNT="$(cat /path/to/the-downloaded-key.json)"
```

If the Firebase project does not exist yet, skip this command and come back before the phone app is installed. Until then, switching to live mode still works, but the phone only notices at its next check-in, normally within 15 minutes.

## 6. Deploy the functions

```bash
supabase functions deploy ingest
```

```bash
supabase functions deploy set-mode
```

```bash
supabase functions deploy watchdog
```

Expected each time: a line saying the function was deployed to your project.

Check that the two functions that authenticate by themselves are reachable without a Supabase login, and that they refuse a caller without their own credential:

```bash
(set -a; . ./.env.admin; set +a; curl -s -X POST "$SUPABASE_URL/functions/v1/watchdog"; echo; curl -s -X POST "$SUPABASE_URL/functions/v1/ingest"; echo)
```

Expected: `{"error":"unauthorized"}` twice. Any other answer, in particular one that mentions a missing authorization header, means the function was deployed with JWT verification on: check the two `[functions.…]` blocks at the end of `supabase/config.toml` and deploy again.

`set-mode` is the opposite case: it must refuse a caller who is not signed in.

```bash
(set -a; . ./.env.admin; set +a; curl -s -o /dev/null -w '%{http_code}\n' -X POST "$SUPABASE_URL/functions/v1/set-mode")
```

Expected: `401`.

Now a real call as a signed-in admin. The command asks for one admin's email and password, signs in, and sends `stop` for a device id that does not exist, so nothing changes:

```bash
(set -a; . ./.env.admin; set +a; printf 'Admin email: '; read -r EMAIL; printf 'Password: '; read -rs PASSWORD; echo; TOKEN="$(printf '{"email":"%s","password":"%s"}' "$EMAIL" "$PASSWORD" | curl -s -X POST "$SUPABASE_URL/auth/v1/token?grant_type=password" -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Content-Type: application/json" -d @- | grep -o '"access_token":"[^"]*' | cut -d'"' -f4)"; [ -n "$TOKEN" ] || { echo "sign-in failed"; exit 1; }; curl -s -X POST "$SUPABASE_URL/functions/v1/set-mode" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"device_id":"00000000-0000-0000-0000-000000000000","action":"stop"}'; echo)
```

Expected: `{"error":"unknown_device"}`. That answer proves the whole path: the gateway accepted the admin's token, the function recognised an admin, and the database was reached.

- `sign-in failed`: the email or password is wrong, or the project did not accept the key from `.env.admin` at this address. A password that contains `"` or `\` does not survive this command. If the email and password are right and it still fails, leave this check to the dashboard's first sign-in.
- `{"error":"forbidden"}`: that user is not in `public.admins`. Go back to section 3.
- Any other answer, typically a 401 that mentions the JWT: the gateway refused a valid token before the function ran. This may happen on a project that signs its tokens with the newer signing keys; it could not be tried on the local stack. Add the block below to the end of `supabase/config.toml`, deploy `set-mode` again and repeat this check. The function checks the caller itself, so nothing is lost. The anonymous check above still answers `401` afterwards, now from the function.

```toml
[functions.set-mode]
verify_jwt = false
```

The push is not checked here because it needs a phone. The phone app checks it when it is set up.

## 7. Schedule the watchdog

In the SQL Editor, with your project reference and the cron secret from section 5:

```sql
select vault.create_secret('https://YOUR-PROJECT-REF.supabase.co/functions/v1/watchdog', 'watchdog_url');
select vault.create_secret('PASTE-THE-CRON-SECRET', 'cron_secret');
select public.invoke_watchdog() as request_id;
```

Expected: `request_id` is a number. Note it. An empty `request_id` means one of the two Vault entries is missing.

If a `create_secret` line fails because the name already exists (for example on a second try after a paste mistake), see which names are there:

```sql
select name from vault.secrets where name in ('watchdog_url', 'cron_secret');
```

For a name that is listed, use its line below in place of its `create_secret` line. For a name that is not listed, keep the `create_secret` line. Then run the block again.

```sql
select vault.update_secret((select id from vault.secrets where name = 'watchdog_url'), 'https://YOUR-PROJECT-REF.supabase.co/functions/v1/watchdog');
select vault.update_secret((select id from vault.secrets where name = 'cron_secret'), 'PASTE-THE-CRON-SECRET');
```

Wait ten seconds, then, with the number you noted in place of `REQUEST-ID`:

```sql
select status_code, content, timed_out, error_msg from net._http_response where id = REQUEST-ID;
```

Expected: one row with `200` and `{"silent":0,"expired":0,"stale_location":0}` (the database orders the keys this way).

- No row: the answer has not arrived yet. Wait and run it again.
- `401`: the two copies of the cron secret differ. Correct the Vault copy with the `update_secret` line above and call `invoke_watchdog` again.
- `404` or another answer in the 400s that is not `401`, or an empty `status_code` with a text in `error_msg`: the `watchdog_url` entry is wrong. Correct it with its `update_secret` line and call `invoke_watchdog` again.
- `500`: look at the function's log (Edge Functions > watchdog > Logs).

The SQL Editor may keep what you ran as a saved snippet. Delete that snippet: it contains the cron secret.

Six minutes later, check that the schedule itself ran:

```sql
select j.jobname, d.status, d.start_time
  from cron.job_run_details d join cron.job j using (jobid)
 order by d.start_time desc limit 3;
```

Expected: a `watchdog` row with status `succeeded` from the last five minutes. That row only says the job queued its request. To see that the request was answered:

```sql
select id, created, status_code, content from net._http_response order by id desc limit 3;
```

Expected: a row whose `created` is later than that `start_time`, so not the row of your own call above, with `200` and the same body.

Last, the record the dashboard reads to warn when the watchdog has stopped:

```sql
select last_ok_at, now() - last_ok_at as age from public.watchdog_status;
```

Expected: one row with an `age` under ten minutes. An empty `last_ok_at` means no run has finished without an error yet.

## 8. End-to-end check

This sends two real messages to the group through the deployed system, using a throwaway device that is deleted afterwards.

```bash
deno task create-device "Deployment check"
```

Expected: `Device created: Deployment check` and a 20-character token. Paste the token into the next two commands in place of `PASTE-TOKEN`.

If it answers that a device already exists, an earlier run of this section was not finished: run the `delete` at the end of this section and start again. This check only works before the real device is created.

```bash
(set -a; . ./.env.admin; set +a; curl -s -X POST "$SUPABASE_URL/functions/v1/ingest" -H "Content-Type: application/json" -H "X-Device-Token: PASTE-TOKEN" -d "{\"sent_at\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"status\":{\"battery_pct\":50,\"charging\":false,\"location_enabled\":false,\"permission\":\"always\",\"precise\":true,\"battery_exempt\":true,\"mode\":\"normal\",\"app_version\":\"check\",\"rejected_count\":0},\"events\":[],\"fixes\":[]}"; echo)
```

Expected: `{"mode":"normal","live_remaining_s":0,"accepted_ids":[],"rejected_ids":[],"notified_event_ids":[]}` and, in the group, a message that begins `⚠️ location switched off: Deployment check`.

If the answer is `{"error":"unauthorized"}`, the token was not pasted exactly. If the answer is `{"error":"server_error"}` instead, look at the function's log (Edge Functions > ingest > Logs in the Supabase dashboard): a missing function secret or an unapplied migration is the usual cause.

```bash
(set -a; . ./.env.admin; set +a; curl -s -X POST "$SUPABASE_URL/functions/v1/ingest" -H "Content-Type: application/json" -H "X-Device-Token: PASTE-TOKEN" -d "{\"sent_at\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"status\":{\"battery_pct\":50,\"charging\":false,\"location_enabled\":true,\"permission\":\"always\",\"precise\":true,\"battery_exempt\":true,\"mode\":\"normal\",\"app_version\":\"check\",\"rejected_count\":0},\"events\":[],\"fixes\":[]}"; echo)
```

Expected: the same response and a message that begins `✅ location switched back on: Deployment check`.

Now remove the throwaway device. If it stays, the watchdog will report it silent in two hours. In the SQL Editor:

```sql
delete from public.devices where name = 'Deployment check';
select count(*) from public.devices;
```

Expected: `0`. The real device is created with `deno task create-device "<name>"` when the phone app is set up, and its token is typed into the phone then.

## 9. What goes where

| Value | Where it lives |
|-------|----------------|
| Project URL and the anon (publishable) key | Not secret. The phone app and the dashboard are built with them. |
| Service-role key | Your password manager and `.env.admin` on your laptop. Never in the app or the dashboard. |
| Database password | Your password manager. |
| Telegram bot token, chat id | Function secrets, and `.env.admin` on your laptop. |
| Cron secret | Function secret and Vault. After section 7 no other copy is needed. |
| Firebase service-account key | Function secret. Delete a copy you downloaded for section 5 once it is set. A copy at `spike/tools/service-account.json` is ignored by git and stays until the phone spike is finished. |
| Device token | Typed into the phone at setup. Only its hash is stored. Lost or reinstalled: `deno task create-device --rotate`. |

## 10. Later changes

- A new migration: `supabase db push`.
- A changed function: `supabase functions deploy <name>`.
- Both in one update: the order matters. Sections 11 and 12 give it for theirs, and they differ.
- A new Telegram group or bot: update `.env.admin`, run `deno task telegram-test`, then run `(set -a; . ./.env.admin; set +a; supabase secrets set TELEGRAM_BOT_TOKEN="$TELEGRAM_BOT_TOKEN" TELEGRAM_CHAT_ID="$TELEGRAM_CHAT_ID")`.
- A new cron secret: make one with `openssl rand -hex 32`, run `supabase secrets set CRON_SECRET=NEW-SECRET`, then in the SQL Editor `select vault.update_secret((select id from vault.secrets where name = 'cron_secret'), 'NEW-SECRET');`. Check as in section 7, delete the saved SQL Editor snippet, and clear the two commands from your shell history.
- A lost or leaked device token: `deno task create-device --rotate`, then type the new token into the phone.

## 11. Curation update (November 2026)

This adds the curation tables and functions (`docs/curation/contract.md`) to the backend that is already running. The phone app in use keeps working throughout: it sends no curation data until its own update is installed.

**If your backend has neither this update nor the one in section 12, do both together**, because `supabase db push` applies every migration that is missing. Deploy `ingest` and `watchdog` first and check that both answer (section 12, steps 1 and 2): they also work with the database as it is. Then run `supabase db push` once (step 3 there). It lists seven files: the five in step 1 below, then `20261224000100_low_battery.sql` and `20261225000100_app_installer.sql`. Then do the checks of both sections: step 4 here, and steps 4 and 5 there.

Deploy in this order: this section, then the dashboard, then the phone.

1. Apply the five new migrations:

   ```bash
   supabase db push
   ```

   Expected: it lists `20261129000100_curation_schema.sql` to `20261129000400_curation_purge.sql`, then `20261201000100_curation_review_fixes.sql`, and asks to confirm. Nothing dated `20261109…` is listed.

2. Deploy the two functions that changed. `watchdog` has no change of its own, but it sends the messages that a check-in could not send, and it carries its own copy of the message wording: left undeployed, it cannot word the new kinds of message and they are never sent.

   ```bash
   supabase functions deploy ingest
   ```

   ```bash
   supabase functions deploy watchdog
   ```

3. Check that `ingest` still refuses a caller without a device token:

   ```bash
   (set -a; . ./.env.admin; set +a; curl -s -X POST "$SUPABASE_URL/functions/v1/ingest"; echo)
   ```

   Expected: `{"error":"unauthorized"}`.

4. In the SQL Editor, check the new nightly job and that the phone is still checking in:

   ```sql
   select jobname, schedule from cron.job order by jobname;
   select name, last_ingest_at, clearing, curation_at from public.devices;
   ```

   Expected: the first result includes `purge-curation` at `23 3 * * *` beside the jobs that were there before. In the second, `last_ingest_at` is recent (within the last hour or so, and it moves on at the next check-in), `clearing` is `false` and `curation_at` is empty.

5. Wait for the phone's next hourly check-in and confirm on the dashboard that a new location arrived. If none arrives within two hours, put the previous version of `ingest` back: check out the commit before this change, run `supabase functions deploy ingest`, and return to your branch. Leave `watchdog` as deployed. The five migrations can stay: they add to the database and the previous function ignores what they added.

## 12. Low-battery update (December 2026)

This adds three kinds of message to the backend that is already running: "battery low" when two check-ins in a row say 10% or less and neither reports that the phone is charging, "battery on charge or recovered" once a check-in reads 15% or more, or more than 10% while charging, and "phone switched off" in place of "phone silent" when the phone said that it was switching off. Every recovery message now also says when the phone is charging. The phone app in use keeps working throughout. "Battery low" works with it as it is. "Phone switched off" needs version 1.2.0 of the app: earlier versions never say that they are switching off.

The same update makes the message about a new app say where the app came from (`docs/curation/contract.md`, section 2), in a second migration. This too needs version 1.2.0 of the app, which is the first to report each app's installer. Until the phone runs it, the message reads as before.

Deploy the functions first and apply the migration after them, the other way round from section 11. The migration starts the new rule at once, and the functions deployed before this update fail on a kind of alert they do not know: a "battery low" that opens before the new functions are live cannot be sent until they are. The new functions do no harm without the migration: they go on as before until it is applied.

1. Deploy the two functions that changed. Both send messages and each carries its own copy of the wording.

   ```bash
   supabase functions deploy ingest
   ```

   ```bash
   supabase functions deploy watchdog
   ```

2. Check that both answer, and that they still refuse a caller without their own credential:

   ```bash
   (set -a; . ./.env.admin; set +a; curl -s -X POST "$SUPABASE_URL/functions/v1/watchdog"; echo; curl -s -X POST "$SUPABASE_URL/functions/v1/ingest"; echo)
   ```

   Expected: `{"error":"unauthorized"}` twice. With any other answer, stop here and look at the function's log before you go on.

3. Apply the two new migrations:

   ```bash
   supabase db push
   ```

   Expected: it lists only `20261224000100_low_battery.sql` and `20261225000100_app_installer.sql`, and asks to confirm. If it fails while applying a file, nothing of that file was applied. One possible cause is a request that was being answered at that very moment, so run it again. The other way round, a check-in being answered at that very moment can fail once, with `function public.ingest_rules(...) does not exist` in the log of `ingest`, and the phone sends it again by itself.

4. In the SQL Editor, check the new columns and that the phone is still checking in:

   ```sql
   select name, last_ingest_at, last_battery_pct, last_charging, battery_low_since, shutdown_at
     from public.devices;
   ```

   Expected: `last_ingest_at` is recent (within the last hour or so, and it moves on at the next check-in) and `shutdown_at` is empty. `battery_low_since` is empty too, unless the battery is very low at this moment.

   And that the second migration is in place:

   ```sql
   select count(*) as on_phone, count(installer) as with_installer
     from public.apps where removed_at is null;
   ```

   Expected: it runs without an error. `with_installer` is 0 until the phone runs version 1.2.0. Within a day of that it is equal to `on_phone`, or a little below it: an app whose installer the phone could not read has none.

5. Wait for the phone's next hourly check-in and confirm on the dashboard that a new location arrived. If none arrives within two hours, put the previous version of `ingest` back: check out the commit before this change, run `supabase functions deploy ingest`, and return to your branch. Leave `watchdog` as deployed: it also sends the messages that the previous `ingest` cannot word. The migrations can stay.

The dashboard can be published again before or after this (`docs/deployment/dashboard.md`, section 7). Until then it shows the new alert as `battery_low` instead of "Battery low", and its Apps tab does not say where an app came from.
