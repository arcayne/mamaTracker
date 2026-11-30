import { useEffect, useRef, useState } from "react";

export interface Loaded<T> {
  /** null while loading and after a failed load. A failed refresh keeps the value it had. */
  data: T | null;
  /** `failure` when the latest load failed, or null. */
  error: string | null;
  /** Loads again. */
  reload(): void;
  /** Changes the loaded value in place, to show what the server has just confirmed. */
  update(change: (current: T) => T): void;
}

/**
 * Loads once, again whenever `deps` change, and again on `reload()`. Each of those empties `data`
 * first: what was on screen no longer applies, or the viewer asked for it anew. A change in
 * `refreshOn` also loads again, but as a refresh: the old value stays on screen until the new
 * one arrives, so a view that is renewed behind someone's back does not blank under their hands.
 * For views that do not poll.
 */
export function useLoad<T>(
  load: () => Promise<T>,
  deps: unknown[],
  failure: string,
  refreshOn: unknown[] = [],
): Loaded<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** What the last load was for, to tell a refresh (same `deps`, same attempt) from a new load. */
  const loadedFor = useRef<unknown[] | null>(null);

  useEffect(() => {
    let alive = true;
    const wanted = [...deps, attempt];
    const before = loadedFor.current;
    const refresh = before !== null && before.length === wanted.length &&
      before.every((value, i) => Object.is(value, wanted[i]));
    loadedFor.current = wanted;
    if (!refresh) setData(null);
    setError(null);
    load().then(
      (value) => { if (alive) setData(value); },
      () => { if (alive) setError(failure); },
    );
    return () => { alive = false; };
    // `load` is a new function on every render; `deps` say when its result would differ.
  }, [...deps, ...refreshOn, attempt]);

  return {
    data,
    error,
    reload: () => setAttempt((n) => n + 1),
    update: (change) => setData((d) => (d === null ? d : change(d))),
  };
}
