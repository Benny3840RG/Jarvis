import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { composeDailyBrief, type DailyBrief } from "../src/briefs/brief.js";
import type { Reminder } from "../src/persistence/types.js";
import type { Project } from "../src/projects/project.js";
import {
  TELEGRAM_MAX_MESSAGE_AGE_SECONDS,
  answerTelegramText,
  formatTomorrowForTelegram,
  parseTelegramIntent,
  pollTelegramOnce,
  runTelegramListener,
  type TelegramJarvisReader,
} from "../src/integrations/telegram/telegramListener.js";
import {
  TelegramApiError,
  getTelegramUpdates,
} from "../src/integrations/telegram/telegramClient.js";

const TOKEN = "123456789:AAH-secret_token_value_0123456789abcd";
const OWNER = 987654321;
const CONFIG = { botToken: TOKEN, ownerChatId: String(OWNER) };
const TZ = "Australia/Melbourne";
// 2026-12-14 07:00 Melbourne (AEDT, UTC+11).
const NOW = Date.UTC(2026, 11, 13, 20, 0, 0);
const NOW_SECONDS = Math.floor(NOW / 1000);
// 2026-12-15 09:30 Melbourne.
const TOMORROW_0930 = Date.UTC(2026, 11, 14, 22, 30, 0);

function project(
  id: string,
  title: string,
  scheduledFor: string,
  status: Project["status"] = "active",
): Project {
  return { id, clientId: "c1", title, status, scheduledFor, createdAt: 1, updatedAt: 2 };
}

function reminder(id: string, title: string, dueAt: number): Reminder {
  return { id, title, dueAt, dueRaw: "soon", dueTimezone: TZ, createdAt: 1 };
}

function brief(projects: Project[] = []): DailyBrief {
  return composeDailyBrief({
    now: NOW,
    timezone: TZ,
    tasks: [],
    reminders: [],
    projects,
    quotes: [],
    assets: [],
    enquiries: [],
    invoices: [],
    errands: [],
  });
}

function reader(overrides: Partial<TelegramJarvisReader> = {}): TelegramJarvisReader & {
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    async getDailyBrief() {
      calls.push("brief");
      return overrides.getDailyBrief
        ? overrides.getDailyBrief()
        : brief([project("p1", "Hedge trim", "2026-12-14")]);
    },
    async listProjects() {
      calls.push("projects");
      return overrides.listProjects
        ? overrides.listProjects()
        : [
            project("p2", "Stump grind, Kirsten", "2026-12-15"),
            project("p3", "Done job", "2026-12-15", "done"),
            project("p4", "Next week", "2026-12-21"),
          ];
    },
    async listReminders() {
      calls.push("reminders");
      return overrides.listReminders
        ? overrides.listReminders()
        : [
            reminder("r1", "Bar oil", TOMORROW_0930),
            reminder("r2", "Later", TOMORROW_0930 + 86_400_000),
          ];
    },
  };
}

describe("parseTelegramIntent", () => {
  it("reads tomorrow, brief and help", () => {
    assert.equal(parseTelegramIntent("What's on tomorrow?"), "tomorrow");
    assert.equal(parseTelegramIntent("/tomorrow"), "tomorrow");
    assert.equal(parseTelegramIntent("Nolan, tomorrow"), "tomorrow");
    assert.equal(parseTelegramIntent("brief"), "brief");
    assert.equal(parseTelegramIntent("/brief"), "brief");
    assert.equal(parseTelegramIntent("what's on today"), "brief");
    assert.equal(parseTelegramIntent("/start"), "help");
    assert.equal(parseTelegramIntent("delete everything"), "help");
  });
});

describe("formatTomorrowForTelegram", () => {
  it("lists tomorrow's open jobs and reminders due tomorrow", () => {
    const text = formatTomorrowForTelegram({
      now: NOW,
      timezone: TZ,
      projects: [
        project("p2", "Stump grind, Kirsten", "2026-12-15"),
        project("p3", "Done job", "2026-12-15", "done"),
        project("p4", "Next week", "2026-12-21"),
      ],
      reminders: [
        reminder("r1", "Bar oil", TOMORROW_0930),
        reminder("r2", "Later", TOMORROW_0930 + 86_400_000),
      ],
    });
    assert.equal(
      text,
      [
        "Tomorrow, Tue 15 Dec",
        "",
        "Jobs: 1",
        "• Stump grind, Kirsten",
        "",
        "Reminders: 1",
        "• Bar oil at 9:30 am",
      ].join("\n"),
    );
  });

  it("says so when tomorrow is clear", () => {
    const text = formatTomorrowForTelegram({ now: NOW, timezone: TZ, projects: [], reminders: [] });
    assert.match(text, /No jobs booked and no reminders\./);
  });
});

describe("answerTelegramText", () => {
  it("answers brief from the daily brief", async () => {
    const jarvis = reader();
    const text = await answerTelegramText("brief", jarvis, NOW);
    assert.match(text, /^NOLAN brief, Mon 14 Dec/);
    assert.deepEqual(jarvis.calls, ["brief"]);
  });

  it("answers tomorrow in the brief's time zone", async () => {
    const jarvis = reader();
    const text = await answerTelegramText("what's on tomorrow", jarvis, NOW);
    assert.match(text, /^Tomorrow, Tue 15 Dec/);
    assert.match(text, /• Stump grind, Kirsten/);
  });

  it("answers anything else with help and reads nothing", async () => {
    const jarvis = reader();
    const text = await answerTelegramText("hello", jarvis, NOW);
    assert.match(text, /brief/);
    assert.match(text, /tomorrow/);
    assert.deepEqual(jarvis.calls, []);
  });

  it("gives a generic reply when Jarvis fails", async () => {
    const jarvis = reader({
      async getDailyBrief() {
        throw new Error("ECONNREFUSED 127.0.0.1:3000 secret-detail");
      },
    });
    const text = await answerTelegramText("brief", jarvis, NOW);
    assert.equal(text, "I can't reach Jarvis right now. Try again shortly.");
  });
});

type Call = { method: string; body: Record<string, unknown> };

function telegramFake(updates: unknown[]) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
    const method = new URL(String(url)).pathname.split("/").at(-1) ?? "";
    calls.push({ method, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
    if (method === "getUpdates") {
      return Response.json({
        ok: true,
        result: calls.filter((c) => c.method === "getUpdates").length === 1 ? updates : [],
      });
    }
    return Response.json({ ok: true, result: { message_id: calls.length } });
  };
  return { calls, fetchImpl };
}

function update(
  id: number,
  chatId: number,
  text: string | undefined,
  options: { type?: string; ageSeconds?: number } = {},
) {
  return {
    update_id: id,
    message: {
      message_id: id,
      date: NOW_SECONDS - (options.ageSeconds ?? 5),
      chat: { id: chatId, type: options.type ?? "private" },
      ...(text === undefined ? {} : { text }),
    },
  };
}

describe("pollTelegramOnce", () => {
  it("answers only the owner's fresh private text messages and confirms every update", async () => {
    const { calls, fetchImpl } = telegramFake([
      update(10, OWNER, "tomorrow"),
      update(11, 555, "brief"),
      update(12, OWNER, "brief", { type: "group" }),
      update(13, OWNER, undefined),
      update(14, OWNER, "brief", { ageSeconds: TELEGRAM_MAX_MESSAGE_AGE_SECONDS + 1 }),
      { update_id: 15 },
    ]);
    const jarvis = reader();
    const logs: string[] = [];
    const state: { offset?: number } = {};
    const result = await pollTelegramOnce(state, {
      config: CONFIG,
      jarvis,
      fetchImpl,
      now: () => NOW,
      log: (line) => logs.push(line),
    });

    assert.deepEqual(result, { answered: 1, ignored: 5 });
    assert.equal(state.offset, 16);
    const sends = calls.filter((c) => c.method === "sendMessage");
    assert.equal(sends.length, 1);
    assert.equal(sends[0]?.body.chat_id, String(OWNER));
    assert.match(String(sends[0]?.body.text), /^Tomorrow, Tue 15 Dec/);
    assert.deepEqual(jarvis.calls.sort(), ["brief", "projects", "reminders"]);
    assert.ok(logs.every((line) => !line.includes("brief") || !line.includes("555")));
    assert.ok(logs.every((line) => !line.includes(TOKEN)));
  });

  it("asks Telegram only for messages, from the stored offset, with a long-poll timeout", async () => {
    const { calls, fetchImpl } = telegramFake([]);
    await pollTelegramOnce(
      { offset: 42 },
      { config: CONFIG, jarvis: reader(), fetchImpl, now: () => NOW, log: () => {} },
    );
    assert.equal(calls[0]?.method, "getUpdates");
    assert.deepEqual(calls[0]?.body, { offset: 42, timeout: 25, allowed_updates: ["message"] });
  });

  it("keeps a message whose reply failed, so the next poll retries it", async () => {
    const calls: Call[] = [];
    let sendAttempts = 0;
    const batch = [
      update(10, 555, "brief"),
      update(11, OWNER, "brief"),
      update(12, OWNER, "tomorrow"),
    ];
    const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
      const method = new URL(String(url)).pathname.split("/").at(-1) ?? "";
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      calls.push({ method, body });
      if (method === "getUpdates") {
        const offset = typeof body.offset === "number" ? body.offset : 0;
        return Response.json({ ok: true, result: batch.filter((u) => u.update_id >= offset) });
      }
      sendAttempts += 1;
      if (sendAttempts === 1) {
        return Response.json({ ok: false, description: "Too Many Requests" }, { status: 429 });
      }
      return Response.json({ ok: true, result: { message_id: sendAttempts } });
    };
    const state: { offset?: number } = {};
    const deps = { config: CONFIG, jarvis: reader(), fetchImpl, now: () => NOW, log: () => {} };

    await assert.rejects(pollTelegramOnce(state, deps), TelegramApiError);
    assert.equal(state.offset, 11);

    const second = await pollTelegramOnce(state, deps);
    assert.deepEqual(second, { answered: 2, ignored: 0 });
    assert.equal(state.offset, 13);
    const offsets = calls.filter((c) => c.method === "getUpdates").map((c) => c.body.offset);
    assert.deepEqual(offsets, [undefined, 11]);
  });

  it("does not log message text", async () => {
    const { fetchImpl } = telegramFake([update(10, 555, "my bank pin is 1234")]);
    const logs: string[] = [];
    await pollTelegramOnce(
      {},
      {
        config: CONFIG,
        jarvis: reader(),
        fetchImpl,
        now: () => NOW,
        log: (line) => logs.push(line),
      },
    );
    assert.ok(logs.every((line) => !line.includes("1234")));
  });
});

describe("getTelegramUpdates", () => {
  it("reports a 409 conflict clearly without the token", async () => {
    const fetchImpl = async () =>
      Response.json(
        {
          ok: false,
          error_code: 409,
          description: "Conflict: terminated by other getUpdates request",
        },
        { status: 409 },
      );
    await assert.rejects(
      getTelegramUpdates(CONFIG, { timeoutSeconds: 25 }, { fetchImpl }),
      (error: unknown) => {
        assert.ok(error instanceof TelegramApiError);
        assert.equal(error.status, 409);
        assert.match(error.message, /409/);
        assert.ok(!error.message.includes(TOKEN));
        return true;
      },
    );
  });

  it("refuses a result that is not a list of updates", async () => {
    const fetchImpl = async () => Response.json({ ok: true, result: { nope: true } });
    await assert.rejects(
      getTelegramUpdates(CONFIG, { timeoutSeconds: 25 }, { fetchImpl }),
      TelegramApiError,
    );
  });
});

describe("runTelegramListener", () => {
  it("is off without Telegram configuration", async () => {
    const result = await runTelegramListener({
      env: { JARVIS_SERVICE_TOKEN: "x" },
      signal: AbortSignal.abort(),
    });
    assert.deepEqual(result, { status: "off" });
  });

  it("backs off after an error and stops when aborted", async () => {
    const controller = new AbortController();
    const sleeps: number[] = [];
    let polls = 0;
    const fetchImpl = async () => {
      polls += 1;
      if (polls >= 3) controller.abort();
      throw new TypeError(`network down for bot${TOKEN}`);
    };
    const logs: string[] = [];
    const result = await runTelegramListener({
      env: {
        JARVIS_TELEGRAM_BOT_TOKEN: TOKEN,
        JARVIS_TELEGRAM_OWNER_CHAT_ID: String(OWNER),
        JARVIS_SERVICE_TOKEN: "service",
        JARVIS_API_BASE_URL: "http://127.0.0.1:3000",
      },
      fetchImpl,
      signal: controller.signal,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      log: (line) => logs.push(line),
    });
    assert.deepEqual(result, { status: "stopped" });
    assert.deepEqual(sleeps, [5_000, 10_000]);
    assert.ok(logs.length >= 2);
    assert.ok(logs.every((line) => !line.includes(TOKEN)));
  });
});
