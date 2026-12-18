import { createHash } from "node:crypto";

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";

import type { PersistenceProvider, Reminder } from "../persistence/persistence.js";
import { publicReminder } from "../persistence/publicRecords.js";
import type { ReminderUpdate } from "../persistence/updates.js";
import { LocalLoopbackRoute } from "./localLoopbackRoute.js";
import { JarvisProblem } from "./problemDetails.js";
import {
  parseCreateReminder,
  parseUpdateReminder,
  type CreateReminderInput,
} from "./reminderRequest.js";
import { parseIdempotencyKey } from "./taskRequest.js";
import { HTTP_PERSISTENCE } from "./tokens.js";

type CachedCreate = { fingerprint: string; reminder: Reminder; deleted: boolean };
type PendingCreate = { fingerprint: string; reminder: Promise<Reminder> };
const IDEMPOTENCY_CACHE_LIMIT = 1_000;

function problem(slug: string, title: string, status: number, detail: string): JarvisProblem {
  return new JarvisProblem(status, slug, title, detail);
}

function invalid(detail: string): JarvisProblem {
  return problem("invalid-reminder", "Invalid Reminder", HttpStatus.UNPROCESSABLE_ENTITY, detail);
}

function operationProblem(error: unknown): JarvisProblem {
  const message = error instanceof Error ? error.message : String(error);
  if (/controlled reminder execution/i.test(message)) {
    return problem(
      "controlled-reminder-boundary",
      "Controlled Reminder Conflict",
      HttpStatus.CONFLICT,
      "This project-scoped reminder must be changed through its approved controlled action.",
    );
  }
  if (/reminder create idempotency key conflict/i.test(message)) {
    return problem(
      "idempotency-conflict",
      "Idempotency Key Conflict",
      HttpStatus.CONFLICT,
      "Idempotency-Key was already used for a different reminder request.",
    );
  }
  if (/no longer available/i.test(message)) {
    return problem(
      "reminder-no-longer-available",
      "Reminder No Longer Available",
      HttpStatus.CONFLICT,
      "Reminder from this create request is no longer available.",
    );
  }
  if (/does not exist|not found/i.test(message)) {
    return problem(
      "reminder-not-found",
      "Reminder Not Found",
      HttpStatus.NOT_FOUND,
      "The requested reminder does not exist.",
    );
  }
  return problem(
    "reminder-persistence-failed",
    "Reminder Operation Failed",
    HttpStatus.SERVICE_UNAVAILABLE,
    "The configured persistence provider could not complete the reminder operation.",
  );
}

function reminderResponse(reminder: Reminder): {
  data: Pick<Reminder, "id" | "title" | "dueRaw" | "dueAt" | "dueTimezone" | "createdAt">;
} {
  return { data: publicReminder(reminder) };
}

function requestFingerprint(input: unknown): string {
  return createHash("sha256").update(JSON.stringify(input), "utf8").digest("hex");
}

function unavailableReminder(): JarvisProblem {
  return problem(
    "reminder-no-longer-available",
    "Reminder No Longer Available",
    HttpStatus.CONFLICT,
    "Reminder from this create request is no longer available.",
  );
}

@Controller("api/v1/reminders")
export class ReminderController {
  private readonly cachedCreates = new Map<string, CachedCreate>();
  private readonly pendingCreates = new Map<string, PendingCreate>();

  constructor(@Inject(HTTP_PERSISTENCE) private readonly persistence: PersistenceProvider) {}

  private tombstoneCachedReminder(reminderId: string): void {
    for (const cached of this.cachedCreates.values()) {
      if (cached.reminder.id === reminderId) cached.deleted = true;
    }
  }

  private async reminderStillExists(reminderId: string): Promise<boolean> {
    const reminders = await this.persistence.listReminders();
    return reminders.some((reminder) => reminder.id === reminderId);
  }

  // The HUD page writes through this route without a token (owner decision, 24 Nov 2026).
  @LocalLoopbackRoute()
  @Get()
  async list() {
    try {
      const data = (await this.persistence.listReminders()).map(publicReminder);
      return { data, count: data.length };
    } catch (error: unknown) {
      throw operationProblem(error);
    }
  }

  // The HUD page writes through this route without a token (owner decision, 24 Nov 2026).
  @LocalLoopbackRoute()
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() body: unknown,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    let input: CreateReminderInput;
    try {
      input = parseCreateReminder(body);
    } catch (error: unknown) {
      throw invalid(error instanceof Error ? error.message : "The reminder request is invalid.");
    }
    let key: string;
    try {
      key = parseIdempotencyKey(request.headers["idempotency-key"]);
    } catch (error: unknown) {
      throw invalid(error instanceof Error ? error.message : "Idempotency-Key is invalid.");
    }
    const fingerprint = requestFingerprint(input);
    const cached = this.cachedCreates.get(key);
    if (cached) {
      if (cached.fingerprint !== fingerprint) {
        throw problem(
          "idempotency-conflict",
          "Idempotency Key Conflict",
          HttpStatus.CONFLICT,
          "Idempotency-Key was already used for a different reminder request.",
        );
      }
      if (cached.deleted) throw unavailableReminder();
      let stillThere: boolean;
      try {
        stillThere = await this.reminderStillExists(cached.reminder.id);
      } catch (error: unknown) {
        throw operationProblem(error);
      }
      if (!stillThere) {
        cached.deleted = true;
        throw unavailableReminder();
      }
      reply.header("Location", `/api/v1/reminders/${cached.reminder.id}`);
      return reminderResponse(cached.reminder);
    }
    const pending = this.pendingCreates.get(key);
    if (pending) {
      if (pending.fingerprint !== fingerprint) {
        throw problem(
          "idempotency-conflict",
          "Idempotency Key Conflict",
          HttpStatus.CONFLICT,
          "Idempotency-Key was already used for a different reminder request.",
        );
      }
      const reminder = await pending.reminder;
      let stillThere: boolean;
      try {
        stillThere = await this.reminderStillExists(reminder.id);
      } catch (error: unknown) {
        throw operationProblem(error);
      }
      if (!stillThere) {
        this.tombstoneCachedReminder(reminder.id);
        throw unavailableReminder();
      }
      reply.header("Location", `/api/v1/reminders/${reminder.id}`);
      return reminderResponse(reminder);
    }
    const create = this.persistence.addReminder(
      input.title,
      input.due,
      { idempotencyKey: key, requestFingerprint: fingerprint },
      {
        ...(input.priority === undefined ? {} : { priority: input.priority }),
        ...(input.deliveryMechanism === undefined
          ? {}
          : { deliveryMechanism: input.deliveryMechanism }),
      },
    );
    this.pendingCreates.set(key, { fingerprint, reminder: create });
    try {
      const reminder = await create;
      this.cachedCreates.set(key, { fingerprint, reminder, deleted: false });
      while (this.cachedCreates.size > IDEMPOTENCY_CACHE_LIMIT) {
        const oldestKey = this.cachedCreates.keys().next().value;
        if (oldestKey === undefined) break;
        this.cachedCreates.delete(oldestKey);
      }
      reply.header("Location", `/api/v1/reminders/${reminder.id}`);
      return reminderResponse(reminder);
    } catch (error: unknown) {
      throw operationProblem(error);
    } finally {
      this.pendingCreates.delete(key);
    }
  }

  @Get(":reminderId")
  async get(@Param("reminderId") reminderId: string) {
    try {
      const reminder = (await this.persistence.listReminders()).find(
        (item) => item.id === reminderId,
      );
      if (!reminder) throw new Error("Reminder does not exist.");
      return reminderResponse(reminder);
    } catch (error: unknown) {
      throw operationProblem(error);
    }
  }

  @Patch(":reminderId")
  async update(@Param("reminderId") reminderId: string, @Body() body: unknown) {
    let input: ReminderUpdate;
    try {
      input = parseUpdateReminder(body);
    } catch (error: unknown) {
      throw invalid(error instanceof Error ? error.message : "The reminder update is invalid.");
    }
    try {
      const reminder = await this.persistence.updateReminder(reminderId, input);
      if (!reminder) throw new Error("Reminder does not exist.");
      return reminderResponse(reminder);
    } catch (error: unknown) {
      throw operationProblem(error);
    }
  }

  // The HUD page's Dismiss button (owner request, 1 Dec 2026): loopback, same-origin only.
  @LocalLoopbackRoute()
  @Delete(":reminderId")
  async remove(@Param("reminderId") reminderId: string) {
    try {
      const reminder = await this.persistence.removeReminder(reminderId);
      if (!reminder) throw new Error("Reminder does not exist.");
      this.tombstoneCachedReminder(reminder.id);
      return reminderResponse(reminder);
    } catch (error: unknown) {
      throw operationProblem(error);
    }
  }
}
