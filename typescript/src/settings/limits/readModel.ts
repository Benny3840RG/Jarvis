/**
 * Settings → Limits read model.
 *
 * Two parts. "Enforced now" lists the limits Jarvis really enforces today
 * (HTTP request rate, the voice-brain call budget, the store's model-call
 * budget) with live usage read from where they are enforced. The provider
 * quota types below have no quota set: no durable quota store has been chosen,
 * so they are a known absence (NO LIMIT), never invented usage.
 */

export const LIMITS_PAGE_HREF = "/settings/limits" as const;

export const CHANGE_LIMIT_PHRASE = "CHANGE LIMIT";

export const QUOTA_CHIP_STATES = ["OK", "WARN", "STOPPED", "UNKNOWN", "NO LIMIT"] as const;

export type QuotaChipState = (typeof QUOTA_CHIP_STATES)[number];

export const PROVIDER_QUOTA_RESOURCES = [
  {
    id: "api-provider-rate",
    title: "API / provider rate",
    hitHard:
      "A hard stop on API / provider rate would refuse new provider calls. Calls already sent are not rolled back.",
  },
  {
    id: "concurrency",
    title: "Concurrency",
    hitHard:
      "A hard stop on concurrency would refuse new overlapping work. Work already running is not cancelled by this page.",
  },
  {
    id: "storage-backup",
    title: "Storage / backup",
    hitHard:
      "A hard stop on storage / backup would refuse new backup writes. Existing archives are not deleted by this page.",
  },
  {
    id: "retention",
    title: "Retention",
    hitHard:
      "A hard stop on retention would refuse new expiry. Stored records are not deleted by this page.",
  },
  {
    id: "delivery",
    title: "Delivery",
    hitHard:
      "A hard stop on delivery would refuse new sends. Messages already handed off are not recalled by this page.",
  },
] as const;

export type ProviderQuotaResourceId = (typeof PROVIDER_QUOTA_RESOURCES)[number]["id"];

export type ProviderQuotaResource = {
  id: ProviderQuotaResourceId;
  title: string;
  softLabel: "Soft";
  hardLabel: "Hard";
  hardStop: "No hard stop";
  chip: "NO LIMIT";
  used: null;
  limit: null;
  remaining: null;
  resetPeriod: "Unknown";
  hitHard: string;
  changeLimit: string;
};

export type NowChip = {
  count: 1;
  state: QuotaChipState;
  href: typeof LIMITS_PAGE_HREF;
  editable: false;
  label: string;
};

/** A limit Jarvis enforces today, read from where it is enforced. */
export type EnforcedLimit = {
  id: string;
  title: string;
  chip: QuotaChipState;
  used: number | null;
  limit: number | null;
  resetPeriod: string;
  detail: string;
};

export type ProviderQuotaReadModel = {
  store: "unread";
  enforced: false;
  enforcedLimits: readonly EnforcedLimit[];
  partial: "Partial OK";
  operatorOnly: true;
  banner: string;
  resetPeriod: "Unknown";
  resources: readonly ProviderQuotaResource[];
  nowChip: NowChip;
};

const SEVERITY: Record<QuotaChipState, number> = {
  STOPPED: 4,
  UNKNOWN: 3,
  WARN: 2,
  OK: 1,
  "NO LIMIT": 0,
};

const CHANGE_LIMIT_COPY =
  "Changing this limit is not saved. No quota store has been chosen, so no quota is set or enforced for it.";

export const LIMITS_STORE_BANNER =
  "Enforced now shows the limits Jarvis really enforces, with live usage. The quota types below have no quota set: no quota store has been chosen. This page is read-only. Partial OK.";

/**
 * One HUD projection. Fail closed: STOPPED outranks UNKNOWN, then WARN, then OK.
 * An unread quota outranks a soft warn. NO LIMIT is a known absence and ranks last.
 * An empty reading stays UNKNOWN. The chip is never an editor.
 */
export function projectNowChip(states: readonly QuotaChipState[]): NowChip {
  let state: QuotaChipState = "UNKNOWN";
  if (states.length > 0) {
    state = states[0];
    for (const candidate of states) {
      if (SEVERITY[candidate] > SEVERITY[state]) state = candidate;
    }
  }
  return {
    count: 1,
    state,
    href: LIMITS_PAGE_HREF,
    editable: false,
    label: `Limits · ${state}`,
  };
}

/**
 * The provider quota types have no quota set (NO LIMIT). The NOW chip is the
 * worst state across the enforced limits; with none it is UNKNOWN.
 */
export function readProviderQuotaLimits(
  enforcedLimits: readonly EnforcedLimit[] = [],
): ProviderQuotaReadModel {
  const resources: ProviderQuotaResource[] = PROVIDER_QUOTA_RESOURCES.map((resource) => ({
    id: resource.id,
    title: resource.title,
    softLabel: "Soft",
    hardLabel: "Hard",
    hardStop: "No hard stop",
    chip: "NO LIMIT",
    used: null,
    limit: null,
    remaining: null,
    resetPeriod: "Unknown",
    hitHard: resource.hitHard,
    changeLimit: CHANGE_LIMIT_COPY,
  }));
  return {
    store: "unread",
    enforced: false,
    partial: "Partial OK",
    operatorOnly: true,
    banner: LIMITS_STORE_BANNER,
    resetPeriod: "Unknown",
    enforcedLimits,
    resources,
    nowChip: projectNowChip(enforcedLimits.map((limit) => limit.chip)),
  };
}

const WARN_RATIO = 0.8;

/** OK below 80% of the cap, WARN from 80%, STOPPED at or over the cap. */
export function usageState(used: number, limit: number): QuotaChipState {
  if (limit <= 0) return "UNKNOWN";
  if (used >= limit) return "STOPPED";
  if (used >= limit * WARN_RATIO) return "WARN";
  return "OK";
}

function period(ms: number): string {
  if (ms % 3_600_000 === 0)
    return ms === 3_600_000 ? "Rolling hour" : `Every ${ms / 3_600_000} hours`;
  if (ms % 60_000 === 0) return ms === 60_000 ? "Every minute" : `Every ${ms / 60_000} minutes`;
  return `Every ${Math.round(ms / 1000)} seconds`;
}

export function httpRateLimitEntry(reading: {
  peak: number;
  overLimit: number;
  max: number;
  timeWindowMs: number;
}): EnforcedLimit {
  return {
    id: "http-request-rate",
    title: "HTTP request rate (per caller)",
    chip: reading.overLimit > 0 ? "STOPPED" : usageState(reading.peak, reading.max),
    used: reading.peak,
    limit: reading.max,
    resetPeriod: period(reading.timeWindowMs),
    detail:
      reading.overLimit > 0
        ? `${reading.overLimit} caller${reading.overLimit === 1 ? " is" : "s are"} over the limit right now and get "Too Many Requests".`
        : `The busiest caller has made ${reading.peak} of ${reading.max} requests in this window.`,
  };
}

const RECENT_RATE_LIMIT_MS = 10 * 60_000;

export function voiceBrainEntry(
  reading: { used: number; limit: number; windowMs: number; lastRateLimitedAt: number | null },
  now: number,
): EnforcedLimit {
  let chip = usageState(reading.used, reading.limit);
  const recent =
    reading.lastRateLimitedAt !== null && now - reading.lastRateLimitedAt < RECENT_RATE_LIMIT_MS;
  if (recent && chip === "OK") chip = "WARN";
  const when =
    reading.lastRateLimitedAt === null
      ? "No voice turn has been refused for rate since Jarvis started."
      : `A voice turn was last refused for rate at ${new Date(reading.lastRateLimitedAt).toISOString().slice(11, 16)} UTC.`;
  return {
    id: "voice-brain-calls",
    title: "Voice brain calls",
    chip,
    used: reading.used,
    limit: reading.limit,
    resetPeriod: period(reading.windowMs),
    detail: `${reading.used} of ${reading.limit} model calls used in the last hour. ${when}`,
  };
}

export function modelBudgetEntries(
  rows: ReadonlyArray<{ provider: string; used: number; limit: number; periodMs: number }> | null,
): EnforcedLimit[] {
  if (rows === null) {
    return [
      {
        id: "model-calls",
        title: "Development model calls",
        chip: "UNKNOWN",
        used: null,
        limit: null,
        resetPeriod: "Unknown",
        detail: "The store's model-call budget could not be read.",
      },
    ];
  }
  return rows.map((row) => ({
    id: `model-calls-${row.provider}`,
    title: `Development model calls · ${row.provider}`,
    chip: usageState(row.used, row.limit),
    used: row.used,
    limit: row.limit,
    resetPeriod: period(row.periodMs),
    detail: `${row.used} of ${row.limit} development model calls used in this window, enforced by the store.`,
  }));
}

/**
 * NOLAN's ElevenLabs character allowance. `null` is an unread allowance
 * (UNKNOWN). WARN from 80% used, STOPPED when it is gone: the HUD then speaks
 * in the browser voice until the allowance resets.
 */
export function speechAllowanceEntry(
  reading: { used: number; limit: number; resetsAt: number | null } | null,
): EnforcedLimit {
  if (reading === null) {
    return {
      id: "voice-characters",
      title: "NOLAN voice characters (ElevenLabs)",
      chip: "UNKNOWN",
      used: null,
      limit: null,
      resetPeriod: "Unknown",
      detail: "The ElevenLabs allowance could not be read.",
    };
  }
  const left = Math.max(0, reading.limit - reading.used);
  const resets =
    reading.resetsAt === null ? null : new Date(reading.resetsAt).toISOString().slice(0, 10);
  const chip = usageState(reading.used, reading.limit);
  const after =
    chip === "STOPPED"
      ? " NOLAN is using the browser voice until it resets."
      : chip === "WARN"
        ? " Running low."
        : "";
  return {
    id: "voice-characters",
    title: "NOLAN voice characters (ElevenLabs)",
    chip,
    used: reading.used,
    limit: reading.limit,
    resetPeriod: resets === null ? "Monthly" : `Monthly, next ${resets}`,
    detail: `${left.toLocaleString("en-AU")} of ${reading.limit.toLocaleString("en-AU")} characters left this month.${after}`,
  };
}
