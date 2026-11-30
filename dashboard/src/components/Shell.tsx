import { useCallback, useEffect, useState } from "react";
import { POLL_NORMAL_MS } from "../lib/config";
import { applyModeResult, pollIntervalMs } from "../lib/state";
import type { Api, SetModeResult } from "../lib/types";
import { useNow } from "../lib/useNow";
import { usePolling } from "../lib/usePolling";
import { AlertsLog } from "./AlertsLog";
import { Apps } from "./Apps";
import { Banners } from "./Banners";
import { History } from "./History";
import { Home } from "./Home";

const TABS = ["Home", "History", "Apps", "Alerts"] as const;
type Tab = (typeof TABS)[number];

export function Shell({ api }: { api: Api }) {
  const now = useNow();
  const [tab, setTab] = useState<Tab>("Home");
  const [intervalMs, setIntervalMs] = useState(POLL_NORMAL_MS);
  const load = useCallback(() => api.home(Date.now()), [api]);
  // The polling goes on under every tab, so the warnings are always current.
  const { data, error, loadedAt, refresh, mutate } = usePolling(load, intervalMs);

  // A mode change is shown from the server's own answer, then confirmed by a load.
  const onModeChanged = (result: SetModeResult) =>
    mutate((d) => (d.device === null ? d : { ...d, device: applyModeResult(d.device, result) }));
  // The clearing switch likewise: shown from the server's answer, then confirmed by a load.
  const onClearingChanged = (on: boolean) =>
    mutate((d) => (d.curation === null ? d : { ...d, curation: { ...d.curation, clearing: on } }));

  // 10 seconds while live, 30 otherwise. It follows the data that the polling itself brings.
  const wanted = pollIntervalMs(data?.device ?? null, now);
  useEffect(() => setIntervalMs(wanted), [wanted]);

  const deviceId = data?.device?.id ?? null;
  const noDevice = <p className="card">There is no device yet.</p>;

  return (
    <div>
      <header>
        <h1>mamaTracker</h1>
        <button type="button" className="quiet" onClick={() => void api.signOut()}>Sign out</button>
      </header>
      <nav role="tablist">
        {TABS.map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </nav>
      <Banners data={data} error={error} loadedAt={loadedAt} now={now} showSos={tab !== "Home"} />
      <main>
        {tab === "Home" && (
          <Home api={api} data={data} now={now} onChanged={() => void refresh()}
            onModeChanged={onModeChanged} />
        )}
        {tab === "History" &&
          (deviceId === null ? noDevice : <History api={api} deviceId={deviceId} now={now} />)}
        {tab === "Apps" && (deviceId === null ? noDevice : (
          <Apps api={api} deviceId={deviceId} curation={data?.curation ?? null} now={now}
            onClearingChanged={onClearingChanged} />
        ))}
        {tab === "Alerts" && (deviceId === null ? noDevice : <AlertsLog api={api} deviceId={deviceId} />)}
      </main>
    </div>
  );
}
