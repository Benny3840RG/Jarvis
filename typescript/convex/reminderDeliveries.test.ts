import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import schema from "./schema.js";
import { modules } from "./test.setup.js";
import { api } from "./_generated/api.js";
import { ConvexReminderDeliveryStore } from "../src/persistence/convexReminderDeliveries.js";
import type { ConvexClientLike } from "../src/persistence/convexPersistence.js";
import {
  ReminderAlertRuntime,
  type ReminderNotification,
} from "../src/reminders/reminderAlertRuntime.js";
import {
  runReminderDeliveryStoreConformance,
  sampleDeliveryRecord,
} from "../tests/support/reminderDeliveryStoreConformance.js";

const SERVICE_TOKEN = "reminder-delivery-test-service-token-000000";

type Harness = ReturnType<typeof convexTest>;

function clientFor(t: Harness): ConvexClientLike {
  return {
    query: (reference: unknown, args?: Record<string, unknown>) =>
      (t as { query: (r: unknown, a?: unknown) => Promise<unknown> }).query(reference, args),
    mutation: (reference: unknown, args?: Record<string, unknown>) =>
      (t as { mutation: (r: unknown, a?: unknown) => Promise<unknown> }).mutation(reference, args),
  } as unknown as ConvexClientLike;
}

beforeEach(() => {
  vi.stubEnv("JARVIS_SERVICE_TOKEN", SERVICE_TOKEN);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Convex reminder delivery store", () => {
  it("meets the shared delivery store contract", async () => {
    await runReminderDeliveryStoreConformance(async (count) => {
      const t = convexTest(schema, modules);
      return Array.from(
        { length: count },
        () => new ConvexReminderDeliveryStore(clientFor(t), SERVICE_TOKEN),
      );
    });
  });

  it("refuses callers without the service token", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(api.reminderDeliveries.put, {
        serviceToken: "wrong-token-wrong-token-wrong-token-00",
        record: sampleDeliveryRecord(),
        expectedVersion: 0,
      }),
    ).rejects.toThrow(/Unauthorized/);
    await expect(
      t.query(api.reminderDeliveries.getTrackingSince, {
        serviceToken: "wrong-token-wrong-token-wrong-token-00",
      }),
    ).rejects.toThrow(/Unauthorized/);
  });

  it("pages through more records than one page holds", async () => {
    const t = convexTest(schema, modules);
    const store = new ConvexReminderDeliveryStore(clientFor(t), SERVICE_TOKEN);
    for (let i = 0; i < 205; i += 1) {
      await store.put(
        sampleDeliveryRecord({ reminderId: `r-${i}`, deliveryId: `d-${i}`, dueAt: i }),
        0,
      );
    }
    expect((await store.list()).length).toBe(205);
    expect((await store.list({ dueAtOrAfter: 200 })).length).toBe(5);
  });

  it("keeps reminder priority and delivery mechanism through create, update and restore", async () => {
    const t = convexTest(schema, modules);
    const created = await t.mutation(api.reminders.create, {
      serviceToken: SERVICE_TOKEN,
      title: "Pilot",
      dueRaw: "5pm",
      dueAt: 1,
      dueTimezone: "Australia/Melbourne",
      priority: "important",
      deliveryMechanism: "apple-reminders",
    });
    expect(created.priority).toBe("important");
    expect(created.deliveryMechanism).toBe("apple-reminders");
    const updated = await t.mutation(api.reminders.update, {
      serviceToken: SERVICE_TOKEN,
      id: created._id,
      clearDue: true,
    });
    expect(updated?.priority).toBe("important");
    expect(updated?.deliveryMechanism).toBe("apple-reminders");

    const defaults = await t.mutation(api.reminders.create, {
      serviceToken: SERVICE_TOKEN,
      title: "Plain",
      priority: "normal",
      deliveryMechanism: "server",
    });
    expect(defaults.priority).toBeUndefined();
    expect(defaults.deliveryMechanism).toBeUndefined();

    const target = convexTest(schema, modules);
    const restored = await target.mutation(api.assistantState.restoreEmpty, {
      serviceToken: SERVICE_TOKEN,
      state: {},
      tasks: [],
      reminders: [
        {
          sourceId: "old-id",
          title: "Pilot",
          priority: "important",
          deliveryMechanism: "apple-reminders",
          createdAt: 1,
        },
      ],
    });
    expect(restored.reminders[0]?.priority).toBe("important");
    expect(restored.reminders[0]?.deliveryMechanism).toBe("apple-reminders");
  });

  it("lets one of two workers send, and recovers an interrupted send with the same id", async () => {
    const t = convexTest(schema, modules);
    const due = 1_000_000;
    const sent: ReminderNotification[] = [];
    let now = due + 1_000;
    let crash = true;
    const reminders = async () => [
      { id: "r", title: "secret", dueRaw: "x", dueAt: due, dueTimezone: "UTC", createdAt: 0 },
    ];
    const runtimeFor = (workerId: string) => {
      const store = new ConvexReminderDeliveryStore(clientFor(t), SERVICE_TOKEN);
      return new ReminderAlertRuntime({
        listReminders: reminders,
        store: {
          list: (options) => store.list(options),
          getByDeliveryId: (id) => store.getByDeliveryId(id),
          getTrackingSince: () => store.getTrackingSince(),
          initTrackingSince: (at) => store.initTrackingSince(at),
          async put(record, expected) {
            if (crash && record.status === "sent") throw new Error("killed");
            return store.put(record, expected);
          },
        },
        sink: { name: "test", deliver: async (n) => void sent.push(n) },
        now: () => now,
        workerId,
        onError: () => undefined,
      });
    };
    await new ConvexReminderDeliveryStore(clientFor(t), SERVICE_TOKEN).initTrackingSince(0);
    const results = await Promise.allSettled([runtimeFor("a").tick(), runtimeFor("b").tick()]);
    expect(sent.length).toBe(1);
    expect(results.filter((r) => r.status === "rejected").length).toBe(1);

    crash = false;
    now += 3 * 60_000;
    await runtimeFor("c").tick();
    expect(sent.length).toBe(2);
    expect(sent[1]?.deliveryId).toBe(sent[0]?.deliveryId);
    const [record] = await new ConvexReminderDeliveryStore(clientFor(t), SERVICE_TOKEN).list();
    expect(record?.status).toBe("sent");
    expect(record?.events.some((e) => e.detail === "interrupted")).toBe(true);
  });
});
