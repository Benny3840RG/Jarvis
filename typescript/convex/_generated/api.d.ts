/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type { ComponentApi } from "@convex-dev/rate-limiter/_generated/component.js";
import type * as assets from "../assets.js";
import type * as assistantState from "../assistantState.js";
import type * as auditEvents from "../auditEvents.js";
import type * as authHelpers from "../authHelpers.js";
import type * as buildLogs from "../buildLogs.js";
import type * as buildOwnership from "../buildOwnership.js";
import type * as builds from "../builds.js";
import type * as developmentEvidence from "../developmentEvidence.js";
import type * as developmentSchema from "../developmentSchema.js";
import type * as developmentState from "../developmentState.js";
import type * as developmentValidators from "../developmentValidators.js";
import type * as developmentWorkerClaims from "../developmentWorkerClaims.js";
import type * as externalReconciliationValidators from "../externalReconciliationValidators.js";
import type * as externalReconciliations from "../externalReconciliations.js";
import type * as internalActionValidators from "../internalActionValidators.js";
import type * as memoryChangeSetLogic from "../memoryChangeSetLogic.js";
import type * as memoryChangeSetValidators from "../memoryChangeSetValidators.js";
import type * as memoryChangeSets from "../memoryChangeSets.js";
import type * as noteValidators from "../noteValidators.js";
import type * as notes from "../notes.js";
import type * as omegaActionContracts from "../omegaActionContracts.js";
import type * as omegaContradictionResolutions from "../omegaContradictionResolutions.js";
import type * as omegaExecutionGate from "../omegaExecutionGate.js";
import type * as omegaMissionControls from "../omegaMissionControls.js";
import type * as omegaMissions from "../omegaMissions.js";
import type * as omegaReconciliation from "../omegaReconciliation.js";
import type * as omegaSchema from "../omegaSchema.js";
import type * as omegaValidators from "../omegaValidators.js";
import type * as orchestrationCommissioning from "../orchestrationCommissioning.js";
import type * as orchestrationState from "../orchestrationState.js";
import type * as orchestrationValidators from "../orchestrationValidators.js";
import type * as preferences from "../preferences.js";
import type * as projectRecords from "../projectRecords.js";
import type * as projects from "../projects.js";
import type * as quoteDeliveries from "../quoteDeliveries.js";
import type * as quoteDeliveryValidators from "../quoteDeliveryValidators.js";
import type * as quoteFinalization from "../quoteFinalization.js";
import type * as quoteMigration from "../quoteMigration.js";
import type * as quotePdfArtifactValidators from "../quotePdfArtifactValidators.js";
import type * as quotePdfArtifacts from "../quotePdfArtifacts.js";
import type * as quoteValidators from "../quoteValidators.js";
import type * as quotes from "../quotes.js";
import type * as reasoningJournal from "../reasoningJournal.js";
import type * as reminderDeliveries from "../reminderDeliveries.js";
import type * as reminderDeliveryValidators from "../reminderDeliveryValidators.js";
import type * as reminders from "../reminders.js";
import type * as runtimeEventValidators from "../runtimeEventValidators.js";
import type * as runtimeEvents from "../runtimeEvents.js";
import type * as safetyBindingValidators from "../safetyBindingValidators.js";
import type * as schemaBase from "../schemaBase.js";
import type * as tasks from "../tasks.js";
import type * as toolActionLogic from "../toolActionLogic.js";
import type * as toolActionValidators from "../toolActionValidators.js";
import type * as toolActions from "../toolActions.js";
import type * as toolExecutionReceipts from "../toolExecutionReceipts.js";
import type * as toolExecutionValidators from "../toolExecutionValidators.js";
import type * as totalityValidators from "../totalityValidators.js";
import type * as upgrades from "../upgrades.js";
import type * as validationReports from "../validationReports.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  assets: typeof assets;
  assistantState: typeof assistantState;
  auditEvents: typeof auditEvents;
  authHelpers: typeof authHelpers;
  buildLogs: typeof buildLogs;
  buildOwnership: typeof buildOwnership;
  builds: typeof builds;
  developmentEvidence: typeof developmentEvidence;
  developmentSchema: typeof developmentSchema;
  developmentState: typeof developmentState;
  developmentValidators: typeof developmentValidators;
  developmentWorkerClaims: typeof developmentWorkerClaims;
  externalReconciliationValidators: typeof externalReconciliationValidators;
  externalReconciliations: typeof externalReconciliations;
  internalActionValidators: typeof internalActionValidators;
  memoryChangeSetLogic: typeof memoryChangeSetLogic;
  memoryChangeSetValidators: typeof memoryChangeSetValidators;
  memoryChangeSets: typeof memoryChangeSets;
  noteValidators: typeof noteValidators;
  notes: typeof notes;
  omegaActionContracts: typeof omegaActionContracts;
  omegaContradictionResolutions: typeof omegaContradictionResolutions;
  omegaExecutionGate: typeof omegaExecutionGate;
  omegaMissionControls: typeof omegaMissionControls;
  omegaMissions: typeof omegaMissions;
  omegaReconciliation: typeof omegaReconciliation;
  omegaSchema: typeof omegaSchema;
  omegaValidators: typeof omegaValidators;
  orchestrationCommissioning: typeof orchestrationCommissioning;
  orchestrationState: typeof orchestrationState;
  orchestrationValidators: typeof orchestrationValidators;
  preferences: typeof preferences;
  projectRecords: typeof projectRecords;
  projects: typeof projects;
  quoteDeliveries: typeof quoteDeliveries;
  quoteDeliveryValidators: typeof quoteDeliveryValidators;
  quoteFinalization: typeof quoteFinalization;
  quoteMigration: typeof quoteMigration;
  quotePdfArtifactValidators: typeof quotePdfArtifactValidators;
  quotePdfArtifacts: typeof quotePdfArtifacts;
  quoteValidators: typeof quoteValidators;
  quotes: typeof quotes;
  reasoningJournal: typeof reasoningJournal;
  reminderDeliveries: typeof reminderDeliveries;
  reminderDeliveryValidators: typeof reminderDeliveryValidators;
  reminders: typeof reminders;
  runtimeEventValidators: typeof runtimeEventValidators;
  runtimeEvents: typeof runtimeEvents;
  safetyBindingValidators: typeof safetyBindingValidators;
  schemaBase: typeof schemaBase;
  tasks: typeof tasks;
  toolActionLogic: typeof toolActionLogic;
  toolActionValidators: typeof toolActionValidators;
  toolActions: typeof toolActions;
  toolExecutionReceipts: typeof toolExecutionReceipts;
  toolExecutionValidators: typeof toolExecutionValidators;
  totalityValidators: typeof totalityValidators;
  upgrades: typeof upgrades;
  validationReports: typeof validationReports;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  rateLimiter: ComponentApi<"rateLimiter">;
};
