import { randomUUID } from "node:crypto";

import type { Reminder } from "../persistence/types.js";
import {
  DEFAULT_REMINDER_DELIVERY_POLICY,
  ReminderTransportError,
  classifyTransportError,
  decideReminderDelivery,
  dueServerReminders,
  findRecordFor,
  reminderPriority,
  transientRetryDelayMs,
  withEvent,
  type ReminderDeliveryEventKind,
  type ReminderDeliveryPolicy,
  type ReminderDeliveryRecord,
  type ReminderPriority,
  type ReminderSendReason,
} from "./reminderDelivery.js";
import type { ReminderDeliveryStore } from "./reminderDeliveryStore.js";

/**
 * Reminder alert runtime: a small loop inside the HTTP service that checks the
 * reminder list on a short interval and delivers each due, server-delivered
 * reminder through one sink (ntfy). It never changes reminders.
 *
 * Every send goes through the durable delivery record (`reminderDelivery.ts`):
 * a send is claimed (compare-and-set) before it leaves and completed after, so
 * a restart, a crash between send and record, or a second worker cannot lose a
 * reminder or send it twice without a logged reason. The notification itself
 * is generic: no title, no time, no detail; those stay behind auth.
 *
 * Start and stop are idempotent so the security-halt supervisor can own the
 * runtime: `nolan sec halt` stops outbound alerts with the other runtimes.
 */

export const DEFAULT_ALERT_INTERVAL_MS = 30_000;
const MIN_ALERT_INTERVAL_MS = 5_000;
const MAX_ALERT_INTERVAL_MS = 300_000;
const DELIVERY_TIMEOUT_MS = 10_000;
/** Margin past the stale limit during which an occurrence still gets its final record. */
const RECORD_WINDOW_MARGIN_MS = 24 * 60 * 60 * 1000;

/** What a sink is asked to deliver. Deliberately carries no reminder content. */
export type ReminderNotification = Readonly<{
  deliveryId: string;
  priority: ReminderPriority;
  /** First sent more than the on-time limit after it fell due. */
  late: boolean;
  /** Not the first send of this delivery id (interrupted, transport or acknowledgement retry). */
  repeat: boolean;
}>;

export type ReminderAlertSink = {
  readonly name: string;
  deliver(notification: ReminderNotification, signal: AbortSignal): Promise<void>;
};

export type ReminderDeliveryLogEntry = Readonly<{
  deliveryId: string;
  reminderId: string;
  kind: ReminderDeliveryEventKind;
  detail?: string;
}>;

export type ReminderAlertRuntimeOptions = {
  listReminders: () => Promise<readonly Reminder[]>;
  store: ReminderDeliveryStore;
  sink: ReminderAlertSink;
  intervalMs?: number;
  policy?: ReminderDeliveryPolicy;
  /** Names this worker in lease records. Defaults to a random id per process. */
  workerId?: string;
  now?: () => number;
  newDeliveryId?: () => string;
  onError?: (error: unknown) => void;
  /** Every delivery event, for the service log. Ids and categories only. */
  onEvent?: (entry: ReminderDeliveryLogEntry) => void;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

export type ReminderAlertTickResult = Readonly<{
  sent: string[];
  failed: string[];
  expired: string[];
  unconfirmed: string[];
  /** Occurrences another worker holds or won the race for. */
  skipped: string[];
}>;

type SendOutcome = "sent" | "failed" | "skipped";

export class ReminderAlertRuntime {
  private running = false;
  private timer: unknown;
  private ticking: Promise<ReminderAlertTickResult> | undefined;
  private abort = new AbortController();
  private readonly policy: ReminderDeliveryPolicy;
  private readonly workerId: string;

  constructor(private readonly options: ReminderAlertRuntimeOptions) {
    this.policy = options.policy ?? DEFAULT_REMINDER_DELIVERY_POLICY;
    this.workerId = options.workerId ?? `worker-${randomUUID()}`;
  }

  private get intervalMs(): number {
    return this.options.intervalMs ?? DEFAULT_ALERT_INTERVAL_MS;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.abort = new AbortController();
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer !== undefined) {
      (this.options.clearTimer ?? ((handle) => clearTimeout(handle as NodeJS.Timeout)))(this.timer);
      this.timer = undefined;
    }
    this.abort.abort();
    if (this.ticking) await this.ticking.catch(() => undefined);
  }

  isRunning(): boolean {
    return this.running;
  }

  private schedule(ms: number): void {
    if (!this.running) return;
    const setTimer =
      this.options.setTimer ??
      ((callback: () => void, delay: number) => {
        const handle = setTimeout(callback, delay);
        handle.unref?.();
        return handle;
      });
    this.timer = setTimer(() => {
      this.timer = undefined;
      void this.tick()
        .catch((error: unknown) => this.options.onError?.(error))
        .finally(() => this.schedule(this.intervalMs));
    }, ms);
  }

  /** One pass over due reminders. Never overlaps itself within this worker. */
  tick(): Promise<ReminderAlertTickResult> {
    if (this.ticking) return this.ticking;
    this.ticking = this.runTick().finally(() => {
      this.ticking = undefined;
    });
    return this.ticking;
  }

  private log(record: ReminderDeliveryRecord, kind: ReminderDeliveryEventKind, detail?: string) {
    this.options.onEvent?.({
      deliveryId: record.deliveryId,
      reminderId: record.reminderId,
      kind,
      ...(detail === undefined ? {} : { detail }),
    });
  }

  private async runTick(): Promise<ReminderAlertTickResult> {
    const { store } = this.options;
    const reminders = await this.options.listReminders();
    const now = this.now();
    const trackingSince = (await store.getTrackingSince()) ?? (await store.initTrackingSince(now));
    // Only a bounded window is read: anything older is past the stale limit
    // and was expired or given up while it was still inside the window.
    const windowStart = now - this.policy.staleAfterMs - RECORD_WINDOW_MARGIN_MS;
    const records = await store.list({ dueAtOrAfter: windowStart });
    const result = { sent: [], failed: [], expired: [], unconfirmed: [], skipped: [] } as {
      [K in keyof ReminderAlertTickResult]: string[];
    };

    for (const reminder of dueServerReminders(reminders, now)) {
      if (reminder.dueAt < windowStart) continue;
      if (this.abort.signal.aborted) break;
      const record = findRecordFor(records, reminder.id, reminder.dueAt);
      const decision = decideReminderDelivery(reminder, record, now, trackingSince, this.policy);
      switch (decision.kind) {
        case "none":
          break;
        case "expire": {
          const expired = this.newRecord(reminder, now, "expired");
          expired.events = withEvent([], { at: now, kind: "expired", detail: decision.reason });
          if (await store.put(expired, 0)) {
            this.log(expired, "expired", decision.reason);
            result.expired.push(expired.deliveryId);
          } else {
            result.skipped.push(expired.deliveryId);
          }
          break;
        }
        case "give-up": {
          const current = record as ReminderDeliveryRecord;
          const next = this.transition(current, now, {
            status: "failed",
            event: { kind: "gave-up", detail: decision.reason },
          });
          if (await store.put(next, current.version)) {
            this.log(next, "gave-up", decision.reason);
            result.failed.push(next.deliveryId);
          } else {
            result.skipped.push(current.deliveryId);
          }
          break;
        }
        case "unconfirm": {
          const current = record as ReminderDeliveryRecord;
          const next = this.transition(current, now, {
            ackState: "unconfirmed",
            event: { kind: "unconfirmed" },
          });
          if (await store.put(next, current.version)) {
            this.log(next, "unconfirmed");
            result.unconfirmed.push(next.deliveryId);
          } else {
            result.skipped.push(current.deliveryId);
          }
          break;
        }
        case "send": {
          const outcome = await this.send(reminder, record, decision.reason, now);
          result[outcome.result].push(outcome.deliveryId);
          break;
        }
      }
    }
    return result;
  }

  private newRecord(
    reminder: Reminder & { dueAt: number },
    now: number,
    status: ReminderDeliveryRecord["status"],
  ): ReminderDeliveryRecord {
    return {
      deliveryId: (this.options.newDeliveryId ?? randomUUID)(),
      reminderId: reminder.id,
      dueAt: reminder.dueAt,
      priority: reminderPriority(reminder),
      status,
      attempts: 0,
      sends: 0,
      ackRetries: 0,
      late: false,
      createdAt: now,
      updatedAt: now,
      version: 1,
      events: [],
    };
  }

  /** A copy with lease/retry/error bookkeeping cleared and the version bumped. */
  private transition(
    current: ReminderDeliveryRecord,
    at: number,
    change: Partial<ReminderDeliveryRecord> & {
      event: { kind: ReminderDeliveryEventKind; detail?: string };
    },
  ): ReminderDeliveryRecord {
    const { event, ...fields } = change;
    const next: ReminderDeliveryRecord = { ...current, ...fields };
    for (const key of ["leaseOwner", "leaseUntil", "nextAttemptAt", "sendReason"] as const) {
      if (!(key in fields)) delete next[key];
    }
    next.updatedAt = at;
    next.version = current.version + 1;
    next.events = withEvent(current.events, { at, ...event });
    return next;
  }

  private async send(
    reminder: Reminder & { dueAt: number },
    record: ReminderDeliveryRecord | undefined,
    reason: ReminderSendReason,
    now: number,
  ): Promise<{ result: SendOutcome; deliveryId: string }> {
    const { store, sink } = this.options;
    const base = record ?? this.newRecord(reminder, now, "sending");
    const claimed: ReminderDeliveryRecord = {
      ...base,
      status: "sending",
      sendReason: reason,
      attempts: base.attempts + 1,
      leaseOwner: this.workerId,
      leaseUntil: now + this.policy.leaseMs,
      updatedAt: now,
      version: (record?.version ?? 0) + 1,
      events: withEvent(base.events, { at: now, kind: "claimed", detail: reason }),
    };
    delete claimed.nextAttemptAt;
    if (!(await store.put(claimed, record?.version ?? 0))) {
      return { result: "skipped", deliveryId: claimed.deliveryId };
    }
    this.log(claimed, "claimed", reason);

    const lateIfSentNow = (at: number) =>
      claimed.firstSentAt === undefined ? at - reminder.dueAt > this.policy.onTimeMs : claimed.late;
    try {
      await sink.deliver(
        {
          deliveryId: claimed.deliveryId,
          priority: claimed.priority,
          late: lateIfSentNow(this.now()),
          repeat: reason !== "first",
        },
        this.abort.signal,
      );
    } catch (error: unknown) {
      this.options.onError?.(error);
      return this.recordFailure(claimed, reminder, reason, error);
    }

    const at = this.now();
    const sent = this.transition(claimed, at, {
      status: "sent",
      sends: claimed.sends + 1,
      firstSentAt: claimed.firstSentAt ?? at,
      lastSentAt: at,
      late: lateIfSentNow(at),
      ackState: claimed.ackState === "acknowledged" ? "acknowledged" : "pending",
      ackRetries: claimed.ackRetries + (reason === "ack-retry" ? 1 : 0),
      event: { kind: "sent", detail: reason },
    });
    delete sent.lastError;
    await this.complete(claimed, sent, "sent");
    return { result: "sent", deliveryId: sent.deliveryId };
  }

  private async recordFailure(
    claimed: ReminderDeliveryRecord,
    reminder: Reminder & { dueAt: number },
    reason: ReminderSendReason,
    error: unknown,
  ): Promise<{ result: SendOutcome; deliveryId: string }> {
    const at = this.now();
    const { errorClass, category } = classifyTransportError(error);
    let next: ReminderDeliveryRecord;
    if (reason === "ack-retry") {
      // The reminder already reached the transport once; a failed nudge is
      // logged and the next tick records the occurrence as unconfirmed.
      next = this.transition(claimed, at, {
        status: "sent",
        ackState: claimed.ackState ?? "pending",
        ackRetries: claimed.ackRetries + 1,
        lastError: category,
        event: { kind: "send-failed", detail: `ack-retry:${category}` },
      });
    } else if (
      (errorClass === "permanent" && claimed.attempts >= this.policy.maxPermanentAttempts) ||
      at - reminder.dueAt > this.policy.staleAfterMs
    ) {
      next = this.transition(claimed, at, {
        status: "failed",
        lastError: category,
        event: { kind: "gave-up", detail: category },
      });
    } else {
      next = this.transition(claimed, at, {
        status: "retrying",
        nextAttemptAt: at + transientRetryDelayMs(claimed.attempts, this.policy),
        lastError: category,
        event: { kind: "send-failed", detail: category },
      });
    }
    await this.complete(claimed, next, next.status === "failed" ? "gave-up" : "send-failed");
    return { result: "failed", deliveryId: next.deliveryId };
  }

  private async complete(
    claimed: ReminderDeliveryRecord,
    next: ReminderDeliveryRecord,
    kind: ReminderDeliveryEventKind,
  ): Promise<void> {
    if (await this.options.store.put(next, claimed.version)) {
      this.log(next, kind, next.events.at(-1)?.detail);
      return;
    }
    // Another worker took the occurrence over after our lease ran out. Our send
    // may have gone; theirs will be logged as an interrupted resend.
    this.log(claimed, "completion-conflict");
  }
}

/**
 * Record Benny's OK for a delivery. Idempotent; an OK that arrives after the
 * occurrence was marked unconfirmed still counts. Returns null for an unknown id.
 */
export async function acknowledgeReminderDelivery(
  store: ReminderDeliveryStore,
  deliveryId: string,
  now: number = Date.now(),
): Promise<ReminderDeliveryRecord | null> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const current = await store.getByDeliveryId(deliveryId);
    if (!current) return null;
    if (current.ackState === "acknowledged") return current;
    const next: ReminderDeliveryRecord = {
      ...current,
      ackState: "acknowledged",
      acknowledgedAt: now,
      updatedAt: now,
      version: current.version + 1,
      events: withEvent(current.events, { at: now, kind: "acknowledged" }),
    };
    if (await store.put(next, current.version)) return next;
  }
  throw new Error("Reminder acknowledgement kept conflicting with delivery updates.");
}

export type NtfySinkConfig = Readonly<{
  url: string;
  token?: string;
  /**
   * Tailnet HTTPS origin of this Jarvis (e.g. https://host.tailnet.ts.net).
   * When set, each notification gets an OK button that POSTs the delivery id
   * back over Tailscale. No credential ever travels in the notification.
   */
  ackBaseUrl?: string;
}>;

type FetchLike = (input: string, init: RequestInit) => Promise<Pick<Response, "ok" | "status">>;

/** Fixed, content-free notification text. */
export function genericReminderText(notification: ReminderNotification): string {
  const ref = notification.deliveryId.slice(0, 8);
  const lead = notification.late ? "You have a late reminder." : "You have a reminder.";
  const repeat = notification.repeat ? " (repeat)" : "";
  return `${lead}${repeat} Ref ${ref}.`;
}

export function reminderAckUrl(ackBaseUrl: string, deliveryId: string): string {
  return `${ackBaseUrl.replace(/\/+$/, "")}/api/v1/reminder-deliveries/${encodeURIComponent(deliveryId)}/acknowledge`;
}

function isTransientStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

/**
 * ntfy (https://ntfy.sh, or a self-hosted server): one POST per send. Body,
 * title and tags are generic; nothing about the reminder leaves this machine
 * except an opaque delivery id. The ntfy token authenticates to ntfy only and
 * is never placed in the notification or its actions.
 */
export function createNtfySink(
  config: NtfySinkConfig,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): ReminderAlertSink {
  return {
    name: "ntfy",
    async deliver(notification, signal) {
      const headers: Record<string, string> = {
        "content-type": "text/plain; charset=utf-8",
        title: "Reminder",
        priority: notification.priority === "important" ? "high" : "default",
      };
      if (config.ackBaseUrl) {
        headers.actions = `http, OK, ${reminderAckUrl(config.ackBaseUrl, notification.deliveryId)}, method=POST, clear=true`;
      }
      if (config.token) headers.authorization = `Bearer ${config.token}`;
      let response: Pick<Response, "ok" | "status">;
      try {
        response = await fetchImpl(config.url, {
          method: "POST",
          headers,
          body: genericReminderText(notification),
          signal: AbortSignal.any([signal, AbortSignal.timeout(DELIVERY_TIMEOUT_MS)]),
        });
      } catch (error: unknown) {
        const { category } = classifyTransportError(error);
        throw new ReminderTransportError(
          "Reminder push could not reach ntfy.",
          "transient",
          category,
        );
      }
      if (!response.ok) {
        throw new ReminderTransportError(
          `Reminder push failed with HTTP ${response.status}.`,
          isTransientStatus(response.status) ? "transient" : "permanent",
          `http-${response.status}`,
        );
      }
    },
  };
}

export type ReminderAlertConfig =
  | Readonly<{ enabled: false }>
  | Readonly<{ enabled: true; ntfy: NtfySinkConfig; intervalMs: number }>;

type Environment = Readonly<Record<string, string | undefined>>;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parseNtfyUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(
      "JARVIS_REMINDER_ALERT_NTFY_URL must be a full URL such as https://ntfy.sh/<your-topic>.",
    );
  }
  if (url.username || url.password) {
    throw new Error(
      "JARVIS_REMINDER_ALERT_NTFY_URL must not carry a user name or password. Use JARVIS_REMINDER_ALERT_NTFY_TOKEN.",
    );
  }
  const secure = url.protocol === "https:";
  const loopback = url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  if (!secure && !loopback) {
    throw new Error("JARVIS_REMINDER_ALERT_NTFY_URL must use https (http only on this machine).");
  }
  if (url.pathname.replace(/\/+$/, "") === "") {
    throw new Error(
      "JARVIS_REMINDER_ALERT_NTFY_URL must include the topic, e.g. https://ntfy.sh/<your-topic>.",
    );
  }
  if (url.search || url.hash) {
    throw new Error("JARVIS_REMINDER_ALERT_NTFY_URL must not have a query or fragment.");
  }
  return url.toString();
}

/**
 * The OK button's target: this Jarvis's tailnet origin. https only (http only
 * on this machine), no user name, password, path, query or fragment, so no
 * credential can ride along in a notification action.
 */
function parseAckBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(
      "JARVIS_REMINDER_ACK_BASE_URL must be a full origin such as https://<host>.<tailnet>.ts.net.",
    );
  }
  if (url.username || url.password) {
    throw new Error("JARVIS_REMINDER_ACK_BASE_URL must not carry a user name or password.");
  }
  const secure = url.protocol === "https:";
  const loopback = url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  if (!secure && !loopback) {
    throw new Error("JARVIS_REMINDER_ACK_BASE_URL must use https (http only on this machine).");
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error(
      "JARVIS_REMINDER_ACK_BASE_URL must be an origin with no path, query or fragment.",
    );
  }
  return url.origin;
}

function parseInterval(raw: string | undefined): number {
  const text = raw?.trim();
  if (!text) return DEFAULT_ALERT_INTERVAL_MS;
  const value = Number(text);
  if (!Number.isInteger(value) || value < MIN_ALERT_INTERVAL_MS || value > MAX_ALERT_INTERVAL_MS) {
    throw new Error(
      `JARVIS_REMINDER_ALERT_INTERVAL_MS must be a whole number from ${MIN_ALERT_INTERVAL_MS} to ${MAX_ALERT_INTERVAL_MS}.`,
    );
  }
  return value;
}

/** Off unless JARVIS_REMINDER_ALERT_NTFY_URL is set. A bad value stops start-up rather than going quiet. */
export function resolveReminderAlertConfig(
  environment: Environment = process.env,
): ReminderAlertConfig {
  const rawUrl = environment.JARVIS_REMINDER_ALERT_NTFY_URL?.trim();
  if (!rawUrl) return { enabled: false };
  const token = environment.JARVIS_REMINDER_ALERT_NTFY_TOKEN?.trim();
  const rawAck = environment.JARVIS_REMINDER_ACK_BASE_URL?.trim();
  return {
    enabled: true,
    ntfy: {
      url: parseNtfyUrl(rawUrl),
      ...(token ? { token } : {}),
      ...(rawAck ? { ackBaseUrl: parseAckBaseUrl(rawAck) } : {}),
    },
    intervalMs: parseInterval(environment.JARVIS_REMINDER_ALERT_INTERVAL_MS),
  };
}
