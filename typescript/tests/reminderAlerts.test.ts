import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";

import { bundleHud } from "../src/mcp/hud/bundle.mjs";
import type { Reminder } from "../src/persistence/types.js";
import {
  DEFAULT_ALERT_CATCH_UP_MS,
  formatReminderAlert,
  reminderAlertKey,
  retainLiveAlertKeys,
  selectDueReminderAlerts,
} from "../src/reminders/reminderAlerts.js";
import {
  MAX_ALERT_ATTEMPTS,
  ReminderAlertRuntime,
  createNtfySink,
  resolveReminderAlertConfig,
  type ReminderAlertMessage,
  type ReminderAlertSink,
} from "../src/reminders/reminderAlertRuntime.js";

const NOW = Date.UTC(2026, 11, 12, 3, 0, 0); // 2:00 pm in Melbourne (UTC+11)
const MINUTE = 60_000;

function reminder(id: string, dueAt?: number, title = id): Reminder {
  return {
    id,
    title,
    createdAt: NOW - 60 * MINUTE,
    ...(dueAt === undefined ? {} : { dueAt, dueRaw: "x", dueTimezone: "Australia/Melbourne" }),
  };
}

class RecordingSink implements ReminderAlertSink {
  readonly name = "recording";
  readonly sent: ReminderAlertMessage[] = [];
  failuresLeft = 0;
  async deliver(alert: ReminderAlertMessage): Promise<void> {
    if (this.failuresLeft > 0) {
      this.failuresLeft -= 1;
      throw new Error("push down");
    }
    this.sent.push(alert);
  }
}

describe("selectDueReminderAlerts", () => {
  it("picks reminders that are due now, earliest first, and skips future and untimed ones", () => {
    const due = selectDueReminderAlerts({
      reminders: [
        reminder("later", NOW + MINUTE),
        reminder("b", NOW - MINUTE),
        reminder("untimed"),
        reminder("a", NOW - 2 * MINUTE),
        reminder("exact", NOW),
      ],
      now: NOW,
      alerted: new Set(),
    });
    assert.deepEqual(
      due.map((alert) => alert.reminder.id),
      ["a", "b", "exact"],
    );
  });

  it("leaves reminders older than the catch-up window to the overdue list", () => {
    const due = selectDueReminderAlerts({
      reminders: [
        reminder("stale", NOW - DEFAULT_ALERT_CATCH_UP_MS - 1),
        reminder("edge", NOW - DEFAULT_ALERT_CATCH_UP_MS),
      ],
      now: NOW,
      alerted: new Set(),
    });
    assert.deepEqual(
      due.map((alert) => alert.reminder.id),
      ["edge"],
    );
  });

  it("does not repeat an alert, but alerts again once the reminder is moved", () => {
    const original = reminder("call", NOW - MINUTE);
    const alerted = new Set([reminderAlertKey({ id: "call", dueAt: NOW - MINUTE })]);
    assert.equal(selectDueReminderAlerts({ reminders: [original], now: NOW, alerted }).length, 0);
    const moved = reminder("call", NOW - 10_000);
    assert.equal(selectDueReminderAlerts({ reminders: [moved], now: NOW, alerted }).length, 1);
  });

  it("forgets keys for reminders that were deleted or moved", () => {
    const kept = retainLiveAlertKeys(new Set(["a@1", "a@2", "gone@3"]), [reminder("a", 2)]);
    assert.deepEqual([...kept], ["a@2"]);
  });
});

describe("formatReminderAlert", () => {
  it("names the reminder and its due time in the owner's timezone", () => {
    assert.equal(
      formatReminderAlert({ title: "Call Dave", dueAt: NOW }, "Australia/Melbourne"),
      "Call Dave, due 2:00 pm.",
    );
  });

  it("never sends an empty title", () => {
    assert.equal(formatReminderAlert({ title: "  ", dueAt: NOW }, "UTC"), "Reminder, due 3:00 am.");
  });
});

describe("ReminderAlertRuntime", () => {
  function runtime(reminders: Reminder[], sink: RecordingSink, now = () => NOW) {
    return new ReminderAlertRuntime({
      listReminders: async () => reminders,
      sinks: [sink],
      timezone: "Australia/Melbourne",
      now,
      onError: () => undefined,
    });
  }

  it("sends a due reminder once across ticks", async () => {
    const sink = new RecordingSink();
    const alerts = runtime([reminder("call", NOW - MINUTE, "Call Dave")], sink);
    assert.deepEqual((await alerts.tick()).delivered, [`call@${NOW - MINUTE}`]);
    assert.deepEqual((await alerts.tick()).delivered, []);
    assert.equal(sink.sent.length, 1);
    assert.equal(sink.sent[0]?.message, "Call Dave, due 1:59 pm.");
  });

  it("fires a reminder when its time arrives on a later tick", async () => {
    const sink = new RecordingSink();
    let now = NOW;
    const alerts = runtime([reminder("soon", NOW + MINUTE)], sink, () => now);
    await alerts.tick();
    assert.equal(sink.sent.length, 0);
    now = NOW + MINUTE + 1;
    await alerts.tick();
    assert.equal(sink.sent.length, 1);
  });

  it("retries a failed push, then gives up so one bad send cannot loop", async () => {
    const sink = new RecordingSink();
    sink.failuresLeft = 1;
    const alerts = runtime([reminder("call", NOW - MINUTE)], sink);
    assert.equal((await alerts.tick()).failed.length, 1);
    assert.equal((await alerts.tick()).delivered.length, 1);

    const broken = new RecordingSink();
    broken.failuresLeft = Number.POSITIVE_INFINITY;
    const stuck = runtime([reminder("x", NOW - MINUTE)], broken);
    for (let attempt = 0; attempt < MAX_ALERT_ATTEMPTS; attempt += 1) await stuck.tick();
    assert.deepEqual(await stuck.tick(), { delivered: [], failed: [] });
  });

  it("retries only the sink that failed, so a working sink gets each reminder once", async () => {
    const phone = new RecordingSink();
    const flaky = new RecordingSink();
    flaky.failuresLeft = 1;
    const alerts = new ReminderAlertRuntime({
      listReminders: async () => [reminder("call", NOW - MINUTE)],
      sinks: [phone, flaky],
      timezone: "Australia/Melbourne",
      now: () => NOW,
      onError: () => undefined,
    });
    assert.equal((await alerts.tick()).failed.length, 1);
    assert.equal((await alerts.tick()).delivered.length, 1);
    assert.deepEqual((await alerts.tick()).delivered, []);
    assert.equal(phone.sent.length, 1);
    assert.equal(flaky.sent.length, 1);
  });

  it("starts and stops idempotently and runs its first check straight away", async () => {
    const sink = new RecordingSink();
    const timers: Array<{ callback: () => void; ms: number }> = [];
    let cleared = 0;
    const alerts = new ReminderAlertRuntime({
      listReminders: async () => [reminder("call", NOW - MINUTE)],
      sinks: [sink],
      timezone: "UTC",
      now: () => NOW,
      setTimer: (callback, ms) => {
        timers.push({ callback, ms });
        return timers.length;
      },
      clearTimer: () => {
        cleared += 1;
      },
    });
    await alerts.start();
    await alerts.start();
    assert.equal(timers.length, 1);
    assert.equal(timers[0]?.ms, 0);
    timers[0]?.callback();
    await alerts.tick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(sink.sent.length, 1);
    assert.equal(timers.length, 2, "the next check is scheduled after the first");
    await alerts.stop();
    await alerts.stop();
    assert.equal(alerts.isRunning(), false);
    assert.ok(cleared >= 1);
  });

  it("refuses to run with nowhere to send", () => {
    assert.throws(
      () => new ReminderAlertRuntime({ listReminders: async () => [], sinks: [], timezone: "UTC" }),
      /at least one sink/,
    );
  });
});

describe("ntfy sink", () => {
  const alert: ReminderAlertMessage = {
    key: "call@1",
    reminderId: "call",
    title: "Ring Dave – re: gutters",
    dueAt: NOW,
    message: "Ring Dave – re: gutters, due 2:00 pm.",
  };

  it("posts the reminder as the body with ASCII headers and an optional token", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const sink = createNtfySink(
      { url: "https://ntfy.sh/jarvis-abc", token: "tk_1" },
      async (url, init) => {
        calls.push({ url, init });
        return { ok: true, status: 200 };
      },
    );
    await sink.deliver(alert, new AbortController().signal);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, "https://ntfy.sh/jarvis-abc");
    assert.equal(calls[0]?.init.method, "POST");
    assert.equal(calls[0]?.init.body, alert.message);
    const headers = calls[0]?.init.headers as Record<string, string>;
    assert.equal(headers.authorization, "Bearer tk_1");
    assert.equal(headers.title, "Jarvis reminder");
    for (const value of Object.values(headers)) assert.match(value, /^[\x20-\x7e]*$/);
  });

  it("treats a non-2xx answer as a failed send", async () => {
    const sink = createNtfySink({ url: "https://ntfy.sh/t" }, async () => ({
      ok: false,
      status: 429,
    }));
    await assert.rejects(sink.deliver(alert, new AbortController().signal), /HTTP 429/);
  });
});

describe("resolveReminderAlertConfig", () => {
  it("is off unless an ntfy topic is set", () => {
    assert.deepEqual(resolveReminderAlertConfig({}), { enabled: false });
    assert.deepEqual(resolveReminderAlertConfig({ JARVIS_REMINDER_ALERT_NTFY_URL: "  " }), {
      enabled: false,
    });
  });

  it("reads the topic, token and interval", () => {
    assert.deepEqual(
      resolveReminderAlertConfig({
        JARVIS_REMINDER_ALERT_NTFY_URL: "https://ntfy.sh/jarvis-abc",
        JARVIS_REMINDER_ALERT_NTFY_TOKEN: "tk_1",
        JARVIS_REMINDER_ALERT_INTERVAL_MS: "15000",
      }),
      {
        enabled: true,
        ntfy: { url: "https://ntfy.sh/jarvis-abc", token: "tk_1" },
        intervalMs: 15_000,
      },
    );
  });

  it("allows plain http only on this machine", () => {
    assert.equal(
      resolveReminderAlertConfig({ JARVIS_REMINDER_ALERT_NTFY_URL: "http://127.0.0.1:8090/jarvis" })
        .enabled,
      true,
    );
    assert.throws(
      () => resolveReminderAlertConfig({ JARVIS_REMINDER_ALERT_NTFY_URL: "http://ntfy.sh/jarvis" }),
      /https/,
    );
  });

  it("rejects a topic-less, credentialed or malformed URL and a silly interval", () => {
    for (const url of [
      "https://ntfy.sh/",
      "https://user:pass@ntfy.sh/t",
      "not a url",
      "https://ntfy.sh/t?x=1",
    ]) {
      assert.throws(() => resolveReminderAlertConfig({ JARVIS_REMINDER_ALERT_NTFY_URL: url }));
    }
    assert.throws(
      () =>
        resolveReminderAlertConfig({
          JARVIS_REMINDER_ALERT_NTFY_URL: "https://ntfy.sh/t",
          JARVIS_REMINDER_ALERT_INTERVAL_MS: "100",
        }),
      /INTERVAL/,
    );
  });
});

describe("HUD reminder alerts", () => {
  const script = bundleHud();
  const source = script.match(/function dueHudReminderAlerts\([^\n]*\n/);
  assert.ok(source, "dueHudReminderAlerts is missing from the HUD");
  const dueHudReminderAlerts = new Function(
    `"use strict"; ${source[0]}\n return dueHudReminderAlerts;`,
  )() as (
    reminders: unknown[],
    now: number,
    alerted: Set<string>,
    windowMs: number,
    since: number,
  ) => Array<{ id: string }>;

  it("announces only reminders that fell due in the last two minutes and not yet announced", () => {
    const due = dueHudReminderAlerts(
      [
        { id: "old", dueAt: NOW - 3 * MINUTE },
        { id: "now", dueAt: NOW - 10_000 },
        { id: "done", dueAt: NOW - 20_000 },
        { id: "future", dueAt: NOW + MINUTE },
        { id: "untimed" },
      ],
      NOW,
      new Set([`done@${NOW - 20_000}`]),
      2 * MINUTE,
      NOW - 5 * MINUTE,
    );
    assert.deepEqual(
      due.map((item) => item.id),
      ["now"],
    );
  });

  it("never replays a reminder that fell due before the page opened", () => {
    const reminders = [
      { id: "before", dueAt: NOW - 30_000 },
      { id: "after", dueAt: NOW - 10_000 },
    ];
    const due = dueHudReminderAlerts(reminders, NOW, new Set(), 2 * MINUTE, NOW - 20_000);
    assert.deepEqual(
      due.map((item) => item.id),
      ["after"],
    );
  });

  it("announces each of many due reminders once, however many there are", () => {
    const fragment = readFileSync(
      new URL("../src/mcp/hud/scripts/08-reminder-alerts.js", import.meta.url),
      "utf8",
    );
    const state: { remindersLoaded: boolean; reminders: unknown[] } = {
      remindersLoaded: true,
      reminders: [],
    };
    const shown: string[] = [];
    const check = new Function(
      "state",
      "toast",
      "activity",
      `"use strict"; ${fragment}\n return { check: checkReminderAlerts, since: hudReminderAlertsSince };`,
    )(
      state,
      (text: string) => shown.push(text),
      () => {},
    ) as { check: (now: number) => void; since: number };
    for (let i = 0; i < 250; i += 1) {
      state.reminders.push({ id: `r${i}`, title: `r${i}`, dueAt: check.since + 1 + i });
    }
    const now = check.since + MINUTE;
    for (let i = 0; i < 300; i += 1) check.check(now);
    assert.equal(shown.length, 250);
    assert.equal(new Set(shown).size, 250);
  });

  it("checks every few seconds and speaks through NOLAN's voice", () => {
    assert.match(script, /window\.setInterval\(checkReminderAlerts,5000\)/);
    assert.match(
      script,
      /hudVoice = \{ speak: speak, busy: function \(\) \{ return speechInFlight; \} \};/,
    );
    assert.match(script, /hudVoice\.speak\("Reminder\. " \+ title\)/);
  });
});
