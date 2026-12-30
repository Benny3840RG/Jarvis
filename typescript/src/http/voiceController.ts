import { PassThrough } from "node:stream";

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Optional,
  Param,
  Post,
  Req,
  Res,
  type OnModuleDestroy,
  Logger,
  StreamableFile,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";

import type { ToolActionService } from "../actions/toolActions.js";
import { resolveReminderTimezone } from "../reminders/due.js";
import { VOICE_COMMANDS, VOICE_PROFILES, type VoiceCommand } from "../voice/voiceCommands.js";
import {
  isSafeVoiceWrite,
  stageVoiceSafeWrite,
  voiceUtteranceForSession,
} from "../voice/voiceSafeWrite.js";
import { isVoiceConfirmPhrase, type VoiceDispatch } from "../voice/voiceSession.js";
import type { VoiceSessionRegistry } from "../voice/voiceSessionRegistry.js";
import { smallTalkReply } from "../voice/voiceSmallTalk.js";
import {
  dispatchConversationProposal,
  type VoiceConversationService,
  isSpokenQuestion,
} from "../voice/voiceConversation.js";
import {
  isConfirmedVoiceWrite,
  isDirectVoiceWrite,
  isVoiceUndoPhrase,
  type VoiceDirectWriter,
} from "../voice/voiceDirectWrite.js";
import type { VoiceWriteTarget } from "../voice/voiceWriteTarget.js";
import { LocalLoopbackRoute } from "./localLoopbackRoute.js";
import type { WorkbenchService } from "../workbench/workbenchService.js";
import { JarvisProblem } from "./problemDetails.js";
import {
  parseCreateVoiceSession,
  parseSwitchVoiceProfile,
  parseVoiceUtterance,
} from "./voiceRequest.js";
import {
  HTTP_TOOL_ACTIONS,
  HTTP_VOICE_CONVERSATION,
  HTTP_VOICE_DIRECT_WRITER,
  HTTP_WORKBENCH,
  HTTP_VOICE_REGISTRY,
  HTTP_VOICE_WRITE_TARGET,
} from "./tokens.js";

const VOICE_QUOTE_NEEDS_NAME_REASON =
  "I only change a quote when you use my name. Say “Nolan, yes” to save it, or “Nolan cancel”.";
const VOICE_QUOTE_EDIT_UNSAVED_PREFIX = "Nothing was saved:";

function invalid(detail: string): JarvisProblem {
  return new JarvisProblem(
    HttpStatus.UNPROCESSABLE_ENTITY,
    "invalid-voice-request",
    "Invalid Voice Request",
    detail,
  );
}

function sessionNotFound(): JarvisProblem {
  return new JarvisProblem(
    HttpStatus.NOT_FOUND,
    "voice-session-not-found",
    "Voice Session Not Found",
    "The voice session does not exist or has expired.",
  );
}

/**
 * The authenticated voice boundary (#567). Every route sits behind the global
 * service-token guard. The controller is stateless; the session registry owns
 * the confirmation lifecycle so a client cannot forge or replay a confirmation.
 *
 * A safe write (`tasks/create`, `reminders/create`) may call `ToolActionService.stage`
 * on the existing service. Voice never approves or executes. Consequential
 * proposals stay intent-only. Approval stays on the existing tool-action route,
 * which alone holds the owner approval token.
 *
 * Exception (owner decision, 24 Nov 2026): with a direct writer configured, a
 * wake-authorised, exactly matched dictation that adds a task, reminder or
 * errand, or marks a task or errand done, is saved at once on the voice
 * project and can be reversed with "Nolan undo". Inferred (natural-language)
 * commands, explicit request targets and every other write still stage.
 */
/** The server clock in the owner's timezone, or undefined when none is configured. */
function ownerClock(): { now: number; timezone: string } | undefined {
  try {
    return { now: Date.now(), timezone: resolveReminderTimezone() };
  } catch {
    return undefined;
  }
}

/** One JSON object per line: any number of `{ say }`, then `{ result }` with the usual response. */
const SPOKEN_STREAM_TYPE = "application/x-ndjson";

/** A plain yes or no, said on its own. */
function plainAnswer(transcript: string): "confirm" | "cancel" | undefined {
  const words = transcript
    .toLowerCase()
    .replace(/[^a-z\s]/g, "")
    .trim();
  if (
    /^(?:yes|yeah|yep|yup|sure|go ahead|do it|yes please)(?: (?:mate|nolan|please))?$/.test(words)
  )
    return "confirm";
  if (/^(?:no|nah|nope|dont|leave it|never ?mind)(?: (?:mate|nolan|thanks))?$/.test(words))
    return "cancel";
  return undefined;
}

function acceptsSpokenStream(request: FastifyRequest): boolean {
  return request.headers.accept?.includes(SPOKEN_STREAM_TYPE) === true;
}

@Controller("api/v1/voice")
@LocalLoopbackRoute()
export class VoiceController implements OnModuleDestroy {
  private readonly logger = new Logger(VoiceController.name);

  constructor(
    @Inject(HTTP_VOICE_REGISTRY) private readonly registry: VoiceSessionRegistry,
    @Optional()
    @Inject(HTTP_TOOL_ACTIONS)
    private readonly toolActions?: ToolActionService | null,
    @Optional()
    @Inject(HTTP_VOICE_CONVERSATION)
    private readonly conversation?: VoiceConversationService | null,
    @Optional()
    @Inject(HTTP_VOICE_WRITE_TARGET)
    private readonly voiceTarget?: VoiceWriteTarget | null,
    @Optional()
    @Inject(HTTP_VOICE_DIRECT_WRITER)
    private readonly directWriter?: VoiceDirectWriter | null,
    @Optional()
    @Inject(HTTP_WORKBENCH)
    private readonly workbench?: WorkbenchService | null,
  ) {
    if (this.conversation) this.registry.onRemove((session) => this.conversation?.clear(session));
  }

  /** App close releases the sweep timer and drops live sessions (and their history). */
  onModuleDestroy(): void {
    this.registry.dispose();
  }

  @Get("catalog")
  catalog() {
    return { profiles: [...VOICE_PROFILES], commands: VOICE_COMMANDS };
  }

  @Post("sessions")
  @HttpCode(HttpStatus.CREATED)
  createSession(@Body() body: unknown) {
    let parsed;
    try {
      parsed = parseCreateVoiceSession(body);
    } catch (error: unknown) {
      throw invalid(error instanceof Error ? error.message : "Invalid voice session request.");
    }
    const created = this.registry.create(parsed.profile);
    return { sessionId: created.id, profile: created.profile, expiresAt: created.expiresAt };
  }

  @Delete("sessions/:sessionId")
  endSession(@Param("sessionId") sessionId: string) {
    if (!this.registry.end(sessionId)) throw sessionNotFound();
    return { sessionId, ended: true as const };
  }

  @Post("sessions/:sessionId/utterances")
  @HttpCode(HttpStatus.OK)
  async dispatch(
    @Param("sessionId") sessionId: string,
    @Body() body: unknown,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    let parsed;
    try {
      parsed = parseVoiceUtterance(body);
    } catch (error: unknown) {
      throw invalid(error instanceof Error ? error.message : "Invalid voice utterance.");
    }
    const session = this.registry.get(sessionId);
    if (!session) throw sessionNotFound();
    // A later final utterance supersedes any conversation still in flight on this session.
    if (parsed.isFinal) this.conversation?.interrupt(session);
    if (parsed.addressed === "text" && session.profile === "client") {
      return this.answerText(session, sessionId, parsed, request, reply);
    }
    const hadPending = session.pending() !== undefined || session.hasPendingClarification();
    const heard = voiceUtteranceForSession({
      ...parsed,
      greeting: session.profile === "client",
    });
    // Without the exact wake word, the page may say why the words were still for NOLAN. That
    // counts on the client profile only: equipment profiles always need the wake word itself.
    const addressed =
      !heard.wakeAuthorized && session.profile === "client" && heard.transcript.trim()
        ? parsed.addressed
        : undefined;
    const prepared = addressed ? { ...heard, wakeAuthorized: true } : heard;
    // "Do you want me to…?" "Yeah." Only while a read-back is waiting for its answer.
    const answer =
      parsed.isFinal && session.profile === "client" && prepared.wakeAuthorized && session.pending()
        ? plainAnswer(prepared.transcript)
        : undefined;
    // Quote money (#973): the read-back is only saved on a yes known to be for NOLAN.
    const pendingQuote = session.pending();
    const confirmsQuote =
      parsed.isFinal &&
      pendingQuote !== undefined &&
      isConfirmedVoiceWrite(pendingQuote.command) &&
      (answer === "confirm" || isVoiceConfirmPhrase(prepared.transcript));
    if (confirmsQuote && addressed === "open-mic") {
      // Anyone near the microphone can say "yeah". The read-back stays armed for Benny.
      return {
        dispatch: {
          decision: "completion-unresolved" as const,
          command: pendingQuote.command,
          reason: VOICE_QUOTE_NEEDS_NAME_REASON,
        },
        pending: pendingQuote,
      };
    }
    if (answer) {
      prepared.transcript = answer;
      // A yes that may have been a no, or another figure, must not save a price.
      if (confirmsQuote && prepared.alternatives) {
        prepared.alternatives = prepared.alternatives.map((other) => plainAnswer(other) ?? other);
      } else {
        delete prepared.alternatives;
      }
    }
    if (
      this.directWriter &&
      parsed.isFinal &&
      prepared.wakeAuthorized &&
      !hadPending &&
      isVoiceUndoPhrase(prepared.transcript)
    ) {
      const undone = await this.directWriter.undo(session);
      const undoneQuote = undone.status === "undone" ? undone.capture : undefined;
      if (this.workbench && undoneQuote?.targetId && undoneQuote.quoteLabour) {
        await this.workbench
          .recordQuoteUndo(undoneQuote.targetId, undoneQuote.quoteLabour.readBack)
          .catch(() => undefined);
      }
      return {
        dispatch:
          undone.status === "undone"
            ? { decision: "undone" as const, command: undone.command, capture: undone.capture }
            : { decision: "undo-unavailable" as const, reason: undone.reason },
        pending: session.pending() ?? null,
      };
    }
    // "Allow eight hours at a hundred an hour" with no quote named: the
    // workbench names the quote of the job we're on, so the quote path (#973)
    // reads it back and saves it on "Nolan confirm". Change notes said with it
    // are kept as context. Alternatives get the same rewrite, so a recogniser
    // disagreement on a figure still makes the turn ambiguous.
    const quoteContext =
      this.workbench && parsed.isFinal && prepared.wakeAuthorized
        ? await this.workbench.prepareUtterance(prepared.transcript, prepared.alternatives ?? [])
        : null;
    const dispatch = await session.handle({
      transcript: quoteContext?.transcript ?? prepared.transcript,
      isFinal: parsed.isFinal,
      wakeAuthorized: prepared.wakeAuthorized,
      ...(this.conversation && !hadPending && isSpokenQuestion(prepared.transcript)
        ? { conversationalQuestion: true }
        : {}),
      ...(quoteContext
        ? quoteContext.alternatives.length > 0
          ? { alternatives: quoteContext.alternatives }
          : {}
        : prepared.alternatives
          ? { alternatives: prepared.alternatives }
          : {}),
    });
    if (
      dispatch.decision === "unrecognized" &&
      parsed.isFinal &&
      prepared.wakeAuthorized &&
      !hadPending &&
      !session.lastTurnRejectedDictation()
    ) {
      // The job workbench ("what did we settle on for the deck", "hold off
      // sending", "where did we get to") answers from its own record of what
      // we were working on. It is deterministic and never sends anything.
      if (this.workbench) {
        const worked = await this.workbench.handle(prepared.transcript);
        if (worked) {
          return {
            dispatch: { decision: "workbench" as const, reply: worked.reply.slice(0, 2000) },
            pending: session.pending() ?? null,
          };
        }
      }
      // "Thanks mate" gets a friendly fixed reply, not the model and not a refusal.
      const smallTalk = smallTalkReply(prepared.transcript, ownerClock());
      if (smallTalk) {
        return {
          dispatch: { decision: "conversation" as const, reply: smallTalk },
          pending: session.pending() ?? null,
        };
      }
    }
    if (
      this.conversation &&
      dispatch.decision === "unrecognized" &&
      // A refused dictation ("add a task: nolan send the quote") stays a plain
      // refusal; it is never handed to the conversational responder.
      !session.lastTurnRejectedDictation() &&
      parsed.isFinal &&
      prepared.wakeAuthorized &&
      !hadPending &&
      !session.pending() &&
      !session.hasPendingClarification()
    ) {
      const turn = {
        session,
        sessionId,
        prepared,
        projectId: parsed.projectId,
        request,
        reply,
        overheard: addressed === "open-mic",
      };
      if (!acceptsSpokenStream(request)) return this.converse(this.conversation, turn);
      const lines = new PassThrough();
      // The page may leave mid-answer; the turn is aborted by the closed connection.
      lines.on("error", () => {});
      const write = (line: object) => {
        if (!lines.destroyed) lines.write(`${JSON.stringify(line)}\n`);
      };
      void this.converse(this.conversation, { ...turn, onSay: (say) => write({ say }) })
        .then((result) => write({ result }))
        .catch((error: unknown) => {
          // No result line: the page reports the voice service as unavailable.
          this.logger.error(
            `Streamed voice turn failed: ${error instanceof Error ? error.name : "unknown error"}`,
          );
        })
        .finally(() => lines.end());
      reply.header("Cache-Control", "no-store");
      return new StreamableFile(lines, { type: SPOKEN_STREAM_TYPE });
    }
    const direct = await this.trySaveDirect(
      session,
      sessionId,
      dispatch,
      prepared.wakeAuthorized,
      parsed.projectId,
    );
    if (direct) return direct;
    if (dispatch.decision !== "proposed") {
      return { dispatch, pending: session.pending() ?? null };
    }
    if (isConfirmedVoiceWrite(dispatch.command)) {
      return this.saveConfirmed(session, sessionId, dispatch, prepared.wakeAuthorized);
    }
    const staged = await stageVoiceSafeWrite({
      service: this.toolActions,
      sessionId,
      command: dispatch.command,
      wakeAuthorized: prepared.wakeAuthorized,
      target: this.voiceTarget ?? null,
      ...(parsed.projectId === undefined ? {} : { projectId: parsed.projectId }),
      ...(parsed.expectedRevision === undefined
        ? {}
        : { expectedRevision: parsed.expectedRevision }),
      // A dictated capture is exactly what the owner heard read back and
      // confirmed; a request-body capture can never replace it.
      ...(dispatch.capture !== undefined
        ? { capture: dispatch.capture }
        : parsed.capture === undefined
          ? {}
          : { capture: parsed.capture }),
    });
    if (!staged) return { dispatch, pending: session.pending() ?? null };
    if ("toolActionId" in staged) {
      return {
        dispatch: { ...dispatch, toolActionId: staged.toolActionId },
        pending: session.pending() ?? null,
      };
    }
    return {
      dispatch: { ...dispatch, reason: staged.reason },
      pending: session.pending() ?? null,
    };
  }

  /**
   * One message from the owner's Telegram chat (owner request, 25 Dec 2026). It
   * reaches the same conversation and memory as speech, with one difference: a
   * change is only staged. A text can ask for a change but never approve one, so
   * the direct writer is not used and no question is left armed for a later "yes".
   */
  private async answerText(
    session: NonNullable<ReturnType<VoiceSessionRegistry["get"]>>,
    sessionId: string,
    parsed: ReturnType<typeof parseVoiceUtterance>,
    request: FastifyRequest,
    reply: FastifyReply,
  ) {
    session.manualOverride();
    const prepared = {
      ...voiceUtteranceForSession({ transcript: parsed.transcript }),
      wakeAuthorized: true,
    };
    const dispatch = await session.handle({
      transcript: prepared.transcript,
      isFinal: parsed.isFinal,
      wakeAuthorized: true,
      ...(this.conversation && isSpokenQuestion(prepared.transcript)
        ? { conversationalQuestion: true }
        : {}),
    });
    const refused = session.lastTurnRejectedDictation();
    // A guess at a command, a tie, or a command with its details missing is better talked through.
    const unclear =
      dispatch.decision === "unrecognized" ||
      dispatch.decision === "ambiguous" ||
      (dispatch.decision === "awaiting-confirmation" &&
        dispatch.inferred === true &&
        dispatch.capture === undefined) ||
      (dispatch.decision === "proposed" && dispatch.capture === undefined);
    if (!unclear || refused || !parsed.isFinal) {
      return this.stageText(session, sessionId, dispatch);
    }
    session.manualOverride();
    const smallTalk = smallTalkReply(prepared.transcript, ownerClock());
    if (smallTalk) {
      return { dispatch: { decision: "conversation" as const, reply: smallTalk }, pending: null };
    }
    if (!this.conversation) return { dispatch, pending: null };
    return this.converse(this.conversation, {
      session,
      sessionId,
      prepared,
      projectId: undefined,
      request,
      reply,
      overheard: false,
      text: true,
    });
  }

  /** Stages a change a text asked for. Anything else that would wait for a "yes" is dropped. */
  private async stageText(
    session: NonNullable<ReturnType<VoiceSessionRegistry["get"]>>,
    sessionId: string,
    dispatch: VoiceDispatch,
  ) {
    if (dispatch.decision !== "awaiting-confirmation") return { dispatch, pending: null };
    const { command, capture } = dispatch;
    session.manualOverride();
    const staged =
      capture && isSafeVoiceWrite(command)
        ? await stageVoiceSafeWrite({
            service: this.toolActions,
            sessionId,
            command,
            wakeAuthorized: true,
            target: this.voiceTarget ?? null,
            capture,
          })
        : undefined;
    return {
      dispatch: {
        decision: "proposed" as const,
        command,
        ...(capture ? { capture } : {}),
        ...(staged ?? { reason: "That can't be done by text. Use the HUD." }),
      },
      pending: null,
    };
  }

  /** One conversational turn: a spoken answer, or a proposed change on its usual guarded path. */
  private async converse(
    conversation: VoiceConversationService,
    turn: {
      session: NonNullable<ReturnType<VoiceSessionRegistry["get"]>>;
      sessionId: string;
      prepared: ReturnType<typeof voiceUtteranceForSession>;
      projectId: string | undefined;
      request: FastifyRequest;
      reply: FastifyReply;
      /** Picked up while listening, without his name: it may not have been meant for him. */
      overheard: boolean;
      /** A written message: answered in writing, and changes are staged, never saved. */
      text?: boolean;
      onSay?: (text: string) => void;
    },
  ) {
    const { session, sessionId, prepared, request, reply } = turn;
    const abort = new AbortController();
    const onClose = () => abort.abort();
    reply.raw.once("close", onClose);
    request.raw.once("aborted", onClose);
    try {
      const outcome = await conversation.respond({
        session,
        transcript: prepared.transcript,
        signal: abort.signal,
        overheard: turn.overheard,
        ...(turn.text ? { text: true } : {}),
        ...(turn.onSay ? { onSay: turn.onSay } : {}),
        // Re-checked before every query, extra model call and the reply: a confirmation or
        // clarification armed by a concurrent utterance ends this conversation turn.
        live: () =>
          this.registry.get(sessionId) === session &&
          session.pending() === undefined &&
          !session.hasPendingClarification(),
      });
      if (outcome.status === "proposed") {
        // NOLAN understood a free-form request as one change. Its canonical
        // sentence goes through the ordinary dictation path, so every guard,
        // record lookup and the read-back apply. Low-risk adds and tick-offs
        // then save at once (below); anything else is staged only on
        // "Nolan confirm". A sentence the grammar refuses is reported as not
        // understood, never guessed.
        const proposed = await dispatchConversationProposal(session, outcome.utterance);
        if (!proposed) {
          return {
            dispatch: {
              decision: "conversation-unavailable" as const,
              conversationReason: "ungrounded" as const,
            },
            pending: session.pending() ?? null,
          };
        }
        if (turn.text) return this.stageText(session, sessionId, proposed);
        // A low-risk add or tick-off saves at once with "Nolan undo", exactly
        // like dictating the same sentence (owner decision, 24 Nov 2026).
        const direct = await this.trySaveDirect(
          session,
          sessionId,
          proposed,
          prepared.wakeAuthorized,
          turn.projectId,
        );
        if (direct) return direct;
        return { dispatch: proposed, pending: session.pending() ?? null };
      }
      return {
        dispatch:
          outcome.status === "answered"
            ? { decision: "conversation" as const, reply: outcome.reply }
            : {
                decision: "conversation-unavailable" as const,
                conversationReason: outcome.reason,
              },
        pending: session.pending() ?? null,
      };
    } finally {
      reply.raw.off("close", onClose);
      request.raw.off("aborted", onClose);
    }
  }

  /**
   * Saves a read-back dictation at once when it is one of the low-risk personal
   * writes, the wake word was heard and no explicit project was named. Returns
   * null to leave the read-back armed for the confirm-and-approve path.
   */
  private async trySaveDirect(
    session: NonNullable<ReturnType<VoiceSessionRegistry["get"]>>,
    sessionId: string,
    dispatch: VoiceDispatch,
    wakeAuthorized: boolean,
    projectId: string | undefined,
  ) {
    if (
      !this.directWriter ||
      !this.voiceTarget ||
      dispatch.decision !== "awaiting-confirmation" ||
      dispatch.capture === undefined ||
      dispatch.inferred === true ||
      !wakeAuthorized ||
      projectId !== undefined ||
      !isDirectVoiceWrite(dispatch.command)
    ) {
      return null;
    }
    return this.saveDirect(session, sessionId, dispatch.command);
  }

  private async saveDirect(
    session: NonNullable<ReturnType<VoiceSessionRegistry["get"]>>,
    sessionId: string,
    command: VoiceCommand,
  ) {
    const resolved = await (this.voiceTarget as VoiceWriteTarget).resolve();
    // Not commissioned: leave the read-back armed so the staged path still works.
    if ("reason" in resolved) return null;
    const confirmed = await session.confirmPending();
    if (confirmed.decision !== "proposed" || confirmed.capture === undefined) {
      return { dispatch: confirmed, pending: session.pending() ?? null };
    }
    const saved = await (this.directWriter as VoiceDirectWriter).write({
      session,
      sessionId,
      projectId: resolved.projectId,
      command,
      capture: confirmed.capture,
    });
    if (saved.status === "refused") {
      return {
        dispatch: {
          decision: "proposed" as const,
          command,
          capture: confirmed.capture,
          reason: saved.reason,
        },
        pending: session.pending() ?? null,
      };
    }
    return {
      dispatch: {
        decision: "saved" as const,
        command,
        capture: confirmed.capture,
        ...(saved.undoExpiresAt > 0 ? { undoExpiresAt: saved.undoExpiresAt } : {}),
      },
      pending: session.pending() ?? null,
    };
  }

  /**
   * A quote change the owner heard read back and confirmed with "Nolan
   * confirm" (#973). It is saved on a draft revision by the direct writer,
   * with "Nolan undo", and is never staged as a ToolAction or sent anywhere.
   * Without a writer nothing is saved and the reply says so.
   */
  private async saveConfirmed(
    session: NonNullable<ReturnType<VoiceSessionRegistry["get"]>>,
    sessionId: string,
    dispatch: Extract<VoiceDispatch, { decision: "proposed" }>,
    wakeAuthorized: boolean,
  ) {
    const unsaved = (reason: string) => ({
      dispatch: { ...dispatch, reason },
      pending: session.pending() ?? null,
    });
    if (!wakeAuthorized)
      return unsaved(`${VOICE_QUOTE_EDIT_UNSAVED_PREFIX} the wake word was not heard.`);
    if (!this.directWriter || dispatch.capture === undefined) {
      return unsaved(
        `${VOICE_QUOTE_EDIT_UNSAVED_PREFIX} quote changes by voice are not connected here.`,
      );
    }
    const saved = await this.directWriter.write({
      session,
      sessionId,
      // Quote edits act on the quote record only; no project is involved.
      projectId: "voice-quote",
      command: dispatch.command,
      capture: dispatch.capture,
    });
    if (saved.status === "refused")
      return unsaved(`${VOICE_QUOTE_EDIT_UNSAVED_PREFIX} ${saved.reason}`);
    // The workbench remembers the saved change for "where did we get to". It
    // is context only: a failure to record it never undoes the save.
    const readBack = dispatch.capture.quoteLabour?.readBack;
    const quoteId = dispatch.capture.targetId;
    if (this.workbench && readBack && quoteId) {
      await this.workbench.recordQuoteChange(quoteId, readBack).catch(() => undefined);
    }
    return {
      dispatch: {
        decision: "saved" as const,
        command: dispatch.command,
        capture: dispatch.capture,
        ...(saved.undoExpiresAt > 0 ? { undoExpiresAt: saved.undoExpiresAt } : {}),
      },
      pending: session.pending() ?? null,
    };
  }

  @Post("sessions/:sessionId/profile")
  @HttpCode(HttpStatus.OK)
  switchProfile(@Param("sessionId") sessionId: string, @Body() body: unknown) {
    let parsed;
    try {
      parsed = parseSwitchVoiceProfile(body);
    } catch (error: unknown) {
      throw invalid(error instanceof Error ? error.message : "Invalid profile switch.");
    }
    const session = this.registry.get(sessionId);
    if (!session) throw sessionNotFound();
    this.conversation?.clear(session);
    session.setProfile(parsed.profile);
    // get() just resolved this session, so its expiry is defined.
    const expiresAt = this.registry.expiresAt(sessionId) ?? 0;
    return { sessionId, profile: session.profile, expiresAt };
  }
}
