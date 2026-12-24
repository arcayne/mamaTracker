import { expect, test } from "vitest";
import { alert, app, at, curation, device, home, NOW } from "../test/fakes";
import {
  alertLabel, appListGap, applyModeResult, curationQuiet, groupApps, installerText, isCurationKind,
  isLive, isStray, keepCuration, pollIntervalMs, remainingSeconds, waitingForPhone, watchdogStopped,
} from "./state";
import { DAY, HOUR, MIN } from "./time";

/** A live session started 2 minutes ago with 28 minutes left. */
const LIVE = { mode: "live", live_until: at(28 * MIN), live_started_at: at(-2 * MIN) } as const;

test("isLive follows live_until, not the mode column alone", () => {
  expect(isLive(device(), NOW)).toBe(false);
  expect(isLive(device(LIVE), NOW)).toBe(true);
  // The row can lag up to 5 minutes behind an expiry (spec section 7).
  expect(isLive(device({ ...LIVE, live_until: at(-1000) }), NOW)).toBe(false);
  expect(isLive(device({ ...LIVE, live_until: at(0) }), NOW)).toBe(false);
  expect(isLive(device({ mode: "live", live_until: null }), NOW)).toBe(false);
});

test("remainingSeconds counts down to live_until and stops at zero", () => {
  expect(remainingSeconds(device(LIVE), NOW)).toBe(28 * 60);
  expect(remainingSeconds(device(LIVE), NOW + 500)).toBe(28 * 60 - 1);
  expect(remainingSeconds(device({ ...LIVE, live_until: at(-MIN) }), NOW)).toBe(0);
  expect(remainingSeconds(device(), NOW)).toBe(0);
});

test("waitingForPhone lasts until the phone reports live after this session began", () => {
  // Live on the server, the phone has not checked in since Start.
  expect(waitingForPhone(device(LIVE), NOW)).toBe(true);
  // It checked in after Start but still says normal.
  expect(waitingForPhone(device({ ...LIVE, last_ingest_at: at(-MIN) }), NOW)).toBe(true);
  // A "live" report left over from an earlier session does not count.
  expect(
    waitingForPhone(device({ ...LIVE, reported_mode: "live", last_ingest_at: at(-5 * MIN) }), NOW),
  ).toBe(true);
  // It reported live after Start: no longer waiting.
  expect(
    waitingForPhone(device({ ...LIVE, reported_mode: "live", last_ingest_at: at(-MIN) }), NOW),
  ).toBe(false);
  // A check-in at the very moment of Start counts.
  expect(
    waitingForPhone(device({ ...LIVE, reported_mode: "live", last_ingest_at: at(-2 * MIN) }), NOW),
  ).toBe(false);
  // Not live at all: nothing to wait for.
  expect(waitingForPhone(device(), NOW)).toBe(false);
  // A phone that has never connected.
  expect(waitingForPhone(device({ ...LIVE, last_ingest_at: null }), NOW)).toBe(true);
});

test("watchdogStopped is true with no run yet or none for over 15 minutes", () => {
  expect(watchdogStopped(null, NOW)).toBe(true);
  expect(watchdogStopped(at(-15 * MIN), NOW)).toBe(false);
  expect(watchdogStopped(at(-15 * MIN - 1), NOW)).toBe(true);
  expect(watchdogStopped(at(-4 * MIN), NOW)).toBe(false);
});

test("pollIntervalMs is 10 seconds while live and 30 otherwise", () => {
  expect(pollIntervalMs(device(LIVE), NOW)).toBe(10_000);
  expect(pollIntervalMs(device(), NOW)).toBe(30_000);
  expect(pollIntervalMs(null, NOW)).toBe(30_000);
});

test("every alert kind has a plain label", () => {
  expect(alertLabel("sos")).toBe("SOS");
  expect(alertLabel("silent")).toBe("Phone silent");
  expect(alertLabel("stale_location")).toBe("Location is old");
  expect(alertLabel("location_off")).toBe("Location switched off");
  expect(alertLabel("permission_lost")).toBe("Location permission lost");
  expect(alertLabel("battery_low")).toBe("Battery low");
  expect(alertLabel("stray")).toBe("New app installed");
  expect(alertLabel("notification_access_lost")).toBe("Notification access lost");
  expect(alertLabel("dnd_off")).toBe("Do Not Disturb is off");
});

test("applyModeResult shows the server's answer on the row that is on screen", () => {
  // Start: live at once, and not yet confirmed by the phone.
  const started = applyModeResult(device(), { mode: "live", live_until: at(30 * MIN), push: "sent" });
  expect([isLive(started, NOW), waitingForPhone(started, NOW)]).toEqual([true, true]);
  // Stop.
  const stopped = applyModeResult(device(LIVE), { mode: "normal", live_until: null, push: "sent" });
  expect([isLive(stopped, NOW), stopped.live_started_at]).toEqual([false, null]);
  // Extending keeps the start of the session, so a confirmed phone stays confirmed.
  const confirmed = device({ ...LIVE, reported_mode: "live", last_ingest_at: at(-MIN) });
  const longer = applyModeResult(confirmed, { mode: "live", live_until: at(58 * MIN), push: "sent" });
  expect([remainingSeconds(longer, NOW), waitingForPhone(longer, NOW)]).toEqual([58 * 60, false]);
});

test("a stray is an app that someone installed and nobody has marked", () => {
  expect(isStray(app())).toBe(true);
  expect(isStray(app({ mark: "silent" }))).toBe(false);
  expect(isStray(app({ mark: "may_notify" }))).toBe(false);
  expect(isStray(app({ system: true }))).toBe(false);
  // Seguiment's own row has no mark and was installed by someone, but it is never a stray.
  expect(isStray(app({ package: "dev.mamatracker.app" }))).toBe(false);
});

test("the three curation kinds are told from the tracking ones", () => {
  expect(["stray", "notification_access_lost", "dnd_off"].map((k) => isCurationKind(k as never)))
    .toEqual([true, true, true]);
  expect(["sos", "silent", "stale_location", "location_off", "permission_lost", "battery_low"]
    .map((k) => isCurationKind(k as never))).toEqual([false, false, false, false, false, false]);
});

test("a kind this build does not know is shown by its name and breaks nothing", () => {
  // A newer backend can open an alert of a kind added after this page was built.
  expect(alertLabel("future_kind" as never)).toBe("future_kind");
  expect(isCurationKind("future_kind" as never)).toBe(false);
});

test("curation is quiet when the phone checked in more than 3 hours after its last curation block", () => {
  const quiet = (curationAt: string | null, lastIngestAt: string | null, kinds: string[] = []) =>
    curationQuiet(
      curation({ curation_at: curationAt }),
      lastIngestAt,
      kinds.map((kind) => alert({ kind: kind as never })),
    );
  expect(quiet(at(-5 * MIN), at(-5 * MIN))).toBe(false);
  expect(quiet(at(-4 * HOUR), at(-HOUR))).toBe(false); // exactly 3 hours apart
  expect(quiet(at(-4 * HOUR), at(-HOUR + MIN))).toBe(true);
  // Never reported: curation is not set up, which is not the same as gone quiet.
  expect(quiet(null, at(-MIN))).toBe(false);
  // The phone has never checked in.
  expect(quiet(at(-4 * HOUR), null)).toBe(false);
  // A phone that fell silent right after its last block is not quiet about curation.
  expect(quiet(at(-2 * DAY), at(-2 * DAY))).toBe(false);
  // Curation is skipped while an SOS is being sent again; a silent phone has its own alert.
  expect(quiet(at(-4 * HOUR), at(-MIN), ["sos"])).toBe(false);
  expect(quiet(at(-4 * HOUR), at(-MIN), ["silent"])).toBe(false);
  expect(quiet(at(-4 * HOUR), at(-MIN), ["location_off"])).toBe(true);
});

test("the app list is missing when curation arrives and the list does not", () => {
  const gap = (appsAt: string | null, curationAt: string | null) =>
    appListGap(curation({ apps_at: appsAt, curation_at: curationAt }));
  expect(gap(at(-HOUR), at(-5 * MIN))).toBe(null);
  expect(gap(at(-2 * DAY), at(0))).toBe(null); // exactly 2 days apart
  expect(gap(at(-2 * DAY - MIN), at(0))).toBe("stopped");
  // Curation arrives and no list ever has: every list may be getting refused.
  expect(gap(null, at(0))).toBe("never");
  // No curation at all: it is not set up, so nothing is missing yet.
  expect(gap(null, null)).toBe(null);
  expect(gap(at(-3 * DAY), null)).toBe(null);
});

test("apps fall into strays, her apps and those that came with the phone, noisiest first", () => {
  const groups = groupApps({
    apps: [
      app({ package: "dev.mamatracker.app", label: "Seguiment" }),
      app({ package: "com.example.cards", label: "Cards", mark: "silent" }),
      app({ package: "com.whatsapp", label: "WhatsApp", mark: "may_notify" }),
      app({ package: "com.example.game", label: "Candy Game" }),
      app({ package: "com.example.quiz", label: "Quiz" }),
      app({ package: "com.example.atlas", label: "Atlas" }),
      app({ package: "com.android.clock", label: "Clock", system: true }),
      app({ package: "com.vendor.store", label: "Store", system: true, mark: "silent" }),
    ],
    counts: { "com.example.quiz": 40, "com.example.game": 3, "com.whatsapp": 12, "com.vendor.store": 9 },
  });
  const names = (list: { label: string }[]) => list.map((a) => a.label);
  // By count, then by name: Atlas has none.
  expect(names(groups.strays)).toEqual(["Quiz", "Candy Game", "Atlas"]);
  expect(names(groups.hers)).toEqual(["WhatsApp", "Cards", "Seguiment"]);
  expect(names(groups.system)).toEqual(["Store", "Clock"]);
});

test("a curation read that failed in passing keeps the curation state already on screen", () => {
  const shown = home({ curation: curation({ clearing: true }) });
  const failed = home({ curation: null, curationFailed: true, telegramBroken: true });
  // The rest of the load is taken as it came; only the curation part is kept.
  expect(keepCuration(failed, shown))
    .toEqual({ ...failed, curation: curation({ clearing: true }) });
  // Nothing on screen yet, or another device's state: there is nothing to keep.
  expect(keepCuration(failed, null).curation).toBe(null);
  expect(keepCuration(failed, home({ device: device({ id: "d2" }) })).curation).toBe(null);
  expect(keepCuration(home({ device: null, curation: null, curationFailed: true }), shown).curation)
    .toBe(null);
});

test("a curation read that worked, or a backend without curation, replaces what was on screen", () => {
  const shown = home({ curation: curation({ clearing: true }) });
  const fresh = home({ curation: curation({ clearing: false }) });
  expect(keepCuration(fresh, shown)).toBe(fresh);
  const without = home({ curation: null });
  expect(keepCuration(without, shown)).toBe(without);
});

test("where an app came from, in the words of the Apps tab", () => {
  expect(installerText("com.android.vending")).toBe("Installer: Play Store");
  expect(installerText("com.google.android.packageinstaller")).toBe("Installer: Android's own, from a file");
  expect(installerText("com.android.packageinstaller")).toBe("Installer: Android's own, from a file");
  expect(installerText("com.example.store")).toBe("Installer: com.example.store");
  // The empty string is the phone saying that Android names no installer.
  expect(installerText("")).toBe("No installer on record");
  // Not reported by the phone, or a backend that does not have the column: nothing is said.
  expect(installerText(null)).toBeNull();
  expect(installerText(undefined)).toBeNull();
});
