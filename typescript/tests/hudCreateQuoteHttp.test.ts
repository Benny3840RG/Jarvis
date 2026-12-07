import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import type { NestFastifyApplication } from "@nestjs/platform-fastify";

import { InMemoryClientStore } from "../src/clients/inMemoryClientStore.js";
import { createJarvisHttpApp } from "../src/http/app.js";
import type { HttpAppConfig } from "../src/http/config.js";
import type { PersistenceProvider } from "../src/persistence/persistence.js";
import type { CreateQuoteInput, QuoteRepository } from "../src/quotes/quoteRepository.js";
import { captureCredentials } from "../src/settings/credentialsStatus.js";

// The browser HUD's create-quote form (owner request, 7 Dec 2026, #949): it
// picks or adds a client and saves a draft quote without a token, like the
// HUD's other buttons. Only the same-origin page on a loopback bind gets that.

const TOKEN = "hud-create-quote-token-value";
const SAME_ORIGIN = { "sec-fetch-site": "same-origin" };
const openApps: NestFastifyApplication[] = [];

const CONFIG: HttpAppConfig = {
  version: "0.1.0",
  sourceVersion: "hud-create-quote-test",
  deploymentVersion: null,
  timezone: "Australia/Melbourne",
  currentToken: TOKEN,
};

function forbiddenPersistence(): PersistenceProvider {
  const forbidden = (): never => {
    throw new Error("must not be reached");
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

function recordingRepository(seen: CreateQuoteInput[]): QuoteRepository {
  return {
    async createQuote(input: CreateQuoteInput) {
      seen.push(input);
      return {
        aggregate: {
          quoteId: "quote-1",
          ownerId: "owner-1",
          clientId: input.clientId,
          number: input.number,
          currentRevision: 1,
          currentRevisionId: "revision-1",
          aggregateVersion: 0,
          commercialStatus: "open",
          createdAt: 1,
          updatedAt: 1,
        },
        revision: {
          revisionId: "revision-1",
          ownerId: "owner-1",
          quoteId: "quote-1",
          revision: 1,
          revisionVersion: 0,
          status: "draft",
          lineItems: input.lineItems,
          subtotal: 1000,
          tax: 100,
          total: 1100,
          currency: "AUD",
          termsIncluded: input.termsIncluded,
          createdAt: 1,
          updatedAt: 1,
        },
      };
    },
  } as unknown as QuoteRepository;
}

async function open(host: string, seen: CreateQuoteInput[] = []) {
  const clientStore = new InMemoryClientStore();
  const client = await clientStore.add({ name: "Chelsea Heights Client" });
  const app = await createJarvisHttpApp({
    config: CONFIG,
    persistence: forbiddenPersistence(),
    providerName: "json",
    logger: false,
    clientStore,
    quoteRepository: recordingRepository(seen),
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
  openApps.push(app);
  return { app, clientId: client.id };
}

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

function quoteBody(clientId: string) {
  return {
    clientId,
    number: "BT-2026-1207-A",
    lineItems: [{ description: "Supply and lay pavers", quantity: 52.9, unitPrice: 120 }],
    taxRate: 0.1,
    termsIncluded: true,
  };
}

describe("browser HUD create-quote form", () => {
  it("lists and adds clients and saves a draft quote without a token", async () => {
    const seen: CreateQuoteInput[] = [];
    const { app, clientId } = await open("127.0.0.1", seen);
    const list = await app.inject({ method: "GET", url: "/api/v1/clients", headers: SAME_ORIGIN });
    assert.equal(list.statusCode, 200, list.body);
    assert.equal(list.json<{ count: number }>().count, 1);
    const added = await app.inject({
      method: "POST",
      url: "/api/v1/clients",
      headers: SAME_ORIGIN,
      payload: { name: "New Client" },
    });
    assert.equal(added.statusCode, 201, added.body);
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/quotes",
      headers: SAME_ORIGIN,
      payload: quoteBody(clientId),
    });
    assert.equal(created.statusCode, 201, created.body);
    assert.equal(seen[0]?.number, "BT-2026-1207-A");
  });

  it("still needs the token from another website or off loopback", async () => {
    const seen: CreateQuoteInput[] = [];
    const local = await open("127.0.0.1", seen);
    const remote = await open("0.0.0.0", seen);
    for (const [target, headers] of [
      [local, { "sec-fetch-site": "cross-site" }],
      [remote, {}],
    ] as const) {
      for (const [method, url, payload] of [
        ["GET", "/api/v1/clients", undefined],
        ["POST", "/api/v1/clients", { name: "Injected" }],
        ["POST", "/api/v1/quotes", quoteBody(target.clientId)],
      ] as const) {
        const response = await target.app.inject({ method, url, headers, payload });
        assert.equal(response.statusCode, 401, `${method} ${url}`);
      }
    }
    assert.equal(seen.length, 0);
  });

  it("does not open client edits or deletes to the HUD", async () => {
    const { app, clientId } = await open("127.0.0.1");
    for (const [method, payload] of [
      ["PATCH", { name: "Renamed" }],
      ["DELETE", undefined],
    ] as const) {
      const response = await app.inject({
        method,
        url: `/api/v1/clients/${clientId}`,
        headers: SAME_ORIGIN,
        payload,
      });
      assert.equal(response.statusCode, 401, method);
    }
  });
});
