import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  admin, breakRpc, getAlerts, getDevice, type Harness, HOUR, it, MIN, must, setDevice,
} from "./helpers.ts";
import { arrange, body, fix, ms, post, sos, statusOk } from "./ingest_helpers.ts";

it("a new SOS opens an alert, tells the admins and switches to live", async () => {
  const { h, deviceId } = await arrange();
  const e = sos(h.clock);
  const res = await post(h, body(h, { events: [e] }));
  assertEquals(res.status, 200);
  assertEquals(res.json, {
    mode: "live", live_remaining_s: 1800, accepted_ids: [e.id], rejected_ids: [],
    notified_event_ids: [e.id],
  });

  const alerts = await getAlerts(deviceId);
  assertEquals(alerts.length, 1);
  const alert = alerts[0];
  assertEquals([alert.kind, alert.event_id, alert.resolved_at], ["sos", e.id, null]);
  assertEquals(ms(alert.opened_at), h.clock.ms);
  assertEquals([alert.lat, alert.lon, alert.accuracy_m, alert.battery_pct], [41.4, 2.2, 8, 82]);
  assertEquals(ms(alert.position_time), h.clock.ms - MIN);
  assertEquals(alert.notifications.length, 1);
  const n = alert.notifications[0];
  assertEquals([n.phase, n.attempts], ["opened", 1]);
  assertEquals(ms(n.created_at), h.clock.ms);
  assertEquals(ms(n.sent_at), h.clock.ms);

  const d = await getDevice(deviceId);
  assertEquals(d.mode, "live");
  assertEquals(ms(d.live_until), h.clock.ms + 30 * MIN);
  assertEquals(ms(d.live_started_at), h.clock.ms);

  const texts = h.net.telegramTexts();
  assertEquals(texts.length, 1);
  assert(texts[0].startsWith("🆘 SOS: Mum's phone"));
  assert(texts[0].includes("https://www.google.com/maps?q=41.40000,2.20000"));
  assert(texts[0].includes("Battery: 82%"));
});

it("an SOS with no position of its own takes the newest stored fix", async () => {
  const { h, deviceId } = await arrange();
  const f = fix(h.clock, { location_time: h.clock.iso(-5 * MIN) });
  const e = sos(h.clock, { lat: null, lon: null, accuracy_m: null, location_time: null });
  await post(h, body(h, { events: [e], fixes: [f] }));
  const [alert] = await getAlerts(deviceId);
  assertEquals([alert.lat, alert.lon, alert.accuracy_m], [41.3851, 2.1734, 12]);
  assertEquals(ms(alert.position_time), h.clock.ms - 5 * MIN);
});

it("an SOS with no position and no stored fix still goes out", async () => {
  const { h, deviceId } = await arrange();
  const e = sos(h.clock, { lat: null, lon: null, accuracy_m: null, location_time: null });
  const res = await post(h, body(h, { events: [e] }));
  assertEquals(res.json.notified_event_ids, [e.id]);
  const [alert] = await getAlerts(deviceId);
  assertEquals([alert.lat, alert.lon, alert.position_time], [null, null, null]);
  assert(h.net.telegramTexts()[0].includes("Last position: unknown"));
});

it("a flawed SOS is coerced, never rejected", async () => {
  const { h, deviceId } = await arrange();
  const e = sos(h.clock, { occurred_at: "yesterday", lat: 999, accuracy_m: -5 });
  const res = await post(h, body(h, { events: [e] }));
  assertEquals(res.json.accepted_ids, [e.id]);
  assertEquals(res.json.rejected_ids, []);
  assertEquals(res.json.notified_event_ids, [e.id]);
  const [alert] = await getAlerts(deviceId);
  assertEquals(ms(alert.opened_at), h.clock.ms);  // unreadable time becomes "now"
  assertEquals([alert.lat, alert.lon], [null, null]); // bad position dropped, no fix to borrow
});

it("the minimal-form SOS is accepted and leaves the status columns alone", async () => {
  const { h, deviceId } = await arrange();
  await post(h, body(h, { status: statusOk({ battery_pct: 40, app_version: "2.0.0" }) }));
  h.clock.advance(10 * MIN);
  const id = crypto.randomUUID();
  const res = await post(h, { sent_at: h.clock.iso(), events: [{ id, kind: "sos" }] });
  assertEquals(res.status, 200);
  assertEquals(res.json.accepted_ids, [id]);
  assertEquals(res.json.notified_event_ids, [id]);
  assertEquals(res.json.mode, "live");
  const [alert] = await getAlerts(deviceId);
  assertEquals(ms(alert.opened_at), h.clock.ms);
  assertEquals(alert.battery_pct, 40); // the last level the phone reported
  const d = await getDevice(deviceId);
  assertEquals(
    [d.last_battery_pct, d.app_version, d.reported_mode, d.location_enabled, d.permission],
    [40, "2.0.0", "normal", true, "always"],
  );
});

it("a duplicate SOS opens nothing new, sends nothing new and does not extend live", async () => {
  const { h, deviceId } = await arrange();
  const e = sos(h.clock);
  await post(h, body(h, { events: [e] }));
  h.clock.advance(2 * MIN);
  const res = await post(h, body(h, { events: [e] }));
  assertEquals(res.json.accepted_ids, [e.id]);
  assertEquals(res.json.notified_event_ids, [e.id]);
  assertEquals(res.json.live_remaining_s, 28 * 60);
  assertEquals((await getAlerts(deviceId)).length, 1);
  assertEquals(h.net.telegram().length, 1);
  assertEquals(ms((await getDevice(deviceId)).live_until), h.clock.ms + 28 * MIN);
});

it("a second SOS while one is open notifies again and keeps the session start", async () => {
  const { h, deviceId } = await arrange();
  await post(h, body(h, { events: [sos(h.clock)] }));
  h.clock.advance(10 * MIN);
  const second = sos(h.clock);
  const res = await post(h, body(h, { events: [second] }));
  assertEquals(res.json.notified_event_ids, [second.id]);
  const alerts = await getAlerts(deviceId);
  assertEquals(alerts.map((a) => [a.kind, a.resolved_at]), [["sos", null], ["sos", null]]);
  assertEquals(h.net.telegram().length, 2);
  const d = await getDevice(deviceId);
  assertEquals(ms(d.live_started_at), h.clock.ms - 10 * MIN);
  assertEquals(ms(d.live_until), h.clock.ms + 30 * MIN);
});

it("notified_event_ids stays empty when all three sends fail", async () => {
  const { h, deviceId } = await arrange();
  h.net.telegramFailures = 3;
  const e = sos(h.clock);
  const res = await post(h, body(h, { events: [e] }));
  assertEquals(res.status, 200);
  assertEquals(res.json.accepted_ids, [e.id]);
  assertEquals(res.json.notified_event_ids, []);
  assertEquals(res.json.mode, "live");
  assertEquals(h.net.telegram().length, 3);
  const [alert] = await getAlerts(deviceId);
  const n = alert.notifications[0];
  assertEquals([n.attempts, n.sent_at], [3, null]);
  assert(n.last_error.startsWith("HTTP 500"));
});

it("a duplicate SOS retries the unsent message once the claim window has passed", async () => {
  const { h, deviceId } = await arrange();
  h.net.telegramFailures = 3;
  const e = sos(h.clock);
  await post(h, body(h, { events: [e] }));

  h.clock.advance(10_000); // inside the 60-second claim: no new attempt
  let res = await post(h, body(h, { events: [e] }));
  assertEquals(res.json.notified_event_ids, []);
  assertEquals(h.net.telegram().length, 3);

  h.clock.advance(61_000);
  res = await post(h, body(h, { events: [e] }));
  assertEquals(res.json.notified_event_ids, [e.id]);
  assertEquals(h.net.telegram().length, 4);
  const [alert] = await getAlerts(deviceId);
  assertEquals(alert.notifications.length, 1);
  assertEquals(alert.notifications[0].attempts, 4);
  assertEquals(ms(alert.notifications[0].sent_at), h.clock.ms);
});

it("an acknowledgement fills notified_event_ids even if the message never went out", async () => {
  const { h, deviceId } = await arrange();
  h.net.telegramFailures = 3;
  const e = sos(h.clock);
  await post(h, body(h, { events: [e] }));
  const [alert] = await getAlerts(deviceId);
  must(
    await admin.from("alerts").update({ resolved_at: h.clock.iso() }).eq("id", alert.id)
      .select("id"),
  );
  h.clock.advance(10_000);
  const res = await post(h, body(h, { events: [e] }));
  assertEquals(res.json.notified_event_ids, [e.id]);
  assertEquals(h.net.telegram().length, 3);
});

it("an SOS message more than 24 hours old is no longer retried", async () => {
  const { h } = await arrange();
  h.net.telegramFailures = 3;
  const e = sos(h.clock);
  await post(h, body(h, { events: [e] }));
  assertEquals(h.net.telegram().length, 3);
  h.clock.advance(24 * HOUR);
  const res = await post(h, body(h, { events: [e] }));
  assertEquals(res.json.accepted_ids, [e.id]);
  assertEquals(res.json.notified_event_ids, []);
  assertEquals(h.net.telegram().length, 3);
});

it("an SOS during a live session keeps its start and never shortens it", async () => {
  const { h, deviceId } = await arrange({ mode: "live" });
  await setDevice(deviceId, {
    live_until: h.clock.iso(50 * MIN), live_started_at: h.clock.iso(-5 * MIN),
  });
  const res = await post(h, body(h, { events: [sos(h.clock)] }));
  assertEquals((await getAlerts(deviceId)).length, 1);
  assertEquals(res.json.live_remaining_s, 50 * 60);
  const d = await getDevice(deviceId);
  assertEquals(ms(d.live_until), h.clock.ms + 50 * MIN);
  assertEquals(ms(d.live_started_at), h.clock.ms - 5 * MIN);
});

it("an SOS after live has run out starts a new session", async () => {
  const { h, deviceId } = await arrange({ mode: "live" });
  await setDevice(deviceId, {
    live_until: h.clock.iso(-MIN), live_started_at: h.clock.iso(-40 * MIN),
  });
  const res = await post(h, body(h, { events: [sos(h.clock)] }));
  assertEquals([res.json.mode, res.json.live_remaining_s], ["live", 1800]);
  const d = await getDevice(deviceId);
  assertEquals(ms(d.live_until), h.clock.ms + 30 * MIN);
  assertEquals(ms(d.live_started_at), h.clock.ms);
});

it("an event of an unknown kind is rejected and opens nothing", async () => {
  const { h, deviceId } = await arrange();
  const e = sos(h.clock, { kind: "panic" });
  const res = await post(h, body(h, { events: [e] }));
  assertEquals(res.status, 200);
  assertEquals(res.json.accepted_ids, []);
  assertEquals(res.json.rejected_ids, [e.id]);
  assertEquals(res.json.mode, "normal");
  assertEquals(await getAlerts(deviceId), []);
  assertEquals(h.net.calls.length, 0);
});

// The column is double precision: a value this small was once refused by a narrower type.
it("a tiny accuracy is stored and does not stop the SOS", async () => {
  const { h, deviceId } = await arrange();
  const e = sos(h.clock, { accuracy_m: 1e-50 });
  const f = fix(h.clock, { accuracy_m: 1e-50 });
  const res = await post(h, body(h, { events: [e], fixes: [f] }));
  assertEquals(res.status, 200);
  assertEquals(res.json.notified_event_ids, [e.id]);
  assertEquals(res.json.rejected_ids, []);
  const [alert] = await getAlerts(deviceId);
  assertEquals(alert.accuracy_m, 1e-50);
  assertEquals(res.json.accepted_ids, [e.id, f.id]);
});

const breakApply = (h: Harness, fails: (args: Record<string, any>) => boolean) =>
  breakRpc(h, "ingest_apply", fails);

it("when the request cannot be stored, the SOS is stored alone and still goes out", async () => {
  const { h, deviceId } = await arrange();
  const seen = breakApply(h, (a) => a.p_fixes.length > 0);
  const e = sos(h.clock);
  const f = fix(h.clock);
  const res = await post(h, body(h, { events: [e], fixes: [f], fcm_token: "push-1" }));
  assertEquals(res.status, 200);
  // The fix is neither accepted nor rejected, so the phone keeps it.
  assertEquals(res.json.accepted_ids, [e.id]);
  assertEquals(res.json.rejected_ids, []);
  assertEquals(res.json.notified_event_ids, [e.id]);
  assertEquals(res.json.mode, "live");
  assertEquals(seen.length, 2);
  assertEquals([seen[1].p_status, seen[1].p_fcm_token, seen[1].p_fixes], [null, null, []]);
  const [alert] = await getAlerts(deviceId);
  assertEquals([alert.kind, alert.lat, alert.lon], ["sos", 41.4, 2.2]);
  assertEquals(h.net.telegramTexts().length, 1);
});

it("if the SOS position is what cannot be stored, the SOS goes out without it", async () => {
  const { h, deviceId } = await arrange();
  breakApply(h, (a) => a.p_events.some((e: Record<string, unknown>) => e.lat !== null));
  const e = sos(h.clock);
  const res = await post(h, body(h, { events: [e] }));
  assertEquals(res.status, 200);
  assertEquals(res.json.notified_event_ids, [e.id]);
  const [alert] = await getAlerts(deviceId);
  assertEquals([alert.kind, alert.lat, alert.position_time], ["sos", null, null]);
});

it("a request without an SOS that cannot be stored still answers 500, once", async () => {
  const { h } = await arrange();
  const seen = breakApply(h, () => true);
  assertEquals((await post(h, body(h, { fixes: [fix(h.clock)] }))).status, 500);
  assertEquals(seen.length, 1);
});

it("when even the bare SOS cannot be stored the answer is 500", async () => {
  const { h, deviceId } = await arrange();
  const seen = breakApply(h, () => true);
  assertEquals((await post(h, body(h, { events: [sos(h.clock)] }))).status, 500);
  assertEquals(seen.length, 3);
  assertEquals(await getAlerts(deviceId), []);
});
