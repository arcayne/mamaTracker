import {
  CURATION_NOTIFY_BUDGET_MS, NOTIFY_BUDGET_MS, SOS_SEND_ATTEMPTS,
} from "../_shared/constants.ts";
import type { Deps } from "../_shared/deps.ts";
import { json } from "../_shared/http.ts";
import { deliverAll } from "../_shared/notify.ts";
import { normalizeToken, sha256Hex } from "../_shared/token.ts";
import { parseRequest, type ParsedRequest } from "../_shared/validate.ts";
import { applyCuration } from "./curation.ts";

/** What the SQL function `ingest_apply` returns. */
interface ApplyResult {
  mode: "normal" | "live";
  live_remaining_s: number;
  notification_ids: string[];
  sos_notification_ids: string[];
}

/** The `ingest` endpoint (section 6.4). The step numbers are the spec's. */
export async function handleIngest(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  // Step 1: the device token.
  const rawToken = req.headers.get("X-Device-Token");
  if (!rawToken) return json(401, { error: "unauthorized" });
  const tokenHash = await sha256Hex(normalizeToken(rawToken));
  const found = await deps.db.from("devices").select("id").eq("token_hash", tokenHash)
    .maybeSingle();
  if (found.error) {
    console.error("ingest: device lookup failed", found.error.message);
    return json(500, { error: "server_error" });
  }
  if (!found.data) return json(401, { error: "unauthorized" });
  const deviceId = found.data.id as string;

  // Steps 2 to 4: envelope, clock skew, each item.
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return json(400, { error: "bad_request", detail: "body is not JSON" });
  }
  const now = deps.now();
  const parsed = parseRequest(raw, now);
  if (!parsed.ok) return json(400, { error: "bad_request", detail: parsed.error });
  const request = parsed.value;
  if (request.rejectedIds.length > 0 || request.rejectedCount) {
    console.warn(
      "ingest: rejected items in this request:", request.rejectedIds.length,
      "phone's running count:", request.rejectedCount,
    );
  }

  // Steps 5 to 8: one transaction.
  type Parts = Pick<ParsedRequest, "status" | "fcmToken" | "events" | "fixes">;
  const apply = (p: Parts) =>
    deps.db.rpc("ingest_apply", {
      p_device_id: deviceId,
      p_now: now.toISOString(),
      p_status: p.status,
      p_fcm_token: p.fcmToken,
      p_events: p.events,
      p_fixes: p.fixes,
    });
  /** The minimal form (section 6.4): the events and nothing else. */
  const alone = (events: ParsedRequest["events"]): Parts => ({
    status: null, fcmToken: null, events, fixes: [],
  });

  let applied = await apply(request);
  let fixesStored = true;
  if (applied.error && request.events.length > 0) {
    // Whatever failed, a passing fault or something the phone would send again and again,
    // an SOS must not wait behind it. Store the events alone, then without their position.
    console.error("ingest: ingest_apply failed, retrying with the SOS alone:", applied.error.message);
    fixesStored = false;
    applied = await apply(alone(request.events));
    if (applied.error) {
      applied = await apply(alone(request.events.map((e) => ({
        ...e, lat: null, lon: null, accuracy_m: null, location_time: null,
      }))));
    }
  }
  if (applied.error) {
    console.error("ingest: ingest_apply failed", applied.error.message);
    return json(500, { error: "server_error" });
  }
  const result = applied.data as ApplyResult;

  // Step 9: send after the transaction has committed. SOS first, with its retries.
  const notifyDeadline = performance.now() + NOTIFY_BUDGET_MS;
  await deliverAll(deps, [
    ...result.sos_notification_ids.map((id) => ({ id, attempts: SOS_SEND_ATTEMPTS })),
    ...result.notification_ids.map((id) => ({ id, attempts: 1 })),
  ]);

  // Curation (docs/curation/contract.md). It comes after the tracking transaction and its
  // messages, so nothing here can undo, delay or fail them. It waits for the next check-in
  // when this one carries an SOS, came in the minimal form, or needed the SOS-alone retry.
  const curation = fixesStored && request.events.length === 0 && request.status !== null
    ? await applyCuration(
      deps, deviceId, now, raw,
      // Sending shares the request's one deadline: the phone stops waiting after 30 seconds.
      Math.min(CURATION_NOTIFY_BUDGET_MS, notifyDeadline - performance.now()),
    )
    : null;

  // Step 10: respond. Only a sent message or an acknowledgement stops the phone resending.
  const eventIds = request.events.map((e) => e.id);
  let notified: string[] = [];
  if (eventIds.length > 0) {
    const res = await deps.db.rpc("sos_notified", {
      p_device_id: deviceId,
      p_event_ids: eventIds,
    });
    if (res.error) console.error("ingest: sos_notified failed", res.error.message);
    else notified = res.data as string[];
  }
  return json(200, {
    mode: result.mode,
    live_remaining_s: result.live_remaining_s,
    // Fixes that were left out are in neither list, so the phone keeps them and sends them again.
    accepted_ids: [...eventIds, ...(fixesStored ? request.fixes.map((f) => f.id) : [])],
    rejected_ids: request.rejectedIds,
    notified_event_ids: notified,
    // Present only when a curation block was stored: the phone keeps its marks otherwise.
    ...(curation ? { curation } : {}),
  });
}
