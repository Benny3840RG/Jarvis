import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { bundleHud } from "../src/mcp/hud/bundle.mjs";

type HudState = { workbench: unknown };

/** The HUD's own update(), run on a bare state. */
function loadUpdate(state: HudState): (data: Record<string, unknown>) => void {
  const line = bundleHud().match(/^\s*function update\(result\) .*$/m);
  assert.ok(line, "update() not found in the HUD");
  return new Function(
    "state",
    "structured",
    "recalc",
    "render",
    `"use strict"; ${line[0]}\n return update;`,
  )(
    state,
    (data: unknown) => data,
    () => undefined,
    () => undefined,
  );
}

const WORKBENCH = { context: { activeProjectTitle: "Testerson back deck" }, quote: null };
const COUNTS = { activeTasks: 0, completedTasks: 0, reminders: 0 };

describe("HUD job draft freshness", () => {
  it("drops the job draft when a full snapshot could not read the workbench", () => {
    const state: HudState = { workbench: null };
    const update = loadUpdate(state);
    update({ workbench: WORKBENCH, counts: COUNTS });
    assert.deepEqual(state.workbench, WORKBENCH);
    update({ counts: COUNTS });
    assert.equal(state.workbench, null, "old figures must not stay on screen");
  });

  it("keeps the job draft on a partial tool result", () => {
    const state: HudState = { workbench: null };
    const update = loadUpdate(state);
    update({ workbench: WORKBENCH, counts: COUNTS });
    update({ tasks: [] });
    assert.deepEqual(state.workbench, WORKBENCH);
  });
});
