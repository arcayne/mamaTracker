import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { CLIENT_OPTIONS, type Deps } from "../_shared/deps.ts";
import { sha256Hex } from "../_shared/token.ts";

const API_URL = Deno.env.get("API_URL")!;
const ANON_KEY = Deno.env.get("ANON_KEY")!;
const SERVICE_ROLE_KEY = Deno.env.get("SERVICE_ROLE_KEY")!;

export const TEST_TOKEN = "TESTTKN23456789ABCDE";
export const TEST_PASSWORD = "test-password-123";
export const BASE_MS = Date.parse("2026-11-09T12:00:00.000Z");
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

/** Service-role client for arranging and inspecting data. */
export const admin: SupabaseClient = createClient(API_URL, SERVICE_ROLE_KEY, CLIENT_OPTIONS);

export function anonClient(): SupabaseClient {
  return createClient(API_URL, ANON_KEY, CLIENT_OPTIONS);
}

/** A test wrapper: supabase-js keeps sockets and timers that Deno's sanitizers flag. */
export function it(name: string, fn: () => Promise<void> | void) {
  Deno.test({ name, sanitizeOps: false, sanitizeResources: false, fn });
}

/** Unwraps a supabase-js result, throwing on error. */
export function must<T>(res: { data: T | null; error: unknown }): T {
  if (res.error) throw new Error(JSON.stringify(res.error));
  return res.data as T;
}

export class Clock {
  ms = BASE_MS;
  now = () => new Date(this.ms);
  advance(ms: number) {
    this.ms += ms;
  }
  /** ISO string at the current fake time plus an offset. */
  iso(offsetMs = 0): string {
    return new Date(this.ms + offsetMs).toISOString();
  }
}

export interface NetCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

/** Stands in for Telegram, Google OAuth and FCM. */
export class FakeNet {
  calls: NetCall[] = [];
  /** Number of upcoming Telegram requests that will fail with HTTP 500. */
  telegramFailures = 0;
  fcmStatus = 200;
  fcmBody: unknown = { name: "projects/test/messages/1" };

  fetch: typeof fetch = (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    this.calls.push({
      url,
      method: init?.method ?? "GET",
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === "string" ? init.body : String(init?.body ?? ""),
    });
    if (url.startsWith("https://api.telegram.org/")) {
      if (this.telegramFailures > 0) {
        this.telegramFailures--;
        return Promise.resolve(Response.json(
          { ok: false, description: "Internal Server Error" },
          { status: 500 },
        ));
      }
      return Promise.resolve(Response.json({ ok: true, result: { message_id: 1 } }));
    }
    if (url === "https://oauth2.googleapis.com/token") {
      return Promise.resolve(Response.json({ access_token: "fake-access", expires_in: 3600 }));
    }
    if (url.startsWith("https://fcm.googleapis.com/")) {
      return Promise.resolve(Response.json(this.fcmBody, { status: this.fcmStatus }));
    }
    return Promise.reject(new Error(`FakeNet: unexpected request to ${url}`));
  };

  telegram(): NetCall[] {
    return this.calls.filter((c) => c.url.startsWith("https://api.telegram.org/"));
  }
  /** The `text` field of every Telegram message sent so far. */
  telegramTexts(): string[] {
    return this.telegram().map((c) => JSON.parse(c.body).text as string);
  }
  fcm(): NetCall[] {
    return this.calls.filter((c) => c.url.startsWith("https://fcm.googleapis.com/"));
  }
}

export interface Harness {
  deps: Deps;
  clock: Clock;
  net: FakeNet;
}

export function harness(): Harness {
  const clock = new Clock();
  const net = new FakeNet();
  const deps: Deps = {
    db: admin,
    userDb: (authorization) =>
      createClient(API_URL, ANON_KEY, {
        ...CLIENT_OPTIONS,
        global: { headers: { Authorization: authorization } },
      }),
    fetch: net.fetch,
    now: clock.now,
    env: {
      telegramBotToken: "123456:TEST-BOT-TOKEN",
      telegramChatId: "-1001234567890",
      cronSecret: "test-cron-secret",
      fcmServiceAccount: null,
    },
  };
  return { deps, clock, net };
}

/**
 * Makes the SQL function `fn` fail whenever `fails(args)` says so; every other call is the real
 * one. Returns the arguments of each call to `fn`, in order.
 */
export function breakRpc(
  h: Harness,
  fn: string,
  fails: (args: Record<string, any>) => boolean = () => true,
): Record<string, any>[] {
  const real = h.deps.db;
  const seen: Record<string, any>[] = [];
  h.deps.db = new Proxy(real, {
    get(target, prop, receiver) {
      if (prop !== "rpc") return Reflect.get(target, prop, receiver);
      return (name: string, args: Record<string, any>) => {
        if (name !== fn) return target.rpc(name, args);
        seen.push(args);
        return fails(args)
          ? Promise.resolve({ data: null, error: { message: "boom" } })
          : target.rpc(name, args);
      };
    },
  });
  return seen;
}

const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

/** Empties every application table. Auth users are kept and reused. */
export async function resetDb() {
  must(await admin.from("notifications").delete().neq("id", ZERO_UUID));
  must(await admin.from("alerts").delete().neq("id", ZERO_UUID));
  must(await admin.from("fixes").delete().neq("id", ZERO_UUID));
  must(await admin.from("devices").delete().neq("id", ZERO_UUID));
  must(await admin.from("admins").delete().neq("user_id", ZERO_UUID));
  must(await admin.from("watchdog_status").update({ last_ok_at: null }).eq("id", true).select("id"));
}

/** Inserts the test device and returns its id. `overrides` sets any device column. */
export async function createTestDevice(
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const row = must(
    await admin.from("devices").insert({
      name: "Mum's phone",
      token_hash: await sha256Hex(TEST_TOKEN),
      ...overrides,
    }).select("id").single(),
  ) as { id: string };
  return row.id;
}

export async function getDevice(id: string): Promise<Record<string, any>> {
  return must(await admin.from("devices").select("*").eq("id", id).single()) as Record<string, any>;
}

export async function setDevice(id: string, patch: Record<string, unknown>) {
  must(await admin.from("devices").update(patch).eq("id", id).select("id"));
}

/** Alerts of the device, oldest first. */
export async function getAlerts(deviceId: string): Promise<Record<string, any>[]> {
  return must(
    await admin.from("alerts").select("*, notifications(*)").eq("device_id", deviceId)
      .order("opened_at"),
  ) as Record<string, any>[];
}

/** `kind` of every alert of the device that is still open, sorted. */
export async function openKinds(deviceId: string): Promise<string[]> {
  return (await getAlerts(deviceId)).filter((a) => a.resolved_at === null).map((a) => a.kind)
    .sort();
}

/** Returns the id of an auth user with this email, creating it if needed. */
export async function ensureUser(email: string): Promise<string> {
  const created = await admin.auth.admin.createUser({
    email,
    password: TEST_PASSWORD,
    email_confirm: true,
  });
  if (created.data.user) return created.data.user.id;
  // Not wrapped in must(): the error branch of this call's result type has its own data shape.
  const list = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
  if (list.error) throw new Error(list.error.message);
  const found = list.data.users.find((u) => u.email === email);
  if (!found) throw new Error(`could not create or find ${email}`);
  return found.id;
}

export async function makeAdmin(userId: string) {
  must(await admin.from("admins").upsert({ user_id: userId }).select("user_id"));
}

/** One sign-in per user and test file: the local auth server allows 30 per 5 minutes. */
const sessions = new Map<string, string>();

/** Signs the user in and returns a client that acts as them, plus the header value. */
export async function signIn(
  email: string,
): Promise<{ client: SupabaseClient; authorization: string }> {
  let authorization = sessions.get(email);
  if (!authorization) {
    const { data, error } = await anonClient().auth.signInWithPassword({
      email,
      password: TEST_PASSWORD,
    });
    if (error || !data.session) throw new Error(`sign-in failed for ${email}: ${error?.message}`);
    authorization = `Bearer ${data.session.access_token}`;
    sessions.set(email, authorization);
  }
  return {
    client: createClient(API_URL, ANON_KEY, {
      ...CLIENT_OPTIONS,
      global: { headers: { Authorization: authorization } },
    }),
    authorization,
  };
}

/** Inserts one fix directly and keeps `devices.last_location_time` in step. */
export async function insertFix(
  deviceId: string,
  locationTime: string,
  overrides: Record<string, unknown> = {},
) {
  must(
    await admin.from("fixes").insert({
      id: crypto.randomUUID(),
      device_id: deviceId,
      recorded_at: locationTime,
      location_time: locationTime,
      received_at: locationTime,
      lat: 41.3851,
      lon: 2.1734,
      accuracy_m: 12,
      provider: "fused",
      fresh: true,
      battery_pct: 80,
      charging: false,
      mode: "normal",
      ...overrides,
    }).select("id"),
  );
  await setDevice(deviceId, { last_location_time: locationTime });
}
