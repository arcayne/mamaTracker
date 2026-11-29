import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, beforeEach, expect, test } from "vitest";
import { createApi, DEVICE_COLUMNS, must } from "./api";
import { DAY, dayBounds, daysAgoLocal, HOUR, MIN } from "./time";
import type { Api } from "./types";

// `npm run test:integration` loads these from supabase/.env.test.
const API_URL = process.env.API_URL!;
const ANON_KEY = process.env.ANON_KEY!;
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY!;
const OPTIONS = { auth: { persistSession: false, autoRefreshToken: false } };
const PASSWORD = "dashboard-test-password-1";
const ADMIN = "dash-admin@test.local";
const OUTSIDER = "dash-outsider@test.local";
const ZERO = "00000000-0000-0000-0000-000000000000";

const service = createClient(API_URL, SERVICE_ROLE_KEY, OPTIONS);
const NOW = Date.now();
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

/** Creates the user, or resets the password of the one left by an earlier run. Returns the id. */
async function ensureUser(email: string): Promise<string> {
  const made = await service.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (!made.error) return made.data.user.id;
  const listed = await service.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (listed.error) throw new Error(listed.error.message);
  const found = listed.data.users.find((u) => u.email === email);
  if (!found) throw new Error(`cannot create or find ${email}: ${made.error.message}`);
  const updated = await service.auth.admin.updateUserById(found.id, { password: PASSWORD });
  if (updated.error) throw new Error(updated.error.message);
  return found.id;
}

async function signedIn(email: string): Promise<{ api: Api; client: SupabaseClient }> {
  const client = createClient(API_URL, ANON_KEY, OPTIONS);
  const api = createApi(client);
  await api.signIn(email, PASSWORD);
  return { api, client };
}

async function resetDb() {
  must(await service.from("notifications").delete().neq("id", ZERO).select("id"));
  must(await service.from("alerts").delete().neq("id", ZERO).select("id"));
  must(await service.from("fixes").delete().neq("id", ZERO).select("id"));
  must(await service.from("devices").delete().neq("id", ZERO).select("id"));
  must(await service.from("admins").delete().neq("user_id", ZERO).select("user_id"));
  must(await service.from("watchdog_status").update({ last_ok_at: null }).eq("id", true).select("id"));
}

async function addDevice(): Promise<string> {
  const row = must(
    await service.from("devices").insert({
      name: "Mum's phone", token_hash: "dashboard-itest-hash", fcm_token: "push-token",
      last_ingest_at: at(-5 * MIN), last_battery_pct: 77,
    }).select("id").single(),
  ) as { id: string };
  return row.id;
}

function fixRow(deviceId: string, locationTime: string, overrides: Record<string, unknown> = {}) {
  return {
    id: crypto.randomUUID(), device_id: deviceId, recorded_at: locationTime,
    location_time: locationTime, received_at: locationTime, lat: 41.3851, lon: 2.1734,
    accuracy_m: 12, provider: "fused", fresh: true, battery_pct: 77, charging: false,
    mode: "normal", ...overrides,
  };
}

let adminId = "";
// One sign-in each for the whole file: the local stack limits sign-ins per 5 minutes.
let admin: { api: Api; client: SupabaseClient };
let outsider: { api: Api; client: SupabaseClient };

beforeAll(async () => {
  adminId = await ensureUser(ADMIN);
  await ensureUser(OUTSIDER);
  admin = await signedIn(ADMIN);
  outsider = await signedIn(OUTSIDER);
});

beforeEach(async () => {
  await resetDb();
  must(await service.from("admins").insert({ user_id: adminId }).select("user_id"));
});

test("signIn refuses a wrong password", async () => {
  const api = createApi(createClient(API_URL, ANON_KEY, OPTIONS));
  await expect(api.signIn(ADMIN, "wrong-password")).rejects.toThrow();
});

test("an account that is not an admin is told so and reads nothing", async () => {
  await addDevice();
  const { api } = outsider;
  expect(await api.isAdmin()).toBe(false);
  expect((await api.home(NOW)).device).toBe(null);
});

test("home on an empty database", async () => {
  const { api } = admin;
  expect(await api.isAdmin()).toBe(true);
  expect(await api.home(NOW)).toEqual({
    device: null, fix: null, openAlerts: [], telegramBroken: false, watchdogLastOk: null,
  });
});

test("home reads the device, the newest fix, the open alerts and the watchdog time", async () => {
  const deviceId = await addDevice();
  const newest = fixRow(deviceId, at(-5 * MIN), { fresh: false });
  must(await service.from("fixes").insert([fixRow(deviceId, at(-HOUR)), newest]).select("id"));
  must(
    await service.from("alerts").insert([
      { device_id: deviceId, kind: "sos", event_id: crypto.randomUUID(), opened_at: at(-10 * MIN), lat: 41.4, lon: 2.2 },
      { device_id: deviceId, kind: "location_off", opened_at: at(-20 * MIN) },
      { device_id: deviceId, kind: "silent", opened_at: at(-DAY), resolved_at: at(-23 * HOUR) },
    ]).select("id"),
  );
  must(await service.from("watchdog_status").update({ last_ok_at: at(-2 * MIN) }).eq("id", true).select("id"));

  const { api } = admin;
  const home = await api.home(NOW);
  expect(home.device).toMatchObject({
    id: deviceId, name: "Mum's phone", mode: "normal", last_battery_pct: 77, battery_exempt: true,
  });
  // The two secrets never reach the browser.
  expect(Object.keys(home.device!)).not.toContain("token_hash");
  expect(Object.keys(home.device!)).not.toContain("fcm_token");
  expect(home.fix).toMatchObject({ id: newest.id, fresh: false, lat: 41.3851 });
  expect(home.openAlerts.map((a) => a.kind)).toEqual(["sos", "location_off"]);
  expect(Date.parse(home.watchdogLastOk!)).toBe(NOW - 2 * MIN);
  expect(home.telegramBroken).toBe(false);
});

test("the database refuses a query for every device column", async () => {
  await addDevice();
  const { client } = admin;
  expect((await client.from("devices").select("*")).error?.code).toBe("42501");
  expect((await client.from("devices").select(DEVICE_COLUMNS)).error).toBe(null);
});

test("telegramBroken: only a message unsent for over 10 minutes and under 24 hours old", async () => {
  const deviceId = await addDevice();
  const alerts = must(
    await service.from("alerts").insert([
      { device_id: deviceId, kind: "location_off", opened_at: at(-5 * MIN) },
      { device_id: deviceId, kind: "permission_lost", opened_at: at(-25 * HOUR) },
      { device_id: deviceId, kind: "silent", opened_at: at(-HOUR) },
    ]).select("id, kind"),
  ) as { id: string; kind: string }[];
  const id = (kind: string) => alerts.find((a) => a.kind === kind)!.id;
  must(
    await service.from("notifications").insert([
      // Too recent to worry about.
      { alert_id: id("location_off"), phase: "opened", created_at: at(-5 * MIN) },
      // Past the 24-hour cutoff: no longer retried, so no longer warned about.
      { alert_id: id("permission_lost"), phase: "opened", created_at: at(-25 * HOUR) },
      // Old but sent.
      { alert_id: id("silent"), phase: "opened", created_at: at(-HOUR), sent_at: at(-HOUR) },
    ]).select("id"),
  );
  const { api } = admin;
  expect((await api.home(NOW)).telegramBroken).toBe(false);

  must(
    await service.from("notifications")
      .insert({ alert_id: id("silent"), phase: "resolved", created_at: at(-20 * MIN) }).select("id"),
  );
  expect((await api.home(NOW)).telegramBroken).toBe(true);
});

test("fixesForDay returns the whole local day in order, past the 1000-row page", async () => {
  const deviceId = await addDevice();
  // A week ago: inside the 30 days that are kept, whenever this runs.
  const day = daysAgoLocal(NOW, 7);
  const { from, to } = dayBounds(day);
  const start = Date.parse(from);
  const rows = Array.from({ length: 1001 }, (_, i) => fixRow(deviceId, new Date(start + i * MIN).toISOString()));
  must(await service.from("fixes").insert(rows).select("id"));
  // One just before the day and one at the next midnight: neither belongs to it.
  must(
    await service.from("fixes")
      .insert([fixRow(deviceId, new Date(start - 1000).toISOString()), fixRow(deviceId, to)]).select("id"),
  );
  const { api } = admin;
  const fixes = await api.fixesForDay(deviceId, day);
  expect(fixes.length).toBe(1001);
  expect(fixes[0].id).toBe(rows[0].id);
  expect(fixes[1000].id).toBe(rows[1000].id);
  expect(await api.fixesForDay(deviceId, daysAgoLocal(NOW, 9))).toEqual([]);
});

test("alerts lists open and resolved ones, newest first", async () => {
  const deviceId = await addDevice();
  must(
    await service.from("alerts").insert([
      { device_id: deviceId, kind: "silent", opened_at: at(-DAY), resolved_at: at(-23 * HOUR) },
      { device_id: deviceId, kind: "location_off", opened_at: at(-HOUR) },
    ]).select("id"),
  );
  const { api } = admin;
  const alerts = await api.alerts(deviceId);
  expect(alerts.map((a) => [a.kind, a.resolved_at === null])).toEqual([
    ["location_off", true], ["silent", false],
  ]);
});

test("acknowledgeSos closes an open SOS once", async () => {
  const deviceId = await addDevice();
  const [sos] = must(
    await service.from("alerts")
      .insert({ device_id: deviceId, kind: "sos", event_id: crypto.randomUUID(), opened_at: at(-MIN) })
      .select("id"),
  ) as { id: string }[];
  const { api } = admin;
  expect(await api.acknowledgeSos(sos.id)).toBe(true);
  expect(await api.acknowledgeSos(sos.id)).toBe(false);
  expect((await api.home(NOW)).openAlerts).toEqual([]);
});

// A session of its own, so that ending it leaves the shared one alone.
test("signOut ends the session and the change is announced", async () => {
  const { api } = await signedIn(ADMIN);
  expect(await api.hasSession()).toBe(true);
  const seen: boolean[] = [];
  const stop = api.onSessionChange((v) => seen.push(v));
  await api.signOut();
  stop();
  expect(seen).toContain(false);
  expect(await api.hasSession()).toBe(false);
  await expect(api.isAdmin()).rejects.toThrow();
});
