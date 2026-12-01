import { CURATION_NOTIFY_BUDGET_MS } from "../_shared/constants.ts";
import { parseCuration } from "../_shared/curation.ts";
import type { Deps } from "../_shared/deps.ts";
import { deliverAll } from "../_shared/notify.ts";
import { isObject } from "../_shared/validate.ts";

/** What the phone gets back: may it clear notifications, and the mark of each marked app. */
export interface CurationOut {
  clearing: boolean;
  marks: Record<string, "may_notify" | "silent">;
}

/** What the SQL function `curation_apply` returns. */
interface ApplyResult extends CurationOut {
  notification_ids: string[];
}

/**
 * How long curation may spend sending its messages: its own budget, cut to what is left of the
 * request's one deadline, since the phone stops waiting after 30 seconds. Zero or less means
 * that nothing is sent now. Both times are `performance.now()` values.
 */
export function curationSendBudget(deadlineMs: number, nowMs: number): number {
  return Math.min(CURATION_NOTIFY_BUDGET_MS, deadlineMs - nowMs);
}

/**
 * Stores the curation block of a check-in, given the whole request body, and sends the
 * messages it gives rise to.
 * Returns null when there is no block or when anything at all goes wrong: curation must never
 * fail the check-in it arrived with. The phone then keeps the marks it already has.
 * `notifyBudgetMs` is the time left for sending; with none left the messages stay unsent and
 * the watchdog sends them on its next run.
 */
export async function applyCuration(
  deps: Deps,
  deviceId: string,
  now: Date,
  body: unknown,
  notifyBudgetMs: number,
): Promise<CurationOut | null> {
  try {
    const parsed = parseCuration(isObject(body) ? body.curation : undefined, now);
    if (parsed === null) return null;
    const res = await deps.db.rpc("curation_apply", {
      p_device_id: deviceId,
      p_now: now.toISOString(),
      p_curation: parsed,
    });
    if (res.error) {
      console.error("ingest: curation_apply failed", res.error.message);
      return null;
    }
    const result = res.data as ApplyResult;
    await deliverAll(
      deps,
      result.notification_ids.map((id) => ({ id, attempts: 1 })),
      notifyBudgetMs,
    );
    return { clearing: result.clearing, marks: result.marks };
  } catch (e) {
    console.error("ingest: curation failed", String(e));
    return null;
  }
}
