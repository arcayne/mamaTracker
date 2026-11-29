import type { Deps } from "../_shared/deps.ts";
import { json } from "../_shared/http.ts";
import { deliverAll } from "../_shared/notify.ts";
import { sha256Hex } from "../_shared/token.ts";

/**
 * True when the caller presented the configured secret. Both sides are hashed
 * first, so the comparison time says nothing about how close a guess was.
 * An unset secret matches nothing.
 */
async function sameSecret(given: string, expected: string): Promise<boolean> {
  if (expected === "") return false;
  return (await sha256Hex(given)) === (await sha256Hex(expected));
}

export async function handleWatchdog(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const given = req.headers.get("X-Cron-Secret") ?? "";
  if (!(await sameSecret(given, deps.env.cronSecret))) {
    return json(401, { error: "unauthorized" });
  }

  const now = deps.now().toISOString();

  // Steps 1 to 3: live expiry, then the silent and stale_location rules.
  const applied = await deps.db.rpc("watchdog_apply", { p_now: now });
  if (applied.error) console.error("watchdog: watchdog_apply failed", applied.error.message);

  // Step 4 runs even when the rules failed: a broken rule must not hold back an SOS message.
  // One attempt per row; whatever fails is picked up again by the next run.
  const pending = await deps.db.rpc("pending_notifications", { p_now: now });
  if (pending.error) {
    console.error("watchdog: pending_notifications failed", pending.error.message);
  } else {
    const ids = (pending.data ?? []) as string[];
    await deliverAll(deps, ids.map((id) => ({ id, attempts: 1 })));
  }

  if (applied.error || pending.error) return json(500, { error: "server_error" });

  // Only a run that got this far counts. The dashboard warns when this time grows old, which is
  // the one sign anybody gets that the watchdog has stopped.
  const marked = await deps.db.rpc("watchdog_mark_ok", { p_now: now });
  if (marked.error) {
    console.error("watchdog: watchdog_mark_ok failed", marked.error.message);
    return json(500, { error: "server_error" });
  }
  return json(200, applied.data);
}
