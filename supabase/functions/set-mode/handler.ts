import type { Deps } from "../_shared/deps.ts";
import { sendCheckIn } from "../_shared/fcm.ts";
import { json as respond } from "../_shared/http.ts";
import { UUID } from "../_shared/validate.ts";

/** The dashboard calls this from a browser. Access is by bearer token, never by cookie. */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const ACTIONS = ["start", "extend", "stop"];

/** What the SQL function `set_mode_apply` returns. */
interface ApplyResult {
  mode: "normal" | "live";
  live_until: string | null;
  fcm_token: string | null;
}

const json = (status: number, body: unknown) => respond(status, body, CORS);

/** The `set-mode` endpoint (section 6.4). */
export async function handleSetMode(req: Request, deps: Deps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  // Only an admin may call. The check runs as the caller, so RLS rules decide.
  const authorization = req.headers.get("Authorization");
  if (!authorization) return json(401, { error: "unauthorized" });
  const who = await deps.userDb(authorization).rpc("is_admin");
  // A lookup error is answered 403 as well (a bad token and a missing permission both arrive
  // here as errors), but it is logged, so a database outage does not hide behind "forbidden".
  if (who.error) console.error("set-mode: admin check failed:", who.error.message);
  if (who.error || who.data !== true) return json(403, { error: "forbidden" });

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return json(400, { error: "bad_request", detail: "body is not JSON" });
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return json(400, { error: "bad_request", detail: "body is not an object" });
  }
  const { device_id: deviceId, action } = raw as Record<string, unknown>;
  if (typeof deviceId !== "string" || !UUID.test(deviceId)) {
    return json(400, { error: "bad_request", detail: "device_id is not a uuid" });
  }
  if (typeof action !== "string" || !ACTIONS.includes(action)) {
    return json(400, { error: "bad_request", detail: "action is not start, extend or stop" });
  }

  const applied = await deps.db.rpc("set_mode_apply", {
    p_device_id: deviceId,
    p_action: action,
    p_now: deps.now().toISOString(),
  });
  if (applied.error) {
    console.error("set-mode: set_mode_apply failed", applied.error.message);
    return json(500, { error: "server_error" });
  }
  if (!applied.data) return json(404, { error: "unknown_device" });
  const result = applied.data as ApplyResult;

  // The mode is already stored. A failed push only delays the phone until its next check-in.
  let push: "sent" | "failed" = "failed";
  if (result.fcm_token) {
    const outcome = await sendCheckIn(deps, result.fcm_token);
    if (outcome === "sent") push = "sent";
    if (outcome === "unregistered") {
      // Clear it only if it is still the token we tried: the phone may have sent a new one.
      const cleared = await deps.db.from("devices").update({ fcm_token: null })
        .eq("id", deviceId).eq("fcm_token", result.fcm_token);
      if (cleared.error) console.error("set-mode: clearing the token failed", cleared.error.message);
    }
  }
  return json(200, { mode: result.mode, live_until: result.live_until, push });
}
