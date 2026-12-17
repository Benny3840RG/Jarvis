import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Optional,
  Post,
} from "@nestjs/common";

import { WorkbenchUnavailableError } from "../workbench/workbenchStore.js";
import type {
  WorkbenchPromoteResult,
  WorkbenchService,
  WorkbenchView,
} from "../workbench/workbenchService.js";
import { LocalLoopbackRoute } from "./localLoopbackRoute.js";
import { JarvisProblem } from "./problemDetails.js";
import { HTTP_WORKBENCH } from "./tokens.js";

function workbenchUnavailable(): JarvisProblem {
  return new JarvisProblem(
    HttpStatus.SERVICE_UNAVAILABLE,
    "workbench-unavailable",
    "Workbench Unavailable",
    "The job workbench record could not be read. It has not been changed.",
  );
}

function invalid(detail: string): JarvisProblem {
  return new JarvisProblem(422, "invalid-workbench-request", "Invalid Workbench Request", detail);
}

function parsePromote(body: unknown): { draftId: string; draftVersion: number } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new Error("The request body must be an object.");
  }
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "draftId" && key !== "draftVersion") throw new Error(`Unknown field "${key}".`);
  }
  const { draftId, draftVersion } = record;
  if (typeof draftId !== "string" || draftId.trim().length === 0 || draftId.length > 200) {
    throw new Error("draftId must be a non-empty string of at most 200 characters.");
  }
  if (typeof draftVersion !== "number" || !Number.isInteger(draftVersion) || draftVersion < 1) {
    throw new Error("draftVersion must be a whole number of at least 1.");
  }
  return { draftId: draftId.trim(), draftVersion };
}

/**
 * NOLAN's job workbench over HTTP. `GET /api/v1/workbench` is service-token
 * only (the loopback HUD reads the same view on its snapshot).
 * `POST /api/v1/workbench/quote-revision` is the Job draft card's Make quote revision
 * button (owner decision, 15 Dec 2026: "Draft to quote = yes"): loopback
 * same-origin or service token, like the HUD's New quote form. It makes a draft
 * quote revision only; finalizing and sending stay separately gated.
 */
@Controller("api/v1/workbench")
export class WorkbenchController {
  constructor(
    @Optional()
    @Inject(HTTP_WORKBENCH)
    private readonly workbench?: WorkbenchService | null,
  ) {}

  @Get()
  async get(): Promise<{ data: WorkbenchView }> {
    if (!this.workbench) throw workbenchUnavailable();
    try {
      return { data: await this.workbench.view() };
    } catch (error: unknown) {
      if (error instanceof WorkbenchUnavailableError) throw workbenchUnavailable();
      throw error;
    }
  }

  @LocalLoopbackRoute()
  @Post("quote-revision")
  @HttpCode(200)
  async promote(@Body() body: unknown): Promise<{ data: WorkbenchPromoteResult }> {
    let input;
    try {
      input = parsePromote(body);
    } catch (error: unknown) {
      throw invalid(error instanceof Error ? error.message : "The request is invalid.");
    }
    if (!this.workbench) throw workbenchUnavailable();
    try {
      return { data: await this.workbench.promote(input.draftId, input.draftVersion) };
    } catch (error: unknown) {
      if (error instanceof WorkbenchUnavailableError) throw workbenchUnavailable();
      throw error;
    }
  }
}
