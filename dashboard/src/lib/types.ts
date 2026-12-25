export type Mode = "normal" | "live";
export type AlertKind =
  | "sos" | "silent" | "stale_location" | "location_off" | "permission_lost" | "battery_low"
  | "stray" | "notification_access_lost" | "dnd_off";
export type ModeAction = "start" | "extend" | "stop";

/** The columns of `devices` a signed-in admin may read (spec 6.3). */
export interface Device {
  id: string;
  name: string;
  app_version: string;
  mode: Mode;
  live_until: string | null;
  live_started_at: string | null;
  reported_mode: Mode;
  location_expected_since: string | null;
  last_ingest_at: string | null;
  last_location_time: string | null;
  last_battery_pct: number | null;
  last_charging: boolean | null;
  location_enabled: boolean;
  permission: "always" | "while_in_use" | "denied";
  precise: boolean;
  battery_exempt: boolean;
}

export interface Fix {
  id: string;
  location_time: string;
  lat: number;
  lon: number;
  accuracy_m: number | null;
  fresh: boolean;
  battery_pct: number | null;
  mode: Mode;
}

export interface Alert {
  id: string;
  kind: AlertKind;
  opened_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  lat: number | null;
  lon: number | null;
  /** Time of that position. It can be older than the alert (spec 6.1). */
  position_time: string | null;
  battery_pct: number | null;
  /** A stray row's package. Read only for the alerts log; absent among the open alerts. */
  subject?: string | null;
}

export type Mark = "may_notify" | "silent";

/**
 * The curation columns of `devices` (docs/curation/contract.md, section 3). They are read apart
 * from the rest of the device, so that Home never depends on them.
 */
export interface CurationState {
  /** When the phone last sent anything about curation. null: never. */
  curation_at: string | null;
  /** When the phone's list of apps last arrived. null: never. */
  apps_at: string | null;
  /** null until the phone reports it. */
  dnd_on: boolean | null;
  notification_access: boolean | null;
  /** May the phone clear notifications. */
  clearing: boolean;
}

/** One app that is on the phone. */
export interface AppRow {
  package: string;
  label: string;
  /** True for an app that came with the phone. */
  system: boolean;
  installed_at: string | null;
  first_seen_at: string;
  mark: Mark | null;
  /**
   * The installer of record as Android names it: a package, or the empty string when it names
   * none. Null when the phone has not reported it; missing from a backend one update behind.
   */
  installer?: string | null;
}

export interface AppsData {
  apps: AppRow[];
  /** Notifications per package over the last COUNT_DAYS days. A package with none is absent. */
  counts: Record<string, number>;
}

/** Everything the Home view shows, read in one go. */
export interface HomeData {
  device: Device | null;
  fix: Fix | null;
  openAlerts: Alert[];
  /** A Telegram message has been waiting for over 10 minutes (spec 6.5). */
  telegramBroken: boolean;
  /** `watchdog_status.last_ok_at`. */
  watchdogLastOk: string | null;
  /** null when there is no device, or when the curation columns could not be read. */
  curation: CurationState | null;
  /**
   * The curation columns could not be read this time, for a reason that says nothing about
   * the backend (a timeout, the network). False when the backend simply does not have them.
   */
  curationFailed: boolean;
}

export interface SetModeResult {
  mode: Mode;
  live_until: string | null;
  push: "sent" | "failed";
}

/** Every call the dashboard makes. Components get one as a prop; tests pass a fake. */
export interface Api {
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  /** Whether this browser holds a session. */
  hasSession(): Promise<boolean>;
  /** Calls `cb` on every sign-in and sign-out. Returns the function that stops it. */
  onSessionChange(cb: (signedIn: boolean) => void): () => void;
  isAdmin(): Promise<boolean>;
  home(nowMs: number): Promise<HomeData>;
  fixesForDay(deviceId: string, day: string): Promise<Fix[]>;
  alerts(deviceId: string): Promise<Alert[]>;
  setMode(deviceId: string, action: ModeAction): Promise<SetModeResult>;
  acknowledgeSos(alertId: string): Promise<boolean>;
  /** The apps on the phone and their notification counts (contract, section 3). */
  apps(deviceId: string, nowMs: number): Promise<AppsData>;
  /** False when the phone never reported that app. Rejects with the reason when refused. */
  setAppMark(deviceId: string, pkg: string, mark: Mark | null): Promise<boolean>;
  /** False for an unknown device. Rejects with the reason when refused. */
  setClearing(deviceId: string, on: boolean): Promise<boolean>;
}
