/**
 * How much of the ElevenLabs character allowance NOLAN's voice has left (owner
 * request, 5 Dec 2026). The Starter plan's monthly allowance is small, and when
 * it runs out the HUD quietly falls back to the browser voice; this lets the
 * Limits chip warn first.
 *
 * Reads GET /v1/user/subscription on the fixed ElevenLabs origin, sending only
 * the key. The HUD refreshes often, so a reading is cached for five minutes,
 * and a failed read is retried no sooner than one minute later. A failure is
 * `null` (UNKNOWN on the Limits page), never a guess.
 */

const SUBSCRIPTION_URL = "https://api.elevenlabs.io/v1/user/subscription";
const FRESH_MS = 5 * 60_000;
const RETRY_AFTER_FAILURE_MS = 60_000;
const TIMEOUT_MS = 10_000;

export type SpeechAllowance = {
  used: number;
  limit: number;
  /** When the allowance next resets, in epoch ms; null when not reported. */
  resetsAt: number | null;
};

export type AllowanceFetch = (
  url: string,
  init: { method: "GET"; headers: Record<string, string>; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type SpeechAllowanceReader = () => Promise<SpeechAllowance | null>;

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export function createElevenLabsAllowanceReader(options: {
  apiKey: string;
  fetch?: AllowanceFetch;
  now?: () => number;
}): SpeechAllowanceReader {
  const fetchImpl: AllowanceFetch =
    options.fetch ?? ((url, init) => globalThis.fetch(url, { ...init, redirect: "error" }));
  const now = options.now ?? Date.now;
  let last: { at: number; value: SpeechAllowance | null } | null = null;
  let inFlight: Promise<SpeechAllowance | null> | null = null;

  async function read(): Promise<SpeechAllowance | null> {
    try {
      const response = await fetchImpl(SUBSCRIPTION_URL, {
        method: "GET",
        headers: { "xi-api-key": options.apiKey, Accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) return null;
      const body = (await response.json()) as Record<string, unknown> | null;
      if (!body || typeof body !== "object") return null;
      const used = count(body.character_count);
      const limit = count(body.character_limit);
      if (used === null || limit === null || limit === 0) return null;
      const reset = count(body.next_character_count_reset_unix);
      return { used, limit, resetsAt: reset === null ? null : reset * 1000 };
    } catch {
      return null;
    }
  }

  return async () => {
    const at = now();
    if (last) {
      const age = at - last.at;
      if (last.value && age < FRESH_MS) return last.value;
      if (!last.value && age < RETRY_AFTER_FAILURE_MS) return null;
    }
    inFlight ??= read().then((value) => {
      last = { at: now(), value };
      inFlight = null;
      return value;
    });
    return inFlight;
  };
}

/** Only when NOLAN's ElevenLabs voice is configured (key and voice id). */
export function createElevenLabsAllowanceReaderFromEnv(
  env = process.env,
): SpeechAllowanceReader | null {
  const apiKey = env.ELEVENLABS_API_KEY?.trim();
  if (!apiKey || !env.JARVIS_ELEVENLABS_VOICE_ID?.trim()) return null;
  return createElevenLabsAllowanceReader({ apiKey });
}
