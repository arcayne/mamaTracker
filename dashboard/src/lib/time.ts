export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

/** "12 min ago". `null` means the thing has never happened. Never negative. */
export function ageText(iso: string | null, nowMs: number): string {
  if (iso === null) return "never";
  const min = Math.floor(Math.max(0, nowMs - Date.parse(iso)) / MIN);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 === 0 ? `${h} h ago` : `${h} h ${min % 60} min ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "1 day ago" : `${d} days ago`;
}

/** "29:05" for a number of seconds. */
export function countdownText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Date and time in the viewer's own zone and language. */
export function localDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Time of day with seconds, for a list of fixes. */
export function localTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { timeStyle: "medium" });
}

const two = (n: number) => String(n).padStart(2, "0");

/** The viewer's calendar date as `YYYY-MM-DD`, the format of a date input. */
export function todayLocal(nowMs: number): string {
  const d = new Date(nowMs);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** The viewer's calendar date `days` before today. */
export function daysAgoLocal(nowMs: number, days: number): string {
  const d = new Date(nowMs);
  d.setDate(d.getDate() - days);
  return todayLocal(d.getTime());
}

/** A local calendar day as two UTC instants: from its midnight up to the next midnight. */
export function dayBounds(day: string): { from: string; to: string } {
  const [y, m, d] = day.split("-").map(Number);
  return {
    from: new Date(y, m - 1, d).toISOString(),
    to: new Date(y, m - 1, d + 1).toISOString(),
  };
}
