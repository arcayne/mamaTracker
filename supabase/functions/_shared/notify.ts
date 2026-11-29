import { NOTIFY_BUDGET_MS } from "./constants.ts";
import type { Deps } from "./deps.ts";
import { formatMessage, type NotificationContext } from "./format.ts";
import { sendTelegram } from "./telegram.ts";

async function rpc<T>(deps: Deps, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await deps.db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

/**
 * Sends one notification row if this caller wins the claim (section 6.5).
 * Makes up to `maxAttempts` requests under that one claim, stopping early once
 * the real-time `deadline` (a `performance.now()` value) has passed.
 * Returns true if the message went out.
 */
export async function deliver(
  deps: Deps,
  id: string,
  maxAttempts: number,
  deadline: number,
): Promise<boolean> {
  const claimed = await rpc<boolean>(deps, "claim_notification", {
    p_id: id,
    p_now: deps.now().toISOString(),
  });
  if (!claimed) return false;

  const ctx = await rpc<NotificationContext | null>(deps, "notification_context", { p_id: id });
  if (!ctx) return false;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0 && performance.now() >= deadline) break;
    const result = await sendTelegram(deps, formatMessage(ctx, deps.now()));
    if (result.ok) {
      await rpc(deps, "notification_sent", { p_id: id, p_now: deps.now().toISOString() });
      return true;
    }
    await rpc(deps, "notification_failed", { p_id: id, p_error: result.error });
  }
  return false;
}

export interface DeliveryItem {
  id: string;
  attempts: number;
}

/**
 * Delivers rows one after another within a total time budget. Never throws:
 * a failed send must not fail the request that triggered it. Rows that do not
 * fit in the budget stay unclaimed and are picked up by the next caller.
 */
export async function deliverAll(
  deps: Deps,
  items: DeliveryItem[],
  budgetMs: number = NOTIFY_BUDGET_MS,
): Promise<void> {
  const deadline = performance.now() + budgetMs;
  for (const item of items) {
    if (performance.now() >= deadline) break;
    try {
      await deliver(deps, item.id, item.attempts, deadline);
    } catch (e) {
      console.error("notify: delivery failed", item.id, String(e));
    }
  }
}
