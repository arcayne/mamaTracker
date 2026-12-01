import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { alert, curation, device, fakeApi, home, LIVE } from "../test/fakes";
import { Shell } from "./Shell";

vi.mock("./MapView", () => ({ MapView: () => <div data-testid="map" /> }));

afterEach(() => vi.useRealTimers());

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

test("loads Home and shows the phone's state", async () => {
  const api = fakeApi();
  render(<Shell api={api} />);
  expect(await screen.findByText("Last contact")).toBeInTheDocument();
  expect(api.home).toHaveBeenCalled();
});

test("refreshes every 30 seconds in normal mode", async () => {
  vi.useFakeTimers();
  const api = fakeApi();
  render(<Shell api={api} />);
  await settle();
  const before = vi.mocked(api.home).mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(29_000); });
  expect(vi.mocked(api.home).mock.calls.length).toBe(before);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(vi.mocked(api.home).mock.calls.length).toBe(before + 1);
});

test("refreshes every 10 seconds while live", async () => {
  vi.useFakeTimers();
  // The fakes' LIVE session is measured from their fixed NOW, so the clock is set to it.
  vi.setSystemTime(new Date("2026-11-09T12:00:00.000Z"));
  const api = fakeApi({ home: vi.fn(async () => home({ device: device(LIVE) })) });
  render(<Shell api={api} />);
  await settle();
  await settle();
  const before = vi.mocked(api.home).mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(vi.mocked(api.home).mock.calls.length).toBe(before + 1);
});

test("the History and Alerts tabs load their data for the device", async () => {
  const api = fakeApi();
  render(<Shell api={api} />);
  await screen.findByText("Last contact");
  fireEvent.click(screen.getByRole("tab", { name: "History" }));
  expect(await screen.findByLabelText("Day")).toBeInTheDocument();
  expect(vi.mocked(api.fixesForDay).mock.calls[0][0]).toBe("d1");
  fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
  expect(await screen.findByText("No alerts yet.")).toBeInTheDocument();
  expect(api.alerts).toHaveBeenCalledWith("d1");
});

test("warnings stay visible on every tab", async () => {
  // This test runs on the real clock, so the watchdog time must be real too: the fakes' fixed
  // time would be days old and add a second warning.
  const api = fakeApi({
    home: vi.fn(async () => home({ telegramBroken: true, watchdogLastOk: new Date().toISOString() })),
  });
  render(<Shell api={api} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Telegram messages are not going out");
  fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
  expect(screen.getByText(/Telegram messages are not going out/)).toBeInTheDocument();
});

test("without a device the other tabs say so and load nothing", async () => {
  const api = fakeApi({ home: vi.fn(async () => home({ device: null, fix: null })) });
  render(<Shell api={api} />);
  await screen.findByText(/No device has been created yet/);
  fireEvent.click(screen.getByRole("tab", { name: "History" }));
  expect(screen.getByText("There is no device yet.")).toBeInTheDocument();
  expect(api.fixesForDay).not.toHaveBeenCalled();
});

test("after a change on Home the data is loaded again at once", async () => {
  const api = fakeApi();
  render(<Shell api={api} />);
  const start = await screen.findByRole("button", { name: "Start live tracking" });
  const before = vi.mocked(api.home).mock.calls.length;
  fireEvent.click(start);
  await vi.waitFor(() => expect(vi.mocked(api.home).mock.calls.length).toBeGreaterThan(before));
});

test("an open SOS is announced on the other tabs, and not twice on Home", async () => {
  const api = fakeApi({
    home: vi.fn(async () => home({ openAlerts: [alert()], watchdogLastOk: new Date().toISOString() })),
  });
  render(<Shell api={api} />);
  await screen.findByRole("button", { name: "Acknowledge" });
  expect(screen.queryByText(/SOS open since/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "History" }));
  expect(screen.getByRole("alert")).toHaveTextContent(/SOS open since/);
});

test("a mode change shows at once, even while the reload still brings the old row", async () => {
  // Every load returns the row from before the change, as a slow or failing reload would leave it.
  const api = fakeApi({
    home: vi.fn(async () => home({ watchdogLastOk: new Date().toISOString() })),
    setMode: vi.fn(() => new Promise<never>(() => {})),
  });
  const started = { mode: "live" as const, live_until: new Date(Date.now() + 30 * 60_000).toISOString(), push: "sent" as const };
  vi.mocked(api.setMode).mockResolvedValueOnce(started);
  vi.mocked(api.home).mockImplementation(() => new Promise(() => {}));
  vi.mocked(api.home).mockResolvedValueOnce(home({ watchdogLastOk: new Date().toISOString() }));
  render(<Shell api={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "Start live tracking" }));
  expect(await screen.findByText(/Live tracking: \d+:\d\d left/)).toBeInTheDocument();
  expect(screen.getByText("Waiting for phone")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Start live tracking" })).not.toBeInTheDocument();
});

test("the Apps tab loads the phone's apps and shows a clearing change at once", async () => {
  // The server remembers the switch, as the real one does, so the load that follows agrees.
  let clearing = false;
  const api = fakeApi({
    home: vi.fn(async () => home({ curation: curation({ clearing }) })),
    setClearing: vi.fn(async (_deviceId: string, on: boolean) => {
      clearing = on;
      return true;
    }),
  });
  render(<Shell api={api} />);
  await screen.findByText("Last contact");
  fireEvent.click(screen.getByRole("tab", { name: "Apps" }));
  expect(await screen.findByText(/Clearing is off/)).toBeInTheDocument();
  expect(vi.mocked(api.apps).mock.calls[0][0]).toBe("d1");
  fireEvent.click(screen.getByRole("button", { name: "Switch clearing on" }));
  expect(await screen.findByText(/Clearing is on/)).toBeInTheDocument();
  expect(api.setClearing).toHaveBeenCalledWith("d1", true);
});

test("a poll whose curation read failed keeps the Apps tab and the curation warning", async () => {
  vi.useFakeTimers();
  // The phone checked in long after its last curation block: the "gone quiet" warning shows.
  const quiet = curation({ curation_at: new Date(Date.now() - 5 * 3_600_000).toISOString() });
  const fresh = { last_ingest_at: new Date().toISOString() };
  const api = fakeApi({
    home: vi.fn()
      .mockResolvedValueOnce(home({ device: device(fresh), curation: quiet, watchdogLastOk: new Date().toISOString() }))
      .mockResolvedValue(home({
        device: device(fresh), curation: null, curationFailed: true,
        watchdogLastOk: new Date().toISOString(),
      })),
  });
  render(<Shell api={api} />);
  await settle();
  fireEvent.click(screen.getByRole("tab", { name: "Apps" }));
  await settle();
  expect(screen.getByText(/Clearing is off/)).toBeInTheDocument();
  expect(screen.getByText(/stopped reporting on its apps/)).toBeInTheDocument();
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(api.home).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/Clearing is off/)).toBeInTheDocument();
  expect(screen.getByText(/stopped reporting on its apps/)).toBeInTheDocument();
  expect(screen.queryByText(/Curation c(an|ould )not be/)).toBe(null);
});
