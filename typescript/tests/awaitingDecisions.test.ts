import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { readAwaitingDecisions } from "../src/briefs/awaitingDecisions.js";
import type { WorkbenchView } from "../src/workbench/workbenchService.js";

function view(
  overrides: Partial<WorkbenchView["context"]> = {},
  rest: Partial<WorkbenchView> = {},
) {
  return {
    context: {
      activeProjectId: "p",
      activeProjectTitle: "Testerson deck",
      activeQuoteNumber: "BTQ-0001",
      notedChanges: [],
      held: false,
      lastQuoteChange: null,
      lastActivityAt: 1,
      lastReply: null,
      pendingChoice: null,
      ...overrides,
    },
    quote: {
      quoteId: "q",
      number: "BTQ-0001",
      revision: 2,
      status: "draft" as const,
      commercialStatus: "open",
      labour: null,
      lineCount: 1,
      subtotalCents: 60_000,
      totalCents: 66_000,
      taxRate: 0.1,
    },
    needsDecision: true,
    ...rest,
  } satisfies WorkbenchView;
}

describe("decisions waiting on the owner", () => {
  it("lists staged approvals and the job waiting on the owner", async () => {
    const items = await readAwaitingDecisions({
      toolActions: { countProposed: async () => ({ count: 1, capped: false }) },
      workbench: {
        view: async () => view({ notedChanges: ["Make the screen vertical"], held: true }),
      },
    });
    assert.deepEqual(items, [
      "1 staged change to approve on the Approvals page",
      "the Testerson deck job: quote BTQ-0001 revision 2 not finalized, a change not on the quote yet, on hold",
    ]);
  });

  it("names a source it couldn't read and still reports the other", async () => {
    const items = await readAwaitingDecisions({
      toolActions: { countProposed: () => Promise.reject(new Error("down")) },
      workbench: { view: async () => view({}, { needsDecision: false }) },
    });
    assert.deepEqual(items, ["staged approvals couldn't be read"]);
  });

  it("says nothing when nothing is waiting", async () => {
    assert.deepEqual(
      await readAwaitingDecisions({
        toolActions: { countProposed: async () => ({ count: 0, capped: false }) },
        workbench: null,
      }),
      [],
    );
  });
});
