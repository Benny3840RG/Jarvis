import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { composeDailyBrief, type DailyBrief } from "../src/briefs/brief.js";
import type { Reminder } from "../src/persistence/types.js";
import type { Project } from "../src/projects/project.js";
import type { Quote } from "../src/quotes/quote.js";
import {
  TELEGRAM_MESSAGE_LIMIT,
  formatBriefForTelegram,
} from "../src/integrations/telegram/telegramBriefMessage.js";
import { resolveTelegramBriefConfig } from "../src/integrations/telegram/telegramConfig.js";
import {
  TelegramSendError,
  sendTelegramMessage,
} from "../src/integrations/telegram/telegramClient.js";
import {
  BRIEF_RETRY_DELAYS_MS,
  runTelegramBrief,
} from "../src/integrations/telegram/telegramBrief.js";

const TOKEN = "123456789:AAH-secret_token_value_0123456789abcd";
const CHAT = "987654321";
// 2026-12-14 07:00 Melbourne (AEDT, UTC+11) is 2026-12-13 20:00 UTC.
const NOW = Date.UTC(2026, 11, 13, 20, 0, 0);
const TZ = "Australia/Melbourne";

function project(id: string, title: string, scheduledFor?: string): Project {
  return {
    id,
    clientId: "c1",
    title,
    status: "active",
    ...(scheduledFor === undefined ? {} : { scheduledFor }),
    createdAt: 1,
    updatedAt: 2,
  };
}

function reminder(id: string, title: string, dueAt: number): Reminder {
  return { id, title, dueAt, dueRaw: "soon", dueTimezone: TZ, createdAt: 1 };
}

function quote(id: string, number: string, total: number): Quote {
  return {
    id,
    clientId: "c1",
    number,
    status: "sent",
    lineItems: [{ description: "Work", quantity: 1, unitPrice: total }],
    subtotal: total,
    tax: 0,
    total,
    createdAt: 1,
    updatedAt: 2,
  };
}

function brief(overrides: {
  projects?: Project[];
  reminders?: Reminder[];
  quotes?: Quote[];
}): DailyBrief {
  return composeDailyBrief({
    now: NOW,
    timezone: TZ,
    tasks: [],
    reminders: overrides.reminders ?? [],
    projects: overrides.projects ?? [],
    quotes: overrides.quotes ?? [],
    assets: [],
    enquiries: [],
    invoices: [],
    errands: [],
  });
}

describe("resolveTelegramBriefConfig", () => {
  it("is off when neither variable is set", () => {
    assert.equal(resolveTelegramBriefConfig({}), null);
    assert.equal(
      resolveTelegramBriefConfig({
        JARVIS_TELEGRAM_BOT_TOKEN: " ",
        JARVIS_TELEGRAM_OWNER_CHAT_ID: "",
      }),
      null,
    );
  });

  it("refuses a half configuration", () => {
    assert.throws(
      () => resolveTelegramBriefConfig({ JARVIS_TELEGRAM_BOT_TOKEN: TOKEN }),
      /JARVIS_TELEGRAM_OWNER_CHAT_ID/,
    );
    assert.throws(
      () => resolveTelegramBriefConfig({ JARVIS_TELEGRAM_OWNER_CHAT_ID: CHAT }),
      /JARVIS_TELEGRAM_BOT_TOKEN/,
    );
  });

  it("refuses a malformed token without echoing it", () => {
    const bad = "not-a-token-but-secret-looking";
    assert.throws(
      () =>
        resolveTelegramBriefConfig({
          JARVIS_TELEGRAM_BOT_TOKEN: bad,
          JARVIS_TELEGRAM_OWNER_CHAT_ID: CHAT,
        }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /JARVIS_TELEGRAM_BOT_TOKEN/);
        assert.ok(!error.message.includes(bad));
        return true;
      },
    );
  });

  it("refuses a chat id that is not a number", () => {
    assert.throws(
      () =>
        resolveTelegramBriefConfig({
          JARVIS_TELEGRAM_BOT_TOKEN: TOKEN,
          JARVIS_TELEGRAM_OWNER_CHAT_ID: "@benny",
        }),
      /JARVIS_TELEGRAM_OWNER_CHAT_ID/,
    );
  });

  it("accepts a token and a numeric chat id, including a negative group id", () => {
    assert.deepEqual(
      resolveTelegramBriefConfig({
        JARVIS_TELEGRAM_BOT_TOKEN: ` ${TOKEN} `,
        JARVIS_TELEGRAM_OWNER_CHAT_ID: "-100123",
      }),
      { botToken: TOKEN, ownerChatId: "-100123" },
    );
  });
});

describe("formatBriefForTelegram", () => {
  it("leads with the date and today's jobs, then what needs attention", () => {
    const text = formatBriefForTelegram(
      brief({
        projects: [
          project("p1", "Hedge trim, Kirsten", "2026-12-14"),
          project("p2", "Stump grind", "2026-12-10"),
        ],
        reminders: [reminder("r1", "Rego renewal", NOW - 60_000)],
        quotes: [quote("q1", "Q-104", 1850)],
      }),
    );
    const lines = text.split("\n");
    assert.equal(lines[0], "NOLAN brief, Mon 14 Dec");
    assert.ok(text.indexOf("Today: 1 job") < text.indexOf("Overdue jobs: 1"));
    assert.match(text, /• Hedge trim, Kirsten/);
    assert.match(text, /• Stump grind \(booked 2026-12-10\)/);
    assert.match(text, /Reminders due: 1\n• Rego renewal/);
    assert.match(text, /Quotes awaiting a reply: 1 \(\$1,850\.00\)\n• Q-104 \$1,850\.00/);
  });

  it("says so plainly when nothing is on", () => {
    const text = formatBriefForTelegram(brief({}));
    assert.match(text, /Nothing booked today and nothing due\./);
  });

  it("keeps each title on one line", () => {
    const text = formatBriefForTelegram(
      brief({ projects: [project("p1", "Line one\nFAKE: line two", "2026-12-14")] }),
    );
    assert.match(text, /• Line one FAKE: line two/);
  });

  it("stays under the Telegram limit", () => {
    const long = "x".repeat(3000);
    const text = formatBriefForTelegram(
      brief({
        projects: [
          project("p1", long, "2026-12-14"),
          project("p2", long, "2026-12-14"),
          project("p3", long, "2026-12-14"),
        ],
      }),
    );
    assert.ok(text.length <= TELEGRAM_MESSAGE_LIMIT);
    assert.ok(text.endsWith("(trimmed)"));
  });
});

type FetchCall = { url: string; init: RequestInit | undefined };

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("sendTelegramMessage", () => {
  it("posts plain text to the configured chat", async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return jsonResponse(200, { ok: true, result: { message_id: 42 } });
    };
    const result = await sendTelegramMessage({ botToken: TOKEN, ownerChatId: CHAT }, "hello", {
      fetchImpl,
    });
    assert.deepEqual(result, { messageId: 42 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
    assert.equal(calls[0]?.init?.method, "POST");
    assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), {
      chat_id: CHAT,
      text: "hello",
      link_preview_options: { is_disabled: true },
    });
  });

  it("fails on ok:false without leaking the token", async () => {
    const fetchImpl = async () =>
      jsonResponse(400, { ok: false, description: `Bad Request: chat not found ${TOKEN}` });
    await assert.rejects(
      sendTelegramMessage({ botToken: TOKEN, ownerChatId: CHAT }, "hi", { fetchImpl }),
      (error: unknown) => {
        assert.ok(error instanceof TelegramSendError);
        assert.match(error.message, /400/);
        assert.match(error.message, /chat not found/);
        assert.ok(!error.message.includes(TOKEN));
        return true;
      },
    );
  });

  it("redacts the token from network errors", async () => {
    const fetchImpl = async () => {
      throw new TypeError(`connect failed for https://api.telegram.org/bot${TOKEN}/sendMessage`);
    };
    await assert.rejects(
      sendTelegramMessage({ botToken: TOKEN, ownerChatId: CHAT }, "hi", { fetchImpl }),
      (error: unknown) => {
        assert.ok(error instanceof TelegramSendError);
        assert.ok(!error.message.includes(TOKEN));
        assert.ok(!String(error.stack).includes(TOKEN));
        assert.equal(error.cause, undefined);
        return true;
      },
    );
  });

  it("refuses a reply that is JSON but not an object", async () => {
    for (const body of ["null", "42", '"ok"']) {
      const fetchImpl = async () => new Response(body, { status: 200 });
      await assert.rejects(
        sendTelegramMessage({ botToken: TOKEN, ownerChatId: CHAT }, "hi", { fetchImpl }),
        TelegramSendError,
      );
    }
  });

  it("refuses an oversized reply", async () => {
    const fetchImpl = async () => new Response("x".repeat(70_000), { status: 200 });
    await assert.rejects(
      sendTelegramMessage({ botToken: TOKEN, ownerChatId: CHAT }, "hi", { fetchImpl }),
      TelegramSendError,
    );
  });

  it("refuses a message over the Telegram limit before sending", async () => {
    let called = false;
    const fetchImpl = async () => {
      called = true;
      return jsonResponse(200, { ok: true, result: { message_id: 1 } });
    };
    await assert.rejects(
      sendTelegramMessage(
        { botToken: TOKEN, ownerChatId: CHAT },
        "x".repeat(TELEGRAM_MESSAGE_LIMIT + 1),
        { fetchImpl },
      ),
      TelegramSendError,
    );
    assert.equal(called, false);
  });
});

describe("runTelegramBrief", () => {
  const env = {
    JARVIS_TELEGRAM_BOT_TOKEN: TOKEN,
    JARVIS_TELEGRAM_OWNER_CHAT_ID: CHAT,
    JARVIS_SERVICE_TOKEN: "service-token-for-tests",
    JARVIS_API_BASE_URL: "http://127.0.0.1:3000",
  };

  it("reads the brief from Jarvis with the service token and sends it", async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
      const href = String(url);
      calls.push({ url: href, init });
      if (href.startsWith("http://127.0.0.1:3000/api/v1/brief")) {
        return jsonResponse(200, {
          data: brief({ projects: [project("p1", "Hedge trim", "2026-12-14")] }),
        });
      }
      return jsonResponse(200, { ok: true, result: { message_id: 7 } });
    };
    const result = await runTelegramBrief({ env, fetchImpl });
    assert.deepEqual(result, { status: "sent", messageId: 7 });
    assert.equal(calls.length, 2);
    const headers = new Headers(calls[0]?.init?.headers);
    assert.equal(headers.get("authorization"), "Bearer service-token-for-tests");
    assert.equal(calls[0]?.init?.method, "GET");
    assert.match(JSON.parse(String(calls[1]?.init?.body)).text, /• Hedge trim/);
  });

  it("reports off and calls nothing when Telegram is not configured", async () => {
    let called = false;
    const fetchImpl = async () => {
      called = true;
      return jsonResponse(500, {});
    };
    const result = await runTelegramBrief({
      env: { JARVIS_SERVICE_TOKEN: "x" },
      fetchImpl,
    });
    assert.deepEqual(result, { status: "off" });
    assert.equal(called, false);
  });

  it("sends nothing when Jarvis cannot give a brief", async () => {
    const calls: string[] = [];
    const fetchImpl = async (url: string | URL | Request) => {
      calls.push(String(url));
      return jsonResponse(503, {
        type: "about:blank",
        title: "Unavailable",
        status: 503,
        detail: "x",
      });
    };
    const waits: number[] = [];
    await assert.rejects(
      runTelegramBrief({ env, fetchImpl, wait: async (ms) => void waits.push(ms) }),
    );
    assert.deepEqual(waits, [...BRIEF_RETRY_DELAYS_MS]);
    assert.ok(calls.every((url) => new URL(url).hostname !== "api.telegram.org"));
  });

  it("tries again when the first read fails, and sends the brief once", async () => {
    const hosts: string[] = [];
    const fetchImpl = async (url: string | URL | Request) => {
      const { hostname } = new URL(String(url));
      hosts.push(hostname);
      if (hostname === "api.telegram.org")
        return jsonResponse(200, { ok: true, result: { message_id: 8 } });
      if (hosts.length === 1)
        return jsonResponse(503, { status: 503, title: "Brief Unavailable", detail: "x" });
      return jsonResponse(200, { data: brief({}) });
    };
    const waits: number[] = [];
    const result = await runTelegramBrief({
      env,
      fetchImpl,
      wait: async (ms) => void waits.push(ms),
    });
    assert.deepEqual(result, { status: "sent", messageId: 8 });
    assert.deepEqual(waits, [BRIEF_RETRY_DELAYS_MS[0]]);
    assert.equal(hosts.filter((host) => host === "api.telegram.org").length, 1);
  });

  it("never retries sending, which could deliver the brief twice", async () => {
    let sends = 0;
    const fetchImpl = async (url: string | URL | Request) => {
      if (new URL(String(url)).hostname !== "api.telegram.org")
        return jsonResponse(200, { data: brief({}) });
      sends += 1;
      return jsonResponse(500, { ok: false });
    };
    await assert.rejects(runTelegramBrief({ env, fetchImpl, wait: async () => {} }));
    assert.equal(sends, 1);
  });
});
