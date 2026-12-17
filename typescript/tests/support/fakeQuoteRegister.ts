/**
 * In-memory quote register for workbench tests, using the real fork
 * (`forkFinalizedQuote`) and draft-patch (`applyDraftPatch`) rules.
 */
import { forkFinalizedQuote } from "../../convex/quoteValidators.js";
import {
  applyDraftPatch,
  type QuoteAggregate,
  type QuoteRevision,
  type QuoteSnapshot,
} from "../../src/quotes/quoteLifecycle.js";
import type { QuoteRepository, QuoteSummary } from "../../src/quotes/quoteRepository.js";

// Synthetic records only.
export const NOW = 1_797_000_000_000;

export function approved(
  commercialStatus: QuoteAggregate["commercialStatus"] = "open",
): QuoteSnapshot {
  const aggregate: QuoteAggregate = {
    quoteId: "q1",
    ownerId: "owner",
    clientId: "c1",
    projectId: "p-deck",
    number: "BTQ-0001",
    currentRevision: 2,
    currentRevisionId: "rev-2",
    aggregateVersion: 4,
    commercialStatus,
    createdAt: NOW,
    updatedAt: NOW,
  };
  const revision: QuoteRevision = {
    revisionId: "rev-2",
    ownerId: "owner",
    quoteId: "q1",
    revision: 2,
    revisionVersion: 3,
    status: "finalized",
    lineItems: [{ description: "Merbau decking 24 m2", quantity: 24, unitPrice: 200 }],
    subtotal: 4800,
    taxRate: 0.1,
    tax: 480,
    total: 5280,
    currency: "AUD",
    notes: "Approved scope.",
    validUntil: "2026-11-30",
    termsIncluded: true,
    fingerprint: "fp-rev-2",
    createdAt: NOW,
    updatedAt: NOW,
  };
  return { aggregate, revision };
}

/** In-memory register using the real fork and draft-patch rules. */
export class FakeQuotes implements Partial<QuoteRepository> {
  snapshot: QuoteSnapshot;
  forks = 0;
  failNextPatch = false;
  constructor(snapshot: QuoteSnapshot) {
    this.snapshot = snapshot;
  }
  async listQuotes(input: { projectId?: string }): Promise<QuoteSummary[]> {
    const { aggregate, revision } = this.snapshot;
    if (input.projectId !== undefined && aggregate.projectId !== input.projectId) return [];
    return [
      {
        quoteId: aggregate.quoteId,
        clientId: aggregate.clientId,
        ...(aggregate.projectId ? { projectId: aggregate.projectId } : {}),
        number: aggregate.number,
        currentRevision: aggregate.currentRevision,
        aggregateVersion: aggregate.aggregateVersion,
        revisionStatus: revision.status,
        commercialStatus: aggregate.commercialStatus,
        total: revision.total,
        currency: "AUD",
        updatedAt: aggregate.updatedAt,
      },
    ];
  }
  async getQuote(): Promise<QuoteSnapshot | null> {
    return structuredClone(this.snapshot);
  }
  async createRevisionFromFinalized(input: {
    expectedAggregateVersion: number;
    expectedRevisionVersion: number;
    expectedFingerprint: string;
  }): Promise<QuoteSnapshot> {
    this.forks += 1;
    const forked = forkFinalizedQuote({
      aggregate: this.snapshot.aggregate as never,
      revision: this.snapshot.revision as never,
      expectedAggregateVersion: input.expectedAggregateVersion,
      expectedRevisionVersion: input.expectedRevisionVersion,
      expectedFingerprint: input.expectedFingerprint,
      newRevisionId: `rev-fork-${this.forks}`,
      now: NOW,
    }) as unknown as QuoteSnapshot;
    this.snapshot = forked;
    return structuredClone(forked);
  }
  async updateDraft(input: {
    expectedRevisionVersion: number;
    patch: Parameters<typeof applyDraftPatch>[1];
  }): Promise<QuoteSnapshot> {
    if (this.failNextPatch) {
      this.failNextPatch = false;
      throw new Error("network dropped");
    }
    this.snapshot = {
      aggregate: this.snapshot.aggregate,
      revision: applyDraftPatch(
        this.snapshot.revision,
        input.patch,
        input.expectedRevisionVersion,
        NOW,
      ),
    };
    return structuredClone(this.snapshot);
  }
}
