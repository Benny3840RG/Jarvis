import { Body, Controller, HttpCode, Inject, Post } from "@nestjs/common";

import type { ToolActionService } from "../actions/toolActions.js";
import { parseCaptureProposal, stageCaptureProposal } from "../capture/captureProposal.js";
import type { VoiceWriteTarget } from "../voice/voiceWriteTarget.js";
import type { HttpAppConfig } from "./config.js";
import { JarvisProblem } from "./problemDetails.js";
import { HTTP_APP_CONFIG, HTTP_TOOL_ACTIONS, HTTP_VOICE_WRITE_TARGET } from "./tokens.js";

function captureProblem(error: unknown): JarvisProblem {
  const message = error instanceof Error ? error.message : String(error);
  if (/revision conflict/i.test(message)) {
    return new JarvisProblem(
      409,
      "capture-revision-conflict",
      "Capture Revision Conflict",
      "The capture project changed while the proposal was being staged. Send it again.",
    );
  }
  if (/already exists with different|already belongs to another action/i.test(message)) {
    return new JarvisProblem(
      409,
      "capture-proposal-conflict",
      "Capture Proposal Conflict",
      "This message reference already staged a different proposal.",
    );
  }
  return new JarvisProblem(
    503,
    "capture-proposal-failed",
    "Capture Proposal Failed",
    "The proposal could not be safely staged.",
  );
}

/**
 * Stages a safe write captured from an owner channel. It never approves or
 * executes: approval stays on the Approvals page with the approval token.
 */
@Controller("api/v1/capture/proposals")
export class CaptureProposalController {
  constructor(
    @Inject(HTTP_TOOL_ACTIONS)
    private readonly service: ToolActionService | null,
    @Inject(HTTP_VOICE_WRITE_TARGET)
    private readonly target: VoiceWriteTarget | null,
    @Inject(HTTP_APP_CONFIG)
    private readonly config: HttpAppConfig,
  ) {}

  @Post()
  @HttpCode(201)
  async stage(@Body() body: unknown) {
    let input;
    try {
      input = parseCaptureProposal(body);
    } catch {
      throw new JarvisProblem(
        422,
        "invalid-capture-proposal",
        "Invalid Capture Proposal",
        "The proposal does not match the supported contract.",
      );
    }
    let result;
    try {
      result = await stageCaptureProposal({
        service: this.service,
        target: this.target,
        input,
        ...(this.config.timezone === undefined ? {} : { timezone: this.config.timezone }),
      });
    } catch (error: unknown) {
      throw captureProblem(error);
    }
    if ("reason" in result) {
      throw new JarvisProblem(503, "capture-unavailable", "Capture Unavailable", result.reason);
    }
    return result;
  }
}
