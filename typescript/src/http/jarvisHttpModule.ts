import type { DynamicModule } from "@nestjs/common";
import { Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";

import type { ToolActionService } from "../actions/toolActions.js";
import type { ToolExecutionService } from "../actions/toolExecution.js";
import type { BusinessSettingsStore } from "../businessSettings/businessSettings.js";
import type { EnquiryStore } from "../enquiries/enquiry.js";
import type { InvoiceStore } from "../invoices/invoice.js";
import type { ClientStore } from "../clients/client.js";
import type { PropertyStore } from "../properties/property.js";
import type { ProjectStore } from "../projects/project.js";
import type { QuoteStore } from "../quotes/quote.js";
import type { QuoteDeliveryRepository } from "../quotes/quoteDeliveryRepository.js";
import type { QuotePdfArtifactRepository } from "../quotes/quotePdfArtifactRepository.js";
import type { QuoteRepository } from "../quotes/quoteRepository.js";
import type { ErrandStore } from "../errands/errand.js";
import type { BuildStore } from "../builds/build.js";
import type { BuildLogStore } from "../buildLog/buildLogEntry.js";
import type { UpgradeStore } from "../upgrades/upgrade.js";
import type { AssetStore } from "../assets/asset.js";
import type { PreferenceStore } from "../preferences/preference.js";
import type { NoteStore } from "../notes/note.js";
import type { MemoryChangeSetService } from "../memory/memoryChangeSets.js";
import type { PersistenceProvider } from "../persistence/persistence.js";
import type { PersistenceProviderName } from "../persistence/providerSelection.js";
import type { TotalityPipeline } from "../totality/totalityPipeline.js";
import type { ExternalReconciliationReadStore } from "../reconciliation/externalReconciliation.js";
import type { RuntimeReconciliationHealth } from "../reconciliation/runtimeReconciliationHost.js";
import type { ActivityEventReader } from "../operations/activityTimeline.js";
import type { DevelopmentLiveWorkSource } from "../development/liveWork.js";
import type { DevelopmentMissionAborter } from "../development/missionAbort.js";
import type { CredentialsRuntime } from "../settings/credentialsStatus.js";
import {
  createPersistenceSettingsService,
  PersistenceSettingsService,
} from "../settings/persistenceSettingsService.js";
import type { HttpAppConfig } from "./config.js";
import type { OidcVerifier } from "./oidcVerifier.js";
import type { DangerZoneService } from "../settings/dangerZone/service.js";
import { ActivityTimelineController } from "./activityTimelineController.js";
import { DangerZoneController } from "./dangerZoneController.js";
import { OwnerDecisionController } from "./ownerDecisionController.js";
import { SituationController } from "./situationController.js";
import { ApprovalsPageController } from "./approvalsPageController.js";
import type { OwnerDecisionService } from "../ownerGate/ownerDecisionService.js";
import { DevelopmentLiveWorkController } from "./developmentLiveWorkController.js";
import { DevelopmentMissionController } from "./developmentMissionController.js";
import { BusinessSettingsController } from "./businessSettingsController.js";
import { EnquiryController } from "./enquiryController.js";
import { InvoiceController } from "./invoiceController.js";
import { BriefController } from "./briefController.js";
import { BuildController } from "./buildController.js";
import { BuildLogController } from "./buildLogController.js";
import { UpgradeController } from "./upgradeController.js";
import { AssetController } from "./assetController.js";
import { PersistenceSettingsController } from "./persistenceSettingsController.js";
import { PreferenceController } from "./preferenceController.js";
import { NoteController } from "./noteController.js";
import { OperationsInboxController } from "./operationsInboxController.js";
import { ErrandController } from "./errandController.js";
import { MemoryChangeSetController } from "./memoryChangeSetController.js";
import { ProblemDetailsFilter } from "./problemDetails.js";
import { ClientController } from "./clientController.js";
import { PropertyController } from "./propertyController.js";
import { ProjectController } from "./projectController.js";
import { QuoteController } from "./quoteController.js";
import { ReconciliationController } from "./reconciliationController.js";
import { ReminderController } from "./reminderController.js";
import { RequestIdInterceptor } from "./requestId.js";
import { ServiceTokenGuard } from "./serviceTokenGuard.js";
import { CredentialsController } from "./credentialsController.js";
import { HudController } from "./hudController.js";
import { LimitsController } from "./limitsController.js";
import { PersistencePageController } from "./persistencePageController.js";
import { GeneralSettingsController } from "./generalSettingsController.js";
import { HealthController, OperatorSystemController } from "./systemControllers.js";
import { SystemStatusService } from "./systemStatusService.js";
import { TaskController } from "./taskController.js";
import { ToolActionController } from "./toolActionController.js";
import { CaptureProposalController } from "./captureProposalController.js";
import { TotalityController } from "./totalityController.js";
import { VoiceController } from "./voiceController.js";
import type { VoiceSessionRegistry } from "../voice/voiceSessionRegistry.js";
import type { LimitsReader } from "../settings/limits/liveLimits.js";
import type { VoiceConversationService } from "../voice/voiceConversation.js";
import type { PhotoQuoteAnalyzer } from "../quotes/photoQuoteAnalyzer.js";
import { PhotoQuoteDraftController } from "./photoQuoteDraftController.js";
import type { VoiceConversationStatus } from "../voice/voiceConversationFactory.js";
import type { VoiceDirectWriter } from "../voice/voiceDirectWrite.js";
import type { WorkbenchService } from "../workbench/workbenchService.js";
import { WorkbenchController } from "./workbenchController.js";
import type { VoiceWriteTarget } from "../voice/voiceWriteTarget.js";
import type { SecurityHaltStatus } from "../security/haltSupervisor.js";
import {
  HTTP_APP_CONFIG,
  HTTP_CREDENTIALS,
  HTTP_OIDC_VERIFIER,
  HTTP_BUSINESS_SETTINGS_STORE,
  HTTP_ENQUIRY_STORE,
  HTTP_INVOICE_STORE,
  HTTP_CLIENT_STORE,
  HTTP_PROPERTY_STORE,
  HTTP_PROJECT_STORE,
  HTTP_QUOTE_STORE,
  HTTP_QUOTE_REPOSITORY,
  HTTP_QUOTE_DELIVERY_REPOSITORY,
  HTTP_QUOTE_PDF_ARTIFACT_REPOSITORY,
  HTTP_ERRAND_STORE,
  HTTP_BUILD_STORE,
  HTTP_BUILD_LOG_STORE,
  HTTP_UPGRADE_STORE,
  HTTP_ASSET_STORE,
  HTTP_PREFERENCE_STORE,
  HTTP_NOTE_STORE,
  HTTP_ACTIVITY_EVENTS,
  HTTP_DEVELOPMENT_LIVE_WORK,
  HTTP_DEVELOPMENT_MISSIONS,
  HTTP_DANGER_ZONE,
  HTTP_OWNER_DECISIONS,
  HTTP_MEMORY_CHANGE_SETS,
  HTTP_PERSISTENCE,
  HTTP_PROVIDER_NAME,
  HTTP_LIMITS,
  HTTP_RECONCILIATION_HEALTH,
  HTTP_EXTERNAL_RECONCILIATION_READ_STORE,
  HTTP_TOOL_ACTIONS,
  HTTP_TOOL_EXECUTION,
  HTTP_TOTALITY_PIPELINE,
  HTTP_VOICE_REGISTRY,
  HTTP_VOICE_CONVERSATION,
  HTTP_PHOTO_QUOTE_ANALYZER,
  HTTP_VOICE_CONVERSATION_STATUS,
  HTTP_VOICE_WRITE_TARGET,
  HTTP_VOICE_DIRECT_WRITER,
  HTTP_WORKBENCH,
  HTTP_SECURITY_HALT_STATUS,
  HTTP_REMINDER_DELIVERY_STORE,
} from "./tokens.js";
import { ReminderDeliveryController } from "./reminderDeliveryController.js";
import type { ReminderDeliveryStore } from "../reminders/reminderDeliveryStore.js";

export type JarvisHttpModuleOptions = {
  persistence: PersistenceProvider;
  providerName: PersistenceProviderName;
  reconciliationHealth: () => RuntimeReconciliationHealth;
  externalReconciliationReadStore: ExternalReconciliationReadStore | null;
  config: HttpAppConfig;
  oidcVerifier: OidcVerifier | null;
  totalityPipeline: TotalityPipeline | null;
  memoryChangeSetService: MemoryChangeSetService | null;
  toolActionService: ToolActionService | null;
  toolExecutionService: ToolExecutionService | null;
  businessSettingsStore: BusinessSettingsStore;
  enquiryStore: EnquiryStore;
  invoiceStore: InvoiceStore;
  clientStore: ClientStore;
  propertyStore: PropertyStore;
  projectStore: ProjectStore;
  quoteStore: QuoteStore;
  quoteRepository: QuoteRepository | null;
  quoteDeliveryRepository: QuoteDeliveryRepository | null;
  quotePdfArtifactRepository: QuotePdfArtifactRepository | null;
  errandStore: ErrandStore;
  buildStore: BuildStore;
  buildLogStore: BuildLogStore;
  upgradeStore: UpgradeStore;
  assetStore: AssetStore;
  preferenceStore: PreferenceStore;
  noteStore: NoteStore;
  activityEventReader: ActivityEventReader | null;
  developmentLiveWorkSource: DevelopmentLiveWorkSource | null;
  developmentMissionAborter: DevelopmentMissionAborter | null;
  credentials: CredentialsRuntime;
  dangerZone: DangerZoneService;
  ownerDecisions: OwnerDecisionService;
  voiceSessionRegistry: VoiceSessionRegistry;
  voiceConversation: VoiceConversationService | null;
  /** Quote-from-photos vision analyser (#949); null answers 503. */
  photoQuoteAnalyzer: PhotoQuoteAnalyzer | null;
  limits: LimitsReader;
  voiceConversationStatus: VoiceConversationStatus;
  /** `nolan sec halt` read model for `GET /api/v1/status` (#839). */
  securityHaltStatus: () => Promise<SecurityHaltStatus>;
  voiceWriteTarget?: VoiceWriteTarget | null;
  /** Owner-approved direct voice writes with spoken undo; null keeps every write staged. */
  voiceDirectWriter?: VoiceDirectWriter | null;
  /** NOLAN job workbench (drafts by voice, "where did we get to"); null leaves it off. */
  workbench?: WorkbenchService | null;
  /** Reminder delivery records for the OK endpoint; null answers 503. */
  reminderDeliveryStore?: ReminderDeliveryStore | null;
};

@Module({})
export class JarvisHttpModule {
  static register(options: JarvisHttpModuleOptions): DynamicModule {
    return {
      module: JarvisHttpModule,
      controllers: [
        HealthController,
        OperatorSystemController,
        GeneralSettingsController,
        CredentialsController,
        LimitsController,
        PersistencePageController,
        HudController,
        TotalityController,
        MemoryChangeSetController,
        TaskController,
        ReminderController,
        ReminderDeliveryController,
        ToolActionController,
        CaptureProposalController,
        BusinessSettingsController,
        EnquiryController,
        InvoiceController,
        ClientController,
        PropertyController,
        ProjectController,
        PhotoQuoteDraftController,
        QuoteController,
        ReconciliationController,
        ErrandController,
        BuildController,
        BuildLogController,
        UpgradeController,
        AssetController,
        PersistenceSettingsController,
        PreferenceController,
        NoteController,
        BriefController,
        OperationsInboxController,
        ActivityTimelineController,
        DevelopmentLiveWorkController,
        DevelopmentMissionController,
        DangerZoneController,
        OwnerDecisionController,
        SituationController,
        ApprovalsPageController,
        VoiceController,
        WorkbenchController,
      ],
      providers: [
        { provide: HTTP_APP_CONFIG, useValue: options.config },
        { provide: HTTP_CREDENTIALS, useValue: options.credentials },
        { provide: HTTP_OIDC_VERIFIER, useValue: options.oidcVerifier },
        { provide: HTTP_PERSISTENCE, useValue: options.persistence },
        { provide: HTTP_CLIENT_STORE, useValue: options.clientStore },
        { provide: HTTP_PROPERTY_STORE, useValue: options.propertyStore },
        { provide: HTTP_PROJECT_STORE, useValue: options.projectStore },
        { provide: HTTP_QUOTE_STORE, useValue: options.quoteStore },
        { provide: HTTP_QUOTE_REPOSITORY, useValue: options.quoteRepository },
        {
          provide: HTTP_QUOTE_DELIVERY_REPOSITORY,
          useValue: options.quoteDeliveryRepository,
        },
        {
          provide: HTTP_QUOTE_PDF_ARTIFACT_REPOSITORY,
          useValue: options.quotePdfArtifactRepository,
        },
        { provide: HTTP_ERRAND_STORE, useValue: options.errandStore },
        { provide: HTTP_BUILD_STORE, useValue: options.buildStore },
        { provide: HTTP_BUILD_LOG_STORE, useValue: options.buildLogStore },
        { provide: HTTP_UPGRADE_STORE, useValue: options.upgradeStore },
        { provide: HTTP_ASSET_STORE, useValue: options.assetStore },
        { provide: HTTP_REMINDER_DELIVERY_STORE, useValue: options.reminderDeliveryStore ?? null },
        { provide: HTTP_PREFERENCE_STORE, useValue: options.preferenceStore },
        { provide: HTTP_NOTE_STORE, useValue: options.noteStore },
        { provide: HTTP_ACTIVITY_EVENTS, useValue: options.activityEventReader },
        {
          provide: HTTP_DEVELOPMENT_LIVE_WORK,
          useValue: options.developmentLiveWorkSource,
        },
        { provide: HTTP_DEVELOPMENT_MISSIONS, useValue: options.developmentMissionAborter },
        { provide: HTTP_DANGER_ZONE, useValue: options.dangerZone },
        { provide: HTTP_OWNER_DECISIONS, useValue: options.ownerDecisions },
        { provide: HTTP_PROVIDER_NAME, useValue: options.providerName },
        { provide: HTTP_LIMITS, useValue: options.limits },
        {
          provide: PersistenceSettingsService,
          useFactory: (
            persistence: JarvisHttpModuleOptions["persistence"],
            providerName: JarvisHttpModuleOptions["providerName"],
            config: HttpAppConfig,
          ) =>
            createPersistenceSettingsService({
              persistence,
              runningProvider: providerName,
              secrets: [
                config.currentToken,
                config.previousToken,
                process.env.JARVIS_SERVICE_TOKEN,
              ],
            }),
          inject: [HTTP_PERSISTENCE, HTTP_PROVIDER_NAME, HTTP_APP_CONFIG],
        },
        {
          provide: HTTP_RECONCILIATION_HEALTH,
          useValue: options.reconciliationHealth,
        },
        {
          provide: HTTP_EXTERNAL_RECONCILIATION_READ_STORE,
          useValue: options.externalReconciliationReadStore,
        },
        { provide: HTTP_TOTALITY_PIPELINE, useValue: options.totalityPipeline },
        {
          provide: HTTP_MEMORY_CHANGE_SETS,
          useValue: options.memoryChangeSetService,
        },
        { provide: HTTP_TOOL_ACTIONS, useValue: options.toolActionService },
        {
          provide: HTTP_TOOL_EXECUTION,
          useValue: options.toolExecutionService,
        },
        { provide: HTTP_BUSINESS_SETTINGS_STORE, useValue: options.businessSettingsStore },
        { provide: HTTP_ENQUIRY_STORE, useValue: options.enquiryStore },
        { provide: HTTP_INVOICE_STORE, useValue: options.invoiceStore },
        { provide: HTTP_VOICE_REGISTRY, useValue: options.voiceSessionRegistry },
        { provide: HTTP_VOICE_CONVERSATION, useValue: options.voiceConversation },
        { provide: HTTP_PHOTO_QUOTE_ANALYZER, useValue: options.photoQuoteAnalyzer },
        { provide: HTTP_VOICE_CONVERSATION_STATUS, useValue: options.voiceConversationStatus },
        { provide: HTTP_SECURITY_HALT_STATUS, useValue: options.securityHaltStatus },
        { provide: HTTP_VOICE_WRITE_TARGET, useValue: options.voiceWriteTarget ?? null },
        { provide: HTTP_VOICE_DIRECT_WRITER, useValue: options.voiceDirectWriter ?? null },
        { provide: HTTP_WORKBENCH, useValue: options.workbench ?? null },
        SystemStatusService,
        { provide: APP_GUARD, useClass: ServiceTokenGuard },
        { provide: APP_INTERCEPTOR, useClass: RequestIdInterceptor },
        { provide: APP_FILTER, useClass: ProblemDetailsFilter },
      ],
    };
  }
}
