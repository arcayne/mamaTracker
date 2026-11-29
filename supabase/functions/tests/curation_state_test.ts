import { assertEquals } from "jsr:@std/assert@1";
import {
  admin, createTestDevice, getAlerts, getDevice, HOUR, it, must, resetDb, setDevice,
} from "./helpers.ts";
import { apply, at, SELF, setMark, snapshot } from "./curation_helpers.ts";

const GAME = "com.example.game";

async function arrange(): Promise<string> {
  await resetDb();
  return await createTestDevice();
}

async function counts(deviceId: string): Promise<[string, string, number][]> {
  const rows = must(
    await admin.from("notification_counts").select("package, day, count")
      .eq("device_id", deviceId).order("day").order("package"),
  ) as { package: string; day: string; count: number }[];
  return rows.map((r) => [r.package, r.day, r.count]);
}

/** Kinds of the alerts that are still open, sorted. */
async function openKinds(deviceId: string): Promise<string[]> {
  return (await getAlerts(deviceId)).filter((a) => a.resolved_at === null).map((a) => a.kind).sort();
}

const count = (day: string, n: number) => ({ package: GAME, day, count: n });

it("keeps the larger count for an app and day, so a resend never adds up", async () => {
  const id = await arrange();
  await apply(id, at(), { notification_counts: [count("2026-11-09", 4)] });
  await apply(id, at(HOUR), {
    notification_counts: [count("2026-11-09", 9), count("2026-11-10", 1)],
  });
  await apply(id, at(2 * HOUR), { notification_counts: [count("2026-11-09", 2)] });
  assertEquals(await counts(id), [[GAME, "2026-11-09", 9], [GAME, "2026-11-10", 1]]);
});

it("takes the larger of two counts for the same app and day in one block", async () => {
  const id = await arrange();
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
    const id = await arrange();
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

it("a state the phone does not report keeps its stored value and judges nothing", async () => {
  const id = await arrange();
  await apply(id, at(), { dnd_on: true, notification_access: true });
  await apply(id, at(HOUR), { dnd_on: false, notification_access: false });
  await apply(id, at(2 * HOUR));
  const d = await getDevice(id);
  assertEquals([d.dnd_on, d.notification_access], [false, false]);
  assertEquals(await openKinds(id), ["dnd_off", "notification_access_lost"]);
});

it("the answer carries the marks of the apps still installed, and Seguiment as may-notify", async () => {
  const id = await arrange();
  await apply(id, at(), { apps: snapshot(GAME, "com.whatsapp", "com.example.gone") });
  await setMark(id, GAME, "silent");
  await setMark(id, "com.whatsapp", "may_notify");
  await setMark(id, "com.example.gone", "silent");
  await setMark(id, SELF, "silent"); // even a wrong mark on Seguiment is overruled
  const out = await apply(id, at(HOUR), { apps: snapshot(GAME, "com.whatsapp") });
  assertEquals(out.marks, { [GAME]: "silent", "com.whatsapp": "may_notify", [SELF]: "may_notify" });
});

it("the answer carries the clearing switch", async () => {
  const id = await arrange();
  assertEquals((await apply(id, at())).clearing, false);
  await setDevice(id, { clearing: true });
  assertEquals((await apply(id, at(HOUR))).clearing, true);
});
