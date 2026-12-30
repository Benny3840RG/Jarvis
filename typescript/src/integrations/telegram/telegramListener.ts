import { setTimeout as delay } from "node:timers/promises";

import { operatorLocalDate, type DailyBrief } from "../../briefs/brief.js";
import { resolveJarvisApiConfig } from "../../mcp/config.js";
import {
  JarvisApiClient,
  JarvisApiError,
  type ConversationTextDispatch,
} from "../../mcp/jarvisApiClient.js";
import { parseReminderDue } from "../../reminders/due.js";
import { describeVoiceDictation } from "../../voice/voiceDictation.js";
import { formatBriefForTelegram } from "./telegramBriefMessage.js";
import {
  TelegramApiError,
  getTelegramUpdates,
  sendTelegramMessage,
  sendTelegramTyping,
  type TelegramFetch,
  type TelegramUpdate,
} from "./telegramClient.js";
import { resolveTelegramBriefConfig, type TelegramBriefConfig } from "./telegramConfig.js";

export const TELEGRAM_POLL_TIMEOUT_SECONDS = 25;
/** Messages older than this (a backlog after downtime) are confirmed but not answered. */
export const TELEGRAM_MAX_MESSAGE_AGE_SECONDS = 600;
/** One alert per unknown account in this window. */
export const TELEGRAM_STRANGER_ALERT_WINDOW_MS = 24 * 60 * 60 * 1000;
/** At most this many stranger alerts in any window, whatever the number of accounts. */
export const TELEGRAM_STRANGER_ALERT_DAILY_LIMIT = 5;
const BACKOFF_START_MS = 5_000;
const BACKOFF_MAX_MS = 60_000;
const LIST_LIMIT = 5;

export const TELEGRAM_UNAVAILABLE_REPLY = "I can't reach Jarvis right now. Try again shortly.";
export const TELEGRAM_HELP_REPLY = [
  "Ask me anything, just like talking to me. A few shortcuts:",
  "• brief: today's brief",
  "• tomorrow: jobs and reminders for tomorrow",
  "",
  "Changes wait for your approval:",
  "• add task <what>",
  "• remind me to <what> <day> <time>, e.g. tomorrow 9am",
  "",
  "Approve on the Approvals page. Telegram never approves anything.",
].join("\n");

export const TELEGRAM_NOT_READY_REPLY =
  "Not staged: Jarvis isn't set up to take proposals yet. Check the Approvals setup.";
export const TELEGRAM_CONFLICT_REPLY =
  "Not staged: this message already staged something different.";
export const TELEGRAM_NO_MESSAGE_ID_REPLY =
  "Not staged: Telegram gave this message no id, so it can't be tracked. Send it again.";
export const TELEGRAM_TOO_LONG_REPLY = "Not staged: keep it under 200 characters.";
/** At most this many staged proposals are watched for a decision; the oldest is dropped. */
export const TELEGRAM_WATCH_LIMIT = 20;
/** A proposal undecided for this long is no longer watched, and no notice is sent. */
export const TELEGRAM_WATCH_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const CAPTURE_TITLE_LIMIT = 200;
/** An answer that searches the web can take a while; this is the most Jarvis allows. */
const CONVERSATION_DEADLINE_MS = 120_000;
/** Telegram clears "typing…" after about five seconds. */
const TYPING_INTERVAL_MS = 4_500;
export const TELEGRAM_MESSAGE_TOO_LONG_REPLY =
  "That's a bit long for me. Keep it under 2,000 characters.";
export const TELEGRAM_TOO_SLOW_REPLY = "Sorry, that took too long. Try again?";

/** What the listener sends to stage one change. Never message text beyond the title and due words. */
export type TelegramCaptureRequest =
  | { channel: "telegram"; messageRef: string; kind: "task"; title: string }
  | { channel: "telegram"; messageRef: string; kind: "reminder"; title: string; dueRaw?: string };

/** The Jarvis calls the listener uses. `JarvisApiClient` satisfies it. */
export interface TelegramJarvisReader {
  getDailyBrief(): Promise<DailyBrief>;
  listProjects(): Promise<Array<{ title: string; status: string; scheduledFor?: string }>>;
  listReminders(): Promise<Array<{ title: string; dueAt?: number }>>;
  /** Stage only. There is no approve call on this interface. */
  stageCaptureProposal?(
    body: TelegramCaptureRequest,
  ): Promise<{ toolActionId: string; projectId: string; state: string; replayed: boolean }>;
  /** The same NOLAN as the HUD: conversation, web search and memory. */
  openConversation?(): Promise<{ sessionId: string }>;
  sendConversationText?(
    sessionId: string,
    text: string,
    signal?: AbortSignal,
  ): Promise<{ dispatch: ConversationTextDispatch }>;
  /** Read one proposal's state, to tell the owner when it is decided. */
  getToolAction?(projectId: string, actionId: string): Promise<{ state: string }>;
}

/** A staged proposal the listener reports on once it is decided. */
export type TelegramWatchedProposal = { projectId: string; description: string; stagedAt: number };

/**
 * The message for a decided proposal, or `undefined` while it still waits. It
 * never says the change was made: the proposal's state shows approval, not the run.
 */
export function formatDecisionNotice(state: string, description: string): string | undefined {
  switch (state) {
    case "approved":
      return `Approved: ${description}.\nCheck the Approvals page to see that it ran.`;
    case "rejected":
      return `Rejected: ${description}.\nNothing was changed.`;
    case "expired":
      return `Expired before approval: ${description}.\nNothing was changed. Send it again if you still want it.`;
    case "revoked":
      return `Approval revoked: ${description}.\nIt won't run.`;
    default:
      return undefined;
  }
}

export type TelegramIntent = "brief" | "tomorrow" | "help" | "chat";

export type TelegramCommand =
  | { kind: "read"; intent: "brief" | "tomorrow" }
  | { kind: "help" }
  | { kind: "chat" }
  | { kind: "too-long" }
  | { kind: "task"; title: string }
  | { kind: "reminder"; title: string; dueRaw?: string };

const TASK_PATTERN = /^add (?:a )?task[\s:,-]+(.+)$/is;
const REMINDER_PATTERN = /^remind me(?: to)?[\s:,-]+(.+)$/is;

/**
 * Find the longest tail of the words that the reminder parser reads as an
 * exact time ("tomorrow 9am", "monday 2pm", a date). An "at" before the time
 * is dropped. Nothing is guessed: no readable tail means no due time.
 */
function splitReminderDue(
  body: string,
  clock: { now: number; timezone?: string },
): { title: string; dueRaw?: string } {
  const words = body.split(/\s+/).filter(Boolean);
  for (let start = 1; start < words.length; start += 1) {
    // "at" anywhere, or a leading "on"/"by", is a connector the parser does not read.
    const tail = words
      .slice(start)
      .filter((word, index) => !/^at$/i.test(word) && !(index === 0 && /^(?:on|by)$/i.test(word)))
      .join(" ");
    if (tail === "") continue;
    const parsed = parseReminderDue(tail, {
      now: new Date(clock.now),
      ...(clock.timezone === undefined ? {} : { timezone: clock.timezone }),
    });
    if (parsed.at === undefined) continue;
    const head = words.slice(0, start);
    while (head.length > 0 && /^(?:at|on|by)$/i.test(head[head.length - 1]!)) head.pop();
    if (head.length === 0) break;
    return { title: head.join(" "), dueRaw: tail };
  }
  return { title: words.join(" ") };
}

/** Fixed shortcuts, writes first. Anything else is `chat`, for NOLAN himself. */
export function parseTelegramCommand(
  text: string,
  clock: { now: number; timezone?: string },
): TelegramCommand {
  const trimmed = oneLine(text);
  const task = TASK_PATTERN.exec(trimmed);
  if (task) {
    const title = task[1]!.trim();
    return title.length > CAPTURE_TITLE_LIMIT ? { kind: "too-long" } : { kind: "task", title };
  }
  const reminder = REMINDER_PATTERN.exec(trimmed);
  if (reminder) {
    const split = splitReminderDue(reminder[1]!.trim(), clock);
    if (split.title.length > CAPTURE_TITLE_LIMIT) return { kind: "too-long" };
    return { kind: "reminder", ...split };
  }
  const intent = parseTelegramIntent(trimmed);
  return intent === "help" || intent === "chat" ? { kind: intent } : { kind: "read", intent };
}

/** A shortcut only when it is the whole message: "tomorrow", not "will it rain tomorrow?". */
export function parseTelegramIntent(text: string): TelegramIntent {
  const words = text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/^nolan /, "");
  if (/^(?:start|help)$/.test(words)) return "help";
  if (/^(?:(?:whats|what is) on )?tomorrow$/.test(words)) return "tomorrow";
  if (
    /^(?:(?:the |my |todays |daily |morning )?brief|(?:(?:whats|what is) on )?today)$/.test(words)
  )
    return "brief";
  return "chat";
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

function describeStaged(command: Extract<TelegramCommand, { kind: "task" | "reminder" }>): string {
  if (command.kind === "task") return `add task “${command.title}”`;
  return command.dueRaw === undefined
    ? `remind me “${command.title}” (no due time: I only read times like “tomorrow 9am”)`
    : `remind me “${command.title}”, due ${command.dueRaw}`;
}

async function stageFromTelegram(
  command: Extract<TelegramCommand, { kind: "task" | "reminder" }>,
  jarvis: TelegramJarvisReader,
  messageRef: string | undefined,
  onStaged?: (staged: { toolActionId: string; projectId: string; description: string }) => void,
): Promise<string> {
  if (!jarvis.stageCaptureProposal) return TELEGRAM_NOT_READY_REPLY;
  if (messageRef === undefined) return TELEGRAM_NO_MESSAGE_ID_REPLY;
  const body: TelegramCaptureRequest =
    command.kind === "task"
      ? { channel: "telegram", messageRef, kind: "task", title: command.title }
      : {
          channel: "telegram",
          messageRef,
          kind: "reminder",
          title: command.title,
          ...(command.dueRaw === undefined ? {} : { dueRaw: command.dueRaw }),
        };
  try {
    const result = await jarvis.stageCaptureProposal(body);
    if (result.state === "proposed") {
      onStaged?.({
        toolActionId: result.toolActionId,
        projectId: result.projectId,
        description: describeStaged(command),
      });
    }
    const lead = result.replayed ? "Already staged for your approval" : "Staged for your approval";
    return [
      `${lead}: ${describeStaged(command)}.`,
      "Approve it on the Approvals page. Nothing changes until you approve it.",
    ].join("\n");
  } catch (error: unknown) {
    if (error instanceof JarvisApiError && error.status === 409) return TELEGRAM_CONFLICT_REPLY;
    if (error instanceof JarvisApiError && error.status === 503) return TELEGRAM_NOT_READY_REPLY;
    return TELEGRAM_UNAVAILABLE_REPLY;
  }
}

const CONVERSATION_NOTICES: Record<string, string> = {
  "out-of-credit":
    "I'm out of Anthropic credit, so I can't think anything through until it's topped up.",
  refused: "Sorry, I can't help with that one.",
  "rate-limited": "I've hit my limit for a bit. Try again a little later.",
  "too-long": TELEGRAM_MESSAGE_TOO_LONG_REPLY,
  timeout: TELEGRAM_TOO_SLOW_REPLY,
  ungrounded: "Sorry, I didn't quite get that. Can you say it another way?",
};

/** NOLAN's outcome as a text message. It never says a change was made: it was only staged. */
export function formatConversationReply(dispatch: ConversationTextDispatch): string {
  const { decision, command, capture } = dispatch;
  const said = (dispatch.reply ?? dispatch.answer ?? "").trim();
  if ((decision === "conversation" || decision === "answered") && said) return said;
  if (decision === "conversation-unavailable") {
    return (
      CONVERSATION_NOTICES[dispatch.conversationReason ?? ""] ??
      "Sorry, I couldn't think that through just now. Try again?"
    );
  }
  if (decision === "proposed" && dispatch.toolActionId && command && capture) {
    return [
      `Staged for your approval: ${describeVoiceDictation({ command, capture })}.`,
      "Approve it on the Approvals page. Nothing changes until you approve it.",
    ].join("\n");
  }
  const reason = dispatch.reason?.trim();
  if (reason) return `Nothing was changed. ${reason}`;
  return "Sorry, I didn't catch that.";
}

/** One message to NOLAN himself, in the running conversation or a fresh one. */
async function converseFromTelegram(
  text: string,
  jarvis: TelegramJarvisReader,
  conversation: { sessionId?: string },
  options: {
    signal?: AbortSignal;
    onStaged?: (staged: { toolActionId: string; projectId: string; description: string }) => void;
  },
): Promise<string> {
  if (!jarvis.openConversation || !jarvis.sendConversationText) return TELEGRAM_HELP_REPLY;
  if (text.length > 2000) return TELEGRAM_MESSAGE_TOO_LONG_REPLY;
  try {
    const resumed = conversation.sessionId !== undefined;
    conversation.sessionId ??= (await jarvis.openConversation()).sessionId;
    let answer;
    try {
      answer = await jarvis.sendConversationText(conversation.sessionId, text, options.signal);
    } catch (error: unknown) {
      // The conversation lapsed or Jarvis restarted: nothing was heard, so start a new one.
      if (!resumed || !(error instanceof JarvisApiError) || error.status !== 404) throw error;
      conversation.sessionId = (await jarvis.openConversation()).sessionId;
      answer = await jarvis.sendConversationText(conversation.sessionId, text, options.signal);
    }
    const { dispatch } = answer;
    if (dispatch.toolActionId && dispatch.projectId && dispatch.command && dispatch.capture) {
      options.onStaged?.({
        toolActionId: dispatch.toolActionId,
        projectId: dispatch.projectId,
        description: describeVoiceDictation({
          command: dispatch.command,
          capture: dispatch.capture,
        }),
      });
    }
    return formatConversationReply(dispatch);
  } catch (error: unknown) {
    if (error instanceof JarvisApiError && error.status === 504) return TELEGRAM_TOO_SLOW_REPLY;
    return TELEGRAM_UNAVAILABLE_REPLY;
  }
}

/** The reply to one owner message. Jarvis failures become a generic reply. */
export async function answerTelegramText(
  text: string,
  jarvis: TelegramJarvisReader,
  now: number,
  message: {
    ref?: string;
    timezone?: string;
    onStaged?: (staged: { toolActionId: string; projectId: string; description: string }) => void;
    /** The running conversation, kept between messages. */
    conversation?: { sessionId?: string };
    signal?: AbortSignal;
  } = {},
): Promise<string> {
  const command = parseTelegramCommand(text, {
    now,
    ...(message.timezone === undefined ? {} : { timezone: message.timezone }),
  });
  if (command.kind === "help") return TELEGRAM_HELP_REPLY;
  if (command.kind === "too-long") return TELEGRAM_TOO_LONG_REPLY;
  // NOLAN reads more ways of saying a time ("friday at 9 am") than the shortcut does.
  const unread = command.kind === "reminder" && command.dueRaw === undefined;
  if (command.kind === "chat" || (unread && jarvis.sendConversationText)) {
    return converseFromTelegram(text, jarvis, message.conversation ?? {}, message);
  }
  if (command.kind === "task" || command.kind === "reminder") {
    return stageFromTelegram(command, jarvis, message.ref, message.onStaged);
  }
  try {
    if (command.intent === "brief") return formatBriefForTelegram(await jarvis.getDailyBrief());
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

type Classified =
  | { kind: "owner"; text: string; messageRef?: string }
  | { kind: "stranger"; accountId: string }
  | { kind: "ignored" };

/**
 * Owner: a fresh private text message from the owner's chat. Stranger: the same
 * from any other private chat. Everything else (groups, non-text, stale) is
 * ignored without an alert.
 */
function classify(
  update: TelegramUpdate,
  config: TelegramBriefConfig,
  nowSeconds: number,
): Classified {
  const message = update.message;
  if (!message || typeof message.text !== "string" || message.text.trim() === "") {
    return { kind: "ignored" };
  }
  if (message.chat?.type !== "private") return { kind: "ignored" };
  if (typeof message.date !== "number") return { kind: "ignored" };
  if (nowSeconds - message.date > TELEGRAM_MAX_MESSAGE_AGE_SECONDS) return { kind: "ignored" };
  const chatId = String(message.chat.id);
  if (chatId === config.ownerChatId) {
    const id = message.message_id;
    return Number.isSafeInteger(id) && (id as number) > 0
      ? { kind: "owner", text: message.text, messageRef: `telegram:${chatId}:${id}` }
      : { kind: "owner", text: message.text };
  }
  // Only digits reach the owner: never a name, username or message text.
  if (!/^-?\d{1,20}$/.test(chatId)) return { kind: "ignored" };
  return { kind: "stranger", accountId: chatId };
}

/** The owner's alert about an unknown account. Fixed text plus the numeric id. */
export function formatStrangerAlert(accountId: string): string {
  return [
    `An unknown Telegram account (id ${accountId}) messaged NOLAN.`,
    "It was ignored and got no reply. Further messages from it today won't be reported.",
  ].join("\n");
}

/** Listener state kept between polls. Lost on restart, which at worst repeats an alert. */
export interface TelegramListenerState {
  offset?: number;
  /** The running conversation with NOLAN. */
  conversation?: { sessionId?: string };
  /** The last answer, so a message whose reply failed to send is not asked twice. */
  lastReply?: { ref: string; reply: string };
  /** Unknown account id -> when its last alert was sent (ms). */
  strangerAlerts?: Map<string, number>;
  /** Tool action id -> a proposal staged from Telegram, awaiting a decision. In memory only. */
  watched?: Map<string, TelegramWatchedProposal>;
}

function watch(
  state: TelegramListenerState,
  staged: { toolActionId: string; projectId: string; description: string },
  now: number,
): void {
  const watched = (state.watched ??= new Map());
  if (watched.has(staged.toolActionId)) return;
  watched.set(staged.toolActionId, {
    projectId: staged.projectId,
    description: staged.description,
    stagedAt: now,
  });
  while (watched.size > TELEGRAM_WATCH_LIMIT) {
    const oldest = watched.keys().next().value as string;
    watched.delete(oldest);
  }
}

/**
 * Tell the owner about each watched proposal that has been decided. A failed
 * read or send leaves it watched for the next round; a missing proposal, an
 * unknown state, or one past the age limit is dropped without a message.
 */
async function reportDecisions(
  state: TelegramListenerState,
  deps: TelegramPollDeps,
  callOptions: { fetchImpl?: TelegramFetch; signal?: AbortSignal },
): Promise<number> {
  const watched = state.watched;
  const read = deps.jarvis.getToolAction?.bind(deps.jarvis);
  if (!watched || watched.size === 0 || !read) return 0;
  let reported = 0;
  for (const [actionId, proposal] of [...watched]) {
    if (deps.now() - proposal.stagedAt > TELEGRAM_WATCH_MAX_AGE_MS) {
      watched.delete(actionId);
      continue;
    }
    let current: string;
    try {
      current = (await read(proposal.projectId, actionId)).state;
    } catch (error: unknown) {
      if (error instanceof JarvisApiError && error.status === 404) watched.delete(actionId);
      continue;
    }
    if (current === "proposed") continue;
    const notice = formatDecisionNotice(current, proposal.description);
    if (notice === undefined) {
      watched.delete(actionId);
      continue;
    }
    try {
      await sendTelegramMessage(deps.config, notice, callOptions);
      watched.delete(actionId);
      reported += 1;
    } catch (error: unknown) {
      deps.log(
        `Decision notice failed: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    }
  }
  return reported;
}

function strangerAlertAllowed(
  state: TelegramListenerState,
  accountId: string,
  now: number,
): "send" | "repeat" | "limit" {
  const sent = (state.strangerAlerts ??= new Map());
  for (const [id, at] of sent) {
    if (now - at >= TELEGRAM_STRANGER_ALERT_WINDOW_MS) sent.delete(id);
  }
  if (sent.has(accountId)) return "repeat";
  if (sent.size >= TELEGRAM_STRANGER_ALERT_DAILY_LIMIT) return "limit";
  return "send";
}

export interface TelegramPollDeps {
  config: TelegramBriefConfig;
  jarvis: TelegramJarvisReader;
  fetchImpl?: TelegramFetch;
  signal?: AbortSignal;
  now: () => number;
  /** Operator time zone for reading reminder times. Unset uses JARVIS_TIMEZONE. */
  timezone?: string;
  /** Receives counts and errors only, never message text. */
  log: (line: string) => void;
}

/** Keep "typing…" showing while NOLAN thinks. Quick answers finish before it is needed. */
function startTyping(
  config: TelegramBriefConfig,
  callOptions: { fetchImpl?: TelegramFetch; signal?: AbortSignal },
): { stop: () => void } {
  const show = () => void sendTelegramTyping(config, callOptions);
  let repeat: ReturnType<typeof setInterval> | undefined;
  const first = setTimeout(() => {
    show();
    repeat = setInterval(show, TYPING_INTERVAL_MS);
  }, 400);
  return {
    stop: () => {
      clearTimeout(first);
      clearInterval(repeat);
    },
  };
}

/**
 * One long-poll round. Only the owner's fresh private text messages are
 * answered. A fresh private message from anyone else gets no reply; the owner
 * gets one alert per account per day, up to a daily limit. A failed alert is
 * logged and not retried. An update moves the offset past it once it is ignored or its reply
 * is sent; Telegram counts it confirmed at the next poll. If a reply fails, the
 * offset stops at that update and the error is thrown, so it is retried after
 * backoff. Delivery is at least once: a crash before the next poll re-reads
 * the last batch.
 */
export async function pollTelegramOnce(
  state: TelegramListenerState,
  deps: TelegramPollDeps,
): Promise<{ answered: number; ignored: number; alerted: number }> {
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
  let alerted = 0;
  let limitLogged = false;
  const summary = () => {
    if (answered + ignored > 0) {
      deps.log(`Answered ${answered}, ignored ${ignored}, stranger alerts ${alerted}.`);
    }
  };
  for (const update of updates) {
    const now = deps.now();
    const classified = classify(update, deps.config, Math.floor(now / 1000));
    if (classified.kind !== "owner") {
      ignored += 1;
      state.offset = Math.max(state.offset ?? 0, update.update_id + 1);
      if (classified.kind !== "stranger") continue;
      const decision = strangerAlertAllowed(state, classified.accountId, now);
      if (decision === "limit" && !limitLogged) {
        deps.log("Stranger alert limit reached; further unknown accounts are not reported today.");
        limitLogged = true;
      }
      if (decision !== "send") continue;
      try {
        await sendTelegramMessage(
          deps.config,
          formatStrangerAlert(classified.accountId),
          callOptions,
        );
        state.strangerAlerts?.set(classified.accountId, now);
        alerted += 1;
      } catch (error: unknown) {
        deps.log(
          `Stranger alert failed: ${error instanceof Error ? error.message : "unknown error"}`,
        );
      }
      continue;
    }
    const ref = classified.messageRef;
    let reply = ref !== undefined && state.lastReply?.ref === ref ? state.lastReply.reply : "";
    if (!reply) {
      const typing = startTyping(deps.config, callOptions);
      try {
        reply = await answerTelegramText(classified.text, deps.jarvis, deps.now(), {
          ...(ref === undefined ? {} : { ref }),
          ...(deps.timezone === undefined ? {} : { timezone: deps.timezone }),
          ...(deps.signal ? { signal: deps.signal } : {}),
          conversation: (state.conversation ??= {}),
          onStaged: (staged) => watch(state, staged, deps.now()),
        });
      } finally {
        typing.stop();
      }
      if (ref !== undefined) state.lastReply = { ref, reply };
    }
    try {
      await sendTelegramMessage(deps.config, reply, callOptions);
    } catch (error: unknown) {
      // Leave this update unconfirmed: the next poll (after backoff) gets it
      // again, along with everything after it. The age rule ends retries.
      state.offset = Math.max(state.offset ?? 0, update.update_id);
      summary();
      throw error;
    }
    answered += 1;
    state.offset = Math.max(state.offset ?? 0, update.update_id + 1);
  }
  summary();
  const decided = await reportDecisions(state, deps, callOptions);
  if (decided > 0) deps.log(`Decision notices sent: ${decided}.`);
  return { answered, ignored, alerted };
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
  const jarvis = new JarvisApiClient(
    { ...resolveJarvisApiConfig(env), backendDeadlineMs: CONVERSATION_DEADLINE_MS },
    options.fetchImpl,
  );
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
    ...(env.JARVIS_TIMEZONE?.trim() ? { timezone: env.JARVIS_TIMEZONE.trim() } : {}),
    log,
  };

  const state: TelegramListenerState = {};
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
