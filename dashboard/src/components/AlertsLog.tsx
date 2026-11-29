import { alertLabel } from "../lib/state";
import { localDateTime } from "../lib/time";
import type { Alert, Api } from "../lib/types";
import { useLoad } from "../lib/useLoad";

function ending(a: Alert): string {
  if (a.resolved_at === null) return "Still open";
  const when = localDateTime(a.resolved_at);
  return a.resolved_by === null ? when : `${when} (acknowledged)`;
}

export function AlertsLog({ api, deviceId }: { api: Api; deviceId: string }) {
  const { data: alerts, error, reload } = useLoad(
    () => api.alerts(deviceId), [api, deviceId], "Could not load the alerts. Try again.",
  );

  return (
    <>
      <div className="card row">
        <h2>Alerts</h2>
        <button type="button" className="quiet" onClick={reload}>Reload</button>
      </div>
      {error && <p role="alert" className="banner">{error}</p>}
      {alerts === null && error === null && <p className="card">Loading…</p>}
      {alerts !== null && alerts.length === 0 && <p className="card">No alerts yet.</p>}
      {alerts !== null && alerts.length > 0 && (
        <table className="card">
          <thead>
            <tr><th>Alert</th><th>Opened</th><th>Ended</th></tr>
          </thead>
          <tbody>
            {alerts.map((a) => (
              <tr key={a.id}>
                <td>{alertLabel(a.kind)}</td>
                <td>{localDateTime(a.opened_at)}</td>
                <td>{ending(a)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
