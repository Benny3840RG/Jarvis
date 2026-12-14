import { readBoundedResponseText } from "../boundedResponse.js";
import type { TelegramBriefConfig } from "./telegramConfig.js";
import { TELEGRAM_MESSAGE_LIMIT } from "./telegramBriefMessage.js";

export type TelegramFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export const TELEGRAM_API_ORIGIN = "https://api.telegram.org";
export const TELEGRAM_RESPONSE_MAX_BYTES = 65_536;
export const TELEGRAM_DEADLINE_MS = 15_000;

/** A failed send. The message never contains the bot token and carries no cause. */
export class TelegramSendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TelegramSendError";
  }
}

function redact(text: string, token: string): string {
  return text.split(token).join("[redacted]").slice(0, 300);
}

/** Send one plain-text message (no Markdown or HTML parsing) to the owner's chat. */
export async function sendTelegramMessage(
  config: TelegramBriefConfig,
  text: string,
  options: { fetchImpl?: TelegramFetch; deadlineMs?: number } = {},
): Promise<{ messageId: number }> {
  if (text.length === 0 || text.length > TELEGRAM_MESSAGE_LIMIT) {
    throw new TelegramSendError(
      `Telegram message must be 1 to ${TELEGRAM_MESSAGE_LIMIT} characters.`,
    );
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const signal = AbortSignal.timeout(options.deadlineMs ?? TELEGRAM_DEADLINE_MS);

  let status: number;
  let body: string;
  try {
    const response = await fetchImpl(`${TELEGRAM_API_ORIGIN}/bot${config.botToken}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: config.ownerChatId,
        text,
        link_preview_options: { is_disabled: true },
      }),
      signal,
    });
    status = response.status;
    body = await readBoundedResponseText(response, {
      maxBytes: TELEGRAM_RESPONSE_MAX_BYTES,
      signal,
    });
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new TelegramSendError(`Telegram request failed: ${redact(detail, config.botToken)}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new TelegramSendError(`Telegram replied ${status} with a body that is not JSON.`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new TelegramSendError(`Telegram replied ${status} with a body that is not an object.`);
  }
  const reply = parsed as {
    ok?: unknown;
    description?: unknown;
    result?: { message_id?: unknown };
  };
  if (status !== 200 || reply.ok !== true) {
    const description = typeof reply.description === "string" ? `: ${reply.description}` : "";
    throw new TelegramSendError(
      redact(`Telegram refused the message (${status})${description}`, config.botToken),
    );
  }
  const messageId = reply.result?.message_id;
  if (typeof messageId !== "number" || !Number.isSafeInteger(messageId)) {
    throw new TelegramSendError("Telegram reported success without a message id.");
  }
  return { messageId };
}
