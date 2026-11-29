import { assertEquals } from "jsr:@std/assert@1";
import { handleIngest } from "../ingest/handler.ts";
import {
  admin, getAlerts, getDevice, HOUR, it, MIN, must, setDevice, TEST_TOKEN,
} from "./helpers.ts";
import { arrange, body, fix, ms, post, statusOk } from "./ingest_helpers.ts";

async function fixRows(deviceId: string): Promise<Record<string, any>[]> {
  return must(
    await admin.from("fixes").select("*").eq("device_id", deviceId).order("location_time"),
  ) as Record<string, any>[];
}

it("refuses a missing or unknown token and writes nothing", async () => {
  const { h, deviceId } = await arrange();
  assertEquals((await post(h, body(h), null)).status, 401);
  assertEquals((await post(h, body(h), "WRONGTKN23456789ABCD")).status, 401);
  assertEquals((await getDevice(deviceId)).last_ingest_at, null);
});

it("accepts the token typed in lower case", async () => {
  const { h } = await arrange();
  assertEquals((await post(h, body(h), TEST_TOKEN.toLowerCase())).status, 200);
});

it("answers 405 to anything but POST", async () => {
  const { h } = await arrange();
  const res = await handleIngest(new Request("http://localhost/ingest"), h.deps);
  assertEquals(res.status, 405);
});

it("answers 400 to a body that is not JSON or fails the envelope", async () => {
  const { h, deviceId } = await arrange();
  assertEquals((await post(h, "{not json")).status, 400);
  const res = await post(h, { status: statusOk() }); // no sent_at
  assertEquals(res.status, 400);
  assertEquals(res.json.error, "bad_request");
  assertEquals((await getDevice(deviceId)).last_ingest_at, null);
});

it("a heartbeat records the status and marks first contact", async () => {
  const { h, deviceId } = await arrange();
  const res = await post(h, body(h, {
    status: statusOk({ battery_pct: 64, charging: true, battery_exempt: false, app_version: "1.2.3" }),
  }));
  assertEquals(res.status, 200);
  assertEquals(res.json, {
    mode: "normal", live_remaining_s: 0, accepted_ids: [], rejected_ids: [], notified_event_ids: [],
  });
  const d = await getDevice(deviceId);
  assertEquals(ms(d.last_ingest_at), h.clock.ms);
  assertEquals(ms(d.location_expected_since), h.clock.ms);
  assertEquals(
    [d.last_battery_pct, d.last_charging, d.battery_exempt, d.app_version],
    [64, true, false, "1.2.3"],
  );
  assertEquals(
    [d.location_enabled, d.permission, d.precise, d.reported_mode],
    [true, "always", true, "normal"],
  );
  assertEquals(await getAlerts(deviceId), []);
  assertEquals(h.net.calls.length, 0);
});

it("later requests move last_ingest_at but not location_expected_since", async () => {
  const { h, deviceId } = await arrange();
  await post(h, body(h));
  h.clock.advance(HOUR);
  await post(h, body(h, { status: statusOk({ mode: "live" }) }));
  const d = await getDevice(deviceId);
  assertEquals(ms(d.last_ingest_at), h.clock.ms);
  assertEquals(ms(d.location_expected_since), h.clock.ms - HOUR);
  assertEquals(d.reported_mode, "live");
});

it("stores fixes with the server receive time and tracks the newest location", async () => {
  const { h, deviceId } = await arrange();
  const older = fix(h.clock, {
    recorded_at: h.clock.iso(-30 * MIN), location_time: h.clock.iso(-30 * MIN),
  });
  const newer = fix(h.clock, {
    recorded_at: h.clock.iso(-4 * MIN), location_time: h.clock.iso(-5 * MIN),
    fresh: false, provider: "gps",
  });
  const res = await post(h, body(h, { fixes: [older, newer] }));
  assertEquals(res.json.accepted_ids, [older.id, newer.id]);
  const rows = await fixRows(deviceId);
  assertEquals(rows.map((r) => r.id), [older.id, newer.id]);
  const row = rows[1];
  assertEquals(ms(row.received_at), h.clock.ms);
  assertEquals(ms(row.recorded_at), h.clock.ms - 4 * MIN);
  assertEquals(ms(row.location_time), h.clock.ms - 5 * MIN);
  assertEquals(
    [row.lat, row.lon, row.accuracy_m, row.provider, row.fresh, row.battery_pct, row.charging, row.mode],
    [41.3851, 2.1734, 12, "gps", false, 82, false, "normal"],
  );
  assertEquals(ms((await getDevice(deviceId)).last_location_time), h.clock.ms - 5 * MIN);
});

it("a repeated fix id is accepted again and stored once", async () => {
  const { h, deviceId } = await arrange();
  const f = fix(h.clock);
  await post(h, body(h, { fixes: [f] }));
  const res = await post(h, body(h, { fixes: [{ ...f, lat: 10 }] }));
  assertEquals(res.json.accepted_ids, [f.id]);
  const rows = await fixRows(deviceId);
  assertEquals(rows.length, 1);
  assertEquals(rows[0].lat, 41.3851);
});

it("an old fix arriving late never moves last_location_time backwards", async () => {
  const { h, deviceId } = await arrange();
  await post(h, body(h, { fixes: [fix(h.clock, { location_time: h.clock.iso(-5 * MIN) })] }));
  await post(h, body(h, { fixes: [fix(h.clock, { location_time: h.clock.iso(-3 * HOUR) })] }));
  assertEquals((await fixRows(deviceId)).length, 2);
  assertEquals(ms((await getDevice(deviceId)).last_location_time), h.clock.ms - 5 * MIN);
});

it("rejects invalid fixes one by one and stores the rest", async () => {
  const { h, deviceId } = await arrange();
  const good = fix(h.clock);
  const bad = fix(h.clock, { lat: 123 });
  const res = await post(h, body(h, { fixes: [bad, good] }));
  assertEquals(res.status, 200);
  assertEquals(res.json.accepted_ids, [good.id]);
  assertEquals(res.json.rejected_ids, [bad.id]);
  assertEquals((await fixRows(deviceId)).map((r) => r.id), [good.id]);
});

it("corrects a phone clock that is an hour behind before storing", async () => {
  const { h, deviceId } = await arrange();
  const f = fix(h.clock, {
    recorded_at: h.clock.iso(-HOUR - 10 * MIN), location_time: h.clock.iso(-HOUR - 10 * MIN),
  });
  await post(h, body(h, { sent_at: h.clock.iso(-HOUR), fixes: [f] }));
  assertEquals(ms((await fixRows(deviceId))[0].location_time), h.clock.ms - 10 * MIN);
  assertEquals(ms((await getDevice(deviceId)).last_location_time), h.clock.ms - 10 * MIN);
});

it("never stores a time in the future", async () => {
  const { h, deviceId } = await arrange();
  const f = fix(h.clock, { recorded_at: h.clock.iso(MIN), location_time: h.clock.iso(MIN) });
  await post(h, body(h, { fixes: [f] }));
  const row = (await fixRows(deviceId))[0];
  assertEquals(ms(row.location_time), h.clock.ms);
  assertEquals(ms(row.recorded_at), h.clock.ms);
  assertEquals(ms((await getDevice(deviceId)).last_location_time), h.clock.ms);
});

it("stores the push token and keeps it when a later request omits it", async () => {
  const { h, deviceId } = await arrange();
  await post(h, body(h, { fcm_token: "push-token-1" }));
  await post(h, body(h));
  assertEquals((await getDevice(deviceId)).fcm_token, "push-token-1");
  await post(h, body(h, { fcm_token: "push-token-2" }));
  assertEquals((await getDevice(deviceId)).fcm_token, "push-token-2");
});

it("the minimal form counts as contact and leaves the status columns alone", async () => {
  const { h, deviceId } = await arrange();
  await post(h, body(h, {
    status: statusOk({ battery_pct: 40, mode: "live", app_version: "2.0.0" }),
  }));
  h.clock.advance(10 * MIN);
  const res = await post(h, { sent_at: h.clock.iso() });
  assertEquals(res.status, 200);
  const d = await getDevice(deviceId);
  assertEquals(ms(d.last_ingest_at), h.clock.ms);
  assertEquals(
    [d.last_battery_pct, d.reported_mode, d.app_version, d.location_enabled, d.permission, d.precise],
    [40, "live", "2.0.0", true, "always", true],
  );
});

it("reports the effective mode, even before the watchdog has expired it", async () => {
  const { h, deviceId } = await arrange();
  await setDevice(deviceId, {
    mode: "live", live_until: h.clock.iso(10 * MIN), live_started_at: h.clock.iso(-20 * MIN),
  });
  let res = await post(h, body(h));
  assertEquals([res.json.mode, res.json.live_remaining_s], ["live", 600]);
  h.clock.advance(10 * MIN + 1000);
  res = await post(h, body(h));
  assertEquals([res.json.mode, res.json.live_remaining_s], ["normal", 0]);
  assertEquals((await getDevice(deviceId)).mode, "live"); // only the watchdog rewrites the row
});
