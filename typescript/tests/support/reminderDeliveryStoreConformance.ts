import type { ReminderDeliveryRecord } from "../../src/reminders/reminderDelivery.js";
import type { ReminderDeliveryStore } from "../../src/reminders/reminderDeliveryStore.js";

/**
 * One contract, run against every ReminderDeliveryStore (JSON under node:test,
 * Convex under convex-test), so both providers keep the same invariants.
 * Uses plain throws so it runs in either test runner.
 */

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Reminder delivery store conformance: ${message}`);
}

async function rejects(promise: Promise<unknown>, pattern: RegExp, message: string) {
  try {
    await promise;
  } catch (error: unknown) {
    check(pattern.test(error instanceof Error ? error.message : String(error)), message);
    return;
  }
  throw new Error(`Reminder delivery store conformance: ${message} (did not reject)`);
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    entry && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)))
      : entry,
  );
}

export function sampleDeliveryRecord(
  overrides: Partial<ReminderDeliveryRecord> = {},
): ReminderDeliveryRecord {
  return {
    deliveryId: "d-1",
    reminderId: "r-1",
    dueAt: 1_000_000,
    priority: "normal",
    status: "sending",
    sendReason: "first",
    attempts: 1,
    sends: 0,
    ackRetries: 0,
    late: false,
    leaseOwner: "worker-a",
    leaseUntil: 1_120_000,
    createdAt: 1_000_000,
    updatedAt: 1_000_000,
    version: 1,
    events: [{ at: 1_000_000, kind: "claimed", detail: "first" }],
    ...overrides,
  };
}

/**
 * `makeStores(count)` returns `count` handles on ONE empty backing store (for
 * JSON: separate instances on the same file, as separate processes would be).
 */
export async function runReminderDeliveryStoreConformance(
  makeStores: (count: number) => Promise<ReminderDeliveryStore[]>,
): Promise<void> {
  const [store] = await makeStores(1);
  check((await store.list()).length === 0, "a new store is empty");
  check((await store.getTrackingSince()) === null, "a new store has no tracking start");
  check((await store.initTrackingSince(500)) === 500, "tracking start is set");
  check((await store.initTrackingSince(900)) === 500, "tracking start is set only once");
  check((await store.getTrackingSince()) === 500, "tracking start reads back");

  const first = sampleDeliveryRecord();
  check(await store.put(first, 0), "a new occurrence is written at version 1");
  check(!(await store.put(first, 0)), "a second create of the same occurrence loses");

  const sent = sampleDeliveryRecord({
    status: "sent",
    sends: 1,
    ackState: "pending",
    firstSentAt: 1_000_500,
    lastSentAt: 1_000_500,
    version: 2,
    events: [...first.events, { at: 1_000_500, kind: "sent", detail: "first" }],
  });
  delete sent.leaseOwner;
  delete sent.leaseUntil;
  delete sent.sendReason;
  check(await store.put(sent, 1), "an update at the stored version wins");
  check(!(await store.put({ ...sent }, 1)), "a stale update loses");

  const [stored] = await store.list();
  check(canonical(stored) === canonical(sent), "every field round-trips");

  check(
    canonical(await store.getByDeliveryId("d-1")) === canonical(sent),
    "a record is found by its delivery id",
  );
  check((await store.getByDeliveryId("missing")) === null, "an unknown delivery id is null");
  check(
    (await store.list({ dueAtOrAfter: sent.dueAt + 1 })).length === 0 &&
      (await store.list({ dueAtOrAfter: sent.dueAt })).length === 1,
    "a windowed list returns only occurrences due in the window",
  );

  await rejects(
    store.put(sampleDeliveryRecord({ deliveryId: "d-other", version: 3 }), 2),
    /cannot change/,
    "an occurrence keeps its delivery id",
  );
  await rejects(
    store.put(sampleDeliveryRecord({ reminderId: "r-2" }), 0),
    /already used/,
    "a delivery id belongs to one occurrence",
  );
  await rejects(
    store.put(sampleDeliveryRecord({ reminderId: "r-3", deliveryId: "d-3", version: 5 }), 0),
    /expected version plus one/,
    "the new version must follow the expected one",
  );

  // Two workers racing for the same new occurrence: exactly one wins.
  const [a, b] = await makeStores(2);
  const race = await Promise.all([
    a.put(sampleDeliveryRecord({ reminderId: "race", deliveryId: "race-a" }), 0),
    b.put(sampleDeliveryRecord({ reminderId: "race", deliveryId: "race-b" }), 0),
  ]);
  check(race.filter(Boolean).length === 1, "exactly one racing worker wins the occurrence");
  const raced = (await a.list()).filter((record) => record.reminderId === "race");
  check(raced.length === 1, "the race leaves one record");
}
