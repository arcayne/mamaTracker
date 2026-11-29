import {
  APPS_STALE_MS, CURATION_QUIET_MS, POLL_LIVE_MS, POLL_NORMAL_MS, SELF_PACKAGE, WATCHDOG_STALE_MS,
} from "./config";
import type {
  Alert, AlertKind, AppRow, AppsData, CurationState, Device, SetModeResult,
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

const LABELS: Record<AlertKind, string> = {
  sos: "SOS",
  silent: "Phone silent",
  stale_location: "Location is old",
  location_off: "Location switched off",
  permission_lost: "Location permission lost",
  stray: "New app installed",
  notification_access_lost: "Notification access lost",
  dnd_off: "Do Not Disturb is off",
};

export function alertLabel(kind: AlertKind): string {
  return LABELS[kind];
}

const CURATION_KINDS: ReadonlySet<AlertKind> = new Set<AlertKind>([
  "stray", "notification_access_lost", "dnd_off",
]);

/** Kinds about the phone's upkeep. Such an alert says nothing about where the phone is. */
export function isCurationKind(kind: AlertKind): boolean {
  return CURATION_KINDS.has(kind);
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
  c: CurationState | null,
  lastIngestAt: string | null,
  openAlerts: Pick<Alert, "kind">[],
): boolean {
  if (c === null || c.curation_at === null || lastIngestAt === null) return false;
  if (openAlerts.some((a) => a.kind === "sos" || a.kind === "silent")) return false;
  return Date.parse(lastIngestAt) - Date.parse(c.curation_at) > CURATION_QUIET_MS;
}

/**
 * Curation arrives but the list of apps does not, so a new app would go unnoticed: either no
 * list has ever come, or curation kept arriving for too long after the last one.
 */
export function appListStale(c: CurationState | null): boolean {
  if (c === null || c.curation_at === null) return false;
  if (c.apps_at === null) return true;
  return Date.parse(c.curation_at) - Date.parse(c.apps_at) > APPS_STALE_MS;
}

export interface AppGroups {
  /** Installed by someone, unmarked. */
  strays: AppRow[];
  /** Installed by someone and marked, plus Seguiment itself. */
  hers: AppRow[];
  /** Came with the phone. */
  system: AppRow[];
}

/** The app list in the three groups the Apps tab shows, each with the noisiest app first. */
export function groupApps({ apps, counts }: AppsData): AppGroups {
  const sorted = [...apps].sort((a, b) =>
    (counts[b.package] ?? 0) - (counts[a.package] ?? 0) || a.label.localeCompare(b.label)
  );
  return {
    strays: sorted.filter(isStray),
    hers: sorted.filter((a) => !a.system && !isStray(a)),
    system: sorted.filter((a) => a.system),
  };
}
