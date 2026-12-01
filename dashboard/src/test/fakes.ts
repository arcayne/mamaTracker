import { vi } from "vitest";
import { DAY, HOUR, MIN } from "../lib/time";
import type { Alert, Api, AppRow, CurationState, Device, Fix, HomeData } from "../lib/types";

/** The moment every component test treats as "now". */
export const NOW = Date.parse("2026-11-09T12:00:00.000Z");
export const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

export function device(overrides: Partial<Device> = {}): Device {
  return {
    id: "d1", name: "Mum's phone", app_version: "1.0.0", mode: "normal", live_until: null,
    live_started_at: null, reported_mode: "normal", location_expected_since: at(-60 * MIN),
    last_ingest_at: at(-5 * MIN), last_location_time: at(-12 * MIN), last_battery_pct: 80,
    last_charging: false, location_enabled: true, permission: "always", precise: true,
    battery_exempt: true, ...overrides,
  };
}

/** A live session started 2 minutes ago with 28 minutes left, confirmed by the phone. */
export const LIVE: Partial<Device> = {
  mode: "live", live_until: at(28 * MIN), live_started_at: at(-2 * MIN),
  reported_mode: "live", last_ingest_at: at(-MIN),
};

export function fix(overrides: Partial<Fix> = {}): Fix {
  return {
    id: "f1", location_time: at(-12 * MIN), lat: 41.3851, lon: 2.1734, accuracy_m: 12,
    fresh: true, battery_pct: 80, mode: "normal", ...overrides,
  };
}

export function alert(overrides: Partial<Alert> = {}): Alert {
  return {
    id: "a1", kind: "sos", opened_at: at(-3 * MIN), resolved_at: null, resolved_by: null,
    lat: 41.4, lon: 2.2, position_time: at(-4 * MIN), battery_pct: 80, ...overrides,
  };
}

/** Curation reported with the phone's last check-in (see `device()`), all well, clearing off. */
export function curation(overrides: Partial<CurationState> = {}): CurationState {
  return {
    curation_at: at(-5 * MIN), apps_at: at(-HOUR), dnd_on: true, notification_access: true,
    clearing: false, ...overrides,
  };
}

/** An app that someone installed and nobody has marked: a stray. */
export function app(overrides: Partial<AppRow> = {}): AppRow {
  return {
    package: "com.example.game", label: "Candy Game", system: false, installed_at: at(-DAY),
    first_seen_at: at(-DAY), mark: null, ...overrides,
  };
}

export function home(overrides: Partial<HomeData> = {}): HomeData {
  return {
    device: device(), fix: fix(), openAlerts: [], telegramBroken: false,
    watchdogLastOk: at(-2 * MIN), curation: curation(), curationFailed: false, ...overrides,
  };
}

/** An Api whose every call succeeds. Pass replacements for the calls a test cares about. */
export function fakeApi(overrides: Partial<Api> = {}): Api {
  return {
    signIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
    hasSession: vi.fn(async () => true),
    onSessionChange: vi.fn(() => () => {}),
    isAdmin: vi.fn(async () => true),
    home: vi.fn(async () => home()),
    fixesForDay: vi.fn(async () => []),
    alerts: vi.fn(async () => []),
    setMode: vi.fn(async () => ({ mode: "live" as const, live_until: at(30 * MIN), push: "sent" as const })),
    acknowledgeSos: vi.fn(async () => true),
    apps: vi.fn(async () => ({ apps: [], counts: {} })),
    setAppMark: vi.fn(async () => true),
    setClearing: vi.fn(async () => true),
    ...overrides,
  };
}
