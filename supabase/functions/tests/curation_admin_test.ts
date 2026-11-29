import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  admin, anonClient, createTestDevice, ensureUser, getDevice, HOUR, it, makeAdmin, must, resetDb,
  signIn,
} from "./helpers.ts";
import { announced, apply, at, getApps, snapshot, strays } from "./curation_helpers.ts";

const ADMIN_EMAIL = "admin1@test.local";
const OUTSIDER_EMAIL = "outsider@test.local";
const GAME = "com.example.game";
const CURATION_COLUMNS = "id, curation_at, apps_at, dnd_on, dnd_seen_on_at, " +
  "notification_access, notification_access_seen_at, clearing";

/** One admin, one outsider, one device with a baseline, then a stray (GAME) that was announced. */
async function arrange() {
  await resetDb();
  const adminId = await ensureUser(ADMIN_EMAIL);
  await ensureUser(OUTSIDER_EMAIL);
  await makeAdmin(adminId);
  const deviceId = await createTestDevice();
  await apply(deviceId, at(), { apps: snapshot("com.whatsapp") });
  await apply(deviceId, at(HOUR), {
    apps: snapshot("com.whatsapp", GAME),
    notification_counts: [{ package: GAME, day: "2026-11-09", count: 4 }],
  });
  return { adminId, deviceId };
}

const mark = (deviceId: string, pkg: string, m: string | null) =>
  ({ p_device_id: deviceId, p_package: pkg, p_mark: m });

it("an admin reads the apps, the counts and the curation columns of the device", async () => {
  await arrange();
  const { client } = await signIn(ADMIN_EMAIL);
  assertEquals((must(await client.from("apps").select("*")) as unknown[]).length, 3);
  assertEquals((must(await client.from("notification_counts").select("*")) as unknown[]).length, 1);
  const [device] = must(await client.from("devices").select(CURATION_COLUMNS)) as Record<string, any>[];
  assertEquals(device.clearing, false);
});

it("nobody else reads them", async () => {
  await arrange();
  const outsider = await signIn(OUTSIDER_EMAIL);
  const anon = anonClient();
  for (const t of ["apps", "notification_counts"]) {
    assertEquals(must(await outsider.client.from(t).select("*")), [], t);
    assert((await anon.from(t).select("*")).error, t);
  }
});

it("an admin cannot write to the new tables or columns directly", async () => {
  const { deviceId } = await arrange();
  const { client } = await signIn(ADMIN_EMAIL);
  assert((await client.from("apps").update({ mark: "silent" }).eq("device_id", deviceId)).error);
  assert((await client.from("apps").delete().eq("device_id", deviceId)).error);
  assert((await client.from("notification_counts").delete().eq("device_id", deviceId)).error);
  assert((await client.from("devices").update({ clearing: true }).eq("id", deviceId)).error);
  assertEquals((await getApps(deviceId)).length, 3);
  assertEquals((await getDevice(deviceId)).clearing, false);
});

it("set_app_mark marks an app and records who did it", async () => {
  const { adminId, deviceId } = await arrange();
  const { client } = await signIn(ADMIN_EMAIL);
  assertEquals(must(await client.rpc("set_app_mark", mark(deviceId, "com.whatsapp", "may_notify"))), true);
  const row = (await getApps(deviceId)).find((a) => a.package === "com.whatsapp")!;
  assertEquals([row.mark, row.marked_by], ["may_notify", adminId]);
  assert(row.marked_at);
});

it("set_app_mark returns false for an app the phone never reported", async () => {
  const { deviceId } = await arrange();
  const { client } = await signIn(ADMIN_EMAIL);
  assertEquals(must(await client.rpc("set_app_mark", mark(deviceId, "com.example.nope", "silent"))), false);
});

it("set_app_mark refuses an unknown mark, a non-admin and the public key", async () => {
  const { deviceId } = await arrange();
  const { client } = await signIn(ADMIN_EMAIL);
  assertEquals((await client.rpc("set_app_mark", mark(deviceId, GAME, "loud"))).error?.code, "22023");
  const outsider = await signIn(OUTSIDER_EMAIL);
  assertEquals(
    (await outsider.client.rpc("set_app_mark", mark(deviceId, GAME, "silent"))).error?.code, "42501",
  );
  assert((await anonClient().rpc("set_app_mark", mark(deviceId, GAME, "silent"))).error);
  assertEquals((await getApps(deviceId)).find((a) => a.package === GAME)!.mark, null);
});

it("marking a stray makes it one of her apps; clearing the mark makes it a stray again", async () => {
  const { deviceId } = await arrange();
  assertEquals(await strays(deviceId), [GAME, "com.whatsapp"]);
  const { client } = await signIn(ADMIN_EMAIL);
  must(await client.rpc("set_app_mark", mark(deviceId, GAME, "silent")));
  assertEquals(await strays(deviceId), ["com.whatsapp"]);
  assertEquals(must(await client.rpc("set_app_mark", mark(deviceId, GAME, null))), true);
  assertEquals(await strays(deviceId), [GAME, "com.whatsapp"]);
  // Neither change announced anything: the one alert is the one from arrange().
  assertEquals(await announced(deviceId), [GAME]);
});

it("set_clearing refuses to switch on while no app may notify, then switches on and off", async () => {
  const { deviceId } = await arrange();
  const { client } = await signIn(ADMIN_EMAIL);
  const on = { p_device_id: deviceId, p_on: true };
  assertEquals((await client.rpc("set_clearing", on)).error?.code, "22023");
  assertEquals((await getDevice(deviceId)).clearing, false);

  must(await client.rpc("set_app_mark", mark(deviceId, "com.whatsapp", "may_notify")));
  assertEquals(must(await client.rpc("set_clearing", on)), true);
  assertEquals((await getDevice(deviceId)).clearing, true);

  assertEquals(must(await client.rpc("set_clearing", { p_device_id: deviceId, p_on: false })), true);
  assertEquals((await getDevice(deviceId)).clearing, false);
});

it("set_clearing returns false for an unknown device and refuses everyone but an admin", async () => {
  const { deviceId } = await arrange();
  const { client } = await signIn(ADMIN_EMAIL);
  assertEquals(
    must(await client.rpc("set_clearing", { p_device_id: crypto.randomUUID(), p_on: false })), false,
  );
  const outsider = await signIn(OUTSIDER_EMAIL);
  const off = { p_device_id: deviceId, p_on: false };
  assertEquals((await outsider.client.rpc("set_clearing", off)).error?.code, "42501");
  assert((await anonClient().rpc("set_clearing", off)).error);
});

it("the device secrets stay unreadable", async () => {
  await arrange();
  const { client } = await signIn(ADMIN_EMAIL);
  for (const secret of ["token_hash", "fcm_token", "*"]) {
    assertEquals((await client.from("devices").select(secret)).error?.code, "42501", secret);
  }
  // `admin` (the service role) still reads everything.
  assert(must(await admin.from("devices").select("token_hash")));
});
