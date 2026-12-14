/**
 * Environment settings for the NOLAN satellite (`npm run voice:satellite`).
 * Parsed strictly: a malformed value stops the satellite at start-up with a
 * message naming the variable, rather than listening with a setting nobody chose.
 */

import {
  defaultCaptureCommand,
  DEFAULT_PLAYER_COMMAND,
  DEFAULT_TTS_COMMAND,
} from "./systemAudio.js";

export type SatelliteConfig = Readonly<{
  jarvisUrl: string;
  token?: string;
  whisperUrl: string;
  captureCommand: readonly string[];
  playerCommand: readonly string[];
  ttsCommand: readonly string[];
  useNolanVoice: boolean;
  wakeAliases: readonly string[];
  wakeOnlyReply: string;
  silenceMs: number;
  startMarginDb: number;
}>;

type Env = Readonly<Record<string, string | undefined>>;

function value(env: Env, name: string): string | undefined {
  const raw = env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function number(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = value(env, name);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be a number from ${min} to ${max}.`);
  }
  return parsed;
}

function command(env: Env, name: string, fallback: readonly string[]): readonly string[] {
  const raw = value(env, name);
  if (raw === undefined) return fallback;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${name} must be a JSON array of strings, like ["mpg123","-q","-"].`);
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    !parsed.every((part) => typeof part === "string" && part.length > 0)
  ) {
    throw new Error(`${name} must be a JSON array of strings, like ["mpg123","-q","-"].`);
  }
  return Object.freeze([...(parsed as string[])]);
}

function flag(env: Env, name: string, fallback: boolean): boolean {
  const raw = value(env, name)?.toLowerCase();
  if (raw === undefined) return fallback;
  if (raw === "true" || raw === "1" || raw === "yes") return true;
  if (raw === "false" || raw === "0" || raw === "no") return false;
  throw new Error(`${name} must be true or false.`);
}

function httpUrl(raw: string, name: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${name} is not a valid URL.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${name} must be an http or https URL.`);
  }
  return parsed;
}

/** True for 127.0.0.0/8 (each part 0 to 255), ::1 and localhost. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host === "::1") return true;
  const parts = host.split(".");
  return (
    parts.length === 4 &&
    parts[0] === "127" &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  );
}

export function readSatelliteConfig(env: Env): SatelliteConfig {
  const port = value(env, "JARVIS_HTTP_PORT") ?? "3000";
  const jarvisUrl = value(env, "JARVIS_SATELLITE_JARVIS_URL") ?? `http://127.0.0.1:${port}`;
  const jarvis = httpUrl(jarvisUrl, "JARVIS_SATELLITE_JARVIS_URL");
  const token = value(env, "JARVIS_SATELLITE_TOKEN");
  if (!isLoopbackHost(jarvis.hostname) && token === undefined) {
    throw new Error(
      "JARVIS_SATELLITE_TOKEN is required when JARVIS_SATELLITE_JARVIS_URL is not on this machine.",
    );
  }
  if (!isLoopbackHost(jarvis.hostname) && jarvis.protocol !== "https:") {
    throw new Error(
      "JARVIS_SATELLITE_JARVIS_URL must be https when it is not on this machine, so the token is not sent in the clear.",
    );
  }

  const whisperUrl = value(env, "JARVIS_SATELLITE_WHISPER_URL");
  if (whisperUrl === undefined) {
    throw new Error(
      "JARVIS_SATELLITE_WHISPER_URL is required, for example http://127.0.0.1:8178/inference.",
    );
  }
  // Raw microphone audio goes here, so it must stay on this machine.
  if (!isLoopbackHost(httpUrl(whisperUrl, "JARVIS_SATELLITE_WHISPER_URL").hostname)) {
    throw new Error(
      "JARVIS_SATELLITE_WHISPER_URL must be on this machine (127.0.0.1, localhost or ::1), because it receives raw microphone audio.",
    );
  }

  const aliases = (value(env, "JARVIS_SATELLITE_WAKE_ALIASES") ?? "")
    .split(",")
    .map((alias) => alias.trim().toLowerCase())
    .filter(Boolean);
  for (const alias of aliases) {
    if (!/^[a-z']{2,20}$/.test(alias)) {
      throw new Error("JARVIS_SATELLITE_WAKE_ALIASES must be single words separated by commas.");
    }
  }

  return {
    jarvisUrl,
    ...(token === undefined ? {} : { token }),
    whisperUrl,
    captureCommand: command(
      env,
      "JARVIS_SATELLITE_CAPTURE_COMMAND",
      defaultCaptureCommand(value(env, "JARVIS_SATELLITE_MIC_DEVICE")),
    ),
    playerCommand: command(env, "JARVIS_SATELLITE_PLAYER_COMMAND", DEFAULT_PLAYER_COMMAND),
    ttsCommand: command(env, "JARVIS_SATELLITE_TTS_COMMAND", DEFAULT_TTS_COMMAND),
    useNolanVoice: flag(env, "JARVIS_SATELLITE_NOLAN_VOICE", true),
    wakeAliases: Object.freeze(aliases),
    wakeOnlyReply: value(env, "JARVIS_SATELLITE_WAKE_REPLY") ?? "",
    silenceMs: number(env, "JARVIS_SATELLITE_SILENCE_MS", 900, 300, 3000),
    startMarginDb: number(env, "JARVIS_SATELLITE_MARGIN_DB", 12, 3, 40),
  };
}
