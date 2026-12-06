import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createElevenLabsAllowanceReader,
  createElevenLabsAllowanceReaderFromEnv,
  type AllowanceFetch,
} from "../src/voice/elevenLabsAllowance.js";
import { createLimitsReader } from "../src/settings/limits/liveLimits.js";
import { speechAllowanceEntry } from "../src/settings/limits/readModel.js";

type Call = { url: string; headers: Record<string, string> };

function fakeFetch(calls: Call[], status = 200, body: unknown = subscription(1000, 34810)) {
  const fetch: AllowanceFetch = async (url, init) => {
    calls.push({ url, headers: init.headers });
    return { ok: status === 200, status, json: async () => body };
  };
  return fetch;
}

function subscription(used: number, limit: number) {
  return {
    tier: "starter",
    character_count: used,
    character_limit: limit,
    next_character_count_reset_unix: 1_799_119_195,
  };
}

describe("NOLAN's ElevenLabs allowance", () => {
  it("reads the subscription from the fixed ElevenLabs origin with only the key", async () => {
    const calls: Call[] = [];
    const read = createElevenLabsAllowanceReader({ apiKey: "key", fetch: fakeFetch(calls) });
    assert.deepEqual(await read(), {
      used: 1000,
      limit: 34810,
      resetsAt: 1_799_119_195_000,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "https://api.elevenlabs.io/v1/user/subscription");
    assert.equal(calls[0]!.headers["xi-api-key"], "key");
  });

  it("caches a reading for five minutes, then reads again", async () => {
    const calls: Call[] = [];
    let now = 0;
    const read = createElevenLabsAllowanceReader({
      apiKey: "key",
      fetch: fakeFetch(calls),
      now: () => now,
    });
    await read();
    now = 4 * 60_000;
    await read();
    assert.equal(calls.length, 1);
    now = 5 * 60_000;
    await read();
    assert.equal(calls.length, 2);
  });

  it("shares one request between overlapping reads", async () => {
    const calls: Call[] = [];
    const read = createElevenLabsAllowanceReader({ apiKey: "key", fetch: fakeFetch(calls) });
    await Promise.all([read(), read(), read()]);
    assert.equal(calls.length, 1);
  });

  it("is null on a refusal, bad body or network error, and waits a minute to retry", async () => {
    const calls: Call[] = [];
    let now = 0;
    const refused = createElevenLabsAllowanceReader({
      apiKey: "key",
      fetch: fakeFetch(calls, 401),
      now: () => now,
    });
    assert.equal(await refused(), null);
    now = 30_000;
    assert.equal(await refused(), null);
    assert.equal(calls.length, 1);
    now = 60_000;
    await refused();
    assert.equal(calls.length, 2);

    const bad = createElevenLabsAllowanceReader({
      apiKey: "key",
      fetch: fakeFetch([], 200, { character_count: "lots" }),
    });
    assert.equal(await bad(), null);
    const offline = createElevenLabsAllowanceReader({
      apiKey: "key",
      fetch: async () => {
        throw new Error("offline");
      },
    });
    assert.equal(await offline(), null);
  });

  it("is only configured alongside NOLAN's ElevenLabs voice", () => {
    assert.equal(createElevenLabsAllowanceReaderFromEnv({}), null);
    assert.equal(createElevenLabsAllowanceReaderFromEnv({ ELEVENLABS_API_KEY: "key" }), null);
    assert.equal(
      typeof createElevenLabsAllowanceReaderFromEnv({
        ELEVENLABS_API_KEY: "key",
        JARVIS_ELEVENLABS_VOICE_ID: "o9x3AEQnAm0kMRpZxPO2",
      }),
      "function",
    );
  });
});

describe("the voice allowance on the Limits page", () => {
  it("is OK with plenty left and says how much", () => {
    const entry = speechAllowanceEntry({ used: 1000, limit: 34810, resetsAt: 1_799_119_195_000 });
    assert.equal(entry.chip, "OK");
    assert.equal(entry.used, 1000);
    assert.equal(entry.limit, 34810);
    assert.match(entry.detail, /^33,810 of 34,810 characters left this month\.$/);
    assert.match(entry.resetPeriod, /^Monthly, next \d{4}-\d{2}-\d{2}$/);
  });

  it("warns at 80% used and stops when the allowance is gone", () => {
    const low = speechAllowanceEntry({ used: 28000, limit: 34810, resetsAt: null });
    assert.equal(low.chip, "WARN");
    assert.match(low.detail, /Running low\./);
    assert.equal(low.resetPeriod, "Monthly");
    const gone = speechAllowanceEntry({ used: 34810, limit: 34810, resetsAt: null });
    assert.equal(gone.chip, "STOPPED");
    assert.match(gone.detail, /^0 of 34,810 .* browser voice until it resets\.$/);
  });

  it("is UNKNOWN when unread, and lifts the HUD chip to match", async () => {
    assert.equal(speechAllowanceEntry(null).chip, "UNKNOWN");
    const reader = createLimitsReader({
      http: null,
      voice: null,
      modelBudget: null,
      speechAllowance: async () => ({ used: 30000, limit: 34810, resetsAt: null }),
    });
    const model = await reader();
    assert.equal(model.nowChip.state, "WARN");
    assert.equal(model.enforcedLimits[0]!.id, "voice-characters");
    const failing = createLimitsReader({
      http: null,
      voice: null,
      modelBudget: null,
      speechAllowance: async () => {
        throw new Error("boom");
      },
    });
    assert.equal((await failing()).nowChip.state, "UNKNOWN");
  });
});
