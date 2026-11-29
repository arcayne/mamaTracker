import type { SupabaseClient } from "@supabase/supabase-js";
import { PAGE_SIZE, TELEGRAM_CUTOFF_MS, TELEGRAM_GRACE_MS } from "./config";
import { dayBounds } from "./time";
import type { Alert, Api, Device, Fix, HomeData, ModeAction, SetModeResult } from "./types";

/**
 * The columns of `devices` a signed-in user may read. The database refuses `*` on this table,
 * because the row also holds the device token hash and the push token (spec 6.3).
 */
export const DEVICE_COLUMNS =
  "id, name, app_version, mode, live_until, live_started_at, reported_mode, " +
  "location_expected_since, last_ingest_at, last_location_time, last_battery_pct, last_charging, " +
  "location_enabled, permission, precise, battery_exempt";
const FIX_COLUMNS = "id, location_time, lat, lon, accuracy_m, fresh, battery_pct, mode";
const ALERT_COLUMNS =
  "id, kind, opened_at, resolved_at, resolved_by, lat, lon, position_time, battery_pct";

export function must<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data as T;
}

type Rows<T> = { data: T[] | null; error: { message: string } | null };

/** Reads a whole result that may be longer than one response, page by page. */
async function allPages<T>(page: (from: number, to: number) => PromiseLike<Rows<T>>): Promise<T[]> {
  const all: T[] = [];
  for (let n = 0;; n++) {
    const rows = must(await page(n * PAGE_SIZE, n * PAGE_SIZE + PAGE_SIZE - 1));
    all.push(...rows);
    if (rows.length < PAGE_SIZE) return all;
  }
}

export function createApi(client: SupabaseClient): Api {
  async function telegramBroken(nowMs: number): Promise<boolean> {
    const res = await client.from("notifications")
      .select("id", { count: "exact", head: true })
      .is("sent_at", null)
      .gte("created_at", new Date(nowMs - TELEGRAM_CUTOFF_MS).toISOString())
      .lt("created_at", new Date(nowMs - TELEGRAM_GRACE_MS).toISOString());
    if (res.error) throw new Error(res.error.message);
    return (res.count ?? 0) > 0;
  }

  async function watchdogLastOk(): Promise<string | null> {
    const row = must(
      await client.from("watchdog_status").select("last_ok_at").maybeSingle(),
    ) as { last_ok_at: string | null } | null;
    return row?.last_ok_at ?? null;
  }

  return {
    async signIn(email, password) {
      const { error } = await client.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message);
    },

    async signOut() {
      // This browser only: the same admin may be signed in on a phone as well.
      const { error } = await client.auth.signOut({ scope: "local" });
      if (error) throw new Error(error.message);
    },

    async hasSession() {
      const { data, error } = await client.auth.getSession();
      if (error) throw new Error(error.message);
      return data.session !== null;
    },

    // The callback must only record the change. Calling the database from inside it can
    // deadlock supabase-js, so the caller reacts in an effect of its own.
    onSessionChange(cb) {
      const { data } = client.auth.onAuthStateChange((_event, session) => cb(session !== null));
      return () => data.subscription.unsubscribe();
    },

    async isAdmin() {
      return must(await client.rpc("is_admin")) === true;
    },

    async home(nowMs): Promise<HomeData> {
      // These two do not depend on the device, so they travel with its query.
      const extra = Promise.all([telegramBroken(nowMs), watchdogLastOk()]);
      extra.catch(() => {}); // If the device query throws first, this must not go unhandled.
      const device = must(
        await client.from("devices").select(DEVICE_COLUMNS).order("name").limit(1).maybeSingle(),
      ) as Device | null;
      const [broken, lastOk] = await extra;
      if (device === null) {
        return { device: null, fix: null, openAlerts: [], telegramBroken: broken, watchdogLastOk: lastOk };
      }
      const [fix, openAlerts] = await Promise.all([
        client.from("fixes").select(FIX_COLUMNS).eq("device_id", device.id)
          .order("location_time", { ascending: false }).limit(1).maybeSingle(),
        client.from("alerts").select(ALERT_COLUMNS).eq("device_id", device.id)
          .is("resolved_at", null).order("opened_at", { ascending: false }),
      ]);
      return {
        device,
        fix: must(fix) as Fix | null,
        openAlerts: must(openAlerts) as Alert[],
        telegramBroken: broken,
        watchdogLastOk: lastOk,
      };
    },

    async fixesForDay(deviceId, day) {
      const { from, to } = dayBounds(day);
      // The second sort key keeps the pages stable when two fixes share a time.
      return await allPages<Fix>((first, last) =>
        client.from("fixes").select(FIX_COLUMNS).eq("device_id", deviceId)
          .gte("location_time", from).lt("location_time", to)
          .order("location_time").order("id").range(first, last) as PromiseLike<Rows<Fix>>
      );
    },

    async alerts(deviceId) {
      return await allPages<Alert>((first, last) =>
        client.from("alerts").select(ALERT_COLUMNS).eq("device_id", deviceId)
          .order("opened_at", { ascending: false }).order("id").range(first, last) as PromiseLike<Rows<Alert>>
      );
    },

    async setMode(deviceId, action: ModeAction) {
      const res = await client.functions.invoke("set-mode", {
        body: { device_id: deviceId, action },
      });
      if (res.error) throw new Error("The mode could not be changed. Try again.");
      return res.data as SetModeResult;
    },

    async acknowledgeSos(alertId) {
      return must(await client.rpc("acknowledge_sos", { alert_id: alertId })) === true;
    },
  };
}
