import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { composeDailyBrief } from "../src/briefs/brief.js";
import {
  TELEGRAM_WATCH_LIMIT,
  TELEGRAM_WATCH_MAX_AGE_MS,
  formatDecisionNotice,
  pollTelegramOnce,
  type TelegramJarvisReader,
  type TelegramListenerState,
} from "../src/integrations/telegram/telegramListener.js";
import { JarvisApiError } from "../src/mcp/jarvisApiClient.js";

const TZ = "Australia/Melbourne";
const NOW = Date.UTC(2026, 11, 13, 20, 0, 0);
const OWNER = 987654321;
const CONFIG = {
  botToken: "123456789:AAH-secret_token_value_0123456789abcd",
  ownerChatId: String(OWNER),
};

type Fake = TelegramJarvisReader & {
  states: Map<string, string>;
  lookups: string[];
  fail?: Error;
};

function jarvis(): Fake {
  let next = 0;
  const self: Fake = {
    states: new Map(),
    lookups: [],
    async getDailyBrief() {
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
      return [];
    },
    async listReminders() {
      return [];
    },
    async stageCaptureProposal() {
      next += 1;
      const toolActionId = `capture:v1:${next}`;
      self.states.set(toolActionId, "proposed");
      return { toolActionId, projectId: "nolan-voice", state: "proposed", replayed: false };
    },
    async getToolAction(projectId: string, actionId: string) {
      self.lookups.push(`${projectId}/${actionId}`);
      if (self.fail) throw self.fail;
      const state = self.states.get(actionId);
      if (state === undefined) throw new JarvisApiError("missing", 404, null, null);
      return { state };
    },
  };
  return self;
}

/** A Telegram fake that delivers `messages` on the first poll and records every sent text. */
function telegram(messages: string[] = []) {
  const sent: string[] = [];
  let polls = 0;
  let failSends = false;
  const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
    const method = new URL(String(url)).pathname.split("/").at(-1);
    if (method === "getUpdates") {
      polls += 1;
      const result =
        polls === 1
          ? messages.map((text, index) => ({
              update_id: 100 + index,
              message: {
                message_id: 40 + index,
                date: Math.floor(NOW / 1000) - 5,
                chat: { id: OWNER, type: "private" },
                text,
              },
            }))
          : [];
      return Response.json({ ok: true, result });
    }
    if (failSends) return Response.json({ ok: false, description: "nope" }, { status: 500 });
    sent.push((JSON.parse(String(init?.body)) as { text: string }).text);
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  return {
    sent,
    fetchImpl,
    failSends(on: boolean) {
      failSends = on;
    },
  };
}

function deps(api: Fake, fetchImpl: ReturnType<typeof telegram>["fetchImpl"], now = () => NOW) {
  return { config: CONFIG, jarvis: api, fetchImpl, now, log: () => {}, timezone: TZ };
}

describe("formatDecisionNotice", () => {
  const what = "add task “Sharpen chainsaw”";
  it("words each decision without claiming the change was made", () => {
    assert.match(formatDecisionNotice("approved", what)!, /^Approved: add task “Sharpen chainsaw”/);
    assert.doesNotMatch(formatDecisionNotice("approved", what)!, /has been made|done/i);
    assert.match(formatDecisionNotice("rejected", what)!, /^Rejected: .*Nothing was changed/s);
    assert.match(formatDecisionNotice("expired", what)!, /^Expired before approval/);
    assert.match(formatDecisionNotice("revoked", what)!, /^Approval revoked/);
    assert.equal(formatDecisionNotice("proposed", what), undefined);
  });
});

describe("Decision notices", () => {
  it("tells the owner once when a staged proposal is approved", async () => {
    const api = jarvis();
    const tg = telegram(["add task Sharpen chainsaw"]);
    const state: TelegramListenerState = {};
    await pollTelegramOnce(state, deps(api, tg.fetchImpl));
    assert.equal(state.watched?.size, 1);
    assert.equal(tg.sent.length, 1);

    // Still waiting: nothing new is sent.
    await pollTelegramOnce(state, deps(api, tg.fetchImpl));
    assert.equal(tg.sent.length, 1);

    api.states.set("capture:v1:1", "approved");
    await pollTelegramOnce(state, deps(api, tg.fetchImpl));
    assert.equal(tg.sent.length, 2);
    assert.match(tg.sent[1]!, /^Approved: add task “Sharpen chainsaw”/);
    assert.equal(state.watched?.size, 0);

    await pollTelegramOnce(state, deps(api, tg.fetchImpl));
    assert.equal(tg.sent.length, 2);
  });

  it("tells the owner when a proposal is rejected", async () => {
    const api = jarvis();
    const tg = telegram(["remind me to call Sam tomorrow 9am"]);
    const state: TelegramListenerState = {};
    await pollTelegramOnce(state, deps(api, tg.fetchImpl));
    api.states.set("capture:v1:1", "rejected");
    await pollTelegramOnce(state, deps(api, tg.fetchImpl));
    assert.match(tg.sent.at(-1)!, /^Rejected: remind me “call Sam”, due tomorrow 9am/);
  });

  it("keeps watching when the notice fails to send, and sends it next round", async () => {
    const api = jarvis();
    const tg = telegram(["add task Sharpen chainsaw"]);
    const state: TelegramListenerState = {};
    await pollTelegramOnce(state, deps(api, tg.fetchImpl));
    api.states.set("capture:v1:1", "approved");
    tg.failSends(true);
    await pollTelegramOnce(state, deps(api, tg.fetchImpl));
    assert.equal(state.watched?.size, 1);
    tg.failSends(false);
    await pollTelegramOnce(state, deps(api, tg.fetchImpl));
    assert.match(tg.sent.at(-1)!, /^Approved/);
    assert.equal(state.watched?.size, 0);
  });

  it("keeps watching when Jarvis can't be reached, and stops for a proposal that is gone", async () => {
    const api = jarvis();
    const tg = telegram(["add task Sharpen chainsaw"]);
    const state: TelegramListenerState = {};
    await pollTelegramOnce(state, deps(api, tg.fetchImpl));
    api.fail = new Error("ECONNREFUSED");
    await pollTelegramOnce(state, deps(api, tg.fetchImpl));
    assert.equal(state.watched?.size, 1);
    api.fail = undefined;
    api.states.delete("capture:v1:1");
    await pollTelegramOnce(state, deps(api, tg.fetchImpl));
    assert.equal(state.watched?.size, 0);
    assert.equal(tg.sent.length, 1);
  });

  it("stops watching after the age limit, quietly", async () => {
    const api = jarvis();
    const tg = telegram(["add task Sharpen chainsaw"]);
    const state: TelegramListenerState = {};
    await pollTelegramOnce(state, deps(api, tg.fetchImpl));
    const later = NOW + TELEGRAM_WATCH_MAX_AGE_MS + 1;
    await pollTelegramOnce(
      state,
      deps(api, tg.fetchImpl, () => later),
    );
    assert.equal(state.watched?.size, 0);
    assert.equal(tg.sent.length, 1);
  });

  it("watches at most the limit, dropping the oldest", async () => {
    const api = jarvis();
    const messages = Array.from(
      { length: TELEGRAM_WATCH_LIMIT + 2 },
      (_, index) => `add task Job ${index}`,
    );
    const tg = telegram(messages);
    const state: TelegramListenerState = {};
    await pollTelegramOnce(state, deps(api, tg.fetchImpl));
    assert.equal(state.watched?.size, TELEGRAM_WATCH_LIMIT);
    assert.equal(state.watched?.has("capture:v1:1"), false);
  });
});
