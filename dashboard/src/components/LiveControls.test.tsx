import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { MIN } from "../lib/time";
import type { SetModeResult } from "../lib/types";
import { at, device, fakeApi, LIVE, NOW } from "../test/fakes";
import { LiveControls } from "./LiveControls";

/** Live on the server, not yet confirmed by the phone. */
const UNCONFIRMED = { ...LIVE, reported_mode: "normal", last_ingest_at: at(-5 * MIN) } as const;
const LATER = "The phone will switch at its next check-in, usually within 15 minutes.";

test("in normal mode there is one button, Start", async () => {
  const api = fakeApi();
  const onChanged = vi.fn();
  render(<LiveControls api={api} device={device()} now={NOW} onChanged={onChanged} />);
  expect(screen.queryByRole("button", { name: "Extend" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Stop" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Start live tracking" }));
  expect(api.setMode).toHaveBeenCalledWith("d1", "start");
  expect(onChanged).toHaveBeenCalled();
});

test("while live it counts down and offers Extend and Stop", async () => {
  const api = fakeApi();
  const { rerender } = render(
    <LiveControls api={api} device={device(LIVE)} now={NOW} onChanged={() => {}} />,
  );
  expect(screen.getByText("Live tracking: 28:00 left")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Start live tracking" })).not.toBeInTheDocument();
  rerender(<LiveControls api={api} device={device(LIVE)} now={NOW + 65_000} onChanged={() => {}} />);
  expect(screen.getByText("Live tracking: 26:55 left")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Extend" }));
  expect(api.setMode).toHaveBeenLastCalledWith("d1", "extend");
  await userEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(api.setMode).toHaveBeenLastCalledWith("d1", "stop");
});

test("when the deadline passes it falls back to Start without waiting for the server", () => {
  const { rerender } = render(
    <LiveControls api={fakeApi()} device={device(LIVE)} now={NOW} onChanged={() => {}} />,
  );
  rerender(<LiveControls api={fakeApi()} device={device(LIVE)} now={NOW + 29 * MIN} onChanged={() => {}} />);
  expect(screen.getByRole("button", { name: "Start live tracking" })).toBeInTheDocument();
  expect(screen.queryByText(/left$/)).not.toBeInTheDocument();
});

test("shows 'Waiting for phone' until the phone confirms", () => {
  const { rerender } = render(
    <LiveControls api={fakeApi()} device={device(UNCONFIRMED)} now={NOW} onChanged={() => {}} />,
  );
  expect(screen.getByText("Waiting for phone")).toBeInTheDocument();
  rerender(<LiveControls api={fakeApi()} device={device(LIVE)} now={NOW} onChanged={() => {}} />);
  expect(screen.queryByText("Waiting for phone")).not.toBeInTheDocument();
});

test("a failed push is said plainly while waiting, and the note goes once the phone confirms", async () => {
  const api = fakeApi({
    setMode: vi.fn(async () => ({ mode: "live" as const, live_until: at(30 * MIN), push: "failed" as const })),
  });
  const { rerender } = render(
    <LiveControls api={api} device={device()} now={NOW} onChanged={() => {}} />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Start live tracking" }));
  rerender(<LiveControls api={api} device={device(UNCONFIRMED)} now={NOW} onChanged={() => {}} />);
  expect(screen.getByText("Waiting for phone")).toBeInTheDocument();
  expect(screen.getByText(LATER)).toBeInTheDocument();
  rerender(<LiveControls api={api} device={device(LIVE)} now={NOW} onChanged={() => {}} />);
  expect(screen.queryByText(LATER)).not.toBeInTheDocument();
});

test("a push that was sent adds no note", async () => {
  const api = fakeApi();
  const { rerender } = render(
    <LiveControls api={api} device={device()} now={NOW} onChanged={() => {}} />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Start live tracking" }));
  rerender(<LiveControls api={api} device={device(UNCONFIRMED)} now={NOW} onChanged={() => {}} />);
  expect(screen.getByText("Waiting for phone")).toBeInTheDocument();
  expect(screen.queryByText(LATER)).not.toBeInTheDocument();
});

test("a failed call is reported, nothing is reloaded and the button works again", async () => {
  const api = fakeApi({ setMode: vi.fn(async () => { throw new Error("The mode could not be changed. Try again."); }) });
  const onChanged = vi.fn();
  render(<LiveControls api={api} device={device()} now={NOW} onChanged={onChanged} />);
  await userEvent.click(screen.getByRole("button", { name: "Start live tracking" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The mode could not be changed. Try again.");
  expect(onChanged).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Start live tracking" })).toBeEnabled();
});

test("the buttons are off while a call is running", async () => {
  let finish: () => void = () => {};
  const api = fakeApi({
    setMode: vi.fn(() => new Promise<SetModeResult>((resolve) => {
      finish = () => resolve({ mode: "live", live_until: at(30 * MIN), push: "sent" });
    })),
  });
  render(<LiveControls api={api} device={device()} now={NOW} onChanged={() => {}} />);
  const start = screen.getByRole("button", { name: "Start live tracking" });
  await userEvent.click(start);
  expect(start).toBeDisabled();
  act(() => finish());
  await waitFor(() => expect(start).toBeEnabled());
  expect(api.setMode).toHaveBeenCalledTimes(1);
});
