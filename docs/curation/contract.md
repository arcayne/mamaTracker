# Curation contract

What the backend expects from the phone and offers the dashboard for curation: keeping a phone to the few apps its owner uses, and quiet. The v1 contract of `ingest` (v1 spec, section 6.4) is unchanged; this page describes what is added to it.

## 1. The phone's check-in

### What the phone sends

A full check-in (one that has a `status` object) may carry one more top-level field:

```json
"curation": {
  "apps": [
    { "package": "dev.mamatracker.app", "label": "Seguiment", "system": false, "installed_at": "2026-11-29T10:00:00Z", "installer": "" },
    { "package": "com.whatsapp", "label": "WhatsApp", "system": false, "installed_at": "2025-03-02T18:21:07Z", "installer": "com.android.vending" }
  ],
  "notification_counts": [
    { "package": "com.whatsapp", "day": "2026-12-01", "count": 14 }
  ],
  "dnd_on": true,
  "notification_access": true
}
```

| Field | Rule |
|---|---|
| `apps` | A **full** snapshot of the apps the phone reports, or absent when nothing changed: no app has come or gone, and no install time or installer is different. It must include Seguiment's own package; a snapshot without it is ignored. At most 2000 apps. One app with a bad package name or a `system` that is not a boolean makes the server ignore the whole snapshot. |
| `apps[].package` | Letters, digits, `_` and `.`, starting with a letter, at most 255 characters. |
| `apps[].label` | The app's name on the phone. The server keeps the first 100 characters and repairs what it cannot store. Blank or missing becomes the package. |
| `apps[].system` | `true` for an app that came with the phone. Such an app is never a stray. |
| `apps[].installed_at` | The time the app was first installed, as the system reports it (it does not change when the app is updated). ISO 8601 with a zone and seconds, or `null`. The server uses it to tell a new install from an update, so send it whenever the system gives it, and send the same value every time. The server compares it to the whole second, so a fraction of a second may be there or not. A `null` keeps the time the server already has. |
| `apps[].installer` | Optional. The app's installer of record, as the system names it: a package name under the rule for `apps[].package`, such as `com.android.vending` for the Play Store, or the empty string when the system names none, as for an app put on the phone by cable. It is the record of whoever installed the app or last updated it, so it can change while the app stays. Left out or `null` means "not reported" and keeps what the server already has. Anything else is read as "not reported" and never makes the server ignore the snapshot. Sent from version 1.2.0 of the phone app. |
| `notification_counts` | Running totals: for each app and each of the phone's local days, how many notifications it has posted so far that day. Resend today's and yesterday's totals with every block; the server keeps the larger value. A flawed row is dropped alone. Days more than 40 back or 2 ahead are dropped. A count may be at most 1,000,000, and only the first 5000 rows of a request are read. |
| `dnd_on` | `true`, `false`, or `null` when unknown. Send `false` when it is off and stays off: the phone was not asked to switch it back on, could not, or tried and failed. |
| `notification_access` | `true`, `false`, or `null` when unknown. |

Rules the phone must follow:

1. **Send a `curation` block with every full check-in**, even an otherwise empty one (`{}`). The marks come back only in answer to a block.
2. **Keep the set of reported apps stable between app versions.** Every app that someone installed and that appears in a snapshot for the first time is announced as a stray. A version that starts reporting more apps would announce them all (five per snapshot).
3. **Never put curation in the minimal form** (a check-in without `status`); it is not read there.
4. A check-in that carries an SOS event has its curation block skipped. Send the block again with the next check-in.
5. Nothing in the block can fail the check-in. A block the server cannot use is ignored and the fixes are still accepted.
6. **Send a full snapshot at least once a day, changed or not.** Sending the same snapshot again changes nothing and announces nothing. The answer does not say whether a snapshot was used, and a snapshot the server ignores looks from outside exactly like "nothing changed". The daily snapshot keeps `apps_at` fresh, which is what lets the dashboard notice when snapshots stop arriving.

### What the phone gets back

When a block was stored, the answer has one more field:

```json
"curation": {
  "clearing": false,
  "marks": { "com.whatsapp": "may_notify", "com.example.game": "silent", "dev.mamatracker.app": "may_notify" }
}
```

Rules the phone must follow:

1. **While `clearing` is `false`, clear nothing.** Report and count only.
2. While `clearing` is `true`, clear the notifications of: every app marked `silent`; and every app that someone installed (not `system`) that has no mark. Never clear those of: an app marked `may_notify`; an app that came with the phone and has no mark; Seguiment itself.
3. The marks may name an app that is not on the phone. Ignore those: the server keeps answering a mark for a while after an app has left, so that an app missing from one snapshot does not lose its mark.
4. **If the answer has no `curation` field, keep the last switch and marks received.** It means the block was skipped or could not be stored, not that the marks are gone.
5. A mark or a change of the switch reaches the phone at its next full check-in: up to an hour in normal mode.

## 2. What the server does with it

- **First snapshot:** recorded as the baseline. Nothing is announced.
- **Later snapshots:** an app that someone installed, that has no mark, and that is new or was installed anew, is announced. "Installed anew" means its install time differs from the one stored; when either time is unknown, it means the app has come back after being gone for more than a day. An announcement is one Telegram message, and one `stray` row in `alerts` that records it. That row is stored already closed. At most five announcements per snapshot; the rest are recorded as strays without a message.
- **The installer** is stored with the app, and the announcement says it in one line: installed through the Play Store, from a file on the phone (the system's own installer), by another named package, or with no installer on record. The line states the installer of record and judges nothing: an app from the Play Store is announced like any other. When the phone did not report an installer, the message has no such line. A changed installer alone announces nothing; the dashboard shows the latest one, which after an update through another installer is no longer the one the announcement named. A snapshot that does not report an installer keeps the one stored, unless the install time has changed: the app was then installed anew, and the installer it had before is dropped.
- **An app missing from a snapshot** is marked removed. Nothing is sent. If it comes back with the same install time it was only being updated, and it is not announced again. Its row and its mark are deleted 30 days after it left.
- **`dnd_on: false`** opens a `dnd_off` alert and one message, but only once Do Not Disturb has been reported on at least once. **`notification_access: false`** does the same with `notification_access_lost`. Both close without a message when the state is reported good again.
- **Counts** older than 30 days are deleted nightly.

## 3. The dashboard

### What it may read (admins only)

| Source | Columns |
|---|---|
| `apps` | `device_id`, `package`, `label`, `system`, `installed_at`, `installer`, `first_seen_at`, `last_seen_at`, `removed_at`, `mark`, `marked_at`, `marked_by` |
| `notification_counts` | `device_id`, `package`, `day`, `count` |
| `devices` (name the columns; `select *` is refused) | the v1 columns, plus `curation_at`, `apps_at`, `dnd_on`, `dnd_seen_on_at`, `notification_access`, `notification_access_seen_at`, `clearing` |
| `alerts` | the v1 columns, plus `subject` (the package of a `stray` alert) |

How to read them:

- An app is **installed** when `removed_at` is null.
- An installed app is a **stray** when `system` is false and `mark` is null. Seguiment's own row (`dev.mamatracker.app`) is never one.
- An installed app that came with the phone (`system` true) with no mark is **left alone**.
- `installer` is a package name, the empty string when the system names no installer, or null when the phone has not reported it. A backend one update behind has no such column; the dashboard then reads the list without it.
- `apps_at` null means the phone has sent no snapshot yet. `curation_at` is the last time any block was stored.
- `dnd_on` and `notification_access` are null until the phone reports them.
- `alerts.kind` has three new values, and each needs a label. `notification_access_lost` and `dnd_off` behave like the v1 condition kinds: open until the state is good again; their rows hold no position and no battery level. A `stray` row is always closed, so it shows in the alerts log and never among the open alerts. **Which apps are strays now is read from `apps`, not from `alerts`.**

### What it may call (admins only)

| Function | Arguments | Returns |
|---|---|---|
| `set_app_mark` | `p_device_id`, `p_package`, `p_mark` (`"may_notify"`, `"silent"` or `null`) | `true`, or `false` if the phone never reported that app. Error `22023` for an unknown mark, for Seguiment's own package, which cannot be marked, and for a change that would leave no app that someone installed marked "may notify" while clearing is on. |
| `set_clearing` | `p_device_id`, `p_on` | `true`, or `false` for an unknown device. Error `22023` when switching on while no app that someone installed is marked "may notify". Seguiment itself and apps that came with the phone do not count. |

Both answer error `42501` to anyone who is not an admin.

What the dashboard must make plain to the admin:

- **When curation has gone quiet.** If the phone's last check-in (`last_ingest_at`) is more than three hours newer than `curation_at`, the phone is checking in but reporting nothing about curation. `dnd_on`, `notification_access` and the app list are then the last ones reported, not the current ones, and no Telegram message says so. Show a warning: this is the only place where that silence can be noticed. The warning is left out while an SOS or a phone-silent alert is open: curation is skipped while an SOS is being sent again, and a silent phone has its own alert.
- **When the app list has stopped arriving.** If `curation_at` is more than two days newer than `apps_at`, or curation arrives and `apps_at` is still empty, the phone's snapshots are not being sent or are being ignored. Show a warning: without one, a broken app list looks like "no new apps".
- Whether clearing is on. While it is off, the phone clears nothing, whatever the marks say.
- That a mark or the switch takes effect at the phone's next check-in, up to an hour later.
- That marking a new app "may notify" has its full effect only once the app is also allowed through Do Not Disturb on the phone itself: the backend cannot change that list.

## 4. Order of deployment

Backend first (both `ingest` and `watchdog`, as `docs/deployment/backend.md` section 11 describes), then the dashboard, then the phone. Version 1.0.1 of the phone app sends no `curation` block and is unaffected by the backend change. Version 1.1.0 is the first that sends one. Version 1.2.0 adds `apps[].installer`; a backend that does not know the field ignores it, and takes it from the daily snapshot once it has been updated (`docs/deployment/backend.md`, section 12).

## 5. The phone app

What the phone app does where the rules above leave a choice, from version 1.1.0 on; what version 1.2.0 added says so. After it is installed, an admin gives it notification access by hand (row 11 of its setup checklist); until then it reports the apps and Do Not Disturb, and counts and clears nothing.

- **How often it sends a block.** One with every upload cycle that sends anything besides an SOS: in normal mode once an hour, in live mode once a minute. A cycle that has more locations to send than fit in one request sends the block with the first of them only. This is how the app reads rule 1 of section 1.
- **Which apps it reports.** Every app that someone installed, and each app that came with the phone and has an icon in the launcher. An app that came with the phone and has no icon (a system service) is not in the list and cannot be marked. A later version may report more of the apps that came with the phone, which announces nothing; it must never report fewer or more of the apps that someone installed (section 1, rule 2).
- **Where an app came from** (from version 1.2.0). For each app it asks the system for the installer of record and sends its package name, or the empty string when the system names none. An installer it cannot read, or whose name the server would not take, is left out for that app; the app stays in the list.
- **Seeing the apps.** It holds Android's `QUERY_ALL_PACKAGES` permission. Without it Android would hand over a short list that still contains Seguiment, and the server would take that for the whole phone.
- **When it sends the list.** When an app has come or gone, or an install time or an installer has changed, and every 20 hours whatever happened. The first list after an update to version 1.2.0 therefore goes at once and carries the installer of every app already on the phone. It looks at the installed apps at most every 15 minutes, and at once when an app is installed while its tracking service is running. A list the server did not answer goes again at the next look; a list whose request never came back (no network, for example) goes again with the next check-in, three times at most. A list the server would ignore (Seguiment missing from it, more than 2000 apps, or a package name outside the pattern of section 1) is not sent at all: the answer would not say that it was ignored, and the app would count it as delivered. The setup checklist says why instead. It spends at most two seconds reading the apps' names; on a slow day the apps left over are sent without one and show under their package until the next list.
- **What it counts.** Each time an app asks for attention: a new notification, or a change to a showing one that may sound again. Not counted: an ongoing notification (a download, a call in progress, a music player), the summary line of a group, and a silent change. A notification is counted before it is cleared. Notifications of apps that are not in the list are counted and sent too; the dashboard shows only the apps in the list.
- **What it clears.** What section 1 says, and never an ongoing notification: Android does not let it. When the switch or a mark changes, what is already showing is judged again.
- **Do Not Disturb.** "On" means any setting other than "all notifications get through". The app switches it back on only when an admin has ticked "Keep it on" on row 12 of its setup checklist, a box that can be ticked only while Do Not Disturb is on. Having seen it on decides nothing: a schedule or one tap by accident must not leave the phone silent for good. With the box ticked it asks for it back whenever it finds it off, the moment it is switched off and at every check-in, and sends `dnd_on: false` only when it is still off half a second after asking. With the box unticked it reports what it finds, and the server tells the admins once it has been reported on before. To leave it off for a while, untick the box. Without notification access the app cannot ask.
- **Do Not Disturb from Android 15 on.** There the app never asks for it back, and the checklist has no box. An app built for Android 15 cannot switch the phone's own Do Not Disturb on: Android switches on a separate rule named after the app, a copy of the exceptions as they were on that day. That rule does not follow later changes to the exceptions set by hand, and it stays on after notification access is taken away. So the app reports the state as it is and leaves the switching to a person.
- **Notification access.** `true` when access is given and Android has connected the listener. `false` when access has been taken away, or when Android has left the listener unconnected for ten minutes; the app asks to be connected again at every check-in. In between, the state is not reported.
- **What its setup checklist shows.** Under row 11: whether the listener is running, the switch and the number of marks last received, when the server last answered a block since the app started, and the last thing about curation that did not work, with its time: a block that could not be built or was not built in time, an answer that could not be applied, a list that was not sent. Of a failure it keeps the kind only, never an exception's message; of a list that was not sent, also the first package name the server would refuse. This stays on the phone: it is not sent and not logged. Rows 11 and 12 and these lines are read again every second while the checklist is in front.
- **What a notification says** is never read, stored or sent. The app looks at which app posted it and at four flags: ongoing, group summary, clearable, alert only once.
