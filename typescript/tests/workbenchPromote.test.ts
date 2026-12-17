import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { QuoteRepository } from "../src/quotes/quoteRepository.js";
import type { QuoteSnapshot } from "../src/quotes/quoteLifecycle.js";
import { applyDraftEdits, newJobDraft, type JobDraft } from "../src/workbench/jobDraft.js";
import { planPromotion, promoteDraft, promotionMarker } from "../src/workbench/promoteDraft.js";
import { approved, FakeQuotes, NOW } from "./support/fakeQuoteRegister.js";

function draftFor(snapshot: QuoteSnapshot): JobDraft {
  const fresh = newJobDraft({
    id: "draft-1",
    projectId: "p-deck",
    projectTitle: "Testerson back deck",
    base: {
      quoteId: "q1",
      number: snapshot.aggregate.number,
      revision: 2,
      subtotalCents: 480_000,
      totalCents: 528_000,
      taxRate: 0.1,
    },
    now: NOW,
  });
  return applyDraftEdits(
    fresh,
    [
      { kind: "scope", text: "Make the screen vertical, last bay only" },
      { kind: "labour", hours: 6, rateCents: 10_000 },
      { kind: "materials-pending" },
    ],
    NOW,
  );
}

describe("draft to quote revision", () => {
  it("previews exactly what will be added, and that nothing is sent", () => {
    const snapshot = approved();
    const plan = planPromotion(draftFor(snapshot), snapshot);
    assert.equal(plan.status, "ready");
    assert.ok(plan.status === "ready");
    assert.equal(plan.toRevision, 3);
    assert.deepEqual(plan.addedLines, [
      {
        description: "Labour: Make the screen vertical, last bay only",
        quantity: 6,
        unitPrice: 100,
      },
    ]);
    assert.match(plan.summary, /adding \$600 ex GST/);
    assert.match(plan.summary, /Materials to be confirmed/);
    assert.match(plan.summary, /Nothing is finalized or sent\.$/);
    assert.equal(plan.reopensAccepted, false);
  });

  it("warns that revising an accepted quote reopens it", () => {
    const snapshot = approved("accepted");
    const plan = planPromotion(draftFor(snapshot), snapshot);
    assert.ok(plan.status === "ready");
    assert.equal(plan.reopensAccepted, true);
    assert.match(plan.summary, /client accepted revision 2.*back to open/);
  });

  it("creates a draft revision with the approved lines plus the change", async () => {
    const quotes = new FakeQuotes(approved());
    const draft = draftFor(quotes.snapshot);
    const outcome = await promoteDraft(draft, quotes as unknown as QuoteRepository);
    assert.deepEqual(outcome, {
      status: "created",
      quoteId: "q1",
      quoteNumber: "BTQ-0001",
      revision: 3,
      reconciled: false,
    });
    const revision = quotes.snapshot.revision;
    assert.equal(revision.status, "draft");
    // The old revision's valid-until is not carried over: finalizing sets a fresh 30 days.
    assert.equal(revision.validUntil, undefined);
    assert.equal(revision.lineItems.length, 2);
    assert.equal(revision.subtotal, 5400);
    assert.match(revision.notes ?? "", /^Approved scope\.\n\n\[NOLAN working draft draft-1 v1\]/);
    assert.match(revision.notes ?? "", /Still open: materials to be confirmed\./);
  });

  it("reconciles after a failure between fork and patch, without forking twice", async () => {
    const quotes = new FakeQuotes(approved());
    const draft = draftFor(quotes.snapshot);
    quotes.failNextPatch = true;
    await assert.rejects(promoteDraft(draft, quotes as unknown as QuoteRepository), /network/);
    assert.equal(quotes.forks, 1);
    const retry = await promoteDraft(draft, quotes as unknown as QuoteRepository);
    assert.equal(retry.status, "created");
    assert.ok(retry.status === "created");
    assert.equal(retry.reconciled, true);
    assert.equal(quotes.forks, 1);
    assert.equal(quotes.snapshot.revision.lineItems.length, 2);
    // A third press reports the existing revision and changes nothing.
    const again = await promoteDraft(draft, quotes as unknown as QuoteRepository);
    assert.ok(again.status === "created" && again.reconciled);
    assert.equal(quotes.snapshot.revision.revisionVersion, 2);
    assert.ok(quotes.snapshot.revision.notes?.includes(promotionMarker(draft)));
  });

  it("refuses when the quote moved on, when labour is missing, or with GST-inclusive figures", async () => {
    const moved = approved();
    moved.revision = { ...moved.revision, revision: 3 };
    assert.match(
      (planPromotion(draftFor(approved()), moved) as { reason: string }).reason,
      /has changed since this draft started/,
    );
    const noLabour = newJobDraft({
      id: "d",
      projectId: "p",
      projectTitle: "X",
      base: draftFor(approved()).base,
      now: NOW,
    });
    assert.match((planPromotion(noLabour, approved()) as { reason: string }).reason, /no labour/);
    const inclusive = applyDraftEdits(
      draftFor(approved()),
      [{ kind: "gst", treatment: "inclusive" }],
      NOW,
    );
    assert.match((planPromotion(inclusive, approved()) as { reason: string }).reason, /ex GST/);
    const noBase = { ...draftFor(approved()), base: null };
    assert.match((planPromotion(noBase, approved()) as { reason: string }).reason, /New quote/);
  });

  it("refuses a later draft revision someone else has edited", async () => {
    const quotes = new FakeQuotes(approved());
    const draft = draftFor(quotes.snapshot);
    await quotes.createRevisionFromFinalized({
      expectedAggregateVersion: 4,
      expectedRevisionVersion: 3,
      expectedFingerprint: "fp-rev-2",
    });
    await quotes.updateDraft({ expectedRevisionVersion: 1, patch: { notes: "Hand edit" } });
    const outcome = await promoteDraft(draft, quotes as unknown as QuoteRepository);
    assert.equal(outcome.status, "refused");
    assert.equal(quotes.forks, 1);
  });
});
