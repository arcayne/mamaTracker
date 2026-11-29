# mamaTracker v1 Design

- **Date:** 2026-11-09
- **Status:** Design approved by the project owner; revision 7. Revision 4 was approved by the fourth independent spec review; revisions 5 and 6 are the owner's changes to her screen: one fixed SOS message, everything she sees in Catalan, and buttons that phone the family. Revision 7 (2026-11-10) records the owner's decisions after the backend review: she is addressed as "tu"; the watchdog records its runs and the dashboard warns when they stop; a request that cannot be stored still gets its SOS out; a push token that cannot be stored is ignored; admins cannot read the device token hash or the push token; an alert's position is purged by its own age
- **Scope:** Version one only. Fitbit / Health Connect is phase 2 and gets its own spec.

## 1. Purpose

Let a small group of family members ("the admins") see where one person in the family is. She knows about the tracking and agrees to it. She always carries her Android phone and keeps it charged, so the phone's location stands in for hers.

Success means:

1. Her location is recorded once an hour without her doing anything, and keeps being recorded after reboots, for weeks, without an admin touching the phone.
2. An admin can switch to one fix per minute from a web page and see the result within about a minute.
3. She can call for help with one button.
4. If tracking stops working, the admins are told. Silence never looks like "all fine".

## 2. Scope

### In version one

- Native Kotlin Android app, installed by hand (no Play Store).
- Hourly location ping, plus an admin-triggered live mode at one ping per minute.
- App starts on phone boot.
- SOS button on her phone.
- Buttons on her phone that place a normal phone call to each admin.
- Everything she sees is in Catalan.
- Tracker-health alerts: phone silent, location stale, location switched off, location permission lost.
- Private web dashboard for the two admins.
- Telegram bot that pushes alerts to the admins.
- Supabase backend. Firebase is used for push messaging only.

### Out of version one

- Fitbit Air / Health Connect distress signals (phase 2; see section 12).
- Low-battery alerts. Battery level is still recorded and shown, but raises no alert.
- Safe-zone (geofence) alerts.
- Admin PIN lock, uninstall blocking, or any attempt to hide the app.
- In-app self-update. Updates are installed by hand with physical access to the phone.
- A "locate now" one-shot command. Starting live mode covers this need.
- A device-management screen. There is one device; it is created by a script.
- iOS, multiple tracked people, Telegram commands sent to the bot.

## 3. Defaults

| Setting | Value |
|---|---|
| Normal ping interval | 60 minutes |
| Live ping interval | 1 minute |
| Live mode duration | 30 minutes; Extend adds 30 minutes to the current end time |
| Silent-phone alert, normal mode | no contact from the phone for 2 hours |
| Silent-phone alert, live mode | no contact for 5 minutes, once the phone has reported it is live during the current live session |
| Stale-location alert | phone is in contact but has had no location newer than 3 hours, counted from its last recovery if that is later |
| Phone watchdog interval | 15 minutes |
| Server watchdog interval | 5 minutes |
| Location history retention | 30 days |
| Single-fix timeout | 30 seconds |
| SOS button re-arm | 60 seconds after the press |
| SOS message on her screen | one fixed message, shown for 30 minutes after the latest press |
| SOS hold | while the SOS is unconfirmed, at most 2 hours |
| Retry after a tick with no fresh fix | one retry, 15 minutes later |
| Telegram request timeout | 5 seconds |
| Phone HTTP timeout for `ingest` | 30 seconds, so a call that makes three Telegram attempts is not cut off |
| Push message time-to-live | 10 minutes |
| Fresh fix | location no more than 2 minutes old when the tick ran |
| Overdue tick, normal mode | more than 75 minutes since the last tick |

Each component keeps these in one place: a `Config` object in the app, one shared constants module for the Edge Functions, one constants file in the dashboard.

## 4. Architecture

```
 Tracked phone (Kotlin app)                 Supabase                         Admins
 ---------------------------      -----------------------------      ---------------------
 LocationService (foreground) --> Edge Function: ingest  ---------> Postgres (devices,
 FixQueue (Room, offline)     <-- response: desired mode             fixes, alerts,
 SOS button                                                          notifications)
 FCM receiver  <------ FCM <----- Edge Function: set-mode <------- Web dashboard (SPA)
 BootReceiver, Watchdog           Edge Function: watchdog (cron)         |
                                  SQL job: purge (cron)                  |
                                  notify module ----------------> Telegram group
```

Four units, each with one job and a narrow interface:

| Unit | Job | Talks to |
|---|---|---|
| Android app | Collect fixes and phone status, deliver them, raise SOS | `ingest` over HTTPS; receives FCM data messages |
| Supabase backend | Store data, hold the desired mode, decide alerts | App (`ingest`), dashboard (Postgres API, `set-mode`, one RPC), Telegram, FCM |
| Web dashboard | Show location and status, switch mode, acknowledge SOS | Supabase only |
| Telegram bot | Deliver alert messages | Called by the backend only; send-only |

The contracts between units are pinned in section 6.4. The implementation plan should build in this order so each layer can be tested against a real neighbour: backend, then Android app, then dashboard.

## 5. Android app

Native Kotlin, single module, one tracked device per install. Provisional `minSdk` is 31 (Android 12) and `targetSdk` is 35 (Android 15); both are confirmed at gate 1 in section 13. Because the app is installed by hand, `targetSdk` does not have to track the newest Android release.

### 5.1 Components

| Component | Responsibility |
|---|---|
| `LocationService` | Foreground service of type `location` with a permanent notification in Catalan (section 5.6). Owns the hourly tick and the live-mode location request. |
| `ModeController` | State machine: `NORMAL` or `LIVE(deadline)`. Single source of truth on the phone for the ping rate. The deadline is held on the monotonic clock (`elapsedRealtime`), so a wrong wall clock cannot stretch or shorten live mode. During an SOS hold, `LIVE` has no deadline (section 5.3). |
| `FixQueue` | Room tables of fixes not yet accepted by the server and events not yet confirmed. |
| `Uploader` | Plain class, no dependency on `LocationService`. Sends status, events and queued fixes to `ingest` and applies the response. Callable from the service and from the `Watchdog` worker. |
| `StatusMonitor` | Plain class. Reads the current status snapshot on demand: battery, charging, location setting, permission level, precise flag, mode. |
| `CommandReceiver` | Firebase Messaging service. Handles the `check_in` data message by running `Uploader` at once. The message carries no mode; the mode comes back in the `ingest` response. Sends the current FCM token as `fcm_token` in every full request, not only after a refresh: the server may answer 200 without having stored it (section 6.4), and has no way to say so. |
| `BootReceiver` | On `BOOT_COMPLETED` and `MY_PACKAGE_REPLACED`: starts `LocationService`. |
| `Watchdog` | WorkManager periodic job every 15 minutes. Restarts `LocationService` if it should be running and is not. If the last tick is overdue, runs a tick now and re-arms the alarm. Otherwise runs `Uploader`, which sends at least a status-only heartbeat. |
| `MainActivity` | Her screen, in Catalan: a status line, one large SOS button, and one call button per family contact (section 5.6). |
| `SetupActivity` | One-time admin setup checklist. Admin-facing, so not in Catalan. |

### 5.2 Location strategy

**The tick.** A tick is one "collect and upload" cycle:

1. Take a partial wake lock (released after at most 45 seconds).
2. Ask the Fused Location Provider for one high-accuracy current location, 30-second timeout.
3. If that returns a location, queue a fix.
4. If it times out, take the provider's last-known location, if any, and queue a fix from that. If it is the same location as the previous queued fix (same `elapsedRealtimeNanos`, remembered in memory), queue nothing: the same stale point is not stored twice.
5. If there is no location at all, queue nothing.
6. Run `Uploader` in every case. A tick with no fix still sends status.

Only one tick runs at a time. A tick requested while another is running is dropped, so a service start and an overdue check that coincide produce one tick.

**Retry.** If a tick yields no fresh fix while location is enabled and the permission is fine, the next alarm is armed 15 minutes ahead instead of 60. After that one retry the interval returns to 60 minutes whatever the result.

**Location time.** A location's age is measured on the monotonic clock: `age = elapsedRealtimeNanos(now) − location.elapsedRealtimeNanos`. The app sets `location_time = wall clock now − age`. It never uses `Location.getTime()`, which for satellite fixes is not on the phone's wall clock. `fresh` is true when the age is 2 minutes or less. A stale point is therefore never presented as new.

**Normal mode.** Ticks are driven by `AlarmManager.setExactAndAllowWhileIdle`, re-armed for 60 minutes ahead at the end of every tick. `LocationService` runs one tick immediately whenever it starts, which covers boot, app update, restart after being killed, and recovery after a lost permission. `Watchdog` runs a tick if the last one is overdue. The service also listens for the system's location-setting change broadcast and runs a tick when location is switched back on. These immediate ticks mean a recovering phone sends a current location with its first contact, not an hours-old one. Exact alarms are used because inexact alarms on Android 12+ can slip by an hour or more, which would cause false silent alerts. The app declares `USE_EXACT_ALARM` (Android 13+) and `SCHEDULE_EXACT_ALARM` with `maxSdkVersion=32` (Android 12).

**Live mode.** The service calls `requestLocationUpdates` with high accuracy and a 60-second interval. Each delivered location is queued as a fresh fix and uploaded at once. In addition, a 60-second timer in the service runs `Uploader` if no location arrived in that minute, so the server keeps hearing from a stationary phone. The service holds a partial wake lock for the whole live period so the timer fires with the screen off; this battery cost is acceptable because live mode is time-limited. The request, timer and wake lock are removed when live mode ends, and the hourly alarm is re-armed. On leaving live mode the phone runs `Uploader` once, so the server learns at once that the phone is back in normal mode.

**Fix fields.** `id` (UUID generated on the phone), `recorded_at` (wall clock when the tick ran), `location_time` (the location's own time), `lat`, `lon`, `accuracy_m`, `provider`, `fresh`, `battery_pct`, `charging`, `mode`.

### 5.3 Mode rules on the phone

`ModeController` takes input from three places and applies these rules in order:

1. **Local SOS hold.** While any SOS event is unconfirmed, mode is `LIVE` with no deadline, mode instructions from the server are ignored, and rule 3 does not apply. An SOS event is confirmed when an `ingest` response lists it in `notified_event_ids`: the Telegram message was sent, or an admin acknowledged the alert. To protect the battery, the hold ends 2 hours after the press even if the SOS is still unconfirmed. With several unconfirmed events, the 2 hours count from the latest press. When the hold ends unconfirmed, mode becomes `NORMAL` until an `ingest` response says otherwise. The event stays queued and delivery continues as section 5.5 describes.
2. **Server instruction.** Once no SOS hold is in force, the `mode` and `live_remaining_s` in each `ingest` response are authoritative. `live_remaining_s` is converted to a monotonic deadline on receipt. The `ingest` response is the only channel for mode; a push only prompts the phone to check in.
3. **Local expiry.** When the deadline passes, mode reverts to `NORMAL` without any network.

Because the server sets live mode when it accepts an SOS, rule 2 keeps the phone live after confirmation, and an admin pressing Stop then ends it normally. If confirmation arrives after the server's 30 minutes have run out, the phone returns to normal mode and an admin can press Start.

**After a restart.** The mode is not saved to disk, and a monotonic deadline does not survive a reboot. When the process starts, `ModeController` begins in `NORMAL`. If `FixQueue` holds an unconfirmed SOS event, rule 1 applies again only for what remains of the 2 hours, counted from the press time stored with the event. A phone that restarts often therefore cannot hold the wake lock over and over for the same press. The immediate tick on service start then fetches the server's mode.

### 5.4 Uploading

`Uploader` runs one cycle at a time (a mutex prevents overlap) in this order:

1. **Priority request.** Sent only when unconfirmed events exist: current status plus all unconfirmed events, with no fixes. This is what makes SOS jump any backlog. An event the server has stored but not yet confirmed is sent again each cycle; the server treats it as a duplicate and uses the call to retry the Telegram message.
2. **Backlog requests.** Queued fixes, oldest first, 200 per request, each with current status.
3. **Heartbeat.** If neither of the above sent anything, one request with status only.

Handling of responses:

| Response | Action |
|---|---|
| 200 | Delete every fix listed in `accepted_ids`. Mark events listed in `accepted_ids` as accepted, and delete events listed in `notified_event_ids`. Delete fixes listed in `rejected_ids` and count them for the next status. Apply mode per section 5.3. |
| 401 | Token not accepted. Stop the cycle, keep the queue, show the "please call the family" status line on her screen (section 5.6). Retry on each `Watchdog` run. |
| 400 on a backlog request | Malformed envelope: a bug. Mark those fixes as rejected, skip them, continue with later batches. |
| 400 on the priority request | Keep the events. Resend at once in the minimal form defined in section 6.4: `sent_at` plus each event reduced to `id` and `kind`, with no status. The server must accept that form. |
| 5xx or network error | Stop the cycle, keep everything, retry on the next tick or `Watchdog` run. |

The fix queue is capped at 30 days; older fixes are dropped. An SOS event leaves the phone only under the two conditions in section 5.5. Nothing else removes it. The server never rejects an SOS event that has a valid `id` (section 6.4, step 4).

### 5.5 SOS

She presses and holds the SOS button for about 1.5 seconds. The button shows a filling ring while held, which guards against pocket presses. The app then:

1. Creates an `sos` event with a new UUID, the press time, and the best location it has right now.
2. Applies the local SOS hold (section 5.3).
3. Runs `Uploader` immediately, and again every 30 seconds while the hold lasts.
4. While any SOS event is unconfirmed, the service registers a network callback for a validated internet connection and runs `Uploader` as soon as one appears, under a short wake lock as a tick does. After the 2-hour hold limit, this callback, every tick and every `Watchdog` run keep trying.

**Limit when the permission is lost.** The hold, the 30-second retry and the network callback live in `LocationService`, which cannot run without the location permission. In that state an SOS press still uploads at once, `MainActivity` repeats the upload every 30 seconds while her screen is open, and `Watchdog` retries every 15 minutes. The admins already have a `permission_lost` alert in that state.

An SOS event leaves the queue in only two ways: the server confirms it, or 24 hours pass since the press for an event the server has accepted but never confirmed. An event the server has never accepted is kept without limit.

Her screen has exactly one SOS state, by the owner's decision. A screen that reports progress or failure would add worry without giving her anything she can act on.

- As soon as the hold completes, the status line shows one fixed message, in Catalan, meaning "We are telling the family. Keep the phone close." The text is in section 5.6.
- The message never changes with delivery. It is the same whether the alert went out in two seconds or the phone is still retrying with no signal. The screen shows no progress, no error and no "sent" state.
- The button is disabled for 60 seconds after a press, then works again with its usual label.
- The message stays for 30 minutes after the latest press, then the normal status line returns. The press time is saved, so the message survives a restart.

All retrying and confirmation happen out of her sight. Confirmation, as defined in section 5.3, only decides when the phone may stop resending.

Every press is a separate event and produces a separate alert and Telegram message. An earlier unacknowledged SOS never mutes a later one.

### 5.6 Her screen

**Layout.** The screen always has the same three parts in the same places: a status line, the SOS button, and one call button per family contact. Nothing is hidden, added or moved between states. Only the text of the status line changes.

**Language.** Everything she can see is in Catalan: the screen, the button labels, the permanent notification and the app's name under its icon. The Catalan strings are the app's default string resources, so they are shown whatever language the phone itself is set to. All her-facing strings live in one resource file, with no text written into code.

**Call buttons.** Each button places a normal phone call to one admin.

- One or two contacts, each a name and a phone number, are entered at setup and stored on the phone only. They are not sent to the server.
- One tap starts the call at once (`ACTION_CALL`, permission `CALL_PHONE`). There is no confirmation step. If the permission is missing, the tap opens the phone's dialer with the number filled in.
- The buttons are always visible and always work. They need no data connection and do not depend on the backend, so they are her fallback when anything else fails.
- A call raises no alert and is not reported to the server.

**Text.** The Catalan below is a draft. The owner sets the final wording. She is addressed as "tu", never "vostè" (owner's decision, 2026-11-10).

| Where | Catalan draft | Meaning |
|---|---|---|
| Status line, all well | "El seguiment està activat" | Tracking is on |
| Status line, for 30 minutes after an SOS press | "Estem avisant la família. Tingues el telèfon a prop." | We are telling the family. Keep the phone close. |
| Status line when location is off, the permission is lost or the token is rejected | "Si us plau, truca a la família." | Please call the family. |
| SOS button | "AJUDA" | Help |
| Call button | "Truca a {name}" | Call {name} |
| Permanent notification | "El seguiment està activat" | Tracking is on |

When more than one row applies, the SOS message wins for its 30 minutes. The problem state never says that something is broken. It only asks her to call, and the call buttons are directly below it. The admins get the technical detail through their own alerts.

### 5.7 Permissions and setup

Manifest permissions: `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `ACCESS_BACKGROUND_LOCATION`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`, `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, `USE_EXACT_ALARM`, `SCHEDULE_EXACT_ALARM` (max SDK 32), `WAKE_LOCK`, `INTERNET`, `CALL_PHONE`.

`SetupActivity` is a checklist the installing admin works through. Each row shows done or not done and deep-links to the right settings screen where Android allows:

1. Device token entered and accepted by the server.
2. Location permission set to "Allow all the time", with "Precise" on.
3. Notification permission granted.
4. Battery optimisation disabled for the app.
5. "Pause app activity if unused" switched off, so Android does not revoke permissions from an app she never opens.
6. Manufacturer-specific steps (autostart, background limits, lock in recents). The text of this row is written for the confirmed phone model and is an isolated task late in the plan.
7. Note shown to the admin: Play Protect may warn about a hand-installed app; choose "Install anyway".
8. Family contacts entered: one or two, each a name and a phone number.
9. Phone-call permission granted, and a test call placed from each call button.
10. Test ping sent, shown as received by the server.

Permission level is reported as `always`, `while_in_use` or `denied`. Anything other than `always` with precise location counts as "permission lost", because boot start and background restart both depend on it. When the permission is lost, `LocationService` cannot run as a location foreground service; the `Watchdog` worker keeps reporting status every 15 minutes through `Uploader`, which is how the server learns of the loss and of the recovery.

Status also reports `battery_exempt`: whether the app is still exempt from battery optimisation. The dashboard shows it, because the background restart of the service depends on it. It raises no alert.

**Limit after a reboot.** Android delivers `BOOT_COMPLETED` only after the phone is unlocked for the first time. If she has a screen lock, tracking resumes when she first unlocks the phone after a restart, not before. Until then the `silent` alert is the backstop. Gate 1 in section 13 records whether a screen lock is set.

The Supabase URL and Firebase config are baked in at build time. The device token is a 20-character code typed in at setup and stored in encrypted preferences.

### 5.8 Distribution

Release APK signed with the project's own keystore and installed over USB or by file transfer. The keystore must be backed up: losing it means future versions cannot install over the existing one. The app reports its version in every status.

## 6. Supabase backend

### 6.1 Tables

**`devices`**

| Column | Notes |
|---|---|
| `id` uuid pk | |
| `name` text | e.g. "Mum's phone" |
| `token_hash` text | SHA-256 of the device token |
| `fcm_token` text, nullable | Latest push token reported by the app; cleared if FCM reports it unregistered |
| `app_version` text | |
| `mode` text | `normal` or `live`: the desired mode |
| `live_until` timestamptz, nullable | Server time; null in normal mode |
| `live_started_at` timestamptz, nullable | Server time at which the current live session began; null in normal mode |
| `reported_mode` text | The mode the phone itself reported in its latest status |
| `location_expected_since` timestamptz, nullable | Server time from which a current location is expected: set on the phone's first contact and each time a `silent`, `location_off` or `permission_lost` alert resolves |
| `last_ingest_at` timestamptz, nullable | Server time of the last accepted `ingest` call of any kind. Null until the phone first enrols; no alert rule fires while it is null. |
| `last_location_time` timestamptz, nullable | Newest `location_time` among stored fixes. Null until the first fix. |
| `last_battery_pct` int, `last_charging` bool | From the latest status |
| `location_enabled` bool, `permission` text, `precise` bool, `battery_exempt` bool | From the latest status |

**`fixes`**

`id` uuid pk (generated on the phone, which makes retried uploads harmless), `device_id` fk, `recorded_at`, `location_time`, `received_at` (server time), `lat`, `lon`, `accuracy_m`, `provider`, `fresh` bool, `battery_pct`, `charging`, `mode`. Index on `(device_id, location_time desc)`.

**`alerts`**

| Column | Notes |
|---|---|
| `id` uuid pk | |
| `device_id` fk | |
| `source` text | `tracker` in v1 |
| `kind` text | `sos`, `silent`, `stale_location`, `location_off`, `permission_lost` |
| `event_id` uuid, nullable, unique | Set for `sos` only: the phone's event UUID. Makes a retried upload create no second alert. |
| `opened_at` timestamptz | For `sos`, the press time (skew-corrected); otherwise server time |
| `resolved_at` timestamptz, nullable | |
| `resolved_by` uuid, nullable | Admin user id for an acknowledged SOS; null when resolved automatically |
| `lat`, `lon`, `accuracy_m`, nullable | Position at the time of the alert; nulled by the purge (section 6.4) |
| `position_time` timestamptz, nullable | Time of that position, which may be older than the alert |
| `battery_pct` int, nullable | Battery at the time of the alert |

A partial unique index on `(device_id, kind) where resolved_at is null and kind <> 'sos'` allows at most one open alert of each condition kind. SOS alerts are excluded from it: each press gets its own row.

**`notifications`**

One row per Telegram message owed: `id`, `alert_id` fk, `phase` (`opened` or `resolved`), `created_at`, `sent_at` nullable, `last_attempt_at` nullable, `attempts` int, `last_error` text. Unique on `(alert_id, phase)`.

**`admins`**

`user_id` fk to `auth.users`. An allowlist of exactly the two admin accounts.

**`watchdog_status`**

One row, always present: `last_ok_at` timestamptz, null until the first complete run. `watchdog` sets it at the end of every run in which nothing failed. The dashboard reads it (section 7).

### 6.2 Alert rules

Condition alerts are level-triggered: the server derives them from the status in every `ingest` call and from the clock, never from a one-off "it changed" message. A lost message therefore cannot leave an alert stuck.

| Kind | Opens when | Resolves when | Evaluated by |
|---|---|---|---|
| `sos` | An `sos` event with a new `event_id` arrives | An admin acknowledges it | `ingest`; RPC |
| `silent` | `now − last_ingest_at` exceeds the threshold: 5 minutes when `mode = live`, `reported_mode = live` and `last_ingest_at ≥ live_started_at`, otherwise 2 hours | Any `ingest` call is accepted | `watchdog`; `ingest` |
| `stale_location` | The phone is in contact (no open `silent`), location is enabled, permission is fine, and `now − greatest(last_location_time, location_expected_since)` exceeds 3 hours. `greatest` ignores a null; the rule does not fire while both are null. | `now − last_location_time` is 3 hours or less after an `ingest` call stores fixes. Also closed, with no recovery message, when `location_off` or `permission_lost` opens, because that alert takes over. | `watchdog`; `ingest` |
| `location_off` | Status has `location_enabled = false` | Status has `location_enabled = true` | `ingest` |
| `permission_lost` | Status has `permission ≠ always` or `precise = false` | Status has `permission = always` and `precise = true` | `ingest` |

The 5-minute `silent` threshold applies only once the phone has confirmed it is live during the current live session. The test `last_ingest_at ≥ live_started_at` is what makes the confirmation current: a `reported_mode = live` left over from an earlier session does not count. If a push is missed, the phone is still in normal mode and the 2-hour threshold stays in force, so starting live mode can never raise a false alert by itself.

The stale-location clock restarts at each recovery. A phone that has just come back from being silent, or has just had location or the permission restored, gets a full 3 hours to produce a location before `stale_location` can open. Without this, the old location from before the outage would raise a false alert minutes after the recovery message.

Opening an alert inserts an `opened` notification row in the same database transaction as the alert row. Resolving a condition alert inserts a `resolved` row the same way, except for the stale-location takeover noted in the table. Acknowledging an SOS sends no message. Opening uses "insert, do nothing on conflict", so an already-open condition alert never produces a second message.

Only SOS alerts can be acknowledged. Condition alerts close only when the condition clears, so acknowledging can never hide a live problem or cause a re-open loop.

### 6.3 Access rules

- Supabase Auth with email and password. Public sign-up is disabled; the two accounts are created by hand.
- A `security definer` function `is_admin()` checks the caller against `admins`. Row-level security on every table allows `select` only when `is_admin()` is true. There are no client `insert`, `update` or `delete` policies.
- On `devices`, signed-in users may read every column except `token_hash` and `fcm_token`. The grant names the readable columns one by one, so a query for `*` on `devices` is refused and the dashboard must name its columns.
- The one client write is the RPC `acknowledge_sos(alert_id)`: `security definer`, requires `is_admin()`, only acts on an open `sos` alert, sets `resolved_at = now()` and `resolved_by = auth.uid()`.
- The phone never holds a Supabase user session or the service key. It authenticates to `ingest` with its device token only.
- The Postgres functions that the Edge Functions call have execute revoked from `public`, `anon` and `authenticated` and granted to `service_role` only. The Edge Functions call them with the service key; the dashboard's public key cannot call them.

### 6.4 Contracts

**`ingest`** — Edge Function, called by the phone. Deployed with JWT verification off; authenticated by the header `X-Device-Token`.

Request:

```json
{
  "sent_at": "2026-11-09T14:32:05Z",
  "status": {
    "battery_pct": 82, "charging": false,
    "location_enabled": true, "permission": "always", "precise": true,
    "battery_exempt": true,
    "mode": "normal", "app_version": "1.0.0", "rejected_count": 0
  },
  "fcm_token": "…",
  "events": [
    { "id": "uuid", "kind": "sos", "occurred_at": "…",
      "lat": 0.0, "lon": 0.0, "accuracy_m": 12.0, "location_time": "…" }
  ],
  "fixes": [
    { "id": "uuid", "recorded_at": "…", "location_time": "…",
      "lat": 0.0, "lon": 0.0, "accuracy_m": 12.0, "provider": "fused",
      "fresh": true, "battery_pct": 82, "charging": false, "mode": "normal" }
  ]
}
```

`status` is required, with one exception. `events` and `fixes` may be empty; a call with both empty is a heartbeat. Location fields on an event are optional.

The exception is the **minimal form**, used only as the fallback in section 5.4: `sent_at`, no `status`, no `fixes`, and events carrying only `id` and `kind`. It passes envelope validation. A minimal-form request updates `last_ingest_at` but leaves the device's status columns and `reported_mode` unchanged, and it evaluates no `location_off` or `permission_lost` rule.

Behaviour, in order:

1. Upper-case the token, drop every whitespace character in it, hash it and find the device. Unknown token: 401.
2. Validate the envelope. Malformed: 400. An `fcm_token` that cannot be stored (not a string, over 4096 characters, or containing a NUL) is ignored and the stored one is kept: a 400 here would make the phone drop the fixes sent along.
3. **Clock skew.** Compute `skew = server_now − sent_at`. If its magnitude is over 120 seconds, add `skew` to every device timestamp in the request. Then clamp any device timestamp that is still later than server now down to server now. A future time can therefore never be stored, which matters because a future `location_time` would mask a stale location. Everything downstream is in server time.
4. Validate each event and fix. Invalid fixes go into `rejected_ids` and are not stored. An `sos` event with a valid `id` is never rejected: a missing or invalid time becomes server now, and missing or invalid location fields become null.
5. Insert fixes, ignoring ids already present. Update `last_location_time`.
6. Update the device's status fields, `reported_mode`, `fcm_token`, `app_version` and `last_ingest_at`. On the phone's first contact, also set `location_expected_since = now`.
7. For each `sos` event whose `event_id` is new: open an `sos` alert and set `mode = live` and `live_until = the later of the current live_until and now + 30 min`. If the effective mode was not live, also set `live_started_at = now`.
8. Apply the level-triggered rules of section 6.2 for `location_off`, `permission_lost`, `silent` (resolve) and `stale_location` (resolve). Whenever this step resolves `silent`, `location_off` or `permission_lost`, set `location_expected_since = now`.
9. Send any notification rows created in this call, and retry the unsent `opened` row of every SOS event listed in this request, new or duplicate (section 6.5). A send failure does not fail the request.
10. Respond.

**When steps 5 to 8 fail.** If the transaction fails for any reason, a passing fault included, and the request carries at least one `sos` event, the server runs it again with the events alone, as the minimal form does: no status, no push token, no fixes. If that fails too, it runs once more with the events stripped of their position. When either run succeeds the answer is 200, `accepted_ids` lists the events only, and the fixes appear in neither list, so the phone keeps them and sends them again. The status of that request is not stored either; the next full request brings it. If both fail, or the request carries no event, the answer is 500.

Steps 5 to 8 run as one database transaction, implemented as a single Postgres function that the Edge Function calls. An alert row and its notification row are therefore always created together, so a retried upload can never find a known `event_id` with no message owed. Telegram sends in step 9 happen after the transaction commits.

Response 200:

```json
{ "mode": "live", "live_remaining_s": 1740,
  "accepted_ids": ["…"], "rejected_ids": ["…"],
  "notified_event_ids": ["…"] }
```

`mode` is the effective mode: if `live_until` has already passed, the response says `normal` with `live_remaining_s = 0` even if `watchdog` has not yet updated the row. `accepted_ids` includes duplicates that were already stored. `notified_event_ids` lists the SOS events in this request whose `opened` Telegram message has been sent, or whose alert an admin has acknowledged. It is the only thing that lets the phone stop resending an SOS. Her screen does not depend on it.

**`set-mode`** — Edge Function, called by the dashboard with the admin's JWT. Rejects callers for whom `is_admin()` is false.

Request: `{ "device_id": "uuid", "action": "start" | "extend" | "stop" }`

- `start`: `mode = live`, `live_until = the later of the current live_until and now + 30 min`, so pressing Start during an extended session never shortens it. If the effective mode was not live, also `live_started_at = now`.
- `extend`: `live_until = live_until + 30 min`. Valid only while the effective mode is live; if `live_until` has already passed it behaves as `start`.
- `stop`: `mode = normal`, `live_until = null`, `live_started_at = null`.

Each then sends an FCM data message `{ "type": "check_in" }` with high priority, a 10-minute time-to-live and a fixed collapse key. The message carries no mode, so a late or out-of-order push can never apply a stale instruction; the phone checks in and reads the mode from the `ingest` response. If FCM reports the token as unregistered, `fcm_token` is cleared.

Response: `{ "mode": "…", "live_until": "…", "push": "sent" | "failed" }`

**`watchdog`** — Edge Function, invoked every 5 minutes by a `pg_cron` job that calls it through `pg_net` with a shared secret header. Deployed with JWT verification off; rejects any call without the correct secret. In order:

1. For each device with `mode = live` and `live_until` in the past: set `mode = normal`, `live_until = null`, `live_started_at = null`.
2. Open `silent` alerts per section 6.2.
3. Open `stale_location` alerts per section 6.2.
4. Retry notification rows with `sent_at` null (section 6.5). The claim rule there keeps `watchdog` and `ingest` from sending the same message twice.
5. If steps 1 to 4 raised no error, set `watchdog_status.last_ok_at = now`. A message that Telegram refused is not an error here; section 6.5 covers it.

Steps 2 and 3 are each a single conditional `insert … select … where` statement that locks the device row with `for update`, tests the condition and inserts the alert and its notification row together. A concurrent `ingest` call therefore runs wholly before or wholly after the check.

**`purge`** — plain SQL run daily by `pg_cron`. Deletes `fixes` whose `location_time` is older than 30 days, and nulls `lat`, `lon`, `accuracy_m` and `position_time` on `alerts` whose `position_time` is older than 30 days (`opened_at` when there is no `position_time`). An alert can copy a fix that is already old, and the copy must not outlive the fix. An open SOS loses its position the same way. Alert rows themselves are kept.

### 6.5 Notify module

A shared module used by `ingest` and `watchdog`; not an endpoint. Given a notification row, it formats and sends one Telegram message, then sets `sent_at`, or increments `attempts` and stores `last_error`.

Each message states: what happened, when it happened (for SOS, the press time, which may be earlier than delivery), the last known position as a map link, how old that position is, and the last battery level. Bot token and chat id are function secrets.

**Claim rule.** Before sending, the module claims the row with one conditional update: it sets `last_attempt_at = now` only where `sent_at` is null and `last_attempt_at` is null or more than 60 seconds old. Only the caller whose update matched a row sends. Two callers can therefore never send the same message at the same moment. Each Telegram request has a 5-second timeout, and the `pg_net` call that invokes `watchdog` has an explicit timeout.

An SOS message is attempted up to three times inside the `ingest` call that holds the claim. If all three fail, the row stays unsent, the response leaves the event out of `notified_event_ids`, and the phone keeps resending. The phone's later retries and every `watchdog` run attempt it again, each subject to the claim rule, so a fresh round of attempts starts about once a minute.

Unsent rows are retried on every `watchdog` run. Rows older than 24 hours are no longer retried. An SOS message that goes out after an admin has already acknowledged the alert says so in its text. The dashboard shows a warning while any notification created in the last 24 hours has been unsent for more than 10 minutes, so a broken Telegram setup is visible and the warning clears by itself afterwards.

### 6.6 Provisioning scripts

Run by an admin from a laptop with the service key. Not part of the deployed system.

- `create-device`: inserts the single device row, prints the 20-character token once. With `--rotate` it replaces the token on the existing device, for use after a reinstall.
- `telegram-test`: sends a test message to the group, to prove the bot token and chat id before handover.

## 7. Web dashboard

Single-page app: React, TypeScript, Vite, `supabase-js`, Leaflet with OpenStreetMap tiles. Deployed to a static host chosen in the implementation plan.

| View | Contents |
|---|---|
| Login | Email and password |
| Home | Map with the newest fix and its accuracy circle; age of that location; time of last contact; battery and charging; battery-optimisation exemption; current mode; app version; open alerts; controls below |
| History | Date picker; that day's trail on the map; list of fixes with time, accuracy and a marker for non-fresh fixes |
| Alerts | Log of all alerts with open and resolved times |

Home controls and states:

- **Start live tracking.** Calls `set-mode` `start`. Shows "Waiting for phone" until the device's `reported_mode` is `live` and `last_ingest_at ≥ live_started_at`, and says so plainly if `push` came back `failed` ("The phone will switch at its next check-in, usually within 15 minutes").
- **Extend** and **Stop** while live, with a countdown to `live_until`.
- **Acknowledge** on each open SOS alert. Calls `acknowledge_sos`. Condition alerts show no button; they display "clears automatically when fixed".
- **Telegram warning** banner per section 6.5.
- **Watchdog warning** banner when `watchdog_status.last_ok_at` is null or more than 15 minutes old (three missed runs): "Alerts are not being checked". While it shows, no `silent` or `stale_location` alert can open and no failed message is retried.

"Newest fix" means the fix with the greatest `location_time`. Home refreshes the device row, newest fixes and open alerts by polling: every 10 seconds while live mode is on, every 30 seconds otherwise. Supabase Realtime is not used. The dashboard works out the current mode from `live_until`, not from the `mode` column alone, because the row can lag up to 5 minutes behind an expiry. Times are stored in UTC and shown in the viewer's local time. The age of the location ("12 min ago") is always shown next to the position.

## 8. Telegram bot

One bot, one private group containing both admins, created as a supergroup so its chat id does not change later. Send-only in v1. The group's auto-delete timer is set to one month during setup, so map links in old alert messages do not outlive the 30-day retention rule.

Messages: SOS (one per press), phone silent, location stale, location off, permission lost, and a recovery message for each of the last four.

## 9. Key flows

**Normal ping.** Alarm fires → tick → fix queued → `ingest` stores it → response confirms `normal` → alarm re-armed.

**Live mode.** Admin presses Start → `set-mode` writes `live` and sends the `check_in` push → phone checks in, reads `live` from the response, switches to 60-second updates and reports `mode = live` → fixes appear on the dashboard within its 10-second poll → at the deadline the phone reverts on its own and uploads once to report `mode = normal`; `watchdog` reverts the server row.

**Missed push.** The push is lost or expires → the phone learns the desired mode from its next `ingest` response, normally the next 15-minute `Watchdog` heartbeat, later if Android defers that job while the phone is in deep sleep. The dashboard shows "Waiting for phone" meanwhile. No false `silent` alert is raised, because the 5-minute threshold only applies once the phone has reported it is live.

**SOS.** Hold button → her screen shows the one SOS message → event queued, phone goes live locally → priority request reaches `ingest` → alert opened, live mode set, Telegram sent → the response lists the event as notified → the phone stops resending → admins watch on the dashboard → an admin acknowledges.

**SOS while Telegram is failing.** `ingest` stores the alert but the send fails → the response does not list the event as notified → her screen is unchanged → the phone resends every 30 seconds and the server retries Telegram about once a minute → the alert is already visible on the dashboard → the phone stops resending once the message goes out or an admin acknowledges.

**SOS after time offline.** Phone reconnects with a backlog → priority request carries the SOS first → server responds `live` → backlog follows.

**Phone goes silent.** No `ingest` for 2 hours (5 minutes in live mode) → `watchdog` opens `silent` and sends Telegram with last position, its age, and battery → the next accepted `ingest` resolves it and sends a recovery message.

**Location stops updating.** Phone keeps checking in but fixes are non-fresh or absent → after 3 hours `watchdog` opens `stale_location` → resolved when a stored fix brings the newest location back within 3 hours.

**Recovery after an outage.** Phone comes back, or location or the permission is restored → an immediate tick sends a current location → the old alert resolves and the stale-location clock restarts, so no `stale_location` alert follows the recovery message.

**Permission revoked.** Service stops → `Watchdog` worker sends status with `permission ≠ always` → `permission_lost` opens → admin fixes it on the phone → next status resolves it and `Watchdog` restarts the service.

## 10. Failure handling

| Failure | Handling |
|---|---|
| No network | Fixes and events stay queued; events go first when the connection returns. |
| No GPS fix (indoors) | Network location, else last-known marked `fresh = false` with its true time. |
| Location never refreshes | `stale_location` alert after 3 hours. |
| Push not delivered | Mode syncs on the next `ingest` response, usually within 15 minutes. Dashboard shows "Waiting for phone". No alert is raised. |
| Phone restarted and not yet unlocked | Tracking resumes on first unlock; the `silent` alert covers a long wait. |
| Service killed by the OS | `Watchdog` restarts it within 15 minutes; `BootReceiver` covers reboots; the `silent` alert covers a phone that is fully stopped. |
| Tick alarm lost | `Watchdog` re-arms an overdue alarm. |
| Location off or permission lost | Level-triggered alert from status; her screen asks her, in Catalan, to call the family, with the call buttons below. |
| Backend or mobile data down | The call buttons still work over the voice network. |
| Phone clock wrong | Skew correction at `ingest`; mode deadlines use the monotonic clock; alert logic uses server time only. |
| Device token rejected | Phone shows the problem status and keeps its queue; the `silent` alert reaches the admins. |
| Server rejects an item | Item dropped and counted in `rejected_count`; later items are not blocked. |
| Telegram send fails | Row stays unsent, retried every 5 minutes for 24 hours, warning on the dashboard after 10 minutes. |
| Telegram fails during an SOS | Her screen is unchanged. Each phone retry and each `watchdog` run attempts the send again. The alert shows on the dashboard, and an acknowledgement there also ends the phone's retries. |
| SOS with no network for hours | Phone stays live and retries every 30 seconds for 2 hours. After that it retries when the network returns, on every tick and on every `Watchdog` run. The event is never dropped before the server has it. |
| Live mode left on | Expires on the phone and on the server independently. |
| Duplicate uploads after a retry | Fix and event UUIDs make them no-ops. |
| Patchy signal in live mode | `silent` may open and recover repeatedly. Accepted in v1; each pair of messages is accurate. |

Known gaps, accepted for v1:

- If Supabase itself or the cron job stops, no alert can be sent. The dashboard shows the watchdog warning of section 7 when the job has stopped, but only to an admin who opens it: nothing pushes a warning. While the phone keeps reporting, the rest of the dashboard looks healthy.
- If Telegram delivery is broken and no admin opens the dashboard, an SOS reaches nobody. The `telegram-test` script at setup and the dashboard warning are the safeguards.
- Her screen gives no sign when an SOS is not getting through, for example with no signal. This is the owner's decision: one calm message is worth more to her than a status she cannot act on. The phone keeps retrying as section 5.5 describes, and the call buttons on the same screen are her fallback.

## 11. Security and privacy

- She has agreed to the tracking. The app is visible, shows a permanent notification, and can be uninstalled normally.
- Location data is deleted after 30 days, including positions attached to alerts. Telegram alert messages contain map links; the group's one-month auto-delete timer removes those on a matching schedule.
- All traffic is HTTPS. The device token is stored hashed on the server and encrypted on the phone.
- The Supabase service key, Telegram bot token, FCM credentials and the cron secret exist only as Edge Function secrets or in Supabase Vault, never in the APK or the dashboard bundle.
- Only the two allowlisted admin accounts can read any data.

## 12. Phase 2 hook: Fitbit Air through Health Connect

Not built in v1. Two things in v1 exist so phase 2 slots in without rework:

- `alerts.source` distinguishes `tracker` from a future `health` source; notify and the dashboard treat alerts generically.
- `ingest` accepts an `events` array with a `kind` field, so new event kinds need no new endpoint.

Phase 2 direction, from the research spike on 2026-11-09: the legacy Fitbit Web API is shut down, so the app will read data the Fitbit app writes to Health Connect on her phone. Candidate signals are activity at unusual hours, sustained high heart rate while still, sleep degrading over time, and the band not being worn. Whether Health Connect delivers minute-level heart rate from the Fitbit Air is unverified and must be tested on her phone first.

## 13. Gates and open items

1. **Gate 1: confirm the phone.** The owner must record the model, the exact Android and OxygenOS version, whether a screen lock is set, and that the SIM can place voice calls (the phone is believed to be a OnePlus). If it runs Android 12 or newer with Google Play services, the design stands and only the text of setup row 6 depends on the model. If it is older than Android 12 or lacks Play services, this spec returns for revision before any app work. If it runs a version newer than Android 15, `targetSdk` and the boot-start behaviour are re-checked at gate 2.
2. **Gate 2: overnight spike on the real phone, before the app is built.** The design rests on five things holding while her phone sits idle on battery. A throwaway spike app proves them over one night:
   - a location foreground service starts from `BOOT_COMPLETED` with background location granted;
   - an exact alarm fires every hour;
   - each alarm gets a fresh location while the phone is in deep sleep;
   - a high-priority push wakes the app within a minute or two;
   - a network callback fires when the connection returns after airplane mode with the phone idle.

   If hourly fresh locations fail in deep sleep, the stale-location threshold or the tick strategy is revised before the app is built. Backend work does not depend on this gate and can proceed in parallel.
3. **Static host for the dashboard.** Chosen in the implementation plan.
4. **Catalan wording.** The owner confirms the final text of the strings in section 5.6 before handover.
5. **Language of the admin side.** The dashboard, the Telegram messages and the setup checklist are written in English unless the owner asks for Catalan there too.

## 14. Testing

**Automated**

- Android unit tests:
  - `ModeController`: all three rules of section 5.3, deadline on the monotonic clock, SOS hold released by confirmation or at the 2-hour limit and never by local expiry, state after a restart with and without an unconfirmed SOS.
  - `FixQueue`: ordering, 30-day cap, SOS events removed only by confirmation or 24 hours after an accepted press.
  - `Uploader` against a fake server: priority request first and only when events exist; heartbeat when nothing is queued; each row of the response table in section 5.4, including the minimal-form resend; mode applied; no overlapping cycles.
  - Tick: fresh fix; last-known fallback with `location_time` derived from monotonic age; repeat stale point not queued twice; no-location tick still uploads; immediate tick on service start; overdue tick run by `Watchdog`; tick when location is switched back on; one tick at a time; one 15-minute retry after a tick with no fresh fix; one upload on leaving live mode.
  - SOS: the one fixed message appears on press and is identical whether the event is unsent, accepted or notified; it clears 30 minutes after the latest press and survives a restart; button disabled for 60 seconds; second press creates a second event; accepted event resent until notified; upload on network return.
  - Her screen: the same three parts in every state; the status line text for each state in section 5.6; Catalan shown when the device language is not Catalan; a call button starts a call to the configured number, and opens the dialer when the permission is missing; one or two contacts.
- Backend tests:
  - `ingest`: token auth; skew correction and clamping of future times; duplicate fix and event ids; per-item rejection of fixes; a flawed SOS coerced, never rejected; the minimal-form SOS accepted; each rule in section 6.2; alert and notification rows created together; effective mode after `live_until`; second SOS while one is open notifies again; `notified_event_ids` empty when the send fails and filled after a later send or an acknowledgement; a duplicate SOS retries the unsent message; the minimal form leaves status columns untouched; `location_expected_since` set on first contact and on each recovery; internal functions not callable with the public key.
  - `set-mode`: admin check; start, extend, stop, including start while live and extend after expiry; `check_in` push sent; unregistered token cleared.
  - `watchdog`: secret check; live expiry; `silent` at 2 hours while the phone has not reported live and at 5 minutes once it has; a `reported_mode = live` left from an earlier session keeps the 2-hour threshold after a new Start; `stale_location` open, resolve at 3 hours or less, and silent close on takeover; no `stale_location` within 3 hours of a recovery even when the newest location is older; null `last_ingest_at` raises nothing; notification retry, the claim rule under concurrent callers, and the 24-hour cutoff.
  - `purge`: fixes removed by `location_time` and alert positions nulled at 30 days.
  - Access: non-admin reads nothing; `acknowledge_sos` works only for admins and only on open SOS alerts.
  - Notify: opened and resolved messages tracked separately; failure recorded.
- Dashboard: component tests for location age, "Waiting for phone", the live countdown, and the Telegram warning.

**Manual soak test before handover** (on her phone, one week):

- Reboot: tracking resumes with no interaction, or on the first unlock if a screen lock is set.
- Airplane mode for 3 hours: silent alert fires, queued fixes arrive afterwards, recovery message sent.
- Battery saver on, phone idle overnight: hourly pings continue and no false `silent` or `stale_location` alert fires.
- Force stop: `Watchdog` or the silent alert catches it.
- Location off for 4 hours, then on: alert and recovery, and no `stale_location` alert.
- Permission downgraded to "While using", then restored: alert and recovery; meanwhile her screen asks her to call the family.
- Each call button rings the right admin, including in airplane mode with only the voice network back on, and with mobile data off.
- She reads every text on the screen and the notification aloud and understands it.
- Live mode: start, extend, stop and natural expiry, with the phone idle and screen off.
- Live mode started with the phone in airplane mode for 20 minutes, then reconnected: no alert, dashboard shows "Waiting for phone", phone goes live at its next check-in.
- Live mode stopped, then started again 10 minutes later with the phone in airplane mode: no `silent` alert.
- Phone switched off for 4 hours, then on: one `silent` alert and one recovery, and no `stale_location` alert.
- SOS with network; SOS without network then reconnect; two SOS presses without acknowledging the first.
- Telegram bot removed from the group: dashboard warning appears.
- SOS with the bot removed from the group: her screen shows the same message as always; the alert appears on the dashboard; the phone stops resending after an admin acknowledges, or after the bot is restored.
