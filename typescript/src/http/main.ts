import { loadEnvFile } from "node:process";

import { processRunningExecutions } from "../actions/runningExecutions.js";
import { createToolExecutionServiceFromEnv } from "../actions/toolExecutionFactory.js";
import { jarvisDataFile } from "../persistence/jarvisDataPaths.js";
import { FileHaltStore, HALT_FILE_BASENAME } from "../security/haltControl.js";
import {
  FileHaltAckStore,
  HALT_ACK_FILE_BASENAME,
  HaltSupervisor,
} from "../security/haltSupervisor.js";
import { createMicrosoftOutlookRuntimeFromEnv } from "../auth/microsoftOutlookRuntime.js";
import { assertOutlookReconciliationPairing } from "../auth/outlookReconciliationGuard.js";
import { createOutlookRuntimeReconciliationFactories } from "../reconciliation/outlookRuntimeReconciliation.js";
import { createRuntimeReconciliationHost } from "../reconciliation/runtimeReconciliationHost.js";
import {
  createPostHogTelemetryFromEnv,
  createReconciliationTelemetryObserver,
} from "../observability/posthog.js";
import { createPersistenceFromEnv } from "../persistence/providerSelection.js";
import {
  ReminderAlertRuntime,
  createNtfySink,
  resolveReminderAlertConfig,
} from "../reminders/reminderAlertRuntime.js";
import { createReminderDeliveryStoreFromEnv } from "../persistence/reminderDeliveryStoreFactory.js";
import { createJarvisHttpApp } from "./app.js";
import { resolveHttpListenConfig } from "./config.js";

/**
 * Due-reminder push alerts (off unless an ntfy topic is configured). Reads
 * reminders through its own read-only provider handle and records every send
 * in the durable delivery store; never changes a reminder.
 */
function createReminderAlertsFromEnv(): ReminderAlertRuntime | null {
  const config = resolveReminderAlertConfig();
  if (!config.enabled) return null;
  const persistence = createPersistenceFromEnv();
  return new ReminderAlertRuntime({
    listReminders: () => persistence.listReminders(),
    store: createReminderDeliveryStoreFromEnv(),
    sink: createNtfySink(config.ntfy),
    intervalMs: config.intervalMs,
    onError: () => console.error("A reminder alert could not be checked or sent."),
    // Ids and categories only: never a title or due time.
    onEvent: (entry) =>
      console.log(
        `reminder-delivery ${entry.kind} delivery=${entry.deliveryId} reminder=${entry.reminderId}${
          entry.detail ? ` detail=${entry.detail}` : ""
        }`,
      ),
  });
}

function loadLocalEnvironment(): void {
  try {
    loadEnvFile(".env.local");
  } catch (error: unknown) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
}

async function main(): Promise<void> {
  loadLocalEnvironment();
  assertOutlookReconciliationPairing();
  const listen = resolveHttpListenConfig();
  const outlookRuntime = createMicrosoftOutlookRuntimeFromEnv();
  const telemetry = createPostHogTelemetryFromEnv();
  const reconciliation = createRuntimeReconciliationHost(
    process.env,
    createOutlookRuntimeReconciliationFactories(outlookRuntime, {
      observeCycle: createReconciliationTelemetryObserver(telemetry),
    }),
  );
  const toolExecutionService = createToolExecutionServiceFromEnv(
    outlookRuntime?.quoteEmailProvider,
  );
  const reminderAlerts = createReminderAlertsFromEnv();
  const app = await createJarvisHttpApp({
    reconciliationHealth: () => reconciliation.health(),
    toolExecutionService,
    telemetry,
  });

  // `nolan sec halt` (#839): cancels this process's running governed tool
  // executions and stops the reconciliation loop before it reports a
  // verified stop. The supervisor owns both initial start and resume, so a
  // halt present during service startup fails closed without a restart race.
  const haltSupervisor = new HaltSupervisor(
    new FileHaltStore(jarvisDataFile(HALT_FILE_BASENAME)),
    new FileHaltAckStore(jarvisDataFile(HALT_ACK_FILE_BASENAME)),
    processRunningExecutions,
    {
      managedRuntimes: reminderAlerts ? [reconciliation, reminderAlerts] : [reconciliation],
      onError: () => console.error("Security halt supervision failed."),
    },
  );

  try {
    await app.listen(listen);
    // Preserve fail-closed startup: initial runtime start or halt-stop failure
    // tears the service down instead of being hidden in the polling loop.
    await haltSupervisor.tick();
    haltSupervisor.start();
  } catch (error: unknown) {
    await haltSupervisor.stop();
    await reconciliation.stop();
    await reminderAlerts?.stop();
    await app.close();
    throw error;
  }

  console.log(`Jarvis HTTP is listening on http://${listen.host}:${listen.port}`);
  if (reminderAlerts) console.log("Reminder alerts are on: due reminders are pushed to ntfy.");

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await haltSupervisor.stop();
    await reconciliation.stop();
    await reminderAlerts?.stop();
    await app.close();
    process.exit(0);
  };

  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}

main().catch(() => {
  console.error(
    "Jarvis HTTP failed to start. Check its provider, token, timezone, host, port, and reminder alert configuration.",
  );
  process.exitCode = 1;
});
