import { assertEquals } from "jsr:@std/assert@1";
import {
  admin, Clock, createTestDevice, ensureUser, getDevice, it, makeAdmin, MIN, must, resetDb,
  setDevice, signIn,
} from "./helpers.ts";

// What the low-battery migration adds to the tables (low-battery design, sections 3 and 6.2).
// The rules themselves are in low_battery_rule_test.ts and switch_off_test.ts.

const clock = new Clock();

async function freshDevice(overrides: Record<string, unknown> = {}): Promise<string> {
  await resetDb();
  return await createTestDevice(overrides);
}

it("the backend's thresholds are the ones of the design", async () => {
  for (
    const [fn, value] of [
      ["cfg_battery_low_pct", 10],
      ["cfg_battery_clear_pct", 15],
      ["cfg_battery_confirm_min", "00:02:00"],
      ["cfg_battery_confirm_max", "01:30:00"],
      ["cfg_silent_shutdown", "00:05:00"],
    ] as const
  ) {
    assertEquals(must(await admin.rpc(fn)), value, fn);
  }
});

it("a new device has no run of low readings and has announced no switch-off", async () => {
  const d = await getDevice(await freshDevice());
  assertEquals([d.battery_low_since, d.shutdown_at], [null, null]);
});

it("battery_low is an alert kind beside all the others, and unknown kinds are still refused", async () => {
  const id = await freshDevice();
  for (
    const kind of [
      "sos", "silent", "stale_location", "location_off", "permission_lost", "stray",
      "notification_access_lost", "dnd_off", "battery_low",
    ]
  ) {
    const [row] = must(
      await admin.from("alerts").insert({ device_id: id, kind, opened_at: clock.iso() }).select("*"),
    ) as Record<string, any>[];
    assertEquals(row.shutdown_at, null, kind);
  }
  const unknown = await admin.from("alerts")
    .insert({ device_id: id, kind: "low_battery", opened_at: clock.iso() });
  assertEquals(unknown.error?.code, "23514");
});

it("only one battery_low alert can be open, and a closed one does not count", async () => {
  const id = await freshDevice();
  const row = { device_id: id, kind: "battery_low", opened_at: clock.iso() };
  must(await admin.from("alerts").insert({ ...row, resolved_at: clock.iso() }).select("id"));
  must(await admin.from("alerts").insert(row).select("id"));
  assertEquals((await admin.from("alerts").insert(row)).error?.code, "23505");
});

it("an admin can read the announcement time of an alert, but neither new device column", async () => {
  const id = await freshDevice({ battery_low_since: clock.iso(), shutdown_at: clock.iso() });
  await makeAdmin(await ensureUser("admin1@test.local"));
  must(
    await admin.from("alerts").insert({
      device_id: id, kind: "silent", opened_at: clock.iso(), shutdown_at: clock.iso(-6 * MIN),
    }).select("id"),
  );
  const { client } = await signIn("admin1@test.local");
  for (const column of ["battery_low_since", "shutdown_at"]) {
    assertEquals((await client.from("devices").select(column)).error?.code, "42501", column);
  }
  const [alert] = must(await client.from("alerts").select("shutdown_at")) as { shutdown_at: string }[];
  assertEquals(Date.parse(alert.shutdown_at), clock.ms - 6 * MIN);
});

it("notification_context gives the charging state and the alert's own announcement time", async () => {
  /** The context of the `opened` message of a new silent alert. */
  const context = async (deviceId: string, alert: Record<string, unknown> = {}) => {
    const { id } = must(
      await admin.from("alerts")
        .insert({ device_id: deviceId, kind: "silent", opened_at: clock.iso(), ...alert })
        .select("id").single(),
    ) as { id: string };
    const n = must(
      await admin.from("notifications")
        .insert({ alert_id: id, phase: "opened", created_at: clock.iso() }).select("id").single(),
    ) as { id: string };
    return must(await admin.rpc("notification_context", { p_id: n.id })) as Record<string, any>;
  };

  const plain = await context(await freshDevice());
  assertEquals([plain.device_charging, plain.alert_shutdown_at], [null, null]);

  // The phone has since announced another switch-off: the message is about the alert's own.
  const id = await freshDevice({
    last_battery_pct: 9, last_charging: true, shutdown_at: clock.iso(-MIN),
  });
  const ctx = await context(id, { battery_pct: 4, shutdown_at: clock.iso(-20 * MIN) });
  assertEquals(ctx.device_charging, true);
  assertEquals(Date.parse(ctx.alert_shutdown_at), clock.ms - 20 * MIN);
  assertEquals([ctx.device_battery_pct, ctx.alert_battery_pct], [9, 4]);

  await setDevice(id, { last_charging: false });
  const off = await context(id, { kind: "battery_low" });
  assertEquals([off.device_charging, off.alert_shutdown_at], [false, null]);
});
