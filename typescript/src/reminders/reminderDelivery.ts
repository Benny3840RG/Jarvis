import type { Reminder } from "../persistence/types.js";

/**
 * Reminder delivery record (NOLAN Persistent Presence v1, steps 1–3).
 *
 * One durable record per reminder occurrence (reminder id + due time), with a
 * stable `deliveryId` that every send of that occurrence reuses: the first
 * send, a resend after an interrupted send, a transport retry and the single
 * acknowledgement retry. Every state change is appended to a bounded event
 * log so a duplicate or a late send can be explained afterwards.
 *
 * Delivery and acknowledgement are separate. `status` says what happened to
 * the transport (sending, sent, retrying, failed, expired); `ackState` says
 * whether Benny tapped OK. A missing OK never means the notification was
 * missed: a normal reminder is never re-sent for it, an important one gets one
 * re-send after 15 minutes, and either is then recorded as unconfirmed.
 *
 * This module is pure. Stores persist records with a compare-and-set on
 * `version` (see `reminderDeliveryStore.ts`); the runtime applies decisions.
 */

export const REMINDER_PRIORITIES = ["normal", "important"] as const;
export type ReminderPriority = (typeof REMINDER_PRIORITIES)[number];

export const REMINDER_DELIVERY_MECHANISMS = ["server", "apple-reminders"] as const;
export type ReminderDeliveryMechanism = (typeof REMINDER_DELIVERY_MECHANISMS)[number];

export const REMINDER_DELIVERY_STATUSES = [
  "sending",
  "retrying",
  "sent",
  "failed",
  "expired",
] as const;
export type ReminderDeliveryStatus = (typeof REMINDER_DELIVERY_STATUSES)[number];

export const REMINDER_ACK_STATES = ["pending", "acknowledged", "unconfirmed"] as const;
export type ReminderAckState = (typeof REMINDER_ACK_STATES)[number];

export const REMINDER_SEND_REASONS = [
  "first",
  "interrupted",
  "transport-retry",
  "ack-retry",
] as const;
export type ReminderSendReason = (typeof REMINDER_SEND_REASONS)[number];

export const REMINDER_DELIVERY_EVENT_KINDS = [
  "claimed",
  "sent",
  "send-failed",
  "gave-up",
  "expired",
  "acknowledged",
  "unconfirmed",
  "completion-conflict",
  "restored",
] as const;
export type ReminderDeliveryEventKind = (typeof REMINDER_DELIVERY_EVENT_KINDS)[number];

export type ReminderDeliveryEvent = {
  at: number;
  kind: ReminderDeliveryEventKind;
  /** Short machine-readable detail (a send reason or error category). Never reminder content. */
  detail?: string;
};

export type ReminderDeliveryRecord = {
  deliveryId: string;
  reminderId: string;
  dueAt: number;
  priority: ReminderPriority;
  status: ReminderDeliveryStatus;
  ackState?: ReminderAckState;
  /** The send in progress or being retried; kept so a recovered send keeps its reason. */
  sendReason?: ReminderSendReason;
  /** Transport attempts, successful or not. */
  attempts: number;
  /** Sends the transport accepted. More than one is a duplicate, explained by `events`. */
  sends: number;
  ackRetries: number;
  late: boolean;
  firstSentAt?: number;
  lastSentAt?: number;
  acknowledgedAt?: number;
  nextAttemptAt?: number;
  leaseOwner?: string;
  leaseUntil?: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
  /** Compare-and-set version: 1 on first write, +1 on every write. */
  version: number;
  events: ReminderDeliveryEvent[];
};

export type ReminderDeliveryPolicy = Readonly<{
  /** On time = first send within this of the due time (spec: 5 minutes). */
  onTimeMs: number;
  /** How long to wait for OK before the one important retry or "unconfirmed" (spec: 15 minutes). */
  ackWindowMs: number;
  /** Past this, an undelivered occurrence is recorded as expired or given up instead of sent. */
  staleAfterMs: number;
  /** How long a claimed send blocks other workers before it is treated as interrupted. */
  leaseMs: number;
  /** Permanent transport errors (HTTP 4xx other than 408/429) are tried at most this often. */
  maxPermanentAttempts: number;
  /** Backoff for transient transport errors: base, doubled per attempt, capped. */
  retryBaseMs: number;
  retryMaxMs: number;
}>;

const MINUTE_MS = 60_000;

export const DEFAULT_REMINDER_DELIVERY_POLICY: ReminderDeliveryPolicy = {
  onTimeMs: 5 * MINUTE_MS,
  ackWindowMs: 15 * MINUTE_MS,
  staleAfterMs: 24 * 60 * MINUTE_MS,
  leaseMs: 2 * MINUTE_MS,
  maxPermanentAttempts: 3,
  retryBaseMs: 30_000,
  retryMaxMs: 5 * MINUTE_MS,
};

export const MAX_REMINDER_DELIVERY_EVENTS = 32;

export function reminderDeliveryKey(reminderId: string, dueAt: number): string {
  return `${reminderId}@${dueAt}`;
}

export function recordKey(record: Pick<ReminderDeliveryRecord, "reminderId" | "dueAt">): string {
  return reminderDeliveryKey(record.reminderId, record.dueAt);
}

export function reminderPriority(reminder: Pick<Reminder, "priority">): ReminderPriority {
  return reminder.priority ?? "normal";
}

export function reminderMechanism(
  reminder: Pick<Reminder, "deliveryMechanism">,
): ReminderDeliveryMechanism {
  return reminder.deliveryMechanism ?? "server";
}

/** Append an event, keeping the newest `MAX_REMINDER_DELIVERY_EVENTS`. */
export function withEvent(
  events: readonly ReminderDeliveryEvent[],
  event: ReminderDeliveryEvent,
): ReminderDeliveryEvent[] {
  const next = [...events, event];
  return next.length > MAX_REMINDER_DELIVERY_EVENTS
    ? next.slice(next.length - MAX_REMINDER_DELIVERY_EVENTS)
    : next;
}

export type ReminderDeliveryDecision =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "expire"; reason: "due-before-tracking" | "stale" }>
  | Readonly<{ kind: "give-up"; reason: "stale" }>
  | Readonly<{ kind: "send"; reason: ReminderSendReason }>
  | Readonly<{ kind: "unconfirm" }>;

type DueReminder = Reminder & { dueAt: number };

/**
 * What to do now for one due, server-delivered reminder occurrence.
 * `trackingSince` is when delivery tracking began for this store (or when the
 * backup it was restored from was taken): an occurrence due before it has no
 * trustworthy history and is recorded as expired rather than replayed.
 */
export function decideReminderDelivery(
  reminder: DueReminder,
  record: ReminderDeliveryRecord | undefined,
  now: number,
  trackingSince: number,
  policy: ReminderDeliveryPolicy = DEFAULT_REMINDER_DELIVERY_POLICY,
): ReminderDeliveryDecision {
  const overdueMs = now - reminder.dueAt;
  if (record === undefined) {
    if (reminder.dueAt < trackingSince) return { kind: "expire", reason: "due-before-tracking" };
    if (overdueMs > policy.staleAfterMs) return { kind: "expire", reason: "stale" };
    return { kind: "send", reason: "first" };
  }
  switch (record.status) {
    case "sending":
      if ((record.leaseUntil ?? 0) > now) return { kind: "none" };
      if (overdueMs > policy.staleAfterMs && record.sends === 0) {
        return { kind: "give-up", reason: "stale" };
      }
      return { kind: "send", reason: "interrupted" };
    case "retrying":
      if ((record.nextAttemptAt ?? 0) > now) return { kind: "none" };
      if (overdueMs > policy.staleAfterMs) return { kind: "give-up", reason: "stale" };
      return { kind: "send", reason: "transport-retry" };
    case "sent": {
      if (record.ackState !== "pending") return { kind: "none" };
      if (now - (record.lastSentAt ?? now) < policy.ackWindowMs) return { kind: "none" };
      if (record.priority === "important" && record.ackRetries === 0) {
        return { kind: "send", reason: "ack-retry" };
      }
      return { kind: "unconfirm" };
    }
    default:
      return { kind: "none" };
  }
}

/** Server-delivered reminders that are due now, earliest first. */
export function dueServerReminders(reminders: readonly Reminder[], now: number): DueReminder[] {
  return reminders
    .filter(
      (reminder): reminder is DueReminder =>
        typeof reminder.dueAt === "number" &&
        Number.isFinite(reminder.dueAt) &&
        reminder.dueAt <= now &&
        reminderMechanism(reminder) === "server",
    )
    .sort((a, b) => a.dueAt - b.dueAt || a.id.localeCompare(b.id));
}

export type TransportErrorClass = "transient" | "permanent";

/** An error a sink throws to say how the transport failed. */
export class ReminderTransportError extends Error {
  constructor(
    message: string,
    readonly errorClass: TransportErrorClass,
    readonly category: string,
  ) {
    super(message);
    this.name = "ReminderTransportError";
  }
}

export function classifyTransportError(error: unknown): {
  errorClass: TransportErrorClass;
  category: string;
} {
  if (error instanceof ReminderTransportError) {
    return { errorClass: error.errorClass, category: error.category };
  }
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return { errorClass: "transient", category: "timeout" };
  }
  return { errorClass: "transient", category: "network" };
}

export function transientRetryDelayMs(
  attempts: number,
  policy: ReminderDeliveryPolicy = DEFAULT_REMINDER_DELIVERY_POLICY,
): number {
  const exponent = Math.max(0, Math.min(attempts - 1, 20));
  return Math.min(policy.retryBaseMs * 2 ** exponent, policy.retryMaxMs);
}

// ---------------------------------------------------------------------------
// Strict parsing, shared by the JSON store and the backup archive.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oneOf<T extends string>(
  values: readonly T[],
  value: unknown,
  field: string,
  where: string,
): T {
  if (typeof value !== "string" || !(values as readonly string[]).includes(value)) {
    throw new Error(`${where} has an invalid ${field}.`);
  }
  return value as T;
}

function finite(value: unknown, field: string, where: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${where} has an invalid ${field}.`);
  }
  return value;
}

function count(value: unknown, field: string, where: string): number {
  const n = finite(value, field, where);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${where} has an invalid ${field}.`);
  return n;
}

function text(value: unknown, field: string, where: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 200) {
    throw new Error(`${where} has an invalid ${field}.`);
  }
  return value;
}

function optional<T>(value: unknown, parse: (value: unknown) => T): T | undefined {
  return value === undefined ? undefined : parse(value);
}

const RECORD_FIELDS = new Set([
  "deliveryId",
  "reminderId",
  "dueAt",
  "priority",
  "status",
  "ackState",
  "sendReason",
  "attempts",
  "sends",
  "ackRetries",
  "late",
  "firstSentAt",
  "lastSentAt",
  "acknowledgedAt",
  "nextAttemptAt",
  "leaseOwner",
  "leaseUntil",
  "lastError",
  "createdAt",
  "updatedAt",
  "version",
  "events",
]);

export function parseReminderDeliveryRecord(
  value: unknown,
  where = "Reminder delivery record",
): ReminderDeliveryRecord {
  if (!isRecord(value)) throw new Error(`${where} must be an object.`);
  for (const key of Object.keys(value)) {
    if (!RECORD_FIELDS.has(key)) throw new Error(`${where} has an unknown field ${key}.`);
  }
  if (!Array.isArray(value.events) || value.events.length > MAX_REMINDER_DELIVERY_EVENTS) {
    throw new Error(`${where} has an invalid events list.`);
  }
  const events = value.events.map((entry, index): ReminderDeliveryEvent => {
    const at = `${where} event ${index}`;
    if (!isRecord(entry)) throw new Error(`${at} must be an object.`);
    for (const key of Object.keys(entry)) {
      if (key !== "at" && key !== "kind" && key !== "detail") {
        throw new Error(`${at} has an unknown field ${key}.`);
      }
    }
    const detail = optional(entry.detail, (v) => text(v, "detail", at));
    return {
      at: finite(entry.at, "time", at),
      kind: oneOf(REMINDER_DELIVERY_EVENT_KINDS, entry.kind, "kind", at),
      ...(detail === undefined ? {} : { detail }),
    };
  });
  if (typeof value.late !== "boolean") throw new Error(`${where} has an invalid late flag.`);
  const version = count(value.version, "version", where);
  if (version < 1) throw new Error(`${where} has an invalid version.`);
  const ackState = optional(value.ackState, (v) =>
    oneOf(REMINDER_ACK_STATES, v, "ackState", where),
  );
  const sendReason = optional(value.sendReason, (v) =>
    oneOf(REMINDER_SEND_REASONS, v, "sendReason", where),
  );
  const optionalTimes = {
    firstSentAt: optional(value.firstSentAt, (v) => finite(v, "firstSentAt", where)),
    lastSentAt: optional(value.lastSentAt, (v) => finite(v, "lastSentAt", where)),
    acknowledgedAt: optional(value.acknowledgedAt, (v) => finite(v, "acknowledgedAt", where)),
    nextAttemptAt: optional(value.nextAttemptAt, (v) => finite(v, "nextAttemptAt", where)),
    leaseUntil: optional(value.leaseUntil, (v) => finite(v, "leaseUntil", where)),
  };
  const leaseOwner = optional(value.leaseOwner, (v) => text(v, "leaseOwner", where));
  const lastError = optional(value.lastError, (v) => text(v, "lastError", where));
  const record: ReminderDeliveryRecord = {
    deliveryId: text(value.deliveryId, "deliveryId", where),
    reminderId: text(value.reminderId, "reminderId", where),
    dueAt: finite(value.dueAt, "dueAt", where),
    priority: oneOf(REMINDER_PRIORITIES, value.priority, "priority", where),
    status: oneOf(REMINDER_DELIVERY_STATUSES, value.status, "status", where),
    ...(ackState === undefined ? {} : { ackState }),
    ...(sendReason === undefined ? {} : { sendReason }),
    attempts: count(value.attempts, "attempts", where),
    sends: count(value.sends, "sends", where),
    ackRetries: count(value.ackRetries, "ackRetries", where),
    late: value.late,
    ...Object.fromEntries(Object.entries(optionalTimes).filter(([, v]) => v !== undefined)),
    ...(leaseOwner === undefined ? {} : { leaseOwner }),
    ...(lastError === undefined ? {} : { lastError }),
    createdAt: finite(value.createdAt, "createdAt", where),
    updatedAt: finite(value.updatedAt, "updatedAt", where),
    version,
    events,
  };
  return record;
}

export function cloneReminderDeliveryRecord(
  record: ReminderDeliveryRecord,
): ReminderDeliveryRecord {
  return { ...record, events: record.events.map((event) => ({ ...event })) };
}

/**
 * The stored delivery fields for a new reminder. Defaults are not stored, so a
 * normal, server-delivered reminder looks exactly like one created before
 * these fields existed.
 */
export function reminderDeliveryFields(
  options: { priority?: unknown; deliveryMechanism?: unknown } | undefined,
  where = "Reminder",
): Pick<Reminder, "priority" | "deliveryMechanism"> {
  const priority =
    options?.priority === undefined
      ? "normal"
      : oneOf(REMINDER_PRIORITIES, options.priority, "priority", where);
  const deliveryMechanism =
    options?.deliveryMechanism === undefined
      ? "server"
      : oneOf(REMINDER_DELIVERY_MECHANISMS, options.deliveryMechanism, "deliveryMechanism", where);
  return {
    ...(priority === "normal" ? {} : { priority }),
    ...(deliveryMechanism === "server" ? {} : { deliveryMechanism }),
  };
}

/** Delivery fields to carry over when a reminder is rewritten (update, restore, reschedule). */
export function keptReminderDeliveryFields(
  reminder: Pick<Reminder, "priority" | "deliveryMechanism">,
): Pick<Reminder, "priority" | "deliveryMechanism"> {
  return reminderDeliveryFields(reminder);
}

export function findRecordFor(
  records: readonly ReminderDeliveryRecord[],
  reminderId: string,
  dueAt: number,
): ReminderDeliveryRecord | undefined {
  const key = reminderDeliveryKey(reminderId, dueAt);
  return records.find((record) => recordKey(record) === key);
}
