import { assert, assertEquals, assertMatch, assertNotEquals } from "jsr:@std/assert@1";
import { createDevice } from "../../../scripts/create-device.ts";
import { sha256Hex } from "../_shared/token.ts";
import { admin, harness, it, must, resetDb } from "./helpers.ts";
import { body, post } from "./ingest_helpers.ts";

async function devices(): Promise<Record<string, any>[]> {
  return must(await admin.from("devices").select("*")) as Record<string, any>[];
}

it("creates the single device and stores only the hash of its token", async () => {
  await resetDb();
  const res = await createDevice(admin, { name: "Mum's phone", rotate: false });
  assert(res.ok);
  assertMatch(res.token, /^[A-HJ-NP-Z2-9]{20}$/);
  assertEquals(res.rotated, false);
  const rows = await devices();
  assertEquals(rows.length, 1);
  assertEquals([rows[0].id, rows[0].name], [res.deviceId, "Mum's phone"]);
  assertEquals(rows[0].token_hash, await sha256Hex(res.token));
  assertEquals(JSON.stringify(rows[0]).includes(res.token), false);
});

it("the printed token is accepted by ingest", async () => {
  await resetDb();
  const res = await createDevice(admin, { name: "Mum's phone", rotate: false });
  assert(res.ok);
  const h = harness();
  assertEquals((await post(h, body(h), res.token)).status, 200);
});

it("refuses a second device", async () => {
  await resetDb();
  const first = await createDevice(admin, { name: "Mum's phone", rotate: false });
  assert(first.ok);
  const second = await createDevice(admin, { name: "Another phone", rotate: false });
  assertEquals(second.ok, false);
  const rows = await devices();
  assertEquals(rows.length, 1);
  assertEquals(rows[0].token_hash, await sha256Hex(first.token));
});

it("refuses an empty name", async () => {
  await resetDb();
  assertEquals((await createDevice(admin, { name: "  ", rotate: false })).ok, false);
  assertEquals((await devices()).length, 0);
});

it("--rotate replaces the token and keeps the device", async () => {
  await resetDb();
  const first = await createDevice(admin, { name: "Mum's phone", rotate: false });
  assert(first.ok);
  const second = await createDevice(admin, { name: "", rotate: true });
  assert(second.ok);
  assertEquals([second.rotated, second.deviceId], [true, first.deviceId]);
  assertNotEquals(second.token, first.token);
  const rows = await devices();
  assertEquals(rows.length, 1);
  assertEquals(rows[0].name, "Mum's phone");
  const h = harness();
  assertEquals((await post(h, body(h), first.token)).status, 401);
  assertEquals((await post(h, body(h), second.token)).status, 200);
});

it("--rotate with no device fails and creates nothing", async () => {
  await resetDb();
  assertEquals((await createDevice(admin, { name: "", rotate: true })).ok, false);
  assertEquals((await devices()).length, 0);
});
