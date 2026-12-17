import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";

import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import Ajv2020 from "ajv/dist/2020.js";

import { createJarvisHttpApp } from "../src/http/app.js";
import type { HttpAppConfig } from "../src/http/config.js";
import type { PersistenceProvider } from "../src/persistence/persistence.js";
import { InMemoryProjectStore } from "../src/projects/inMemoryProjectStore.js";
import { captureCredentials } from "../src/settings/credentialsStatus.js";
import { InMemoryWorkbenchStore } from "../src/workbench/workbenchStore.js";

const CONFIG: HttpAppConfig = {
  version: "0.1.0",
  sourceVersion: "workbench-http-test",
  deploymentVersion: null,
  timezone: "Australia/Melbourne",
  currentToken: "current-secret",
  previousToken: undefined,
};
const AUTH = { authorization: "Bearer current-secret" };

function persistence(): PersistenceProvider {
  const forbidden = (): never => {
    throw new Error("workbench HTTP tests must not write tasks or reminders");
  };
  return {
    loadState: forbidden,
    saveState: forbidden,
    listTasks: () => Promise.resolve([]),
    addTask: forbidden,
    updateTask: forbidden,
    completeTask: forbidden,
    removeTask: forbidden,
    listReminders: () => Promise.resolve([]),
    addReminder: forbidden,
    updateReminder: forbidden,
    removeReminder: forbidden,
  };
}

const open: NestFastifyApplication[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((app) => app.close()));
});

async function makeApp(): Promise<NestFastifyApplication> {
  const projectStore = new InMemoryProjectStore();
  await projectStore.add({ clientId: "c1", title: "Testerson back deck", status: "active" });
  const app = await createJarvisHttpApp({
    persistence: persistence(),
    providerName: "json",
    config: CONFIG,
    credentialsRuntime: captureCredentials({
      serviceToken: "current-secret",
      httpHost: "10.0.0.5",
      httpPort: 3000,
      mcpHost: "127.0.0.1",
      mcpPort: 8787,
      remoteGatewayEnabled: false,
      tlsTerminated: false,
      oidcConfigured: false,
      originsConfigured: false,
      persistenceProvider: "json",
    }),
    logger: false,
    projectStore,
    workbenchStore: new InMemoryWorkbenchStore(),
  });
  open.push(app);
  return app;
}

function validator(schema: string) {
  const document = JSON.parse(
    readFileSync(new URL("../openapi/jarvis.openapi.json", import.meta.url), "utf8"),
  );
  return new Ajv2020.default({ strict: false }).compile({
    ...document.components.schemas[schema],
    components: document.components,
  });
}

async function say(app: NestFastifyApplication, sessionId: string, transcript: string) {
  const response = await app.inject({
    method: "POST",
    url: `/api/v1/voice/sessions/${sessionId}/utterances`,
    headers: AUTH,
    payload: { transcript, isFinal: true },
  });
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as { dispatch: { decision: string; reply?: string } };
}

describe("job workbench over HTTP", () => {
  it("answers by voice, keeps the draft, and shows it on GET /api/v1/workbench", async () => {
    const app = await makeApp();
    const session = await app.inject({
      method: "POST",
      url: "/api/v1/voice/sessions",
      headers: AUTH,
      payload: { profile: "client" },
    });
    const sessionId = session.json().sessionId as string;
    const dispatchSchema = validator("VoiceDispatch");

    const recall = await say(app, sessionId, "Nolan, what did we settle on for that deck?");
    assert.equal(recall.dispatch.decision, "workbench");
    // No quote register is configured here: NOLAN says so rather than guessing.
    assert.match(recall.dispatch.reply ?? "", /can't read the quote register/);
    assert.ok(dispatchSchema(recall.dispatch), JSON.stringify(dispatchSchema.errors));

    const draft = await say(
      app,
      sessionId,
      "Nolan, make the screen vertical, last bay only. Allow eight hours at a hundred an hour. Leave materials open.",
    );
    assert.equal(draft.dispatch.decision, "workbench");
    assert.match(draft.dispatch.reply ?? "", /\$800/);
    assert.match(draft.dispatch.reply ?? "", /GST treatment isn't confirmed/);

    const fix = await say(app, sessionId, "Nolan, actually make that six. What changed?");
    assert.match(fix.dispatch.reply ?? "", /\$600, down \$200/);

    // Without the wake word nothing reaches the workbench.
    const unwoken = await say(app, sessionId, "allow ten hours at a hundred an hour");
    assert.notEqual(unwoken.dispatch.decision, "workbench");

    const view = await app.inject({ method: "GET", url: "/api/v1/workbench", headers: AUTH });
    assert.equal(view.statusCode, 200);
    const body = view.json() as {
      data: {
        draft: { labour: { amountCents: number }; version: number; sendable: boolean };
        context: { activeProjectTitle: string };
      };
    };
    assert.ok(validator("WorkbenchResponse")(body));
    assert.equal(body.data.draft.labour.amountCents, 60_000);
    assert.equal(body.data.draft.version, 2);
    assert.equal(body.data.draft.sendable, false);
    assert.equal(body.data.context.activeProjectTitle, "Testerson back deck");

    // Step 1 of the handover: a greeting before the wake word, then the brief.
    const morning = await say(app, sessionId, "Morning, Nolan. What actually needs me today?");
    assert.equal(morning.dispatch.decision, "answered");
    const brief = (morning.dispatch as { answer?: string }).answer ?? "";
    assert.match(brief, /Testerson back deck draft, still open: materials, GST treatment/);

    const anonymous = await app.inject({ method: "GET", url: "/api/v1/workbench" });
    assert.equal(anonymous.statusCode, 401);
  });
});
