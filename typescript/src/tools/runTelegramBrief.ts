import { loadEnvFile } from "node:process";

import { runTelegramBrief } from "../integrations/telegram/telegramBrief.js";

function loadLocalEnvironment(): void {
  try {
    loadEnvFile(".env.local");
  } catch (error: unknown) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
}

async function main(): Promise<void> {
  loadLocalEnvironment();
  const result = await runTelegramBrief();
  if (result.status === "off") {
    console.error(
      "NOLAN Telegram brief is off: set JARVIS_TELEGRAM_BOT_TOKEN and JARVIS_TELEGRAM_OWNER_CHAT_ID.",
    );
    process.exitCode = 1;
    return;
  }
  console.log(`NOLAN brief sent to Telegram (message ${result.messageId}).`);
}

main().catch((error: unknown) => {
  console.error(`NOLAN Telegram brief failed: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
