import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useNow } from "./useNow";
import { usePolling } from "./usePolling";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Lets resolved promises and their state updates settle. */
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

test("loads at once, then again every interval", async () => {
  let n = 0;
  const load = vi.fn(async () => ++n);
  const { result } = renderHook(() => usePolling(load, 30_000));
  expect(result.current.data).toBe(null);
  await settle();
  expect(result.current.data).toBe(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(result.current.data).toBe(2);
  expect(load).toHaveBeenCalledTimes(2);
});

test("a failed load keeps the last data and reports the error, then recovers", async () => {
  const load = vi.fn<() => Promise<string>>()
    .mockResolvedValueOnce("first")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce("third");
  const { result } = renderHook(() => usePolling(load, 10_000));
  await settle();
  expect([result.current.data, result.current.error]).toEqual(["first", null]);
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect([result.current.data, result.current.error]).toEqual(["first", "offline"]);
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect([result.current.data, result.current.error]).toEqual(["third", null]);
});

test("a slow load is not started twice", async () => {
  let release: (v: string) => void = () => {};
  const load = vi.fn(() => new Promise<string>((resolve) => { release = resolve; }));
  const { result } = renderHook(() => usePolling(load, 10_000));
  // The ticks at 10 seconds finds the first load still running, inside its time limit.
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => { release("done"); await vi.advanceTimersByTimeAsync(0); });
  expect(result.current.data).toBe("done");
});

test("a refresh asked for during a load runs once more when that load ends", async () => {
  const releases: ((v: string) => void)[] = [];
  const load = vi.fn(() => new Promise<string>((resolve) => { releases.push(resolve); }));
  const { result } = renderHook(() => usePolling(load, 60_000));
  // The first load is still running and would bring the state from before the change.
  await act(async () => { void result.current.refresh(); void result.current.refresh(); });
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => { releases[0]("old"); await vi.advanceTimersByTimeAsync(0); });
  expect(load).toHaveBeenCalledTimes(2);
  await act(async () => { releases[1]("new"); await vi.advanceTimersByTimeAsync(0); });
  expect(result.current.data).toBe("new");
  expect(load).toHaveBeenCalledTimes(2);
});

test("refresh loads now, and a new interval takes effect", async () => {
  let n = 0;
  const load = vi.fn(async () => ++n);
  const { result, rerender } = renderHook(({ ms }) => usePolling(load, ms), {
    initialProps: { ms: 30_000 },
  });
  await settle();
  await act(async () => { await result.current.refresh(); });
  expect(result.current.data).toBe(2);
  rerender({ ms: 10_000 });
  await settle();
  const before = load.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(load.mock.calls.length).toBe(before + 1);
});

test("a load that never answers is given up, reported, and the next one runs", async () => {
  const load = vi.fn<() => Promise<string>>()
    .mockResolvedValueOnce("first")
    .mockImplementationOnce(() => new Promise<string>(() => {}))
    .mockResolvedValueOnce("third");
  vi.setSystemTime(new Date("2026-11-09T12:00:00.000Z"));
  const { result } = renderHook(() => usePolling(load, 30_000));
  await settle();
  const firstAt = result.current.loadedAt;
  expect(firstAt).toBe(Date.parse("2026-11-09T12:00:00.000Z"));
  // The second load starts at 30 s and hangs. It is given up 20 s later.
  await act(async () => { await vi.advanceTimersByTimeAsync(50_000); });
  expect([result.current.data, result.current.error]).toEqual(["first", "The server did not answer in time."]);
  expect(result.current.loadedAt).toBe(firstAt);
  // The tick at 60 s is free to run.
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect([result.current.data, result.current.error]).toEqual(["third", null]);
  expect(result.current.loadedAt).toBe(firstAt! + 60_000);
});

test("coming back to the tab loads at once", async () => {
  const load = vi.fn(async () => 1);
  renderHook(() => usePolling(load, 30_000));
  await settle();
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await vi.advanceTimersByTimeAsync(0); });
  expect(load).toHaveBeenCalledTimes(2);
});

test("stops when the component goes away", async () => {
  const load = vi.fn(async () => 1);
  const { unmount } = renderHook(() => usePolling(load, 10_000));
  await settle();
  unmount();
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(load).toHaveBeenCalledTimes(1);
});

test("useNow ticks once a second", async () => {
  vi.setSystemTime(new Date("2026-11-09T12:00:00.000Z"));
  const { result } = renderHook(() => useNow());
  const first = result.current;
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(result.current - first).toBe(3000);
});
