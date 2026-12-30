import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";

import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import Ajv2020 from "ajv/dist/2020.js";

import type { ToolActionService } from "../src/actions/toolActions.js";
import { createJarvisHttpApp } from "../src/http/app.js";
import { bundleHud } from "../src/mcp/hud/bundle.mjs";
import type { HttpAppConfig } from "../src/http/config.js";
import type { PersistenceProvider } from "../src/persistence/persistence.js";
import { captureCredentials } from "../src/settings/credentialsStatus.js";
import { VoiceDirectWriter } from "../src/voice/voiceDirectWrite.js";
import { AbsentHardwareProvider } from "../src/voice/voiceHardware.js";
import { AuthoritativeVoiceQuoteEditSource } from "../src/voice/voiceQuoteEdit.js";
import { VoiceSessionRegistry } from "../src/voice/voiceSessionRegistry.js";
import { VoiceQuoteRepositoryFake } from "./support/voiceQuoteRepository.js";

const document = JSON.parse(
  readFileSync(new URL("../openapi/jarvis.openapi.json", import.meta.url), "utf8"),
);
const ajv = new Ajv2020.default({ strict: false });
const validateDispatch = ajv.compile({
  ...document.components.schemas.VoiceDispatch,
  components: document.components,
});
const validatePending = ajv.compile({
  ...document.components.schemas.VoicePendingConfirmation,
  components: document.components,
});

const CONFIG: HttpAppConfig = {
  version: "0.1.0",
  sourceVersion: "voice-quote-labour-test",
  deploymentVersion: null,
  timezone: "Australia/Melbourne",
  currentToken: "secret",
  previousToken: undefined,
};

function persistence(): PersistenceProvider {
  const forbidden = (): never => {
    throw new Error("not used");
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

/** Voice must never stage, approve or execute a quote change. */
const noActions = {
  stage: () => {
    throw new Error("a quote change by voice must not stage a tool action");
  },
} as unknown as ToolActionService;

const openApps: NestFastifyApplication[] = [];
afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

async function open(options: { direct: boolean }) {
  const quotes = new VoiceQuoteRepositoryFake();
  quotes.seed({ quoteId: "q-1042", number: "Q-1042", status: "finalized" });
  const registry = new VoiceSessionRegistry({
    provider: new AbsentHardwareProvider(),
    quoteEdits: new AuthoritativeVoiceQuoteEditSource({ quotes }),
  });
  const app = await createJarvisHttpApp({
    config: CONFIG,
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
    toolActionService: noActions,
    voiceSessionRegistry: registry,
    voiceWriteTarget: null,
    voiceDirectWriter: options.direct
      ? new VoiceDirectWriter({
          tasks: {} as never,
          reminders: {} as never,
          errands: {} as never,
          quotes,
        })
      : null,
  });
  openApps.push(app);
  const headers = { authorization: "Bearer secret" };
  const created = await app.inject({
    method: "POST",
    url: "/api/v1/voice/sessions",
    headers,
    payload: { profile: "client" },
  });
  const sessionId = created.json().sessionId as string;
  const say = async (
    transcript: string,
    extra: { addressed?: string; alternatives?: string[] } = {},
  ) => {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/voice/sessions/${sessionId}/utterances`,
      headers,
      payload: { transcript, isFinal: true, ...extra },
    });
    assert.equal(response.statusCode, 200, response.body);
    const body = response.json();
    assert.equal(validateDispatch(body.dispatch), true, JSON.stringify(validateDispatch.errors));
    return body;
  };
  return { quotes, say };
}

describe("quote labour over the typed-voice HTTP path", () => {
  it("reads back, saves on confirm, corrects, and undoes, without staging or sending", async () => {
    const { quotes, say } = await open({ direct: true });
    const heard = await say(
      "Nolan, on quote 1042 allow eight hours at a hundred an hour, leave materials open.",
    );
    assert.equal(heard.dispatch.decision, "awaiting-confirmation");
    assert.equal(
      heard.dispatch.capture.quoteLabour.readBack,
      "Quote Q-1042: labour 8 hours at $100 an hour = $800 ex GST. Materials not priced. GST not confirmed. Quote Q-1042 is finalized, so this goes on a new draft, revision 2; revision 1 stays as it was. Draft, not a final quote.",
    );
    assert.equal(heard.pending.command.id, "client.quote-labour");
    assert.deepEqual(quotes.calls, []);

    const saved = await say("Nolan confirm");
    assert.equal(saved.dispatch.decision, "saved");
    assert.equal(typeof saved.dispatch.undoExpiresAt, "number");
    assert.deepEqual(quotes.calls, ["fork:q-1042:r1", "updateDraft:q-1042:r2"]);
    assert.equal(quotes.history[0]?.revision.status, "finalized");
    assert.equal(quotes.snapshots.get("q-1042")?.revision.subtotal, 800);

    const corrected = await say("Nolan, actually make that six. What changed?");
    assert.match(
      corrected.dispatch.capture.quoteLabour.readBack,
      /= \$600 ex GST, down \$200 from \$800\./,
    );
    assert.equal((await say("Nolan confirm")).dispatch.decision, "saved");
    assert.equal(quotes.snapshots.get("q-1042")?.revision.subtotal, 600);

    const undone = await say("Nolan undo");
    assert.equal(undone.dispatch.decision, "undone");
    assert.equal(quotes.snapshots.get("q-1042")?.revision.subtotal, 800);
  });

  it("asks one short question and arms nothing when the quote is not found", async () => {
    const { quotes, say } = await open({ direct: true });
    const out = await say("Nolan, on quote 9999 allow eight hours at a hundred an hour");
    assert.equal(out.dispatch.decision, "completion-unresolved");
    assert.match(out.dispatch.reason, /Which quote\?$/);
    assert.equal(out.pending, null);
    assert.deepEqual(quotes.calls, []);
  });

  it("without the quote writer, a confirm says nothing was saved", async () => {
    const { quotes, say } = await open({ direct: false });
    await say("Nolan, on quote 1042 allow eight hours at a hundred an hour");
    const out = await say("Nolan confirm");
    assert.equal(out.dispatch.decision, "proposed");
    assert.match(out.dispatch.reason, /Nothing was saved/);
    assert.equal(out.dispatch.toolActionId, undefined);
    assert.deepEqual(quotes.calls, []);
  });

  it("a text message can neither save a quote change nor leave one waiting for a yes", async () => {
    const { quotes, say } = await open({ direct: true });
    const before = JSON.stringify(await quotes.getQuote("q-1042"));
    const asked = await say("on quote 1042 allow eight hours at a hundred an hour", {
      addressed: "text",
    });
    assert.equal(asked.dispatch.decision, "proposed");
    assert.match(asked.dispatch.reason, /can't be done by text/);
    assert.equal(asked.pending, null);
    await say("yes", { addressed: "text" });
    await say("Nolan confirm");
    assert.equal(JSON.stringify(await quotes.getQuote("q-1042")), before);
  });

  it("overheard speech can drop a quote change but never save one", async () => {
    const { quotes, say } = await open({ direct: true });
    const before = JSON.stringify(await quotes.getQuote("q-1042"));
    const change = "on quote 1042 allow eight hours at a hundred an hour";
    const listening = { addressed: "open-mic" };
    assert.equal((await say(change, listening)).dispatch.decision, "awaiting-confirmation");
    for (const overheard of ["yeah", "yes", "confirm"]) {
      const heard = await say(overheard, listening);
      assert.equal(heard.dispatch.decision, "completion-unresolved", overheard);
      assert.match(heard.dispatch.reason, /Nolan, yes/);
      assert.equal(heard.pending?.command.id, "client.quote-labour", "still waiting for Benny");
      assert.equal(JSON.stringify(await quotes.getQuote("q-1042")), before);
    }
    assert.equal((await say("no", listening)).dispatch.decision, "cancelled");
    assert.equal(JSON.stringify(await quotes.getQuote("q-1042")), before);
  });

  it("a yes with his name, or typed, saves the read-back", async () => {
    for (const [answer, extra] of [
      ["Nolan, yes", {}],
      ["yes", { addressed: "named" }],
      ["yes", { addressed: "typed" }],
    ] as const) {
      const { quotes, say } = await open({ direct: true });
      const before = JSON.stringify(await quotes.getQuote("q-1042"));
      await say("Nolan, on quote 1042 allow eight hours at a hundred an hour");
      assert.equal((await say(answer, extra)).dispatch.decision, "saved", answer);
      assert.notEqual(JSON.stringify(await quotes.getQuote("q-1042")), before);
    }
  });

  it("a yes the recogniser also heard as something else does not save", async () => {
    for (const other of ["no", "cancel", "make that six"]) {
      const { quotes, say } = await open({ direct: true });
      const before = JSON.stringify(await quotes.getQuote("q-1042"));
      await say("Nolan, on quote 1042 allow eight hours at a hundred an hour");
      const heard = await say("Nolan, yes", { alternatives: ["Nolan, yeah", `Nolan, ${other}`] });
      assert.equal(heard.dispatch.decision, "ambiguous", other);
      assert.equal(heard.pending, null);
      assert.equal(JSON.stringify(await quotes.getQuote("q-1042")), before);
    }
  });
});

describe("quote labour: the dispatch contract", () => {
  const command = {
    id: "client.quote-labour",
    profile: "client",
    phrases: [],
    summary: "s",
    kind: "propose",
    criticality: "routine",
    requiresSpokenConfirmation: false,
    proposes: { tool: "quotes", operation: "setLabour" },
  };
  const quoteLabour = {
    revisionVersion: 1,
    hours: 8,
    rateCents: 10_000,
    amountCents: 80_000,
    fork: false,
    readBack: "Quote Q-1042: labour 8 hours at $100 an hour = $800 ex GST.",
  };
  const capture = { title: "Q-1042", targetId: "q-1042", targetRevision: 1, quoteLabour };

  it("accepts a read-back and a save, and refuses quote fields anywhere else", () => {
    assert.equal(validateDispatch({ decision: "awaiting-confirmation", command, capture }), true);
    assert.equal(validateDispatch({ decision: "saved", command, capture, undoExpiresAt: 1 }), true);
    for (const value of [
      // quote-labour fields on a task dictation
      {
        decision: "awaiting-confirmation",
        command: {
          ...command,
          id: "client.capture-task",
          proposes: { tool: "tasks", operation: "create" },
        },
        capture: { title: "x", category: "work", quoteLabour },
      },
      // a quote change without the resolved quote
      { decision: "awaiting-confirmation", command, capture: { title: "Q-1042", quoteLabour } },
      // an existing line without what it held at read-back
      {
        decision: "awaiting-confirmation",
        command,
        capture: { ...capture, quoteLabour: { ...quoteLabour, line: 0 } },
      },
      // task and reminder fields on a quote change
      { decision: "awaiting-confirmation", command, capture: { ...capture, category: "work" } },
      { decision: "saved", command, capture: { ...capture, dueRaw: "tomorrow" } },
      {
        decision: "awaiting-confirmation",
        command,
        capture: { ...capture, dueRaw: "tomorrow at 7 am", dueAt: 1, dueTimezone: "UTC" },
      },
      // not bound to the revision version it was read from
      {
        decision: "awaiting-confirmation",
        command,
        capture: { ...capture, quoteLabour: { ...quoteLabour, revisionVersion: undefined } },
      },
    ]) {
      assert.equal(
        validateDispatch(JSON.parse(JSON.stringify(value))),
        false,
        JSON.stringify(value),
      );
    }
  });

  it("a quote change is never armed, proposed or saved without its read-back", () => {
    for (const decision of ["awaiting-confirmation", "proposed", "saved", "undone"]) {
      assert.equal(validateDispatch({ decision, command }), false, decision);
    }
    assert.equal(validatePending({ command, issuedAt: 1, expiresAt: 2 }), false);
    // The states that end a quote change without one stay valid.
    assert.equal(validateDispatch({ decision: "cancelled", command }), true);
    assert.equal(validateDispatch({ decision: "confirmation-expired", command }), true);
    assert.equal(
      validateDispatch({
        decision: "completion-unresolved",
        command,
        reason: "2 open quotes match 1042. Which one?",
      }),
      true,
      JSON.stringify(validateDispatch.errors),
    );
  });

  it("holds a pending confirmation to the same rules", () => {
    const pending = { command, issuedAt: 1, expiresAt: 2, capture };
    assert.equal(validatePending(pending), true, JSON.stringify(validatePending.errors));
    for (const value of [
      { ...pending, capture: { title: "Q-1042", quoteLabour } },
      { ...pending, capture: { title: "Q-1042", targetId: "q-1042", targetRevision: 1 } },
      { ...pending, capture: { ...capture, category: "work" } },
      {
        ...pending,
        command: {
          ...command,
          id: "client.capture-task",
          proposes: { tool: "tasks", operation: "create" },
        },
        capture: { title: "x", category: "work", quoteLabour },
      },
    ]) {
      assert.equal(validatePending(value), false, JSON.stringify(value));
    }
  });
});

describe("quote labour: what the HUD says", () => {
  const block = bundleHud().match(/\/\/ BEGIN voice-console[\s\S]*?\/\/ END voice-console/);
  assert.ok(block, "voice-console block not found");
  const describeVoiceDispatch = new Function(
    `"use strict"; ${block[0]}\n return describeVoiceDispatch;`,
  )() as (dispatch: unknown) => { label: string; speech?: string; tone: string };
  const command = {
    id: "client.quote-labour",
    proposes: { tool: "quotes", operation: "setLabour" },
  };
  const readBack =
    "Quote Q-1042: labour 8 hours at $100 an hour = $800 ex GST. Materials not priced. GST not confirmed. Draft, not a final quote.";
  const capture = { title: "Q-1042", quoteLabour: { readBack } };

  it("speaks the server's read-back word for word, then asks for confirm", () => {
    const ask = describeVoiceDispatch({ decision: "awaiting-confirmation", command, capture });
    assert.equal(ask.tone, "pending");
    assert.equal(ask.speech, `${readBack} Say my name and yes to save it, or cancel.`);
  });

  it("says it was saved on the draft and sent nowhere, and how undo reads", () => {
    const saved = describeVoiceDispatch({
      decision: "saved",
      command,
      capture,
      undoExpiresAt: Date.now() + 60_000,
    });
    assert.equal(saved.speech, "Saved on the draft of quote Q-1042. Nothing was sent.");
    assert.match(saved.label, /Nolan undo/);
    const undone = describeVoiceDispatch({ decision: "undone", command, capture });
    assert.equal(undone.label, "Okay, the labour on quote Q-1042 is back how it was.");
  });

  it("says nothing changed when it has to ask", () => {
    const asked = describeVoiceDispatch({
      decision: "completion-unresolved",
      command,
      reason: "2 open quotes match 1042. Which one?",
    });
    assert.equal(asked.label, "Nothing changed. 2 open quotes match 1042. Which one?");
  });
});
