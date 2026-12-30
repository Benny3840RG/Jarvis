import { VOICE_COMMANDS, type VoiceCommand, type VoiceProfile } from "./voiceCommands.js";
import { proposalUtterance, type VoiceProposal } from "./voiceProposal.js";
import type { VoiceMemory, VoiceMemoryChange, VoiceMemoryTurn } from "./voiceMemory.js";
import type { VoiceQueryAnswer } from "./voiceQuery.js";
import type { VoiceDispatch, VoiceSession } from "./voiceSession.js";

export type ConversationReason =
  | "provider-error"
  /** The Anthropic account has no credit left. Trying again cannot help until the owner tops it up. */
  | "out-of-credit"
  | "refused"
  | "rate-limited"
  | "too-long"
  | "reply-too-long"
  | "unavailable"
  | "timeout"
  | "tool-limit"
  | "ungrounded"
  /** Heard without his name, and the model judged it was not meant for him. */
  | "not-addressed";

// Keep the wire response stable. Only fixed causes and validated HTTP codes
// belong in the service journal. SDK messages and headers may contain private data.
export function providerFailure(
  cause:
    | "prepare"
    | "request"
    | "response"
    | "tool"
    | "connection"
    | "http"
    | "truncated"
    | "empty-answer"
    | "unexpected-stop"
    | "invalid-proposal"
    | "invalid-tool"
    | "conversation",
  status?: number,
) {
  const code =
    typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599
      ? ` status=${status}`
      : "";
  try {
    console.warn(`[VoiceReply] provider-error cause=${cause}${code}`);
  } catch {
    // A broken diagnostic sink must not change the result or trigger a retry.
  }
  return { status: "unavailable", reason: "provider-error" } as const;
}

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
  /** The owner clock, so "tomorrow" and "this week" mean something. */
  clock?: Readonly<{ now: number; timezone: string }>;
  /** Picked up while listening, without his name in it. */
  overheard?: boolean;
  /** A written message: the answer is read on a phone, not spoken. */
  text?: boolean;
  /** What NOLAN already knows about Benny, and the only two ways to change it. */
  memory?: VoiceMemoryTurn;
  /** Lookups and memory changes already made in this conversation; the history holds words only. */
  done?: readonly string[];
  query: (commandId: string) => Promise<VoiceQueryAnswer>;
  /** Count a malformed provider tool request (no read is made) toward attempt precedence. */
  rejectMalformedRequest: () => void;
  reserveNextCall: () => boolean;
  /** The reply text so far, whenever it grows; it starts again after a tool. Absent: no streaming. */
  onText?: (textSoFar: string) => void;
  /** A web search has started, so the answer will take a few seconds. */
  onSearch?: () => void;
  signal?: AbortSignal;
}>;

export interface VoiceConversationReasoner {
  reply(input: ConversationReasonerInput): Promise<ReasonerResult>;
}

type SessionContext = {
  profile: VoiceProfile;
  messages: ConversationMessage[];
  done: string[];
  active: boolean;
  controller?: AbortController;
};

export type VoiceConversationOptions = Readonly<{
  reasoner: VoiceConversationReasoner;
  memory?: VoiceMemory;
  maxCallsPerHour?: number;
  maxUtteranceLength?: number;
  maxReplyLength?: number;
  historyLimit?: number;
  clock?: () => number;
}>;

/** Advisory, read-only conversation attached to existing voice sessions. */
export class VoiceConversationService {
  readonly #reasoner: VoiceConversationReasoner;
  readonly #memory: VoiceMemory | undefined;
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
    this.#memory = options.memory;
    this.#maxCallsPerHour = options.maxCallsPerHour ?? 120;
    this.#maxUtteranceLength = options.maxUtteranceLength ?? 500;
    this.#maxReplyLength = options.maxReplyLength ?? 900;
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
    overheard?: boolean;
    text?: boolean;
    /** Receives the reply in speakable pieces as it is written. */
    onSay?: (text: string) => void;
  }): Promise<ConversationResult> {
    const { session, transcript } = input;
    const maxReplyLength = input.text ? TEXT_REPLY_LENGTH : this.#maxReplyLength;
    if (transcript.length > (input.text ? TEXT_MESSAGE_LENGTH : this.#maxUtteranceLength)) {
      return { status: "unavailable", reason: "too-long" };
    }
    let context = this.#contexts.get(session);
    if (!context || context.profile !== session.profile) {
      if (context) this.clear(session);
      context = { profile: session.profile, messages: [], done: [], active: true };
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
    // Every query attempt this turn: a proposal may never ride along with one.
    const attempts: VoiceQueryAnswer[] = [];
    const earlier = [...activeContext.done];
    const record = (note: string) => {
      activeContext.done.push(note);
      activeContext.done.splice(0, Math.max(0, activeContext.done.length - this.#historyLimit));
    };
    const clock = session.spokenDueContext();
    const speaker = input.onSay ? new ReplySpeaker(input.onSay, maxReplyLength) : undefined;
    let result: ReasonerResult;
    try {
      const memory = await this.#memory?.turn(stillLive);
      const noted = async (change: Promise<VoiceMemoryChange>, note: string) => {
        const outcome = await change;
        if (outcome.ok) record(`${note} (${outcome.message})`);
        return outcome;
      };
      result = await this.#reasoner.reply({
        transcript,
        profile: session.profile,
        catalog,
        history: [...context.messages],
        done: earlier,
        ...(input.overheard ? { overheard: true } : {}),
        ...(input.text ? { text: true } : {}),
        ...(clock ? { clock } : {}),
        ...(memory
          ? {
              memory: {
                items: memory.items,
                remember: (topic: string, fact: string) =>
                  noted(memory.remember(topic, fact), `remembered "${topic}: ${fact}"`),
                forget: (topic: string) => noted(memory.forget(topic), `forgot "${topic}"`),
              },
            }
          : {}),
        query: async (commandId) => {
          let answer: VoiceQueryAnswer;
          if (!stillLive()) {
            answer = { status: "unavailable", reason: "Voice session unavailable." };
          } else if (!allowed.has(commandId)) {
            answer = { status: "unavailable", reason: "Voice query unavailable." };
          } else {
            answer = await session.readOnlyQuery(commandId);
            if (answer.status === "answered") record(`checked ${commandId}`);
          }
          attempts.push(answer);
          return answer;
        },
        rejectMalformedRequest: () => {
          attempts.push({ status: "unavailable", reason: "Malformed tool request." });
        },
        reserveNextCall: () => stillLive() && this.#reserveCall(),
        ...(speaker
          ? {
              onText: (textSoFar: string) => {
                if (stillLive()) speaker.text(textSoFar);
              },
              onSearch: () => {
                record("searched the web");
                if (stillLive()) speaker.search();
              },
            }
          : {}),
        signal,
      });
    } catch {
      result = providerFailure("conversation");
    } finally {
      if (activeContext.controller === controller) activeContext.controller = undefined;
    }
    if (result.status === "unavailable" && result.reason === "rate-limited") {
      this.#lastRateLimitedAt = this.#clock();
    }
    if (!stillLive()) return { status: "unavailable", reason: "unavailable" };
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
    if (input.overheard && result.reply.trim().startsWith(NOT_FOR_ME))
      return { status: "unavailable", reason: "not-addressed" };
    const decision = speechDecision(result.reply, maxReplyLength);
    if (decision.status !== "answered") return decision;
    const reply = decision.reply;
    speaker?.finish(reply);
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

/**
 * The speech boundary. NOLAN speaks the model's own answer (owner decision,
 * 25 Dec 2026). The limit matches what the voice service reads in one go; a
 * reply that overruns it ends at its last complete sentence, never mid-thought.
 */
export function speechDecision(reply: string, maxReplyLength: number): ConversationResult {
  const text = reply.trim();
  if (!text) return providerFailure("empty-answer");
  if (text.length <= maxReplyLength) return { status: "answered", reply: text };
  const whole = /^[\s\S]*[.!?](?=\s)/.exec(text.slice(0, maxReplyLength + 1))?.[0];
  return whole
    ? { status: "answered", reply: whole }
    : { status: "unavailable", reason: "reply-too-long" };
}

/**
 * True for speech that asks something ("which quotes are still waiting?").
 * Requests phrased as questions ("can you add…") are deliberately excluded, so
 * they keep going through the guarded command grammar.
 */
export function isSpokenQuestion(transcript: string): boolean {
  return /^(?:(?:and|so|but|ok|okay|hey|well)[\s,]+)*(?:who|what|when|where|why|how|which|whose|is|are|was|were|do|does|did|has|have|should)(?:['’]?s|['’]?re|['’]?d)?\b/i.test(
    transcript.trim(),
  );
}

/** Written messages have more room than speech; Telegram itself stops at 4096. */
const TEXT_MESSAGE_LENGTH = 2000;
const TEXT_REPLY_LENGTH = 3500;

/** The whole reply to overheard speech that was not for him. Never spoken. */
export const NOT_FOR_ME = "[not for me]";

/** Said once when a web search starts, so the owner is not left in silence. */
export const SEARCHING_LINE = "Let me look that up.";
/** The first piece goes as soon as it is worth saying; later ones are grouped so speech flows. */
const FIRST_PIECE_CHARS = 30;
const NEXT_PIECE_CHARS = 160;

/**
 * Turns a reply being written into pieces to speak. A piece always ends at a
 * sentence, and is only released once the model has carried on past it: a lone
 * line before a tool call ("Adding that now.") is therefore never spoken.
 */
export class ReplySpeaker {
  #said = "";
  #started = false;

  constructor(
    private readonly say: (text: string) => void,
    private readonly maxLength: number,
  ) {}

  #emit(text: string): void {
    this.#started = true;
    this.say(text.trim());
  }

  search(): void {
    if (!this.#started) this.#emit(SEARCHING_LINE);
  }

  text(textSoFar: string): void {
    const text = textSoFar.trimStart();
    if (!text.startsWith(this.#said)) this.#said = "";
    const piece = /^[\s\S]*[.!?]\s+(?=\S)/.exec(text.slice(this.#said.length))?.[0];
    if (!piece || piece.length < (this.#said ? NEXT_PIECE_CHARS : FIRST_PIECE_CHARS)) return;
    if (this.#said.length + piece.trimEnd().length > this.maxLength) return;
    this.#said += piece;
    this.#emit(piece);
  }

  /** Say whatever is left. Does nothing if no piece was spoken: the caller speaks it whole. */
  finish(reply: string): void {
    if (!this.#started) return;
    const said = this.#said.trimEnd();
    const rest = reply.startsWith(said) ? reply.slice(said.length) : reply;
    if (rest.trim()) this.#emit(rest);
  }
}
