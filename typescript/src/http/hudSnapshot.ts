import { readLifecycleQuoteRegister } from "../briefs/lifecycleBriefQuotes.js";
import { composeDailyBrief } from "../briefs/brief.js";
import { readLiveWorkPipeline, type DevelopmentLiveWorkSource } from "../development/liveWork.js";
import type { ToolActionService } from "../actions/toolActions.js";
import type { DashboardSnapshot, HudApprovalsSummary } from "../mcp/jarvisApiClient.js";
import {
  readActivityTimelinePage,
  type ActivityEventReader,
} from "../operations/activityTimeline.js";
import { buildOperationsInbox } from "../operations/operationsInbox.js";
import { quoteFollowUps } from "../quotes/quoteFollowUp.js";
import type { PersistenceProvider } from "../persistence/persistence.js";
import { publicReminder, publicTask } from "../persistence/publicRecords.js";
import type { AssetStore } from "../assets/asset.js";
import type { EnquiryStore } from "../enquiries/enquiry.js";
import type { ErrandStore } from "../errands/errand.js";
import type { WorkbenchView } from "../workbench/workbenchService.js";
import type { InvoiceStore } from "../invoices/invoice.js";
import type { ProjectStore } from "../projects/project.js";
import type { QuoteStore } from "../quotes/quote.js";
import type { QuoteDeliveryRepository } from "../quotes/quoteDeliveryRepository.js";
import type { QuoteRepository } from "../quotes/quoteRepository.js";
import { resolveReminderTimezone } from "../reminders/due.js";
import type { CredentialsRuntime } from "../settings/credentialsStatus.js";
import type { LimitsReader } from "../settings/limits/liveLimits.js";
import type { HudLimitsChip } from "../mcp/jarvisApiClient.js";
import type { HudHostTelemetry } from "./hostTelemetry.js";
import type { HudDevelopmentStatus, HudNetworkTelemetry } from "../mcp/jarvisApiClient.js";
import type { HttpAppConfig } from "./config.js";
import type { SystemStatusService } from "./systemStatusService.js";

const ACTIVITY_UNAVAILABLE =
  "The operations activity timeline requires the configured Convex persistence provider.";
const LIVE_WORK_UNAVAILABLE = "Development Live Work requires configured Convex persistence.";
const APPROVALS_UNAVAILABLE =
  "Governed ToolAction proposals require configured Convex persistence.";
const APPROVALS_READ_FAILED = "Governed ToolAction proposals could not be read.";
/** Presence only needs "any pending"; the cap keeps the read bounded. */
const APPROVALS_COUNT_LIMIT = 100;

export type HudSnapshotSources = {
  status: SystemStatusService;
  persistence: PersistenceProvider;
  config: HttpAppConfig;
  projects: ProjectStore;
  quotes: QuoteStore;
  assets: AssetStore;
  enquiries: EnquiryStore;
  invoices: InvoiceStore;
  errands: ErrandStore;
  quoteRepository: QuoteRepository | null;
  quoteDeliveryRepository: QuoteDeliveryRepository | null;
  activity: ActivityEventReader | null;
  liveWork: DevelopmentLiveWorkSource | null;
  credentials: CredentialsRuntime;
  /** Settings → Limits reader; only its NOW chip rides on the snapshot. */
  limits?: LimitsReader | null;
  /** Live readings from the machine NOLAN runs on (Focus gauges, AUX TELEMETRY). */
  host?: (() => Promise<HudHostTelemetry>) | null;
  /** DEV STATUS: GitHub `main`, CI and open PRs against the running commit. */
  development?: (() => Promise<HudDevelopmentStatus>) | null;
  /** NETWORK INTEGRITY: internet, Convex, Wi-Fi, LAN and Tailscale. */
  network?: (() => Promise<HudNetworkTelemetry>) | null;
  toolActions: ToolActionService | null;
  /** NOLAN job workbench view; a failed read is left off (unknown). */
  workbench?: (() => Promise<WorkbenchView>) | null;
};

async function readApprovals(service: ToolActionService | null): Promise<HudApprovalsSummary> {
  if (!service?.countProposed) return { status: "unavailable", reason: APPROVALS_UNAVAILABLE };
  try {
    const { count, capped } = await service.countProposed({ limit: APPROVALS_COUNT_LIMIT });
    return { status: "ready", proposedCount: count, capped };
  } catch {
    return { status: "unavailable", reason: APPROVALS_READ_FAILED };
  }
}

/**
 * In-process read of the operator dashboard. Fingerprints only: the credentials
 * runtime's public status is copied, never the service token or digests.
 * A failed inbox read is `null`. A missing activity or live-work source is the
 * same unavailable body those HTTP routes already return.
 */
/** The NOW chip only. A failed read is UNKNOWN, never OK. */
async function readLimitsChip(reader: LimitsReader): Promise<HudLimitsChip> {
  try {
    const { nowChip } = await reader();
    return { state: nowChip.state, label: nowChip.label };
  } catch {
    return { state: "UNKNOWN", label: "Limits · UNKNOWN" };
  }
}

/** A failed optional read is left off the snapshot, which the HUD shows as UNKNOWN. */
async function readOptional<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch {
    return null;
  }
}

export async function readHudSnapshot(input: HudSnapshotSources): Promise<DashboardSnapshot> {
  const timezone = resolveReminderTimezone(input.config.timezone);
  const now = Date.now();
  const registerPromise = input.quoteRepository
    ? readLifecycleQuoteRegister(input.quoteRepository, input.quoteDeliveryRepository)
    : null;
  const [tasks, reminders, projects, flatQuotes, assets, enquiries, invoices, errands, register] =
    await Promise.all([
      input.persistence.listTasks().then((rows) => rows.map(publicTask)),
      input.persistence.listReminders().then((rows) => rows.map(publicReminder)),
      input.projects.list(),
      registerPromise ? Promise.resolve([]) : input.quotes.list(),
      input.assets.list(),
      input.enquiries.list({ status: "open" }),
      input.invoices.list(),
      input.errands.list(),
      registerPromise ?? Promise.resolve(null),
    ]);
  const quotes = register ? register.quotes : flatQuotes;
  const quoteRegister: DashboardSnapshot["quoteRegister"] = register
    ? { status: "ready", quotes: register.summaries }
    : { status: "unavailable", quotes: [] };
  const brief = composeDailyBrief({
    now,
    timezone,
    tasks,
    reminders,
    projects,
    quotes,
    assets,
    enquiries,
    invoices,
    errands,
  });
  let inbox: DashboardSnapshot["inbox"];
  try {
    inbox = await buildOperationsInbox({
      now,
      listReminders: () => input.persistence.listReminders(),
      listAssets: () => input.assets.list(),
      // The register was already read above; follow-ups reuse it, no second read.
      ...(register
        ? {
            listQuoteFollowUps: async () => quoteFollowUps(register.summaries, now, { timezone }),
          }
        : {}),
    });
  } catch {
    inbox = null;
  }
  const activity = input.activity
    ? await readActivityTimelinePage({ reader: input.activity, cursor: null, limit: 5 })
    : { status: "unavailable" as const, reason: ACTIVITY_UNAVAILABLE };
  const liveWork = input.liveWork
    ? await readLiveWorkPipeline({ source: input.liveWork })
    : { status: "unavailable" as const, reason: LIVE_WORK_UNAVAILABLE };
  const [host, development, network, workbench] = await Promise.all([
    input.host ? readOptional(input.host) : null,
    input.development ? readOptional(input.development) : null,
    input.network ? readOptional(input.network) : null,
    input.workbench ? readOptional(input.workbench) : null,
  ]);
  return {
    status: await input.status.inspect(),
    tasks,
    reminders,
    brief,
    quoteRegister,
    inbox,
    activity,
    liveWork,
    credentials: input.credentials.status,
    approvals: await readApprovals(input.toolActions),
    ...(input.limits ? { limits: await readLimitsChip(input.limits) } : {}),
    ...(host ? { host } : {}),
    ...(development ? { development } : {}),
    ...(network ? { network } : {}),
    ...(workbench ? { workbench } : {}),
    counts: {
      activeTasks: tasks.filter((task) => !task.completed).length,
      completedTasks: tasks.filter((task) => task.completed).length,
      reminders: reminders.length,
    },
  };
}
