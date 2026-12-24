# mamaTracker

A small, self-hosted location tracker for one Android phone, with an SOS button.

The phone reports where it is about once an hour, more often when its battery is low. A few people you choose (the "admins") see it on a private web page and get alerts in a Telegram group. The person carrying the phone knows about the tracking and agrees to it: the app shows a permanent notification and never hides.

It was built to run on one phone for one family. Everything is yours to host: there is no shared server, no account with us, and no data leaves the services you set up.

## What it does

- **Hourly location.** One location an hour, or one every 15 minutes while the battery is at 20% or less and not charging, in the background, through deep sleep. After a restart it starts again by itself, at the first unlock if the phone has a screen lock.
- **Live mode.** An admin can switch to one location a minute from the web page. It turns itself off after 30 minutes.
- **SOS button.** Holding the button for 1.5 seconds alerts the admins on Telegram with the phone's position and turns live mode on.
- **Call buttons.** One or two large buttons on the phone's screen that call a family contact.
- **Alerts when tracking stops.** The admins are told if the phone has been silent for 2 hours, or for 5 minutes after it said it was switching off, if its location is older than 3 hours, if location is switched off, or if the permission is lost. They are also told when its battery reads 10% or less and the phone does not report that it is charging. Silence never looks like "all fine".
- **Location history.** The web page shows each day's locations on a map. Locations are deleted after 30 days.

The screen on the phone is deliberately plain: a status line, the SOS button and the call buttons. It always looks the same and never shows progress or errors. Its text is in Catalan (see [strings.xml](android/app/src/main/res/values/strings.xml) to change it). The admin side is in English.

## How it is put together

| Folder | What is in it |
| --- | --- |
| [android/](android/) | The phone app. Kotlin, one module, Android 12 or newer, installed by hand (not on Google Play). |
| [supabase/](supabase/) | The backend: Postgres tables with row-level security, and three Edge Functions (`ingest`, `set-mode`, `watchdog`). |
| [dashboard/](dashboard/) | The admins' web page. React, Vite and Leaflet, hosted as a static site. |
| [scripts/](scripts/) | Admin scripts: create the device and its token, test the Telegram bot. |
| [spike/](spike/) | A throwaway test app used to prove the design overnight on a real phone before the app was built. |
| [docs/](docs/) | The [design](docs/superpowers/specs/2026-11-09-mamatracker-v1-design.md), the deployment guides and [notes on OnePlus phones](docs/device-notes.md). |

The phone talks to one address only, the `ingest` function, and proves who it is with a device token typed in once at setup. The app holds no Supabase key at all. The web page holds only the public "anon" key, which can read nothing without an admin's sign-in. The service key, the Telegram token and the push credential live only on the backend.

## Status

Version 1.0.1, the first published version. An earlier build that was never published runs on one phone, a OnePlus 9 Pro on Android 14. Version 1.0.1 adds fixes from a code review to that build and has not yet run on a phone. Other phones should work but have not been tried, and phone makers differ a lot in how they treat background apps: read [docs/device-notes.md](docs/device-notes.md) before trusting it on yours.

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
   5. Open the app and go through the setup checklist it shows. After setup, hold the status line for 5 seconds to open the checklist again.

## Run the tests

```bash
cd android && ./gradlew testDebugUnitTest
```

```bash
cd dashboard && npm ci && npm test
```

```bash
deno task test
```

The Android unit tests need no backend and no phone. The backend tests need a local Supabase (`supabase start`) and a git-ignored `supabase/.env.test` file with `API_URL`, `ANON_KEY`, `SERVICE_ROLE_KEY` and `DB_URL`, all taken from the output of `supabase status`.

## Privacy

- Track only someone who knows and agrees. The app is built so that it cannot be hidden.
- Location history is deleted after 30 days, on the server and in the phone's own queue.
- Only accounts you mark as admins can read anything, and sign-up is closed.
- This repository holds no personal data, and contributions must keep it that way: see [AGENTS.md](AGENTS.md). After cloning, switch on the check that enforces it: `git config core.hooksPath .githooks`.

## Licence

[MIT](LICENSE).
