import { assert, assertEquals } from "jsr:@std/assert@1";
import { admin, createTestDevice, getDevice, it, must, resetDb } from "./helpers.ts";

it("a new device starts in normal mode with nothing reported", async () => {
  await resetDb();
  const d = await getDevice(await createTestDevice());
  assertEquals(d.mode, "normal");
  assertEquals(d.reported_mode, "normal");
  assertEquals(d.last_ingest_at, null);
  assertEquals(d.last_location_time, null);
  assertEquals(d.location_expected_since, null);
  assertEquals(d.live_until, null);
});

it("rejects an unknown mode, permission or alert kind", async () => {
  await resetDb();
  const id = await createTestDevice();
  assert((await admin.from("devices").update({ mode: "turbo" }).eq("id", id)).error);
  assert((await admin.from("devices").update({ permission: "maybe" }).eq("id", id)).error);
  const bad = await admin.from("alerts").insert({
    device_id: id, kind: "low_battery", opened_at: new Date().toISOString(),
  });
  assert(bad.error);
});

it("allows one open alert per condition kind and many open SOS alerts", async () => {
  await resetDb();
  const id = await createTestDevice();
  const at = new Date().toISOString();
  must(await admin.from("alerts").insert({ device_id: id, kind: "silent", opened_at: at }).select("id"));
  const second = await admin.from("alerts").insert({ device_id: id, kind: "silent", opened_at: at });
  assertEquals(second.error?.code, "23505");
  must(
    await admin.from("alerts").insert([
      { device_id: id, kind: "sos", event_id: crypto.randomUUID(), opened_at: at },
      { device_id: id, kind: "sos", event_id: crypto.randomUUID(), opened_at: at },
    ]).select("id"),
  );
});

it("allows a second alert of a kind once the first is resolved", async () => {
  await resetDb();
  const id = await createTestDevice();
  const at = new Date().toISOString();
  must(
    await admin.from("alerts").insert({
      device_id: id, kind: "silent", opened_at: at, resolved_at: at,
    }).select("id"),
  );
  must(await admin.from("alerts").insert({ device_id: id, kind: "silent", opened_at: at }).select("id"));
});

it("rejects a second alert with the same event_id", async () => {
  await resetDb();
  const id = await createTestDevice();
  const at = new Date().toISOString();
  const eventId = crypto.randomUUID();
  must(
    await admin.from("alerts").insert({ device_id: id, kind: "sos", event_id: eventId, opened_at: at })
      .select("id"),
  );
  const dup = await admin.from("alerts").insert({
    device_id: id, kind: "sos", event_id: eventId, opened_at: at,
  });
  assertEquals(dup.error?.code, "23505");
});

it("allows one notification per alert and phase", async () => {
  await resetDb();
  const id = await createTestDevice();
  const at = new Date().toISOString();
  const alert = must(
    await admin.from("alerts").insert({ device_id: id, kind: "silent", opened_at: at })
      .select("id").single(),
  ) as { id: string };
  must(
    await admin.from("notifications").insert([
      { alert_id: alert.id, phase: "opened", created_at: at },
      { alert_id: alert.id, phase: "resolved", created_at: at },
    ]).select("id"),
  );
  const dup = await admin.from("notifications").insert({
    alert_id: alert.id, phase: "opened", created_at: at,
  });
  assertEquals(dup.error?.code, "23505");
});
