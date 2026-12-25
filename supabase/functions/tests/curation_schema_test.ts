import { assert, assertEquals } from "jsr:@std/assert@1";
import { admin, getDevice, it, must } from "./helpers.ts";
import { freshDevice } from "./curation_helpers.ts";

/** The real time now. These tests only check what the schema accepts, so any time will do. */
const now = () => new Date().toISOString();

/** A stray alert as `announce_stray` stores it: closed the moment it is opened. */
const stray = (deviceId: string, subject: string) =>
  admin.from("alerts")
    .insert({ device_id: deviceId, kind: "stray", subject, opened_at: now(), resolved_at: now() })
    .select("id").single();

it("a new device has no curation state and clearing is off", async () => {
  const d = await getDevice(await freshDevice());
  assertEquals(
    [d.curation_at, d.apps_at, d.dnd_on, d.dnd_seen_on_at, d.notification_access,
      d.notification_access_seen_at, d.clearing],
    [null, null, null, null, null, null, false],
  );
});

it("accepts the three curation alert kinds and still rejects unknown ones", async () => {
  const id = await freshDevice();
  must(await stray(id, "com.example.game"));
  for (const kind of ["notification_access_lost", "dnd_off"]) {
    must(await admin.from("alerts").insert({ device_id: id, kind, opened_at: now() }).select("id"));
  }
  assert((await admin.from("alerts").insert({ device_id: id, kind: "low_battery", opened_at: now() })).error);
});

it("many stray alerts can be stored for one device, the same app twice included", async () => {
  const id = await freshDevice();
  must(await stray(id, "com.example.game"));
  must(await stray(id, "com.example.other"));
  must(await stray(id, "com.example.game"));
});

it("still allows only one open alert of each condition kind", async () => {
  const id = await freshDevice();
  for (const kind of ["silent", "dnd_off", "notification_access_lost"]) {
    must(await admin.from("alerts").insert({ device_id: id, kind, opened_at: now() }).select("id"));
    const second = await admin.from("alerts").insert({ device_id: id, kind, opened_at: now() });
    assertEquals(second.error?.code, "23505", kind);
  }
});

it("open_condition_alert opens each of the two new condition kinds once", async () => {
  const id = await freshDevice();
  for (const kind of ["dnd_off", "notification_access_lost"]) {
    const args = { p_device_id: id, p_kind: kind, p_now: now(), p_battery: null };
    assert(must(await admin.rpc("open_condition_alert", args)), kind);
    assertEquals(must(await admin.rpc("open_condition_alert", args)), null, kind);
  }
});

it("an app's mark comes from a fixed set", async () => {
  const id = await freshDevice();
  const row = {
    device_id: id, package: "com.example.game", label: "Candy Game", system: false,
    first_seen_at: now(), last_seen_at: now(),
  };
  assert((await admin.from("apps").insert({ ...row, mark: "loud" })).error);
  must(await admin.from("apps").insert({ ...row, mark: "silent" }).select("package"));
});

it("an installer is a text of at most 255 characters, or empty, or missing", async () => {
  const id = await freshDevice();
  const row = (pkg: string, installer: string | null) => ({
    device_id: id, package: pkg, label: pkg, system: false, installer,
    first_seen_at: now(), last_seen_at: now(),
  });
  assert((await admin.from("apps").insert(row("com.example.long", "a".repeat(256)))).error);
  must(
    await admin.from("apps").insert([
      row("com.example.max", "a".repeat(255)), row("com.example.none", ""),
      row("com.example.unknown", null),
    ]).select("package"),
  );
});

it("a notification count cannot be negative", async () => {
  const id = await freshDevice();
  const row = { device_id: id, package: "com.example.game", day: "2026-11-09" };
  assert((await admin.from("notification_counts").insert({ ...row, count: -1 })).error);
  must(await admin.from("notification_counts").insert({ ...row, count: 3 }).select("day"));
});

it("notification_context names the app of a stray alert, and nothing for other kinds", async () => {
  const id = await freshDevice();
  must(
    await admin.from("apps").insert({
      device_id: id, package: "com.example.game", label: "Candy Game", system: false,
      installer: "com.android.vending", first_seen_at: now(), last_seen_at: now(),
    }).select("package"),
  );
  const alerts = must(
    await admin.from("alerts").insert([
      {
        device_id: id, kind: "stray", subject: "com.example.game", opened_at: now(),
        resolved_at: now(),
      },
      { device_id: id, kind: "silent", opened_at: now() },
    ]).select("id, kind"),
  ) as { id: string; kind: string }[];
  const context = async (kind: string) => {
    const n = must(
      await admin.from("notifications").insert({
        alert_id: alerts.find((a) => a.kind === kind)!.id, phase: "opened", created_at: now(),
      }).select("id").single(),
    ) as { id: string };
    return must(await admin.rpc("notification_context", { p_id: n.id })) as Record<string, unknown>;
  };
  const strayCtx = await context("stray");
  assertEquals(
    [strayCtx.subject, strayCtx.subject_label, strayCtx.subject_installer],
    ["com.example.game", "Candy Game", "com.android.vending"],
  );
  const silentCtx = await context("silent");
  assertEquals(
    [silentCtx.subject, silentCtx.subject_label, silentCtx.subject_installer],
    [null, null, null],
  );
  assertEquals(silentCtx.device_name, "Mum's phone");
});
