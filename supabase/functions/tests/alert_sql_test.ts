import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  admin, Clock, createTestDevice, getAlerts, HOUR, insertFix, it, MIN, must, resetDb,
} from "./helpers.ts";

async function open(deviceId: string, kind: string, clock: Clock, battery: number | null = 55) {
  return must(
    await admin.rpc("open_condition_alert", {
      p_device_id: deviceId, p_kind: kind, p_now: clock.iso(), p_battery: battery,
    }),
  ) as string | null;
}

async function resolve(deviceId: string, kind: string, clock: Clock, notify = true) {
  return must(
    await admin.rpc("resolve_condition_alert", {
      p_device_id: deviceId, p_kind: kind, p_now: clock.iso(), p_notify: notify,
    }),
  ) as string | null;
}

async function notification(id: string) {
  return must(await admin.from("notifications").select("*").eq("id", id).single()) as Record<string, any>;
}

it("opening a condition alert creates the alert and its opened notification together", async () => {
  await resetDb();
  const clock = new Clock();
  const deviceId = await createTestDevice();
  await insertFix(deviceId, clock.iso(-10 * MIN));
  const nid = await open(deviceId, "silent", clock);
  assert(nid);
  const [alert] = await getAlerts(deviceId);
  assertEquals(alert.kind, "silent");
  assertEquals(Date.parse(alert.opened_at), clock.ms);
  assertEquals(alert.lat, 41.3851);
  assertEquals(Date.parse(alert.position_time), clock.ms - 10 * MIN);
  assertEquals(alert.battery_pct, 55);
  assertEquals(alert.notifications.length, 1);
  assertEquals(alert.notifications[0].id, nid);
  assertEquals(alert.notifications[0].phase, "opened");
});

it("opening an already open alert does nothing", async () => {
  await resetDb();
  const clock = new Clock();
  const deviceId = await createTestDevice();
  assert(await open(deviceId, "location_off", clock));
  assertEquals(await open(deviceId, "location_off", clock), null);
  const alerts = await getAlerts(deviceId);
  assertEquals(alerts.length, 1);
  assertEquals(alerts[0].notifications.length, 1);
});

it("an alert opens with no position when there is no fix", async () => {
  await resetDb();
  const clock = new Clock();
  const deviceId = await createTestDevice();
  await open(deviceId, "silent", clock, null);
  const [alert] = await getAlerts(deviceId);
  assertEquals(alert.lat, null);
  assertEquals(alert.position_time, null);
  assertEquals(alert.battery_pct, null);
});

it("resolving creates a separate resolved notification", async () => {
  await resetDb();
  const clock = new Clock();
  const deviceId = await createTestDevice();
  const openedId = await open(deviceId, "silent", clock);
  clock.advance(HOUR);
  const resolvedId = await resolve(deviceId, "silent", clock);
  assert(resolvedId && resolvedId !== openedId);
  const [alert] = await getAlerts(deviceId);
  assertEquals(Date.parse(alert.resolved_at), clock.ms);
  assertEquals(alert.resolved_by, null);
  assertEquals(alert.notifications.map((n: any) => n.phase).sort(), ["opened", "resolved"]);
});

it("resolving without notify closes the alert silently", async () => {
  await resetDb();
  const clock = new Clock();
  const deviceId = await createTestDevice();
  await open(deviceId, "stale_location", clock);
  assertEquals(await resolve(deviceId, "stale_location", clock, false), null);
  const [alert] = await getAlerts(deviceId);
  assert(alert.resolved_at);
  assertEquals(alert.notifications.length, 1);
});

it("resolving when nothing is open returns null", async () => {
  await resetDb();
  const deviceId = await createTestDevice();
  assertEquals(await resolve(deviceId, "silent", new Clock()), null);
});

it("the claim rule lets one caller in per 60 seconds, and nobody after a send", async () => {
  await resetDb();
  const clock = new Clock();
  const deviceId = await createTestDevice();
  const nid = (await open(deviceId, "silent", clock))!;
  const claim = async () =>
    must(await admin.rpc("claim_notification", { p_id: nid, p_now: clock.iso() })) as boolean;
  assertEquals(await claim(), true);
  assertEquals(await claim(), false);
  clock.advance(60_000);
  assertEquals(await claim(), false);       // exactly 60 s is not "more than 60 s"
  clock.advance(1_000);
  assertEquals(await claim(), true);
  must(await admin.rpc("notification_sent", { p_id: nid, p_now: clock.iso() }));
  clock.advance(HOUR);
  assertEquals(await claim(), false);
});

it("two concurrent claims give exactly one winner", async () => {
  await resetDb();
  const clock = new Clock();
  const deviceId = await createTestDevice();
  const nid = (await open(deviceId, "silent", clock))!;
  const results = await Promise.all(
    [1, 2, 3, 4].map(async () =>
      must(await admin.rpc("claim_notification", { p_id: nid, p_now: clock.iso() })) as boolean
    ),
  );
  assertEquals(results.filter(Boolean).length, 1);
});

it("failures and the send are recorded on the row", async () => {
  await resetDb();
  const clock = new Clock();
  const deviceId = await createTestDevice();
  const nid = (await open(deviceId, "silent", clock))!;
  must(await admin.rpc("notification_failed", { p_id: nid, p_error: "HTTP 500" }));
  let row = await notification(nid);
  assertEquals(row.attempts, 1);
  assertEquals(row.last_error, "HTTP 500");
  assertEquals(row.sent_at, null);
  must(await admin.rpc("notification_sent", { p_id: nid, p_now: clock.iso() }));
  row = await notification(nid);
  assertEquals(row.attempts, 2);
  assertEquals(row.last_error, null);
  assertEquals(Date.parse(row.sent_at), clock.ms);
});

it("pending_notifications lists unsent rows from the last 24 hours only, SOS first", async () => {
  await resetDb();
  const clock = new Clock();
  const deviceId = await createTestDevice();
  const oldId = (await open(deviceId, "silent", clock))!;
  clock.advance(23 * HOUR);
  const sentId = (await open(deviceId, "location_off", clock))!;
  const freshId = (await open(deviceId, "permission_lost", clock))!;
  must(await admin.rpc("notification_sent", { p_id: sentId, p_now: clock.iso() }));
  const pending = async () =>
    must(await admin.rpc("pending_notifications", { p_now: clock.iso() })) as string[];
  assertEquals((await pending()).sort(), [oldId, freshId].sort());
  clock.advance(HOUR);                       // oldId is now exactly 24 h old
  assertEquals(await pending(), [freshId]);
  // An SOS created after a condition notification still comes out ahead of it.
  clock.advance(MIN);
  const sos = must(
    await admin.from("alerts").insert({
      device_id: deviceId, kind: "sos", event_id: crypto.randomUUID(), opened_at: clock.iso(),
    }).select("id").single(),
  ) as { id: string };
  const sosNote = must(
    await admin.from("notifications").insert({
      alert_id: sos.id, phase: "opened", created_at: clock.iso(),
    }).select("id").single(),
  ) as { id: string };
  clock.advance(MIN);
  const laterId = (await open(deviceId, "stale_location", clock))!;
  assertEquals(await pending(), [sosNote.id, freshId, laterId]);
});

it("sos_notified lists events whose message went out or whose alert was acknowledged", async () => {
  await resetDb();
  const clock = new Clock();
  const deviceId = await createTestDevice();
  const events = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  for (const eventId of events) {
    const alert = must(
      await admin.from("alerts").insert({
        device_id: deviceId, kind: "sos", event_id: eventId, opened_at: clock.iso(),
      }).select("id").single(),
    ) as { id: string };
    must(
      await admin.from("notifications").insert({
        alert_id: alert.id, phase: "opened", created_at: clock.iso(),
      }).select("id"),
    );
  }
  const notified = async () =>
    (must(
      await admin.rpc("sos_notified", { p_device_id: deviceId, p_event_ids: events }),
    ) as string[]).sort();
  assertEquals(await notified(), []);
  const alerts = await getAlerts(deviceId);
  const first = alerts.find((a) => a.event_id === events[0])!;
  const second = alerts.find((a) => a.event_id === events[1])!;
  must(
    await admin.rpc("notification_sent", { p_id: first.notifications[0].id, p_now: clock.iso() }),
  );
  must(
    await admin.from("alerts").update({ resolved_at: clock.iso() }).eq("id", second.id).select("id"),
  );
  assertEquals(await notified(), [events[0], events[1]].sort());
});

it("notification_context gathers what a message needs", async () => {
  await resetDb();
  const clock = new Clock();
  const deviceId = await createTestDevice({ last_battery_pct: 40, last_ingest_at: clock.iso(-5 * MIN) });
  await insertFix(deviceId, clock.iso(-10 * MIN));
  const nid = (await open(deviceId, "silent", clock, 42))!;
  // A fix that arrives after the alert opened: the alert keeps the position it opened with.
  await insertFix(deviceId, clock.iso(-1 * MIN), { lat: 41.4, lon: 2.2 });
  const ctx = must(await admin.rpc("notification_context", { p_id: nid })) as Record<string, any>;
  assertEquals(ctx.phase, "opened");
  assertEquals(ctx.kind, "silent");
  assertEquals(ctx.device_name, "Mum's phone");
  assertEquals(Date.parse(ctx.opened_at), clock.ms);
  assertEquals(ctx.resolved_at, null);
  assertEquals(ctx.alert_position.lat, 41.3851);
  assertEquals(Date.parse(ctx.alert_position.time), clock.ms - 10 * MIN);
  assertEquals(ctx.alert_position.lon, 2.1734);
  assertEquals(ctx.newest_position.lat, 41.4);
  assertEquals(ctx.newest_position.lon, 2.2);
  assertEquals(Date.parse(ctx.newest_position.time), clock.ms - 1 * MIN);
  assertEquals(ctx.alert_battery_pct, 42);
  assertEquals(ctx.device_battery_pct, 40);
  assertEquals(Date.parse(ctx.last_contact_at), clock.ms - 5 * MIN);
});
