import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { composeDailyBrief } from "../src/briefs/brief.js";
import {
  TELEGRAM_HELP_REPLY,
  answerTelegramText,
  parseTelegramCommand,
  pollTelegramOnce,
  type TelegramCaptureRequest,
  type TelegramJarvisReader,
} from "../src/integrations/telegram/telegramListener.js";
import { JarvisApiError } from "../src/mcp/jarvisApiClient.js";

const TZ = "Australia/Melbourne";
// 2026-12-14 07:00 Melbourne (AEDT, UTC+11).
const NOW = Date.UTC(2026, 11, 13, 20, 0, 0);
const OWNER = 987654321;
const CONFIG = {
  botToken: "123456789:AAH-secret_token_value_0123456789abcd",
  ownerChatId: String(OWNER),
};

function jarvis(
  stage?: (body: TelegramCaptureRequest) => Promise<{ replayed: boolean; state: string }>,
): TelegramJarvisReader & { staged: TelegramCaptureRequest[]; reads: number } {
  const staged: TelegramCaptureRequest[] = [];
  const self = {
    staged,
    reads: 0,
    async getDailyBrief() {
      self.reads += 1;
      return composeDailyBrief({
        now: NOW,
        timezone: TZ,
        tasks: [],
        reminders: [],
        projects: [],
        quotes: [],
        assets: [],
        enquiries: [],
        invoices: [],
        errands: [],
      });
    },
    async listProjects() {
      self.reads += 1;
      return [];
    },
    async listReminders() {
      self.reads += 1;
      return [];
    },
    async stageCaptureProposal(body: TelegramCaptureRequest) {
      staged.push(body);
      const result = stage ? await stage(body) : { replayed: false, state: "proposed" };
      return { toolActionId: "capture:v1:abc", projectId: "nolan-voice", ...result };
    },
  };
  return self;
}

describe("parseTelegramCommand", () => {
  const at = { now: NOW, timezone: TZ };

  for (const [text, title] of [
    ["add task Sharpen chainsaw", "Sharpen chainsaw"],
    ["Add task: buy bar oil", "buy bar oil"],
    ["add a task - quote for Kirsten", "quote for Kirsten"],
  ] as const) {
    it(`reads "${text}" as a task`, () => {
      assert.deepEqual(parseTelegramCommand(text, at), { kind: "task", title });
    });
  }

  it("splits a reminder's time off the end", () => {
    assert.deepEqual(parseTelegramCommand("remind me to call Sam tomorrow 9am", at), {
      kind: "reminder",
      title: "call Sam",
      dueRaw: "tomorrow 9am",
    });
  });

  it("accepts 'at' before the time", () => {
    assert.deepEqual(parseTelegramCommand("remind me call Sam tomorrow at 9:30am", at), {
      kind: "reminder",
      title: "call Sam",
      dueRaw: "tomorrow 9:30am",
    });
  });

  it("keeps a reminder without a readable time, with no due time", () => {
    assert.deepEqual(parseTelegramCommand("remind me to order bar oil", at), {
      kind: "reminder",
      title: "order bar oil",
    });
  });

  it("does not treat the reminder's word 'tomorrow' as the read-only tomorrow question", () => {
    assert.equal(parseTelegramCommand("remind me to call Sam tomorrow 9am", at).kind, "reminder");
  });

  it("refuses a title over 200 characters", () => {
    assert.equal(parseTelegramCommand(`add task ${"x".repeat(201)}`, at).kind, "too-long");
  });

  it("keeps the read-only questions and help", () => {
    assert.deepEqual(parseTelegramCommand("brief", at), { kind: "read", intent: "brief" });
    assert.deepEqual(parseTelegramCommand("what's on tomorrow", at), {
      kind: "read",
      intent: "tomorrow",
    });
    assert.deepEqual(parseTelegramCommand("help", at), { kind: "help" });
    assert.deepEqual(parseTelegramCommand("approve it", at), { kind: "chat" });
  });
});

describe("Staging from Telegram", () => {
  const message = { ref: "telegram:987654321:42", timezone: TZ };

  it("stages a task and says nothing changes until the owner approves", async () => {
    const api = jarvis();
    const reply = await answerTelegramText("add task Sharpen chainsaw", api, NOW, message);
    assert.deepEqual(api.staged, [
      {
        channel: "telegram",
        messageRef: "telegram:987654321:42",
        kind: "task",
        title: "Sharpen chainsaw",
      },
    ]);
    assert.match(reply, /Staged for your approval: add task “Sharpen chainsaw”/);
    assert.match(reply, /Nothing changes until you approve it/);
    assert.equal(api.reads, 0);
  });

  it("stages a reminder with its time", async () => {
    const api = jarvis();
    const reply = await answerTelegramText("remind me to call Sam tomorrow 9am", api, NOW, message);
    assert.deepEqual(api.staged[0], {
      channel: "telegram",
      messageRef: "telegram:987654321:42",
      kind: "reminder",
      title: "call Sam",
      dueRaw: "tomorrow 9am",
    });
    assert.match(reply, /remind me “call Sam”, due tomorrow 9am/);
  });

  it("says when a reminder has no due time", async () => {
    const reply = await answerTelegramText("remind me to order bar oil", jarvis(), NOW, message);
    assert.match(reply, /no due time/);
  });

  it("says a redelivered message was already staged", async () => {
    const api = jarvis(async () => ({ replayed: true, state: "proposed" }));
    const reply = await answerTelegramText("add task Sharpen chainsaw", api, NOW, message);
    assert.match(reply, /^Already staged for your approval/);
  });

  it("explains when Jarvis is not ready to take proposals", async () => {
    const api = jarvis(async () => {
      throw new JarvisApiError("not commissioned secret-detail", 503, null, null);
    });
    const reply = await answerTelegramText("add task Sharpen chainsaw", api, NOW, message);
    assert.match(reply, /^Not staged/);
    assert.doesNotMatch(reply, /secret-detail/);
  });

  it("explains a reused message reference", async () => {
    const api = jarvis(async () => {
      throw new JarvisApiError("conflict", 409, null, null);
    });
    const reply = await answerTelegramText("add task Sharpen chainsaw", api, NOW, message);
    assert.match(reply, /^Not staged/);
  });

  it("stages nothing without a message reference", async () => {
    const api = jarvis();
    const reply = await answerTelegramText("add task Sharpen chainsaw", api, NOW, {
      timezone: TZ,
    });
    assert.match(reply, /^Not staged/);
    assert.equal(api.staged.length, 0);
  });

  it("help lists the changes it can stage and says Telegram never approves", () => {
    assert.match(TELEGRAM_HELP_REPLY, /add task/);
    assert.match(TELEGRAM_HELP_REPLY, /remind me/);
    assert.match(TELEGRAM_HELP_REPLY, /never approves/);
  });
});

describe("pollTelegramOnce staging", () => {
  it("passes the chat and message id as the message reference", async () => {
    const sent: string[] = [];
    const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
      const method = new URL(String(url)).pathname.split("/").at(-1);
      if (method === "getUpdates") {
        return Response.json({
          ok: true,
          result: [
            {
              update_id: 70,
              message: {
                message_id: 42,
                date: Math.floor(NOW / 1000) - 5,
                chat: { id: OWNER, type: "private" },
                text: "add task Sharpen chainsaw",
              },
            },
          ],
        });
      }
      sent.push(String((JSON.parse(String(init?.body)) as { text: string }).text));
      return Response.json({ ok: true, result: { message_id: 1 } });
    };
    const api = jarvis();
    await pollTelegramOnce(
      {},
      { config: CONFIG, jarvis: api, fetchImpl, now: () => NOW, log: () => {}, timezone: TZ },
    );
    assert.equal(api.staged[0]?.messageRef, `telegram:${OWNER}:42`);
    assert.match(sent[0] ?? "", /Staged for your approval/);
  });
});
