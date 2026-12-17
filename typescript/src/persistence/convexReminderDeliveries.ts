import { ConvexHttpClient } from "convex/browser";

import { api } from "../../convex/_generated/api.js";
import {
  parseReminderDeliveryRecord,
  type ReminderDeliveryRecord,
} from "../reminders/reminderDelivery.js";
import {
  assertPutVersion,
  type ReminderDeliveryListOptions,
  type ReminderDeliveryStore,
} from "../reminders/reminderDeliveryStore.js";
import type { ConvexClientLike } from "./convexPersistence.js";

export const reminderDeliveryFunctions = api.reminderDeliveries;

const PAGE_SIZE = 200;

/**
 * Convex-backed reminder delivery records (PERSISTENCE_PROVIDER=convex).
 * Owner-scoped and authenticated by the shared service token. The
 * compare-and-set runs inside one Convex mutation, so concurrent workers on
 * different machines still cannot both claim an occurrence.
 */
export class ConvexReminderDeliveryStore implements ReminderDeliveryStore {
  private readonly client: ConvexClientLike;
  private readonly serviceToken: string;

  constructor(client?: ConvexClientLike, serviceToken = process.env.JARVIS_SERVICE_TOKEN) {
    if (!serviceToken) {
      throw new Error(
        "PERSISTENCE_PROVIDER=convex requires JARVIS_SERVICE_TOKEN. The deployment URL is not authentication.",
      );
    }
    this.serviceToken = serviceToken;
    if (client) {
      this.client = client;
      return;
    }
    const convexUrl = process.env.CONVEX_URL;
    if (!convexUrl) {
      throw new Error(
        "PERSISTENCE_PROVIDER=convex requires CONVEX_URL to be set in the environment.",
      );
    }
    this.client = new ConvexHttpClient(convexUrl);
  }

  async list(options?: ReminderDeliveryListOptions): Promise<ReminderDeliveryRecord[]> {
    const records: ReminderDeliveryRecord[] = [];
    let cursor: string | null = null;
    for (;;) {
      const page = (await this.client.query(reminderDeliveryFunctions.listPage, {
        serviceToken: this.serviceToken,
        paginationOpts: { numItems: PAGE_SIZE, cursor },
        ...(options?.dueAtOrAfter === undefined ? {} : { dueAtOrAfter: options.dueAtOrAfter }),
      })) as { page: unknown[]; isDone: boolean; continueCursor: string };
      for (const row of page.page) records.push(parseReminderDeliveryRecord(row));
      if (page.isDone) return records;
      cursor = page.continueCursor;
    }
  }

  async getByDeliveryId(deliveryId: string): Promise<ReminderDeliveryRecord | null> {
    const row = await this.client.query(reminderDeliveryFunctions.getByDeliveryId, {
      serviceToken: this.serviceToken,
      deliveryId,
    });
    return row === null ? null : parseReminderDeliveryRecord(row);
  }

  async put(record: ReminderDeliveryRecord, expectedVersion: number): Promise<boolean> {
    assertPutVersion(record, expectedVersion);
    return this.client.mutation(reminderDeliveryFunctions.put, {
      serviceToken: this.serviceToken,
      record: parseReminderDeliveryRecord(record),
      expectedVersion,
    });
  }

  async getTrackingSince(): Promise<number | null> {
    return this.client.query(reminderDeliveryFunctions.getTrackingSince, {
      serviceToken: this.serviceToken,
    });
  }

  async initTrackingSince(at: number): Promise<number> {
    return this.client.mutation(reminderDeliveryFunctions.initTrackingSince, {
      serviceToken: this.serviceToken,
      at,
    });
  }
}
