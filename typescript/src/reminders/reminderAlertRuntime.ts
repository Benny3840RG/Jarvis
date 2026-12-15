import type { Reminder } from "../persistence/types.js";
import {
  DEFAULT_ALERT_CATCH_UP_MS,
  formatReminderAlert,
  retainLiveAlertKeys,
  selectDueReminderAlerts,
} from "./reminderAlerts.js";

/**
 * Reminder alert runtime: a small loop inside the HTTP service that checks the
 * reminder list on a short interval and pushes each reminder once when it
 * falls due. It only reads reminders; it never changes them.
 *
 * Delivery goes through sinks. The one shipped sink is an ntfy topic, which
 * reaches the ntfy app on the owner's phone even when the HUD is closed. The
 * runtime is off unless a topic is configured.
 *
 * Start and stop are idempotent so the security-halt supervisor can own the
 * runtime: `nolan sec halt` stops outbound alerts with the other runtimes.
 */

export const DEFAULT_ALERT_INTERVAL_MS = 30_000;
const MIN_ALERT_INTERVAL_MS = 5_000;
const MAX_ALERT_INTERVAL_MS = 300_000;
/** A failing alert is retried on later ticks, then dropped so one bad send cannot loop forever. */
export const MAX_ALERT_ATTEMPTS = 3;
const DELIVERY_TIMEOUT_MS = 10_000;

export type ReminderAlertMessage = Readonly<{
  key: string;
  reminderId: string;
  title: string;
  dueAt: number;
  /** Plain sentence for a notification body or for speech. */
  message: string;
}>;

export type ReminderAlertSink = {
  readonly name: string;
  deliver(alert: ReminderAlertMessage, signal: AbortSignal): Promise<void>;
};

export type ReminderAlertRuntimeOptions = {
  listReminders: () => Promise<readonly Reminder[]>;
  sinks: readonly ReminderAlertSink[];
  timezone: string;
  intervalMs?: number;
  catchUpMs?: number;
  now?: () => number;
  onError?: (error: unknown) => void;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

export type ReminderAlertTickResult = Readonly<{
  delivered: string[];
  failed: string[];
}>;

export class ReminderAlertRuntime {
  private alerted = new Set<string>();
  private attempts = new Map<string, number>();
  /** Sinks (by position) that already took an alert being retried; a retry skips them. */
  private sentTo = new Map<string, Set<number>>();
  private running = false;
  private timer: unknown;
  private ticking: Promise<ReminderAlertTickResult> | undefined;
  private abort = new AbortController();

  constructor(private readonly options: ReminderAlertRuntimeOptions) {
    if (options.sinks.length === 0) throw new Error("Reminder alerts need at least one sink.");
  }

  private get intervalMs(): number {
    return this.options.intervalMs ?? DEFAULT_ALERT_INTERVAL_MS;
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

  /** One pass: read reminders, deliver what is newly due. Never overlaps itself. */
  tick(): Promise<ReminderAlertTickResult> {
    if (this.ticking) return this.ticking;
    this.ticking = this.runTick().finally(() => {
      this.ticking = undefined;
    });
    return this.ticking;
  }

  private async runTick(): Promise<ReminderAlertTickResult> {
    const reminders = await this.options.listReminders();
    const now = (this.options.now ?? Date.now)();
    this.alerted = retainLiveAlertKeys(this.alerted, reminders);
    const retrying = retainLiveAlertKeys(new Set(this.attempts.keys()), reminders);
    for (const key of [...this.attempts.keys()]) if (!retrying.has(key)) this.attempts.delete(key);
    for (const key of [...this.sentTo.keys()]) if (!retrying.has(key)) this.sentTo.delete(key);
    const due = selectDueReminderAlerts({
      reminders,
      now,
      alerted: this.alerted,
      catchUpMs: this.options.catchUpMs ?? DEFAULT_ALERT_CATCH_UP_MS,
    });
    const delivered: string[] = [];
    const failed: string[] = [];
    for (const { key, reminder } of due) {
      if (this.abort.signal.aborted) break;
      const message: ReminderAlertMessage = {
        key,
        reminderId: reminder.id,
        title: reminder.title,
        dueAt: reminder.dueAt,
        message: formatReminderAlert(reminder, this.options.timezone),
      };
      let ok = true;
      const sentTo = this.sentTo.get(key) ?? new Set<number>();
      for (const [index, sink] of this.options.sinks.entries()) {
        if (sentTo.has(index)) continue;
        try {
          await sink.deliver(message, this.abort.signal);
          sentTo.add(index);
        } catch (error: unknown) {
          ok = false;
          this.options.onError?.(error);
        }
      }
      if (ok) {
        this.alerted.add(key);
        this.attempts.delete(key);
        this.sentTo.delete(key);
        delivered.push(key);
        continue;
      }
      const tries = (this.attempts.get(key) ?? 0) + 1;
      if (tries >= MAX_ALERT_ATTEMPTS) {
        this.alerted.add(key);
        this.attempts.delete(key);
        this.sentTo.delete(key);
      } else {
        this.sentTo.set(key, sentTo);
        this.attempts.set(key, tries);
      }
      failed.push(key);
    }
    return { delivered, failed };
  }
}

export type NtfySinkConfig = Readonly<{
  url: string;
  token?: string;
}>;

type FetchLike = (input: string, init: RequestInit) => Promise<Pick<Response, "ok" | "status">>;

/**
 * ntfy (https://ntfy.sh, or a self-hosted server): one POST per alert. The
 * reminder title travels in the body; headers stay ASCII-only.
 */
export function createNtfySink(
  config: NtfySinkConfig,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): ReminderAlertSink {
  return {
    name: "ntfy",
    async deliver(alert, signal) {
      const headers: Record<string, string> = {
        "content-type": "text/plain; charset=utf-8",
        title: "Jarvis reminder",
        priority: "high",
        tags: "alarm_clock",
      };
      if (config.token) headers.authorization = `Bearer ${config.token}`;
      const response = await fetchImpl(config.url, {
        method: "POST",
        headers,
        body: alert.message,
        signal: AbortSignal.any([signal, AbortSignal.timeout(DELIVERY_TIMEOUT_MS)]),
      });
      if (!response.ok) {
        throw new Error(`Reminder alert push failed with HTTP ${response.status}.`);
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
  return {
    enabled: true,
    ntfy: { url: parseNtfyUrl(rawUrl), ...(token ? { token } : {}) },
    intervalMs: parseInterval(environment.JARVIS_REMINDER_ALERT_INTERVAL_MS),
  };
}
