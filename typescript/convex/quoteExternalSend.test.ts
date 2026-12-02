import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "./_generated/api.js";
import schema from "./schema.js";
import { modules } from "./test.setup.js";

const SERVICE_TOKEN = "quote-test-service-token-0000000000000000";
const issuer = { name: "Benny's Trade Services", email: "quotes@example.com" };
const client = { name: "Example Client", email: "client@example.com" };

beforeEach(() => {
  vi.stubEnv("JARVIS_SERVICE_TOKEN", SERVICE_TOKEN);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function finalizedQuote(t: ReturnType<typeof convexTest>) {
  const created = await t.mutation(api.quotes.create, {
    serviceToken: SERVICE_TOKEN,
    clientId: "client-1",
    number: "BT-2026-042",
    lineItems: [{ description: "Fence", quantity: 1, unitPrice: 4800 }],
    termsIncluded: true,
  });
  const reviewed = await t.mutation(api.quotes.submitForReview, {
    serviceToken: SERVICE_TOKEN,
    quoteId: created.aggregate.quoteId,
    revision: 1,
    expectedAggregateVersion: 1,
    expectedRevisionVersion: 1,
  });
  const finalization = await t.action(api.quoteFinalization.finalizeRevision, {
    serviceToken: SERVICE_TOKEN,
    quoteId: created.aggregate.quoteId,
    revision: 1,
    expectedAggregateVersion: reviewed.aggregate.aggregateVersion,
    expectedRevisionVersion: reviewed.revision.revisionVersion,
    issuer,
    client,
  });
  return { created, finalized: finalization.snapshot };
}

describe("hand-recorded quote sends", () => {
  it("records, replaces and clears a send on the finalized open revision", async () => {
    const t = convexTest(schema, modules);
    const { finalized } = await finalizedQuote(t);
    const quoteId = finalized.aggregate.quoteId;
    const sentAt = Date.now() - 9 * 86_400_000;
    const recorded = await t.mutation(api.quotes.recordExternalSend, {
      serviceToken: SERVICE_TOKEN,
      quoteId,
      revision: 1,
      sentAt,
      recipient: "  Smith  ",
      note: "Emailed from Outlook",
      recordedVia: "hud",
    });
    expect(recorded.revision.externalSend).toMatchObject({
      sentAt,
      recipient: "Smith",
      note: "Emailed from Outlook",
      recordedVia: "hud",
    });
    expect(recorded.revision.revisionVersion).toBe(finalized.revision.revisionVersion + 1);
    expect(recorded.revision.fingerprint).toBe(finalized.revision.fingerprint);
    expect(recorded.aggregate.aggregateVersion).toBe(finalized.aggregate.aggregateVersion);

    const replaced = await t.mutation(api.quotes.recordExternalSend, {
      serviceToken: SERVICE_TOKEN,
      quoteId,
      revision: 1,
      sentAt: sentAt + 86_400_000,
      recipient: "smith@example.com",
      recordedVia: "voice",
    });
    expect(replaced.revision.externalSend).toMatchObject({
      recipient: "smith@example.com",
      recordedVia: "voice",
    });
    expect(replaced.revision.externalSend?.note).toBeUndefined();

    const cleared = await t.mutation(api.quotes.clearExternalSend, {
      serviceToken: SERVICE_TOKEN,
      quoteId,
      revision: 1,
    });
    expect(cleared.revision.externalSend).toBeUndefined();
    const again = await t.mutation(api.quotes.clearExternalSend, {
      serviceToken: SERVICE_TOKEN,
      quoteId,
      revision: 1,
    });
    expect(again.revision.revisionVersion).toBe(cleared.revision.revisionVersion);
  });

  it("refuses drafts, answered quotes, future or ancient times, and empty recipients", async () => {
    const t = convexTest(schema, modules);
    const draft = await t.mutation(api.quotes.create, {
      serviceToken: SERVICE_TOKEN,
      clientId: "client-1",
      number: "BT-DRAFT",
      lineItems: [{ description: "Fence", quantity: 1, unitPrice: 10 }],
      termsIncluded: true,
    });
    const base = { serviceToken: SERVICE_TOKEN, revision: 1, recordedVia: "hud" as const };
    await expect(
      t.mutation(api.quotes.recordExternalSend, {
        ...base,
        quoteId: draft.aggregate.quoteId,
        sentAt: Date.now(),
        recipient: "Smith",
      }),
    ).rejects.toThrow(/finalized/);

    const { finalized } = await finalizedQuote(t);
    const quoteId = finalized.aggregate.quoteId;
    await expect(
      t.mutation(api.quotes.recordExternalSend, {
        ...base,
        quoteId,
        sentAt: Date.now() + 86_400_000,
        recipient: "Smith",
      }),
    ).rejects.toThrow(/future/);
    await expect(
      t.mutation(api.quotes.recordExternalSend, {
        ...base,
        quoteId,
        sentAt: Date.now() - 400 * 86_400_000,
        recipient: "Smith",
      }),
    ).rejects.toThrow(/year/);
    await expect(
      t.mutation(api.quotes.recordExternalSend, {
        ...base,
        quoteId,
        sentAt: Date.now(),
        recipient: " ",
      }),
    ).rejects.toThrow(/Recipient/);

    const accepted = await t.mutation(api.quotes.recordCommercialOutcome, {
      serviceToken: SERVICE_TOKEN,
      quoteId,
      revision: 1,
      expectedAggregateVersion: finalized.aggregate.aggregateVersion,
      outcome: "accepted",
    });
    expect(accepted.aggregate.commercialStatus).toBe("accepted");
    await expect(
      t.mutation(api.quotes.recordExternalSend, {
        ...base,
        quoteId,
        sentAt: Date.now(),
        recipient: "Smith",
      }),
    ).rejects.toThrow(/accepted/);
  });

  it("does not carry a hand-recorded send onto a forked revision", async () => {
    const t = convexTest(schema, modules);
    const { finalized } = await finalizedQuote(t);
    const quoteId = finalized.aggregate.quoteId;
    const recorded = await t.mutation(api.quotes.recordExternalSend, {
      serviceToken: SERVICE_TOKEN,
      quoteId,
      revision: 1,
      sentAt: Date.now(),
      recipient: "Smith",
      recordedVia: "hud",
    });
    const forked = await t.mutation(api.quotes.forkRevision, {
      serviceToken: SERVICE_TOKEN,
      quoteId,
      revision: 1,
      expectedAggregateVersion: recorded.aggregate.aggregateVersion,
      expectedRevisionVersion: recorded.revision.revisionVersion,
      expectedFingerprint: recorded.revision.fingerprint!,
    });
    expect(forked.revision.revision).toBe(2);
    expect(forked.revision.externalSend).toBeUndefined();
  });
});

describe("reopening a quote's outcome", () => {
  it("puts an accepted quote back to open and clears the outcome on its revision", async () => {
    const t = convexTest(schema, modules);
    const { finalized } = await finalizedQuote(t);
    const quoteId = finalized.aggregate.quoteId;
    const accepted = await t.mutation(api.quotes.recordCommercialOutcome, {
      serviceToken: SERVICE_TOKEN,
      quoteId,
      revision: 1,
      expectedAggregateVersion: finalized.aggregate.aggregateVersion,
      outcome: "accepted",
    });
    await expect(
      t.mutation(api.quotes.reopenCommercialOutcome, {
        serviceToken: SERVICE_TOKEN,
        quoteId,
        revision: 1,
        expectedAggregateVersion: finalized.aggregate.aggregateVersion,
      }),
    ).rejects.toThrow(/version/i);
    const reopened = await t.mutation(api.quotes.reopenCommercialOutcome, {
      serviceToken: SERVICE_TOKEN,
      quoteId,
      revision: 1,
      expectedAggregateVersion: accepted.aggregate.aggregateVersion,
    });
    expect(reopened.aggregate.commercialStatus).toBe("open");
    expect(reopened.aggregate.commercialRevision).toBeUndefined();
    expect(reopened.revision.historicalOutcome).toBeUndefined();
    expect(reopened.revision.fingerprint).toBe(finalized.revision.fingerprint);
    const declined = await t.mutation(api.quotes.recordCommercialOutcome, {
      serviceToken: SERVICE_TOKEN,
      quoteId,
      revision: 1,
      expectedAggregateVersion: reopened.aggregate.aggregateVersion,
      outcome: "declined",
    });
    expect(declined.aggregate.commercialStatus).toBe("declined");
  });

  it("refuses to reopen an open or expired quote", async () => {
    const t = convexTest(schema, modules);
    const { finalized } = await finalizedQuote(t);
    const quoteId = finalized.aggregate.quoteId;
    await expect(
      t.mutation(api.quotes.reopenCommercialOutcome, {
        serviceToken: SERVICE_TOKEN,
        quoteId,
        revision: 1,
        expectedAggregateVersion: finalized.aggregate.aggregateVersion,
      }),
    ).rejects.toThrow(/accepted or declined/);
    const expired = await t.mutation(api.quotes.recordCommercialOutcome, {
      serviceToken: SERVICE_TOKEN,
      quoteId,
      revision: 1,
      expectedAggregateVersion: finalized.aggregate.aggregateVersion,
      outcome: "expired",
    });
    await expect(
      t.mutation(api.quotes.reopenCommercialOutcome, {
        serviceToken: SERVICE_TOKEN,
        quoteId,
        revision: 1,
        expectedAggregateVersion: expired.aggregate.aggregateVersion,
      }),
    ).rejects.toThrow(/expired/);
  });
});
