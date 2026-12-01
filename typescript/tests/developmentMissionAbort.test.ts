import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { getFunctionName } from "convex/server";

import { api } from "../convex/_generated/api.js";
import {
  ConvexDevelopmentMissionAborter,
  MissionAbortRefusal,
  type DevelopmentMissionAborter,
} from "../src/development/missionAbort.js";
import {
  parseMissionCloseArgs,
  resolveMission,
  runMissionClose,
  type MissionCloseTransport,
} from "../src/development/missionCloseClient.js";
import {
  OWNER_ABORT_AUTHORITY,
  evaluateDevelopmentTransition,
  type TransitionRequest,
} from "../src/development/stateMachine.js";
import type { DevelopmentState } from "../src/development/transitionRegistry.js";
import { createJarvisHttpApp } from "../src/http/app.js";
import type { HttpAppConfig } from "../src/http/config.js";
import type { ConvexClientLike } from "../src/persistence/convexPersistence.js";
import type { PersistenceProvider } from "../src/persistence/persistence.js";
import { captureCredentials } from "../src/settings/credentialsStatus.js";

const SERVICE = "service-token-for-mission-abort-tests";
const APPROVAL = "approval-token-for-mission-abort-tests";

function abortRequest(
  from: DevelopmentState,
  effectPayload?: Record<string, unknown>,
): TransitionRequest {
  return {
    transitionId: "DEV_TRANSITION_ANY_ACTIVE_TO_ABORTED",
    from,
    to: "ABORTED",
    now: "2026-12-01T00:00:00.000Z",
    requestedBy: { actorType: "operator", actorId: "approval-token-holder" },
    committedBy: { actorType: "controller", actorId: "development-controller" },
    ...(effectPayload ? { effectPayload } : {}),
  };
}

const OWNER_PAYLOAD = { abortAuthority: OWNER_ABORT_AUTHORITY, abortReason: "Issue closed." };

describe("abort safety gate", () => {
  it("allows an owner-approved abort with a reason from a stale state", () => {
    for (const from of ["REPAIR_REQUIRED", "VERIFYING", "BUILDING", "REVIEW"] as const) {
      assert.deepEqual(
        evaluateDevelopmentTransition(abortRequest(from, OWNER_PAYLOAD)).reasons,
        [],
      );
    }
  });

  it("refuses an abort that could hide an in-flight or unknown merge", () => {
    for (const from of ["INDETERMINATE", "READY_TO_MERGE"] as const) {
      const result = evaluateDevelopmentTransition(abortRequest(from, OWNER_PAYLOAD));
      assert.equal(result.allowed, false);
      assert.deepEqual(result.reasons, ["ABORT_WOULD_HIDE_EXTERNAL_EFFECT"]);
    }
  });

  it("requires the owner authority marker and a bounded reason", () => {
    for (const [payload, reason] of [
      [undefined, "ABORT_AUTHORITY_REQUIRED"],
      [{ abortReason: "x" }, "ABORT_AUTHORITY_REQUIRED"],
      [{ abortAuthority: "someone-else", abortReason: "x" }, "ABORT_AUTHORITY_REQUIRED"],
      [{ abortAuthority: OWNER_ABORT_AUTHORITY }, "ABORT_REASON_REQUIRED"],
      [{ abortAuthority: OWNER_ABORT_AUTHORITY, abortReason: "   " }, "ABORT_REASON_REQUIRED"],
      [
        { abortAuthority: OWNER_ABORT_AUTHORITY, abortReason: "x".repeat(501) },
        "ABORT_REASON_REQUIRED",
      ],
    ] as const) {
      assert.deepEqual(
        evaluateDevelopmentTransition(abortRequest("REPAIR_REQUIRED", payload)).reasons,
        [reason],
      );
    }
  });
});

function fakeConvex(
  subject: { subjectId: string; state: string; subjectVersion: number } | null,
  outcome?: unknown,
) {
  const mutations: unknown[] = [];
  const client = {
    query: async (fn: unknown, args: unknown) => {
      assert.equal(getFunctionName(fn as never), getFunctionName(api.developmentState.get));
      assert.deepEqual(args, { serviceToken: SERVICE, subjectId: "github-development:o/r:550" });
      return subject;
    },
    mutation: async (fn: unknown, args: unknown) => {
      assert.equal(getFunctionName(fn as never), getFunctionName(api.developmentState.commit));
      mutations.push(args);
      return (
        outcome ?? {
          kind: "COMMITTED",
          subject: { ...subject, state: "ABORTED", subjectVersion: subject!.subjectVersion + 1 },
          reasons: [],
        }
      );
    },
  } as unknown as ConvexClientLike;
  return { client, mutations };
}

describe("ConvexDevelopmentMissionAborter", () => {
  const input = {
    subjectId: "github-development:o/r:550",
    reason: " Issue closed. ",
    actorId: "owner",
  };

  it("commits the governed abort with the reason as evidence and the current version", async () => {
    const { client, mutations } = fakeConvex({
      subjectId: "github-development:o/r:550",
      state: "REPAIR_REQUIRED",
      subjectVersion: 9,
    });
    const result = await new ConvexDevelopmentMissionAborter(client, SERVICE, () => "id-1").abort(
      input,
    );
    assert.deepEqual(result, {
      subjectId: "github-development:o/r:550",
      from: "REPAIR_REQUIRED",
      state: "ABORTED",
      subjectVersion: 10,
    });
    assert.deepEqual(mutations, [
      {
        serviceToken: SERVICE,
        subjectId: "github-development:o/r:550",
        eventId: "operator-abort:id-1",
        requestId: "operator-abort:id-1",
        correlationId: "operator-abort:id-1",
        transitionId: "DEV_TRANSITION_ANY_ACTIVE_TO_ABORTED",
        to: "ABORTED",
        requestedBy: { actorType: "operator", actorId: "owner" },
        committedBy: { actorType: "controller", actorId: "development-controller" },
        effectPayload: { abortReason: "Issue closed.", abortAuthority: OWNER_ABORT_AUTHORITY },
        expectedSubjectVersion: 9,
      },
    ]);
  });

  it("refuses before writing when the mission is missing, closed, mid-merge or unexplained", async () => {
    for (const [subject, reason, code] of [
      [null, "x", "not-found"],
      [{ subjectId: "s", state: "COMPLETE", subjectVersion: 1 }, "x", "already-closed"],
      [{ subjectId: "s", state: "ABORTED", subjectVersion: 1 }, "x", "already-closed"],
      [
        { subjectId: "s", state: "INDETERMINATE", subjectVersion: 1 },
        "x",
        "external-effect-pending",
      ],
      [
        { subjectId: "s", state: "READY_TO_MERGE", subjectVersion: 1 },
        "x",
        "external-effect-pending",
      ],
    ] as const) {
      const { client, mutations } = fakeConvex(subject);
      await assert.rejects(
        new ConvexDevelopmentMissionAborter(client, SERVICE).abort({ ...input, reason }),
        (error: unknown) => error instanceof MissionAbortRefusal && error.code === code,
      );
      assert.equal(mutations.length, 0);
    }
    const { client, mutations } = fakeConvex(null);
    await assert.rejects(
      new ConvexDevelopmentMissionAborter(client, SERVICE).abort({ ...input, reason: "  " }),
      (error: unknown) => error instanceof MissionAbortRefusal && error.code === "invalid-reason",
    );
    assert.equal(mutations.length, 0);
  });

  it("reports a state-machine rejection instead of claiming success", async () => {
    const { client } = fakeConvex(
      { subjectId: "github-development:o/r:550", state: "VERIFYING", subjectVersion: 2 },
      { kind: "REJECTED", subject: {}, reasons: ["STALE_SUBJECT_VERSION"] },
    );
    await assert.rejects(
      new ConvexDevelopmentMissionAborter(client, SERVICE).abort(input),
      (error: unknown) =>
        error instanceof MissionAbortRefusal &&
        error.code === "rejected" &&
        /STALE_SUBJECT_VERSION/.test(error.message),
    );
  });
});

function unusedPersistence(): PersistenceProvider {
  const forbidden = (): never => {
    throw new Error("persistence must not be reached in mission abort tests");
  };
  return {
    loadState: forbidden,
    saveState: forbidden,
    listTasks: forbidden,
    addTask: forbidden,
    updateTask: forbidden,
    completeTask: forbidden,
    removeTask: forbidden,
    listReminders: forbidden,
    addReminder: forbidden,
    updateReminder: forbidden,
    removeReminder: forbidden,
  };
}

const openApps: NestFastifyApplication[] = [];
afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

async function open(
  aborter: DevelopmentMissionAborter | null,
  approvalToken: string | null = APPROVAL,
) {
  const config: HttpAppConfig = {
    version: "0.1.0",
    sourceVersion: "mission-abort-http-test",
    deploymentVersion: null,
    timezone: "Australia/Melbourne",
    currentToken: SERVICE,
    previousToken: undefined,
    ...(approvalToken === null ? {} : { currentApprovalToken: approvalToken }),
  };
  const app = await createJarvisHttpApp({
    config,
    credentialsRuntime: captureCredentials({
      serviceToken: SERVICE,
      httpHost: "127.0.0.1",
      httpPort: 3000,
      mcpHost: "127.0.0.1",
      mcpPort: 8787,
      remoteGatewayEnabled: false,
      tlsTerminated: false,
      oidcConfigured: false,
      originsConfigured: false,
      persistenceProvider: "json",
    }),
    persistence: unusedPersistence(),
    providerName: "json",
    logger: false,
    developmentMissionAborter: aborter,
  });
  openApps.push(app);
  return app;
}

function recordingAborter(failWith?: MissionAbortRefusal) {
  const calls: unknown[] = [];
  const aborter: DevelopmentMissionAborter = {
    abort: async (input) => {
      calls.push(input);
      if (failWith) throw failWith;
      return { subjectId: input.subjectId, from: "VERIFYING", state: "ABORTED", subjectVersion: 3 };
    },
  };
  return { aborter, calls };
}

const URL_550 = `/api/v1/development/missions/${encodeURIComponent("github-development:o/r:550")}/abort`;

describe("POST /api/v1/development/missions/{subjectId}/abort", () => {
  it("closes a mission with the service token and the owner's approval token", async () => {
    const { aborter, calls } = recordingAborter();
    const app = await open(aborter);
    const response = await app.inject({
      method: "POST",
      url: URL_550,
      headers: { authorization: `Bearer ${SERVICE}` },
      payload: { approvalToken: APPROVAL, reason: "Issue closed." },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().data.state, "ABORTED");
    assert.deepEqual(calls, [
      {
        subjectId: "github-development:o/r:550",
        reason: "Issue closed.",
        actorId: "approval-token-holder",
      },
    ]);
    assert.ok(!response.body.includes(APPROVAL));
  });

  it("needs the service token even from the HUD's own origin", async () => {
    const { aborter, calls } = recordingAborter();
    const app = await open(aborter);
    for (const headers of [{}, { "sec-fetch-site": "same-origin" }]) {
      const response = await app.inject({
        method: "POST",
        url: URL_550,
        headers,
        payload: { approvalToken: APPROVAL, reason: "x" },
      });
      assert.equal(response.statusCode, 401);
    }
    assert.equal(calls.length, 0);
  });

  it("refuses a missing, wrong or service-token approval and never reaches the store", async () => {
    const { aborter, calls } = recordingAborter();
    const app = await open(aborter);
    for (const approvalToken of [undefined, "", "wrong", SERVICE]) {
      const response = await app.inject({
        method: "POST",
        url: URL_550,
        headers: { authorization: `Bearer ${SERVICE}` },
        payload: { ...(approvalToken === undefined ? {} : { approvalToken }), reason: "x" },
      });
      assert.equal(response.statusCode, 403);
    }
    const extra = await app.inject({
      method: "POST",
      url: URL_550,
      headers: { authorization: `Bearer ${SERVICE}` },
      payload: { approvalToken: APPROVAL, reason: "x", force: true },
    });
    assert.equal(extra.statusCode, 422);
    assert.equal(calls.length, 0);
  });

  it("is unavailable without an approval token configured or without Convex", async () => {
    const noApproval = await open(recordingAborter().aborter, null);
    const noConvex = await open(null);
    for (const app of [noApproval, noConvex]) {
      const response = await app.inject({
        method: "POST",
        url: URL_550,
        headers: { authorization: `Bearer ${SERVICE}` },
        payload: { approvalToken: APPROVAL, reason: "x" },
      });
      assert.equal(response.statusCode, 503);
    }
  });

  it("maps refusals to clear problem responses", async () => {
    for (const [code, status] of [
      ["not-found", 404],
      ["already-closed", 409],
      ["external-effect-pending", 409],
      ["rejected", 409],
      ["invalid-reason", 422],
    ] as const) {
      const app = await open(
        recordingAborter(new MissionAbortRefusal(code, `refused ${code}`)).aborter,
      );
      const response = await app.inject({
        method: "POST",
        url: URL_550,
        headers: { authorization: `Bearer ${SERVICE}` },
        payload: { approvalToken: APPROVAL, reason: "x" },
      });
      assert.equal(response.statusCode, status);
      assert.equal(response.json().detail, `refused ${code}`);
    }
  });
});

describe("mission:close client", () => {
  const OPEN = [
    {
      subjectId: "github-development:o/r:838",
      label: "#838",
      state: "REPAIR_REQUIRED",
      updatedAt: "2026-11-18",
    },
    {
      subjectId: "github-development:o/r:550",
      label: "#550",
      state: "REPAIR_REQUIRED",
      updatedAt: "2026-09-15",
    },
  ];

  it("parses numbers and a required reason", () => {
    assert.deepEqual(parseMissionCloseArgs(["550", "#838", "--reason", " stale "]), {
      missions: ["550", "#838"],
      reason: "stale",
    });
    assert.throws(() => parseMissionCloseArgs(["550"]), /Usage/);
    assert.throws(() => parseMissionCloseArgs(["--reason", "x"]), /Usage/);
    assert.throws(
      () => parseMissionCloseArgs(["550", "--force", "--reason", "x"]),
      /Unknown option/,
    );
  });

  it("resolves by issue number or exact subject ID, never a prefix", () => {
    assert.equal(resolveMission("550", OPEN).subjectId, "github-development:o/r:550");
    assert.equal(resolveMission("#838", OPEN).subjectId, "github-development:o/r:838");
    assert.equal(resolveMission("github-development:o/r:550", OPEN).label, "#550");
    assert.throws(() => resolveMission("55", OPEN), /not an open development mission/);
    assert.throws(() => resolveMission("github-development:o/r", OPEN), /not an open/);
  });

  function transport() {
    const aborted: unknown[] = [];
    const value: MissionCloseTransport = {
      listOpenMissions: async () => OPEN,
      abort: async (input) => {
        aborted.push(input);
        return { state: "ABORTED" };
      },
    };
    return { value, aborted };
  }

  it("closes nothing unless the phrase is typed and a token is given", async () => {
    for (const [phrase, token] of [
      ["CLOSE 2", null],
      ["close 1", "t"],
      [null, "t"],
    ] as const) {
      const t = transport();
      await assert.rejects(
        runMissionClose({
          missions: ["550"],
          reason: "stale",
          transport: t.value,
          io: { write: () => {}, confirm: async () => phrase, readSecret: async () => token },
        }),
        /Nothing was closed/,
      );
      assert.equal(t.aborted.length, 0);
    }
  });

  it("closes each named mission once and never prints the token", async () => {
    const t = transport();
    const lines: string[] = [];
    const closed = await runMissionClose({
      missions: ["550", "838"],
      reason: "stale",
      transport: t.value,
      io: {
        write: (line) => lines.push(line),
        confirm: async () => "CLOSE 2",
        readSecret: async () => "secret-approval",
      },
    });
    assert.equal(closed, 2);
    assert.deepEqual(t.aborted, [
      {
        subjectId: "github-development:o/r:550",
        reason: "stale",
        approvalToken: "secret-approval",
      },
      {
        subjectId: "github-development:o/r:838",
        reason: "stale",
        approvalToken: "secret-approval",
      },
    ]);
    assert.ok(!lines.join("\n").includes("secret-approval"));
    assert.match(lines.join("\n"), /#550 → ABORTED/);
  });
});
