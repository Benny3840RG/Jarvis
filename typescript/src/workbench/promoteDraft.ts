/**
 * Turning a NOLAN working draft into a *draft* revision of the approved quote
 * (owner decision, 15 Dec 2026: "Draft to quote = yes").
 *
 * The owner's tap on the phone's Job draft card is the approval. It is bound to
 * the exact draft id and version and expires on any later change. The result is
 * only a draft quote revision: finalising (AM-012) and sending stay separately
 * gated, and nothing is sent.
 *
 * Built on the existing quote lifecycle: fork the finalized revision, then
 * patch the forked draft. Retries reconcile from an authoritative read-back,
 * so a partial failure never forks twice.
 */
import type { QuoteRevisionLineItem, QuoteSnapshot } from "../quotes/quoteLifecycle.js";
import type { QuoteRepository } from "../quotes/quoteRepository.js";
import { formatMoney, type JobDraft } from "./jobDraft.js";

/** Marks a revision NOLAN wrote from a draft, so a retry can recognise its own work. */
export function promotionMarker(draft: Pick<JobDraft, "id" | "version">): string {
  return `[NOLAN working draft ${draft.id} v${draft.version}]`;
}

export type PromotionPlan =
  | {
      status: "ready";
      quoteId: string;
      quoteNumber: string;
      fromRevision: number;
      toRevision: number;
      addedLines: QuoteRevisionLineItem[];
      notesAddition: string;
      /** The client had accepted the approved revision; a new revision reopens it. */
      reopensAccepted: boolean;
      summary: string;
    }
  | { status: "blocked"; reason: string };

const MAX_DESCRIPTION = 500;
const MAX_NOTES = 2000;

function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function clipText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}

/** What the revision would add, from the draft and the quote as it stands now. */
export function planPromotion(draft: JobDraft, current: QuoteSnapshot | null): PromotionPlan {
  if (!draft.base) {
    return {
      status: "blocked",
      reason:
        "There's no approved quote for this job to revise. Use New quote on the phone instead.",
    };
  }
  if (!current) {
    return { status: "blocked", reason: `Quote ${draft.base.number} can't be found any more.` };
  }
  const { aggregate, revision } = current;
  if (revision.revision !== draft.base.revision || revision.status !== "finalized") {
    return {
      status: "blocked",
      reason: `Quote ${draft.base.number} has changed since this draft started (it's now revision ${revision.revision}, ${revision.status}). Edit it on the quote page.`,
    };
  }
  const labour = draft.state.labour;
  if (!labour) {
    return {
      status: "blocked",
      reason: "The draft has no labour yet. Add hours and a rate first.",
    };
  }
  if (draft.state.gst === "inclusive" && (revision.taxRate ?? 0) > 0) {
    return {
      status: "blocked",
      reason:
        "You said GST is included, but quote lines are ex GST. Say 'plus GST' with ex-GST figures, or edit it on the quote page.",
    };
  }
  const scope = draft.state.scopeChanges.map((change) => change.text).join("; ");
  const label = scope ? `: ${scope}` : "";
  const addedLines: QuoteRevisionLineItem[] = [
    {
      description: clipText(`Labour${label}`, MAX_DESCRIPTION),
      quantity: labour.hours,
      unitPrice: labour.rateCents / 100,
    },
  ];
  if (draft.state.materials.status === "set") {
    addedLines.push({
      description: clipText(`Materials${label}`, MAX_DESCRIPTION),
      quantity: 1,
      unitPrice: draft.state.materials.amountCents / 100,
    });
  }
  const open: string[] = [];
  if (draft.state.materials.status === "pending") open.push("materials to be confirmed");
  if (draft.state.gst === "unconfirmed" && !((revision.taxRate ?? 0) > 0)) {
    open.push("GST treatment not confirmed");
  }
  const notesAddition = [
    promotionMarker(draft),
    scope ? `Changes: ${scope}.` : "",
    open.length > 0 ? `Still open: ${open.join("; ")}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const reopensAccepted = aggregate.commercialStatus === "accepted";
  const extra = addedLines.reduce(
    (sum, line) => sum + Math.round(line.quantity * line.unitPrice * 100),
    0,
  );
  const summary =
    `Make quote ${aggregate.number} revision ${revision.revision + 1} as a draft: ` +
    `revision ${revision.revision}'s lines plus ${addedLines
      .map(
        (line) =>
          `${line.description} (${line.quantity} × ${formatMoney(Math.round(line.unitPrice * 100))})`,
      )
      .join(" and ")}, adding ${formatMoney(extra)} ex GST.` +
    (open.length > 0 ? ` ${capitalised(open.join("; "))}.` : "") +
    (reopensAccepted
      ? ` The client accepted revision ${revision.revision}; a new revision sets the quote back to open.`
      : "") +
    " Valid-until is cleared, so finalizing sets 30 days from then. Nothing is finalized or sent.";
  return {
    status: "ready",
    quoteId: aggregate.quoteId,
    quoteNumber: aggregate.number,
    fromRevision: revision.revision,
    toRevision: revision.revision + 1,
    addedLines,
    notesAddition,
    reopensAccepted,
    summary,
  };
}

export type PromotionOutcome =
  | {
      status: "created";
      quoteId: string;
      quoteNumber: string;
      revision: number;
      reconciled: boolean;
    }
  | { status: "refused"; reason: string };

function notesWith(existing: string | undefined, addition: string): string {
  const base = existing?.trim() ? `${existing.trim()}\n\n` : "";
  return clipText(`${base}${addition}`, MAX_NOTES);
}

/**
 * Carry out a plan against the quote register. Reads back first: a revision
 * NOLAN already wrote for this draft version is reported, a freshly forked but
 * unpatched revision is patched, and anything else is refused.
 */
export async function promoteDraft(
  draft: JobDraft,
  quotes: QuoteRepository,
): Promise<PromotionOutcome> {
  if (!draft.base) return { status: "refused", reason: "There's no approved quote to revise." };
  const marker = promotionMarker(draft);
  let current = await quotes.getQuote(draft.base.quoteId);
  if (!current) return { status: "refused", reason: `Quote ${draft.base.number} can't be found.` };

  // Reconcile a previous attempt for this exact draft version.
  if (
    current.revision.revision === draft.base.revision + 1 &&
    current.revision.status === "draft"
  ) {
    if (current.revision.notes?.includes(marker)) {
      return {
        status: "created",
        quoteId: current.aggregate.quoteId,
        quoteNumber: current.aggregate.number,
        revision: current.revision.revision,
        reconciled: true,
      };
    }
    if (current.revision.revisionVersion !== 1) {
      return {
        status: "refused",
        reason: `Quote ${current.aggregate.number} revision ${current.revision.revision} is already a draft with other edits. Edit it on the quote page.`,
      };
    }
    // Forked but never patched: finish the job on that fork.
    return patchFork(current, draft, quotes, true);
  }

  const plan = planPromotion(draft, current);
  if (plan.status === "blocked") return { status: "refused", reason: plan.reason };
  const fingerprint = current.revision.fingerprint;
  if (!fingerprint)
    return { status: "refused", reason: "The approved revision has no fingerprint." };
  current = await quotes.createRevisionFromFinalized({
    quoteId: current.aggregate.quoteId,
    revision: current.revision.revision,
    expectedAggregateVersion: current.aggregate.aggregateVersion,
    expectedRevisionVersion: current.revision.revisionVersion,
    expectedFingerprint: fingerprint,
  });
  return patchFork(current, draft, quotes, false, plan);
}

async function patchFork(
  fork: QuoteSnapshot,
  draft: JobDraft,
  quotes: QuoteRepository,
  reconciled: boolean,
  known?: Extract<PromotionPlan, { status: "ready" }>,
): Promise<PromotionOutcome> {
  // The plan is computed against the fork's predecessor shape: same lines.
  const plan =
    known ??
    planPromotion(draft, {
      aggregate: fork.aggregate,
      revision: { ...fork.revision, revision: fork.revision.revision - 1, status: "finalized" },
    });
  if (plan.status === "blocked") return { status: "refused", reason: plan.reason };
  const patched = await quotes.updateDraft({
    quoteId: fork.aggregate.quoteId,
    revision: fork.revision.revision,
    expectedAggregateVersion: fork.aggregate.aggregateVersion,
    expectedRevisionVersion: fork.revision.revisionVersion,
    patch: {
      lineItems: [...fork.revision.lineItems, ...plan.addedLines],
      notes: notesWith(fork.revision.notes, plan.notesAddition),
      // Not the old revision's date: finalizing sets 30 days from its issue date.
      validUntil: null,
    },
  });
  return {
    status: "created",
    quoteId: patched.aggregate.quoteId,
    quoteNumber: patched.aggregate.number,
    revision: patched.revision.revision,
    reconciled,
  };
}
