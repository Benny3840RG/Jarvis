/**
 * "Decisions waiting on you" for NOLAN's spoken rundown: staged changes on the
 * Approvals page and the open job workbench draft. Read-only. Each source is
 * read on its own, so one failure is named and the other still answers.
 */
import type { ToolActionService } from "../actions/toolActions.js";
import type { WorkbenchService } from "../workbench/workbenchService.js";

const APPROVALS_LIMIT = 100;

export async function readAwaitingDecisions(sources: {
  toolActions: Pick<ToolActionService, "countProposed"> | null;
  workbench: Pick<WorkbenchService, "view"> | null;
}): Promise<string[]> {
  const items: string[] = [];
  const count = sources.toolActions?.countProposed;
  if (count) {
    try {
      const result = await count.call(sources.toolActions, { limit: APPROVALS_LIMIT });
      if (result.count > 0) {
        const n = result.capped ? `over ${result.count}` : String(result.count);
        items.push(
          `${n} staged ${result.count === 1 ? "change" : "changes"} to approve on the Approvals page`,
        );
      }
    } catch {
      items.push("staged approvals couldn't be read");
    }
  }
  if (sources.workbench) {
    try {
      const view = await sources.workbench.view();
      const job = view.context.activeProjectTitle;
      if (job && view.needsDecision) {
        const bits: string[] = [];
        if (view.quote && view.quote !== "unavailable" && view.quote.status !== "finalized") {
          bits.push(`quote ${view.quote.number} revision ${view.quote.revision} not finalized`);
        }
        const notes = view.context.notedChanges.length;
        if (notes > 0)
          bits.push(`${notes === 1 ? "a change" : `${notes} changes`} not on the quote yet`);
        if (view.context.held) bits.push("on hold");
        items.push(`the ${job} job${bits.length > 0 ? `: ${bits.join(", ")}` : ""}`);
      }
    } catch {
      items.push("the job workbench couldn't be read");
    }
  }
  return items;
}
