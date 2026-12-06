import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { RegisterQuoteSummary } from "../src/briefs/lifecycleBriefQuotes.js";
import { quoteFollowUps } from "../src/quotes/quoteFollowUp.js";
import {
  createAuthoritativeVoiceQueries,
  quoteFollowUpAnswer,
  type AuthoritativeVoiceQuerySources,
} from "../src/voice/authoritativeVoiceQuery.js";

// 2 Dec 2026, 10:00 in Melbourne.
const NOW = Date.parse("2026-12-01T23:00:00Z");
const RULES = { timezone: "Australia/Melbourne" };

function row(overrides: Partial<RegisterQuoteSummary> = {}): RegisterQuoteSummary {
  return {
    quoteId: "q-1",
    clientId: "c-1",
    number: "Q-1042",
    currentRevision: 1,
    aggregateVersion: 3,
    revisionStatus: "finalized",
    commercialStatus: "open",
    total: 4800,
    currency: "AUD",
    updatedAt: 1,
    ...overrides,
  };
}

const sentDaysAgo = (days: number, to = "client@example.com") => ({
  at: new Date(NOW - days * 86_400_000).toISOString(),
  to,
  source: "jarvis" as const,
});

describe("quote follow-ups from the lifecycle register", () => {
  it("lists sent, open quotes once 7 days have passed, oldest send first", () => {
    const followUps = quoteFollowUps(
      [
        row({ quoteId: "a", number: "Q-A", sent: sentDaysAgo(9) }),
        row({ quoteId: "b", number: "Q-B", sent: sentDaysAgo(12) }),
        row({ quoteId: "c", number: "Q-C", sent: sentDaysAgo(6) }),
        row({ quoteId: "d", number: "Q-D", sent: sentDaysAgo(7) }),
      ],
      NOW,
      RULES,
    );
    assert.deepEqual(
      followUps.due.map((item) => [item.number, item.daysSinceSent]),
      [
        ["Q-B", 12],
        ["Q-A", 9],
        ["Q-D", 7],
      ],
    );
    assert.equal(followUps.due[0]?.sentTo, "client@example.com");
  });

  it("never lists drafts, unsent quotes, or quotes already answered", () => {
    const followUps = quoteFollowUps(
      [
        row({ quoteId: "draft", revisionStatus: "draft", sent: sentDaysAgo(20) }),
        row({ quoteId: "reviewed", revisionStatus: "reviewed", sent: sentDaysAgo(20) }),
        row({ quoteId: "unsent" }),
        row({ quoteId: "accepted", commercialStatus: "accepted", sent: sentDaysAgo(20) }),
        row({ quoteId: "declined", commercialStatus: "declined", sent: sentDaysAgo(20) }),
        row({ quoteId: "expired", commercialStatus: "expired", sent: sentDaysAgo(20) }),
      ],
      NOW,
      RULES,
    );
    assert.deepEqual(followUps, { due: [], expiring: [] });
  });

  it("warns about open quotes expiring within 7 days, soonest first, sent or not", () => {
    const followUps = quoteFollowUps(
      [
        row({ quoteId: "far", number: "Q-FAR", validUntil: "2026-12-10" }),
        row({ quoteId: "week", number: "Q-WEEK", validUntil: "2026-12-09" }),
        row({ quoteId: "today", number: "Q-TODAY", validUntil: "2026-12-02" }),
        row({ quoteId: "gone", number: "Q-GONE", validUntil: "2026-12-01" }),
        row({ quoteId: "sent", number: "Q-SENT", validUntil: "2026-12-05", sent: sentDaysAgo(2) }),
      ],
      NOW,
      RULES,
    );
    assert.deepEqual(
      followUps.expiring.map((item) => [item.number, item.daysToExpiry]),
      [
        ["Q-TODAY", 0],
        ["Q-SENT", 3],
        ["Q-WEEK", 7],
      ],
    );
    assert.deepEqual(followUps.due, []);
  });
});

describe("spoken quote follow-up", () => {
  it("says when nothing needs chasing", () => {
    assert.equal(quoteFollowUpAnswer({ due: [], expiring: [] }), "No quotes need a follow-up.");
  });

  it("reads each due quote with its amount and age, then expiring ones not already said", () => {
    const followUps = quoteFollowUps(
      [
        row({ quoteId: "a", number: "Q-1042", total: 4800, sent: sentDaysAgo(9) }),
        row({
          quoteId: "b",
          number: "Q-1039",
          total: 1250,
          sent: sentDaysAgo(12),
          validUntil: "2026-12-04",
        }),
        row({ quoteId: "c", number: "Q-1050", total: 900, validUntil: "2026-12-02" }),
      ],
      NOW,
      RULES,
    );
    assert.equal(
      quoteFollowUpAnswer(followUps),
      "Two quotes need a follow-up: Q-1039, $1,250.00, sent 12 days ago, expires Friday 4 December; Q-1042, $4,800.00, sent nine days ago. " +
        "One open quote expires within a week: Q-1050, $900.00, expires today.",
    );
  });
});

describe("voice quote follow-up and the rundown", () => {
  const boom = (name: string) => async () => {
    throw new Error(`${name} must not be read`);
  };
  function sources(
    overrides: Partial<AuthoritativeVoiceQuerySources> = {},
  ): AuthoritativeVoiceQuerySources {
    return {
      timezone: "Australia/Melbourne",
      tasks: { listTasks: async () => [] },
      reminders: { listReminders: async () => [] },
      projects: { list: async () => [] },
      quotes: { list: boom("flat quotes") },
      assets: { list: boom("assets") },
      enquiries: { list: boom("enquiries") },
      invoices: { list: boom("invoices") },
      errands: { list: async () => [] },
      builds: { list: boom("builds") },
      ...overrides,
    };
  }
  const ask = (src: AuthoritativeVoiceQuerySources, commandId: string) =>
    createAuthoritativeVoiceQueries(src).answer({ commandId, now: NOW });

  it("answers from the register, never the flat quote file", async () => {
    const result = await ask(
      sources({ quoteRegister: async () => [row({ sent: sentDaysAgo(8) })] }),
      "client.quote-follow-up",
    );
    assert.deepEqual(result, {
      status: "answered",
      answer: "One quote needs a follow-up: Q-1042, $4,800.00, sent eight days ago.",
    });
  });

  it("says the register is unavailable when it cannot be read", async () => {
    const result = await ask(
      sources({
        quoteRegister: async () => {
          throw new Error("convex down");
        },
      }),
      "client.quote-follow-up",
    );
    assert.deepEqual(result, { status: "unavailable", reason: "Quote records are unavailable." });
  });

  it("adds quotes to chase to the daily rundown only when some are due", async () => {
    const due = await ask(
      sources({ quoteRegister: async () => [row({ sent: sentDaysAgo(8) })] }),
      "client.daily-rundown",
    );
    assert.equal(due.status, "answered");
    assert.match(due.status === "answered" ? due.answer : "", /One quote to chase: Q-1042/);
    const none = await ask(
      sources({ quoteRegister: async () => [row({ sent: sentDaysAgo(2) })] }),
      "client.daily-rundown",
    );
    assert.doesNotMatch(none.status === "answered" ? none.answer : "", /quote/i);
  });
});
