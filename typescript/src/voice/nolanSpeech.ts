/**
 * Picks NOLAN's spoken voice. JARVIS_SPEECH_PROVIDER=google|elevenlabs chooses
 * one explicitly; unset, Google is used when its key is configured (owner
 * choice, 5 Dec 2026) and ElevenLabs otherwise. Null means the HUD keeps the
 * browser's own voice.
 */

import { createElevenLabsSpeechFromEnv, type NolanSpeech } from "./elevenLabsSpeech.js";
import { createGoogleSpeechFromEnv } from "./googleSpeech.js";

export function createNolanSpeechFromEnv(env = process.env): NolanSpeech | null {
  const chosen = env.JARVIS_SPEECH_PROVIDER?.trim().toLowerCase();
  if (chosen === "google") return createGoogleSpeechFromEnv(env);
  if (chosen === "elevenlabs") return createElevenLabsSpeechFromEnv(env);
  return createGoogleSpeechFromEnv(env) ?? createElevenLabsSpeechFromEnv(env);
}
