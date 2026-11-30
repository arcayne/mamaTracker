import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { HOUR, MIN } from "../lib/time";
import { alert, at, fakeApi } from "../test/fakes";
import { AlertsLog } from "./AlertsLog";

test("lists each alert with how it ended", async () => {
  const api = fakeApi({
    alerts: vi.fn(async () => [
      alert({ id: "a1", kind: "location_off", opened_at: at(-10 * MIN) }),
      alert({ id: "a2", kind: "sos", opened_at: at(-2 * HOUR), resolved_at: at(-HOUR), resolved_by: "u1" }),
      alert({ id: "a3", kind: "silent", opened_at: at(-5 * HOUR), resolved_at: at(-4 * HOUR) }),
    ]),
  });
  render(<AlertsLog api={api} deviceId="d1" />);
  const rows = (await screen.findAllByRole("row")).slice(1);
  expect(api.alerts).toHaveBeenCalledWith("d1");
  expect(rows.length).toBe(3);
  expect(rows[0]).toHaveTextContent("Location switched off");
  expect(rows[0]).toHaveTextContent("Still open");
  expect(rows[1]).toHaveTextContent("SOS");
  expect(rows[1]).toHaveTextContent("acknowledged");
  expect(rows[2]).toHaveTextContent("Phone silent");
  expect(rows[2]).not.toHaveTextContent("acknowledged");
  expect(rows[2]).not.toHaveTextContent("Still open");
});

test("with no alerts it says so", async () => {
  render(<AlertsLog api={fakeApi()} deviceId="d1" />);
  expect(await screen.findByText("No alerts yet.")).toBeInTheDocument();
});

test("a failed load is reported and Reload tries again", async () => {
  const alerts = vi.fn<() => Promise<never[]>>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce([]);
  render(<AlertsLog api={fakeApi({ alerts })} deviceId="d1" />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the alerts. Try again.");
  await userEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect(await screen.findByText("No alerts yet.")).toBeInTheDocument();
});

test("a stray row names the app and shows no end time", async () => {
  const api = fakeApi({
    alerts: vi.fn(async () => [
      alert({
        id: "a1", kind: "stray", subject: "com.example.game", opened_at: at(-HOUR),
        resolved_at: at(-HOUR),
      }),
    ]),
  });
  render(<AlertsLog api={api} deviceId="d1" />);
  const [row] = (await screen.findAllByRole("row")).slice(1);
  expect(row).toHaveTextContent("New app installed: com.example.game");
  // Its row is stored closed: an end time would only repeat the opening time.
  expect(row).toHaveTextContent("Announcement only");
});
