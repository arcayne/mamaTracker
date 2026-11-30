// Usage, from dashboard/:  node --env-file=../supabase/.env.test scripts/seed-local.mjs
// Empties the application tables of the LOCAL stack and fills them with one device in a live
// session, a trail ending now, one open SOS and two resolved alerts.
import { createClient } from "@supabase/supabase-js";

const url = process.env.API_URL ?? "";
const host = new URL(url).hostname;
if (host !== "127.0.0.1" && host !== "localhost") {
  console.error(`Refusing to seed ${host}: this script is for the local stack only.`);
  process.exit(1);
}

const db = createClient(url, process.env.SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const EMAIL = "dash-admin@test.local";
const PASSWORD = "dashboard-test-password-1";
const ZERO = "00000000-0000-0000-0000-000000000000";
const MIN = 60_000;
const now = Date.now();
const at = (offsetMs) => new Date(now + offsetMs).toISOString();

function must(res) {
  if (res.error) throw new Error(res.error.message);
  return res.data;
}

async function adminId() {
  const made = await db.auth.admin.createUser({ email: EMAIL, password: PASSWORD, email_confirm: true });
  if (!made.error) return made.data.user.id;
  const found = must(await db.auth.admin.listUsers({ page: 1, perPage: 1000 }))
    .users.find((u) => u.email === EMAIL);
  if (!found) throw new Error(made.error.message);
  must(await db.auth.admin.updateUserById(found.id, { password: PASSWORD }));
  return found.id;
}

for (const [table, key] of [
  ["notifications", "id"], ["alerts", "id"], ["fixes", "id"], ["devices", "id"], ["admins", "user_id"],
]) {
  must(await db.from(table).delete().neq(key, ZERO).select(key));
}
must(await db.from("admins").insert({ user_id: await adminId() }).select("user_id"));
must(await db.from("watchdog_status").update({ last_ok_at: at(-2 * MIN) }).eq("id", true).select("id"));

const [device] = must(
  await db.from("devices").insert({
    name: "Mum's phone", token_hash: "local-seed", app_version: "1.0.0",
    mode: "live", live_until: at(25 * MIN), live_started_at: at(-5 * MIN), reported_mode: "live",
    last_ingest_at: at(-MIN), last_location_time: at(-MIN), last_battery_pct: 64, last_charging: false,
    location_expected_since: at(-600 * MIN),
    curation_at: at(-MIN), apps_at: at(-60 * MIN), dnd_on: true, notification_access: true,
  }).select("id"),
);

// A walk of 40 points, one every 3 minutes, ending a minute ago.
const fixes = Array.from({ length: 40 }, (_, i) => {
  const t = at(-MIN - (39 - i) * 3 * MIN);
  return {
    id: crypto.randomUUID(), device_id: device.id, recorded_at: t, location_time: t, received_at: t,
    lat: 41.3851 + i * 0.0004, lon: 2.1734 + Math.sin(i / 5) * 0.002, accuracy_m: 8 + (i % 5) * 4,
    provider: "fused", fresh: i % 9 !== 0, battery_pct: 64, charging: false, mode: i > 37 ? "live" : "normal",
  };
});
must(await db.from("fixes").insert(fixes).select("id"));

must(
  await db.from("alerts").insert([
    { device_id: device.id, kind: "sos", event_id: crypto.randomUUID(), opened_at: at(-5 * MIN), lat: 41.4003, lon: 2.1741, battery_pct: 64 },
    { device_id: device.id, kind: "stale_location", opened_at: at(-300 * MIN), resolved_at: at(-240 * MIN) },
    { device_id: device.id, kind: "silent", opened_at: at(-1500 * MIN), resolved_at: at(-1400 * MIN) },
  ]).select("id"),
);

// Curation: Seguiment, two apps of hers, two strays and one app that came with the phone.
const appRow = (pkg, label, extra = {}) => ({
  device_id: device.id, package: pkg, label, system: false,
  first_seen_at: at(-3000 * MIN), last_seen_at: at(-60 * MIN), ...extra,
});
must(
  await db.from("apps").insert([
    appRow("dev.mamatracker.app", "Seguiment"),
    appRow("com.whatsapp", "WhatsApp", { mark: "may_notify" }),
    appRow("com.example.cards", "Cards", { mark: "silent" }),
    appRow("com.example.game", "Candy Game"),
    appRow("com.example.quiz", "Quiz"),
    appRow("com.vendor.store", "Store", { system: true }),
  ]).select("package"),
);
const day = (daysAgo) => new Date(now - daysAgo * 1440 * MIN).toISOString().slice(0, 10);
must(
  await db.from("notification_counts").insert([
    { device_id: device.id, package: "com.example.quiz", day: day(0), count: 23 },
    { device_id: device.id, package: "com.example.quiz", day: day(1), count: 31 },
    { device_id: device.id, package: "com.example.game", day: day(0), count: 4 },
    { device_id: device.id, package: "com.whatsapp", day: day(0), count: 12 },
    { device_id: device.id, package: "com.vendor.store", day: day(2), count: 6 },
  ]).select("day"),
);
must(
  await db.from("alerts").insert([
    { device_id: device.id, kind: "stray", subject: "com.example.quiz", opened_at: at(-120 * MIN), resolved_at: at(-120 * MIN) },
  ]).select("id"),
);

console.log(`Seeded. Sign in as ${EMAIL} with the password in scripts/seed-local.mjs.`);
