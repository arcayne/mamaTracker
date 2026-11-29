import { assert, assertEquals } from "jsr:@std/assert@1";
import { admin, getAlerts, getDevice, type Harness, HOUR, it, MIN, must } from "./helpers.ts";
import { arrange, body, fix, ms, post, sos, statusOk } from "./ingest_helpers.ts";

/** Opens a condition alert the way the watchdog would, without sending anything. */
async function openAlert(h: Harness, deviceId: string, kind: string) {
  must(
    await admin.rpc("open_condition_alert", {
      p_device_id: deviceId, p_kind: kind, p_now: h.clock.iso(), p_battery: null,
    }),
  );
}

/** `kind` of every alert that is still open, sorted. */
async function openKinds(deviceId: string): Promise<string[]> {
  return (await getAlerts(deviceId)).filter((a) => a.resolved_at === null).map((a) => a.kind)
    .sort();
}

const phases = (alert: Record<string, any>): string[] =>
  alert.notifications.map((n: any) => n.phase).sort();

it("location switched off opens one alert and says so once", async () => {
  const { h, deviceId } = await arrange();
  await post(h, body(h, { status: statusOk({ location_enabled: false }) }));
  h.clock.advance(HOUR);
  await post(h, body(h, { status: statusOk({ location_enabled: false }) }));
  const alerts = await getAlerts(deviceId);
  assertEquals(alerts.map((a) => [a.kind, a.resolved_at]), [["location_off", null]]);
  assertEquals(ms(alerts[0].opened_at), h.clock.ms - HOUR);
  assertEquals(alerts[0].battery_pct, 82);
  assertEquals(phases(alerts[0]), ["opened"]);
  const texts = h.net.telegramTexts();
  assertEquals(texts.length, 1);
  assert(texts[0].startsWith("⚠️ location switched off: Mum's phone"));
});

it("location back on resolves the alert, says so and restarts the location clock", async () => {
  const { h, deviceId } = await arrange();
  await post(h, body(h, { status: statusOk({ location_enabled: false }) }));
  h.clock.advance(HOUR);
  const res = await post(h, body(h));
  assertEquals(res.status, 200);
  const [alert] = await getAlerts(deviceId);
  assertEquals(ms(alert.resolved_at), h.clock.ms);
  assertEquals(alert.resolved_by, null);
  assertEquals(phases(alert), ["opened", "resolved"]);
  const texts = h.net.telegramTexts();
  assertEquals(texts.length, 2);
  assert(texts[1].startsWith("✅ location switched back on: Mum's phone"));
  assertEquals(ms((await getDevice(deviceId)).location_expected_since), h.clock.ms);
});

it("permission_lost opens for a lesser permission or imprecise location, then resolves", async () => {
  for (const bad of [{ permission: "while_in_use" }, { permission: "denied" }, { precise: false }]) {
    const { h, deviceId } = await arrange();
    await post(h, body(h, { status: statusOk(bad) }));
    assertEquals(await openKinds(deviceId), ["permission_lost"]);
    assert(h.net.telegramTexts()[0].startsWith("⚠️ location permission lost: Mum's phone"));

    h.clock.advance(HOUR);
    await post(h, body(h));
    assertEquals(await openKinds(deviceId), []);
    const texts = h.net.telegramTexts();
    assertEquals(texts.length, 2);
    assert(texts[1].startsWith("✅ location permission restored: Mum's phone"));
    assertEquals(ms((await getDevice(deviceId)).location_expected_since), h.clock.ms);
  }
});

it("both conditions can be open at once and resolve one at a time", async () => {
  const { h, deviceId } = await arrange();
  await post(h, body(h, {
    status: statusOk({ location_enabled: false, permission: "denied" }),
  }));
  assertEquals(await openKinds(deviceId), ["location_off", "permission_lost"]);
  assertEquals(h.net.telegram().length, 2);
  for (const alert of await getAlerts(deviceId)) assertEquals(phases(alert), ["opened"]);

  h.clock.advance(HOUR);
  await post(h, body(h, { status: statusOk({ permission: "denied" }) }));
  assertEquals(await openKinds(deviceId), ["permission_lost"]);
  assertEquals(h.net.telegram().length, 3);
});

it("any accepted request resolves silent and restarts the location clock", async () => {
  const { h, deviceId } = await arrange();
  await post(h, body(h));
  h.clock.advance(3 * HOUR);
  await openAlert(h, deviceId, "silent");
  h.clock.advance(10 * MIN);
  await post(h, body(h));
  const [alert] = await getAlerts(deviceId);
  assertEquals(ms(alert.resolved_at), h.clock.ms);
  assertEquals(phases(alert), ["opened", "resolved"]);
  const texts = h.net.telegramTexts();
  assertEquals(texts.length, 1); // only the recovery: openAlert sent nothing
  assert(texts[0].startsWith("✅ phone back in contact: Mum's phone"));
  assertEquals(ms((await getDevice(deviceId)).location_expected_since), h.clock.ms);
});

it("the minimal form resolves silent but judges no status rule", async () => {
  const { h, deviceId } = await arrange();
  await post(h, body(h, { status: statusOk({ location_enabled: false }) }));
  await openAlert(h, deviceId, "silent");
  h.clock.advance(10 * MIN);
  const res = await post(h, { sent_at: h.clock.iso() });
  assertEquals(res.status, 200);
  assertEquals(await openKinds(deviceId), ["location_off"]);
  const d = await getDevice(deviceId);
  assertEquals(d.location_enabled, false);
  assertEquals(ms(d.location_expected_since), h.clock.ms);
});

it("stale_location resolves once a fix no older than 3 hours is stored", async () => {
  const { h, deviceId } = await arrange();
  await post(h, body(h));
  const firstContact = h.clock.ms;
  h.clock.advance(4 * HOUR);
  await openAlert(h, deviceId, "stale_location");
  h.clock.advance(MIN);
  const f = fix(h.clock, {
    recorded_at: h.clock.iso(-3 * HOUR), location_time: h.clock.iso(-3 * HOUR),
  });
  await post(h, body(h, { fixes: [f] }));
  const [alert] = await getAlerts(deviceId);
  assertEquals(ms(alert.resolved_at), h.clock.ms);
  assertEquals(phases(alert), ["opened", "resolved"]);
  const texts = h.net.telegramTexts();
  assertEquals(texts.length, 1);
  assert(texts[0].startsWith("✅ location updating again: Mum's phone"));
  // New fixes are not a "recovery": the clock restarts only for the three kinds above.
  assertEquals(ms((await getDevice(deviceId)).location_expected_since), firstContact);
});

it("stale_location stays open for a heartbeat or for a fix older than 3 hours", async () => {
  const { h, deviceId } = await arrange();
  await openAlert(h, deviceId, "stale_location");
  await post(h, body(h));
  assertEquals(await openKinds(deviceId), ["stale_location"]);
  const f = fix(h.clock, {
    recorded_at: h.clock.iso(-3 * HOUR - 1000), location_time: h.clock.iso(-3 * HOUR - 1000),
  });
  await post(h, body(h, { fixes: [f] }));
  assertEquals(await openKinds(deviceId), ["stale_location"]);
  assertEquals(h.net.telegram().length, 0);
});

it("stale_location closes without a message when another condition takes over", async () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ location_enabled: false }, "location_off"],
    [{ precise: false }, "permission_lost"],
  ];
  for (const [bad, kind] of cases) {
    const { h, deviceId } = await arrange();
    await openAlert(h, deviceId, "stale_location");
    h.clock.advance(MIN);
    await post(h, body(h, { status: statusOk(bad) }));
    assertEquals(await openKinds(deviceId), [kind]);
    const stale = (await getAlerts(deviceId)).find((a) => a.kind === "stale_location")!;
    assertEquals(ms(stale.resolved_at), h.clock.ms);
    assertEquals(phases(stale), ["opened"]); // no `resolved` row, so no recovery message
    const texts = h.net.telegramTexts();
    assertEquals(texts.length, 1);
    assert(texts[0].startsWith("⚠️"));
  }
});

it("a failed condition message does not fail the request and is tried once", async () => {
  const { h, deviceId } = await arrange();
  h.net.telegramFailures = 5;
  const res = await post(h, body(h, { status: statusOk({ location_enabled: false }) }));
  assertEquals(res.status, 200);
  assertEquals(h.net.telegram().length, 1);
  const [alert] = await getAlerts(deviceId);
  assertEquals(
    [alert.notifications[0].attempts, alert.notifications[0].sent_at],
    [1, null],
  );
});

it("an SOS message goes out before a condition message from the same request", async () => {
  const { h, deviceId } = await arrange();
  const e = sos(h.clock);
  const res = await post(h, body(h, {
    status: statusOk({ location_enabled: false }), events: [e],
  }));
  assertEquals(res.json.notified_event_ids, [e.id]);
  const texts = h.net.telegramTexts();
  assertEquals(texts.length, 2);
  assert(texts[0].startsWith("🆘 SOS"));
  assert(texts[1].startsWith("⚠️ location switched off"));
  assertEquals(await openKinds(deviceId), ["location_off", "sos"]);
});
