import { assertEquals } from "jsr:@std/assert@1";
import { MAX_APPS } from "../_shared/constants.ts";
import { parseCuration } from "../_shared/curation.ts";

const NOW = new Date("2026-11-09T12:00:00Z");
const SELF = "dev.mamatracker.app";
const GAME = "com.example.game";

const app = (pkg: string, overrides: Record<string, unknown> = {}) => ({
  package: pkg, label: "Label", system: false, installed_at: "2026-11-01T10:00:00Z", ...overrides,
});
const count = (overrides: Record<string, unknown> = {}) => ({
  package: GAME, day: "2026-11-09", count: 3, ...overrides,
});

Deno.test("anything but an object is no curation block", () => {
  for (const raw of [undefined, null, "nonsense", 7, true, []]) {
    assertEquals(parseCuration(raw, NOW), null);
  }
});

Deno.test("an empty object reports nothing", () => {
  assertEquals(parseCuration({}, NOW), {
    apps: null, notification_counts: [], dnd_on: null, notification_access: null,
  });
});

Deno.test("a valid snapshot is kept, with its times normalised", () => {
  const parsed = parseCuration({ apps: [app(SELF), app(GAME, { system: true })] }, NOW)!;
  assertEquals(parsed.apps, [
    {
      package: SELF, label: "Label", system: false, installed_at: "2026-11-01T10:00:00.000Z",
      installer: null,
    },
    {
      package: GAME, label: "Label", system: true, installed_at: "2026-11-01T10:00:00.000Z",
      installer: null,
    },
  ]);
});

Deno.test("an installer is kept as a package name, or as the empty string for none on record", () => {
  const parsed = parseCuration({
    apps: [
      app(SELF, { installer: "" }),
      app(GAME, { installer: "com.android.vending" }),
      app("com.example.other", { installer: "store" }),
    ],
  }, NOW)!;
  assertEquals(parsed.apps!.map((a) => a.installer), ["", "com.android.vending", "store"]);
});

Deno.test("an installer that cannot be used is not reported, and never refuses the snapshot", () => {
  const odd: unknown[] = [
    undefined, null, 7, true, {}, ["com.android.vending"], " ", "has space.app", "1bad",
    "com.example.", "a".repeat(256),
  ];
  for (const installer of odd) {
    const parsed = parseCuration({ apps: [app(SELF), app(GAME, { installer })] }, NOW)!;
    assertEquals(parsed.apps!.length, 2);
    assertEquals(parsed.apps![1].installer, null);
  }
});

Deno.test("a package name with no dot is valid", () => {
  assertEquals(parseCuration({ apps: [app("android")] }, NOW)!.apps!.length, 1);
});

Deno.test("one flawed app refuses the whole snapshot, and the rest of the block still counts", () => {
  const flawed: unknown[] = [
    [app(SELF), app("1bad")],
    [app(SELF), app("has space.app")],
    [app(SELF), app("a".repeat(256))],
    [app(SELF), app(GAME, { system: "yes" })],
    [app(SELF), "not an object"],
    [],
    "not an array",
    Array.from({ length: MAX_APPS + 1 }, (_, i) => app(`com.example.a${i}`)),
  ];
  for (const apps of flawed) {
    const parsed = parseCuration({ apps, dnd_on: true, notification_counts: [count()] }, NOW)!;
    assertEquals(parsed.apps, null);
    assertEquals(parsed.dnd_on, true);
    assertEquals(parsed.notification_counts.length, 1);
  }
});

Deno.test("small flaws in an app are repaired, not refused", () => {
  const parsed = parseCuration({
    apps: [
      app(SELF, { label: "  " }),
      app(GAME, { installed_at: "last week" }),
      app("com.example.future", { installed_at: "2027-01-01T00:00:00Z" }),
      app("com.example.unknown", { installed_at: null }),
      app(GAME, { label: "Second copy" }),
    ],
  }, NOW)!;
  assertEquals(parsed.apps!.map((a) => [a.package, a.label, a.installed_at]), [
    [SELF, SELF, "2026-11-01T10:00:00.000Z"],
    [GAME, "Label", null],
    // Kept as the phone gave it, although it lies in the server's future: the server compares
    // install times between snapshots, so the value must not depend on when it arrived.
    ["com.example.future", "Label", "2027-01-01T00:00:00.000Z"],
    ["com.example.unknown", "Label", null],
  ]);
});

Deno.test("a label is repaired, never a reason to refuse the snapshot", () => {
  const label = (v: unknown) =>
    parseCuration({ apps: [app(SELF), app(GAME, { label: v })] }, NOW)!.apps![1].label;
  assertEquals(label(5), GAME);
  assertEquals(label(null), GAME);
  assertEquals(label("x".repeat(150)), "x".repeat(100));
  // Only the start of a label is looked at, and the cut still counts characters, not halves.
  assertEquals(label("\u{1F600}".repeat(150)), "\u{1F600}".repeat(100));
  assertEquals(label("\u0000".repeat(50) + "y".repeat(500_000)), "y".repeat(100));
  assertEquals(label("z".repeat(399) + "\u{1F600}".repeat(10)), "z".repeat(100));
  assertEquals(label("A\u0000B"), "AB");
  // A lone half of a pair, which the database would refuse, becomes the replacement character.
  assertEquals(label("A\ud83dB"), "A\ufffdB");
  // The cut counts characters, so it never leaves half an emoji behind.
  assertEquals(label("x".repeat(99) + "😀tail"), "x".repeat(99) + "😀");
});

Deno.test("flawed count rows are dropped one by one", () => {
  const parsed = parseCuration({
    notification_counts: [
      count(),
      count({ package: "1bad" }),
      count({ day: "2026-13-40" }),
      count({ day: "2026-02-30" }),
      count({ day: "9 Nov" }),
      count({ day: "2026-09-30" }),   // more than 40 days back
      count({ day: "2026-11-12" }),   // more than 2 days ahead
      count({ count: -1 }),
      count({ count: 1.5 }),
      count({ count: "3" }),
      count({ count: 1_000_001 }),
      "not an object",
      count({ package: "com.example.other", day: "2026-10-01", count: 0 }),
      count({ package: "com.example.other", day: "2026-11-11", count: 1 }),
    ],
  }, NOW)!;
  assertEquals(parsed.notification_counts, [
    { package: GAME, day: "2026-11-09", count: 3 },
    { package: "com.example.other", day: "2026-10-01", count: 0 },
    { package: "com.example.other", day: "2026-11-11", count: 1 },
  ]);
});

Deno.test("the larger of two counts for one app and day is kept", () => {
  const parsed = parseCuration({ notification_counts: [count({ count: 3 }), count({ count: 8 }), count({ count: 5 })] }, NOW)!;
  assertEquals(parsed.notification_counts, [{ package: GAME, day: "2026-11-09", count: 8 }]);
});

Deno.test("counts that are not an array report nothing", () => {
  assertEquals(parseCuration({ notification_counts: "many" }, NOW)!.notification_counts, []);
});

Deno.test("a state counts only when it is a boolean", () => {
  assertEquals(
    parseCuration({ dnd_on: false, notification_access: true }, NOW),
    { apps: null, notification_counts: [], dnd_on: false, notification_access: true },
  );
  const odd = parseCuration({ dnd_on: "true", notification_access: 1 }, NOW)!;
  assertEquals([odd.dnd_on, odd.notification_access], [null, null]);
});
