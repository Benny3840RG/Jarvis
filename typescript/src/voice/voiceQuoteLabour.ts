/**
 * NOLAN voice — changing a draft quote's labour by voice (#973, milestone 1 slice 1).
 *
 *   "Nolan, on quote 1042 allow eight hours at a hundred an hour, leave materials open."
 *   "Nolan, actually make that six. What changed?"
 *
 * This module is pure and deterministic: no model call, no I/O. It reads the
 * spoken figures, does the money in whole cents and words the read-back. The
 * session resolves the quote, arms the read-back and waits for "Nolan confirm";
 * the save itself is `writeQuoteLabour` in voiceQuoteEdit.ts.
 *
 * Safety contract:
 *   - The sentence is anchored; a figure that does not read as exactly one
 *     number is never guessed ("unreadable" asks again).
 *   - Money is whole cents. The read-back always says "ex GST", never calls
 *     the figure a final quote, and only states a GST rate the record holds.
 *   - Only the one labour line changes. Every other line, materials included,
 *     is left exactly as it is.
 *   - Nothing here sends anything to anyone.
 */

import type { QuoteRevisionLineItem, QuoteRevisionStatus } from "../quotes/quoteLifecycle.js";
import { normalizeUtterance, type VoiceCommand } from "./voiceCommands.js";
import type { VoiceWriteCapture } from "./voiceSafeWrite.js";

export const QUOTE_LABOUR_COMMAND_ID = "client.quote-labour";

/**
 * Not a catalog phrase: like the other dictations it is read back in full and
 * only saved after "Nolan confirm". It edits a draft and never sends.
 */
export const QUOTE_LABOUR_COMMAND: VoiceCommand = Object.freeze({
  id: QUOTE_LABOUR_COMMAND_ID,
  profile: "client" as const,
  phrases: Object.freeze([]) as readonly string[],
  kind: "propose" as const,
  criticality: "routine" as const,
  requiresSpokenConfirmation: false,
  summary:
    "Change the labour line on one open quote's draft, after reading it back. It sends nothing.",
  proposes: Object.freeze({ tool: "quotes", operation: "setLabour" }),
});

export const MAX_LABOUR_HOURS = 1000;
export const MAX_LABOUR_RATE_CENTS = 10_000_00;

// ── Spoken numbers ──────────────────────────────────────────────────────────

const UNITS: Readonly<Record<string, number>> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
};
const TEENS: Readonly<Record<string, number>> = {
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};
const TENS: Readonly<Record<string, number>> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

/** 1..99 from one or two words ("twenty five", "twelve", "seven"), else undefined. */
function underHundred(words: readonly string[]): number | undefined {
  if (words.length === 1) {
    const [word] = words as [string];
    return UNITS[word] ?? TEENS[word] ?? TENS[word];
  }
  if (words.length === 2) {
    const [tens, unit] = words as [string, string];
    const t = TENS[tens];
    const u = UNITS[unit];
    if (t !== undefined && u !== undefined && u > 0) return t + u;
  }
  return undefined;
}

/** Whole numbers in words: "a hundred and twenty", "one twenty", "two thousand". */
function wordsToInteger(text: string): number | undefined {
  const words = text.split(" ").filter(Boolean);
  if (words.length === 0) return undefined;
  // "a hundred", "a thousand"
  if (words[0] === "a" && (words[1] === "hundred" || words[1] === "thousand")) words[0] = "one";
  // Colloquial prices: "one twenty" = 120, "two fifty" = 250, "one twenty five" = 125.
  if (words.length >= 2 && words.length <= 3 && !words.includes("hundred")) {
    const lead = UNITS[words[0] as string];
    const rest = underHundred(words.slice(1));
    if (lead !== undefined && lead > 0 && rest !== undefined && rest >= 10) {
      return lead * 100 + rest;
    }
  }
  let total: number;
  let index = 0;
  const group = (): number | undefined => {
    // [unit hundred [and]] [under-hundred]
    let value = 0;
    let matched = false;
    const lead = UNITS[words[index] as string];
    if (lead !== undefined && words[index + 1] === "hundred") {
      if (lead === 0) return undefined;
      value = lead * 100;
      index += 2;
      matched = true;
      if (words[index] === "and") {
        index += 1;
        if (index >= words.length) return undefined;
      }
    }
    for (const size of [2, 1]) {
      const slice = words.slice(index, index + size);
      if (slice.length !== size) continue;
      const part = underHundred(slice);
      if (part !== undefined) {
        value += part;
        index += size;
        matched = true;
        break;
      }
    }
    return matched ? value : undefined;
  };
  const first = group();
  if (first === undefined) return undefined;
  if (words[index] === "thousand") {
    if (first === 0) return undefined;
    total = first * 1000;
    index += 1;
    if (words[index] === "and") index += 1;
    if (index < words.length) {
      const rest = group();
      if (rest === undefined) return undefined;
      total += rest;
    }
  } else {
    total = first;
  }
  return index === words.length ? total : undefined;
}

const DIGIT_WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
];

/**
 * One spoken figure as a number: "eight", "a hundred", "one twenty", "7.5",
 * "seven and a half", "seven point five", "$1,250.50". Undefined for anything
 * else, including negatives, ranges and more than two decimal places.
 */
export function parseSpokenNumber(raw: string): number | undefined {
  const text = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (!text) return undefined;
  const digits = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (digits) {
    const whole = Number((digits[1] as string).replace(/,/g, ""));
    const fraction = digits[2] === undefined ? 0 : Number(`0.${digits[2]}`);
    return whole + fraction;
  }
  const half = /^(.+) and a half$/.exec(text);
  if (half) {
    const whole = wordsToInteger(half[1] as string);
    return whole === undefined ? undefined : whole + 0.5;
  }
  const point = /^(.+) point ((?:\w+)(?: \w+)?)$/.exec(text);
  if (point) {
    const whole = wordsToInteger(point[1] as string);
    const decimals = (point[2] as string).split(" ").map((word) => DIGIT_WORDS.indexOf(word));
    if (whole === undefined || decimals.some((digit) => digit < 0)) return undefined;
    return Number(`${whole}.${decimals.join("")}`);
  }
  return wordsToInteger(text);
}

// ── Money ───────────────────────────────────────────────────────────────────

function hasAtMostTwoDecimals(value: number): boolean {
  return Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
}

export function validLabourHours(hours: number): boolean {
  return (
    Number.isFinite(hours) && hours > 0 && hours <= MAX_LABOUR_HOURS && hasAtMostTwoDecimals(hours)
  );
}

export function validLabourRateCents(rateCents: number): boolean {
  return Number.isSafeInteger(rateCents) && rateCents > 0 && rateCents <= MAX_LABOUR_RATE_CENTS;
}

/** Hours x rate in whole cents. Hours carry at most two decimals. */
export function labourCents(hours: number, rateCents: number): number {
  return Math.round((Math.round(hours * 100) * rateCents) / 100);
}

/** "$800", "$903.75", "$1,250.50". */
export function spokenDollars(cents: number): string {
  const whole = Math.floor(Math.abs(cents) / 100);
  const rest = Math.abs(cents) % 100;
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${cents < 0 ? "-" : ""}$${grouped}${rest === 0 ? "" : `.${String(rest).padStart(2, "0")}`}`;
}

function spokenHours(hours: number): string {
  const value = Number(hours.toFixed(2));
  return `${value} ${value === 1 ? "hour" : "hours"}`;
}

// ── Grammar ─────────────────────────────────────────────────────────────────

export type QuoteLabourUtterance =
  | Readonly<{ status: "set"; reference: string; hours: number; rate: number }>
  | Readonly<{ status: "correct"; value: number; unit?: "hours" | "rate" }>
  /** The sentence shape matched but a figure did not read as one number. */
  | Readonly<{ status: "unreadable"; kind: "set" | "correct" }>
  | Readonly<{ status: "none" }>;

/**
 * "on quote 1042 allow eight hours at a hundred an hour, leave materials open",
 * "for the smith quote, labour 7.5 hours at $120 per hour".
 * Group 1: quote number; group 2: client or job name; 3: hours; 4: rate.
 */
const SET_PATTERN =
  /^(?:on|for) (?:quote (?:number )?(.+?)|the (.+?) quote),? (?:allow|put in|labour|labor)(?: for)? (.+?) hours? at (.+?)(?: dollars)? (?:an|a|per) hour(?:,? (?:and )?leave (?:the )?materials? open)?$/;

/** "make that six", "change it to 7 hours", "make the rate one twenty". */
const CORRECT_PATTERN = /^(?:make|change) (?:that|it)(?: to)? (.+)$/;
const CORRECT_NAMED_PATTERN = /^(?:make|change) the (hours|rate)(?: to)? (.+)$/;

function stripCorrectionNoise(text: string): string {
  return text
    .replace(/[.,!?]? ?what(?:'s| has)? changed$/, "")
    .replace(/^(?:(?:actually|no|sorry|oh|nolan)[, ]+)+/, "")
    .replace(/[\s.,!?;:]+$/, "")
    .trim();
}

export function classifyQuoteLabour(transcript: string): QuoteLabourUtterance {
  const text = normalizeUtterance(transcript);
  const set = SET_PATTERN.exec(text);
  if (set) {
    const reference = ((set[1] ?? set[2]) as string).trim();
    const hours = parseSpokenNumber(set[3] as string);
    const rate = parseSpokenNumber(set[4] as string);
    if (!reference || hours === undefined || rate === undefined) {
      return { status: "unreadable", kind: "set" };
    }
    return { status: "set", reference, hours, rate };
  }
  const core = stripCorrectionNoise(text);
  const named = CORRECT_NAMED_PATTERN.exec(core);
  const plain = named ? undefined : CORRECT_PATTERN.exec(core);
  if (!named && !plain) return { status: "none" };
  let figure = ((named ? named[2] : plain?.[1]) as string).trim();
  const namedUnit = named?.[1] as "hours" | "rate" | undefined;
  let spokenUnit: "hours" | "rate" | undefined;
  const perHour = / (?:dollars )?(?:an|a|per) hour$/;
  if (perHour.test(figure)) {
    figure = figure.replace(perHour, "");
    spokenUnit = "rate";
  } else if (/ hours?$/.test(figure)) {
    figure = figure.replace(/ hours?$/, "");
    spokenUnit = "hours";
  } else if (/ dollars$/.test(figure) || figure.startsWith("$")) {
    figure = figure.replace(/ dollars$/, "");
    spokenUnit = "rate";
  }
  // "Make the rate six hours" could mean either figure: ask, never pick one.
  if (namedUnit && spokenUnit && namedUnit !== spokenUnit) {
    return { status: "unreadable", kind: "correct" };
  }
  const unit = namedUnit ?? spokenUnit;
  const value = parseSpokenNumber(figure);
  if (value === undefined) return { status: "unreadable", kind: "correct" };
  return unit === undefined ? { status: "correct", value } : { status: "correct", value, unit };
}

/** Two hypotheses agree only when they say exactly the same thing. */
export function sameQuoteLabourUtterance(
  a: QuoteLabourUtterance,
  b: QuoteLabourUtterance,
): boolean {
  if (a.status !== b.status) return false;
  if (a.status === "set" && b.status === "set") {
    return (
      a.reference.replace(/[^\p{L}\p{N}]+/gu, "") === b.reference.replace(/[^\p{L}\p{N}]+/gu, "") &&
      a.hours === b.hours &&
      a.rate === b.rate
    );
  }
  if (a.status === "correct" && b.status === "correct") {
    return a.value === b.value && a.unit === b.unit;
  }
  return false;
}

// ── Planning the change and its read-back ───────────────────────────────────

/** The quote as the voice path sees it: its current revision only. */
export type EditableQuote = Readonly<{
  quoteId: string;
  number: string;
  revision: number;
  /** The current revision's version: any edit to it (materials, GST, notes) moves it on. */
  revisionVersion: number;
  status: QuoteRevisionStatus;
  lineItems: readonly QuoteRevisionLineItem[];
  taxRate?: number;
}>;

/** What the owner heard read back, carried with the single-use confirmation. */
export type QuoteLabourCapture = Readonly<{
  /**
   * The version of the revision the read-back was worded from. The save
   * refuses if the revision has changed at all since, so the owner never
   * confirms a read-back that no longer describes the quote.
   */
  revisionVersion: number;
  hours: number;
  rateCents: number;
  /** hours x rate in whole cents, exactly as read back. */
  amountCents: number;
  /** Index of the existing labour line; absent when a new "Labour" line is added. */
  line?: number;
  /** The labour line as the record held it at read-back; the save refuses if it changed. */
  before?: Readonly<{ hours: number; rateCents: number }>;
  /** True when the current revision is finalized: the save forks a new draft first. */
  fork: boolean;
  readBack: string;
}>;

const LABOUR_LINE = /\blabou?r\b/i;
const MATERIALS_LINE = /\bmaterials?\b/i;

export function isLabourLine(item: QuoteRevisionLineItem): boolean {
  return LABOUR_LINE.test(item.description);
}

/** Goods named on the same line: its price is not hours x rate alone. */
const GOODS_ON_LINE = /\b(?:materials?|suppl(?:y|ies|ied)|parts?)\b/i;

/** "Labour and materials": repricing it as hours x rate would drop the goods' price. */
export function isMixedLabourLine(item: QuoteRevisionLineItem): boolean {
  return isLabourLine(item) && GOODS_ON_LINE.test(item.description);
}

function lineCents(item: QuoteRevisionLineItem): number {
  return Math.round(item.quantity * item.unitPrice * 100);
}

export type QuoteLabourPlan =
  | Readonly<{ status: "planned"; capture: Readonly<VoiceWriteCapture & { title: string }> }>
  | Readonly<{ status: "unresolved"; reason: string }>;

export function planQuoteLabour(input: {
  quote: EditableQuote;
  hours: number;
  rateCents: number;
  /** An unsaved read-back for the same quote that this one replaces. */
  replacingCents?: number;
}): QuoteLabourPlan {
  const { quote, hours, rateCents } = input;
  const name = `Quote ${quote.number}`;
  if (!validLabourHours(hours)) {
    return {
      status: "unresolved",
      reason: `I can only set between 0 and ${MAX_LABOUR_HOURS} hours, to two decimals. How many hours?`,
    };
  }
  if (!validLabourRateCents(rateCents)) {
    return {
      status: "unresolved",
      reason: "That rate doesn't look right. What's the hourly rate?",
    };
  }
  if (quote.status === "reviewed") {
    return {
      status: "unresolved",
      reason: `${name} is in review, so I left it alone. Reopen it for editing on the HUD first.`,
    };
  }
  const labourLines = quote.lineItems.flatMap((item, index) => (isLabourLine(item) ? [index] : []));
  if (labourLines.length > 1) {
    return {
      status: "unresolved",
      reason: `${name} has ${labourLines.length} labour lines, so I didn't change anything. Edit it on the HUD for now.`,
    };
  }
  const line = labourLines[0];
  const existing = line === undefined ? undefined : quote.lineItems[line];
  if (existing && isMixedLabourLine(existing)) {
    return {
      status: "unresolved",
      reason: `The labour line on ${quote.number} covers more than labour, so I didn't change anything. Split it into separate lines first.`,
    };
  }
  const before = existing
    ? { hours: existing.quantity, rateCents: Math.round(existing.unitPrice * 100) }
    : undefined;
  if (
    before &&
    Math.round(before.hours * 100) === Math.round(hours * 100) &&
    before.rateCents === rateCents
  ) {
    return {
      status: "unresolved",
      reason: `Labour on ${quote.number} is already ${spokenHours(hours)} at ${spokenDollars(rateCents)} an hour, so there's nothing to change.`,
    };
  }
  const amountCents = labourCents(hours, rateCents);
  let change = "";
  if (before) {
    const beforeCents = existing ? lineCents(existing) : 0;
    const diff = amountCents - beforeCents;
    change =
      diff > 0
        ? `, up ${spokenDollars(diff)} from ${spokenDollars(beforeCents)}`
        : diff < 0
          ? `, down ${spokenDollars(-diff)} from ${spokenDollars(beforeCents)}`
          : ", the same amount as before";
  }
  const sentences = [
    `${name}: labour ${spokenHours(hours)} at ${spokenDollars(rateCents)} an hour = ${spokenDollars(amountCents)} ex GST${change}.`,
  ];
  if (input.replacingCents !== undefined) {
    sentences.push(
      `That replaces the ${spokenDollars(input.replacingCents)} I read back, which was not saved.`,
    );
  }
  const materials = quote.lineItems.filter(
    (item) => MATERIALS_LINE.test(item.description) && !isLabourLine(item),
  );
  const materialsCents = materials.reduce((sum, item) => sum + lineCents(item), 0);
  sentences.push(
    materialsCents > 0
      ? `Materials unchanged at ${spokenDollars(materialsCents)} ex GST.`
      : "Materials not priced.",
  );
  sentences.push(
    quote.taxRate === undefined
      ? "GST not confirmed."
      : quote.taxRate === 0
        ? "No GST on the quote record."
        : `GST ${Math.round(quote.taxRate * 1000) / 10}% as recorded on the quote.`,
  );
  const fork = quote.status === "finalized";
  if (fork) {
    sentences.push(
      `${name} is finalized, so this goes on a new draft, revision ${quote.revision + 1}; revision ${quote.revision} stays as it was.`,
    );
  }
  sentences.push("Draft, not a final quote.");
  const quoteLabour: QuoteLabourCapture = {
    revisionVersion: quote.revisionVersion,
    hours,
    rateCents,
    amountCents,
    ...(line === undefined ? {} : { line }),
    ...(before ? { before } : {}),
    fork,
    readBack: sentences.join(" "),
  };
  return {
    status: "planned",
    capture: Object.freeze({
      title: quote.number,
      targetId: quote.quoteId,
      targetRevision: quote.revision,
      quoteLabour: Object.freeze(quoteLabour),
    }),
  };
}
