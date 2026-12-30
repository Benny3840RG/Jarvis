import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import Ajv2020 from "ajv/dist/2020.js";

import { createJarvisHttpApp } from "../src/http/app.js";
import type { HttpAppConfig } from "../src/http/config.js";
import type { PersistenceProvider } from "../src/persistence/persistence.js";
import type { Project } from "../src/projects/project.js";
import type { QuoteRepository } from "../src/quotes/quoteRepository.js";
import { captureCredentials } from "../src/settings/credentialsStatus.js";
import { VoiceDirectWriter } from "../src/voice/voiceDirectWrite.js";
import { AbsentHardwareProvider } from "../src/voice/voiceHardware.js";
import { AuthoritativeVoiceQuoteEditSource } from "../src/voice/voiceQuoteEdit.js";
import { VoiceSessionRegistry } from "../src/voice/voiceSessionRegistry.js";
import { JsonWorkbenchStore } from "../src/workbench/workbenchStore.js";
import { VoiceQuoteRepositoryFake } from "./support/voiceQuoteRepository.js";

// The handover's acceptance scenario, steps 1–6, over the typed-voice HTTP
// path. Quote figures go through the #973 quote path into the (in-memory)
// quote register; the workbench keeps only context. Synthetic records only.

const CONFIG: HttpAppConfig = {
  version: "0.1.0",
  sourceVersion: "workbench-http-test",
  deploymentVersion: null,
  timezone: "Australia/Melbourne",
  currentToken: "current-secret",
  previousToken: undefined,
};
const AUTH = { authorization: "Bearer current-secret" };

const DECK: Project = {
  id: "p-deck",
  clientId: "c1",
  title: "Testerson back deck",
  status: "active",
  notes: "Client asked about a privacy screen.",
  createdAt: 1,
  updatedAt: 1,
};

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

function validator(schema: string) {
  const document = JSON.parse(
    readFileSync(new URL("../openapi/jarvis.openapi.json", import.meta.url), "utf8"),
  );
  return new Ajv2020.default({ strict: false }).compile({
    ...document.components.schemas[schema],
    components: document.components,
  });
}

async function boot(
  quotes: VoiceQuoteRepositoryFake,
  workbenchFile: string,
  options: { appRegistry?: boolean } = {},
) {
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
    quoteRepository: quotes as unknown as QuoteRepository,
    projectStore: {
      list: async () => [DECK],
      get: async () => DECK,
      add: () => Promise.reject(new Error("no")),
      update: () => Promise.reject(new Error("no")),
      remove: () => Promise.reject(new Error("no")),
    },
    // The app's own registry wires the spoken brief; the test registry wires
    // quote edits to the same in-memory register.
    ...(options.appRegistry
      ? {}
      : {
          voiceSessionRegistry: new VoiceSessionRegistry({
            provider: new AbsentHardwareProvider(),
            quoteEdits: new AuthoritativeVoiceQuoteEditSource({ quotes }),
          }),
        }),
    voiceWriteTarget: null,
    voiceDirectWriter: new VoiceDirectWriter({
      tasks: {} as never,
      reminders: {} as never,
      errands: {} as never,
      quotes,
    }),
    workbenchStore: new JsonWorkbenchStore(workbenchFile),
  });
  open.push(app);
  const session = await app.inject({
    method: "POST",
    url: "/api/v1/voice/sessions",
    headers: AUTH,
    payload: { profile: "client" },
  });
  const sessionId = session.json().sessionId as string;
  const dispatchSchema = validator("VoiceDispatch");
  const say = async (transcript: string) => {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/voice/sessions/${sessionId}/utterances`,
      headers: AUTH,
      payload: { transcript, isFinal: true },
    });
    assert.equal(response.statusCode, 200, response.body);
    const body = response.json() as {
      dispatch: {
        decision: string;
        reply?: string;
        answer?: string;
        capture?: { quoteLabour?: { readBack: string } };
      };
    };
    assert.ok(dispatchSchema(body.dispatch), JSON.stringify(dispatchSchema.errors));
    return body.dispatch;
  };
  return { app, say };
}

describe("NOLAN acceptance scenario over HTTP: workbench context + quote path figures", () => {
  it("recalls, reads back, saves on confirm, corrects, holds, and resumes after a restart", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "workbench-http-"));
    const file = path.join(dir, "jarvis-workbench.json");
    const quotes = new VoiceQuoteRepositoryFake();
    quotes.seed({
      quoteId: "q-deck",
      number: "BTQ-0001",
      projectId: "p-deck",
      status: "finalized",
      lineItems: [{ description: "Merbau decking 24 m2", quantity: 24, unitPrice: 200 }],
    });
    try {
      const { app, say } = await boot(quotes, file);

      // Step 2: resolve the job from context.
      const recall = await say("Nolan, what did we settle on for that deck?");
      assert.equal(recall.decision, "workbench");
      assert.match(recall.reply ?? "", /Last approved: quote BTQ-0001 revision 1/);

      // Step 3: no quote named; the quote path reads it back and nothing is saved yet.
      const heard = await say(
        "Nolan, make the screen vertical, last bay only. Allow eight hours at a hundred an hour. Leave materials open.",
      );
      assert.equal(heard.decision, "awaiting-confirmation");
      assert.match(
        heard.capture?.quoteLabour?.readBack ?? "",
        /^Quote BTQ-0001: labour 8 hours at \$100 an hour = \$800 ex GST\. Materials not priced\. GST not confirmed\./,
      );
      assert.deepEqual(quotes.calls, []);
      assert.equal((await say("Nolan confirm")).decision, "saved");

      // Step 4: the quote path's own correction.
      const corrected = await say("Nolan, actually make that six. What changed?");
      assert.match(
        corrected.capture?.quoteLabour?.readBack ?? "",
        /= \$600 ex GST, down \$200 from \$800\./,
      );
      assert.equal((await say("Nolan confirm")).decision, "saved");
      assert.equal(quotes.snapshots.get("q-deck")?.revision.status, "draft");

      // Step 5: phone and hold.
      assert.match((await say("Nolan, show me on my phone.")).reply ?? "", /Job draft/);
      assert.match((await say("Nolan, hold off sending.")).reply ?? "", /Nothing has been sent/);
      const view = await app.inject({ method: "GET", url: "/api/v1/workbench", headers: AUTH });
      assert.equal(view.statusCode, 200);
      const body = view.json() as {
        data: {
          quote: { labour: { amountCents: number }; status: string };
          context: { notedChanges: string[]; held: boolean };
        };
      };
      assert.ok(
        validator("WorkbenchResponse")(body),
        JSON.stringify(validator("WorkbenchResponse").errors),
      );
      assert.equal(body.data.quote.labour.amountCents, 60_000);
      assert.equal(body.data.quote.status, "draft");
      assert.deepEqual(body.data.context.notedChanges, ["Make the screen vertical, last bay only"]);
      assert.equal(body.data.context.held, true);

      // Step 6: restart the server on the same records.
      await app.close();
      open.splice(open.indexOf(app), 1);
      const restarted = await boot(quotes, file);
      const resumed = await restarted.say("Nolan, where did we get to?");
      assert.equal(resumed.decision, "workbench");
      assert.match(resumed.reply ?? "", /we were on Testerson back deck, quote BTQ-0001\./);
      assert.match(
        resumed.reply ?? "",
        /Last saved: Quote BTQ-0001: labour 6 hours at \$100 an hour = \$600 ex GST/,
      );
      assert.match(resumed.reply ?? "", /Noted, not on the quote yet: Make the screen vertical/);

      // Without the wake word, nothing reaches the workbench or the quote.
      const unwoken = await restarted.say("allow ten hours at a hundred an hour");
      assert.notEqual(unwoken.decision, "workbench");
      assert.notEqual(unwoken.decision, "awaiting-confirmation");

      const anonymous = await restarted.app.inject({ method: "GET", url: "/api/v1/workbench" });
      assert.equal(anonymous.statusCode, 401);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("carries decimal hours and rates, and never guesses a contradictory unit", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "workbench-http-"));
    const quotes = new VoiceQuoteRepositoryFake();
    quotes.seed({ quoteId: "q-deck", number: "BTQ-0001", projectId: "p-deck" });
    try {
      const { say } = await boot(quotes, path.join(dir, "jarvis-workbench.json"));
      await say("Nolan, what did we settle on for that deck?");
      for (const [sentence, expected] of [
        ["Nolan, allow 7.5 hours at 100 an hour.", /labour 7\.5 hours at \$100 an hour = \$750 ex/],
        ["Nolan, allow 8 hours at 92.50 an hour.", /labour 8 hours at \$92\.50 an hour = \$740 ex/],
        [
          "Nolan, make the screen vertical. Allow 7.5 hours at 92.50 an hour. Leave materials open.",
          /labour 7\.5 hours at \$92\.50 an hour = \$693\.75 ex/,
        ],
      ] as const) {
        const heard = await say(sentence);
        assert.equal(heard.decision, "awaiting-confirmation", sentence);
        assert.match(heard.capture?.quoteLabour?.readBack ?? "", expected);
      }
      const contradictory = await say("Nolan, make the rate six hours");
      assert.equal(contradictory.decision, "completion-unresolved");
      assert.deepEqual(quotes.calls, []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps another quote's change off this job, and says when its own was undone", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "workbench-http-"));
    const file = path.join(dir, "jarvis-workbench.json");
    const quotes = new VoiceQuoteRepositoryFake();
    quotes.seed({ quoteId: "q-deck", number: "BTQ-0001", projectId: "p-deck" });
    quotes.seed({ quoteId: "q-other", number: "BTQ-0002" });
    try {
      const { app, say } = await boot(quotes, file);
      await say("Nolan, what did we settle on for that deck?");

      await say("Nolan, on quote 0002 allow three hours at ninety an hour");
      assert.equal((await say("Nolan confirm")).decision, "saved");
      assert.doesNotMatch((await say("Nolan, where did we get to?")).reply ?? "", /BTQ-0002/);
      assert.equal((await say("Nolan undo")).decision, "undone");
      assert.doesNotMatch((await say("Nolan, where did we get to?")).reply ?? "", /BTQ-0002/);

      await say("Nolan, allow eight hours at a hundred an hour");
      assert.equal((await say("Nolan confirm")).decision, "saved");
      assert.match((await say("Nolan, where did we get to?")).reply ?? "", /Last saved: .*\$800/);
      assert.equal((await say("Nolan undo")).decision, "undone");

      await app.close();
      open.splice(open.indexOf(app), 1);
      const restarted = await boot(quotes, file);
      const resumed = (await restarted.say("Nolan, where did we get to?")).reply ?? "";
      assert.doesNotMatch(resumed, /Last saved/);
      assert.match(resumed, /Last change, since undone: .*\$800/);
      const view = await restarted.app.inject({
        method: "GET",
        url: "/api/v1/workbench",
        headers: AUTH,
      });
      const validate = validator("WorkbenchResponse");
      assert.ok(validate(view.json()), JSON.stringify(validate.errors));
      assert.equal(view.json().data.context.lastQuoteChange.undone, true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("names the job waiting on the owner in the morning brief", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "workbench-http-"));
    try {
      const { say } = await boot(
        new VoiceQuoteRepositoryFake(),
        path.join(dir, "jarvis-workbench.json"),
        { appRegistry: true },
      );
      await say("Nolan, what did we settle on for that deck?");
      await say("Nolan, make the screen vertical, last bay only. Hold off sending.");
      const brief = await say("Morning, Nolan. What actually needs me today?");
      assert.equal(brief.decision, "answered", JSON.stringify(brief));
      assert.match(
        brief.answer ?? "",
        /Waiting on you: the Testerson back deck job: a change not on the quote yet, on hold\./,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
