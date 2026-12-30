/**
 * NOLAN's spoken voice through ElevenLabs text-to-speech (owner request, 2 Dec 2026).
 *
 * The HUD sends the text of a reply it is about to speak; this turns it into
 * MP3 audio with the configured ElevenLabs voice. It only ever calls the fixed
 * ElevenLabs API origin, sends nothing but the text, caps the text length and
 * the hourly call count (ElevenLabs bills per character), and keeps a small
 * cache so repeated phrases cost nothing. Without both an API key and a voice
 * id it is off, and the HUD keeps the browser's own voice.
 */

const ELEVENLABS_API_ORIGIN = "https://api.elevenlabs.io";
/** The owner picked this by ear (30 Dec 2026): truer to his voice than eleven_flash_v2_5, same price, about 0.7 s slower. */
export const ELEVENLABS_MODEL_ID = "eleven_v4_turbo";
const OUTPUT_FORMAT = "mp3_44100_128";
export const SPEECH_MAX_CHARS = 900;
/** One reply is now several short calls, so this is about 100 replies. Characters are what cost. */
export const SPEECH_CALLS_PER_HOUR = 400;
const SPEECH_CACHE_ENTRIES = 24;
const SPEECH_TIMEOUT_MS = 15_000;
const HOUR_MS = 60 * 60 * 1000;

/** ElevenLabs voice ids are 20 alphanumeric characters. */
const VOICE_ID_PATTERN = /^[A-Za-z0-9]{20}$/;

export type SpeechFetch = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

export type SpeechResult =
  | { ok: true; audio: Buffer; contentType: "audio/mpeg"; cached: boolean }
  | { ok: false; reason: "empty" | "too-long" | "rate-limited" | "provider-failed" };

export type NolanSpeech = {
  readonly provider: "elevenlabs";
  readonly voiceId: string;
  synthesize(text: string): Promise<SpeechResult>;
};

export type ElevenLabsSpeechOptions = {
  apiKey: string;
  voiceId: string;
  fetch?: SpeechFetch;
  now?: () => number;
};

export function createElevenLabsSpeech(options: ElevenLabsSpeechOptions): NolanSpeech {
  if (!options.apiKey.trim()) throw new Error("ElevenLabs API key is empty.");
  if (!VOICE_ID_PATTERN.test(options.voiceId)) {
    throw new Error("ElevenLabs voice id must be 20 letters or digits.");
  }
  const fetchImpl: SpeechFetch =
    options.fetch ?? ((url, init) => globalThis.fetch(url, { ...init, redirect: "error" }));
  const now = options.now ?? Date.now;
  const calls: number[] = [];
  const cache = new Map<string, Buffer>();
  const url = `${ELEVENLABS_API_ORIGIN}/v1/text-to-speech/${options.voiceId}?output_format=${OUTPUT_FORMAT}`;

  return {
    provider: "elevenlabs",
    voiceId: options.voiceId,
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
        const response = await fetchImpl(url, {
          method: "POST",
          headers: {
            "xi-api-key": options.apiKey,
            "Content-Type": "application/json",
            Accept: "audio/mpeg",
          },
          body: JSON.stringify({ text, model_id: ELEVENLABS_MODEL_ID }),
          signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
        });
        if (!response.ok) return { ok: false, reason: "provider-failed" };
        const audio = Buffer.from(await response.arrayBuffer());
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
 * ELEVENLABS_API_KEY (the same name the ElevenLabs SDK reads) and
 * JARVIS_ELEVENLABS_VOICE_ID. Either missing → null (browser voice). An
 * invalid voice id is also null rather than a startup failure: speech is a
 * nicety, and the HUD says which voice it is using.
 */
export function createElevenLabsSpeechFromEnv(env = process.env): NolanSpeech | null {
  const apiKey = env.ELEVENLABS_API_KEY?.trim();
  const voiceId = env.JARVIS_ELEVENLABS_VOICE_ID?.trim();
  if (!apiKey || !voiceId) return null;
  try {
    return createElevenLabsSpeech({ apiKey, voiceId });
  } catch {
    return null;
  }
}
