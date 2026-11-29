import { isLive } from "../lib/state";
import { ageText } from "../lib/time";
import type { Device, Fix } from "../lib/types";

function locationText(fix: Fix | null, now: number): string {
  if (fix === null) return "No location yet";
  const age = ageText(fix.location_time, now);
  if (!fix.fresh) return `${age} (last known position, not a new reading)`;
  return fix.accuracy_m === null ? age : `${age}, within ${Math.round(fix.accuracy_m)} m`;
}

function batteryText(d: Device): string {
  if (d.last_battery_pct === null) return "Unknown";
  return d.last_charging ? `${d.last_battery_pct}%, charging` : `${d.last_battery_pct}%`;
}

export function StatusPanel({ device, fix, now }: { device: Device; fix: Fix | null; now: number }) {
  return (
    <dl className="card status">
      <dt>Location</dt>
      <dd>{locationText(fix, now)}</dd>
      <dt>Last contact</dt>
      <dd>
        {device.last_ingest_at === null
          ? "The phone has not connected yet"
          : ageText(device.last_ingest_at, now)}
      </dd>
      <dt>Battery</dt>
      <dd>{batteryText(device)}</dd>
      <dt>Battery optimisation</dt>
      <dd>{device.battery_exempt ? "Exempt" : "Not exempt. Android may stop the app."}</dd>
      <dt>Mode</dt>
      <dd>{isLive(device, now) ? "Live" : "Normal"}</dd>
      <dt>App version</dt>
      <dd>{device.app_version || "Unknown"}</dd>
    </dl>
  );
}
