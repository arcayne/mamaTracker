// TypeScript-side defaults from spec section 3.
// Thresholds evaluated in SQL live in the cfg_* functions of the schema migration.
export const SKEW_THRESHOLD_MS = 120_000;
export const TELEGRAM_TIMEOUT_MS = 5_000;
export const SOS_SEND_ATTEMPTS = 3;
/** Total time one request may spend sending Telegram messages. */
export const NOTIFY_BUDGET_MS = 20_000;
export const PUSH_TTL_S = 600;
export const PUSH_COLLAPSE_KEY = "check_in";
export const MAX_FIXES_PER_REQUEST = 500;
export const DISPLAY_TIME_ZONE = "Europe/Madrid";
export const DISPLAY_LOCALE = "en-GB";

/** Timeout of each request to Google (token exchange, FCM send). */
export const PUSH_TIMEOUT_MS = 5_000;

// Curation (docs/curation/contract.md).
/** A snapshot with more apps than this is refused whole. */
export const MAX_APPS = 2000;
/** Count rows read from one request; any beyond are ignored. */
export const MAX_COUNT_ROWS = 5000;
/**
 * The most one request may spend sending curation messages. They also share the deadline of
 * NOTIFY_BUDGET_MS with the tracking messages, which go first.
 */
export const CURATION_NOTIFY_BUDGET_MS = 8_000;
