import { assertEquals } from "jsr:@std/assert@1";
import {
  admin, getAlerts, getDevice, HOUR, insertFix, it, must, openKinds, setDevice,
} from "./helpers.ts";
import { apply, at, freshDevice, GAME, SELF, setMark, snapshot } from "./curation_helpers.ts";


async function counts(deviceId: string): Promise<[string, string, number][]> {
  const rows = must(
    await admin.from("notification_counts").select("package, day, count")
      .eq("device_id", deviceId).order("day").order("package"),
  ) as { package: string; day: string; count: number }[];
  return rows.map((r) => [r.package, r.day, r.count]);
}

const count = (day: string, n: number) => ({ package: GAME, day, count: n });

it("keeps the larger count for an app and day, so a resend never adds up", async () => {
  const id = await freshDevice();
  await apply(id, at(), { notification_counts: [count("2026-11-09", 4)] });
  await apply(id, at(HOUR), {
    notification_counts: [count("2026-11-09", 9), count("2026-11-10", 1)],
  });
  await apply(id, at(2 * HOUR), { notification_counts: [count("2026-11-09", 2)] });
  assertEquals(await counts(id), [[GAME, "2026-11-09", 9], [GAME, "2026-11-10", 1]]);
});

it("takes the larger of two counts for the same app and day in one block", async () => {
  const id = await freshDevice();
  await apply(id, at(), { notification_counts: [count("2026-11-09", 3), count("2026-11-09", 8)] });
  assertEquals(await counts(id), [[GAME, "2026-11-09", 8]]);
});

for (
  const c of [
    { field: "dnd_on", seen: "dnd_seen_on_at", kind: "dnd_off" },
    { field: "notification_access", seen: "notification_access_seen_at", kind: "notification_access_lost" },
  ]
) {
  it(`${c.kind}: nothing until the state has been good once, then one alert, closed silently`, async () => {
    const id = await freshDevice();
    // Bad before it was ever good: a phone that is not set up yet, not a loss.
    assertEquals((await apply(id, at(), { [c.field]: false })).notification_ids, []);
    assertEquals(await openKinds(id), []);
    assertEquals((await getDevice(id))[c.seen], null);

    assertEquals((await apply(id, at(HOUR), { [c.field]: true })).notification_ids, []);
    assertEquals(Date.parse((await getDevice(id))[c.seen]), Date.parse(at(HOUR)));

    const lost = await apply(id, at(2 * HOUR), { [c.field]: false });
    assertEquals(lost.notification_ids.length, 1);
    assertEquals(await openKinds(id), [c.kind]);
    assertEquals((await apply(id, at(3 * HOUR), { [c.field]: false })).notification_ids, []);

    const back = await apply(id, at(4 * HOUR), { [c.field]: true });
    assertEquals(back.notification_ids, []);
    const [alert] = await getAlerts(id);
    assertEquals(Date.parse(alert.resolved_at), Date.parse(at(4 * HOUR)));
    assertEquals(alert.notifications.map((n: any) => n.phase), ["opened"]);
    // The first good report is remembered, not the latest.
    assertEquals(Date.parse((await getDevice(id))[c.seen]), Date.parse(at(HOUR)));
  });
}

it("a curation alert keeps no copy of the phone's last position", async () => {
  const id = await freshDevice();
  await insertFix(id, at(-HOUR));
  await apply(id, at(), { dnd_on: true, notification_access: true });
  await apply(id, at(HOUR), { dnd_on: false, notification_access: false });
  const alerts = await getAlerts(id);
  assertEquals(alerts.map((a) => a.kind).sort(), ["dnd_off", "notification_access_lost"]);
  for (const a of alerts) {
    assertEquals([a.lat, a.lon, a.accuracy_m, a.position_time], [null, null, null, null], a.kind);
  }
});

it("a state the phone does not report keeps its stored value and judges nothing", async () => {
  const id = await freshDevice();
  await apply(id, at(), { dnd_on: true, notification_access: true });
  await apply(id, at(HOUR), { dnd_on: false, notification_access: false });
  await apply(id, at(2 * HOUR));
  const d = await getDevice(id);
  assertEquals([d.dnd_on, d.notification_access], [false, false]);
  assertEquals(await openKinds(id), ["dnd_off", "notification_access_lost"]);
});

it("the answer carries every mark, also of an app missing from the snapshot, and Seguiment as may-notify", async () => {
  const id = await freshDevice();
  await apply(id, at(), { apps: snapshot(GAME, "com.whatsapp", "com.example.gone") });
  await setMark(id, GAME, "silent");
  await setMark(id, "com.whatsapp", "may_notify");
  await setMark(id, "com.example.gone", "silent");
  await setMark(id, SELF, "silent"); // even a wrong mark on Seguiment is overruled
  // An app can be missing from one snapshot while it is being updated. Leaving its mark out
  // would make the phone treat it as unmarked, and clear its notifications.
  const out = await apply(id, at(HOUR), { apps: snapshot(GAME, "com.whatsapp") });
  assertEquals(out.marks, {
    [GAME]: "silent", "com.whatsapp": "may_notify", "com.example.gone": "silent",
    [SELF]: "may_notify",
  });
});

it("the answer carries the clearing switch", async () => {
  const id = await freshDevice();
  assertEquals((await apply(id, at())).clearing, false);
  await setDevice(id, { clearing: true });
  assertEquals((await apply(id, at(HOUR))).clearing, true);
});
