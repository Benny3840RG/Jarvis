import { setTimeout } from "node:timers/promises";

import { resolveJarvisApiConfig } from "../../mcp/config.js";
import { JarvisApiClient } from "../../mcp/jarvisApiClient.js";
import { formatBriefForTelegram } from "./telegramBriefMessage.js";
import { sendTelegramMessage, type TelegramFetch } from "./telegramClient.js";
import { resolveTelegramBriefConfig } from "./telegramConfig.js";

export type TelegramBriefResult = { status: "off" } | { status: "sent"; messageId: number };

/** Waits between attempts to read the brief: one slow moment at 6:30 must not cost the day's brief. */
export const BRIEF_RETRY_DELAYS_MS: readonly number[] = [10_000, 60_000, 180_000];

/**
 * Read the daily brief from the local Jarvis HTTP API and push it to the
 * owner's Telegram chat. One shot: schedule it with cron or systemd. Read-only
 * towards Jarvis; nothing is sent if the brief cannot be read after a few tries.
 * Only reading is retried: sending again could deliver the brief twice.
 */
export async function runTelegramBrief(
  options: {
    env?: NodeJS.ProcessEnv;
    fetchImpl?: TelegramFetch;
    wait?: (ms: number) => Promise<unknown>;
  } = {},
): Promise<TelegramBriefResult> {
  const env = options.env ?? process.env;
  const telegram = resolveTelegramBriefConfig(env);
  if (telegram === null) return { status: "off" };

  const jarvis = new JarvisApiClient(resolveJarvisApiConfig(env), options.fetchImpl);
  const wait = options.wait ?? ((ms: number) => setTimeout(ms));
  const readBrief = async (attempt = 0): ReturnType<typeof jarvis.getDailyBrief> => {
    try {
      return await jarvis.getDailyBrief();
    } catch (error) {
      const delay = BRIEF_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) throw error;
      await wait(delay);
      return readBrief(attempt + 1);
    }
  };
  const brief = await readBrief();
  const sent = await sendTelegramMessage(telegram, formatBriefForTelegram(brief), {
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  return { status: "sent", messageId: sent.messageId };
}
