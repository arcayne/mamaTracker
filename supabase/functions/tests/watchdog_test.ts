import { assert, assertEquals } from "jsr:@std/assert@1";
import { handleWatchdog } from "../watchdog/handler.ts";
import {
  admin, BASE_MS, breakRpc, createTestDevice, DAY, getAlerts, getDevice, type Harness, harness, HOUR,
  insertFix, it, MIN, must, resetDb, setDevice,
} from "./helpers.ts";

const SECRET = "test-cron-secret";

/** ISO time relative to the moment every test clock starts at. */
const at = (offsetMs: number) => new Date(BASE_MS + offsetMs).toISOString();

async function arrange(overrides: Record<string, unknown> = {}) {
  await resetDb();
  const h = harness();
  const deviceId = await createTestDevice(overrides);
  return { h, deviceId };
}

async function run(h: Harness, secret: string | null = SECRET) {
  const headers: Record<string, string> = {};
  if (secret !== null) headers["X-Cron-Secret"] = secret;
  const res = await handleWatchdog(
    new Request("http://localhost/watchdog", { method: "POST", headers }),
    h.deps,
  );
  return { status: res.status, json: await res.json() as Record<string, any> };
}

const kinds = async (deviceId: string) => (await getAlerts(deviceId)).map((a) => a.kind);
const firstLines = (h: Harness) => h.net.telegramTexts().map((t) => t.split("\n")[0]);

/** Opens a condition alert directly, leaving its message unsent. */
async function openDirect(h: Harness, deviceId: string, kind = "location_off"): Promise<string> {
  return must(
    await admin.rpc("open_condition_alert", {
      p_device_id: deviceId, p_kind: kind, p_now: h.clock.iso(), p_battery: 70,
    }),
  ) as string;
}

async function notification(id: string) {
  return must(
    await admin.from("notifications").select("*").eq("id", id).single(),
  ) as Record<string, any>;
}

/** A live session that began 10 minutes ago and has 20 minutes left. */
const LIVE = { mode: "live", live_until: at(20 * MIN), live_started_at: at(-10 * MIN) };

/** A phone that checked in 10 minutes ago and has been expected to report locations for days. */
const IN_CONTACT = {
  last_ingest_at: at(-10 * MIN), location_expected_since: at(-5 * DAY), last_battery_pct: 64,
};

// --- Access ---

it("refuses a call without the right secret and does nothing", async () => {
  const { h, deviceId } = await arrange({ last_ingest_at: at(-3 * HOUR) });
  assertEquals((await run(h, null)).status, 401);
  assertEquals((await run(h, "wrong-secret")).status, 401);
  h.deps.env.cronSecret = "";
  assertEquals((await run(h, "")).status, 401); // an unset secret must not open the door
  assertEquals(await getAlerts(deviceId), []);
  assertEquals(h.net.calls.length, 0);
});

const lastOk = async () =>
  (must(await admin.from("watchdog_status").select("last_ok_at").single()) as {
    last_ok_at: string | null;
  }).last_ok_at;

it("a complete run records its time, so the dashboard can tell when the watchdog has stopped", async () => {
  const { h } = await arrange();
  assertEquals(await lastOk(), null);
  assertEquals((await run(h)).status, 200);
  assertEquals(Date.parse((await lastOk())!), h.clock.ms);
  h.clock.advance(5 * MIN);
  assertEquals((await run(h)).status, 200);
  assertEquals(Date.parse((await lastOk())!), h.clock.ms);
});

it("a refused or failed run records nothing", async () => {
  const { h } = await arrange();
  assertEquals((await run(h, "wrong-secret")).status, 401);
  assertEquals(await lastOk(), null);
  // The rules fail: the run answers 500 and must not count as a good one.
  breakRpc(h, "watchdog_apply");
  assertEquals((await run(h)).status, 500);
  assertEquals(await lastOk(), null);
});

it("answers 405 to anything but POST", async () => {
  const h = harness();
  const res = await handleWatchdog(
    new Request("http://localhost/watchdog", { headers: { "X-Cron-Secret": SECRET } }),
    h.deps,
  );
  assertEquals(res.status, 405);
});

// --- Step 1: live expiry ---

it("an expired live session goes back to normal; a running one is left alone", async () => {
  const { h, deviceId } = await arrange({
    mode: "live", live_until: at(1000), live_started_at: at(-29 * MIN),
    reported_mode: "live", last_ingest_at: at(-MIN),
  });
  assertEquals((await run(h)).json, { expired: 0, silent: 0, stale_location: 0 });
  assertEquals((await getDevice(deviceId)).mode, "live");
  h.clock.advance(1000); // live_until is this very moment
  assertEquals((await run(h)).json.expired, 1);
  const d = await getDevice(deviceId);
  assertEquals([d.mode, d.live_until, d.live_started_at], ["normal", null, null]);
});

it("live expiry happens before the silent check", async () => {
  // Six minutes of silence would be an alert in live mode, but the session is over.
  const { h, deviceId } = await arrange({
    mode: "live", live_until: at(-1000), live_started_at: at(-31 * MIN),
    reported_mode: "live", last_ingest_at: at(-6 * MIN),
  });
  assertEquals((await run(h)).json, { expired: 1, silent: 0, stale_location: 0 });
  assertEquals(await getAlerts(deviceId), []);
});

// --- Step 2: silent ---

it("silent opens once the phone has been quiet for more than 2 hours", async () => {
  const { h, deviceId } = await arrange({ last_ingest_at: at(-2 * HOUR), last_battery_pct: 41 });
  await insertFix(deviceId, at(-2 * HOUR));
  assertEquals((await run(h)).json.silent, 0); // exactly 2 hours is not yet silent
  assertEquals(await getAlerts(deviceId), []);
  h.clock.advance(1000);
  assertEquals((await run(h)).json, { expired: 0, silent: 1, stale_location: 0 });
  const [alert] = await getAlerts(deviceId);
  assertEquals(alert.kind, "silent");
  assertEquals(Date.parse(alert.opened_at), h.clock.ms);
  assertEquals([alert.lat, alert.lon, alert.battery_pct], [41.3851, 2.1734, 41]);
  assertEquals(Date.parse(alert.position_time), BASE_MS - 2 * HOUR);
  assertEquals(alert.notifications.length, 1);
  assert(alert.notifications[0].sent_at);
  assertEquals(firstLines(h), ["⚠️ phone silent: Mum's phone"]);
});

it("a second run opens nothing new and sends nothing twice", async () => {
  const { h, deviceId } = await arrange({ last_ingest_at: at(-3 * HOUR) });
  await run(h);
  h.clock.advance(5 * MIN);
  assertEquals((await run(h)).json.silent, 0);
  assertEquals((await getAlerts(deviceId)).length, 1);
  assertEquals(h.net.telegram().length, 1);
});

it("silent opens after 5 minutes once the phone has reported live", async () => {
  const { h, deviceId } = await arrange({
    ...LIVE, reported_mode: "live", last_ingest_at: at(-5 * MIN),
  });
  assertEquals((await run(h)).json.silent, 0); // exactly 5 minutes
  h.clock.advance(1000);
  assertEquals((await run(h)).json.silent, 1);
  assertEquals(await kinds(deviceId), ["silent"]);
  assertEquals((await getDevice(deviceId)).mode, "live");
  // An SOS starts the session and records the contact in the same instant. Contact at the very
  // start of the session counts, so a phone that goes quiet right after an SOS is noticed fast.
  const sos = await arrange({
    ...LIVE, live_started_at: at(-5 * MIN - 1000), reported_mode: "live",
    last_ingest_at: at(-5 * MIN - 1000),
  });
  assertEquals((await run(sos.h)).json.silent, 1);
  assertEquals(await kinds(sos.deviceId), ["silent"]);
});

it("a phone that has not reported live keeps the 2-hour threshold", async () => {
  // The push was missed: the server says live, the phone still runs hourly.
  const { h, deviceId } = await arrange({
    ...LIVE, reported_mode: "normal", last_ingest_at: at(-6 * MIN),
  });
  assertEquals((await run(h)).json.silent, 0);
  assertEquals(await getAlerts(deviceId), []);
});

it("a reported live left from an earlier session keeps the 2-hour threshold", async () => {
  // Last contact was before this session's Start, so reported_mode says nothing about it.
  const { h, deviceId } = await arrange({
    ...LIVE, reported_mode: "live", last_ingest_at: at(-30 * MIN),
  });
  assertEquals((await run(h)).json.silent, 0);
  assertEquals(await getAlerts(deviceId), []);
  await setDevice(deviceId, { last_ingest_at: at(-2 * HOUR - 1000) });
  assertEquals((await run(h)).json.silent, 1);
});

it("a device that has never been in contact raises nothing", async () => {
  const { h, deviceId } = await arrange();
  h.clock.advance(10 * DAY);
  assertEquals((await run(h)).json, { expired: 0, silent: 0, stale_location: 0 });
  assertEquals(await getAlerts(deviceId), []);
  assertEquals(h.net.calls.length, 0);
});

// --- Step 3: stale_location ---

it("stale_location opens once the newest location is more than 3 hours old", async () => {
  const { h, deviceId } = await arrange(IN_CONTACT);
  await insertFix(deviceId, at(-3 * HOUR));
  assertEquals((await run(h)).json.stale_location, 0); // exactly 3 hours
  h.clock.advance(1000);
  assertEquals((await run(h)).json, { expired: 0, silent: 0, stale_location: 1 });
  const [alert] = await getAlerts(deviceId);
  assertEquals(alert.kind, "stale_location");
  assertEquals([alert.lat, alert.lon, alert.battery_pct], [41.3851, 2.1734, 64]);
  assertEquals(Date.parse(alert.position_time), BASE_MS - 3 * HOUR);
  assertEquals(firstLines(h), ["⚠️ location not updating: Mum's phone"]);
});

it("no stale_location within 3 hours of a recovery, even when the newest location is older", async () => {
  const { h, deviceId } = await arrange({ ...IN_CONTACT, location_expected_since: at(-3 * HOUR) });
  await insertFix(deviceId, at(-10 * HOUR));
  assertEquals((await run(h)).json.stale_location, 0);
  h.clock.advance(1000);
  assertEquals((await run(h)).json.stale_location, 1);
});

it("stale_location opens from location_expected_since alone when no location ever came", async () => {
  const { h, deviceId } = await arrange({
    ...IN_CONTACT, location_expected_since: at(-3 * HOUR - 1000),
  });
  assertEquals((await run(h)).json.stale_location, 1);
  const [alert] = await getAlerts(deviceId);
  assertEquals([alert.lat, alert.lon, alert.position_time], [null, null, null]);
});

it("no stale_location while silent is open", async () => {
  const { h, deviceId } = await arrange({ ...IN_CONTACT, last_ingest_at: at(-3 * HOUR) });
  await insertFix(deviceId, at(-4 * HOUR));
  assertEquals((await run(h)).json, { expired: 0, silent: 1, stale_location: 0 });
  h.clock.advance(5 * MIN);
  assertEquals((await run(h)).json.stale_location, 0);
  assertEquals(await kinds(deviceId), ["silent"]);
});

it("no stale_location while location is off, permission is reduced or precision is off", async () => {
  for (const status of [
    { location_enabled: false },
    { permission: "while_in_use" },
    { permission: "denied" },
    { precise: false },
  ]) {
    const { h, deviceId } = await arrange({ ...IN_CONTACT, ...status });
    await insertFix(deviceId, at(-4 * HOUR));
    assertEquals((await run(h)).json.stale_location, 0, JSON.stringify(status));
    assertEquals(await getAlerts(deviceId), []);
  }
});

// --- Step 4: notification retry ---

it("a run sends notifications that are still unsent", async () => {
  const { h, deviceId } = await arrange();
  const nid = await openDirect(h, deviceId);
  h.clock.advance(4 * MIN);
  assertEquals((await run(h)).status, 200);
  assertEquals(Date.parse((await notification(nid)).sent_at), h.clock.ms);
  assertEquals(firstLines(h), ["⚠️ location switched off: Mum's phone"]);
});

it("a failed send is retried by a later run, once the 60-second claim has lapsed", async () => {
  const { h, deviceId } = await arrange();
  const nid = await openDirect(h, deviceId);
  h.net.telegramFailures = 2;
  assertEquals((await run(h)).status, 200); // a failed send is not a failed run
  assertEquals(h.net.telegram().length, 1); // one attempt per run
  assertEquals((await notification(nid)).sent_at, null);
  h.net.telegramFailures = 0;
  h.clock.advance(60_000);
  await run(h); // the claim is still held at exactly 60 seconds
  assertEquals(h.net.telegram().length, 1);
  h.clock.advance(1000);
  await run(h);
  assertEquals(h.net.telegram().length, 2);
  const n = await notification(nid);
  assert(n.sent_at);
  assertEquals(n.attempts, 2);
});

it("notifications older than 24 hours are no longer retried", async () => {
  const { h, deviceId } = await arrange();
  const nid = await openDirect(h, deviceId);
  h.net.telegramFailures = 1;
  await run(h);
  h.clock.advance(DAY);
  await run(h);
  assertEquals(h.net.telegram().length, 1);
  assertEquals((await notification(nid)).sent_at, null);
});

it("an unsent SOS message goes out before older condition messages", async () => {
  const { h, deviceId } = await arrange();
  await openDirect(h, deviceId);
  h.clock.advance(MIN);
  const alert = must(
    await admin.from("alerts").insert({
      device_id: deviceId, kind: "sos", event_id: crypto.randomUUID(), opened_at: h.clock.iso(),
    }).select("id").single(),
  ) as { id: string };
  must(
    await admin.from("notifications").insert({
      alert_id: alert.id, phase: "opened", created_at: h.clock.iso(),
    }).select("id"),
  );
  await run(h);
  assertEquals(firstLines(h), ["🆘 SOS: Mum's phone", "⚠️ location switched off: Mum's phone"]);
});

it("two runs at the same moment open one alert and send one message", async () => {
  const { h, deviceId } = await arrange({ last_ingest_at: at(-3 * HOUR) });
  const results = await Promise.all([run(h), run(h)]);
  assertEquals(results.map((r) => r.status), [200, 200]);
  assertEquals(results.map((r) => r.json.silent).sort(), [0, 1]);
  assertEquals((await getAlerts(deviceId)).length, 1);
  assertEquals(h.net.telegram().length, 1);
});

it("still retries notifications when the rules fail, then answers 500", async () => {
  const { h, deviceId } = await arrange();
  const nid = await openDirect(h, deviceId);
  h.deps.db = {
    rpc: (fn: string, args: Record<string, unknown>) =>
      fn === "watchdog_apply"
        ? Promise.resolve({ data: null, error: { message: "boom" } })
        : admin.rpc(fn, args),
  } as unknown as typeof admin;
  const res = await run(h);
  assertEquals([res.status, res.json], [500, { error: "server_error" }]);
  assert((await notification(nid)).sent_at);
});
