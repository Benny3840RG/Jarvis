import type { RecordQuoteExternalSendInput } from "../quotes/quoteRepository.js";

export const EXTERNAL_RECIPIENT_MAX = 200;
export const EXTERNAL_NOTE_MAX = 500;
const FUTURE_SLACK_MS = 5 * 60 * 1000;
const MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

function revisionNumber(value: string): number {
  const revision = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(revision) || revision < 1) {
    throw new Error("revision must be a positive integer.");
  }
  return revision;
}

/**
 * `POST /api/v1/quotes/{quoteId}/revisions/{revision}/sent` body:
 * `{ recipient, sentAt?, note? }`. `sentAt` is an ISO time and defaults to now.
 */
export function parseRecordExternalSend(
  quoteId: string,
  revision: string,
  body: unknown,
  now: number,
  recordedVia: RecordQuoteExternalSendInput["recordedVia"],
): RecordQuoteExternalSendInput {
  if (!quoteId.trim()) throw new Error("quoteId is required.");
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("The body must be an object.");
  }
  const input = body as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (!["recipient", "sentAt", "note"].includes(key)) throw new Error(`${key} is not allowed.`);
  }
  if (typeof input.recipient !== "string" || !input.recipient.trim()) {
    throw new Error("recipient is required: who the quote was sent to.");
  }
  const recipient = input.recipient.trim();
  if (recipient.length > EXTERNAL_RECIPIENT_MAX) {
    throw new Error(`recipient must be at most ${EXTERNAL_RECIPIENT_MAX} characters.`);
  }
  let sentAt = now;
  if (input.sentAt !== undefined) {
    if (typeof input.sentAt !== "string") throw new Error("sentAt must be an ISO time.");
    sentAt = Date.parse(input.sentAt);
    if (!Number.isFinite(sentAt)) throw new Error("sentAt must be an ISO time.");
  }
  if (sentAt > now + FUTURE_SLACK_MS) throw new Error("sentAt cannot be in the future.");
  if (sentAt < now - MAX_AGE_MS) throw new Error("sentAt cannot be more than a year ago.");
  let note: string | undefined;
  if (input.note !== undefined) {
    if (typeof input.note !== "string") throw new Error("note must be text.");
    note = input.note.trim() || undefined;
    if (note && note.length > EXTERNAL_NOTE_MAX) {
      throw new Error(`note must be at most ${EXTERNAL_NOTE_MAX} characters.`);
    }
  }
  return {
    quoteId: quoteId.trim(),
    revision: revisionNumber(revision),
    sentAt,
    recipient,
    ...(note ? { note } : {}),
    recordedVia,
  };
}

export function parseRevisionRef(quoteId: string, revision: string) {
  if (!quoteId.trim()) throw new Error("quoteId is required.");
  return { quoteId: quoteId.trim(), revision: revisionNumber(revision) };
}
