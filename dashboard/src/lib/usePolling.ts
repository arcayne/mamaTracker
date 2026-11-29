import { useCallback, useEffect, useRef, useState } from "react";
import { LOAD_TIMEOUT_MS } from "./config";

export interface Polled<T> {
  /** The last value that loaded. It stays while a later load fails. */
  data: T | null;
  /** Why the latest load failed, or null. */
  error: string | null;
  /** When `data` was loaded, in milliseconds, or null before the first load. */
  loadedAt: number | null;
  /** Loads now. If a load is already running, one more runs as soon as it ends. */
  refresh(): Promise<void>;
  /** Shows a value the server has just confirmed, then loads to make sure of it. */
  mutate(change: (current: T) => T): void;
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = setTimeout(() => reject(new Error("The server did not answer in time.")), ms);
    work.then(
      (v) => { clearTimeout(id); resolve(v); },
      (e) => { clearTimeout(id); reject(e); },
    );
  });
}

/**
 * Calls `load` at once and then every `intervalMs`. Never runs two loads at the same time.
 * A timer tick that finds a load running is skipped. A `refresh()` that finds one running is
 * remembered: that load may have read the state from before the change the caller just made.
 * A load that does not answer in time counts as failed, so one stuck request (a laptop waking
 * from sleep, a network change) cannot stop the polling and leave old data looking current.
 * A hidden tab does not poll; coming back to it loads at once.
 */
export function usePolling<T>(load: () => Promise<T>, intervalMs: number): Polled<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const loadRef = useRef(load);
  const busy = useRef(false);
  const again = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    loadRef.current = load;
  });

  const run = useCallback(async (asked: boolean) => {
    if (busy.current) {
      if (asked) again.current = true;
      return;
    }
    busy.current = true;
    try {
      do {
        again.current = false;
        try {
          const value = await withTimeout(loadRef.current(), LOAD_TIMEOUT_MS);
          if (alive.current) {
            setData(value);
            setError(null);
            setLoadedAt(Date.now());
          }
        } catch (e) {
          if (alive.current) setError(e instanceof Error ? e.message : String(e));
        }
      } while (again.current && alive.current);
    } finally {
      busy.current = false;
    }
  }, []);

  const refresh = useCallback(() => run(true), [run]);

  const mutate = useCallback((change: (current: T) => T) => {
    setData((current) => (current === null ? current : change(current)));
    void run(true);
  }, [run]);

  useEffect(() => {
    alive.current = true;
    void run(false);
    return () => {
      alive.current = false;
    };
  }, [run]);

  // Apart from the first load above, so that a new interval does not load again by itself.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") void run(false);
    };
    const id = setInterval(tick, intervalMs);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [run, intervalMs]);

  return { data, error, loadedAt, refresh, mutate };
}
