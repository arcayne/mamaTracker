import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  admin, BASE_MS, breakRpc, getAlerts, getDevice, type Harness, HOUR, it, MIN, must, openKinds,
} from "./helpers.ts";
import { arrange, body, fix, ms, post, sos, statusOk } from "./ingest_helpers.ts";

// The `battery_low` rule (low-battery design 6.3), through the `ingest` endpoint.

const SEC = 1000;

/** A check-in with this battery reading. `status` and `parts` replace other fields. */
function report(
  h: Harness,
  battery_pct: number | null,
  charging: boolean | null,
  { status = {}, ...parts }: Record<string, any> = {},
) {
  return post(h, body(h, { status: statusOk({ battery_pct, charging, ...status }), ...parts }));
}

/** Opens a condition alert directly, without sending anything. */
async function openAlert(h: Harness, deviceId: string, kind: string) {
  must(
    await admin.rpc("open_condition_alert", {
      p_device_id: deviceId, p_kind: kind, p_now: h.clock.iso(), p_battery: 9,
    }),
  );
}

/** When the current run of very low readings began, in epoch milliseconds, or null. */
const since = async (deviceId: string) => ms((await getDevice(deviceId)).battery_low_since);

const phases = (alert: Record<string, any>): string[] =>
  alert.notifications.map((n: any) => n.phase).sort();

const firstLines = (h: Harness) => h.net.telegramTexts().map((t) => t.split("\n")[0]);

/**
 * One reading on a phone whose run of very low readings began `age` ago (null: no run), with or
 * without a `battery_low` alert open. Returns what the run and the alert are afterwards.
 */
async function judge(
  level: number | null,
  charging: boolean | null,
  { age, open }: { age: number | null; open: boolean },
) {
  const before = age === null ? null : BASE_MS - age;
  const { h, deviceId } = await arrange({
    battery_low_since: before === null ? null : new Date(before).toISOString(),
  });
  if (open) await openAlert(h, deviceId, "battery_low");
  assertEquals((await report(h, level, charging)).status, 200);
  const alerts = await getAlerts(deviceId);
  assert(alerts.length <= 1);
  return {
    before,
    now: h.clock.ms,
    since: await since(deviceId),
    alert: alerts.length === 0 ? "none" : alerts[0].resolved_at === null ? "open" : "resolved",
    messages: h.net.telegram().length,
  };
}

// --- What a reading is ---

type Kind = "very low" | "clear" | "between" | "unknown";

/**
 * The first table of section 6.3, cell by cell: level, then charging true, false, not known.
 * At 10% or less a reading that says charging counts like one that does not say: a charger that
 * only makes contact, or is too weak to hold the level, reads the same as one that works.
 */
const READINGS: [level: number | null, charging: Kind, not: Kind, notKnown: Kind][] = [
  [null, "unknown", "unknown", "unknown"],
  [0, "unknown", "very low", "unknown"],
  [10, "unknown", "very low", "unknown"],
  [11, "clear", "between", "between"],
  [14, "clear", "between", "between"],
  [15, "clear", "clear", "clear"],
  [100, "clear", "clear", "clear"],
];

type Effect = [run: string, alert: string];

/** What each kind does to a run that is 10 minutes old, without and with an open alert. */
const EFFECTS: Record<Kind, { closed: Effect; open: Effect }> = {
  "very low": { closed: ["kept", "open"], open: ["kept", "open"] },
  clear: { closed: ["ended", "none"], open: ["ended", "resolved"] },
  between: { closed: ["ended", "none"], open: ["kept", "open"] },
  unknown: { closed: ["kept", "none"], open: ["kept", "open"] },
};

for (const [level, ...kinds] of READINGS) {
  it(`battery_low: what a level of ${level ?? "nothing"} is, by charging state`, async () => {
    for (const [i, charging] of [true, false, null].entries()) {
      for (const open of [false, true]) {
        const after = await judge(level, charging, { age: 10 * MIN, open });
        const run = after.since === null ? "ended" : after.since === after.before ? "kept" : "moved";
        assertEquals(
          [run, after.alert],
          EFFECTS[kinds[i]][open ? "open" : "closed"],
          `charging ${charging}, alert ${open ? "open" : "not open"}: should be ${kinds[i]}`,
        );
      }
    }
  });
}

// --- What a reading does ---

const ANY_AGE = [null, 0, SEC, 10 * MIN, 5 * HOUR];

/** The second table of section 6.3, row by row. `since` and `alert` are the state afterwards. */
const ROWS: {
  reading: Kind;
  open: boolean;
  ages: (number | null)[];
  since: "now" | "null" | "as before";
  alert: "none" | "open" | "resolved";
  messages: number;
  name: string;
}[] = [
  {
    name: "very low, not open, no run or one over 90 minutes old: a run begins",
    reading: "very low", open: false, ages: [null, 90 * MIN + SEC, 5 * HOUR],
    since: "now", alert: "none", messages: 0,
  },
  {
    name: "very low, not open, run 2 to 90 minutes old: the alert opens",
    reading: "very low", open: false, ages: [2 * MIN, 15 * MIN, 90 * MIN],
    since: "as before", alert: "open", messages: 1,
  },
  {
    // A run that seems to begin after this request: two requests stored in the other order.
    name: "very low, not open, run under 2 minutes old: nothing, and the run is not moved",
    reading: "very low", open: false, ages: [2 * MIN - SEC, SEC, 0, -SEC],
    since: "as before", alert: "none", messages: 0,
  },
  {
    name: "very low, open: nothing",
    reading: "very low", open: true, ages: ANY_AGE,
    since: "as before", alert: "open", messages: 0,
  },
  {
    name: "between, not open: the run is broken",
    reading: "between", open: false, ages: ANY_AGE,
    since: "null", alert: "none", messages: 0,
  },
  {
    name: "between, open: nothing, the alert waits for a clear reading",
    reading: "between", open: true, ages: ANY_AGE,
    since: "as before", alert: "open", messages: 0,
  },
  {
    name: "clear, not open: the run ends",
    reading: "clear", open: false, ages: ANY_AGE,
    since: "null", alert: "none", messages: 0,
  },
  {
    name: "clear, open: the run ends and the alert is resolved",
    reading: "clear", open: true, ages: ANY_AGE,
    since: "null", alert: "resolved", messages: 1,
  },
  {
    name: "unknown, not open: nothing",
    reading: "unknown", open: false, ages: ANY_AGE,
    since: "as before", alert: "none", messages: 0,
  },
  {
    name: "unknown, open: nothing",
    reading: "unknown", open: true, ages: ANY_AGE,
    since: "as before", alert: "open", messages: 0,
  },
];

const SAMPLE: Record<Kind, [level: number | null, charging: boolean | null]> = {
  "very low": [9, false], clear: [40, false], between: [12, false], unknown: [null, false],
};

for (const row of ROWS) {
  it(`battery_low: ${row.name}`, async () => {
    for (const age of row.ages) {
      const after = await judge(...SAMPLE[row.reading], { age, open: row.open });
      const expected = { now: after.now, null: null, "as before": after.before }[row.since];
      assertEquals(
        [after.since, after.alert, after.messages],
        [expected, row.alert, row.messages],
        `run ${age} ms old`,
      );
    }
  });
}

// --- One reading after another ---

it("a second very low reading sends one message, and charging above 10% sends one more", async () => {
  const { h, deviceId } = await arrange();
  await report(h, 10, false);
  assertEquals([await since(deviceId), await openKinds(deviceId)], [h.clock.ms, []]);
  assertEquals(h.net.telegram().length, 0);

  h.clock.advance(5 * MIN);
  const f = fix(h.clock, { lat: 41.4, lon: 2.2 });
  await report(h, 8, false, { fixes: [f] });
  const [opened] = await getAlerts(deviceId);
  assertEquals([opened.kind, opened.resolved_at, opened.shutdown_at], ["battery_low", null, null]);
  assertEquals(ms(opened.opened_at), h.clock.ms);
  // The newest position, here one that came with the same request, and this reading's level.
  assertEquals([opened.lat, opened.lon, opened.accuracy_m, opened.battery_pct], [41.4, 2.2, 12, 8]);
  assertEquals(ms(opened.position_time), h.clock.ms - MIN);
  assertEquals(h.net.telegramTexts(), [[
    "🪫 battery low: Mum's phone",
    "The battery reads 8% and the phone does not report that it is charging. " +
    "Noticed at 13:05 on 9 Nov.",
    "Last position: https://www.google.com/maps?q=41.40000,2.20000",
    "Position from: 1 min ago (±12 m)",
    "Battery: 8%",
  ].join("\n")]);

  h.clock.advance(15 * MIN);
  await report(h, 6, false);
  assertEquals(h.net.telegram().length, 1);

  // On the charger, by the phone's word. At 10% or less that closes nothing.
  h.clock.advance(15 * MIN);
  await report(h, 6, true);
  assertEquals([await openKinds(deviceId), h.net.telegram().length], [["battery_low"], 1]);

  h.clock.advance(15 * MIN);
  await report(h, 12, true);
  const [resolved, ...rest] = await getAlerts(deviceId);
  assertEquals(rest, []);
  assertEquals([ms(resolved.resolved_at), resolved.resolved_by], [h.clock.ms, null]);
  assertEquals(phases(resolved), ["opened", "resolved"]);
  assertEquals(await since(deviceId), null);
  assertEquals(h.net.telegramTexts().slice(1), [[
    "✅ battery on charge or recovered: Mum's phone",
    "Resolved at 13:50 on 9 Nov. The problem began at 13:05 on 9 Nov.",
    "Last position: https://www.google.com/maps?q=41.40000,2.20000",
    "Position from: 46 min ago (±12 m)",
    "Battery: 12%, charging",
  ].join("\n")]);
});

it("on charge at 10% or less: a run is neither confirmed nor broken, and an open alert stays", async () => {
  const { h, deviceId } = await arrange();
  await report(h, 9, false);
  const began = h.clock.ms;
  for (const level of [9, 10, null]) {
    h.clock.advance(5 * MIN);
    await report(h, level, true);
    assertEquals([await since(deviceId), await getAlerts(deviceId)], [began, []], `${level}`);
  }
  // Off the charger again and still very low: the second reading, 20 minutes after the first.
  h.clock.advance(5 * MIN);
  await report(h, 8, false);
  assertEquals(await openKinds(deviceId), ["battery_low"]);
  // A gauge often lifts a point when a charger makes contact: 9 and 10 are above the alert's 8.
  for (const level of [8, 9, 10, null]) {
    h.clock.advance(15 * MIN);
    await report(h, level, true);
    assertEquals(await openKinds(deviceId), ["battery_low"], `${level}`);
  }
  assertEquals(h.net.telegram().length, 1);
  h.clock.advance(15 * MIN);
  await report(h, 11, true);
  assertEquals(await openKinds(deviceId), []);
  assertEquals(firstLines(h), [
    "🪫 battery low: Mum's phone", "✅ battery on charge or recovered: Mum's phone",
  ]);
});

it("one wrong reading sends nothing, whether the next one is clear or in between", async () => {
  for (const next of [60, 12]) {
    const { h, deviceId } = await arrange();
    for (const level of [9, next, 9]) {
      await report(h, level, false);
      h.clock.advance(15 * MIN);
    }
    assertEquals(await getAlerts(deviceId), [], `${next}%`);
    // The last reading began a run of its own, which the next very low one confirms.
    await report(h, 9, false);
    assertEquals(await openKinds(deviceId), ["battery_low"], `${next}%`);
    assertEquals(h.net.telegram().length, 1);
  }
});

it("a reading with a part missing confirms nothing, breaks nothing and is not filled in", async () => {
  const { h, deviceId } = await arrange();
  await report(h, 9, false);
  const began = h.clock.ms;
  // The device row goes on holding 9 % (then 8 %) and "not charging": neither may be read here.
  for (const [level, charging] of [[null, false], [8, null], [null, null]] as const) {
    h.clock.advance(5 * MIN);
    await report(h, level, charging);
    assertEquals([await since(deviceId), await getAlerts(deviceId)], [began, []]);
  }
  const d = await getDevice(deviceId);
  assertEquals([d.last_battery_pct, d.last_charging], [8, false]);
  h.clock.advance(5 * MIN);
  await report(h, 8, false);
  assertEquals(await openKinds(deviceId), ["battery_low"]);
});

it("two requests one second apart are one reading; the next check-in confirms", async () => {
  const { h, deviceId } = await arrange();
  await report(h, 9, false);
  h.clock.advance(SEC);
  await report(h, 9, false);
  assertEquals(await getAlerts(deviceId), []);
  // An app without the re-check sends its next status after about 15 minutes.
  h.clock.advance(15 * MIN);
  await report(h, 9, false);
  assertEquals(await openKinds(deviceId), ["battery_low"]);
});

it("a phone that checks in every minute is confirmed once the run is 2 minutes old", async () => {
  const { h, deviceId } = await arrange();
  const live = { status: { mode: "live" } };
  await report(h, 9, false, live);
  h.clock.advance(MIN);
  await report(h, 9, false, live);
  assertEquals(await openKinds(deviceId), []);
  h.clock.advance(MIN);
  await report(h, 9, false, live);
  assertEquals(await openKinds(deviceId), ["battery_low"]);
});

it("two very low readings more than 90 minutes apart do not confirm each other", async () => {
  const { h, deviceId } = await arrange();
  for (let i = 0; i < 3; i++) {
    await report(h, 9, false);
    assertEquals([await since(deviceId), await getAlerts(deviceId)], [h.clock.ms, []]);
    h.clock.advance(90 * MIN + SEC);
  }
});

// --- Together with the other rules ---

it("no message of its own when the same request ends a silence, whose message says enough", async () => {
  const { h, deviceId } = await arrange();
  await openAlert(h, deviceId, "battery_low");
  h.clock.advance(3 * HOUR);
  await openAlert(h, deviceId, "silent");
  h.clock.advance(HOUR);
  await report(h, 12, true);
  const alerts = await getAlerts(deviceId);
  assertEquals(alerts.map((a) => [a.kind, ms(a.resolved_at), phases(a)]), [
    ["battery_low", h.clock.ms, ["opened"]],
    ["silent", h.clock.ms, ["opened", "resolved"]],
  ]);
  const texts = h.net.telegramTexts();
  assertEquals(firstLines(h), ["✅ phone back in contact: Mum's phone"]);
  assert(texts[0].endsWith("\nBattery: 12%, charging"));
});

it("back from a silence on charge at 10% or less: battery_low stays open, its message comes later", async () => {
  const { h, deviceId } = await arrange();
  await openAlert(h, deviceId, "battery_low");
  h.clock.advance(3 * HOUR);
  await openAlert(h, deviceId, "silent");
  h.clock.advance(HOUR);
  await report(h, 5, true);
  assertEquals(await openKinds(deviceId), ["battery_low"]);
  assertEquals(firstLines(h), ["✅ phone back in contact: Mum's phone"]);
  assert(h.net.telegramTexts()[0].endsWith("\nBattery: 5%, charging"));
  h.clock.advance(15 * MIN);
  await report(h, 20, true);
  assertEquals(await openKinds(deviceId), []);
  assertEquals(firstLines(h).slice(1), ["✅ battery on charge or recovered: Mum's phone"]);
});

it("any other recovery in the same request does not hide the battery's", async () => {
  const { h, deviceId } = await arrange();
  for (const kind of ["battery_low", "location_off", "permission_lost"]) {
    await openAlert(h, deviceId, kind);
  }
  h.clock.advance(HOUR);
  await report(h, 12, true);
  assertEquals(await openKinds(deviceId), []);
  assertEquals(firstLines(h), [
    "✅ location switched back on: Mum's phone",
    "✅ location permission restored: Mum's phone",
    "✅ battery on charge or recovered: Mum's phone",
  ]);
});

it("a battery recovery does not restart the location clock", async () => {
  const { h, deviceId } = await arrange();
  await report(h, 9, false);
  const firstContact = h.clock.ms;
  h.clock.advance(5 * MIN);
  await report(h, 9, false);
  h.clock.advance(HOUR);
  await report(h, 12, true);
  assertEquals(h.net.telegram().length, 2);
  assertEquals(ms((await getDevice(deviceId)).location_expected_since), firstContact);
});

it("a silence leaves battery_low alone, and a phone back still very low opens no second one", async () => {
  const { h, deviceId } = await arrange();
  await report(h, 9, false);
  const began = h.clock.ms;
  h.clock.advance(5 * MIN);
  await report(h, 9, false);
  h.clock.advance(3 * HOUR);
  must(await admin.rpc("watchdog_apply", { p_now: h.clock.iso() }));
  assertEquals(await openKinds(deviceId), ["battery_low", "silent"]);
  assertEquals(await since(deviceId), began);

  h.clock.advance(HOUR);
  await report(h, 4, false);
  assertEquals(await openKinds(deviceId), ["battery_low"]);
  assertEquals(firstLines(h), [
    "🪫 battery low: Mum's phone", "✅ phone back in contact: Mum's phone",
  ]);
  // Its own recovery follows when a clear reading arrives.
  h.clock.advance(MIN);
  await report(h, 12, true);
  assertEquals(await openKinds(deviceId), []);
  assertEquals(firstLines(h).slice(2), ["✅ battery on charge or recovered: Mum's phone"]);
});

it("a request without a status judges no battery", async () => {
  const { h, deviceId } = await arrange();
  await report(h, 9, false);
  const began = h.clock.ms;
  h.clock.advance(5 * MIN);
  // The app's fallback for an SOS, and then the server's own when a request cannot be stored.
  await post(h, { sent_at: h.clock.iso(), events: [{ id: crypto.randomUUID(), kind: "sos" }] });
  breakRpc(h, "ingest_apply", (args) => args.p_status !== null);
  await report(h, 9, false, { events: [sos(h.clock)] });
  assertEquals(await openKinds(deviceId), ["sos", "sos"]);
  assertEquals(await since(deviceId), began);
});

it("an SOS goes out before a battery-low message from the same request", async () => {
  const { h, deviceId } = await arrange();
  await report(h, 9, false);
  h.clock.advance(5 * MIN);
  await report(h, 9, false, { events: [sos(h.clock)] });
  assertEquals(await openKinds(deviceId), ["battery_low", "sos"]);
  assertEquals(firstLines(h), ["🆘 SOS: Mum's phone", "🪫 battery low: Mum's phone"]);
});

it("two very low readings at the same moment open one alert and send one message", async () => {
  const { h, deviceId } = await arrange();
  await report(h, 9, false);
  h.clock.advance(5 * MIN);
  const results = await Promise.all([1, 2, 3, 4].map(() => report(h, 9, false)));
  assertEquals(results.map((r) => r.status), [200, 200, 200, 200]);
  assertEquals((await getAlerts(deviceId)).length, 1);
  assertEquals(h.net.telegram().length, 1);
  // And the other way: four clear readings close it once.
  h.clock.advance(5 * MIN);
  await Promise.all([1, 2, 3, 4].map(() => report(h, 12, true)));
  assertEquals((await getAlerts(deviceId)).length, 1);
  assertEquals(h.net.telegram().length, 2);
});
