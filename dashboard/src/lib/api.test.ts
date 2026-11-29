import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, test } from "vitest";
import { createApi, orNull, refusal } from "./api";

test("orNull gives the value of a read that worked and null for one that failed", () => {
  expect(orNull({ data: { clearing: true }, error: null })).toEqual({ clearing: true });
  expect(orNull({ data: null, error: null })).toBe(null);
  // A backend without the curation update refuses the columns: the page must do without them.
  expect(orNull({ data: null, error: { message: "column devices.clearing does not exist" } }))
    .toBe(null);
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
