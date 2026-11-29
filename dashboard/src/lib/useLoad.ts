import { useEffect, useState } from "react";

export interface Loaded<T> {
  /** null while loading and after a failure. */
  data: T | null;
  /** `failure` when the latest load failed, or null. */
  error: string | null;
  /** Loads again. */
  reload(): void;
}

/** Loads once, again whenever `deps` change, and again on `reload()`. For views that do not poll. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[], failure: string): Loaded<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);
    load().then(
      (value) => { if (alive) setData(value); },
      () => { if (alive) setError(failure); },
    );
    return () => { alive = false; };
    // `load` is a new function on every render; `deps` say when its result would differ.
  }, [...deps, attempt]);

  return { data, error, reload: () => setAttempt((n) => n + 1) };
}
