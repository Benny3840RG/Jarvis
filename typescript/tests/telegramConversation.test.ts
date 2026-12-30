import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { JarvisApiError, type ConversationTextDispatch } from "../src/mcp/jarvisApiClient.js";
import {
  TELEGRAM_TOO_SLOW_REPLY,
  TELEGRAM_UNAVAILABLE_REPLY,
  answerTelegramText,
  formatConversationReply,
  pollTelegramOnce,
  type TelegramJarvisReader,
  type TelegramListenerState,
} from "../src/integrations/telegram/telegramListener.js";
import { VOICE_COMMANDS } from "../src/voice/voiceCommands.js";

const OWNER = 987654321;
const CONFIG = {
  botToken: "123456789:AAH-secret_token_value_0123456789abcd",
  ownerChatId: String(OWNER),
};
const NOW = Date.UTC(2026, 11, 25, 2, 0, 0);
const ERRAND = VOICE_COMMANDS.find((command) => command.id === "client.capture-errand")!;
const STAGED: ConversationTextDispatch = {
  decision: "proposed",
  toolActionId: "action-1",
  projectId: "nolan-voice",
  command: ERRAND,
  capture: { title: "Bar oil" },
};

function nolan(
  answer: (text: string, sessionId: string) => ConversationTextDispatch = () => ({
    decision: "conversation",
    reply: "G'day.",
  }),
) {
  const sent: { sessionId: string; text: string }[] = [];
  let opened = 0;
  const unused = async (): Promise<never> => {
    throw new Error("not used");
  };
  const jarvis: TelegramJarvisReader = {
    getDailyBrief: unused,
    listProjects: unused,
    listReminders: unused,
    openConversation: async () => ({ sessionId: `s${++opened}` }),
    sendConversationText: async (sessionId, text) => {
      sent.push({ sessionId, text });
      return { dispatch: answer(text, sessionId) };
    },
  };
  return { jarvis, sent, opened: () => opened };
}

const apiError = (status: number) => new JarvisApiError("failed", status, null, null);

describe("Telegram conversation", () => {
  it("sends anything that is not a shortcut to NOLAN, in one running conversation", async () => {
    const { jarvis, sent, opened } = nolan();
    const conversation = {};
    for (const text of [
      "will it rain tomorrow in Healesville?",
      "how brief should a quote be?",
      "Remind me to call Sam tonight at 8",
    ])
      assert.equal(await answerTelegramText(text, jarvis, NOW, { conversation }), "G'day.");
    assert.equal(sent.length, 3);
    assert.equal(opened(), 1);
  });

  it("starts a new conversation when the old one has lapsed, and asks only once", async () => {
    const { jarvis, sent } = nolan((_text, sessionId) => {
      if (sessionId === "old") throw apiError(404);
      return { decision: "conversation", reply: "Back again." };
    });
    const conversation = { sessionId: "old" };
    assert.equal(
      await answerTelegramText("still there?", jarvis, NOW, { conversation }),
      "Back again.",
    );
    assert.equal(conversation.sessionId, "s1");
    assert.equal(sent.length, 2);
  });

  it("says so when Jarvis is slow or away, and does not ask twice", async () => {
    for (const [status, reply] of [
      [504, TELEGRAM_TOO_SLOW_REPLY],
      [503, TELEGRAM_UNAVAILABLE_REPLY],
    ] as const) {
      const { jarvis, sent } = nolan(() => {
        throw apiError(status);
      });
      assert.equal(await answerTelegramText("hello there", jarvis, NOW), reply);
      assert.equal(sent.length, 1);
    }
  });

  it("words a change as waiting for approval, and never as done", () => {
    assert.match(
      formatConversationReply(STAGED),
      /^Staged for your approval: Add errand “Bar oil”\./,
    );
    assert.match(formatConversationReply(STAGED), /Nothing changes until you approve it/);
    assert.match(
      formatConversationReply({
        decision: "conversation-unavailable",
        conversationReason: "out-of-credit",
      }),
      /out of Anthropic credit/,
    );
    assert.equal(
      formatConversationReply({ decision: "proposed", reason: "Use the HUD." }),
      "Nothing was changed. Use the HUD.",
    );
    assert.equal(
      formatConversationReply({ decision: "proposed", command: ERRAND }),
      "Sorry, I didn't catch that.",
    );
  });

  it("answers a message once even when Telegram fails to take the reply", async () => {
    const { jarvis, sent } = nolan(() => STAGED);
    let sends = 0;
    const texts: string[] = [];
    const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
      const method = new URL(String(url)).pathname.split("/").at(-1);
      const body = JSON.parse(String(init?.body)) as { offset?: number; text?: string };
      if (method === "getUpdates") {
        const message = {
          message_id: 7,
          date: NOW / 1000,
          chat: { id: OWNER, type: "private" },
          text: "chuck bar oil on the list",
        };
        return Response.json({
          ok: true,
          result: (body.offset ?? 0) > 7 ? [] : [{ update_id: 7, message }],
        });
      }
      if (++sends === 1) return Response.json({ ok: false }, { status: 500 });
      texts.push(body.text ?? "");
      return Response.json({ ok: true, result: { message_id: sends } });
    };
    const state: TelegramListenerState = {};
    const logs: string[] = [];
    const deps = {
      config: CONFIG,
      jarvis,
      fetchImpl,
      now: () => NOW,
      log: (line: string) => logs.push(line),
    };
    await assert.rejects(pollTelegramOnce(state, deps));
    await pollTelegramOnce(state, deps);
    assert.equal(sent.length, 1, "NOLAN heard it once");
    assert.match(texts[0]!, /Staged for your approval/);
    assert.deepEqual(state.watched?.get("action-1")?.projectId, "nolan-voice");
    assert.ok(logs.every((line) => !/bar oil/i.test(line)));
  });
});
