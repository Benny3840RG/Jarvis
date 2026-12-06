import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { describeReadinessFailures } from "../src/development/readinessText.js";

describe("describeReadinessFailures", () => {
  it("groups per-criterion proof codes into one readable line", () => {
    assert.deepEqual(
      describeReadinessFailures([
        ...Array.from({ length: 10 }, (_, i) => `criterion-missing-passing-proof:issue-${i + 1}`),
        "criterion-missing-passing-proof:post-merge-ci",
        "residual-uncertainty-not-recorded",
      ]),
      [
        "No passing proof yet for 11 acceptance criteria (issue-1, issue-2, issue-3, issue-4, issue-5 and 6 more).",
        "How certain the result is hasn't been recorded yet.",
      ],
    );
  });

  it("keeps order, uses the singular, and separates independent checks", () => {
    assert.deepEqual(
      describeReadinessFailures([
        "external-effects-unreconciled",
        "criterion-missing-independent-proof:ci",
        "criterion-missing-passing-proof:a",
        "criterion-missing-passing-proof:b",
      ]),
      [
        "An outside effect, such as a merge, hasn't been reconciled yet.",
        "No independent check yet for 1 acceptance criterion (ci).",
        "No passing proof yet for 2 acceptance criteria (a, b).",
      ],
    );
  });

  it("translates every code the ΩΣ policy and live-work read model emit", () => {
    for (const code of [
      "no-acceptance-criteria",
      "duplicate-acceptance-criterion-id",
      "validation-proof-unknown-criterion",
      "passing-proof-missing-evidence",
      "validation-proof-failed",
      "critical-evidence-contradiction",
      "external-effects-unreconciled",
      "invalid-residual-uncertainty",
      "residual-uncertainty-not-recorded",
      "uncertainty-budget-exceeded",
      "omega-mission-not-linked",
      "omega-readiness-unavailable",
    ]) {
      const [line] = describeReadinessFailures([code]);
      assert.ok(line && !line.includes(code) && !line.startsWith("Not ready:"), code);
    }
  });

  it("falls back to the raw code for anything new and dedupes identical lines", () => {
    assert.deepEqual(
      describeReadinessFailures([
        "invalid-residual-uncertainty",
        "residual-uncertainty-not-recorded",
        "brand-new-code",
      ]),
      ["How certain the result is hasn't been recorded yet.", "Not ready: brand-new-code"],
    );
    assert.deepEqual(describeReadinessFailures([]), []);
  });
});
