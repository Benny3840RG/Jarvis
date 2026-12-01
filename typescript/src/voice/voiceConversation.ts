import { VOICE_COMMANDS, type VoiceCommand, type VoiceProfile } from "./voiceCommands.js";
import { proposalUtterance, type VoiceProposal } from "./voiceProposal.js";
import type { VoiceQueryAnswer } from "./voiceQuery.js";
import type { VoiceDispatch, VoiceSession } from "./voiceSession.js";

export type ConversationReason =
  | "provider-error"
  | "refused"
  | "rate-limited"
  | "too-long"
  | "reply-too-long"
  | "unavailable"
  | "timeout"
  | "tool-limit"
  | "ungrounded";

export type ConversationResult =
  | Readonly<{ status: "answered"; reply: string }>
  | Readonly<{ status: "unavailable"; reason: ConversationReason }>
  /**
   * The model proposed one change. `utterance` is the canonical dictation
   * sentence built from it by NOLAN (never model prose); the caller runs it
   * through the session so it is read back and needs "Nolan confirm".
   */
  | Readonly<{ status: "proposed"; utterance: string }>;

/** What a reasoner returns: a proposal is still structured; the service builds the sentence. */
export type ReasonerResult =
  | Exclude<ConversationResult, { status: "proposed" }>
  | Readonly<{ status: "proposed"; proposal: VoiceProposal }>;

/**
 * Run a proposal's canonical sentence through the session as a woken final
 * dictation. Only a read-back (`awaiting-confirmation`) or an honest
 * `completion-unresolved` is accepted; anything else means the proposal was
 * not usable, and nothing is armed. Shared by the HTTP gate and the
 * provider-independent evaluation so both judge proposals identically.
 */
export async function dispatchConversationProposal(
  session: VoiceSession,
  utterance: string,
): Promise<VoiceDispatch | undefined> {
  const dispatch = await session.handle({
    transcript: utterance,
    isFinal: true,
    wakeAuthorized: true,
  });
  return dispatch.decision === "awaiting-confirmation" ||
    dispatch.decision === "completion-unresolved"
    ? dispatch
    : undefined;
}

export type ConversationMessage = Readonly<{ role: "user" | "assistant"; content: string }>;

export type ConversationReasonerInput = Readonly<{
  transcript: string;
  profile: VoiceProfile;
  catalog: readonly VoiceCommand[];
  history: readonly ConversationMessage[];
  query: (commandId: string) => Promise<VoiceQueryAnswer>;
  /** Count a malformed provider tool request (no read is made) toward attempt precedence. */
  rejectMalformedRequest: () => void;
  reserveNextCall: () => boolean;
  signal?: AbortSignal;
}>;

export interface VoiceConversationReasoner {
  reply(input: ConversationReasonerInput): Promise<ReasonerResult>;
}

type SessionContext = {
  profile: VoiceProfile;
  messages: ConversationMessage[];
  active: boolean;
  controller?: AbortController;
};

export type VoiceConversationOptions = Readonly<{
  reasoner: VoiceConversationReasoner;
  maxCallsPerHour?: number;
  maxUtteranceLength?: number;
  maxReplyLength?: number;
  historyLimit?: number;
  clock?: () => number;
}>;

/** Advisory, read-only conversation attached to existing voice sessions. */
export class VoiceConversationService {
  readonly #reasoner: VoiceConversationReasoner;
  readonly #maxCallsPerHour: number;
  readonly #maxUtteranceLength: number;
  readonly #maxReplyLength: number;
  readonly #historyLimit: number;
  readonly #clock: () => number;
  readonly #calls: number[] = [];
  #lastRateLimitedAt: number | null = null;
  readonly #contexts = new WeakMap<VoiceSession, SessionContext>();

  constructor(options: VoiceConversationOptions) {
    this.#reasoner = options.reasoner;
    this.#maxCallsPerHour = options.maxCallsPerHour ?? 120;
    this.#maxUtteranceLength = options.maxUtteranceLength ?? 500;
    this.#maxReplyLength = options.maxReplyLength ?? 600;
    this.#historyLimit = options.historyLimit ?? 12;
    this.#clock = options.clock ?? Date.now;
  }

  history(session: VoiceSession): readonly ConversationMessage[] {
    return [...(this.#contexts.get(session)?.messages ?? [])];
  }

  /** Abandon any in-flight reply for this session without dropping its history. */
  interrupt(session: VoiceSession): void {
    const context = this.#contexts.get(session);
    context?.controller?.abort();
    if (context) context.controller = undefined;
  }

  clear(session: VoiceSession): void {
    const context = this.#contexts.get(session);
    if (context) {
      context.active = false;
      context.controller?.abort();
    }
    this.#contexts.delete(session);
  }

  async respond(input: {
    session: VoiceSession;
    transcript: string;
    signal?: AbortSignal;
    live?: () => boolean;
  }): Promise<ConversationResult> {
    const { session, transcript } = input;
    if (transcript.length > this.#maxUtteranceLength) {
      return { status: "unavailable", reason: "too-long" };
    }
    let context = this.#contexts.get(session);
    if (!context || context.profile !== session.profile) {
      if (context) this.clear(session);
      context = { profile: session.profile, messages: [], active: true };
      this.#contexts.set(session, context);
    }
    if (context.controller) return { status: "unavailable", reason: "rate-limited" };
    if (input.signal?.aborted) return { status: "unavailable", reason: "unavailable" };
    if (!this.#reserveCall()) {
      this.#lastRateLimitedAt = this.#clock();
      return { status: "unavailable", reason: "rate-limited" };
    }
    const activeContext = context;
    const controller = new AbortController();
    activeContext.controller = controller;
    const signal = input.signal
      ? AbortSignal.any([input.signal, controller.signal])
      : controller.signal;
    const catalog = VOICE_COMMANDS.filter((command) => command.profile === session.profile);
    const allowed = new Set(catalog.filter((command) => command.kind === "query").map((c) => c.id));
    const stillLive = () =>
      !signal.aborted &&
      activeContext.active &&
      this.#contexts.get(session) === activeContext &&
      session.profile === activeContext.profile &&
      input.live?.() !== false;
    // Every query attempt this turn and its outcome. Only a lone successful one can supply speech.
    const attempts: VoiceQueryAnswer[] = [];
    let result: ReasonerResult;
    try {
      result = await this.#reasoner.reply({
        transcript,
        profile: session.profile,
        catalog,
        history: [...context.messages],
        query: async (commandId) => {
          let answer: VoiceQueryAnswer;
          if (!stillLive()) {
            answer = { status: "unavailable", reason: "Voice session unavailable." };
          } else if (!allowed.has(commandId)) {
            answer = { status: "unavailable", reason: "Voice query unavailable." };
          } else {
            answer = await session.readOnlyQuery(commandId);
          }
          attempts.push(answer);
          return answer;
        },
        rejectMalformedRequest: () => {
          attempts.push({ status: "unavailable", reason: "Malformed tool request." });
        },
        reserveNextCall: () => stillLive() && this.#reserveCall(),
        signal,
      });
    } catch {
      result = { status: "unavailable", reason: "provider-error" };
    } finally {
      if (activeContext.controller === controller) activeContext.controller = undefined;
    }
    if (result.status === "unavailable" && result.reason === "rate-limited") {
      this.#lastRateLimitedAt = this.#clock();
    }
    if (!stillLive()) return { status: "unavailable", reason: "unavailable" };
    // Attempt count outranks every reasoner outcome (provider-error, unavailable, order).
    if (attempts.length > 1) return { status: "unavailable", reason: "tool-limit" };
    if (result.status === "proposed") {
      // A proposal must be the turn's only tool use: no query may ride along.
      if (attempts.length > 0) return { status: "unavailable", reason: "tool-limit" };
      const due = session.spokenDueContext();
      const utterance = due ? proposalUtterance(result.proposal, due) : undefined;
      if (!utterance) return { status: "unavailable", reason: "ungrounded" };
      activeContext.messages.push(
        { role: "user", content: transcript },
        { role: "assistant", content: `Proposed for confirmation: ${utterance}` },
      );
      activeContext.messages.splice(
        0,
        Math.max(0, activeContext.messages.length - this.#historyLimit),
      );
      return { status: "proposed", utterance };
    }
    if (result.status !== "answered") return result;
    const decision = speechDecision(attempts, this.#maxReplyLength);
    if (decision.status !== "answered") return decision;
    const reply = decision.reply;
    activeContext.messages.push(
      { role: "user", content: transcript },
      { role: "assistant", content: reply },
    );
    activeContext.messages.splice(
      0,
      Math.max(0, activeContext.messages.length - this.#historyLimit),
    );
    return decision;
  }

  /**
   * Voice-brain call budget for Settings → Limits: calls in the last hour, the
   * hourly cap, and when a turn was last refused for rate (the local budget or
   * the provider's own 429). Process-local, like the budget itself.
   */
  usage(): { used: number; limit: number; windowMs: number; lastRateLimitedAt: number | null } {
    const now = this.#clock();
    while (this.#calls.length && this.#calls[0]! <= now - 3_600_000) this.#calls.shift();
    return {
      used: this.#calls.length,
      limit: this.#maxCallsPerHour,
      windowMs: 3_600_000,
      lastRateLimitedAt: this.#lastRateLimitedAt,
    };
  }

  #reserveCall(): boolean {
    const now = this.#clock();
    while (this.#calls.length && this.#calls[0]! <= now - 3_600_000) this.#calls.shift();
    if (this.#calls.length >= this.#maxCallsPerHour) return false;
    this.#calls.push(now);
    return true;
  }
}

/** Fixed reply when no authoritative query was made; the model's own text is never spoken. */
export const NOT_DONE_REPLY =
  "Sorry, I can't help with that one yet, so I haven't done anything. You can ask what's on today, or tell me something to add.";

/**
 * The whole speech boundary. Model text is never spoken; it only chooses read-only queries.
 *
 * - No query attempted: the fixed NOT_DONE_REPLY.
 * - More than one attempt (the sequence is ambiguous): unavailable, `tool-limit`.
 * - The single attempt was unavailable or refused: unavailable, `unavailable`.
 * - One successful query: its exact answer, or unavailable `reply-too-long` when it exceeds
 *   `maxReplyLength`. An authoritative answer is never truncated or reworded.
 */
export function speechDecision(
  attempts: readonly VoiceQueryAnswer[],
  maxReplyLength: number,
): ConversationResult {
  if (attempts.length === 0) return { status: "answered", reply: NOT_DONE_REPLY };
  if (attempts.length > 1) return { status: "unavailable", reason: "tool-limit" };
  const only = attempts[0]!;
  if (only.status !== "answered") return { status: "unavailable", reason: "unavailable" };
  if (only.answer.length === 0) return { status: "unavailable", reason: "unavailable" };
  if (only.answer.length > maxReplyLength) {
    return { status: "unavailable", reason: "reply-too-long" };
  }
  return { status: "answered", reply: only.answer };
}
