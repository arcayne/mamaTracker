import { MAX_FIXES_PER_REQUEST, SKEW_THRESHOLD_MS } from "./constants.ts";

export type Mode = "normal" | "live";
export type Permission = "always" | "while_in_use" | "denied";

export interface StatusIn {
  battery_pct: number | null;
  charging: boolean | null;
  location_enabled: boolean;
  permission: Permission;
  precise: boolean;
  battery_exempt: boolean;
  mode: Mode;
  app_version: string;
  /** Android has announced a switch-off or a restart (low-battery design 6.1). */
  shutting_down: boolean;
}

/** A valid fix, with both times already in server time. */
export interface FixIn {
  id: string;
  recorded_at: string;
  location_time: string;
  lat: number;
  lon: number;
  accuracy_m: number | null;
  provider: string | null;
  fresh: boolean;
  battery_pct: number | null;
  charging: boolean | null;
  mode: Mode;
}

/** An SOS event. The position is either complete or entirely null. */
export interface SosIn {
  id: string;
  occurred_at: string;
  lat: number | null;
  lon: number | null;
  accuracy_m: number | null;
  location_time: string | null;
}

export interface ParsedRequest {
  /** Null only in the minimal form (section 6.4). */
  status: StatusIn | null;
  fcmToken: string | null;
  events: SosIn[];
  fixes: FixIn[];
  rejectedIds: string[];
  /** `status.rejected_count`, for the log only. */
  rejectedCount: number | null;
}

export type ParseResult = { ok: true; value: ParsedRequest } | { ok: false; error: string };

/** A uuid in either case. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_TIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;
const MAX_ACCURACY_M = 10_000_000;
const MAX_TEXT = 64;
const MAX_PUSH_TOKEN = 4096;

/**
 * A string the database can store: within the length cap and with no NUL character. Postgres
 * refuses NUL in text and jsonb, and one refused value would fail the whole request, so the
 * phone would resend the same batch for ever. Such a value is rejected here instead.
 */
function isText(v: unknown, max: number): v is string {
  return typeof v === "string" && v.length <= max && !v.includes("\u0000");
}

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** `undefined` and `null` both mean "not given". */
export function absent(v: unknown): boolean {
  return v === undefined || v === null;
}

function inRange(v: unknown, min: number, max: number): boolean {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
}

function isPct(v: unknown): boolean {
  return Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100;
}

function isMode(v: unknown): v is Mode {
  return v === "normal" || v === "live";
}

function isPermission(v: unknown): v is Permission {
  return v === "always" || v === "while_in_use" || v === "denied";
}

/** A lowercase uuid, or null. */
function asUuid(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const lower = v.toLowerCase();
  return UUID.test(lower) ? lower : null;
}

/**
 * Epoch milliseconds of a strict ISO 8601 time with a zone, or null. Seconds are mandatory
 * (`2026-11-09T12:00Z` is refused), so the phone must format with a fixed pattern. A time
 * before 1970 is refused: no phone clock is that wrong, and Postgres cannot store year 0000.
 */
export function parseTime(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const m = ISO_TIME.exec(v);
  if (!m) return null;
  const millis = (m[2] ?? "").slice(0, 3).padEnd(3, "0");
  const ms = Date.parse(`${m[1]}.${millis}${m[3]}`);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

function parseStatus(s: unknown): StatusIn | null {
  if (!isObject(s)) return null;
  if (!absent(s.battery_pct) && !isPct(s.battery_pct)) return null;
  if (!absent(s.charging) && typeof s.charging !== "boolean") return null;
  if (typeof s.location_enabled !== "boolean") return null;
  if (!isPermission(s.permission)) return null;
  if (typeof s.precise !== "boolean") return null;
  if (typeof s.battery_exempt !== "boolean") return null;
  if (!isMode(s.mode)) return null;
  if (!isText(s.app_version, MAX_TEXT)) return null;
  return {
    battery_pct: absent(s.battery_pct) ? null : (s.battery_pct as number),
    charging: absent(s.charging) ? null : (s.charging as boolean),
    location_enabled: s.location_enabled,
    permission: s.permission,
    precise: s.precise,
    battery_exempt: s.battery_exempt,
    mode: s.mode,
    app_version: s.app_version,
    // Only `true` counts. Absent or anything else is false and never a reason to refuse the
    // request: an app from before the field does not send it.
    shutting_down: s.shutting_down === true,
  };
}

function parseFix(
  id: string,
  f: Record<string, unknown>,
  toServer: (deviceMs: number) => string | null,
): FixIn | null {
  const recorded = parseTime(f.recorded_at);
  const located = parseTime(f.location_time);
  if (recorded === null || located === null) return null;
  const recordedAt = toServer(recorded);
  const locationTime = toServer(located);
  if (recordedAt === null || locationTime === null) return null;
  if (!inRange(f.lat, -90, 90) || !inRange(f.lon, -180, 180)) return null;
  if (!absent(f.accuracy_m) && !inRange(f.accuracy_m, 0, MAX_ACCURACY_M)) return null;
  if (!absent(f.provider) && !isText(f.provider, MAX_TEXT)) return null;
  if (typeof f.fresh !== "boolean") return null;
  if (!absent(f.battery_pct) && !isPct(f.battery_pct)) return null;
  if (!absent(f.charging) && typeof f.charging !== "boolean") return null;
  if (!isMode(f.mode)) return null;
  return {
    id,
    recorded_at: recordedAt,
    location_time: locationTime,
    lat: f.lat as number,
    lon: f.lon as number,
    accuracy_m: absent(f.accuracy_m) ? null : (f.accuracy_m as number),
    provider: absent(f.provider) ? null : (f.provider as string),
    fresh: f.fresh,
    battery_pct: absent(f.battery_pct) ? null : (f.battery_pct as number),
    charging: absent(f.charging) ? null : (f.charging as boolean),
    mode: f.mode,
  };
}

/** An SOS event with a valid id is never rejected: flaws are coerced (step 4). */
function parseSos(
  id: string,
  e: Record<string, unknown>,
  now: Date,
  toServer: (deviceMs: number) => string | null,
): SosIn {
  const occurred = parseTime(e.occurred_at);
  const located = parseTime(e.location_time);
  const occurredAt = occurred === null ? null : toServer(occurred);
  const locationTime = located === null ? null : toServer(located);
  const hasPosition = locationTime !== null && inRange(e.lat, -90, 90) &&
    inRange(e.lon, -180, 180);
  return {
    id,
    occurred_at: occurredAt ?? now.toISOString(),
    lat: hasPosition ? (e.lat as number) : null,
    lon: hasPosition ? (e.lon as number) : null,
    accuracy_m: hasPosition && inRange(e.accuracy_m, 0, MAX_ACCURACY_M)
      ? (e.accuracy_m as number)
      : null,
    location_time: hasPosition ? locationTime : null,
  };
}

export function parseRequest(body: unknown, now: Date): ParseResult {
  const fail = (error: string): ParseResult => ({ ok: false, error });

  // Step 2: the envelope.
  if (!isObject(body)) return fail("body must be a JSON object");
  const sentAt = parseTime(body.sent_at);
  if (sentAt === null) return fail("sent_at must be an ISO 8601 time with a zone");
  const rawEvents = body.events ?? [];
  const rawFixes = body.fixes ?? [];
  if (!Array.isArray(rawEvents)) return fail("events must be an array");
  if (!Array.isArray(rawFixes)) return fail("fixes must be an array");
  if (rawFixes.length > MAX_FIXES_PER_REQUEST) {
    return fail(`at most ${MAX_FIXES_PER_REQUEST} fixes per request`);
  }
  let status: StatusIn | null = null;
  if (absent(body.status)) {
    if (rawFixes.length > 0) return fail("status is required when fixes are sent");
  } else {
    status = parseStatus(body.status);
    if (status === null) return fail("status is invalid");
  }

  // Step 3: clock skew, then the clamp that keeps future times out of the database.
  const nowMs = now.getTime();
  const skew = nowMs - sentAt;
  const shift = Math.abs(skew) > SKEW_THRESHOLD_MS ? skew : 0;
  // A phone clock years ahead can push a corrected time before 1970. That is refused, as a
  // pre-1970 input is: stored, it could fail the whole request on every resend.
  const toServer = (deviceMs: number): string | null => {
    const ms = Math.min(deviceMs + shift, nowMs);
    return ms >= 0 ? new Date(ms).toISOString() : null;
  };

  // Step 4: each item on its own. The first occurrence of an id wins.
  const rejected = new Set<string>();
  const events = new Map<string, SosIn>();
  for (const e of rawEvents) {
    if (!isObject(e) || typeof e.id !== "string") continue;
    const id = asUuid(e.id);
    if (id === null || e.kind !== "sos") {
      rejected.add(id ?? e.id);
      continue;
    }
    if (!events.has(id)) events.set(id, parseSos(id, e, now, toServer));
  }

  const fixes = new Map<string, FixIn>();
  for (const f of rawFixes) {
    if (!isObject(f) || typeof f.id !== "string") continue;
    const id = asUuid(f.id);
    if (id === null) {
      rejected.add(f.id);
      continue;
    }
    if (fixes.has(id) || rejected.has(id)) continue;
    const fix = parseFix(id, f, toServer);
    if (fix === null) rejected.add(id);
    else fixes.set(id, fix);
  }

  const rawStatus = body.status;
  return {
    ok: true,
    value: {
      status,
      // A push token that cannot be stored is ignored, and the one already stored stays. Refusing
      // the request for it would make the phone drop the fixes it sent along (section 5.4).
      fcmToken: isText(body.fcm_token, MAX_PUSH_TOKEN) && body.fcm_token !== ""
        ? body.fcm_token
        : null,
      events: [...events.values()],
      fixes: [...fixes.values()],
      rejectedIds: [...rejected],
      rejectedCount: isObject(rawStatus) && Number.isInteger(rawStatus.rejected_count)
        ? (rawStatus.rejected_count as number)
        : null,
    },
  };
}
