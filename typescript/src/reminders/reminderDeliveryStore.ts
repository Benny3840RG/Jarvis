import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";

import { writePrivateJsonFile } from "../persistence/atomicJsonFile.js";
import { jarvisDataFile } from "../persistence/jarvisDataPaths.js";
import { JsonFileLock } from "../persistence/jsonFileLock.js";
import type { PersistenceWarning } from "../persistence/types.js";
import {
  cloneReminderDeliveryRecord,
  parseReminderDeliveryRecord,
  recordKey,
  type ReminderDeliveryRecord,
} from "./reminderDelivery.js";

/**
 * Durable reminder delivery records. Both implementations (JSON here, Convex in
 * `src/persistence/convexReminderDeliveries.ts`) offer the same small contract
 * so the delivery policy behaves identically on either provider:
 *
 * - `put` is a compare-and-set on the record's `version`. It writes only if the
 *   stored version for that reminder occurrence equals `expectedVersion`
 *   (0 = no record yet) and the new record's version is `expectedVersion + 1`.
 *   Two workers racing for the same occurrence: exactly one wins.
 * - A `deliveryId` belongs to one occurrence for ever; reusing it for another
 *   occurrence is refused.
 * - `trackingSince` is set once. Occurrences due before it are never replayed.
 */
export type ReminderDeliveryListOptions = Readonly<{
  /** Only occurrences due at or after this time. Omit for every record (backup). */
  dueAtOrAfter?: number;
}>;

export interface ReminderDeliveryStore {
  list(options?: ReminderDeliveryListOptions): Promise<ReminderDeliveryRecord[]>;
  getByDeliveryId(deliveryId: string): Promise<ReminderDeliveryRecord | null>;
  put(record: ReminderDeliveryRecord, expectedVersion: number): Promise<boolean>;
  getTrackingSince(): Promise<number | null>;
  /** Sets the tracking start if none is stored; returns the stored value either way. */
  initTrackingSince(at: number): Promise<number>;
}

export function assertPutVersion(record: ReminderDeliveryRecord, expectedVersion: number): void {
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
    throw new Error("Reminder delivery expected version must be a whole number from 0.");
  }
  if (record.version !== expectedVersion + 1) {
    throw new Error("Reminder delivery record version must be the expected version plus one.");
  }
}

function inWindow(record: ReminderDeliveryRecord, options?: ReminderDeliveryListOptions): boolean {
  return options?.dueAtOrAfter === undefined || record.dueAt >= options.dueAtOrAfter;
}

const DOCUMENT_VERSION = 1;
const DEFAULT_LOCK_TIMEOUT_MS = 2_000;

type DeliveryDocument = {
  version: typeof DOCUMENT_VERSION;
  trackingSince?: number;
  records: ReminderDeliveryRecord[];
};

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

function parseDocument(value: unknown): DeliveryDocument {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Reminder delivery file must be an object.");
  }
  const document = value as Record<string, unknown>;
  if (document.version !== DOCUMENT_VERSION) {
    throw new Error(`Unsupported reminder delivery file version: ${String(document.version)}.`);
  }
  if (
    document.trackingSince !== undefined &&
    (typeof document.trackingSince !== "number" || !Number.isFinite(document.trackingSince))
  ) {
    throw new Error("Reminder delivery file has an invalid trackingSince.");
  }
  if (!Array.isArray(document.records)) {
    throw new Error("Reminder delivery file records must be an array.");
  }
  const records = document.records.map((entry, index) =>
    parseReminderDeliveryRecord(entry, `Reminder delivery record ${index}`),
  );
  const keys = new Set<string>();
  const ids = new Set<string>();
  for (const record of records) {
    if (keys.has(recordKey(record))) throw new Error("Duplicate reminder delivery occurrence.");
    if (ids.has(record.deliveryId)) throw new Error("Duplicate reminder delivery id.");
    keys.add(recordKey(record));
    ids.add(record.deliveryId);
  }
  return {
    version: DOCUMENT_VERSION,
    ...(document.trackingSince === undefined
      ? {}
      : { trackingSince: document.trackingSince as number }),
    records,
  };
}

/**
 * JSON delivery records in `data/jarvis-reminder-deliveries.json`, written
 * atomically with mode 0600 under the same `.lock` file protocol as the core
 * state file, so workers in separate processes cannot both win a `put`.
 *
 * A corrupt file is moved aside (`.corrupt-*`) and tracking restarts from
 * now: nothing due before the restart is replayed, and the warning says so.
 */
export class JsonReminderDeliveryStore implements ReminderDeliveryStore {
  private pending: Promise<void> = Promise.resolve();
  private readonly lock: JsonFileLock;

  constructor(
    private readonly filePath = jarvisDataFile("jarvis-reminder-deliveries.json"),
    private readonly warn: PersistenceWarning = (message) => console.warn(message),
    lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
    private readonly now: () => number = Date.now,
  ) {
    this.lock = new JsonFileLock(filePath, warn, lockTimeoutMs);
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation, operation);
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async read(): Promise<DeliveryDocument> {
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, "utf8");
    } catch (error: unknown) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return { version: DOCUMENT_VERSION, records: [] };
      }
      throw error;
    }
    try {
      return parseDocument(JSON.parse(raw) as unknown);
    } catch (error: unknown) {
      return this.lock.run(async () => {
        // Re-check under the lock: another process may have repaired it.
        try {
          return parseDocument(JSON.parse(await fs.readFile(this.filePath, "utf8")) as unknown);
        } catch {
          const suffix = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
          const corruptPath = `${this.filePath}.corrupt-${suffix}`;
          await fs.rename(this.filePath, corruptPath).catch(() => undefined);
          const restarted: DeliveryDocument = {
            version: DOCUMENT_VERSION,
            trackingSince: this.now(),
            records: [],
          };
          await writePrivateJsonFile(this.filePath, restarted);
          this.warn(
            `Reminder delivery records were unreadable and were moved to ${corruptPath}; tracking restarts now and nothing earlier is replayed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          return restarted;
        }
      }, "reminder delivery recovery");
    }
  }

  async list(options?: ReminderDeliveryListOptions): Promise<ReminderDeliveryRecord[]> {
    return this.enqueue(async () =>
      (await this.read()).records
        .filter((record) => inWindow(record, options))
        .map(cloneReminderDeliveryRecord),
    );
  }

  async getByDeliveryId(deliveryId: string): Promise<ReminderDeliveryRecord | null> {
    return this.enqueue(async () => {
      const found = (await this.read()).records.find((record) => record.deliveryId === deliveryId);
      return found ? cloneReminderDeliveryRecord(found) : null;
    });
  }

  async put(record: ReminderDeliveryRecord, expectedVersion: number): Promise<boolean> {
    assertPutVersion(record, expectedVersion);
    const next = parseReminderDeliveryRecord(record);
    return this.enqueue(() =>
      this.lock.run(async () => {
        const current = await this.read();
        const key = recordKey(next);
        const index = current.records.findIndex((entry) => recordKey(entry) === key);
        const storedVersion = index < 0 ? 0 : current.records[index].version;
        if (storedVersion !== expectedVersion) return false;
        if (index >= 0 && current.records[index].deliveryId !== next.deliveryId) {
          throw new Error("A reminder delivery id cannot change.");
        }
        const clash = current.records.find(
          (entry) => entry.deliveryId === next.deliveryId && recordKey(entry) !== key,
        );
        if (clash) throw new Error("Reminder delivery id is already used by another reminder.");
        const records =
          index < 0
            ? [...current.records, next]
            : current.records.map((entry, i) => (i === index ? next : entry));
        await writePrivateJsonFile(this.filePath, { ...current, records });
        return true;
      }, "reminder delivery write"),
    );
  }

  async getTrackingSince(): Promise<number | null> {
    return this.enqueue(async () => (await this.read()).trackingSince ?? null);
  }

  async initTrackingSince(at: number): Promise<number> {
    if (!Number.isFinite(at)) throw new Error("Reminder delivery tracking start must be finite.");
    return this.enqueue(() =>
      this.lock.run(async () => {
        const current = await this.read();
        if (current.trackingSince !== undefined) return current.trackingSince;
        await writePrivateJsonFile(this.filePath, { ...current, trackingSince: at });
        return at;
      }, "reminder delivery write"),
    );
  }
}

/** In-memory store for tests and preview runs. Same contract, no durability. */
export class InMemoryReminderDeliveryStore implements ReminderDeliveryStore {
  private records = new Map<string, ReminderDeliveryRecord>();
  private trackingSince: number | null = null;

  async list(options?: ReminderDeliveryListOptions): Promise<ReminderDeliveryRecord[]> {
    return [...this.records.values()]
      .filter((record) => inWindow(record, options))
      .map(cloneReminderDeliveryRecord);
  }

  async getByDeliveryId(deliveryId: string): Promise<ReminderDeliveryRecord | null> {
    const found = [...this.records.values()].find((record) => record.deliveryId === deliveryId);
    return found ? cloneReminderDeliveryRecord(found) : null;
  }

  async put(record: ReminderDeliveryRecord, expectedVersion: number): Promise<boolean> {
    assertPutVersion(record, expectedVersion);
    const next = parseReminderDeliveryRecord(record);
    const key = recordKey(next);
    const stored = this.records.get(key);
    if ((stored?.version ?? 0) !== expectedVersion) return false;
    if (stored && stored.deliveryId !== next.deliveryId) {
      throw new Error("A reminder delivery id cannot change.");
    }
    for (const [otherKey, other] of this.records) {
      if (other.deliveryId === next.deliveryId && otherKey !== key) {
        throw new Error("Reminder delivery id is already used by another reminder.");
      }
    }
    this.records.set(key, cloneReminderDeliveryRecord(next));
    return true;
  }

  async getTrackingSince(): Promise<number | null> {
    return this.trackingSince;
  }

  async initTrackingSince(at: number): Promise<number> {
    if (!Number.isFinite(at)) throw new Error("Reminder delivery tracking start must be finite.");
    this.trackingSince ??= at;
    return this.trackingSince;
  }
}
