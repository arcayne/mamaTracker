import { assert, assertEquals } from "jsr:@std/assert@1";
import { admin, breakRpc, getDevice, HOUR, it, must, setDevice } from "./helpers.ts";
import { arrange, body, fix, post, sos, statusOk } from "./ingest_helpers.ts";
import { CURATION_NOTIFY_BUDGET_MS } from "../_shared/constants.ts";
import { applyCuration, curationSendBudget } from "../ingest/curation.ts";
import {
  announced, app, curation, GAME, getApps, SELF, setMark, snapshot,
} from "./curation_helpers.ts";

async function fixCount(deviceId: string): Promise<number> {
  const res = await admin.from("fixes").select("id", { count: "exact", head: true })
    .eq("device_id", deviceId);
  return res.count ?? 0;
}

it("a check-in without a curation block answers exactly as before", async () => {
  const { h, deviceId } = await arrange();
  const res = await post(h, body(h));
  assertEquals(res.status, 200);
  assertEquals("curation" in res.json, false);
  assertEquals((await getDevice(deviceId)).curation_at, null);
});

it("a curation block is stored and the answer carries the switch and the marks", async () => {
  const { h, deviceId } = await arrange();
  const res = await post(h, body(h, { curation: curation({ apps: snapshot(GAME), dnd_on: true }) }));
  assertEquals(res.status, 200);
  assertEquals(res.json.curation, { clearing: false, marks: { [SELF]: "may_notify" } });
  assertEquals((await getApps(deviceId)).map((a) => a.package), [GAME, SELF]);
  const d = await getDevice(deviceId);
  assertEquals(Date.parse(d.curation_at), h.clock.ms);
  assertEquals(d.dnd_on, true);
});

it("the marks and the switch set by an admin reach the phone", async () => {
  const { h, deviceId } = await arrange();
  await post(h, body(h, { curation: curation({ apps: snapshot("com.whatsapp", GAME) }) }));
  await setMark(deviceId, "com.whatsapp", "may_notify");
  await setMark(deviceId, GAME, "silent");
  await setDevice(deviceId, { clearing: true });
  h.clock.advance(HOUR);
  const res = await post(h, body(h, { curation: curation() }));
  assertEquals(res.json.curation, {
    clearing: true,
    marks: { "com.whatsapp": "may_notify", [GAME]: "silent", [SELF]: "may_notify" },
  });
});

it("a new stray is announced on Telegram once, with no position and no battery", async () => {
  const { h, deviceId } = await arrange();
  await post(h, body(h, { curation: curation({ apps: snapshot() }) }));
  assertEquals(h.net.telegramTexts(), []);
  h.clock.advance(HOUR);
  const withGame = curation({ apps: snapshot(app(GAME, { label: "Candy Game" })) });
  await post(h, body(h, { fixes: [fix(h.clock)], curation: withGame }));
  const texts = h.net.telegramTexts();
  assertEquals(texts.length, 1);
  assert(texts[0].startsWith(
    "📦 new app installed: Mum's phone\nCandy Game (com.example.game) appeared on the phone at ",
  ));
  assert(!texts[0].includes("Last position") && !texts[0].includes("Battery"));
  assert(!texts[0].includes("Note:"));
  assertEquals(await announced(deviceId), [GAME]);
  h.clock.advance(HOUR);
  await post(h, body(h, { curation: withGame }));
  assertEquals(h.net.telegramTexts().length, 1);
});

it("the message about a new app says where it came from when the phone reports it", async () => {
  const { h, deviceId } = await arrange();
  await post(h, body(h, { curation: curation({ apps: snapshot() }) }));
  h.clock.advance(HOUR);
  const apps = snapshot(
    app(GAME, { label: "Candy Game", installer: "com.android.vending" }),
    app("com.example.tool", { label: "Tool", installer: "" }),
    app("com.example.plain", { label: "Plain" }),
    app("com.example.odd", { label: "Odd", installer: "not a package" }),
  );
  const res = await post(h, body(h, { curation: curation({ apps }) }));
  assertEquals(res.status, 200);
  const line = (name: string) => h.net.telegramTexts().find((t) => t.includes(name))!.split("\n");
  assertEquals(h.net.telegramTexts().length, 4);
  assertEquals(line("Candy Game")[2], "Installed through the Play Store.");
  assertEquals(line("Tool (")[2], "No installer on record, as when an app is put there by cable.");
  // Not reported, or reported as something that is no package name: the message says nothing.
  assertEquals(line("Plain (").length, 3);
  assertEquals(line("Odd (").length, 3);
  assertEquals(
    (await getApps(deviceId)).map((a) => [a.package, a.installer]),
    [
      ["com.example.game", "com.android.vending"], ["com.example.odd", null],
      ["com.example.plain", null], ["com.example.tool", ""], [SELF, null],
    ],
  );
});

it("losing notification access and Do Not Disturb each say so once and close silently", async () => {
  const { h } = await arrange();
  await post(h, body(h, { curation: curation({ dnd_on: true, notification_access: true }) }));
  h.clock.advance(HOUR);
  const lost = curation({ dnd_on: false, notification_access: false });
  await post(h, body(h, { curation: lost }));
  h.clock.advance(HOUR);
  await post(h, body(h, { curation: lost }));
  const texts = h.net.telegramTexts();
  assertEquals(texts.length, 2);
  assert(texts[0].startsWith("⚠️ Do Not Disturb is off: Mum's phone"));
  assert(texts[1].startsWith("⚠️ notification access lost: Mum's phone"));
  h.clock.advance(HOUR);
  await post(h, body(h, { curation: curation({ dnd_on: true, notification_access: true }) }));
  assertEquals(h.net.telegramTexts().length, 2);
});

it("a flawed curation block never costs a fix", async () => {
  for (const bad of ["nonsense", 7, { apps: [{ package: "1bad" }] }, { apps: "x", dnd_on: "y" }]) {
    const { h, deviceId } = await arrange();
    const f = fix(h.clock);
    const res = await post(h, body(h, { fixes: [f], curation: bad }));
    assertEquals(res.status, 200);
    assertEquals(res.json.accepted_ids, [f.id]);
    assertEquals(await fixCount(deviceId), 1);
    assertEquals(await getApps(deviceId), []);
  }
});

it("a failing curation store never costs a fix, and the answer simply has no curation part", async () => {
  const { h, deviceId } = await arrange();
  const seen = breakRpc(h, "curation_apply");
  const f = fix(h.clock);
  const res = await post(h, body(h, { fixes: [f], curation: curation({ apps: snapshot(GAME) }) }));
  assertEquals(seen.length, 1);
  assertEquals(res.status, 200);
  assertEquals(res.json.accepted_ids, [f.id]);
  assertEquals("curation" in res.json, false);
  assertEquals(await fixCount(deviceId), 1);
});

it("curation waits when the check-in carries an SOS", async () => {
  const { h } = await arrange();
  const seen = breakRpc(h, "curation_apply", () => false);
  const res = await post(h, body(h, {
    events: [sos(h.clock)], curation: curation({ apps: snapshot(GAME) }),
  }));
  assertEquals(res.status, 200);
  assertEquals(seen.length, 0);
  assertEquals("curation" in res.json, false);
  assert(h.net.telegramTexts()[0].startsWith("🆘 SOS: Mum's phone"));
});

it("curation is not read from the minimal form", async () => {
  const { h } = await arrange();
  const seen = breakRpc(h, "curation_apply", () => false);
  const res = await post(h, body(h, { status: null, curation: curation({ apps: snapshot(GAME) }) }));
  assertEquals(res.status, 200);
  assertEquals(seen.length, 0);
  assertEquals("curation" in res.json, false);
});

it("the tracking messages are out before curation is stored", async () => {
  const { h } = await arrange();
  const sentBefore: number[] = [];
  breakRpc(h, "curation_apply", () => {
    sentBefore.push(h.net.telegram().length);
    return false;
  });
  await post(h, body(h, {
    status: statusOk({ location_enabled: false }), curation: curation({ apps: snapshot() }),
  }));
  assertEquals(sentBefore, [1]);
  assert(h.net.telegramTexts()[0].startsWith("⚠️ location switched off: Mum's phone"));
});

Deno.test("curation sends within its own budget and never past the request's deadline", () => {
  const now = 50_000;
  // Plenty of the request's time left: curation's own budget is the limit.
  assertEquals(curationSendBudget(now + 15_000, now), CURATION_NOTIFY_BUDGET_MS);
  // Less left than that: what is left.
  assertEquals(curationSendBudget(now + 3_000, now), 3_000);
  // None left, or the deadline has passed: nothing is sent now.
  assertEquals(curationSendBudget(now, now), 0);
  assert(curationSendBudget(now - 2_000, now) < 0);
});

it("with no time left in the request, a curation message waits for the watchdog", async () => {
  const { h, deviceId } = await arrange();
  await post(h, body(h, { curation: curation({ apps: snapshot() }) }));
  h.clock.advance(HOUR);
  const out = await applyCuration(
    h.deps, deviceId, h.clock.now(), { curation: curation({ apps: snapshot(GAME) }) }, 0,
  );
  // The block is stored and answered; only the sending is left for later.
  assertEquals(out, { clearing: false, marks: { [SELF]: "may_notify" } });
  assertEquals(await announced(deviceId), [GAME]);
  assertEquals(h.net.telegramTexts(), []);
  const pending = must(await admin.rpc("pending_notifications", { p_now: h.clock.iso() })) as string[];
  assertEquals(pending.length, 1);
});

it("an app installed on a phone whose clock runs ahead is announced once, not at every snapshot", async () => {
  const { h } = await arrange();
  await post(h, body(h, { curation: curation({ apps: snapshot() }) }));
  h.clock.advance(HOUR);
  // The phone believes it is 3 hours later than the server does.
  const withGame = curation({ apps: snapshot(app(GAME, { installed_at: h.clock.iso(3 * HOUR) })) });
  await post(h, body(h, { curation: withGame }));
  assertEquals(h.net.telegramTexts().length, 1);
  h.clock.advance(HOUR);
  await post(h, body(h, { curation: withGame }));
  h.clock.advance(HOUR);
  await post(h, body(h, { curation: withGame }));
  assertEquals(h.net.telegramTexts().length, 1);
});
