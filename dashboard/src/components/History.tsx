import { memo, useState } from "react";
import { RETENTION_DAYS } from "../lib/config";
import { daysAgoLocal, localTime, todayLocal } from "../lib/time";
import type { Api, Fix } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { MapView } from "./MapView";

/** Up to 1,440 rows. Memoised so that the clock ticking above it does not redraw them. */
const FixTable = memo(function FixTable({ fixes }: { fixes: Fix[] }) {
  return (
    <table className="card">
      <thead>
        <tr><th>Time</th><th>Accuracy</th><th>Note</th></tr>
      </thead>
      <tbody>
        {fixes.map((f) => (
          <tr key={f.id}>
            <td>{localTime(f.location_time)}</td>
            <td>{f.accuracy_m === null ? "" : `${Math.round(f.accuracy_m)} m`}</td>
            <td>{f.fresh ? "" : "Last known position"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
});

export function History({ api, deviceId, now }: { api: Api; deviceId: string; now: number }) {
  const [day, setDay] = useState(() => todayLocal(now));
  const { data: fixes, error, reload } = useLoad(
    () => api.fixesForDay(deviceId, day), [api, deviceId, day], "Could not load this day. Try again.",
  );

  return (
    <>
      <div className="card row">
        <label>
          Day
          <input type="date" value={day} min={daysAgoLocal(now, RETENTION_DAYS)} max={todayLocal(now)}
            onChange={(e) => { if (e.target.value) setDay(e.target.value); }} />
        </label>
        <button type="button" className="quiet" onClick={reload}>Reload</button>
      </div>
      {error && <p role="alert" className="banner">{error}</p>}
      {fixes === null && error === null && <p className="card">Loading…</p>}
      {fixes !== null && fixes.length === 0 && <p className="card">No locations on this day.</p>}
      {fixes !== null && fixes.length > 0 && (
        <>
          <MapView points={fixes} trail />
          <FixTable fixes={fixes} />
        </>
      )}
    </>
  );
}
