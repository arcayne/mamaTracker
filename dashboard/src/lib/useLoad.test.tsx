import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { useLoad } from "./useLoad";

type List = { mark: string | null };

/** A load whose every call waits until the test answers it. */
function slowLoad() {
  const answers: ((value: List) => void)[] = [];
  const load = vi.fn(() => new Promise<List>((resolve) => { answers.push(resolve); }));
  const answer = (n: number, value: List) => act(async () => { answers[n](value); });
  return { load, answer };
}

const silent = (d: List): List => ({ ...d, mark: "silent" });

test("a change made while a refresh is under way is applied to what the refresh brings", async () => {
  const { load, answer } = slowLoad();
  const { result, rerender } = renderHook(
    ({ at }) => useLoad(load, ["d1"], "failed", [at]), { initialProps: { at: 1 } },
  );
  await answer(0, { mark: null });
  rerender({ at: 2 });
  // The refresh read the list before the server stored the change; the change comes after.
  act(() => result.current.update(silent));
  expect(result.current.data).toEqual({ mark: "silent" });
  await answer(1, { mark: null });
  expect(result.current.data).toEqual({ mark: "silent" });
});

test("a change made while the list is empty for a reload is applied when it arrives", async () => {
  const { load, answer } = slowLoad();
  const { result } = renderHook(() => useLoad(load, ["d1"], "failed"));
  await answer(0, { mark: null });
  act(() => result.current.reload());
  expect(result.current.data).toBe(null);
  act(() => result.current.update(silent));
  await answer(1, { mark: null });
  expect(result.current.data).toEqual({ mark: "silent" });
});

test("a change made before a load began is not applied to it again", async () => {
  const { load, answer } = slowLoad();
  const { result } = renderHook(() => useLoad(load, ["d1"], "failed"));
  await answer(0, { mark: null });
  act(() => result.current.update(silent));
  expect(result.current.data).toEqual({ mark: "silent" });
  // The reload starts afterwards, so what it reads is newer than the change.
  act(() => result.current.reload());
  await answer(1, { mark: "may_notify" });
  expect(result.current.data).toEqual({ mark: "may_notify" });
});

test("a change made for one list is not applied to the list loaded for something else", async () => {
  const { load, answer } = slowLoad();
  const { result, rerender } = renderHook(
    ({ id }) => useLoad(load, [id], "failed"), { initialProps: { id: "d1" } },
  );
  await answer(0, { mark: null });
  rerender({ id: "d1" });
  act(() => result.current.reload());
  act(() => result.current.update(silent));
  rerender({ id: "d2" });
  await answer(2, { mark: null });
  expect(result.current.data).toEqual({ mark: null });
});
