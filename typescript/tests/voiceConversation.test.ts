import assert from "node:assert/strict";
import { it } from "node:test";

import {
  VoiceConversationService,
  isSpokenQuestion,
  speechDecision,
  type ConversationReasonerInput,
  type VoiceConversationReasoner,
} from "../src/voice/voiceConversation.js";
import { resolveVoiceConversationStatus } from "../src/voice/voiceConversationFactory.js";
import { AbsentHardwareProvider } from "../src/voice/voiceHardware.js";
import type { VoiceQueryAnswer } from "../src/voice/voiceQuery.js";
import { VoiceSession } from "../src/voice/voiceSession.js";
import { VoiceSessionRegistry } from "../src/voice/voiceSessionRegistry.js";

function session() {
  return new VoiceSession({
    profile: "client",
    provider: new AbsentHardwareProvider(),
    queries: {
      answer: async () => ({
        status: "answered",
        answer: "No unpaid invoices.",
      }),
    },
  });
}

it("requires explicit provider selection and a process credential without exposing it", () => {
  assert.deepEqual(resolveVoiceConversationStatus({ ANTHROPIC_API_KEY: "test-secret" }), {
    status: "not-configured",
    provider: null,
    model: null,
    reason: "Voice conversation is disabled.",
  });
  assert.equal(
    resolveVoiceConversationStatus({
      JARVIS_VOICE_CONVERSATION_PROVIDER: "other",
      ANTHROPIC_API_KEY: "test-secret",
    }).reason,
    "Unsupported JARVIS_VOICE_CONVERSATION_PROVIDER value.",
  );
  assert.equal(
    resolveVoiceConversationStatus({ JARVIS_VOICE_CONVERSATION_PROVIDER: "anthropic" }).status,
    "not-configured",
  );
  assert.equal(
    resolveVoiceConversationStatus({
      JARVIS_VOICE_CONVERSATION_PROVIDER: "anthropic",
      ANTHROPIC_AUTH_TOKEN: "test-token",
    }).status,
    "configured",
  );
  const configured = resolveVoiceConversationStatus({
    JARVIS_VOICE_CONVERSATION_PROVIDER: "anthropic",
    ANTHROPIC_API_KEY: "test-secret",
  });
  assert.deepEqual(configured, {
    status: "configured",
    provider: "anthropic",
    model: "claude-opus-5-5",
    reason: "Configured; no live provider probe has been performed.",
  });
  assert.ok(!JSON.stringify(configured).includes("test-secret"));
});

it("bounds utterances, rolling calls, replies, context and read-only query access", async () => {
  let now = 1000;
  const seen: string[][] = [];
  const reasoner: VoiceConversationReasoner = {
    reply: async (input) => {
      seen.push(input.history.map((message) => message.content));
      assert.deepEqual(await input.query("client.unpaid-invoices"), {
        status: "answered",
        answer: "No unpaid invoices.",
      });
      return { status: "answered", reply: "None owing, boss." };
    },
  };
  const service = new VoiceConversationService({
    reasoner,
    clock: () => now,
    maxCallsPerHour: 2,
    maxUtteranceLength: 12,
    maxReplyLength: 20,
    historyLimit: 2,
  });
  const s = session();
  assert.deepEqual(await service.respond({ session: s, transcript: "x".repeat(13) }), {
    status: "unavailable",
    reason: "too-long",
  });
  assert.deepEqual(await service.respond({ session: s, transcript: "one" }), {
    status: "answered",
    reply: "None owing, boss.",
  });
  assert.deepEqual(await service.respond({ session: s, transcript: "two" }), {
    status: "answered",
    reply: "None owing, boss.",
  });
  assert.deepEqual(seen, [[], ["one", "None owing, boss."]]);
  assert.deepEqual(
    service.history(s).map((m) => m.content),
    ["two", "None owing, boss."],
  );
  assert.deepEqual(await service.respond({ session: s, transcript: "three" }), {
    status: "unavailable",
    reason: "rate-limited",
  });
  now += 3_600_001;
  assert.equal((await service.respond({ session: s, transcript: "three" })).status, "answered");
  service.clear(s);
  assert.deepEqual(service.history(s), []);
});

it("drops context when a voice session ends, expires or is evicted", async () => {
  let now = 100;
  let nextId = 0;
  const service = new VoiceConversationService({
    reasoner: { reply: async () => ({ status: "answered", reply: "Hello." }) },
  });
  const registry = new VoiceSessionRegistry({
    provider: new AbsentHardwareProvider(),
    clock: () => now,
    ttlMs: 10,
    maxSessions: 1,
    idFactory: () => String(++nextId),
  });
  registry.onRemove((s) => service.clear(s));
  const first = registry.create("client");
  const s1 = registry.get(first.id)!;
  await service.respond({ session: s1, transcript: "hello" });
  assert.equal(service.history(s1).length, 2);
  registry.end(first.id);
  assert.deepEqual(service.history(s1), []);
  const second = registry.create("client");
  const s2 = registry.get(second.id)!;
  await service.respond({ session: s2, transcript: "hello" });
  now += 11;
  assert.equal(registry.get(second.id), undefined);
  assert.deepEqual(service.history(s2), []);
  const third = registry.create("client");
  const s3 = registry.get(third.id)!;
  await service.respond({ session: s3, transcript: "hello" });
  registry.create("client");
  assert.deepEqual(service.history(s3), []);
});

it("clears history at TTL expiry through the sweep, with no later registry call", async () => {
  let now = 100;
  const service = new VoiceConversationService({
    reasoner: { reply: async () => ({ status: "answered", reply: "Hello." }) },
  });
  const registry = new VoiceSessionRegistry({
    provider: new AbsentHardwareProvider(),
    clock: () => now,
    ttlMs: 10,
    sweepIntervalMs: 5,
  });
  registry.onRemove((s) => service.clear(s));
  const created = registry.create("client");
  const s = registry.get(created.id)!;
  await service.respond({ session: s, transcript: "hello" });
  assert.equal(service.history(s).length, 2);
  now += 100;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(registry.size(), 0);
  assert.deepEqual(service.history(s), []);
});

it("denies queries and further model calls once the turn is no longer live", async () => {
  let live = true;
  const outcomes: unknown[] = [];
  const service = new VoiceConversationService({
    reasoner: {
      reply: async (input) => {
        live = false;
        outcomes.push(
          (await input.query("client.unpaid-invoices")).status,
          input.reserveNextCall(),
        );
        return { status: "answered", reply: "Hello." };
      },
    },
  });
  assert.deepEqual(
    await service.respond({ session: session(), transcript: "hi", live: () => live }),
    { status: "unavailable", reason: "unavailable" },
  );
  assert.deepEqual(outcomes, ["unavailable", false]);
});

it("aborts an in-flight reasoner when its session context is cleared", async () => {
  let observedSignal: AbortSignal | undefined;
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const service = new VoiceConversationService({
    reasoner: {
      reply: async ({ signal }) => {
        observedSignal = signal;
        await gate;
        return { status: "answered", reply: "Too late." };
      },
    },
  });
  const s = session();
  const pending = service.respond({ session: s, transcript: "hello" });
  await Promise.resolve();
  assert.equal(observedSignal?.aborted, false);
  service.clear(s);
  assert.equal(observedSignal?.aborted, true);
  finish();
  assert.deepEqual(await pending, { status: "unavailable", reason: "unavailable" });
  assert.deepEqual(service.history(s), []);
});

/** Drives the real service end to end with a stubbed reasoner and per-command read model. */
function harness(
  model: Record<string, () => VoiceQueryAnswer> = {},
  options: { maxReplyLength?: number } = {},
) {
  const state = { reply: "", queried: [] as string[], reads: [] as string[] };
  const service = new VoiceConversationService({
    ...options,
    reasoner: {
      reply: async (input) => {
        for (const id of state.queried) await input.query(id);
        return { status: "answered", reply: state.reply };
      },
    },
  });
  const s = new VoiceSession({
    profile: "client",
    provider: new AbsentHardwareProvider(),
    queries: {
      answer: async ({ commandId }) => {
        state.reads.push(commandId);
        return (
          model[commandId]?.() ?? { status: "unavailable", reason: `${commandId} unreadable.` }
        );
      },
    },
  });
  const ask = async (reply: string, queried: string[] = []) => {
    state.reply = reply;
    state.queried = queried;
    return service.respond({ session: s, transcript: "status?" });
  };
  return { ask, state, service, s };
}

const UNPAID = "client.unpaid-invoices";
const SCHEDULE = "client.todays-schedule";
const ok = (answer: string) => (): VoiceQueryAnswer => ({ status: "answered", answer });
const down = (reason: string) => (): VoiceQueryAnswer => ({ status: "unavailable", reason });

it("speaks the model's own answer to a general question, with no lookup needed", async () => {
  const { ask, state, service, s } = harness();
  const reply = "Eucalypts shed limbs in the heat. It's called summer branch drop.";
  assert.deepEqual(await ask(reply), { status: "answered", reply });
  assert.deepEqual(state.reads, []);
  assert.deepEqual(
    service.history(s).map((m) => m.content),
    ["status?", reply],
    "the answer is remembered, so a follow-up makes sense",
  );
});

it("answers one question from several lookups, even when one source is down", async () => {
  const { ask, state } = harness({
    [UNPAID]: ok("No unpaid invoices."),
    [SCHEDULE]: down("Schedule unreadable."),
  });
  const reply = "Nobody owes you anything, but I couldn't check the schedule.";
  assert.deepEqual(await ask(reply, [UNPAID, SCHEDULE]), { status: "answered", reply });
  assert.deepEqual(state.reads, [UNPAID, SCHEDULE]);
});

it("an over-long reply ends at its last whole sentence, never mid-thought", () => {
  assert.deepEqual(speechDecision("One. Two is long.", 17), {
    status: "answered",
    reply: "One. Two is long.",
  });
  assert.deepEqual(speechDecision("Costs 3.5 grand. Then it goes on", 20), {
    status: "answered",
    reply: "Costs 3.5 grand.",
  });
  assert.deepEqual(speechDecision("x".repeat(30), 20), {
    status: "unavailable",
    reason: "reply-too-long",
  });
  assert.deepEqual(speechDecision("  ", 20), { status: "unavailable", reason: "provider-error" });
});

it("tells the model the owner's local time", async () => {
  let clock: ConversationReasonerInput["clock"];
  const service = new VoiceConversationService({
    reasoner: {
      reply: async (input) => {
        clock = input.clock;
        return { status: "answered", reply: "Friday." };
      },
    },
  });
  const s = new VoiceSession({
    profile: "client",
    provider: new AbsentHardwareProvider(),
    clock: () => 1234,
    timezone: "Australia/Melbourne",
  });
  await service.respond({ session: s, transcript: "what day is it" });
  assert.deepEqual(clock, { now: 1234, timezone: "Australia/Melbourne" });
});

it("recognises questions, and leaves requests to the guarded command grammar", () => {
  for (const q of [
    "which quotes are still waiting on an answer?",
    "and how would I spot one?",
    "what's the weather tomorrow",
    "should I chase Dave",
  ])
    assert.equal(isSpokenQuestion(q), true, q);
  for (const r of [
    "add a task: what to buy",
    "can you add a task",
    "remind me to cancel",
    "send the quote",
    "whatever",
    "island bench quote",
  ])
    assert.equal(isSpokenQuestion(r), false, r);
});

it("a proposal is refused if any lookup rode along with it", async () => {
  const service = new VoiceConversationService({
    reasoner: {
      reply: async (input) => {
        await input.query(UNPAID);
        return { status: "proposed", proposal: { action: "add_errand", title: "Milk" } };
      },
    },
  });
  assert.deepEqual(await service.respond({ session: session(), transcript: "milk" }), {
    status: "unavailable",
    reason: "tool-limit",
  });
});

it("sweeps expiry only while sessions exist and disposal stops the timer", async () => {
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  const live = new Set<object>();
  let unref = 0;
  globalThis.setInterval = ((fn: () => void) => {
    const handle = { fn, unref: () => ((unref += 1), handle) };
    live.add(handle);
    return handle;
  }) as unknown as typeof setInterval;
  globalThis.clearInterval = ((handle: object) => void live.delete(handle)) as typeof clearInterval;
  try {
    let now = 0;
    const removed: unknown[] = [];
    const registry = new VoiceSessionRegistry({
      provider: new AbsentHardwareProvider(),
      clock: () => now,
      ttlMs: 10,
      sweepIntervalMs: 5,
    });
    registry.onRemove((x) => removed.push(x));
    assert.equal(live.size, 0, "an idle registry holds no timer");
    registry.create("client");
    assert.equal(live.size, 1);
    assert.equal(unref, 1, "timer never keeps the process alive");
    registry.create("client");
    assert.equal(live.size, 1, "one timer for many sessions");
    const [timer] = [...live] as { fn: () => void }[];
    now = 11;
    timer!.fn();
    assert.equal(removed.length, 2);
    assert.equal(registry.size(), 0);
    assert.equal(live.size, 0, "timer released once the last session expires");
    registry.create("client");
    assert.equal(live.size, 1);
    registry.dispose();
    assert.equal(live.size, 0);
    assert.equal(registry.size(), 0);
    assert.equal(removed.length, 3, "dispose notifies the removal listener");
    registry.dispose();
    assert.equal(live.size, 0);
  } finally {
    globalThis.setInterval = realSet;
    globalThis.clearInterval = realClear;
  }
});

it("a disallowed trailer.status query never reaches the read model", async () => {
  const seen: VoiceQueryAnswer[] = [];
  let reads = 0;
  const service = new VoiceConversationService({
    reasoner: {
      reply: async (input) => {
        seen.push(await input.query("trailer.status"));
        return { status: "answered", reply: "I can't check the trailer from here." };
      },
    },
  });
  const s = new VoiceSession({
    profile: "client",
    provider: new AbsentHardwareProvider(),
    queries: {
      answer: async () => {
        reads += 1;
        return { status: "answered", answer: "leak" };
      },
    },
  });
  await service.respond({ session: s, transcript: "status?" });
  assert.deepEqual(seen, [{ status: "unavailable", reason: "Voice query unavailable." }]);
  assert.equal(reads, 0);
});

it("a provider error is reported as one, whatever was looked up first", async () => {
  const service = new VoiceConversationService({
    reasoner: {
      reply: async (input) => {
        await input.query(UNPAID);
        input.rejectMalformedRequest();
        return { status: "unavailable", reason: "provider-error" };
      },
    },
  });
  assert.deepEqual(await service.respond({ session: session(), transcript: "status?" }), {
    status: "unavailable",
    reason: "provider-error",
  });
});

it("reports its hourly call budget and when a turn was last refused for rate", async () => {
  let now = 10_000;
  const service = new VoiceConversationService({
    reasoner: { reply: async () => ({ status: "answered", reply: "Hello." }) },
    maxCallsPerHour: 2,
    clock: () => now,
  });
  assert.deepEqual(service.usage(), {
    used: 0,
    limit: 2,
    windowMs: 3_600_000,
    lastRateLimitedAt: null,
  });
  await service.respond({ session: session(), transcript: "one" });
  await service.respond({ session: session(), transcript: "two" });
  assert.equal(service.usage().used, 2);
  now += 5;
  assert.deepEqual(await service.respond({ session: session(), transcript: "three" }), {
    status: "unavailable",
    reason: "rate-limited",
  });
  assert.equal(service.usage().lastRateLimitedAt, now);
  now += 3_600_001;
  assert.equal(service.usage().used, 0);

  const providerLimited = new VoiceConversationService({
    reasoner: { reply: async () => ({ status: "unavailable", reason: "rate-limited" }) },
    clock: () => 42,
  });
  await providerLimited.respond({ session: session(), transcript: "hi" });
  assert.equal(providerLimited.usage().lastRateLimitedAt, 42);
});

it("does not expose local conversation failures or blank replies", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  for (const cause of ["conversation", "empty-answer"]) {
    const service = new VoiceConversationService({
      reasoner: {
        reply: async () => {
          if (cause === "conversation") throw new Error("private");
          return { status: "answered", reply: "   " };
        },
      },
      maxCallsPerHour: 2,
      maxUtteranceLength: 100,
      maxReplyLength: 100,
    });
    assert.deepEqual(await service.respond({ session: session(), transcript: "private" }), {
      status: "unavailable",
      reason: "provider-error",
    });
    assert.deepEqual(
      warn.mock.calls.map((call) => call.arguments),
      [[`[VoiceReply] provider-error cause=${cause}`]],
    );
    warn.mock.resetCalls();
  }
});
