import { DAY, MIN } from "./time";

// Every threshold the dashboard uses (spec section 3). Change a value here and nowhere else.

/** Home refreshes this often while live mode is on, and this often otherwise (section 7). */
export const POLL_LIVE_MS = 10_000;
export const POLL_NORMAL_MS = 30_000;
/** Three missed runs of the watchdog, which runs every 5 minutes (section 7). */
export const WATCHDOG_STALE_MS = 15 * MIN;
/** A message unsent for longer than this means Telegram delivery is failing (section 6.5). */
export const TELEGRAM_GRACE_MS = 10 * MIN;
/** Messages older than this are no longer retried, so no longer warned about (section 6.5). */
export const TELEGRAM_CUTOFF_MS = DAY;
/** A load that has not answered after this long is given up, so the next one can start. */
export const LOAD_TIMEOUT_MS = 20_000;
/** With no successful load for this long, the page says that what it shows is old. */
export const STALE_AFTER_MS = 90_000;
/** Fixes are kept this many days, so History offers no earlier day. */
export const RETENTION_DAYS = 30;
/** The API returns at most this many rows per request (`max_rows` in supabase/config.toml). */
export const PAGE_SIZE = 1000;
