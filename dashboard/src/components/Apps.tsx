import { useMemo, useState } from "react";
import { COUNT_DAYS, SELF_PACKAGE } from "../lib/config";
import { type AppGroups, groupApps, installerText } from "../lib/state";
import { ageText } from "../lib/time";
import type { Api, AppRow, CurationState, Mark } from "../lib/types";
import { useLoad } from "../lib/useLoad";

interface Props {
  api: Api;
  deviceId: string;
  /** null when the curation columns could not be read. */
  curation: CurationState | null;
  /** That read failed in passing; false when the backend does not have curation at all. */
  curationFailed: boolean;
  now: number;
  /** Called with the new state once the server has changed the clearing switch. */
  onClearingChanged(on: boolean): void;
}

/** A button on an app's line: what it says, and the mark it sets (null clears the mark). */
type Action = [label: string, mark: Mark | null];
/** What an app's line says about the app, and the buttons it offers. */
type Row = [state: string, actions: Action[]];
/** Why the last change did not go through, and the app it was about (null: the clearing switch). */
type Failure = { pkg: string | null; text: string };

const MARK_TEXT: Record<Mark, string> = { may_notify: "May notify", silent: "Silent" };
const TO_MAY_NOTIFY: Action = ["May notify", "may_notify"];
const TO_SILENT: Action = ["Silent", "silent"];

const strayRow = (): Row => ["Not one of her apps", [TO_MAY_NOTIFY, TO_SILENT]];

/** Seguiment's own row offers nothing: the phone always lets it notify. */
function hersRow(a: AppRow): Row {
  if (a.package === SELF_PACKAGE || a.mark === null) return ["Always may notify", []];
  return [MARK_TEXT[a.mark], [a.mark === "silent" ? TO_MAY_NOTIFY : TO_SILENT, ["Clear mark", null]]];
}

/** An app that came with the phone is left alone unless it is marked silent. */
function systemRow(a: AppRow): Row {
  if (a.mark === "silent") return [MARK_TEXT.silent, [["Leave alone", null]]];
  return [a.mark === null ? "Left alone" : MARK_TEXT[a.mark], [TO_SILENT]];
}

function reported(value: boolean | null, yes: string, no: string): string {
  if (value === null) return "Not reported yet";
  return value ? yes : no;
}

function countText(n: number | undefined): string {
  if (!n) return `No notifications in ${COUNT_DAYS} days`;
  return `${n} ${n === 1 ? "notification" : "notifications"} in ${COUNT_DAYS} days`;
}

interface ListProps {
  groups: AppGroups;
  counts: Record<string, number>;
  disabled: boolean;
  failure: Failure | null;
  onMark(pkg: string, mark: Mark | null): void;
}

/** The three groups of apps. A failure is shown on the line of the app it was about. */
function AppList({ groups, counts, disabled, failure, onMark }: ListProps) {
  // The installer is named only for an app that someone installed: one that came with the phone
  // has none worth a line.
  const lines = (apps: AppRow[], row: (a: AppRow) => Row, withSource = true) => (
    <ul className="apps">
      {apps.map((a) => {
        const [state, actions] = row(a);
        const source = withSource ? installerText(a.installer) : null;
        return (
          <li key={a.package}>
            <strong>{a.label}</strong>
            <span className="pkg">{a.package}</span>
            <span>{state}</span>
            {source !== null && <span>{source}</span>}
            <span>{countText(counts[a.package])}</span>
            {actions.map(([label, mark]) => (
              <button key={label} type="button" className="quiet" disabled={disabled}
                aria-label={`${label}: ${a.label}`} onClick={() => onMark(a.package, mark)}>
                {label}
              </button>
            ))}
            {failure?.pkg === a.package && <p role="alert" className="error">{failure.text}</p>}
          </li>
        );
      })}
    </ul>
  );
  return (
    <>
      <section className="card">
        <h2>Strays ({groups.strays.length})</h2>
        {groups.strays.length === 0
          ? <p>No strays: every app that someone installed has a mark.</p>
          : lines(groups.strays, strayRow)}
      </section>
      <section className="card">
        <h2>Her apps ({groups.hers.length})</h2>
        {lines(groups.hers, hersRow)}
      </section>
      <details className="card">
        <summary>Came with the phone ({groups.system.length})</summary>
        <p className="hint">Left alone unless marked silent.</p>
        {lines(groups.system, systemRow, false)}
      </details>
    </>
  );
}

/** The Apps tab (docs/curation/contract.md, section 3). */
export function Apps({ api, deviceId, curation, curationFailed, now, onClearingChanged }: Props) {
  // The list is refreshed whenever the phone has sent a new one. `apps_at` comes with every
  // poll, so without this the header would say "Received just now" above an old list. It is a
  // refresh, not a new load: the phone may send a list with every check-in, and the list on
  // screen must not blank under the admin's hands each time.
  const appsAt = curation?.apps_at ?? null;
  const { data, error, reload, update } = useLoad(
    () => api.apps(deviceId, Date.now()), [api, deviceId], "Could not load the apps. Try again.",
    [appsAt],
  );
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  // This component renders again every second with the clock; the sorting is done once per list.
  const groups = useMemo(() => (data === null ? null : groupApps(data)), [data]);

  /** Runs one change. `work` answers null, or the reason the server gave for not doing it. */
  async function act(pkg: string | null, work: () => Promise<string | null>) {
    setBusy(true);
    setFailure(null);
    try {
      const text = await work();
      if (text !== null) setFailure({ pkg, text });
    } catch (e) {
      setFailure({ pkg, text: e instanceof Error ? e.message : "That did not work. Try again." });
    } finally {
      setBusy(false);
    }
  }

  const mark = (pkg: string, value: Mark | null) =>
    act(pkg, async () => {
      if (!(await api.setAppMark(deviceId, pkg, value))) {
        return "That app is no longer in the phone's list. Reload to see the current one.";
      }
      // Shown from the server's answer: the list is not loaded again for one changed mark.
      update((d) => ({
        ...d, apps: d.apps.map((a) => (a.package === pkg ? { ...a, mark: value } : a)),
      }));
      return null;
    });

  const switchClearing = (on: boolean) =>
    act(null, async () => {
      if (!(await api.setClearing(deviceId, on))) return "The device was not found. Reload the page.";
      onClearingChanged(on);
      return null;
    });

  if (curation === null) {
    return (
      <p className="card">
        {curationFailed
          ? "Curation could not be read just now. The page tries again by itself."
          : "Curation cannot be shown. The backend may not have its curation update yet " +
            "(docs/deployment/backend.md, section 11)."}
      </p>
    );
  }

  return (
    <>
      <dl className="card status">
        <dt>Do Not Disturb</dt>
        <dd>{reported(curation.dnd_on, "On", "Off")}</dd>
        <dt>Notification access</dt>
        <dd>{reported(curation.notification_access, "Granted", "Not granted")}</dd>
        <dt>App list</dt>
        <dd>{appsAt === null ? "Not received yet" : `Received ${ageText(appsAt, now)}`}</dd>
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
        {failure?.pkg === null && <p role="alert" className="error">{failure.text}</p>}
      </section>
      <div className="card row">
        <h2>Apps on the phone</h2>
        <button type="button" className="quiet" onClick={reload}>Reload</button>
      </div>
      {error && <p role="alert" className="banner">{error}</p>}
      {data === null && error === null && <p className="card">Loading…</p>}
      {data !== null && groups !== null && (
        data.apps.length === 0
          ? <p className="card">The phone has not sent its list of apps yet.</p>
          : (
            <AppList groups={groups} counts={data.counts} disabled={busy} failure={failure}
              onMark={(pkg, m) => void mark(pkg, m)} />
          )
      )}
    </>
  );
}
