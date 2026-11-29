import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { MIN } from "../lib/time";
import { at, device, fix, LIVE, NOW } from "../test/fakes";
import { StatusPanel } from "./StatusPanel";

const row = (term: string) => screen.getByText(term).nextElementSibling!;

test("shows the age of the location next to its accuracy", () => {
  render(<StatusPanel device={device()} fix={fix()} now={NOW} />);
  expect(row("Location")).toHaveTextContent("12 min ago, within 12 m");
  expect(row("Last contact")).toHaveTextContent("5 min ago");
  expect(row("Battery")).toHaveTextContent("80%");
  expect(row("Battery optimisation")).toHaveTextContent("Exempt");
  expect(row("Mode")).toHaveTextContent("Normal");
  expect(row("App version")).toHaveTextContent("1.0.0");
});

test("the age keeps counting while the data stays the same", () => {
  const { rerender } = render(<StatusPanel device={device()} fix={fix()} now={NOW} />);
  rerender(<StatusPanel device={device()} fix={fix()} now={NOW + 3 * MIN} />);
  expect(row("Location")).toHaveTextContent("15 min ago");
});

test("a position that was not a fresh reading is marked", () => {
  render(<StatusPanel device={device()} fix={fix({ fresh: false, accuracy_m: null })} now={NOW} />);
  expect(row("Location")).toHaveTextContent("12 min ago (last known position, not a new reading)");
});

test("a phone that never connected and has no location says so", () => {
  render(
    <StatusPanel device={device({ last_ingest_at: null, last_battery_pct: null, last_charging: null })}
      fix={null} now={NOW} />,
  );
  expect(row("Location")).toHaveTextContent("No location yet");
  expect(row("Last contact")).toHaveTextContent("The phone has not connected yet");
  expect(row("Battery")).toHaveTextContent("Unknown");
});

test("charging, a missing exemption and live mode are shown", () => {
  render(
    <StatusPanel
      device={device({ ...LIVE, last_charging: true, battery_exempt: false })} fix={fix()} now={NOW} />,
  );
  expect(row("Battery")).toHaveTextContent("80%, charging");
  expect(row("Battery optimisation")).toHaveTextContent("Not exempt. Android may stop the app.");
  expect(row("Mode")).toHaveTextContent("Live");
});

test("a live deadline that has passed reads as normal mode", () => {
  render(<StatusPanel device={device({ ...LIVE, live_until: at(-MIN) })} fix={fix()} now={NOW} />);
  expect(row("Mode")).toHaveTextContent("Normal");
});
