import { ConvexHttpClient } from "convex/browser";

import { api } from "../../../convex/_generated/api.js";
import type { SpeechAllowanceReader } from "../../voice/elevenLabsAllowance.js";
import {
  httpRateLimitEntry,
  modelBudgetEntries,
  readProviderQuotaLimits,
  speechAllowanceEntry,
  voiceBrainEntry,
  type EnforcedLimit,
  type ProviderQuotaReadModel,
} from "./readModel.js";

type ModelBudgetRow = { provider: string; used: number; limit: number; periodMs: number };

export type LimitsSources = {
  /** The HTTP rate limiter registered on this app. */
  http: {
    usage(): { peak: number; overLimit: number; max: number; timeWindowMs: number };
  } | null;
  /** The voice conversation service, when the voice brain is configured. */
  voice: {
    usage(): { used: number; limit: number; windowMs: number; lastRateLimitedAt: number | null };
  } | null;
  /** Reads the store's model-call budget; `null` when the store has none (JSON). */
  modelBudget: (() => Promise<readonly ModelBudgetRow[]>) | null;
  /** NOLAN's ElevenLabs character allowance; absent when that voice is not configured. */
  speechAllowance?: SpeechAllowanceReader | null;
  now?: () => number;
};

export type LimitsReader = () => Promise<ProviderQuotaReadModel>;

/** Live Settings → Limits model. A failed store read is UNKNOWN, never OK. */
export function createLimitsReader(sources: LimitsSources): LimitsReader {
  const now = sources.now ?? Date.now;
  return async () => {
    const enforced: EnforcedLimit[] = [];
    if (sources.http) enforced.push(httpRateLimitEntry(sources.http.usage()));
    if (sources.voice) enforced.push(voiceBrainEntry(sources.voice.usage(), now()));
    if (sources.modelBudget) {
      let rows: readonly ModelBudgetRow[] | null;
      try {
        rows = await sources.modelBudget();
      } catch {
        rows = null;
      }
      enforced.push(...modelBudgetEntries(rows));
    }
    if (sources.speechAllowance) {
      let reading: Awaited<ReturnType<SpeechAllowanceReader>>;
      try {
        reading = await sources.speechAllowance();
      } catch {
        reading = null;
      }
      enforced.push(speechAllowanceEntry(reading));
    }
    return readProviderQuotaLimits(enforced);
  };
}

/** Same model with nothing enforced, for apps that never registered a reader. */
export const staticLimitsReader: LimitsReader = async () => readProviderQuotaLimits();

/** The store's model-call budget over Convex; `null` without a configured store. */
export function createModelBudgetReaderFromEnv():
  (() => Promise<readonly ModelBudgetRow[]>) | null {
  const convexUrl = process.env.CONVEX_URL;
  const serviceToken = process.env.JARVIS_SERVICE_TOKEN;
  if (!convexUrl || !serviceToken) return null;
  const client = new ConvexHttpClient(convexUrl);
  return () => client.query(api.developmentState.modelInvocationUsage, { serviceToken });
}
