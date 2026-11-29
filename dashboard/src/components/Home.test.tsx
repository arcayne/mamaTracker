import { render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { alert, fakeApi, fix, home, NOW } from "../test/fakes";
import { Home } from "./Home";
import type { MapPoint } from "./MapView";

vi.mock("./MapView", () => ({
  MapView: ({ points, trail }: { points: MapPoint[]; trail: boolean }) => (
    <div data-testid="map">{points.map((p) => p.id).join(",")}|{String(trail)}</div>
  ),
}));

const show = (data: Parameters<typeof Home>[0]["data"]) =>
  render(<Home api={fakeApi()} data={data} now={NOW} onChanged={() => {}} onModeChanged={() => {}} />);

test("before the first load it only says Loading", () => {
  show(null);
  expect(screen.getByText("Loading…")).toBeInTheDocument();
  expect(screen.queryByTestId("map")).not.toBeInTheDocument();
});

test("with no device row it says how to create one", () => {
  show(home({ device: null, fix: null }));
  expect(screen.getByText(/No device has been created yet/)).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

test("shows the newest fix on the map, the state, the controls and the alerts", () => {
  show(home({ openAlerts: [alert()] }));
  expect(screen.getByTestId("map")).toHaveTextContent("f1|false");
  expect(screen.getByText("Location").nextElementSibling).toHaveTextContent("12 min ago");
  expect(screen.getByRole("button", { name: "Start live tracking" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Acknowledge" })).toBeInTheDocument();
});

test("a device with no location yet still shows its state and controls", () => {
  show(home({ fix: null }));
  expect(screen.getByTestId("map")).toHaveTextContent("|false");
  expect(screen.getByText("No location yet")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Start live tracking" })).toBeInTheDocument();
});

test("open alerts come before the map", () => {
  show(home({ openAlerts: [alert()], fix: fix() }));
  const heading = screen.getByRole("heading", { name: "Open alerts" });
  const map = screen.getByTestId("map");
  expect(heading.compareDocumentPosition(map) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
