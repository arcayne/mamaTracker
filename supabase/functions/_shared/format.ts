import { DISPLAY_LOCALE, DISPLAY_TIME_ZONE } from "./constants.ts";

export type AlertKind =
  | "sos" | "silent" | "stale_location" | "location_off" | "permission_lost" | "battery_low"
  | "stray" | "notification_access_lost" | "dnd_off";

export interface Position {
  lat: number;
  lon: number;
  accuracy_m: number | null;
  time: string | null;
}

/**
 * The JSON object returned by the SQL function `notification_context`. The two optional fields are
 * missing until the database has the low-battery migration, which is applied after the functions.
 */
export interface NotificationContext {
  phase: "opened" | "resolved";
  kind: AlertKind;
  device_name: string;
  opened_at: string;
  resolved_at: string | null;
  alert_position: Position | null;
  newest_position: Position | null;
  alert_battery_pct: number | null;
  device_battery_pct: number | null;
  /** The charging state the phone last reported. */
  device_charging?: boolean | null;
  last_contact_at: string | null;
  /** Silent only: when the phone said it was switching off, if it did (low-battery design 6.4). */
  alert_shutdown_at?: string | null;
  /** Stray only: the app's package, and its name on the phone if it is still known. */
  subject: string | null;
  subject_label: string | null;
  /**
   * Stray only: the app's installer of record. A package name, the empty string when Android
   * names none, null when the phone did not report it. Left out by a database that does not
   * have the column yet.
   */
  subject_installer?: string | null;
}

/** "5 min", "2 h 10 min", "1 d 3 h". Negative or tiny values read "less than a minute". */
export function formatAge(ms: number): string {
  const totalMin = Math.floor(ms / 60_000);
  if (totalMin < 1) return "less than a minute";
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return hours > 0 ? `${days} d ${hours} h` : `${days} d`;
  if (hours > 0) return mins > 0 ? `${hours} h ${mins} min` : `${hours} h`;
  return `${mins} min`;
}

const clockFormat = new Intl.DateTimeFormat(DISPLAY_LOCALE, {
  timeZone: DISPLAY_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  day: "numeric",
  month: "short",
});

/** "14:32 on 9 Nov", in the display time zone. */
export function formatClock(iso: string): string {
  const parts = clockFormat.formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("hour")}:${get("minute")} on ${get("day")} ${get("month")}`;
}

/** "Candy Game (com.example.game)", or the package alone when there is no separate name. */
function appName(c: NotificationContext): string {
  if (!c.subject) return "An app";
  return c.subject_label && c.subject_label !== c.subject
    ? `${c.subject_label} (${c.subject})`
    : c.subject;
}

const PLAY_STORE = "com.android.vending";
/** Android's own installer, which is the installer of record for an app installed from a file. */
const FILE_INSTALLERS = ["com.google.android.packageinstaller", "com.android.packageinstaller"];

/**
 * Where a new app came from, as one line, or none when the phone did not say. It states the
 * installer of record and nothing more: an app from the Play Store is no more one of her apps
 * than any other, so the line never reads as "this one is fine".
 */
function installerLine(c: NotificationContext): string[] {
  const by = c.subject_installer;
  if (by == null) return [];
  if (by === "") return ["No installer on record, as when an app is put there by cable."];
  if (by === PLAY_STORE) return ["Installed through the Play Store."];
  if (FILE_INSTALLERS.includes(by)) {
    return ["Installed from a file on the phone, not through the Play Store."];
  }
  return [`Installed by ${by}, not through the Play Store.`];
}

/** How one kind of alert is worded. */
interface KindSpec {
  title: string | ((c: NotificationContext) => string);
  body: (c: NotificationContext) => string;
  /** Says nothing about where she is: the message carries no position link and no battery line. */
  plain?: true;
  /** Its alert row is closed from the start, so "this has since cleared" would always be wrong. */
  storedClosed?: true;
}

const OPENED: Record<AlertKind, KindSpec> = {
  sos: {
    title: "🆘 SOS",
    body: (c) => `The help button was pressed at ${formatClock(c.opened_at)}.`,
  },
  silent: {
    // The time comes from the alert, not from the device, which gave it up when the alert opened
    // (low-battery design 6.4).
    title: (c) => (c.alert_shutdown_at ? "📴 phone switched off" : "⚠️ phone silent"),
    body: (c) =>
      c.alert_shutdown_at
        ? "The phone said it was switching off or restarting at " +
          `${formatClock(c.alert_shutdown_at)} and has not been in contact since.`
        : "The phone has stopped checking in." +
          (c.last_contact_at ? `\nLast contact: ${formatClock(c.last_contact_at)}` : ""),
  },
  stale_location: {
    title: "⚠️ location not updating",
    body: (c) =>
      `The phone is in contact but has sent no new location. Noticed at ${formatClock(c.opened_at)}.`,
  },
  location_off: {
    title: "⚠️ location switched off",
    body: (c) => `Location was found switched off on the phone at ${formatClock(c.opened_at)}.`,
  },
  permission_lost: {
    title: "⚠️ location permission lost",
    body: (c) =>
      `The app no longer has full location permission. Noticed at ${formatClock(c.opened_at)}.`,
  },
  battery_low: {
    title: "🪫 battery low",
    // The alert always has a level: it opens only on a reading that has one. The text says what
    // the phone reports, not what is true of the charger (low-battery design 2 and 6.5).
    body: (c) =>
      `The battery reads ${c.alert_battery_pct}% and the phone does not report that it is ` +
      `charging. Noticed at ${formatClock(c.opened_at)}.`,
  },
  stray: {
    plain: true,
    storedClosed: true,
    title: "📦 new app installed",
    body: (c) =>
      [
        `${appName(c)} appeared on the phone at ${formatClock(c.opened_at)}.`,
        ...installerLine(c),
        "It is not one of her apps. Mark it or remove it.",
      ].join("\n"),
  },
  notification_access_lost: {
    plain: true,
    title: "⚠️ notification access lost",
    body: (c) =>
      "Seguiment can no longer see or clear notifications on the phone. " +
      `Noticed at ${formatClock(c.opened_at)}.`,
  },
  dnd_off: {
    plain: true,
    title: "⚠️ Do Not Disturb is off",
    // "Has not", not "could not": the phone switches it back on only where an admin has asked for
    // that and Android allows it, and reports `false` in every other case too (contract, section 1).
    body: (c) =>
      "Do Not Disturb is off on the phone and Seguiment has not switched it back on. " +
      `Noticed at ${formatClock(c.opened_at)}.`,
  },
};

const RESOLVED_TITLE: Record<Exclude<AlertKind, "sos">, string> = {
  silent: "✅ phone back in contact",
  stale_location: "✅ location updating again",
  location_off: "✅ location switched back on",
  permission_lost: "✅ location permission restored",
  battery_low: "✅ battery on charge or recovered",
  stray: "✅ app dealt with",
  notification_access_lost: "✅ notification access restored",
  dnd_off: "✅ Do Not Disturb back on",
};

function positionLines(p: Position | null, now: Date): string[] {
  if (!p) return ["Last position: unknown"];
  const link = `https://www.google.com/maps?q=${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
  const age = p.time ? `${formatAge(now.getTime() - Date.parse(p.time))} ago` : "age unknown";
  const accuracy = p.accuracy_m == null ? "" : ` (±${Math.round(p.accuracy_m)} m)`;
  return [`Last position: ${link}`, `Position from: ${age}${accuracy}`];
}

function batteryLine(pct: number | null, charging = false): string {
  return pct == null ? "Battery: unknown" : `Battery: ${pct}%${charging ? ", charging" : ""}`;
}

export function formatMessage(c: NotificationContext, now: Date): string {
  const spec = OPENED[c.kind];
  const lines: string[] = [];
  if (c.phase === "opened") {
    const title = typeof spec.title === "string" ? spec.title : spec.title(c);
    lines.push(`${title}: ${c.device_name}`, spec.body(c));
    if (!spec.plain) {
      lines.push(...positionLines(c.alert_position ?? c.newest_position, now));
      lines.push(batteryLine(c.alert_battery_pct ?? c.device_battery_pct));
    }
    // A message that goes out late (an earlier send failed) must not read as current news.
    if (c.resolved_at && !spec.storedClosed) {
      lines.push(
        c.kind === "sos"
          ? "Note: an admin has already acknowledged this alert."
          : `Note: this has since cleared (at ${formatClock(c.resolved_at)}).`,
      );
    }
  } else {
    const title = c.kind === "sos" ? "✅ SOS closed" : RESOLVED_TITLE[c.kind];
    lines.push(`${title}: ${c.device_name}`);
    lines.push(
      `Resolved at ${c.resolved_at ? formatClock(c.resolved_at) : "an unknown time"}. ` +
        `The problem began at ${formatClock(c.opened_at)}.`,
    );
    if (!spec.plain) {
      lines.push(...positionLines(c.newest_position ?? c.alert_position, now));
      // Without the charging state, a phone back on its charger at a few percent would read as
      // nearly empty. It belongs to the device's own level, never to the older one of the alert.
      const charging = c.device_battery_pct != null && c.device_charging === true;
      lines.push(batteryLine(c.device_battery_pct ?? c.alert_battery_pct, charging));
    }
  }
  return lines.join("\n");
}
