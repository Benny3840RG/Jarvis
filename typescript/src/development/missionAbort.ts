import { randomUUID } from "node:crypto";

import { ConvexHttpClient } from "convex/browser";

import { api } from "../../convex/_generated/api.js";
import type { ConvexClientLike } from "../persistence/convexPersistence.js";
import { resolvePersistenceProviderName } from "../persistence/providerSelection.js";
import { isLiveWorkMissionInFlight } from "./liveWork.js";
import {
  ABORT_REFUSED_STATES,
  MAX_ABORT_REASON_LENGTH,
  OWNER_ABORT_AUTHORITY,
} from "./stateMachine.js";
import type { DevelopmentState } from "./transitionRegistry.js";

export const ABORT_TRANSITION_ID = "DEV_TRANSITION_ANY_ACTIVE_TO_ABORTED" as const;

export type MissionAbortRefusalCode =
  "not-found" | "already-closed" | "external-effect-pending" | "invalid-reason" | "rejected";

export class MissionAbortRefusal extends Error {
  constructor(
    readonly code: MissionAbortRefusalCode,
    message: string,
    readonly reasons: readonly string[] = [],
  ) {
    super(message);
  }
}

export interface MissionAbortResult {
  readonly subjectId: string;
  readonly from: DevelopmentState;
  readonly state: DevelopmentState;
  readonly subjectVersion: number;
}

export interface DevelopmentMissionAborter {
  abort(input: { subjectId: string; reason: string; actorId: string }): Promise<MissionAbortResult>;
}

type SubjectRow = { subjectId: string; state: DevelopmentState; subjectVersion: number };

/**
 * Owner-approved close of a stale Development mission through the governed
 * `DEV_TRANSITION_ANY_ACTIVE_TO_ABORTED` transition. The caller (the HTTP
 * route) has already checked the approval token. The commit itself is still
 * evaluated by the state machine, so a mission whose merge outcome is unknown
 * or in flight is refused, and the abort reason is recorded as evidence.
 */
export class ConvexDevelopmentMissionAborter implements DevelopmentMissionAborter {
  constructor(
    private readonly client: ConvexClientLike,
    private readonly serviceToken: string,
    private readonly newId: () => string = randomUUID,
  ) {}

  async abort(input: {
    subjectId: string;
    reason: string;
    actorId: string;
  }): Promise<MissionAbortResult> {
    const reason = input.reason.trim();
    if (!reason || reason.length > MAX_ABORT_REASON_LENGTH) {
      throw new MissionAbortRefusal(
        "invalid-reason",
        `Say why the mission is being closed (at most ${MAX_ABORT_REASON_LENGTH} characters).`,
      );
    }
    const subject = (await this.client.query(api.developmentState.get, {
      serviceToken: this.serviceToken,
      subjectId: input.subjectId,
    })) as SubjectRow | null;
    if (!subject) {
      throw new MissionAbortRefusal("not-found", "No development mission has that ID.");
    }
    if (!isLiveWorkMissionInFlight(subject.state)) {
      throw new MissionAbortRefusal(
        "already-closed",
        `That mission is already closed (${subject.state}).`,
      );
    }
    if (ABORT_REFUSED_STATES.includes(subject.state)) {
      throw new MissionAbortRefusal(
        "external-effect-pending",
        `That mission is ${subject.state}: a merge may still be in flight or unreconciled, so it cannot be closed yet.`,
      );
    }
    const id = `operator-abort:${this.newId()}`;
    const outcome = (await this.client.mutation(api.developmentState.commit, {
      serviceToken: this.serviceToken,
      subjectId: subject.subjectId,
      eventId: id,
      requestId: id,
      correlationId: id,
      transitionId: ABORT_TRANSITION_ID,
      to: "ABORTED",
      requestedBy: { actorType: "operator", actorId: input.actorId },
      committedBy: { actorType: "controller", actorId: "development-controller" },
      effectPayload: { abortReason: reason, abortAuthority: OWNER_ABORT_AUTHORITY },
      expectedSubjectVersion: subject.subjectVersion,
    })) as {
      kind: "COMMITTED" | "REJECTED";
      subject: SubjectRow;
      reasons: readonly string[];
    };
    if (outcome.kind !== "COMMITTED") {
      throw new MissionAbortRefusal(
        "rejected",
        `The state machine refused the close: ${outcome.reasons.join(", ") || "no reason given"}.`,
        outcome.reasons,
      );
    }
    return {
      subjectId: outcome.subject.subjectId,
      from: subject.state,
      state: outcome.subject.state,
      subjectVersion: outcome.subject.subjectVersion,
    };
  }
}

/** Convex only, like live work: JSON persistence has no Development missions. */
export function createDevelopmentMissionAborterFromEnv(): DevelopmentMissionAborter | null {
  const convexUrl = process.env.CONVEX_URL;
  const serviceToken = process.env.JARVIS_SERVICE_TOKEN;
  if (resolvePersistenceProviderName() !== "convex" || !convexUrl || !serviceToken) return null;
  return new ConvexDevelopmentMissionAborter(new ConvexHttpClient(convexUrl), serviceToken);
}
