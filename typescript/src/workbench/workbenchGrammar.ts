/**
 * Deterministic grammar for NOLAN's job workbench. No model call.
 *
 * The workbench owns context ("what did we settle on for that deck", "where
 * did we get to", "hold off sending", change notes) and never quote figures.
 * A labour clause ("allow eight hours at a hundred an hour") is recognised
 * only so it can be handed, with the job's quote, to the #973 voice quote path
 * (voiceQuoteLabour), which reads the figures, reads them back and saves them.
 *
 * An utterance is split into clauses. If any clause isn't understood, the
 * whole utterance changes nothing. Speech that matches none of these shapes
 * returns `{ kind: "none" }` and is left to the rest of the voice path.
 */

export type WorkbenchIntent =
  | { kind: "none" }
  | { kind: "resume" }
  | {
      kind: "recall";
      jobPhrase: string;
      /** "What did we settle on for …" (true) versus a loose "open the …" (false). */
      explicit: boolean;
    }
  | { kind: "read-quote" }
  | { kind: "show-phone" }
  | { kind: "what-changed" }
  | {
      kind: "work";
      /** Free-text changes to note against the job ("make the screen vertical, last bay only"). */
      notes: string[];
      /** A labour clause for the quote path, lower-cased as spoken ("allow eight hours at a hundred an hour"). */
      labour?: string;
      materialsOpen: boolean;
      hold: boolean;
    }
  | { kind: "not-understood"; clause: string };

const FILLER = new Set(["ok", "okay", "right", "cheers", "thanks", "mate", "yep", "so", "and"]);

const LEADING_FILLER =
  /^(?:(?:ok|okay|right|righto|alright|so|and|then|also|actually|no|sorry|um|uh|yeah|nah|look|mate)\b[\s,]*)+/;

function normalize(text: string): string {
  return text.replace(/[‘’]/g, "'").replace(/[“”"]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Clause boundaries: sentence punctuation, and the start of a new figure. A
 * point with a digit after it is a decimal ("7.5 hours", "92.50 an hour").
 */
function splitClauses(text: string): string[] {
  return text
    .split(
      /(?:[;!?]|\.(?!\d))+|,\s*(?=(?:and\s+)?(?:allow|leave)\b)|\s+(?:and\s+)?(?=(?:allow|leave)\s)/i,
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

const READ_QUOTE =
  /^(?:read (?:me )?(?:back )?the (?:draft|quote)|where(?:'s| is) the (?:draft|quote)(?: at| up to)?|what(?:'s| is) on the (?:draft|quote)|read it back)$/;

const SHOW_PHONE =
  /^(?:show|put|send|chuck|throw) (?:me )?(?:it |that |this |the draft |the quote )?(?:up )?(?:on|to) (?:my|the) phone$/;

const WHAT_CHANGED = /^(?:what(?:'s| has| have)? changed|what did (?:that|it) change)$/;

const HOLD =
  /^(?:hold (?:off|it|that|on)(?: on)?(?: sending(?: it)?)?(?: for now)?|don'?t send (?:it|that|anything)(?: yet)?|leave it as a draft)$/;

/** The #973 quote path's labour shape, without a quote reference. */
const LABOUR =
  /^(?:allow|put in|labour|labor)(?: for)? .+? hours? at .+?(?: dollars)? (?:an|a|per) hour$/;

/** Already names its quote: the quote path handles it as said. */
export const NAMES_A_QUOTE = /^(?:on|for) (?:quote |the .+? quote)/;

const MATERIALS_OPEN =
  /^(?:leave (?:the )?materials? (?:open|out|blank|for now|tbc|to be confirmed)|materials (?:are )?(?:open|tbc|to be confirmed|still to come|pending))$/;

const SCOPE_VERB =
  /^(?:make|change|swap|add|drop|remove|extend|move|replace|use|go with|put|include|leave out|take out|run|fit|set)\b/;

/** Other NOLAN requests that start with a change verb are never job notes. */
const NOT_SCOPE =
  /^(?:make|add|put|set|change|move) (?:a |an |the |my )?(?:note|task|reminder|errand|alarm|timer|booking|appointment)\b|\b(?:on|to|off) (?:my|the) (?:shopping )?(?:list|errands)\b|^(?:make|change) (?:that|it|the hours|the rate)\b/;

type ClauseResult =
  | { kind: "note"; text: string }
  | { kind: "labour"; text: string }
  | { kind: "materials-open" }
  | { kind: "hold" }
  | { kind: "report-change" }
  | { kind: "filler" }
  | { kind: "unknown" };

/** Keep the speaker's words, minus leading filler, with a capital first letter. */
function noteText(raw: string): string {
  const stripped = raw.trim().replace(new RegExp(LEADING_FILLER.source, "i"), "").trim();
  return stripped.charAt(0).toUpperCase() + stripped.slice(1);
}

function parseClause(cased: string): ClauseResult {
  const clause = stripLeadingFiller(cased.toLowerCase());
  if (!clause || FILLER.has(clause)) return { kind: "filler" };
  if (WHAT_CHANGED.test(clause)) return { kind: "report-change" };
  if (HOLD.test(clause)) return { kind: "hold" };
  if (LABOUR.test(clause)) return { kind: "labour", text: clause };
  if (MATERIALS_OPEN.test(clause)) return { kind: "materials-open" };
  if (NOT_SCOPE.test(clause)) return { kind: "unknown" };
  // A free-text change starts with a change verb and names something.
  if (SCOPE_VERB.test(clause) && /[a-z]{3,}.*[a-z]{3,}/.test(clause.replace(SCOPE_VERB, ""))) {
    return { kind: "note", text: noteText(cased) };
  }
  return { kind: "unknown" };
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
  if (READ_QUOTE.test(whole)) return { kind: "read-quote" };
  if (SHOW_PHONE.test(whole)) return { kind: "show-phone" };
  if (WHAT_CHANGED.test(whole)) return { kind: "what-changed" };
  if (NAMES_A_QUOTE.test(whole)) return { kind: "none" };
  for (const [index, pattern] of RECALL.entries()) {
    const match = pattern.exec(whole);
    if (match) {
      const phrase = jobPhrase(match[1]);
      if (phrase && phrase.length <= 60) {
        return { kind: "recall", jobPhrase: phrase, explicit: index < 2 };
      }
    }
  }

  const clauses = splitClauses(transcript.replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim());
  const notes: string[] = [];
  let labour: string | undefined;
  let materialsOpen = false;
  let hold = false;
  let claimed = false;
  let unknown: string | undefined;
  for (const cased of clauses) {
    const result = parseClause(cased);
    switch (result.kind) {
      case "filler":
      case "report-change":
        break;
      case "unknown":
        unknown ??= cased;
        break;
      case "note":
        notes.push(result.text);
        break;
      case "labour":
        if (labour !== undefined) return { kind: "not-understood", clause: cased };
        labour = result.text;
        claimed = true;
        break;
      case "materials-open":
        materialsOpen = true;
        claimed = true;
        break;
      case "hold":
        hold = true;
        claimed = true;
        break;
    }
  }
  if (!claimed && notes.length === 0) return { kind: "none" };
  // Only free-text clauses plus something we didn't follow: not ours to claim.
  if (unknown !== undefined && !claimed) return { kind: "none" };
  if (unknown !== undefined) return { kind: "not-understood", clause: unknown };
  return {
    kind: "work",
    notes,
    ...(labour === undefined ? {} : { labour }),
    materialsOpen,
    hold,
  };
}

/** The sentence the #973 quote path reads: "on quote BTQ-0001 allow … an hour, leave materials open". */
export function quoteLabourSentence(
  number: string,
  labour: string,
  materialsOpen: boolean,
): string {
  return `on quote ${number} ${labour}${materialsOpen ? ", leave materials open" : ""}`;
}
