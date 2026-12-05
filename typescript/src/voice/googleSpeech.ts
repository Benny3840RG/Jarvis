/**
 * NOLAN's spoken voice through Google Cloud Text-to-Speech (owner request,
 * 5 Dec 2026: an Australian voice without an ElevenLabs subscription).
 *
 * Same contract as the ElevenLabs voice: the HUD sends the text of a reply it
 * is about to speak and gets MP3 back. It only ever calls the fixed Google
 * Text-to-Speech origin, sends nothing but the text and the voice name, keeps
 * the key in a header (never the URL), caps the text length and the hourly
 * call count, and caches recent phrases. Google's free tier for Chirp 3 HD
 * voices is 1M characters a month; NOLAN's short replies stay well inside it.
 */

import {
  SPEECH_CALLS_PER_HOUR,
  SPEECH_MAX_CHARS,
  type NolanSpeech,
  type SpeechFetch,
  type SpeechResult,
} from "./elevenLabsSpeech.js";

const GOOGLE_TTS_URL = "https://texttospeech.googleapis.com/v1/text:synthesize";
/** Default until the owner picks one by ear: an Australian Chirp 3 HD male voice. */
export const GOOGLE_DEFAULT_VOICE = "en-AU-Chirp3-HD-Charon";
const SPEECH_CACHE_ENTRIES = 24;
const SPEECH_TIMEOUT_MS = 15_000;
const HOUR_MS = 60 * 60 * 1000;

/** Google voice names are `<lang>-<REGION>-<Family>-<Name>`, e.g. en-AU-Chirp3-HD-Charon. */
const VOICE_NAME_PATTERN = /^([a-z]{2,3}-[A-Z]{2})-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;

export type GoogleSpeechOptions = {
  apiKey: string;
  voiceName?: string;
  fetch?: SpeechFetch;
  now?: () => number;
};

export function createGoogleSpeech(options: GoogleSpeechOptions): NolanSpeech {
  if (!options.apiKey.trim()) throw new Error("Google Text-to-Speech API key is empty.");
  const voiceName = options.voiceName?.trim() || GOOGLE_DEFAULT_VOICE;
  const match = VOICE_NAME_PATTERN.exec(voiceName);
  if (!match) throw new Error("Google voice name must look like en-AU-Chirp3-HD-Charon.");
  const languageCode = match[1]!;
  const fetchImpl: SpeechFetch =
    options.fetch ?? ((url, init) => globalThis.fetch(url, { ...init, redirect: "error" }));
  const now = options.now ?? Date.now;
  const calls: number[] = [];
  const cache = new Map<string, Buffer>();

  return {
    provider: "google",
    voiceId: voiceName,
    async synthesize(raw: string): Promise<SpeechResult> {
      const text = raw.replace(/\s+/g, " ").trim();
      if (!text) return { ok: false, reason: "empty" };
      if (text.length > SPEECH_MAX_CHARS) return { ok: false, reason: "too-long" };
      const hit = cache.get(text);
      if (hit) {
        cache.delete(text);
        cache.set(text, hit);
        return { ok: true, audio: hit, contentType: "audio/mpeg", cached: true };
      }
      const at = now();
      while (calls.length && at - calls[0]! >= HOUR_MS) calls.shift();
      if (calls.length >= SPEECH_CALLS_PER_HOUR) return { ok: false, reason: "rate-limited" };
      calls.push(at);
      try {
        const response = await fetchImpl(GOOGLE_TTS_URL, {
          method: "POST",
          headers: {
            "x-goog-api-key": options.apiKey,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            input: { text },
            voice: { languageCode, name: voiceName },
            audioConfig: { audioEncoding: "MP3" },
          }),
          signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
        });
        if (!response.ok) return { ok: false, reason: "provider-failed" };
        const payload: unknown = JSON.parse(
          Buffer.from(await response.arrayBuffer()).toString("utf8"),
        );
        const content =
          payload && typeof payload === "object"
            ? (payload as { audioContent?: unknown }).audioContent
            : undefined;
        if (typeof content !== "string" || !content)
          return { ok: false, reason: "provider-failed" };
        const audio = Buffer.from(content, "base64");
        if (!audio.length) return { ok: false, reason: "provider-failed" };
        cache.set(text, audio);
        while (cache.size > SPEECH_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
        return { ok: true, audio, contentType: "audio/mpeg", cached: false };
      } catch {
        return { ok: false, reason: "provider-failed" };
      }
    },
  };
}

/**
 * JARVIS_GOOGLE_TTS_API_KEY and optional JARVIS_GOOGLE_TTS_VOICE (default
 * en-AU-Chirp3-HD-Charon). Jarvis-prefixed so it never picks up a general
 * GOOGLE_API_KEY meant for something else. No key, or a malformed voice name,
 * is null: speech is a nicety, never a startup failure.
 */
export function createGoogleSpeechFromEnv(env = process.env): NolanSpeech | null {
  const apiKey = env.JARVIS_GOOGLE_TTS_API_KEY?.trim();
  if (!apiKey) return null;
  try {
    return createGoogleSpeech({ apiKey, voiceName: env.JARVIS_GOOGLE_TTS_VOICE });
  } catch {
    return null;
  }
}
