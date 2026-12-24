import { assertEquals } from "jsr:@std/assert@1";
import { handleWatchdog } from "../watchdog/handler.ts";
import {
  breakRpc, getAlerts, getDevice, type Harness, HOUR, it, MIN, openKinds, setDevice,
} from "./helpers.ts";
import { arrange, body, fix, ms, post, sos, statusOk } from "./ingest_helpers.ts";

// The switch-off rule (low-battery design 6.4) and the messages of a whole run-down (section 7),
// through the `ingest` and `watchdog` endpoints.

const SEC = 1000;

/** A check-in with a new position. `status` and `parts` replace the usual healthy values. */
async function checkIn(
  h: Harness,
  status: Record<string, unknown> = {},
  parts: Record<string, unknown> = {},
) {
  const res = await post(
    h,
    body(h, { status: statusOk(status), fixes: [fix(h.clock)], ...parts }),
  );
  assertEquals(res.status, 200);
}

/** The last request of a phone that is switching off. */
const announce = (h: Harness, status: Record<string, unknown> = {}) =>
  checkIn(h, { shutting_down: true, ...status });

/** One watchdog run. Returns how many `silent` alerts it opened. */
async function watchdog(h: Harness): Promise<number> {
  const res = await handleWatchdog(
    new Request("http://localhost/watchdog", {
      method: "POST",
      headers: { "X-Cron-Secret": h.deps.env.cronSecret },
    }),
    h.deps,
  );
  assertEquals(res.status, 200);
  return (await res.json()).silent;
}

/** Lets time pass with the watchdog running every 5 minutes, as cron runs it. */
async function pass(h: Harness, duration: number) {
  for (let done = 0; done < duration; done += 5 * MIN) {
    h.clock.advance(5 * MIN);
    await watchdog(h);
  }
}

const shutdownAt = async (deviceId: string) => ms((await getDevice(deviceId)).shutdown_at);

const titles = (h: Harness) => h.net.telegramTexts().map((t) => t.split(":")[0]);

// --- The announcement, in ingest ---

it("a status with the flag stores its own time; the next one without the flag clears it", async () => {
  const { h, deviceId } = await arrange();
  await checkIn(h);
  assertEquals(await shutdownAt(deviceId), null);
  // Every status built while the phone switches off carries the flag.
  for (let i = 0; i < 2; i++) {
    h.clock.advance(20 * SEC);
    await announce(h);
    assertEquals(await shutdownAt(deviceId), h.clock.ms);
  }
  h.clock.advance(MIN);
  await checkIn(h);
  assertEquals(await shutdownAt(deviceId), null);
  assertEquals(await getAlerts(deviceId), []);
});

it("any value but true is no announcement, and takes an earlier one back", async () => {
  for (const flag of [false, null, "true", 1]) {
    const { h, deviceId } = await arrange();
    await announce(h);
    assertEquals(await shutdownAt(deviceId), h.clock.ms);
    h.clock.advance(MIN);
    await checkIn(h, { shutting_down: flag });
    assertEquals(await shutdownAt(deviceId), null, JSON.stringify(flag));
  }
});

it("a request with no status leaves the announcement alone", async () => {
  const { h, deviceId } = await arrange();
  await announce(h);
  const announced = h.clock.ms;
  // The app's fallback for an SOS, and then the server's own when a request cannot be stored.
  h.clock.advance(MIN);
  await post(h, { sent_at: h.clock.iso(), events: [{ id: crypto.randomUUID(), kind: "sos" }] });
  assertEquals(await shutdownAt(deviceId), announced);
  h.clock.advance(MIN);
  breakRpc(h, "ingest_apply", (args) => args.p_status !== null);
  await checkIn(h, {}, { events: [sos(h.clock)] });
  const d = await getDevice(deviceId);
  assertEquals([ms(d.shutdown_at), ms(d.last_ingest_at)], [announced, h.clock.ms]);
});

// --- The threshold, in the watchdog ---

it("silent opens 5 minutes after an announcement and says the phone was switched off", async () => {
  const { h, deviceId } = await arrange();
  await announce(h, { battery_pct: 3 });
  const announced = h.clock.ms;
  h.clock.advance(5 * MIN);
  assertEquals(await watchdog(h), 0); // exactly 5 minutes is not yet silent
  h.clock.advance(SEC);
  assertEquals(await watchdog(h), 1);
  const [alert] = await getAlerts(deviceId);
  assertEquals([alert.kind, alert.battery_pct], ["silent", 3]);
  assertEquals([ms(alert.opened_at), ms(alert.shutdown_at)], [h.clock.ms, announced]);
  // The alert has the time now, and the device no longer does: the announcement is used up.
  assertEquals(await shutdownAt(deviceId), null);
  assertEquals(h.net.telegramTexts(), [[
    "📴 phone switched off: Mum's phone",
    "The phone said it was switching off or restarting at 13:00 on 9 Nov " +
    "and has not been in contact since.",
    "Last position: https://www.google.com/maps?q=41.38510,2.17340",
    "Position from: 6 min ago (±12 m)",
    "Battery: 3%",
  ].join("\n")]);
  // Later runs find the alert open and say nothing more.
  h.clock.advance(5 * MIN);
  assertEquals(await watchdog(h), 0);
  assertEquals(h.net.telegram().length, 1);
});

it("a phone whose app never sends the flag keeps the 2 hours and the message of before", async () => {
  const { h, deviceId } = await arrange();
  await checkIn(h, { battery_pct: 3 });
  h.clock.advance(2 * HOUR);
  assertEquals(await watchdog(h), 0);
  h.clock.advance(SEC);
  assertEquals(await watchdog(h), 1);
  const [alert] = await getAlerts(deviceId);
  assertEquals([alert.kind, alert.shutdown_at], ["silent", null]);
  assertEquals(titles(h), ["⚠️ phone silent"]);
});

it("the 5 minutes hold while live mode is asked for and while it is confirmed", async () => {
  for (const mode of ["normal", "live"]) {
    const { h, deviceId } = await arrange();
    await setDevice(deviceId, {
      mode: "live", live_until: h.clock.iso(30 * MIN), live_started_at: h.clock.iso(),
    });
    await announce(h, { mode });
    h.clock.advance(5 * MIN + SEC);
    assertEquals(await watchdog(h), 1, mode);
    assertEquals(titles(h), ["📴 phone switched off"], mode);
  }
});

it("a restart that is over within 5 minutes sends nothing", async () => {
  const { h, deviceId } = await arrange();
  await announce(h);
  h.clock.advance(4 * MIN);
  await checkIn(h);
  await pass(h, HOUR);
  assertEquals(await getAlerts(deviceId), []);
  assertEquals(h.net.telegram().length, 0);
});

it("the announcement time stays on the alert once the phone is back, for a late message", async () => {
  const { h, deviceId } = await arrange();
  await announce(h, { battery_pct: 3 });
  const announced = h.clock.ms;
  h.clock.advance(6 * MIN);
  h.net.telegramFailures = 1;
  await watchdog(h); // opens the alert; its message does not get through

  h.clock.advance(HOUR);
  await checkIn(h, { battery_pct: 5, charging: true });
  assertEquals(await shutdownAt(deviceId), null);
  const [alert] = await getAlerts(deviceId);
  assertEquals([ms(alert.shutdown_at), ms(alert.resolved_at)], [announced, h.clock.ms]);

  h.clock.advance(5 * MIN);
  await watchdog(h);
  assertEquals(titles(h), [
    "📴 phone switched off", // the attempt that failed
    "✅ phone back in contact",
    "📴 phone switched off",
  ]);
  const lines = h.net.telegramTexts()[2].split("\n");
  assertEquals(
    [lines[1], lines.at(-1)],
    [
      "The phone said it was switching off or restarting at 13:00 on 9 Nov " +
      "and has not been in contact since.",
      "Note: this has since cleared (at 14:06 on 9 Nov).",
    ],
  );
});

it("an announcement counts once: a later silence has the usual threshold and message", async () => {
  // The phone comes back, but all that gets through is the app's fallback for an SOS. It carries
  // no status, so it does not take the announcement back: the alert itself must have used it up.
  // The usual threshold is 2 hours, or 5 minutes in live mode once the phone has confirmed it.
  for (const [mode, threshold] of [["normal", 2 * HOUR], ["live", 5 * MIN]] as const) {
    const { h } = await arrange();
    await announce(h, { mode });
    await pass(h, HOUR);
    await post(h, { sent_at: h.clock.iso(), events: [{ id: crypto.randomUUID(), kind: "sos" }] });
    const messages = ["📴 phone switched off", "🆘 SOS", "✅ phone back in contact"];
    assertEquals(titles(h), messages, mode);
    await pass(h, threshold);
    assertEquals(titles(h), messages, mode);
    h.clock.advance(SEC);
    await watchdog(h);
    assertEquals(titles(h), [...messages, "⚠️ phone silent"], mode);
  }
});

// --- Every row of section 7, and one of section 8 ---

type Step = (h: Harness, deviceId: string) => Promise<unknown>;

const LOW = "🪫 battery low";
const CHARGED = "✅ battery on charge or recovered";
const OFF = "📴 phone switched off";
const SILENT = "⚠️ phone silent";
const BACK = "✅ phone back in contact";

/** Two very low readings 15 minutes apart. */
const readsVeryLow: Step = async (h) => {
  await checkIn(h, { battery_pct: 9 });
  await pass(h, 15 * MIN);
  await checkIn(h, { battery_pct: 8 });
};
const switchesOff: Step = (h) => announce(h, { battery_pct: 3 });
const isAwayFor4Hours: Step = (h) => pass(h, 4 * HOUR);
/** On charge and above 10%: a clear reading. */
const comesOnCharge: Step = (h) => checkIn(h, { battery_pct: 12, charging: true });
/** On charge by the phone's word at 10% or less, which clears nothing. 15 minutes go by. */
const comesOnChargeStillVeryLow: Step = async (h) => {
  await checkIn(h, { battery_pct: 4, charging: true });
  await pass(h, 15 * MIN);
};
/** Back, but still very low: it checks in twice before anybody charges it. */
const comesBackVeryLow: Step = async (h) => {
  await checkIn(h, { battery_pct: 4 });
  await pass(h, 15 * MIN);
  await checkIn(h, { battery_pct: 4 });
  await pass(h, 15 * MIN);
};

const RUN_DOWNS: [name: string, steps: Step[], messages: string[]][] = [
  ["very low, then charged", [readsVeryLow, comesOnCharge], [LOW, CHARGED]],
  [
    "very low, on charge at 10% or less, then above it",
    [readsVeryLow, comesOnChargeStillVeryLow, comesOnCharge],
    [LOW, CHARGED],
  ],
  [
    "very low, switched off, back on charge",
    [readsVeryLow, switchesOff, isAwayFor4Hours, comesOnCharge],
    [LOW, OFF, BACK],
  ],
  [
    "very low, stopped without warning, back on charge",
    [readsVeryLow, isAwayFor4Hours, comesOnCharge],
    [LOW, SILENT, BACK],
  ],
  [
    "very low, switched off, back still very low, then charged",
    [readsVeryLow, switchesOff, isAwayFor4Hours, comesBackVeryLow, comesOnCharge],
    [LOW, OFF, BACK, CHARGED],
  ],
  [
    "very low, switched off, back on charge at 10% or less, then above it",
    [readsVeryLow, switchesOff, isAwayFor4Hours, comesOnChargeStillVeryLow, comesOnCharge],
    [LOW, OFF, BACK, CHARGED],
  ],
  [
    "very low, stopped without warning, back still very low, then charged",
    [readsVeryLow, isAwayFor4Hours, comesBackVeryLow, comesOnCharge],
    [LOW, SILENT, BACK, CHARGED],
  ],
  [
    "switched off without ever reading very low",
    [
      (h) => announce(h, { battery_pct: 60 }), isAwayFor4Hours,
      (h) => checkIn(h, { battery_pct: 59 }),
    ],
    [OFF, BACK],
  ],
  [
    // Section 8. The reading after the gap is too late to confirm the one before it.
    "stopped between the first and the second very low reading, back still very low",
    [
      (h) => checkIn(h, { battery_pct: 9 }), isAwayFor4Hours,
      (h) => checkIn(h, { battery_pct: 4 }), comesOnCharge,
    ],
    [SILENT, BACK],
  ],
];

for (const [name, steps, messages] of RUN_DOWNS) {
  it(`run-down: ${name}`, async () => {
    const { h, deviceId } = await arrange();
    for (const step of steps) await step(h, deviceId);
    assertEquals(titles(h), messages);
    assertEquals(await openKinds(deviceId), []);
    // Nothing is left behind that would add a message later. The phone goes on checking in.
    for (let i = 0; i < 4; i++) {
      await pass(h, 15 * MIN);
      await checkIn(h, { battery_pct: 60, charging: true });
    }
    assertEquals(h.net.telegram().length, messages.length);
  });
}

it("run-down: contact comes and goes in live mode, and battery_low is not affected", async () => {
  const { h, deviceId } = await arrange();
  await readsVeryLow(h, deviceId);
  await setDevice(deviceId, {
    mode: "live", live_until: h.clock.iso(HOUR), live_started_at: h.clock.iso(),
  });
  for (let i = 0; i < 2; i++) {
    await checkIn(h, { battery_pct: 8, mode: "live" });
    await pass(h, 10 * MIN);
    assertEquals(await openKinds(deviceId), ["battery_low", "silent"]);
  }
  await checkIn(h, { battery_pct: 7, mode: "live" });
  assertEquals(await openKinds(deviceId), ["battery_low"]);
  assertEquals(titles(h), [LOW, SILENT, BACK, SILENT, BACK]);
});
