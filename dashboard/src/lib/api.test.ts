import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, test } from "vitest";
import { createApi, optionalRead, refusal } from "./api";

test("optionalRead tells a backend that lacks the columns from a read that failed in passing", () => {
  expect(optionalRead({ data: { clearing: true }, error: null }))
    .toEqual({ value: { clearing: true }, failed: false });
  expect(optionalRead({ data: null, error: null })).toEqual({ value: null, failed: false });
  // A backend without the curation update refuses the columns: the page must do without them.
  const missing = { message: "column devices.clearing does not exist", code: "42703" };
  expect(optionalRead({ data: null, error: missing })).toEqual({ value: null, failed: false });
  // Anything else says nothing about the backend: the read may work the next time.
  expect(optionalRead({ data: null, error: { message: "offline" } }))
    .toEqual({ value: null, failed: true });
  expect(optionalRead({ data: null, error: { message: "timeout", code: "57014" } }))
    .toEqual({ value: null, failed: true });
});

test("refusal words a refused change by its error code", () => {
  const texts = { "22023": "Not like that.", "42501": "Not you." };
  expect(refusal({ code: "22023" }, texts, "Try again.")).toBe("Not like that.");
  expect(refusal({ code: "42501" }, texts, "Try again.")).toBe("Not you.");
  expect(refusal({ code: "XX000" }, texts, "Try again.")).toBe("Try again.");
  expect(refusal({}, texts, "Try again.")).toBe("Try again.");
});

type Answer = { data: unknown[] | null; error: { message: string; code?: string } | null };

/** A client whose every `alerts` read is answered by `answer`, given the columns asked for. */
function alertsClient(answer: (columns: string) => Answer) {
  const asked: string[] = [];
  const client = {
    from: () => ({
      select: (columns: string) => {
        asked.push(columns);
        const chain = {
          eq: () => chain,
          order: () => chain,
          range: () => Promise.resolve(answer(columns)),
        };
        return chain;
      },
    }),
  };
  return { api: createApi(client as unknown as SupabaseClient), asked };
}

test("the alerts log still loads from a backend that has no subject column", async () => {
  const row = { id: "a1", kind: "silent" };
  const { api, asked } = alertsClient((columns) =>
    columns.includes("subject")
      ? { data: null, error: { message: "column alerts.subject does not exist", code: "42703" } }
      : { data: [row], error: null }
  );
  expect(await api.alerts("d1")).toEqual([row]);
  expect(asked.map((c) => c.includes("subject"))).toEqual([true, false]);
});

test("the alerts log asks once when the backend has the subject column", async () => {
  const { api, asked } = alertsClient(() => ({ data: [], error: null }));
  expect(await api.alerts("d1")).toEqual([]);
  expect(asked.length).toBe(1);
});

test("any other failure of the alerts log is a failure, with no second read", async () => {
  const { api, asked } = alertsClient(() => ({ data: null, error: { message: "offline" } }));
  await expect(api.alerts("d1")).rejects.toThrow("offline");
  expect(asked.length).toBe(1);
});

/** A client that answers every read from `answer`, given the table and the columns asked for. */
function readClient(answer: (table: string, columns: string) => unknown) {
  const from = (table: string) => ({
    select: (columns: string) => {
      const result = Promise.resolve(answer(table, columns));
      // Every filter gives the same query back; awaiting it gives the answer.
      const query: unknown = new Proxy({}, {
        get: (_target, key) => (key === "then" ? result.then.bind(result) : () => query),
      });
      return query;
    },
  });
  return createApi({ from } as unknown as SupabaseClient);
}

test("home says whether the curation read failed in passing or the backend lacks curation", async () => {
  const home = (error: { message: string; code?: string }) =>
    readClient((table, columns) => {
      if (table === "devices" && columns.includes("clearing")) return { data: null, error };
      if (table === "devices") return { data: { id: "d1" }, error: null };
      if (table === "alerts") return { data: [], error: null };
      return { data: null, error: null, count: 0 };
    }).home(0);
  expect(await home({ message: "offline" }))
    .toMatchObject({ device: { id: "d1" }, curation: null, curationFailed: true });
  expect(await home({ message: "column devices.clearing does not exist", code: "42703" }))
    .toMatchObject({ device: { id: "d1" }, curation: null, curationFailed: false });
});

test("the app list still loads from a backend that has no installer column", async () => {
  const asked: string[] = [];
  const row = { package: "com.example.game", label: "Candy Game" };
  const api = readClient((table, columns) => {
    if (table !== "apps") return { data: [], error: null };
    asked.push(columns);
    return columns.includes("installer")
      ? { data: null, error: { message: "column apps.installer does not exist", code: "42703" } }
      : { data: [row], error: null };
  });
  expect(await api.apps("d1", 0)).toEqual({ apps: [row], counts: {} });
  expect(asked.map((c) => c.includes("installer"))).toEqual([true, false]);
});

test("the app list asks once when the backend has the installer column", async () => {
  const asked: string[] = [];
  const row = { package: "com.example.game", label: "Candy Game", installer: "com.android.vending" };
  const api = readClient((table, columns) => {
    if (table === "apps") asked.push(columns);
    return { data: table === "apps" ? [row] : [], error: null };
  });
  expect((await api.apps("d1", 0)).apps).toEqual([row]);
  expect(asked.length).toBe(1);
  expect(asked[0]).toContain("installer");
});

test("an app list that fails for any other reason is a failure, not an older backend", async () => {
  const asked: string[] = [];
  const api = readClient((table, columns) => {
    if (table !== "apps") return { data: [], error: null };
    asked.push(columns);
    return { data: null, error: { message: "timeout", code: "57014" } };
  });
  await expect(api.apps("d1", 0)).rejects.toThrow("timeout");
  expect(asked.length).toBe(1);
});
