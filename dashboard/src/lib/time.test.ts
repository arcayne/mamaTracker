import { expect, test } from "vitest";
import { ageText, countdownText, DAY, dayBounds, HOUR, MIN, todayLocal } from "./time";

const NOW = Date.parse("2026-11-09T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

test("ageText counts minutes, then hours and minutes, then days", () => {
  expect(ageText(null, NOW)).toBe("never");
  expect(ageText(ago(20_000), NOW)).toBe("just now");
  expect(ageText(ago(MIN), NOW)).toBe("1 min ago");
  expect(ageText(ago(12 * MIN + 59_000), NOW)).toBe("12 min ago");
  expect(ageText(ago(HOUR), NOW)).toBe("1 h ago");
  expect(ageText(ago(3 * HOUR + 5 * MIN), NOW)).toBe("3 h 5 min ago");
  expect(ageText(ago(DAY), NOW)).toBe("1 day ago");
  expect(ageText(ago(3 * DAY + 5 * HOUR), NOW)).toBe("3 days ago");
});

test("ageText never shows a negative age when the laptop clock is behind", () => {
  expect(ageText(new Date(NOW + 5 * MIN).toISOString(), NOW)).toBe("just now");
});

test("countdownText shows minutes and two-digit seconds", () => {
  expect(countdownText(1745)).toBe("29:05");
  expect(countdownText(59)).toBe("0:59");
  expect(countdownText(0)).toBe("0:00");
  expect(countdownText(-3)).toBe("0:00");
  expect(countdownText(3600)).toBe("60:00");
});

// The test script sets TZ=Europe/Madrid.
test("todayLocal is the viewer's date, not the UTC date", () => {
  expect(todayLocal(Date.parse("2026-11-09T23:30:00.000Z"))).toBe("2026-11-10");
  expect(todayLocal(Date.parse("2026-07-01T21:59:00.000Z"))).toBe("2026-07-01");
});

test("dayBounds runs from local midnight to the next local midnight", () => {
  expect(dayBounds("2026-11-09")).toEqual({
    from: "2026-11-08T23:00:00.000Z",
    to: "2026-11-09T23:00:00.000Z",
  });
  expect(dayBounds("2026-07-01")).toEqual({
    from: "2026-06-30T22:00:00.000Z",
    to: "2026-07-01T22:00:00.000Z",
  });
});

test("dayBounds covers 25 hours on the day the clocks go back", () => {
  const { from, to } = dayBounds("2026-10-25");
  expect(Date.parse(to) - Date.parse(from)).toBe(25 * HOUR);
});
