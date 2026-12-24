import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { JSONPersistence } from "../src/persistence/jsonPersistence.js";
import { normalizeDocument } from "../src/persistence/document.js";
import type { Reminder } from "../src/persistence/types.js";
import {
  DEFAULT_REMINDER_DELIVERY_POLICY as POLICY,
  ReminderTransportError,
  decideReminderDelivery,
  parseReminderDeliveryRecord,
  reminderDeliveryFields,
  type ReminderDeliveryRecord,
} from "../src/reminders/reminderDelivery.js";
import {
  InMemoryReminderDeliveryStore,
  JsonReminderDeliveryStore,
  type ReminderDeliveryStore,
} from "../src/reminders/reminderDeliveryStore.js";
import {
  ReminderAlertRuntime,
  acknowledgeReminderDelivery,
  createNtfySink,
  genericReminderText,
  resolveReminderAlertConfig,
  type ReminderAlertSink,
  type ReminderDeliveryLogEntry,
  type ReminderNotification,
} from "../src/reminders/reminderAlertRuntime.js";
import {
  runReminderDeliveryStoreConformance,
  sampleDeliveryRecord,
} from "./support/reminderDeliveryStoreConformance.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = Date.UTC(2026, 11, 17, 6, 0, 0); // 5:00 pm Melbourne
const SECRET_TITLE = "Call Dr Patel about the biopsy";

function reminder(
  id: string,
  dueAt: number,
  extra: Partial<Reminder> = {},
): Reminder & { dueAt: number } {
  return {
    id,
    title: SECRET_TITLE,
    dueRaw: "x",
    dueAt,
    dueTimezone: "Australia/Melbourne",
    createdAt: T0 - 2 * HOUR,
    ...extra,
  };
}

class Clock {
  constructor(public now: number) {}
  advance(ms: number) {
    this.now += ms;
  }
}

/** Records every notification; can be told to fail the next N sends. */
class RecordingSink implements ReminderAlertSink {
  readonly name = "recording";
  readonly sent: ReminderNotification[] = [];
  failures: Error[] = [];
  async deliver(notification: ReminderNotification): Promise<void> {
    const failure = this.failures.shift();
    if (failure) throw failure;
    this.sent.push(notification);
  }
}

const transient = () => new ReminderTransportError("down", "transient", "network");
const permanent = () => new ReminderTransportError("bad", "permanent", "http-400");

function makeRuntime(
  store: ReminderDeliveryStore,
  reminders: () => readonly Reminder[],
  sink: ReminderAlertSink,
  clock: Clock,
  extra: { workerId?: string; log?: ReminderDeliveryLogEntry[] } = {},
) {
  let n = 0;
  return new ReminderAlertRuntime({
    listReminders: async () => reminders(),
    store,
    sink,
    now: () => clock.now,
    workerId: extra.workerId ?? "worker-a",
    newDeliveryId: () => `${extra.workerId ?? "worker-a"}-delivery-${(n += 1)}`,
    onError: () => undefined,
    onEvent: (entry) => extra.log?.push(entry),
  });
}

async function trackedStore(since = T0 - 24 * HOUR): Promise<InMemoryReminderDeliveryStore> {
  const store = new InMemoryReminderDeliveryStore();
  await store.initTrackingSince(since);
  return store;
}

async function only(store: ReminderDeliveryStore): Promise<ReminderDeliveryRecord> {
  const records = await store.list();
  assert.equal(records.length, 1);
  return records[0] as ReminderDeliveryRecord;
}

describe("decideReminderDelivery", () => {
  const due = reminder("r", T0);
  const base = sampleDeliveryRecord({ reminderId: "r", dueAt: T0 });

  it("sends an occurrence with no record, but never one due before tracking began or stale", () => {
    assert.deepEqual(decideReminderDelivery(due, undefined, T0, T0 - HOUR), {
      kind: "send",
      reason: "first",
    });
    assert.deepEqual(decideReminderDelivery(due, undefined, T0, T0 + 1), {
      kind: "expire",
      reason: "due-before-tracking",
    });
    assert.deepEqual(decideReminderDelivery(due, undefined, T0 + 25 * HOUR, 0), {
      kind: "expire",
      reason: "stale",
    });
  });

  it("leaves a send another worker holds, and resends one whose lease ran out", () => {
    const held = { ...base, status: "sending" as const, leaseUntil: T0 + MINUTE };
    assert.deepEqual(decideReminderDelivery(due, held, T0, 0), { kind: "none" });
    assert.deepEqual(decideReminderDelivery(due, held, T0 + 2 * MINUTE, 0), {
      kind: "send",
      reason: "interrupted",
    });
  });

  it("separates acknowledgement from delivery: normal never resends, important resends once", () => {
    const sent = {
      ...base,
      status: "sent" as const,
      ackState: "pending" as const,
      lastSentAt: T0,
    };
    assert.deepEqual(decideReminderDelivery(due, sent, T0 + 14 * MINUTE, 0), { kind: "none" });
    assert.deepEqual(decideReminderDelivery(due, sent, T0 + 15 * MINUTE, 0), {
      kind: "unconfirm",
    });
    const important = { ...sent, priority: "important" as const };
    assert.deepEqual(decideReminderDelivery(due, important, T0 + 15 * MINUTE, 0), {
      kind: "send",
      reason: "ack-retry",
    });
    assert.deepEqual(
      decideReminderDelivery(due, { ...important, ackRetries: 1 }, T0 + 15 * MINUTE, 0),
      { kind: "unconfirm" },
    );
    for (const ackState of ["acknowledged", "unconfirmed"] as const) {
      assert.deepEqual(decideReminderDelivery(due, { ...important, ackState }, T0 + 5 * HOUR, 0), {
        kind: "none",
      });
    }
  });
});

describe("ReminderAlertRuntime with durable delivery records", () => {
  it("sends a due reminder once, on time, with generic content and one stable id (tests 2, 3)", async () => {
    const store = await trackedStore();
    const sink = new RecordingSink();
    const clock = new Clock(T0 + 30_000);
    const runtime = makeRuntime(store, () => [reminder("r", T0)], sink, clock);
    assert.deepEqual((await runtime.tick()).sent, ["worker-a-delivery-1"]);
    clock.advance(MINUTE);
    assert.deepEqual((await runtime.tick()).sent, []);
    assert.equal(sink.sent.length, 1);
    assert.deepEqual(sink.sent[0], {
      deliveryId: "worker-a-delivery-1",
      priority: "normal",
      late: false,
      repeat: false,
    });
    const record = await only(store);
    assert.equal(record.status, "sent");
    assert.equal(record.ackState, "pending");
    assert.equal(record.late, false);
    assert.equal(record.sends, 1);
    assert.ok((record.firstSentAt as number) - T0 <= POLICY.onTimeMs);
  });

  it("does not resend after a restart: the record, not memory, remembers (test 3)", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jarvis-delivery-restart-"));
    try {
      const file = path.join(dir, "deliveries.json");
      const sink = new RecordingSink();
      const clock = new Clock(T0 + 10_000);
      const reminders = () => [reminder("r", T0)];
      await new JsonReminderDeliveryStore(file).initTrackingSince(T0 - HOUR);
      await makeRuntime(new JsonReminderDeliveryStore(file), reminders, sink, clock).tick();
      clock.advance(MINUTE);
      const restarted = makeRuntime(new JsonReminderDeliveryStore(file), reminders, sink, clock);
      assert.deepEqual((await restarted.tick()).sent, []);
      assert.equal(sink.sent.length, 1);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("delivers a reminder created before a reboot when it falls due after it (test 4)", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jarvis-delivery-reboot-"));
    try {
      const persistence = new JSONPersistence(path.join(dir, "state.json"));
      const file = path.join(dir, "deliveries.json");
      const clock = new Clock(T0 - HOUR);
      const sink = new RecordingSink();
      const created = await persistence.addReminder(
        "Pilot test",
        { raw: "in an hour", at: T0, timezone: "Australia/Melbourne" },
        undefined,
        { priority: "important" },
      );
      // First boot: nothing due yet.
      const before = makeRuntime(new JsonReminderDeliveryStore(file), () => [], sink, clock);
      await before.tick();
      // Reboot: a new process with new store handles reads the persisted reminder.
      clock.now = T0 + 20_000;
      const after = new ReminderAlertRuntime({
        listReminders: () => new JSONPersistence(path.join(dir, "state.json")).listReminders(),
        store: new JsonReminderDeliveryStore(file),
        sink,
        now: () => clock.now,
        workerId: "rebooted",
      });
      assert.equal((await after.tick()).sent.length, 1);
      assert.equal(sink.sent[0]?.priority, "important");
      const [record] = await new JsonReminderDeliveryStore(file).list();
      assert.equal(record?.reminderId, created.id);
      assert.equal(record?.late, false);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps retrying while the internet is down, sends once on reconnect and marks it late (test 5)", async () => {
    const store = await trackedStore();
    const sink = new RecordingSink();
    const clock = new Clock(T0);
    const log: ReminderDeliveryLogEntry[] = [];
    const runtime = makeRuntime(store, () => [reminder("r", T0)], sink, clock, { log });
    sink.failures = Array.from({ length: 30 }, transient);
    // Two hours offline, ticking every 30 seconds.
    for (let elapsed = 0; elapsed < 2 * HOUR; elapsed += 30_000) {
      clock.now = T0 + elapsed;
      await runtime.tick();
      if (sink.failures.length === 0) break;
    }
    sink.failures = [];
    clock.now = T0 + 2 * HOUR + 10 * MINUTE;
    await runtime.tick();
    assert.equal(sink.sent.length, 1, "sent exactly once on reconnect");
    assert.equal(sink.sent[0]?.late, true);
    const record = await only(store);
    assert.equal(record.status, "sent");
    assert.equal(record.late, true);
    assert.equal(record.sends, 1);
    assert.ok(record.attempts > 1);
    assert.ok(log.some((entry) => entry.kind === "send-failed" && entry.detail === "network"));
    // Bounded: retries back off to at most the cap, not every tick.
    assert.ok(record.attempts <= (2 * HOUR) / POLICY.retryBaseMs);
  });

  it("recovers a crash after send and before the record: resend reuses the id and is logged (test 6)", async () => {
    const inner = await trackedStore();
    let crashOnCompletion = true;
    const crashing: ReminderDeliveryStore = {
      list: (options) => inner.list(options),
      getByDeliveryId: (id) => inner.getByDeliveryId(id),
      getTrackingSince: () => inner.getTrackingSince(),
      initTrackingSince: (at) => inner.initTrackingSince(at),
      async put(record, expected) {
        if (crashOnCompletion && record.status === "sent") {
          throw new Error("process killed between send and record");
        }
        return inner.put(record, expected);
      },
    };
    const sink = new RecordingSink();
    const clock = new Clock(T0 + 5_000);
    const crashed = makeRuntime(crashing, () => [reminder("r", T0)], sink, clock);
    await assert.rejects(crashed.tick(), /process killed/);
    assert.equal(sink.sent.length, 1, "the notification left before the crash");
    assert.equal((await only(inner)).status, "sending");

    // Restart before the lease runs out: the occurrence is left alone.
    crashOnCompletion = false;
    const log: ReminderDeliveryLogEntry[] = [];
    const restarted = makeRuntime(inner, () => [reminder("r", T0)], sink, clock, {
      workerId: "worker-b",
      log,
    });
    clock.advance(30_000);
    assert.deepEqual((await restarted.tick()).sent, []);

    clock.advance(POLICY.leaseMs);
    assert.equal((await restarted.tick()).sent.length, 1);
    assert.equal(sink.sent.length, 2);
    assert.equal(sink.sent[1]?.deliveryId, sink.sent[0]?.deliveryId, "same delivery id");
    assert.equal(sink.sent[1]?.repeat, true);
    const record = await only(inner);
    assert.equal(record.status, "sent");
    assert.ok(record.events.some((e) => e.kind === "claimed" && e.detail === "interrupted"));
    assert.ok(log.some((e) => e.kind === "claimed" && e.detail === "interrupted"));
  });

  it("lets only one of two concurrent workers send an occurrence", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jarvis-delivery-race-"));
    try {
      const file = path.join(dir, "deliveries.json");
      await new JsonReminderDeliveryStore(file).initTrackingSince(T0 - HOUR);
      const sink = new RecordingSink();
      const clock = new Clock(T0 + 1_000);
      const reminders = () => [reminder("a", T0), reminder("b", T0 + 1)];
      const results = await Promise.all(
        ["w1", "w2", "w3"].map((workerId) =>
          makeRuntime(new JsonReminderDeliveryStore(file), reminders, sink, clock, {
            workerId,
          }).tick(),
        ),
      );
      assert.equal(sink.sent.length, 2, "each occurrence sent exactly once");
      assert.equal(results.flatMap((result) => result.sent).length, 2);
      assert.equal((await new JsonReminderDeliveryStore(file).list()).length, 2);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("gives up on a permanent transport error after a bounded number of attempts", async () => {
    const store = await trackedStore();
    const sink = new RecordingSink();
    sink.failures = Array.from({ length: 10 }, permanent);
    const clock = new Clock(T0);
    const runtime = makeRuntime(store, () => [reminder("r", T0)], sink, clock);
    for (let i = 0; i < 10; i += 1) {
      await runtime.tick();
      clock.advance(POLICY.retryMaxMs);
    }
    const record = await only(store);
    assert.equal(record.status, "failed");
    assert.equal(record.attempts, POLICY.maxPermanentAttempts);
    assert.equal(record.lastError, "http-400");
    assert.ok(record.events.some((e) => e.kind === "gave-up"));
  });

  it("gives up on transient errors once the occurrence is stale, without sending it", async () => {
    const store = await trackedStore();
    const sink = new RecordingSink();
    sink.failures = [transient()];
    const clock = new Clock(T0);
    const runtime = makeRuntime(store, () => [reminder("r", T0)], sink, clock);
    await runtime.tick();
    clock.advance(POLICY.staleAfterMs + MINUTE);
    await runtime.tick();
    assert.equal(sink.sent.length, 0);
    assert.equal((await only(store)).status, "failed");
  });

  it("never nags a normal reminder: no resend for a missing OK, recorded unconfirmed", async () => {
    const store = await trackedStore();
    const sink = new RecordingSink();
    const clock = new Clock(T0);
    const runtime = makeRuntime(store, () => [reminder("r", T0)], sink, clock);
    for (let elapsed = 0; elapsed <= 6 * HOUR; elapsed += 30_000) {
      clock.now = T0 + elapsed;
      await runtime.tick();
    }
    assert.equal(sink.sent.length, 1);
    assert.equal((await only(store)).ackState, "unconfirmed");
  });

  it("resends an important reminder once with the same id, then records it unconfirmed", async () => {
    const store = await trackedStore();
    const sink = new RecordingSink();
    const clock = new Clock(T0);
    const runtime = makeRuntime(
      store,
      () => [reminder("r", T0, { priority: "important" })],
      sink,
      clock,
    );
    for (let elapsed = 0; elapsed <= 6 * HOUR; elapsed += 30_000) {
      clock.now = T0 + elapsed;
      await runtime.tick();
    }
    assert.equal(sink.sent.length, 2);
    assert.equal(sink.sent[0]?.deliveryId, sink.sent[1]?.deliveryId);
    assert.equal(sink.sent[1]?.repeat, true);
    const record = await only(store);
    assert.equal(record.ackRetries, 1);
    assert.equal(record.ackState, "unconfirmed");
    assert.ok((record.lastSentAt as number) - (record.firstSentAt as number) >= 15 * MINUTE);
  });

  it("stops the acknowledgement retry once OK arrives, and accepts a late OK", async () => {
    const store = await trackedStore();
    const sink = new RecordingSink();
    const clock = new Clock(T0);
    const runtime = makeRuntime(
      store,
      () => [reminder("r", T0, { priority: "important" })],
      sink,
      clock,
    );
    await runtime.tick();
    const id = sink.sent[0]?.deliveryId as string;
    clock.advance(5 * MINUTE);
    const acked = await acknowledgeReminderDelivery(store, id, clock.now);
    assert.equal(acked?.ackState, "acknowledged");
    assert.equal(
      (await acknowledgeReminderDelivery(store, id, clock.now))?.version,
      acked?.version,
    );
    clock.advance(HOUR);
    await runtime.tick();
    assert.equal(sink.sent.length, 1);
    assert.equal(await acknowledgeReminderDelivery(store, "no-such-id", clock.now), null);

    const normal = await trackedStore();
    const normalSink = new RecordingSink();
    const normalRuntime = makeRuntime(normal, () => [reminder("n", T0)], normalSink, clock);
    clock.now = T0;
    await normalRuntime.tick();
    clock.advance(20 * MINUTE);
    await normalRuntime.tick();
    const late = await acknowledgeReminderDelivery(
      normal,
      normalSink.sent[0]?.deliveryId as string,
      clock.now,
    );
    assert.equal(late?.ackState, "acknowledged");
  });

  it("does not replay reminders that fell due before delivery tracking began (upgrade)", async () => {
    const store = new InMemoryReminderDeliveryStore();
    const sink = new RecordingSink();
    const clock = new Clock(T0);
    const runtime = makeRuntime(
      store,
      () => [reminder("old", T0 - 10 * MINUTE), reminder("now", T0)],
      sink,
      clock,
    );
    const result = await runtime.tick();
    assert.equal(result.expired.length, 1);
    assert.equal(sink.sent.length, 1);
    const records = await store.list();
    const old = records.find((r) => r.reminderId === "old");
    assert.equal(old?.status, "expired");
    assert.deepEqual(
      old?.events.map((e) => [e.kind, e.detail]),
      [["expired", "due-before-tracking"]],
    );
  });

  it("leaves Apple Reminders reminders entirely to the phone", async () => {
    const store = await trackedStore();
    const sink = new RecordingSink();
    const runtime = makeRuntime(
      store,
      () => [reminder("phone", T0, { deliveryMechanism: "apple-reminders" })],
      sink,
      new Clock(T0 + MINUTE),
    );
    await runtime.tick();
    assert.equal(sink.sent.length, 0);
    assert.equal((await store.list()).length, 0);
  });

  it("ignores occurrences older than the record window instead of rewriting them each tick", async () => {
    const store = await trackedStore(0);
    const sink = new RecordingSink();
    const clock = new Clock(T0);
    const ancient = reminder("ancient", T0 - 3 * 24 * HOUR);
    const runtime = makeRuntime(store, () => [ancient], sink, clock);
    const result = await runtime.tick();
    assert.deepEqual(result.expired, []);
    assert.equal((await store.list()).length, 0);
    assert.equal(sink.sent.length, 0);
  });

  it("gives a moved reminder a new occurrence and a new id", async () => {
    const store = await trackedStore();
    const sink = new RecordingSink();
    const clock = new Clock(T0);
    let current = reminder("r", T0);
    const runtime = makeRuntime(store, () => [current], sink, clock);
    await runtime.tick();
    current = reminder("r", T0 + HOUR);
    clock.now = T0 + HOUR;
    await runtime.tick();
    assert.equal(sink.sent.length, 2);
    assert.notEqual(sink.sent[0]?.deliveryId, sink.sent[1]?.deliveryId);
  });
});

describe("ntfy sink", () => {
  const notification: ReminderNotification = {
    deliveryId: "0f4c2a9e-1111-2222-3333-444455556666",
    priority: "important",
    late: false,
    repeat: false,
  };

  async function capture(config: Parameters<typeof createNtfySink>[0]) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const sink = createNtfySink(config, async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200 };
    });
    await sink.deliver(notification, new AbortController().signal);
    return calls[0] as { url: string; init: RequestInit };
  }

  it("sends only generic text and headers, with an OK action that carries no credential", async () => {
    const call = await capture({
      url: "https://ntfy.sh/jarvis-abc",
      token: "tk_secret_ntfy",
      ackBaseUrl: "https://jarvis.example.ts.net",
    });
    const headers = call.init.headers as Record<string, string>;
    assert.equal(call.init.body, "You have a reminder. Ref 0f4c2a9e.");
    assert.equal(headers.title, "Reminder");
    assert.equal(headers.priority, "high");
    assert.equal(headers.authorization, "Bearer tk_secret_ntfy");
    assert.equal(
      headers.actions,
      "http, OK, https://jarvis.example.ts.net/api/v1/reminder-deliveries/0f4c2a9e-1111-2222-3333-444455556666/acknowledge, method=POST, clear=true",
    );
    assert.ok(!headers.actions?.includes("tk_secret_ntfy"));
    assert.ok(!/authorization|bearer|token/i.test(headers.actions ?? ""));
    for (const value of [call.init.body as string, ...Object.values(headers)]) {
      assert.match(value, /^[\x20-\x7e]*$/);
      assert.ok(!value.includes("Patel"));
    }
    assert.deepEqual(Object.keys(headers).sort(), [
      "actions",
      "authorization",
      "content-type",
      "priority",
      "title",
    ]);
  });

  it("omits the OK action when no tailnet origin is configured", async () => {
    const call = await capture({ url: "https://ntfy.sh/t" });
    assert.equal((call.init.headers as Record<string, string>).actions, undefined);
  });

  it("marks late and repeat sends without adding content", () => {
    assert.equal(
      genericReminderText({ ...notification, late: true, repeat: true }),
      "You have a late reminder. (repeat) Ref 0f4c2a9e.",
    );
  });

  it("classifies failures: 5xx/429/network transient, other 4xx permanent", async () => {
    for (const [status, errorClass] of [
      [503, "transient"],
      [429, "transient"],
      [400, "permanent"],
      [403, "permanent"],
    ] as const) {
      const sink = createNtfySink({ url: "https://ntfy.sh/t" }, async () => ({
        ok: false,
        status,
      }));
      await assert.rejects(sink.deliver(notification, new AbortController().signal), (error) => {
        assert.ok(error instanceof ReminderTransportError);
        assert.equal(error.errorClass, errorClass);
        return true;
      });
    }
    const offline = createNtfySink({ url: "https://ntfy.sh/t" }, async () => {
      throw new TypeError("fetch failed");
    });
    await assert.rejects(offline.deliver(notification, new AbortController().signal), (error) => {
      assert.ok(error instanceof ReminderTransportError);
      assert.equal(error.errorClass, "transient");
      return true;
    });
  });

  it("accepts only a bare https tailnet origin for the OK action", () => {
    const base = { JARVIS_REMINDER_ALERT_NTFY_URL: "https://ntfy.sh/t" };
    const config = resolveReminderAlertConfig({
      ...base,
      JARVIS_REMINDER_ACK_BASE_URL: "https://jarvis.example.ts.net/",
    });
    assert.equal(config.enabled && config.ntfy.ackBaseUrl, "https://jarvis.example.ts.net");
    for (const bad of [
      "http://jarvis.example.ts.net",
      "https://user:pw@jarvis.example.ts.net",
      "https://jarvis.example.ts.net/hud",
      "https://jarvis.example.ts.net/?token=x",
    ]) {
      assert.throws(() =>
        resolveReminderAlertConfig({ ...base, JARVIS_REMINDER_ACK_BASE_URL: bad }),
      );
    }
  });
});

describe("reminder delivery stores", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "jarvis-delivery-store-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("JSON store meets the shared contract, across separate handles on one file", async () => {
    let n = 0;
    await runReminderDeliveryStoreConformance(async (count) => {
      const file = path.join(dir, `deliveries-${(n += 1)}.json`);
      return Array.from({ length: count }, () => new JsonReminderDeliveryStore(file));
    });
  });

  it("in-memory store meets the shared contract", async () => {
    await runReminderDeliveryStoreConformance(async (count) => {
      const store = new InMemoryReminderDeliveryStore();
      return Array.from({ length: count }, () => store);
    });
  });

  it("writes the JSON file privately", async () => {
    const file = path.join(dir, "deliveries.json");
    await new JsonReminderDeliveryStore(file).initTrackingSince(T0);
    if (process.platform !== "win32") {
      assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    }
  });

  it("quarantines a corrupt JSON file and restarts tracking so nothing earlier is replayed", async () => {
    const file = path.join(dir, "deliveries.json");
    await fs.writeFile(file, "{ not json");
    const warnings: string[] = [];
    const store = new JsonReminderDeliveryStore(
      file,
      (m) => warnings.push(m),
      2_000,
      () => T0,
    );
    assert.deepEqual(await store.list(), []);
    assert.equal(await store.getTrackingSince(), T0);
    assert.equal(warnings.length, 1);
    const leftovers = await fs.readdir(dir);
    assert.ok(leftovers.some((name) => name.startsWith("deliveries.json.corrupt-")));

    const sink = new RecordingSink();
    await makeRuntime(store, () => [reminder("before", T0 - MINUTE)], sink, new Clock(T0)).tick();
    assert.equal(sink.sent.length, 0);
  });

  it("rejects malformed records rather than guessing", () => {
    assert.throws(() => parseReminderDeliveryRecord({ ...sampleDeliveryRecord(), status: "x" }));
    assert.throws(() => parseReminderDeliveryRecord({ ...sampleDeliveryRecord(), extra: 1 }));
    assert.throws(() => parseReminderDeliveryRecord({ ...sampleDeliveryRecord(), version: 0 }));
    assert.throws(() =>
      parseReminderDeliveryRecord({
        ...sampleDeliveryRecord(),
        events: Array.from({ length: 33 }, () => ({ at: 1, kind: "sent" })),
      }),
    );
  });
});

describe("reminder priority and delivery mechanism", () => {
  it("defaults to normal and server, and stores only non-default choices", () => {
    assert.deepEqual(reminderDeliveryFields(undefined), {});
    assert.deepEqual(
      reminderDeliveryFields({ priority: "normal", deliveryMechanism: "server" }),
      {},
    );
    assert.deepEqual(
      reminderDeliveryFields({ priority: "important", deliveryMechanism: "apple-reminders" }),
      { priority: "important", deliveryMechanism: "apple-reminders" },
    );
    assert.throws(() => reminderDeliveryFields({ priority: "urgent" }), /priority/);
    assert.throws(() => reminderDeliveryFields({ deliveryMechanism: "sms" }), /deliveryMechanism/);
  });

  it("reads existing state files without the new fields (backward compatible)", () => {
    const document = normalizeDocument({
      version: 2,
      state: {},
      tasks: [],
      reminders: [{ id: "old", title: "Old", createdAt: 1 }],
    });
    assert.deepEqual(document.reminders[0], { id: "old", title: "Old", createdAt: 1 });
    assert.throws(() =>
      normalizeDocument({
        version: 2,
        state: {},
        tasks: [],
        reminders: [{ id: "x", title: "X", createdAt: 1, priority: "urgent" }],
      }),
    );
  });

  it("keeps priority and mechanism through JSON updates, clearing the due time and restore", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jarvis-reminder-fields-"));
    try {
      const persistence = new JSONPersistence(path.join(dir, "state.json"));
      const created = await persistence.addReminder(
        "Ring the vet",
        { raw: "tomorrow 9am", at: T0, timezone: "Australia/Melbourne" },
        undefined,
        { priority: "important", deliveryMechanism: "apple-reminders" },
      );
      assert.equal(created.priority, "important");
      assert.equal(created.deliveryMechanism, "apple-reminders");
      const renamed = await persistence.updateReminder(created.id, { title: "Ring the vet!" });
      assert.equal(renamed?.deliveryMechanism, "apple-reminders");
      const cleared = await persistence.updateReminder(created.id, { due: null });
      assert.equal(cleared?.priority, "important");
      assert.equal(cleared?.deliveryMechanism, "apple-reminders");
      const moved = await persistence.updateReminder(created.id, {
        due: { raw: "friday", at: T0 + HOUR, timezone: "Australia/Melbourne" },
      });
      assert.equal(moved?.priority, "important");

      const restoredInto = new JSONPersistence(path.join(dir, "restored.json"));
      const snapshot = await persistence.snapshot?.();
      const restored = await restoredInto.restoreSnapshotIntoEmpty?.(
        snapshot as NonNullable<typeof snapshot>,
      );
      assert.equal(restored?.snapshot.reminders[0]?.deliveryMechanism, "apple-reminders");
      assert.equal(restored?.snapshot.reminders[0]?.priority, "important");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
