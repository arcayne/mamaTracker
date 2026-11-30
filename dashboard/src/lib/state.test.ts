import { expect, test } from "vitest";
import { at, device, NOW } from "../test/fakes";
import {
  alertLabel, applyModeResult, isLive, pollIntervalMs, remainingSeconds, waitingForPhone,
  watchdogStopped,
} from "./state";
import { MIN } from "./time";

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
