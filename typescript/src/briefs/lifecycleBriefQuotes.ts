import type { Quote, QuoteStatus } from "../quotes/quote.js";
import type {
  QuoteDeliveryAttempt,
  QuoteDeliveryRepository,
} from "../quotes/quoteDeliveryRepository.js";
import type {
  QuoteCommercialStatus,
  QuoteRevision,
  QuoteRevisionStatus,
  QuoteSnapshot,
} from "../quotes/quoteLifecycle.js";
import type { QuoteRepository, QuoteSummary } from "../quotes/quoteRepository.js";

/**
 * The daily brief and the HUD share this register. Commercial outcome wins:
 * accepted stays accepted, and declined or expired are closed (the brief has
 * no expired bucket, so expired counts as declined and leaves the pipeline).
 * An open finalized revision is sent only when `hasSucceededDelivery` is true,
 * and that flag is set only from a succeeded receipt already stored for that
 * revision, or from the owner's own record that it was sent outside Jarvis
 * (`externalSend`, owner decision 2 Dec 2026). Finalize alone is not a send. Anything else that is still open
 * stays a draft.
 */
export function briefQuoteStatus(input: {
  revisionStatus: QuoteRevisionStatus;
  commercialStatus: QuoteCommercialStatus;
  hasSucceededDelivery: boolean;
}): QuoteStatus {
  if (input.commercialStatus === "accepted") return "accepted";
  if (input.commercialStatus === "declined" || input.commercialStatus === "expired") {
    return "declined";
  }
  if (input.revisionStatus === "finalized" && input.hasSucceededDelivery) return "sent";
  return "draft";
}

/**
 * A receipt counts only when it is the succeeded outcome for this exact
 * revision. Pending, failed, and indeterminate attempts are not sends.
 * Reconciliation counts only after it records `succeeded`.
 */
export function succeededDeliveryReceiptForRevision(
  attempt: QuoteDeliveryAttempt,
  revision: QuoteRevision,
): boolean {
  const fingerprint = revision.fingerprint;
  if (!fingerprint) return false;
  if (attempt.quoteId !== revision.quoteId) return false;
  if (attempt.revision !== revision.revision) return false;
  if (attempt.revisionId !== revision.revisionId) return false;
  if (attempt.revisionFingerprint !== fingerprint) return false;
  if (attempt.status === "succeeded") return true;
  return attempt.status === "reconciled" && attempt.reconciledOutcome === "succeeded";
}

/** When and to whom the current revision was sent, from its succeeded receipt. */
export type QuoteSentReceipt = {
  /** ISO time the send completed (or was reconciled as succeeded). */
  at: string;
  to: string;
  /** Who recorded the send: Jarvis's own delivery, or the owner by hand for a send outside Jarvis. */
  source: "jarvis" | "external";
};

/** A register row as the HUD reads it: the summary plus what follow-up needs. */
export type RegisterQuoteSummary = QuoteSummary & {
  validUntil?: string;
  sent?: QuoteSentReceipt;
};

/** The latest succeeded receipt for this exact revision, as a send time and recipient. */
export function sentReceiptForRevision(
  attempts: readonly QuoteDeliveryAttempt[],
  revision: QuoteRevision,
): QuoteSentReceipt | null {
  let latest: { at: number; to: string } | null = null;
  for (const attempt of attempts) {
    if (!succeededDeliveryReceiptForRevision(attempt, revision)) continue;
    const at =
      attempt.status === "reconciled"
        ? (attempt.reconciledAt ?? attempt.updatedAt)
        : (attempt.completedAt ?? attempt.updatedAt);
    if (!latest || at > latest.at) latest = { at, to: attempt.recipient };
  }
  return latest ? { at: new Date(latest.at).toISOString(), to: latest.to, source: "jarvis" } : null;
}

export function quoteFromLifecycleSnapshot(
  snapshot: QuoteSnapshot,
  input: { hasSucceededDelivery: boolean },
): Quote {
  const { aggregate, revision } = snapshot;
  return {
    id: aggregate.quoteId,
    clientId: aggregate.clientId,
    ...(aggregate.projectId === undefined ? {} : { projectId: aggregate.projectId }),
    number: aggregate.number,
    status: briefQuoteStatus({
      revisionStatus: revision.status,
      commercialStatus: aggregate.commercialStatus,
      hasSucceededDelivery: input.hasSucceededDelivery,
    }),
    lineItems: revision.lineItems.map((item) => ({
      description: item.description,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
    })),
    subtotal: revision.subtotal,
    ...(revision.taxRate === undefined ? {} : { taxRate: revision.taxRate }),
    tax: revision.tax,
    total: revision.total,
    ...(revision.validUntil === undefined ? {} : { validUntil: revision.validUntil }),
    ...(revision.notes === undefined ? {} : { notes: revision.notes }),
    createdAt: aggregate.createdAt,
    updatedAt: aggregate.updatedAt,
  };
}

export class LifecycleQuoteRegisterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LifecycleQuoteRegisterError";
  }
}

/**
 * One read of the quote lifecycle register: the summaries the HUD already
 * lists, and the same rows projected into the brief's quote shape. Sent is
 * read from the existing delivery ledger for that revision. A missing snapshot,
 * a row that moved mid-read, or an unreadable delivery ledger fails closed.
 * Callers must not merge this result with the flat quote store.
 */
const LIFECYCLE_READ_CONCURRENCY = 8;

async function mapInOrder<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export async function readLifecycleQuoteRegister(
  repository: QuoteRepository,
  deliveries: QuoteDeliveryRepository | null,
): Promise<{
  summaries: RegisterQuoteSummary[];
  quotes: Quote[];
}> {
  let summaries: QuoteSummary[];
  try {
    summaries = await repository.listQuotes({});
  } catch (error: unknown) {
    throw new LifecycleQuoteRegisterError(
      error instanceof Error ? error.message : "The quote lifecycle register could not be read.",
    );
  }
  // Each row is two or three Convex round trips; reading them one after another
  // made the HUD snapshot take ~8 s. Rows are read in parallel (bounded) and
  // kept in register order; any failed or inconsistent row still fails the whole read.
  const rows = await mapInOrder(summaries, LIFECYCLE_READ_CONCURRENCY, async (summary) => {
    let snapshot: QuoteSnapshot | null;
    try {
      snapshot = await repository.getQuote(summary.quoteId);
    } catch (error: unknown) {
      throw new LifecycleQuoteRegisterError(
        error instanceof Error ? error.message : "The quote lifecycle register could not be read.",
      );
    }
    if (
      !snapshot ||
      snapshot.aggregate.quoteId !== summary.quoteId ||
      snapshot.aggregate.currentRevision !== summary.currentRevision ||
      snapshot.revision.status !== summary.revisionStatus ||
      snapshot.aggregate.commercialStatus !== summary.commercialStatus ||
      snapshot.revision.total !== summary.total
    ) {
      throw new LifecycleQuoteRegisterError(
        `Quote ${summary.quoteId} is not a consistent row of the lifecycle register.`,
      );
    }
    const sent = await sentReceiptForSnapshot(deliveries, snapshot);
    const row: RegisterQuoteSummary = {
      ...summary,
      ...(snapshot.revision.validUntil === undefined
        ? {}
        : { validUntil: snapshot.revision.validUntil }),
      ...(sent ? { sent } : {}),
    };
    return {
      row,
      quote: quoteFromLifecycleSnapshot(snapshot, { hasSucceededDelivery: sent !== null }),
    };
  });
  return { summaries: rows.map((entry) => entry.row), quotes: rows.map((entry) => entry.quote) };
}

/** A hand-recorded send on this revision, as a receipt (owner decision, 2 Dec 2026). */
export function externalSendReceipt(revision: QuoteRevision): QuoteSentReceipt | null {
  const external = revision.externalSend;
  if (!external || !Number.isFinite(external.sentAt)) return null;
  return {
    at: new Date(external.sentAt).toISOString(),
    to: external.recipient,
    source: "external",
  };
}

/** The later of Jarvis's own receipt and a hand-recorded send. */
function laterReceipt(
  a: QuoteSentReceipt | null,
  b: QuoteSentReceipt | null,
): QuoteSentReceipt | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b.at) > Date.parse(a.at) ? b : a;
}

async function sentReceiptForSnapshot(
  deliveries: QuoteDeliveryRepository | null,
  snapshot: QuoteSnapshot,
): Promise<QuoteSentReceipt | null> {
  if (snapshot.revision.status !== "finalized" || snapshot.aggregate.commercialStatus !== "open") {
    return null;
  }
  const external = externalSendReceipt(snapshot.revision);
  if (!deliveries) return external;
  let attempts: QuoteDeliveryAttempt[];
  try {
    attempts = await deliveries.listForQuote({
      quoteId: snapshot.aggregate.quoteId,
      revision: snapshot.revision.revision,
    });
  } catch (error: unknown) {
    throw new LifecycleQuoteRegisterError(
      error instanceof Error ? error.message : "The quote delivery ledger could not be read.",
    );
  }
  return laterReceipt(sentReceiptForRevision(attempts, snapshot.revision), external);
}
