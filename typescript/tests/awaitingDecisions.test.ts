import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { readAwaitingDecisions } from "../src/briefs/awaitingDecisions.js";
import { InMemoryWorkbenchStore } from "../src/workbench/workbenchStore.js";
import { WorkbenchService } from "../src/workbench/workbenchService.js";

describe("decisions waiting on the owner", () => {
  it("lists staged approvals and the open workbench draft", async () => {
    const workbench = new WorkbenchService({
      store: new InMemoryWorkbenchStore(),
      projects: {
        list: async () => [
          {
            id: "p",
            clientId: "c",
            title: "Testerson deck",
            status: "active",
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
      approvedScope: { forProject: async () => ({ status: "none" }) },
      clock: () => 1_000,
    });
    await workbench.handle("What did we settle on for the deck?");
    await workbench.handle("Allow eight hours at a hundred an hour");
    const items = await readAwaitingDecisions({
      toolActions: { countProposed: async () => ({ count: 1, capped: false }) },
      workbench,
    });
    assert.deepEqual(items, [
      "1 staged change to approve on the Approvals page",
      "the Testerson deck draft, still open: materials, GST treatment",
    ]);
  });

  it("names a source it couldn't read and still reports the other", async () => {
    const items = await readAwaitingDecisions({
      toolActions: { countProposed: () => Promise.reject(new Error("down")) },
      workbench: { view: async () => ({ context: emptyContext(), draft: null }) },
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

function emptyContext() {
  return {
    activeProjectId: null,
    activeProjectTitle: null,
    lastActivityAt: null,
    lastReply: null,
    pendingChoice: null,
  };
}
