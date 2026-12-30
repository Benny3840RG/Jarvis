/**
 * Safe voice writes stage onto the existing ToolAction service.
 * This module never approves, executes, or writes a second store.
 * Consequential proposals (quote send/draft, announcements) are not staged.
 */

import { canonicalJson } from "../actions/canonicalJson.js";
import { sha256Hex } from "../actions/sha256.js";
import { createErrandArgumentsSchema } from "../actions/errandTools.js";
import {
  createReminderArgumentsSchema,
  rescheduleReminderArgumentsSchema,
} from "../actions/taskReminderTools.js";
import type { ToolActionService } from "../actions/toolActions.js";
import {
  classifyVoiceDictation,
  hasUnsafeVoiceCharacters,
  normalizeUtterancePreservingCase,
} from "./voiceDictation.js";
import { normalizeUtterance, type VoiceCommand } from "./voiceCommands.js";
import { describeVoiceDictation } from "./voiceDictation.js";
import {
  labourCents,
  validLabourHours,
  validLabourRateCents,
  type QuoteLabourCapture,
} from "./voiceQuoteLabour.js";
import type { VoiceWriteTarget } from "./voiceWriteTarget.js";

/** NOLAN is the approved public wake word. Keep Jarvis temporarily for legacy clients. */
const WAKE_WORDS = ["nolan", "jarvis"] as const;
/** Punctuation or whitespace that may sit between the wake word and the command. */
const WAKE_SEPARATOR = /^[\s.,!?;:]+/;
/**
 * A short greeting that may come before the wake word ("Morning, Nolan",
 * "G'day Nolan", "Hey Nolan"). A closed list: any other leading words still
 * leave the wake word unheard ("I asked Nolan …").
 */
const WAKE_GREETING =
  /^(?:(?:good )?(?:morning|afternoon|evening|arvo)|g'?day|hey|hi|hello|oi|righto|ok|okay)(?: mate)?[\s.,!?;:]+/;

/** Executors that exist on ToolExecutionService for the spoken safe writes. */
const SAFE_EXECUTORS = new Set([
  "tasks:create",
  "reminders:create",
  "errands:create",
  "tasks:complete",
  "errands:complete",
  "reminders:cancel",
  "errands:remove",
  "reminders:reschedule",
]);

/** Completions act on a resolved record, so they only ever stage on the voice project. */
const COMPLETION_EXECUTORS = new Set([
  "tasks:complete",
  "errands:complete",
  "reminders:cancel",
  "errands:remove",
  "reminders:reschedule",
  "quotes:markSent",
  "quotes:recordOutcome",
]);

export const VOICE_COMPLETION_TARGET_REASON =
  "Safe write was not staged: a spoken completion stages only on the dedicated voice project.";

export const VOICE_WRITE_NO_WAKE_REASON = "Safe write was not staged: the wake word was not heard.";
export const VOICE_WRITE_UNCOMMISSIONED_REASON =
  "Safe write was not staged: the tool-action target is not commissioned.";
export const VOICE_WRITE_INCOMPLETE_REASON =
  "Safe write was not staged: the capture is missing a required field.";

export type VoiceWriteCapture = Readonly<{
  title?: string;
  category?: string;
  /** Spoken due text, preserved exactly as heard (dictated reminders only). */
  dueRaw?: string;
  /** Resolved due instant (ms since epoch); always paired with dueTimezone and dueRaw. */
  dueAt?: number;
  dueTimezone?: string;
  /**
   * Spoken completions and reminder cancellations only: the id of the one
   * open task, errand or reminder the server resolved and read back by its
   * full title. Never accepted from a request.
   */
  targetId?: string;
  /**
   * "I sent quote 1042 to Smith" only (owner decision, 2 Dec 2026): the
   * resolved quote's current revision, who it went to, and when (epoch ms).
   */
  targetRevision?: number;
  recipient?: string;
  sentAt?: number;
  /** "Quote 1042 was accepted" only: the outcome heard. */
  outcome?: "accepted" | "declined";
  /**
   * "On quote 1042 allow eight hours at a hundred an hour" only (#973): the
   * labour change and its exact read-back. Built by the server from the
   * quote record; never accepted from a request.
   */
  quoteLabour?: QuoteLabourCapture;
}>;

/**
 * Split the wake word off an utterance. `rest` is normalised and lower-cased
 * for matching; `restCased` is the same span with the speaker's casing kept
 * (it equals `rest` whenever the two forms cannot be aligned safely).
 */
export function splitVoiceWakeWord(
  raw: string,
  options: { greeting?: boolean } = {},
): {
  heard: boolean;
  rest: string;
  restCased: string;
} {
  const text = normalizeUtterance(raw);
  const cased = normalizeUtterancePreservingCase(raw);
  const casedSlice = (start: number, rest: string): string => {
    if (cased === undefined) return rest;
    const slice = cased.slice(start).trim();
    return slice.toLowerCase() === rest ? slice : rest;
  };
  // "Morning, Nolan. …": one short greeting may come before the wake word.
  const greeting = options.greeting === false ? null : WAKE_GREETING.exec(text);
  for (const offset of greeting ? [0, greeting[0].length] : [0]) {
    const spoken = text.slice(offset);
    for (const wakeWord of WAKE_WORDS) {
      if (spoken === wakeWord) return { heard: true, rest: "", restCased: "" };
      if (!spoken.startsWith(wakeWord)) continue;
      const after = spoken.slice(wakeWord.length);
      const separator = WAKE_SEPARATOR.exec(after);
      if (separator) {
        const rest = after.slice(separator[0].length).trim();
        return {
          heard: true,
          rest,
          restCased: casedSlice(offset + wakeWord.length + separator[0].length, rest),
        };
      }
    }
  }
  return { heard: false, rest: text, restCased: casedSlice(0, text) };
}

function unnormalisedDictation(raw: string, wakeHeard: boolean): string | undefined {
  if (!hasUnsafeVoiceCharacters(raw)) return undefined;
  let text = raw.trim();
  if (wakeHeard) {
    const lower = text.toLowerCase();
    const wake = WAKE_WORDS.find((word) => lower.startsWith(word));
    if (wake) text = text.slice(wake.length).replace(WAKE_SEPARATOR, "");
  }
  return classifyVoiceDictation(text, "client").status === "rejected" ? text : undefined;
}

export function voiceUtteranceForSession(input: {
  transcript: string;
  heardTranscript?: string;
  alternatives?: readonly string[];
  /** False on equipment profiles, where the wake word must be the first word heard. */
  greeting?: boolean;
}): { wakeAuthorized: boolean; transcript: string; alternatives?: string[] } {
  const wake = { greeting: input.greeting !== false };
  const direct = splitVoiceWakeWord(input.transcript, wake);
  const commandTranscript = direct.heard ? direct.rest : normalizeUtterance(input.transcript);
  // The session matches on its own lower-cased normalisation; it receives the
  // speaker's casing so a dictated title keeps it ("Call Dave", not "Call dave").
  const casedCommand = direct.restCased;
  let wakeAuthorized = direct.heard && commandTranscript.length > 0;
  if (!wakeAuthorized && input.heardTranscript !== undefined) {
    const heard = splitVoiceWakeWord(input.heardTranscript, wake);
    wakeAuthorized =
      heard.heard && heard.rest === commandTranscript && commandTranscript.length > 0;
  }
  // Normalisation collapses newline/tab/CR into spaces. A dictation that carried
  // them must reach the session unnormalised so it is rejected, not armed.
  const rawCommand = unnormalisedDictation(input.transcript, direct.heard);
  // Alternatives get the same treatment: a dictated alternative carrying raw
  // control characters is passed through stripped-but-unnormalised so the
  // session sees it and fails closed. Benign alternatives are unchanged.
  const alternatives = input.alternatives?.map((alternative) => {
    const split = splitVoiceWakeWord(alternative, wake);
    return unnormalisedDictation(alternative, split.heard) ?? split.restCased;
  });
  return {
    wakeAuthorized,
    transcript: rawCommand ?? casedCommand,
    ...(alternatives ? { alternatives } : {}),
  };
}

export function isSafeVoiceWrite(command: VoiceCommand): boolean {
  if (command.kind !== "propose" || !command.proposes) return false;
  return SAFE_EXECUTORS.has(`${command.proposes.tool}:${command.proposes.operation}`);
}

export function safeWriteArguments(
  command: VoiceCommand,
  capture: VoiceWriteCapture | undefined,
): Record<string, unknown> | undefined {
  const key = `${command.proposes?.tool}:${command.proposes?.operation}`;
  // Quote labour fields belong to "on quote 1042 allow …" alone.
  if (key === "quotes:setLabour") return quoteLabourArguments(capture);
  if (capture?.quoteLabour !== undefined) return undefined;
  // Only a completion acts on an existing record; a create never carries one.
  if (!COMPLETION_EXECUTORS.has(key) && capture?.targetId !== undefined) return undefined;
  // Quote-send fields belong to "I sent quote …" alone.
  const quoteSendFields =
    capture?.targetRevision !== undefined ||
    capture?.recipient !== undefined ||
    capture?.sentAt !== undefined ||
    capture?.outcome !== undefined;
  if (key === "quotes:recordOutcome") {
    const quoteId = capture?.targetId?.trim() ?? "";
    const revision = capture?.targetRevision;
    if (
      !capture?.title?.trim() ||
      quoteId.length < 1 ||
      quoteId.length > 200 ||
      typeof revision !== "number" ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      (capture?.outcome !== "accepted" && capture?.outcome !== "declined") ||
      capture?.recipient !== undefined ||
      capture?.sentAt !== undefined ||
      capture?.category !== undefined ||
      capture?.dueRaw !== undefined ||
      capture?.dueAt !== undefined ||
      capture?.dueTimezone !== undefined
    ) {
      return undefined;
    }
    return { quoteId, revision, outcome: capture.outcome };
  }
  if (key === "quotes:markSent") {
    const quoteId = capture?.targetId?.trim() ?? "";
    const recipient = capture?.recipient?.trim() ?? "";
    const revision = capture?.targetRevision;
    const sentAt = capture?.sentAt;
    if (
      !capture?.title?.trim() ||
      quoteId.length < 1 ||
      quoteId.length > 200 ||
      recipient.length < 1 ||
      recipient.length > 200 ||
      typeof revision !== "number" ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      typeof sentAt !== "number" ||
      !Number.isFinite(sentAt) ||
      capture?.outcome !== undefined ||
      capture?.category !== undefined ||
      capture?.dueRaw !== undefined ||
      capture?.dueAt !== undefined ||
      capture?.dueTimezone !== undefined
    ) {
      return undefined;
    }
    return { quoteId, revision, recipient, sentAt };
  }
  if (quoteSendFields) return undefined;
  if (key === "tasks:create") {
    const title = capture?.title?.trim() ?? "";
    const category = capture?.category?.trim() ?? "";
    if (title.length < 1 || title.length > 200 || category.length < 1 || category.length > 100) {
      return undefined;
    }
    return { title, category };
  }
  if (key === "reminders:create") {
    const title = capture?.title?.trim() ?? "";
    if (title.length < 1 || title.length > 200) return undefined;
    const candidate = {
      title,
      ...(capture?.dueRaw === undefined ? {} : { dueRaw: capture.dueRaw }),
      ...(capture?.dueAt === undefined ? {} : { dueAt: capture.dueAt }),
      ...(capture?.dueTimezone === undefined ? {} : { dueTimezone: capture.dueTimezone }),
    };
    // The executor's own schema decides: a due value that the executor would
    // refuse (dueAt without timezone or raw text) is never staged.
    return createReminderArgumentsSchema.safeParse(candidate).success ? candidate : undefined;
  }
  if (key === "reminders:reschedule") {
    // A resolved reminder plus the new due value exactly as heard and read back.
    const title = capture?.title?.trim() ?? "";
    if (title.length < 1 || capture?.category !== undefined) return undefined;
    const candidate = {
      reminderId: capture?.targetId?.trim() ?? "",
      ...(capture?.dueRaw === undefined ? {} : { dueRaw: capture.dueRaw }),
      ...(capture?.dueAt === undefined ? {} : { dueAt: capture.dueAt }),
      ...(capture?.dueTimezone === undefined ? {} : { dueTimezone: capture.dueTimezone }),
    };
    return rescheduleReminderArgumentsSchema.safeParse(candidate).success ? candidate : undefined;
  }
  if (COMPLETION_EXECUTORS.has(key)) {
    const title = capture?.title?.trim() ?? "";
    const targetId = capture?.targetId?.trim() ?? "";
    if (
      title.length < 1 ||
      targetId.length < 1 ||
      targetId.length > 200 ||
      capture?.category !== undefined ||
      capture?.dueRaw !== undefined ||
      capture?.dueAt !== undefined ||
      capture?.dueTimezone !== undefined
    ) {
      return undefined;
    }
    if (key === "tasks:complete") return { taskId: targetId };
    if (key === "errands:complete" || key === "errands:remove") return { errandId: targetId };
    return { reminderId: targetId };
  }
  if (key === "errands:create") {
    // A spoken errand carries only its title; task and reminder fields never apply.
    if (
      capture?.category !== undefined ||
      capture?.dueRaw !== undefined ||
      capture?.dueAt !== undefined ||
      capture?.dueTimezone !== undefined
    ) {
      return undefined;
    }
    const candidate = { title: capture?.title?.trim() ?? "" };
    return createErrandArgumentsSchema.safeParse(candidate).success ? candidate : undefined;
  }
  return undefined;
}

function quoteLabourArguments(
  capture: VoiceWriteCapture | undefined,
): Record<string, unknown> | undefined {
  const labour = capture?.quoteLabour;
  const quoteId = capture?.targetId?.trim() ?? "";
  const revision = capture?.targetRevision;
  if (
    !labour ||
    !Number.isSafeInteger(labour.revisionVersion) ||
    labour.revisionVersion < 1 ||
    !capture?.title?.trim() ||
    quoteId.length < 1 ||
    quoteId.length > 200 ||
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    capture.category !== undefined ||
    capture.dueRaw !== undefined ||
    capture.dueAt !== undefined ||
    capture.dueTimezone !== undefined ||
    capture.recipient !== undefined ||
    capture.sentAt !== undefined ||
    capture.outcome !== undefined ||
    !validLabourHours(labour.hours) ||
    !validLabourRateCents(labour.rateCents) ||
    labour.amountCents !== labourCents(labour.hours, labour.rateCents) ||
    typeof labour.fork !== "boolean" ||
    typeof labour.readBack !== "string" ||
    labour.readBack.trim().length < 1 ||
    labour.readBack.length > 1000 ||
    (labour.line !== undefined && (!Number.isSafeInteger(labour.line) || labour.line < 0)) ||
    (labour.line === undefined) !== (labour.before === undefined) ||
    (labour.before !== undefined &&
      (!Number.isFinite(labour.before.hours) ||
        labour.before.hours < 0 ||
        !Number.isSafeInteger(labour.before.rateCents) ||
        labour.before.rateCents < 0))
  ) {
    return undefined;
  }
  return {
    quoteId,
    revision,
    revisionVersion: labour.revisionVersion,
    hours: labour.hours,
    rateCents: labour.rateCents,
    fork: labour.fork,
    ...(labour.line === undefined ? {} : { line: labour.line }),
    ...(labour.before === undefined
      ? {}
      : { before: { hours: labour.before.hours, rateCents: labour.before.rateCents } }),
  };
}

/**
 * The rationale names the command and repeats the exact read-back the owner
 * heard, so an approver sees which item an id-only action ("tasks:complete
 * { taskId }") acts on. It is derived from the same capture as the arguments,
 * so a restage of the same action carries the same rationale.
 */
export function voiceSafeWriteRationale(
  command: VoiceCommand,
  capture: VoiceWriteCapture | undefined,
): string {
  const title = capture?.title?.trim();
  if (!capture || !title) return `Voice safe write ${command.id}`;
  return `Voice safe write ${command.id}: ${describeVoiceDictation({
    command,
    capture: { ...capture, title },
  })}`;
}

function voiceSafeWriteActionId(input: {
  sessionId: string;
  commandId: string;
  projectId: string;
  expectedRevision: number;
  tool: string;
  operation: string;
  arguments: Record<string, unknown>;
}): string {
  return `voice-safe-write:v1:${sha256Hex(canonicalJson(input))}`;
}

export async function stageVoiceSafeWrite(input: {
  service: ToolActionService | null | undefined;
  sessionId: string;
  command: VoiceCommand;
  wakeAuthorized: boolean;
  projectId?: string;
  expectedRevision?: number;
  capture?: VoiceWriteCapture;
  /** The owner's dedicated voice project, used when the request names no project. */
  target?: VoiceWriteTarget | null;
}): Promise<{ toolActionId: string; projectId: string } | { reason: string } | undefined> {
  if (!isSafeVoiceWrite(input.command) || !input.command.proposes) return undefined;
  if (!input.wakeAuthorized) return { reason: VOICE_WRITE_NO_WAKE_REASON };
  if (!input.service) return { reason: VOICE_WRITE_UNCOMMISSIONED_REASON };
  const explicit = input.projectId !== undefined || input.expectedRevision !== undefined;
  if (explicit && (!input.projectId || input.expectedRevision === undefined)) {
    return { reason: VOICE_WRITE_UNCOMMISSIONED_REASON };
  }
  if (!explicit && !input.target) return { reason: VOICE_WRITE_UNCOMMISSIONED_REASON };
  const completion = COMPLETION_EXECUTORS.has(
    `${input.command.proposes.tool}:${input.command.proposes.operation}`,
  );
  if (completion && explicit) return { reason: VOICE_COMPLETION_TARGET_REASON };
  const argumentsValue = safeWriteArguments(input.command, input.capture);
  if (!argumentsValue) return { reason: VOICE_WRITE_INCOMPLETE_REASON };
  // An explicit request target keeps its existing meaning. Otherwise the
  // server resolves the dedicated voice project and its current revision now,
  // after the capture is known to be complete, so a stale or forged revision
  // can never come from the client.
  let projectId: string;
  let expectedRevision: number;
  if (explicit) {
    projectId = input.projectId as string;
    expectedRevision = input.expectedRevision as number;
  } else {
    const resolved = await (input.target as VoiceWriteTarget).resolve();
    if ("reason" in resolved) return { reason: resolved.reason };
    projectId = resolved.projectId;
    expectedRevision = resolved.expectedRevision;
  }
  const { tool, operation } = input.command.proposes;
  const actionId = voiceSafeWriteActionId({
    sessionId: input.sessionId,
    commandId: input.command.id,
    projectId,
    expectedRevision,
    tool,
    operation,
    arguments: argumentsValue,
  });
  const staged = await input.service.stage({
    actionId,
    requestId: actionId,
    projectId,
    expectedRevision,
    tool,
    operation,
    arguments: argumentsValue,
    rationale: voiceSafeWriteRationale(input.command, input.capture),
    requiredAuthority: "T1",
    destructive: false,
    idempotencyKey: actionId,
    proposedBy: "user",
  });
  return { toolActionId: staged.actionId, projectId };
}
