import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { RegisterQuoteSummary } from "../src/briefs/lifecycleBriefQuotes.js";
import { InMemoryErrandStore } from "../src/errands/inMemoryErrandStore.js";
import type { QuoteSnapshot } from "../src/quotes/quoteLifecycle.js";
import type { RecordQuoteExternalSendInput } from "../src/quotes/quoteRepository.js";
import { AuthoritativeVoiceCompletionResolver } from "../src/voice/voiceCompletion.js";
import {
  MARK_QUOTE_SENT_COMMAND,
  MARK_QUOTE_SENT_COMMAND_ID,
  RECORD_QUOTE_OUTCOME_COMMAND,
  RECORD_QUOTE_OUTCOME_COMMAND_ID,
  classifyVoiceDictation,
} from "../src/voice/voiceDictation.js";
import { VoiceDirectWriter } from "../src/voice/voiceDirectWrite.js";
import { AbsentHardwareProvider } from "../src/voice/voiceHardware.js";
import { safeWriteArguments } from "../src/voice/voiceSafeWrite.js";
import { VoiceSession } from "../src/voice/voiceSession.js";

const NOW = Date.parse("2026-12-02T03:00:00Z");
const DAY = 86_400_000;
const due = { now: NOW, timezone: "Australia/Melbourne" };

function row(overrides: Partial<RegisterQuoteSummary> = {}): RegisterQuoteSummary {
  return {
    quoteId: "q-1042",
    clientId: "client-smith",
    number: "Q-1042",
    currentRevision: 2,
    aggregateVersion: 4,
    revisionStatus: "finalized",
    commercialStatus: "open",
    total: 4800,
    currency: "AUD",
    updatedAt: 1,
    ...overrides,
  };
}

function resolver(rows: RegisterQuoteSummary[], clientName?: string) {
  return new AuthoritativeVoiceCompletionResolver({
    quotes: async () => rows,
    clients: {
      get: async (id: string) =>
        clientName === undefined
          ? null
          : { id, name: clientName, contacts: [], createdAt: 1, updatedAt: 1 },
    },
  });
}

describe("spoken quote sends: grammar", () => {
  const capture = (text: string) => classifyVoiceDictation(text, "client", due);

  it("captures a past-tense send with the number, recipient and day", () => {
    const sent = capture("I sent quote 1042 to Smith");
    assert.equal(sent.status, "captured");
    if (sent.status !== "captured") return;
    assert.equal(sent.dictation.command.id, MARK_QUOTE_SENT_COMMAND_ID);
    assert.deepEqual(sent.dictation.capture, { title: "1042", sentAt: NOW, recipient: "Smith" });

    const yesterday = capture("i emailed quote Q-1042 yesterday");
    assert.equal(yesterday.status === "captured" && yesterday.dictation.capture.sentAt, NOW - DAY);
    assert.equal(yesterday.status === "captured" && yesterday.dictation.capture.title, "Q-1042");

    const marked = capture("mark quote 1042 as sent to smith@example.com");
    assert.equal(
      marked.status === "captured" && marked.dictation.capture.recipient,
      "smith@example.com",
    );
  });

  it("never captures a plan, a negation, a missing number or a chained action", () => {
    assert.equal(capture("I'll send quote 1042").status, "none");
    assert.equal(capture("I will send the quote").status, "none");
    assert.equal(capture("I sent the quote").status, "none");
    assert.equal(capture("I didnt send quote 1042").status, "none");
    assert.equal(capture("I sent quote 1042 to Smith and pay the invoice").status, "rejected");
    assert.equal(capture("I sent quote 1042 to nolan").status, "rejected");
    // Without the owner clock a send time cannot be recorded.
    assert.equal(classifyVoiceDictation("I sent quote 1042", "client").status, "rejected");
    assert.equal(classifyVoiceDictation("I sent quote 1042", "workshop", due).status, "none");
  });
});

describe("spoken quote sends: resolving the quote", () => {
  it("matches the whole number first, then its digits, with the client as the default recipient", async () => {
    const found = await resolver([row()], "Smith Fencing").resolve({
      kind: "quote",
      reference: "1042",
    });
    assert.deepEqual(found, {
      status: "found",
      target: {
        kind: "quote",
        id: "q-1042",
        title: "Q-1042",
        revision: 2,
        defaultRecipient: "Smith Fencing",
      },
    });
    const exact = await resolver([row(), row({ quoteId: "b", number: "B-1042" })]).resolve({
      kind: "quote",
      reference: "Q-1042",
    });
    assert.equal(exact.status === "found" && exact.target.id, "q-1042");
  });

  it("refuses ties, unknown numbers, drafts and answered quotes, saying why", async () => {
    const tie = await resolver([row(), row({ quoteId: "b", number: "B-1042" })]).resolve({
      kind: "quote",
      reference: "1042",
    });
    assert.match(tie.status === "unresolved" ? tie.reason : "", /2 quotes match 1042/);
    const none = await resolver([row()]).resolve({ kind: "quote", reference: "9999" });
    assert.match(none.status === "unresolved" ? none.reason : "", /No quote numbered 9999/);
    const draft = await resolver([row({ revisionStatus: "draft" })]).resolve({
      kind: "quote",
      reference: "1042",
    });
    assert.match(draft.status === "unresolved" ? draft.reason : "", /still a draft/);
    const accepted = await resolver([row({ commercialStatus: "accepted" })]).resolve({
      kind: "quote",
      reference: "1042",
    });
    assert.match(accepted.status === "unresolved" ? accepted.reason : "", /already accepted/);
    const offline = await new AuthoritativeVoiceCompletionResolver({}).resolve({
      kind: "quote",
      reference: "1042",
    });
    assert.match(offline.status === "unresolved" ? offline.reason : "", /not connected/);
  });
});

describe("spoken quote sends: the session", () => {
  const session = (rows: RegisterQuoteSummary[], clientName?: string) =>
    new VoiceSession({
      profile: "client",
      provider: new AbsentHardwareProvider(),
      completions: resolver(rows, clientName),
      clock: () => NOW,
      timezone: "Australia/Melbourne",
    });

  it("arms the resolved quote with its revision, recipient and send time", async () => {
    const out = await session([row()]).handle({
      transcript: "I sent quote 1042 to Smith",
      isFinal: true,
      wakeAuthorized: true,
    });
    assert.equal(out.decision, "awaiting-confirmation");
    assert.deepEqual("capture" in out ? out.capture : undefined, {
      title: "Q-1042",
      targetId: "q-1042",
      targetRevision: 2,
      recipient: "Smith",
      sentAt: NOW,
    });
  });

  it("uses the client's name when none is spoken, and asks when there is none", async () => {
    const named = await session([row()], "Smith Fencing").handle({
      transcript: "I sent quote 1042",
      isFinal: true,
      wakeAuthorized: true,
    });
    assert.equal("capture" in named ? named.capture?.recipient : undefined, "Smith Fencing");
    const unnamed = await session([row()]).handle({
      transcript: "I sent quote 1042",
      isFinal: true,
      wakeAuthorized: true,
    });
    assert.equal(unnamed.decision, "completion-unresolved");
    assert.match("reason" in unnamed ? String(unnamed.reason) : "", /Who did quote Q-1042 go to/);
  });
});

describe("spoken quote sends: arguments and the direct write", () => {
  const captured = {
    title: "Q-1042",
    targetId: "q-1042",
    targetRevision: 2,
    recipient: "Smith",
    sentAt: NOW,
  };

  it("passes exactly the resolved quote to the write, and keeps quote fields off other writes", () => {
    assert.deepEqual(safeWriteArguments(MARK_QUOTE_SENT_COMMAND, captured), {
      quoteId: "q-1042",
      revision: 2,
      recipient: "Smith",
      sentAt: NOW,
    });
    assert.equal(
      safeWriteArguments(MARK_QUOTE_SENT_COMMAND, { ...captured, recipient: " " }),
      undefined,
    );
    assert.equal(
      safeWriteArguments(MARK_QUOTE_SENT_COMMAND, { ...captured, targetRevision: undefined }),
      undefined,
    );
  });

  function quoteStore(previous?: RecordQuoteExternalSendInput) {
    const calls: Array<{ op: string; input: unknown }> = [];
    const snapshotWith = (send?: RecordQuoteExternalSendInput) =>
      ({
        aggregate: {},
        revision: send ? { externalSend: { ...send, recordedAt: 1 } } : {},
      }) as unknown as QuoteSnapshot;
    return {
      calls,
      store: {
        async getQuote() {
          return snapshotWith(previous);
        },
        async recordExternalSend(input: RecordQuoteExternalSendInput) {
          calls.push({ op: "record", input });
          return snapshotWith(input);
        },
        async clearExternalSend(input: { quoteId: string; revision: number }) {
          calls.push({ op: "clear", input });
          return snapshotWith();
        },
      },
    };
  }

  function writer(store: ReturnType<typeof quoteStore>["store"]) {
    return new VoiceDirectWriter({
      tasks: {} as never,
      reminders: {} as never,
      errands: new InMemoryErrandStore(),
      quotes: store,
      clock: () => NOW,
      undoWindowMs: 60_000,
    });
  }

  it("records the send as spoken by voice, and undo clears it", async () => {
    const { calls, store } = quoteStore();
    const direct = writer(store);
    const session = {};
    const saved = await direct.write({
      session,
      sessionId: "s",
      projectId: "voice-1",
      command: MARK_QUOTE_SENT_COMMAND,
      capture: captured,
    });
    assert.equal(saved.status, "saved");
    assert.deepEqual(calls[0], {
      op: "record",
      input: {
        quoteId: "q-1042",
        revision: 2,
        sentAt: NOW,
        recipient: "Smith",
        recordedVia: "voice",
      },
    });
    assert.equal((await direct.undo(session)).status, "undone");
    assert.deepEqual(calls[1], { op: "clear", input: { quoteId: "q-1042", revision: 2 } });
  });

  it("undo restores an earlier hand-marked send instead of clearing it", async () => {
    const earlier: RecordQuoteExternalSendInput = {
      quoteId: "q-1042",
      revision: 2,
      sentAt: NOW - 3 * DAY,
      recipient: "Lee",
      recordedVia: "hud",
    };
    const { calls, store } = quoteStore(earlier);
    const direct = writer(store);
    const session = {};
    await direct.write({
      session,
      sessionId: "s",
      projectId: "voice-1",
      command: MARK_QUOTE_SENT_COMMAND,
      capture: captured,
    });
    await direct.undo(session);
    assert.deepEqual(calls[1], {
      op: "record",
      input: {
        quoteId: "q-1042",
        revision: 2,
        sentAt: NOW - 3 * DAY,
        recipient: "Lee",
        recordedVia: "hud",
      },
    });
  });

  it("refuses plainly when quotes cannot be recorded", async () => {
    const direct = new VoiceDirectWriter({
      tasks: {} as never,
      reminders: {} as never,
      errands: new InMemoryErrandStore(),
    });
    const result = await direct.write({
      session: {},
      sessionId: "s",
      projectId: "voice-1",
      command: MARK_QUOTE_SENT_COMMAND,
      capture: captured,
    });
    assert.deepEqual(result, {
      status: "refused",
      reason: "I couldn't record that quote as sent.",
    });
  });
});

describe("spoken quote outcomes", () => {
  const capture = (text: string) => classifyVoiceDictation(text, "client", due);

  it("hears accepted and declined in passive, active and mark forms", () => {
    for (const [text, outcome] of [
      ["quote 1042 was accepted", "accepted"],
      ["the quote 1042 got knocked back", "declined"],
      ["smith accepted quote 1042", "accepted"],
      ["they turned down quote Q-1042", "declined"],
      ["mark quote 1042 as declined", "declined"],
    ] as const) {
      const result = capture(text);
      assert.equal(result.status, "captured", text);
      if (result.status !== "captured") continue;
      assert.equal(result.dictation.command.id, RECORD_QUOTE_OUTCOME_COMMAND_ID);
      assert.equal(result.dictation.capture.outcome, outcome, text);
    }
  });

  it("never records a negation, a missing number or a wake word in the subject", () => {
    assert.notEqual(capture("quote 1042 wasn't accepted").status, "captured");
    assert.notEqual(capture("smith hasn't accepted quote 1042").status, "captured");
    assert.equal(capture("the quote was accepted").status, "none");
    assert.notEqual(capture("nolan accepted quote 1042").status, "captured");
  });

  it("arms the resolved open quote with its revision and outcome", async () => {
    const s = new VoiceSession({
      profile: "client",
      provider: new AbsentHardwareProvider(),
      completions: resolver([row()]),
      clock: () => NOW,
      timezone: "Australia/Melbourne",
    });
    const out = await s.handle({
      transcript: "quote 1042 was accepted",
      isFinal: true,
      wakeAuthorized: true,
    });
    assert.deepEqual("capture" in out ? out.capture : undefined, {
      title: "Q-1042",
      targetId: "q-1042",
      targetRevision: 2,
      outcome: "accepted",
    });
    assert.deepEqual(
      safeWriteArguments(RECORD_QUOTE_OUTCOME_COMMAND, "capture" in out ? out.capture : undefined),
      { quoteId: "q-1042", revision: 2, outcome: "accepted" },
    );
  });

  it("records the outcome against the current version, and undo reopens it", async () => {
    const calls: Array<{ op: string; input: unknown }> = [];
    let version = 4;
    const snapshot = () =>
      ({ aggregate: { aggregateVersion: version }, revision: {} }) as unknown as QuoteSnapshot;
    const direct = new VoiceDirectWriter({
      tasks: {} as never,
      reminders: {} as never,
      errands: new InMemoryErrandStore(),
      quotes: {
        getQuote: async () => snapshot(),
        recordExternalSend: async () => snapshot(),
        clearExternalSend: async () => snapshot(),
        recordCommercialOutcome: async (input) => {
          calls.push({ op: "record", input });
          version += 1;
          return snapshot();
        },
        reopenCommercialOutcome: async (input) => {
          calls.push({ op: "reopen", input });
          version += 1;
          return snapshot();
        },
      },
      clock: () => NOW,
      undoWindowMs: 60_000,
    });
    const session = {};
    const saved = await direct.write({
      session,
      sessionId: "s",
      projectId: "voice-1",
      command: RECORD_QUOTE_OUTCOME_COMMAND,
      capture: { title: "Q-1042", targetId: "q-1042", targetRevision: 2, outcome: "accepted" },
    });
    assert.equal(saved.status, "saved");
    assert.deepEqual(calls[0], {
      op: "record",
      input: { quoteId: "q-1042", revision: 2, expectedAggregateVersion: 4, outcome: "accepted" },
    });
    assert.equal((await direct.undo(session)).status, "undone");
    assert.deepEqual(calls[1], {
      op: "reopen",
      input: { quoteId: "q-1042", revision: 2, expectedAggregateVersion: 5 },
    });
  });
});
