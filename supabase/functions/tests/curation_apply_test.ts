import { assert, assertEquals } from "jsr:@std/assert@1";
import { admin, createTestDevice, getAlerts, getDevice, HOUR, it, must, resetDb } from "./helpers.ts";
import {
  announced, app, apply, at, getApps, SELF, setMark, snapshot, strays,
} from "./curation_helpers.ts";

const GAME = "com.example.game";
const OTHER = "com.example.other";

async function arrange(): Promise<string> {
  await resetDb();
  return await createTestDevice();
}

/** A device whose first snapshot (the baseline) holds the given apps. */
async function withBaseline(...apps: (string | Record<string, unknown>)[]): Promise<string> {
  const id = await arrange();
  await apply(id, at(), { apps: snapshot(...apps) });
  return id;
}

it("the self package in the tests is the one the database uses", async () => {
  assertEquals(must(await admin.rpc("cfg_self_package")), SELF);
});

it("the first snapshot records the apps and announces nothing", async () => {
  const id = await arrange();
  const out = await apply(id, at(), {
    apps: snapshot(app(GAME, { label: "Candy Game", installed_at: at(-HOUR) })),
  });
  assertEquals(out.notification_ids, []);
  const apps = await getApps(id);
  assertEquals(apps.map((a) => a.package), [GAME, SELF]);
  const game = apps[0];
  assertEquals([game.label, game.system, game.mark, game.removed_at], ["Candy Game", false, null, null]);
  assertEquals(Date.parse(game.installed_at), Date.parse(at(-HOUR)));
  assertEquals(Date.parse(game.first_seen_at), Date.parse(at()));
  // Unmarked, so a stray on the dashboard; but part of the baseline, so never announced.
  assertEquals(await strays(id), [GAME]);
  assertEquals(await announced(id), []);
  assertEquals(Date.parse((await getDevice(id)).apps_at), Date.parse(at()));
});

it("a new app after the first snapshot is announced once, in an alert stored closed", async () => {
  const id = await withBaseline();
  const second = await apply(id, at(HOUR), { apps: snapshot(GAME) });
  assertEquals(second.notification_ids.length, 1);
  assertEquals(await strays(id), [GAME]);
  const [alert] = await getAlerts(id);
  assertEquals([alert.kind, alert.subject], ["stray", GAME]);
  assertEquals(Date.parse(alert.opened_at), Date.parse(at(HOUR)));
  assertEquals(Date.parse(alert.resolved_at), Date.parse(at(HOUR)));
  assertEquals(alert.notifications.map((n: any) => n.id), second.notification_ids);
  assertEquals(alert.notifications.map((n: any) => n.phase), ["opened"]);
  const third = await apply(id, at(2 * HOUR), { apps: snapshot(GAME) });
  assertEquals(third.notification_ids, []);
  assertEquals(await announced(id), [GAME]);
});

it("an app that came with the phone is never a stray", async () => {
  const id = await withBaseline();
  const out = await apply(id, at(HOUR), { apps: snapshot(app("com.oneplus.store", { system: true })) });
  assertEquals(out.notification_ids, []);
  assertEquals(await strays(id), []);
  assertEquals(await announced(id), []);
});

it("Seguiment itself is never a stray", async () => {
  const id = await arrange();
  // A baseline with Seguiment only, then the same again: nothing is ever new.
  await apply(id, at(), { apps: snapshot() });
  const out = await apply(id, at(HOUR), { apps: snapshot() });
  assertEquals(out.notification_ids, []);
  assertEquals(await strays(id), []);
  assertEquals(await announced(id), []);
});

it("a stray that leaves the phone is marked removed, and nothing more is sent", async () => {
  const id = await withBaseline();
  await apply(id, at(HOUR), { apps: snapshot(GAME) });
  const out = await apply(id, at(2 * HOUR), { apps: snapshot() });
  assertEquals(out.notification_ids, []);
  const game = (await getApps(id)).find((a) => a.package === GAME)!;
  assertEquals(Date.parse(game.removed_at), Date.parse(at(2 * HOUR)));
  assertEquals(await strays(id), []);
  const alerts = await getAlerts(id);
  assertEquals(alerts.length, 1);
  assertEquals(alerts[0].notifications.map((n: any) => n.phase), ["opened"]);
});

it("an app that comes back is announced again, unless it is one of her apps", async () => {
  const id = await withBaseline(GAME, OTHER);
  await setMark(id, OTHER, "silent");
  await apply(id, at(HOUR), { apps: snapshot() });
  const back = await apply(id, at(2 * HOUR), { apps: snapshot(GAME, OTHER) });
  assertEquals(back.notification_ids.length, 1);
  assertEquals(await announced(id), [GAME]);
  assertEquals(await strays(id), [GAME]);
  const apps = await getApps(id);
  assertEquals(apps.map((a) => [a.package, a.removed_at, a.mark]), [
    [GAME, null, null], [OTHER, null, "silent"], [SELF, null, null],
  ]);
});

it("a snapshot without Seguiment itself is ignored", async () => {
  const id = await withBaseline(GAME);
  for (const broken of [[], [app(OTHER)]]) {
    const out = await apply(id, at(HOUR), { apps: broken });
    assertEquals(out.notification_ids, []);
  }
  const apps = await getApps(id);
  assertEquals(apps.map((a) => [a.package, a.removed_at]), [[GAME, null], [SELF, null]]);
  assertEquals(Date.parse((await getDevice(id)).apps_at), Date.parse(at()));
});

it("a block without a snapshot leaves the apps alone", async () => {
  const id = await withBaseline(GAME);
  await apply(id, at(HOUR));
  assertEquals((await getApps(id)).map((a) => [a.package, a.removed_at]), [[GAME, null], [SELF, null]]);
  const d = await getDevice(id);
  assertEquals(Date.parse(d.apps_at), Date.parse(at()));
  assertEquals(Date.parse(d.curation_at), Date.parse(at(HOUR)));
});

it("at most five strays are announced per snapshot; the rest are still recorded", async () => {
  const id = await withBaseline();
  const seven = [1, 2, 3, 4, 5, 6, 7].map((n) => `com.example.a${n}`);
  const out = await apply(id, at(HOUR), { apps: snapshot(...seven) });
  assertEquals(out.notification_ids.length, 5);
  assertEquals((await announced(id)).length, 5);
  assertEquals((await strays(id)).length, 7);
  assertEquals((await getApps(id)).length, 8);
  // The two left over are no longer new, so the next snapshot does not announce them either.
  const next = await apply(id, at(2 * HOUR), { apps: snapshot(...seven) });
  assertEquals(next.notification_ids, []);
});

it("an unknown device fails", async () => {
  await arrange();
  const res = await admin.rpc("curation_apply", {
    p_device_id: crypto.randomUUID(), p_now: at(), p_curation: {},
  });
  assert(res.error);
});
