/**
 * The NOLAN satellite's link into Jarvis: the same voice HTTP boundary the HUD
 * uses (`/api/v1/voice`), and the same NOLAN voice (`/api/v1/hud/speech`).
 *
 * It adds no authority. On the Lenovo it talks to the loopback server, where
 * the voice routes need no token, exactly like the HUD page. Elsewhere (a Pi
 * in another room) it needs the service token, and the server's normal guard
 * applies. Every turn is sent as a final utterance with the whole heard phrase,
 * so the server alone decides whether it was wake-authorised.
 */

import { isLoopbackHost } from "./satelliteConfig.js";
import type { SatelliteDispatch } from "./spokenReply.js";

export type SatelliteFetchResponse = Readonly<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export type SatelliteFetch = (
  url: string,
  init: {
    method: "POST" | "DELETE";
    headers: Record<string, string>;
    body?: string;
    redirect: "error";
    signal?: AbortSignal;
  },
) => Promise<SatelliteFetchResponse>;

export type JarvisVoiceClientOptions = Readonly<{
  /** Jarvis HTTP origin, for example `http://127.0.0.1:3000`. */
  baseUrl: string;
  /** Service token for a non-loopback server; omitted on the Lenovo itself. */
  token?: string;
  /** Voice profile for the session. NOLAN's personal commands live on "client". */
  profile?: string;
  fetch?: SatelliteFetch;
  /** Per-request timeout. A conversational turn can take a while. */
  timeoutMs?: number;
}>;

export type VoiceTurnResult = Readonly<{
  dispatch: SatelliteDispatch | null;
  pending: unknown;
}>;

export class JarvisVoiceError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "JarvisVoiceError";
    this.status = status;
  }
}

const DEFAULT_TIMEOUT_MS = 30_000;

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

export class JarvisVoiceClient {
  readonly #baseUrl: string;
  readonly #token: string | undefined;
  readonly #profile: string;
  readonly #fetch: SatelliteFetch;
  readonly #timeoutMs: number;
  #sessionId: string | null = null;

  constructor(options: JarvisVoiceClientOptions) {
    let parsed: URL;
    try {
      parsed = new URL(options.baseUrl);
    } catch {
      throw new Error("The Jarvis URL is not a valid URL.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("The Jarvis URL must be http or https.");
    }
    this.#baseUrl = trimSlash(parsed.origin + parsed.pathname);
    this.#token = options.token && options.token.length > 0 ? options.token : undefined;
    // Transcripts and replies are private, so anything leaving this machine goes over https.
    if (parsed.protocol !== "https:" && !isLoopbackHost(parsed.hostname)) {
      throw new Error("The Jarvis URL must be https when Jarvis is on another machine.");
    }
    this.#profile = options.profile ?? "client";
    this.#fetch = options.fetch ?? (globalThis.fetch as unknown as SatelliteFetch);
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** The live voice session id, if one has been opened. */
  get sessionId(): string | null {
    return this.#sessionId;
  }

  /**
   * Sends one heard command. When Jarvis answers that the session no longer exists,
   * it handled nothing, so the session is reopened once and the turn retried. Any
   * other failure, a 404 without that answer included, throws {@link JarvisVoiceError}.
   */
  async send(turn: { transcript: string; heardTranscript: string }): Promise<VoiceTurnResult> {
    const body = JSON.stringify({
      transcript: turn.transcript,
      isFinal: true,
      heardTranscript: turn.heardTranscript,
    });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const sessionId = await this.#ensureSession();
      const response = await this.#request(
        "POST",
        `/api/v1/voice/sessions/${encodeURIComponent(sessionId)}/utterances`,
        body,
        "application/json",
      );
      if (response.status === 404 && attempt === 0 && (await isSessionNotFound(response))) {
        this.#sessionId = null;
        continue;
      }
      if (!response.ok) {
        throw new JarvisVoiceError(
          `Jarvis refused the voice turn (${response.status}).`,
          response.status,
        );
      }
      const payload = (await response.json()) as { dispatch?: unknown; pending?: unknown } | null;
      const dispatch =
        payload && typeof payload.dispatch === "object" && payload.dispatch !== null
          ? (payload.dispatch as SatelliteDispatch)
          : null;
      return { dispatch, pending: payload?.pending ?? null };
    }
    throw new JarvisVoiceError("The voice session could not be reopened.", 404);
  }

  /**
   * NOLAN's ElevenLabs voice for a reply, as MP3, or null when the server has
   * no voice configured, refuses, or cannot be reached (the caller then uses a
   * local voice). Loopback only on the server side.
   */
  async speech(text: string): Promise<Buffer | null> {
    try {
      const response = await this.#request(
        "POST",
        "/api/v1/hud/speech",
        JSON.stringify({ text }),
        "audio/mpeg",
      );
      if (!response.ok) return null;
      const audio = Buffer.from(await response.arrayBuffer());
      return audio.length > 0 ? audio : null;
    } catch {
      return null;
    }
  }

  /** Ends the voice session, best effort. */
  async close(): Promise<void> {
    const sessionId = this.#sessionId;
    this.#sessionId = null;
    if (!sessionId) return;
    try {
      await this.#request("DELETE", `/api/v1/voice/sessions/${encodeURIComponent(sessionId)}`);
    } catch {
      // The server's expiry sweep removes it anyway.
    }
  }

  async #ensureSession(): Promise<string> {
    if (this.#sessionId) return this.#sessionId;
    const response = await this.#request(
      "POST",
      "/api/v1/voice/sessions",
      JSON.stringify({ profile: this.#profile }),
      "application/json",
    );
    if (!response.ok) {
      throw new JarvisVoiceError(
        `Jarvis refused to open a voice session (${response.status}).`,
        response.status,
      );
    }
    const payload = (await response.json()) as { sessionId?: unknown } | null;
    if (!payload || typeof payload.sessionId !== "string" || payload.sessionId.length === 0) {
      throw new JarvisVoiceError("Jarvis returned no voice session id.", response.status);
    }
    this.#sessionId = payload.sessionId;
    return payload.sessionId;
  }

  async #request(
    method: "POST" | "DELETE",
    path: string,
    body?: string,
    accept: string = "application/json",
  ): Promise<SatelliteFetchResponse> {
    const headers: Record<string, string> = { accept };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.#token) headers.authorization = `Bearer ${this.#token}`;
    const signal = AbortSignal.timeout(this.#timeoutMs);
    try {
      return await this.#fetch(`${this.#baseUrl}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
        // Never follow a redirect: it could carry the transcript and the token to another host.
        redirect: "error",
        signal,
      });
    } catch (error: unknown) {
      if (error instanceof JarvisVoiceError) throw error;
      throw new JarvisVoiceError("Jarvis could not be reached.", 0);
    }
  }
}

/** Jarvis's own "voice session not found" answer, which it gives before handling anything. */
const SESSION_NOT_FOUND = "urn:jarvis:problem:voice-session-not-found";

async function isSessionNotFound(response: { json(): Promise<unknown> }): Promise<boolean> {
  try {
    const body = (await response.json()) as { type?: unknown } | null;
    return body?.type === SESSION_NOT_FOUND;
  } catch {
    return false;
  }
}
