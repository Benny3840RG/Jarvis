/**
 * Jarvis guarded voice interface — session state and dispatch (#567).
 *
 * A `VoiceSession` is the stateful orchestrator that turns a recognised
 * utterance into a safe decision. One instance per operator session; instances
 * share no mutable state (session isolation, tested). It owns:
 *
 *   - a bounded history ring buffer (no unbounded growth);
 *   - a single-use, TTL-bound pending confirmation for critical commands
 *     (replay-protected: consuming it clears it);
 *   - confirmation invalidation on a fresh command, reset, profile change and manual override;
 *   - the hardware boundary: actuation goes through the provider and fails
 *     closed when hardware is unavailable.
 *
 * The session NEVER approves or executes a governed action. A `propose`
 * command yields a `proposed` decision carrying the command's governed
 * tool/operation descriptor; staging it on the real `ToolActionService` and the
 * owner approval path is the HTTP slice's job. Spoken confirmation guards
 * against accidental activation; it is not an authorisation boundary and never
 * carries an approval token.
 */

import {
  VOICE_COMMANDS,
  VOICE_CONTROL_PHRASES,
  findVoiceCommand,
  normalizeUtterance,
  type VoiceCommand,
  type VoiceProfile,
} from "./voiceCommands.js";
import type { VoiceActuationProvider } from "./voiceHardware.js";
import { resolveClarification } from "./voiceDialogueResolver.js";
import {
  MARK_QUOTE_SENT_COMMAND_ID,
  RECORD_QUOTE_OUTCOME_COMMAND_ID,
  RESCHEDULE_REMINDER_COMMAND_ID,
  COMPLETE_ERRAND_COMMAND,
  COMPLETE_TASK_COMMAND,
  classifyVoiceDictation,
  voiceCompletionKind,
  voiceDictationKey,
  type VoiceDictation,
} from "./voiceDictation.js";
import {
  VOICE_COMPLETION_UNAVAILABLE_REASON,
  VOICE_QUOTE_SEND_UNAVAILABLE_REASON,
  VOICE_REMINDER_CANCEL_UNAVAILABLE_REASON,
  VOICE_RESCHEDULE_DISABLED_REASON,
  type VoiceCompletionResolver,
} from "./voiceCompletion.js";
import { matchVoiceRundown } from "./voiceRundown.js";
import {
  QUOTE_LABOUR_COMMAND,
  QUOTE_LABOUR_COMMAND_ID,
  classifyQuoteLabour,
  planQuoteLabour,
  sameQuoteLabourUtterance,
} from "./voiceQuoteLabour.js";
import {
  VOICE_QUOTE_EDIT_RECORDS_REASON,
  VOICE_QUOTE_EDIT_UNAVAILABLE_REASON,
  type VoiceQuoteEditSource,
} from "./voiceQuoteEdit.js";
import { interpretIntent } from "./voiceIntentInterpreter.js";
import { parseUtterance } from "./voiceParser.js";
import type { VoiceQueryProvider } from "./voiceQuery.js";
import type { VoiceQueryAnswer } from "./voiceQuery.js";
import type { VoiceWriteCapture } from "./voiceSafeWrite.js";
import type { SpokenDueContext } from "./voiceReminderDue.js";
import { resolveReminderTimezone } from "../reminders/due.js";

const DEFAULT_HISTORY_LIMIT = 20;
const DEFAULT_CONFIRMATION_TTL_MS = 30_000;
/** How long "make that six" can still correct the last quote change (#973). */
export const QUOTE_LABOUR_CORRECTION_WINDOW_MS = 10 * 60_000;

/** Resolve a catalog command by id, for mapping an interpreter proposal. */
const COMMAND_BY_ID: ReadonlyMap<string, VoiceCommand> = new Map(
  VOICE_COMMANDS.map((command) => [command.id, command]),
);

const CHOICE_WORDS = new Set([
  "the",
  "a",
  "an",
  "it",
  "one",
  "ones",
  "this",
  "that",
  "please",
  "jarvis",
  "first",
  "second",
  "third",
  "fourth",
  "last",
  "final",
  "latter",
  "1st",
  "2nd",
  "3rd",
  "4th",
  "yes",
  "yeah",
  "yep",
  "yup",
  "correct",
  "right",
  "ok",
  "okay",
  "roger",
  "affirmative",
  "nah",
  "naw",
]);

/** A no-catalog-signal reply can select only by pointing at the offered command. */
function isBareClarificationChoice(transcript: string, command: VoiceCommand): boolean {
  const words = new Set(CHOICE_WORDS);
  for (const phrase of command.phrases) {
    for (const word of phrase.split(" ")) words.add(word);
  }
  for (const word of command.id.split(/[.-]/)) words.add(word);
  return normalizeUtterance(transcript)
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .every((word) => words.has(word));
}

const CONFIRM_PHRASES = new Set(VOICE_CONTROL_PHRASES.confirm.map(normalizeUtterance));
const CANCEL_PHRASES = new Set(VOICE_CONTROL_PHRASES.cancel.map(normalizeUtterance));

type VoiceControlIntent = "confirm" | "cancel";

/** "Confirm", said on its own, in any form the session accepts. */
export function isVoiceConfirmPhrase(transcript: string): boolean {
  return controlIntent(normalizeUtterance(transcript)) === "confirm";
}

function controlIntent(normalized: string): VoiceControlIntent | undefined {
  if (CONFIRM_PHRASES.has(normalized)) return "confirm";
  if (CANCEL_PHRASES.has(normalized)) return "cancel";
  return undefined;
}

function controlCandidates(
  profile: VoiceProfile,
  topIntent: VoiceControlIntent,
  alternatives: readonly string[] | undefined,
): string[] {
  const candidates = new Set<string>([`control.${topIntent}`]);
  for (const alternative of alternatives ?? []) {
    const normalized = normalizeUtterance(alternative);
    const intent = controlIntent(normalized);
    if (intent) {
      candidates.add(`control.${intent}`);
      continue;
    }
    const command = findVoiceCommand(profile, normalized);
    if (command) candidates.add(command.id);
  }
  return [...candidates].sort();
}

function controlAlternativeCandidates(
  alternatives: readonly string[] | undefined,
): readonly string[] {
  const candidates = new Set<string>();
  for (const alternative of alternatives ?? []) {
    const intent = controlIntent(normalizeUtterance(alternative));
    if (intent) candidates.add(`control.${intent}`);
  }
  return Object.freeze([...candidates].sort());
}

/**
 * Candidates raised by alternative hypotheses that dictate (or try to dictate) a
 * safe write. A rejected/unsafe dictation counts: it is a competing hypothesis
 * the session must not silently drop.
 */
function dictationAlternativeCandidates(
  profile: VoiceProfile,
  alternatives: readonly string[] | undefined,
  topKey?: string,
  due?: SpokenDueContext,
): readonly string[] {
  const candidates = new Set<string>();
  for (const alternative of alternatives ?? []) {
    // A quote change heard in any hypothesis competes with every other intent.
    const labour = classifyQuoteLabour(alternative).status;
    if (profile === "client" && (labour === "set" || labour === "correct")) {
      if (topKey !== QUOTE_LABOUR_COMMAND_ID) candidates.add(QUOTE_LABOUR_COMMAND_ID);
      continue;
    }
    const result = classifyVoiceDictation(alternative, profile, due);
    if (result.status === "rejected") candidates.add("dictation.rejected");
    else if (result.status === "captured") {
      if (topKey === undefined || voiceDictationKey(result.dictation) !== topKey) {
        candidates.add(result.dictation.command.id);
      }
    }
  }
  return Object.freeze([...candidates].sort());
}

export type VoiceHistoryEntry = Readonly<{
  at: number;
  normalizedTranscript: string;
  outcome: string;
  commandId?: string;
}>;

export type PendingConfirmation = Readonly<{
  command: VoiceCommand;
  issuedAt: number;
  expiresAt: number;
  /**
   * Spoken capture (title, task category) parsed by the dictation grammar. It is
   * read back to the owner and only travels with this single-use confirmation.
   */
  capture?: VoiceWriteCapture;
}>;

type PendingClarification = Readonly<{
  candidates: readonly string[];
  profile: VoiceProfile;
  expiresAt: number;
}>;

/** A question that only reads records: never actuates, proposes or writes. */
function isReadOnlyQuery(command: VoiceCommand): boolean {
  return command.kind === "query" && !command.requiresSpokenConfirmation && !command.proposes;
}

export type VoiceDispatch =
  | Readonly<{ decision: "ignored-interim" }>
  | Readonly<{ decision: "empty" }>
  | Readonly<{ decision: "unrecognized"; normalizedTranscript: string }>
  | Readonly<{ decision: "ambiguous"; candidates: readonly string[] }>
  | Readonly<{ decision: "answered"; command: VoiceCommand; answer: string }>
  | Readonly<{ decision: "query-unavailable"; command: VoiceCommand; reason: string }>
  | Readonly<{
      decision: "awaiting-confirmation";
      command: VoiceCommand;
      expiresAt: number;
      /**
       * True when the command was inferred from natural language by the intent
       * interpreter rather than matched exactly. An inferred command with any
       * effect is NEVER dispatched directly: it always waits here for an explicit
       * spoken confirmation, so natural-language confidence can never actuate on
       * its own. (An inferred read-only question is simply answered.)
       */
      inferred?: true;
      /** Interpreter confidence (0..1) for an inferred command. */
      confidence?: number;
      /** Dictated safe-write fields awaiting the spoken read-back confirmation. */
      capture?: VoiceWriteCapture;
    }>
  | Readonly<{ decision: "confirmation-not-pending" }>
  | Readonly<{ decision: "confirmation-expired"; command: VoiceCommand }>
  | Readonly<{ decision: "cancelled"; command: VoiceCommand }>
  | Readonly<{ decision: "proposed"; command: VoiceCommand; capture?: VoiceWriteCapture }>
  /**
   * A spoken completion ("tick off bar oil") that did not name exactly one
   * open, completable item. Nothing is armed; `reason` says why.
   */
  | Readonly<{ decision: "completion-unresolved"; command: VoiceCommand; reason: string }>
  | Readonly<{
      decision: "actuation-unavailable";
      command: VoiceCommand;
      target: string;
      reason: string;
    }>
  | Readonly<{ decision: "actuated"; command: VoiceCommand; target: string }>
  | Readonly<{
      decision: "actuation-failed";
      command: VoiceCommand;
      target: string;
      reason: string;
    }>;

export type VoiceSessionOptions = Readonly<{
  profile: VoiceProfile;
  provider: VoiceActuationProvider;
  /** Read-only answers. Absent means every query stays explicitly unavailable. */
  queries?: VoiceQueryProvider;
  historyLimit?: number;
  confirmationTtlMs?: number;
  clock?: () => number;
  /**
   * When true, a final transcript the exact parser does not recognise is passed
   * to the natural-language intent interpreter. A confident proposal is routed
   * INTO the confirmation path (it arms a single-use pending confirmation and
   * returns `awaiting-confirmation`), never dispatched directly. Interpretation
   * only runs for a wake-authorised call (see `VoiceSessionInput.wakeAuthorized`),
   * so it cannot smuggle an intent out of unaddressed or wake-failed speech.
   * Defaults to false: with it off the session behaves exactly as before.
   */
  interpretNaturalLanguage?: boolean;
  /**
   * Owner timezone for spoken reminder due times ("remind me to … tomorrow at
   * 7 am"). Defaults to the configured reminder timezone (JARVIS_TIMEZONE or
   * the machine zone). If neither resolves, due phrases stay in the title.
   */
  timezone?: string;
  /**
   * Resolves a spoken completion to exactly one open task or errand. Absent
   * means spoken completions are refused as unavailable.
   */
  completions?: VoiceCompletionResolver;
  /**
   * AM-017 (Reschedule reminder) is planned. Spoken reschedules are refused
   * with a reason unless the owner has enabled it.
   */
  rescheduleReminders?: boolean;
  /**
   * The quote records "on quote 1042 allow eight hours …" reads and resolves
   * against (#973). Absent means a spoken quote change is refused as unavailable.
   */
  quoteEdits?: VoiceQuoteEditSource;
}>;

/** The last labour figure read back in this session, for "make that six". */
type LastQuoteLabour = Readonly<{
  quoteId: string;
  hours: number;
  rateCents: number;
  /** The number that sentence changed: what a unitless correction replaces. */
  subject: "hours" | "rate";
  at: number;
}>;

export type VoiceSessionInput = Readonly<{
  transcript: string;
  isFinal: boolean;
  alternatives?: readonly string[];
  /**
   * Whether this utterance passed the wake-word gate. Natural-language
   * interpretation runs only when this is true, so wake-failed speech (e.g.
   * "jarvisx add a task") can never be interpreted into a command. The exact
   * parser path is unaffected by this field.
   */
  wakeAuthorized?: boolean;
  /**
   * True when a conversational responder is waiting and this is a question. The
   * command grammar then leaves anything it cannot answer outright as plain
   * `unrecognized`, instead of refusing it or asking which command was meant.
   * It never widens what can be armed or dispatched.
   */
  conversationalQuestion?: boolean;
  /** Deterministic clock override for a single call (tests). */
  now?: number;
}>;

export class VoiceSession {
  #profile: VoiceProfile;
  readonly #provider: VoiceActuationProvider;
  readonly #queries: VoiceQueryProvider | undefined;
  readonly #historyLimit: number;
  readonly #confirmationTtlMs: number;
  readonly #clock: () => number;
  readonly #interpret: boolean;
  readonly #timezone: string | undefined;
  readonly #completions: VoiceCompletionResolver | undefined;
  readonly #rescheduleReminders: boolean;
  readonly #quoteEdits: VoiceQuoteEditSource | undefined;
  #lastQuoteLabour: LastQuoteLabour | undefined;
  readonly #history: VoiceHistoryEntry[] = [];
  #pending: PendingConfirmation | undefined;
  #clarification: PendingClarification | undefined;
  #lastTurnRejectedDictation = false;

  constructor(options: VoiceSessionOptions) {
    this.#profile = options.profile;
    this.#provider = options.provider;
    this.#queries = options.queries;
    this.#historyLimit = options.historyLimit ?? DEFAULT_HISTORY_LIMIT;
    this.#confirmationTtlMs = options.confirmationTtlMs ?? DEFAULT_CONFIRMATION_TTL_MS;
    this.#clock = options.clock ?? Date.now;
    this.#interpret = options.interpretNaturalLanguage ?? false;
    this.#timezone = options.timezone;
    this.#completions = options.completions;
    this.#rescheduleReminders = options.rescheduleReminders === true;
    this.#quoteEdits = options.quoteEdits;
  }

  /** The owner clock and timezone spoken due times resolve in, or undefined when unset. */
  spokenDueContext(now = this.#clock()): SpokenDueContext | undefined {
    return this.#dueContext(now);
  }

  #dueContext(now: number): SpokenDueContext | undefined {
    try {
      return { now, timezone: resolveReminderTimezone(this.#timezone) };
    } catch {
      return undefined;
    }
  }

  get profile(): VoiceProfile {
    return this.#profile;
  }

  pending(): PendingConfirmation | undefined {
    return this.#pending;
  }

  /** Read-only observation for the HTTP conversation gate. */
  hasPendingClarification(now = this.#clock()): boolean {
    return this.#clarification !== undefined && now < this.#clarification.expiresAt;
  }

  /** Uses the same authoritative query path and spoken result as catalogue dispatch. */
  async readOnlyQuery(commandId: string): Promise<VoiceQueryAnswer> {
    const command = COMMAND_BY_ID.get(commandId);
    if (!command || command.profile !== this.#profile || command.kind !== "query") {
      return { status: "unavailable", reason: "Voice query unavailable." };
    }
    const result = await this.#query(command, this.#clock());
    return result.decision === "answered"
      ? { status: "answered", answer: result.answer }
      : { status: "unavailable", reason: result.reason };
  }

  history(): readonly VoiceHistoryEntry[] {
    return [...this.#history];
  }

  /** Switch profile. Invalidates any pending confirmation (R-049-style reset). */
  setProfile(profile: VoiceProfile, now?: number): void {
    this.#profile = profile;
    this.#invalidatePending();
    this.#lastQuoteLabour = undefined;
    void now;
  }

  /** Clear all session state. */
  reset(now?: number): void {
    this.#history.length = 0;
    this.#invalidatePending();
    this.#lastQuoteLabour = undefined;
    void now;
  }

  /** Operator took manual control; any armed confirmation is void. */
  manualOverride(now?: number): void {
    this.#invalidatePending();
    void now;
  }

  /**
   * True when the most recent `handle` call matched a dictation prefix but
   * refused its text as unsafe or malformed. Callers must not hand such a turn
   * to any other responder (for example conversational replies): a refusal
   * stays a plain "not understood".
   */
  lastTurnRejectedDictation(): boolean {
    return this.#lastTurnRejectedDictation;
  }

  /**
   * Consume the armed dictation as if the owner had said "confirm". Used only
   * for the owner-approved direct voice writes (see voiceDirectWrite.ts): the
   * capture is still the exact read-back the session armed, still single-use
   * and still TTL-bound.
   */
  confirmPending(now: number = this.#clock()): VoiceDispatch | Promise<VoiceDispatch> {
    return this.#handleConfirm(now, "confirm");
  }

  async handle(input: VoiceSessionInput): Promise<VoiceDispatch> {
    this.#lastTurnRejectedDictation = false;
    const now = input.now ?? this.#clock();
    const normalized = normalizeUtterance(input.transcript);

    if (!input.isFinal) {
      this.#record(now, normalized, "ignored-interim");
      return { decision: "ignored-interim" };
    }

    const intent = controlIntent(normalized);
    if (intent) {
      const candidates = controlCandidates(this.#profile, intent, input.alternatives);
      // A confirm must be unanimous: any alternative that dictates a write (even
      // the pending one) is a conflicting intent and voids the pending capture.
      if (intent === "confirm") {
        for (const id of dictationAlternativeCandidates(this.#profile, input.alternatives)) {
          if (!candidates.includes(id)) candidates.push(id);
        }
        candidates.sort();
      }
      if (candidates.length > 1) {
        this.#record(now, normalized, "ambiguous");
        this.#invalidatePending();
        return { decision: "ambiguous", candidates };
      }
    } else {
      const topCommand = findVoiceCommand(this.#profile, normalized);
      const controlAlternatives = [
        ...controlAlternativeCandidates(input.alternatives),
        ...dictationAlternativeCandidates(this.#profile, input.alternatives),
      ];
      if (topCommand && controlAlternatives.length > 0) {
        const candidates = Object.freeze([topCommand.id, ...controlAlternatives].sort());
        this.#record(now, normalized, "ambiguous");
        this.#invalidatePending();
        return { decision: "ambiguous", candidates };
      }
    }

    if (intent === "confirm") {
      this.#clarification = undefined;
      return this.#handleConfirm(now, normalized);
    }
    if (intent === "cancel") {
      this.#clarification = undefined;
      return this.#handleCancel(now, normalized);
    }

    const outcome = parseUtterance({
      transcript: input.transcript,
      isFinal: true,
      profile: this.#profile,
      alternatives: input.alternatives,
    });

    switch (outcome.status) {
      case "empty":
        this.#clarification = undefined;
        this.#record(now, normalized, "empty");
        return { decision: "empty" };
      case "no-match":
        return this.#handleNoMatch(now, outcome.normalizedTranscript, input);
      case "ambiguous":
        this.#clarification = undefined;
        this.#record(now, outcome.normalizedTranscript, "ambiguous");
        return { decision: "ambiguous", candidates: outcome.candidates };
      case "recognized":
        return this.#handleRecognized(now, outcome.normalizedTranscript, outcome.command);
      /* c8 ignore next 2 -- a final transcript never yields pending-final */
      default:
        return { decision: "empty" };
    }
  }

  /**
   * The exact parser found no whole-utterance match. When natural-language
   * interpretation is enabled AND the call is wake-authorised, consult the
   * interpreter. A confident proposal is routed into the confirmation path (it
   * arms a single-use pending and returns `awaiting-confirmation`), never
   * dispatched directly; a tie asks for clarification. Otherwise the utterance
   * stays `unrecognized`, exactly as before.
   */
  #handleNoMatch(
    now: number,
    normalizedTranscript: string,
    input: VoiceSessionInput,
  ): VoiceDispatch | Promise<VoiceDispatch> {
    const clarification = this.#clarification;
    if (clarification && now < clarification.expiresAt) {
      // A clarification gets exactly one final follow-up. Consume it before
      // resolving so an unrelated or unsafe reply cannot leave an old choice.
      this.#clarification = undefined;
      if (clarification.profile === this.#profile && input.wakeAuthorized === true) {
        const controls = controlAlternativeCandidates(input.alternatives);
        if (controls.length > 0) {
          this.#record(now, normalizedTranscript, "ambiguous");
          return { decision: "ambiguous", candidates: controls };
        }
        const resolution = resolveClarification({
          reply: input.transcript,
          candidates: clarification.candidates,
          profile: this.#profile,
          isFinal: true,
        });
        if (resolution.status === "cancelled") {
          this.#record(now, normalizedTranscript, "cancel");
          return { decision: "confirmation-not-pending" };
        }
        if (resolution.status === "resolved") {
          // The resolver only compares offered choices. The guarded interpreter
          // must also agree that the reply is a request for this same command,
          // or find no catalog signal (as with a bare ordinal/"send it").
          const selected = COMMAND_BY_ID.get(resolution.commandId);
          const replyAgrees = (transcript: string): boolean => {
            const intent = interpretIntent({ transcript, profile: this.#profile, isFinal: true });
            return (
              (intent.status === "proposed" && intent.commandId === resolution.commandId) ||
              (intent.status === "no-intent" &&
                intent.rationale === "no catalog signal matched in the active profile" &&
                selected !== undefined &&
                isBareClarificationChoice(transcript, selected))
            );
          };
          if (!replyAgrees(input.transcript) || !(input.alternatives ?? []).every(replyAgrees)) {
            this.#record(now, normalizedTranscript, "unrecognized");
            return { decision: "unrecognized", normalizedTranscript };
          }
          const alternativesAgree = (input.alternatives ?? []).every((alternative) => {
            const other = resolveClarification({
              reply: alternative,
              candidates: clarification.candidates,
              profile: this.#profile,
              isFinal: true,
            });
            return other.status === "resolved" && other.commandId === resolution.commandId;
          });
          if (!alternativesAgree) {
            this.#record(now, normalizedTranscript, "ambiguous");
            return { decision: "ambiguous", candidates: clarification.candidates };
          }
          const command = COMMAND_BY_ID.get(resolution.commandId);
          if (
            command &&
            clarification.candidates.includes(command.id) &&
            command.profile === this.#profile
          ) {
            this.#record(now, normalizedTranscript, "clarified", command.id);
            if (isReadOnlyQuery(command)) return this.#dispatch(command, now);
            const expiresAt = now + this.#confirmationTtlMs;
            this.#pending = { command, issuedAt: now, expiresAt };
            return {
              decision: "awaiting-confirmation",
              command,
              expiresAt,
              inferred: true,
              confidence: resolution.confidence,
            };
          }
        }
        this.#record(now, normalizedTranscript, "unrecognized");
        return { decision: "unrecognized", normalizedTranscript };
      }
      this.#record(now, normalizedTranscript, "unrecognized");
      return { decision: "unrecognized", normalizedTranscript };
    }
    // An expired offer has no authority over this turn. Clear it, then parse
    // the current request through the ordinary guarded interpreter below.
    if (clarification) this.#clarification = undefined;
    if (input.wakeAuthorized === true) {
      const labour = this.#handleQuoteLabour(now, normalizedTranscript, input);
      if (labour) return labour;
      // The daily rundown is a read-only query outside the pinned catalog.
      const rundown = matchVoiceRundown(input.transcript, this.#profile);
      if (rundown) return this.#handleRecognized(now, normalizedTranscript, rundown);
      const dictated = this.#handleDictation(now, normalizedTranscript, input);
      if (dictated) return dictated;
    }
    if (this.#interpret && input.wakeAuthorized === true) {
      const intent = interpretIntent({
        transcript: input.transcript,
        profile: this.#profile,
        isFinal: true,
        ...(input.alternatives ? { alternatives: input.alternatives } : {}),
      });
      if (intent.status === "proposed") {
        const command = COMMAND_BY_ID.get(intent.commandId);
        if (command) {
          // A control hypothesis cannot be ignored just because the top
          // hypothesis needed inference instead of an exact catalog match.
          const controlAlternatives = controlAlternativeCandidates(input.alternatives);
          if (controlAlternatives.length > 0) {
            const candidates = Object.freeze([command.id, ...controlAlternatives].sort());
            this.#invalidatePending();
            this.#record(now, normalizedTranscript, "ambiguous");
            return { decision: "ambiguous", candidates };
          }
          // A read-only question is simply answered: asking "shall I?" before
          // reading the owner their own list is the parroting he asked us to
          // remove (24 Nov 2026). Anything with an effect still waits for an
          // explicit confirmation, whatever its own criticality.
          this.#invalidatePending();
          this.#record(now, normalizedTranscript, "interpreted", command.id);
          if (isReadOnlyQuery(command)) return this.#dispatch(command, now);
          const expiresAt = now + this.#confirmationTtlMs;
          this.#pending = { command, issuedAt: now, expiresAt };
          return {
            decision: "awaiting-confirmation",
            command,
            expiresAt,
            inferred: true,
            confidence: intent.confidence,
          };
        }
      } else if (intent.status === "needs-clarification") {
        this.#invalidatePending();
        const candidates = intent.candidates;
        if (
          input.conversationalQuestion === true &&
          candidates.every((id) => {
            const candidate = COMMAND_BY_ID.get(id);
            return candidate !== undefined && isReadOnlyQuery(candidate);
          }) &&
          controlAlternativeCandidates(input.alternatives).length === 0
        ) {
          this.#record(now, normalizedTranscript, "unrecognized");
          return { decision: "unrecognized", normalizedTranscript };
        }
        if (
          candidates.length > 0 &&
          candidates.length <= VOICE_COMMANDS.length &&
          new Set(candidates).size === candidates.length &&
          candidates.every((id) => COMMAND_BY_ID.get(id)?.profile === this.#profile) &&
          controlAlternativeCandidates(input.alternatives).length === 0
        ) {
          this.#clarification = {
            candidates: Object.freeze([...candidates]),
            profile: this.#profile,
            expiresAt: now + this.#confirmationTtlMs,
          };
        }
        this.#record(now, normalizedTranscript, "ambiguous");
        return { decision: "ambiguous", candidates: intent.candidates };
      }
    }
    this.#record(now, normalizedTranscript, "unrecognized");
    return { decision: "unrecognized", normalizedTranscript };
  }

  /**
   * Spoken capture for a safe write ("add a task: order bar oil"). Only runs on
   * wake-authorised final speech. A dictation never dispatches: it always arms
   * the single-use confirmation so the owner hears the captured text first.
   * Any recogniser alternative that is a control phrase or dictates a different
   * command makes the turn ambiguous instead (fail closed).
   */
  #handleDictation(
    now: number,
    normalizedTranscript: string,
    input: VoiceSessionInput,
  ): VoiceDispatch | Promise<VoiceDispatch> | undefined {
    const due = this.#dueContext(now);
    const top = classifyVoiceDictation(input.transcript, this.#profile, due);
    if (top.status === "none") return undefined;
    if (top.status === "rejected") {
      // Unsafe or malformed dictation: fail closed here. It must not arm a
      // pending confirmation and must not fall through to inference.
      this.#invalidatePending();
      if (input.conversationalQuestion === true) {
        this.#record(now, normalizedTranscript, "unrecognized");
        return { decision: "unrecognized", normalizedTranscript };
      }
      this.#lastTurnRejectedDictation = true;
      this.#record(now, normalizedTranscript, "dictation-rejected");
      return { decision: "unrecognized", normalizedTranscript };
    }
    const dictation = top.dictation;
    const topKey = voiceDictationKey(dictation);
    const conflicting = new Set<string>([
      ...controlAlternativeCandidates(input.alternatives),
      ...dictationAlternativeCandidates(this.#profile, input.alternatives, topKey, due),
    ]);
    for (const alternative of input.alternatives ?? []) {
      const normalizedAlternative = normalizeUtterance(alternative);
      if (classifyVoiceDictation(alternative, this.#profile, due).status !== "none") continue;
      const other = findVoiceCommand(this.#profile, normalizedAlternative);
      if (other) conflicting.add(other.id);
    }
    if (conflicting.size > 0) {
      const candidates = Object.freeze([...new Set([dictation.command.id, ...conflicting])].sort());
      this.#invalidatePending();
      this.#record(now, normalizedTranscript, "ambiguous");
      return { decision: "ambiguous", candidates };
    }
    this.#invalidatePending();
    if (voiceCompletionKind(dictation.command) !== undefined) {
      return this.#handleCompletion(now, normalizedTranscript, dictation);
    }
    return this.#arm(now, normalizedTranscript, dictation);
  }

  /**
   * "On quote 1042 allow eight hours at a hundred an hour" and its correction
   * "make that six" (#973). Wake-authorised client speech only. It resolves
   * exactly one open quote, plans the change from the record and arms the
   * read-back; it never saves. Anything unclear (no quote, two quotes, a
   * figure heard two ways, nothing to correct) arms nothing and asks.
   */
  #handleQuoteLabour(
    now: number,
    normalizedTranscript: string,
    input: VoiceSessionInput,
  ): Promise<VoiceDispatch> | undefined {
    if (this.#profile !== "client") return undefined;
    const top = classifyQuoteLabour(input.transcript);
    if (top.status === "none") return undefined;
    const last =
      this.#lastQuoteLabour && now - this.#lastQuoteLabour.at <= QUOTE_LABOUR_CORRECTION_WINDOW_MS
        ? this.#lastQuoteLabour
        : undefined;
    // "make it blue" with no quote change in hand is not ours to answer.
    if (top.status === "unreadable" && top.kind === "correct" && !last) return undefined;
    return this.#resolveQuoteLabour(now, normalizedTranscript, input, top, last);
  }

  async #resolveQuoteLabour(
    now: number,
    normalizedTranscript: string,
    input: VoiceSessionInput,
    top: ReturnType<typeof classifyQuoteLabour>,
    last: LastQuoteLabour | undefined,
  ): Promise<VoiceDispatch> {
    const replaced = this.#pending;
    this.#invalidatePending();
    const ask = (reason: string): VoiceDispatch => {
      this.#invalidatePending();
      this.#record(now, normalizedTranscript, "completion-unresolved", QUOTE_LABOUR_COMMAND_ID);
      return { decision: "completion-unresolved", command: QUOTE_LABOUR_COMMAND, reason };
    };
    if (top.status === "unreadable") return ask("I didn't catch the figure. Say it again?");
    // A figure heard two ways is never guessed between.
    for (const alternative of input.alternatives ?? []) {
      if (!sameQuoteLabourUtterance(classifyQuoteLabour(alternative), top)) {
        return ask("I heard two different versions of that. Say it again?");
      }
    }
    const source = this.#quoteEdits;
    if (!source) return ask(VOICE_QUOTE_EDIT_UNAVAILABLE_REASON);
    let quote;
    let hours: number;
    let rateCents: number;
    let subject: "hours" | "rate";
    if (top.status === "set") {
      let found;
      try {
        found = await source.find(top.reference);
      } catch {
        return ask(VOICE_QUOTE_EDIT_RECORDS_REASON);
      }
      if (found.status !== "found") return ask(found.reason);
      quote = found.quote;
      hours = top.hours;
      rateCents = Math.round(top.rate * 100);
      subject = "hours";
    } else if (top.status === "correct") {
      if (!last) {
        return ask(`Which quote, and is ${top.value} the hours or the rate?`);
      }
      try {
        quote = await source.get(last.quoteId);
      } catch {
        return ask(VOICE_QUOTE_EDIT_RECORDS_REASON);
      }
      if (!quote) return ask("I can't find that quote open any more. Which quote?");
      subject = top.unit ?? last.subject;
      hours = subject === "hours" ? top.value : last.hours;
      rateCents = subject === "rate" ? Math.round(top.value * 100) : last.rateCents;
    } else {
      /* c8 ignore next -- "none" returned before this point */
      return ask("Which quote?");
    }
    const replacing =
      replaced?.command.id === QUOTE_LABOUR_COMMAND_ID &&
      replaced.capture?.targetId === quote.quoteId &&
      replaced.capture.quoteLabour !== undefined &&
      now < replaced.expiresAt
        ? replaced.capture.quoteLabour.amountCents
        : undefined;
    const plan = planQuoteLabour({
      quote,
      hours,
      rateCents,
      ...(replacing === undefined ? {} : { replacingCents: replacing }),
    });
    if (plan.status !== "planned") return ask(plan.reason);
    this.#lastQuoteLabour = { quoteId: quote.quoteId, hours, rateCents, subject, at: now };
    return this.#arm(now, normalizedTranscript, {
      command: QUOTE_LABOUR_COMMAND,
      capture: plan.capture,
    });
  }

  #arm(now: number, normalizedTranscript: string, dictation: VoiceDictation): VoiceDispatch {
    this.#record(now, normalizedTranscript, "dictated", dictation.command.id);
    const expiresAt = now + this.#confirmationTtlMs;
    this.#pending = {
      command: dictation.command,
      issuedAt: now,
      expiresAt,
      capture: dictation.capture,
    };
    return {
      decision: "awaiting-confirmation",
      command: dictation.command,
      expiresAt,
      capture: dictation.capture,
    };
  }

  /**
   * A spoken completion arms only after the reference resolves to exactly one
   * open, completable item. The read-back then names that item's full title,
   * and the capture carries its id from the authoritative record, never from
   * the request.
   */
  async #handleCompletion(
    now: number,
    normalizedTranscript: string,
    dictation: VoiceDictation,
  ): Promise<VoiceDispatch> {
    const kind = voiceCompletionKind(dictation.command) ?? "any";
    const unresolved = (reason: string): VoiceDispatch => {
      this.#record(now, normalizedTranscript, "completion-unresolved", dictation.command.id);
      return { decision: "completion-unresolved", command: dictation.command, reason };
    };
    const unavailable =
      kind === "reminder"
        ? VOICE_REMINDER_CANCEL_UNAVAILABLE_REASON
        : kind === "quote"
          ? VOICE_QUOTE_SEND_UNAVAILABLE_REASON
          : VOICE_COMPLETION_UNAVAILABLE_REASON;
    if (dictation.command.id === RESCHEDULE_REMINDER_COMMAND_ID && !this.#rescheduleReminders) {
      return unresolved(VOICE_RESCHEDULE_DISABLED_REASON);
    }
    if (!this.#completions) return unresolved(unavailable);
    let resolution;
    try {
      resolution = await this.#completions.resolve({ kind, reference: dictation.capture.title });
    } catch {
      return unresolved(unavailable);
    }
    if (resolution.status !== "found") return unresolved(resolution.reason);
    // Anything armed while the records were read is void: this turn replaces it.
    this.#invalidatePending();
    const { target } = resolution;
    if (dictation.command.id === RECORD_QUOTE_OUTCOME_COMMAND_ID) {
      const outcome = dictation.capture.outcome;
      if (target.kind !== "quote" || target.revision === undefined || !outcome) {
        return unresolved(unavailable);
      }
      return this.#arm(now, normalizedTranscript, {
        command: dictation.command,
        capture: Object.freeze({
          title: target.title,
          targetId: target.id,
          targetRevision: target.revision,
          outcome,
        }),
      });
    }
    if (dictation.command.id === MARK_QUOTE_SENT_COMMAND_ID) {
      // Who it went to: as spoken, else the quote's client. Never guessed beyond that.
      const recipient = dictation.capture.recipient ?? target.defaultRecipient;
      if (target.kind !== "quote" || target.revision === undefined || !recipient) {
        return unresolved(
          `Who did quote ${target.title} go to? Say “Nolan, I sent quote ${target.title} to” and their name.`,
        );
      }
      if (dictation.capture.sentAt === undefined) return unresolved(unavailable);
      return this.#arm(now, normalizedTranscript, {
        command: dictation.command,
        capture: Object.freeze({
          title: target.title,
          targetId: target.id,
          targetRevision: target.revision,
          recipient,
          sentAt: dictation.capture.sentAt,
        }),
      });
    }
    // A command that names its operation is armed as dictated; only a
    // kind-less "tick off X" takes its operation from the resolved item.
    const command =
      dictation.command.proposes !== undefined
        ? dictation.command
        : target.kind === "task"
          ? COMPLETE_TASK_COMMAND
          : COMPLETE_ERRAND_COMMAND;
    // A reschedule keeps the new due value exactly as it was heard and read back.
    const { dueRaw, dueAt, dueTimezone } = dictation.capture;
    const due =
      command.id === RESCHEDULE_REMINDER_COMMAND_ID && dueRaw !== undefined
        ? {
            dueRaw,
            ...(dueAt === undefined || dueTimezone === undefined ? {} : { dueAt, dueTimezone }),
          }
        : {};
    return this.#arm(now, normalizedTranscript, {
      command,
      capture: Object.freeze({ title: target.title, targetId: target.id, ...due }),
    });
  }

  #handleRecognized(
    now: number,
    normalizedTranscript: string,
    command: VoiceCommand,
  ): VoiceDispatch | Promise<VoiceDispatch> {
    // A newly accepted command replaces the previous intent. In particular,
    // a routine stop must never leave an earlier start armed for a later confirm.
    this.#invalidatePending();
    this.#record(now, normalizedTranscript, "recognized", command.id);
    if (command.requiresSpokenConfirmation) {
      const expiresAt = now + this.#confirmationTtlMs;
      this.#pending = { command, issuedAt: now, expiresAt };
      return { decision: "awaiting-confirmation", command, expiresAt };
    }
    return this.#dispatch(command, now);
  }

  #handleConfirm(now: number, normalized: string): VoiceDispatch | Promise<VoiceDispatch> {
    this.#record(now, normalized, "confirm");
    const pending = this.#pending;
    if (!pending) return { decision: "confirmation-not-pending" };
    // Consume single-use so a replayed confirm cannot act twice.
    this.#pending = undefined;
    if (now >= pending.expiresAt) {
      return { decision: "confirmation-expired", command: pending.command };
    }
    if (pending.capture && pending.command.kind === "propose") {
      // A dictated capture is the exact text the owner just heard read back.
      return { decision: "proposed", command: pending.command, capture: pending.capture };
    }
    return this.#dispatch(pending.command, now);
  }

  #handleCancel(now: number, normalized: string): VoiceDispatch {
    this.#record(now, normalized, "cancel");
    const pending = this.#pending;
    if (!pending) return { decision: "confirmation-not-pending" };
    this.#pending = undefined;
    // A cancelled quote change was never made, so there is nothing to correct.
    if (pending.command.id === QUOTE_LABOUR_COMMAND_ID) this.#lastQuoteLabour = undefined;
    return { decision: "cancelled", command: pending.command };
  }

  async #dispatch(command: VoiceCommand, now: number): Promise<VoiceDispatch> {
    switch (command.kind) {
      case "query":
        return this.#query(command, now);
      case "propose":
        return { decision: "proposed", command };
      case "actuate":
        return this.#actuate(command);
    }
  }

  async #query(
    command: VoiceCommand,
    now: number,
  ): Promise<Extract<VoiceDispatch, { decision: "answered" | "query-unavailable" }>> {
    if (!this.#queries) {
      return {
        decision: "query-unavailable",
        command,
        reason: "No read-only query provider is connected for this voice command.",
      };
    }
    let result;
    try {
      result = await this.#queries.answer({ commandId: command.id, now });
    } catch {
      return {
        decision: "query-unavailable",
        command,
        reason: "The voice query provider failed before returning an authoritative answer.",
      };
    }
    if (result.status === "unavailable") {
      return { decision: "query-unavailable", command, reason: result.reason };
    }
    const answer = result.answer.trim();
    if (answer.length === 0) {
      return {
        decision: "query-unavailable",
        command,
        reason: "The voice query provider returned an empty answer.",
      };
    }
    return { decision: "answered", command, answer };
  }

  async #actuate(command: VoiceCommand): Promise<VoiceDispatch> {
    const target = command.actuationTarget;
    /* c8 ignore next 3 -- catalog invariant guarantees a target on actuate */
    if (!target) {
      return {
        decision: "actuation-failed",
        command,
        target: command.id,
        reason: "No actuation target bound.",
      };
    }
    if (this.#provider.statusOf(target) !== "available") {
      return {
        decision: "actuation-unavailable",
        command,
        target,
        reason: "Hardware is unavailable; the command failed closed.",
      };
    }
    const result = await this.#provider.actuate({ target, commandId: command.id });
    switch (result.status) {
      case "actuated":
        return { decision: "actuated", command, target };
      case "unavailable":
        return { decision: "actuation-unavailable", command, target, reason: result.reason };
      case "failed":
        return { decision: "actuation-failed", command, target, reason: result.reason };
    }
  }

  #invalidatePending(): void {
    this.#pending = undefined;
    this.#clarification = undefined;
  }

  #record(at: number, normalizedTranscript: string, outcome: string, commandId?: string): void {
    this.#history.push(
      commandId
        ? { at, normalizedTranscript, outcome, commandId }
        : { at, normalizedTranscript, outcome },
    );
    if (this.#history.length > this.#historyLimit) {
      this.#history.splice(0, this.#history.length - this.#historyLimit);
    }
  }
}
