import { handleIngest } from "../ingest/handler.ts";
import {
  type Clock, createTestDevice, type Harness, harness, MIN, resetDb, TEST_TOKEN,
} from "./helpers.ts";

/** A clean database with one device, plus a fresh harness. */
export async function arrange(
  deviceOverrides: Record<string, unknown> = {},
): Promise<{ h: Harness; deviceId: string }> {
  await resetDb();
  const deviceId = await createTestDevice(deviceOverrides);
  return { h: harness(), deviceId };
}

/** Epoch milliseconds of a database timestamp, or null. */
export function ms(iso: string | null): number | null {
  return iso === null ? null : Date.parse(iso);
}

/** A healthy status block. */
export function statusOk(overrides: Record<string, unknown> = {}) {
  return {
    battery_pct: 82, charging: false, location_enabled: true, permission: "always",
    precise: true, battery_exempt: true, mode: "normal", app_version: "1.0.0",
    rejected_count: 0, ...overrides,
  };
}

/** A valid fix taken one minute before the fake clock's current time. */
export function fix(clock: Clock, overrides: Record<string, unknown> = {}) {
  return {
    id: crypto.randomUUID(), recorded_at: clock.iso(-MIN), location_time: clock.iso(-MIN),
    lat: 41.3851, lon: 2.1734, accuracy_m: 12, provider: "fused", fresh: true,
    battery_pct: 82, charging: false, mode: "normal", ...overrides,
  };
}

/** An SOS event pressed now, with its own position from one minute ago. */
export function sos(clock: Clock, overrides: Record<string, unknown> = {}) {
  return {
    id: crypto.randomUUID(), kind: "sos", occurred_at: clock.iso(),
    lat: 41.4, lon: 2.2, accuracy_m: 8, location_time: clock.iso(-MIN), ...overrides,
  };
}

/** A full request body sent "now". `parts` replaces any top-level field. */
export function body(h: Harness, parts: Record<string, unknown> = {}) {
  return { sent_at: h.clock.iso(), status: statusOk(), events: [], fixes: [], ...parts };
}

export interface IngestResult {
  status: number;
  json: Record<string, any>;
}

/** Calls the handler directly. A string payload is sent as it is; `token: null` sends no header. */
export async function post(
  h: Harness,
  payload: unknown,
  token: string | null = TEST_TOKEN,
): Promise<IngestResult> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token !== null) headers["X-Device-Token"] = token;
  const res = await handleIngest(
    new Request("http://localhost/ingest", {
      method: "POST",
      headers,
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
    h.deps,
  );
  return { status: res.status, json: await res.json() };
}
