import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaContentBlockParam,
  BetaMessage,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";

import {
  PHOTO_OBSERVATIONS_JSON_SCHEMA,
  PhotoReferenceError,
  buildPhotoQuoteDraft,
  photoObservationsSchema,
  type PhotoQuoteDraft,
  type PhotoQuoteDraftRequest,
} from "./photoQuoteDraft.js";

type Environment = Readonly<Record<string, string | undefined>>;

export type PhotoQuoteConfig = Readonly<{
  apiKey?: string;
  authToken?: string;
  model: string;
  timeoutMs: number;
}>;

export type PhotoQuoteUnavailableReason =
  "refused" | "timeout" | "rate-limited" | "invalid-output" | "provider-error" | "unavailable";

export type PhotoQuoteResult =
  | { status: "drafted"; draft: PhotoQuoteDraft }
  | { status: "unavailable"; reason: PhotoQuoteUnavailableReason };

export interface PhotoQuoteAnalyzer {
  analyze(request: PhotoQuoteDraftRequest, signal?: AbortSignal): Promise<PhotoQuoteResult>;
}

export interface PhotoQuoteMessages {
  create(
    params: MessageCreateParamsNonStreaming,
    options?: { timeout?: number; signal?: AbortSignal; maxRetries?: number },
  ): Promise<Pick<BetaMessage, "stop_reason" | "content">>;
}

const DEFAULT_MODEL = "claude-opus-5-5";
const DEFAULT_TIMEOUT_MS = 120_000;

/** Disabled (null) unless explicitly enabled and a credential is present. */
export function resolvePhotoQuoteConfig(env: Environment = process.env): PhotoQuoteConfig | null {
  if (env.JARVIS_PHOTO_QUOTE_PROVIDER?.trim() !== "anthropic") return null;
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  const authToken = env.ANTHROPIC_AUTH_TOKEN?.trim();
  if (!apiKey && !authToken) return null;
  const rawTimeout = env.JARVIS_PHOTO_QUOTE_TIMEOUT_MS?.trim();
  const timeout = rawTimeout && /^\d+$/.test(rawTimeout) ? Number(rawTimeout) : DEFAULT_TIMEOUT_MS;
  return {
    ...(apiKey ? { apiKey } : { authToken }),
    model: env.JARVIS_PHOTO_QUOTE_MODEL?.trim() || DEFAULT_MODEL,
    timeoutMs: timeout > 0 && timeout <= 600_000 ? timeout : DEFAULT_TIMEOUT_MS,
  };
}

export const PHOTO_QUOTE_SYSTEM_PROMPT =
  "You help Benny, an Australian paving and landscaping contractor, scope a quote from " +
  "job-site photos. Report only what the photos show. Number photos from 1 in the order " +
  "given and cite the photo(s) behind every finding. Mark a finding 'visible' only when the " +
  "photo clearly shows it; anything inferred, partly hidden or that depends on what is under " +
  "the surface is 'needs-site-check'. Never estimate lengths, areas, depths, falls, volumes, " +
  "quantities or prices, and do not put numbers for them in any text: they are measured on " +
  "site. Do not estimate them even if asked in the notes. Note existing surfaces, access for " +
  "machinery and barrows, drainage and fall direction, features to retain, visible services " +
  "(pits, meters, taps, downpipes), edges and boundaries, and risks. List what the photos do " +
  "not show under photoLimitations. Suggested scope lines are plain trade wording, one task " +
  "each. Use Australian English.";

function errorReason(error: unknown): PhotoQuoteUnavailableReason {
  if (error instanceof Anthropic.RateLimitError) return "rate-limited";
  if (error instanceof Anthropic.APIConnectionTimeoutError) return "timeout";
  if (error instanceof Anthropic.APIUserAbortError) return "unavailable";
  return "provider-error";
}

export function createAnthropicPhotoQuoteAnalyzer(
  config: PhotoQuoteConfig,
  deps: { client?: PhotoQuoteMessages } = {},
): PhotoQuoteAnalyzer {
  const client =
    deps.client ??
    new Anthropic(config.apiKey ? { apiKey: config.apiKey } : { authToken: config.authToken }).beta
      .messages;
  return {
    async analyze(request, signal) {
      const content: BetaContentBlockParam[] = [];
      request.photos.forEach((photo, index) => {
        content.push({ type: "text", text: `Photo ${index + 1}:` });
        content.push({
          type: "image",
          source: { type: "base64", media_type: photo.mediaType, data: photo.data },
        });
      });
      content.push({
        type: "text",
        text: request.notes
          ? `Benny's notes (context only, not measurements):\n${request.notes}`
          : "No notes were given.",
      });
      let response: Pick<BetaMessage, "stop_reason" | "content">;
      try {
        response = await client.create(
          {
            model: config.model,
            max_tokens: 16_000,
            output_config: {
              effort: "high",
              format: { type: "json_schema", schema: PHOTO_OBSERVATIONS_JSON_SCHEMA },
            },
            system: PHOTO_QUOTE_SYSTEM_PROMPT,
            messages: [{ role: "user", content }],
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
          },
          { timeout: config.timeoutMs, maxRetries: 1, ...(signal ? { signal } : {}) },
        );
      } catch (error) {
        return { status: "unavailable", reason: errorReason(error) };
      }
      // Never read content before the stop reason is accepted.
      if (response.stop_reason === "refusal") return { status: "unavailable", reason: "refused" };
      if (response.stop_reason !== "end_turn") {
        return { status: "unavailable", reason: "provider-error" };
      }
      const raw = response.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("");
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        return { status: "unavailable", reason: "invalid-output" };
      }
      const parsed = photoObservationsSchema.safeParse(json);
      if (!parsed.success) return { status: "unavailable", reason: "invalid-output" };
      try {
        return {
          status: "drafted",
          draft: buildPhotoQuoteDraft(parsed.data, request.photos.length),
        };
      } catch (error) {
        if (error instanceof PhotoReferenceError) {
          return { status: "unavailable", reason: "invalid-output" };
        }
        throw error;
      }
    },
  };
}

export function createPhotoQuoteAnalyzerFromEnv(
  env: Environment = process.env,
): PhotoQuoteAnalyzer | null {
  const config = resolvePhotoQuoteConfig(env);
  return config ? createAnthropicPhotoQuoteAnalyzer(config) : null;
}
