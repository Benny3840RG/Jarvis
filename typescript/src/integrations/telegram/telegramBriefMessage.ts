import type { DailyBrief } from "../../briefs/brief.js";
import { formatCurrency } from "../../quoting/quoteRenderer.js";

/** Telegram's maximum text length for one message. */
export const TELEGRAM_MESSAGE_LIMIT = 4096;

const TRIMMED_MARKER = "\n…(trimmed)";

/** One line per record: line breaks and other control characters become spaces. */
function oneLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim();
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function section(heading: string, items: string[], total: number): string[] {
  const lines = [heading, ...items.map((item) => `• ${oneLine(item)}`)];
  if (total > items.length) lines.push(`• …and ${total - items.length} more`);
  return lines;
}

function headingDate(brief: DailyBrief): string {
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone: brief.timezone,
    weekday: "short",
    day: "numeric",
    month: "short",
  }).formatToParts(new Date(brief.generatedAt));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("weekday")} ${part("day")} ${part("month")}`;
}

/**
 * The daily brief as one short plain-text Telegram message. It leads with
 * today's booked jobs, then what needs attention. Only what the brief already
 * holds is shown: job titles, reminder titles, quote numbers and totals. No
 * client names, addresses or contact details are added.
 */
export function formatBriefForTelegram(brief: DailyBrief): string {
  const { scheduled, reminders, quotes, invoices, errands } = brief;
  const blocks: string[][] = [];

  if (scheduled.todayCount > 0) {
    blocks.push(
      section(
        `Today: ${plural(scheduled.todayCount, "job")}`,
        scheduled.today.map((job) => job.title),
        scheduled.todayCount,
      ),
    );
  }
  if (scheduled.overdueCount > 0) {
    blocks.push(
      section(
        `Overdue jobs: ${scheduled.overdueCount}`,
        scheduled.overdue.map((job) => `${oneLine(job.title)} (booked ${job.scheduledFor ?? "?"})`),
        scheduled.overdueCount,
      ),
    );
  }
  if (reminders.dueCount > 0) {
    blocks.push(
      section(
        `Reminders due: ${reminders.dueCount}`,
        reminders.due.map((reminder) => reminder.title),
        reminders.dueCount,
      ),
    );
  }
  if (reminders.upcomingCount > 0) {
    blocks.push(
      section(
        `Next 24 hours: ${plural(reminders.upcomingCount, "reminder")}`,
        reminders.upcoming.map((reminder) => reminder.title),
        reminders.upcomingCount,
      ),
    );
  }
  const awaitingCount = quotes.countsByStatus.sent;
  if (awaitingCount > 0) {
    blocks.push(
      section(
        `Quotes awaiting a reply: ${awaitingCount} (${formatCurrency(quotes.pipelineTotal)})`,
        quotes.awaitingResponse.map((quote) => `${quote.number} ${formatCurrency(quote.total)}`),
        awaitingCount,
      ),
    );
  }

  const tally: string[] = [];
  if (quotes.countsByStatus.draft > 0) {
    tally.push(`Draft quotes to finish: ${quotes.countsByStatus.draft}`);
  }
  if (invoices.unpaidCount > 0) {
    tally.push(
      `Unpaid invoices: ${invoices.unpaidCount} (${formatCurrency(invoices.unpaidTotal)})`,
    );
  }
  if (errands.openCount > 0) tally.push(`Errands to run: ${errands.openCount}`);
  if (scheduled.thisWeekCount > 0) {
    tally.push(`Later this week: ${plural(scheduled.thisWeekCount, "job")}`);
  }

  const lines = [`NOLAN brief, ${headingDate(brief)}`];
  if (blocks.length === 0) lines.push("", "Nothing booked today and nothing due.");
  for (const block of blocks) lines.push("", ...block);
  if (tally.length > 0) lines.push("", ...tally);
  return fitTelegramLimit(lines.join("\n"));
}

function fitTelegramLimit(text: string): string {
  if (text.length <= TELEGRAM_MESSAGE_LIMIT) return text;
  const room = TELEGRAM_MESSAGE_LIMIT - TRIMMED_MARKER.length;
  const cut = text.lastIndexOf("\n", room);
  return `${text.slice(0, cut > 0 ? cut : room)}${TRIMMED_MARKER}`;
}
