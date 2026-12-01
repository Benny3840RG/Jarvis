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

import type { PersistenceProvider, Task } from "../persistence/persistence.js";
import { publicTask } from "../persistence/publicRecords.js";
import type { TaskUpdate } from "../persistence/updates.js";
import { LocalLoopbackRoute } from "./localLoopbackRoute.js";
import { JarvisProblem } from "./problemDetails.js";
import { parseCreateTask, parseIdempotencyKey, parseUpdateTask } from "./taskRequest.js";
import { HTTP_PERSISTENCE } from "./tokens.js";

type CachedCreate = { fingerprint: string; task: Task; deleted: boolean };
type PendingCreate = { fingerprint: string; task: Promise<Task> };
const IDEMPOTENCY_CACHE_LIMIT = 1_000;

function problem(slug: string, title: string, status: number, detail: string): JarvisProblem {
  return new JarvisProblem(status, slug, title, detail);
}

function invalid(detail: string): JarvisProblem {
  return problem("invalid-task", "Invalid Task", HttpStatus.UNPROCESSABLE_ENTITY, detail);
}

function operationProblem(error: unknown): JarvisProblem {
  const message = error instanceof Error ? error.message : String(error);
  if (/controlled task execution/i.test(message)) {
    return problem(
      "controlled-task-boundary",
      "Controlled Task Conflict",
      HttpStatus.CONFLICT,
      "This project-scoped task must be changed through its approved controlled action.",
    );
  }
  if (/task create idempotency key conflict/i.test(message)) {
    return problem(
      "idempotency-conflict",
      "Idempotency Key Conflict",
      HttpStatus.CONFLICT,
      "Idempotency-Key was already used for a different task request.",
    );
  }
  if (/no longer available/i.test(message)) {
    return problem(
      "task-no-longer-available",
      "Task No Longer Available",
      HttpStatus.CONFLICT,
      "Task from this create request is no longer available.",
    );
  }
  if (/does not exist|not found/i.test(message)) {
    return problem(
      "task-not-found",
      "Task Not Found",
      HttpStatus.NOT_FOUND,
      "The requested task does not exist.",
    );
  }
  return problem(
    "task-persistence-failed",
    "Task Operation Failed",
    HttpStatus.SERVICE_UNAVAILABLE,
    "The configured persistence provider could not complete the task operation.",
  );
}

function taskResponse(task: Task): {
  data: Pick<Task, "id" | "title" | "completed" | "category" | "createdAt">;
} {
  return { data: publicTask(task) };
}

function requestFingerprint(input: unknown): string {
  return createHash("sha256").update(JSON.stringify(input), "utf8").digest("hex");
}

function unavailableTask(): JarvisProblem {
  return problem(
    "task-no-longer-available",
    "Task No Longer Available",
    HttpStatus.CONFLICT,
    "Task from this create request is no longer available.",
  );
}

@Controller("api/v1/tasks")
export class TaskController {
  private readonly cachedCreates = new Map<string, CachedCreate>();
  private readonly pendingCreates = new Map<string, PendingCreate>();

  constructor(@Inject(HTTP_PERSISTENCE) private readonly persistence: PersistenceProvider) {}

  private tombstoneCachedTask(taskId: string): void {
    for (const cached of this.cachedCreates.values()) {
      if (cached.task.id === taskId) cached.deleted = true;
    }
  }

  private async taskStillExists(taskId: string): Promise<boolean> {
    const tasks = await this.persistence.listTasks();
    return tasks.some((task) => task.id === taskId);
  }

  // The HUD page writes through this route without a token (owner decision, 24 Nov 2026).
  @LocalLoopbackRoute()
  @Get()
  async list() {
    try {
      const data = (await this.persistence.listTasks()).map(publicTask);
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
    const input = (() => {
      try {
        return parseCreateTask(body);
      } catch (error: unknown) {
        throw invalid(error instanceof Error ? error.message : "The task request is invalid.");
      }
    })();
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
          "Idempotency-Key was already used for a different task request.",
        );
      }
      if (cached.deleted) throw unavailableTask();
      let stillThere: boolean;
      try {
        stillThere = await this.taskStillExists(cached.task.id);
      } catch (error: unknown) {
        throw operationProblem(error);
      }
      if (!stillThere) {
        cached.deleted = true;
        throw unavailableTask();
      }
      reply.header("Location", `/api/v1/tasks/${cached.task.id}`);
      return taskResponse(cached.task);
    }
    const pending = this.pendingCreates.get(key);
    if (pending) {
      if (pending.fingerprint !== fingerprint) {
        throw problem(
          "idempotency-conflict",
          "Idempotency Key Conflict",
          HttpStatus.CONFLICT,
          "Idempotency-Key was already used for a different task request.",
        );
      }
      const task = await pending.task;
      let stillThere: boolean;
      try {
        stillThere = await this.taskStillExists(task.id);
      } catch (error: unknown) {
        throw operationProblem(error);
      }
      if (!stillThere) {
        this.tombstoneCachedTask(task.id);
        throw unavailableTask();
      }
      reply.header("Location", `/api/v1/tasks/${task.id}`);
      return taskResponse(task);
    }
    const create = this.persistence.addTask(input.title, input.category, {
      idempotencyKey: key,
      requestFingerprint: fingerprint,
    });
    this.pendingCreates.set(key, { fingerprint, task: create });
    try {
      const task = await create;
      this.cachedCreates.set(key, { fingerprint, task, deleted: false });
      while (this.cachedCreates.size > IDEMPOTENCY_CACHE_LIMIT) {
        const oldestKey = this.cachedCreates.keys().next().value;
        if (oldestKey === undefined) break;
        this.cachedCreates.delete(oldestKey);
      }
      reply.header("Location", `/api/v1/tasks/${task.id}`);
      return taskResponse(task);
    } catch (error: unknown) {
      throw operationProblem(error);
    } finally {
      this.pendingCreates.delete(key);
    }
  }

  @Get(":taskId")
  async get(@Param("taskId") taskId: string) {
    try {
      const task = (await this.persistence.listTasks()).find((item) => item.id === taskId);
      if (!task) throw new Error("Task does not exist.");
      return taskResponse(task);
    } catch (error: unknown) {
      throw operationProblem(error);
    }
  }

  @Patch(":taskId")
  async update(@Param("taskId") taskId: string, @Body() body: unknown) {
    let input: TaskUpdate;
    try {
      input = parseUpdateTask(body);
    } catch (error: unknown) {
      throw invalid(error instanceof Error ? error.message : "The task update is invalid.");
    }
    try {
      const task = await this.persistence.updateTask(taskId, input);
      if (!task) throw new Error("Task does not exist.");
      return taskResponse(task);
    } catch (error: unknown) {
      throw operationProblem(error);
    }
  }

  // The HUD page's Delete button (owner request, 1 Dec 2026): loopback, same-origin only.
  @LocalLoopbackRoute()
  @Delete(":taskId")
  async remove(@Param("taskId") taskId: string) {
    try {
      const task = await this.persistence.removeTask(taskId);
      if (!task) throw new Error("Task does not exist.");
      this.tombstoneCachedTask(task.id);
      return taskResponse(task);
    } catch (error: unknown) {
      throw operationProblem(error);
    }
  }

  // The HUD page writes through this route without a token (owner decision, 24 Nov 2026).
  @LocalLoopbackRoute()
  @Post(":taskId/complete")
  async complete(@Param("taskId") taskId: string) {
    try {
      const task = await this.persistence.completeTask(taskId);
      if (!task) throw new Error("Task does not exist.");
      return taskResponse(task);
    } catch (error: unknown) {
      throw operationProblem(error);
    }
  }
}
