import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";

import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import Ajv2020 from "ajv/dist/2020.js";

import { createJarvisHttpApp } from "../src/http/app.js";
import type { HttpAppConfig } from "../src/http/config.js";
import type { PersistenceProvider } from "../src/persistence/persistence.js";
import type { Project } from "../src/projects/project.js";
import type { QuoteRepository } from "../src/quotes/quoteRepository.js";
import { captureCredentials } from "../src/settings/credentialsStatus.js";
import { InMemoryWorkbenchStore } from "../src/workbench/workbenchStore.js";
import { approved, FakeQuotes } from "./support/fakeQuoteRegister.js";

// The Job draft card's Make quote revision button (owner decision, 15 Dec 2026).
// Synthetic records only.

const TOKEN = "workbench-promote-token-value-0001";
const SAME_ORIGIN = { "sec-fetch-site": "same-origin" };
const CONFIG: HttpAppConfig = {
  version: "0.1.0",
  sourceVersion: "workbench-promote-test",
  deploymentVersion: null,
  timezone: "Australia/Melbourne",
  currentToken: TOKEN,
};

const DECK: Project = {
  id: "p-deck",
  clientId: "c1",
  title: "Testerson back deck",
  status: "active",
  createdAt: 1,
  updatedAt: 1,
};

function persistence(): PersistenceProvider {
  const empty = () => Promise.resolve([]);
  const forbidden = (): never => {
    throw new Error("must not be reached");
  };
  return {
    loadState: forbidden,
    saveState: forbidden,
    listTasks: empty,
    addTask: forbidden,
    updateTask: forbidden,
    completeTask: forbidden,
    removeTask: forbidden,
    listReminders: empty,
    addReminder: forbidden,
    updateReminder: forbidden,
    removeReminder: forbidden,
  };
}

const open: NestFastifyApplication[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((app) => app.close()));
});

async function makeApp(quotes: FakeQuotes, host = "127.0.0.1") {
  const app = await createJarvisHttpApp({
    config: CONFIG,
    persistence: persistence(),
    providerName: "json",
    logger: false,
    quoteRepository: quotes as unknown as QuoteRepository,
    projectStore: {
      list: async () => [DECK],
      get: async () => DECK,
      add: () => Promise.reject(new Error("no")),
      update: () => Promise.reject(new Error("no")),
      remove: () => Promise.reject(new Error("no")),
    },
    workbenchStore: new InMemoryWorkbenchStore(),
    credentialsRuntime: captureCredentials({
      serviceToken: TOKEN,
      httpHost: host,
      httpPort: 3000,
      mcpHost: "127.0.0.1",
      mcpPort: 8787,
      remoteGatewayEnabled: false,
      tlsTerminated: false,
      oidcConfigured: false,
      originsConfigured: false,
      persistenceProvider: "json",
    }),
  });
  open.push(app);
  return app;
}

async function say(app: NestFastifyApplication, sessionId: string, transcript: string) {
  const response = await app.inject({
    method: "POST",
    url: `/api/v1/voice/sessions/${sessionId}/utterances`,
    headers: SAME_ORIGIN,
    payload: { transcript, isFinal: true },
  });
  assert.equal(response.statusCode, 200, response.body);
  return (response.json() as { dispatch: { reply?: string } }).dispatch.reply ?? "";
}

function schema(name: string) {
  const document = JSON.parse(
    readFileSync(new URL("../openapi/jarvis.openapi.json", import.meta.url), "utf8"),
  );
  return new Ajv2020.default({ strict: false }).compile({
    ...document.components.schemas[name],
    components: document.components,
  });
}

type View = {
  data: {
    draft: {
      id: string;
      version: number;
      promotion: { status: string; summary?: string; reason?: string };
    };
  };
};

describe("Make quote revision from the Job draft card", () => {
  it("previews, creates once, refuses a stale tap and never by voice", async () => {
    const quotes = new FakeQuotes(approved());
    const app = await makeApp(quotes);
    const session = await app.inject({
      method: "POST",
      url: "/api/v1/voice/sessions",
      headers: SAME_ORIGIN,
      payload: { profile: "client" },
    });
    const sessionId = session.json().sessionId as string;
    assert.match(
      await say(app, sessionId, "Nolan, what did we settle on for that deck?"),
      /BTQ-0001 revision 2/,
    );
    await say(
      app,
      sessionId,
      "Nolan, make the screen vertical, last bay only. Allow six hours at a hundred an hour.",
    );

    // Voice explains and points at the button; it changes nothing.
    const asked = await say(app, sessionId, "Nolan, turn that into a quote revision");
    assert.match(asked, /tap Make quote revision on the Job draft card/);
    assert.equal(quotes.forks, 0);

    const view = await app.inject({
      method: "GET",
      url: "/api/v1/workbench",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    const body = view.json() as View;
    assert.ok(
      schema("WorkbenchResponse")(body),
      JSON.stringify(schema("WorkbenchResponse").errors),
    );
    assert.equal(body.data.draft.promotion.status, "ready");
    assert.match(body.data.draft.promotion.summary ?? "", /revision 3 as a draft/);

    // Another website can't press the button.
    const crossSite = await app.inject({
      method: "POST",
      url: "/api/v1/workbench/quote-revision",
      headers: { "sec-fetch-site": "cross-site" },
      payload: { draftId: body.data.draft.id, draftVersion: body.data.draft.version },
    });
    assert.equal(crossSite.statusCode, 401);

    // A tap on an older version of the draft is refused.
    const stale = await app.inject({
      method: "POST",
      url: "/api/v1/workbench/quote-revision",
      headers: SAME_ORIGIN,
      payload: { draftId: body.data.draft.id, draftVersion: body.data.draft.version + 1 },
    });
    assert.equal(stale.json().data.status, "refused");
    assert.equal(quotes.forks, 0);

    const tap = { draftId: body.data.draft.id, draftVersion: body.data.draft.version };
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/workbench/quote-revision",
      headers: SAME_ORIGIN,
      payload: tap,
    });
    assert.equal(created.statusCode, 200, created.body);
    assert.ok(schema("WorkbenchQuoteRevisionResponse")(created.json()));
    assert.equal(created.json().data.status, "created");
    assert.equal(created.json().data.revision, 3);
    assert.match(created.json().data.reply, /Nothing was sent/);

    const again = await app.inject({
      method: "POST",
      url: "/api/v1/workbench/quote-revision",
      headers: SAME_ORIGIN,
      payload: tap,
    });
    assert.match(again.json().data.reply, /^Already done/);
    assert.equal(quotes.forks, 1);
    assert.equal(quotes.snapshot.revision.status, "draft");
    assert.equal(quotes.snapshot.revision.lineItems.length, 2);
  });

  it("needs the token off loopback", async () => {
    const app = await makeApp(new FakeQuotes(approved()), "10.0.0.5");
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/workbench/quote-revision",
      headers: SAME_ORIGIN,
      payload: { draftId: "d", draftVersion: 1 },
    });
    assert.equal(response.statusCode, 401);
  });

  it("rejects a malformed tap", async () => {
    const app = await makeApp(new FakeQuotes(approved()));
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/workbench/quote-revision",
      headers: SAME_ORIGIN,
      payload: { draftId: "d", draftVersion: 0, extra: true },
    });
    assert.equal(response.statusCode, 422);
  });
});
