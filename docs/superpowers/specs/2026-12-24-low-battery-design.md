# mamaTracker Low-Battery Design

- **Date:** 2026-12-24
- **Status:** The four stages and the confirmation rule were agreed with the project owner on 2026-12-24. This is revision 3, after two independent reviews; it awaits the owner's read, because it differs in several points from what was agreed. It is built as version 1.2.0 and has passed its unit tests and an independent code review. The emulator gates of section 10 passed in what was run of them; that section says what was left out. The backend and the web page were deployed on 2026-12-25, and the app went onto the phone the same day; its first check-in arrived. The real-phone gates of section 10 are still to do.
- **Scope:** What the system does while the phone's battery runs down and when the phone switches off. It reverses one decision of version one: the [v1 design](2026-11-09-mamatracker-v1-design.md) left low-battery alerts out (section 2).
- **Related:** [docs/device-notes.md](../../device-notes.md), which records that this phone's battery figure is a rough guide and that its exact alarms move onto a 5-minute grid.

Section numbers written as "v1 5.2" refer to the v1 design.

## 1. Purpose

When the phone's battery runs out, the admins should hold a position from close to that moment, and should have had the chance to phone her first.

Today the position is taken once an hour, so it can be an hour old when the phone stops. The status that arrives every 15 minutes carries the battery level and the charging state, but no position. The admins are told after two hours of silence (v1 6.2). Nothing in the app reacts to a low battery or to the phone switching off.

Success means:

1. While the battery reads low, a position is recorded every 15 minutes.
2. The admins get one Telegram message when the battery reads very low and the phone is not charging, early enough to phone her.
3. When the phone switches off in an orderly way, the admins are told within minutes, not after two hours.
4. A phone that stops without warning is handled exactly as today.
5. She sees nothing new on her screen.

## 2. Rules

These hold for every part of the design.

- **Tracking comes first.** Nothing here may put tracking or the SOS at risk. An SOS still goes first in every request that can carry one. Live mode and the SOS hold keep their own timing.
- **Her screen is unchanged.** No new text, notification or permission prompt. One effect may be visible: switching the phone off can take a few seconds longer (section 5.4).
- **The battery figure is a rough guide.** No rule relies on the level alone to make silence visible: the `silent` alert stays as it is. A reading that is wrongly low costs a few positions and at most one pair of messages. A reading that is wrongly high falls back to today's behaviour.
- **The charging state is the battery's own.** The app takes "charging" from the battery's status, which changes the moment a charger is connected or taken away. Charging and full count as charging; discharging, and on a charger but taking no charge, count as not charging. It does not ask Android whether the phone "is charging": stock Android 14 answers yes at once only at 90% or more, and below that only after the level has risen and then after a further delay of up to 15 minutes, so a phone just put on its charger would still open a "battery low" alert. Only when the battery's status says nothing does the app fall back to that answer. The owner asked for this on 2026-12-24, so that "battery low" cannot open on the charger. A reading that says charging therefore never opens the alert or counts towards it. It decides nothing more than that, because the battery says "charging" the moment a charger makes contact, also one that loses contact again or is too weak to hold the level. So the pace of the positions goes by the level alone (section 5.1), and a reading that says charging closes the alert only at a level above 10% (section 6.3). Both rules come from a code review of the first version, in which one reading on the charger ended the low state: the alert closed with its message and the next position was an hour away. The owner asked on 2026-12-24 for that to be fixed. The 10% mark was chosen in making the fix, because a gauge can lift a point when a charger makes contact. One price is left, and it was known when the owner asked: on a charger too weak to hold the level, no "battery low" opens while the level falls. The 15-minute positions go on there, an alert that is already open stays open, and stages 3 and 4 do not depend on the charging state. The message says what the phone reports, not what is true of the charger.
- **A missing value is never read as anything.** Each rule acts only on the values that are present in a request. A missing level is not "low" and not "fine".
- **Few messages.** A run-down that ends on charge sends two messages. One that ends with the phone off sends three, or four when the phone comes back at 10% or less (section 7).
- **Level-triggered, with one exception.** Like every condition alert (v1 6.2), `battery_low` is derived from the status in each check-in, never from a one-off message. The switch-off announcement is by its nature a one-off message. If it is lost, the `silent` alert covers the case as today.

## 3. Defaults

| Setting | Value | Kept in |
|---|---|---|
| Low cadence starts | level 20% or less, on a charger or not | app |
| Low-cadence interval | 15 minutes | app |
| Overdue tick while the band is low | more than 20 minutes since the last tick | app |
| Re-check starts | level 10% or less | app |
| Re-check delay | 5 minutes, once until the band has been normal again | app |
| Switch-off marker lifetime | 2 minutes | app |
| Time allowed for the announcement | 5 seconds in all, at most 1 of them for the location | app |
| Battery-low alert opens | level 10% or less, not charging, at two readings in a row that are 2 to 90 minutes apart | backend |
| Battery-low alert closes | level 15% or more, or charging at a level above 10% | backend |
| Silent threshold after a switch-off announcement | 5 minutes | backend |

The app's values go in `core/Config.kt`. The backend's values are evaluated in SQL and go in `cfg_*` functions, as the other thresholds do.

The 10% of the re-check and the 10% of the alert are the same number in two places. Nothing checks that they match, because nothing breaks if they drift: the re-check would simply come at a different level from the alert.

## 4. The four stages

| Stage | Trigger | What happens | Who is told |
|---|---|---|---|
| 1. Getting low | Level 20% or less | A position every 15 minutes instead of every hour | Nobody |
| 2. Very low | Level 10% or less, not charging, confirmed by a second reading | The 15-minute positions continue | One Telegram message; one more when the condition clears |
| 3. Switching off | Android announces a shutdown or restart | One last request, marked "switching off" | A Telegram message 5 to 10 minutes later if the phone has not been in contact, in place of the two-hour `silent` message |
| 4. Stops without warning | Nothing | Nothing | The `silent` message after two hours, as today |

Stage 3 can be removed without touching the others (section 9). It consists of sections 5.4, 6.1 and 6.4, the two `shutdown_at` columns and the switch-off threshold in sections 3 and 6.2, the switched-off wording in section 6.5, and the rows that mention switching off in sections 7, 8, 10 and 12.

## 5. Android app

Logic goes in `core/` and is tested on the JVM. The platform pieces stay thin.

### 5.1 Battery band

A pure function in `core/` turns a reading (level, charging) into a band:

- `VERY_LOW`: level 10 or less.
- `LOW`: level 11 to 20.
- `NORMAL`: everything else, including an unknown level.

The charging state is not part of the band (section 2): a tick on a charger at 20% or less is still 15 minutes from the next one. That state goes to the backend with every status and every position, and only the alert uses it (section 6.3).

"Charging" is the battery's own status (section 2). In `core/`, `chargingFromStatus` turns Android's status value into charging, not charging or unknown, and `chargingFrom` takes the first reading that says anything: the battery property, then the last battery broadcast, and Android's own answer only when both say nothing. `chargingNow` in `platform/` supplies the three readings. A reading that fails says nothing. When none can be read, charging is unknown and the status goes without it.

Every rule below uses the band, not the raw numbers. Where the band is read on a path that must not fail (the end of a tick, `AlarmReceiver`, `stopLive()`), a failed read counts as `NORMAL` and never stops the alarm from being armed.

### 5.2 Low cadence

- A pure function `cadenceMs(band)` returns 15 minutes for `LOW` or `VERY_LOW` and 60 minutes otherwise.
- `TickSchedule.nextDelayMs` also takes the band of the reading the tick just used. For `LOW` or `VERY_LOW` it returns 15 minutes, or the 5 minutes of section 5.3. Otherwise it returns what it returns today: 60 minutes, or the one 15-minute retry of v1 5.2. A low tick counts as that retry having been used, so the first `NORMAL` tick after a low one arms 60 minutes whatever its fix, and the retry is available again from the tick after.
- Two of the places that arm the alarm outside a tick use `cadenceMs` of a fresh reading instead of a fixed 60 minutes: `AlarmReceiver`, which re-arms before it starts the tick so that a refused start cannot end the chain, and `stopLive()`. Both go through one function in `core/`, which the JVM tests cover; the two call sites themselves are checked at the gates. Neither touches the state inside `TickSchedule`, so leaving live mode cannot use up the retry or trigger a re-check.
- The third place, `BootReceiver`, keeps its fixed 60 minutes. It arms only when the service could not start, and the alarm it arms goes through `AlarmReceiver`.
- `isOverdue` also takes the band. While it is `LOW` or `VERY_LOW` a tick is overdue after 20 minutes; otherwise after 75 minutes as today. `WatchdogWorker` reads the battery at every run and passes the band in. `WatchdogPlan.decide` is unchanged: it still receives a boolean.

**Entry.** The low cadence starts at whichever comes first: the next tick, or the first watchdog run that finds the band low and the last tick more than 20 minutes old. When the watchdog job runs on time, the first low-cadence position comes at most about 35 minutes after the previous one (20 minutes plus one watchdog period), where today it could be 60. Android can hold the job back, and at the emulator gate it did so for more than 14 minutes on a phone that was awake. The limit that always holds is the alarm already pending: at the latest, the tick it brings starts the low cadence. From then on positions are 15 minutes apart, carried by the alarms.

**Margin.** A tick is stamped when it starts and arms the next alarm when it ends, and the alarm grid can add minutes. Stamp to stamp can therefore pass 20 minutes. The watchdog then runs the tick itself, which re-arms over the pending alarm. Only one tick runs at a time, so this is harmless.

**Leaving.** The first tick whose band is `NORMAL` arms the next alarm 60 minutes ahead. On a charger that is the first tick that reads more than 20%. No other rule is needed.

**Modes.** The alarm chain runs in every mode, as it does today. In live mode and during the SOS hold the service's own faster timing runs alongside it, so the low cadence adds nothing there and takes nothing away.

### 5.3 Re-check

When a tick's band is `VERY_LOW` and no re-check has been made since the band was last `NORMAL`, `nextDelayMs` returns 5 minutes instead of 15. The re-check is an ordinary tick: a position and an upload. It gives the backend its second reading (section 6.3) without waiting a full interval.

"No re-check since the band was last `NORMAL`" is one flag in `TickSchedule`, next to its existing retry flag, held in memory. A tick whose band is `NORMAL` clears it. A level that moves between 10 and 11 therefore causes one re-check, not one at each return to 10. If the process restarts, one extra re-check may happen, which is harmless. If live mode ends between a first very low tick and its re-check, `stopLive()` re-arms at 15 minutes and the re-check comes with that tick; live mode sends a status every minute, so the backend has had its second reading long before.

This reverses a recorded rule. The device notes and the header of `platform/Alarms.kt` both say the app uses exact alarms only for intervals of 15 minutes or more, because this phone moves them onto a 5-minute grid. Both texts are updated to name the re-check as the exception.

How far the grid moves a 5-minute alarm is not known: the notes say "a few minutes early or late". The backend's 2-minute minimum (section 6.3) is assumed to sit below that. If a re-check does arrive too early to count, the next 15-minute tick confirms instead, so the assumption costs time and nothing else.

### 5.4 Switch-off announcement (stage 3)

`LocationService` registers a receiver for `Intent.ACTION_SHUTDOWN` in `onCreate`, beside the two receivers it already registers, and removes it in `onDestroy`. It registers with priority 999, the highest an ordinary app can ask for. Android calls receivers of a higher priority first and waits for them, and it gives all receivers together about 10 seconds, so a slow receiver in another app could otherwise use up the time. This holds up to Android 15, which covers the phone's Android 14. From Android 16 a priority counts only among the receivers of one app.

**The marker.** On receipt the app notes the time on the monotonic clock, in memory only. For the next 2 minutes every status the process builds carries `shutting_down: true`, whichever caller builds it: the announcement below, the live loop, the SOS loop, the network callback. A request built after the broadcast therefore carries the flag, whatever its origin; one built just before it and still on its way does not (section 8). After 2 minutes the marker expires, which ends the matter if the phone stayed on. The marker is never written to the queue or to preferences, so nothing can announce a switch-off after the next start.

The marker lives in `core/`, and the flag is put on a status where requests are built, also in `core/`, not in the platform code that reads the phone's state. The JVM tests then cover both.

**The announcement.** A request of its own, not an upload cycle. An upload cycle may wait for a push token and for the curation block, and may send several requests; none of that fits in the seconds available.

1. The receiver keeps the broadcast open and takes a partial wake lock with a timeout.
2. It asks the location source for its last-known location and waits at most 1 second. The answer goes through `FixFactory` like any other sample, so a point that was already queued is not queued again and the usual rule for `fresh` applies (v1 5.2). A fix made this way is added to the queue. It never waits for a new location.
3. It sends one request shaped like the priority request of an upload cycle: the flagged status, every queued event, and the newest fix the app has made since it started. That is the fix from step 2 or, when step 2 made none, the one the last tick made, which may still be waiting in the queue. It is not queued a second time, and sending a fix the server already has is harmless. No push token, no curation block, no backlog.
4. It does nothing with the answer, and the queue stays as it is. An event leaves the queue only when the server confirms it in an upload cycle, as today, and the fix goes again with the first cycle after the next start. Ids make both resends harmless. The announcement therefore needs no second copy of the code that applies an answer, which is where an SOS could be lost.
5. The request runs in the scope that lives as long as the process, as upload cycles do, and the receiver only waits for it. Five seconds after the receiver was called, it stops waiting and releases the wake lock and the broadcast, answer or no answer. The transport's own time limits add up to 60 seconds, so it is the wait that must end, not the request.

The announcement does not wait for an upload cycle that is already running. Both may send the same event; the event id makes that harmless.

With an SOS in the queue the backend can take up to 20 seconds to answer, because it sends the Telegram message before it answers. The app does not wait beyond its 5 seconds. The SOS stays queued and goes again after the next start, as it would today. What the backend does with a request whose sender has gone is not relied on.

Keeping the broadcast open is what makes the announcement possible: once every receiver has let go, Android switches the networks off within about half a second, before it stops the app. It can also delay the power-off, by as long as the app holds on. The app holds on only until the answer has come, which on a working connection is well under a second, and for 5 seconds at most. Gate 4 measures the delay. If it is noticeable, the time allowed is cut; if no useful request fits in what remains, stage 3 is dropped.

The sequence (the order of the steps, the two time limits, no waiting on a cycle) lives in `core/` behind fakes for the location source, the queue and the transport, so it is tested on the JVM.

The receiver exists only while the service runs. When the service cannot run (location permission lost, setup not finished), there is no announcement and the `silent` alert covers the case.

No new permission is needed.

### 5.5 Version

`versionName` 1.2.0, `versionCode` 5. Installed by hand, like every build.

## 6. Backend

### 6.1 Wire contract (stage 3)

`status` gains one optional field:

| Field | Type | Meaning |
|---|---|---|
| `shutting_down` | boolean, optional | `true` in every status built during the two minutes after Android announced a shutdown |

Only the value `true` counts. An absent field, or any other value, means false and never fails the request. On the phone the field is nullable and left out when not set, not sent as `false`.

`validate.ts` and `core/Wire.kt` change in different steps (section 9). That is safe in both directions: a backend without the change ignores the field, because `parseStatus` reads only the keys it knows, and an app without the change never sends it.

No new event kind is added.

### 6.2 Schema

- `alerts.kind` accepts `battery_low`. It is a condition alert and fits the existing one-open-alert-per-kind index.
- `devices.battery_low_since timestamptz`: when the current run of very low readings began; null outside one.
- `devices.shutdown_at timestamptz` (stage 3): when the phone last announced a switch-off; null once a status without the flag has arrived, or once the watchdog has acted on it.
- `alerts.shutdown_at timestamptz` (stage 3): on a `silent` alert that followed an announcement, the time of that announcement; null on every other alert.
- `cfg_*` functions for the backend values of section 3.

The web page reads none of the new columns. `devices` is granted column by column, and its two new columns get no grant. `alerts` is granted as a table, so signed-in admins can read `alerts.shutdown_at`; it holds nothing the Telegram message does not say.

One of the functions this changes, `notification_context`, was replaced by a later migration. The new migration starts from the latest definition of each.

### 6.3 The `battery_low` rule

Evaluated in `ingest`, only for a request that carries a status, and only from that request's own `battery_pct` and `charging`. It must not read `devices.last_battery_pct` or `last_charging`: those keep the previous value when a reading is missing, which would turn "unknown" into a second low reading. The SQL function that holds the status rules therefore receives the two values as arguments. The handler's call into SQL does not change: the status object it already passes carries them. The function's signature does change, so the migration drops the old function, creates the new one and repeats its revoke and grant; `create or replace` alone would leave the old one beside it. The test that pins the signature changes with it.

A reading is one of four kinds:

| Kind | When |
|---|---|
| very low | `battery_pct` is present and 10 or less, and `charging` is present and false |
| clear | `battery_pct` is present and 15 or more, or it is 11 to 14 and `charging` is present and true |
| between | `battery_pct` is present and 11 to 14, and `charging` is not true |
| unknown | every other case: a missing level, or a level of 10 or less whose `charging` is true or missing |

| Reading | `battery_low` open? | `battery_low_since` | Action |
|---|---|---|---|
| very low | no | null, or more than 90 minutes old | Set it to the request's server time |
| very low | no | 2 to 90 minutes old | Open `battery_low` |
| very low | no | less than 2 minutes old | Nothing |
| very low | yes | any | Nothing |
| between | no | any | Set it to null: the run is broken |
| between | yes | any | Nothing: the alert stays open until a clear reading |
| clear | either | any | Set it to null; resolve `battery_low` if open |
| unknown | either | any | Nothing |

- At 10% or less, `charging: true` says nothing: it does not confirm a run, break one or close the alert. The battery reports it the moment a charger makes contact, also one that loses contact again or is too weak to hold the level, and a gauge can lift a point at that moment. Above 10% such a reading is clear. On a working charger that takes minutes, and the alert then closes at the next check-in.
- The 2-minute minimum stops two requests sent seconds apart, such as a backlog after a spell offline, from counting as two readings.
- The 90-minute maximum stops a very low reading from being confirmed by one that arrives long afterwards. It is longer than the longest ordinary gap between two check-ins of an app that has no low cadence. Check-ins further apart than that never confirm each other, so the alert cannot open then. That happens only when the app is already impaired: the location permission is lost, which has its own alert, or Android is holding back the app's background job for more than 90 minutes.
- Resolving sends the recovery message, with one exception: when the same request also resolves `silent`, `battery_low` is resolved without a message of its own. The "back in contact" message already says the phone is back, and its battery line shows the level and whether the phone is charging (section 6.5). A phone that comes back on charge at 10% or less closes only `silent`: `battery_low` stays open, and sends its own recovery message once a reading is clear.
- A `silent` alert opening does not touch `battery_low` or `battery_low_since`. A phone that comes back still very low finds its alert still open and causes no second "battery low".

The alert row copies the newest position and the battery level, as the other tracking alerts do. Like them it cannot be acknowledged: it closes only on a clear reading.

This rule needs nothing from the app beyond the status it already sends, so it works with the build that is on the phone today. Without the re-check of section 5.3 the second reading arrives with the next check-in, about 15 minutes after the first.

### 6.4 The switch-off rule (stage 3)

- In `ingest`: a status with `shutting_down: true` sets `devices.shutdown_at` to the request's server time. A status without the flag sets it to null. A request with no status leaves it alone: the app's fallback request for an SOS carries no status, and must not undo an announcement.
- In `watchdog`: the `silent` threshold is 5 minutes while `devices.shutdown_at` is not null. Otherwise it is chosen as today (5 minutes in confirmed live mode, 2 hours in normal mode). An alert opened while `devices.shutdown_at` is not null copies it into `alerts.shutdown_at` and sets `devices.shutdown_at` to null. The announcement has then done its work: a later silence is judged by the ordinary thresholds, even when the phone came back without getting a full status through.
- `silent` resolves as today: the next accepted request closes it with the "back in contact" message.

The server watchdog runs every 5 minutes, so the message goes out 5 to 10 minutes after the announcement.

Android is expected to send the same broadcast for a restart (section 14). A phone with a screen lock starts the app only after the first unlock (v1 5.7), so a restart left locked for more than 5 minutes also produces the message. That is correct: tracking is off until she unlocks. The message wording covers both cases.

### 6.5 Messages

Added to `_shared/format.ts`. `ingest` and `watchdog` both bundle that file, so both are deployed.

| Case | Title | Body |
|---|---|---|
| `battery_low` opened | `🪫 battery low` | "The battery reads N% and the phone does not report that it is charging. Noticed at HH:MM." |
| `battery_low` resolved | `✅ battery on charge or recovered` | The standard recovery lines |
| `silent` opened, `alerts.shutdown_at` set (stage 3) | `📴 phone switched off` | "The phone said it was switching off or restarting at HH:MM and has not been in contact since." |
| `silent` resolved | `✅ phone back in contact` | Unchanged |

Each carries the usual last position, its age and the battery line.

The battery line of a recovery message gains the charging state. When it shows the device's own latest level and the device's latest charging state is true, it reads `Battery: N%, charging`; `notification_context` returns that state. Without it, a phone that comes back on charge at a few percent would read as back but nearly empty. This applies to every recovery message, not only the new ones.

The HH:MM of the switched-off message is `alerts.shutdown_at`, which `notification_context` returns. It must come from the alert row: the device's own columns change as soon as the phone is back, and a message can be sent late. Today each alert kind has one fixed title; for `silent` the title and the body become functions of the context.

### 6.6 Web page

`battery_low` gets the label "Battery low" among the tracking alert kinds. Nothing else changes: battery level and charging are already on Home.

A `silent` alert that followed an announcement is shown as "Phone silent", like any other. Only the Telegram message says "switched off". Labelling it on the page would mean reading a new column on Home, whose query has no fallback for a backend that lacks it.

## 7. Messages in one run-down

| What happens | Messages |
|---|---|
| Very low, then she charges it | "battery low"; "battery on charge or recovered" at the first check-in on the charger that reads more than 10% |
| Very low, then the phone switches off, later comes back on charge above 10% | "battery low", "phone switched off", "phone back in contact" |
| Very low, then the phone stops without warning, later comes back on charge above 10% | "battery low", "phone silent" after 2 hours, "phone back in contact" |
| As either row above, but it comes back at 10% or less, on charge or not | The same three; "battery on charge or recovered" follows when a clear reading arrives |
| Switches off without ever reading very low | "phone switched off", "phone back in contact" |
| Contact comes and goes in live mode | `silent` opens and closes as today; `battery_low` is not affected |

## 8. Failure handling

| Case | Result |
|---|---|
| Reading wrongly low once | A few extra positions and one re-check. No message: the next reading does not confirm, and a "between" reading resets the count. |
| Reading wrongly low for several minutes | One "battery low" and one recovery message. |
| Reading wrongly high while the battery is nearly empty | No low cadence and no message. The phone stops; `silent` opens as today. |
| A charger makes contact for a moment, or is too weak to hold the level | The positions stay 15 minutes apart while the level is 20% or less, and an open "battery low" stays open: at 10% or less no recovery message is sent. On a charger too weak to hold the level no "battery low" opens while the level falls (section 2). |
| Phone stops between the first and second very low reading | No "battery low". `silent` opens as today. |
| Announcement does not get through in 5 seconds | Nothing is announced. `silent` opens after 2 hours as today. |
| The battery empties and the phone switches itself off | Expected to announce like any other switch-off: a gate (section 10). If it does not, `silent` opens after 2 hours as today, and the 15-minute positions of stage 1 are already stored. |
| Phone announces a switch-off and then stays on | The marker expires after 2 minutes and the next check-in clears `devices.shutdown_at`. If that check-in comes more than 5 minutes after the last flagged request, one "switched off" and one "back in contact" message. |
| Another caller uploads while the phone is switching off | A status built after the broadcast carries the flag too, so it cannot undo the announcement. A request built just before the broadcast and still on its way can arrive last and undo it; then `silent` opens after 2 hours as today. |
| The backend accepts the connection and never answers | The receiver stops waiting at 5 seconds and lets the power-off go on. The request ends with the process. |
| An SOS is waiting when the phone switches off | It is in the announcement request and stays queued until confirmed, as today. |
| Live mode or SOS hold while the battery is low | Their own, faster timing applies. The `battery_low` rule still runs on every status. |
| A service start is refused when the alarm fires | `AlarmReceiver` has already re-armed at the low-cadence interval, and the watchdog's 20-minute rule runs the tick. |
| App without this change, backend with it | `battery_low` works, with confirmation at the next check-in. No low cadence, no announcement. |
| App with this change, backend without it | The extra positions are stored. The flag is ignored. No new messages. |
| Android defers the watchdog job in deep sleep | Entry into the low cadence is later; once a tick has run, the alarm keeps the 15-minute chain. |
| Battery saver switches on | Not yet known for this phone: a gate (section 10). |

## 9. Build order

0. **A probe, before any plan.** On an Android 14 emulator, a throwaway receiver registered at run time shows whether the shutdown broadcast arrives, how long the process has, and whether one HTTPS request can finish in that time. Three cases are tried: power-off from the power menu, a restart, and the battery level set to 0 while not charging. The third is the case this design exists for, and Android may treat it differently from the other two. If no request fits in any case, stage 3 is taken out of this document before anything is planned. If one fits by hand but not at level 0, the owner decides whether stage 3 is still worth building.

   The probe was run on 2026-12-24 on an Android 14 emulator, with these results. In all three cases the broadcast arrived, in every run, and one request got its answer: within 0.2 seconds in nearly every run, once in 1.5. A receiver that returns at once leaves the app about a second, and the network less. A receiver that holds the broadcast keeps both for as long as it holds, up to about 10 seconds for all receivers together. A 5-second hold made the power-off about 5 seconds longer. A restart leaves about half a second less than a power-off. `adb reboot` and `adb shell reboot -p` skip the broadcast, so gate 4 must not use them. The record is in the git-ignored gates folder. An emulator says nothing about the real phone's network, its maker's changes, or a battery whose voltage collapses before Android reads 0%.
1. **Backend and web page.** Schema, the rules, the messages, the label. The owner deploys with the steps of `docs/deployment/`, functions first and the migration after: the functions deployed today fail on an alert kind they do not know, so a `battery_low` opened before the new functions are live stays unsent until they are. From this point "battery low" works with the build on the phone.
2. **Android app 1.2.0.** Band, cadence, re-check, announcement. It goes onto the phone only after the gates of section 10.

Each of steps 1 and 2 gets its own implementation plan.

If stage 3 passes the probe but fails on the real phone, the app ships without the receiver. The backend's switch-off rule stays deployed and never fires, because no request carries the flag. No migration is undone.

## 10. Gates

The five emulator gates below were run on 2026-12-24 with the debug build of version 1.2.0, and what was run passed; the record is in the git-ignored gates folder. Three things were left out. Under battery saver (gate 3) only the re-check and one switch-off were run, not the watchdog job or a full 15-minute interval. Row 6 of section 7 was not played. The two hours of silence in row 3 were simulated. The real-phone gates are still to do.

The charging read of section 2 was built after those gates and checked on the same emulator the same day, with the system's charging delay at its default. At 9% with the charger just connected, the build before it reported not charging and this one reported charging at its next status. On the charger from the start, two readings two minutes apart opened no alert and left the hourly pace alone. Off the charger the alert opened at the second reading, and connecting the charger closed it at the next status without the level being raised. The read was then rewritten after a code review, and the steps on the reading and on the alert were run again on the final build with the same results. With the battery's own status made unknown, the last broadcast decided; with both unknown, Android's own answer did. Not shown there: a reading that fails, and a real charger.

Both rules about a charger were changed after that, on the same day (section 2): the pace goes by the level alone, and a charger closes the alert only above 10%. Two of the results above are therefore those of the earlier build and no longer hold. The build with the new rules was run on the same emulator that evening. On the charger at 9% the first tick armed the 5-minute re-check and the second 15 minutes; at 15% a tick armed 15 minutes, and at 21% an hour. No alert opened there. Off the charger the alert opened at the second reading, 2.1 minutes after the first, although a reading on the charger came between the two. On the charger at 9% and at 10% it stayed open and no message was sent; at 12% it closed with its message. A second run that evening left every tick to the app's own job and alarm. On the charger at 20%, with the hourly alarm still pending, the job sent a status after 13.8 minutes, when the last tick was not yet overdue, and brought a tick after 28.9 minutes; that tick armed 15 minutes. Off the charger at 10% the alarm's tick came 15.1 minutes later and the re-check 5.1 minutes after that, which opened the alert. On the charger at 10% it stayed open, and at 12% it closed. Not played on that build: a real charger.

**On an Android 14 emulator, before the build goes onto a real phone.** The emulator can set the battery level and charging state, switch battery saver on, and power off or restart. The app accepts only an HTTPS address, so "a local backend" means the stand-in used for the earlier gate: the repository's own `ingest` handler served over TLS on the loopback address, with the emulator trusting a throwaway certificate authority. Its harness is in the git-ignored gates folder.

1. Level set to 20% or less, with the last tick more than 20 minutes old: the next watchdog run takes a position without waiting for the hourly alarm, and ticks then arrive 15 minutes apart. Connecting the charger changes nothing until a tick reads more than 20%.
2. Level set to 10% or less: one re-check arrives, then the 15-minute cadence continues. Moving the level between 10 and 11 causes no second re-check.
3. With battery saver on: gates 1 and 2 still pass, and positions are still fresh. This is the condition the feature will most often run under, and version one's own test list names it (v1 14). If it fails, the build does not go onto the phone until the cause is fixed in the app or recorded as a limit the owner accepts. Stage 2 does not depend on it.
4. Power off, restart, and the level set to 0 while not charging: in each case the flagged request reaches the local backend, and the delay the open broadcast adds to the power-off is measured. The emulator trusts the stand-in's certificate only until its next restart, so the trust is set again after each case. One more run uses a stand-in that accepts the connection and never answers: the power-off is held no longer than the 5 seconds.
5. Against the local backend: the alert opens only at the second reading, and the switched-off wording appears 5 to 10 minutes after the announcement. Raising the level to 15 or more shows that the alert closes by level. Connecting the charger at 10% or less, with the system's charging-state delay left at its default, shows that the alert stays open; raising the level to between 11 and 14 on the charger shows that it closes on charge. The battery is driven from the emulator's console (`adb emu power`). An override set with `dumpsys battery set` changes only the broadcast Android holds: it does not reach the level or the battery's own status, which the app asks first.

**On the real phone, only when the maintainer asks.** How far the 5-minute grid moves a re-check; the cadence in deep sleep; battery saver as she has it set; one real switch-off. A switch-off from an empty battery can be seen on the real phone only by running it flat, which is the maintainer's choice. Records stay in the git-ignored `docs/superpowers/gates/`.

## 11. Battery footprint

What this design adds to the app's work:

- Positions every 15 minutes instead of every 60, only while the band is `LOW` or `VERY_LOW`. That includes a phone on its charger at 20% or less, where the cost does not matter.
- One re-check per run-down.
- One short request at switch-off.
- No wake lock held between ticks and no location request kept running: each tick takes and releases its own, as today.

The app's real cost is measured, not estimated. Android keeps its own per-app battery figure. It is read when the phone is next connected by cable, before this build is installed, and again after the build has run for some days, and kept with the gate records. If the figure shows the app as a notable consumer in normal mode, that is dealt with before this build adds to it.

## 12. Testing

- **App, on the JVM, written first:**
  - the band at every boundary (10, 11, 20, 21, unknown level), and a tick on a charger paced by its level;
  - `cadenceMs` for each band;
  - `nextDelayMs` for each band, for the first `VERY_LOW`, for a second `VERY_LOW` after a `LOW`, and after a `NORMAL` has cleared the flag;
  - `isOverdue` at 20 and at 75 minutes for each band;
  - the one function that `stopLive` and `AlarmReceiver` arm by: `cadenceMs` of the reading, `NORMAL` when the read fails, `TickSchedule` untouched;
  - the marker: set, expired after 2 minutes, and the flag on every status that an upload cycle or the announcement builds while it is set;
  - the announcement sequence with fakes: the 1-second limit, the wait ending at 5 seconds while the request is still running, the request's contents, a sample that was already queued not queued again but its fix still sent, the queue left as it is whatever the answer, no waiting on a running cycle;
  - the wire field left out when not set.
- **Backend, against the local stack:**
  - every row of the two tables in section 6.3, including a missing level, a missing charging state, a charging reading at 10% or less with and without an open alert, two requests one second apart and two more than 90 minutes apart;
  - `battery_low` resolved without a message when the same request resolves `silent`;
  - `battery_low` untouched when `silent` opens;
  - the 5-minute threshold with and without `devices.shutdown_at`; that column cleared by the next status without the flag, left alone by a request with no status, and cleared when the watchdog opens the alert;
  - the announcement time kept on the alert after the phone is back;
  - a status from an app that never sends the flag;
  - the message texts, and the battery line of a recovery message with and without charging.
- **Web page:** the new label.
- **By hand:** the probe of section 9 and the gates of section 10.

## 13. Out of this design

- Telling the admins sooner about a silent phone because its last reading was low.
- A second message at a lower level.
- Thresholds that can be changed from the web page.
- A "switched off" label on the web page.
- Positions with every 15-minute check-in at all levels.
- Anything on her screen.
- Safe zones, which stay out as in version one.

## 14. Facts to check

- That `ACTION_SHUTDOWN` reaches a receiver registered at run time, that it is also sent for a restart, and how long the app has before it is stopped. On the Android 14 emulator: yes to each (section 9, step 0). On the real phone: not yet known.
- That the same broadcast is sent when the phone switches itself off because the battery is empty, and that a request still fits then. On the emulator: yes. The real phone can show it only by being run flat.
- How OxygenOS battery saver treats the app's alarms, location requests and uploads (gate 3 on the emulator, then the real phone).
- How far the 5-minute alarm grid moves a 5-minute re-check on the real phone.
- What this phone's battery status says on a charger too weak to hold the level: charging, or discharging. The app reads that status (section 2), so the first answer means no "battery low" while the level falls on such a charger. To be checked on the real phone.
