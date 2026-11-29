import { useMemo } from "react";
import type { Api, HomeData, SetModeResult } from "../lib/types";
import { LiveControls } from "./LiveControls";
import { MapView } from "./MapView";
import { OpenAlerts } from "./OpenAlerts";
import { StatusPanel } from "./StatusPanel";

interface Props {
  api: Api;
  /** null until the first load has finished. */
  data: HomeData | null;
  now: number;
  /** Called after an acknowledgement, so the caller reloads. */
  onChanged(): void;
  /** Called with the server's answer after a mode change. */
  onModeChanged(result: SetModeResult): void;
}

export function Home({ api, data, now, onChanged, onModeChanged }: Props) {
  const fix = data?.fix ?? null;
  // The same array until the fix changes, so the map is left alone between loads.
  const points = useMemo(() => (fix === null ? [] : [fix]), [fix]);
  if (data === null) return <p className="card">Loading…</p>;
  if (data.device === null) {
    return (
      <p className="card">
        No device has been created yet. Run the create-device script as docs/deployment/backend.md
        describes.
      </p>
    );
  }
  return (
    <>
      <OpenAlerts api={api} alerts={data.openAlerts} now={now} onChanged={onChanged} />
      <MapView points={points} trail={false} />
      <StatusPanel device={data.device} fix={data.fix} now={now} />
      <LiveControls api={api} device={data.device} now={now} onChanged={onModeChanged} />
    </>
  );
}
