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
      const draft = (await sources.workbench.view()).draft;
      if (draft && draft.version > 0) {
        const open = draft.outstanding.filter((item) => !item.startsWith("your approval"));
        items.push(
          `the ${draft.projectTitle} draft${draft.held ? ", on hold" : ""}` +
            (open.length > 0 ? `, still open: ${open.join(", ")}` : ""),
        );
      }
    } catch {
      items.push("the job workbench couldn't be read");
    }
  }
  return items;
}
