import { Controller, Get, HttpStatus, Inject, Optional } from "@nestjs/common";

import { WorkbenchUnavailableError } from "../workbench/workbenchStore.js";
import type { WorkbenchService, WorkbenchView } from "../workbench/workbenchService.js";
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

/**
 * Read-only view of NOLAN's job workbench (`GET /api/v1/workbench`): the
 * active job and its working draft, from the durable workbench record.
 * Service-token only; the loopback HUD reads the same view on its snapshot.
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
}
