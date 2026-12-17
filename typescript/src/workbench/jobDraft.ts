/**
 * NOLAN job workbench: a working draft of a change to one job, built and
 * corrected by voice ("make the screen vertical, last bay only, allow eight
 * hours at a hundred an hour, leave materials open … actually make that six").
 *
 * A working draft is never a quote. It never edits, finalizes or sends a quote
 * revision: the approved quote it starts from is only referenced. Money is held
 * in integer cents and computed deterministically. Every change makes a new
 * version, and the previous versions are kept so "what changed?" is answered
 * from records rather than memory.
 */

export type GstTreatment = "unconfirmed" | "exclusive" | "inclusive";

export type DraftField = "hours" | "rate" | "materials";

export type DraftBaseQuote = {
  quoteId: string;
  number: string;
  revision: number;
  /** Subtotal of the approved revision, ex GST, in cents. */
  subtotalCents: number;
  totalCents: number;
  taxRate?: number;
};

export type DraftLabour = {
  hours: number;
  rateCents: number;
  rateSource: "spoken" | "business-default";
};

export type DraftMaterials = { status: "pending" } | { status: "set"; amountCents: number };

export type DraftScopeChange = { text: string; addedAt: number };

/** The values one version holds. Versions are immutable once written. */
export type JobDraftState = {
  scopeChanges: DraftScopeChange[];
  labour?: DraftLabour;
  materials: DraftMaterials;
  gst: GstTreatment;
  gstSource?: "spoken" | "approved-quote";
  held: boolean;
};

export type JobDraftVersion = {
  version: number;
  at: number;
  /** One short sentence: what this version changed. */
  change: string;
  state: JobDraftState;
};

export type JobDraft = {
  id: string;
  projectId: string;
  projectTitle: string;
  base: DraftBaseQuote | null;
  version: number;
  state: JobDraftState;
  /** The field the last numeric change touched, for "make that six". */
  lastTouched?: DraftField;
  /** Oldest first, including the current version. */
  history: JobDraftVersion[];
  /** The draft quote revision made from this draft, by the owner's tap. */
  promotion?: DraftPromotion;
  createdAt: number;
  updatedAt: number;
};

export type DraftPromotion = {
  quoteId: string;
  quoteNumber: string;
  revision: number;
  /** The draft version the owner approved. A later change needs a new approval. */
  draftVersion: number;
  at: number;
};

/** Versions kept per draft. Older ones are dropped oldest first. */
export const DRAFT_HISTORY_LIMIT = 30;

export const SCOPE_CHANGE_MAX_CHARS = 200;

export type DraftEdit =
  | { kind: "scope"; text: string }
  | { kind: "labour"; hours: number; rateCents?: number }
  | { kind: "rate"; rateCents: number }
  | { kind: "materials-pending" }
  | { kind: "materials-amount"; amountCents: number }
  | { kind: "gst"; treatment: Exclude<GstTreatment, "unconfirmed"> }
  | { kind: "correct-last"; value: number; unit?: DraftField }
  | { kind: "hold" };

export class DraftEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DraftEditError";
  }
}

export function newJobDraft(input: {
  id: string;
  projectId: string;
  projectTitle: string;
  base: DraftBaseQuote | null;
  now: number;
}): JobDraft {
  const state: JobDraftState = {
    scopeChanges: [],
    materials: { status: "pending" },
    gst: input.base?.taxRate !== undefined && input.base.taxRate > 0 ? "exclusive" : "unconfirmed",
    ...(input.base?.taxRate !== undefined && input.base.taxRate > 0
      ? { gstSource: "approved-quote" as const }
      : {}),
    held: false,
  };
  return {
    id: input.id,
    projectId: input.projectId,
    projectTitle: input.projectTitle,
    base: input.base,
    version: 0,
    state,
    history: [],
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function labourCents(labour: DraftLabour | undefined): number | undefined {
  if (!labour) return undefined;
  return Math.round(labour.hours * labour.rateCents);
}

/** Known ex-GST subtotal, or `undefined` while labour or materials are open. */
export function knownSubtotalCents(state: JobDraftState): number | undefined {
  const labour = labourCents(state.labour);
  if (labour === undefined || state.materials.status !== "set") return undefined;
  return labour + state.materials.amountCents;
}

function validHours(hours: number): number {
  if (!Number.isFinite(hours) || hours <= 0 || hours > 1000) {
    throw new DraftEditError("Hours must be more than 0 and at most 1000.");
  }
  if (Math.round(hours * 4) !== hours * 4) {
    throw new DraftEditError("Hours are taken to the quarter hour.");
  }
  return hours;
}

function validCents(cents: number, what: string): number {
  if (!Number.isInteger(cents) || cents < 0 || cents > 100_000_000) {
    throw new DraftEditError(`${what} is out of range.`);
  }
  return cents;
}

/**
 * Apply one utterance's edits as one new version. All or nothing: an invalid
 * edit throws and nothing changes. `defaultRateCents` is used only when hours
 * are given without a rate and no rate is on the draft yet.
 */
export function applyDraftEdits(
  draft: JobDraft,
  edits: readonly DraftEdit[],
  now: number,
  defaultRateCents?: number,
): JobDraft {
  if (edits.length === 0) throw new DraftEditError("Nothing to change.");
  const state: JobDraftState = structuredClone(draft.state);
  let lastTouched = draft.lastTouched;
  const changes: string[] = [];
  for (const edit of edits) {
    switch (edit.kind) {
      case "scope": {
        const text = edit.text.trim().replace(/\s+/g, " ");
        if (!text) throw new DraftEditError("The change was empty.");
        if (text.length > SCOPE_CHANGE_MAX_CHARS) {
          throw new DraftEditError("That change is too long to hold. Say it in shorter parts.");
        }
        const last = state.scopeChanges.at(-1);
        if (!last || last.text.toLowerCase() !== text.toLowerCase()) {
          state.scopeChanges.push({ text, addedAt: now });
        }
        changes.push(`scope: ${text}`);
        break;
      }
      case "labour": {
        const hours = validHours(edit.hours);
        const rateCents =
          edit.rateCents ?? state.labour?.rateCents ?? defaultRateCents ?? undefined;
        if (rateCents === undefined) {
          throw new DraftEditError("I need an hourly rate for that labour.");
        }
        validCents(rateCents, "The hourly rate");
        const rateSource: DraftLabour["rateSource"] =
          edit.rateCents !== undefined
            ? "spoken"
            : state.labour
              ? state.labour.rateSource
              : "business-default";
        state.labour = { hours, rateCents, rateSource };
        lastTouched = "hours";
        changes.push(`labour ${formatHours(hours)} at ${formatRate(rateCents)}`);
        break;
      }
      case "rate": {
        if (!state.labour) throw new DraftEditError("There's no labour on the draft yet.");
        state.labour = {
          ...state.labour,
          rateCents: validCents(edit.rateCents, "The hourly rate"),
          rateSource: "spoken",
        };
        lastTouched = "rate";
        changes.push(`rate ${formatRate(edit.rateCents)}`);
        break;
      }
      case "materials-pending":
        state.materials = { status: "pending" };
        changes.push("materials left open");
        break;
      case "materials-amount":
        state.materials = {
          status: "set",
          amountCents: validCents(edit.amountCents, "The materials amount"),
        };
        lastTouched = "materials";
        changes.push(`materials ${formatMoney(edit.amountCents)}`);
        break;
      case "gst":
        state.gst = edit.treatment;
        state.gstSource = "spoken";
        changes.push(edit.treatment === "exclusive" ? "GST on top" : "GST included");
        break;
      case "correct-last": {
        const field = edit.unit ?? lastTouched;
        if (!field) throw new DraftEditError("I'm not sure which figure to change.");
        if (field === "hours") {
          if (!state.labour) throw new DraftEditError("There's no labour on the draft yet.");
          state.labour = { ...state.labour, hours: validHours(edit.value) };
          changes.push(`hours to ${formatHours(edit.value)}`);
        } else if (field === "rate") {
          if (!state.labour) throw new DraftEditError("There's no labour on the draft yet.");
          const cents = validCents(Math.round(edit.value * 100), "The hourly rate");
          state.labour = { ...state.labour, rateCents: cents, rateSource: "spoken" };
          changes.push(`rate to ${formatRate(cents)}`);
        } else {
          const cents = validCents(Math.round(edit.value * 100), "The materials amount");
          state.materials = { status: "set", amountCents: cents };
          changes.push(`materials to ${formatMoney(cents)}`);
        }
        lastTouched = field;
        break;
      }
      case "hold":
        state.held = true;
        changes.push("held, not to be sent");
        break;
    }
  }
  const version = draft.version + 1;
  const entry: JobDraftVersion = {
    version,
    at: now,
    change: changes.join("; "),
    state: structuredClone(state),
  };
  const history = [...draft.history, entry].slice(-DRAFT_HISTORY_LIMIT);
  return {
    ...draft,
    version,
    state,
    ...(lastTouched ? { lastTouched } : {}),
    history,
    updatedAt: now,
  };
}

// ---------------------------------------------------------------------------
// Spoken wording
// ---------------------------------------------------------------------------

export function formatMoney(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const rest = abs % 100;
  const text =
    "$" + dollars.toLocaleString("en-AU") + (rest === 0 ? "" : "." + String(rest).padStart(2, "0"));
  return negative ? `-${text}` : text;
}

export function formatRate(cents: number): string {
  return `${formatMoney(cents)} an hour`;
}

export function formatHours(hours: number): string {
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

function gstSentence(state: JobDraftState): string {
  switch (state.gst) {
    case "exclusive":
      return state.gstSource === "approved-quote"
        ? "Figures are ex GST, as on the approved quote."
        : "Figures are ex GST, GST on top.";
    case "inclusive":
      return "You said GST is included.";
    default:
      return "GST treatment isn't confirmed.";
  }
}

/** The draft as one short spoken paragraph. Never calls it a quote. */
export function describeDraft(draft: JobDraft): string {
  const s = draft.state;
  const parts: string[] = [`Working draft for ${draft.projectTitle}, version ${draft.version}.`];
  if (s.scopeChanges.length > 0) {
    parts.push(`Changes: ${s.scopeChanges.map((c) => c.text).join("; ")}.`);
  }
  const labour = labourCents(s.labour);
  if (s.labour && labour !== undefined) {
    parts.push(
      `Labour ${formatHours(s.labour.hours)} at ${formatRate(s.labour.rateCents)}, ${formatMoney(labour)}` +
        (s.labour.rateSource === "business-default" ? " at your default rate." : "."),
    );
  } else {
    parts.push("No labour yet.");
  }
  if (s.materials.status === "set") {
    parts.push(`Materials ${formatMoney(s.materials.amountCents)}.`);
  } else {
    parts.push("Materials still open, so there's no total yet.");
  }
  const subtotal = knownSubtotalCents(s);
  if (subtotal !== undefined) parts.push(`Subtotal ${formatMoney(subtotal)}, not a final quote.`);
  parts.push(gstSentence(s));
  if (s.held) parts.push("On hold. Nothing will be sent.");
  if (draft.base) parts.push(`Quote ${draft.base.number} is unchanged.`);
  return parts.join(" ");
}

/** "What changed?": this version against the one before it. */
export function describeLastChange(draft: JobDraft): string {
  const current = draft.history.at(-1);
  if (!current) return `Nothing has changed on the ${draft.projectTitle} draft yet.`;
  const previous = draft.history.at(-2);
  const parts: string[] = [];
  const before = previous ? labourCents(previous.state.labour) : undefined;
  const after = labourCents(current.state.labour);
  if (after !== undefined && current.state.labour) {
    if (before === undefined) {
      parts.push(
        `Labour is ${formatMoney(after)}: ${formatHours(current.state.labour.hours)} at ${formatRate(current.state.labour.rateCents)}.`,
      );
    } else if (before !== after) {
      const delta = after - before;
      parts.push(
        `Labour is now ${formatMoney(after)}, ${delta < 0 ? "down" : "up"} ${formatMoney(Math.abs(delta))}` +
          ` (${formatHours(current.state.labour.hours)} at ${formatRate(current.state.labour.rateCents)}).`,
      );
    } else {
      parts.push(`Labour unchanged at ${formatMoney(after)}.`);
    }
  }
  if (previous) {
    const kept = previous.state.scopeChanges.filter((c) =>
      current.state.scopeChanges.some((d) => d.text === c.text),
    );
    const added = current.state.scopeChanges.filter(
      (c) => !previous.state.scopeChanges.some((d) => d.text === c.text),
    );
    if (added.length > 0) parts.push(`Added: ${added.map((c) => c.text).join("; ")}.`);
    if (kept.length > 0) parts.push(`Kept: ${kept.map((c) => c.text).join("; ")}.`);
  } else if (current.state.scopeChanges.length > 0) {
    parts.push(`Changes: ${current.state.scopeChanges.map((c) => c.text).join("; ")}.`);
  }
  if (current.state.materials.status === "pending") parts.push("Materials still open.");
  if (parts.length === 0) parts.push(`Version ${current.version}: ${current.change}.`);
  return parts.join(" ");
}

/** Open decisions on the draft, in the order they block a quote. */
export function outstandingDecisions(draft: JobDraft): string[] {
  const out: string[] = [];
  if (!draft.state.labour) out.push("labour");
  if (draft.state.materials.status === "pending") out.push("materials");
  if (draft.state.gst === "unconfirmed") out.push("GST treatment");
  out.push("your approval before it becomes a quote revision");
  return out;
}
