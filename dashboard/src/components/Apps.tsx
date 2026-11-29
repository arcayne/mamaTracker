import { useState } from "react";
import { COUNT_DAYS, SELF_PACKAGE } from "../lib/config";
import { groupApps } from "../lib/state";
import { ageText } from "../lib/time";
import type { Api, AppRow, CurationState, Mark } from "../lib/types";
import { useLoad } from "../lib/useLoad";

interface Props {
  api: Api;
  deviceId: string;
  /** null when the curation columns could not be read. */
  curation: CurationState | null;
  now: number;
  /** Called with the new state once the server has changed the clearing switch. */
  onClearingChanged(on: boolean): void;
}

/** A button on an app's line: what it says, and the mark it sets (null clears the mark). */
type Action = [label: string, mark: Mark | null];

const MARK_TEXT: Record<Mark, string> = { may_notify: "May notify", silent: "Silent" };
const TO_MAY_NOTIFY: Action = ["May notify", "may_notify"];
const TO_SILENT: Action = ["Silent", "silent"];

function reported(value: boolean | null, yes: string, no: string): string {
  if (value === null) return "Not reported yet";
  return value ? yes : no;
}

function countText(n: number | undefined): string {
  if (!n) return `No notifications in ${COUNT_DAYS} days`;
  return `${n} ${n === 1 ? "notification" : "notifications"} in ${COUNT_DAYS} days`;
}

interface LineProps {
  app: AppRow;
  count: number | undefined;
  /** What holds for this app now: its mark, or why it has none. */
  state: string;
  actions: Action[];
  disabled: boolean;
  onMark(mark: Mark | null): void;
}

function AppLine({ app, count, state, actions, disabled, onMark }: LineProps) {
  return (
    <li>
      <strong>{app.label}</strong>
      <span className="pkg">{app.package}</span>
      <span>{state}</span>
      <span>{countText(count)}</span>
      {actions.map(([label, mark]) => (
        <button key={label} type="button" className="quiet" disabled={disabled}
          aria-label={`${label}: ${app.label}`} onClick={() => onMark(mark)}>
          {label}
        </button>
      ))}
    </li>
  );
}

/** The Apps tab (docs/curation/contract.md, section 3). */
export function Apps({ api, deviceId, curation, now, onClearingChanged }: Props) {
  const { data, error, reload } = useLoad(
    () => api.apps(deviceId, Date.now()), [api, deviceId], "Could not load the apps. Try again.",
  );
  /** Marks changed since the list was loaded, by package. They are shown without a new load. */
  const [changed, setChanged] = useState<Record<string, Mark | null>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function act(work: () => Promise<string | null>, fallback: string) {
    setBusy(true);
    setFailure(null);
    try {
      setFailure(await work());
    } catch (e) {
      setFailure(e instanceof Error ? e.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  const mark = (pkg: string, value: Mark | null) =>
    act(async () => {
      if (!(await api.setAppMark(deviceId, pkg, value))) {
        return "That app is no longer in the phone's list. Reload to see the current one.";
      }
      setChanged((c) => ({ ...c, [pkg]: value }));
      return null;
    }, "The mark could not be saved. Try again.");

  const switchClearing = (on: boolean) =>
    act(async () => {
      if (!(await api.setClearing(deviceId, on))) return "The device was not found. Reload the page.";
      onClearingChanged(on);
      return null;
    }, "Clearing could not be changed. Try again.");

  if (curation === null) {
    return (
      <p className="card">
        Curation cannot be shown. The backend may not have its curation update yet
        (docs/deployment/backend.md, section 11).
      </p>
    );
  }

  const groups = data === null ? null : groupApps({
    apps: data.apps.map((a) => (a.package in changed ? { ...a, mark: changed[a.package] } : a)),
    counts: data.counts,
  });
  const line = (app: AppRow, state: string, actions: Action[]) => (
    <AppLine key={app.package} app={app} count={data?.counts[app.package]} state={state}
      actions={actions} disabled={busy} onMark={(m) => void mark(app.package, m)} />
  );

  return (
    <>
      <dl className="card status">
        <dt>Do Not Disturb</dt>
        <dd>{reported(curation.dnd_on, "On", "Off")}</dd>
        <dt>Notification access</dt>
        <dd>{reported(curation.notification_access, "Granted", "Not granted")}</dd>
        <dt>App list</dt>
        <dd>{curation.apps_at === null ? "Not received yet" : `Received ${ageText(curation.apps_at, now)}`}</dd>
        <dt>Clearing</dt>
        <dd>{curation.clearing ? "On" : "Off"}</dd>
      </dl>
      <section className="card controls">
        <p>
          {curation.clearing
            ? "Clearing is on: the phone clears the notifications of strays and of apps marked silent."
            : "Clearing is off: the phone reports and counts, but clears no notification, whatever the marks say."}
        </p>
        <button type="button" disabled={busy} className={curation.clearing ? "quiet" : undefined}
          onClick={() => void switchClearing(!curation.clearing)}>
          {curation.clearing ? "Switch clearing off" : "Switch clearing on"}
        </button>
        <p className="hint">
          A change here reaches the phone at its next check-in, up to an hour later. Marking an app
          "may notify" has its full effect only once the app is also allowed through Do Not Disturb
          on the phone itself.
        </p>
        {failure && <p role="alert" className="error">{failure}</p>}
      </section>
      <div className="card row">
        <h2>Apps on the phone</h2>
        <button type="button" className="quiet" onClick={() => { setChanged({}); reload(); }}>
          Reload
        </button>
      </div>
      {error && <p role="alert" className="banner">{error}</p>}
      {groups === null && error === null && <p className="card">Loading…</p>}
      {data !== null && data.apps.length === 0 && (
        <p className="card">The phone has not sent its list of apps yet.</p>
      )}
      {groups !== null && data !== null && data.apps.length > 0 && (
        <>
          <section className="card">
            <h2>Strays ({groups.strays.length})</h2>
            {groups.strays.length === 0
              ? <p>No strays: every app that someone installed has a mark.</p>
              : (
                <ul className="apps">
                  {groups.strays.map((a) => line(a, "Not one of her apps", [TO_MAY_NOTIFY, TO_SILENT]))}
                </ul>
              )}
          </section>
          <section className="card">
            <h2>Her apps ({groups.hers.length})</h2>
            <ul className="apps">
              {groups.hers.map((a) =>
                // Seguiment's own row: the phone always lets it notify, so there is nothing to choose.
                a.package === SELF_PACKAGE || a.mark === null
                  ? line(a, "Always may notify", [])
                  : line(a, MARK_TEXT[a.mark], [
                    a.mark === "silent" ? TO_MAY_NOTIFY : TO_SILENT, ["Clear mark", null],
                  ])
              )}
            </ul>
          </section>
          <details className="card">
            <summary>Came with the phone ({groups.system.length})</summary>
            <p className="hint">Left alone unless marked silent.</p>
            <ul className="apps">
              {groups.system.map((a) =>
                a.mark === "silent"
                  ? line(a, "Silent", [["Leave alone", null]])
                  : line(a, a.mark === null ? "Left alone" : MARK_TEXT[a.mark], [TO_SILENT])
              )}
            </ul>
          </details>
        </>
      )}
    </>
  );
}
