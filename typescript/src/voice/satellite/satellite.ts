/**
 * The always-listening NOLAN satellite: microphone audio in, NOLAN's spoken
 * reply out, with no tap.
 *
 *   mic → speech segmenter → local whisper → wake-word gate → Jarvis voice API
 *       → spoken reply
 *
 * Only phrases that start with the wake word reach Jarvis; everything else is
 * transcribed locally and dropped without being logged. While NOLAN is
 * speaking (and briefly after) the microphone is ignored, so it never hears
 * itself. The voice API keeps every existing guard: read-backs, confirm and
 * cancel, staging, owner approval and the fail-closed hardware boundary.
 */

import { encodeWav } from "./pcm.js";
import { matchWakePhrase, type WakePhraseOptions } from "./wakePhrase.js";
import { spokenReplyFor, UNREACHABLE_REPLY, type SatelliteDispatch } from "./spokenReply.js";
import type { SpeechTranscriber } from "./whisperTranscriber.js";

export interface SatelliteSegmenter {
  push(chunk: Buffer): Buffer[];
  reset(): void;
}

export interface SatelliteVoiceLink {
  send(turn: { transcript: string; heardTranscript: string }): Promise<{
    dispatch: SatelliteDispatch | null;
  }>;
}

export interface SatelliteSpeaker {
  /** Speaks a line and resolves when playback has finished (or failed). */
  say(text: string): Promise<void>;
}

/** Events for the operator log. They never carry what was said in the room. */
export type SatelliteEvent =
  | Readonly<{ type: "phrase-dropped"; reason: "no-wake-word" | "empty" | "busy" | "backlog" }>
  | Readonly<{ type: "wake-only" }>
  | Readonly<{ type: "command-sent" }>
  | Readonly<{ type: "reply"; decision: string }>
  | Readonly<{ type: "transcriber-failed"; message: string }>
  | Readonly<{ type: "jarvis-failed"; message: string }>
  | Readonly<{ type: "speaker-failed"; message: string }>;

export type VoiceSatelliteOptions = Readonly<{
  segmenter: SatelliteSegmenter;
  transcriber: SpeechTranscriber;
  link: SatelliteVoiceLink;
  speaker: SatelliteSpeaker;
  wake?: WakePhraseOptions;
  /** Spoken when the wake word is heard on its own. Empty string stays silent. */
  wakeOnlyReply?: string;
  /** Microphone stays ignored this long after NOLAN finishes speaking. */
  echoTailMs?: number;
  /** Phrases waiting for transcription beyond this are dropped. */
  maxBacklog?: number;
  onEvent?: (event: SatelliteEvent) => void;
  now?: () => number;
}>;

const DEFAULT_ECHO_TAIL_MS = 400;
const DEFAULT_MAX_BACKLOG = 2;

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error.";
}

export class VoiceSatellite {
  readonly #segmenter: SatelliteSegmenter;
  readonly #transcriber: SpeechTranscriber;
  readonly #link: SatelliteVoiceLink;
  readonly #speaker: SatelliteSpeaker;
  readonly #wake: WakePhraseOptions;
  readonly #wakeOnlyReply: string;
  readonly #echoTailMs: number;
  readonly #maxBacklog: number;
  readonly #onEvent: (event: SatelliteEvent) => void;
  readonly #now: () => number;

  #queue: Promise<void> = Promise.resolve();
  #backlog = 0;
  /** True from the moment a command is sent until NOLAN has finished replying. */
  #busy = false;
  #mutedUntil = 0;

  constructor(options: VoiceSatelliteOptions) {
    this.#segmenter = options.segmenter;
    this.#transcriber = options.transcriber;
    this.#link = options.link;
    this.#speaker = options.speaker;
    this.#wake = options.wake ?? {};
    this.#wakeOnlyReply = options.wakeOnlyReply ?? "";
    this.#echoTailMs = options.echoTailMs ?? DEFAULT_ECHO_TAIL_MS;
    this.#maxBacklog = options.maxBacklog ?? DEFAULT_MAX_BACKLOG;
    this.#onEvent = options.onEvent ?? (() => undefined);
    this.#now = options.now ?? Date.now;
  }

  /** True while a command is with Jarvis or NOLAN is speaking. */
  get busy(): boolean {
    return this.#busy;
  }

  /** Feed microphone audio. Returns at once; phrases are handled in order. */
  acceptAudio(chunk: Buffer): void {
    if (this.#busy || this.#now() < this.#mutedUntil) {
      // NOLAN is talking or about to: drop the audio and any half-heard phrase.
      this.#segmenter.reset();
      return;
    }
    for (const phrase of this.#segmenter.push(chunk)) {
      if (this.#backlog >= this.#maxBacklog) {
        this.#onEvent({ type: "phrase-dropped", reason: "backlog" });
        continue;
      }
      this.#backlog += 1;
      this.#queue = this.#queue.then(async () => {
        try {
          await this.handlePhrase(phrase);
        } finally {
          this.#backlog -= 1;
        }
      });
    }
  }

  /** Resolves once every phrase handed over so far has been dealt with. */
  async idle(): Promise<void> {
    let current: Promise<void>;
    do {
      current = this.#queue;
      await current;
    } while (current !== this.#queue);
  }

  /** Transcribes one phrase and, if it is addressed to NOLAN, runs the turn. */
  async handlePhrase(pcm: Buffer): Promise<void> {
    if (this.#busy) {
      this.#onEvent({ type: "phrase-dropped", reason: "busy" });
      return;
    }
    let text: string;
    try {
      text = await this.#transcriber.transcribe(encodeWav(pcm));
    } catch (error: unknown) {
      this.#onEvent({ type: "transcriber-failed", message: message(error) });
      return;
    }
    if (text.trim().length === 0) {
      this.#onEvent({ type: "phrase-dropped", reason: "empty" });
      return;
    }
    const match = matchWakePhrase(text, this.#wake);
    if (match.status === "idle") {
      this.#onEvent({ type: "phrase-dropped", reason: "no-wake-word" });
      return;
    }
    if (match.status === "awake") {
      this.#onEvent({ type: "wake-only" });
      if (this.#wakeOnlyReply) await this.#speak(this.#wakeOnlyReply);
      return;
    }

    this.#busy = true;
    this.#segmenter.reset();
    try {
      let line: string;
      try {
        this.#onEvent({ type: "command-sent" });
        const result = await this.#link.send({
          transcript: match.transcript,
          heardTranscript: match.heardTranscript,
        });
        const decision =
          result.dispatch && typeof result.dispatch.decision === "string"
            ? result.dispatch.decision
            : "none";
        this.#onEvent({ type: "reply", decision });
        line = spokenReplyFor(result.dispatch);
      } catch (error: unknown) {
        this.#onEvent({ type: "jarvis-failed", message: message(error) });
        line = UNREACHABLE_REPLY;
      }
      await this.#speakWhileBusy(line);
    } finally {
      this.#busy = false;
      this.#segmenter.reset();
    }
  }

  async #speak(line: string): Promise<void> {
    this.#busy = true;
    this.#segmenter.reset();
    try {
      await this.#speakWhileBusy(line);
    } finally {
      this.#busy = false;
      this.#segmenter.reset();
    }
  }

  async #speakWhileBusy(line: string): Promise<void> {
    try {
      await this.#speaker.say(line);
    } catch (error: unknown) {
      this.#onEvent({ type: "speaker-failed", message: message(error) });
    } finally {
      this.#mutedUntil = this.#now() + this.#echoTailMs;
    }
  }
}
