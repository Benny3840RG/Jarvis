/**
 * Reads what was approved for a job: the latest finalized quote revision on
 * that project, from the quote lifecycle register. Read-only.
 */
import type { QuoteRepository } from "../quotes/quoteRepository.js";

export type ApprovedQuote = {
  quoteId: string;
  number: string;
  revision: number;
  lineDescriptions: string[];
  subtotalCents: number;
  totalCents: number;
  taxRate?: number;
  finalizedAt?: number;
  commercialStatus: string;
};

export type ApprovedScope =
  | {
      status: "found";
      quote: ApprovedQuote;
    }
  | {
      /** The current revision is not finalized: a later suggestion, not an approval. */
      status: "unfinalized";
      quoteId: string;
      number: string;
      revision: number;
      totalCents: number;
    }
  | { status: "none" }
  | { status: "unavailable" };

export interface ApprovedScopeSource {
  forProject(projectId: string): Promise<ApprovedScope>;
}

const cents = (value: number): number => Math.round(value * 100);

export function approvedScopeFromQuotes(repository: QuoteRepository | null): ApprovedScopeSource {
  return {
    async forProject(projectId) {
      if (!repository) return { status: "unavailable" };
      try {
        // Filtered here too: a register that ignores the filter must not hand
        // back another job's quote.
        const summaries = (await repository.listQuotes({ projectId, limit: 20 })).filter(
          (summary) => summary.projectId === projectId,
        );
        if (summaries.length === 0) return { status: "none" };
        const latest = [...summaries].sort((a, b) => b.updatedAt - a.updatedAt)[0];
        const snapshot = await repository.getQuote(latest.quoteId);
        if (!snapshot) return { status: "none" };
        const { aggregate, revision } = snapshot;
        if (revision.status !== "finalized") {
          return {
            status: "unfinalized",
            quoteId: aggregate.quoteId,
            number: aggregate.number,
            revision: revision.revision,
            totalCents: cents(revision.total),
          };
        }
        return {
          status: "found",
          quote: {
            quoteId: aggregate.quoteId,
            number: aggregate.number,
            revision: revision.revision,
            lineDescriptions: revision.lineItems.map((item) => item.description),
            subtotalCents: cents(revision.subtotal),
            totalCents: cents(revision.total),
            ...(revision.taxRate === undefined ? {} : { taxRate: revision.taxRate }),
            ...(revision.finalizedAt === undefined ? {} : { finalizedAt: revision.finalizedAt }),
            commercialStatus: aggregate.commercialStatus,
          },
        };
      } catch {
        return { status: "unavailable" };
      }
    },
  };
}
