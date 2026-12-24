import { assertEquals, assertMatch } from "jsr:@std/assert@1";
import { admin, anonClient, ensureUser, it, makeAdmin, must, resetDb, signIn } from "./helpers.ts";

const ID = "00000000-0000-4000-8000-000000000001";
const NOW = "2026-11-09T12:00:00.000Z";

/**
 * Every SQL function that only the backend itself may call, with well-formed arguments.
 * `invoke_watchdog` is closed to the service role as well: only the cron job runs it.
 */
const INTERNAL: [string, Record<string, unknown>][] = [
  ["cfg_live_duration", {}],
  ["cfg_silent_normal", {}],
  ["cfg_silent_live", {}],
  ["cfg_stale_location", {}],
  ["cfg_retention", {}],
  ["cfg_notify_claim", {}],
  ["cfg_notify_cutoff", {}],
  ["newest_fix", { p_device_id: ID }],
  ["open_condition_alert", { p_device_id: ID, p_kind: "silent", p_now: NOW, p_battery: 50 }],
  ["resolve_condition_alert", { p_device_id: ID, p_kind: "silent", p_now: NOW, p_notify: true }],
  ["claim_notification", { p_id: ID, p_now: NOW }],
  ["notification_sent", { p_id: ID, p_now: NOW }],
  ["notification_failed", { p_id: ID, p_error: "x" }],
  ["notification_context", { p_id: ID }],
  ["pending_notifications", { p_now: NOW }],
  ["sos_notified", { p_device_id: ID, p_event_ids: [ID] }],
  ["ingest_apply", {
    p_device_id: ID, p_now: NOW, p_status: null, p_fcm_token: null, p_events: [], p_fixes: [],
  }],
  ["ingest_sos", { p_device_id: ID, p_now: NOW, p_events: [] }],
  ["ingest_rules", {
    p_device_id: ID, p_now: NOW, p_has_status: false, p_battery_pct: null, p_charging: null,
  }],
  ["set_mode_apply", { p_device_id: ID, p_action: "start", p_now: NOW }],
  ["watchdog_apply", { p_now: NOW }],
  ["watchdog_mark_ok", { p_now: NOW }],
  ["purge_old", { p_now: NOW }],
  ["invoke_watchdog", {}],
  ["cfg_self_package", {}],
  ["cfg_stray_alert_cap", {}],
  ["cfg_stray_reannounce_after", {}],
  ["announce_stray", { p_device_id: ID, p_package: "com.example.game", p_now: NOW }],
  ["curation_apply", { p_device_id: ID, p_now: NOW, p_curation: {} }],
  ["purge_curation", { p_now: NOW }],
  ["cfg_battery_low_pct", {}],
  ["cfg_battery_clear_pct", {}],
  ["cfg_battery_confirm_min", {}],
  ["cfg_battery_confirm_max", {}],
  ["cfg_silent_shutdown", {}],
];

const DB_URL = Deno.env.get("DB_URL") ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

/** The rows of a query for one column, through psql: the API does not show the catalog. */
async function query(sql: string): Promise<string[]> {
  const out = await new Deno.Command("psql", { args: [DB_URL, "-X", "-Atc", sql] }).output();
  if (!out.success) throw new Error(`psql failed: ${new TextDecoder().decode(out.stderr)}`);
  return new TextDecoder().decode(out.stdout).split("\n").filter(Boolean);
}

/**
 * The functions in `public` that a role may run, read from the catalog. The list above is kept
 * by hand, so this is what notices a function added later without its `revoke`.
 */
async function executableBy(role: "anon" | "authenticated"): Promise<string[]> {
  const sql = "select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace " +
    `where n.nspname = 'public' and has_function_privilege('${role}', p.oid, 'execute') order by 1`;
  return await query(sql);
}

/**
 * The refusal must name the function. Code 42501 alone also covers a function that ran and was
 * then stopped at a table inside it, which would hide a missing `revoke`.
 */
function assertRefused(
  error: { code?: string; message?: string } | null,
  fn: string,
  who: string,
) {
  assertEquals(error?.code, "42501", `${who} ${fn}`);
  assertMatch(error?.message ?? "", new RegExp(`permission denied for function ${fn}\\b`), who);
}

it("no internal function can be called with the public key", async () => {
  assertEquals(await executableBy("anon"), []);
  const anon = anonClient();
  for (const [fn, args] of INTERNAL) {
    assertRefused((await anon.rpc(fn, args)).error, fn, "anon");
  }
});

it("no internal function can be called by a signed-in user, admin or not", async () => {
  await resetDb();
  await makeAdmin(await ensureUser("admin1@test.local"));
  await ensureUser("outsider@test.local");
  assertEquals(
    await executableBy("authenticated"),
    ["acknowledge_sos", "is_admin", "set_app_mark", "set_clearing"],
  );
  for (const email of ["admin1@test.local", "outsider@test.local"]) {
    const { client } = await signIn(email);
    for (const [fn, args] of INTERNAL) {
      assertRefused((await client.rpc(fn, args)).error, fn, email);
    }
  }
});

it("no function is left behind in an older version", async () => {
  // `create or replace` with other arguments adds a function beside the old one, which has to be
  // dropped (low-battery design 6.3). The lists above cannot show it: it keeps its own `revoke`.
  const sql = "select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace " +
    "where n.nspname = 'public' group by 1 having count(*) > 1 order by 1";
  assertEquals(await query(sql), []);
});

it("the service role can call them", async () => {
  assertEquals(must(await admin.rpc("cfg_silent_live")), "00:05:00");
  assertEquals(must(await admin.rpc("pending_notifications", { p_now: NOW })), []);
});
