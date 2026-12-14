/**
 * Calendar dates for quotes, in the business timezone.
 *
 * Quotes are dated in the owner's local time (BusinessSettings.timezone), not
 * UTC: a quote finalised at 7 am in Melbourne is dated that day, not the day
 * before.
 */

/** The business timezone (BusinessSettings.timezone). */
export const QUOTE_TIME_ZONE = "Australia/Melbourne";

/** A finalised quote with no validity date is valid for this many days. */
export const QUOTE_DEFAULT_VALID_DAYS = 30;

/**
 * YYYY-MM-DD of an instant in an IANA timezone. Throws RangeError for an
 * unknown timezone.
 */
export function quoteLocalDate(instant: number, timeZone: string = QUOTE_TIME_ZONE): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(instant));
  const part = (type: string): string => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
}

/** The validity date for a quote finalised at `finalizedAt` with none set. */
export function defaultQuoteValidUntil(finalizedAt: number): string {
  const issued = quoteLocalDate(finalizedAt);
  const [year, month, day] = issued.split("-").map(Number) as [number, number, number];
  // setUTCFullYear keeps years 0-99 as written (Date.UTC would map them to 19xx).
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day + QUOTE_DEFAULT_VALID_DAYS);
  return date.toISOString().slice(0, 10);
}
