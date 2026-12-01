import { useState } from "react";
import { alertLabel, isCurationKind } from "../lib/state";
import { ageText, localDateTime } from "../lib/time";
import type { Alert, Api } from "../lib/types";

function mapLink(lat: number, lon: number): string {
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`;
}

interface Props {
  api: Api;
  alerts: Alert[];
  now: number;
  /** Called after an acknowledgement, so the caller reloads. */
  onChanged(): void;
}

export function OpenAlerts({ api, alerts, now, onChanged }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function acknowledge(id: string) {
    setBusy(id);
    setError(null);
    try {
      await api.acknowledgeSos(id);
      onChanged();
    } catch {
      setError("Could not acknowledge. Try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card">
      <h2>Open alerts</h2>
      {alerts.length === 0 && <p>No open alerts.</p>}
      {error && <p role="alert" className="error">{error}</p>}
      <ul className="alerts">
        {alerts.map((a) => (
          <li key={a.id} className={a.kind === "sos" ? "sos" : undefined}>
            <strong>{alertLabel(a.kind)}</strong>{" "}
            <span>{ageText(a.opened_at, now)}, {localDateTime(a.opened_at)}</span>
            {/* A curation alert is not about where the phone is, though an older row may hold a position. */}
            {a.lat !== null && a.lon !== null && !isCurationKind(a.kind) && (
              <a href={mapLink(a.lat, a.lon)} target="_blank" rel="noreferrer">
                Position from {ageText(a.position_time ?? a.opened_at, now)}
              </a>
            )}
            {a.kind === "sos"
              ? (
                <button type="button" disabled={busy === a.id} onClick={() => void acknowledge(a.id)}>
                  Acknowledge
                </button>
              )
              : <em>Clears automatically when fixed.</em>}
          </li>
        ))}
      </ul>
    </section>
  );
}
