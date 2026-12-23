import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import type { NestFastifyApplication } from "@nestjs/platform-fastify";

import { createJarvisHttpApp } from "../src/http/app.js";
import type { HttpAppConfig } from "../src/http/config.js";
import { captureCredentials } from "../src/settings/credentialsStatus.js";
import { JSONPersistence } from "../src/persistence/jsonPersistence.js";
import type { PersistenceProvider } from "../src/persistence/types.js";
import {
  InMemoryReminderDeliveryStore,
  type ReminderDeliveryStore,
} from "../src/reminders/reminderDeliveryStore.js";
import { sampleDeliveryRecord } from "./support/reminderDeliveryStoreConformance.js";

const CONFIG: HttpAppConfig = {
  version: "0.1.0",
  sourceVersion: "reminder-delivery-http-test",
  deploymentVersion: null,
  timezone: "Australia/Melbourne",
  currentToken: "current-secret",
  previousToken: "previous-secret",
};
const AUTH = { authorization: "Bearer current-secret" };

const openApps: NestFastifyApplication[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

async function tempFile(name: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jarvis-delivery-http-"));
  dirs.push(dir);
  return path.join(dir, name);
}

async function makeApp(
  persistence: PersistenceProvider,
  reminderDeliveryStore: ReminderDeliveryStore | null = new InMemoryReminderDeliveryStore(),
) {
  const app = await createJarvisHttpApp({
    persistence,
    providerName: "json",
    config: CONFIG,
    reminderDeliveryStore,
    logger: false,
  });
  openApps.push(app);
  return app;
}

describe("reminder creation with priority and delivery mechanism", () => {
  it("accepts the choices at creation and reports defaults on every reminder", async () => {
    const app = await makeApp(new JSONPersistence(await tempFile("state.json")));
    const important = await app.inject({
      method: "POST",
      url: "/api/v1/reminders",
      headers: { ...AUTH, "idempotency-key": "shortcut-0001" },
      payload: { title: "Pilot test", priority: "important", deliveryMechanism: "apple-reminders" },
    });
    assert.equal(important.statusCode, 201);
    assert.equal(important.json().data.priority, "important");
    assert.equal(important.json().data.deliveryMechanism, "apple-reminders");

    const plain = await app.inject({
      method: "POST",
      url: "/api/v1/reminders",
      headers: { ...AUTH, "idempotency-key": "shortcut-0002" },
      payload: { title: "Plain" },
    });
    assert.equal(plain.json().data.priority, "normal");
    assert.equal(plain.json().data.deliveryMechanism, "server");
  });

  it("rejects an unknown priority or mechanism, and never switches the mechanism later", async () => {
    const app = await makeApp(new JSONPersistence(await tempFile("state.json")));
    for (const payload of [
      { title: "x", priority: "urgent" },
      { title: "x", deliveryMechanism: "sms" },
    ]) {
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/reminders",
        headers: { ...AUTH, "idempotency-key": `bad-${JSON.stringify(payload).length}` },
        payload,
      });
      assert.equal(response.statusCode, 422);
    }
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/reminders",
      headers: { ...AUTH, "idempotency-key": "switch-0001" },
      payload: { title: "Phone only", deliveryMechanism: "apple-reminders" },
    });
    const id = created.json().data.id as string;
    const switched = await app.inject({
      method: "PATCH",
      url: `/api/v1/reminders/${id}`,
      headers: AUTH,
      payload: { deliveryMechanism: "server" },
    });
    assert.equal(switched.statusCode, 422);
  });

  it("returns the same reminder for a retried create even after a restart (JSON)", async () => {
    const file = await tempFile("state.json");
    const payload = { title: "Bins out", priority: "important" };
    const headers = { ...AUTH, "idempotency-key": "shortcut-retry-0001" };
    const first = await (
      await makeApp(new JSONPersistence(file))
    ).inject({ method: "POST", url: "/api/v1/reminders", headers, payload });
    // A new process: the controller's in-memory cache is gone.
    const restarted = await makeApp(new JSONPersistence(file));
    const again = await restarted.inject({
      method: "POST",
      url: "/api/v1/reminders",
      headers,
      payload,
    });
    assert.equal(again.statusCode, 201);
    assert.equal(again.json().data.id, first.json().data.id);
    assert.equal((await new JSONPersistence(file).listReminders()).length, 1);

    const conflict = await restarted.inject({
      method: "POST",
      url: "/api/v1/reminders",
      headers,
      payload: { title: "Something else" },
    });
    assert.equal(conflict.statusCode, 409);

    // Concurrent duplicates in one process also make one reminder.
    const concurrentHeaders = { ...AUTH, "idempotency-key": "shortcut-concurrent-01" };
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        restarted.inject({
          method: "POST",
          url: "/api/v1/reminders",
          headers: concurrentHeaders,
          payload,
        }),
      ),
    );
    assert.equal(new Set(results.map((r) => r.json().data.id)).size, 1);
    assert.equal((await new JSONPersistence(file).listReminders()).length, 2);
  });
});

describe("POST /api/v1/reminder-deliveries/:deliveryId/acknowledge", () => {
  it("records the OK and answers with delivery state only", async () => {
    const store = new InMemoryReminderDeliveryStore();
    await store.put(
      sampleDeliveryRecord({
        deliveryId: "0f4c2a9e-1111",
        status: "sent",
        ackState: "pending",
        sends: 1,
      }),
      0,
    );
    const app = await makeApp(new JSONPersistence(await tempFile("state.json")), store);
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/reminder-deliveries/0f4c2a9e-1111/acknowledge",
      headers: AUTH,
    });
    assert.equal(response.statusCode, 200);
    const data = response.json().data;
    assert.equal(data.deliveryId, "0f4c2a9e-1111");
    assert.equal(data.ackState, "acknowledged");
    assert.equal(data.status, "sent");
    assert.deepEqual(Object.keys(data).sort(), [
      "ackState",
      "acknowledgedAt",
      "deliveryId",
      "status",
    ]);
    const again = await app.inject({
      method: "POST",
      url: "/api/v1/reminder-deliveries/0f4c2a9e-1111/acknowledge",
      headers: AUTH,
    });
    assert.equal(again.json().data.acknowledgedAt, data.acknowledgedAt, "idempotent");
  });

  it("answers 404 for an unknown id, 422 for a malformed one and 503 without a store", async () => {
    const app = await makeApp(new JSONPersistence(await tempFile("state.json")));
    const missing = await app.inject({
      method: "POST",
      url: "/api/v1/reminder-deliveries/no-such-id/acknowledge",
      headers: AUTH,
    });
    assert.equal(missing.statusCode, 404);
    const malformed = await app.inject({
      method: "POST",
      url: "/api/v1/reminder-deliveries/bad.id%21/acknowledge",
      headers: AUTH,
    });
    assert.equal(malformed.statusCode, 422);

    const off = await makeApp(new JSONPersistence(await tempFile("state.json")), null);
    const unavailable = await off.inject({
      method: "POST",
      url: "/api/v1/reminder-deliveries/abc/acknowledge",
      headers: AUTH,
    });
    assert.equal(unavailable.statusCode, 503);
  });

  it("still requires authentication off a loopback bind, and from another site", async () => {
    const remote = await createJarvisHttpApp({
      persistence: new JSONPersistence(await tempFile("state.json")),
      providerName: "json",
      config: CONFIG,
      reminderDeliveryStore: new InMemoryReminderDeliveryStore(),
      credentialsRuntime: captureCredentials({
        serviceToken: "current-secret",
        httpHost: "0.0.0.0",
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
    });
    openApps.push(remote);
    const anonymous = await remote.inject({
      method: "POST",
      url: "/api/v1/reminder-deliveries/abc/acknowledge",
    });
    assert.equal(anonymous.statusCode, 401);

    const loopback = await makeApp(new JSONPersistence(await tempFile("state.json")));
    const crossSite = await loopback.inject({
      method: "POST",
      url: "/api/v1/reminder-deliveries/abc/acknowledge",
      headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    });
    assert.equal(crossSite.statusCode, 401);
  });
});
