import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  exportBackup,
  parseBackup,
  restoreBackupIntoEmptyProvider,
  verifyBackupRestore,
  type BackupArchive,
  type BackupMemoryStores,
} from "../src/backup/backup.js";
import { InMemoryAssetStore } from "../src/assets/inMemoryAssetStore.js";
import { InMemoryBuildLogStore } from "../src/buildLog/inMemoryBuildLogStore.js";
import { InMemoryBuildStore } from "../src/builds/inMemoryBuildStore.js";
import { JSONPersistence } from "../src/persistence/jsonPersistence.js";
import { InMemoryPreferenceStore } from "../src/preferences/inMemoryPreferenceStore.js";
import {
  ReminderAlertRuntime,
  acknowledgeReminderDelivery,
  type ReminderNotification,
} from "../src/reminders/reminderAlertRuntime.js";
import {
  InMemoryReminderDeliveryStore,
  JsonReminderDeliveryStore,
} from "../src/reminders/reminderDeliveryStore.js";
import { InMemoryUpgradeStore } from "../src/upgrades/inMemoryUpgradeStore.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = Date.UTC(2026, 11, 17, 6, 0, 0);
const TZ = "Australia/Melbourne";

function memoryStores(): BackupMemoryStores {
  return {
    builds: new InMemoryBuildStore(),
    buildLogs: new InMemoryBuildLogStore(),
    upgrades: new InMemoryUpgradeStore(),
    assets: new InMemoryAssetStore(),
    preferences: new InMemoryPreferenceStore(),
  };
}

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "jarvis-delivery-backup-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

function runtimeFor(
  persistence: JSONPersistence,
  store: JsonReminderDeliveryStore,
  sent: ReminderNotification[],
  now: () => number,
) {
  return new ReminderAlertRuntime({
    listReminders: () => persistence.listReminders(),
    store,
    sink: { name: "test", deliver: async (n) => void sent.push(n) },
    now,
    workerId: "restored-worker",
    onError: () => undefined,
  });
}

/** A source Jarvis with one delivered, one interrupted and one future reminder. */
async function sourceArchive(): Promise<{
  archive: BackupArchive;
  sentBefore: ReminderNotification[];
}> {
  const persistence = new JSONPersistence(path.join(dir, "source-state.json"));
  const store = new JsonReminderDeliveryStore(path.join(dir, "source-deliveries.json"));
  await store.initTrackingSince(T0 - 24 * HOUR);
  await persistence.addReminder("Delivered", { raw: "5pm", at: T0, timezone: TZ });
  await persistence.addReminder(
    "Interrupted",
    { raw: "5:01pm", at: T0 + MINUTE, timezone: TZ },
    undefined,
    { priority: "important" },
  );
  await persistence.addReminder("Tomorrow", {
    raw: "tomorrow 5pm",
    at: T0 + 24 * HOUR,
    timezone: TZ,
  });
  await persistence.addReminder(
    "Phone only",
    { raw: "6pm", at: T0 + HOUR, timezone: TZ },
    undefined,
    { deliveryMechanism: "apple-reminders" },
  );

  let now = T0 + 10_000;
  const sentBefore: ReminderNotification[] = [];
  await runtimeFor(persistence, store, sentBefore, () => now).tick();
  // The "Interrupted" occurrence crashes after its send, before it is recorded.
  now = T0 + MINUTE + 10_000;
  const crashing = new ReminderAlertRuntime({
    listReminders: () => persistence.listReminders(),
    store: {
      list: (o) => store.list(o),
      getByDeliveryId: (id) => store.getByDeliveryId(id),
      getTrackingSince: () => store.getTrackingSince(),
      initTrackingSince: (at) => store.initTrackingSince(at),
      async put(record, expected) {
        if (record.status === "sent") throw new Error("killed");
        return store.put(record, expected);
      },
    },
    sink: { name: "test", deliver: async (n) => void sentBefore.push(n) },
    now: () => now,
    workerId: "source-worker",
    onError: () => undefined,
  });
  await crashing.tick().catch(() => undefined);
  assert.equal(sentBefore.length, 2);

  const archive = await exportBackup(
    persistence,
    () => new Date(T0 + 2 * MINUTE),
    memoryStores(),
    store,
  );
  return { archive, sentBefore };
}

describe("backup and restore of reminder delivery state (test 7)", () => {
  it("keeps pending reminders, never replays delivered ones and keeps every delivery id", async () => {
    const { archive, sentBefore } = await sourceArchive();
    assert.equal(archive.reminderDeliveries?.length, 2);
    assert.equal(archive.reminderDeliveryTrackingSince, T0 - 24 * HOUR);

    const persistence = new JSONPersistence(path.join(dir, "restored-state.json"));
    const store = new JsonReminderDeliveryStore(path.join(dir, "restored-deliveries.json"));
    const result = await restoreBackupIntoEmptyProvider(
      persistence,
      archive,
      memoryStores(),
      store,
    );
    assert.equal(result.reminderCount, 4);
    assert.equal(result.reminderDeliveryCount, 2);

    const reminders = await persistence.listReminders();
    const byTitle = new Map(reminders.map((r) => [r.title, r]));
    assert.equal(byTitle.get("Tomorrow")?.dueAt, T0 + 24 * HOUR, "pending reminder intact");
    assert.equal(byTitle.get("Interrupted")?.priority, "important");
    assert.equal(byTitle.get("Phone only")?.deliveryMechanism, "apple-reminders");

    // The restored Jarvis starts ten minutes after the backup.
    let now = T0 + 12 * MINUTE;
    const sentAfter: ReminderNotification[] = [];
    const runtime = runtimeFor(persistence, store, sentAfter, () => now);
    await runtime.tick();
    // Delivered: not replayed. Interrupted: resumed with its original id. Phone only: never.
    assert.equal(sentAfter.length, 1);
    assert.equal(sentAfter[0]?.deliveryId, sentBefore[1]?.deliveryId);
    assert.equal(sentAfter[0]?.repeat, true);

    // Benny taps OK on the resumed one; tomorrow's reminder still arrives, once.
    await acknowledgeReminderDelivery(store, sentAfter[0]?.deliveryId as string, now);
    now = T0 + 24 * HOUR + 30_000;
    await runtime.tick();
    await runtime.tick();
    assert.equal(sentAfter.length, 2);
    assert.equal(sentAfter[1]?.late, false);

    const records = await store.list();
    const delivered = records.find((r) => r.deliveryId === sentBefore[0]?.deliveryId);
    assert.equal(delivered?.reminderId, byTitle.get("Delivered")?.id, "reminder id remapped");
    assert.equal(delivered?.sends, 1);
    assert.ok(delivered?.events.some((e) => e.kind === "restored"));
  });

  it("verifies an archive with delivery records in isolated storage", async () => {
    const { archive } = await sourceArchive();
    const result = await verifyBackupRestore(archive);
    assert.equal(result.reminderDeliveryCount, 2);
  });

  it("restores an archive made before delivery tracking without replaying anything due before it", async () => {
    const persistence = new JSONPersistence(path.join(dir, "old-state.json"));
    await persistence.addReminder("Before backup", { raw: "4pm", at: T0 - HOUR, timezone: TZ });
    await persistence.addReminder("After backup", { raw: "6pm", at: T0 + HOUR, timezone: TZ });
    const old = await exportBackup(persistence, () => new Date(T0), memoryStores());
    assert.equal(old.reminderDeliveries, undefined);
    // Old archives on disk have no delivery fields at all.
    const raw = JSON.parse(JSON.stringify(old)) as Record<string, unknown>;
    delete raw.reminderDeliveries;
    delete raw.reminderDeliveryTrackingSince;
    const archive = parseBackup(raw);

    const target = new JSONPersistence(path.join(dir, "old-restored.json"));
    const store = new JsonReminderDeliveryStore(path.join(dir, "old-deliveries.json"));
    await restoreBackupIntoEmptyProvider(target, archive, memoryStores(), store);
    assert.equal(await store.getTrackingSince(), T0);

    const sent: ReminderNotification[] = [];
    await runtimeFor(target, store, sent, () => T0 + 2 * HOUR).tick();
    assert.equal(sent.length, 1, "only the reminder due after the backup is sent");
    assert.equal(sent[0]?.late, true);
    const expired = (await store.list()).find((r) => r.status === "expired");
    assert.equal(expired?.events[0]?.detail, "due-before-tracking");
  });

  it("refuses to restore delivery records with nowhere to put them, or into a used store", async () => {
    const { archive } = await sourceArchive();
    await assert.rejects(
      restoreBackupIntoEmptyProvider(
        new JSONPersistence(path.join(dir, "a.json")),
        archive,
        memoryStores(),
      ),
      /delivery store/,
    );
    const used = new InMemoryReminderDeliveryStore();
    await used.initTrackingSince(1);
    await assert.rejects(
      restoreBackupIntoEmptyProvider(
        new JSONPersistence(path.join(dir, "b.json")),
        archive,
        memoryStores(),
        used,
      ),
      /not empty/,
    );
    // Nothing was restored into the reminder store either.
    assert.deepEqual(await new JSONPersistence(path.join(dir, "b.json")).listReminders(), []);
  });

  it("rejects corrupt delivery data in an archive", async () => {
    const { archive } = await sourceArchive();
    const raw = JSON.parse(JSON.stringify(archive)) as Record<string, unknown>;
    (raw.reminderDeliveries as Array<Record<string, unknown>>)[0]!.status = "maybe";
    assert.throws(() => parseBackup(raw), /status/);
    const duplicated = JSON.parse(JSON.stringify(archive)) as { reminderDeliveries: unknown[] };
    duplicated.reminderDeliveries.push(duplicated.reminderDeliveries[0]);
    assert.throws(() => parseBackup(duplicated), /duplicated/);
  });
});
