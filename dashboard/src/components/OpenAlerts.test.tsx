import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { MIN } from "../lib/time";
import { alert, at, fakeApi, NOW } from "../test/fakes";
import { OpenAlerts } from "./OpenAlerts";

test("with nothing open it says so", () => {
  render(<OpenAlerts api={fakeApi()} alerts={[]} now={NOW} onChanged={() => {}} />);
  expect(screen.getByText("No open alerts.")).toBeInTheDocument();
});

test("an SOS can be acknowledged, and the data is reloaded afterwards", async () => {
  const api = fakeApi();
  const onChanged = vi.fn();
  render(<OpenAlerts api={api} alerts={[alert()]} now={NOW} onChanged={onChanged} />);
  const item = screen.getByRole("listitem");
  expect(item).toHaveTextContent("SOS");
  expect(item).toHaveTextContent("3 min ago");
  await userEvent.click(within(item).getByRole("button", { name: "Acknowledge" }));
  expect(api.acknowledgeSos).toHaveBeenCalledWith("a1");
  expect(onChanged).toHaveBeenCalled();
});

test("a condition alert has no button and says it clears by itself", () => {
  render(
    <OpenAlerts api={fakeApi()} now={NOW} onChanged={() => {}}
      alerts={[alert({ id: "a2", kind: "location_off", opened_at: at(-40 * MIN), lat: null, lon: null })]} />,
  );
  const item = screen.getByRole("listitem");
  expect(item).toHaveTextContent("Location switched off");
  expect(item).toHaveTextContent("Clears automatically when fixed.");
  expect(within(item).queryByRole("button")).not.toBeInTheDocument();
  expect(within(item).queryByRole("link")).not.toBeInTheDocument();
});

test("an alert with a position links to it on a map and says how old the position is", () => {
  render(<OpenAlerts api={fakeApi()} alerts={[alert()]} now={NOW} onChanged={() => {}} />);
  expect(screen.getByRole("link", { name: "Position from 4 min ago" })).toHaveAttribute(
    "href", "https://www.openstreetmap.org/?mlat=41.4&mlon=2.2#map=17/41.4/2.2",
  );
});

test("a failed acknowledgement is reported and the button works again", async () => {
  const api = fakeApi({ acknowledgeSos: vi.fn(async () => { throw new Error("offline"); }) });
  const onChanged = vi.fn();
  render(<OpenAlerts api={api} alerts={[alert()]} now={NOW} onChanged={onChanged} />);
  await userEvent.click(screen.getByRole("button", { name: "Acknowledge" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not acknowledge. Try again.");
  expect(screen.getByRole("button", { name: "Acknowledge" })).toBeEnabled();
  expect(onChanged).not.toHaveBeenCalled();
});

test("a curation alert shows no position link; a tracking alert still does", () => {
  render(
    <OpenAlerts api={fakeApi()} now={NOW} onChanged={() => {}}
      alerts={[alert({ id: "a1", kind: "dnd_off" }), alert({ id: "a2", kind: "location_off" })]} />,
  );
  const [dnd, location] = screen.getAllByRole("listitem");
  expect(dnd).toHaveTextContent("Do Not Disturb is off");
  expect(within(dnd).queryByRole("link")).toBe(null);
  expect(within(location).getByRole("link")).toBeInTheDocument();
});
