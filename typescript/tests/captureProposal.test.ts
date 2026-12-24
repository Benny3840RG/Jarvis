import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import type { NestFastifyApplication } from "@nestjs/platform-fastify";

import type { ToolAction, ToolActionService } from "../src/actions/toolActions.js";
import {
  CAPTURE_DEFAULT_TASK_CATEGORY,
  parseCaptureProposal,
  stageCaptureProposal,
} from "../src/capture/captureProposal.js";
import { createJarvisHttpApp } from "../src/http/app.js";
import type { HttpAppConfig } from "../src/http/config.js";
import type { PersistenceProvider } from "../src/persistence/persistence.js";
import { captureCredentials } from "../src/settings/credentialsStatus.js";
import { VoiceWriteTarget } from "../src/voice/voiceWriteTarget.js";

class Actions implements ToolActionService {
  readonly rows: ToolAction[] = [];
  stageCalls = 0;
  approveCalls = 0;
  async stage(input: Parameters<ToolActionService["stage"]>[0]): Promise<ToolAction> {
    this.stageCalls += 1;
    const row = {
      ...input,
      baseRevision: input.expectedRevision,
      state: "proposed",
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    } as unknown as ToolAction;
    this.rows.push(row);
    return row;
  }
  async get(input: { actionId: string; projectId: string }): Promise<ToolAction | null> {
    return (
      this.rows.find(
        (row) => row.actionId === input.actionId && row.projectId === input.projectId,
      ) ?? null
    );
  }
  async list(): Promise<ToolAction[]> {
    return this.rows;
  }
  async approve(): Promise<ToolAction> {
    this.approveCalls += 1;
    throw new Error("capture never approves");
  }
  async reject(): Promise<ToolAction> {
    throw new Error("capture never rejects");
  }
}

function target(revision: number | null = 3): VoiceWriteTarget {
  return new VoiceWriteTarget("nolan-voice", { revision: async () => revision });
}

const TASK = {
  channel: "telegram",
  messageRef: "telegram:111:42",
  kind: "task",
  title: "Sharpen chainsaw",
} as const;

describe("parseCaptureProposal", () => {
  it("accepts a task and defaults its category", () => {
    const parsed = parseCaptureProposal(TASK);
    assert.deepEqual(parsed, { ...TASK, category: CAPTURE_DEFAULT_TASK_CATEGORY });
    assert.equal(CAPTURE_DEFAULT_TASK_CATEGORY, "personal");
  });

  it("accepts a reminder with the owner's due wording", () => {
    const parsed = parseCaptureProposal({
      channel: "telegram",
      messageRef: "telegram:111:43",
      kind: "reminder",
      title: "Call Sam",
      dueRaw: "tomorrow 9am",
    });
    assert.equal(parsed.kind, "reminder");
    assert.equal(parsed.dueRaw, "tomorrow 9am");
  });

  for (const [label, body] of [
    ["an unknown channel", { ...TASK, channel: "sms" }],
    ["a messageRef with spaces", { ...TASK, messageRef: "telegram 111 42" }],
    ["an empty title", { ...TASK, title: "  " }],
    ["a title over 200 characters", { ...TASK, title: "x".repeat(201) }],
    ["a category on a reminder", { ...TASK, kind: "reminder", category: "work" }],
    ["a due value on a task", { ...TASK, dueRaw: "tomorrow" }],
    ["an unknown category", { ...TASK, category: "secret" }],
    ["an extra field", { ...TASK, approve: true }],
  ] as const) {
    it(`refuses ${label}`, () => {
      assert.throws(() => parseCaptureProposal(body));
    });
  }
});

describe("stageCaptureProposal", () => {
  it("stages a task on the capture project at its current revision, T1 and never approved", async () => {
    const service = new Actions();
    const result = await stageCaptureProposal({
      service,
      target: target(3),
      input: parseCaptureProposal(TASK),
    });
    assert.ok(!("reason" in result));
    assert.equal(result.replayed, false);
    assert.equal(result.projectId, "nolan-voice");
    assert.equal(result.state, "proposed");
    const row = service.rows[0]!;
    assert.equal(row.tool, "tasks");
    assert.equal(row.operation, "create");
    assert.deepEqual(row.arguments, { title: "Sharpen chainsaw", category: "personal" });
    assert.equal(row.baseRevision, 3);
    assert.equal(row.requiredAuthority, "T1");
    assert.equal(row.destructive, false);
    assert.equal(row.proposedBy, "user");
    assert.match(row.rationale, /Telegram/);
    assert.equal(service.approveCalls, 0);
  });

  it("stages a reminder with its due wording kept as written", async () => {
    const service = new Actions();
    await stageCaptureProposal({
      service,
      target: target(),
      input: parseCaptureProposal({
        channel: "telegram",
        messageRef: "telegram:111:43",
        kind: "reminder",
        title: "Call Sam",
        dueRaw: "tomorrow 9am",
      }),
    });
    const row = service.rows[0]!;
    assert.equal(row.tool, "reminders");
    assert.equal(row.operation, "create");
    assert.equal(row.arguments.title, "Call Sam");
    assert.equal(row.arguments.dueRaw, "tomorrow 9am");
  });

  it("fixes a relative due time when staged, so a late approval does not move it", async () => {
    const service = new Actions();
    // 14 Dec 2026, 10:00 in Melbourne (AEDT, UTC+11).
    const now = new Date("2026-12-13T23:00:00Z");
    await stageCaptureProposal({
      service,
      target: target(),
      now,
      timezone: "Australia/Melbourne",
      input: parseCaptureProposal({
        channel: "telegram",
        messageRef: "telegram:111:44",
        kind: "reminder",
        title: "Call Sam",
        dueRaw: "tomorrow 9am",
      }),
    });
    const args = service.rows[0]!.arguments;
    assert.equal(args.dueRaw, "tomorrow 9am");
    assert.equal(args.dueTimezone, "Australia/Melbourne");
    // 15 Dec 2026 09:00 AEDT is 14 Dec 22:00 UTC.
    assert.equal(args.dueAt, Date.parse("2026-12-14T22:00:00Z"));
  });

  it("treats a redelivery the next day as the same reminder", async () => {
    const service = new Actions();
    const input = parseCaptureProposal({
      channel: "telegram",
      messageRef: "telegram:111:45",
      kind: "reminder",
      title: "Call Sam",
      dueRaw: "tomorrow 9am",
    });
    const timezone = "Australia/Melbourne";
    await stageCaptureProposal({
      service,
      target: target(),
      input,
      timezone,
      now: new Date("2026-12-13T23:00:00Z"),
    });
    const again = await stageCaptureProposal({
      service,
      target: target(),
      input,
      timezone,
      now: new Date("2026-12-14T23:00:00Z"),
    });
    assert.ok(!("reason" in again));
    assert.equal(again.replayed, true);
    assert.equal(service.stageCalls, 1);
  });

  it("returns the existing proposal for a redelivered message, even after the revision moved", async () => {
    const service = new Actions();
    const first = await stageCaptureProposal({
      service,
      target: target(3),
      input: parseCaptureProposal(TASK),
    });
    const again = await stageCaptureProposal({
      service,
      target: target(4),
      input: parseCaptureProposal(TASK),
    });
    assert.ok(!("reason" in first) && !("reason" in again));
    assert.equal(again.replayed, true);
    assert.equal(again.toolActionId, first.toolActionId);
    assert.equal(service.stageCalls, 1);
  });

  it("refuses a message reference reused for different content", async () => {
    const service = new Actions();
    await stageCaptureProposal({ service, target: target(), input: parseCaptureProposal(TASK) });
    await assert.rejects(
      stageCaptureProposal({
        service,
        target: target(),
        input: parseCaptureProposal({ ...TASK, title: "Something else" }),
      }),
      /already exists with different contents/,
    );
    assert.equal(service.stageCalls, 1);
  });

  it("stages nothing when the capture project is not commissioned", async () => {
    const service = new Actions();
    const result = await stageCaptureProposal({
      service,
      target: target(null),
      input: parseCaptureProposal(TASK),
    });
    assert.ok("reason" in result);
    assert.match(result.reason, /not commissioned/);
    assert.equal(service.stageCalls, 0);
  });
});

// ---- over HTTP ----

const openApps: NestFastifyApplication[] = [];
afterEach(async () => {
  while (openApps.length > 0) await openApps.pop()?.close();
});

function persistence(): PersistenceProvider {
  const forbidden = (): never => {
    throw new Error("not used");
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

async function open(options: { service?: ToolActionService | null; revision?: number | null }) {
  const config: HttpAppConfig = {
    version: "0.1.0",
    sourceVersion: "capture-test",
    deploymentVersion: null,
    timezone: "Australia/Melbourne",
    currentToken: "secret",
    previousToken: undefined,
  };
  const app = await createJarvisHttpApp({
    config,
    credentialsRuntime: captureCredentials({
      serviceToken: "secret",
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
    persistence: persistence(),
    providerName: "json",
    logger: false,
    toolActionService: options.service === undefined ? new Actions() : options.service,
    voiceWriteTarget: target(options.revision === undefined ? 2 : options.revision),
  });
  openApps.push(app);
  return app;
}

describe("POST /api/v1/capture/proposals", () => {
  it("stages a proposal and returns 201", async () => {
    const service = new Actions();
    const app = await open({ service });
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/capture/proposals",
      headers: { authorization: "Bearer secret" },
      payload: TASK,
    });
    assert.equal(response.statusCode, 201);
    const body = response.json() as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), ["projectId", "replayed", "state", "toolActionId"]);
    assert.equal(body.state, "proposed");
    assert.equal(body.replayed, false);
    assert.equal(service.stageCalls, 1);
  });

  it("refuses a request without the service token", async () => {
    const service = new Actions();
    const app = await open({ service });
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/capture/proposals",
      payload: TASK,
    });
    assert.equal(response.statusCode, 401);
    assert.equal(service.stageCalls, 0);
  });

  it("refuses an invalid body with 422", async () => {
    const service = new Actions();
    const app = await open({ service });
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/capture/proposals",
      headers: { authorization: "Bearer secret" },
      payload: { ...TASK, kind: "delete" },
    });
    assert.equal(response.statusCode, 422);
    assert.equal(service.stageCalls, 0);
  });

  it("answers 503 when tool actions are not configured", async () => {
    const app = await open({ service: null });
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/capture/proposals",
      headers: { authorization: "Bearer secret" },
      payload: TASK,
    });
    assert.equal(response.statusCode, 503);
  });

  it("answers 503 with the reason when the capture project is not commissioned", async () => {
    const service = new Actions();
    const app = await open({ service, revision: null });
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/capture/proposals",
      headers: { authorization: "Bearer secret" },
      payload: TASK,
    });
    assert.equal(response.statusCode, 503);
    assert.match(response.body, /not commissioned/);
    assert.equal(service.stageCalls, 0);
  });
});
