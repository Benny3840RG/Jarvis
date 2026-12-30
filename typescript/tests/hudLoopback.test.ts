import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import type { NestFastifyApplication } from "@nestjs/platform-fastify";

import type { ToolActionService } from "../src/actions/toolActions.js";
import { InMemoryErrandStore } from "../src/errands/inMemoryErrandStore.js";
import { createJarvisHttpApp } from "../src/http/app.js";
import type { HttpAppConfig } from "../src/http/config.js";
import type {
  AssistantState,
  PersistenceProvider,
  Reminder,
  ReminderDue,
  ReminderUpdate,
  Task,
} from "../src/persistence/persistence.js";
import { captureCredentials, type CredentialsRuntime } from "../src/settings/credentialsStatus.js";

const openApps: NestFastifyApplication[] = [];
const SERVICE_TOKEN = "hud-service-token-value";

function persistence(): PersistenceProvider {
  const tasks: Task[] = [
    { id: "task-1", title: "Clear the deck", category: "personal", completed: false, createdAt: 1 },
  ];
  return {
    async loadState(): Promise<AssistantState> {
      return {};
    },
    async saveState(): Promise<void> {},
    async listTasks(): Promise<Task[]> {
      return tasks;
    },
    async addTask(title: string, category: string): Promise<Task> {
      return { id: "task-2", title, category, completed: false, createdAt: 2 };
    },
    async updateTask(): Promise<Task | null> {
      return null;
    },
    async completeTask(): Promise<Task | null> {
      return null;
    },
    async removeTask(): Promise<Task | null> {
      return null;
    },
    async listReminders(): Promise<Reminder[]> {
      return [];
    },
    async addReminder(title: string, _due?: ReminderDue): Promise<Reminder> {
      return { id: "reminder-1", title, createdAt: 1 };
    },
    async updateReminder(_id: string, _update: ReminderUpdate): Promise<Reminder | null> {
      return null;
    },
    async removeReminder(): Promise<Reminder | null> {
      return null;
    },
  };
}

function config(): HttpAppConfig {
  return {
    version: "0.1.0",
    sourceVersion: "hud-test",
    deploymentVersion: null,
    timezone: "Australia/Melbourne",
    currentToken: SERVICE_TOKEN,
  };
}

function credentials(host: string): CredentialsRuntime {
  return captureCredentials({
    serviceToken: SERVICE_TOKEN,
    httpHost: host,
    httpPort: 3000,
    mcpHost: "127.0.0.1",
    mcpPort: 8787,
    remoteGatewayEnabled: false,
    tlsTerminated: false,
    oidcConfigured: false,
    originsConfigured: false,
    persistenceProvider: "json",
  });
}

function persistenceWithIdentity(): PersistenceProvider {
  const task: Task = {
    id: "task-1",
    title: "Clear the deck",
    category: "personal",
    completed: false,
    createdAt: 1,
    projectId: "project-secret",
    directCreateIdempotencyKey: "idem-secret",
    directCreateFingerprint: "fp-secret",
    updatedAt: 9,
    revision: 4,
  };
  const reminder: Reminder = {
    id: "reminder-1",
    title: "Call the yard",
    dueRaw: "yesterday",
    dueAt: 1,
    dueTimezone: "Australia/Melbourne",
    createdAt: 1,
    projectId: "project-secret",
    directCreateIdempotencyKey: "reminder-idem-secret",
    directCreateFingerprint: "reminder-fp-secret",
    updatedAt: 8,
    revision: 3,
  };
  const base = persistence();
  return {
    ...base,
    async listTasks(): Promise<Task[]> {
      return [task];
    },
    async listReminders(): Promise<Reminder[]> {
      return [reminder];
    },
  };
}

async function open(
  host: string,
  store: PersistenceProvider = persistence(),
  toolActionService: ToolActionService | null = null,
  tailnetOwnerLogins: ReadonlySet<string> | null = null,
): Promise<NestFastifyApplication> {
  const app = await createJarvisHttpApp({
    config: config(),
    credentialsRuntime: credentials(host),
    persistence: store,
    providerName: "json",
    logger: false,
    toolActionService,
    tailnetOwnerLogins,
  });
  openApps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((item) => item.close()));
});

describe("loopback Console 02 HUD", () => {
  it("serves the HUD and a read-only snapshot on loopback without a token", async () => {
    const app = await open("127.0.0.1");
    const page = await app.inject({ method: "GET", url: "/hud" });
    assert.equal(page.statusCode, 200);
    assert.match(page.headers["content-type"] ?? "", /text\/html/);
    assert.match(String(page.headers["content-security-policy"]), /connect-src 'self'/);
    assert.match(String(page.headers["content-security-policy"]), /font-src data:/);
    assert.match(page.body, /CONSOLE 02/);
    assert.match(page.body, /NOLAN TOTALITY/);
    assert.doesNotMatch(page.body, new RegExp(SERVICE_TOKEN));
    assert.equal(page.headers["cache-control"], "no-store");

    const snapshot = await app.inject({
      method: "GET",
      url: "/api/v1/hud/snapshot",
      headers: { accept: "application/json" },
    });
    assert.equal(snapshot.statusCode, 200);
    const body = snapshot.json<{
      tasks: Array<{ title: string }>;
      counts: { activeTasks: number };
      credentials: { tokens: Array<{ fingerprint: string }> };
      activity: { status: string };
      liveWork: { status: string };
    }>();
    assert.equal(body.tasks[0]?.title, "Clear the deck");
    assert.equal(body.counts.activeTasks, 1);
    assert.equal(body.activity.status, "unavailable");
    assert.equal(body.liveWork.status, "unavailable");
    assert.equal(typeof body.credentials.tokens[0]?.fingerprint, "string");
    assert.doesNotMatch(snapshot.body, new RegExp(SERVICE_TOKEN));
    assert.doesNotMatch(snapshot.body, /serviceDigests/);
  });

  it("omits direct-create identity from the HUD snapshot and brief", async () => {
    const app = await open("127.0.0.1", persistenceWithIdentity());
    const snapshot = await app.inject({
      method: "GET",
      url: "/api/v1/hud/snapshot",
      headers: { accept: "application/json" },
    });
    assert.equal(snapshot.statusCode, 200);
    for (const secret of [
      "directCreateFingerprint",
      "directCreateIdempotencyKey",
      "fp-secret",
      "idem-secret",
      "reminder-fp-secret",
      "reminder-idem-secret",
      "project-secret",
    ]) {
      assert.equal(snapshot.body.includes(secret), false, secret);
    }
    const body = snapshot.json<{
      tasks: Array<Record<string, unknown>>;
      reminders: Array<Record<string, unknown>>;
      brief: {
        tasks: { open: Array<Record<string, unknown>> };
        reminders: { due: Array<Record<string, unknown>> };
      };
    }>();
    assert.deepEqual(Object.keys(body.tasks[0] ?? {}).sort(), [
      "category",
      "completed",
      "createdAt",
      "id",
      "title",
    ]);
    assert.deepEqual(Object.keys(body.reminders[0] ?? {}).sort(), [
      "createdAt",
      "deliveryMechanism",
      "dueAt",
      "dueRaw",
      "dueTimezone",
      "id",
      "priority",
      "title",
    ]);
    assert.deepEqual(Object.keys(body.brief.tasks.open[0] ?? {}).sort(), [
      "category",
      "completed",
      "createdAt",
      "id",
      "title",
    ]);
    assert.deepEqual(Object.keys(body.brief.reminders.due[0] ?? {}).sort(), [
      "createdAt",
      "deliveryMechanism",
      "dueAt",
      "dueRaw",
      "dueTimezone",
      "id",
      "priority",
      "title",
    ]);
  });

  it("reports the governed proposal count the HUD presence needs", async () => {
    const limits: number[] = [];
    const service = {
      async countProposed(input: { limit: number }) {
        limits.push(input.limit);
        return { count: 2, capped: false };
      },
    } as unknown as ToolActionService;
    const app = await open("127.0.0.1", persistence(), service);
    const snapshot = await app.inject({ method: "GET", url: "/api/v1/hud/snapshot" });
    assert.equal(snapshot.statusCode, 200);
    assert.deepEqual(snapshot.json<{ approvals: unknown }>().approvals, {
      status: "ready",
      proposedCount: 2,
      capped: false,
    });
    assert.deepEqual(limits, [100]);
  });

  it("reports the proposal count as unavailable, never zero, when it cannot be read", async () => {
    const withoutService = await open("127.0.0.1");
    const missing = await withoutService.inject({ method: "GET", url: "/api/v1/hud/snapshot" });
    assert.equal(missing.json<{ approvals: { status: string } }>().approvals.status, "unavailable");

    const failing = {
      async countProposed(): Promise<never> {
        throw new Error("convex unreachable");
      },
    } as unknown as ToolActionService;
    const app = await open("127.0.0.1", persistence(), failing);
    const snapshot = await app.inject({ method: "GET", url: "/api/v1/hud/snapshot" });
    assert.equal(snapshot.statusCode, 200);
    const approvals = snapshot.json<{ approvals: Record<string, unknown> }>().approvals;
    assert.equal(approvals.status, "unavailable");
    assert.equal("proposedCount" in approvals, false);
    assert.doesNotMatch(snapshot.body, /convex unreachable/);
  });

  it("does not serve the HUD off loopback", async () => {
    const app = await open("10.1.1.1");
    const page = await app.inject({ method: "GET", url: "/hud" });
    const snapshot = await app.inject({ method: "GET", url: "/api/v1/hud/snapshot" });
    assert.equal(page.statusCode, 404);
    assert.equal(snapshot.statusCode, 404);
  });
});

describe("HUD Home Screen icon", () => {
  it("serves NOLAN's icon on loopback without a token, and the page links it", async () => {
    const app = await open("127.0.0.1");
    const icon = await app.inject({ method: "GET", url: "/hud/icon.png" });
    assert.equal(icon.statusCode, 200);
    assert.equal(icon.headers["content-type"], "image/png");
    assert.equal(icon.headers["x-content-type-options"], "nosniff");
    assert.deepEqual(
      [...icon.rawPayload.subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    );
    // 180x180, the size iPhone Safari uses for a Home Screen icon.
    assert.equal(icon.rawPayload.readUInt32BE(16), 180);
    assert.equal(icon.rawPayload.readUInt32BE(20), 180);
    const page = await app.inject({ method: "GET", url: "/hud" });
    assert.match(page.body, /<link rel="apple-touch-icon" href="\/hud\/icon\.png" \/>/);
  });

  it("is not served off loopback", async () => {
    const app = await open("10.1.1.1");
    const icon = await app.inject({ method: "GET", url: "/hud/icon.png" });
    assert.equal(icon.statusCode, 404);
  });
});

describe("browser HUD task and reminder buttons", () => {
  const sameOrigin = { "sec-fetch-site": "same-origin", "content-type": "application/json" };

  it("adds a task, clears a task and adds a reminder without a token from the HUD page", async () => {
    const app = await open("127.0.0.1");
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/tasks",
      headers: { ...sameOrigin, "idempotency-key": "hud-test-1" },
      payload: { title: "Order bar oil", category: "work" },
    });
    assert.equal(created.statusCode, 201, created.body);
    const listed = await app.inject({
      method: "GET",
      url: "/api/v1/tasks",
      headers: { "sec-fetch-site": "same-origin" },
    });
    assert.equal(listed.statusCode, 200);
    const completed = await app.inject({
      method: "POST",
      url: "/api/v1/tasks/task-1/complete",
      headers: sameOrigin,
      payload: {},
    });
    assert.notEqual(completed.statusCode, 401);
    const reminder = await app.inject({
      method: "POST",
      url: "/api/v1/reminders",
      headers: { ...sameOrigin, "idempotency-key": "hud-test-2" },
      payload: { title: "Call Dave" },
    });
    assert.equal(reminder.statusCode, 201, reminder.body);
  });

  it("refuses a tokenless write from another website open in the browser", async () => {
    const app = await open("127.0.0.1");
    for (const headers of [
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
      { origin: "https://evil.example" },
    ]) {
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/tasks",
        headers: {
          ...headers,
          "content-type": "application/json",
          "idempotency-key": "hud-test-cross",
        },
        payload: { title: "Nope", category: "work" },
      });
      assert.equal(response.statusCode, 401, JSON.stringify(headers));
    }
    // The same request with the service token still works for any client.
    const withToken = await app.inject({
      method: "POST",
      url: "/api/v1/tasks",
      headers: {
        "sec-fetch-site": "cross-site",
        authorization: `Bearer ${SERVICE_TOKEN}`,
        "content-type": "application/json",
        "idempotency-key": "hud-test-token",
      },
      payload: { title: "Fine", category: "work" },
    });
    assert.equal(withToken.statusCode, 201);
  });

  it("keeps the token requirement off loopback", async () => {
    const app = await open("10.1.1.1");
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/tasks",
      headers: { ...sameOrigin, "idempotency-key": "hud-test-remote" },
      payload: { title: "Nope", category: "work" },
    });
    assert.equal(response.statusCode, 401);
  });

  it("still requires a token for other task routes", async () => {
    const app = await open("127.0.0.1");
    const edited = await app.inject({
      method: "PATCH",
      url: "/api/v1/tasks/task-1",
      headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" },
      payload: { title: "Renamed" },
    });
    assert.equal(edited.statusCode, 401);
    const reminderEdited = await app.inject({
      method: "PATCH",
      url: "/api/v1/reminders/reminder-1",
      headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" },
      payload: { title: "Renamed" },
    });
    assert.equal(reminderEdited.statusCode, 401);
  });
});

describe("browser HUD errand Done button", () => {
  const sameOrigin = { "sec-fetch-site": "same-origin", "content-type": "application/json" };

  it("ticks an errand off without a token from the HUD page, and only that", async () => {
    const errands = new InMemoryErrandStore();
    const errand = await errands.add({ title: "Bar oil" });
    const app = await createJarvisHttpApp({
      config: config(),
      credentialsRuntime: credentials("127.0.0.1"),
      persistence: persistence(),
      providerName: "json",
      logger: false,
      errandStore: errands,
    });
    openApps.push(app);

    const done = await app.inject({
      method: "POST",
      url: `/api/v1/errands/${errand.id}/complete`,
      headers: sameOrigin,
      payload: {},
    });
    assert.equal(done.statusCode, 200, done.body);
    assert.equal((done.json() as { data: { status: string } }).data.status, "done");

    const added = await app.inject({
      method: "POST",
      url: "/api/v1/errands",
      headers: sameOrigin,
      payload: { title: "Silicone" },
    });
    assert.equal(added.statusCode, 201, added.body);
    const addedCrossSite = await app.inject({
      method: "POST",
      url: "/api/v1/errands",
      headers: { "sec-fetch-site": "cross-site", "content-type": "application/json" },
      payload: { title: "Nope" },
    });
    assert.equal(addedCrossSite.statusCode, 401);

    const missing = await app.inject({
      method: "POST",
      url: "/api/v1/errands/nope/complete",
      headers: sameOrigin,
      payload: {},
    });
    assert.equal(missing.statusCode, 404);

    const crossSite = await app.inject({
      method: "POST",
      url: `/api/v1/errands/${errand.id}/complete`,
      headers: { "sec-fetch-site": "cross-site", "content-type": "application/json" },
      payload: {},
    });
    assert.equal(crossSite.statusCode, 401);

    for (const [method, url] of [
      ["PATCH", `/api/v1/errands/${errand.id}`],
      ["DELETE", `/api/v1/errands/${errand.id}`],
      ["GET", "/api/v1/errands"],
    ] as const) {
      const response = await app.inject({ method, url, headers: sameOrigin, payload: {} });
      assert.equal(response.statusCode, 401, `${method} ${url}`);
    }
  });
});

describe("browser HUD read-only settings and quote reads", () => {
  const reads = ["/api/v1/settings/general", "/api/v1/settings/persistence", "/api/v1/quotes/q-1"];

  it("lets the HUD page read settings and a quote without a token", async () => {
    const app = await open("127.0.0.1");
    for (const url of reads) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: { "sec-fetch-site": "same-origin" },
      });
      assert.notEqual(response.statusCode, 401, url);
      assert.notEqual(response.statusCode, 403, url);
    }
    const general = await app.inject({
      method: "GET",
      url: "/api/v1/settings/general",
      headers: { "sec-fetch-site": "same-origin" },
    });
    assert.equal(general.statusCode, 200, general.body);
    assert.equal(
      (general.json() as { timezone: { effectiveIana: string } }).timezone.effectiveIana,
      "Australia/Melbourne",
    );
  });

  it("refuses those reads from another website and off loopback", async () => {
    const app = await open("127.0.0.1");
    for (const url of reads) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: { "sec-fetch-site": "cross-site" },
      });
      assert.equal(response.statusCode, 401, url);
    }
    const remote = await open("0.0.0.0");
    for (const url of reads) {
      const response = await remote.inject({ method: "GET", url });
      assert.equal(response.statusCode, 401, url);
    }
  });

  it("still requires a token to run a backup or restore", async () => {
    const app = await open("127.0.0.1");
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/settings/persistence/actions",
      headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" },
      payload: { action: "export-classic", file: "x.json" },
    });
    assert.equal(response.statusCode, 401);
  });
});

describe("browser HUD Delete and Dismiss buttons", () => {
  function removable(): PersistenceProvider {
    const base = persistence();
    return {
      ...base,
      async removeTask(id: string): Promise<Task | null> {
        return id === "task-1"
          ? { id, title: "Clear the deck", category: "personal", completed: false, createdAt: 1 }
          : null;
      },
      async removeReminder(id: string): Promise<Reminder | null> {
        return id === "reminder-1" ? { id, title: "Call the yard", createdAt: 1 } : null;
      },
    };
  }

  it("deletes a task and dismisses a reminder without a token from the HUD page", async () => {
    const app = await open("127.0.0.1", removable());
    const task = await app.inject({
      method: "DELETE",
      url: "/api/v1/tasks/task-1",
      headers: { "sec-fetch-site": "same-origin" },
    });
    assert.equal(task.statusCode, 200, task.body);
    assert.equal((task.json() as { data: { id: string } }).data.id, "task-1");
    const reminder = await app.inject({
      method: "DELETE",
      url: "/api/v1/reminders/reminder-1",
      headers: { "sec-fetch-site": "same-origin" },
    });
    assert.equal(reminder.statusCode, 200, reminder.body);
    const missing = await app.inject({
      method: "DELETE",
      url: "/api/v1/tasks/nope",
      headers: { "sec-fetch-site": "same-origin" },
    });
    assert.equal(missing.statusCode, 404, missing.body);
  });

  it("refuses a tokenless delete from another website and off loopback", async () => {
    const app = await open("127.0.0.1", removable());
    for (const url of ["/api/v1/tasks/task-1", "/api/v1/reminders/reminder-1"]) {
      for (const site of ["cross-site", "same-site"]) {
        const response = await app.inject({
          method: "DELETE",
          url,
          headers: { "sec-fetch-site": site },
        });
        assert.equal(response.statusCode, 401, `${site} ${url}`);
      }
    }
    const remote = await open("0.0.0.0", removable());
    const response = await remote.inject({ method: "DELETE", url: "/api/v1/tasks/task-1" });
    assert.equal(response.statusCode, 401);
  });
});

describe("NOLAN's ElevenLabs voice on the HUD", () => {
  it("lets the page play blob audio and nothing else new", async () => {
    const app = await open("127.0.0.1");
    const response = await app.inject({ method: "GET", url: "/hud" });
    const csp = String(response.headers["content-security-policy"]);
    assert.match(csp, /media-src blob:/);
    assert.match(csp, /connect-src 'self'/);
    assert.match(csp, /default-src 'none'/);
  });

  it("answers 503 with no voice configured, so the page keeps the browser voice", async () => {
    const saved = {
      key: process.env.ELEVENLABS_API_KEY,
      voice: process.env.JARVIS_ELEVENLABS_VOICE_ID,
    };
    delete process.env.ELEVENLABS_API_KEY;
    delete process.env.JARVIS_ELEVENLABS_VOICE_ID;
    try {
      const app = await open("127.0.0.1");
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/hud/speech",
        payload: { text: "Hello" },
      });
      assert.equal(response.statusCode, 503);
      assert.equal(response.json().title, "Speech Unavailable");
    } finally {
      if (saved.key !== undefined) process.env.ELEVENLABS_API_KEY = saved.key;
      if (saved.voice !== undefined) process.env.JARVIS_ELEVENLABS_VOICE_ID = saved.voice;
    }
  });

  it("is not served without a token off a loopback bind", async () => {
    const remote = await open("0.0.0.0");
    const response = await remote.inject({
      method: "POST",
      url: "/api/v1/hud/speech",
      payload: { text: "Hello" },
    });
    assert.equal(response.statusCode, 401);
  });
});

describe("a sentence recorded by the phone HUD", () => {
  const recording = {
    method: "POST" as const,
    url: "/api/v1/hud/transcribe",
    headers: { "content-type": "audio/wav" },
    payload: Buffer.from("not a recording"),
  };

  async function withKey(key: string | undefined, run: () => Promise<void>) {
    const saved = process.env.ELEVENLABS_API_KEY;
    if (key === undefined) delete process.env.ELEVENLABS_API_KEY;
    else process.env.ELEVENLABS_API_KEY = key;
    try {
      await run();
    } finally {
      if (saved === undefined) delete process.env.ELEVENLABS_API_KEY;
      else process.env.ELEVENLABS_API_KEY = saved;
    }
  }

  it("answers 503 with no key, so the page can go back to the browser's own way", () =>
    withKey(undefined, async () => {
      const app = await open("127.0.0.1");
      assert.equal((await app.inject(recording)).statusCode, 503);
    }));

  it("refuses anything that is not a recording", () =>
    withKey("test-key", async () => {
      const app = await open("127.0.0.1");
      assert.equal((await app.inject(recording)).statusCode, 400);
      const json = await app.inject({
        method: "POST",
        url: recording.url,
        payload: { audio: "x" },
      });
      assert.equal(json.statusCode, 400);
      const list = await app.inject({ method: "POST", url: recording.url, payload: [1, 2, 3] });
      assert.equal(list.statusCode, 400);
    }));

  it("is refused from another website and without a token off loopback", () =>
    withKey("test-key", async () => {
      const app = await open("127.0.0.1");
      const foreign = await app.inject({
        ...recording,
        headers: { ...recording.headers, "sec-fetch-site": "cross-site" },
      });
      assert.equal(foreign.statusCode, 401);
      const remote = await open("0.0.0.0");
      assert.equal((await remote.inject(recording)).statusCode, 401);
    }));
});

describe("Tailscale Serve in front of the loopback HUD (#306)", () => {
  // What Tailscale Serve adds when it proxies a signed-in tailnet user (probed live, 5 Dec 2026).
  const viaServe = {
    host: "jarvis-host.example.ts.net:9443",
    "x-forwarded-for": "100.64.0.7",
    "x-forwarded-host": "jarvis-host.example.ts.net:9443",
    "x-forwarded-proto": "https",
    "tailscale-headers-info": "https://tailscale.com/s/serve-headers",
  };
  const owner = { ...viaServe, "tailscale-user-login": "Owner@github" };

  it("leaves direct loopback requests unchanged", async () => {
    const app = await open("127.0.0.1", persistence(), null, new Set(["owner@github"]));
    const page = await app.inject({ method: "GET", url: "/hud" });
    assert.equal(page.statusCode, 200);
  });

  it("lets a signed-in tailnet owner use the HUD and its buttons", async () => {
    const app = await open("127.0.0.1", persistence(), null, new Set(["owner@github"]));
    const page = await app.inject({ method: "GET", url: "/hud", headers: owner });
    assert.equal(page.statusCode, 200);
    const snapshot = await app.inject({
      method: "GET",
      url: "/api/v1/hud/snapshot",
      headers: owner,
    });
    assert.equal(snapshot.statusCode, 200);
  });

  it("refuses proxied requests with no Tailscale login, such as Funnel", async () => {
    const app = await open("127.0.0.1");
    for (const url of ["/hud", "/api/v1/hud/snapshot", "/healthz"]) {
      const response = await app.inject({ method: "GET", url, headers: viaServe });
      assert.equal(response.statusCode, 403, url);
      assert.equal(response.json().type, "urn:jarvis:problem:tailnet-anonymous-proxied");
    }
    const write = await app.inject({
      method: "POST",
      url: "/api/v1/tasks",
      headers: { ...viaServe, origin: "https://jarvis-host.example.ts.net:9443" },
      payload: { title: "Injected", category: "General" },
    });
    assert.equal(write.statusCode, 403);
  });

  it("refuses a tailnet login that is not an owner", async () => {
    const app = await open("127.0.0.1", persistence(), null, new Set(["owner@github"]));
    const response = await app.inject({
      method: "GET",
      url: "/hud",
      headers: { ...viaServe, "tailscale-user-login": "guest@github" },
    });
    assert.equal(response.statusCode, 403);
    assert.equal(response.json().type, "urn:jarvis:problem:tailnet-not-owner");
  });

  it("refuses an empty or repeated login header", async () => {
    const app = await open("127.0.0.1");
    for (const login of ["", ["a@github", "b@github"]]) {
      const response = await app.inject({
        method: "GET",
        url: "/hud",
        headers: { ...viaServe, "tailscale-user-login": login },
      });
      assert.equal(response.statusCode, 403);
    }
  });
});
