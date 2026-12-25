# mamaTracker

A small, self-hosted location tracker for one Android phone, with an SOS button.

The phone reports where it is about once an hour, more often when its battery is low. A few people you choose (the "admins") see it on a private web page and get alerts in a Telegram group. The person carrying the phone knows about the tracking and agrees to it: the app shows a permanent notification and never hides.

It also helps to keep that phone to the few apps its owner uses, and quiet: it reports which apps are installed, tells the admins when a new one appears, and can clear the notifications of apps the admins have marked as silent. The project calls this curation.

It was built to run on one phone for one family. Everything is yours to host: there is no shared server, no account with us, and no data leaves the services you set up.

## What it does

- **Hourly location.** One location an hour, or one every 15 minutes while the battery is at 20% or less, in the background, through deep sleep. After a restart it starts again by itself, at the first unlock if the phone has a screen lock.
- **Live mode.** An admin can switch to one location a minute from the web page. It turns itself off after 30 minutes.
- **SOS button.** Holding the button for 1.5 seconds alerts the admins on Telegram with the phone's position and turns live mode on.
- **Call buttons.** One or two large buttons on the phone's screen that call a family contact.
- **Alerts when tracking stops.** The admins are told if the phone has been silent for 2 hours, or for 5 minutes after it said it was switching off, if its location is older than 3 hours, if location is switched off, or if the permission is lost. They are also told when its battery reads 10% or less and the phone does not report that it is charging. Silence never looks like "all fine".
- **Location history.** The web page shows each day's locations on a map. Locations are deleted after 30 days.
- **A list of the phone's apps.** The phone reports its apps, those that someone installed and those that came with it and have an icon, and the Apps tab of the web page lists them. The admins are told on Telegram when a new one appears, and whether it was installed through the Play Store, from a file, by another installer, or with no installer on record.
- **A quieter phone.** With notification access, which an admin gives on the phone and can leave off, the app counts how many notifications each app posts per day. On the Apps tab the admins mark each app as one that may notify or as silent. Once they switch clearing on there, the app clears the notifications of silent apps and of apps that someone installed and nobody has marked. It never reads what a notification says.
- **Alerts when curation stops.** The admins are told when Do Not Disturb is found off after it has been on, and when the app loses its notification access. With that access, on Android 14 or older, the app can also switch Do Not Disturb back on, if an admin ticks that box in the setup checklist.

The rules of curation, the last three points, are in [docs/curation/contract.md](docs/curation/contract.md).

The screen on the phone is deliberately plain: a status line, the SOS button and the call buttons. It always looks the same and never shows progress or errors. Curation and the battery alerts add nothing to it. Its text is in Catalan (see [strings.xml](android/app/src/main/res/values/strings.xml) to change it). The admin side is in English.

## How it is put together

| Folder | What is in it |
| --- | --- |
| [android/](android/) | The phone app. Kotlin, one module, Android 12 or newer, installed by hand (not on Google Play). |
| [supabase/](supabase/) | The backend: Postgres tables with row-level security, and three Edge Functions (`ingest`, `set-mode`, `watchdog`). |
| [dashboard/](dashboard/) | The admins' web page. React, Vite and Leaflet, hosted as a static site. |
| [scripts/](scripts/) | Admin scripts: create the device and its token, test the Telegram bot. |
| [spike/](spike/) | A throwaway test app used to prove the design overnight on a real phone before the app was built. |
| [docs/](docs/) | The [design](docs/superpowers/specs/2026-11-09-mamatracker-v1-design.md) of version 1, the [low-battery design](docs/superpowers/specs/2026-12-24-low-battery-design.md), the [curation contract](docs/curation/contract.md), the deployment guides and [notes on OnePlus phones](docs/device-notes.md). |

The phone talks to one address only, the `ingest` function, and proves who it is with a device token typed in once at setup. The app holds no Supabase key at all. The web page holds only the public "anon" key, which can read nothing without an admin's sign-in. The service key, the Telegram token and the push credential live only on the backend.

## Status

Version 1.2.0, the second published version. It runs on one phone, a OnePlus 9 Pro on Android 14, which checks in, sends its positions and reports its apps; new apps are announced on Telegram.

Some of it has run on Android emulators only, not yet on a real phone: the positions every 15 minutes and the "battery low" message at a low battery, the "phone switched off" message, clearing notifications, and switching Do Not Disturb back on. A charger too weak to hold the battery's level has not been tried at all. Section 10 of the [low-battery design](docs/superpowers/specs/2026-12-24-low-battery-design.md) says what was run of the battery rules.

Other phones should work but have not been tried, and phone makers differ a lot in how they treat background apps: read [docs/device-notes.md](docs/device-notes.md) before trusting it on yours.

This is a personal project shared as it is. It comes with no warranty and it is not a medical or emergency device. Do not rely on it as the only way to reach someone.

## Set it up

You need a Supabase project, a Firebase project (for push messages), a Telegram bot, somewhere to host a static page (the guide uses Cloudflare Pages), and a Mac or Linux machine with the Android SDK, a JDK, Deno and Node. Gradle runs on JDK 17 and downloads it if you have a different one.

1. **Backend.** Follow [docs/deployment/backend.md](docs/deployment/backend.md). About an hour.
2. **Web page.** Follow [docs/deployment/dashboard.md](docs/deployment/dashboard.md). About 20 minutes.
3. **Phone app.**
   1. In your Firebase project, add an Android app with the package name `dev.mamatracker.app` and save its `google-services.json` as `android/app/google-services.json`. Git ignores it.
   2. Create `android/local.properties` with the address of your own `ingest` function:
      ```
      mamatracker.ingestUrl=https://YOUR-PROJECT-REF.supabase.co/functions/v1/ingest
      ```
   3. Build and install with the phone connected by USB:
      ```bash
      cd android && ./gradlew installDebug
      ```
   4. Create the device and its token on your own machine, and type the token into the phone. Do not send it through a chat:
      ```bash
      deno task create-device "Phone"
      ```
   5. Open the app and go through the setup checklist it shows. Rows 11 and 12 are for curation and do not hold back Finish: give the app notification access on row 11 if it is to count and clear notifications. After setup, hold the status line for 5 seconds to open the checklist again.

## Update from an older version

Backend first, then the web page, then the phone. An older app keeps working against the updated backend.

1. **Backend.** [docs/deployment/backend.md](docs/deployment/backend.md), section 11 for curation and section 12 for the low battery. Each gives its own order, and section 11 says how to do both in one go.
2. **Web page.** Publish it again: [docs/deployment/dashboard.md](docs/deployment/dashboard.md), section 7.
3. **Phone app.** Build it on the machine that built the one on the phone, so that it is signed with the same key, and install it over the old one with `./gradlew installDebug`. Do not uninstall first: the device token would be lost.

## Run the tests

```bash
cd android && ./gradlew testDebugUnitTest
```

```bash
cd dashboard && npm ci && npm test
```

```bash
deno task test supabase/
```

The Android unit tests need no backend and no phone. The backend tests need a local Supabase (`supabase start`) and a git-ignored `supabase/.env.test` file with `API_URL`, `ANON_KEY`, `SERVICE_ROLE_KEY` and `DB_URL`, all taken from the output of `supabase status`. Give them the `supabase/` path: without it Deno also picks up the web page's tests, which are not written for it.

## Privacy

- Track only someone who knows and agrees, and the same goes for curation. The app is built so that it cannot be hidden.
- Location history is deleted after 30 days, on the server and in the phone's own queue.
- Besides its location, the phone reports which apps are installed on it, whether Do Not Disturb is on and, with notification access, how many notifications each app posts per day. What a notification says is never read, stored or sent. The counts are deleted after 30 days, and an app's entry 30 days after the app has left the phone.
- Only accounts you mark as admins can read anything, and sign-up is closed.
- This repository holds no personal data, and contributions must keep it that way: see [AGENTS.md](AGENTS.md). After cloning, switch on the check that enforces it: `git config core.hooksPath .githooks`.

## Licence

[MIT](LICENSE).
