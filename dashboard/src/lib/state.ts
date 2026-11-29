import { POLL_LIVE_MS, POLL_NORMAL_MS, WATCHDOG_STALE_MS } from "./config";
import type { AlertKind, Device, SetModeResult } from "./types";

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
