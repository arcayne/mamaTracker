import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { deliver, deliverAll } from "../_shared/notify.ts";
import { admin, createTestDevice, harness, type Harness, it, must, resetDb } from "./helpers.ts";

const FAR = Number.MAX_SAFE_INTEGER; // a deadline that never arrives

async function arrange(): Promise<{ h: Harness; deviceId: string }> {
  await resetDb();
  return { h: harness(), deviceId: await createTestDevice({ last_battery_pct: 70 }) };
}

async function openAlert(h: Harness, deviceId: string, kind = "silent"): Promise<string> {
  return must(
    await admin.rpc("open_condition_alert", {
      p_device_id: deviceId, p_kind: kind, p_now: h.clock.iso(), p_battery: 70,
    }),
  ) as string;
}

async function row(id: string) {
  return must(await admin.from("notifications").select("*").eq("id", id).single()) as Record<string, any>;
}

it("deliver sends one message to the group and marks the row sent", async () => {
  const { h, deviceId } = await arrange();
  const nid = await openAlert(h, deviceId);
  assertEquals(await deliver(h.deps, nid, 1, FAR), true);
  const [call] = h.net.telegram();
  assertEquals(call.url, "https://api.telegram.org/bot123456:TEST-BOT-TOKEN/sendMessage");
  assertEquals(call.method, "POST");
  const body = JSON.parse(call.body);
  assertEquals(body.chat_id, "-1001234567890");
  assertStringIncludes(body.text, "phone silent");
  const r = await row(nid);
  assertEquals(Date.parse(r.sent_at), h.clock.ms);
  assertEquals(r.attempts, 1);
});

it("opened and resolved messages are tracked separately", async () => {
  const { h, deviceId } = await arrange();
  const openedId = await openAlert(h, deviceId);
  await deliver(h.deps, openedId, 1, FAR);
  h.clock.advance(3_600_000);
  const resolvedId = must(
    await admin.rpc("resolve_condition_alert", {
      p_device_id: deviceId, p_kind: "silent", p_now: h.clock.iso(), p_notify: true,
    }),
  ) as string;
  assert((await row(openedId)).sent_at);
  assertEquals((await row(resolvedId)).sent_at, null);
  assertEquals(await deliver(h.deps, resolvedId, 1, FAR), true);
  const texts = h.net.telegramTexts();
  assertEquals(texts.length, 2);
  assertStringIncludes(texts[0], "phone silent");
  assertStringIncludes(texts[1], "back in contact");
});

it("a failed send is recorded and leaves the row unsent", async () => {
  const { h, deviceId } = await arrange();
  const nid = await openAlert(h, deviceId);
  h.net.telegramFailures = 1;
  assertEquals(await deliver(h.deps, nid, 1, FAR), false);
  const r = await row(nid);
  assertEquals(r.sent_at, null);
  assertEquals(r.attempts, 1);
  assertStringIncludes(r.last_error, "HTTP 500");
});

it("a network error is recorded without leaking the bot token", async () => {
  const { h, deviceId } = await arrange();
  const nid = await openAlert(h, deviceId);
  h.deps.fetch = () =>
    Promise.reject(new Error("connect failed: https://api.telegram.org/bot123456:TEST-BOT-TOKEN/x"));
  assertEquals(await deliver(h.deps, nid, 1, FAR), false);
  const r = await row(nid);
  assertStringIncludes(r.last_error, "connect failed");
  assert(!r.last_error.includes("TEST-BOT-TOKEN"));
});

it("up to three attempts are made under one claim", async () => {
  const { h, deviceId } = await arrange();
  const nid = await openAlert(h, deviceId);
  h.net.telegramFailures = 2;
  assertEquals(await deliver(h.deps, nid, 3, FAR), true);
  assertEquals(h.net.telegram().length, 3);
  assertEquals((await row(nid)).attempts, 3);
});

it("after three failures the row waits for the next claim window", async () => {
  const { h, deviceId } = await arrange();
  const nid = await openAlert(h, deviceId);
  h.net.telegramFailures = 3;
  assertEquals(await deliver(h.deps, nid, 3, FAR), false);
  assertEquals(h.net.telegram().length, 3);
  assertEquals(await deliver(h.deps, nid, 3, FAR), false); // claim still held
  assertEquals(h.net.telegram().length, 3);
  h.clock.advance(61_000);
  assertEquals(await deliver(h.deps, nid, 3, FAR), true);
  assertEquals(h.net.telegram().length, 4);
});

it("a sent row is never sent again", async () => {
  const { h, deviceId } = await arrange();
  const nid = await openAlert(h, deviceId);
  await deliver(h.deps, nid, 1, FAR);
  h.clock.advance(3_600_000);
  assertEquals(await deliver(h.deps, nid, 1, FAR), false);
  assertEquals(h.net.telegram().length, 1);
});

it("an SOS message sent after acknowledgement says so", async () => {
  const { h, deviceId } = await arrange();
  const alert = must(
    await admin.from("alerts").insert({
      device_id: deviceId, kind: "sos", event_id: crypto.randomUUID(),
      opened_at: h.clock.iso(), resolved_at: h.clock.iso(60_000),
    }).select("id").single(),
  ) as { id: string };
  const n = must(
    await admin.from("notifications").insert({
      alert_id: alert.id, phase: "opened", created_at: h.clock.iso(),
    }).select("id").single(),
  ) as { id: string };
  h.clock.advance(120_000);
  await deliver(h.deps, n.id, 1, FAR);
  assertStringIncludes(h.net.telegramTexts()[0], "already acknowledged");
});

it("deliverAll sends every row in order", async () => {
  const { h, deviceId } = await arrange();
  const a = await openAlert(h, deviceId, "silent");
  const b = await openAlert(h, deviceId, "location_off");
  await deliverAll(h.deps, [{ id: a, attempts: 1 }, { id: b, attempts: 1 }]);
  const texts = h.net.telegramTexts();
  assertStringIncludes(texts[0], "phone silent");
  assertStringIncludes(texts[1], "location switched off");
});

it("deliverAll with no time budget sends nothing and claims nothing", async () => {
  const { h, deviceId } = await arrange();
  const nid = await openAlert(h, deviceId);
  await deliverAll(h.deps, [{ id: nid, attempts: 3 }], 0);
  assertEquals(h.net.telegram().length, 0);
  assertEquals((await row(nid)).last_attempt_at, null);
});

it("deliverAll carries on after one row throws", async () => {
  const { h, deviceId } = await arrange();
  const nid = await openAlert(h, deviceId);
  await deliverAll(h.deps, [{ id: "not-a-uuid", attempts: 1 }, { id: nid, attempts: 1 }]);
  assert((await row(nid)).sent_at);
});
