import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type { ToolActionService } from "../src/actions/toolActions.js";

import { createJarvisHttpApp } from "../src/http/app.js";
import { InMemoryInvoiceStore } from "../src/invoices/inMemoryInvoiceStore.js";
import type { InvoiceStore } from "../src/invoices/invoice.js";
import type { HttpAppConfig } from "../src/http/config.js";
import type { PersistenceProvider } from "../src/persistence/persistence.js";
import { captureCredentials, type CredentialsRuntime } from "../src/settings/credentialsStatus.js";
import {
  VoiceConversationService,
  type VoiceConversationReasoner,
} from "../src/voice/voiceConversation.js";
import { VoiceSessionRegistry } from "../src/voice/voiceSessionRegistry.js";
import { AbsentHardwareProvider } from "../src/voice/voiceHardware.js";

/** A non-loopback bind: serveLocalPage=false, so voice routes require a token. */
function credentials(host: string): CredentialsRuntime {
  return captureCredentials({
    serviceToken: "current-secret",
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

const CONFIG: HttpAppConfig = {
  version: "0.1.0",
  sourceVersion: "voice-http-test",
  deploymentVersion: null,
  timezone: "Australia/Melbourne",
  currentToken: "current-secret",
  previousToken: undefined,
};

const AUTH = { authorization: "Bearer current-secret" };

function persistence(): PersistenceProvider {
  const forbidden = (): never => {
    throw new Error("voice HTTP tests must not touch persistence");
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

const openApps: NestFastifyApplication[] = [];
afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

async function makeApp(
  host = "10.0.0.5",
  voiceConversation?: VoiceConversationService,
  extra: { registry?: VoiceSessionRegistry; toolActions?: ToolActionService } = {},
): Promise<NestFastifyApplication> {
  const app = await createJarvisHttpApp({
    persistence: persistence(),
    providerName: "json",
    config: CONFIG,
    credentialsRuntime: credentials(host),
    logger: false,
    ...(voiceConversation ? { voiceConversation } : {}),
    ...(extra.registry ? { voiceSessionRegistry: extra.registry } : {}),
    ...(extra.toolActions ? { toolActionService: extra.toolActions } : {}),
  });
  openApps.push(app);
  return app;
}

async function openSession(app: NestFastifyApplication, profile: string): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/voice/sessions",
    headers: AUTH,
    payload: { profile },
  });
  assert.equal(response.statusCode, 201);
  return response.json().sessionId as string;
}

function utter(app: NestFastifyApplication, sessionId: string, payload: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: `/api/v1/voice/sessions/${sessionId}/utterances`,
    headers: AUTH,
    payload,
  });
}

describe("voice HTTP boundary", () => {
  it("keeps the exact legacy unrecognised payload when conversation is disabled", async () => {
    const app = await makeApp();
    const sessionId = await openSession(app, "client");
    const result = (
      await utter(app, sessionId, { transcript: "Nolan tell me a joke", isFinal: true })
    ).json();
    assert.deepEqual(result, {
      dispatch: { decision: "unrecognized", normalizedTranscript: "tell me a joke" },
      pending: null,
    });
  });
  it("answers small talk with a fixed friendly reply, with or without a model", async () => {
    const app = await makeApp();
    const sessionId = await openSession(app, "client");
    const thanks = (
      await utter(app, sessionId, { transcript: "Nolan thanks mate", isFinal: true })
    ).json();
    assert.deepEqual(thanks.dispatch, { decision: "conversation", reply: "No worries." });
    assert.equal(thanks.pending, null);
    const unwoken = (
      await utter(app, sessionId, { transcript: "thanks mate", isFinal: true })
    ).json();
    assert.equal(unwoken.dispatch.decision, "unrecognized");
  });

  it("on an equipment profile, a greeting before the wake word is not an instruction", async () => {
    const app = await makeApp();
    const sessionId = await openSession(app, "crawler");
    const decide = async (transcript: string) =>
      (await utter(app, sessionId, { transcript, isFinal: true })).json().dispatch.decision;
    assert.notEqual(await decide("Nolan crawler halt"), "unrecognized");
    assert.equal(await decide("Hey Nolan crawler halt"), "unrecognized");
  });

  it("hands only final wake-authorised unrecognised speech to conversation", async () => {
    const calls: string[] = [];
    const reasoner: VoiceConversationReasoner = {
      reply: async ({ transcript }) => {
        calls.push(transcript);
        return { status: "answered", reply: "Hello." };
      },
    };
    const app = await makeApp("10.0.0.5", new VoiceConversationService({ reasoner }));
    const sessionId = await openSession(app, "client");
    const send = async (transcript: string, isFinal = true) =>
      (await utter(app, sessionId, { transcript, isFinal })).json();
    assert.equal((await send("Nolan tell me a joke", false)).dispatch.decision, "ignored-interim");
    assert.equal((await send("tell me a joke")).dispatch.decision, "unrecognized");
    assert.equal((await send("Nolan any unpaid invoices")).dispatch.decision, "answered");
    assert.equal((await send("Nolan confirm")).dispatch.decision, "confirmation-not-pending");
    assert.equal((await send("Nolan cancel")).dispatch.decision, "confirmation-not-pending");
    assert.equal((await send("Nolan tell me a joke")).dispatch.reply, "Hello.");
    assert.deepEqual(calls, ["tell me a joke"]);
  });

  it("takes the page's word that speech was for NOLAN on the client profile only", async () => {
    const seen: (boolean | undefined)[] = [];
    let reply = "Hello.";
    const reasoner: VoiceConversationReasoner = {
      reply: async ({ overheard }) => {
        seen.push(overheard);
        return { status: "answered", reply };
      },
    };
    const app = await makeApp("10.0.0.5", new VoiceConversationService({ reasoner }));
    const client = await openSession(app, "client");
    const send = async (session: string, transcript: string, addressed?: string) =>
      (
        await utter(app, session, {
          transcript,
          isFinal: true,
          ...(addressed ? { addressed } : {}),
        } as Parameters<typeof utter>[2])
      ).json();
    assert.equal((await send(client, "tell me a joke")).dispatch.decision, "unrecognized");
    for (const addressed of ["typed", "named", "open-mic"])
      assert.equal(
        (await send(client, "tell me a joke", addressed)).dispatch.decision,
        "conversation",
      );
    assert.deepEqual(seen, [undefined, undefined, true]);
    assert.equal((await send(client, "tell me a joke", "shouted")).status, 422);

    reply = "[not for me]";
    assert.equal(
      (await send(client, "here is the news", "open-mic")).dispatch.conversationReason,
      "not-addressed",
    );

    const trailer = await openSession(app, "trailer");
    assert.equal(
      (await send(trailer, "tell me a joke", "named")).dispatch.decision,
      "unrecognized",
      "equipment profiles ignore it",
    );
  });

  it("takes a plain yes or no for a waiting read-back, on the client profile only", async () => {
    const app = await makeApp();
    const client = await openSession(app, "client");
    const say = async (session: string, transcript: string) =>
      (
        await utter(app, session, {
          transcript,
          isFinal: true,
          addressed: "open-mic",
        } as Parameters<typeof utter>[2])
      ).json();
    assert.equal((await say(client, "yeah")).dispatch.decision, "unrecognized");
    const armed = await say(client, "add a task: order bar oil");
    assert.equal(armed.dispatch.decision, "awaiting-confirmation");
    assert.equal((await say(client, "nah")).dispatch.decision, "cancelled");
    await say(client, "add a task: order bar oil");
    assert.notEqual((await say(client, "yeah mate")).dispatch.decision, "unrecognized");

    const trailer = await openSession(app, "trailer");
    const winch = (
      await utter(app, trailer, { transcript: "Nolan winch up", isFinal: true })
    ).json();
    assert.equal(winch.dispatch.decision, "awaiting-confirmation");
    assert.equal(
      (await utter(app, trailer, { transcript: "Nolan yes", isFinal: true })).json().dispatch
        .decision,
      "unrecognized",
    );
  });

  it("streams a conversation in speakable pieces only to a client that asks for it", async () => {
    const reply = "Gum trees drop limbs to save water. It happens on hot, still days.";
    const reasoner: VoiceConversationReasoner = {
      reply: async ({ onText }) => {
        onText?.(reply);
        return { status: "answered", reply };
      },
    };
    const app = await makeApp("10.0.0.5", new VoiceConversationService({ reasoner }));
    const sessionId = await openSession(app, "client");
    const ask = (transcript: string, accept: string) =>
      app.inject({
        method: "POST",
        url: `/api/v1/voice/sessions/${sessionId}/utterances`,
        headers: { ...AUTH, accept },
        payload: { transcript, isFinal: true },
      });
    const streamed = await ask("Nolan tell me a joke", "application/x-ndjson, application/json");
    assert.equal(streamed.statusCode, 200);
    assert.match(String(streamed.headers["content-type"]), /application\/x-ndjson/);
    assert.deepEqual(
      streamed.body
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
      [
        { say: "Gum trees drop limbs to save water." },
        { say: "It happens on hot, still days." },
        { result: { dispatch: { decision: "conversation", reply }, pending: null } },
      ],
    );
    const plain = await ask("Nolan tell me a joke", "application/json");
    assert.deepEqual(plain.json(), {
      dispatch: { decision: "conversation", reply },
      pending: null,
    });
    // Fixed commands are unchanged, whatever the client accepts.
    const command = await ask("Nolan any unpaid invoices", "application/x-ndjson");
    assert.equal(command.json().dispatch.decision, "answered");
  });

  it("never hands a refused dictation to conversation, but still converses otherwise", async () => {
    const calls: string[] = [];
    const reasoner: VoiceConversationReasoner = {
      reply: async ({ transcript }) => {
        calls.push(transcript);
        return { status: "answered", reply: "Hello." };
      },
    };
    const app = await makeApp("10.0.0.5", new VoiceConversationService({ reasoner }));
    const sessionId = await openSession(app, "client");
    const send = async (transcript: string) =>
      (await utter(app, sessionId, { transcript, isFinal: true })).json();
    for (const refused of [
      "Nolan add a task: nolan send the quote",
      "Nolan add a garbage task buy oil",
      "Nolan remind me to cancel",
      "Nolan remind me to put the bins out tonight at 8 am",
    ]) {
      const result = await send(refused);
      assert.equal(result.dispatch.decision, "unrecognized", refused);
      assert.equal(result.dispatch.reply, undefined, refused);
      assert.equal(result.pending, null, refused);
    }
    assert.deepEqual(calls, [], "a refused dictation never reaches the reasoner");
    assert.equal((await send("Nolan tell me a joke")).dispatch.decision, "conversation");
    assert.deepEqual(calls, ["tell me a joke"]);
  });

  it("hands a question the command grammar trips over to conversation, but never a request", async () => {
    const calls: string[] = [];
    const reasoner: VoiceConversationReasoner = {
      reply: async ({ transcript }) => {
        calls.push(transcript);
        return { status: "answered", reply: "Hello." };
      },
    };
    const app = await makeApp("10.0.0.5", new VoiceConversationService({ reasoner }));
    const sessionId = await openSession(app, "client");
    const questions = [
      "which quotes are still waiting on an answer?",
      "what have I got on this week and what should I do first?",
    ];
    for (const question of questions) {
      const result = (
        await utter(app, sessionId, { transcript: `Nolan, ${question}`, isFinal: true })
      ).json();
      assert.equal(result.dispatch.decision, "conversation", question);
      assert.equal(result.pending, null);
    }
    assert.equal(calls.length, questions.length);

    const plain = await makeApp();
    const plainSession = await openSession(plain, "client");
    const without = (
      await utter(plain, plainSession, { transcript: `Nolan, ${questions[1]}`, isFinal: true })
    ).json();
    assert.equal(without.dispatch.decision, "ambiguous", "unchanged with no conversation service");
  });

  it("does not converse while confirmation is pending or after a profile switch", async () => {
    const calls: string[] = [];
    const histories: number[] = [];
    const reasoner: VoiceConversationReasoner = {
      reply: async ({ transcript, history }) => {
        calls.push(transcript);
        histories.push(history.length);
        return { status: "answered", reply: "No action taken." };
      },
    };
    const app = await makeApp("10.0.0.5", new VoiceConversationService({ reasoner }));
    const sessionId = await openSession(app, "trailer");
    assert.equal(
      (await utter(app, sessionId, { transcript: "Nolan tell me a joke", isFinal: true })).json()
        .dispatch.decision,
      "conversation",
    );
    const armed = (
      await utter(app, sessionId, { transcript: "Nolan winch up", isFinal: true })
    ).json();
    assert.equal(armed.dispatch.decision, "awaiting-confirmation");
    const pending = (
      await utter(app, sessionId, { transcript: "Nolan tell me a joke", isFinal: true })
    ).json();
    assert.equal(pending.dispatch.decision, "unrecognized");
    assert.deepEqual(pending.pending, armed.pending);
    assert.deepEqual(calls, ["tell me a joke"]);
    await app.inject({
      method: "POST",
      url: `/api/v1/voice/sessions/${sessionId}/profile`,
      headers: AUTH,
      payload: { profile: "client" },
    });
    const response = (
      await utter(app, sessionId, { transcript: "Nolan tell me a joke", isFinal: true })
    ).json();
    assert.equal(response.dispatch.decision, "conversation");
    assert.equal(response.pending, null);
    assert.deepEqual(calls, ["tell me a joke", "tell me a joke"]);
    assert.deepEqual(histories, [0, 0], "profile switch discards the old conversation");
  });

  it("does not hand an ambiguous result or its one-shot clarification to the reasoner", async () => {
    const calls: string[] = [];
    const reasoner: VoiceConversationReasoner = {
      reply: async ({ transcript }) => {
        calls.push(transcript);
        return { status: "answered", reply: "Hello." };
      },
    };
    const app = await makeApp("10.0.0.5", new VoiceConversationService({ reasoner }));
    const sessionId = await openSession(app, "crawler");
    const offered = (
      await utter(app, sessionId, {
        transcript: "Nolan crawler forward and turn crawler lights on",
        isFinal: true,
      })
    ).json();
    assert.equal(offered.dispatch.decision, "ambiguous");
    const followUp = (
      await utter(app, sessionId, { transcript: "Nolan what is the weather", isFinal: true })
    ).json();
    assert.equal(followUp.dispatch.decision, "unrecognized");
    assert.deepEqual(calls, []);
    assert.equal(followUp.pending, null);
  });

  it("maps every reasoner failure to a fixed public code", async () => {
    const reasons = [
      "provider-error",
      "out-of-credit",
      "refused",
      "rate-limited",
      "too-long",
      "reply-too-long",
      "unavailable",
      "timeout",
      "tool-limit",
      "ungrounded",
    ] as const;
    let index = 0;
    const reasoner: VoiceConversationReasoner = {
      reply: async () => ({ status: "unavailable", reason: reasons[index++]! }),
    };
    const app = await makeApp("10.0.0.5", new VoiceConversationService({ reasoner }));
    const sessionId = await openSession(app, "client");
    for (const reason of reasons) {
      const result = (
        await utter(app, sessionId, { transcript: "Nolan tell me a joke", isFinal: true })
      ).json();
      assert.deepEqual(result.dispatch, {
        decision: "conversation-unavailable",
        conversationReason: reason,
      });
      assert.equal(result.pending, null);
    }
  });

  it("a model reply cannot stage, arm, confirm, cancel, actuate or switch a profile", async () => {
    let stages = 0;
    const toolActions = {
      stage: async () => {
        stages += 1;
        throw new Error("must not stage");
      },
    } as unknown as ToolActionService;
    const registry = new VoiceSessionRegistry({ provider: new AbsentHardwareProvider() });
    const reasoner: VoiceConversationReasoner = {
      reply: async () => ({ status: "answered", reply: "I have not done anything." }),
    };
    const service = new VoiceConversationService({ reasoner });
    const app = await makeApp("10.0.0.5", service, { registry, toolActions });
    const sessionId = await openSession(app, "client");
    const session = registry.get(sessionId)!;
    const before = { profile: session.profile, pending: session.pending() };
    const result = (
      await utter(app, sessionId, { transcript: "Nolan tell me a joke", isFinal: true })
    ).json();
    assert.equal(result.dispatch.decision, "conversation");
    assert.equal(result.dispatch.toolActionId, undefined);
    assert.equal(stages, 0);
    assert.deepEqual({ profile: session.profile, pending: session.pending() }, before);
    assert.equal(
      (await utter(app, sessionId, { transcript: "Nolan confirm", isFinal: true })).json().dispatch
        .decision,
      "confirmation-not-pending",
    );
    assert.equal(
      (await utter(app, sessionId, { transcript: "Nolan cancel", isFinal: true })).json().dispatch
        .decision,
      "confirmation-not-pending",
    );
    assert.equal(stages, 0);
  });

  it("leaves no pending HTTP action after unsafe inferred speech", async () => {
    const app = await makeApp();
    for (const [profile, transcript, alternatives] of [
      ["crawler", "Jarvis move forward and turn crawler lights on", []],
      ["workshop", "Jarvis start the fan and turn workshop lights on", []],
      ["workshop", "Jarvis turn the crawler's lights on", []],
      ["trailer", "Jarvis stop the ramp", []],
      ["trailer", "Jarvis raise the winch", ["I won't raise the winch"]],
      ["client", "Jarvis I'd send the quote", []],
      ["client", "Jarvis, I'd send the quote", []],
      ["client", "Jarvis I'll send the quote", []],
      ["client", "Jarvis I've sent the quote", []],
      ["trailer", "Jarvis we've put the ramp down", []],
      ["trailer", "Jarvis the winch can go up", []],
      ["trailer", "Jarvis the winch could go up", []],
      ["trailer", "Jarvis the winch may go up", []],
      ["trailer", "Jarvis the winch might go up", []],
      ["trailer", "Jarvis the winch would go up", []],
      ["trailer", "Jarvis the winch should go up", []],
    ] as const) {
      const sessionId = await openSession(app, profile);
      const response = await utter(app, sessionId, { transcript, alternatives, isFinal: true });
      assert.equal(response.statusCode, 200, transcript);
      assert.notEqual(response.json().dispatch.decision, "awaiting-confirmation", transcript);
      assert.equal(response.json().pending, null, transcript);
      const confirm = await utter(app, sessionId, { transcript: "confirm", isFinal: true });
      assert.equal(confirm.json().dispatch.decision, "confirmation-not-pending", transcript);
      assert.equal(confirm.json().pending, null, transcript);
    }
  });

  it("keeps a wake-prefixed explicit quote request on the existing confirmation path", async () => {
    const app = await makeApp();
    const sessionId = await openSession(app, "client");
    const request = await utter(app, sessionId, {
      transcript: "Jarvis, can you send the quote?",
      isFinal: true,
    });
    assert.equal(request.statusCode, 200);
    assert.equal(request.json().dispatch.decision, "awaiting-confirmation");
    assert.equal(request.json().dispatch.command.id, "client.send-quote");
    const confirm = await utter(app, sessionId, { transcript: "confirm", isFinal: true });
    assert.equal(confirm.json().dispatch.decision, "proposed");
    assert.equal(confirm.json().dispatch.command.id, "client.send-quote");
    assert.equal(confirm.json().pending, null);
  });

  it("withholds inferred winch with a cancel alternative and an out-of-profile lights request", async () => {
    const app = await makeApp();
    for (const [profile, transcript, alternatives] of [
      ["trailer", "Jarvis raise the winch", ["cancel"]],
      ["workshop", "Jarvis turn the trailer lights on", []],
      ["trailer", "Jarvis turn the workshop lights on", []],
    ] as const) {
      const sessionId = await openSession(app, profile);
      const response = await utter(app, sessionId, { transcript, alternatives, isFinal: true });
      assert.equal(response.statusCode, 200, transcript);
      assert.notEqual(response.json().dispatch.decision, "awaiting-confirmation", transcript);
      assert.equal(response.json().pending, null, transcript);
      const confirm = await utter(app, sessionId, { transcript: "confirm", isFinal: true });
      assert.equal(confirm.json().dispatch.decision, "confirmation-not-pending", transcript);
      assert.equal(confirm.json().pending, null, transcript);
    }
  });

  it("requires authentication on a non-local (production) bind", async () => {
    const app = await makeApp("10.0.0.5"); // non-loopback → serveLocalPage false
    const response = await app.inject({ method: "GET", url: "/api/v1/voice/catalog" });
    assert.equal(response.statusCode, 401);
  });

  it("serves voice without a token on a local loopback bind (like the HUD snapshot)", async () => {
    const app = await makeApp("127.0.0.1"); // loopback → serveLocalPage true
    const response = await app.inject({ method: "GET", url: "/api/v1/voice/catalog" });
    assert.equal(response.statusCode, 200);
    assert.ok(response.json().commands.length >= 20);
  });

  it("lists the bounded command catalogue", async () => {
    const app = await makeApp();
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/voice/catalog",
      headers: AUTH,
    });
    assert.equal(response.statusCode, 200);
    const body = response.json();
    assert.deepEqual([...body.profiles].sort(), ["client", "crawler", "trailer", "workshop"]);
    assert.ok(body.commands.length >= 20 && body.commands.length <= 40);
    assert.ok(body.commands.some((c: { id: string }) => c.id === "trailer.winch-up"));
  });

  it("answers an empty invoice register as none, not a guessed count", async () => {
    const app = await makeApp();
    const sessionId = await openSession(app, "client");
    const response = await utter(app, sessionId, {
      transcript: "any unpaid invoices",
      isFinal: true,
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().dispatch.decision, "answered");
    assert.equal(response.json().dispatch.answer, "No unpaid invoices.");
    assert.equal(response.json().pending, null);
  });

  it("answers unpaid invoices from the invoice store and ignores an unissued draft", async () => {
    const invoices = new InMemoryInvoiceStore();
    await invoices.add({
      clientId: "client-1",
      number: "INV-DRAFT",
      lineItems: [{ description: "Draft", quantity: 1, unitPrice: 80 }],
    });
    const issued = await invoices.add({
      clientId: "client-1",
      number: "INV-9",
      lineItems: [{ description: "Work", quantity: 1, unitPrice: 40 }],
    });
    await invoices.issue(issued.id);
    const app = await createJarvisHttpApp({
      persistence: persistence(),
      providerName: "json",
      config: CONFIG,
      credentialsRuntime: credentials("10.0.0.5"),
      invoiceStore: invoices,
      logger: false,
    });
    openApps.push(app);
    const sessionId = await openSession(app, "client");
    const response = await utter(app, sessionId, {
      transcript: "any unpaid invoices",
      isFinal: true,
    });
    assert.equal(response.json().dispatch.decision, "answered");
    assert.equal(response.json().dispatch.answer, "One unpaid invoice, $40.00 owing: INV-9.");
  });

  it("names invoice records when the store fails instead of inventing a count", async () => {
    const failing: InvoiceStore = {
      list: () => Promise.reject(new Error("invoice store down")),
      get: () => Promise.reject(new Error("invoice store down")),
      add: () => Promise.reject(new Error("invoice store down")),
      update: () => Promise.reject(new Error("invoice store down")),
      issue: () => Promise.reject(new Error("invoice store down")),
      void: () => Promise.reject(new Error("invoice store down")),
      recordPayment: () => Promise.reject(new Error("invoice store down")),
    };
    const app = await createJarvisHttpApp({
      persistence: persistence(),
      providerName: "json",
      config: CONFIG,
      credentialsRuntime: credentials("10.0.0.5"),
      invoiceStore: failing,
      logger: false,
    });
    openApps.push(app);
    const sessionId = await openSession(app, "client");
    const response = await utter(app, sessionId, {
      transcript: "any unpaid invoices",
      isFinal: true,
    });
    assert.equal(response.json().dispatch.decision, "query-unavailable");
    assert.equal(response.json().dispatch.reason, "Invoice records are unavailable.");
    assert.equal(response.json().dispatch.answer, undefined);
  });

  it("only proposes a governed send — a spoken confirm never approves it", async () => {
    const app = await makeApp();
    const sessionId = await openSession(app, "client");
    const armed = await utter(app, sessionId, { transcript: "send the quote", isFinal: true });
    assert.equal(armed.json().dispatch.decision, "awaiting-confirmation");
    assert.ok(armed.json().pending, "a pending confirmation is held server-side");

    const confirmed = await utter(app, sessionId, { transcript: "confirm", isFinal: true });
    const dispatch = confirmed.json().dispatch;
    assert.equal(dispatch.decision, "proposed");
    assert.equal(dispatch.command.proposes.operation, "quotes:send");
    assert.equal(confirmed.json().pending, null, "confirmation consumed");
  });

  it("fails closed when a confirmed actuation has no hardware", async () => {
    const app = await makeApp();
    const sessionId = await openSession(app, "trailer");
    await utter(app, sessionId, { transcript: "winch up", isFinal: true });
    const confirmed = await utter(app, sessionId, { transcript: "confirm", isFinal: true });
    assert.equal(confirmed.json().dispatch.decision, "actuation-unavailable");
  });

  it("ignores an interim transcript over HTTP", async () => {
    const app = await makeApp();
    const sessionId = await openSession(app, "trailer");
    const response = await utter(app, sessionId, { transcript: "winch up", isFinal: false });
    assert.equal(response.json().dispatch.decision, "ignored-interim");
  });

  it("invalidates a pending confirmation when the profile switches", async () => {
    const app = await makeApp();
    const sessionId = await openSession(app, "trailer");
    await utter(app, sessionId, { transcript: "winch up", isFinal: true });
    const switched = await app.inject({
      method: "POST",
      url: `/api/v1/voice/sessions/${sessionId}/profile`,
      headers: AUTH,
      payload: { profile: "workshop" },
    });
    assert.equal(switched.statusCode, 200);
    assert.equal(switched.json().profile, "workshop");
    const confirm = await utter(app, sessionId, { transcript: "confirm", isFinal: true });
    assert.equal(confirm.json().dispatch.decision, "confirmation-not-pending");
  });

  it("returns 404 for an unknown or ended session", async () => {
    const app = await makeApp();
    const sessionId = await openSession(app, "client");
    const ended = await app.inject({
      method: "DELETE",
      url: `/api/v1/voice/sessions/${sessionId}`,
      headers: AUTH,
    });
    assert.equal(ended.statusCode, 200);
    const afterEnd = await utter(app, sessionId, {
      transcript: "any unpaid invoices",
      isFinal: true,
    });
    assert.equal(afterEnd.statusCode, 404);
  });

  it("rejects an invalid profile and a malformed utterance with 422", async () => {
    const app = await makeApp();
    const badProfile = await app.inject({
      method: "POST",
      url: "/api/v1/voice/sessions",
      headers: AUTH,
      payload: { profile: "spaceship" },
    });
    assert.equal(badProfile.statusCode, 422);

    const sessionId = await openSession(app, "client");
    const badUtterance = await utter(app, sessionId, { transcript: 42, isFinal: "yes" });
    assert.equal(badUtterance.statusCode, 422);
  });

  it("ends an in-flight conversation when a concurrent utterance arms a confirmation", async () => {
    let modelCalls = 0;
    let queries = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const reasoner: VoiceConversationReasoner = {
      reply: async (input) => {
        modelCalls += 1;
        entered();
        await gate;
        if ((await input.query("trailer.status")).status === "answered") queries += 1;
        if (input.reserveNextCall()) modelCalls += 1;
        return { status: "answered", reply: "Too late." };
      },
    };
    const app = await makeApp("10.0.0.5", new VoiceConversationService({ reasoner }));
    const sessionId = await openSession(app, "trailer");
    const chat = utter(app, sessionId, { transcript: "Nolan tell me a joke", isFinal: true });
    await started;
    const armed = (
      await utter(app, sessionId, { transcript: "Nolan winch up", isFinal: true })
    ).json();
    assert.equal(armed.dispatch.decision, "awaiting-confirmation");
    release();
    const late = (await chat).json();
    assert.deepEqual(late.dispatch, {
      decision: "conversation-unavailable",
      conversationReason: "unavailable",
    });
    assert.equal(modelCalls, 1);
    assert.equal(queries, 0);
    assert.deepEqual(late.pending, armed.pending);
  });
});
