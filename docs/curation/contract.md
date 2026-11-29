# Curation contract

What the backend expects from the phone and offers the dashboard for curation: keeping a phone to the few apps its owner uses, and quiet. The v1 contract of `ingest` (v1 spec, section 6.4) is unchanged; this page describes what is added to it.

## 1. The phone's check-in

### What the phone sends

A full check-in (one that has a `status` object) may carry one more top-level field:

```json
"curation": {
  "apps": [
    { "package": "dev.mamatracker.app", "label": "Seguiment", "system": false, "installed_at": "2026-11-29T10:00:00Z" },
    { "package": "com.whatsapp", "label": "WhatsApp", "system": false, "installed_at": "2025-03-02T18:21:07Z" }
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
| `apps` | A **full** snapshot of the apps the phone reports, or absent when nothing changed. It must include Seguiment's own package; a snapshot without it is ignored. At most 2000 apps. One app with a bad package name or a `system` that is not a boolean makes the server ignore the whole snapshot. |
| `apps[].package` | Letters, digits, `_` and `.`, starting with a letter, at most 255 characters. |
| `apps[].label` | The app's name on the phone. The server keeps the first 100 characters and repairs what it cannot store. Blank or missing becomes the package. |
| `apps[].system` | `true` for an app that came with the phone. Such an app is never a stray. |
| `apps[].installed_at` | The time the app was first installed, as the system reports it (it does not change when the app is updated). ISO 8601 with a zone and seconds, or `null`. The server uses it to tell a new install from an update, so send it whenever the system gives it, and send the same value every time. A `null` keeps the time the server already has. |
| `notification_counts` | Running totals: for each app and each of the phone's local days, how many notifications it has posted so far that day. Resend today's and yesterday's totals with every block; the server keeps the larger value. A flawed row is dropped alone. Days more than 40 back or 2 ahead are dropped. A count may be at most 1,000,000, and only the first 5000 rows of a request are read. |
| `dnd_on` | `true`, `false`, or `null` when unknown. Send `false` only after an attempt to switch Do Not Disturb back on has failed or is not possible. |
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
- **An app missing from a snapshot** is marked removed. Nothing is sent. If it comes back with the same install time it was only being updated, and it is not announced again. Its row and its mark are deleted 30 days after it left.
- **`dnd_on: false`** opens a `dnd_off` alert and one message, but only once Do Not Disturb has been reported on at least once. **`notification_access: false`** does the same with `notification_access_lost`. Both close without a message when the state is reported good again.
- **Counts** older than 30 days are deleted nightly.

## 3. The dashboard

### What it may read (admins only)

| Source | Columns |
|---|---|
| `apps` | `device_id`, `package`, `label`, `system`, `installed_at`, `first_seen_at`, `last_seen_at`, `removed_at`, `mark`, `marked_at`, `marked_by` |
| `notification_counts` | `device_id`, `package`, `day`, `count` |
| `devices` (name the columns; `select *` is refused) | the v1 columns, plus `curation_at`, `apps_at`, `dnd_on`, `dnd_seen_on_at`, `notification_access`, `notification_access_seen_at`, `clearing` |
| `alerts` | the v1 columns, plus `subject` (the package of a `stray` alert) |

How to read them:

- An app is **installed** when `removed_at` is null.
- An installed app is a **stray** when `system` is false and `mark` is null. Seguiment's own row (`dev.mamatracker.app`) is never one.
- An installed app that came with the phone (`system` true) with no mark is **left alone**.
- `apps_at` null means the phone has sent no snapshot yet. `curation_at` is the last time any block was stored.
- `dnd_on` and `notification_access` are null until the phone reports them.
- `alerts.kind` has three new values, and each needs a label. `notification_access_lost` and `dnd_off` behave like the v1 condition kinds: open until the state is good again. A `stray` row is always closed, so it shows in the alerts log and never among the open alerts. **Which apps are strays now is read from `apps`, not from `alerts`.**

### What it may call (admins only)

| Function | Arguments | Returns |
|---|---|---|
| `set_app_mark` | `p_device_id`, `p_package`, `p_mark` (`"may_notify"`, `"silent"` or `null`) | `true`, or `false` if the phone never reported that app. Error `22023` for an unknown mark, and for a change that would leave no app that someone installed marked "may notify" while clearing is on. |
| `set_clearing` | `p_device_id`, `p_on` | `true`, or `false` for an unknown device. Error `22023` when switching on while no app that someone installed is marked "may notify". Seguiment itself and apps that came with the phone do not count. |

Both answer error `42501` to anyone who is not an admin.

What the dashboard must make plain to the admin:

- **When curation has gone quiet.** If the phone's last check-in (`last_ingest_at`) is more than three hours newer than `curation_at`, the phone is checking in but reporting nothing about curation. `dnd_on`, `notification_access` and the app list are then the last ones reported, not the current ones, and no Telegram message says so. Show a warning: this is the only place where that silence can be noticed. The warning is left out while an SOS or a phone-silent alert is open: curation is skipped while an SOS is being sent again, and a silent phone has its own alert.
- **When the app list has stopped arriving.** If `curation_at` is more than two days newer than `apps_at`, or curation arrives and `apps_at` is still empty, the phone's snapshots are not being sent or are being ignored. Show a warning: without one, a broken app list looks like "no new apps".
- Whether clearing is on. While it is off, the phone clears nothing, whatever the marks say.
- That a mark or the switch takes effect at the phone's next check-in, up to an hour later.
- That marking a new app "may notify" has its full effect only once the app is also allowed through Do Not Disturb on the phone itself: the backend cannot change that list.

## 4. Order of deployment

Backend first (both `ingest` and `watchdog`, as `docs/deployment/backend.md` section 11 describes), then the dashboard, then the phone. The phone app in use today (1.0.1) sends no `curation` block and is unaffected by the backend change.
