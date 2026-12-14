import { setTimeout as delay } from "node:timers/promises";

import { operatorLocalDate, type DailyBrief } from "../../briefs/brief.js";
import { resolveJarvisApiConfig } from "../../mcp/config.js";
import { JarvisApiClient } from "../../mcp/jarvisApiClient.js";
import { formatBriefForTelegram } from "./telegramBriefMessage.js";
import {
  TelegramApiError,
  getTelegramUpdates,
  sendTelegramMessage,
  type TelegramFetch,
  type TelegramUpdate,
} from "./telegramClient.js";
import { resolveTelegramBriefConfig, type TelegramBriefConfig } from "./telegramConfig.js";

export const TELEGRAM_POLL_TIMEOUT_SECONDS = 25;
/** Messages older than this (a backlog after downtime) are confirmed but not answered. */
export const TELEGRAM_MAX_MESSAGE_AGE_SECONDS = 600;
const BACKOFF_START_MS = 5_000;
const BACKOFF_MAX_MS = 60_000;
const LIST_LIMIT = 5;

export const TELEGRAM_UNAVAILABLE_REPLY = "I can't reach Jarvis right now. Try again shortly.";
export const TELEGRAM_HELP_REPLY = [
  "NOLAN can answer:",
  "• brief: today's brief",
  "• tomorrow: jobs and reminders for tomorrow",
  "",
  "Changes can't be made from Telegram yet.",
].join("\n");

/** The read-only Jarvis calls the listener uses. `JarvisApiClient` satisfies it. */
export interface TelegramJarvisReader {
  getDailyBrief(): Promise<DailyBrief>;
  listProjects(): Promise<Array<{ title: string; status: string; scheduledFor?: string }>>;
  listReminders(): Promise<Array<{ title: string; dueAt?: number }>>;
}

export type TelegramIntent = "brief" | "tomorrow" | "help";

/** A small fixed grammar. No model reads the message. */
export function parseTelegramIntent(text: string): TelegramIntent {
  const words = new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(" ")
      .filter(Boolean),
  );
  if (words.has("tomorrow")) return "tomorrow";
  if (words.has("brief") || words.has("today")) return "brief";
  return "help";
}

function oneLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim();
}

function nextCalendarDay(isoDate: string): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, day! + 1)).toISOString().slice(0, 10);
}

function dayHeading(isoDate: string): string {
  // Noon UTC on that calendar day names the same day in any Australian zone.
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  })
    .format(new Date(`${isoDate}T12:00:00Z`))
    .replace(",", "");
}

function clockTime(instant: number, timezone: string): string {
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
    .format(new Date(instant))
    .toLowerCase();
}

function listed(heading: string, items: string[]): string[] {
  const lines = [heading, ...items.slice(0, LIST_LIMIT).map((item) => `• ${oneLine(item)}`)];
  if (items.length > LIST_LIMIT) lines.push(`• …and ${items.length - LIST_LIMIT} more`);
  return lines;
}

/** Jobs booked for tomorrow (not done) and reminders due tomorrow, operator-local. */
export function formatTomorrowForTelegram(input: {
  now: number;
  timezone: string;
  projects: Array<{ title: string; status: string; scheduledFor?: string }>;
  reminders: Array<{ title: string; dueAt?: number }>;
}): string {
  const tomorrow = nextCalendarDay(operatorLocalDate(input.now, input.timezone));
  const jobs = input.projects
    .filter((job) => job.status !== "done" && job.scheduledFor === tomorrow)
    .map((job) => job.title);
  const due = input.reminders
    .filter(
      (reminder): reminder is { title: string; dueAt: number } =>
        typeof reminder.dueAt === "number" &&
        reminder.dueAt > input.now &&
        operatorLocalDate(reminder.dueAt, input.timezone) === tomorrow,
    )
    .sort((a, b) => a.dueAt - b.dueAt)
    .map(
      (reminder) => `${oneLine(reminder.title)} at ${clockTime(reminder.dueAt, input.timezone)}`,
    );

  const lines = [`Tomorrow, ${dayHeading(tomorrow)}`];
  if (jobs.length === 0 && due.length === 0) {
    lines.push("", "No jobs booked and no reminders.");
    return lines.join("\n");
  }
  if (jobs.length > 0) lines.push("", ...listed(`Jobs: ${jobs.length}`, jobs));
  else lines.push("", "No jobs booked.");
  if (due.length > 0) lines.push("", ...listed(`Reminders: ${due.length}`, due));
  else lines.push("", "No reminders.");
  return lines.join("\n");
}

/** The reply to one owner message. Jarvis failures become a generic reply. */
export async function answerTelegramText(
  text: string,
  jarvis: TelegramJarvisReader,
  now: number,
): Promise<string> {
  const intent = parseTelegramIntent(text);
  if (intent === "help") return TELEGRAM_HELP_REPLY;
  try {
    if (intent === "brief") return formatBriefForTelegram(await jarvis.getDailyBrief());
    const [brief, projects, reminders] = await Promise.all([
      jarvis.getDailyBrief(),
      jarvis.listProjects(),
      jarvis.listReminders(),
    ]);
    return formatTomorrowForTelegram({ now, timezone: brief.timezone, projects, reminders });
  } catch {
    return TELEGRAM_UNAVAILABLE_REPLY;
  }
}

function ownerText(
  update: TelegramUpdate,
  config: TelegramBriefConfig,
  nowSeconds: number,
): string | null {
  const message = update.message;
  if (!message || typeof message.text !== "string" || message.text.trim() === "") return null;
  if (message.chat?.type !== "private") return null;
  if (String(message.chat.id) !== config.ownerChatId) return null;
  if (typeof message.date !== "number") return null;
  if (nowSeconds - message.date > TELEGRAM_MAX_MESSAGE_AGE_SECONDS) return null;
  return message.text;
}

export interface TelegramPollDeps {
  config: TelegramBriefConfig;
  jarvis: TelegramJarvisReader;
  fetchImpl?: TelegramFetch;
  signal?: AbortSignal;
  now: () => number;
  /** Receives counts and errors only, never message text. */
  log: (line: string) => void;
}

/**
 * One long-poll round. Only the owner's fresh private text messages are
 * answered. An update moves the offset past it once it is ignored or its reply
 * is sent; Telegram counts it confirmed at the next poll. If a reply fails, the
 * offset stops at that update and the error is thrown, so it is retried after
 * backoff. Delivery is at least once: a crash before the next poll re-reads
 * the last batch.
 */
export async function pollTelegramOnce(
  state: { offset?: number },
  deps: TelegramPollDeps,
): Promise<{ answered: number; ignored: number }> {
  const callOptions = {
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.signal ? { signal: deps.signal } : {}),
  };
  const updates = await getTelegramUpdates(
    deps.config,
    {
      ...(state.offset === undefined ? {} : { offset: state.offset }),
      timeoutSeconds: TELEGRAM_POLL_TIMEOUT_SECONDS,
    },
    callOptions,
  );
  let answered = 0;
  let ignored = 0;
  for (const update of updates) {
    const text = ownerText(update, deps.config, Math.floor(deps.now() / 1000));
    if (text === null) {
      ignored += 1;
      state.offset = Math.max(state.offset ?? 0, update.update_id + 1);
      continue;
    }
    const reply = await answerTelegramText(text, deps.jarvis, deps.now());
    try {
      await sendTelegramMessage(deps.config, reply, callOptions);
    } catch (error: unknown) {
      // Leave this update unconfirmed: the next poll (after backoff) gets it
      // again, along with everything after it. The age rule ends retries.
      state.offset = Math.max(state.offset ?? 0, update.update_id);
      if (answered + ignored > 0) deps.log(`Answered ${answered}, ignored ${ignored}.`);
      throw error;
    }
    answered += 1;
    state.offset = Math.max(state.offset ?? 0, update.update_id + 1);
  }
  if (answered + ignored > 0) deps.log(`Answered ${answered}, ignored ${ignored}.`);
  return { answered, ignored };
}

export type TelegramListenerResult = { status: "off" } | { status: "stopped" };

/** Long-poll until the signal aborts. Errors back off from 5 s, doubling to 60 s. */
export async function runTelegramListener(
  options: {
    env?: NodeJS.ProcessEnv;
    fetchImpl?: TelegramFetch;
    signal?: AbortSignal;
    now?: () => number;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    log?: (line: string) => void;
  } = {},
): Promise<TelegramListenerResult> {
  const env = options.env ?? process.env;
  const config = resolveTelegramBriefConfig(env);
  if (config === null) return { status: "off" };
  const jarvis = new JarvisApiClient(resolveJarvisApiConfig(env), options.fetchImpl);
  const log = options.log ?? ((line: string) => console.error(line));
  const sleep =
    options.sleep ??
    (async (ms: number, signal?: AbortSignal) => {
      await delay(ms, undefined, signal ? { signal } : {}).catch(() => undefined);
    });
  const deps: TelegramPollDeps = {
    config,
    jarvis,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    now: options.now ?? Date.now,
    log,
  };

  const state: { offset?: number } = {};
  let backoff = BACKOFF_START_MS;
  while (!options.signal?.aborted) {
    try {
      await pollTelegramOnce(state, deps);
      backoff = BACKOFF_START_MS;
    } catch (error: unknown) {
      if (options.signal?.aborted) break;
      const conflict = error instanceof TelegramApiError && error.status === 409;
      log(
        conflict
          ? "Telegram reports a conflict (409): another listener is running, or a webhook is set. Stop the other one."
          : `Polling failed: ${error instanceof Error ? error.message : "unknown error"}`,
      );
      await sleep(backoff, options.signal);
      backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
    }
  }
  return { status: "stopped" };
}
