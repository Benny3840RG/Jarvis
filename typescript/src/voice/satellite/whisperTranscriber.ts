/**
 * Local speech-to-text for the NOLAN satellite through a whisper.cpp server
 * (`whisper-server`) running on the same machine.
 *
 * Audio never leaves the house: each spoken phrase is posted as a short WAV to
 * the local server and only the text comes back. The prompt nudges whisper
 * towards spelling the wake word as "Nolan". It is deliberately just the name:
 * whisper sometimes "hears" its prompt in noise, and a hallucinated bare
 * "Nolan." does nothing, where a prompt holding a command could act.
 */

export type TranscriberFetch = (
  url: string,
  init: { method: "POST"; body: FormData; redirect: "error"; signal?: AbortSignal },
) => Promise<Readonly<{ ok: boolean; status: number; json(): Promise<unknown> }>>;

export interface SpeechTranscriber {
  /** Text heard in a WAV clip; "" when nothing was recognised. */
  transcribe(wav: Buffer): Promise<string>;
}

export type WhisperServerTranscriberOptions = Readonly<{
  /** Inference endpoint, for example `http://127.0.0.1:8178/inference`. */
  url: string;
  /** Initial prompt that biases spelling. */
  prompt?: string;
  fetch?: TranscriberFetch;
  timeoutMs?: number;
}>;

export class TranscriberError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranscriberError";
  }
}

export const DEFAULT_WHISPER_PROMPT = "Nolan.";
const DEFAULT_TIMEOUT_MS = 20_000;

export class WhisperServerTranscriber implements SpeechTranscriber {
  readonly #url: string;
  readonly #prompt: string;
  readonly #fetch: TranscriberFetch;
  readonly #timeoutMs: number;

  constructor(options: WhisperServerTranscriberOptions) {
    let parsed: URL;
    try {
      parsed = new URL(options.url);
    } catch {
      throw new Error("The whisper server URL is not a valid URL.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("The whisper server URL must be http or https.");
    }
    this.#url = parsed.toString();
    this.#prompt = options.prompt ?? DEFAULT_WHISPER_PROMPT;
    this.#fetch = options.fetch ?? (globalThis.fetch as unknown as TranscriberFetch);
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async transcribe(wav: Buffer): Promise<string> {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "phrase.wav");
    form.append("response_format", "json");
    form.append("temperature", "0.0");
    if (this.#prompt) form.append("prompt", this.#prompt);
    let response;
    try {
      response = await this.#fetch(this.#url, {
        method: "POST",
        body: form,
        // Never follow a redirect: the clip is raw microphone audio and must stay on this machine.
        redirect: "error",
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch {
      throw new TranscriberError("The whisper server could not be reached.");
    }
    if (!response.ok) {
      throw new TranscriberError(`The whisper server refused the clip (${response.status}).`);
    }
    const payload = (await response.json()) as { text?: unknown } | null;
    return payload && typeof payload.text === "string" ? payload.text.trim() : "";
  }
}
