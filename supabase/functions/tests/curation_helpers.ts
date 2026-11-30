import { admin, BASE_MS, createTestDevice, must, resetDb } from "./helpers.ts";

/** Seguiment's own package. Must equal the SQL function `cfg_self_package()`. */
export const SELF = "dev.mamatracker.app";

/** A made-up app that someone installed. */
export const GAME = "com.example.game";

/** A clean database with one device; returns the device's id. */
export async function freshDevice(): Promise<string> {
  await resetDb();
  return await createTestDevice();
}

/** ISO time at the test base time plus an offset. */
export const at = (offsetMs = 0) => new Date(BASE_MS + offsetMs).toISOString();

/** One installed app as the phone reports it. */
export function app(pkg: string, overrides: Record<string, unknown> = {}) {
  return {
    package: pkg, label: pkg.split(".").pop()!, system: false, installed_at: null, ...overrides,
  };
}

/** A full snapshot: Seguiment itself plus the given apps. A string is an app someone installed. */
export function snapshot(...apps: (string | Record<string, unknown>)[]) {
  return [
    app(SELF, { label: "Seguiment" }),
    ...apps.map((a) => (typeof a === "string" ? app(a) : a)),
  ];
}

/** A curation block that reports nothing; `parts` sets any field. */
export function curation(parts: Record<string, unknown> = {}) {
  return { apps: null, notification_counts: [], dnd_on: null, notification_access: null, ...parts };
}

export interface ApplyOut {
  notification_ids: string[];
  clearing: boolean;
  marks: Record<string, string>;
}

/** Calls the SQL function directly, as the ingest function does. */
export async function apply(
  deviceId: string,
  now: string,
  parts: Record<string, unknown> = {},
): Promise<ApplyOut> {
  return must(
    await admin.rpc("curation_apply", {
      p_device_id: deviceId, p_now: now, p_curation: curation(parts),
    }),
  ) as ApplyOut;
}

/** The device's app rows, by package. */
export async function getApps(deviceId: string): Promise<Record<string, any>[]> {
  return must(
    await admin.from("apps").select("*").eq("device_id", deviceId).order("package"),
  ) as Record<string, any>[];
}

/** Packages that are strays now: installed by someone, on the phone, unmarked, not Seguiment. */
export async function strays(deviceId: string): Promise<string[]> {
  const rows = must(
    await admin.from("apps").select("package").eq("device_id", deviceId).eq("system", false)
      .is("mark", null).is("removed_at", null).neq("package", SELF).order("package"),
  ) as { package: string }[];
  return rows.map((r) => r.package);
}

/** Packages announced so far: one entry per stray alert, oldest first. */
export async function announced(deviceId: string): Promise<string[]> {
  const rows = must(
    await admin.from("alerts").select("subject").eq("device_id", deviceId).eq("kind", "stray")
      .order("opened_at").order("subject"),
  ) as { subject: string }[];
  return rows.map((r) => r.subject);
}

/** Sets a mark as the service role, bypassing `set_app_mark`. */
export async function setMark(deviceId: string, pkg: string, mark: string | null) {
  must(
    await admin.from("apps").update({ mark }).eq("device_id", deviceId).eq("package", pkg)
      .select("package"),
  );
}
