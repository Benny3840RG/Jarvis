import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import type { NestFastifyApplication } from "@nestjs/platform-fastify";

type InjectMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

import { createJarvisHttpApp, type RegisteredRoute } from "../src/http/app.js";
import type { HttpAppConfig } from "../src/http/config.js";
import type { PersistenceProvider } from "../src/persistence/persistence.js";

const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

const CONFIG: HttpAppConfig = {
  version: "0.1.0",
  sourceVersion: "route-contract-test",
  deploymentVersion: null,
  timezone: "Australia/Melbourne",
  currentToken: "current-secret",
  previousToken: undefined,
};

// Operations the OpenAPI contract documents but the HTTP app deliberately does
// not serve: the backup operations are the `runBackup` CLI tool, and the
// conversations endpoint is not implemented over HTTP.
const DOCUMENTED_NOT_SERVED = new Set([
  "GET /api/v1/backups/export",
  "POST /api/v1/backups/verify",
  "POST /api/v1/backups/restore",
  "POST /api/v1/runtime/conversations",
]);

// Liveness is public. The credentials and danger pages are public only so a
// loopback operator can see fail-closed status when the service token is
// missing. Those pages show fingerprint chips or a danger boundary, never raw
// tokens or SHA-256 digests, and are not served off loopback. The JSON status
// API stays fingerprint-only.
const PUBLIC_OPERATIONS = new Set([
  "GET /healthz",
  "GET /settings/credentials",
  "GET /settings/danger",
  "GET /settings/limits",
  "GET /settings/persistence",
  "GET /hud",
  // NOLAN as a swarm (owner request, 26 Dec 2026): loopback only, same voice routes as /hud.
  "GET /nolan",
  // The HUD Home Screen icon (owner request, 5 Dec 2026): loopback only, no data.
  "GET /hud/icon.png",
  "GET /api/v1/hud/snapshot",
  // The HUD quote inspector's Accepted / Declined / Reopen (owner decision, 2 Dec 2026).
  "POST /api/v1/quotes/{quoteId}/commercial-outcome",
  "POST /api/v1/quotes/{quoteId}/commercial-outcome/reopen",
  // The HUD quote inspector's "Mark as sent" (owner decision, 2 Dec 2026): loopback same-origin only.
  "POST /api/v1/quotes/{quoteId}/revisions/{revision}/sent",
  "DELETE /api/v1/quotes/{quoteId}/revisions/{revision}/sent",
  // NOLAN's ElevenLabs voice for the HUD: loopback same-origin only, like the HUD buttons.
  "POST /api/v1/hud/speech",
  // What was said into the phone HUD, as text (owner request, 25 Dec 2026): same access as speech.
  "POST /api/v1/hud/transcribe",
  // The HUD's quote-from-photos DRAFT SCOPE button (owner request, 7 Dec 2026, #949): loopback same-origin only.
  "POST /api/v1/quotes/photo-drafts",
  // The HUD's create-quote form (owner request, 7 Dec 2026, #949): loopback same-origin only.
  "GET /api/v1/clients",
  "POST /api/v1/clients",
  "POST /api/v1/quotes",
  // Owner decision queue (#801): the page shell and the read-only queue are
  // loopback-public like the HUD snapshot. Recording a decision is not.
  "GET /settings/owner-decisions",
  "GET /api/v1/owner-decisions",
  // The Approvals page shell is loopback-public; the tool-action calls it
  // makes still need the service token, and approval the approval token.
  "GET /settings/approvals",
  // The reminder notification's OK button (owner decision, 17 Dec 2026,
  // Persistent Presence v1): the button must never carry a credential, so on a
  // loopback bind it is authorised by Tailscale Serve's identity like the HUD.
  // Off loopback it needs the service token (tests/reminderDeliveryHttp.test.ts).
  "POST /api/v1/reminder-deliveries/{deliveryId}/acknowledge",
  // Voice routes (#567) are loopback-public on a local-serve bind — the same
  // posture as the HUD snapshot, so the tokenless local HUD can drive them.
  // On a non-local bind they require the service token (covered in
  // tests/voiceHttp.test.ts: "requires authentication on a non-local bind").
  // This contract app runs on a loopback bind (serveLocalPage true).
  "GET /api/v1/voice/catalog",
  "POST /api/v1/voice/sessions",
  "DELETE /api/v1/voice/sessions/{sessionId}",
  "POST /api/v1/voice/sessions/{sessionId}/utterances",
  "POST /api/v1/voice/sessions/{sessionId}/profile",
  // The browser HUD's task and reminder buttons are loopback-public on the same
  // terms, for same-origin requests only (tests/hudLoopback.test.ts).
  "GET /api/v1/tasks",
  "POST /api/v1/tasks",
  "POST /api/v1/tasks/{taskId}/complete",
  "GET /api/v1/reminders",
  "POST /api/v1/reminders",
  "POST /api/v1/errands",
  "POST /api/v1/errands/{errandId}/complete",
  // Read-only routes behind the browser HUD's Settings and quote inspector (1 Dec 2026).
  "GET /api/v1/settings/general",
  "GET /api/v1/settings/persistence",
  "GET /api/v1/quotes/{quoteId}",
  // The HUD's Delete (task) and Dismiss (reminder) buttons (owner request, 1 Dec 2026).
  "DELETE /api/v1/tasks/{taskId}",
  "DELETE /api/v1/reminders/{reminderId}",
]);

function unusedPersistence(): PersistenceProvider {
  const forbidden = (): never => {
    throw new Error("persistence must not be reached in the route contract test");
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

async function makeAppWithRoutes(): Promise<{
  app: NestFastifyApplication;
  routes: RegisteredRoute[];
}> {
  const routes: RegisteredRoute[] = [];
  const app = await createJarvisHttpApp({
    persistence: unusedPersistence(),
    providerName: "json",
    config: CONFIG,
    logger: false,
    onRoute: (route) => routes.push(route),
  });
  return { app, routes };
}

/** Fastify `:param` form → OpenAPI `{param}` form; drops the auto-added HEAD twins. */
function servedOperations(routes: RegisteredRoute[]): Set<string> {
  const operations = new Set<string>();
  for (const route of routes) {
    const method = route.method.toUpperCase();
    if (!HTTP_METHODS.has(method)) continue; // skip auto HEAD/OPTIONS
    const url = route.url.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
    operations.add(`${method} ${url}`);
  }
  return operations;
}

function openApiOperations(): Set<string> {
  const raw = readFileSync(new URL("../openapi/jarvis.openapi.json", import.meta.url), "utf8");
  const document = JSON.parse(raw) as { paths: Record<string, Record<string, unknown>> };
  const operations = new Set<string>();
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of Object.keys(item)) {
      if (HTTP_METHODS.has(method.toUpperCase())) operations.add(`${method.toUpperCase()} ${path}`);
    }
  }
  return operations;
}

/** Fills path params with a placeholder so an unauthenticated probe reaches the guard. */
function concretePath(operation: string): string {
  const [, url] = operation.split(" ", 2);
  return url.replace(/\{[A-Za-z0-9_]+\}/g, "placeholder");
}

describe("HTTP route contract", () => {
  it("serves exactly the OpenAPI operations, minus the documented-not-served set", async () => {
    const { app, routes } = await makeAppWithRoutes();
    try {
      const served = servedOperations(routes);
      const documented = openApiOperations();

      const undocumented = [...served].filter((operation) => !documented.has(operation));
      assert.deepEqual(
        undocumented,
        [],
        `App serves routes absent from the OpenAPI contract: ${undocumented.join(", ")}`,
      );

      const missing = [...documented].filter(
        (operation) => !served.has(operation) && !DOCUMENTED_NOT_SERVED.has(operation),
      );
      assert.deepEqual(
        missing,
        [],
        `OpenAPI documents operations the app does not serve: ${missing.join(", ")}`,
      );

      // Guard against the allowlist silently masking a route that later gets served.
      const nowServed = [...DOCUMENTED_NOT_SERVED].filter((operation) => served.has(operation));
      assert.deepEqual(
        nowServed,
        [],
        `Allowlisted operations are now served and should be removed from the allowlist: ${nowServed.join(", ")}`,
      );
    } finally {
      await app.close();
    }
  });

  it("inventories every HTTP-only voice operation as REST-only app metadata", () => {
    const raw = readFileSync(new URL("../openapi/jarvis.openapi.json", import.meta.url), "utf8");
    const document = JSON.parse(raw) as {
      "x-chatgpt-app": { restOnlyOperationIds: string[] };
    };
    const restOnly = new Set(document["x-chatgpt-app"].restOnlyOperationIds);
    for (const operationId of [
      "listVoiceCatalog",
      "createVoiceSession",
      "endVoiceSession",
      "dispatchVoiceUtterance",
      "switchVoiceProfile",
    ]) {
      assert.equal(
        restOnly.has(operationId),
        true,
        `${operationId} must be inventoried as REST-only`,
      );
    }
  });

  it("documents voice authentication as token-or-local-loopback only", () => {
    const raw = readFileSync(new URL("../openapi/jarvis.openapi.json", import.meta.url), "utf8");
    const document = JSON.parse(raw) as {
      paths: Record<
        string,
        Record<
          string,
          {
            security?: Array<Record<string, string[]>>;
            "x-jarvis-auth"?: { mode: string; anonymousScope: string };
          }
        >
      >;
    };
    for (const [path, method] of [
      ["/api/v1/voice/catalog", "get"],
      ["/api/v1/voice/sessions", "post"],
      ["/api/v1/voice/sessions/{sessionId}", "delete"],
      ["/api/v1/voice/sessions/{sessionId}/utterances", "post"],
      ["/api/v1/voice/sessions/{sessionId}/profile", "post"],
      // The browser HUD's task and reminder buttons (owner decision, 24 Nov 2026).
      ["/api/v1/tasks", "get"],
      ["/api/v1/tasks", "post"],
      ["/api/v1/tasks/{taskId}/complete", "post"],
      ["/api/v1/reminders", "get"],
      ["/api/v1/reminders", "post"],
      // The reminder notification's OK button (owner decision, 17 Dec 2026).
      ["/api/v1/reminder-deliveries/{deliveryId}/acknowledge", "post"],
      // Read-only routes behind the browser HUD's Settings and quote inspector.
      ["/api/v1/settings/general", "get"],
      ["/api/v1/settings/persistence", "get"],
      ["/api/v1/quotes/{quoteId}", "get"],
      ["/api/v1/tasks/{taskId}", "delete"],
      ["/api/v1/reminders/{reminderId}", "delete"],
      // NOLAN's ElevenLabs voice for the HUD (owner request, 2 Dec 2026).
      ["/api/v1/hud/speech", "post"],
      // The phone HUD's recorded sentence, as text (owner request, 25 Dec 2026).
      ["/api/v1/hud/transcribe", "post"],
      // The HUD quote inspector's "Mark as sent" (owner decision, 2 Dec 2026).
      ["/api/v1/quotes/{quoteId}/revisions/{revision}/sent", "post"],
      ["/api/v1/quotes/{quoteId}/revisions/{revision}/sent", "delete"],
      ["/api/v1/quotes/{quoteId}/commercial-outcome", "post"],
      ["/api/v1/quotes/{quoteId}/commercial-outcome/reopen", "post"],
      // The browser HUD's quote-from-photos DRAFT SCOPE button (owner request, 7 Dec 2026, #949).
      ["/api/v1/quotes/photo-drafts", "post"],
      // The browser HUD's create-quote form (owner request, 7 Dec 2026, #949).
      ["/api/v1/clients", "get"],
      ["/api/v1/clients", "post"],
      ["/api/v1/quotes", "post"],
    ] as const) {
      const operation = document.paths[path]?.[method];
      assert.ok(operation, `${method.toUpperCase()} ${path} must exist`);
      // The loopback exception lives only in x-jarvis-auth: standard tools and
      // gateways must read these operations as token-protected (owner decision,
      // 7 Dec 2026, option A).
      assert.deepEqual(operation.security, [{ serviceToken: [] }]);
      assert.deepEqual(operation["x-jarvis-auth"], {
        mode: "service-token-or-local-loopback",
        anonymousScope: "local-serve-loopback-only",
      });
    }
  });

  it("never declares anonymous security alongside the service token", () => {
    const raw = readFileSync(new URL("../openapi/jarvis.openapi.json", import.meta.url), "utf8");
    const document = JSON.parse(raw) as {
      paths: Record<string, Record<string, { security?: Array<Record<string, string[]>> }>>;
    };
    const anonymousAlternatives: string[] = [];
    for (const [path, item] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(item)) {
        const security = operation.security;
        if (!security || security.length < 2) continue;
        if (security.some((requirement) => Object.keys(requirement).length === 0)) {
          anonymousAlternatives.push(`${method.toUpperCase()} ${path}`);
        }
      }
    }
    assert.deepEqual(anonymousAlternatives, []);
  });

  it("guards every served operation except liveness and the loopback settings pages", async () => {
    const { app, routes } = await makeAppWithRoutes();
    try {
      for (const operation of servedOperations(routes)) {
        const [method] = operation.split(" ", 1);
        const response = await app.inject({
          method: method as InjectMethod,
          url: concretePath(operation),
        });
        if (PUBLIC_OPERATIONS.has(operation)) {
          assert.notEqual(
            response.statusCode,
            401,
            `${operation} should be public but rejected an unauthenticated request.`,
          );
          assert.equal(response.body.includes("current-secret"), false);
        } else {
          assert.equal(
            response.statusCode,
            401,
            `${operation} served an unauthenticated request instead of rejecting it.`,
          );
        }
      }
    } finally {
      await app.close();
    }
  });
});
