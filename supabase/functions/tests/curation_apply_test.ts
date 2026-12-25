import { assert, assertEquals } from "jsr:@std/assert@1";
import { admin, DAY, getAlerts, getDevice, HOUR, it, MIN, must } from "./helpers.ts";
import {
  announced, app, apply, at, freshDevice, GAME, getApps, SELF, setMark, snapshot, strays,
} from "./curation_helpers.ts";

const OTHER = "com.example.other";

/** A device whose first snapshot (the baseline) holds the given apps. */
async function withBaseline(...apps: (string | Record<string, unknown>)[]): Promise<string> {
  const id = await freshDevice();
  await apply(id, at(), { apps: snapshot(...apps) });
  return id;
}

it("the self package in the tests is the one the database uses", async () => {
  assertEquals(must(await admin.rpc("cfg_self_package")), SELF);
});

it("the first snapshot records the apps and announces nothing", async () => {
  const id = await freshDevice();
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
  const id = await freshDevice();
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

it("an app back after more than a day is announced again, unless it is one of her apps", async () => {
  const id = await withBaseline(GAME, OTHER);
  await setMark(id, OTHER, "silent");
  await apply(id, at(HOUR), { apps: snapshot() });
  const back = await apply(id, at(HOUR + DAY + MIN), { apps: snapshot(GAME, OTHER) });
  assertEquals(back.notification_ids.length, 1);
  assertEquals(await announced(id), [GAME]);
  assertEquals(await strays(id), [GAME]);
  const apps = await getApps(id);
  assertEquals(apps.map((a) => [a.package, a.removed_at, a.mark]), [
    [GAME, null, null], [OTHER, null, "silent"], [SELF, null, null],
  ]);
});

it("an app missing from a snapshot and back with the same install time was only updated", async () => {
  const id = await withBaseline();
  const game = app(GAME, { installed_at: at(30 * MIN) });
  await apply(id, at(HOUR), { apps: snapshot(game) });
  await apply(id, at(2 * HOUR), { apps: snapshot() });
  // Even days later: the install time has not changed, so it is the same install.
  const back = await apply(id, at(2 * HOUR + 3 * DAY), { apps: snapshot(game) });
  assertEquals(back.notification_ids, []);
  assertEquals(await announced(id), [GAME]);
  assertEquals(await strays(id), [GAME]);
});

it("an install time that differs only in the fraction of a second is the same install", async () => {
  // One build of the phone's app may send milliseconds and the next whole seconds.
  const id = await withBaseline();
  const second = "2026-11-09T12:30:07";
  await apply(id, at(HOUR), { apps: snapshot(app(GAME, { installed_at: `${second}.250Z` })) });
  const whole = await apply(id, at(2 * HOUR), {
    apps: snapshot(app(GAME, { installed_at: `${second}Z` })),
  });
  assertEquals(whole.notification_ids, []);
  const fraction = await apply(id, at(3 * HOUR), {
    apps: snapshot(app(GAME, { installed_at: `${second}.900Z` })),
  });
  assertEquals(fraction.notification_ids, []);
  assertEquals(await announced(id), [GAME]);
  // A whole second later is another install.
  const later = await apply(id, at(4 * HOUR), {
    apps: snapshot(app(GAME, { installed_at: "2026-11-09T12:30:08Z" })),
  });
  assertEquals(later.notification_ids.length, 1);
});

it("a stray removed and installed again the same day is announced again", async () => {
  const id = await withBaseline();
  await apply(id, at(HOUR), { apps: snapshot(app(GAME, { installed_at: at(30 * MIN) })) });
  await apply(id, at(2 * HOUR), { apps: snapshot() });
  const back = await apply(id, at(4 * HOUR), {
    apps: snapshot(app(GAME, { installed_at: at(3 * HOUR) })),
  });
  assertEquals(back.notification_ids.length, 1);
  assertEquals(await announced(id), [GAME, GAME]);
});

it("a stray installed again between two snapshots is announced, though it never looked gone", async () => {
  const id = await withBaseline(app(GAME, { installed_at: at(-DAY) }));
  const again = await apply(id, at(HOUR), {
    apps: snapshot(app(GAME, { installed_at: at(30 * MIN) })),
  });
  assertEquals(again.notification_ids.length, 1);
  assertEquals(await announced(id), [GAME]);
  // The same list once more announces nothing.
  const same = await apply(id, at(2 * HOUR), {
    apps: snapshot(app(GAME, { installed_at: at(30 * MIN) })),
  });
  assertEquals(same.notification_ids, []);
});

// The installer of record (curation contract, section 1)

const installerOf = async (id: string, pkg = GAME) =>
  (await getApps(id)).find((a) => a.package === pkg)!.installer;

it("the installer the phone names is stored: a package, or the empty string for none on record", async () => {
  const id = await withBaseline(
    app(GAME, { installer: "com.android.vending" }),
    app(OTHER, { installer: "" }),
    "com.example.third",
  );
  assertEquals(await installerOf(id), "com.android.vending");
  assertEquals(await installerOf(id, OTHER), "");
  assertEquals(await installerOf(id, "com.example.third"), null);
});

it("a snapshot that does not report the installer keeps the one already known", async () => {
  const id = await withBaseline(app(GAME, { installed_at: at(-HOUR), installer: "com.android.vending" }));
  await apply(id, at(HOUR), { apps: snapshot(app(GAME, { installed_at: at(-HOUR) })) });
  assertEquals(await installerOf(id), "com.android.vending");
  await apply(id, at(2 * HOUR), { apps: snapshot(app(GAME, { installed_at: at(-HOUR), installer: null })) });
  assertEquals(await installerOf(id), "com.android.vending");
  // Nor does a snapshot that cannot say when it was installed.
  await apply(id, at(3 * HOUR), { apps: snapshot(GAME) });
  assertEquals(await installerOf(id), "com.android.vending");
});

it("an installer reported for apps already known fills them in and announces nothing", async () => {
  // The first list from a build of the phone's app that reports installers.
  const id = await withBaseline(app(GAME, { installed_at: at(-HOUR) }), OTHER);
  const out = await apply(id, at(HOUR), {
    apps: snapshot(
      app(GAME, { installed_at: at(-HOUR), installer: "com.android.vending" }),
      app(OTHER, { installer: "" }),
    ),
  });
  assertEquals(out.notification_ids, []);
  assertEquals(await announced(id), []);
  assertEquals([await installerOf(id), await installerOf(id, OTHER)], ["com.android.vending", ""]);
});

it("a changed installer alone is not a new install", async () => {
  const id = await withBaseline();
  const first = app(GAME, { installed_at: at(30 * MIN), installer: "com.android.vending" });
  assertEquals((await apply(id, at(HOUR), { apps: snapshot(first) })).notification_ids.length, 1);
  const out = await apply(id, at(2 * HOUR), {
    apps: snapshot({ ...first, installer: "com.example.store" }),
  });
  assertEquals(out.notification_ids, []);
  assertEquals(await installerOf(id), "com.example.store");
  assertEquals(await announced(id), [GAME]);
});

it("only another install time drops a stored installer", async () => {
  const id = await withBaseline(
    app(GAME, { installed_at: "2026-11-09T12:30:07.250Z", installer: "com.android.vending" }),
    app(OTHER, { installer: "com.example.store" }),
  );
  // The same second with another fraction is the same install.
  await apply(id, at(HOUR), { apps: snapshot(app(GAME, { installed_at: "2026-11-09T12:30:07Z" }), OTHER) });
  assertEquals(await installerOf(id), "com.android.vending");
  // An install time learnt only now says nothing about a new install either.
  await apply(id, at(2 * HOUR), {
    apps: snapshot(app(GAME, { installed_at: "2026-11-09T12:30:07Z" }), app(OTHER, { installed_at: at(-HOUR) })),
  });
  assertEquals(await installerOf(id, OTHER), "com.example.store");
});

it("an app installed anew with no installer reported loses the one it had", async () => {
  // Otherwise the message about the new install would name whoever installed the old one.
  const id = await withBaseline();
  await apply(id, at(HOUR), {
    apps: snapshot(app(GAME, { installed_at: at(30 * MIN), installer: "com.android.vending" })),
  });
  const again = await apply(id, at(3 * HOUR), {
    apps: snapshot(app(GAME, { installed_at: at(2 * HOUR + 30 * MIN) })),
  });
  assertEquals(again.notification_ids.length, 1);
  assertEquals(await installerOf(id), null);
  // And one that is reported with the new install replaces it.
  await apply(id, at(5 * HOUR), {
    apps: snapshot(app(GAME, { installed_at: at(4 * HOUR + 30 * MIN), installer: "" })),
  });
  assertEquals(await installerOf(id), "");
});

it("a snapshot without an install time does not erase the one already known", async () => {
  const id = await withBaseline();
  await apply(id, at(HOUR), { apps: snapshot(app(GAME, { installed_at: at(30 * MIN) })) });
  // The phone could not read the time this once.
  const unknown = await apply(id, at(2 * HOUR), { apps: snapshot(GAME) });
  assertEquals(unknown.notification_ids, []);
  const stored = (await getApps(id)).find((a) => a.package === GAME)!;
  assertEquals(Date.parse(stored.installed_at), Date.parse(at(30 * MIN)));
  // So a reinstall soon after is still told from an update, and announced.
  const again = await apply(id, at(3 * HOUR), {
    apps: snapshot(app(GAME, { installed_at: at(2 * HOUR + 30 * MIN) })),
  });
  assertEquals(again.notification_ids.length, 1);
  assertEquals(await announced(id), [GAME, GAME]);
});

it("one of her apps installed again is not announced", async () => {
  const id = await withBaseline(app(GAME, { installed_at: at(-DAY) }));
  await setMark(id, GAME, "silent");
  const again = await apply(id, at(HOUR), {
    apps: snapshot(app(GAME, { installed_at: at(30 * MIN) })),
  });
  assertEquals(again.notification_ids, []);
});

it("with no install time, an app back within a day is not announced again", async () => {
  const id = await withBaseline();
  await apply(id, at(HOUR), { apps: snapshot(GAME) });
  // Missing once, as happens when the list is built while the app is being updated.
  await apply(id, at(2 * HOUR), { apps: snapshot() });
  const back = await apply(id, at(2 * HOUR + DAY), { apps: snapshot(GAME) });
  assertEquals(back.notification_ids, []);
  assertEquals(await announced(id), [GAME]);
  // It is on the phone and unmarked, so it is still a stray; it was just not announced twice.
  assertEquals(await strays(id), [GAME]);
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
  await freshDevice();
  const res = await admin.rpc("curation_apply", {
    p_device_id: crypto.randomUUID(), p_now: at(), p_curation: {},
  });
  assert(res.error);
});
