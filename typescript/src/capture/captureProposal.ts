/**
 * Capture proposals: a safe write captured from an owner channel (Telegram
 * today) is staged as a tool-action proposal for the owner to approve.
 *
 * Safety contract:
 *   - Staging only. Nothing here approves or executes; approval still needs the
 *     separately held approval token on the Approvals page. A channel message can
 *     therefore never both propose and approve a change.
 *   - Only two safe writes: add a task, add a reminder. Both T1, non-destructive.
 *   - The server resolves the capture project and its current revision, so the
 *     channel never supplies either.
 *   - A reminder's due wording is resolved to an instant when it is staged, so
 *     "tomorrow 9am" means the day after the message, not the day of approval.
 *     The owner's wording is kept beside it.
 *   - The action id comes from the channel and its message reference, not the
 *     revision, so a redelivered message returns the existing proposal instead of
 *     staging a second one, even if the project revision has moved since.
 */
import { z } from "zod";

import { canonicalJson } from "../actions/canonicalJson.js";
import { sha256Hex } from "../actions/sha256.js";
import {
  createReminderArgumentsSchema,
  createTaskArgumentsSchema,
  CREATE_REMINDER_OPERATION,
  CREATE_TASK_OPERATION,
  REMINDER_TOOL,
  TASK_TOOL,
} from "../actions/taskReminderTools.js";
import type { ToolActionService, ToolActionState } from "../actions/toolActions.js";
import { parseReminderDue } from "../reminders/due.js";
import type { VoiceWriteTarget } from "../voice/voiceWriteTarget.js";

export const CAPTURE_CHANNELS = ["telegram"] as const;
export const CAPTURE_TASK_CATEGORIES = ["personal", "work", "builds", "money", "life"] as const;
export const CAPTURE_DEFAULT_TASK_CATEGORY = "personal";

export const CAPTURE_UNAVAILABLE_REASON =
  "Nothing was staged: approvals are not configured on this Jarvis.";

const CHANNEL_LABEL: Record<(typeof CAPTURE_CHANNELS)[number], string> = {
  telegram: "Telegram",
};

const requestSchema = z
  .object({
    channel: z.enum(CAPTURE_CHANNELS),
    messageRef: z.string().regex(/^[A-Za-z0-9:_-]{1,128}$/),
    kind: z.enum(["task", "reminder"]),
    title: z.string().trim().min(1).max(200),
    category: z.enum(CAPTURE_TASK_CATEGORIES).optional(),
    dueRaw: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.kind === "reminder" && value.category !== undefined) {
      context.addIssue({ code: "custom", message: "A reminder has no category." });
    }
    if (value.kind === "task" && value.dueRaw !== undefined) {
      context.addIssue({ code: "custom", message: "A task has no due value." });
    }
  });

export type CaptureProposalInput =
  | {
      channel: (typeof CAPTURE_CHANNELS)[number];
      messageRef: string;
      kind: "task";
      title: string;
      category: (typeof CAPTURE_TASK_CATEGORIES)[number];
    }
  | {
      channel: (typeof CAPTURE_CHANNELS)[number];
      messageRef: string;
      kind: "reminder";
      title: string;
      dueRaw?: string;
    };

export type CaptureProposalResult = {
  toolActionId: string;
  projectId: string;
  state: ToolActionState;
  replayed: boolean;
};

/** Validate a request body. Throws on anything outside the contract. */
export function parseCaptureProposal(body: unknown): CaptureProposalInput {
  const value = requestSchema.parse(body);
  if (value.kind === "task") {
    return {
      channel: value.channel,
      messageRef: value.messageRef,
      kind: "task",
      title: value.title,
      category: value.category ?? CAPTURE_DEFAULT_TASK_CATEGORY,
    };
  }
  return {
    channel: value.channel,
    messageRef: value.messageRef,
    kind: "reminder",
    title: value.title,
    ...(value.dueRaw === undefined ? {} : { dueRaw: value.dueRaw }),
  };
}

function proposalFor(
  input: CaptureProposalInput,
  clock: { now: Date; timezone?: string },
): {
  tool: string;
  operation: string;
  arguments: Record<string, unknown>;
  rationale: string;
} {
  const source = CHANNEL_LABEL[input.channel];
  if (input.kind === "task") {
    const args = createTaskArgumentsSchema.parse({
      title: input.title,
      category: input.category,
    });
    return {
      tool: TASK_TOOL,
      operation: CREATE_TASK_OPERATION,
      arguments: args,
      rationale: `${source}: add task “${args.title}” (${args.category})`,
    };
  }
  let due: { dueRaw: string; dueAt?: number; dueTimezone?: string } | undefined;
  if (input.dueRaw !== undefined) {
    const parsed = parseReminderDue(input.dueRaw, {
      now: clock.now,
      ...(clock.timezone === undefined ? {} : { timezone: clock.timezone }),
    });
    due =
      parsed.at !== undefined && parsed.timezone !== undefined
        ? { dueRaw: input.dueRaw, dueAt: parsed.at, dueTimezone: parsed.timezone }
        : { dueRaw: input.dueRaw };
  }
  const args = createReminderArgumentsSchema.parse({ title: input.title, ...due });
  return {
    tool: REMINDER_TOOL,
    operation: CREATE_REMINDER_OPERATION,
    arguments: args,
    rationale:
      input.dueRaw === undefined
        ? `${source}: remind me “${args.title}”`
        : `${source}: remind me “${args.title}”, due “${input.dueRaw}”`,
  };
}

/** The arguments that identify the request. The resolved due instant is left out on purpose. */
function identity(args: Record<string, unknown>): string {
  const { dueAt: _dueAt, dueTimezone: _dueTimezone, ...rest } = args;
  return canonicalJson(rest);
}

function captureActionId(input: {
  channel: string;
  messageRef: string;
  projectId: string;
}): string {
  return `capture:v1:${sha256Hex(canonicalJson(input))}`;
}

/**
 * Stage one captured safe write, or return the reason nothing was staged.
 * A redelivered message returns its existing proposal with `replayed: true`.
 */
export async function stageCaptureProposal(deps: {
  service: ToolActionService | null | undefined;
  target: VoiceWriteTarget | null | undefined;
  input: CaptureProposalInput;
  now?: Date;
  timezone?: string;
}): Promise<CaptureProposalResult | { reason: string }> {
  if (!deps.service || !deps.target) return { reason: CAPTURE_UNAVAILABLE_REASON };
  const proposal = proposalFor(deps.input, {
    now: deps.now ?? new Date(),
    ...(deps.timezone === undefined ? {} : { timezone: deps.timezone }),
  });
  const resolved = await deps.target.resolve();
  if ("reason" in resolved) return { reason: resolved.reason };
  const { projectId, expectedRevision } = resolved;
  const actionId = captureActionId({
    channel: deps.input.channel,
    messageRef: deps.input.messageRef,
    projectId,
  });

  const existing = await deps.service.get({ actionId, projectId });
  if (existing) {
    const same =
      existing.tool === proposal.tool &&
      existing.operation === proposal.operation &&
      identity(existing.arguments) === identity(proposal.arguments);
    if (!same) throw new Error("Tool action ID already exists with different contents.");
    return { toolActionId: existing.actionId, projectId, state: existing.state, replayed: true };
  }

  const staged = await deps.service.stage({
    actionId,
    requestId: actionId,
    projectId,
    expectedRevision,
    tool: proposal.tool,
    operation: proposal.operation,
    arguments: proposal.arguments,
    rationale: proposal.rationale,
    requiredAuthority: "T1",
    destructive: false,
    idempotencyKey: actionId,
    proposedBy: "user",
  });
  return { toolActionId: staged.actionId, projectId, state: staged.state, replayed: false };
}
