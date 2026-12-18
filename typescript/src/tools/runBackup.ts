import { createReminderDeliveryStoreFromEnv } from "../persistence/reminderDeliveryStoreFactory.js";
import { loadEnvFile } from "node:process";
import { pathToFileURL } from "node:url";

import {
  exportBackup,
  readBackupFile,
  restoreBackupIntoEmptyProvider,
  verifyBackupRestore,
  writeBackupFile,
  type BackupMemoryStores,
} from "../backup/backup.js";
import { createPersistenceFromEnv } from "../persistence/persistence.js";
import { resolvePersistenceProviderName } from "../persistence/providerSelection.js";
import { JsonBuildStore } from "../builds/jsonBuildStore.js";
import { ConvexBuildStore } from "../builds/convexBuildStore.js";
import { JsonBuildLogStore } from "../buildLog/jsonBuildLogStore.js";
import { ConvexBuildLogStore } from "../buildLog/convexBuildLogStore.js";
import { JsonUpgradeStore } from "../upgrades/jsonUpgradeStore.js";
import { ConvexUpgradeStore } from "../upgrades/convexUpgradeStore.js";
import { JsonAssetStore } from "../assets/jsonAssetStore.js";
import { ConvexAssetStore } from "../assets/convexAssetStore.js";
import { JsonPreferenceStore } from "../preferences/jsonPreferenceStore.js";
import { ConvexPreferenceStore } from "../preferences/convexPreferenceStore.js";
import { redactSecret } from "./convexSmoke.js";
import { writeBackupVerifyReceipt } from "../settings/dangerZone/backupReceipt.js";
import { runArchiveV4Command, isArchiveV4Command, archiveV4Usage } from "./runBackupV4.js";

function loadLocalEnvironment(): void {
  try {
    loadEnvFile(".env.local");
  } catch (error: unknown) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
}

/**
 * Builds/build logs/upgrades/assets/preferences, wired to whichever provider
 * PERSISTENCE_PROVIDER selects — the same "memory store" bundle used by
 * `npm run import:convex`. Every other durable-memory domain (clients, quotes,
 * invoices, projects, ...) is still outside backup's reach; see the backup
 * module's BackupMemoryStores doc comment and typescript/docs/ROADMAP.md.
 */
export function createMemoryStoresFromEnv(): BackupMemoryStores {
  return resolvePersistenceProviderName() === "convex"
    ? {
        builds: new ConvexBuildStore(),
        buildLogs: new ConvexBuildLogStore(),
        upgrades: new ConvexUpgradeStore(),
        assets: new ConvexAssetStore(),
        preferences: new ConvexPreferenceStore(),
      }
    : {
        builds: new JsonBuildStore(),
        buildLogs: new JsonBuildLogStore(),
        upgrades: new JsonUpgradeStore(),
        assets: new JsonAssetStore(),
        preferences: new JsonPreferenceStore(),
      };
}

function usage(): never {
  throw new Error(
    [
      "Usage:",
      "  npm run backup -- export <file>",
      "  npm run backup -- verify <file>",
      "  npm run backup -- restore <file> --confirm-empty-target",
      ...archiveV4Usage(),
      "",
      "Covers state, tasks, reminders, builds, build logs, upgrades, assets, and",
      "preferences. Restore refuses a target where any of those already hold data.",
      "Every other durable-memory domain (clients, quotes, invoices, projects, ...)",
      "is not yet covered — see typescript/docs/ROADMAP.md.",
    ].join("\n"),
  );
}

async function main(): Promise<void> {
  loadLocalEnvironment();
  const argv = process.argv.slice(2);

  // Archive v4 is additive: it has its own subcommands and its own argument
  // shape, and it changes nothing about what `export`/`verify`/`restore` do.
  if (argv[0] !== undefined && isArchiveV4Command(argv[0])) {
    await runArchiveV4Command(argv[0], argv.slice(1), usage);
    return;
  }

  const [command, filePath, confirmation, ...extra] = argv;
  if (!command || !filePath || extra.length > 0) usage();

  if (command === "export") {
    if (confirmation !== undefined) usage();
    const archive = await exportBackup(
      createPersistenceFromEnv(),
      undefined,
      createMemoryStoresFromEnv(),
      createReminderDeliveryStoreFromEnv(),
    );
    await writeBackupFile(filePath, archive);
    console.log(
      `Backup written: ${filePath} (${archive.tasks.length} task(s), ${archive.reminders.length} reminder(s), ` +
        `${archive.builds.length} build(s), ${archive.buildLogs.length} build log(s), ` +
        `${archive.upgrades.length} upgrade(s), ${archive.assets.length} asset(s), ` +
        `${archive.preferences.length} preference(s), ` +
        `${archive.reminderDeliveries?.length ?? 0} reminder delivery record(s)).`,
    );
    return;
  }

  const archive = await readBackupFile(filePath);

  if (command === "verify") {
    if (confirmation !== undefined) usage();
    const result = await verifyBackupRestore(archive);
    await writeBackupVerifyReceipt(filePath, new Date());
    console.log(
      `Backup verified in isolated storage: ${result.taskCount} task(s), ${result.reminderCount} reminder(s), ` +
        `${result.buildCount} build(s), ${result.buildLogCount} build log(s), ${result.upgradeCount} upgrade(s), ` +
        `${result.assetCount} asset(s), ${result.preferenceCount} preference(s), ` +
        `${result.reminderDeliveryCount} reminder delivery record(s), assistant state restored.`,
    );
    return;
  }

  if (command === "restore") {
    if (confirmation !== "--confirm-empty-target") usage();
    const result = await restoreBackupIntoEmptyProvider(
      createPersistenceFromEnv(),
      archive,
      createMemoryStoresFromEnv(),
      createReminderDeliveryStoreFromEnv(),
    );
    console.log(
      `Backup restored into empty provider: ${result.taskCount} task(s), ${result.reminderCount} reminder(s), ` +
        `${result.buildCount} build(s), ${result.buildLogCount} build log(s), ${result.upgradeCount} upgrade(s), ` +
        `${result.assetCount} asset(s), ${result.preferenceCount} preference(s), ` +
        `${result.reminderDeliveryCount} reminder delivery record(s), assistant state restored.`,
    );
    return;
  }

  usage();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error("Backup command failed:", redactSecret(error, process.env.JARVIS_SERVICE_TOKEN));
    process.exitCode = 1;
  });
}
