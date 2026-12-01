/**
 * Plain-English lines for ΩΣ readiness failure codes. The codes stay the
 * durable contract (`omegaReadiness.failures`); these lines are for people.
 * Per-criterion codes are grouped so ten missing proofs read as one line.
 */

const FIXED: Readonly<Record<string, string>> = {
  "no-acceptance-criteria": "The mission has no acceptance criteria to check.",
  "duplicate-acceptance-criterion-id": "Two acceptance criteria share the same ID.",
  "validation-proof-unknown-criterion": "A proof points at a criterion this mission doesn't have.",
  "passing-proof-missing-evidence": "A passing proof has no evidence attached.",
  "validation-proof-failed": "A validation check failed.",
  "critical-evidence-contradiction": "Critical evidence contradicts itself and needs reconciling.",
  "external-effects-unreconciled":
    "An outside effect, such as a merge, hasn't been reconciled yet.",
  "residual-uncertainty-not-recorded": "How certain the result is hasn't been recorded yet.",
  "invalid-residual-uncertainty": "How certain the result is hasn't been recorded yet.",
  "uncertainty-budget-exceeded": "The result is less certain than the allowed limit.",
  "omega-mission-not-linked": "No ΩΣ completion record is linked to this mission.",
  "omega-readiness-unavailable": "ΩΣ readiness wasn't reported.",
};

const GROUPED: ReadonlyArray<{ prefix: string; describe: (ids: string) => string }> = [
  {
    prefix: "criterion-missing-passing-proof:",
    describe: (ids) => `No passing proof yet for ${ids}.`,
  },
  {
    prefix: "criterion-missing-independent-proof:",
    describe: (ids) => `No independent check yet for ${ids}.`,
  },
];

const MAX_IDS_SHOWN = 5;

function criteria(ids: readonly string[]): string {
  const noun = ids.length === 1 ? "1 acceptance criterion" : `${ids.length} acceptance criteria`;
  const shown = ids.slice(0, MAX_IDS_SHOWN).join(", ");
  const rest = ids.length > MAX_IDS_SHOWN ? ` and ${ids.length - MAX_IDS_SHOWN} more` : "";
  return `${noun} (${shown}${rest})`;
}

export function describeReadinessFailures(failures: readonly string[]): string[] {
  const lines: string[] = [];
  const groups = new Map<string, string[]>();
  for (const failure of failures) {
    const group = GROUPED.find((entry) => failure.startsWith(entry.prefix));
    if (group) {
      const ids = groups.get(group.prefix);
      const id = failure.slice(group.prefix.length);
      if (ids) ids.push(id);
      else {
        groups.set(group.prefix, [id]);
        lines.push(group.prefix);
      }
      continue;
    }
    const line = FIXED[failure] ?? `Not ready: ${failure}`;
    if (!lines.includes(line)) lines.push(line);
  }
  return lines.map((line) => {
    const group = GROUPED.find((entry) => entry.prefix === line);
    return group ? group.describe(criteria(groups.get(line)!)) : line;
  });
}
