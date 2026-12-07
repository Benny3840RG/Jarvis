import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import type { NestFastifyApplication } from "@nestjs/platform-fastify";

import { createJarvisHttpApp } from "../src/http/app.js";
import type { HttpAppConfig } from "../src/http/config.js";
import type { PersistenceProvider } from "../src/persistence/persistence.js";
import type { PhotoQuoteAnalyzer, PhotoQuoteResult } from "../src/quotes/photoQuoteAnalyzer.js";
import { captureCredentials } from "../src/settings/credentialsStatus.js";
import {
  MEASUREMENT_CHECKLIST,
  type PhotoQuoteDraftRequest,
} from "../src/quotes/photoQuoteDraft.js";

const CONFIG: HttpAppConfig = {
  version: "0.1.0",
  sourceVersion: "photo-quote-http-test",
  deploymentVersion: null,
  timezone: "Australia/Melbourne",
  currentToken: "current-secret",
};
const AUTH = { authorization: "Bearer current-secret" };
const URL = "/api/v1/quotes/photo-drafts";
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString("base64");
const openApps: NestFastifyApplication[] = [];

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

const drafted: PhotoQuoteResult = {
  status: "drafted",
  draft: {
    status: "draft-needs-site-measurements",
    notice: "Scope suggestions only.",
    photoCount: 1,
    photoSummaries: [{ photo: 1, description: "Front path." }],
    observations: [],
    suggestedScope: ["Relay the front path."],
    questionsForClient: [],
    photoLimitations: [],
    measurementsRequired: MEASUREMENT_CHECKLIST,
  },
};

function analyzer(
  result: PhotoQuoteResult,
  seen: PhotoQuoteDraftRequest[] = [],
): PhotoQuoteAnalyzer {
  return {
    async analyze(request) {
      seen.push(request);
      return result;
    },
  };
}

async function makeApp(
  photoQuoteAnalyzer: PhotoQuoteAnalyzer | null,
  httpHost?: string,
  tailnetOwnerLogins: ReadonlySet<string> | null = null,
) {
  const app = await createJarvisHttpApp({
    tailnetOwnerLogins,
    persistence: forbiddenPersistence(),
    providerName: "json",
    config: CONFIG,
    logger: false,
    photoQuoteAnalyzer,
    ...(httpHost === undefined
      ? {}
      : {
          credentialsRuntime: captureCredentials({
            serviceToken: "current-secret",
            httpHost,
            httpPort: 3000,
            mcpHost: "127.0.0.1",
            mcpPort: 8787,
            remoteGatewayEnabled: false,
            tlsTerminated: false,
            oidcConfigured: false,
            originsConfigured: false,
            persistenceProvider: "json",
          }),
        }),
  });
  openApps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const body = { photos: [{ mediaType: "image/jpeg", data: jpeg }], notes: "Front path" };

describe("POST /api/v1/quotes/photo-drafts", () => {
  it("requires authentication from another website and never calls the analyzer", async () => {
    const seen: PhotoQuoteDraftRequest[] = [];
    const app = await makeApp(analyzer(drafted, seen));
    const response = await app.inject({
      method: "POST",
      url: URL,
      payload: body,
      headers: { "sec-fetch-site": "cross-site" },
    });
    assert.equal(response.statusCode, 401);
    assert.equal(seen.length, 0);
  });

  it("returns the draft with the on-site measurement checklist", async () => {
    const seen: PhotoQuoteDraftRequest[] = [];
    const app = await makeApp(analyzer(drafted, seen));
    const response = await app.inject({ method: "POST", url: URL, payload: body, headers: AUTH });
    assert.equal(response.statusCode, 200);
    const json = response.json() as { data: { status: string; measurementsRequired: unknown[] } };
    assert.equal(json.data.status, "draft-needs-site-measurements");
    assert.equal(json.data.measurementsRequired.length, MEASUREMENT_CHECKLIST.length);
    assert.equal(seen[0]?.notes, "Front path");
  });

  it("rejects an invalid body with 422 before the analyzer runs", async () => {
    const seen: PhotoQuoteDraftRequest[] = [];
    const app = await makeApp(analyzer(drafted, seen));
    const response = await app.inject({
      method: "POST",
      url: URL,
      payload: { photos: [{ mediaType: "image/gif", data: jpeg }] },
      headers: AUTH,
    });
    assert.equal(response.statusCode, 422);
    assert.equal(seen.length, 0);
  });

  it("fails closed with 503 when the vision provider is not configured", async () => {
    const app = await makeApp(null);
    const response = await app.inject({ method: "POST", url: URL, payload: body, headers: AUTH });
    assert.equal(response.statusCode, 503);
  });

  it("returns 503 with the reason when the analysis is unavailable", async () => {
    const app = await makeApp(analyzer({ status: "unavailable", reason: "invalid-output" }));
    const response = await app.inject({ method: "POST", url: URL, payload: body, headers: AUTH });
    assert.equal(response.statusCode, 503);
    assert.match(response.json<{ type: string }>().type, /photo-quote-invalid-output/);
  });
});

// The browser HUD's DRAFT SCOPE button (#949) posts without a token, like its
// other buttons. Only the same-origin page on a loopback bind gets that.
describe("POST /api/v1/quotes/photo-drafts from the browser HUD", () => {
  it("drafts without a token for the same-origin HUD on a loopback bind", async () => {
    const seen: PhotoQuoteDraftRequest[] = [];
    const app = await makeApp(analyzer(drafted, seen), "127.0.0.1");
    const response = await app.inject({
      method: "POST",
      url: URL,
      payload: body,
      headers: { "sec-fetch-site": "same-origin" },
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(seen.length, 1);
  });

  it("still needs the token from another website or off loopback", async () => {
    const seen: PhotoQuoteDraftRequest[] = [];
    const local = await makeApp(analyzer(drafted, seen), "127.0.0.1");
    const crossSite = await local.inject({
      method: "POST",
      url: URL,
      payload: body,
      headers: { "sec-fetch-site": "cross-site" },
    });
    assert.equal(crossSite.statusCode, 401);
    const remote = await makeApp(analyzer(drafted, seen), "0.0.0.0");
    const offLoopback = await remote.inject({ method: "POST", url: URL, payload: body });
    assert.equal(offLoopback.statusCode, 401);
    assert.equal(seen.length, 0);
  });
});

// The phone on site reaches the Lenovo's HUD through Tailscale Serve
// (docs/deployment.md). Headers as Serve sends them (tests/hudLoopback.test.ts).
describe("POST /api/v1/quotes/photo-drafts from a phone through Tailscale Serve", () => {
  const viaServe = {
    host: "jarvis-host.example.ts.net:9443",
    origin: "https://jarvis-host.example.ts.net:9443",
    "sec-fetch-site": "same-origin",
    "x-forwarded-for": "100.64.0.7",
    "x-forwarded-host": "jarvis-host.example.ts.net:9443",
    "x-forwarded-proto": "https",
    "tailscale-headers-info": "https://tailscale.com/s/serve-headers",
  };

  it("drafts for the signed-in owner", async () => {
    const seen: PhotoQuoteDraftRequest[] = [];
    const app = await makeApp(analyzer(drafted, seen), "127.0.0.1", new Set(["owner@github"]));
    const response = await app.inject({
      method: "POST",
      url: URL,
      payload: body,
      headers: { ...viaServe, "tailscale-user-login": "Owner@github" },
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(seen.length, 1);
  });

  it("refuses anyone else, and anonymous (Funnel) traffic, before the analyzer runs", async () => {
    const seen: PhotoQuoteDraftRequest[] = [];
    const app = await makeApp(analyzer(drafted, seen), "127.0.0.1", new Set(["owner@github"]));
    for (const headers of [viaServe, { ...viaServe, "tailscale-user-login": "guest@github" }]) {
      const response = await app.inject({ method: "POST", url: URL, payload: body, headers });
      assert.equal(response.statusCode, 403);
    }
    assert.equal(seen.length, 0);
  });
});
