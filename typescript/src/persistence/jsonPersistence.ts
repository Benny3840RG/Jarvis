import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";

import { UuidRemapper } from "../backup/uuidRemapper.js";
import { validateReminderDue, type ReminderDue } from "../reminders/due.js";
import {
  keptReminderDeliveryFields,
  reminderDeliveryFields,
} from "../reminders/reminderDelivery.js";
import {
  DOCUMENT_VERSION,
  emptyDocument,
  cloneDocument,
  cloneReminder,
  cloneTask,
  normalizeDocument,
  StateDocumentError,
  type PersistedDocument,
} from "./document.js";
import { assertAssistantState } from "./assistantState.js";
import {
  requireDirectlyMutableReminder,
  requireDirectlyMutableTask,
} from "./directMutationPolicy.js";
import { writePrivateJsonFile } from "./atomicJsonFile.js";
import { jarvisDataFile } from "./jarvisDataPaths.js";
import { JsonFileLock } from "./jsonFileLock.js";
import type {
  AssistantState,
  PersistenceProvider,
  PersistenceRestoreResult,
  PersistenceSnapshot,
  PersistenceWarning,
  Reminder,
  ReminderCreateOptions,
  Task,
  CreateRequestIdentity,
} from "./types.js";
import {
  validateReminderUpdate,
  validateTaskUpdate,
  type ReminderUpdate,
  type TaskUpdate,
} from "./updates.js";

const DEFAULT_LOCK_TIMEOUT_MS = 2_000;

function defaultDataPath(): string {
  return jarvisDataFile("jarvis-state.json");
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

function reminderFromDue(
  id: string,
  title: string,
  createdAt: number,
  due?: ReminderDue,
): Reminder {
  const normalized = due === undefined ? undefined : validateReminderDue(due);
  return {
    id,
    title,
    ...(normalized === undefined
      ? {}
      : {
          dueRaw: normalized.raw,
          ...(normalized.at === undefined
            ? {}
            : {
                dueAt: normalized.at,
                dueTimezone: normalized.timezone as string,
              }),
        }),
    createdAt,
  };
}

function snapshotFromDocument(document: PersistedDocument): PersistenceSnapshot {
  return {
    state: { ...document.state },
    tasks: document.tasks.map(cloneTask),
    reminders: document.reminders.map(cloneReminder),
  };
}

function reminderDue(reminder: Reminder): ReminderDue | undefined {
  if (reminder.dueRaw === undefined) return undefined;
  return {
    raw: reminder.dueRaw,
    ...(reminder.dueAt === undefined
      ? {}
      : { at: reminder.dueAt, timezone: reminder.dueTimezone as string }),
  };
}

function keptDirectCreate(
  row: Pick<
    Task,
    | "projectId"
    | "directCreateIdempotencyKey"
    | "directCreateFingerprint"
    | "updatedAt"
    | "revision"
  >,
): Pick<
  Task,
  "projectId" | "directCreateIdempotencyKey" | "directCreateFingerprint" | "updatedAt" | "revision"
> {
  return {
    ...(row.projectId === undefined ? {} : { projectId: row.projectId }),
    ...(row.directCreateIdempotencyKey === undefined
      ? {}
      : {
          directCreateIdempotencyKey: row.directCreateIdempotencyKey,
          directCreateFingerprint: row.directCreateFingerprint as string,
        }),
    ...(row.updatedAt === undefined ? {} : { updatedAt: row.updatedAt }),
    ...(row.revision === undefined ? {} : { revision: row.revision }),
  };
}

function restoredReminder(id: string, reminder: Reminder): Reminder {
  const due = reminderDue(reminder);
  return {
    id,
    title: reminder.title,
    ...(due === undefined
      ? {}
      : {
          dueRaw: due.raw,
          ...(due.at === undefined ? {} : { dueAt: due.at, dueTimezone: due.timezone as string }),
        }),
    ...keptReminderDeliveryFields(reminder),
    ...keptDirectCreate(reminder),
    createdAt: Date.now(),
  };
}

export class JSONPersistence implements PersistenceProvider {
  private pending: Promise<void> = Promise.resolve();
  private readonly writeLock: JsonFileLock;

  constructor(
    private readonly filePath = defaultDataPath(),
    private readonly warn: PersistenceWarning = (message) => console.warn(message),
    lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
  ) {
    this.writeLock = new JsonFileLock(filePath, warn, lockTimeoutMs);
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation, operation);
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async quarantine(error: unknown): Promise<void> {
    const suffix = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
    const corruptPath = `${this.filePath}.corrupt-${suffix}`;
    try {
      await fs.rename(this.filePath, corruptPath);
      const message = error instanceof Error ? error.message : String(error);
      this.warn(`Jarvis state file was corrupt and has been moved to ${corruptPath}: ${message}`);
    } catch (renameError: unknown) {
      if (isNodeError(renameError) && renameError.code === "ENOENT") return;
      throw renameError;
    }
  }

  private async readFromDisk(lockHeld = false): Promise<PersistedDocument> {
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, "utf8");
    } catch (error: unknown) {
      if (isNodeError(error) && error.code === "ENOENT") return emptyDocument();
      throw error;
    }

    try {
      return normalizeDocument(JSON.parse(raw) as unknown);
    } catch (error: unknown) {
      if (!lockHeld) {
        return this.writeLock.run(() => this.readFromDisk(true), "corruption recovery");
      }
      const documentError =
        error instanceof StateDocumentError
          ? error
          : new StateDocumentError(
              `Malformed JSON: ${error instanceof Error ? error.message : String(error)}`,
            );
      await this.quarantine(documentError);
      return emptyDocument();
    }
  }

  private async readDocument(lockHeld = false): Promise<PersistedDocument> {
    return cloneDocument(await this.readFromDisk(lockHeld));
  }

  private async writeDocument(document: PersistedDocument): Promise<void> {
    await writePrivateJsonFile(this.filePath, document);
  }

  private withWriteLock<T>(operation: () => Promise<T>): Promise<T> {
    return this.writeLock.run(operation, "mutation");
  }

  async loadState(): Promise<AssistantState> {
    return this.enqueue(async () => ({ ...(await this.readDocument()).state }));
  }

  async saveState(state: AssistantState): Promise<void> {
    assertAssistantState(state);
    await this.enqueue(() =>
      this.withWriteLock(async () => {
        const current = await this.readDocument(true);
        const nextState = { ...state };
        // The caller may have mutated nested values while the save waited for its lock.
        assertAssistantState(nextState);
        await this.writeDocument({ ...current, state: nextState });
      }),
    );
  }

  async listTasks(): Promise<Task[]> {
    return this.enqueue(async () => (await this.readDocument()).tasks.map(cloneTask));
  }

  async addTask(title: string, category: string): Promise<Task> {
    return this.enqueue(() =>
      this.withWriteLock(async () => {
        const current = await this.readDocument(true);
        const task: Task = {
          id: randomUUID(),
          title,
          completed: false,
          category,
          createdAt: Date.now(),
        };
        await this.writeDocument({
          ...current,
          tasks: [...current.tasks, task],
        });
        return cloneTask(task);
      }),
    );
  }

  async updateTask(id: string, update: TaskUpdate): Promise<Task | null> {
    const validated = validateTaskUpdate(update);
    return this.enqueue(() =>
      this.withWriteLock(async () => {
        const current = await this.readDocument(true);
        const index = current.tasks.findIndex((task) => task.id === id);
        if (index < 0) return null;
        requireDirectlyMutableTask(current.tasks[index]);
        const task: Task = { ...current.tasks[index], ...validated };
        const tasks = current.tasks.map((entry, taskIndex) => (taskIndex === index ? task : entry));
        await this.writeDocument({ ...current, tasks });
        return cloneTask(task);
      }),
    );
  }

  async completeTask(id: string): Promise<Task | null> {
    return this.enqueue(() =>
      this.withWriteLock(async () => {
        const current = await this.readDocument(true);
        const index = current.tasks.findIndex((task) => task.id === id);
        if (index < 0) return null;
        requireDirectlyMutableTask(current.tasks[index]);
        if (current.tasks[index].completed) return cloneTask(current.tasks[index]);
        const task = { ...current.tasks[index], completed: true };
        const tasks = current.tasks.map((entry, taskIndex) => (taskIndex === index ? task : entry));
        await this.writeDocument({ ...current, tasks });
        return cloneTask(task);
      }),
    );
  }

  async removeTask(id: string): Promise<Task | null> {
    return this.enqueue(() =>
      this.withWriteLock(async () => {
        const current = await this.readDocument(true);
        const task = current.tasks.find((entry) => entry.id === id);
        if (!task) return null;
        requireDirectlyMutableTask(task);
        await this.writeDocument({
          ...current,
          tasks: current.tasks.filter((entry) => entry.id !== id),
        });
        return cloneTask(task);
      }),
    );
  }

  async listReminders(): Promise<Reminder[]> {
    return this.enqueue(async () => (await this.readDocument()).reminders.map(cloneReminder));
  }

  async addReminder(
    title: string,
    due?: ReminderDue,
    identity?: CreateRequestIdentity,
    options?: ReminderCreateOptions,
  ): Promise<Reminder> {
    const delivery = reminderDeliveryFields(options);
    return this.enqueue(() =>
      this.withWriteLock(async () => {
        const current = await this.readDocument(true);
        // A retried create (e.g. the iPhone Shortcut after a dropped reply or a
        // server restart) returns the reminder it already made, as Convex does.
        if (identity !== undefined) {
          const existing = current.reminders.find(
            (entry) => entry.directCreateIdempotencyKey === identity.idempotencyKey,
          );
          if (existing) {
            if (existing.directCreateFingerprint !== identity.requestFingerprint) {
              throw new Error("Reminder create idempotency key conflict.");
            }
            return cloneReminder(existing);
          }
        }
        const reminder: Reminder = {
          ...reminderFromDue(randomUUID(), title, Date.now(), due),
          ...delivery,
          ...(identity === undefined
            ? {}
            : {
                directCreateIdempotencyKey: identity.idempotencyKey,
                directCreateFingerprint: identity.requestFingerprint,
              }),
        };
        await this.writeDocument({
          ...current,
          reminders: [...current.reminders, reminder],
        });
        return cloneReminder(reminder);
      }),
    );
  }

  async updateReminder(id: string, update: ReminderUpdate): Promise<Reminder | null> {
    const validated = validateReminderUpdate(update);
    return this.enqueue(() =>
      this.withWriteLock(async () => {
        const current = await this.readDocument(true);
        const index = current.reminders.findIndex((reminder) => reminder.id === id);
        if (index < 0) return null;
        const existing = current.reminders[index];
        requireDirectlyMutableReminder(existing);
        const title = validated.title ?? existing.title;
        let reminder: Reminder;
        if (validated.due === undefined) {
          reminder = { ...existing, title };
        } else if (validated.due === null) {
          reminder = {
            id: existing.id,
            title,
            ...keptReminderDeliveryFields(existing),
            createdAt: existing.createdAt,
          };
        } else {
          reminder = {
            ...reminderFromDue(existing.id, title, existing.createdAt, validated.due),
            ...keptReminderDeliveryFields(existing),
          };
        }
        const reminders = current.reminders.map((entry, reminderIndex) =>
          reminderIndex === index ? reminder : entry,
        );
        await this.writeDocument({ ...current, reminders });
        return cloneReminder(reminder);
      }),
    );
  }

  async removeReminder(id: string): Promise<Reminder | null> {
    return this.enqueue(() =>
      this.withWriteLock(async () => {
        const current = await this.readDocument(true);
        const reminder = current.reminders.find((entry) => entry.id === id);
        if (!reminder) return null;
        requireDirectlyMutableReminder(reminder);
        await this.writeDocument({
          ...current,
          reminders: current.reminders.filter((entry) => entry.id !== id),
        });
        return cloneReminder(reminder);
      }),
    );
  }

  async snapshot(): Promise<PersistenceSnapshot> {
    return this.enqueue(() =>
      this.writeLock.run(async () => snapshotFromDocument(await this.readDocument(true))),
    );
  }

  async restoreSnapshotIntoEmpty(snapshot: PersistenceSnapshot): Promise<PersistenceRestoreResult> {
    const source = normalizeDocument({
      version: DOCUMENT_VERSION,
      state: snapshot.state,
      tasks: snapshot.tasks,
      reminders: snapshot.reminders,
    });

    return this.enqueue(() =>
      this.writeLock.run(async () => {
        const current = await this.readDocument(true);
        if (
          Object.keys(current.state).length > 0 ||
          current.tasks.length > 0 ||
          current.reminders.length > 0
        ) {
          throw new Error("Restore refused: the target provider is not empty.");
        }

        // Separate maps: a task id may equal a reminder id. Assistant state can
        // hold only one replacement string, and reminders win, matching the
        // previous merged-map walk. Each row still keeps its own new id.
        const taskIds = new UuidRemapper();
        const reminderIds = new UuidRemapper();
        const tasks = source.tasks.map((task) => {
          const id = taskIds.remap(task.id);
          return {
            id,
            title: task.title,
            completed: task.completed,
            category: task.category,
            ...keptDirectCreate(task),
            createdAt: Date.now(),
          };
        });
        const reminders = source.reminders.map((reminder) =>
          restoredReminder(reminderIds.remap(reminder.id), reminder),
        );
        const state = UuidRemapper.fromMap(
          new Map<string, string>([...taskIds.mapping(), ...reminderIds.mapping()]),
        ).translateKnown(source.state) as AssistantState;
        const restoredDocument: PersistedDocument = {
          version: DOCUMENT_VERSION,
          state,
          tasks,
          reminders,
        };
        await this.writeDocument(restoredDocument);
        return {
          snapshot: snapshotFromDocument(restoredDocument),
          taskIds: taskIds.mapping(),
          reminderIds: reminderIds.mapping(),
        };
      }),
    );
  }
}
