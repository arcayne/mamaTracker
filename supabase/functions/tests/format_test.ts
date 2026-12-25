import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import {
  formatAge, formatClock, formatMessage, type NotificationContext,
} from "../_shared/format.ts";

const NOW = new Date("2026-11-09T12:00:00Z"); // 13:00 in Europe/Madrid
const MIN = 60_000;

function ctx(overrides: Partial<NotificationContext> = {}): NotificationContext {
  return {
    phase: "opened",
    kind: "sos",
    device_name: "Mum's phone",
    opened_at: "2026-11-09T11:40:00+00:00",
    resolved_at: null,
    alert_position: {
      lat: 41.3851, lon: 2.1734, accuracy_m: 12, time: "2026-11-09T11:35:00+00:00",
    },
    newest_position: {
      lat: 41.4, lon: 2.2, accuracy_m: 30, time: "2026-11-09T11:58:00+00:00",
    },
    alert_battery_pct: 64,
    device_battery_pct: 60,
    device_charging: false,
    last_contact_at: "2026-11-09T11:59:00+00:00",
    alert_shutdown_at: null,
    subject: null,
    subject_label: null,
    ...overrides,
  };
}

Deno.test("formatAge", () => {
  assertEquals(formatAge(0), "less than a minute");
  assertEquals(formatAge(59_999), "less than a minute");
  assertEquals(formatAge(5 * MIN), "5 min");
  assertEquals(formatAge(60 * MIN), "1 h");
  assertEquals(formatAge(130 * MIN), "2 h 10 min");
  assertEquals(formatAge(24 * 60 * MIN), "1 d");
  assertEquals(formatAge(27 * 60 * MIN + 5 * MIN), "1 d 3 h");
  assertEquals(formatAge(-5 * MIN), "less than a minute");
});

Deno.test("formatClock shows Madrid time and the date", () => {
  assertEquals(formatClock("2026-11-09T12:00:00Z"), "13:00 on 9 Nov");
  assertEquals(formatClock("2026-07-01T22:30:00Z"), "00:30 on 2 Jul");
});

Deno.test("an SOS message gives press time, map link, position age and battery", () => {
  const text = formatMessage(ctx(), NOW);
  assertStringIncludes(text, "SOS");
  assertStringIncludes(text, "Mum's phone");
  assertStringIncludes(text, "12:40 on 9 Nov");
  assertStringIncludes(text, "https://www.google.com/maps?q=41.38510,2.17340");
  assertStringIncludes(text, "25 min ago");
  assertStringIncludes(text, "±12 m");
  assertStringIncludes(text, "Battery: 64%");
  assert(!text.includes("acknowledged"));
});

Deno.test("an SOS message sent after acknowledgement says so", () => {
  const text = formatMessage(ctx({ resolved_at: "2026-11-09T11:50:00+00:00" }), NOW);
  assertStringIncludes(text, "already acknowledged");
  assert(!text.includes("since cleared"));
});

Deno.test("an opened message falls back to the newest fix, then to unknown", () => {
  const fallback = formatMessage(ctx({ alert_position: null }), NOW);
  assertStringIncludes(fallback, "q=41.40000,2.20000");
  assertStringIncludes(fallback, "2 min ago");
  const none = formatMessage(ctx({ alert_position: null, newest_position: null }), NOW);
  assertStringIncludes(none, "Last position: unknown");
  assert(!none.includes("maps"));
});

Deno.test("battery falls back to the device value, then to unknown", () => {
  assertStringIncludes(formatMessage(ctx({ alert_battery_pct: null }), NOW), "Battery: 60%");
  assertStringIncludes(
    formatMessage(ctx({ alert_battery_pct: null, device_battery_pct: null }), NOW),
    "Battery: unknown",
  );
});

Deno.test("a silent message gives the time of last contact", () => {
  const text = formatMessage(ctx({ kind: "silent" }), NOW);
  assertStringIncludes(text, "phone silent");
  assertStringIncludes(text, "Last contact: 12:59 on 9 Nov");
  assert(!text.includes("since cleared"));
  // Sent late, after the phone came back: the message says the problem is over.
  const late = formatMessage(
    ctx({ kind: "silent", resolved_at: "2026-11-09T11:55:00+00:00" }),
    NOW,
  );
  assertStringIncludes(late, "phone silent");
  assertStringIncludes(late, "Note: this has since cleared (at 12:55 on 9 Nov).");
  assert(!late.includes("acknowledged"));
});

Deno.test("each condition has its own opened and resolved wording, and a note when late", () => {
  const kinds = [
    "silent", "stale_location", "location_off", "permission_lost", "battery_low",
  ] as const;
  const titles = new Set<string>();
  for (const kind of kinds) {
    for (const phase of ["opened", "resolved"] as const) {
      const text = formatMessage(
        ctx({ kind, phase, resolved_at: phase === "resolved" ? "2026-11-09T11:55:00+00:00" : null }),
        NOW,
      );
      titles.add(text.split("\n")[0]);
      assertStringIncludes(text, "Battery:");
    }
    // Sent only after the problem was over: the same text, and the note that it is.
    assertEquals(
      formatMessage(ctx({ kind, resolved_at: "2026-11-09T11:55:00+00:00" }), NOW),
      formatMessage(ctx({ kind }), NOW) + "\nNote: this has since cleared (at 12:55 on 9 Nov).",
      kind,
    );
  }
  assertEquals(titles.size, 10);
});

Deno.test("a resolved message uses the newest fix and both times", () => {
  const text = formatMessage(
    ctx({ kind: "silent", phase: "resolved", resolved_at: "2026-11-09T11:55:00+00:00" }),
    NOW,
  );
  assertStringIncludes(text, "back in contact");
  assertStringIncludes(text, "12:55 on 9 Nov");
  assertStringIncludes(text, "12:40 on 9 Nov");
  assertStringIncludes(text, "q=41.40000,2.20000");
  assertStringIncludes(text, "Battery: 60%");
});

// Low battery and switch-off (low-battery design 6.5).

/** A recovery message at 12:55 in Europe/Madrid. */
const recovery = (overrides: Partial<NotificationContext>) =>
  formatMessage(
    ctx({ phase: "resolved", resolved_at: "2026-11-09T11:55:00+00:00", ...overrides }),
    NOW,
  );
const lastLine = (text: string) => text.split("\n").at(-1);

Deno.test("a battery-low message gives the level the alert opened with and the usual lines", () => {
  assertEquals(formatMessage(ctx({ kind: "battery_low", alert_battery_pct: 9 }), NOW), [
    "🪫 battery low: Mum's phone",
    "The battery reads 9% and the phone does not report that it is charging. " +
    "Noticed at 12:40 on 9 Nov.",
    "Last position: https://www.google.com/maps?q=41.38510,2.17340",
    "Position from: 25 min ago (±12 m)",
    "Battery: 9%",
  ].join("\n"));
});

Deno.test("a battery on charge or recovered is told with the standard recovery lines", () => {
  assertEquals(
    recovery({ kind: "battery_low", device_battery_pct: 12, device_charging: true }),
    [
      "✅ battery on charge or recovered: Mum's phone",
      "Resolved at 12:55 on 9 Nov. The problem began at 12:40 on 9 Nov.",
      "Last position: https://www.google.com/maps?q=41.40000,2.20000",
      "Position from: 2 min ago (±30 m)",
      "Battery: 12%, charging",
    ].join("\n"),
  );
});

Deno.test("a phone that said it was switching off is reported as switched off, not as silent", () => {
  const announced = { kind: "silent", alert_shutdown_at: "2026-11-09T11:33:00+00:00" } as const;
  const text = formatMessage(ctx(announced), NOW);
  assertEquals(text, [
    "📴 phone switched off: Mum's phone",
    "The phone said it was switching off or restarting at 12:33 on 9 Nov " +
    "and has not been in contact since.",
    "Last position: https://www.google.com/maps?q=41.38510,2.17340",
    "Position from: 25 min ago (±12 m)",
    "Battery: 64%",
  ].join("\n"));
  // Sent late, after the phone came back: the same text, and the note that it is over.
  assertEquals(
    formatMessage(ctx({ ...announced, resolved_at: "2026-11-09T11:55:00+00:00" }), NOW),
    text + "\nNote: this has since cleared (at 12:55 on 9 Nov).",
  );
});

Deno.test("the return of a phone that was switched off reads like any other return", () => {
  const text = recovery({ kind: "silent", alert_shutdown_at: "2026-11-09T11:33:00+00:00" });
  assertEquals(text, recovery({ kind: "silent" }));
  assertStringIncludes(text, "✅ phone back in contact: Mum's phone");
});

Deno.test("the battery line of every recovery message says when the phone is charging", () => {
  for (
    const kind of [
      "silent", "stale_location", "location_off", "permission_lost", "battery_low",
    ] as const
  ) {
    assertEquals(lastLine(recovery({ kind, device_charging: true })), "Battery: 60%, charging", kind);
    for (const device_charging of [false, null]) {
      assertEquals(lastLine(recovery({ kind, device_charging })), "Battery: 60%", kind);
    }
  }
});

Deno.test("the charging state goes only with the device's own level", () => {
  // The level the alert was opened with is older than the charging state.
  const charging = { kind: "silent", device_battery_pct: null, device_charging: true } as const;
  assertEquals(lastLine(recovery(charging)), "Battery: 64%");
  assertEquals(lastLine(recovery({ ...charging, alert_battery_pct: null })), "Battery: unknown");
});

Deno.test("the battery line of an opened message says nothing about charging", () => {
  for (const kind of ["sos", "silent", "battery_low"] as const) {
    assertEquals(lastLine(formatMessage(ctx({ kind, device_charging: true }), NOW)), "Battery: 64%");
  }
});

Deno.test("a database without the low-battery migration gives the messages of before", () => {
  // The functions are deployed first, so for a while the context has neither new field.
  const old = ctx({ kind: "silent" });
  delete old.device_charging;
  delete old.alert_shutdown_at;
  assertEquals(formatMessage(old, NOW), [
    "⚠️ phone silent: Mum's phone",
    "The phone has stopped checking in.",
    "Last contact: 12:59 on 9 Nov",
    "Last position: https://www.google.com/maps?q=41.38510,2.17340",
    "Position from: 25 min ago (±12 m)",
    "Battery: 64%",
  ].join("\n"));
  const back = { ...old, phase: "resolved", resolved_at: "2026-11-09T11:55:00+00:00" } as const;
  assertEquals(lastLine(formatMessage(back, NOW)), "Battery: 60%");
});

// Curation messages. opened_at in ctx() is 11:40 UTC, which is 12:40 in Europe/Madrid.

Deno.test("a stray message names the app and carries no position or battery", () => {
  const text = formatMessage(
    ctx({ kind: "stray", subject: "com.example.game", subject_label: "Candy Game" }),
    NOW,
  );
  assertEquals(text, [
    "📦 new app installed: Mum's phone",
    "Candy Game (com.example.game) appeared on the phone at 12:40 on 9 Nov.",
    "It is not one of her apps. Mark it or remove it.",
  ].join("\n"));
});

Deno.test("a stray message says where the app came from, between the app and what to do", () => {
  const second = (installer: string) =>
    formatMessage(
      ctx({
        kind: "stray", subject: "com.example.game", subject_label: "Candy Game",
        subject_installer: installer,
      }),
      NOW,
    ).split("\n");
  const play = second("com.android.vending");
  assertEquals(play, [
    "📦 new app installed: Mum's phone",
    "Candy Game (com.example.game) appeared on the phone at 12:40 on 9 Nov.",
    "Installed through the Play Store.",
    "It is not one of her apps. Mark it or remove it.",
  ]);
  assertEquals(second("com.example.store")[2], "Installed by com.example.store, not through the Play Store.");
  for (const system of ["com.google.android.packageinstaller", "com.android.packageinstaller"]) {
    assertEquals(second(system)[2], "Installed from a file on the phone, not through the Play Store.");
  }
  assertEquals(second("")[2], "No installer on record, as when an app is put there by cable.");
  for (const installer of ["com.example.store", "com.android.packageinstaller", ""]) {
    assertEquals(second(installer).length, 4);
    assertEquals(second(installer)[3], "It is not one of her apps. Mark it or remove it.");
  }
});

Deno.test("a stray message with no installer reported reads as it always did", () => {
  const before = formatMessage(
    ctx({ kind: "stray", subject: "com.example.game", subject_label: "Candy Game" }),
    NOW,
  );
  // null: the phone did not report one. Left out: the database does not have the column yet.
  for (const installer of [null, undefined]) {
    const text = formatMessage(
      ctx({
        kind: "stray", subject: "com.example.game", subject_label: "Candy Game",
        subject_installer: installer,
      }),
      NOW,
    );
    assertEquals(text, before);
    assertEquals(text.split("\n").length, 3);
  }
});

Deno.test("no other kind of message ever carries an installer line", () => {
  const text = formatMessage(ctx({ kind: "silent", subject_installer: "com.android.vending" }), NOW);
  assert(!text.includes("Play Store"));
});

Deno.test("a stray message falls back to the package when there is no separate label", () => {
  for (const label of [null, "com.example.game"]) {
    const text = formatMessage(
      ctx({ kind: "stray", subject: "com.example.game", subject_label: label }),
      NOW,
    );
    assertStringIncludes(text, "\ncom.example.game appeared on the phone at 12:40 on 9 Nov.");
  }
});

Deno.test("a stray message never says 'since cleared', although its alert is stored closed", () => {
  const text = formatMessage(
    ctx({
      kind: "stray", subject: "com.example.game", subject_label: "Candy Game",
      resolved_at: "2026-11-09T11:40:00+00:00",
    }),
    NOW,
  );
  assert(!text.includes("Note:"));
  assert(text.endsWith("Mark it or remove it."));
});

Deno.test("the notification-access and Do Not Disturb messages", () => {
  assertEquals(formatMessage(ctx({ kind: "notification_access_lost" }), NOW), [
    "⚠️ notification access lost: Mum's phone",
    "Seguiment can no longer see or clear notifications on the phone. Noticed at 12:40 on 9 Nov.",
  ].join("\n"));
  assertEquals(formatMessage(ctx({ kind: "dnd_off" }), NOW), [
    "⚠️ Do Not Disturb is off: Mum's phone",
    "Do Not Disturb is off on the phone and Seguiment has not switched it back on. " +
    "Noticed at 12:40 on 9 Nov.",
  ].join("\n"));
});
