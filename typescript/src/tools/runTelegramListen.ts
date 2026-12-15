import { loadEnvFile } from "node:process";

import { runTelegramListener } from "../integrations/telegram/telegramListener.js";

function loadLocalEnvironment(): void {
  try {
    loadEnvFile(".env.local");
  } catch (error: unknown) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
}

async function main(): Promise<void> {
  loadLocalEnvironment();
  const controller = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => controller.abort());
  }
  console.error("NOLAN Telegram listener starting. Ctrl-C to stop.");
  const result = await runTelegramListener({ signal: controller.signal });
  if (result.status === "off") {
    console.error(
      "NOLAN Telegram listener is off: set JARVIS_TELEGRAM_BOT_TOKEN and JARVIS_TELEGRAM_OWNER_CHAT_ID.",
    );
    process.exitCode = 1;
    return;
  }
  console.error("NOLAN Telegram listener stopped.");
}

main().catch((error: unknown) => {
  console.error(
    `NOLAN Telegram listener failed: ${error instanceof Error ? error.message : error}`,
  );
  process.exitCode = 1;
});
