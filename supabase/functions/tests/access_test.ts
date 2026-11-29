import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  admin, anonClient, createTestDevice, ensureUser, insertFix, it, makeAdmin, must, resetDb, signIn,
} from "./helpers.ts";

const TABLES = ["devices", "fixes", "alerts", "notifications", "admins", "watchdog_status"];
/**
 * What a signed-in user may ask each table for. `devices` holds two secrets, so its readable
 * columns are named one by one and `*` is refused.
 */
const DEVICE_COLUMNS = "id, name, app_version, mode, live_until, live_started_at, reported_mode, " +
  "location_expected_since, last_ingest_at, last_location_time, last_battery_pct, last_charging, " +
  "location_enabled, permission, precise, battery_exempt";
const columns = (t: string) => (t === "devices" ? DEVICE_COLUMNS : "*");
/** Rows that arrange() leaves in each table, so an empty read can only mean "denied". */
const ROWS: Record<string, number> = {
  devices: 1, fixes: 1, alerts: 2, notifications: 1, admins: 1, watchdog_status: 1,
};
const ADMIN_EMAIL = "admin1@test.local";
const OUTSIDER_EMAIL = "outsider@test.local";

/**
 * One device with one fix, one open SOS alert with its "opened" notification, one open silent
 * alert, one admin, one outsider. Every table holds at least one row.
 */
async function arrange() {
  await resetDb();
  const adminId = await ensureUser(ADMIN_EMAIL);
  const outsiderId = await ensureUser(OUTSIDER_EMAIL);
  await makeAdmin(adminId);
  const deviceId = await createTestDevice();
  const at = new Date().toISOString();
  const rows = must(
    await admin.from("alerts").insert([
      { device_id: deviceId, kind: "sos", event_id: crypto.randomUUID(), opened_at: at },
      { device_id: deviceId, kind: "silent", opened_at: at },
    ]).select("id, kind"),
  ) as { id: string; kind: string }[];
  const sosId = rows.find((r) => r.kind === "sos")!.id;
  const silentId = rows.find((r) => r.kind === "silent")!.id;
  await insertFix(deviceId, at);
  must(
    await admin.from("notifications")
      .insert({ alert_id: sosId, phase: "opened", created_at: at }).select("id"),
  );
  return { adminId, outsiderId, deviceId, sosId, silentId };
}

it("the public key alone reads nothing", async () => {
  await arrange();
  const anon = anonClient();
  for (const t of TABLES) {
    const res = await anon.from(t).select("*");
    assert(res.error, `${t} should be denied`);
  }
  assert((await anon.rpc("is_admin")).error);
});

it("a signed-in user who is not an admin reads no rows", async () => {
  await arrange();
  const { client } = await signIn(OUTSIDER_EMAIL);
  assertEquals(must(await client.rpc("is_admin")), false);
  for (const t of TABLES) {
    assertEquals(must(await client.from(t).select(columns(t))), [], t);
  }
});

it("an admin reads every table", async () => {
  await arrange();
  const { client } = await signIn(ADMIN_EMAIL);
  assertEquals(must(await client.rpc("is_admin")), true);
  for (const t of TABLES) {
    assertEquals((must(await client.from(t).select(columns(t))) as unknown[]).length, ROWS[t], t);
  }
});

it("nobody signed in can read the device token hash or the push token", async () => {
  const { deviceId } = await arrange();
  must(await admin.from("devices").update({ fcm_token: "push-token" }).eq("id", deviceId).select("id"));
  for (const email of [ADMIN_EMAIL, OUTSIDER_EMAIL]) {
    const { client } = await signIn(email);
    for (const secret of ["token_hash", "fcm_token", "*"]) {
      assertEquals((await client.from("devices").select(secret)).error?.code, "42501", secret);
    }
  }
});

it("an admin cannot write to any table directly", async () => {
  const { deviceId, outsiderId } = await arrange();
  const { client } = await signIn(ADMIN_EMAIL);
  assert((await client.from("devices").update({ name: "x" }).eq("id", deviceId)).error);
  assert((await client.from("devices").delete().eq("id", deviceId)).error);
  assert((await client.from("devices").insert({ name: "x", token_hash: "y" })).error);
  assert((await client.from("alerts").update({ resolved_at: new Date().toISOString() })
    .eq("device_id", deviceId)).error);
  // A real user id, so only the access rules can stop an admin from adding another admin.
  assert((await client.from("admins").insert({ user_id: outsiderId })).error);
  assert((await client.from("fixes").delete().eq("device_id", deviceId)).error);
  assert((await client.from("notifications").delete().neq("phase", "")).error);
  assert((await client.from("watchdog_status").update({ last_ok_at: null }).eq("id", true)).error);
  // Nothing above went through: the service role still sees every row.
  for (const t of TABLES) {
    const res = await admin.from(t).select("*", { count: "exact", head: true });
    assertEquals(res.error, null, t);
    assertEquals(res.count, ROWS[t], t);
  }
});

it("acknowledge_sos closes an open SOS alert for an admin, once", async () => {
  const { adminId, sosId } = await arrange();
  const { client } = await signIn(ADMIN_EMAIL);
  assertEquals(must(await client.rpc("acknowledge_sos", { alert_id: sosId })), true);
  const row = must(
    await admin.from("alerts").select("resolved_at, resolved_by").eq("id", sosId).single(),
  ) as { resolved_at: string | null; resolved_by: string | null };
  assert(row.resolved_at);
  assertEquals(row.resolved_by, adminId);
  assertEquals(must(await client.rpc("acknowledge_sos", { alert_id: sosId })), false);
});

it("acknowledge_sos leaves condition alerts open", async () => {
  const { silentId } = await arrange();
  const { client } = await signIn(ADMIN_EMAIL);
  assertEquals(must(await client.rpc("acknowledge_sos", { alert_id: silentId })), false);
  const row = must(
    await admin.from("alerts").select("resolved_at").eq("id", silentId).single(),
  ) as { resolved_at: string | null };
  assertEquals(row.resolved_at, null);
});

it("acknowledge_sos refuses non-admins and the public key", async () => {
  const { sosId } = await arrange();
  const outsider = await signIn(OUTSIDER_EMAIL);
  assertEquals((await outsider.client.rpc("acknowledge_sos", { alert_id: sosId })).error?.code, "42501");
  assert((await anonClient().rpc("acknowledge_sos", { alert_id: sosId })).error);
  const row = must(
    await admin.from("alerts").select("resolved_at").eq("id", sosId).single(),
  ) as { resolved_at: string | null };
  assertEquals(row.resolved_at, null);
});
