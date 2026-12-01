import { createHash, timingSafeEqual } from "node:crypto";

import {
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
} from "@nestjs/common";

import {
  MissionAbortRefusal,
  type DevelopmentMissionAborter,
  type MissionAbortResult,
} from "../development/missionAbort.js";
import type { HttpAppConfig } from "./config.js";
import { JarvisProblem } from "./problemDetails.js";
import { HTTP_APP_CONFIG, HTTP_DEVELOPMENT_MISSIONS } from "./tokens.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function refused(status: number, code: string, detail: string): JarvisProblem {
  return new JarvisProblem(status, `mission-abort-${code}`, "Mission Close Refused", detail);
}

const REFUSAL_STATUS: Record<MissionAbortRefusal["code"], number> = {
  "not-found": HttpStatus.NOT_FOUND,
  "already-closed": HttpStatus.CONFLICT,
  "external-effect-pending": HttpStatus.CONFLICT,
  "invalid-reason": HttpStatus.UNPROCESSABLE_ENTITY,
  rejected: HttpStatus.CONFLICT,
};

/**
 * Owner-only close of a stale Development mission (the governed
 * `DEV_TRANSITION_ANY_ACTIVE_TO_ABORTED` transition). Needs the service token
 * like every write, and separately the owner's approval token in the body,
 * checked here on the server. Never loopback-public.
 */
@Controller("api/v1/development/missions")
export class DevelopmentMissionController {
  constructor(
    @Inject(HTTP_DEVELOPMENT_MISSIONS)
    private readonly aborter: DevelopmentMissionAborter | null,
    @Inject(HTTP_APP_CONFIG) private readonly config: HttpAppConfig,
  ) {}

  private requireApprovalToken(candidate: unknown): void {
    const current = this.config.currentApprovalToken;
    if (!current) {
      throw refused(
        HttpStatus.SERVICE_UNAVAILABLE,
        "unavailable",
        "No approval token is configured, so missions cannot be closed.",
      );
    }
    const digest = sha256(typeof candidate === "string" ? candidate : "");
    const previous = this.config.previousApprovalToken;
    const matches =
      typeof candidate === "string" &&
      candidate.length > 0 &&
      candidate.length <= 4096 &&
      (timingSafeEqual(digest, sha256(current)) ||
        (previous !== undefined && timingSafeEqual(digest, sha256(previous))));
    if (!matches) {
      throw refused(
        HttpStatus.FORBIDDEN,
        "forbidden",
        "A valid approval token is required to close a development mission.",
      );
    }
  }

  @Post(":subjectId/abort")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  async abort(
    @Param("subjectId") subjectId: string,
    @Body() raw: unknown,
  ): Promise<{ data: MissionAbortResult }> {
    if (
      !isRecord(raw) ||
      Object.keys(raw).some((key) => key !== "approvalToken" && key !== "reason")
    ) {
      throw refused(
        HttpStatus.UNPROCESSABLE_ENTITY,
        "invalid",
        "The body must be a JSON object with only approvalToken and reason.",
      );
    }
    this.requireApprovalToken(raw.approvalToken);
    if (!this.aborter) {
      throw refused(
        HttpStatus.SERVICE_UNAVAILABLE,
        "unavailable",
        "Closing development missions requires configured Convex persistence.",
      );
    }
    const id = subjectId.trim();
    if (!id || id.length > 200) {
      throw refused(HttpStatus.UNPROCESSABLE_ENTITY, "invalid", "The mission ID is invalid.");
    }
    try {
      return {
        data: await this.aborter.abort({
          subjectId: id,
          reason: typeof raw.reason === "string" ? raw.reason : "",
          actorId: "approval-token-holder",
        }),
      };
    } catch (error: unknown) {
      if (error instanceof MissionAbortRefusal) {
        throw refused(REFUSAL_STATUS[error.code], error.code, error.message);
      }
      throw refused(
        HttpStatus.SERVICE_UNAVAILABLE,
        "unavailable",
        "The mission could not be closed. Nothing was changed that could not be retried.",
      );
    }
  }
}
