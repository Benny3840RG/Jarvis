import { operatorLocalDate } from "../briefs/brief.js";
import type { RegisterQuoteSummary } from "../briefs/lifecycleBriefQuotes.js";

/** Owner decision, 2 Dec 2026: chase a sent quote 7 days after sending. */
export const QUOTE_CHASE_AFTER_DAYS = 7;
/** Warn about an open quote this many days before its valid-until date. */
export const QUOTE_EXPIRING_WITHIN_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export type QuoteFollowUpItem = {
  quoteId: string;
  number: string;
  clientId: string;
  total: number;
  /** ISO time of the send this follow-up counts from; absent for an expiring quote with no send on record. */
  sentAt?: string;
  sentTo?: string;
  daysSinceSent?: number;
  validUntil?: string;
  /** Calendar days from today to valid-until (0 = expires today). */
  daysToExpiry?: number;
};

export type QuoteFollowUps = {
  /** Sent, still open, and sent at least `chaseAfterDays` ago; oldest send first. */
  due: QuoteFollowUpItem[];
  /** Open and finalized, valid-until within `expiringWithinDays` (today included); soonest first. */
  expiring: QuoteFollowUpItem[];
};

export type QuoteFollowUpRules = {
  timezone: string;
  chaseAfterDays?: number;
  expiringWithinDays?: number;
};

/** Whole calendar days from one ISO date (`YYYY-MM-DD`) to another. */
function calendarDaysBetween(from: string, to: string): number | null {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / DAY_MS) : null;
}

/**
 * Which open quotes need chasing. Only finalized, open quotes are considered;
 * a quote counts as sent only when the register carries a succeeded receipt
 * (`sent`). Drafts, reviewed quotes, and accepted, declined or expired quotes
 * never appear. Reads only; it never contacts anyone.
 */
export function quoteFollowUps(
  rows: readonly RegisterQuoteSummary[],
  now: number,
  rules: QuoteFollowUpRules,
): QuoteFollowUps {
  const chaseAfter = rules.chaseAfterDays ?? QUOTE_CHASE_AFTER_DAYS;
  const expiringWithin = rules.expiringWithinDays ?? QUOTE_EXPIRING_WITHIN_DAYS;
  const today = operatorLocalDate(now, rules.timezone);
  const due: QuoteFollowUpItem[] = [];
  const expiring: QuoteFollowUpItem[] = [];
  for (const row of rows) {
    if (row.revisionStatus !== "finalized" || row.commercialStatus !== "open") continue;
    const base: QuoteFollowUpItem = {
      quoteId: row.quoteId,
      number: row.number,
      clientId: row.clientId,
      total: row.total,
    };
    const sentAtMs = row.sent ? Date.parse(row.sent.at) : NaN;
    const sentFields =
      row.sent && Number.isFinite(sentAtMs)
        ? {
            sentAt: row.sent.at,
            sentTo: row.sent.to,
            daysSinceSent: Math.max(0, Math.floor((now - sentAtMs) / DAY_MS)),
          }
        : {};
    const daysToExpiry = row.validUntil ? calendarDaysBetween(today, row.validUntil) : null;
    const expiryFields =
      row.validUntil && daysToExpiry !== null ? { validUntil: row.validUntil, daysToExpiry } : {};
    const item = { ...base, ...sentFields, ...expiryFields };
    if (item.daysSinceSent !== undefined && item.daysSinceSent >= chaseAfter) due.push(item);
    if (daysToExpiry !== null && daysToExpiry >= 0 && daysToExpiry <= expiringWithin) {
      expiring.push(item);
    }
  }
  due.sort((a, b) => (a.sentAt ?? "").localeCompare(b.sentAt ?? ""));
  expiring.sort((a, b) => (a.daysToExpiry ?? 0) - (b.daysToExpiry ?? 0));
  return { due, expiring };
}
