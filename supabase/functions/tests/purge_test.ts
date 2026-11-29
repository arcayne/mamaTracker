import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  admin, BASE_MS, createTestDevice, DAY, getAlerts, HOUR, insertFix, it, must, resetDb,
} from "./helpers.ts";

const at = (offsetMs: number) => new Date(BASE_MS + offsetMs).toISOString();

async function arrange(): Promise<string> {
  await resetDb();
  return await createTestDevice();
}

async function purge(now: string = at(0)) {
  return must(await admin.rpc("purge_old", { p_now: now })) as { fixes: number; alerts: number };
}

async function fixTimes(deviceId: string): Promise<number[]> {
  const rows = must(
    await admin.from("fixes").select("location_time").eq("device_id", deviceId)
      .order("location_time"),
  ) as { location_time: string }[];
  return rows.map((r) => Date.parse(r.location_time));
}

/** A resolved alert that carries a position, opened at the given time. */
async function insertAlert(
  deviceId: string,
  kind: string,
  openedAt: string,
  extra: Record<string, unknown> = {},
) {
  must(
    await admin.from("alerts").insert({
      device_id: deviceId, kind, opened_at: openedAt, resolved_at: openedAt,
      lat: 41.3851, lon: 2.1734, accuracy_m: 12, position_time: openedAt, battery_pct: 55,
      ...extra,
    }).select("id"),
  );
}

it("removes fixes whose location_time is more than 30 days old", async () => {
  const deviceId = await arrange();
  // Uploaded an hour ago, but the position itself is old: it goes.
  await insertFix(deviceId, at(-30 * DAY - 1000), { received_at: at(-HOUR) });
  await insertFix(deviceId, at(-30 * DAY)); // exactly 30 days stays
  await insertFix(deviceId, at(-DAY));
  assertEquals(await purge(), { fixes: 1, alerts: 0 });
  assertEquals(await fixTimes(deviceId), [BASE_MS - 30 * DAY, BASE_MS - DAY]);
});

it("blanks the position of alerts opened more than 30 days ago and keeps the rows", async () => {
  const deviceId = await arrange();
  await insertAlert(deviceId, "sos", at(-40 * DAY), { event_id: crypto.randomUUID() });
  await insertAlert(deviceId, "silent", at(-30 * DAY - 1000));
  await insertAlert(deviceId, "location_off", at(-30 * DAY)); // exactly 30 days stays
  assertEquals(await purge(), { fixes: 0, alerts: 2 });
  const alerts = await getAlerts(deviceId); // oldest first
  assertEquals(alerts.map((a) => a.kind), ["sos", "silent", "location_off"]);
  for (const a of alerts.slice(0, 2)) {
    assertEquals([a.lat, a.lon, a.accuracy_m, a.position_time], [null, null, null, null], a.kind);
    assertEquals(a.battery_pct, 55);
    assert(a.opened_at && a.resolved_at);
  }
  const kept = alerts[2];
  assertEquals([kept.lat, kept.lon, kept.accuracy_m], [41.3851, 2.1734, 12]);
  assertEquals(Date.parse(kept.position_time), BASE_MS - 30 * DAY);
});

it("a second run finds nothing left to do", async () => {
  const deviceId = await arrange();
  await insertFix(deviceId, at(-31 * DAY));
  await insertAlert(deviceId, "silent", at(-31 * DAY));
  assertEquals(await purge(), { fixes: 1, alerts: 1 });
  assertEquals(await purge(), { fixes: 0, alerts: 0 });
});

it("without an argument it works from the real clock", async () => {
  const deviceId = await arrange();
  const yesterday = new Date(Date.now() - DAY).toISOString();
  await insertFix(deviceId, "2020-01-01T00:00:00.000Z");
  await insertFix(deviceId, yesterday);
  assertEquals(must(await admin.rpc("purge_old")), { fixes: 1, alerts: 0 });
  assertEquals(await fixTimes(deviceId), [Date.parse(yesterday)]);
});

it("ages a position by its own time, so an old one copied onto a recent alert goes too", async () => {
  const deviceId = await arrange();
  // Both alerts opened yesterday. One copied a position just past 30 days, one just inside.
  await insertAlert(deviceId, "stale_location", at(-DAY), {
    position_time: at(-30 * DAY - 1000),
  });
  await insertAlert(deviceId, "silent", at(-DAY + 1000), { position_time: at(-30 * DAY) });
  assertEquals(await purge(), { fixes: 0, alerts: 1 });
  const [old, kept] = await getAlerts(deviceId); // oldest first
  assertEquals([old.kind, old.lat, old.lon, old.accuracy_m, old.position_time], [
    "stale_location", null, null, null, null,
  ]);
  assertEquals([kept.kind, kept.lat, kept.lon, kept.accuracy_m], ["silent", 41.3851, 2.1734, 12]);
});
