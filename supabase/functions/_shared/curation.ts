import { MAX_APPS, MAX_COUNT_ROWS } from "./constants.ts";
import { absent, isObject, parseTime } from "./validate.ts";

/** One installed app. */
export interface AppIn {
  package: string;
  label: string;
  /** True for an app that came with the phone. */
  system: boolean;
  installed_at: string | null;
  /**
   * The installer of record as Android names it: a package, or the empty string when it names
   * none. Null means "not reported": the stored value stays.
   */
  installer: string | null;
}

/** Running total of notifications for one app on one of the phone's local days. */
export interface CountIn {
  package: string;
  day: string;
  count: number;
}

/** A validated curation block, in the shape the SQL function `curation_apply` reads. */
export interface CurationIn {
  /** A full snapshot, or null when the request carries none that can be used. */
  apps: AppIn[] | null;
  notification_counts: CountIn[];
  /** Null means "not reported": the stored value stays. */
  dnd_on: boolean | null;
  notification_access: boolean | null;
}

const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PACKAGE = 255;
const MAX_LABEL = 100;
/**
 * How much of a label is looked at, in UTF-16 units. A character takes two at most, so this
 * holds MAX_LABEL of them with room for what is dropped; the rest of a huge label is never read.
 */
const LABEL_PREFIX = 4 * MAX_LABEL;
const MAX_COUNT = 1_000_000;
const DAY_MS = 86_400_000;
/** How far back and how far ahead a count's day may lie. The day is the phone's local date. */
const COUNT_PAST_DAYS = 40;
const COUNT_AHEAD_DAYS = 2;

/** A state counts only when it is a boolean; anything else is "not reported". */
function asBoolean(v: unknown): boolean | null {
  return typeof v === "boolean" ? v : null;
}

/**
 * A label the database can store, or the package when there is none. A label is never a reason
 * to refuse a snapshot: refusing one hides every new app until the phone's app is fixed. So a
 * long label is cut (by characters, never through the middle of one), a NUL is dropped, and a
 * lone half of a surrogate pair, which Postgres refuses in JSON, is replaced.
 */
function cleanLabel(v: unknown, fallback: string): string {
  if (typeof v !== "string") return fallback;
  const start = v.slice(0, LABEL_PREFIX).toWellFormed().replaceAll("\u0000", "");
  const label = [...start].slice(0, MAX_LABEL).join("");
  return label.trim() === "" ? fallback : label;
}

function isPackage(v: unknown): v is string {
  return typeof v === "string" && v.length <= MAX_PACKAGE && PACKAGE.test(v);
}

/**
 * The installer of record: a package name, or the empty string, which the phone sends when
 * Android names none. Anything else is "not reported". Like a label, it is never a reason to
 * refuse a snapshot.
 */
function parseInstaller(v: unknown): string | null {
  return v === "" || isPackage(v) ? v : null;
}

/**
 * The snapshot, or null if any app in it has no usable package name or `system` flag. A snapshot
 * is all or nothing: one read in part would make the apps left out look removed.
 */
function parseApps(raw: unknown): AppIn[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_APPS) return null;
  const apps = new Map<string, AppIn>();
  for (const a of raw) {
    if (!isObject(a) || !isPackage(a.package) || typeof a.system !== "boolean") return null;
    if (apps.has(a.package)) continue; // the first occurrence of a package wins
    const installed = parseTime(a.installed_at);
    apps.set(a.package, {
      package: a.package,
      label: cleanLabel(a.label, a.package),
      system: a.system,
      // Stored as the phone gave it, even when it lies in the server's future. The database
      // compares install times between snapshots to tell a new install from an update, so the
      // value must be the same every time it is sent.
      installed_at: installed === null ? null : new Date(installed).toISOString(),
      installer: parseInstaller(a.installer),
    });
  }
  return [...apps.values()];
}

/** The usable count rows. A flawed row is dropped alone; for one app and day the larger wins. */
function parseCounts(raw: unknown, now: Date): CountIn[] {
  if (!Array.isArray(raw)) return [];
  const earliest = now.getTime() - COUNT_PAST_DAYS * DAY_MS;
  const latest = now.getTime() + COUNT_AHEAD_DAYS * DAY_MS;
  const rows = new Map<string, CountIn>();
  for (const c of raw.slice(0, MAX_COUNT_ROWS)) {
    if (!isObject(c) || !isPackage(c.package)) continue;
    if (typeof c.day !== "string" || !DAY.test(c.day)) continue;
    const dayMs = Date.parse(`${c.day}T00:00:00Z`);
    // The round trip refuses dates such as 30 February, which some parsers roll forward.
    if (!Number.isFinite(dayMs) || new Date(dayMs).toISOString().slice(0, 10) !== c.day) continue;
    if (dayMs < earliest || dayMs > latest) continue;
    const n = c.count;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MAX_COUNT) continue;
    const key = `${c.package} ${c.day}`;
    const seen = rows.get(key);
    if (!seen || n > seen.count) rows.set(key, { package: c.package, day: c.day, count: n });
  }
  return [...rows.values()];
}

/**
 * Validates the `curation` field of a check-in. Returns null when there is no block at all.
 * Never throws and never refuses the request: a flawed curation block must not cost a fix.
 */
export function parseCuration(raw: unknown, now: Date): CurationIn | null {
  if (!isObject(raw)) return null;
  return {
    apps: absent(raw.apps) ? null : parseApps(raw.apps),
    notification_counts: parseCounts(raw.notification_counts, now),
    dnd_on: asBoolean(raw.dnd_on),
    notification_access: asBoolean(raw.notification_access),
  };
}
