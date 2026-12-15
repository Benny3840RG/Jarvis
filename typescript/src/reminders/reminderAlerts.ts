import type { Reminder } from "../persistence/types.js";

/**
 * Due-reminder alerts: which reminders have just reached their time and have
 * not been announced yet. Pure; the caller supplies `now` and remembers which
 * alerts went out.
 *
 * An alert is keyed by reminder id and due time, so a reminder that is moved
 * to a new time alerts again at that new time, and one that is dismissed or
 * deleted simply stops appearing.
 */

/**
 * How late an alert may still go out. A reminder that fell due while Jarvis
 * was down within this window is announced once on start-up; anything older
 * is already shown as overdue and is left alone rather than replayed.
 */
export const DEFAULT_ALERT_CATCH_UP_MS = 30 * 60 * 1000;

export type DueReminderAlert = Readonly<{
  key: string;
  reminder: Reminder & { dueAt: number };
}>;

export type SelectDueAlertsInput = Readonly<{
  reminders: readonly Reminder[];
  now: number;
  alerted: ReadonlySet<string>;
  catchUpMs?: number;
}>;

export function reminderAlertKey(reminder: Pick<Reminder, "id"> & { dueAt: number }): string {
  return `${reminder.id}@${reminder.dueAt}`;
}

function hasDueAt(reminder: Reminder): reminder is Reminder & { dueAt: number } {
  return typeof reminder.dueAt === "number" && Number.isFinite(reminder.dueAt);
}

/** Reminders now due, inside the catch-up window and not yet alerted, earliest first. */
export function selectDueReminderAlerts(input: SelectDueAlertsInput): DueReminderAlert[] {
  const catchUpMs = input.catchUpMs ?? DEFAULT_ALERT_CATCH_UP_MS;
  return input.reminders
    .filter(hasDueAt)
    .filter((reminder) => reminder.dueAt <= input.now && input.now - reminder.dueAt <= catchUpMs)
    .map((reminder) => ({ key: reminderAlertKey(reminder), reminder }))
    .filter((alert) => !input.alerted.has(alert.key))
    .sort(
      (a, b) => a.reminder.dueAt - b.reminder.dueAt || a.reminder.id.localeCompare(b.reminder.id),
    );
}

/**
 * Keys still worth remembering: a key whose reminder was deleted or moved can
 * never be selected again, so it is dropped to keep memory bounded.
 */
export function retainLiveAlertKeys(
  alerted: ReadonlySet<string>,
  reminders: readonly Reminder[],
): Set<string> {
  const live = new Set(reminders.filter(hasDueAt).map(reminderAlertKey));
  return new Set([...alerted].filter((key) => live.has(key)));
}

/** "Call Dave, due 7:00 am." in the owner's timezone. */
export function formatReminderAlert(
  reminder: Pick<Reminder, "title"> & { dueAt: number },
  timezone: string,
): string {
  const time = new Intl.DateTimeFormat("en-AU", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
    .format(new Date(reminder.dueAt))
    .replace(/[\u202f\u00a0]/g, " ");
  const title = reminder.title.trim() || "Reminder";
  return `${title}, due ${time}.`;
}
