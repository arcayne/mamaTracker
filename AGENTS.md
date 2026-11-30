# AGENTS.md

Guidance for coding agents (and people) working in this repository.

## What this is

A self-hosted location tracker for one Android phone with an SOS button: a Kotlin app (`android/`), a Supabase backend (`supabase/`), a React web page for the admins (`dashboard/`) and admin scripts (`scripts/`). The design is in `docs/superpowers/specs/2026-11-09-mamatracker-v1-design.md`. Read it before changing behaviour: code comments cite its sections ("spec 5.4").

## This repository is public: keep personal data out

This is the first rule and it overrides convenience.

- **No personal details** of anyone: no real names, email addresses, phone numbers, home or other addresses, photos or screenshots of a real map or phone.
- **No health information**, and nothing about why someone is being tracked. The documentation describes what the software does, not anyone's circumstances. Do not add a use case.
- **No real location data**: no coordinates, map links, location logs or database exports. Tests use made-up values.
- **No data read from a real phone**: no logs, app lists, settings dumps, serial numbers, build fingerprints or usage times.
- **No infrastructure identities**: no project references or URLs of a live backend, no Firebase project or app IDs, no chat IDs, no hosted page address. Use placeholders such as `YOUR-PROJECT-REF`.
- **No machine paths** such as `/Users/<name>/...`. Write paths relative to the repository root.
- **No secrets**, ever: keys, tokens, passwords, `google-services.json`, keystores, `.env` files.

This applies to code, comments, tests, docs, commit messages, branch names and pull request text. If a task needs any of the above, keep it in a git-ignored place and say so; do not commit it.

Git-ignored working areas that stay on the maintainer's machine:

- `docs/superpowers/plans/`: implementation plans. They hold local paths and project IDs.
- `docs/superpowers/gates/`: test records and logs from a real phone.
- `android/local.properties`, `android/app/google-services.json`, `android/keystore.properties`, `.env*` (except `*.example`), `.public-check.local`.

Before committing, read your diff for the items above. Never use `git add -A` or `git add .`: stage files by name.

A check enforces part of this. `scripts/check-public.sh` refuses machine paths, private email addresses, addresses of a live backend and keys, plus every word listed in the git-ignored file `.public-check.local` (the maintainer's private list: names, project references and other words that must never appear). The hooks in `.githooks/` run it on every commit, commit message and push. Switch them on once per clone with `git config core.hooksPath .githooks`. Never bypass it with `--no-verify`, and never copy words from `.public-check.local` into a tracked file: if the check stops you, take the content out.

## Secrets

- The Supabase service key, the Telegram bot token, the push credentials and the cron secret exist only as Edge Function secrets or in Supabase Vault. They are never in the app or in the web page's bundle.
- Never print, `cat` or open a secret file or a device token. Check such values by shape only (length, prefix).
- A device token is typed by a person straight into the phone. It must not appear in a chat, a log or a commit.
- Do not run `supabase config push`.

## The screen the tracked person sees

- It is fixed and minimal: a status line, the SOS button, the call buttons. It never shows progress, errors or delivery state (spec 5.5 and 5.6).
- All of its text is in Catalan, in `android/app/src/main/res/values/strings.xml`, and addresses her as "tu".
- Do not change that text or add to that screen without the maintainer's sign-off.
- Everything for the admins (setup checklist, web page, Telegram messages) is in English.

## Layout

| Path | Contents |
| --- | --- |
| `android/app/src/main/java/dev/mamatracker/app/core/` | Pure Kotlin logic, tested on the JVM: mode rules, queue, uploader, tick, wire format. Most changes belong here. |
| `android/app/src/main/java/dev/mamatracker/app/platform/` | Android pieces: preferences, Keystore token store, HTTP, fused location, alarms. |
| `android/app/src/main/java/dev/mamatracker/app/` | Service, receivers, worker, notification listener, object graph. `ui/` holds the two activities. |
| `supabase/migrations/` | Schema, access rules, SQL functions, cron. |
| `supabase/functions/` | `ingest`, `set-mode`, `watchdog`, shared code in `_shared/`, tests in `tests/`. |
| `dashboard/src/` | The admins' web page. |
| `docs/deployment/` | Step-by-step guides for deploying the backend and the web page. |
| `docs/device-notes.md` | What a real OnePlus phone does to background apps. |

The wire contract between phone and backend is `supabase/functions/_shared/validate.ts`. `android/.../core/Wire.kt` must match it. The phone's constants in `core/Config.kt` have a backend copy in `_shared/constants.ts`. The curation part of a check-in is validated in `supabase/functions/_shared/curation.ts` and described in `docs/curation/contract.md`.

## Commands

Android, from `android/`:

```bash
./gradlew --console=plain testDebugUnitTest
./gradlew --console=plain assembleDebug
```

Unit tests need no backend. Building an app needs `mamatracker.ingestUrl` in `android/local.properties`; the build fails with instructions if it is missing.

Web page, from `dashboard/`:

```bash
npm test
npm run build
```

Backend, from the repository root, with a local Supabase running (`supabase start`):

```bash
deno task test
```

## Working rules

- Write the test first. Logic goes in `core/` so it can be tested on the JVM; check that a new test fails when the code it guards is wrong.
- Think about a phone in deep sleep: every background job needs a wake lock with a timeout, released on every path, and nothing may assume the network is there.
- An SOS press must never be lost and must never wait behind other uploads (spec 5.4 and 5.5).
- Silence must never look like "all fine": when something cannot work, the backend's alerts must be able to notice.
- Use `adb` on a real phone only when the maintainer asks, and keep its output out of the repository.
- Commit messages follow Conventional Commits (`feat(android): ...`, `fix(backend): ...`). Commit or push only when asked.
- Releases are tags of the form `vX.Y.Z` matching `versionName` in `android/app/build.gradle.kts`. Raise `versionCode` with every build that goes onto a phone.
