/**
 * In-memory quote repository for the voice quote-labour tests. Edits and forks
 * go through the same pure lifecycle functions the Convex mutations use
 * (`applyQuoteDraftPatch`, `forkFinalizedQuote`), so version checks and the
 * finalized-is-immutable rule behave as they do in production. Synthetic data only.
 */

import {
  applyQuoteDraftPatch,
  buildInitialQuoteRecords,
  forkFinalizedQuote,
} from "../../convex/quoteValidators.js";
import type {
  QuoteRevisionLineItem,
  QuoteRevisionStatus,
  QuoteSnapshot,
} from "../../src/quotes/quoteLifecycle.js";
import type {
  CreateQuoteRevisionInput,
  ListQuotesInput,
  QuoteSummary,
  UpdateQuoteDraftInput,
} from "../../src/quotes/quoteRepository.js";

export type SeedQuote = {
  quoteId: string;
  number: string;
  clientId?: string;
  projectId?: string;
  status?: QuoteRevisionStatus;
  commercialStatus?: "open" | "accepted";
  lineItems?: QuoteRevisionLineItem[];
  taxRate?: number;
};

export class VoiceQuoteRepositoryFake {
  readonly snapshots = new Map<string, QuoteSnapshot>();
  /** Every finalized or replaced revision, kept exactly as it was. */
  readonly history: QuoteSnapshot[] = [];
  readonly calls: string[] = [];
  #clock = 1_000;

  seed(input: SeedQuote): QuoteSnapshot {
    const initial = buildInitialQuoteRecords({
      ownerId: "owner-1",
      quoteId: input.quoteId,
      revisionId: `${input.quoteId}-r1`,
      clientId: input.clientId ?? "client-1",
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      number: input.number,
      lineItems: input.lineItems ?? [],
      ...(input.taxRate === undefined ? {} : { taxRate: input.taxRate }),
      termsIncluded: true,
      now: 1,
    });
    const status = input.status ?? "draft";
    const snapshot: QuoteSnapshot = {
      aggregate: { ...initial.aggregate, commercialStatus: input.commercialStatus ?? "open" },
      revision: {
        ...initial.revision,
        status,
        ...(status === "finalized" ? { fingerprint: `fp-${input.quoteId}`, finalizedAt: 2 } : {}),
      },
    };
    this.snapshots.set(input.quoteId, snapshot);
    return snapshot;
  }

  async getQuote(quoteId: string): Promise<QuoteSnapshot | null> {
    return this.snapshots.get(quoteId) ?? null;
  }

  async listQuotes(input: ListQuotesInput): Promise<QuoteSummary[]> {
    return [...this.snapshots.values()]
      .filter(
        (snapshot) =>
          input.commercialStatus === undefined ||
          snapshot.aggregate.commercialStatus === input.commercialStatus,
      )
      .map(({ aggregate, revision }) => ({
        quoteId: aggregate.quoteId,
        clientId: aggregate.clientId,
        ...(aggregate.projectId === undefined ? {} : { projectId: aggregate.projectId }),
        number: aggregate.number,
        currentRevision: aggregate.currentRevision,
        aggregateVersion: aggregate.aggregateVersion,
        revisionStatus: revision.status,
        commercialStatus: aggregate.commercialStatus,
        total: revision.total,
        currency: "AUD" as const,
        updatedAt: aggregate.updatedAt,
      }));
  }

  async updateDraft(input: UpdateQuoteDraftInput): Promise<QuoteSnapshot> {
    this.calls.push(`updateDraft:${input.quoteId}:r${input.revision}`);
    const current = this.#current(input.quoteId, input.revision);
    const next = applyQuoteDraftPatch({
      ...current,
      expectedAggregateVersion: input.expectedAggregateVersion,
      expectedRevisionVersion: input.expectedRevisionVersion,
      patch: input.patch,
      now: ++this.#clock,
    });
    this.snapshots.set(input.quoteId, next);
    return next;
  }

  async createRevisionFromFinalized(input: CreateQuoteRevisionInput): Promise<QuoteSnapshot> {
    this.calls.push(`fork:${input.quoteId}:r${input.revision}`);
    const current = this.#current(input.quoteId, input.revision);
    const next = forkFinalizedQuote({
      ...current,
      expectedAggregateVersion: input.expectedAggregateVersion,
      expectedRevisionVersion: input.expectedRevisionVersion,
      expectedFingerprint: input.expectedFingerprint,
      newRevisionId: `${input.quoteId}-r${input.revision + 1}`,
      now: ++this.#clock,
    });
    this.history.push(current);
    this.snapshots.set(input.quoteId, next);
    return next;
  }

  #current(quoteId: string, revision: number): QuoteSnapshot {
    const current = this.snapshots.get(quoteId);
    if (!current || current.revision.revision !== revision) {
      throw new Error("fake: no such current revision");
    }
    return current;
  }
}
