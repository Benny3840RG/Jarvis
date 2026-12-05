import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { renderApprovalsPage } from "../src/approvals/approvalsPage.js";
import { renderOwnerDecisionsPage } from "../src/ownerGate/ownerDecisionPage.js";
import { renderPersistencePage } from "../src/settings/persistencePage.js";

function nav(html: string): string {
  return html.slice(html.indexOf('<nav aria-label="Settings">'), html.indexOf("</nav>"));
}

describe("settings pages lead back to the HUD (owner request, 6 Dec 2026)", () => {
  for (const [name, html] of [
    ["approvals", renderApprovalsPage()],
    ["owner decisions", renderOwnerDecisionsPage()],
    ["persistence", renderPersistencePage("convex")],
  ] as const) {
    it(`${name} starts its nav with a link back to the HUD and offers Approvals`, () => {
      const links = nav(html);
      assert.match(
        links,
        /^<nav aria-label="Settings">\s*<a class="tab" href="\/hud">← NOLAN HUD<\/a>/,
      );
      assert.match(links, /href="\/settings\/approvals"/);
    });
  }
});
