import type { SupabaseClient } from "@supabase/supabase-js";
import { COUNT_DAYS, PAGE_SIZE, TELEGRAM_CUTOFF_MS, TELEGRAM_GRACE_MS } from "./config";
import { dayBounds, daysAgoLocal } from "./time";
import type {
  Alert, Api, AppRow, AppsData, CurationState, Device, Fix, HomeData, ModeAction, SetModeResult,
} from "./types";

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
/**
 * The alerts log also names the app of a stray row. Home's open alerts never hold one. A backend
 * without the curation update refuses this column, so `alerts()` falls back to ALERT_COLUMNS.
 */
const ALERT_LOG_COLUMNS = `${ALERT_COLUMNS}, subject`;
/**
 * The curation columns of `devices`, read in a query of their own: a backend that does not have
 * them yet refuses this query alone, and everything else on the page still loads.
 */
const CURATION_COLUMNS = "curation_at, apps_at, dnd_on, notification_access, clearing";
const APP_COLUMNS = "package, label, system, installed_at, first_seen_at, mark";
/** With the installer of record, which a backend one update behind does not have. */
const APP_COLUMNS_WITH_INSTALLER = `${APP_COLUMNS}, installer`;

const NOT_ADMIN = "Only an admin can change this.";
/** Why the database refused a change, by its error code, in words for the admin. */
const MARK_REFUSALS: Record<string, string> = {
  "22023": "This is the last app that may notify. Switch clearing off before changing it.",
  "42501": NOT_ADMIN,
};
const CLEARING_REFUSALS: Record<string, string> = {
  "22023": "Mark at least one app that someone installed \"may notify\" first. " +
    "Seguiment and the apps that came with the phone do not count.",
  "42501": NOT_ADMIN,
};

type Failed = { message: string; code?: string };

/** The value of a read, or an Error that carries the database's error code as `code`. */
export function must<T>(res: { data: T | null; error: Failed | null }): T {
  if (res.error) throw Object.assign(new Error(res.error.message), { code: res.error.code });
  return res.data as T;
}

/** Postgres's code for a column that does not exist: the mark of a backend one update behind. */
const NO_SUCH_COLUMN = "42703";

/**
 * What a read the page can do without gave. `value` is null when there is none. `failed` tells
 * the two reasons apart: false when the backend does not have the columns, which stays so until
 * it is updated; true for any other failure, which may be gone at the next read.
 */
export function optionalRead<T>(
  res: { data: T | null; error: Failed | null },
): { value: T | null; failed: boolean } {
  if (!res.error) return { value: res.data, failed: false };
  return { value: null, failed: res.error.code !== NO_SUCH_COLUMN };
}

/** The text to show for a refused change: by the database's error code, else `fallback`. */
export function refusal(
  error: { code?: string },
  byCode: Record<string, string>,
  fallback: string,
): string {
  return byCode[error.code ?? ""] ?? fallback;
}

type Rows<T> = { data: T[] | null; error: Failed | null };
type CountRow = { package: string; count: number };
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

  /** Calls an admin function that answers true or false. A refusal is thrown in plain words. */
  async function change(
    fn: string,
    args: Record<string, unknown>,
    refusals: Record<string, string>,
    fallback: string,
  ): Promise<boolean> {
    const res = await client.rpc(fn, args);
    if (res.error) throw new Error(refusal(res.error, refusals, fallback));
    return res.data === true;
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
        return {
          device: null, fix: null, openAlerts: [], telegramBroken: broken, watchdogLastOk: lastOk,
          curation: null, curationFailed: false,
        };
      }
      const [fix, openAlerts, curation] = await Promise.all([
        client.from("fixes").select(FIX_COLUMNS).eq("device_id", device.id)
          .order("location_time", { ascending: false }).limit(1).maybeSingle(),
        client.from("alerts").select(ALERT_COLUMNS).eq("device_id", device.id)
          .is("resolved_at", null).order("opened_at", { ascending: false }),
        client.from("devices").select(CURATION_COLUMNS).eq("id", device.id).maybeSingle(),
      ]);
      // Not `must`: without these columns the rest of the page still has to load.
      const read = optionalRead(curation);
      return {
        device,
        fix: must(fix) as Fix | null,
        openAlerts: must(openAlerts) as Alert[],
        telegramBroken: broken,
        watchdogLastOk: lastOk,
        curation: read.value as CurationState | null,
        curationFailed: read.failed,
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
      const read = (columns: string) =>
        allPages<Alert>((first, last) =>
          client.from("alerts").select(columns).eq("device_id", deviceId)
            .order("opened_at", { ascending: false }).order("id")
            .range(first, last) as unknown as PromiseLike<Rows<Alert>>
        );
      try {
        return await read(ALERT_LOG_COLUMNS);
      } catch (e) {
        // A backend without the curation update has no `subject` column. The log must still
        // load there, without the app names. Like `optionalRead` in `home()`, this is the page doing
        // without what an older backend lacks; any other failure is a failure.
        if ((e as { code?: string }).code !== NO_SUCH_COLUMN) throw e;
        return await read(ALERT_COLUMNS);
      }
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

    async apps(deviceId, nowMs): Promise<AppsData> {
      const since = daysAgoLocal(nowMs, COUNT_DAYS - 1);
      const list = (columns: string) =>
        allPages<AppRow>((first, last) =>
          client.from("apps").select(columns).eq("device_id", deviceId)
            .is("removed_at", null).order("package").range(first, last) as PromiseLike<Rows<AppRow>>
        );
      const [apps, counts] = await Promise.all([
        // A backend without the installer update has no such column. The list must still load
        // there, without saying where an app came from; any other failure is a failure.
        list(APP_COLUMNS_WITH_INSTALLER).catch((e) => {
          if ((e as { code?: string }).code !== NO_SUCH_COLUMN) throw e;
          return list(APP_COLUMNS);
        }),
        allPages<CountRow>((first, last) =>
          client.from("notification_counts").select("package, count").eq("device_id", deviceId)
            .gte("day", since).order("day").order("package")
            .range(first, last) as PromiseLike<Rows<CountRow>>
        ),
      ]);
      const totals: Record<string, number> = {};
      for (const c of counts) totals[c.package] = (totals[c.package] ?? 0) + c.count;
      return { apps, counts: totals };
    },

    setAppMark(deviceId, pkg, mark) {
      return change(
        "set_app_mark", { p_device_id: deviceId, p_package: pkg, p_mark: mark },
        MARK_REFUSALS, "The mark could not be saved. Try again.",
      );
    },

    setClearing(deviceId, on) {
      return change(
        "set_clearing", { p_device_id: deviceId, p_on: on },
        CLEARING_REFUSALS, "Clearing could not be changed. Try again.",
      );
    },
  };
}
