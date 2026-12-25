/**
 * What was said into the phone HUD, turned into text by ElevenLabs (owner
 * request, 25 Dec 2026). iPhone browsers often cannot do this themselves, so
 * the page records one sentence at a time and posts it here.
 *
 * It only ever calls the fixed ElevenLabs API origin and sends nothing but the
 * recording. The recording is never stored or logged here. The size of each
 * recording, the calls and the minutes per hour are all capped, because
 * ElevenLabs bills by the length of the audio. Without an API key it is off.
 */

const TRANSCRIPTION_URL = "https://api.elevenlabs.io/v1/speech-to-text";
export const TRANSCRIPTION_MODEL_ID = "scribe_v2";
/** 25 seconds of 16 kHz, 16-bit mono is 800 KB. */
export const TRANSCRIPTION_MAX_BYTES = 900_000;
export const TRANSCRIPTION_CALLS_PER_HOUR = 400;
export const TRANSCRIPTION_SECONDS_PER_HOUR = 30 * 60;
const TRANSCRIPTION_TIMEOUT_MS = 15_000;
const TRANSCRIPT_MAX_CHARS = 2_000;
const HOUR_MS = 60 * 60 * 1000;
const WAV_HEADER_BYTES = 44;

export type TranscriptionFetch = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; body: FormData; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type TranscriptionResult =
  | { ok: true; text: string; seconds: number }
  | { ok: false; reason: "not-a-recording" | "rate-limited" | "provider-failed"; status?: number };

export type NolanTranscription = {
  transcribe(recording: Buffer): Promise<TranscriptionResult>;
};

/** Seconds of audio in the one format the HUD records: 16-bit mono PCM WAV. Null for anything else. */
export function recordingSeconds(recording: Buffer): number | null {
  if (recording.byteLength <= WAV_HEADER_BYTES || recording.byteLength > TRANSCRIPTION_MAX_BYTES)
    return null;
  const tag = (at: number) => recording.toString("latin1", at, at + 4);
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE" || tag(12) !== "fmt " || tag(36) !== "data")
    return null;
  const rate = recording.readUInt32LE(24);
  const pcmMono16 =
    recording.readUInt16LE(20) === 1 &&
    recording.readUInt16LE(22) === 1 &&
    recording.readUInt16LE(34) === 16;
  if (!pcmMono16 || rate < 8_000 || rate > 16_000) return null;
  if (recording.readUInt32LE(40) !== recording.byteLength - WAV_HEADER_BYTES) return null;
  return (recording.byteLength - WAV_HEADER_BYTES) / 2 / rate;
}

export function createElevenLabsTranscription(options: {
  apiKey: string;
  fetch?: TranscriptionFetch;
  now?: () => number;
}): NolanTranscription {
  if (!options.apiKey.trim()) throw new Error("ElevenLabs API key is empty.");
  const fetchImpl: TranscriptionFetch =
    options.fetch ?? ((url, init) => globalThis.fetch(url, { ...init, redirect: "error" }));
  const now = options.now ?? Date.now;
  let recent: { at: number; seconds: number }[] = [];

  return {
    async transcribe(recording) {
      const seconds = recordingSeconds(recording);
      if (seconds === null) return { ok: false, reason: "not-a-recording" };
      const at = now();
      recent = recent.filter((call) => at - call.at < HOUR_MS);
      const used = recent.reduce((total, call) => total + call.seconds, 0);
      if (
        recent.length >= TRANSCRIPTION_CALLS_PER_HOUR ||
        used + seconds > TRANSCRIPTION_SECONDS_PER_HOUR
      ) {
        return { ok: false, reason: "rate-limited" };
      }
      recent.push({ at, seconds });
      const form = new FormData();
      form.set("model_id", TRANSCRIPTION_MODEL_ID);
      form.set("language_code", "en");
      // Words only: no "(laughter)" or "(wind)" for NOLAN to try to answer.
      form.set("tag_audio_events", "false");
      form.set("timestamps_granularity", "none");
      form.set("file", new Blob([new Uint8Array(recording)], { type: "audio/wav" }), "said.wav");
      try {
        const response = await fetchImpl(TRANSCRIPTION_URL, {
          method: "POST",
          headers: { "xi-api-key": options.apiKey, Accept: "application/json" },
          body: form,
          signal: AbortSignal.timeout(TRANSCRIPTION_TIMEOUT_MS),
        });
        if (!response.ok) return { ok: false, reason: "provider-failed", status: response.status };
        const data = await response.json();
        const text =
          data && typeof data === "object" ? (data as { text?: unknown }).text : undefined;
        if (typeof text !== "string") return { ok: false, reason: "provider-failed" };
        return {
          ok: true,
          text: text.replace(/\s+/g, " ").trim().slice(0, TRANSCRIPT_MAX_CHARS),
          seconds,
        };
      } catch {
        return { ok: false, reason: "provider-failed" };
      }
    },
  };
}

/** Uses the same ELEVENLABS_API_KEY as NOLAN's voice; no key means it is off. */
export function createElevenLabsTranscriptionFromEnv(env = process.env): NolanTranscription | null {
  const apiKey = env.ELEVENLABS_API_KEY?.trim();
  return apiKey ? createElevenLabsTranscription({ apiKey }) : null;
}
