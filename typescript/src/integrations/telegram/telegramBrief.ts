import { resolveJarvisApiConfig } from "../../mcp/config.js";
import { JarvisApiClient } from "../../mcp/jarvisApiClient.js";
import { formatBriefForTelegram } from "./telegramBriefMessage.js";
import { sendTelegramMessage, type TelegramFetch } from "./telegramClient.js";
import { resolveTelegramBriefConfig } from "./telegramConfig.js";

export type TelegramBriefResult = { status: "off" } | { status: "sent"; messageId: number };

/**
 * Read the daily brief from the local Jarvis HTTP API and push it to the
 * owner's Telegram chat. One shot: schedule it with cron or systemd. Read-only
 * towards Jarvis; nothing is sent if the brief cannot be read.
 */
export async function runTelegramBrief(
  options: { env?: NodeJS.ProcessEnv; fetchImpl?: TelegramFetch } = {},
): Promise<TelegramBriefResult> {
  const env = options.env ?? process.env;
  const telegram = resolveTelegramBriefConfig(env);
  if (telegram === null) return { status: "off" };

  const jarvis = new JarvisApiClient(resolveJarvisApiConfig(env), options.fetchImpl);
  const brief = await jarvis.getDailyBrief();
  const sent = await sendTelegramMessage(telegram, formatBriefForTelegram(brief), {
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  return { status: "sent", messageId: sent.messageId };
}
