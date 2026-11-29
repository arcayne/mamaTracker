import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { App } from "./App";
import { fakeApi } from "./test/fakes";

// The real map needs a browser that can lay things out. Its own behaviour is checked by hand.
vi.mock("./components/MapView", () => ({ MapView: () => <div data-testid="map" /> }));

test("without a session it shows the sign-in form", async () => {
  render(<App api={fakeApi({ hasSession: vi.fn(async () => false) })} />);
  expect(await screen.findByLabelText("Email")).toBeInTheDocument();
  expect(screen.getByLabelText("Password")).toBeInTheDocument();
});

test("signing in sends the trimmed email and the password", async () => {
  const api = fakeApi({ hasSession: vi.fn(async () => false) });
  render(<App api={api} />);
  await userEvent.type(await screen.findByLabelText("Email"), " admin@example.com ");
  await userEvent.type(screen.getByLabelText("Password"), "secret");
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(api.signIn).toHaveBeenCalledWith("admin@example.com", "secret");
});

test("a refused sign-in says so without saying which part was wrong", async () => {
  const api = fakeApi({
    hasSession: vi.fn(async () => false),
    signIn: vi.fn(async () => { throw new Error("Invalid login credentials"); }),
  });
  render(<App api={api} />);
  await userEvent.type(await screen.findByLabelText("Email"), "admin@example.com");
  await userEvent.type(screen.getByLabelText("Password"), "wrong");
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Sign-in failed. Check the email and password.");
});

test("the session change after sign-in opens the dashboard", async () => {
  let announce: (signedIn: boolean) => void = () => {};
  const api = fakeApi({
    hasSession: vi.fn(async () => false),
    onSessionChange: vi.fn((cb) => { announce = cb; return () => {}; }),
  });
  render(<App api={api} />);
  await screen.findByLabelText("Email");
  act(() => announce(true));
  expect(await screen.findByRole("button", { name: "Sign out" })).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "Home" })).toHaveAttribute("aria-selected", "true");
});

test("signing out goes back to the form, and the next account is checked afresh", async () => {
  let announce: (signedIn: boolean) => void = () => {};
  const isAdmin = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const api = fakeApi({ isAdmin, onSessionChange: vi.fn((cb) => { announce = cb; return () => {}; }) });
  render(<App api={api} />);
  await screen.findByRole("tab", { name: "Home" });
  act(() => announce(false));
  expect(await screen.findByLabelText("Email")).toBeInTheDocument();
  // A second account signs in on the same page: nothing of the dashboard shows meanwhile.
  act(() => announce(true));
  expect(screen.queryByRole("tab", { name: "Home" })).not.toBeInTheDocument();
  expect(await screen.findByText("This account has no access to mamaTracker.")).toBeInTheDocument();
});

test("an admin with a session goes straight to the dashboard", async () => {
  render(<App api={fakeApi()} />);
  expect(await screen.findByRole("tab", { name: "History" })).toBeInTheDocument();
  expect(screen.queryByLabelText("Email")).not.toBeInTheDocument();
});

test("an account that is not an admin sees no data and can sign out", async () => {
  const api = fakeApi({ isAdmin: vi.fn(async () => false) });
  render(<App api={api} />);
  expect(await screen.findByText("This account has no access to mamaTracker.")).toBeInTheDocument();
  expect(api.home).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(api.signOut).toHaveBeenCalled();
});

test("a failed access check is not shown as 'no access' and can be tried again", async () => {
  const isAdmin = vi.fn<() => Promise<boolean>>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(true);
  render(<App api={fakeApi({ isAdmin })} />);
  expect(await screen.findByText("Could not check your access.")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("tab", { name: "Home" })).toBeInTheDocument();
});

test("a page built without its settings says so", () => {
  render(<App api={fakeApi()} configured={false} />);
  expect(screen.getByText(/built without its settings/)).toBeInTheDocument();
});
