/**
 * Owner decision (24 Nov 2026): low-risk personal voice writes save straight
 * away with a spoken "undo", instead of a spoken confirm plus a ToolAction the
 * owner approves on /settings/approvals.
 *
 * Direct writes: add a task, reminder or errand; mark a task or errand done.
 * Cancelling or rescheduling a reminder and removing an errand keep the
 * confirm-and-approve path, and so does anything that leaves the house
 * (announcements, email, hardware).
 *
 * The write goes to the same stores the governed executors use, with the same
 * argument validation (`safeWriteArguments`), so a direct write can never carry
 * a field the executor would refuse. Each write is recorded once per session
 * as the "last write"; "Nolan undo" reverses only that write, only within the
 * undo window, and only once.
 */

import { randomUUID } from "node:crypto";

import { canonicalJson } from "../actions/canonicalJson.js";
import { sha256Hex } from "../actions/sha256.js";
import type { ErrandStore } from "../errands/errand.js";
import type { QuoteRepository } from "../quotes/quoteRepository.js";
import { createQuoteRepositoryFromEnv } from "../quotes/quoteRepositoryFactory.js";
import type { ControlledReminderStore } from "../reminders/controlledReminder.js";
import type { ControlledTaskStore, InternalActionContext } from "../tasks/controlledTask.js";
import { JsonErrandStore } from "../errands/jsonErrandStore.js";
import { ConvexControlledReminderStore } from "../persistence/convexControlledReminders.js";
import { ConvexControlledTaskStore } from "../persistence/convexControlledTasks.js";
import { resolvePersistenceProviderName } from "../persistence/providerSelection.js";
import { normalizeUtterance, type VoiceCommand } from "./voiceCommands.js";
import { safeWriteArguments, type VoiceWriteCapture } from "./voiceSafeWrite.js";
import { writeQuoteLabour, type QuoteLabourWriteArguments } from "./voiceQuoteEdit.js";

export const VOICE_DIRECT_SOURCE = "voice-direct";
export const DEFAULT_VOICE_UNDO_WINDOW_MS = 10 * 60 * 1000;

const DIRECT_WRITES = new Set([
  "tasks:create",
  "reminders:create",
  "errands:create",
  "tasks:complete",
  "errands:complete",
  // Recording that a quote went out outside Jarvis (owner decision, 2 Dec 2026). It sends nothing.
  "quotes:markSent",
  // "Quote 1042 was accepted": closes its follow-up; "Nolan undo" reopens it.
  "quotes:recordOutcome",
]);

/**
 * Writes this writer also performs, but only after the owner heard the
 * read-back and said "Nolan confirm" (#973). They are never saved at once:
 * `isDirectVoiceWrite` is false for them, so the session keeps them armed.
 * The edit stays on a draft revision and sends nothing; "Nolan undo" reverses it.
 */
const CONFIRMED_WRITES = new Set(["quotes:setLabour"]);

/** Phrases that ask to reverse the last direct write (after the wake word). */
const UNDO_PHRASES = new Set(
  ["undo", "undo that", "scratch that", "take that back", "never mind", "nevermind"].map(
    normalizeUtterance,
  ),
);

export function isVoiceUndoPhrase(transcript: string): boolean {
  return UNDO_PHRASES.has(normalizeUtterance(transcript));
}

export function isDirectVoiceWrite(command: VoiceCommand): boolean {
  if (command.kind !== "propose" || !command.proposes) return false;
  return DIRECT_WRITES.has(`${command.proposes.tool}:${command.proposes.operation}`);
}

/** A write that is saved by this writer once the owner has said "Nolan confirm". */
export function isConfirmedVoiceWrite(command: VoiceCommand): boolean {
  if (command.kind !== "propose" || !command.proposes) return false;
  return CONFIRMED_WRITES.has(`${command.proposes.tool}:${command.proposes.operation}`);
}

export type VoiceDirectWriteResult =
  | Readonly<{ status: "saved"; undoExpiresAt: number }>
  | Readonly<{ status: "refused"; reason: string }>;

export type VoiceUndoResult =
  | Readonly<{ status: "undone"; command: VoiceCommand; capture: VoiceWriteCapture }>
  | Readonly<{ status: "unavailable"; reason: string }>;

type LastWrite = {
  command: VoiceCommand;
  capture: VoiceWriteCapture;
  expiresAt: number;
  reverse: () => Promise<boolean>;
};

export const VOICE_UNDO_NOTHING_REASON = "There's nothing recent to undo.";
export const VOICE_UNDO_EXPIRED_REASON = "That was too long ago to undo by voice.";
export const VOICE_UNDO_FAILED_REASON = "I couldn't undo that one. It may have changed since.";
export const VOICE_DIRECT_INCOMPLETE_REASON = "I didn't catch enough to save that.";
export const VOICE_DIRECT_MISSING_REASON = "I couldn't find that item any more.";
export const VOICE_QUOTE_SEND_REFUSED_REASON = "I couldn't record that quote as sent.";
export const VOICE_QUOTE_OUTCOME_REFUSED_REASON = "I couldn't record that quote's answer.";

type QuoteSendStore = Pick<QuoteRepository, "getQuote"> &
  Partial<
    Pick<
      QuoteRepository,
      | "recordExternalSend"
      | "clearExternalSend"
      | "recordCommercialOutcome"
      | "reopenCommercialOutcome"
      | "updateDraft"
      | "createRevisionFromFinalized"
    >
  >;

export class VoiceDirectWriter {
  readonly #tasks: ControlledTaskStore;
  readonly #reminders: ControlledReminderStore;
  readonly #errands: ErrandStore;
  readonly #quotes: QuoteSendStore | undefined;
  readonly #clock: () => number;
  readonly #undoWindowMs: number;
  readonly #last = new WeakMap<object, LastWrite>();

  constructor(options: {
    tasks: ControlledTaskStore;
    reminders: ControlledReminderStore;
    errands: ErrandStore;
    /** The quote lifecycle repository; without it "I sent quote …" is refused. */
    quotes?: QuoteSendStore;
    clock?: () => number;
    undoWindowMs?: number;
  }) {
    this.#quotes = options.quotes;
    this.#tasks = options.tasks;
    this.#reminders = options.reminders;
    this.#errands = options.errands;
    this.#clock = options.clock ?? Date.now;
    this.#undoWindowMs = options.undoWindowMs ?? DEFAULT_VOICE_UNDO_WINDOW_MS;
  }

  async write(input: {
    /** Identity for the per-session undo slot (the VoiceSession object). */
    session: object;
    sessionId: string;
    projectId: string;
    command: VoiceCommand;
    capture: VoiceWriteCapture;
  }): Promise<VoiceDirectWriteResult> {
    if (
      (!isDirectVoiceWrite(input.command) && !isConfirmedVoiceWrite(input.command)) ||
      !input.command.proposes
    ) {
      return { status: "refused", reason: VOICE_DIRECT_INCOMPLETE_REASON };
    }
    const args = safeWriteArguments(input.command, input.capture);
    if (!args) return { status: "refused", reason: VOICE_DIRECT_INCOMPLETE_REASON };
    const key = `${input.command.proposes.tool}:${input.command.proposes.operation}`;
    const requestId = `voice-direct:${randomUUID()}`;
    const context: InternalActionContext = {
      projectId: input.projectId,
      idempotencyKey: requestId,
      actionFingerprint: `voice-direct:v1:${sha256Hex(canonicalJson({ key, args }))}`,
      sourceRequestId: requestId,
      correlationId: input.sessionId,
      source: VOICE_DIRECT_SOURCE,
    };
    const projectId = input.projectId;
    let reverse: (() => Promise<boolean>) | undefined;

    if (key === "tasks:create") {
      const task = await this.#tasks.create({
        ...context,
        title: args.title as string,
        category: args.category as string,
      });
      reverse = () => this.#tasks.cleanup(projectId, task.id);
    } else if (key === "reminders:create") {
      const reminder = await this.#reminders.create({
        ...context,
        title: args.title as string,
        ...(args.dueRaw === undefined ? {} : { dueRaw: args.dueRaw as string }),
        ...(args.dueAt === undefined ? {} : { dueAt: args.dueAt as number }),
        ...(args.dueTimezone === undefined ? {} : { dueTimezone: args.dueTimezone as string }),
      });
      reverse = () => this.#reminders.cleanup(projectId, reminder.id);
    } else if (key === "errands:create") {
      const errand = await this.#errands.add({ title: args.title as string });
      reverse = async () => (await this.#errands.remove(errand.id)) !== null;
    } else if (key === "tasks:complete") {
      const taskId = args.taskId as string;
      const completed = await this.#tasks.complete({ ...context, taskId });
      if (completed === null) return { status: "refused", reason: VOICE_DIRECT_MISSING_REASON };
      const tasks = this.#tasks;
      if (tasks.reopen) {
        reverse = async () => (await tasks.reopen?.(projectId, taskId)) != null;
      }
    } else if (key === "quotes:markSent") {
      const quotes = this.#quotes;
      if (!quotes?.recordExternalSend || !quotes.clearExternalSend) {
        return { status: "refused", reason: VOICE_QUOTE_SEND_REFUSED_REASON };
      }
      const quoteId = args.quoteId as string;
      const revision = args.revision as number;
      let previous;
      try {
        previous = (await quotes.getQuote(quoteId))?.revision.externalSend;
        await quotes.recordExternalSend({
          quoteId,
          revision,
          sentAt: args.sentAt as number,
          recipient: args.recipient as string,
          recordedVia: "voice",
        });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "";
        return {
          status: "refused",
          reason: /already|finalized|current|future|year/i.test(message)
            ? `I couldn't record that: ${message.replace(/^.*?Error:\s*/, "")}`
            : VOICE_QUOTE_SEND_REFUSED_REASON,
        };
      }
      reverse = async () => {
        if (previous) {
          await quotes.recordExternalSend?.({
            quoteId,
            revision,
            sentAt: previous.sentAt,
            recipient: previous.recipient,
            ...(previous.note === undefined ? {} : { note: previous.note }),
            recordedVia: previous.recordedVia,
          });
        } else {
          await quotes.clearExternalSend?.({ quoteId, revision });
        }
        return true;
      };
    } else if (key === "quotes:recordOutcome") {
      const quotes = this.#quotes;
      if (!quotes?.recordCommercialOutcome || !quotes.reopenCommercialOutcome) {
        return { status: "refused", reason: VOICE_QUOTE_OUTCOME_REFUSED_REASON };
      }
      const quoteId = args.quoteId as string;
      const revision = args.revision as number;
      try {
        const current = await quotes.getQuote(quoteId);
        if (!current) return { status: "refused", reason: VOICE_DIRECT_MISSING_REASON };
        await quotes.recordCommercialOutcome({
          quoteId,
          revision,
          expectedAggregateVersion: current.aggregate.aggregateVersion,
          outcome: args.outcome as "accepted" | "declined",
        });
      } catch {
        return { status: "refused", reason: VOICE_QUOTE_OUTCOME_REFUSED_REASON };
      }
      reverse = async () => {
        const now = await quotes.getQuote(quoteId);
        if (!now) return false;
        await quotes.reopenCommercialOutcome?.({
          quoteId,
          revision,
          expectedAggregateVersion: now.aggregate.aggregateVersion,
        });
        return true;
      };
    } else if (key === "quotes:setLabour") {
      const saved = await writeQuoteLabour(this.#quotes, args as QuoteLabourWriteArguments);
      if (saved.status === "refused") return saved;
      reverse = saved.reverse;
    } else if (key === "errands:complete") {
      const errandId = args.errandId as string;
      const before = await this.#errands.get(errandId);
      if (!before || before.status === "done") {
        return { status: "refused", reason: VOICE_DIRECT_MISSING_REASON };
      }
      const done = await this.#errands.update(errandId, { status: "done" });
      if (!done) return { status: "refused", reason: VOICE_DIRECT_MISSING_REASON };
      reverse = async () => (await this.#errands.update(errandId, { status: "open" })) !== null;
    }

    const expiresAt = this.#clock() + this.#undoWindowMs;
    if (reverse) {
      this.#last.set(input.session, {
        command: input.command,
        capture: input.capture,
        expiresAt,
        reverse,
      });
    } else {
      this.#last.delete(input.session);
    }
    return { status: "saved", undoExpiresAt: reverse ? expiresAt : 0 };
  }

  /** Reverse the session's last direct write, at most once. */
  async undo(session: object): Promise<VoiceUndoResult> {
    const last = this.#last.get(session);
    if (!last) return { status: "unavailable", reason: VOICE_UNDO_NOTHING_REASON };
    this.#last.delete(session);
    if (this.#clock() >= last.expiresAt) {
      return { status: "unavailable", reason: VOICE_UNDO_EXPIRED_REASON };
    }
    const reversed = await last.reverse().catch(() => false);
    if (!reversed) return { status: "unavailable", reason: VOICE_UNDO_FAILED_REASON };
    return { status: "undone", command: last.command, capture: last.capture };
  }
}

/** Convex persistence only, like the governed executors that share these stores. */
export function createVoiceDirectWriterFromEnv(
  environment: NodeJS.ProcessEnv = process.env,
  quotes?: QuoteSendStore | null,
): VoiceDirectWriter | null {
  if (resolvePersistenceProviderName(environment.PERSISTENCE_PROVIDER) !== "convex") return null;
  const resolvedQuotes = quotes === undefined ? createQuoteRepositoryFromEnv() : quotes;
  return new VoiceDirectWriter({
    tasks: new ConvexControlledTaskStore(),
    reminders: new ConvexControlledReminderStore(),
    errands: new JsonErrandStore(),
    ...(resolvedQuotes ? { quotes: resolvedQuotes } : {}),
  });
}
