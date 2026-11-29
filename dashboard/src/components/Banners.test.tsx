import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { DAY, HOUR, MIN } from "../lib/time";
import { alert, at, curation, home, NOW } from "../test/fakes";
import { Banners } from "./Banners";

test("a healthy backend shows no warning", () => {
  const { container } = render(<Banners data={home()} error={null} now={NOW} loadedAt={NOW} showSos />);
  expect(container).toBeEmptyDOMElement();
});

test("the Telegram warning shows while a message is stuck", () => {
  render(<Banners data={home({ telegramBroken: true })} error={null} now={NOW} loadedAt={NOW} showSos />);
  expect(screen.getByRole("alert")).toHaveTextContent("Telegram messages are not going out");
});

test("the watchdog warning shows when no run finished in the last 15 minutes", () => {
  render(<Banners data={home({ watchdogLastOk: at(-16 * MIN) })} error={null} now={NOW} loadedAt={NOW} showSos />);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Alerts are not being checked. The last check finished 16 min ago.",
  );
});

test("the watchdog warning shows when no run has ever finished", () => {
  render(<Banners data={home({ watchdogLastOk: null })} error={null} now={NOW} loadedAt={NOW} showSos />);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Alerts are not being checked. No check has finished yet.",
  );
});

test("the watchdog warning appears by itself as time passes", () => {
  const data = home({ watchdogLastOk: at(-14 * MIN) });
  const { rerender } = render(<Banners data={data} error={null} now={NOW} loadedAt={NOW} showSos />);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  rerender(<Banners data={data} error={null} now={NOW + 2 * MIN} loadedAt={NOW + 2 * MIN} showSos />);
  expect(screen.getByRole("alert")).toHaveTextContent("Alerts are not being checked");
});

test("a failed refresh says how old the data on screen is", () => {
  const { rerender } = render(
    <Banners data={home()} error="offline" now={NOW} loadedAt={NOW - 3 * MIN} showSos />,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Could not refresh. This page shows what was loaded 3 min ago.",
  );
  rerender(<Banners data={null} error="offline" now={NOW} loadedAt={null} showSos />);
  expect(screen.getByRole("alert")).toHaveTextContent("Could not load the data.");
});

test("data that has not been renewed for 90 seconds is called old, even with no error", () => {
  const data = home();
  const { rerender } = render(<Banners data={data} error={null} now={NOW + 90_000} loadedAt={NOW} showSos />);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  // A tab that slept for 20 minutes: one warning, about the page, not a false one about the watchdog.
  rerender(<Banners data={data} error={null} now={NOW + 20 * MIN} loadedAt={NOW} showSos />);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Could not refresh. This page shows what was loaded 20 min ago.",
  );
});

test("an open SOS is announced where the alert list is not on screen", () => {
  const data = home({ openAlerts: [alert({ kind: "location_off" }), alert({ id: "a2" })] });
  const { rerender } = render(<Banners data={data} error={null} now={NOW} loadedAt={NOW} showSos />);
  expect(screen.getByRole("alert")).toHaveTextContent(/^SOS open since .*Go to Home to see it\.$/);
  rerender(<Banners data={data} error={null} now={NOW} loadedAt={NOW} showSos={false} />);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  // A condition alert alone is not announced this way.
  rerender(
    <Banners data={home({ openAlerts: [alert({ kind: "silent" })] })} error={null} now={NOW}
      loadedAt={NOW} showSos />,
  );
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("nothing is claimed before the first load", () => {
  const { container } = render(<Banners data={null} error={null} now={NOW} loadedAt={NOW} showSos />);
  expect(container).toBeEmptyDOMElement();
});

// Curation. In the fakes the phone last checked in 5 minutes ago.

test("the curation warning shows when the phone checks in but has stopped reporting on curation", () => {
  const data = home({ curation: curation({ curation_at: at(-5 * HOUR) }) });
  render(<Banners data={data} error={null} now={NOW} loadedAt={NOW} showSos />);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The phone has stopped reporting on its apps and notifications. " +
      "What the Apps tab shows was last reported 5 h ago.",
  );
});

test("no curation warning while an SOS is open: curation is skipped on purpose then", () => {
  const data = home({
    curation: curation({ curation_at: at(-5 * HOUR) }), openAlerts: [alert({ kind: "sos" })],
  });
  const { container } = render(
    <Banners data={data} error={null} now={NOW} loadedAt={NOW} showSos={false} />,
  );
  expect(container).toBeEmptyDOMElement();
});

test("the app-list warning shows when curation arrives but the list of apps does not", () => {
  const data = home({ curation: curation({ apps_at: at(-3 * DAY) }) });
  render(<Banners data={data} error={null} now={NOW} loadedAt={NOW} showSos />);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The phone's list of apps has stopped arriving, so a new app would go unnoticed. " +
      "The last list came 3 days ago.",
  );
});

test("the app-list warning also shows when no list has ever arrived", () => {
  const data = home({ curation: curation({ apps_at: null }) });
  render(<Banners data={data} error={null} now={NOW} loadedAt={NOW} showSos />);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The phone reports on its notifications but has never sent its list of apps, " +
      "so a new app would go unnoticed.",
  );
});

test("neither curation warning is judged on old data", () => {
  const data = home({ curation: curation({ curation_at: at(-5 * HOUR), apps_at: at(-9 * DAY) }) });
  render(<Banners data={data} error={null} now={NOW} loadedAt={NOW - 2 * MIN} showSos />);
  const alerts = screen.getAllByRole("alert");
  expect(alerts.length).toBe(1);
  expect(alerts[0]).toHaveTextContent("Could not refresh.");
});

test("no curation warning when the curation state could not be read", () => {
  const { container } = render(
    <Banners data={home({ curation: null })} error={null} now={NOW} loadedAt={NOW} showSos />,
  );
  expect(container).toBeEmptyDOMElement();
});
