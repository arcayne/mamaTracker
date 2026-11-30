import { alertLabel } from "../lib/state";
import { localDateTime } from "../lib/time";
import type { Alert, Api } from "../lib/types";
import { useLoad } from "../lib/useLoad";

function ending(a: Alert): string {
  // A stray row records an announcement and is stored closed: it has no end worth showing.
  if (a.kind === "stray") return "Announcement only";
  if (a.resolved_at === null) return "Still open";
  const when = localDateTime(a.resolved_at);
  return a.resolved_by === null ? when : `${when} (acknowledged)`;
}

/** The kind of alert, with the app's package for a stray row. */
function naming(a: Alert): string {
  return a.kind === "stray" && a.subject ? `${alertLabel(a.kind)}: ${a.subject}` : alertLabel(a.kind);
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
                <td>{naming(a)}</td>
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
