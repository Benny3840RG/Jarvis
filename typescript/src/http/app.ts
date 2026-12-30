import "reflect-metadata";

import type { IncomingMessage } from "node:http";

import type { NestApplicationOptions } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";

import { createToolActionServiceFromEnv } from "../actions/toolActionFactory.js";
import type { ToolActionService } from "../actions/toolActions.js";
import { createToolExecutionServiceFromEnv } from "../actions/toolExecutionFactory.js";
import type { ToolExecutionService } from "../actions/toolExecution.js";
import type { BusinessSettingsStore } from "../businessSettings/businessSettings.js";
import { InMemoryBusinessSettingsStore } from "../businessSettings/inMemoryBusinessSettingsStore.js";
import { JsonBusinessSettingsStore } from "../businessSettings/jsonBusinessSettingsStore.js";
import type { EnquiryStore } from "../enquiries/enquiry.js";
import { InMemoryEnquiryStore } from "../enquiries/inMemoryEnquiryStore.js";
import { JsonEnquiryStore } from "../enquiries/jsonEnquiryStore.js";
import type { InvoiceStore } from "../invoices/invoice.js";
import { InMemoryInvoiceStore } from "../invoices/inMemoryInvoiceStore.js";
import { JsonInvoiceStore } from "../invoices/jsonInvoiceStore.js";
import type { ClientStore } from "../clients/client.js";
import { InMemoryClientStore } from "../clients/inMemoryClientStore.js";
import { JsonClientStore } from "../clients/jsonClientStore.js";
import type { PropertyStore } from "../properties/property.js";
import { InMemoryPropertyStore } from "../properties/inMemoryPropertyStore.js";
import { JsonPropertyStore } from "../properties/jsonPropertyStore.js";
import type { ProjectStore } from "../projects/project.js";
import { InMemoryProjectStore } from "../projects/inMemoryProjectStore.js";
import { JsonProjectStore } from "../projects/jsonProjectStore.js";
import type { QuoteStore } from "../quotes/quote.js";
import { InMemoryQuoteStore } from "../quotes/inMemoryQuoteStore.js";
import { JsonQuoteStore } from "../quotes/jsonQuoteStore.js";
import { createQuoteRepositoryFromEnv } from "../quotes/quoteRepositoryFactory.js";
import { createQuoteDeliveryRepositoryFromEnv } from "../quotes/quoteDeliveryRepositoryFactory.js";
import { createReminderDeliveryStoreFromEnv } from "../persistence/reminderDeliveryStoreFactory.js";
import {
  InMemoryReminderDeliveryStore,
  type ReminderDeliveryStore,
} from "../reminders/reminderDeliveryStore.js";
import { createQuotePdfArtifactRepositoryFromEnv } from "../quotes/quotePdfArtifactRepository.js";
import type { QuoteDeliveryRepository } from "../quotes/quoteDeliveryRepository.js";
import type { QuotePdfArtifactRepository } from "../quotes/quotePdfArtifactRepository.js";
import type { QuoteRepository } from "../quotes/quoteRepository.js";
import type { ErrandStore } from "../errands/errand.js";
import { InMemoryErrandStore } from "../errands/inMemoryErrandStore.js";
import { JsonErrandStore } from "../errands/jsonErrandStore.js";
import type { BuildStore } from "../builds/build.js";
import { InMemoryBuildStore } from "../builds/inMemoryBuildStore.js";
import { JsonBuildStore } from "../builds/jsonBuildStore.js";
import { ConvexBuildStore } from "../builds/convexBuildStore.js";
import type { BuildLogStore } from "../buildLog/buildLogEntry.js";
import { InMemoryBuildLogStore } from "../buildLog/inMemoryBuildLogStore.js";
import { JsonBuildLogStore } from "../buildLog/jsonBuildLogStore.js";
import { ConvexBuildLogStore } from "../buildLog/convexBuildLogStore.js";
import type { UpgradeStore } from "../upgrades/upgrade.js";
import { InMemoryUpgradeStore } from "../upgrades/inMemoryUpgradeStore.js";
import { JsonUpgradeStore } from "../upgrades/jsonUpgradeStore.js";
import { ConvexUpgradeStore } from "../upgrades/convexUpgradeStore.js";
import type { AssetStore } from "../assets/asset.js";
import { InMemoryAssetStore } from "../assets/inMemoryAssetStore.js";
import { JsonAssetStore } from "../assets/jsonAssetStore.js";
import { ConvexAssetStore } from "../assets/convexAssetStore.js";
import type { PreferenceStore } from "../preferences/preference.js";
import { InMemoryPreferenceStore } from "../preferences/inMemoryPreferenceStore.js";
import { JsonPreferenceStore } from "../preferences/jsonPreferenceStore.js";
import { ConvexPreferenceStore } from "../preferences/convexPreferenceStore.js";
import type { NoteStore } from "../notes/note.js";
import { InMemoryNoteStore } from "../notes/inMemoryNoteStore.js";
import { ConvexNoteStore } from "../persistence/convexNotes.js";
import { createMemoryChangeSetServiceFromEnv } from "../memory/memoryChangeSetFactory.js";
import type { MemoryChangeSetService } from "../memory/memoryChangeSets.js";
import { createActivityEventReaderFromEnv } from "../operations/activityTimelineFactory.js";
import type { ActivityEventReader } from "../operations/activityTimeline.js";
import { createDevelopmentLiveWorkSourceFromEnv } from "../development/liveWorkFactory.js";
import type { DevelopmentLiveWorkSource } from "../development/liveWork.js";
import {
  createDevelopmentMissionAborterFromEnv,
  type DevelopmentMissionAborter,
} from "../development/missionAbort.js";
import {
  createPersistenceFromEnv,
  resolvePersistenceProviderName,
  type PersistenceProvider,
  type PersistenceProviderName,
} from "../persistence/persistence.js";
import { createTotalityPipelineFromEnv } from "../totality/totalityFactory.js";
import type { TotalityPipeline } from "../totality/totalityPipeline.js";
import { ConvexExternalReconciliationStore } from "../persistence/convexExternalReconciliations.js";
import type { ExternalReconciliationReadStore } from "../reconciliation/externalReconciliation.js";
import type { RuntimeReconciliationHealth } from "../reconciliation/runtimeReconciliationHost.js";
import {
  selectCredentialsRuntime,
  type CredentialsRuntime,
} from "../settings/credentialsStatus.js";
import { createAuthoritativeVoiceQueries } from "../voice/authoritativeVoiceQuery.js";
import { readLifecycleQuoteRegister } from "../briefs/lifecycleBriefQuotes.js";
import { AbsentHardwareProvider } from "../voice/voiceHardware.js";
import { AuthoritativeVoiceCompletionResolver } from "../voice/voiceCompletion.js";
import { AuthoritativeVoiceQuoteEditSource } from "../voice/voiceQuoteEdit.js";
import { reminderRescheduleEnabledFromEnv } from "../actions/taskReminderTools.js";
import { VoiceSessionRegistry } from "../voice/voiceSessionRegistry.js";
import {
  createVoiceDirectWriterFromEnv,
  type VoiceDirectWriter,
} from "../voice/voiceDirectWrite.js";
import { createVoiceWriteTargetFromEnv, type VoiceWriteTarget } from "../voice/voiceWriteTarget.js";
import { readAwaitingDecisions } from "../briefs/awaitingDecisions.js";
import { approvedScopeFromQuotes } from "../workbench/approvedScope.js";
import { WorkbenchService } from "../workbench/workbenchService.js";
import { resolveReminderTimezone } from "../reminders/due.js";
import {
  InMemoryWorkbenchStore,
  JsonWorkbenchStore,
  type WorkbenchStore,
} from "../workbench/workbenchStore.js";
import {
  createDangerZoneFromEnv,
  createInactiveDangerZone,
  type DangerZoneService,
} from "../settings/dangerZone/service.js";
import {
  InMemoryOwnerDecisionLedger,
  JsonLinesOwnerDecisionLedger,
  loadOwnerDecisionManifest,
  OwnerDecisionService,
} from "../ownerGate/ownerDecisionService.js";
import { createGitHubSubjectProbe } from "../ownerGate/gitHubSubjectProbe.js";
import { jarvisDataFile } from "../persistence/jarvisDataPaths.js";
import { resolveHttpAppConfig, type HttpAppConfig } from "./config.js";
import {
  registerHttpRateLimit,
  type HttpRateLimitConfig,
  resolveHttpRateLimitConfig,
} from "./httpRateLimit.js";
import { evaluateRemoteGatewayRequest } from "./remoteGateway.js";
import { evaluateTailnetRequest, tailnetOwnerLoginsFromEnv } from "./tailnetAccess.js";
import { createOidcVerifier, type OidcVerifier } from "./oidcVerifier.js";
import { JarvisHttpModule } from "./jarvisHttpModule.js";
import {
  createLimitsReader,
  createModelBudgetReaderFromEnv,
  type LimitsReader,
} from "../settings/limits/liveLimits.js";
import type { VoiceConversationService } from "../voice/voiceConversation.js";
import { VoiceMemory } from "../voice/voiceMemory.js";
import {
  createPhotoQuoteAnalyzerFromEnv,
  type PhotoQuoteAnalyzer,
} from "../quotes/photoQuoteAnalyzer.js";
import { createElevenLabsAllowanceReaderFromEnv } from "../voice/elevenLabsAllowance.js";
import { FileHaltStore, HALT_FILE_BASENAME } from "../security/haltControl.js";
import {
  FileHaltAckStore,
  HALT_ACK_FILE_BASENAME,
  securityHaltStatusReader,
  type SecurityHaltStatus,
} from "../security/haltSupervisor.js";
import {
  createVoiceConversationFromEnv,
  resolveVoiceConversationStatus,
} from "../voice/voiceConversationFactory.js";
import { configuredSecrets, redactedRequestPath } from "./problemDetails.js";
import { REQUEST_ID_HEADER, resolveRequestId } from "./requestId.js";
import {
  captureHttpBoundary,
  createPostHogTelemetryFromEnv,
  type PostHogTelemetry,
} from "../observability/posthog.js";

type DefaultPersistenceOptions = {
  persistence?: never;
  providerName?: never;
};

type InjectedPersistenceOptions = {
  persistence: PersistenceProvider;
  providerName: PersistenceProviderName;
};

export type RegisteredRoute = { method: string; url: string };

export type CreateJarvisHttpAppOptions = (
  DefaultPersistenceOptions | InjectedPersistenceOptions
) & {
  config?: HttpAppConfig;
  oidcVerifier?: OidcVerifier | null;
  reconciliationHealth?: () => RuntimeReconciliationHealth;
  externalReconciliationReadStore?: ExternalReconciliationReadStore | null;
  logger?: NestApplicationOptions["logger"];
  totalityPipeline?: TotalityPipeline | null;
  memoryChangeSetService?: MemoryChangeSetService | null;
  toolActionService?: ToolActionService | null;
  toolExecutionService?: ToolExecutionService | null;
  businessSettingsStore?: BusinessSettingsStore;
  enquiryStore?: EnquiryStore;
  invoiceStore?: InvoiceStore;
  clientStore?: ClientStore;
  propertyStore?: PropertyStore;
  projectStore?: ProjectStore;
  quoteStore?: QuoteStore;
  quoteRepository?: QuoteRepository | null;
  quoteDeliveryRepository?: QuoteDeliveryRepository | null;
  quotePdfArtifactRepository?: QuotePdfArtifactRepository | null;
  errandStore?: ErrandStore;
  buildStore?: BuildStore;
  buildLogStore?: BuildLogStore;
  upgradeStore?: UpgradeStore;
  assetStore?: AssetStore;
  /** Reminder delivery records for the OK endpoint (Persistent Presence v1). */
  reminderDeliveryStore?: ReminderDeliveryStore | null;
  preferenceStore?: PreferenceStore;
  noteStore?: NoteStore;
  activityEventReader?: ActivityEventReader | null;
  developmentLiveWorkSource?: DevelopmentLiveWorkSource | null;
  developmentMissionAborter?: DevelopmentMissionAborter | null;
  dangerZone?: DangerZoneService;
  /** Owner decision queue (#801). Defaults to the reviewed manifest. */
  ownerDecisions?: OwnerDecisionService;
  /**
   * The voice session registry (#567). Defaults to one backed by the
   * absent-hardware provider — no hardware adapter ships in main. Tests inject
   * a custom registry (short TTL, deterministic clock, or a live provider).
   */
  voiceSessionRegistry?: VoiceSessionRegistry;
  voiceConversation?: VoiceConversationService | null;
  /** Quote-from-photos analyser; undefined reads the environment, null disables it. */
  photoQuoteAnalyzer?: PhotoQuoteAnalyzer | null;
  /** Defaults to reading the halt record and acknowledgement in the data directory. */
  securityHaltStatus?: () => Promise<SecurityHaltStatus>;
  /** Dedicated project voice safe writes stage against (owner decision on #815). */
  voiceWriteTarget?: VoiceWriteTarget | null;
  voiceDirectWriter?: VoiceDirectWriter | null;
  /** Durable record for the NOLAN job workbench; defaults to `jarvis-workbench.json`. */
  workbenchStore?: WorkbenchStore;
  /** Overrides the whole workbench (tests); null turns it off. */
  workbench?: WorkbenchService | null;
  telemetry?: PostHogTelemetry;
  /**
   * Overrides the process-wide HTTP rate limit. Tests use this so a low budget
   * does not depend on environment variables shared with other cases.
   */
  httpRateLimit?: HttpRateLimitConfig;
  limits?: LimitsReader;
  /**
   * Tailscale logins allowed through Tailscale Serve on a loopback bind; null
   * means any signed-in tailnet user. Omitted: JARVIS_TAILNET_OWNER_LOGINS.
   */
  tailnetOwnerLogins?: ReadonlySet<string> | null;
  /**
   * Fingerprint read model captured at process start. Tests inject this so a
   * fixture token never has to live in `process.env`.
   */
  credentialsRuntime?: CredentialsRuntime;
  /**
   * Environment for the credentials page when no runtime is injected. Production
   * omits this and reads `process.env` through `captureCredentialsFromEnv`.
   * An `HttpAppConfig` is not a credentials source: it has no delivery token.
   */
  credentialsEnv?: NodeJS.ProcessEnv;
  /**
   * Invoked once per Fastify route as it is registered. Exposed so contract
   * tests can enumerate the routes the app actually serves without parsing the
   * formatted `printRoutes` tree. The `url` is in Fastify `:param` form.
   */
  onRoute?: (route: RegisteredRoute) => void;
};

/**
 * Chooses a durable-memory store. An injected store always wins (tests). With a
 * real environment the provider decides: Convex when configured, JSON otherwise.
 * Without an environment (an injected core persistence, i.e. tests) the store is
 * in-memory so nothing touches disk or a deployment.
 */
function selectMemoryStore<T>(
  injected: T | undefined,
  usesEnvironment: boolean,
  providerName: PersistenceProviderName,
  make: { json: () => T; convex: () => T; inMemory: () => T },
): T {
  if (injected !== undefined) return injected;
  if (!usesEnvironment) return make.inMemory();
  return providerName === "convex" ? make.convex() : make.json();
}

function createDefaultOwnerDecisions(
  usesEnvironment: boolean,
  config: HttpAppConfig,
): OwnerDecisionService {
  const manifest = loadOwnerDecisionManifest();
  const token = process.env.JARVIS_OWNER_DECISIONS_GITHUB_TOKEN?.trim();
  return new OwnerDecisionService({
    manifest,
    // Outside a real runtime nothing is written to disk and nothing leaves the
    // process: no ledger file, and no live check, so nothing can be approved.
    ledger: usesEnvironment
      ? new JsonLinesOwnerDecisionLedger(jarvisDataFile("jarvis-owner-decisions.jsonl"))
      : new InMemoryOwnerDecisionLedger({ started: false }),
    approvalConfigured: () => config.currentApprovalToken !== undefined,
    ...(usesEnvironment
      ? {
          subjectProbe: createGitHubSubjectProbe({
            repository: manifest.repository,
            ...(token ? { token } : {}),
          }),
        }
      : {}),
  });
}

export async function createJarvisHttpApp(
  options: CreateJarvisHttpAppOptions = {},
): Promise<NestFastifyApplication> {
  if ((options.persistence === undefined) !== (options.providerName === undefined)) {
    throw new Error("Injected HTTP persistence requires its explicit provider name.");
  }
  const providerName = options.providerName ?? resolvePersistenceProviderName();
  const persistence = options.persistence ?? createPersistenceFromEnv();
  const config = options.config ?? resolveHttpAppConfig();
  const credentials = selectCredentialsRuntime(
    options.credentialsRuntime,
    options.credentialsEnv ?? process.env,
  );
  const oidcVerifier =
    options.oidcVerifier ??
    (config.authMode === "oidc" && config.oidc !== undefined
      ? createOidcVerifier(config.oidc)
      : null);
  const remoteGateway = config.remoteGateway;
  const telemetry = options.telemetry ?? createPostHogTelemetryFromEnv();
  const usesEnvironment = options.persistence === undefined;
  const preferenceStore = selectMemoryStore(
    options.preferenceStore,
    usesEnvironment,
    providerName,
    {
      json: () => new JsonPreferenceStore(),
      convex: () => new ConvexPreferenceStore(),
      inMemory: () => new InMemoryPreferenceStore(),
    },
  );
  const resolvedVoiceConversation = usesEnvironment
    ? createVoiceConversationFromEnv(process.env, new VoiceMemory(preferenceStore))
    : { service: null, status: resolveVoiceConversationStatus({}) };
  const reconciliationHealth =
    options.reconciliationHealth ?? (() => ({ state: "disabled", enabled: false }));
  const externalReconciliationReadStore =
    options.externalReconciliationReadStore !== undefined
      ? options.externalReconciliationReadStore
      : usesEnvironment && providerName === "convex"
        ? new ConvexExternalReconciliationStore()
        : null;
  const totalityPipeline =
    options.totalityPipeline !== undefined
      ? options.totalityPipeline
      : usesEnvironment
        ? createTotalityPipelineFromEnv()
        : null;
  const memoryChangeSetService =
    options.memoryChangeSetService !== undefined
      ? options.memoryChangeSetService
      : usesEnvironment
        ? createMemoryChangeSetServiceFromEnv()
        : null;
  const toolActionService =
    options.toolActionService !== undefined
      ? options.toolActionService
      : usesEnvironment
        ? createToolActionServiceFromEnv()
        : null;
  const voiceWriteTarget =
    options.voiceWriteTarget !== undefined
      ? options.voiceWriteTarget
      : usesEnvironment
        ? createVoiceWriteTargetFromEnv()
        : null;
  const voiceDirectWriter =
    options.voiceDirectWriter !== undefined
      ? options.voiceDirectWriter
      : usesEnvironment
        ? createVoiceDirectWriterFromEnv()
        : null;
  const toolExecutionService =
    options.toolExecutionService !== undefined
      ? options.toolExecutionService
      : usesEnvironment
        ? createToolExecutionServiceFromEnv()
        : null;
  const activityEventReader =
    options.activityEventReader !== undefined
      ? options.activityEventReader
      : usesEnvironment
        ? createActivityEventReaderFromEnv()
        : null;
  const developmentLiveWorkSource =
    options.developmentLiveWorkSource !== undefined
      ? options.developmentLiveWorkSource
      : usesEnvironment
        ? createDevelopmentLiveWorkSourceFromEnv()
        : null;
  const developmentMissionAborter =
    options.developmentMissionAborter !== undefined
      ? options.developmentMissionAborter
      : usesEnvironment
        ? createDevelopmentMissionAborterFromEnv()
        : null;
  const businessSettingsStore =
    options.businessSettingsStore ??
    (usesEnvironment ? new JsonBusinessSettingsStore() : new InMemoryBusinessSettingsStore());
  const enquiryStore =
    options.enquiryStore ?? (usesEnvironment ? new JsonEnquiryStore() : new InMemoryEnquiryStore());
  const invoiceStore =
    options.invoiceStore ?? (usesEnvironment ? new JsonInvoiceStore() : new InMemoryInvoiceStore());
  const clientStore =
    options.clientStore ?? (usesEnvironment ? new JsonClientStore() : new InMemoryClientStore());
  const propertyStore =
    options.propertyStore ??
    (usesEnvironment ? new JsonPropertyStore() : new InMemoryPropertyStore());
  const projectStore =
    options.projectStore ?? (usesEnvironment ? new JsonProjectStore() : new InMemoryProjectStore());
  const quoteStore =
    options.quoteStore ?? (usesEnvironment ? new JsonQuoteStore() : new InMemoryQuoteStore());
  const quoteRepository =
    options.quoteRepository !== undefined
      ? options.quoteRepository
      : usesEnvironment
        ? createQuoteRepositoryFromEnv()
        : null;
  const quoteDeliveryRepository =
    options.quoteDeliveryRepository !== undefined
      ? options.quoteDeliveryRepository
      : usesEnvironment
        ? createQuoteDeliveryRepositoryFromEnv()
        : null;
  const quotePdfArtifactRepository =
    options.quotePdfArtifactRepository !== undefined
      ? options.quotePdfArtifactRepository
      : usesEnvironment
        ? createQuotePdfArtifactRepositoryFromEnv()
        : null;
  const workbench =
    options.workbench !== undefined
      ? options.workbench
      : new WorkbenchService({
          store:
            options.workbenchStore ??
            (usesEnvironment ? new JsonWorkbenchStore() : new InMemoryWorkbenchStore()),
          projects: projectStore,
          approvedScope: approvedScopeFromQuotes(quoteRepository),
          timezone: workbenchTimezone(config.timezone),
          quotes: quoteRepository,
        });
  const errandStore =
    options.errandStore ?? (usesEnvironment ? new JsonErrandStore() : new InMemoryErrandStore());
  const buildStore = selectMemoryStore(options.buildStore, usesEnvironment, providerName, {
    json: () => new JsonBuildStore(),
    convex: () => new ConvexBuildStore(),
    inMemory: () => new InMemoryBuildStore(),
  });
  const buildLogStore = selectMemoryStore(options.buildLogStore, usesEnvironment, providerName, {
    json: () => new JsonBuildLogStore(),
    convex: () => new ConvexBuildLogStore(),
    inMemory: () => new InMemoryBuildLogStore(),
  });
  const upgradeStore = selectMemoryStore(options.upgradeStore, usesEnvironment, providerName, {
    json: () => new JsonUpgradeStore(),
    convex: () => new ConvexUpgradeStore(),
    inMemory: () => new InMemoryUpgradeStore(),
  });
  const assetStore = selectMemoryStore(options.assetStore, usesEnvironment, providerName, {
    json: () => new JsonAssetStore(),
    convex: () => new ConvexAssetStore(),
    inMemory: () => new InMemoryAssetStore(),
  });
  const reminderDeliveryStore =
    options.reminderDeliveryStore !== undefined
      ? options.reminderDeliveryStore
      : usesEnvironment
        ? createReminderDeliveryStoreFromEnv()
        : new InMemoryReminderDeliveryStore();
  // Notes have no JSON-file store: per the AM-003 commissioning plan (issue
  // #150), notes use only the Convex-backed persistence boundary in any real
  // deployment, so this always uses Convex when an environment is present
  // rather than following PERSISTENCE_PROVIDER like the other memory stores.
  const noteStore =
    options.noteStore ?? (usesEnvironment ? new ConvexNoteStore() : new InMemoryNoteStore());
  const adapter = new FastifyAdapter({
    bodyLimit: remoteGateway?.maxRequestBytes ?? 1_048_576,
    // A caller-supplied request id is echoed back in `X-Request-Id` and lands in
    // logs, so no configured bearer credential may be accepted as one — the
    // approval tokens included, not just the service tokens.
    genReqId: (request: IncomingMessage) =>
      resolveRequestId(request.headers[REQUEST_ID_HEADER], configuredSecrets(config)),
    // Scoped to the exact configured terminator address(es)/CIDR(s) -- never a
    // bare `true`, which would trust X-Forwarded-* from any direct peer. This
    // also makes `request.ip` below trust-aware by the same Fastify mechanism.
    ...(remoteGateway ? { trustProxy: [...remoteGateway.trustedProxy] } : {}),
  });
  // The phone HUD posts one recorded sentence at a time (see hudController transcribe).
  adapter
    .getInstance()
    .addContentTypeParser("audio/wav", { parseAs: "buffer" }, (_request, body, done) =>
      done(null, body),
    );
  const httpRateLimit =
    options.httpRateLimit ?? resolveHttpRateLimitConfig(process.env, remoteGateway);
  const httpRateObserver = await registerHttpRateLimit(adapter.getInstance(), httpRateLimit);
  const voiceConversation =
    options.voiceConversation === undefined
      ? resolvedVoiceConversation.service
      : options.voiceConversation;
  const limits =
    options.limits ??
    createLimitsReader({
      http: httpRateObserver,
      voice: voiceConversation,
      modelBudget:
        usesEnvironment && providerName === "convex" ? createModelBudgetReaderFromEnv() : null,
      speechAllowance: usesEnvironment ? createElevenLabsAllowanceReaderFromEnv() : null,
    });
  if (remoteGateway !== undefined) {
    adapter.getInstance().addHook("onRequest", async (request, reply) => {
      const contentLengthHeader = request.headers["content-length"];
      const contentLength =
        typeof contentLengthHeader === "string" ? Number(contentLengthHeader) : undefined;
      const decision = evaluateRemoteGatewayRequest(
        remoteGateway,
        {
          origin: typeof request.headers.origin === "string" ? request.headers.origin : undefined,
          // Fastify's own `request.protocol` getter is trust-aware: it only
          // honours X-Forwarded-Proto when the *direct* socket peer matches the
          // configured `trustProxy` set above, otherwise it reports the real
          // socket's TLS state. A raw header read here would let any directly-
          // connecting client spoof this check regardless of trustProxy.
          forwardedProto: request.protocol,
          contentLength,
          clientKey: request.ip,
        },
        Date.now(),
        // One counter: `@fastify/rate-limit` already applied this client's budget.
        { enforceRateLimit: false },
      );
      if (decision.allowed) return;
      const status =
        decision.code === "tls-required"
          ? 400
          : decision.code === "origin-not-allowed"
            ? 403
            : decision.code === "request-too-large"
              ? 413
              : 429;
      if (decision.retryAfterSeconds !== undefined) {
        reply.header("retry-after", String(decision.retryAfterSeconds));
      }
      await reply
        .code(status)
        .type("application/problem+json")
        .send({
          type: `urn:jarvis:problem:remote-${decision.code}`,
          title: "Remote Gateway Request Rejected",
          status,
          detail: "The request did not satisfy the configured remote gateway policy.",
          instance: redactedRequestPath(request.url, config),
        });
    });
  }
  if (remoteGateway === undefined) {
    // Loopback bind: Tailscale Serve may proxy other devices in as loopback.
    // A proxied request must carry a verified Tailscale login (see tailnetAccess.ts).
    const ownerLogins =
      options.tailnetOwnerLogins !== undefined
        ? options.tailnetOwnerLogins
        : tailnetOwnerLoginsFromEnv(usesEnvironment ? process.env : {});
    adapter.getInstance().addHook("onRequest", async (request, reply) => {
      const decision = evaluateTailnetRequest(request.headers, ownerLogins);
      if (decision.allowed) return;
      await reply
        .code(403)
        .type("application/problem+json")
        .send({
          type: `urn:jarvis:problem:tailnet-${decision.reason}`,
          title: "Tailnet Request Rejected",
          status: 403,
          detail:
            decision.reason === "not-owner"
              ? "This Tailscale login is not an owner of this Jarvis."
              : "Requests proxied to this Jarvis must come from a signed-in Tailscale user.",
          instance: redactedRequestPath(request.url, config),
        });
    });
  }
  if (telemetry.enabled) {
    const requestStartedAt = new WeakMap<object, number>();
    adapter.getInstance().addHook("onRequest", async (request) => {
      requestStartedAt.set(request, performance.now());
    });
    adapter.getInstance().addHook("onResponse", async (request, reply) => {
      const endedAt = performance.now();
      captureHttpBoundary(telemetry, {
        method: request.method,
        statusCode: reply.statusCode,
        durationMs: endedAt - (requestStartedAt.get(request) ?? endedAt),
      });
    });
  }
  if (options.onRoute) {
    const collect = options.onRoute;
    adapter.getInstance().addHook("onRoute", (routeOptions) => {
      const methods = Array.isArray(routeOptions.method)
        ? routeOptions.method
        : [routeOptions.method];
      for (const method of methods) collect({ method, url: routeOptions.url });
    });
  }
  const app = await NestFactory.create<NestFastifyApplication>(
    JarvisHttpModule.register({
      persistence,
      providerName,
      config,
      oidcVerifier,
      reconciliationHealth,
      externalReconciliationReadStore,
      totalityPipeline,
      memoryChangeSetService,
      toolActionService,
      voiceWriteTarget,
      voiceDirectWriter,
      workbench,
      toolExecutionService,
      businessSettingsStore,
      enquiryStore,
      invoiceStore,
      clientStore,
      propertyStore,
      projectStore,
      quoteStore,
      quoteRepository,
      quoteDeliveryRepository,
      quotePdfArtifactRepository,
      errandStore,
      buildStore,
      buildLogStore,
      upgradeStore,
      assetStore,
      reminderDeliveryStore,
      preferenceStore,
      noteStore,
      activityEventReader,
      developmentLiveWorkSource,
      developmentMissionAborter,
      credentials,
      dangerZone:
        options.dangerZone ??
        (usesEnvironment
          ? createDangerZoneFromEnv(providerName)
          : createInactiveDangerZone(providerName)),
      ownerDecisions:
        options.ownerDecisions ?? createDefaultOwnerDecisions(usesEnvironment, config),
      voiceSessionRegistry:
        options.voiceSessionRegistry ??
        new VoiceSessionRegistry({
          provider: new AbsentHardwareProvider(),
          timezone: config.timezone,
          // Spoken completions resolve against the same records the queries
          // read; tasks are only offered inside the dedicated voice project.
          // AM-017: spoken reschedules follow the same explicit
          // flag that registers the reminders:reschedule executor.
          rescheduleReminders: reminderRescheduleEnabledFromEnv(),
          // "On quote 1042 allow eight hours at a hundred an hour" (#973):
          // read back from the quote record, saved only on "Nolan confirm".
          ...(quoteRepository
            ? {
                quoteEdits: new AuthoritativeVoiceQuoteEditSource({
                  quotes: quoteRepository,
                  clients: clientStore,
                  projects: projectStore,
                }),
              }
            : {}),
          completions: new AuthoritativeVoiceCompletionResolver({
            tasks: persistence,
            errands: errandStore,
            reminders: persistence,
            voiceProject: voiceWriteTarget,
            // "I sent quote 1042 to Smith" (owner decision, 2 Dec 2026).
            ...(quoteRepository
              ? {
                  quotes: async () =>
                    (await readLifecycleQuoteRegister(quoteRepository, quoteDeliveryRepository))
                      .summaries,
                  clients: clientStore,
                }
              : {}),
          }),
          queries: createAuthoritativeVoiceQueries({
            timezone: config.timezone,
            tasks: persistence,
            reminders: persistence,
            projects: projectStore,
            quotes: quoteStore,
            assets: assetStore,
            enquiries: enquiryStore,
            invoices: invoiceStore,
            errands: errandStore,
            builds: buildStore,
            awaitingDecisions: () =>
              readAwaitingDecisions({ toolActions: toolActionService, workbench }),
            ...(quoteRepository
              ? {
                  quoteRegister: async () =>
                    (await readLifecycleQuoteRegister(quoteRepository, quoteDeliveryRepository))
                      .summaries,
                }
              : {}),
          }),
          // Natural speech the exact parser declines is interpreted and routed
          // into the spoken-confirmation path — never dispatched directly (#567).
          interpretNaturalLanguage: true,
        }),
      voiceConversation,
      photoQuoteAnalyzer:
        options.photoQuoteAnalyzer !== undefined
          ? options.photoQuoteAnalyzer
          : usesEnvironment
            ? createPhotoQuoteAnalyzerFromEnv()
            : null,
      limits,
      voiceConversationStatus: resolvedVoiceConversation.status,
      securityHaltStatus:
        options.securityHaltStatus ??
        securityHaltStatusReader(
          new FileHaltStore(jarvisDataFile(HALT_FILE_BASENAME)),
          new FileHaltAckStore(jarvisDataFile(HALT_ACK_FILE_BASENAME)),
        ),
    }),
    adapter,
    { logger: options.logger, abortOnError: false },
  );

  app.enableShutdownHooks();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

/** The owner's zone for "yesterday"; an invalid setting falls back to Melbourne. */
function workbenchTimezone(configured: string | undefined): string {
  try {
    return resolveReminderTimezone(configured);
  } catch {
    return "Australia/Melbourne";
  }
}
