/**
 * Telegram brief configuration. Off unless both the bot token and the owner's
 * chat id are set; half a configuration, or a malformed value, refuses to start.
 * Error messages name the variable and never echo its value.
 */
export interface TelegramBriefConfig {
  botToken: string;
  /** Numeric Telegram chat id. Kept as text so large ids keep every digit. */
  ownerChatId: string;
}

const TOKEN_VARIABLE = "JARVIS_TELEGRAM_BOT_TOKEN";
const CHAT_VARIABLE = "JARVIS_TELEGRAM_OWNER_CHAT_ID";

// BotFather tokens are "<bot id>:<secret>". The exact secret length is not
// documented, so this only checks the shape.
const TOKEN_PATTERN = /^\d{3,20}:[A-Za-z0-9_-]{20,100}$/;
const CHAT_ID_PATTERN = /^-?\d{1,20}$/;

function cleaned(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text ? text : undefined;
}

export function resolveTelegramBriefConfig(
  env: NodeJS.ProcessEnv = process.env,
): TelegramBriefConfig | null {
  const botToken = cleaned(env[TOKEN_VARIABLE]);
  const ownerChatId = cleaned(env[CHAT_VARIABLE]);
  if (botToken === undefined && ownerChatId === undefined) return null;
  if (botToken === undefined) {
    throw new Error(`${TOKEN_VARIABLE} is required when ${CHAT_VARIABLE} is set.`);
  }
  if (ownerChatId === undefined) {
    throw new Error(`${CHAT_VARIABLE} is required when ${TOKEN_VARIABLE} is set.`);
  }
  if (!TOKEN_PATTERN.test(botToken)) {
    throw new Error(`${TOKEN_VARIABLE} is not a Telegram bot token (expected <bot id>:<secret>).`);
  }
  if (!CHAT_ID_PATTERN.test(ownerChatId)) {
    throw new Error(`${CHAT_VARIABLE} must be a numeric Telegram chat id.`);
  }
  return { botToken, ownerChatId };
}
