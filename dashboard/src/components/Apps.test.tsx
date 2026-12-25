import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { HOUR } from "../lib/time";
import type { Api, AppsData, CurationState } from "../lib/types";
import { app, at, curation, fakeApi, NOW } from "../test/fakes";
import { Apps } from "./Apps";

const LIST: AppsData = {
  apps: [
    app({ package: "dev.mamatracker.app", label: "Seguiment" }),
    app({ package: "com.whatsapp", label: "WhatsApp", mark: "may_notify" }),
    app({ package: "com.example.cards", label: "Cards", mark: "silent" }),
    app({ package: "com.example.game", label: "Candy Game" }),
    app({ package: "com.example.quiz", label: "Quiz" }),
    app({ package: "com.vendor.store", label: "Store", system: true }),
  ],
  counts: { "com.example.quiz": 40, "com.example.game": 1, "com.whatsapp": 12 },
};

function show(
  state: Partial<CurationState> | null = {},
  overrides: Partial<Api> = {},
  curationFailed = false,
) {
  const api = fakeApi({ apps: vi.fn(async () => LIST), ...overrides });
  const onClearingChanged = vi.fn();
  const page = (s: Partial<CurationState> | null) => (
    <Apps api={api} deviceId="d1" curation={s === null ? null : curation(s)} now={NOW}
      curationFailed={curationFailed} onClearingChanged={onClearingChanged} />
  );
  const { rerender } = render(page(state));
  /** Shows the same tab again with another curation state, as a poll would. */
  const update = (s: Partial<CurationState> | null) => rerender(page(s));
  return { api, onClearingChanged, update };
}

/** The list items under the heading that starts with `name`. */
async function group(name: string): Promise<HTMLElement[]> {
  const heading = await screen.findByText((text) => text.startsWith(name));
  return within(heading.parentElement!).queryAllByRole("listitem", { hidden: true });
}

test("strays come first, noisiest first, each with its count and two choices", async () => {
  const { api } = show();
  const strays = await group("Strays (2)");
  expect(api.apps).toHaveBeenCalledWith("d1", expect.any(Number));
  expect(strays.map((li) => within(li).getByText(/^(Quiz|Candy Game)$/).textContent))
    .toEqual(["Quiz", "Candy Game"]);
  expect(strays[0]).toHaveTextContent("com.example.quiz");
  expect(strays[0]).toHaveTextContent("40 notifications in 7 days");
  expect(strays[1]).toHaveTextContent("1 notification in 7 days");
  expect(within(strays[0]).getAllByRole("button").map((b) => b.textContent))
    .toEqual(["May notify", "Silent"]);
});

test("her apps show their mark; Seguiment itself has no buttons", async () => {
  show();
  const hers = await group("Her apps (3)");
  expect(hers[0]).toHaveTextContent("WhatsApp");
  expect(hers[0]).toHaveTextContent("May notify");
  expect(within(hers[0]).getAllByRole("button").map((b) => b.textContent))
    .toEqual(["Silent", "Clear mark"]);
  expect(hers[1]).toHaveTextContent("Cards");
  expect(hers[1]).toHaveTextContent("No notifications in 7 days");
  expect(within(hers[1]).getAllByRole("button").map((b) => b.textContent))
    .toEqual(["May notify", "Clear mark"]);
  expect(hers[2]).toHaveTextContent("Seguiment");
  expect(hers[2]).toHaveTextContent("Always may notify");
  expect(within(hers[2]).queryAllByRole("button")).toEqual([]);
});

test("apps that came with the phone are left alone unless marked silent", async () => {
  show();
  const system = await group("Came with the phone (1)");
  expect(system[0]).toHaveTextContent("Store");
  expect(system[0]).toHaveTextContent("Left alone");
  expect(within(system[0]).getAllByRole("button", { hidden: true }).map((b) => b.textContent))
    .toEqual(["Silent"]);
});

test("marking a stray makes it one of her apps without loading the list again", async () => {
  const { api } = show();
  await group("Strays (2)");
  await userEvent.click(screen.getByRole("button", { name: "Silent: Candy Game" }));
  expect(api.setAppMark).toHaveBeenCalledWith("d1", "com.example.game", "silent");
  expect((await group("Strays (1)")).length).toBe(1);
  const hers = await group("Her apps (4)");
  expect(hers.some((li) => li.textContent!.includes("Candy Game"))).toBe(true);
  expect(api.apps).toHaveBeenCalledTimes(1);
});

test("clearing a mark makes the app a stray again", async () => {
  const { api } = show();
  await group("Strays (2)");
  await userEvent.click(screen.getByRole("button", { name: "Clear mark: Cards" }));
  expect(api.setAppMark).toHaveBeenCalledWith("d1", "com.example.cards", null);
  expect((await group("Strays (3)")).length).toBe(3);
});

test("a refused mark shows the reason and changes nothing", async () => {
  const reason = "This is the last app that may notify. Switch clearing off before changing it.";
  const setAppMark = vi.fn<() => Promise<boolean>>()
    .mockRejectedValueOnce(new Error(reason))
    .mockResolvedValue(true);
  show({}, { setAppMark });
  await group("Strays (2)");
  await userEvent.click(screen.getByRole("button", { name: "Silent: WhatsApp" }));
  // On the app's own line, next to the button that was pressed, not at the top of the tab.
  const whatsapp = (await group("Her apps (3)"))[0];
  expect(await within(whatsapp).findByRole("alert")).toHaveTextContent(reason);
  expect(whatsapp).toHaveTextContent("May notify");
  expect(screen.getAllByRole("alert").length).toBe(1);
  // The next action clears it.
  await userEvent.click(screen.getByRole("button", { name: "Clear mark: Cards" }));
  // Cards is a stray again, so two of her apps are left; WhatsApp's line no longer complains.
  expect(within((await group("Her apps (2)"))[0]).queryByRole("alert")).toBe(null);
});

test("a mark for an app that has left the list says so", async () => {
  show({}, { setAppMark: vi.fn(async () => false) });
  await group("Strays (2)");
  await userEvent.click(screen.getByRole("button", { name: "Silent: Quiz" }));
  const quiz = (await group("Strays (2)"))[0];
  expect(await within(quiz).findByRole("alert"))
    .toHaveTextContent("That app is no longer in the phone's list.");
});

test("the clearing switch is changed on the server and the caller is told", async () => {
  const { api, onClearingChanged } = show({ clearing: false });
  expect(screen.getByText(/Clearing is off: the phone reports and counts/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Switch clearing on" }));
  expect(api.setClearing).toHaveBeenCalledWith("d1", true);
  expect(onClearingChanged).toHaveBeenCalledWith(true);
});

test("switching clearing off", async () => {
  const off = show({ clearing: true });
  expect(screen.getByText(/Clearing is on: the phone clears/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Switch clearing off" }));
  expect(off.api.setClearing).toHaveBeenCalledWith("d1", false);
});

test("a refusal to switch clearing on shows the reason and tells nobody", async () => {
  const reason = "Mark at least one app that someone installed \"may notify\" first.";
  const { onClearingChanged } = show(
    { clearing: false }, { setClearing: vi.fn(async () => { throw new Error(reason); }) },
  );
  await userEvent.click(screen.getByRole("button", { name: "Switch clearing on" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(reason);
  expect(onClearingChanged).not.toHaveBeenCalled();
});

test("a new list from the phone replaces the one on screen without blanking it", async () => {
  const NEWER: AppsData = {
    apps: [...LIST.apps, app({ package: "com.example.atlas", label: "Atlas" })],
    counts: LIST.counts,
  };
  let arrive = () => {};
  const apps = vi.fn<() => Promise<AppsData>>()
    .mockResolvedValueOnce(LIST)
    .mockImplementationOnce(() => new Promise((resolve) => { arrive = () => resolve(NEWER); }));
  const { update } = show({ apps_at: at(-HOUR) }, { apps });
  await group("Strays (2)");
  await userEvent.click(screen.getByRole("button", { name: "Silent: Candy Game" }));
  await group("Strays (1)");
  // A poll brings the same list time: nothing is loaded.
  update({ apps_at: at(-HOUR), dnd_on: false });
  expect(apps).toHaveBeenCalledTimes(1);
  // A new list is on its way: the old one stays on screen meanwhile, so the admin keeps
  // their place. (The phone may send a list with every check-in.)
  update({ apps_at: at(0) });
  expect(apps).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Loading…")).toBe(null);
  expect((await group("Strays (1)")).length).toBe(1);
  // It has arrived: the page shows what the server says, the new stray included.
  arrive();
  const strays = await group("Strays (3)");
  expect(strays.some((li) => li.textContent!.includes("Atlas"))).toBe(true);
});

test("Reload empties the list while it loads, so a press is seen to do something", async () => {
  let arrive = () => {};
  const apps = vi.fn<() => Promise<AppsData>>()
    .mockResolvedValueOnce(LIST)
    .mockImplementationOnce(() => new Promise((resolve) => { arrive = () => resolve(LIST); }));
  show({}, { apps });
  await group("Strays (2)");
  await userEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect(await screen.findByText("Loading…")).toBeInTheDocument();
  arrive();
  expect((await group("Strays (2)")).length).toBe(2);
});

test("the state the phone reported is shown, and what it has not reported", () => {
  show({ dnd_on: false, notification_access: null, apps_at: at(-2 * HOUR) });
  const text = (term: string) => screen.getByText(term).nextElementSibling!.textContent;
  expect(text("Do Not Disturb")).toBe("Off");
  expect(text("Notification access")).toBe("Not reported yet");
  expect(text("App list")).toBe("Received 2 h ago");
  expect(text("Clearing")).toBe("Off");
});

test("it says how soon a change takes effect and what a mark cannot do", () => {
  show();
  expect(screen.getByText(/reaches the phone at its next check-in, up to an hour later/))
    .toBeInTheDocument();
  expect(screen.getByText(/also allowed through Do Not Disturb on the phone itself/))
    .toBeInTheDocument();
});

test("before the phone has sent a list it says so", async () => {
  show({ apps_at: null }, { apps: vi.fn(async () => ({ apps: [], counts: {} })) });
  expect(await screen.findByText("The phone has not sent its list of apps yet.")).toBeInTheDocument();
  expect(screen.getByText("App list").nextElementSibling!.textContent).toBe("Not received yet");
});

test("without the curation state it says that curation cannot be shown", () => {
  show(null);
  expect(screen.getByText(/The backend may not have its curation update yet/)).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBe(null);
});

test("a curation read that failed in passing does not blame the backend's version", () => {
  show(null, {}, true);
  expect(screen.getByText(/Curation could not be read just now/)).toBeInTheDocument();
  expect(screen.queryByText(/curation update/)).toBe(null);
  expect(screen.queryByRole("button")).toBe(null);
});

test("a failed load is reported and Reload tries again", async () => {
  const apps = vi.fn<() => Promise<AppsData>>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(LIST);
  show({}, { apps });
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the apps. Try again.");
  await userEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect((await group("Strays (2)")).length).toBe(2);
});

test("an app that someone installed says where it came from, when the phone reported it", async () => {
  const list: AppsData = {
    apps: [
      app({ package: "com.example.game", label: "Candy Game", installer: "com.android.vending" }),
      app({ package: "com.example.quiz", label: "Quiz", installer: "com.example.store" }),
      app({ package: "com.example.tool", label: "Tool", installer: "" }),
      app({ package: "com.example.plain", label: "Plain", installer: null }),
      app({ package: "com.example.old", label: "Old" }),
      app({ package: "com.whatsapp", label: "WhatsApp", mark: "may_notify", installer: "com.android.vending" }),
      app({ package: "com.vendor.store", label: "Store", system: true, installer: "" }),
    ],
    counts: {},
  };
  show({}, { apps: vi.fn(async () => list) });
  const strays = await group("Strays (5)");
  const line = (name: string) => strays.find((li) => within(li).queryByText(name))!;
  expect(line("Candy Game")).toHaveTextContent("Installer: Play Store");
  expect(line("Quiz")).toHaveTextContent("Installer: com.example.store");
  expect(line("Tool")).toHaveTextContent("No installer on record");
  for (const name of ["Plain", "Old"]) {
    expect(line(name)).not.toHaveTextContent(/installer/i);
  }
  expect((await group("Her apps (1)"))[0]).toHaveTextContent("Installer: Play Store");
  // An app that came with the phone has no installer worth a line.
  expect((await group("Came with the phone (1)"))[0]).not.toHaveTextContent(/installer/i);
});
