import { readBoundedResponseText } from "../boundedResponse.js";
import type { TelegramBriefConfig } from "./telegramConfig.js";
import { TELEGRAM_MESSAGE_LIMIT } from "./telegramBriefMessage.js";

export type TelegramFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export const TELEGRAM_API_ORIGIN = "https://api.telegram.org";
export const TELEGRAM_RESPONSE_MAX_BYTES = 65_536;
/** getUpdates may return up to 100 updates, so its replies get more room. */
export const TELEGRAM_UPDATES_MAX_BYTES = 1_048_576;
export const TELEGRAM_DEADLINE_MS = 15_000;

/**
 * A failed Telegram call. The message never contains the bot token and carries
 * no cause. `status` is the HTTP status when Telegram answered, else undefined.
 */
export class TelegramApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "TelegramApiError";
  }
}

/** A failed sendMessage. */
export class TelegramSendError extends TelegramApiError {
  constructor(message: string, status?: number) {
    super(message, status);
    this.name = "TelegramSendError";
  }
}

export interface TelegramCallOptions {
  fetchImpl?: TelegramFetch;
  deadlineMs?: number;
  signal?: AbortSignal;
}

function redact(text: string, token: string): string {
  return text.split(token).join("[redacted]").slice(0, 300);
}

async function callTelegram(
  config: TelegramBriefConfig,
  method: string,
  payload: Record<string, unknown>,
  options: TelegramCallOptions & { maxBytes: number },
): Promise<unknown> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeout = AbortSignal.timeout(options.deadlineMs ?? TELEGRAM_DEADLINE_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

  let status: number;
  let body: string;
  try {
    const response = await fetchImpl(`${TELEGRAM_API_ORIGIN}/bot${config.botToken}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });
    status = response.status;
    body = await readBoundedResponseText(response, { maxBytes: options.maxBytes, signal });
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new TelegramApiError(
      `Telegram ${method} request failed: ${redact(detail, config.botToken)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new TelegramApiError(`Telegram replied ${status} with a body that is not JSON.`, status);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new TelegramApiError(
      `Telegram replied ${status} with a body that is not an object.`,
      status,
    );
  }
  const reply = parsed as { ok?: unknown; description?: unknown; result?: unknown };
  if (status !== 200 || reply.ok !== true) {
    const description = typeof reply.description === "string" ? `: ${reply.description}` : "";
    throw new TelegramApiError(
      redact(`Telegram refused ${method} (${status})${description}`, config.botToken),
      status,
    );
  }
  return reply.result;
}

/** Send one plain-text message (no Markdown or HTML parsing) to the owner's chat. */
export async function sendTelegramMessage(
  config: TelegramBriefConfig,
  text: string,
  options: TelegramCallOptions = {},
): Promise<{ messageId: number }> {
  if (text.length === 0 || text.length > TELEGRAM_MESSAGE_LIMIT) {
    throw new TelegramSendError(
      `Telegram message must be 1 to ${TELEGRAM_MESSAGE_LIMIT} characters.`,
    );
  }
  let result: unknown;
  try {
    result = await callTelegram(
      config,
      "sendMessage",
      { chat_id: config.ownerChatId, text, link_preview_options: { is_disabled: true } },
      { ...options, maxBytes: TELEGRAM_RESPONSE_MAX_BYTES },
    );
  } catch (error: unknown) {
    if (error instanceof TelegramApiError) throw new TelegramSendError(error.message, error.status);
    throw error;
  }
  const messageId = (result as { message_id?: unknown } | null)?.message_id;
  if (typeof messageId !== "number" || !Number.isSafeInteger(messageId)) {
    throw new TelegramSendError("Telegram reported success without a message id.");
  }
  return { messageId };
}

/** Show "typing…" in the owner's chat for about five seconds. Best effort: it never throws. */
export async function sendTelegramTyping(
  config: TelegramBriefConfig,
  options: TelegramCallOptions = {},
): Promise<void> {
  await callTelegram(
    config,
    "sendChatAction",
    { chat_id: config.ownerChatId, action: "typing" },
    { ...options, maxBytes: TELEGRAM_RESPONSE_MAX_BYTES },
  ).catch(() => undefined);
}

/** The parts of a Telegram update this integration reads. Everything else is ignored. */
export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id?: number;
    date?: number;
    chat?: { id?: number; type?: string };
    text?: string;
  };
}

/**
 * Long-poll for new messages. `offset` confirms every earlier update, so
 * Telegram never delivers them again.
 */
export async function getTelegramUpdates(
  config: TelegramBriefConfig,
  request: { offset?: number; timeoutSeconds: number },
  options: TelegramCallOptions = {},
): Promise<TelegramUpdate[]> {
  const result = await callTelegram(
    config,
    "getUpdates",
    {
      ...(request.offset === undefined ? {} : { offset: request.offset }),
      timeout: request.timeoutSeconds,
      allowed_updates: ["message"],
    },
    {
      ...options,
      deadlineMs: options.deadlineMs ?? (request.timeoutSeconds + 10) * 1000,
      maxBytes: TELEGRAM_UPDATES_MAX_BYTES,
    },
  );
  if (
    !Array.isArray(result) ||
    !result.every(
      (entry: unknown) =>
        typeof entry === "object" &&
        entry !== null &&
        Number.isSafeInteger((entry as { update_id?: unknown }).update_id),
    )
  ) {
    throw new TelegramApiError("Telegram getUpdates returned something other than updates.");
  }
  return result as TelegramUpdate[];
}
