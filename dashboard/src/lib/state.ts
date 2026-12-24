import {
  APPS_STALE_MS, CURATION_QUIET_MS, FILE_INSTALLER_PACKAGES, PLAY_STORE_PACKAGE, POLL_LIVE_MS,
  POLL_NORMAL_MS, SELF_PACKAGE, WATCHDOG_STALE_MS,
} from "./config";
import type {
  Alert, AlertKind, AppRow, AppsData, CurationState, Device, HomeData, SetModeResult,
} from "./types";

type LiveFields = Pick<Device, "mode" | "live_until">;

/**
 * The mode that is really in force. The `mode` column can stay `live` for up to 5 minutes after
 * the deadline, until the watchdog clears it, so the deadline decides (spec section 7).
 */
export function isLive(d: LiveFields, nowMs: number): boolean {
  return d.mode === "live" && d.live_until !== null && Date.parse(d.live_until) > nowMs;
}

/** Whole seconds of live tracking left; 0 when not live. */
export function remainingSeconds(d: LiveFields, nowMs: number): number {
  if (!isLive(d, nowMs)) return 0;
  return Math.floor((Date.parse(d.live_until!) - nowMs) / 1000);
}

/**
 * Live is set on the server but the phone has not confirmed it: it has not reported `live` in a
 * check-in made since this session began (spec section 7).
 */
export function waitingForPhone(d: Device, nowMs: number): boolean {
  if (!isLive(d, nowMs)) return false;
  const confirmed = d.reported_mode === "live" &&
    d.last_ingest_at !== null && d.live_started_at !== null &&
    Date.parse(d.last_ingest_at) >= Date.parse(d.live_started_at);
  return !confirmed;
}

/** No complete watchdog run yet, or none for over 15 minutes: alerts are not being checked. */
export function watchdogStopped(lastOkAt: string | null, nowMs: number): boolean {
  return lastOkAt === null || nowMs - Date.parse(lastOkAt) > WATCHDOG_STALE_MS;
}

/** Home refreshes every 10 seconds while live, every 30 otherwise (spec section 7). */
export function pollIntervalMs(d: LiveFields | null, nowMs: number): number {
  return d !== null && isLive(d, nowMs) ? POLL_LIVE_MS : POLL_NORMAL_MS;
}

/**
 * The device as a mode change left it on the server, to show before the next load brings the
 * real row. Without this the page would go on offering Start while she is already live.
 * A session that has just begun has no start time here, so it reads as not yet confirmed.
 */
export function applyModeResult(d: Device, result: SetModeResult): Device {
  return {
    ...d,
    mode: result.mode,
    live_until: result.live_until,
    live_started_at: result.mode === "live" ? d.live_started_at : null,
  };
}

/** What the page knows about each kind of alert. A new kind does not compile until it is here. */
type KindFacts = { label: string; curation?: true };

const KINDS: Record<AlertKind, KindFacts> = {
  sos: { label: "SOS" },
  silent: { label: "Phone silent" },
  stale_location: { label: "Location is old" },
  location_off: { label: "Location switched off" },
  permission_lost: { label: "Location permission lost" },
  battery_low: { label: "Battery low" },
  stray: { label: "New app installed", curation: true },
  notification_access_lost: { label: "Notification access lost", curation: true },
  dnd_off: { label: "Do Not Disturb is off", curation: true },
};

/**
 * The facts of a kind, or undefined for one this build does not know: a newer backend can open
 * an alert of a kind added after the page was built, and the page must not break on it.
 */
const facts = (kind: AlertKind): KindFacts | undefined => KINDS[kind];

/** The kind's name for the admin. An unknown kind is shown by its own name. */
export function alertLabel(kind: AlertKind): string {
  return facts(kind)?.label ?? kind;
}

/** Kinds about the phone's upkeep. Such an alert says nothing about where the phone is. */
export function isCurationKind(kind: AlertKind): boolean {
  return facts(kind)?.curation === true;
}

/**
 * An app on the phone that nobody has decided about: someone installed it and it has no mark.
 * Seguiment's own row looks like one and is not (contract, section 3).
 */
export function isStray(app: Pick<AppRow, "package" | "system" | "mark">): boolean {
  return !app.system && app.mark === null && app.package !== SELF_PACKAGE;
}

/**
 * The phone keeps checking in but has stopped reporting on curation, so what the page shows
 * about Do Not Disturb, notification access and the apps is no longer current. Judged against
 * the last check-in, not the clock: a phone that has gone silent altogether has its own alert.
 * While an SOS is open the phone's curation is skipped on purpose, so nothing is said then.
 */
export function curationQuiet(
  c: CurationState,
  lastIngestAt: string | null,
  openAlerts: Pick<Alert, "kind">[],
): boolean {
  if (c.curation_at === null || lastIngestAt === null) return false;
  if (openAlerts.some((a) => a.kind === "sos" || a.kind === "silent")) return false;
  return Date.parse(lastIngestAt) - Date.parse(c.curation_at) > CURATION_QUIET_MS;
}

/**
 * Whether curation arrives while the list of apps does not, so that a new app would go
 * unnoticed. "never": no list has ever come. "stopped": curation kept arriving for too long
 * after the last one. null: nothing is missing.
 */
export function appListGap(c: CurationState): "never" | "stopped" | null {
  if (c.curation_at === null) return null;
  if (c.apps_at === null) return "never";
  return Date.parse(c.curation_at) - Date.parse(c.apps_at) > APPS_STALE_MS ? "stopped" : null;
}

export interface AppGroups {
  /** Installed by someone, unmarked. */
  strays: AppRow[];
  /** Installed by someone and marked, plus Seguiment itself. */
  hers: AppRow[];
  /** Came with the phone. */
  system: AppRow[];
}

/**
 * An app's installer of record, for its line on the Apps tab, or null when there is nothing to
 * say: the phone has not reported it, or the backend does not have the column yet. It names the
 * installer and claims no more: the record is of whoever installed or last updated the app, and
 * an app whose installer is the Play Store can be a stray like any other.
 */
export function installerText(installer: string | null | undefined): string | null {
  if (installer == null) return null;
  if (installer === "") return "No installer on record";
  if (installer === PLAY_STORE_PACKAGE) return "Installer: Play Store";
  if (FILE_INSTALLER_PACKAGES.includes(installer)) return "Installer: Android's own, from a file";
  return `Installer: ${installer}`;
}

/** One collator for every comparison of names: far cheaper than `localeCompare` in a sort. */
const byName = new Intl.Collator();

/** The app list in the three groups the Apps tab shows, each with the noisiest app first. */
export function groupApps({ apps, counts }: AppsData): AppGroups {
  const sorted = [...apps].sort((a, b) =>
    (counts[b.package] ?? 0) - (counts[a.package] ?? 0) || byName.compare(a.label, b.label)
  );
  return {
    strays: sorted.filter(isStray),
    hers: sorted.filter((a) => !a.system && !isStray(a)),
    system: sorted.filter((a) => a.system),
  };
}

/**
 * What to show after a load. A load whose curation read failed in passing keeps the curation
 * state that is on screen for the same device, so one slow answer does not empty the Apps tab
 * and hide the curation warnings until the next poll. Everything else is taken as it came.
 */
export function keepCuration(loaded: HomeData, shown: HomeData | null): HomeData {
  if (!loaded.curationFailed) return loaded;
  const same = loaded.device !== null && shown?.device?.id === loaded.device.id;
  return { ...loaded, curation: same ? shown.curation : null };
}
