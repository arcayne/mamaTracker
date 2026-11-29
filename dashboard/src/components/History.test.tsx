import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { MIN } from "../lib/time";
import { at, fakeApi, fix, NOW } from "../test/fakes";
import { History } from "./History";
import type { MapPoint } from "./MapView";

vi.mock("./MapView", () => ({
  MapView: ({ points, trail }: { points: MapPoint[]; trail: boolean }) => (
    <div data-testid="map">{points.map((p) => p.id).join(",")}|{String(trail)}</div>
  ),
}));

const DAY_FIXES = [
  fix({ id: "f1", location_time: at(-120 * MIN) }),
  fix({ id: "f2", location_time: at(-60 * MIN), fresh: false, accuracy_m: null }),
];

// The test script sets TZ=Europe/Madrid, where NOW is 13:00 on 9 November.
test("opens on today, with the day's trail and a row per fix", async () => {
  const api = fakeApi({ fixesForDay: vi.fn(async () => DAY_FIXES) });
  render(<History api={api} deviceId="d1" now={NOW} />);
  expect(await screen.findByTestId("map")).toHaveTextContent("f1,f2|true");
  expect(api.fixesForDay).toHaveBeenCalledWith("d1", "2026-11-09");
  const rows = screen.getAllByRole("row").slice(1);
  expect(rows.length).toBe(2);
  expect(rows[0]).toHaveTextContent("12 m");
  expect(rows[0]).not.toHaveTextContent("Last known position");
  expect(rows[1]).toHaveTextContent("Last known position");
});

test("the date can go back 30 days and not past today", () => {
  render(<History api={fakeApi()} deviceId="d1" now={NOW} />);
  const input = screen.getByLabelText("Day");
  expect(input).toHaveAttribute("max", "2026-11-09");
  expect(input).toHaveAttribute("min", "2026-10-10");
});

test("choosing another day loads that day", async () => {
  const api = fakeApi();
  render(<History api={api} deviceId="d1" now={NOW} />);
  fireEvent.change(screen.getByLabelText("Day"), { target: { value: "2026-11-03" } });
  expect(await screen.findByText("No locations on this day.")).toBeInTheDocument();
  expect(api.fixesForDay).toHaveBeenLastCalledWith("d1", "2026-11-03");
});

test("a failed load is reported and Reload tries again", async () => {
  const fixesForDay = vi.fn<() => Promise<typeof DAY_FIXES>>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(DAY_FIXES);
  render(<History api={fakeApi({ fixesForDay })} deviceId="d1" now={NOW} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load this day. Try again.");
  await userEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect(await screen.findByTestId("map")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
