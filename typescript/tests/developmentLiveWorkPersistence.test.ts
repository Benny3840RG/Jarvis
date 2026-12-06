import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";

import {
  ConvexDevelopmentLiveWorkSource,
  developmentStateFunctions,
  LIVE_WORK_AMBIGUOUS_REASON,
  openMissionLabel,
} from "../src/persistence/convexDevelopmentLiveWork.js";
import type { ConvexClientLike } from "../src/persistence/convexPersistence.js";
import { readLiveWorkPipeline } from "../src/development/liveWork.js";

function snapshot() {
  return {
    subject: {
      subjectId: "mission",
      state: "BUILDING",
      updatedAt: 1000,
      subjectVersion: 2,
      fencingToken: 1,
    },
    events: [
      {
        eventId: "e1",
        eventType: "DEV_TRANSITION_COMMITTED",
        occurredAt: "2026-09-01T00:00:00.000Z",
        from: "CLAIMED",
        to: "BUILDING",
        reasonCodes: [],
        hasMergeReceipt: false,
      },
    ],
    omegaMission: null,
    workerStep: null,
    omegaReadiness: { allowed: false, failures: ["residual-uncertainty-not-recorded"] },
    generatedAt: "2026-09-01T00:00:00.000Z",
  };
}

function source(value: unknown) {
  const client: ConvexClientLike = {
    query: async () => value,
    mutation: async () => {
      throw new Error("Unexpected mutation");
    },
  };
  return new ConvexDevelopmentLiveWorkSource(client, "test-token");
}

describe("Convex live-work projection validation", () => {
  it("preserves null idle and validates a well-formed snapshot", async () => {
    assert.equal(await source(null).readLiveWorkSnapshot(), null);
    assert.deepEqual(await source(snapshot()).readLiveWorkSnapshot(), snapshot());
  });

  it("strips unknown credentials and payloads at every projected level", async () => {
    const row = snapshot();
    const projected = await source({
      ...row,
      serviceToken: "SECRET",
      subject: { ...row.subject, leaseToken: "SECRET" },
      events: [{ ...row.events[0], payload: { token: "SECRET" } }],
      omegaReadiness: { ...row.omegaReadiness, authorization: "SECRET" },
    }).readLiveWorkSnapshot();
    assert.deepEqual(projected, row);
    assert.ok(!JSON.stringify(projected).includes("SECRET"));
  });

  it("returns only the fixed ambiguity reason and hides arbitrary remote failures", async () => {
    for (const [error, expected] of [
      [
        new ConvexError({ code: "DEVELOPMENT_LIVE_WORK_AMBIGUOUS", detail: "SECRET" }),
        LIVE_WORK_AMBIGUOUS_REASON,
      ],
      [new Error("SECRET"), "Live-work state is temporarily unavailable."],
    ] as const) {
      const client: ConvexClientLike = {
        query: async () => {
          throw error;
        },
        mutation: async () => {
          throw new Error("Unexpected mutation");
        },
      };
      assert.deepEqual(
        await readLiveWorkPipeline({
          source: new ConvexDevelopmentLiveWorkSource(client, "test-token"),
        }),
        { status: "unavailable", reason: expected },
      );
    }
  });

  it("lists the still-open missions behind an ambiguous read, newest first", async () => {
    const queried: unknown[] = [];
    const client: ConvexClientLike = {
      query: (async (fn: unknown, args: unknown) => {
        queried.push(args);
        if (getFunctionName(fn as never) === getFunctionName(developmentStateFunctions.liveWork)) {
          throw new ConvexError({ code: "DEVELOPMENT_LIVE_WORK_AMBIGUOUS" });
        }
        assert.equal(
          getFunctionName(fn as never),
          getFunctionName(developmentStateFunctions.listRecent),
        );
        return [
          {
            subjectId: "github-development:o/r:550",
            state: "REPAIR_REQUIRED",
            updatedAt: 1_000,
            ownerId: "SECRET",
          },
          { subjectId: "github-development:o/r:493", state: "COMPLETE", updatedAt: 3_000 },
          {
            subjectId: "github-development:o/r:838",
            state: "VERIFYING",
            updatedAt: 2_000,
            fencingToken: 9,
          },
        ];
      }) as ConvexClientLike["query"],
      mutation: async () => {
        throw new Error("Unexpected mutation");
      },
    };
    const result = await readLiveWorkPipeline({
      source: new ConvexDevelopmentLiveWorkSource(client, "test-token"),
    });
    assert.deepEqual(result, {
      status: "unavailable",
      reason: LIVE_WORK_AMBIGUOUS_REASON,
      openMissions: [
        {
          subjectId: "github-development:o/r:838",
          label: "#838",
          state: "VERIFYING",
          updatedAt: new Date(2_000).toISOString(),
        },
        {
          subjectId: "github-development:o/r:550",
          label: "#550",
          state: "REPAIR_REQUIRED",
          updatedAt: new Date(1_000).toISOString(),
        },
      ],
    });
    assert.ok(!JSON.stringify(result).includes("SECRET"));
    // liveWork is given the caller's time (Convex queries must not read the clock).
    const [liveWorkArgs, listArgs] = queried as [Record<string, unknown>, Record<string, unknown>];
    assert.equal(liveWorkArgs.serviceToken, "test-token");
    assert.equal(typeof liveWorkArgs.now, "number");
    assert.deepEqual(Object.keys(liveWorkArgs).sort(), ["now", "serviceToken"]);
    assert.deepEqual(listArgs, { serviceToken: "test-token" });
  });

  it("drops a malformed open-mission listing instead of guessing", async () => {
    const client: ConvexClientLike = {
      query: (async (fn: unknown) => {
        if (getFunctionName(fn as never) === getFunctionName(developmentStateFunctions.liveWork)) {
          throw new ConvexError({ code: "DEVELOPMENT_LIVE_WORK_AMBIGUOUS" });
        }
        return [{ subjectId: "a", state: "NOT_A_STATE", updatedAt: 1 }];
      }) as ConvexClientLike["query"],
      mutation: async () => {
        throw new Error("Unexpected mutation");
      },
    };
    assert.deepEqual(
      await readLiveWorkPipeline({
        source: new ConvexDevelopmentLiveWorkSource(client, "test-token"),
      }),
      { status: "unavailable", reason: LIVE_WORK_AMBIGUOUS_REASON },
    );
  });

  it("labels GitHub issue subjects by number and bounds anything else", () => {
    assert.equal(openMissionLabel("github-development:Benny3840RG/Jarvis:838"), "#838");
    assert.equal(openMissionLabel("mission-1"), "mission-1");
    assert.equal(openMissionLabel("x".repeat(60)), `${"x".repeat(39)}…`);
  });

  it("fails closed on malformed state, bounds, timestamps and readiness", async () => {
    const row = snapshot();
    for (const malformed of [
      undefined,
      {},
      { ...row, subject: { ...row.subject, state: "NOT_A_STATE" } },
      { ...row, subject: { ...row.subject, subjectVersion: -1 } },
      { ...row, subject: { ...row.subject, fencingToken: 1.5 } },
      { ...row, subject: { ...row.subject, updatedAt: Infinity } },
      { ...row, subject: { ...row.subject, subjectId: "x".repeat(513) } },
      { ...row, generatedAt: "tomorrow" },
      { ...row, events: Array.from({ length: 129 }, () => row.events[0]) },
      { ...row, omegaReadiness: { allowed: true, failures: ["blocked"] } },
      { ...row, omegaReadiness: { allowed: false, failures: [] } },
    ]) {
      await assert.rejects(source(malformed).readLiveWorkSnapshot());
      const result = await readLiveWorkPipeline({ source: source(malformed) });
      assert.equal(result.status, "unavailable");
      assert.ok(!JSON.stringify(result).includes("ZodError"));
    }
  });
});

it("accepts bounded multiline Omega objectives supported by the authoritative store", async () => {
  const row = {
    ...snapshot(),
    omegaMission: {
      missionId: "mission",
      objective: "Build safely\nVerify independently",
      state: "active",
      acceptanceCriteria: [],
    },
  };
  assert.deepEqual(await source(row).readLiveWorkSnapshot(), row);
});

it("rejects unsafe control characters in multiline Omega objectives", async () => {
  for (const objective of [
    "Build safely\n\u001b[31mspoofed",
    "Build safely\u0000hidden",
    "Build safely\rspoofed",
    "Build safely\r\r\nspoofed",
  ]) {
    const row = {
      ...snapshot(),
      omegaMission: {
        missionId: "mission",
        objective,
        state: "active",
        acceptanceCriteria: [],
      },
    };
    await assert.rejects(source(row).readLiveWorkSnapshot(), /Invalid live-work snapshot/);
  }
});

it("keeps CRLF objectives available and projects canonical LF without changing source data", async () => {
  const row = {
    ...snapshot(),
    omegaMission: {
      missionId: "mission",
      objective: "Build safely\r\nVerify independently\nRecord evidence",
      state: "active",
      acceptanceCriteria: [],
    },
  };
  const result = await readLiveWorkPipeline({ source: source(row) });
  assert.equal(result.status, "available");
  if (result.status !== "available") assert.fail("Expected available pipeline");
  assert.equal(result.pipeline?.objective, "Build safely\nVerify independently\nRecord evidence");
  assert.equal(
    result.pipeline?.nodes.find((node) => node.key === "mission")?.detail,
    "Build safely\nVerify independently\nRecord evidence",
  );
  assert.equal(row.omegaMission.objective, "Build safely\r\nVerify independently\nRecord evidence");
});
