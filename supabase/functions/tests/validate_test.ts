import { assertEquals } from "jsr:@std/assert@1";
import { type ParsedRequest, parseRequest } from "../_shared/validate.ts";

const NOW_MS = Date.parse("2026-11-09T12:00:00.000Z");
const NOW = new Date(NOW_MS);
const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (offsetMs: number) => new Date(NOW_MS + offsetMs).toISOString();

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function status(overrides: Record<string, unknown> = {}) {
  return {
    battery_pct: 82, charging: false, location_enabled: true, permission: "always",
    precise: true, battery_exempt: true, mode: "normal", app_version: "1.0.0",
    rejected_count: 0, ...overrides,
  };
}

function fix(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id, recorded_at: at(-10 * MIN), location_time: at(-10 * MIN), lat: 41.3851, lon: 2.1734,
    accuracy_m: 12, provider: "fused", fresh: true, battery_pct: 82, charging: false,
    mode: "normal", ...overrides,
  };
}

function request(parts: Record<string, unknown> = {}) {
  return { sent_at: at(0), status: status(), events: [], fixes: [], ...parts };
}

function ok(body: unknown): ParsedRequest {
  const result = parseRequest(body, NOW);
  if (!result.ok) throw new Error(`expected a valid request, got: ${result.error}`);
  return result.value;
}

function bad(body: unknown) {
  assertEquals(parseRequest(body, NOW).ok, false, JSON.stringify(body));
}

Deno.test("envelope: the body must be a JSON object", () => {
  for (const body of [null, "text", 42, [request()]]) bad(body);
});

Deno.test("envelope: sent_at must be an ISO 8601 time with a zone", () => {
  for (const sent_at of [undefined, null, 1762689600, "yesterday", "2026-11-09 12:00:00", "2026-11-09T12:00:00"]) {
    bad(request({ sent_at }));
  }
  // Seconds are mandatory, and a time before 1970 is refused (the database cannot store year 0000).
  bad(request({ sent_at: "2026-11-09T12:00Z" }));
  bad(request({ sent_at: "0000-01-01T00:00:00Z" }));
});

Deno.test("envelope: events and fixes must be arrays when present", () => {
  bad(request({ events: {} }));
  bad(request({ fixes: "none" }));
  ok({ sent_at: at(0), status: status() }); // both absent is a heartbeat
});

Deno.test("envelope: more than 500 fixes is refused", () => {
  const fixes = Array.from({ length: 501 }, () => fix(crypto.randomUUID()));
  bad(request({ fixes }));
  assertEquals(ok(request({ fixes: fixes.slice(0, 500) })).fixes.length, 500);
});

Deno.test("envelope: an invalid status fails the request", () => {
  bad(request({ status: "fine" }));
  bad(request({ status: status({ permission: "sometimes" }) }));
  bad(request({ status: status({ mode: "turbo" }) }));
  bad(request({ status: status({ battery_pct: 150 }) }));
  bad(request({ status: status({ location_enabled: "yes" }) }));
  bad(request({ status: status({ app_version: 7 }) }));
  bad(request({ status: status({ app_version: "1.0\u0000" }) }));
  const missing: Record<string, unknown> = status();
  delete missing.precise;
  bad(request({ status: missing }));
});

Deno.test("envelope: fixes without a status are refused", () => {
  bad({ sent_at: at(0), fixes: [fix(A)] });
});

Deno.test("envelope: a push token that cannot be stored is ignored, not refused", () => {
  assertEquals(ok(request({ fcm_token: 12 })).fcmToken, null);
  assertEquals(ok(request({ fcm_token: "tok\u0000" })).fcmToken, null);
  assertEquals(ok(request({ fcm_token: "t".repeat(4097) })).fcmToken, null);
  assertEquals(ok(request({ fcm_token: "t".repeat(4096) })).fcmToken, "t".repeat(4096));
  assertEquals(ok(request({ fcm_token: "tok-1" })).fcmToken, "tok-1");
  assertEquals(ok(request({ fcm_token: "" })).fcmToken, null);
  assertEquals(ok(request({ fcm_token: null })).fcmToken, null);
  assertEquals(ok(request()).fcmToken, null);
});

Deno.test("a heartbeat parses to a status and nothing else", () => {
  const parsed = ok(request({ status: status({ battery_pct: null, charging: null, rejected_count: 3 }) }));
  assertEquals(parsed.status, {
    battery_pct: null, charging: null, location_enabled: true, permission: "always",
    precise: true, battery_exempt: true, mode: "normal", app_version: "1.0.0",
    shutting_down: false,
  });
  assertEquals(parsed.rejectedCount, 3);
  assertEquals(parsed.events, []);
  assertEquals(parsed.fixes, []);
  assertEquals(parsed.rejectedIds, []);
});

Deno.test("shutting_down: only the value true counts, and no other value fails the request", () => {
  const flag = (value: unknown) =>
    ok(request({ status: status({ shutting_down: value }) })).status!.shutting_down;
  assertEquals(flag(true), true);
  for (const other of [undefined, null, false, "true", 1, 0, {}, [true]]) {
    assertEquals(flag(other), false, JSON.stringify(other));
  }
  // An app from before the field never sends it.
  assertEquals(ok(request()).status!.shutting_down, false);
});

Deno.test("the minimal form is accepted: no status, events with id and kind only", () => {
  const parsed = ok({ sent_at: at(0), events: [{ id: A, kind: "sos" }] });
  assertEquals(parsed.status, null);
  assertEquals(parsed.events, [
    { id: A, occurred_at: at(0), lat: null, lon: null, accuracy_m: null, location_time: null },
  ]);
});

Deno.test("skew: times are untouched when the phone clock is within 120 seconds", () => {
  const parsed = ok(request({ sent_at: at(-90_000), fixes: [fix(A)] }));
  assertEquals(parsed.fixes[0].location_time, at(-10 * MIN));
  assertEquals(parsed.fixes[0].recorded_at, at(-10 * MIN));
});

Deno.test("skew: a phone clock one hour behind is corrected", () => {
  const parsed = ok(request({
    sent_at: at(-HOUR),
    fixes: [fix(A, { recorded_at: at(-HOUR - 9 * MIN), location_time: at(-HOUR - 10 * MIN) })],
    events: [{ id: B, kind: "sos", occurred_at: at(-HOUR - 2 * MIN) }],
  }));
  assertEquals(parsed.fixes[0].recorded_at, at(-9 * MIN));
  assertEquals(parsed.fixes[0].location_time, at(-10 * MIN));
  assertEquals(parsed.events[0].occurred_at, at(-2 * MIN));
});

Deno.test("skew: a phone clock one hour ahead is corrected", () => {
  const parsed = ok(request({
    sent_at: at(HOUR),
    fixes: [fix(A, { recorded_at: at(HOUR - 10 * MIN), location_time: at(HOUR - 10 * MIN) })],
  }));
  assertEquals(parsed.fixes[0].location_time, at(-10 * MIN));
  // A clock 13 years ahead and items stamped 1975: corrected, they would fall before 1970,
  // which the database cannot store. Such a fix is rejected; an SOS is kept and coerced.
  const far = ok(request({
    sent_at: "2040-01-01T00:00:00Z",
    fixes: [
      fix(B, { recorded_at: "2040-01-01T00:00:00Z", location_time: "1975-01-01T00:00:00Z" }),
      fix(C, { recorded_at: "1975-01-01T00:00:00Z", location_time: "2039-12-31T23:50:00Z" }),
    ],
    events: [{
      id: A, kind: "sos", occurred_at: "1975-01-01T00:00:00Z",
      lat: 41.4, lon: 2.2, accuracy_m: 8, location_time: "1975-01-01T00:00:00Z",
    }],
  }));
  assertEquals(far.fixes, []);
  assertEquals(far.rejectedIds.sort(), [B, C]);
  assertEquals(far.events, [
    { id: A, occurred_at: at(0), lat: null, lon: null, accuracy_m: null, location_time: null },
  ]);
});

Deno.test("skew: a time still in the future is clamped to server now", () => {
  const small = ok(request({ sent_at: at(-30_000), fixes: [fix(A, { location_time: at(60_000) })] }));
  assertEquals(small.fixes[0].location_time, at(0));
  const large = ok(request({
    sent_at: at(-HOUR),
    fixes: [fix(A, { location_time: at(-HOUR + 5 * MIN) })],
    events: [{ id: B, kind: "sos", occurred_at: at(-HOUR + 5 * MIN) }],
  }));
  assertEquals(large.fixes[0].location_time, at(0));
  assertEquals(large.events[0].occurred_at, at(0));
});

Deno.test("times with offsets and sub-millisecond digits are understood", () => {
  const parsed = ok(request({
    sent_at: "2026-11-09T13:00:00+01:00",
    fixes: [fix(A, { location_time: "2026-11-09T11:50:00.123456789Z" })],
  }));
  assertEquals(parsed.fixes[0].location_time, "2026-11-09T11:50:00.123Z");
});

Deno.test("fixes: each invalid fix is rejected on its own", () => {
  const ids = Array.from({ length: 12 }, () => crypto.randomUUID());
  const parsed = ok(request({
    fixes: [
      fix(A),
      fix(ids[10], { recorded_at: "0000-01-01T00:00:00Z" }),
      fix(ids[11], { provider: "gp\u0000s" }),
      fix(ids[0], { lat: 91 }),
      fix(ids[1], { lon: -181 }),
      fix(ids[2], { recorded_at: "garbage" }),
      fix(ids[3], { location_time: null }),
      fix(ids[4], { fresh: "yes" }),
      fix(ids[5], { mode: "fast" }),
      fix(ids[6], { accuracy_m: -1 }),
      fix(ids[7], { battery_pct: 101 }),
      fix(ids[8], { charging: "no" }),
      fix(ids[9], { provider: 7 }),
      fix("not-a-uuid"),
      fix(B),
    ],
  }));
  assertEquals(parsed.fixes.map((f) => f.id), [A, B]);
  assertEquals(parsed.rejectedIds.sort(), [...ids, "not-a-uuid"].sort());
});

Deno.test("fixes: optional fields may be null or absent", () => {
  const sparse: Record<string, unknown> = fix(A, { accuracy_m: null, battery_pct: null });
  delete sparse.provider;
  delete sparse.charging;
  const parsed = ok(request({ fixes: [sparse] }));
  assertEquals(parsed.fixes[0], {
    id: A, recorded_at: at(-10 * MIN), location_time: at(-10 * MIN), lat: 41.3851, lon: 2.1734,
    accuracy_m: null, provider: null, fresh: true, battery_pct: null, charging: null, mode: "normal",
  });
});

Deno.test("items without a string id are skipped, not reported", () => {
  const parsed = ok(request({
    fixes: [fix(A), { ...fix(B), id: 5 }, "junk", null],
    events: [{ kind: "sos" }, 12],
  }));
  assertEquals(parsed.fixes.map((f) => f.id), [A]);
  assertEquals(parsed.events, []);
  assertEquals(parsed.rejectedIds, []);
});

Deno.test("ids are lowercased and repeated ids collapse to the first", () => {
  const parsed = ok(request({
    fixes: [fix(A.toUpperCase()), fix(A, { lat: 1 })],
    events: [{ id: B.toUpperCase(), kind: "sos" }, { id: B, kind: "sos" }],
  }));
  assertEquals(parsed.fixes.length, 1);
  assertEquals(parsed.fixes[0].id, A);
  assertEquals(parsed.fixes[0].lat, 41.3851);
  assertEquals(parsed.events.map((e) => e.id), [B]);
});

Deno.test("sos: a flawed event is coerced, never rejected", () => {
  const parsed = ok(request({
    events: [{ id: A, kind: "sos", occurred_at: "garbage", lat: 999, lon: "x", accuracy_m: -4, location_time: 7 }],
  }));
  assertEquals(parsed.events, [
    { id: A, occurred_at: at(0), lat: null, lon: null, accuracy_m: null, location_time: null },
  ]);
  assertEquals(parsed.rejectedIds, []);
});

Deno.test("sos: a complete position is kept and skew-corrected", () => {
  const parsed = ok(request({
    sent_at: at(-HOUR),
    events: [{
      id: A, kind: "sos", occurred_at: at(-HOUR - MIN),
      lat: 41.4, lon: 2.2, accuracy_m: 8, location_time: at(-HOUR - 3 * MIN),
    }],
  }));
  assertEquals(parsed.events[0], {
    id: A, occurred_at: at(-MIN), lat: 41.4, lon: 2.2, accuracy_m: 8, location_time: at(-3 * MIN),
  });
});

Deno.test("sos: a position without a valid time is dropped whole", () => {
  const parsed = ok(request({
    events: [{ id: A, kind: "sos", occurred_at: at(-MIN), lat: 41.4, lon: 2.2, accuracy_m: 8 }],
  }));
  assertEquals(parsed.events[0].lat, null);
  assertEquals(parsed.events[0].lon, null);
  assertEquals(parsed.events[0].accuracy_m, null);
  assertEquals(parsed.events[0].occurred_at, at(-MIN));
});

Deno.test("events: an unknown kind or a bad id is rejected", () => {
  const parsed = ok(request({
    events: [{ id: A, kind: "fall" }, { id: "nope", kind: "sos" }, { id: C, kind: "sos" }],
  }));
  assertEquals(parsed.events.map((e) => e.id), [C]);
  assertEquals(parsed.rejectedIds.sort(), [A, "nope"].sort());
});

Deno.test("a tiny accuracy is kept as it is, for a fix and for an SOS", () => {
  const parsed = ok(request({
    fixes: [fix(A, { accuracy_m: 1e-50 }), fix(B, { accuracy_m: 0.001 })],
    events: [{
      id: C, kind: "sos", occurred_at: at(-MIN),
      lat: 41.4, lon: 2.2, accuracy_m: 1e-50, location_time: at(-MIN),
    }],
  }));
  assertEquals(parsed.fixes.map((f) => f.accuracy_m), [1e-50, 0.001]);
  assertEquals(parsed.events[0].accuracy_m, 1e-50);
});
