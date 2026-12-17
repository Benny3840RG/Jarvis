/**
 * Deterministic grammar for the NOLAN job workbench. No model call.
 *
 * An utterance is split into clauses. Each clause must be understood, or the
 * whole utterance changes nothing (handover: "ask only for the missing
 * decision and hold the affected action"). Speech that matches none of these
 * shapes returns `{ kind: "none" }` and is left to the rest of the voice path.
 */
import type { DraftEdit, DraftField } from "./jobDraft.js";
import { parseSpokenNumber } from "./spokenNumber.js";

export type WorkbenchIntent =
  | { kind: "none" }
  | { kind: "resume" }
  | {
      kind: "recall";
      jobPhrase: string;
      /** "What did we settle on for …" (true) versus a loose "open the …" (false). */
      explicit: boolean;
    }
  | { kind: "read-draft" }
  | { kind: "show-phone" }
  | { kind: "what-changed" }
  | { kind: "promote-request" }
  | {
      kind: "edit";
      edits: DraftEdit[];
      /** True when every edit is a free-text scope change (needs an active job). */
      scopeOnly: boolean;
      reportChange: boolean;
    }
  | { kind: "not-understood"; clause: string };

const FILLER = new Set(["ok", "okay", "right", "cheers", "thanks", "mate", "yep", "so", "and"]);

const LEADING_FILLER =
  /^(?:(?:ok|okay|right|righto|alright|so|and|then|also|actually|no|sorry|um|uh|yeah|nah|look|mate)\b[\s,]*)+/;

function normalize(text: string): string {
  return text.replace(/[‘’]/g, "'").replace(/[“”"]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Clause boundaries: sentence punctuation, and the start of a new figure. */
function splitClauses(text: string): string[] {
  return text
    .split(
      /[.;!?]+|,\s*(?=(?:and\s+)?(?:allow|leave|plus gst|gst|materials)\b)|\s+and\s+(?=(?:allow|leave)\b)/,
    )
    .map((clause) => clause.replace(/^[\s,]+|[\s,]+$/g, ""))
    .filter((clause) => clause.length > 0);
}

function stripLeadingFiller(clause: string): string {
  return clause.replace(LEADING_FILLER, "").trim();
}

const RESUME =
  /\b(?:where (?:did|were|was) we (?:get|got|up)(?: to)?|where were we|where did we leave (?:it|off|things)|pick up where we left off|what were we (?:doing|working on|up to))\b/;

const RECALL = [
  /^what did we (?:settle|agree|decide|land|end up) on (?:for|with) (.+)$/,
  /^what(?:'s| is| was) (?:the )?(?:latest|go|story|deal|status) (?:on|with) (.+)$/,
  /^(?:open|pull up|bring up|load|go to) (.+?)$/,
  /^let'?s (?:do|work on|look at|have a look at|go over) (.+?)$/,
];

const READ_DRAFT =
  /^(?:read (?:me )?(?:back )?the draft|where(?:'s| is) the draft(?: at| up to)?|what(?:'s| is) on the draft|read it back)$/;

const SHOW_PHONE =
  /^(?:show|put|send|chuck|throw) (?:me )?(?:it |that |this |the draft )?(?:up )?(?:on|to) (?:my|the) phone$/;

const PROMOTE =
  /^(?:make (?:that|it|this|the draft) (?:into )?a quote(?: revision)?|turn (?:that|it|this|the draft) into a quote(?: revision)?|promote (?:that|it|this|the draft)|put (?:that|it|this) on the quote|update the quote(?: with (?:that|this|it))?)$/;

const WHAT_CHANGED = /^(?:what(?:'s| has| have)? changed|what did (?:that|it) change)$/;

const HOLD =
  /^(?:hold (?:off|it|that|on)(?: on)?(?: sending(?: it)?)?(?: for now)?|don'?t send (?:it|that|anything)(?: yet)?|leave it as a draft)$/;

const MONEY = String.raw`(?:\$\s?)?([a-z0-9.\s-]+?)(?:\s?(?:dollars|bucks))?`;

const LABOUR_AT = new RegExp(
  String.raw`^(?:allow |put in |make it |that's |call it )?([a-z0-9.\s-]+?) hours?(?: of labour| labour)? at ${MONEY} (?:an|a|per) hour$`,
);
const LABOUR_ONLY = /^(?:allow|put in|call it) ([a-z0-9.\s-]+?) hours?(?: of labour| labour)?$/;
const RATE = new RegExp(
  String.raw`^(?:make the rate|rate(?: is| of)?|charge) ${MONEY} (?:an|a|per) hour$`,
);

const MATERIALS_OPEN =
  /^(?:leave (?:the )?materials (?:open|out|blank|for now|tbc|to be confirmed)|materials (?:are )?(?:open|tbc|to be confirmed|still to come|pending))$/;
const MATERIALS_AMOUNT = new RegExp(
  String.raw`^(?:allow ${MONEY} for materials|materials (?:are |at |of )?${MONEY})$`,
);

const GST_EXCLUSIVE = /^(?:plus gst|gst on top|add gst|that's ex gst|ex gst|prices are ex gst)$/;
const GST_INCLUSIVE =
  /^(?:including gst|gst included|gst inclusive|inc gst|that includes gst|prices include gst)$/;

const CORRECTION =
  /^(?:make|change) (?:that|it|the hours|the rate|materials|the materials) (?:to )?([$a-z0-9.\s-]+?)(?: (hours?|an hour|a hour|per hour|dollars|bucks|for materials))?$/;

const SCOPE_VERB =
  /^(?:make|change|swap|add|drop|remove|extend|move|replace|use|go with|put|include|leave out|take out|run|fit|set)\b/;

/** Other NOLAN requests that start with a change verb are never draft scope. */
const NOT_SCOPE =
  /^(?:make|add|put|set|change|move) (?:a |an |the |my )?(?:note|task|reminder|errand|alarm|timer|booking|appointment)\b|\b(?:on|to|off) (?:my|the) (?:shopping )?(?:list|errands)\b/;

function amountCents(text: string): number | undefined {
  const value = parseSpokenNumber(text);
  if (value === undefined) return undefined;
  const cents = Math.round(value * 100);
  return Number.isSafeInteger(cents) ? cents : undefined;
}

function correctionUnit(clause: string, unitWord: string | undefined): DraftField | undefined {
  if (/\bthe hours\b/.test(clause) || (unitWord && /^hours?$/.test(unitWord))) return "hours";
  if (/\bthe rate\b/.test(clause) || (unitWord && /hour$/.test(unitWord))) return "rate";
  if (/\bmaterials\b/.test(clause) || unitWord === "for materials") return "materials";
  return undefined;
}

type ClauseResult =
  | { kind: "edit"; edit: DraftEdit; scope: boolean }
  | { kind: "report-change" }
  | { kind: "filler" }
  | { kind: "unknown" };

function parseEditClause(raw: string): ClauseResult {
  const clause = stripLeadingFiller(raw);
  if (!clause || FILLER.has(clause)) return { kind: "filler" };
  if (WHAT_CHANGED.test(clause)) return { kind: "report-change" };
  if (HOLD.test(clause)) return { kind: "edit", edit: { kind: "hold" }, scope: false };

  const correction = CORRECTION.exec(clause);
  if (correction) {
    const value = parseSpokenNumber(correction[1]);
    if (value !== undefined) {
      const unit = correctionUnit(clause, correction[2]);
      return {
        kind: "edit",
        edit: { kind: "correct-last", value, ...(unit ? { unit } : {}) },
        scope: false,
      };
    }
  }

  const labourAt = LABOUR_AT.exec(clause);
  if (labourAt) {
    const hours = parseSpokenNumber(labourAt[1]);
    const rateCents = amountCents(labourAt[2]);
    if (hours !== undefined && rateCents !== undefined) {
      return { kind: "edit", edit: { kind: "labour", hours, rateCents }, scope: false };
    }
    return { kind: "unknown" };
  }
  const labourOnly = LABOUR_ONLY.exec(clause);
  if (labourOnly) {
    const hours = parseSpokenNumber(labourOnly[1]);
    if (hours !== undefined) return { kind: "edit", edit: { kind: "labour", hours }, scope: false };
    return { kind: "unknown" };
  }
  const rate = RATE.exec(clause);
  if (rate) {
    const rateCents = amountCents(rate[1]);
    if (rateCents !== undefined)
      return { kind: "edit", edit: { kind: "rate", rateCents }, scope: false };
    return { kind: "unknown" };
  }
  if (MATERIALS_OPEN.test(clause)) {
    return { kind: "edit", edit: { kind: "materials-pending" }, scope: false };
  }
  const materials = MATERIALS_AMOUNT.exec(clause);
  if (materials) {
    const cents = amountCents(materials[1] ?? materials[2]);
    if (cents !== undefined) {
      return { kind: "edit", edit: { kind: "materials-amount", amountCents: cents }, scope: false };
    }
    return { kind: "unknown" };
  }
  if (GST_EXCLUSIVE.test(clause)) {
    return { kind: "edit", edit: { kind: "gst", treatment: "exclusive" }, scope: false };
  }
  if (GST_INCLUSIVE.test(clause)) {
    return { kind: "edit", edit: { kind: "gst", treatment: "inclusive" }, scope: false };
  }
  if (NOT_SCOPE.test(clause)) return { kind: "unknown" };
  // A free-text scope change starts with a change verb and names something
  // other than a bare figure ("make that six" was handled above).
  if (SCOPE_VERB.test(clause) && /[a-z]{3,}.*[a-z]{3,}/.test(clause.replace(SCOPE_VERB, ""))) {
    return { kind: "edit", edit: { kind: "scope", text: scopeText(raw) }, scope: true };
  }
  return { kind: "unknown" };
}

/** Keep the speaker's words, minus leading filler, with a capital first letter. */
function scopeText(raw: string): string {
  const lowered = raw.trim();
  const stripped = lowered.replace(new RegExp(LEADING_FILLER.source, "i"), "").trim();
  return stripped.charAt(0).toUpperCase() + stripped.slice(1);
}

function jobPhrase(text: string): string {
  return text
    .replace(/^(?:the|that|this|our|my)\s+/, "")
    .replace(/\s+(?:job|one|quote|draft)$/, "")
    .trim();
}

export function parseWorkbenchUtterance(transcript: string): WorkbenchIntent {
  const text = normalize(transcript);
  if (!text) return { kind: "none" };
  const whole = stripLeadingFiller(text.replace(/[.?!]+$/, ""));

  if (RESUME.test(text)) return { kind: "resume" };
  if (READ_DRAFT.test(whole)) return { kind: "read-draft" };
  if (SHOW_PHONE.test(whole)) return { kind: "show-phone" };
  if (WHAT_CHANGED.test(whole)) return { kind: "what-changed" };
  if (PROMOTE.test(whole)) return { kind: "promote-request" };
  for (const [index, pattern] of RECALL.entries()) {
    const match = pattern.exec(whole);
    if (match) {
      const phrase = jobPhrase(match[1]);
      if (phrase && phrase.length <= 60) {
        return { kind: "recall", jobPhrase: phrase, explicit: index < 2 };
      }
    }
  }

  // Keep the original casing for free-text scope changes.
  const casedClauses = splitClauses(transcript.replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim());
  const edits: DraftEdit[] = [];
  let reportChange = false;
  let scopeOnly = true;
  let unknown: string | undefined;
  for (const cased of casedClauses) {
    const result = parseEditClause(cased.toLowerCase());
    if (result.kind === "filler") continue;
    if (result.kind === "report-change") {
      reportChange = true;
      continue;
    }
    if (result.kind === "unknown") {
      unknown ??= cased;
      continue;
    }
    edits.push(
      result.edit.kind === "scope" ? { kind: "scope", text: scopeText(cased) } : result.edit,
    );
    if (!result.scope) scopeOnly = false;
  }
  if (edits.length === 0) return { kind: "none" };
  // Only free-text clauses and something we didn't follow: not ours to claim.
  if (unknown !== undefined && scopeOnly) return { kind: "none" };
  if (unknown !== undefined) return { kind: "not-understood", clause: unknown };
  return { kind: "edit", edits, scopeOnly, reportChange };
}
