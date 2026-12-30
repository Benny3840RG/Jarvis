import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

import type { DailyBrief } from "../briefs/brief.js";
import type { RegisterQuoteSummary } from "../briefs/lifecycleBriefQuotes.js";
import type { ActivityTimelineResult } from "../operations/activityTimeline.js";
import type { LiveWorkResult } from "../development/liveWork.js";
import type { OperationsInbox } from "../operations/operationsInbox.js";
import type { Client, ClientInput, ClientUpdate } from "../clients/client.js";
import type { Errand, ErrandInput, ErrandUpdate } from "../errands/errand.js";
import type { Build, BuildInput, BuildUpdate } from "../builds/build.js";
import type { BuildLogEntry, BuildLogInput, BuildLogUpdate } from "../buildLog/buildLogEntry.js";
import type { Upgrade, UpgradeInput, UpgradeUpdate } from "../upgrades/upgrade.js";
import type { AssetInput, AssetUpdate } from "../assets/asset.js";
import type { AssetView } from "../assets/assetView.js";
import type { Preference, PreferenceInput, PreferenceUpdate } from "../preferences/preference.js";
import type { Project, ProjectInput, ProjectUpdate } from "../projects/project.js";
import type { Property, PropertyInput, PropertyUpdate } from "../properties/property.js";
import type {
  Enquiry,
  EnquiryConversionInput,
  EnquiryConversionResult,
  EnquiryInput,
  EnquiryStatus,
  EnquiryUpdate,
} from "../enquiries/enquiry.js";
import type { Invoice, InvoiceInput, InvoiceStatus, InvoiceUpdate } from "../invoices/invoice.js";
import type { QuoteSnapshot } from "../quotes/quoteLifecycle.js";
import type {
  CreateQuoteInput,
  QuoteSummary,
  UpdateQuoteDraftInput,
} from "../quotes/quoteRepository.js";
import type { ToolAction, ToolActionState } from "../actions/toolActions.js";
import type { SystemStatus } from "../http/contracts.js";
import type { SituationSnapshot } from "../situation/situationSnapshot.js";
import type { OperatorGeneralSettings } from "../reminders/due.js";
import type { CredentialsStatus } from "../settings/credentialsStatus.js";
import type {
  PersistenceActionInput,
  PersistenceActionResult,
  PersistenceSettingsView,
} from "../settings/persistenceSettings.js";
import type { Reminder, Task } from "../persistence/persistence.js";
import type { PublicReminder, PublicTask } from "../persistence/publicRecords.js";
import type { TaskUpdate } from "../persistence/updates.js";
import { resolveMcpBackendDeadlineMs, type JarvisApiConfig } from "./config.js";
import { currentMcpRequestSignal } from "./requestSignal.js";
import { stableRoute, type SentryRuntime } from "../observability/sentry.js";
import type { VoiceCommand } from "../voice/voiceCommands.js";
import type { VoiceWriteCapture } from "../voice/voiceSafeWrite.js";

export type ReminderRequestUpdate = {
  title?: string;
  due?: { text: string; timezone?: string } | null;
};

import type { WorkbenchView } from "../workbench/workbenchService.js";

export type HudLimitsChip = {
  state: "OK" | "WARN" | "STOPPED" | "UNKNOWN" | "NO LIMIT";
  label: string;
};

export type DashboardSnapshot = {
  status: SystemStatus;
  tasks: PublicTask[];
  reminders: PublicReminder[];
  brief: DailyBrief;
  quoteRegister: {
    status: "ready" | "unavailable";
    /** The loopback HUD snapshot adds `validUntil` and `sent`; the MCP path carries plain summaries. */
    quotes: RegisterQuoteSummary[];
  };
  /** `null` means the inbox endpoint itself could not be reached — distinct from an empty inbox. */
  inbox: OperationsInbox | null;
  /** `null` means the activity endpoint itself could not be reached — distinct from `{status: "unavailable"}`. */
  activity: ActivityTimelineResult | null;
  /** `null` means the live-work endpoint itself could not be reached — distinct from `{status: "unavailable"}`. */
  liveWork: LiveWorkResult | null;
  /** `null` means the credentials endpoint itself could not be reached. */
  credentials: CredentialsStatus | null;
  /**
   * Governed ToolAction proposals awaiting approval. Only the loopback HUD
   * snapshot reads this; the MCP dashboard omits it, which the HUD shows as unknown.
   */
  approvals?: HudApprovalsSummary;
  /** Settings → Limits NOW chip. Only the loopback HUD snapshot reads this. */
  limits?: HudLimitsChip;
  /** Live host readings for the Focus gauges. Only the loopback HUD snapshot reads this. */
  host?: HudHostTelemetry;
  /** DEV STATUS plate. Only the loopback HUD snapshot reads this. */
  development?: HudDevelopmentStatus;
  /** NETWORK INTEGRITY plate. Only the loopback HUD snapshot reads this. */
  network?: HudNetworkTelemetry;
  /** NOLAN job workbench (Job draft panel). Only the loopback HUD snapshot reads this; absent means unknown. */
  workbench?: WorkbenchView;
  counts: {
    activeTasks: number;
    completedTasks: number;
    reminders: number;
  };
};

/**
 * Readings from the machine NOLAN runs on, for the HUD Focus gauges and the
 * AUX TELEMETRY plate. Every field is read live; a sensor this host does not
 * expose is `null` (shown as "no sensor"), never a guessed number.
 */
export type HudHostTelemetry = {
  readAt: string;
  /** 1-minute load average as a share of CPU cores, clamped to 0–100. */
  cpu: { percent: number; load1: number; cores: number };
  /** Used = total − available (MemAvailable on Linux). */
  memory: { percent: number; usedBytes: number; totalBytes: number };
  /** Hottest CPU/board thermal reading, °C. */
  temperatureC: number | null;
  fanRpm: number | null;
  disk: { percent: number; freeBytes: number; totalBytes: number } | null;
  power: {
    source: "ac" | "battery" | null;
    batteryPercent: number | null;
    batteryStatus: string | null;
  };
  uptimeSeconds: number;
};

/** DEV STATUS plate: `main`, its CI and open PRs from GitHub, against the commit this NOLAN runs. */
export type HudDevelopmentStatus = {
  repository: string;
  readAt: string;
  deployed: { sha: string; matchesMain: boolean | null; behindBy: number | null };
  main: { sha: string; title: string; committedAt: string } | null;
  ci: { state: "passing" | "failing" | "running" | "none"; failing: string[] } | null;
  openPullRequests: number | null;
  /** Set when GitHub could not be read; the unread fields stay null. */
  error?: string;
  /** Set when GitHub's unauthenticated rate limit is spent: no call is made before this time. */
  rateLimitedUntil?: string;
};

/** NETWORK INTEGRITY plate: live reachability and link readings from the host. */
export type HudNetworkTelemetry = {
  readAt: string;
  internet: { reachable: boolean; ms: number | null };
  /** Null when persistence is not Convex. */
  convex: { reachable: boolean; ms: number | null; host: string } | null;
  /** Null on a wired link or when the host reports no wireless stats. */
  wifi: { interface: string; qualityPercent: number; signalDbm: number } | null;
  lan: { interface: string; address: string | null; gateway: string } | null;
  /** Null when Tailscale is not installed on this host. */
  tailscale: { up: boolean; address: string | null } | null;
};

export type HudApprovalsSummary =
  | { status: "ready"; proposedCount: number; capped: boolean }
  | { status: "unavailable"; reason: string };

type DataResponse<T> = { data: T };
type ListResponse<T> = { data: T[]; count: number };

type ProblemDetails = {
  type?: unknown;
  title?: unknown;
  status?: unknown;
  detail?: unknown;
  requestId?: unknown;
};

export class JarvisApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly problemType: string | null,
    readonly requestId: string | null,
  ) {
    super(message);
    this.name = "JarvisApiError";
  }
}

type FetchLike = typeof fetch;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeProblem(payload: unknown): ProblemDetails | null {
  return isRecord(payload) ? payload : null;
}

function textField(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** Appends only the defined filter values as an encoded query string. */
function withQuery(path: string, filter: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) {
    if (value !== undefined) params.set(key, value);
  }
  const query = params.toString();
  return query.length > 0 ? `${path}?${query}` : path;
}

function parseJson(text: string): unknown {
  if (text.trim().length === 0) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** The parts of a voice dispatch a written reply is built from. */
export type ConversationTextDispatch = {
  decision: string;
  reply?: string;
  answer?: string;
  reason?: string;
  conversationReason?: string;
  toolActionId?: string;
  projectId?: string;
  command?: VoiceCommand;
  capture?: VoiceWriteCapture & { title: string };
};

type LinkedDeadline = {
  signal: AbortSignal;
  dispose: () => void;
  abortedByCaller: () => boolean;
};

export class JarvisApiClient {
  private readonly deadlineMs: number;

  constructor(
    private readonly config: JarvisApiConfig,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly observability?: SentryRuntime,
  ) {
    this.deadlineMs = resolveMcpBackendDeadlineMs(config.backendDeadlineMs);
  }

  private linkDeadline(parents: readonly AbortSignal[]): LinkedDeadline {
    const controller = new AbortController();
    const onAbort = () => {
      if (!controller.signal.aborted) controller.abort();
    };
    for (const parent of parents) {
      if (parent.aborted) onAbort();
      else parent.addEventListener("abort", onAbort, { once: true });
    }
    const timeout = setTimeout(onAbort, this.deadlineMs);
    return {
      signal: controller.signal,
      dispose: () => {
        clearTimeout(timeout);
        for (const parent of parents) parent.removeEventListener("abort", onAbort);
      },
      abortedByCaller: () => parents.some((parent) => parent.aborted),
    };
  }

  private async request<T>(
    method: string,
    path: string,
    options: { body?: unknown; idempotencyKey?: string; signal?: AbortSignal } = {},
  ): Promise<T> {
    const startedAt = performance.now();
    const route = stableRoute(path);
    let statusCode = 0;
    const parents = [options.signal, currentMcpRequestSignal()].filter(
      (signal): signal is AbortSignal => signal !== undefined,
    );
    const deadline = this.linkDeadline(parents);
    try {
      const url = new URL(path.replace(/^\//, ""), this.config.baseUrl);
      const headers: Record<string, string> = {
        Accept: "application/json",
        Authorization: `Bearer ${this.config.serviceToken}`,
        "X-Request-Id": `mcp-${randomUUID()}`,
      };
      if (options.body !== undefined) headers["Content-Type"] = "application/json";
      if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;

      let response: Response;
      let text: string;
      try {
        response = await this.fetchImpl(url, {
          method,
          headers,
          ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
          signal: deadline.signal,
        });
        statusCode = response.status;
        text = await response.text();
      } catch (error: unknown) {
        if (deadline.abortedByCaller()) {
          statusCode = 499;
          throw new JarvisApiError(
            "NOLAN API request was cancelled.",
            499,
            "urn:jarvis:problem:mcp-backend-cancelled",
            null,
          );
        }
        if (deadline.signal.aborted) {
          statusCode = 504;
          throw new JarvisApiError(
            "NOLAN API request exceeded the MCP backend deadline.",
            504,
            "urn:jarvis:problem:mcp-backend-deadline",
            null,
          );
        }
        const message = error instanceof Error ? error.message : String(error);
        throw new JarvisApiError(`NOLAN API network request failed: ${message}`, 503, null, null);
      } finally {
        deadline.dispose();
      }

      const payload = parseJson(text);
      if (!response.ok) {
        const problem = safeProblem(payload);
        const title = textField(problem?.title);
        const detail = textField(problem?.detail);
        const message =
          [title, detail].filter(Boolean).join(": ") ||
          `NOLAN API returned HTTP ${response.status}.`;
        throw new JarvisApiError(
          message,
          response.status,
          textField(problem?.type),
          textField(problem?.requestId),
        );
      }
      if (payload === null) {
        throw new JarvisApiError(
          "NOLAN API returned an empty or non-JSON success response.",
          502,
          null,
          null,
        );
      }
      return payload as T;
    } catch (error: unknown) {
      if (statusCode >= 500 || statusCode === 0) {
        if (this.observability) {
          void this.observability
            .captureError(error, {
              operation: "mcp.tool",
              route,
              method,
              tags: { status_code: String(statusCode || 503) },
            })
            .catch(() => {});
        }
      }
      throw error;
    } finally {
      if (this.observability) {
        void this.observability
          .recordMeasurement({
            operation: "mcp.tool",
            durationMs: performance.now() - startedAt,
            success: statusCode >= 200 && statusCode < 400,
            tags: { method, route, status_code: String(statusCode || 503) },
          })
          .catch(() => {});
      }
    }
  }

  async getStatus(): Promise<SystemStatus> {
    return this.request<SystemStatus>("GET", "/api/v1/status");
  }

  async getSituationSnapshot(): Promise<SituationSnapshot> {
    return this.request<SituationSnapshot>("GET", "/api/v1/situation");
  }

  async getOperatorGeneralSettings(): Promise<OperatorGeneralSettings> {
    return this.request<OperatorGeneralSettings>("GET", "/api/v1/settings/general");
  }

  async getPersistenceSettings(): Promise<PersistenceSettingsView> {
    return this.request<PersistenceSettingsView>("GET", "/api/v1/settings/persistence");
  }

  async runPersistenceSettingsAction(
    body: PersistenceActionInput,
  ): Promise<PersistenceActionResult> {
    return this.request<PersistenceActionResult>("POST", "/api/v1/settings/persistence/actions", {
      body,
    });
  }

  async listTasks(): Promise<Task[]> {
    return (await this.request<ListResponse<Task>>("GET", "/api/v1/tasks")).data;
  }

  async getTask(taskId: string): Promise<Task> {
    return (
      await this.request<DataResponse<Task>>("GET", `/api/v1/tasks/${encodeURIComponent(taskId)}`)
    ).data;
  }

  /** Stage one captured change for owner approval. It never approves. */
  async stageCaptureProposal(body: {
    channel: "telegram";
    messageRef: string;
    kind: "task" | "reminder";
    title: string;
    category?: string;
    dueRaw?: string;
  }): Promise<{ toolActionId: string; projectId: string; state: string; replayed: boolean }> {
    return this.request("POST", "/api/v1/capture/proposals", { body });
  }

  /** Open a conversation with NOLAN on the client profile. It lapses after 30 idle minutes. */
  async openConversation(): Promise<{ sessionId: string }> {
    return this.request("POST", "/api/v1/voice/sessions", { body: { profile: "client" } });
  }

  /** One written message to NOLAN. A change it asks for is staged for approval, never saved. */
  async sendConversationText(
    sessionId: string,
    text: string,
    signal?: AbortSignal,
  ): Promise<{ dispatch: ConversationTextDispatch }> {
    return this.request(
      "POST",
      `/api/v1/voice/sessions/${encodeURIComponent(sessionId)}/utterances`,
      {
        body: { transcript: text, isFinal: true, addressed: "text" },
        ...(signal ? { signal } : {}),
      },
    );
  }

  async createTask(title: string, category?: string): Promise<Task> {
    return (
      await this.request<DataResponse<Task>>("POST", "/api/v1/tasks", {
        body: { title, ...(category === undefined ? {} : { category }) },
        idempotencyKey: `mcp-${randomUUID()}`,
      })
    ).data;
  }

  async updateTask(taskId: string, update: TaskUpdate): Promise<Task> {
    return (
      await this.request<DataResponse<Task>>(
        "PATCH",
        `/api/v1/tasks/${encodeURIComponent(taskId)}`,
        { body: update },
      )
    ).data;
  }

  async completeTask(taskId: string): Promise<Task> {
    return (
      await this.request<DataResponse<Task>>(
        "POST",
        `/api/v1/tasks/${encodeURIComponent(taskId)}/complete`,
      )
    ).data;
  }

  async deleteTask(taskId: string): Promise<Task> {
    return (
      await this.request<DataResponse<Task>>(
        "DELETE",
        `/api/v1/tasks/${encodeURIComponent(taskId)}`,
      )
    ).data;
  }

  async listReminders(): Promise<Reminder[]> {
    return (await this.request<ListResponse<Reminder>>("GET", "/api/v1/reminders")).data;
  }

  async getReminder(reminderId: string): Promise<Reminder> {
    return (
      await this.request<DataResponse<Reminder>>(
        "GET",
        `/api/v1/reminders/${encodeURIComponent(reminderId)}`,
      )
    ).data;
  }

  async createReminder(
    title: string,
    due?: { text: string; timezone?: string },
  ): Promise<Reminder> {
    return (
      await this.request<DataResponse<Reminder>>("POST", "/api/v1/reminders", {
        body: { title, ...(due === undefined ? {} : { due }) },
        idempotencyKey: `mcp-${randomUUID()}`,
      })
    ).data;
  }

  async updateReminder(reminderId: string, update: ReminderRequestUpdate): Promise<Reminder> {
    return (
      await this.request<DataResponse<Reminder>>(
        "PATCH",
        `/api/v1/reminders/${encodeURIComponent(reminderId)}`,
        { body: update },
      )
    ).data;
  }

  async deleteReminder(reminderId: string): Promise<Reminder> {
    return (
      await this.request<DataResponse<Reminder>>(
        "DELETE",
        `/api/v1/reminders/${encodeURIComponent(reminderId)}`,
      )
    ).data;
  }

  async listClients(): Promise<Client[]> {
    return (await this.request<ListResponse<Client>>("GET", "/api/v1/clients")).data;
  }

  async getClient(clientId: string): Promise<Client> {
    return (
      await this.request<DataResponse<Client>>(
        "GET",
        `/api/v1/clients/${encodeURIComponent(clientId)}`,
      )
    ).data;
  }

  async createClient(input: ClientInput): Promise<Client> {
    return (await this.request<DataResponse<Client>>("POST", "/api/v1/clients", { body: input }))
      .data;
  }

  async updateClient(clientId: string, update: ClientUpdate): Promise<Client> {
    return (
      await this.request<DataResponse<Client>>(
        "PATCH",
        `/api/v1/clients/${encodeURIComponent(clientId)}`,
        { body: update },
      )
    ).data;
  }

  async deleteClient(clientId: string): Promise<Client> {
    return (
      await this.request<DataResponse<Client>>(
        "DELETE",
        `/api/v1/clients/${encodeURIComponent(clientId)}`,
      )
    ).data;
  }

  async listProjects(): Promise<Project[]> {
    return (await this.request<ListResponse<Project>>("GET", "/api/v1/projects")).data;
  }

  async getProject(projectId: string): Promise<Project> {
    return (
      await this.request<DataResponse<Project>>(
        "GET",
        `/api/v1/projects/${encodeURIComponent(projectId)}`,
      )
    ).data;
  }

  async createProject(input: ProjectInput): Promise<Project> {
    return (await this.request<DataResponse<Project>>("POST", "/api/v1/projects", { body: input }))
      .data;
  }

  async updateProject(projectId: string, update: ProjectUpdate): Promise<Project> {
    return (
      await this.request<DataResponse<Project>>(
        "PATCH",
        `/api/v1/projects/${encodeURIComponent(projectId)}`,
        { body: update },
      )
    ).data;
  }

  async deleteProject(projectId: string): Promise<Project> {
    return (
      await this.request<DataResponse<Project>>(
        "DELETE",
        `/api/v1/projects/${encodeURIComponent(projectId)}`,
      )
    ).data;
  }

  async listErrands(): Promise<Errand[]> {
    return (await this.request<ListResponse<Errand>>("GET", "/api/v1/errands")).data;
  }

  async getErrand(errandId: string): Promise<Errand> {
    return (
      await this.request<DataResponse<Errand>>(
        "GET",
        `/api/v1/errands/${encodeURIComponent(errandId)}`,
      )
    ).data;
  }

  async createErrand(input: ErrandInput): Promise<Errand> {
    return (await this.request<DataResponse<Errand>>("POST", "/api/v1/errands", { body: input }))
      .data;
  }

  async updateErrand(errandId: string, update: ErrandUpdate): Promise<Errand> {
    return (
      await this.request<DataResponse<Errand>>(
        "PATCH",
        `/api/v1/errands/${encodeURIComponent(errandId)}`,
        { body: update },
      )
    ).data;
  }

  async deleteErrand(errandId: string): Promise<Errand> {
    return (
      await this.request<DataResponse<Errand>>(
        "DELETE",
        `/api/v1/errands/${encodeURIComponent(errandId)}`,
      )
    ).data;
  }

  async listBuilds(): Promise<Build[]> {
    return (await this.request<ListResponse<Build>>("GET", "/api/v1/builds")).data;
  }

  async getBuild(buildId: string): Promise<Build> {
    return (
      await this.request<DataResponse<Build>>(
        "GET",
        `/api/v1/builds/${encodeURIComponent(buildId)}`,
      )
    ).data;
  }

  async createBuild(input: BuildInput): Promise<Build> {
    return (await this.request<DataResponse<Build>>("POST", "/api/v1/builds", { body: input }))
      .data;
  }

  async updateBuild(buildId: string, update: BuildUpdate): Promise<Build> {
    return (
      await this.request<DataResponse<Build>>(
        "PATCH",
        `/api/v1/builds/${encodeURIComponent(buildId)}`,
        { body: update },
      )
    ).data;
  }

  async deleteBuild(buildId: string): Promise<Build> {
    return (
      await this.request<DataResponse<Build>>(
        "DELETE",
        `/api/v1/builds/${encodeURIComponent(buildId)}`,
      )
    ).data;
  }

  async listBuildLogs(): Promise<BuildLogEntry[]> {
    return (await this.request<ListResponse<BuildLogEntry>>("GET", "/api/v1/build-logs")).data;
  }

  async getBuildLog(entryId: string): Promise<BuildLogEntry> {
    return (
      await this.request<DataResponse<BuildLogEntry>>(
        "GET",
        `/api/v1/build-logs/${encodeURIComponent(entryId)}`,
      )
    ).data;
  }

  async createBuildLog(input: BuildLogInput): Promise<BuildLogEntry> {
    return (
      await this.request<DataResponse<BuildLogEntry>>("POST", "/api/v1/build-logs", { body: input })
    ).data;
  }

  async updateBuildLog(entryId: string, update: BuildLogUpdate): Promise<BuildLogEntry> {
    return (
      await this.request<DataResponse<BuildLogEntry>>(
        "PATCH",
        `/api/v1/build-logs/${encodeURIComponent(entryId)}`,
        { body: update },
      )
    ).data;
  }

  async deleteBuildLog(entryId: string): Promise<BuildLogEntry> {
    return (
      await this.request<DataResponse<BuildLogEntry>>(
        "DELETE",
        `/api/v1/build-logs/${encodeURIComponent(entryId)}`,
      )
    ).data;
  }

  async listUpgrades(): Promise<Upgrade[]> {
    return (await this.request<ListResponse<Upgrade>>("GET", "/api/v1/upgrades")).data;
  }

  async getUpgrade(upgradeId: string): Promise<Upgrade> {
    return (
      await this.request<DataResponse<Upgrade>>(
        "GET",
        `/api/v1/upgrades/${encodeURIComponent(upgradeId)}`,
      )
    ).data;
  }

  async createUpgrade(input: UpgradeInput): Promise<Upgrade> {
    return (await this.request<DataResponse<Upgrade>>("POST", "/api/v1/upgrades", { body: input }))
      .data;
  }

  async updateUpgrade(upgradeId: string, update: UpgradeUpdate): Promise<Upgrade> {
    return (
      await this.request<DataResponse<Upgrade>>(
        "PATCH",
        `/api/v1/upgrades/${encodeURIComponent(upgradeId)}`,
        { body: update },
      )
    ).data;
  }

  async deleteUpgrade(upgradeId: string): Promise<Upgrade> {
    return (
      await this.request<DataResponse<Upgrade>>(
        "DELETE",
        `/api/v1/upgrades/${encodeURIComponent(upgradeId)}`,
      )
    ).data;
  }

  async listAssets(): Promise<AssetView[]> {
    return (await this.request<ListResponse<AssetView>>("GET", "/api/v1/assets")).data;
  }

  async getAsset(assetId: string): Promise<AssetView> {
    return (
      await this.request<DataResponse<AssetView>>(
        "GET",
        `/api/v1/assets/${encodeURIComponent(assetId)}`,
      )
    ).data;
  }

  async createAsset(input: AssetInput): Promise<AssetView> {
    return (await this.request<DataResponse<AssetView>>("POST", "/api/v1/assets", { body: input }))
      .data;
  }

  async updateAsset(assetId: string, update: AssetUpdate): Promise<AssetView> {
    return (
      await this.request<DataResponse<AssetView>>(
        "PATCH",
        `/api/v1/assets/${encodeURIComponent(assetId)}`,
        { body: update },
      )
    ).data;
  }

  async deleteAsset(assetId: string): Promise<AssetView> {
    return (
      await this.request<DataResponse<AssetView>>(
        "DELETE",
        `/api/v1/assets/${encodeURIComponent(assetId)}`,
      )
    ).data;
  }

  async listPreferences(): Promise<Preference[]> {
    return (await this.request<ListResponse<Preference>>("GET", "/api/v1/preferences")).data;
  }

  async getPreference(preferenceId: string): Promise<Preference> {
    return (
      await this.request<DataResponse<Preference>>(
        "GET",
        `/api/v1/preferences/${encodeURIComponent(preferenceId)}`,
      )
    ).data;
  }

  async createPreference(input: PreferenceInput): Promise<Preference> {
    return (
      await this.request<DataResponse<Preference>>("POST", "/api/v1/preferences", { body: input })
    ).data;
  }

  async updatePreference(preferenceId: string, update: PreferenceUpdate): Promise<Preference> {
    return (
      await this.request<DataResponse<Preference>>(
        "PATCH",
        `/api/v1/preferences/${encodeURIComponent(preferenceId)}`,
        { body: update },
      )
    ).data;
  }

  async deletePreference(preferenceId: string): Promise<Preference> {
    return (
      await this.request<DataResponse<Preference>>(
        "DELETE",
        `/api/v1/preferences/${encodeURIComponent(preferenceId)}`,
      )
    ).data;
  }

  async listProperties(filter: { clientId?: string } = {}): Promise<Property[]> {
    return (
      await this.request<ListResponse<Property>>("GET", withQuery("/api/v1/properties", filter))
    ).data;
  }

  async getProperty(propertyId: string): Promise<Property> {
    return (
      await this.request<DataResponse<Property>>(
        "GET",
        `/api/v1/properties/${encodeURIComponent(propertyId)}`,
      )
    ).data;
  }

  async createProperty(input: PropertyInput): Promise<Property> {
    return (
      await this.request<DataResponse<Property>>("POST", "/api/v1/properties", { body: input })
    ).data;
  }

  async updateProperty(propertyId: string, update: PropertyUpdate): Promise<Property> {
    return (
      await this.request<DataResponse<Property>>(
        "PATCH",
        `/api/v1/properties/${encodeURIComponent(propertyId)}`,
        { body: update },
      )
    ).data;
  }

  async deleteProperty(propertyId: string): Promise<Property> {
    return (
      await this.request<DataResponse<Property>>(
        "DELETE",
        `/api/v1/properties/${encodeURIComponent(propertyId)}`,
      )
    ).data;
  }

  async listEnquiries(
    filter: { status?: EnquiryStatus; clientId?: string } = {},
  ): Promise<Enquiry[]> {
    return (
      await this.request<ListResponse<Enquiry>>("GET", withQuery("/api/v1/enquiries", filter))
    ).data;
  }

  async getEnquiry(enquiryId: string): Promise<Enquiry> {
    return (
      await this.request<DataResponse<Enquiry>>(
        "GET",
        `/api/v1/enquiries/${encodeURIComponent(enquiryId)}`,
      )
    ).data;
  }

  async createEnquiry(input: EnquiryInput): Promise<Enquiry> {
    return (await this.request<DataResponse<Enquiry>>("POST", "/api/v1/enquiries", { body: input }))
      .data;
  }

  async updateEnquiry(enquiryId: string, update: EnquiryUpdate): Promise<Enquiry> {
    return (
      await this.request<DataResponse<Enquiry>>(
        "PATCH",
        `/api/v1/enquiries/${encodeURIComponent(enquiryId)}`,
        { body: update },
      )
    ).data;
  }

  async closeEnquiry(enquiryId: string, reason: string): Promise<Enquiry> {
    return (
      await this.request<DataResponse<Enquiry>>(
        "POST",
        `/api/v1/enquiries/${encodeURIComponent(enquiryId)}/close`,
        { body: { reason } },
      )
    ).data;
  }

  async convertEnquiryToProject(
    enquiryId: string,
    input: EnquiryConversionInput,
  ): Promise<EnquiryConversionResult> {
    return (
      await this.request<DataResponse<EnquiryConversionResult>>(
        "POST",
        `/api/v1/enquiries/${encodeURIComponent(enquiryId)}/convert-project`,
        { body: input },
      )
    ).data;
  }

  /** Read-only invoice register. MCP never issues, voids or records payments. */
  async listInvoices(
    filter: { status?: InvoiceStatus; clientId?: string } = {},
  ): Promise<Invoice[]> {
    return (await this.request<ListResponse<Invoice>>("GET", withQuery("/api/v1/invoices", filter)))
      .data;
  }

  async getInvoice(invoiceId: string): Promise<Invoice> {
    return (
      await this.request<DataResponse<Invoice>>(
        "GET",
        `/api/v1/invoices/${encodeURIComponent(invoiceId)}`,
      )
    ).data;
  }

  /** Creates a draft invoice only; the HTTP route never issues on create. */
  async createInvoiceDraft(input: InvoiceInput): Promise<Invoice> {
    return (await this.request<DataResponse<Invoice>>("POST", "/api/v1/invoices", { body: input }))
      .data;
  }

  /** Edits a draft invoice; the store refuses edits to issued, paid or void invoices. */
  async updateInvoiceDraft(invoiceId: string, update: InvoiceUpdate): Promise<Invoice> {
    return (
      await this.request<DataResponse<Invoice>>(
        "PATCH",
        `/api/v1/invoices/${encodeURIComponent(invoiceId)}`,
        { body: update },
      )
    ).data;
  }

  async listQuotes(): Promise<QuoteSummary[]> {
    return (await this.request<ListResponse<QuoteSummary>>("GET", "/api/v1/quotes")).data;
  }

  async getQuote(quoteId: string): Promise<QuoteSnapshot> {
    return (
      await this.request<DataResponse<QuoteSnapshot>>(
        "GET",
        `/api/v1/quotes/${encodeURIComponent(quoteId)}`,
      )
    ).data;
  }

  /**
   * Creates a new quote as revision 1 in draft. The server computes totals and
   * owns the lifecycle; this is draft-only (it cannot finalise or send).
   * Requires the Convex quote lifecycle provider.
   */
  async createQuoteDraft(input: CreateQuoteInput): Promise<QuoteSnapshot> {
    return (
      await this.request<DataResponse<QuoteSnapshot>>("POST", "/api/v1/quotes", { body: input })
    ).data;
  }

  /**
   * Edits a draft quote revision under optimistic concurrency. The server
   * refuses edits to reviewed or finalised revisions and recomputes totals.
   * Requires the Convex quote lifecycle provider.
   */
  async updateQuoteDraft(input: UpdateQuoteDraftInput): Promise<QuoteSnapshot> {
    const { quoteId, revision, ...body } = input;
    return (
      await this.request<DataResponse<QuoteSnapshot>>(
        "PATCH",
        `/api/v1/quotes/${encodeURIComponent(quoteId)}/revisions/${revision}`,
        { body },
      )
    ).data;
  }

  /** Read-only: lists tool-action proposals for one project. Cannot approve, revoke, or execute. */
  async listToolActions(
    projectId: string,
    options: { state?: ToolActionState; limit?: number } = {},
  ): Promise<ToolAction[]> {
    const query = new URLSearchParams();
    if (options.state !== undefined) query.set("state", options.state);
    if (options.limit !== undefined) query.set("limit", String(options.limit));
    const suffix = query.size ? `?${query.toString()}` : "";
    return this.request<ToolAction[]>(
      "GET",
      `/api/v1/projects/${encodeURIComponent(projectId)}/tool-actions${suffix}`,
    );
  }

  /** Read-only: inspects one tool-action proposal and its consent-lifecycle state. */
  async getToolAction(projectId: string, actionId: string): Promise<ToolAction> {
    return this.request<ToolAction>(
      "GET",
      `/api/v1/projects/${encodeURIComponent(projectId)}/tool-actions/${encodeURIComponent(actionId)}`,
    );
  }

  async getDailyBrief(): Promise<DailyBrief> {
    return (await this.request<DataResponse<DailyBrief>>("GET", "/api/v1/brief")).data;
  }

  async getOperationsInbox(): Promise<OperationsInbox> {
    return (await this.request<DataResponse<OperationsInbox>>("GET", "/api/v1/operations/inbox"))
      .data;
  }

  async getOperationsActivity(
    input: {
      cursor?: string;
      limit?: number;
    } = {},
  ): Promise<ActivityTimelineResult> {
    const params = new URLSearchParams();
    if (input.cursor !== undefined) params.set("cursor", input.cursor);
    if (input.limit !== undefined) params.set("limit", String(input.limit));
    const query = params.toString();
    return (
      await this.request<DataResponse<ActivityTimelineResult>>(
        "GET",
        `/api/v1/operations/activity${query ? `?${query}` : ""}`,
      )
    ).data;
  }

  async getCredentials(): Promise<CredentialsStatus> {
    return (await this.request<{ data: CredentialsStatus }>("GET", "/api/v1/settings/credentials"))
      .data;
  }

  async getDevelopmentLiveWork(signal?: AbortSignal): Promise<LiveWorkResult> {
    return (
      await this.request<DataResponse<LiveWorkResult>>("GET", "/api/v1/development/live-work", {
        ...(signal === undefined ? {} : { signal }),
      })
    ).data;
  }

  async dashboard(): Promise<DashboardSnapshot> {
    const quoteRegister = this.listQuotes().then(
      (quotes) => ({ status: "ready" as const, quotes }),
      () => ({ status: "unavailable" as const, quotes: [] as QuoteSummary[] }),
    );
    // A failure reaching either endpoint is reported as `null` here — distinct
    // from a source *within* the inbox/activity response being unavailable,
    // which those endpoints already report truthfully on their own. `null`
    // must never be rendered as "0 items" or "no activity".
    const inbox = this.getOperationsInbox().then(
      (value) => value,
      () => null,
    );
    const activity = this.getOperationsActivity({ limit: 5 }).then(
      (value) => value,
      () => null,
    );
    const liveWork = this.getDevelopmentLiveWork().then(
      (value) => value,
      () => null,
    );
    const credentials = this.getCredentials().then(
      (value) => value,
      () => null,
    );
    const [
      status,
      tasks,
      reminders,
      brief,
      resolvedQuoteRegister,
      resolvedInbox,
      resolvedActivity,
      resolvedLiveWork,
      resolvedCredentials,
    ] = await Promise.all([
      this.getStatus(),
      this.listTasks(),
      this.listReminders(),
      this.getDailyBrief(),
      quoteRegister,
      inbox,
      activity,
      liveWork,
      credentials,
    ]);
    return {
      status,
      tasks,
      reminders,
      brief,
      quoteRegister: resolvedQuoteRegister,
      inbox: resolvedInbox,
      activity: resolvedActivity,
      liveWork: resolvedLiveWork,
      credentials: resolvedCredentials,
      counts: {
        activeTasks: tasks.filter((task) => !task.completed).length,
        completedTasks: tasks.filter((task) => task.completed).length,
        reminders: reminders.length,
      },
    };
  }
}
