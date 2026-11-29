import { useState } from "react";
import { isLive, remainingSeconds, waitingForPhone } from "../lib/state";
import { countdownText } from "../lib/time";
import type { Api, Device, ModeAction, SetModeResult } from "../lib/types";

interface Props {
  api: Api;
  device: Device;
  now: number;
  /** Called with the server's answer after a successful change, so the caller shows it and reloads. */
  onChanged(result: SetModeResult): void;
}

export function LiveControls({ api, device, now, onChanged }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The last change was stored but its push did not go out. */
  const [pushFailed, setPushFailed] = useState(false);

  const live = isLive(device, now);
  const waiting = waitingForPhone(device, now);

  async function change(action: ModeAction) {
    setBusy(true);
    setError(null);
    try {
      const result = await api.setMode(device.id, action);
      setPushFailed(result.push === "failed");
      onChanged(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The mode could not be changed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card controls">
      {live
        ? (
          <>
            <p className="countdown">Live tracking: {countdownText(remainingSeconds(device, now))} left</p>
            {waiting && <p className="waiting">Waiting for phone</p>}
            {waiting && pushFailed && (
              <p>The phone will switch at its next check-in, usually within 15 minutes.</p>
            )}
            <button type="button" disabled={busy} onClick={() => void change("extend")}>Extend</button>
            <button type="button" disabled={busy} className="quiet" onClick={() => void change("stop")}>
              Stop
            </button>
          </>
        )
        : (
          <button type="button" disabled={busy} onClick={() => void change("start")}>
            Start live tracking
          </button>
        )}
      {error && <p role="alert" className="error">{error}</p>}
    </section>
  );
}
