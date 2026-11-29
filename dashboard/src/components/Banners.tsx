import { STALE_AFTER_MS } from "../lib/config";
import { appListGap, curationQuiet, watchdogStopped } from "../lib/state";
import { ageText, localDateTime } from "../lib/time";
import type { HomeData } from "../lib/types";

interface Props {
  data: HomeData | null;
  error: string | null;
  /** When `data` was loaded, or null before the first load. */
  loadedAt: number | null;
  now: number;
  /** Say that an SOS is open. Home shows the alert itself, so it passes false. */
  showSos: boolean;
}

/** The warnings every view shows. Each one clears by itself when its cause is gone. */
export function Banners({ data, error, loadedAt, now, showSos }: Props) {
  // The key is the kind of warning, not its text: the text of one changes every minute, and a
  // changing key would make a screen reader announce it again each time.
  const messages: [key: string, text: string][] = [];
  const sos = data?.openAlerts.find((a) => a.kind === "sos");
  if (showSos && sos) {
    messages.push(["sos", `SOS open since ${localDateTime(sos.opened_at)}. Go to Home to see it.`]);
  }
  // What is on screen is old: the last load failed, or none has succeeded for a while (a tab
  // that slept, a request that hangs). Everything below is then a picture of the past.
  const old = data !== null && loadedAt !== null && now - loadedAt > STALE_AFTER_MS;
  if (data === null && error !== null) {
    messages.push(["refresh", "Could not load the data."]);
  } else if (data !== null && (error !== null || old)) {
    const when = loadedAt === null ? "earlier" : ageText(new Date(loadedAt).toISOString(), now);
    messages.push(["refresh", `Could not refresh. This page shows what was loaded ${when}.`]);
  }
  // The watchdog time is judged only against fresh data: old data would always look stopped.
  if (data !== null && !old && watchdogStopped(data.watchdogLastOk, now)) {
    messages.push([
      "watchdog",
      "Alerts are not being checked. " +
      (data.watchdogLastOk === null
        ? "No check has finished yet."
        : `The last check finished ${ageText(data.watchdogLastOk, now)}.`),
    ]);
  }
  if (data !== null && data.telegramBroken) {
    messages.push(["telegram", "Telegram messages are not going out. Check the bot and the group."]);
  }
  // Curation is judged like the watchdog: only against fresh data.
  const c = data !== null && !old && data.device !== null ? data.curation : null;
  if (data?.device && c !== null) {
    if (curationQuiet(c, data.device.last_ingest_at, data.openAlerts)) {
      messages.push([
        "curation",
        "The phone has stopped reporting on its apps and notifications. " +
        `What the Apps tab shows was last reported ${ageText(c.curation_at, now)}.`,
      ]);
    }
    const gap = appListGap(c);
    if (gap !== null) {
      messages.push([
        "apps",
        gap === "never"
          ? "The phone reports on its notifications but has never sent its list of apps, " +
            "so a new app would go unnoticed."
          : "The phone's list of apps has stopped arriving, so a new app would go unnoticed. " +
            `The last list came ${ageText(c.apps_at, now)}.`,
      ]);
    }
  }
  return (
    <>
      {messages.map(([key, text]) => (
        <p key={key} role="alert" className={key === "sos" ? "banner sos" : "banner"}>{text}</p>
      ))}
    </>
  );
}
