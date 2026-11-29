import { assertEquals } from "jsr:@std/assert@1";
import { admin, createTestDevice, DAY, it, must, resetDb } from "./helpers.ts";
import { at, getApps } from "./curation_helpers.ts";

// at(0) is 2026-11-09T12:00:00Z; 30 days before it is 2026-10-10.

async function arrange(): Promise<string> {
  await resetDb();
  return await createTestDevice();
}

async function purge(now: string = at()) {
  return must(await admin.rpc("purge_curation", { p_now: now })) as {
    notification_counts: number; apps: number;
  };
}

it("removes counts for days more than 30 days back", async () => {
  const id = await arrange();
  const row = (day: string) => ({ device_id: id, package: "com.example.game", day, count: 1 });
  must(
    await admin.from("notification_counts")
      .insert([row("2026-10-09"), row("2026-10-10"), row("2026-11-09")]).select("day"),
  );
  assertEquals((await purge()).notification_counts, 1);
  const days = must(
    await admin.from("notification_counts").select("day").eq("device_id", id).order("day"),
  ) as { day: string }[];
  assertEquals(days.map((d) => d.day), ["2026-10-10", "2026-11-09"]);
});

it("removes apps that left the phone more than 30 days ago, and keeps the rest", async () => {
  const id = await arrange();
  const row = (pkg: string, removedAt: string | null) => ({
    device_id: id, package: pkg, label: pkg, system: false, mark: "silent",
    first_seen_at: at(-60 * DAY), last_seen_at: at(-60 * DAY), removed_at: removedAt,
  });
  must(
    await admin.from("apps").insert([
      row("com.example.longgone", at(-30 * DAY - 1000)),
      row("com.example.justgone", at(-30 * DAY)),
      row("com.example.here", null),
    ]).select("package"),
  );
  assertEquals((await purge()).apps, 1);
  assertEquals((await getApps(id)).map((a) => a.package), ["com.example.here", "com.example.justgone"]);
});

it("does nothing on an empty database", async () => {
  await arrange();
  assertEquals(await purge(), { notification_counts: 0, apps: 0 });
});
