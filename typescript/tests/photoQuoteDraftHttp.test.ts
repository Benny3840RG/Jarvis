import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import type { NestFastifyApplication } from "@nestjs/platform-fastify";

import { createJarvisHttpApp } from "../src/http/app.js";
import type { HttpAppConfig } from "../src/http/config.js";
import type { PersistenceProvider } from "../src/persistence/persistence.js";
import type { PhotoQuoteAnalyzer, PhotoQuoteResult } from "../src/quotes/photoQuoteAnalyzer.js";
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

async function makeApp(photoQuoteAnalyzer: PhotoQuoteAnalyzer | null) {
  const app = await createJarvisHttpApp({
    persistence: forbiddenPersistence(),
    providerName: "json",
    config: CONFIG,
    logger: false,
    photoQuoteAnalyzer,
  });
  openApps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const body = { photos: [{ mediaType: "image/jpeg", data: jpeg }], notes: "Front path" };

describe("POST /api/v1/quotes/photo-drafts", () => {
  it("requires authentication and never calls the analyzer without it", async () => {
    const seen: PhotoQuoteDraftRequest[] = [];
    const app = await makeApp(analyzer(drafted, seen));
    const response = await app.inject({ method: "POST", url: URL, payload: body });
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
