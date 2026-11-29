import { expect, test } from "vitest";
import { orNull, refusal } from "./api";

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
